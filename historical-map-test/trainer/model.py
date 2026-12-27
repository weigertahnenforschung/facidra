"""Small ResNet34 U-Net for pixel classification, trained locally on Metal."""
import math,random,time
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

C=len(CLASSES)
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
    def __init__(self,pretrained=True):
        super().__init__();self.encoder=resnet34(weights=ResNet34_Weights.DEFAULT if pretrained else None)
        self.encoder.fc=nn.Identity();self.up3=Up(512,256,128);self.up2=Up(128,128,64);self.up1=Up(64,64,48);self.up0=Up(48,64,32);self.head=nn.Conv2d(32,C,1)
    def forward(self,x):
        e=self.encoder;s0=e.relu(e.bn1(e.conv1(x)));s1=e.layer1(e.maxpool(s0));s2=e.layer2(s1);s3=e.layer3(s2);s4=e.layer4(s3)
        z=self.up0(self.up1(self.up2(self.up3(s4,s3),s2),s1),s0)
        return F.interpolate(self.head(z),size=x.shape[-2:],mode='bilinear',align_corners=False)

class Tiles(Dataset):
    def __init__(self,items,augment=False):self.items=items;self.augment=augment
    def __len__(self):return len(self.items)
    def __getitem__(self,i):
        d=DATA/'samples'/self.items[i]['id'];im=Image.open(d/'map.png');a=np.array(Image.open(d/'mask.png'),dtype=np.uint8)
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
        a=np.array(Image.open(DATA/'samples'/r['id']/'mask.png'));counts+=np.bincount(a[a<C],minlength=C)
    f=counts/max(1,counts.sum());w=1/np.sqrt(np.maximum(f,.0005));w/=np.mean(w[counts>0]) if (counts>0).any() else 1
    return torch.tensor(np.clip(w,.25,5),dtype=torch.float32)

def choose_device():return torch.device('mps' if torch.backends.mps.is_available() else 'cpu')

def loss_fn(logits,y,weights):
    ce=F.cross_entropy(logits,y,weight=weights,ignore_index=IGNORE)
    # Dice directly rewards rare, small building masks rather than just background accuracy.
    valid=y!=IGNORE;target=F.one_hot(y.masked_fill(~valid,0),C).permute(0,3,1,2).float()*valid[:,None]
    prob=logits.softmax(1)*valid[:,None];inter=(prob*target).sum((0,2,3));den=(prob+target).sum((0,2,3));seen=target.sum((0,2,3))>0
    dice=(1-(2*inter+1)/(den+1))[seen].mean()
    return ce+.5*dice

def checkpoint(path,model,epoch,score):
    path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_suffix('.tmp');torch.save({'state_dict':{k:v.detach().cpu() for k,v in model.state_dict().items()},'epoch':epoch,'miou':score,'classes':[c[0] for c in CLASSES]},tmp);tmp.replace(path)

