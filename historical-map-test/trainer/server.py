"""Loopback-only training dashboard; no Gemini call until explicitly started."""
import base64,io,json,os,re,threading,time,webbrowser
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse,parse_qs
from PIL import Image
import numpy as np
from dataset import DATA,CLASSES,IGNORE,SIZE,Z,MODEL,records,template,mosaic,sample_positions,annotate,atomic_json,write_png,save_mask

HERE=Path(__file__).parent
LOCK=threading.RLock()
STOP=threading.Event()
STATE={'running':False,'phase':'idle','message':'Bereit','logs':[],'history':[]}
try:STATE['history']=json.loads((DATA/'history.json').read_text())
except (OSError,ValueError):pass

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
    if s=='inference':return DATA/'inference'
    if not re.fullmatch(r'z18-\d+-\d+',s):raise ValueError('Ungültige Kachel-ID.')
    return DATA/'samples'/s
def collect(o):
    from google import genai
    from google.genai import types
    key=o.get('key') or os.environ.get('GEMINI_API_KEY') or os.environ.get('GOOGLE_API_KEY')
    if not key:raise ValueError('Gemini API-Key fehlt.')
    if o.get('rights') is not True:raise ValueError('Erlaubnis zur Übermittlung und Nutzung als Trainingsdaten bestätigen.')
    total=int(o.get('count',50));budget=float(o.get('budget',2))
    bounds=list(map(float,o.get('bounds',[9,47.2,13.85,50.6])))
    if len(bounds)!=4 or not (8<=bounds[0]<bounds[2]<=15 and 46<=bounds[1]<bounds[3]<=52):raise ValueError('Ungültiger Ausschnitt in Bayern (West, Süd, Ost, Nord).')
    if not 1<=total<=2000 or not .02<=budget<=100:raise ValueError('Ziel 1–2000, Budget 0,02–100 USD.')
    legend=None
    if o.get('legend'):
        raw=base64.b64decode(o['legend'].split(',',1)[-1],validate=True)
        if len(raw)>5_000_000:raise ValueError('Legende maximal 5 MB.')
        if raw.startswith(b'%PDF-'):
            legend=(raw,'application/pdf')
        else:
            raw,im,fmt=decode_image(o['legend'],5_000_000)
            if fmt not in ('PNG','JPEG'):raise ValueError('Legende als PDF, PNG oder JPEG.')
            legend=(raw,'image/png' if fmt=='PNG' else 'image/jpeg')
    client=genai.Client(api_key=key,http_options=types.HttpOptions(timeout=120000))
    # Count only valid labels inside the selected window, not skipped failed requests.
    xset=sample_positions(bounds,o.get('mode','random'),int(o.get('seed',2027)))
    cost=0.;done=0;skips=0;errors=0;attempts=0
    url=template();emit(phase='collect',target=total,completed=0,spent=0,budget=budget,current_id=None,attempts=0)
    # Existing labels count toward global goal; no repeated bill for existing tiles.
    valid=sum(r.get('status') in ('annotated','reviewed') for r in records())
    emit(completed=valid,cache_status='Nicht benötigt',cached_tokens=0)
    cache=None
    try:
        if legend and o.get('cache',True) and total-valid>=10:
            from dataset import legend_context
            try:
                log('Gemini-Kontextcache wird erstellt …')
                c=client.caches.create(model=MODEL,config=types.CreateCachedContentConfig(contents=[types.Content(role='user',parts=[types.Part.from_text(text=p) if isinstance(p,str) else p for p in legend_context(legend)])],ttl='3600s'))
                cache=c.name
                emit(cache_status='Aktiv (1 Stunde)')
            except Exception:
                emit(cache_status='Nicht verfügbar – direkte Übermittlung')
                log('Cache nicht verfügbar (z.B. Mindesttokenzahl); normale Annotation läuft weiter.')
        for x,y in xset:
            if STOP.is_set() or valid>=total:break
            if attempts>=max(100,total*8):log('Versuchslimit erreicht.');break
            if cost+.02>budget:log('Geschätztes Budget erreicht; keine neue Anfrage.');break
            sid=f'z{Z}-{x}-{y}';d=sample_dir(sid);meta=read_meta(d)
            if meta.get('status') in ('annotated','reviewed') and (d/'mask.png').exists():continue
            attempts+=1;emit(attempts=attempts)
            try:
                if not (d/'map.png').exists():
                    im=mosaic(url,x,y)
                    if im is None:skips+=1;emit(skipped=skips);continue
                    write_png(d/'map.png',im)
                meta.update(x=x,y=y,z=Z,created=meta.get('created',time.time()),status='pending')
                atomic_json(d/'meta.json',meta)
            except Exception:
                errors+=1;skips+=1;emit(skipped=skips)
                if errors>=10:raise RuntimeError('Kachelquelle wiederholt nicht erreichbar.')
                continue
            emit(current_id=sid,message=f'Gemini annotiert {valid+1}/{total} – {sid}')
            before=float(meta.get('cost_usd',0))
            try:
                try:
                    annotate(client,d,legend,cache)
                except Exception as exc:
                    if not cache or not any(v in str(exc).lower() for v in ('cached_content','cached content','cache expired','cache not found')):raise
                    cache=None
                    emit(cache_status='Cache abgelaufen – direkte Übermittlung')
                    annotate(client,d,legend)
                valid+=1;done+=1;errors=0
                emit(cached_tokens=sum(r.get('cached_tokens',0) for r in records()))
                log(f'Maske {valid}/{total} gespeichert: {sid}')
            except Exception as exc:
                info=read_meta(d);info.update(status='failed',error=type(exc).__name__);atomic_json(d/'meta.json',info)
                errors+=1;log(f'{sid}: Annotation fehlgeschlagen ({type(exc).__name__}).')
            finally:
                cost+=max(0,float(read_meta(d).get('cost_usd',0))-before)
                emit(completed=valid,spent=cost,skipped=skips,new_samples=done)
            if errors>=3:raise RuntimeError('Drei fehlerhafte Annotationen in Folge. API-Key, Kontingent oder Modell prüfen.')
            if STOP.wait(.15):break
    finally:
        if cache:
            try:client.caches.delete(name=cache)
            except Exception:pass
        client.close()
    emit(message=f'{done} neue Masken, geschätzt ${cost:.3f}.',phase='stopped' if STOP.is_set() else 'done')
    return valid

