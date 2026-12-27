"""Loopback-only training dashboard; no Gemini call until explicitly started."""
import base64,io,json,os,re,threading,time,webbrowser
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse,parse_qs
from PIL import Image
import numpy as np
from dataset import nano_prompt,store_nano_image,likely_buildings,DATA,CLASSES,IGNORE,SIZE,Z,MODEL,records,template,mosaic,sample_positions,annotate,atomic_json,write_png,save_mask,prepare_legend,reset_legacy,HELIUM,LITE,TEACHERS,candidate_exists,migrate_nano_candidates,annotate_helium,SAM31,SAM31_RATE,sam31_prompts,annotate_sam31,resolve_sam31_prompts

HERE=Path(__file__).parent
LOCK=threading.RLock()
STOP=threading.Event()
STATE={'running':False,'phase':'idle','message':'Bereit','logs':[],'history':[]}
try:
    water_history=DATA/'models-focus-water'/'history.json'
    STATE['history']=json.loads((water_history if water_history.exists() else DATA/'models-focus'/'history.json').read_text());STATE['metric_classes']=[CLASSES[i] for i in ((0,3,2,6,4,1) if water_history.exists() else (0,3,2,6,4))]+[('other','Andere bekannte Fläche','#B8B8B8')]
except (OSError,ValueError):pass

# Read lightweight specialist metadata without loading PyTorch or any model.
TRAIN_TARGETS={'all':(0,3,2,6,4,1),'building':(0,),'water':(1,),'road':(6,7),'land':(3,2,4,5)}
def model_overview(architecture='unet'):
    result={}
    for target,ids in TRAIN_TARGETS.items():
        directory=DATA/'models-focus-water' if target=='all' else DATA/'models-specialists'/target
        if architecture=='segformer':directory=DATA/'models-segformer-b2'/target
        if architecture=='unet' and target=='all' and not (directory/'history.json').exists() and not (directory/'best.pt').exists():
            directory=DATA/'models-focus';ids=(0,3,2,6,4)
        ready=(directory/'best.pt').exists() or (architecture=='unet' and target=='all' and ((DATA/'models-focus'/'best.pt').exists() or (DATA/'models'/'best.pt').exists()))
        try:history=json.loads((directory/'history.json').read_text())
        except (OSError,ValueError):history=[]
        try:split=json.loads((directory/'split.json').read_text())
        except (OSError,ValueError):split={}
        result[target]={'ready':ready,'history':history,'metric_classes':[CLASSES[i] for i in ids]+[('other','Andere bekannte Fläche','#B8B8B8')],'train_count':len(split.get('training',[])),'val_count':len(split.get('validation',[])),'split':split.get('kind'),'source':split.get('source')}
    return result

def emit(**kw):
    with LOCK:STATE.update(kw,updated=time.time())
def log(message):
    with LOCK:
        STATE['logs']=(STATE['logs']+[{'time':time.strftime('%H:%M:%S'),'text':str(message)[:400]}])[-100:]
        STATE['message']=str(message)[:400];STATE['updated']=time.time()
def read_meta(d):
    try:return json.loads((d/'meta.json').read_text())
    except (OSError,ValueError):return {}
def decode_image(s,max_size=15_000_000):
    raw=base64.b64decode(s.split(',',1)[-1],validate=True)
    if len(raw)>max_size:raise ValueError('Bild zu groß.')
    im=Image.open(io.BytesIO(raw))
    if im.width*im.height>20_000_000:raise ValueError('Maximal 20 Megapixel.')
    return raw,im.convert('RGB'),im.format
def sample_dir(s):
    if s in ('inference','live-preview'):return DATA/s
    if not re.fullmatch(r'z18-\d+-\d+',s):raise ValueError('Ungültige Kachel-ID.')
    return DATA/'samples'/s
def sampling_seed(o):
    import secrets
    seed=o.get('seed')
    return secrets.randbits(32) if seed is None or seed=='' else int(seed)

def file_rev(path):
    try:return path.stat().st_mtime_ns
    except OSError:return 0

def preview_history():
    try:return {str(v) for v in json.loads((DATA/'random-preview-history.json').read_text()) if re.fullmatch(r'z18-\d+-\d+',str(v))}
    except (OSError,ValueError,TypeError):return set()