def train(epochs,batch,resume,emit,stop):
    items=[r for r in records() if r.get('reviewed') is True and r.get('status')=='reviewed' and r.get('coverage',0)>.01 and (DATA/'samples'/r['id']/'mask.png').exists()]
    if len(items)<5:raise ValueError('Mindestens 5 geprüfte Masken benötigt; ungeprüfte Gemini- und SAM-Masken werden nicht trainiert.')
    tr,va,method=split(items)
    device=choose_device();torch.manual_seed(42);random.seed(42)
    last=DATA/'models'/'last.pt';best=DATA/'models'/'best.pt'
    emit(phase='training',message='U-Net / ResNet34 wird geladen',device=str(device),train_count=len(tr),val_count=len(va),split=method,val_reviewed=sum(bool(r.get('reviewed')) for r in va),epoch=0,epochs=epochs,batch=0,batches=math.ceil(len(tr)/batch),history=[])
    model=UNet(pretrained=not (resume and last.exists())).to(device)
    if resume and last.exists():model.load_state_dict(torch.load(last,map_location='cpu',weights_only=True)['state_dict'])
    # Freeze early layers, fine-tune the high-level encoder and decoder.
    for module in (model.encoder.conv1,model.encoder.bn1,model.encoder.layer1,model.encoder.layer2):
        for p in module.parameters():p.requires_grad=False
    optimizer=torch.optim.AdamW([{'params':model.encoder.layer3.parameters(),'lr':1e-4},{'params':model.encoder.layer4.parameters(),'lr':1e-4},{'params':[p for name,p in model.named_parameters() if not name.startswith('encoder.')],'lr':5e-4}],weight_decay=1e-4)
    weights=weight_vector(tr).to(device);tl=DataLoader(Tiles(tr,True),batch_size=batch,shuffle=True,num_workers=0);vl=DataLoader(Tiles(va),batch_size=1,shuffle=False,num_workers=0)
    history=[];best_score=-1.;start=time.time();done=0
    atomic_json(DATA/'split.json',{'training':[r['id'] for r in tr],'validation':[r['id'] for r in va],'kind':method})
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
                    r=va[i];write_png(DATA/'samples'/r['id']/'prediction.png',palette_mask(pred[0]));preview=r['id']
        inter=np.diag(conf);union=conf.sum(0)+conf.sum(1)-inter;ious=np.divide(inter,union,out=np.zeros(C,float),where=union>0);miou=float(ious[union>0].mean()) if (union>0).any() else 0.
        row={'epoch':ep,'loss':running/max(steps,1),'val_loss':vloss/max(vsteps,1),'miou':miou,'building_iou':float(ious[0]) if union[0]>0 else None,'per_class':[float(v) if union[i]>0 else None for i,v in enumerate(ious)]};history.append(row)
        checkpoint(last,model,ep,miou)
        if miou>best_score:best_score=miou;checkpoint(best,model,ep,miou)
        atomic_json(DATA/'history.json',history);emit(history=list(history),preview_id=preview,metrics=row,message=f'Epoche {ep} abgeschlossen',best_miou=best_score)
    emit(phase='stopped' if stop.is_set() else 'done',message='Training angehalten – Modell gespeichert' if stop.is_set() else 'Training abgeschlossen – best.pt gespeichert')

def predict(im,emit,stop,output):
    path=DATA/'models'/'best.pt'
    if not path.exists():raise ValueError('Zuerst ein Modell trainieren.')
    device=choose_device();model=UNet(False);model.load_state_dict(torch.load(path,map_location='cpu',weights_only=True)['state_dict']);model.to(device).eval()
    im=im.convert('RGB');w,h=im.size
    if w*h>20_000_000:raise ValueError('Maximal 20 Megapixel je Vorschau.')
    # Overlapping tiles; original dimensions remain exact. Store class probabilities
    # on CPU to avoid coupling MPS memory with the full map size.
    accum=np.zeros((C,h,w),np.float32);weights=np.zeros((h,w),np.float32);step=384
    def starts(n):return sorted(set(list(range(0,max(n-SIZE+1,1),step))+[max(0,n-SIZE)]))
    jobs=[(x,y) for y in starts(h) for x in starts(w)];win=np.maximum(.08,np.hanning(SIZE));win=np.outer(win,win).astype(np.float32)
    with torch.no_grad():
        for i,(x,y) in enumerate(jobs,1):
            if stop.is_set():return
            ww,hh=min(SIZE,w-x),min(SIZE,h-y);crop=Image.new('RGB',(SIZE,SIZE));crop.paste(im.crop((x,y,x+ww,y+hh)));z=model(image_tensor(crop)[None].to(device)).softmax(1)[0].cpu().numpy()[:,:hh,:ww];v=win[:hh,:ww];accum[:,y:y+hh,x:x+ww]+=z*v;weights[y:y+hh,x:x+ww]+=v;emit(phase='predict',message=f'Lokale Erkennung {i}/{len(jobs)}',batch=i,batches=len(jobs))
    mask=accum.argmax(0).astype(np.uint8);write_png(output/'mask.png',Image.fromarray(mask));write_png(output/'colors.png',palette_mask(mask));emit(phase='done',message='Lokale Vorhersage fertig',prediction=True)