def job(o):
    try:
        mode=o['action']
        if mode in ('collect','auto'):collect(o)
        if not STOP.is_set() and mode in ('train','auto'):
            epochs=int(o.get('epochs',20));batch=int(o.get('batch',1))
            if not 1<=epochs<=200 or batch not in (1,2,4):raise ValueError('Ungültige Trainingsparameter.')
            from model import train
            train(epochs,batch,bool(o.get('resume',True)),emit,STOP)
        if mode=='sam':
            all_rows=records()
            available={r['id'] for r in all_rows}
            if o.get('id'):
                if o['id'] not in available:raise ValueError('Bitte eine gespeicherte Originalkachel auswählen.')
                ids=[o['id']]
            else:
                count=max(1,min(200,int(o.get('count',1))))
                ids=[r['id'] for r in all_rows if not r.get('sam_complete')][:count]
            if not ids:raise ValueError('Keine passenden Originalkacheln vorhanden; für einen erneuten Test eine Kachel auswählen.')
            threshold=float(o.get('sam_threshold',.5))
            if not .1<=threshold<=.95:raise ValueError('SAM-Schwelle 0,1–0,95.')
            from sam_local import run
            run(ids,bool(o.get('buildings_only',True)),threshold,emit,STOP)
        if mode=='predict':
            _,im,_=decode_image(o['image']);d=DATA/'inference';write_png(d/'map.png',im)
            for name in ('colors.png','mask.png'):
                (d/name).unlink(missing_ok=True)
            from model import predict
            predict(im,emit,STOP,d)
        if STOP.is_set():emit(phase='stopped',message='Angehalten.')
        elif STATE['phase'] not in ('done','stopped'):emit(phase='done',message='Abgeschlossen.')
    except Exception as exc:
        # Never log provider errors containing credentials or raw request data.
        msg=str(exc) if isinstance(exc,(ValueError,RuntimeError)) else type(exc).__name__
        key=o.get('key') or os.environ.get('GEMINI_API_KEY','')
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
            if path.path=='/api/state':
                with LOCK:s=dict(STATE)
                r=records()
                for item in r:
                    d=sample_dir(item['id'])
                    item['has_prediction']=(d/'prediction.png').exists()
                    item['has_sam']=(d/'sam.png').exists()
                    item['sam_rev']=(d/'sam.png').stat().st_mtime_ns if item['has_sam'] else 0
                    item['has_gemini_backup']=(d/'gemini-colors.png').exists()
                s.update(samples=r,classes=CLASSES,model=MODEL,has_model=(DATA/'models'/'best.pt').exists(),has_inference=(DATA/'inference'/'colors.png').exists(),total_cost=sum(r.get('cost_usd',0) for r in r),has_key=bool(os.environ.get('GEMINI_API_KEY') or os.environ.get('GOOGLE_API_KEY')))
                return self.send(s)
            if path.path=='/api/mask':
                sid=parse_qs(path.query)['id'][0];a=np.array(Image.open(sample_dir(sid)/'mask.png'),dtype=np.uint8)
                return self.send({'data':base64.b64encode(a.tobytes()).decode()})
            if path.path.startswith('/file/'):
                _,_,sid,name=path.path.split('/')
                if name not in ('map.png','colors.png','mask.png','prediction.png','sam.png','sam-mask.png','gemini-colors.png'):raise ValueError('Datei nicht verfügbar.')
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
            if self.path=='/api/stop':
                STOP.set();log('Stop angefordert – laufender Schritt wird beendet.');return self.send({'ok':True})
            with LOCK:
                if STATE['running']:raise ValueError('Es läuft bereits ein Auftrag.')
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
                if self.path!='/api/start' or o.get('action') not in ('collect','auto','train','predict','sam'):raise ValueError('Unbekannter Auftrag.')
                if o['action'] in ('collect','auto') and o.get('rights') is not True:raise ValueError('Bitte zuerst die Nutzungsberechtigung bestätigen.')
                STOP.clear();STATE.update(running=True,phase='starting',message='Startet …',started=time.time(),current_id=None,preview_id=None,prediction=False,epoch=0,batch=0,batches=0,metrics=None,train_loss=None,spent=0,completed=0,target=0,skipped=0,attempts=0)
                threading.Thread(target=job,args=(o,),daemon=True).start()
            self.send({'ok':True})
        except (ValueError,KeyError,OSError) as exc:self.send({'error':str(exc)[:300]},code=400)

if __name__=='__main__':
    DATA.mkdir(parents=True,exist_ok=True)
    port=int(os.environ.get('HISTORICAL_TRAINING_PORT','8766'))
    server=ThreadingHTTPServer(('127.0.0.1',port),HTTP)
    url=f'http://127.0.0.1:{port}/';print(f'Trainingsstudio: {url}',flush=True)
    if os.environ.get('NO_BROWSER')!='1':threading.Timer(.6,lambda:webbrowser.open(url)).start()
    try:server.serve_forever()
    except KeyboardInterrupt:STOP.set();server.server_close()