def download_originals(o):
    count=int(o.get('count',1))
    bounds=list(map(float,o.get('bounds',[9,47.2,13.85,50.6])))
    if not 1<=count<=2000:raise ValueError('Anzahl 1–2000.')
    if len(bounds)!=4 or not (8<=bounds[0]<bounds[2]<=15 and 46<=bounds[1]<bounds[3]<=52):raise ValueError('Ungültiger Ausschnitt in Bayern.')
    url=template();done=0;attempts=0;errors=0
    emit(phase='download',target=count,completed=0,attempts=0,spent=0,current_id=None,message='Originalkarten werden geladen (ohne KI).')
    for x,y in sample_positions(bounds,o.get('mode','random'),sampling_seed(o)):
        if STOP.is_set() or done>=count:break
        sid=f'z{Z}-{x}-{y}';d=sample_dir(sid)
        if (d/'map.png').exists() and (d/'meta.json').exists():continue
        attempts+=1
        if attempts>max(100,count*10):break
        try:
            if not (d/'map.png').exists():
                im=mosaic(url,x,y)
                if im is None:continue
                if o.get('mode') in ('cities','villages') and not likely_buildings(im):continue
                write_png(d/'map.png',im)
            meta=read_meta(d);meta.update(x=x,y=y,z=Z,created=meta.get('created',time.time()),status=meta.get('status','pending'))
            atomic_json(d/'meta.json',meta)
            done+=1;errors=0
            emit(current_id=sid,completed=done,attempts=attempts,message=f'Originalkarte {done}/{count} gespeichert')
        except Exception:
            errors+=1
            if errors>=10:raise RuntimeError('Kachelquelle wiederholt nicht erreichbar.')
    emit(phase='stopped' if STOP.is_set() else 'done',message=f'{done} neue Originalkarten gespeichert – keine KI-Kosten.')

