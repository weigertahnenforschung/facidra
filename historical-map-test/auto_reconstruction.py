"""One local reconstruction job with bounded parallel AI preparation. Keys stay in memory."""
import hashlib, json, os, subprocess, sys, threading, time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request,urlopen
from place_registry import ROOT,BASE,BUILTIN,places,register,set_extent,source_version,reconstruction_dir,region,region_label,number_ocr,set_number_ocr,rename_place,validate_display_name

def validate_extent(extent,source_region="by"):
    lon=float(extent["lon"]);lat=float(extent["lat"]);size=int(extent["size"])
    west,south,east,north=(7.4,47.45,10.6,49.85) if source_region=="bw" else (8.97,47.26,13.85,50.57)
    if not west<=lon<=east or not south<=lat<=north or not 150<=size<=2400:
        raise ValueError("Kartenausschnitt außerhalb des unterstützten Gebiets oder ungültige Größe.")
    return round(lon,7),round(lat,7),size

class Dashboard:
    def __init__(self):
        self.lock=threading.RLock()
        self.active=None
        self.running=False
        self.stage="Bereit"
        self.error=""
        self.logs=deque(maxlen=150)
        self.suggestions={}
        self.suggestion_regions={}
        self.search_cache={}
        self.gemini=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or ""
        self.supabase=os.getenv("SUPABASE_SECRET_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY") or ""

    def folders(self):
        slug=self.active
        if slug is None:return BASE/".unselected",BASE/".unselected","Ort auswählen"
        return BASE/slug/source_version(slug),reconstruction_dir(slug),places()[slug][0]

    def log(self,line):
        with self.lock:
            for secret in (self.gemini,self.supabase):
                if secret:line=line.replace(secret,"[Schlüssel entfernt]")
            self.logs.append(line.rstrip()[:1000])
            print(line.rstrip(),flush=True)

    def complete(self,slug):
        path=reconstruction_dir(slug)
        try:
            return json.loads((path/"manifest.json").read_text()).get("status")=="complete" and all((path/f).is_file() for f in ("ground.png","scene.json","vectors.geojson"))
        except (OSError,ValueError):return False

    def published(self,slug):
        path=reconstruction_dir(slug)
        marker=path/"auto-published.json"
        if not marker.is_file() or not self.complete(slug):return False
        return all(not (path/f).exists() or (path/f).stat().st_mtime_ns<=marker.stat().st_mtime_ns for f in ("manifest.json","details.json","scene.json","ground.png","parcel-verified.json","house-annotations.json","parcel-grid.json","terrain-correction.json","additional-map.json"))

    def ever_published(self,slug):
        return any((BASE/slug).glob("reconstruction-*/auto-published.json")) or any((BASE/".reset-backups"/slug).glob("*/reconstruction-*/auto-published.json"))

    def rename(self,body):
        slug=body.get("id")
        name=validate_display_name(body.get("name"))
        with self.lock:
            if self.running:raise ValueError("Eine Rekonstruktion läuft bereits.")
            if not any(item["id"]==slug for item in self.saved()):raise ValueError("Nur gespeicherte Orte können umbenannt werden.")
            known_public=self.ever_published(slug)
            key=str(body.get("supabase") or self.supabase).strip()
            if known_public and not key:return {"needsKey":True}
            public_updated=False
            if key:
                import importlib.util
                spec=importlib.util.spec_from_file_location("publisher",ROOT/"publish-reconstruction.py")
                publisher=importlib.util.module_from_spec(spec);spec.loader.exec_module(publisher)
                try:public_updated=publisher.rename_catalog_place(slug,name,key)
                except RuntimeError as exc:raise ValueError("Öffentlicher Ortsname konnte nicht aktualisiert werden: "+str(exc).replace(key,"[Schlüssel entfernt]")) from None
                self.supabase=key
            rename_place(slug,name)
            self.search_cache.clear()
            return {"name":name,"publicUpdated":public_updated,"state":self.status()}

    def saved(self):
        with self.lock:
            items=[]
            for slug,v in places().items():
                old=BASE/slug/source_version(slug);out=reconstruction_dir(slug)
                if not any((old/f).is_file() for f in ("historic.png","dop.png")) and not any((out/f).is_file() for f in ("manifest.json","gemini-raw.png","scene.json")):continue
                items.append(dict(id=slug,name=v[0],label=v[0]+" · "+region_label(slug),region=region(slug),numberOCR=number_ocr(slug),size=v[3],lon=v[1],lat=v[2],ready=self.complete(slug),published=self.published(slug),preview=(out/"scene.json").exists(),image=(old/"historic.png").exists()))
            return sorted(items,key=lambda x:x["name"].casefold())

    def status(self):
        with self.lock:
            old,out,title=self.folders()
            return dict(place=self.active,title=title,running=self.running,stage=self.stage,error=self.error,logs=list(self.logs),
                ready=bool(self.active and self.complete(self.active)),preview=(out/"scene.json").exists() and (out/"manifest.json").exists(),
                original=(old/"historic.png").exists(),mask=(out/"gemini-raw.png").exists(),linegrid=(out/"parcel-grid-raw.png").exists(),published=bool(self.active and self.published(self.active)),
                canReset=bool(self.active and (old.exists() or out.exists())),
                numberOCR=number_ocr(self.active) if self.active else True,
                canResumeOCR=bool(self.active and number_ocr(self.active) and self.complete(self.active) and (out/"parcel-grid-raw.png").is_file() and (out/"parcel-grid-meta.json").is_file()),
                hasGemini=bool(self.gemini),hasSupabase=bool(self.supabase))

    def search(self,q):
        q=q.strip()[:100]
        if len(q)<2:return []
        with self.lock:
            originals=places(False)
            local=[dict(id=s,name=v[0],label=v[0]+" · "+region_label(s),region=region(s),numberOCR=number_ocr(s),size=v[3],lon=v[1],lat=v[2],ready=self.complete(s),published=self.published(s)) for s,v in places().items() if q.casefold().replace("ü","u") in v[0].casefold().replace("ü","u") or q.casefold().replace("ü","u") in originals[s][0].casefold().replace("ü","u") or q.casefold() in s]
            if q.casefold() in self.search_cache:return local+self.search_cache[q.casefold()]
        query=urlencode({"q":q,"limit":12,"lang":"de","bbox":"7.4,47.26,13.85,50.57"})
        req=Request("https://photon.komoot.io/api/?"+query,headers={"User-Agent":"Facidra private historical reconstruction/1.0"})
        remote=[]
        try:
            with urlopen(req,timeout=10) as r:data=json.load(r)
            for f in data.get("features",[]):
                prop=f.get("properties",{}); name=prop.get("name"); kind=prop.get("osm_value"); typ=prop.get("type")
                state=prop.get("state")
                if not name or state not in ("Bayern","Bavaria","Baden-Württemberg","Baden-Wurttemberg") or str(prop.get("countrycode","")).upper()!="DE":continue
                source_region="bw" if state in ("Baden-Württemberg","Baden-Wurttemberg") else "by"
                if kind not in ("city","town","village","hamlet","suburb","quarter","neighbourhood","isolated_dwelling") and typ not in ("city","district","locality"):continue
                lon,lat=f["geometry"]["coordinates"][:2]
                try:validate_extent({"lon":lon,"lat":lat,"size":840},source_region)
                except ValueError:continue
                if any(v[0].casefold()==name.casefold() and abs(v[1]-lon)<.06 and abs(v[2]-lat)<.04 for v in places().values()):continue
                oid=str(prop.get("osm_id","")); ot=str(prop.get("osm_type","")).lower()
                if not oid.isdigit() or ot not in ("n","w","r","node","way","relation"):continue
                slug="osm-"+ot[0]+"-"+oid
                if slug in places():continue
                size=1400 if kind=="city" else 1000 if kind=="town" else 840
                label=" · ".join(dict.fromkeys(str(x) for x in (name,prop.get("city"),prop.get("county"),"Baden-Württemberg" if source_region=="bw" else "Bayern") if x))
                item=dict(id=slug,name=name,label=label,region=source_region,numberOCR=(source_region!="bw"),size=size,lon=lon,lat=lat,ready=self.complete(slug),published=self.published(slug))
                with self.lock:
                    self.suggestions[slug]=(name,lon,lat,size)
                    self.suggestion_regions[slug]=source_region
                if not any(x["id"]==slug for x in remote):remote.append(item)
        except Exception:
            if not local:raise RuntimeError("Ortssuche momentan nicht erreichbar. Bitte später erneut versuchen.")
            return local
        with self.lock:
            if len(self.search_cache)>100:self.search_cache.clear()
            self.search_cache[q.casefold()]=remote
        return (local+remote)[:12]

    def select(self,body):
        slug=body.get("id")
        with self.lock:
            if self.running:raise ValueError("Eine Rekonstruktion läuft bereits.")
            if body.get("home"):
                self.active=None;self.error="";self.stage="Bereit";self.logs.clear();return
            known=places().get(slug)
            if not known and slug not in self.suggestions:raise ValueError("Bitte einen Ort aus der Vorschlagsliste auswählen.")
            if body.get("reset"):
                if not known or slug!=self.active:raise ValueError("Bitte den gespeicherten Ort zuerst öffnen.")
                if body.get("resetConfirmation")!=slug or body.get("consent") is not True:raise ValueError("Vollständigen Neustart ausdrücklich bestätigen.")
                gemini=str(body.get("gemini") or self.gemini).strip()
                supabase=str(body.get("supabase") or self.supabase).strip()
                if not gemini or not supabase:raise ValueError("Bitte beide API-Schlüssel eingeben.")
                old,out,_=self.folders()
                if not (old.exists() or out.exists()):raise ValueError("Keine gespeicherten Daten vorhanden.")
                set_number_ocr(slug,body.get("numberOCR",number_ocr(slug)))
                self.gemini,self.supabase=gemini,supabase
                self.logs.clear();self.error="";self.stage="Vollständiger Neustart";self.running=True
                threading.Thread(target=self.run,args=(slug,gemini,supabase,False,True),daemon=True).start()
                return
            if body.get("resumeOCR"):
                if not number_ocr(slug):raise ValueError("Nummernerkennung wurde für diesen Ort deaktiviert.")
                if not known or not self.complete(slug) or not all((reconstruction_dir(slug)/name).is_file() for name in ("parcel-grid-raw.png","parcel-grid-meta.json")):
                    raise ValueError("Vollständiger Boden und gespeichertes Grenzbild erforderlich.")
                if not body.get("consent"):raise ValueError("Gemini-Anfrage und Veröffentlichung bitte bestätigen.")
                gemini=str(body.get("gemini") or self.gemini).strip()
                if not gemini:raise ValueError("Gemini API-Key fehlt.")
                supabase=str(body.get("supabase") or self.supabase).strip()
                if not supabase:raise ValueError("Supabase-Schlüssel für Veröffentlichung fehlt.")
                self.gemini,self.supabase=gemini,supabase;self.active=slug;self.logs.clear();self.error="";self.stage="Nummernerkennung fortsetzen";self.running=True
                threading.Thread(target=self.run,args=(slug,gemini,supabase,True),daemon=True).start()
                return
            if body.get("viewOnly"):
                if not known or not any(x["id"]==slug for x in self.saved()):raise ValueError("Keine gespeicherten Daten vorhanden.")
                self.active=slug;self.error="";self.stage="Gespeicherte Karte";self.logs.clear();return
            if not body.get("consent"):raise ValueError("KI-Aufrufe und Veröffentlichung müssen bestätigt werden.")
            gemini=str(body.get("gemini") or self.gemini).strip()
            supabase=str(body.get("supabase") or self.supabase).strip()
            if not gemini or not supabase:raise ValueError("Bitte beide API-Schlüssel eingeben.")
            original=known or self.suggestions[slug]
            source_region=region(slug) if known else self.suggestion_regions.get(slug,"by")
            extent=body.get("extent")
            item=original
            if extent is not None:
                lon,lat,size=validate_extent(extent,source_region)
                item=(original[0],lon,lat,size)
            if not known:register(slug,item,source_region)
            elif abs(item[1]-known[1])>1e-7 or abs(item[2]-known[2])>1e-7 or item[3]!=known[3]:set_extent(slug,item)
            set_number_ocr(slug,body.get("numberOCR",number_ocr(slug)))
            self.search_cache.clear()
            self.gemini,self.supabase=gemini,supabase
            self.active=slug;self.logs.clear();self.error="";self.stage="Vorbereitung";self.running=True
            threading.Thread(target=self.run,args=(slug,gemini,supabase),daemon=True).start()

    def run(self,slug,gemini,supabase,resume_ocr=False,reset=False):
        env={**os.environ,"FACIDRA_PLACE":slug,"FACIDRA_EXTENT":"castle","FACIDRA_RECONSTRUCTION":"gemini","GEMINI_API_KEY":gemini,"SUPABASE_SECRET_KEY":supabase,"PYTHONUNBUFFERED":"1"}
        out=reconstruction_dir(slug)
        def step(label,*args,approve=False,background=False):
            if not background:
                with self.lock:self.stage=label
            self.log(label)
            with subprocess.Popen([sys.executable,*args],cwd=ROOT,env=env,stdin=subprocess.PIPE if approve else subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True,bufsize=1) as proc:
                if approve:
                    try:proc.stdin.write("j\n");proc.stdin.close()
                    except BrokenPipeError:pass
                for line in proc.stdout:self.log(f"[{label}] {line}" if background else line)
                if proc.wait():raise RuntimeError(label+" fehlgeschlagen. Details im Live-Protokoll.")
        try:
            if reset:
                source=BASE/slug/source_version(slug)
                backup=BASE/".reset-backups"/slug/str(time.time_ns())
                backup.mkdir(parents=True,exist_ok=False)
                moved=[]
                try:
                    for folder in (source,out):
                        if folder.exists():
                            target=backup/folder.name
                            folder.rename(target);moved.append((folder,target))
                except OSError:
                    for folder,target in reversed(moved):target.rename(folder)
                    raise
                self.log("Bisherige lokale Daten gesichert: "+str(backup))
                self.log("Alle Generierungsschritte starten neu; bisherige Veröffentlichung bleibt bis zum Upload bestehen.")
            parallel=os.getenv("FACIDRA_PARALLEL_AI","1")!="0"
            if resume_ocr:
                if not self.complete(slug):raise RuntimeError("Rekonstruktion nicht vollständig.")
                step("4/7 · Gemini-Nummernkarte fortsetzen (Boden und Grenzen bleiben erhalten)","parcel_grid.py","--resume-ocr",approve=True)
                step("5/7 · Zusatzinformationen: historische Namen und Kartensymbole","additional_map.py",approve=True)
            else:
                step("1/7 · Historische Katasterkarte, Luftbild und Gelände","pipeline.py","--private-test")
                if parallel:
                    # Shared, validated HD scan is downloaded exactly once before
                    # the independent subprocesses can read it.
                    step("1/7 · Gemeinsamen HD-Originalscan vorbereiten","parcel_grid.py","--prepare-scan")
                    with self.lock:self.stage="2/7 · Gemini parallel: Boden, Kataster, Zusatzinformationen"
                    self.log("Gemini startet parallel; Nummernkarte folgt unmittelbar auf das Grenzbild.")
                    with ThreadPoolExecutor(max_workers=3) as pool:
                        geometry=pool.submit(step,"Boden / 3D-Häuser","reconstruction.py",background=True)
                        parcel_args=["parcel_grid.py","--prefetch"]
                        if not number_ocr(slug):parcel_args.append("--skip-ocr")
                        parcels=pool.submit(step,"Katasterbilder",*parcel_args,approve=True,background=True)
                        extras=pool.submit(step,"Zusatzinformationen","additional_map.py","--prefetch",approve=True,background=True)
                        # Only local scene writes happen sequentially, after their
                        # exact inputs arrived. The text reader can finish meanwhile.
                        geometry.result()
                        if not self.complete(slug):raise RuntimeError("Rekonstruktion nicht vollständig. Upload gestoppt.")
                        parcels.result()
                        step("3/7 · Grenzbild aus gespeichertem Gemini-Ergebnis","parcel_grid.py","--boundaries-only","--prefetched-only")
                        if number_ocr(slug):
                            step("4/7 · Haus- und Flurnummern lokal zuordnen","parcel_grid.py","--prefetched-only")
                        else:
                            step("4/7 · Flurstücke und Gebäude ohne Nummernerkennung (lokal)","parcel_grid.py","--skip-ocr","--local-only")
                        with self.lock:self.stage="5/7 · Zusatzinformationen übernehmen"
                        extras.result()
                        step("5/7 · Zusatzinformationen lokal zuordnen","additional_map.py","--apply-prefetched")
                else:
                    step("2/7 · Nano Banana, Boden und 3D-Häuser","reconstruction.py")
                    if not self.complete(slug):raise RuntimeError("Rekonstruktion nicht vollständig. Upload gestoppt.")
                    step("3/7 · Gemini-Grenzbild und vollständige Flächenaufteilung","parcel_grid.py","--boundaries-only",approve=True)
                    if number_ocr(slug):
                        step("4/7 · Haus- und Flurnummern anhand des Grenzbildes","parcel_grid.py",approve=True)
                    else:
                        step("4/7 · Flurstücke und Gebäude ohne Nummernerkennung (lokal)","parcel_grid.py","--skip-ocr","--local-only")
                    step("5/7 · Zusatzinformationen: historische Namen und Kartensymbole","additional_map.py",approve=True)
                step("6/7 · HD-Boden automatisch erzeugen","reconstruction.py","--hd-ground")
            try:
                if not (out/"terrain-correction.json").is_file():step("Relief · moderne Aufschüttungen und Einschnitte korrigieren","historical_relief.py")
            except Exception as exc:self.log("Reliefkorrektur nicht verfügbar; Originalrelief bleibt erhalten: "+str(exc))
            step("7/7 · Historische Karte auf Facidra veröffentlichen","auto_publish.py",slug)
            with self.lock:self.stage="Fertig · veröffentlicht"
        except Exception as exc:
            with self.lock:self.error=str(exc);self.stage="Gestoppt"
            self.log(str(exc))
        finally:
            with self.lock:self.running=False

