"""Private loopback web server for reconstruction and prior diagnostic page."""
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
import mimetypes,webbrowser,os,json,sys,threading,subprocess
from urllib.parse import urlparse,parse_qs
ROOT=Path(__file__).resolve().parent
BASE=ROOT/".local"
# The renderer and worker must use exactly the same per-place cache.
import pipeline as p
from reconstruction import OUT,GEMINI
OLD=p.OUT
DASHBOARD=None
JOB_LOCK=threading.Lock()
from functools import lru_cache
@lru_cache(maxsize=6)
def cached_fields(folder,mask_revision,manifest_revision):
    from historical_features import fields_from_saved_mask
    path=Path(folder)
    return fields_from_saved_mask(path,json.loads((path/"manifest.json").read_text()))
JOB={'running':False,'error':'','logs':[]}
if "--dashboard" in sys.argv:
    from auto_reconstruction import Dashboard
    DASHBOARD=Dashboard()

class Handler(BaseHTTPRequestHandler):
    def handle(self):
        try:
            super().handle()
        except (BrokenPipeError, ConnectionResetError):
            # Browser navigation or cancelled polling: client has disconnected.
            self.close_connection=True
    def json_response(self,data,status=200):
        body=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(status);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body)
    def safe_host(self):
        return self.headers.get("Host") in ("127.0.0.1:8765","localhost:8765")
    def do_POST(self):
        if self.path not in ("/api/select","/api/rename","/api/solar","/api/publish","/api/rebuild","/api/import-mask") or (self.path in ("/api/select","/api/rename") and not DASHBOARD):self.send_error(404);return
        if not self.safe_host() or self.headers.get("Origin") not in ("http://127.0.0.1:8765","http://localhost:8765") or self.headers.get("X-Facidra-Local")!="1":
            self.send_error(403);return
        try:
            n=int(self.headers.get("Content-Length","0"))
            if not 0<n<=(32*1024*1024 if self.path=="/api/import-mask" else 16384):raise ValueError("Ungültige Eingabe.")
            body=json.loads(self.rfile.read(n))
            if JOB["running"]:raise ValueError("Berechnung läuft bereits.")
            if self.path=="/api/rename":
                self.json_response(DASHBOARD.rename(body));return
            if self.path=="/api/select":
                DASHBOARD.select(body);self.json_response(DASHBOARD.status());return
            slug=DASHBOARD.active if DASHBOARD else p.PLACE
            out=DASHBOARD.folders()[1] if DASHBOARD else OUT
            if not slug:raise ValueError("Bitte zuerst einen Ort auswählen.")
            if body.get("place")!=slug:raise ValueError("Ort hat gewechselt. Bitte neu laden.")
            if DASHBOARD and DASHBOARD.running:raise ValueError("Berechnung läuft noch.")
            if self.path=="/api/import-mask":
                import base64,io,hashlib,time
                from PIL import Image
                from reconstruction import write_json
                if not body.get("consent"):raise ValueError("Bitte Import bestätigen.")
                source=(DASHBOARD.folders()[0] if DASHBOARD else OLD)/"historic.png"
                if not source.exists():raise ValueError("Originalkarte fehlt.")
                raw=base64.b64decode(body["image"],validate=True)
                with Image.open(io.BytesIO(raw)) as im:
                    if im.width!=im.height or not 256<=im.width<=8192:raise ValueError("Quadratische Farbmaske mit 256 bis 8192 Pixeln erforderlich.")
                    rgb=im.convert("RGB")
                if not JOB_LOCK.acquire(blocking=False):raise ValueError("Berechnung läuft bereits.")
                try:
                    out.mkdir(parents=True,exist_ok=True)
                    stamp=str(time.time_ns())
                    for name in ("gemini-raw.png","gemini-meta.json","gemini-received.bin","gemini-received.json"):
                        f=out/name
                        if f.exists():f.replace(out/(name+".backup-"+stamp))
                    tmp=out/"manual-mask.tmp.png";rgb.save(tmp);tmp.replace(out/"gemini-raw.png")
                    write_json(out/"gemini-meta.json",{"model":"manual import","source_sha256":hashlib.sha256(source.read_bytes()).hexdigest(),"palette_version":int(body.get("palette",4)),"actual_size":list(rgb.size)})
                finally:JOB_LOCK.release()
                self.json_response({"saved":True});return
            if self.path=="/api/rebuild":
                actions={"relief":["historical_relief.py"],"restore-relief":["historical_relief.py","--restore"],"restore-ground":["reconstruction.py","--restore-ground"],"upscale":["reconstruction.py","--upscale-ground"],"vision":["parcel_grid.py","--vision-ocr"],"assign":["parcel_grid.py","--assign-only"],"local-ocr":["parcel_grid.py","--reread-local"],"parcels":["parcel_grid.py"],"boundaries":["parcel_grid.py","--refresh"],"ocr":["parcel_grid.py","--refresh-ocr"],"resume-ocr":["parcel_grid.py","--resume-ocr"],"model":["reconstruction.py","--rebuild"],"hd-ground":["reconstruction.py","--hd-ground"],"natural-ground":["reconstruction.py","--refresh-semantic-ground"],"surfaces":["reconstruction.py","--refresh-surfaces"],"semantic":["reconstruction.py","--refresh-mask"],"objects":["historical_objects.py",str(out),"--refresh"],"additional":["additional_map.py"],"additional-refresh":["additional_map.py","--refresh"]}
                action=body.get("action")
                if action not in actions:raise ValueError("Unbekannte Aktion.")
                if not body.get("consent"):raise ValueError("Bitte Berechnung bestätigen.")
                if action not in ('objects','surfaces','assign','vision','upscale','restore-ground','relief','restore-relief') and not GEMINI and not DASHBOARD:raise ValueError("Bitte Gemini-Modus starten.")
                key=(DASHBOARD.gemini if DASHBOARD else "") or os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or str(body.get("key") or "").strip()
                from place_registry import number_ocr
                if action in ("parcels","boundaries") and not number_ocr(slug):actions[action].append("--skip-ocr")
                if action=="parcels" and (out/"parcel-grid-raw.png").exists():actions["parcels"].append("--local-only")
                if not key and (action=="semantic" or (action not in ("objects","model","surfaces","assign","local-ocr","vision","upscale","restore-ground","relief","restore-relief") and (action!="parcels" or not (out/"parcel-grid-raw.png").exists())) or (action=="model" and not (out/"gemini-raw.png").exists())):self.json_response({"needsKey":True});return
                if not JOB_LOCK.acquire(blocking=False):raise ValueError("Berechnung läuft bereits.")
                JOB.update(running=True,error="",logs=[])
                if DASHBOARD:DASHBOARD.running=True
                def run():
                    try:
                        env={**os.environ,"FACIDRA_PLACE":slug,"FACIDRA_EXTENT":"castle","FACIDRA_RECONSTRUCTION":"gemini" if (DASHBOARD or GEMINI) else "local","GEMINI_API_KEY":key or "","PYTHONUNBUFFERED":"1"}
                        with subprocess.Popen([sys.executable,*actions[action]],cwd=ROOT,env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True) as proc:
                            try:proc.stdin.write("j\n");proc.stdin.close()
                            except BrokenPipeError:pass
                            for line in proc.stdout:
                                line=line.rstrip()
                                if key:line=line.replace(key,"[Schlüssel entfernt]")
                                JOB["logs"]=(JOB["logs"]+[line])[-30:]
                                print(line,flush=True)
                            if proc.wait():raise RuntimeError("Berechnung fehlgeschlagen. Protokoll prüfen.")
                    except Exception as exc:JOB["error"]=str(exc)
                    finally:
                        JOB["running"]=False
                        if DASHBOARD:DASHBOARD.running=False
                        JOB_LOCK.release()
                threading.Thread(target=run,daemon=True).start()
                self.json_response({"started":True});return
            if self.path=="/api/solar":
                az=float(body["azimuth"]);el=float(body["elevation"])
                if not 0<=az<=360 or not 0<=el<=85:raise ValueError("Ungültiger Sonnenwinkel.")
                from reconstruction import write_json
                write_json(out/"solar.json",{"azimuth":az,"elevation":el})
                self.json_response({"saved":True});return
            key=(DASHBOARD.supabase if DASHBOARD else "") or os.getenv("SUPABASE_SECRET_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY") or str(body.get("key") or "").strip()
            if not key:self.json_response({"needsKey":True});return
            import importlib.util
            spec=importlib.util.spec_from_file_location("publisher",ROOT/"publish-reconstruction.py")
            publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)
            publisher.ensure_bucket(key);publisher.publish(slug,1830,key,selected=out)
            if DASHBOARD:DASHBOARD.supabase=key
            (out/"auto-published.json").write_text(json.dumps({"slug":slug,"published":True}))
            self.json_response({"published":True})
        except Exception as exc:
            self.json_response({"error":str(exc) if isinstance(exc,(ValueError,TypeError,KeyError)) else "Speichern oder Veröffentlichen fehlgeschlagen. Terminal prüfen."},400)
            return

    def do_GET(self):
        if not self.safe_host():self.send_error(403);return
        u=urlparse(self.path);path=u.path
        if DASHBOARD:
            if path=="/api/places":self.json_response({"places":DASHBOARD.saved()});return
            if path=="/api/place-thumbnail":
                from place_registry import places,source_version
                slug=parse_qs(u.query).get("id",[""])[0]
                if slug not in places():self.send_error(404);return
                f=BASE/slug/source_version(slug)/"historic.png"
                if not f.is_file():self.send_error(404);return
                import io
                from PIL import Image
                with Image.open(f) as im:
                    im.thumbnail((640,640));buf=io.BytesIO();im.convert("RGB").save(buf,"JPEG",quality=82)
                body=buf.getvalue();self.send_response(200);self.send_header("Content-Type","image/jpeg");self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body);return
            if path=="/api/status":self.json_response(DASHBOARD.status());return
            if path=="/api/extent-preview":
                try:
                    import io,math
                    from PIL import Image
                    from auto_reconstruction import validate_extent
                    from place_registry import places,region
                    q=parse_qs(u.query)
                    slug=q.get("id",[""])[0]
                    if slug not in places() and slug not in DASHBOARD.suggestions:raise ValueError("Bitte einen Ort auswählen.")
                    source_region=region(slug) if slug in places() else DASHBOARD.suggestion_regions.get(slug,"by")
                    lon,lat,size=validate_extent({k:q[k][0] for k in ("lon","lat","size")},source_region)
                    x,y=p.XY.transform(lon,lat)
                    bbox=(x-size/2,y-size/2,x+size/2,y+size/2)
                    zoom=min(18,max(15,round(math.log2(2*p.WORLD*math.cos(math.radians(lat))*768/(256*size)))))
                    rgb,_=p.historical(zoom=zoom,pixels=768,bbox=bbox,source_region=source_region)
                    buf=io.BytesIO();Image.fromarray(rgb).save(buf,"JPEG",quality=88)
                    body=buf.getvalue()
                    self.send_response(200);self.send_header("Content-Type","image/jpeg");self.send_header("Cache-Control","private,max-age=300");self.send_header("Content-Length",str(len(body)));self.end_headers();self.wfile.write(body)
                except (BrokenPipeError,ConnectionResetError):return
                except Exception as exc:self.json_response({"error":str(exc)},400)
                return
            if path=="/api/search":
                try:self.json_response({"places":DASHBOARD.search(parse_qs(u.query).get("q",[""])[0])})
                except Exception as exc:self.json_response({"error":str(exc)},503)
                return
            OLD,OUT,TITLE=DASHBOARD.folders()
        else:
            OLD,OUT,TITLE=p.OUT,globals()["OUT"],p.TITLE
        if path=="/api/parcel-debug":
            try:
                from historical_details import load_details,read
                raw=read(OUT/"parcel-grid-ocr.json")
                grid=read(OUT/"parcel-grid.json") if (OUT/"parcel-grid.json").exists() else {}
                details=load_details(OUT)
                regions={}
                for parcel in grid.get("parcels",[]):regions.setdefault(parcel.get("region_id"),[]).append(parcel)
                visible={}
                for parcel in details.get("parcels",[]):visible.setdefault(parcel.get("region_id"),[]).append(parcel)
                diags={(d.get("number"),d.get("region_id"),tuple(d.get("source_point") or [])):d for d in details.get("readings",[])}
                rows=[]
                for r in raw.get("readings",[]):
                    number=str(r.get("number",""));ident=r.get("region_id");pt=r.get("point");d=diags.get((number,ident,tuple(pt or [])),{})
                    idx=d.get("building_index");buildings=details.get("buildings",[])
                    final=buildings[idx].get("number") if isinstance(idx,int) and 0<=idx<len(buildings) else None
                    candidates=regions.get(ident,[]);shown=visible.get(ident,[])
                    if final is not None and str(final)==number:status="house"
                    elif final is not None or any(p.get("number_conflict") for p in candidates):status="conflict"
                    elif any((p.get("label_kind")=="house" and str(p.get("number"))==number) or str(p.get("house_number"))==number for p in candidates):status="house-region"
                    elif any(str(p.get("number"))==number for p in shown):status="parcel"
                    elif shown and all(p.get("ownership_excluded") for p in shown):status="excluded"
                    else:status="unassigned"
                    owner=next((p for p in candidates if str(p.get("house_number"))==number),None)
                    rows.append({**r,"status":status,"building_index":idx,"building_number":final,"world_point":d.get("point"),"ownership_group":owner.get("ownership_group") if owner else None,"reason":owner.get("association_evidence") if owner else r.get("reason")})
                for r in raw.get("unassigned",[]):rows.append({**r,"status":"rejected"})
                self.json_response({"rows":rows,"grid_version":grid.get("version"),"raw_count":len(raw.get("readings",[])),"house_count":sum(bool(b.get("number")) for b in details.get("buildings",[])),"parcel_count":len(details.get("parcels",[])),"numbered_count":sum(bool(p.get("number")) for p in details.get("parcels",[])),"label_image":"/reconstruction/parcel-grid-labels.png"});return
            except FileNotFoundError:self.json_response({"error":"Noch keine gespeicherte Nummernerkennung."},404);return
            except Exception as exc:self.json_response({"error":str(exc)},500);return
        if path=="/api/ocr-tiles":
            from PIL import Image
            tiles=[]
            for row in range(2):
                for col in range(2):
                    name=f"{row}-{col}"
                    folder=OUT/"parcel-grid-ocr-tiles"
                    original=folder/f"{name}-original.png"
                    if not original.is_file():continue
                    try:
                        with Image.open(original) as im:width,height=im.size
                    except OSError:continue
                    tiles.append(dict(id=name,width=width,height=height,original=f"/ocr-tile/{name}-original.png",result=f"/ocr-tile/{name}-result.png" if (folder/f"{name}-result.png").is_file() else None,reference=f"/ocr-tile/{name}-reference.png" if (folder/f"{name}-reference.png").is_file() else None))
            self.json_response({"tiles":tiles});return
        if path=="/api/rebuild":
            self.json_response({**JOB,"hasGrid":(OUT/"parcel-grid-raw.png").exists()});return
        if path=="/api/solar":
            try:solar=json.loads((OUT/"solar.json").read_text())
            except (OSError,ValueError):solar={"azimuth":305,"elevation":47}
            self.json_response({**solar,"place":DASHBOARD.active if DASHBOARD else p.PLACE});return
        if path=="/reconstruction/scene.json" and (OUT/"scene.json").exists():
            try:
                scene=json.loads((OUT/"scene.json").read_text())
                from historical_relief import apply
                scene=apply(OUT,scene,keep_original=True)
                if "fields" not in scene and (OUT/"mask.png").exists() and (OUT/"manifest.json").exists():
                    scene["fields"]=cached_fields(str(OUT),(OUT/"mask.png").stat().st_mtime_ns,(OUT/"manifest.json").stat().st_mtime_ns)
            except (OSError,ValueError,KeyError):
                # If reconstruction is writing the files, fall through to ordinary serving.
                pass
            else:
                self.json_response(scene);return
        if path=="/reconstruction/details.json":
            try:
                from historical_details import load_details
                details=load_details(OUT)
                if (OUT/"terrain-correction.json").exists():
                    from historical_relief import apply,shift_model
                    adjusted=apply(OUT,json.loads((OUT/"scene.json").read_text()),keep_original=True)
                    for d,shift in zip(details.get("buildings",[]),adjusted.get("terrain_building_shifts",[])):
                        if d.get("monument_model"):d["monument_model"]=shift_model(d["monument_model"],shift)
                print(f"Kataster ({TITLE}): {sum(bool(b.get('number')) for b in details['buildings'])} Hausnummern, {len(details['parcels'])} Flurstücke an Browser gesendet.",flush=True)
                body=json.dumps(details,ensure_ascii=False).encode()
            except Exception as exc:
                print(f"Kataster konnte nicht geladen werden: {exc}",flush=True)
                self.send_error(500,"Katasterdaten konnten nicht geladen werden");return
            self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body);return
        if path=="/live-status":
            if GEMINI:
                stage="Vorbereitung: moderne Geodaten werden geladen …"
                try:stage=json.loads((OUT/"gemini-status.json").read_text())["stage"]
                except (OSError,ValueError,KeyError):pass
                body=json.dumps({"mode":"gemini","place":TITLE,"stage":stage,"mask":(OUT/"gemini-raw.png").exists(),"ready":(OUT/"scene.json").exists() and (OUT/"manifest.json").exists()}).encode()
                self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body);return
            tiles=[]
            for phase,folder in [("Gebäude",OUT.parent/"reconstruction-castle-v6"/"qwen-grounding"),("Gebäude",OUT/"qwen-grounding"),("Flächen",OUT/"qwen-landuse")]:
                if not folder.exists():continue
                for img in sorted(folder.glob("*.png"),key=lambda x:x.stat().st_mtime):
                    result=img.with_suffix(".json")
                    tiles.append({"phase":phase,"image":"/live-tile/"+str(img.relative_to(BASE)),"done":result.exists(),"result":json.loads(result.read_text()) if result.exists() else None})
            body=json.dumps({"tiles":tiles,"ready":(OUT/"scene.json").exists() and (OUT/"manifest.json").exists()}).encode()
            self.send_response(200);self.send_header("Content-Type","application/json");self.send_header("Cache-Control","no-store");self.end_headers();self.wfile.write(body);return
        if path.startswith("/ocr-tile/"):
            name=path[len("/ocr-tile/"):]
            if name not in {f"{r}-{c}-{kind}.png" for r in range(2) for c in range(2) for kind in ("original","reference","result")}:self.send_error(404);return
            f=OUT/"parcel-grid-ocr-tiles"/name
        elif path.startswith("/live-tile/"):
            f=(BASE/path[len("/live-tile/"):]).resolve()
            if not f.is_relative_to(BASE.resolve()) or f.suffix!=".png" or f.parent.name not in ("qwen-grounding","qwen-landuse"):self.send_error(404);return
        elif path=="/" and DASHBOARD:f=ROOT/"reconstruction-dashboard.html"
        elif path in ("/","/reconstruction.html"):f=ROOT/("reconstruction.html" if (OUT/"scene.json").exists() and (OUT/"manifest.json").exists() else "live-preview.html")
        elif path=="/historical-map-test.html":f=ROOT/"historical-map-test.html"
        elif path in ("/historical-scene.js","/cadastre-preview.js"):f=ROOT/path[1:]
        elif path.startswith("/data/") and path[6:] in {"manifest.json","historic.png","dop.png","terrain.png","terrain.tif","mask.png","vectors.geojson","mask.tif","mask.pgw"}:f=OLD/path[6:]
        elif path.startswith("/reconstruction/") and path[16:] in {"manifest.json","scene.json","mask.png","registered.png","difference.png","ground.png","vectors.geojson","target.png","modern-land.png","gemini-raw.png","gemini-meta.json","parcel-boundaries.png","parcel-grid-raw.png","parcel-grid-labels.png","parcel-grid-ocr.json","parcel-grid.json","additional-map.json","removed-buildings.png","terrain-original.png","terrain-corrected.png","terrain-difference.png","terrain-correction.json"}:f=OUT/path[16:]
        elif path.startswith("/vendor/") and path[8:] in {"three.module.js","OrbitControls.js"}:f=BASE/"raw"/"vendor"/path[8:]
        else:self.send_error(404);return
        if not f.is_file():self.send_error(404);return
        if DASHBOARD and path in ("/data/manifest.json","/reconstruction/manifest.json"):
            data=json.loads(f.read_text())
            if path=="/data/manifest.json":data["title"]=TITLE
            else:data["place"]=TITLE
            self.json_response(data);return
        typ="application/geo+json" if f.suffix==".geojson" else mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        self.send_response(200);self.send_header("Content-Type",typ);self.send_header("Content-Length",str(f.stat().st_size));self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.end_headers()
        try:
            with f.open("rb") as h:
                while chunk:=h.read(65536):self.wfile.write(chunk)
        except (BrokenPipeError,ConnectionResetError):pass
    def log_message(self,*args):pass
if __name__=="__main__":
    server=ThreadingHTTPServer(("127.0.0.1",8765),Handler)
    print("Private 3D-Rekonstruktion: http://127.0.0.1:8765",flush=True)
    webbrowser.open("http://127.0.0.1:8765")
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()