def collect(o):
    teacher=o.get('teacher',MODEL)
    is_meta=teacher==SAM31
    key=o.get('key') or (os.environ.get('MODEL_API_KEY') if is_meta else os.environ.get('GEMINI_API_KEY') or os.environ.get('GOOGLE_API_KEY'))
    if not key:raise ValueError(('Meta' if is_meta else 'Gemini')+' API-Key fehlt.')
    buildings_only=bool(o.get('buildings_only',True))
    threshold=float(o.get('sam_threshold',.5))
    if is_meta:resolve_sam31_prompts(buildings_only,o.get('sam_prompts'))
    if is_meta and not .1<=threshold<=.95:raise ValueError('SAM-Schwelle 0,1–0,95.')
    if o.get('rights') is not True:raise ValueError('Erlaubnis zur Übermittlung und Nutzung als Trainingsdaten bestätigen.')
    if teacher not in TEACHERS:raise ValueError('Modell nicht verfügbar; Gemini 2.5 Flash wird zu Flash-Lite umgeleitet.')
    total=int(o.get('count',50));budget=float(o.get('budget',2))
    bounds=[9,47.2,13.85,50.6] if o.get('action')=='process' else list(map(float,o.get('bounds',[9,47.2,13.85,50.6])))
    if len(bounds)!=4 or not (8<=bounds[0]<bounds[2]<=15 and 46<=bounds[1]<bounds[3]<=52):raise ValueError('Ungültiger Ausschnitt in Bayern (West, Süd, Ost, Nord).')
    if not 1<=total<=2000 or not (.005 if is_meta else .02)<=budget<=100:raise ValueError('Ziel 1–2000, gültiges Budget bis 100 USD.')
    legend=None
    if not is_meta and o.get('legend'):
        raw=base64.b64decode(o['legend'].split(',',1)[-1],validate=True)
        if len(raw)>5_000_000:raise ValueError('Legende maximal 5 MB.')
        if raw.startswith(b'%PDF-'):
            legend=(raw,'application/pdf')
        else:
            raw,im,fmt=decode_image(o['legend'],5_000_000)
            if fmt not in ('PNG','JPEG'):raise ValueError('Legende als PDF, PNG oder JPEG.')
            legend=(raw,'image/png' if fmt=='PNG' else 'image/jpeg')
    pages=[] if is_meta else prepare_legend(legend,False)
    max_tokens=int(o.get('max_tokens',0))
    if max_tokens not in (0,4096,8192,16384,32768):raise ValueError('Ungültiges Ausgabelimit.')
    chosen=o.get('id');stored_only=o.get('action')=='process';force=bool(chosen and o.get('force'))
    if chosen:
        row=next((r for r in records() if r['id']==chosen),None)
        if not row:raise ValueError('Bitte eine gespeicherte Originalkachel auswählen.')
        if candidate_exists(sample_dir(chosen),teacher) and not force:raise ValueError('Dieses Modell hat die Kachel bereits annotiert. Ergebnis in der Vorschau auswählen.')
        xset=[(row['x'],row['y'])]
    elif stored_only:
        rows=[r for r in records() if not candidate_exists(sample_dir(r['id']),teacher)]
        if not rows:raise ValueError('Keine unverarbeiteten Originalkarten für dieses Modell.')
        xset=[(r['x'],r['y']) for r in rows[:total]]
    else:
        xset=sample_positions(bounds,o.get('mode','random'),sampling_seed(o))
    cost=0.;done=0;skips=0;errors=0;attempts=0
    valid=sum(candidate_exists(sample_dir(r['id']),teacher) for r in records())
    if chosen or stored_only:
        valid=0;total=len(xset)
    url=None if chosen or stored_only else template()
    emit(phase='collect',target=total,completed=valid,spent=0,budget=budget,current_id=None,attempts=0,cache_status=teacher+': direkte Bildreferenz; kein expliziter Cache',cached_tokens=0)
    if stored_only and not chosen:
        from concurrent.futures import ThreadPoolExecutor,wait,FIRST_COMPLETED
        workers=max(1,min(20,int(o.get('parallel',5))))
        observed=[float(r.get('last_request_cost_usd',0)) for r in records() if r.get('last_request_model')==teacher]
        reserve=SAM31_RATE*len(resolve_sam31_prompts(buildings_only,o.get('sam_prompts'))) if is_meta else .06 if teacher==MODEL else .0075+(max_tokens or 8192)*7.5/1e6
        reserve=max(reserve,max(observed,default=0))
        def process_tile(x,y):
            sid=f'z{Z}-{x}-{y}';d=sample_dir(sid);meta=read_meta(d)
            before=float(meta.get('cost_usd',0));ok=False;error=None
            try:
                if is_meta:ok=bool(annotate_sam31(key,d,buildings_only,threshold,log,STOP,o.get('sam_prompts')))
                else:
                    annotate(key,d,pages,lambda msg:log(f'{sid}: {msg}')) if teacher==MODEL else annotate_helium(key,d,pages,teacher,max_tokens)
                    ok=True
                if ok and meta.get('reviewed'):
                    info=read_meta(d);pending=set(info.get('pending_teacher_candidates',[]));pending.add(teacher);info['pending_teacher_candidates']=sorted(pending);atomic_json(d/'meta.json',info)
            except Exception as exc:
                error=str(exc)[:200] if isinstance(exc,(ValueError,RuntimeError)) else type(exc).__name__
                error=error.replace(key,'[API-key]')
                info=read_meta(d);info['error']=type(exc).__name__
                if info.get('status') not in ('annotated','reviewed'):info['status']='failed'
                atomic_json(d/'meta.json',info)
            return sid,ok,error,max(0,float(read_meta(d).get('cost_usd',0))-before)
        queue=iter(xset);active=set();exhausted=False;budget_stop=False
        with ThreadPoolExecutor(max_workers=workers) as pool:
            while active or not exhausted:
                while not exhausted and not STOP.is_set() and len(active)<workers:
                    if cost+(len(active)+1)*reserve>budget+1e-9:
                        budget_stop=True;break
                    try:x,y=next(queue)
                    except StopIteration:exhausted=True;break
                    active.add(pool.submit(process_tile,x,y));attempts+=1;budget_stop=False
                emit(attempts=attempts,message=f'{len(active)} parallele Anfragen · {done}/{total} fertig · {errors} Fehler')
                if not active:break
                finished,active=wait(active,return_when=FIRST_COMPLETED)
                for future in finished:
                    sid,ok,error,spent=future.result();cost+=spent
                    if ok:done+=1;valid+=1;log(f'Maske {done}/{total} gespeichert: {sid}')
                    else:errors+=1;log(f'{sid}: {error or "Angehalten"} – keine automatische Wiederholung')
                    emit(current_id=sid,completed=valid,spent=cost,new_samples=done,skipped=errors)
        reason=' · Budgetreserve erreicht' if budget_stop and attempts<total else ''
        emit(message=f'{done}/{total} Masken, {errors} Fehler, geschätzt ${cost:.3f}'+reason,phase='stopped' if STOP.is_set() or reason else 'done')
        return valid
    try:
        for x,y in xset:
            if STOP.is_set() or valid>=total:break
            if attempts>=max(100,total*8):log('Versuchslimit erreicht.');break
            if cost+(SAM31_RATE*len(resolve_sam31_prompts(buildings_only,o.get('sam_prompts'))) if is_meta else .02 if teacher==LITE and max_tokens==4096 else .035 if teacher==LITE else .06 if max_tokens==4096 or teacher==MODEL else .09)>budget+1e-9:log('Geschätztes Budget erreicht; keine neue Anfrage.');break
            sid=f'z{Z}-{x}-{y}';d=sample_dir(sid);meta=read_meta(d)
            if candidate_exists(d,teacher) and not force:continue
            attempts+=1;emit(attempts=attempts)
            try:
                if not (d/'map.png').exists():
                    im=mosaic(url,x,y)
                    if im is None:skips+=1;emit(skipped=skips);continue
                    write_png(d/'map.png',im)
                meta.update(x=x,y=y,z=Z,created=meta.get('created',time.time()))
                if meta.get('status') not in ('annotated','reviewed'):meta['status']='pending'
                atomic_json(d/'meta.json',meta)
            except Exception:
                errors+=1;skips+=1;emit(skipped=skips)
                if errors>=10:raise RuntimeError('Kachelquelle wiederholt nicht erreichbar.')
                continue
            emit(current_id=sid,message=f'{teacher} annotiert {valid+1}/{total} – {sid}')
            before=float(meta.get('cost_usd',0))
            try:
                if is_meta:
                    if not annotate_sam31(key,d,buildings_only,threshold,log,STOP,o.get('sam_prompts')):break
                else:
                    annotate(key,d,pages,lambda msg:log(f'{sid}: {msg}')) if teacher==MODEL else annotate_helium(key,d,pages,teacher,max_tokens)
                    if teacher in (HELIUM,LITE):
                        diag=read_meta(d).get('contour_diagnostics',{})
                        for name,display,_ in CLASSES:
                            v=diag.get(name,{})
                            log(f"{display}: {v.get('received',0)} geliefert, {v.get('accepted',0)} akzeptiert, {v.get('pixels',0)*100/(SIZE*SIZE):.1f}% Fläche")

                if meta.get('reviewed'):
                    info=read_meta(d);pending=set(info.get('pending_teacher_candidates',[]));pending.add(teacher);info['pending_teacher_candidates']=sorted(pending);atomic_json(d/'meta.json',info)
                valid+=1;done+=1;errors=0
                log(f'Maske {valid}/{total} gespeichert: {sid}')
            except Exception as exc:
                info=read_meta(d);info['error']=type(exc).__name__
                if info.get('status') not in ('annotated','reviewed'):info['status']='failed'
                atomic_json(d/'meta.json',info)
                errors+=1;log(f'{sid}: Annotation fehlgeschlagen: {str(exc)[:200] if isinstance(exc,(ValueError,RuntimeError)) else type(exc).__name__}')
            finally:
                cost+=max(0,float(read_meta(d).get('cost_usd',0))-before)
                emit(completed=valid,spent=cost,skipped=skips,new_samples=done)
            if errors:raise RuntimeError('Annotation fehlgeschlagen; gestoppt, keine weiteren kostenpflichtigen Versuche. Details im Live-Protokoll.')
            if STOP.wait(.15):break
    finally:
        pass
    emit(message=f'{done} neue Masken, geschätzt ${cost:.3f}.',phase='stopped' if STOP.is_set() else 'done')
    return valid

