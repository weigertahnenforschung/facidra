"""Small ResNet34 U-Net for pixel classification, trained locally on Metal."""
import math,random,time,threading,queue
from pathlib import Path
import numpy as np
from PIL import Image
from dataset import DATA,CLASSES,IGNORE,SIZE,records,palette_mask,write_png,atomic_json

# Imported only when local training or prediction is requested.
import torch
from torch import nn
import torch.nn.functional as F
from torchvision.models import resnet34,ResNet34_Weights
from torch.utils.data import Dataset,DataLoader

OLD_FOCUS_IDS=(0,3,2,6,4)
FOCUS_IDS=(*OLD_FOCUS_IDS,1)
FOCUS_CLASSES=[CLASSES[i] for i in FOCUS_IDS]+[('other','Andere bekannte Fläche','#B8B8B8')]
C=len(FOCUS_CLASSES)
OLD_MODEL_DIR=DATA/'models-focus'
MODEL_DIR=DATA/'models-focus-water'
LUT=np.full(256,IGNORE,np.uint8)
LUT[:len(CLASSES)]=C-1
for i,original in enumerate(FOCUS_IDS):LUT[original]=i
OUTPUT_IDS=np.array([*FOCUS_IDS,254],np.uint8)

def focus_palette(mask,ids=FOCUS_IDS):
    classes=[CLASSES[i] for i in ids]+[('other','Andere bekannte Fläche','#B8B8B8')]
    colors=np.array([[int(c[2][i:i+2],16) for i in (1,3,5)] for c in classes],np.uint8)
    return Image.fromarray(colors[mask])

def model_path():
    for path in (MODEL_DIR/'best.pt',OLD_MODEL_DIR/'best.pt',DATA/'models'/'best.pt'):
        if path.exists():return path
    return None

def metric_classes():
    return FOCUS_CLASSES
MEAN=torch.tensor([.485,.456,.406]).view(3,1,1)
STD=torch.tensor([.229,.224,.225]).view(3,1,1)

def image_tensor(im):
    a=torch.from_numpy(np.array(im.convert('RGB'),dtype=np.float32).transpose(2,0,1)/255)
    return (a-MEAN)/STD

class Up(nn.Module):
    def __init__(self,a,b,c):
        super().__init__();self.conv=nn.Sequential(nn.Conv2d(a+b,c,3,padding=1,bias=False),nn.BatchNorm2d(c),nn.ReLU(inplace=True),nn.Conv2d(c,c,3,padding=1,bias=False),nn.BatchNorm2d(c),nn.ReLU(inplace=True))
    def forward(self,x,skip):
        return self.conv(torch.cat((F.interpolate(x,size=skip.shape[-2:],mode='bilinear',align_corners=False),skip),dim=1))

class UNet(nn.Module):
    def __init__(self,pretrained=True,classes=C):
        super().__init__();self.encoder=resnet34(weights=ResNet34_Weights.DEFAULT if pretrained else None)
        self.encoder.fc=nn.Identity();self.up3=Up(512,256,128);self.up2=Up(128,128,64);self.up1=Up(64,64,48);self.up0=Up(48,64,32);self.head=nn.Conv2d(32,classes,1)
    def forward(self,x):
        e=self.encoder;s0=e.relu(e.bn1(e.conv1(x)));s1=e.layer1(e.maxpool(s0));s2=e.layer2(s1);s3=e.layer3(s2);s4=e.layer4(s3)
        z=self.up0(self.up1(self.up2(self.up3(s4,s3),s2),s1),s0)
        return F.interpolate(self.head(z),size=x.shape[-2:],mode='bilinear',align_corners=False)

class Tiles(Dataset):
    def __init__(self,items,augment=False):self.items=items;self.augment=augment
    def __len__(self):return len(self.items)
    def __getitem__(self,i):
        d=DATA/'samples'/self.items[i]['id'];im=Image.open(d/'map.png');a=LUT[np.array(Image.open(d/self.items[i].get('training_mask','mask.png')),dtype=np.uint8)]
        x=image_tensor(im);y=torch.from_numpy(a.astype(np.int64))
        if self.augment:
            if random.random()<.5:x=x.flip(-1);y=y.flip(-1)
            if random.random()<.5:x=x.flip(-2);y=y.flip(-2)
            k=random.randrange(4);x=torch.rot90(x,k,(-2,-1));y=torch.rot90(y,k,(-2,-1))
        return x,y