def job(o):
    try:
        mode=o['action']
        if mode=='download':download_originals(o)
        if mode in ('collect','auto','process'):collect(o)
        if not STOP.is_set() and mode in ('train','auto'):
            epochs=int(o.get('epochs',80));batch=int(o.get('batch',1))
            if not 1<=epochs<=200 or batch not in (1,2,4):raise ValueError('Ungültige Trainingsparameter.')
            from model import train
            train(epochs,batch,bool(o.get('resume',True)),emit,STOP,o)
        if mode=='sam':
            all_rows=records()
            available={r['id'] for r in all_rows}
            if o.get('id'):
                if o['id'] not in available:raise ValueError('Bitte eine gespeicherte Originalkachel auswählen.')
                ids=[o['id']]
            else:
                count=max(1,min(2000,int(o.get('count',1))))
                ids=[r['id'] for r in all_rows if not r.get('sam_complete')][:count]
            if not ids:raise ValueError('Keine passenden Originalkacheln vorhanden; für einen erneuten Test eine Kachel auswählen.')
            threshold=float(o.get('sam_threshold',.5))
            if not .1<=threshold<=.95:raise ValueError('SAM-Schwelle 0,1–0,95.')
            from sam_local import run
            run(ids,bool(o.get('buildings_only',True)),threshold,emit,STOP)
        if mode in ('predict','predict-tile','predict-new'):
            d=DATA/'inference'
            label='Eigenes Kartenbild'
            sid=None
            for name in ('map.png','colors.png','mask.png'):(d/name).unlink(missing_ok=True)
            emit(phase='predict',inference_ready=False,inference_label='Neue Karte wird gesucht …' if mode=='predict-new' else 'Originalkarte wird geladen …',message='Vorhersage wird vorbereitet …',batch=0,batches=1)
            if mode=='predict':
                _,im,_=decode_image(o['image'])
            elif mode=='predict-tile':
                sid=o['id']
                if not any(r['id']==sid for r in records()):raise ValueError('Bitte eine Originalkarte auswählen.')
                im=Image.open(sample_dir(sid)/'map.png').convert('RGB');label=sid+' · gespeicherte Kachel'
            else:
                from model import new_maps
                emit(phase='predict',message='Suche neue, unbekannte Originalkarte …')
                known={(r['x'],r['y']) for r in records()}
                for previous in (STATE.get('last_random_id'),STATE.get('live_id')):
                    if previous:
                        _,x,y=previous.split('-');known.add((int(x),int(y)))
                seen=preview_history()
                for old_id in seen:
                    _,x,y=old_id.split('-');known.add((int(x),int(y)))
                result=next(new_maps(o,STOP,known),None)
                if STOP.is_set():emit(phase='stopped',message='Angehalten.');return
                if result is None:raise ValueError('Keine neue Karte gefunden. Bitte Ausschnitt oder Kartenauswahl ändern.')
                sid,im=result;label=sid+' · neue, nicht trainierte Kachel';emit(last_random_id=sid)
                seen.add(sid);atomic_json(DATA/'random-preview-history.json',sorted(seen))
            write_png(d/'map.png',im);emit(inference_label=label,inference_ready=True)
            for name in ('colors.png','mask.png'):
                (d/name).unlink(missing_ok=True)
            from model import predict
            predict(im,emit,STOP,d,o.get('prediction_target','all'),o.get('prediction_architecture','unet'))
            if mode=='predict-tile' and not STOP.is_set() and (d/'colors.png').exists():
                dest=sample_dir(sid)
                with Image.open(d/'colors.png') as result_image:write_png(dest/'prediction.png',result_image.convert('RGB'))
                meta=read_meta(dest);meta['prediction_model']=STATE.get('prediction_model');atomic_json(dest/'meta.json',meta)
                emit(prediction_sample=sid)
        if STOP.is_set():emit(phase='stopped',message='Angehalten.')
        elif STATE['phase'] not in ('done','stopped'):emit(phase='done',message='Abgeschlossen.')
    except Exception as exc:
        # Never log provider errors containing credentials or raw request data.
        msg=str(exc) if isinstance(exc,(ValueError,RuntimeError)) else type(exc).__name__
        key=o.get('key') or (os.environ.get('MODEL_API_KEY','') if o.get('teacher')==SAM31 else os.environ.get('GEMINI_API_KEY',''))
        if key:msg=msg.replace(key,'[API-key]')
        emit(phase='error',message=msg[:450]);log(msg[:450])
    finally:emit(running=False)

class HTTP(BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def send(self,data,typ='application/json',code=200):
        if not isinstance(data,bytes):data=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(code);self.send_header('Content-Type',typ);self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def do_GET(self):
        path=urlparse(self.path)
        try:
            if path.path=='/':return self.send((HERE/'index.html').read_bytes(),'text/html; charset=utf-8')
            if path.path=='/api/nano-prompt':return self.send({'prompt':nano_prompt()})
            if path.path=='/api/state':
                with LOCK:s=dict(STATE)
                r=records()
                for item in r:
                    d=sample_dir(item['id'])
                    item['prediction_rev']=file_rev(d/'prediction.png');item['has_prediction']=bool(item['prediction_rev'])
                    item['has_sam']=(d/'sam.png').exists()
                    item['sam_rev']=(d/'sam.png').stat().st_mtime_ns if item['has_sam'] else 0
                    item['has_gemini_backup']=(d/'gemini-colors.png').exists()
                    item['has_gemini_raw']=(d/'gemini-raw.png').exists()
                    item['has_sam31_preview']=(d/'sam31-preview.png').exists()
                    item['teachers']=[m for m in TEACHERS if candidate_exists(d,m)]
                s.update(samples=r,classes=CLASSES,model=MODEL,local_models=model_overview(),local_models_segformer=model_overview('segformer'),has_model=(DATA/'models-focus-water'/'best.pt').exists() or (DATA/'models-focus'/'best.pt').exists() or (DATA/'models'/'best.pt').exists(),has_focus_model=(DATA/'models-focus-water'/'best.pt').exists() or (DATA/'models-focus'/'best.pt').exists(),has_inference=bool(file_rev(DATA/'inference'/'colors.png')) and s.get('inference_ready',True),has_inference_map=bool(file_rev(DATA/'inference'/'map.png')) and s.get('inference_ready',True),inference_map_rev=file_rev(DATA/'inference'/'map.png'),inference_rev=file_rev(DATA/'inference'/'colors.png'),total_cost=sum(r.get('cost_usd',0) for r in r),has_key=bool(os.environ.get('GEMINI_API_KEY') or os.environ.get('GOOGLE_API_KEY')),has_meta_key=bool(os.environ.get('MODEL_API_KEY')))
                return self.send(s)
            if path.path=='/api/mask':
                sid=parse_qs(path.query)['id'][0];a=np.array(Image.open(sample_dir(sid)/'mask.png'),dtype=np.uint8)
                return self.send({'data':base64.b64encode(a.tobytes()).decode()})
            if path.path.startswith('/file/'):
                _,_,sid,name=path.path.split('/')
                if name not in ('map.png','colors.png','mask.png','prediction.png','sam.png','sam-mask.png','gemini-colors.png','gemini-raw.png','nano-colors.png','helium-colors.png','lite-colors.png','sam31-colors.png','sam31-preview.png'):raise ValueError('Datei nicht verfügbar.')
                return self.send((sample_dir(sid)/name).read_bytes(),'image/png')
            self.send({'error':'Nicht gefunden'},code=404)
        except (OSError,ValueError,KeyError):self.send({'error':'Datei nicht verfügbar'},code=404)
    def do_POST(self):
        try:
            # No remote origin requests or non-JSON form submissions.
            origin=self.headers.get('Origin')
            host=self.headers.get('Host','')
            if origin and origin not in ('http://'+host,):return self.send({'error':'Fremder Ursprung'},code=403)
            if self.headers.get('Content-Type','').split(';')[0]!='application/json':raise ValueError('JSON erforderlich.')
            n=int(self.headers.get('Content-Length',0))
            if not 0<n<=25_000_000:raise ValueError('Anfrage zu groß.')
            o=json.loads(self.rfile.read(n))
            if self.path=='/api/legend-preview':
                raw=base64.b64decode(o['legend'].split(',',1)[-1],validate=True)
                if len(raw)>5_000_000:raise ValueError('Legende maximal 5 MB.')
                if raw.startswith(b'%PDF-'):mime='application/pdf'
                else:
                    _,_,fmt=decode_image(o['legend'],5_000_000)
                    if fmt not in ('PNG','JPEG'):raise ValueError('Legende als PDF, PNG oder JPEG.')
                    mime='image/png' if fmt=='PNG' else 'image/jpeg'
                pages=prepare_legend((raw,mime),False)
                return self.send({'images':['data:'+m+';base64,'+base64.b64encode(b).decode('ascii') for b,m in pages]})
            if self.path=='/api/stop':
                STOP.set();log('Stop angefordert – laufender Schritt wird beendet.');return self.send({'ok':True})
            with LOCK:
                if STATE['running']:raise ValueError('Es läuft bereits ein Auftrag.')
                if self.path=='/api/import-nano':
                    sid=o['id'];d=sample_dir(sid)
                    if sid in ('inference','live-preview') or not (d/'meta.json').is_file() or not (d/'map.png').is_file():
                        raise ValueError('Bitte eine gespeicherte Originalkachel auswählen.')
                    if candidate_exists(d,MODEL) and o.get('replace') is not True:
                        raise ValueError('Für diese Kachel gibt es bereits eine Nano-Banana-Maske.')
                    raw=base64.b64decode(o['image'].split(',',1)[-1],validate=True)
                    if len(raw)>15_000_000:raise ValueError('Bildmaske maximal 15 MB.')
                    coverage=store_nano_image(d,raw,source='gemini-chat')
                    a=np.array(Image.open(d/'nano-mask.png'),dtype=np.uint8)
                    save_mask(d,a,reviewed=True)
                    meta=read_meta(d);meta.update(active_teacher_model=MODEL,sam_approved=False)
                    meta['pending_teacher_candidates']=[v for v in meta.get('pending_teacher_candidates',[]) if v!=MODEL]
                    atomic_json(d/'meta.json',meta)
                    log(f'{sid}: Bildmaske aus Gemini-Chat importiert ({coverage:.1%} bekannte Pixel). Keine API-Anfrage.')
                    return self.send({'ok':True,'coverage':coverage})
                if self.path=='/api/delete-tile':
                    import shutil
                    sid=o['id']
                    if sid in ('inference','live-preview'):raise ValueError('Keine Originalkachel.')
                    d=sample_dir(sid)
                    if not (d/'meta.json').exists():raise ValueError('Kachel nicht gefunden.')
                    shutil.rmtree(d)
                    if STATE.get('current_id')==sid:STATE['current_id']=None
                    if STATE.get('preview_id')==sid:STATE['preview_id']=None
                    log('Kachel entfernt: '+sid)
                    return self.send({'ok':True})
                if self.path=='/api/transform-helium':
                    from dataset import save_candidate
                    d=sample_dir(o['id']);meta=read_meta(d)
                    if not candidate_exists(d,HELIUM):raise ValueError('Keine Helium-Maske.')
                    active=meta.get('reviewed') and meta.get('active_teacher_model')==HELIUM and not meta.get('sam_approved') and HELIUM not in meta.get('pending_teacher_candidates',[])
                    a=np.array(Image.open(d/('mask.png' if active else 'helium-mask.png')),dtype=np.uint8)
                    op=o.get('operation')
                    if op=='left':a=np.rot90(a,1)
                    elif op=='right':a=np.rot90(a,-1)
                    elif op=='horizontal':a=np.fliplr(a)
                    elif op=='vertical':a=np.flipud(a)
                    else:raise ValueError('Unbekannte Transformation.')
                    if active:save_mask(d,a.copy(),reviewed=False)
                    save_candidate(d,a.copy(),HELIUM)
                    meta=read_meta(d)
                    wheels=meta.get('helium_mill_wheels',[])
                    for w in wheels:
                        x,y=w['x'],w['y']
                        w['x'],w['y']={'left':(y,1000-x),'right':(1000-y,x),'horizontal':(1000-x,y),'vertical':(x,1000-y)}[op]
                        w['reviewed']=False
                    if wheels:
                        atomic_json(d/'helium-mill-wheels.json',{'coordinate_system':'xy_normalized_1000','features':wheels})
                    meta['helium_mill_wheels']=wheels
                    if active:meta['reviewed']=False
                    meta['updated']=time.time();atomic_json(d/'meta.json',meta)
                    return self.send({'ok':True})
                if self.path=='/api/approve-teacher':
                    d=sample_dir(o['id']);teacher=o.get('teacher')
                    if teacher not in TEACHERS or not candidate_exists(d,teacher):raise ValueError('Keine fertige Kandidatenmaske.')
                    a=np.array(Image.open(d/(TEACHERS[teacher]+'-mask.png')),dtype=np.uint8)
                    if teacher==SAM31 and not np.any(a!=IGNORE):raise ValueError('Keine erkannten Pixel; diese Maske ist kein Trainingsbeispiel.')
                    save_mask(d,a,reviewed=True);meta=read_meta(d);meta.update(active_teacher_model=teacher,sam_approved=False);meta['pending_teacher_candidates']=[m for m in meta.get('pending_teacher_candidates',[]) if m!=teacher];atomic_json(d/'meta.json',meta)
                    log(f'Geprüfte Maske übernommen: {teacher}')
                    return self.send({'ok':True})
                if self.path=='/api/approve-sam':
                    d=sample_dir(o['id']);meta=read_meta(d)
                    if not meta.get('sam_complete'):raise ValueError('SAM-Kandidat ist noch nicht fertig.')
                    a=np.array(Image.open(d/'sam-mask.png'),dtype=np.uint8)
                    if (a!=IGNORE).mean()<=.01:raise ValueError('SAM hat zu wenig erkannt.')
                    if (d/'colors.png').exists() and not (d/'gemini-colors.png').exists() and not meta.get('sam_approved'):
                        import shutil
                        shutil.copy2(d/'colors.png',d/'gemini-colors.png')
                        shutil.copy2(d/'mask.png',d/'gemini-mask.png')
                    save_mask(d,a,reviewed=True)
                    meta=read_meta(d);meta['sam_approved']=True;atomic_json(d/'meta.json',meta)
                    log(f"SAM-Maske geprüft und übernommen: {o['id']}")
                    return self.send({'ok':True})
                if self.path=='/api/review':
                    d=sample_dir(o['id']);a=np.frombuffer(base64.b64decode(o['mask'],validate=True),dtype=np.uint8).reshape((SIZE,SIZE))
                    save_mask(d,a,reviewed=True);log(f"Maske geprüft: {o['id']}");return self.send({'ok':True})
                if self.path!='/api/start' or o.get('action') not in ('collect','auto','train','predict','predict-tile','predict-new','sam','download','process'):raise ValueError('Unbekannter Auftrag.')
                if o['action'] in ('collect','auto','process') and o.get('rights') is not True:raise ValueError('Bitte zuerst die Nutzungsberechtigung bestätigen.')
                if o.get('architecture','unet') not in ('unet','segformer') or o.get('prediction_architecture','unet') not in ('unet','segformer'):raise ValueError('Ungültige Modellarchitektur.')
                STOP.clear();
                if o['action'] in ('train','auto'):
                    if o.get('training_target','all') not in TRAIN_TARGETS:raise ValueError('Ungültiges Trainingsziel.')
                    STATE.update(training_target=o.get('training_target','all'),architecture=o.get('architecture','unet'),live_id=None,live_rev=None,live_epoch=None,live_note='Warte auf die erste neue Karte …',class_distribution=None,history=[],metric_classes=None,best_miou=None,split=None)
                if o['action'] in ('predict','predict-tile','predict-new') and o.get('prediction_target','all') not in (*TRAIN_TARGETS,'ensemble'):raise ValueError('Ungültiges Vorhersagemodell.')
                if o['action'] in ('predict','predict-tile','predict-new'):STATE.update(inference_ready=False,prediction_sample=None,inference_label='Vorhersage wird vorbereitet …')
                STATE.update(requested_action=o['action'],running=True,phase='starting',message='Startet …',started=time.time(),current_id=None,preview_id=None,prediction=False,prediction_model=None,epoch=0,batch=0,batches=0,metrics=None,train_loss=None,spent=0,completed=0,target=0,skipped=0,attempts=0)
                threading.Thread(target=job,args=(o,),daemon=True).start()
            self.send({'ok':True})
        except (ValueError,KeyError,OSError) as exc:self.send({'error':str(exc)[:300]},code=400)

if __name__=='__main__':
    DATA.mkdir(parents=True,exist_ok=True)
    removed=reset_legacy()
    migrate_nano_candidates()
    if removed:log(f'{removed} alte Gemini-Masken entfernt; Originalkarten und SAM bleiben erhalten.')
    port=int(os.environ.get('HISTORICAL_TRAINING_PORT','8766'))
    server=ThreadingHTTPServer(('127.0.0.1',port),HTTP)
    url=f'http://127.0.0.1:{port}/';print(f'Trainingsstudio: {url}',flush=True)
    if os.environ.get('NO_BROWSER')!='1':threading.Timer(.6,lambda:webbrowser.open(url)).start()
    try:server.serve_forever()
    except KeyboardInterrupt:STOP.set();server.server_close()