def split(items):
    groups={}
    for r in items:groups.setdefault((r['x']//8,r['y']//8),[]).append(r)
    rng=random.Random(42);keys=list(sorted(groups));rng.shuffle(keys)
    if len(keys)>=2:
        val=[];train=[]
        for k in keys:
            if len(val)<max(1,round(len(items)*.2)) and k!=keys[-1]:val.extend(groups[k])
            else:train.extend(groups[k])
        return train,val,'geografisch gruppiert'
    data=sorted(items,key=lambda r:r['id']);rng.shuffle(data);n=max(1,round(len(data)*.2));return data[n:],data[:n],'Kachelsplit (benachbarte Karten; optimistisch)'

def weight_vector(items):
    counts=np.zeros(C,np.int64)
    for r in items:
        a=LUT[np.array(Image.open(DATA/'samples'/r['id']/r.get('training_mask','mask.png')),dtype=np.uint8)];counts+=np.bincount(a[a<C],minlength=C)
    f=counts/max(1,counts.sum());w=1/np.sqrt(np.maximum(f,.0005));w/=np.mean(w[counts>0]) if (counts>0).any() else 1
    w[0]*=1.5
    return torch.tensor(np.clip(w,.25,5),dtype=torch.float32),counts

def choose_device():return torch.device('mps' if torch.backends.mps.is_available() else 'cpu')

def loss_fn(logits,y,weights):
    ce=F.cross_entropy(logits,y,weight=weights,ignore_index=IGNORE)
    # Dice directly rewards rare, small building masks rather than just background accuracy.
    valid=y!=IGNORE;target=F.one_hot(y.masked_fill(~valid,0),C).permute(0,3,1,2).float()*valid[:,None]
    prob=logits.softmax(1)*valid[:,None];inter=(prob*target).sum((0,2,3));den=(prob+target).sum((0,2,3));seen=target.sum((0,2,3))>0
    dice=(1-(2*inter+1)/(den+1))[seen].mean()
    return ce+.5*dice

def checkpoint(path,model,epoch,score):
    path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_suffix('.tmp');torch.save({'state_dict':{k:v.detach().cpu() for k,v in model.state_dict().items()},'epoch':epoch,'miou':score,'classes':[c[0] for c in FOCUS_CLASSES],'training_source':getattr(model,'training_source','reviewed')},tmp);tmp.replace(path)

def new_maps(options,stop,known):
    from dataset import template,sample_positions,mosaic,likely_buildings,Z
    bounds=options.get('bounds',[9,47.2,13.85,50.6])
    mode=options.get('mode','villages')
    url=template()
    for attempt,(x,y) in enumerate(sample_positions(bounds,mode,int(time.time_ns()%2**32))):
        if stop.is_set() or attempt>=500:return
        if any(abs(x-a)<2 and abs(y-b)<2 for a,b in known):continue
        try:
            im=mosaic(url,x,y)
            if im is None or (mode in ('villages','cities') and not likely_buildings(im)):continue
        except Exception:continue
        yield f'z{Z}-{x}-{y}',im

def train(epochs,batch,resume,emit,stop,options=None):
    options=options or {}
    source=options.get('training_source','reviewed')
    if source not in ('reviewed','nano_reviewed','nano','helium','prefer_nano'):raise ValueError('Ungültige Maskenauswahl.')
    items=[]
    for r in records():
        d=DATA/'samples'/r['id']
        if source in ('reviewed','nano_reviewed'):
            if not r.get('reviewed'):continue
            if source=='nano_reviewed' and (r.get('active_teacher_model')!='gemini-nano-banana-3' or r.get('sam_approved') or 'gemini-nano-banana-3' in r.get('pending_teacher_candidates',[])):continue
            names=['mask.png']
        else:names={'nano':['nano-mask.png'],'helium':['helium-mask.png'],'prefer_nano':['nano-mask.png','helium-mask.png']}[source]
        for name in names:
            if not (d/name).exists():continue
            a=np.array(Image.open(d/name),dtype=np.uint8)
            if (a<len(CLASSES)).mean()<=.01:continue
            items.append(dict(r,training_mask=name));break
    if len(items)<5:raise ValueError('Mindestens 5 verwendbare Masken der gewählten Quelle benötigt.')
    tr,va,method=split(items)
    device=choose_device();torch.manual_seed(42);random.seed(42)
    last=MODEL_DIR/'last.pt';best=MODEL_DIR/'best.pt'
    emit(phase='training',message='U-Net / ResNet34 wird geladen',device=str(device),train_count=len(tr),val_count=len(va),split=method,val_reviewed=sum(bool(r.get('reviewed')) for r in va),epoch=0,epochs=epochs,batch=0,batches=math.ceil(len(tr)/batch),history=[])
    saved=torch.load(best,map_location='cpu',weights_only=True) if resume and best.exists() else None
    if saved and saved.get('training_source','reviewed')!=source:saved=None
    # Reuse the old focus weights when resuming the same training source.
    # Preserve the old checkpoint; its former "other" head initializes water.
    warm=None
    if resume and saved is None and (OLD_MODEL_DIR/'best.pt').exists() and not best.exists():
        old=torch.load(OLD_MODEL_DIR/'best.pt',map_location='cpu',weights_only=True)
        if old.get('training_source','reviewed')==source and old['state_dict']['head.weight'].shape[0]==len(OLD_FOCUS_IDS)+1:
            warm=old['state_dict']
    model=UNet(pretrained=saved is None and warm is None).to(device)
    model.training_source=source
    if saved is not None:model.load_state_dict(saved['state_dict'])
    elif warm is not None:
        weights_old=warm['head.weight'];bias_old=warm['head.bias']
        warm=dict(warm)
        warm['head.weight']=torch.cat((weights_old[:-1],weights_old[-1:],weights_old[-1:]),dim=0)
        warm['head.bias']=torch.cat((bias_old[:-1],bias_old[-1:]-.5,bias_old[-1:]),dim=0)
        model.load_state_dict(warm)
    # Freeze early layers, fine-tune the high-level encoder and decoder.
    for module in (model.encoder.conv1,model.encoder.bn1,model.encoder.layer1,model.encoder.layer2):
        for p in module.parameters():p.requires_grad=False
    optimizer=torch.optim.AdamW([{'params':model.encoder.layer3.parameters(),'lr':2e-5},{'params':model.encoder.layer4.parameters(),'lr':2e-5},{'params':[p for name,p in model.named_parameters() if not name.startswith('encoder.')],'lr':1e-4}],weight_decay=1e-4)
    weights,counts=weight_vector(tr);weights=weights.to(device)
    emit(class_distribution=[int(v) for v in counts],metric_classes=FOCUS_CLASSES)
    scheduler=torch.optim.lr_scheduler.ReduceLROnPlateau(optimizer,mode='max',factor=.5,patience=4,min_lr=1e-6)
    tl=DataLoader(Tiles(tr,True),batch_size=batch,shuffle=True,num_workers=0);vl=DataLoader(Tiles(va),batch_size=1,shuffle=False,num_workers=0)
    history=[];best_score=-1.;start=time.time();done=0;stale=0
    split_data={'training':[r['id'] for r in tr],'validation':[r['id'] for r in va],'kind':method,'source':source,'masks':{r['id']:r['training_mask'] for r in items}}
    import json
    try:
        if saved and json.loads((MODEL_DIR/'split.json').read_text())==split_data:best_score=float(saved['miou'])
    except (OSError,ValueError,KeyError):pass
    atomic_json(MODEL_DIR/'split.json',split_data)
    # Fetch only original maps, off the training thread. No teacher/API and no second model.
    fresh=queue.Queue(maxsize=2);finished=threading.Event()
    known={(r['x'],r['y']) for r in records()}
    def fetch_previews():
        try:
            for sid,im in new_maps(options,finished,known):
                while not finished.is_set() and not stop.is_set():
                    try:fresh.put((sid,im),timeout=.5);break
                    except queue.Full:pass
                if finished.is_set() or stop.is_set():return
        except Exception as exc:
            if not finished.is_set() and not stop.is_set():emit(live_note='Neue Karten nicht verfügbar: '+str(exc)[:160])
    if options.get('live_unseen',True):
        threading.Thread(target=fetch_previews,daemon=True).start()
    try:
        for ep in range(1,epochs+1):
            if stop.is_set():break
            model.train()
            for module in (model.encoder.bn1,model.encoder.layer1,model.encoder.layer2):module.eval()
            running=0.;steps=0
            for i,(x,y) in enumerate(tl,1):
                if stop.is_set():break
                x,y=x.to(device),y.to(device);optimizer.zero_grad(set_to_none=True);logits=model(x);loss=loss_fn(logits,y,weights)
                if not torch.isfinite(loss):raise RuntimeError('Training loss is not finite.')
                loss.backward();optimizer.step();running+=float(loss.detach().cpu());steps+=1;done+=1
                emit(epoch=ep,batch=i,batches=len(tl),train_loss=running/steps,message=f'Epoche {ep}/{epochs} – Batch {i}/{len(tl)}',elapsed_s=time.time()-start)
            if stop.is_set():
                checkpoint(last,model,ep-1,best_score);break
            model.eval();conf=np.zeros((C,C),np.int64);vloss=0.;vsteps=0;preview=None
            with torch.no_grad():
                for i,(x,y) in enumerate(vl):
                    x,y=x.to(device),y.to(device);out=model(x);vloss+=float(loss_fn(out,y,weights).cpu());vsteps+=1
                    pred=out.argmax(1).cpu().numpy();truth=y.cpu().numpy();ok=truth<C;conf+=np.bincount(C*truth[ok]+pred[ok],minlength=C*C).reshape(C,C)
                    if i==((ep-1)%len(va)):
                        r=va[i];write_png(DATA/'samples'/r['id']/'prediction.png',focus_palette(pred[0]));preview=r['id']
            inter=np.diag(conf);union=conf.sum(0)+conf.sum(1)-inter;ious=np.divide(inter,union,out=np.zeros(C,float),where=union>0);present=conf.sum(1)[:len(FOCUS_IDS)]>0;miou=float(ious[:len(FOCUS_IDS)][present].mean()) if present.any() else 0.
            row={'epoch':ep,'loss':running/max(steps,1),'val_loss':vloss/max(vsteps,1),'miou':miou,'building_iou':float(ious[0]) if union[0]>0 else None,'per_class':[float(v) if conf.sum(1)[i]>0 else None for i,v in enumerate(ious)],'lr':optimizer.param_groups[-1]['lr']};history.append(row)
            checkpoint(last,model,ep,miou)
            if miou>best_score:
                best_score=miou;stale=0;checkpoint(best,model,ep,miou)
            else:stale+=1
            scheduler.step(miou)
            if options.get('live_unseen',True) and not stop.is_set():
                try:sid,im=fresh.get_nowait()
                except queue.Empty:pass
                else:
                    d=DATA/'live-preview'
                    with torch.no_grad():pred=model(image_tensor(im)[None].to(device)).argmax(1)[0].cpu().numpy()
                    write_png(d/'map.png',im);write_png(d/'colors.png',focus_palette(pred))
                    emit(live_id=sid,live_epoch=ep,live_rev=time.time_ns(),live_note='Nie als Trainings- oder Validierungsbild verwendet.')
            atomic_json(MODEL_DIR/'history.json',history);emit(history=list(history),preview_id=preview,metrics=row,message=f'Epoche {ep} abgeschlossen',best_miou=best_score)
            if stale>=15:
                break
    finally:finished.set()
    emit(phase='stopped' if stop.is_set() else 'done',message='Training angehalten – Modell gespeichert' if stop.is_set() else 'Early Stopping – 15 Epochen ohne Verbesserung; best.pt gespeichert' if stale>=15 else 'Training abgeschlossen – best.pt gespeichert')

def predict(im,emit,stop,output):
    path=model_path()
    if path is None:raise ValueError('Zuerst ein Modell trainieren.')
    device=choose_device();saved=torch.load(path,map_location='cpu',weights_only=True)
    focus=path.parent in (MODEL_DIR,OLD_MODEL_DIR);ids=OLD_FOCUS_IDS if path.parent==OLD_MODEL_DIR else FOCUS_IDS;classes=len(ids)+1 if focus else len(CLASSES)
    model=UNet(False,classes);model.load_state_dict(saved['state_dict']);model.to(device).eval()
    im=im.convert('RGB');w,h=im.size
    if w*h>20_000_000:raise ValueError('Maximal 20 Megapixel je Vorschau.')
    # Overlapping tiles; original dimensions remain exact. Store class probabilities
    # on CPU to avoid coupling MPS memory with the full map size.
    accum=np.zeros((classes,h,w),np.float32);weights=np.zeros((h,w),np.float32);step=384
    def starts(n):return sorted(set(list(range(0,max(n-SIZE+1,1),step))+[max(0,n-SIZE)]))
    jobs=[(x,y) for y in starts(h) for x in starts(w)];win=np.maximum(.08,np.hanning(SIZE));win=np.outer(win,win).astype(np.float32)
    with torch.no_grad():
        for i,(x,y) in enumerate(jobs,1):
            if stop.is_set():return
            ww,hh=min(SIZE,w-x),min(SIZE,h-y);crop=Image.new('RGB',(SIZE,SIZE));crop.paste(im.crop((x,y,x+ww,y+hh)));z=model(image_tensor(crop)[None].to(device)).softmax(1)[0].cpu().numpy()[:,:hh,:ww];v=win[:hh,:ww];accum[:,y:y+hh,x:x+ww]+=z*v;weights[y:y+hh,x:x+ww]+=v;emit(phase='predict',message=f'Lokale Erkennung {i}/{len(jobs)}',batch=i,batches=len(jobs))
    mask=accum.argmax(0).astype(np.uint8);write_png(output/'mask.png',Image.fromarray(np.array([*ids,254],np.uint8)[mask] if focus else mask));write_png(output/'colors.png',focus_palette(mask,ids) if focus else palette_mask(mask));emit(phase='done',message='Lokale Vorhersage fertig',prediction=True)

