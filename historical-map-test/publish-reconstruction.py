"""Publish only completed, explicitly approved historical reconstruction assets.
No AI calls; never upload credentials, scans, or training data."""
import argparse, getpass, hashlib, io, json, os, sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from PIL import Image

ROOT=Path(__file__).resolve().parent
BASE="https://iehjmgwvdocbtawulduc.supabase.co"
BUCKET="historical-places"
# Extents used by pipeline.py. The model's year is a display approximation,
# not a claim that the original sheet is exactly dated to that year.
from place_registry import places
PLACES={slug:tuple(item[:3]) for slug,item in places().items()}

def json_bytes(obj):return json.dumps(obj,ensure_ascii=False,separators=(",",":")).encode()
def request(path,key,body=None,content_type="application/json",method=None,extra=None):
    headers={"apikey":key,"Content-Type":content_type}
    if not key.startswith("sb_secret_"):headers["Authorization"]="Bearer "+key
    headers.update(extra or {})
    req=Request(BASE+path,data=body,headers=headers,method=method)
    try:
        with urlopen(req,timeout=180) as r:return r.read()
    except HTTPError as e:
        detail=e.read(1000).decode(errors="replace").replace(key,"[redacted]")
        raise RuntimeError(f"Supabase HTTP {e.code}: {detail}") from None

def rename_catalog_place(slug,name,key):
    from urllib.parse import quote
    row={"name":name}
    result=json.loads(request("/rest/v1/historical_places?slug=eq."+quote(slug,safe=""),key,json_bytes(row),method="PATCH",extra={"Prefer":"return=representation"}))
    return any(r.get("slug")==slug and r.get("name")==name for r in result)

def ensure_bucket(key):
    try:
        result=json.loads(request("/storage/v1/bucket/"+BUCKET,key))
        if not result.get("public"):raise RuntimeError("Der Modell-Bucket muss öffentlich lesbar sein.")
    except RuntimeError as e:
        if "HTTP 404" not in str(e) and "not found" not in str(e).lower():raise
        request("/storage/v1/bucket",key,json_bytes({"id":BUCKET,"name":BUCKET,"public":True,"file_size_limit":50000000,"allowed_mime_types":["application/json","application/geo+json","image/webp"]}),method="POST")
        print("Öffentlichen Modell-Bucket angelegt.")

def find_model(slug,selected=None):
    folder=ROOT/".local"/slug
    candidates=[]
    for f in ([selected/"manifest.json"] if selected else folder.glob("reconstruction-*/manifest.json")):
        try:
            meta=json.loads(f.read_text())
            if meta.get("status")=="complete" and all((f.parent/n).is_file() for n in ("ground.png","scene.json","vectors.geojson")):candidates.append((f,meta))
        except (OSError,ValueError):continue
    if not candidates:raise RuntimeError(f"{slug}: keine abgeschlossene Rekonstruktion gefunden.")
    f,meta=max(candidates,key=lambda x:x[0].stat().st_mtime)
    # The source raster must match the reconstructed extent exactly.
    scene=json.loads((f.parent/"scene.json").read_text())
    for source in sorted(folder.glob("phase1-3-*/manifest.json"),key=lambda x:x.stat().st_mtime,reverse=True):
        src=json.loads(source.read_text())
        if src.get("bbox")==meta.get("bbox") and (source.parent/"dop.png").is_file():return f.parent,meta,scene,source.parent/"dop.png"
    raise RuntimeError(f"{slug}: passendes originales Dachbild nicht gefunden.")

def webp(path):
    out=io.BytesIO()
    with Image.open(path) as im:im.convert("RGB").save(out,"WEBP",quality=95,method=4)
    return out.getvalue()

def publish(slug,year,key,selected=None):
    path,meta,scene,dop=find_model(slug,selected)
    from historical_relief import apply
    scene=apply(path,scene,meta)
    print(f"{slug}: {path.name} – exportiere …",flush=True)
    name,lon,lat=PLACES[slug]
    generated_only=os.getenv("FACIDRA_GENERATED_ONLY")=="1"
    grid_path=path/"parcel-grid.json"
    grid=json.loads(grid_path.read_text()) if grid_path.exists() and not generated_only else {}
    indexed=bool(grid.get("bbox")==meta.get("bbox") and grid.get("ocr_complete") and grid.get("parcels"))
    # Only historical model data is needed on mobile. No duplicate today's geometry.
    data={k:scene[k] for k in ("size","elevation","minElevation","historical")}
    data["castle"]=scene.get("castle")
    if "terrain_correction" in scene:data["terrain_correction"]=scene["terrain_correction"]
    data["coverage"]="indexed" if indexed else "generated"
    for field in ("bridges","cemeteries","shore_relief","fields"):
        if field in scene:data[field]=scene[field]
    if "fields" not in data:
        from historical_features import fields_from_saved_mask
        data["fields"]=fields_from_saved_mask(path,meta)
    if (path/"solar.json").exists():data["solar"]=json.loads((path/"solar.json").read_text())
    files={"scene.json":(json_bytes(data),"application/json"),
           "ground.webp":(webp(path/"ground.png"),"image/webp"),
           "roof.webp":(webp(dop),"image/webp"),
           "vectors.geojson":((path/"vectors.geojson").read_bytes(),"application/geo+json")}
    from historical_details import build_details
    from historical_objects import fetch as fetch_objects
    from pyproj import Transformer
    west,south,east,north=meta["bbox"]
    ll=Transformer.from_crs(meta["crs"],4326,always_xy=True)
    data_corners=[ll.transform(x,y) for x,y in [(west,north),(east,north),(east,south),(west,south)]]
    data["corners"]=data_corners
    files["scene.json"]=(json_bytes(data),"application/json")
    if generated_only:
        details={"buildings":[{} for _ in scene["historical"]],"parcels":[]}
    else:
        object_files=fetch_objects(path,meta,year)
        for f in object_files:
            if f.exists() and json.loads(f.read_text()).get('year')==year:files[f.name]=(f.read_bytes(),"application/json")
        details=build_details(path,scene,{**meta,'historical_year':year})
    if not generated_only and not indexed:
        indexed=bool(details.get("parcels") and (any(p.get("number") for p in details["parcels"]) or any(b.get("number") for b in details.get("buildings",[]))))
    data["coverage"]=details["coverage"]="indexed" if indexed else "generated"
    files["scene.json"]=(json_bytes(data),"application/json")
    files["details.json"]=(json_bytes(details),"application/json")
    # A tiny raster preview travels with the model's revision; no AI or browser needed.
    try:
        from historical_preview import preview_webp
        files["preview.webp"]=(preview_webp(data,path/"ground.png"),"image/webp")
    except Exception as e:
        print(f"  Vorschau konnte nicht erstellt werden: {e}",file=sys.stderr,flush=True)
    sources={"name":name,"year":year,"year_is_approximate":True,"bbox":meta.get("bbox"),"crs":meta.get("crs"),
             "sources":meta.get("sources"),"attribution":[meta.get("attribution","Datenquelle: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de"),"© OpenStreetMap-Mitwirkende (ODbL)","OpenHistoricalMap und Wikidata (CC0)","GOV / CompGen (CC BY-SA 4.0; historische Ortsdaten und deren Ableitungen), https://gov.genealogy.net","Wikipedia – Denkmallisten (CC BY-SA 4.0, https://creativecommons.org/licenses/by-sa/4.0/; strukturierte Merkmale, bearbeitet; Artikellinks je Denkmal in details.json)"],
             "terrain_correction":scene.get("terrain_correction"),"note":"Rekonstruierte historische Näherung, historisches Gelände teilweise aus heutigen DGM1-Daten und Straßenquerprofilen interpoliert; Gebäudehöhen, Dachformen, Boden, Uferrelief, Brückenaufbauten, Wirtschaftsgebäude-Materialien, Friedhofsmauern, Grabzeichen und Getreide teilweise illustrativ modelliert; keine historisch belegten einzelnen Gräber, Brückenbögen oder Anbauarten."}
    files["sources.json"]=(json_bytes(sources),"application/json")
    h=hashlib.sha256()
    for filename,(data,mime) in files.items():
        h.update(filename.encode());h.update(data)
        if len(data)>50_000_000:raise RuntimeError(f"{filename} überschreitet das 50-MB-Uploadlimit.")
    revision=h.hexdigest()[:16]
    for filename,(data,mime) in files.items():
        print(f"  {filename} · {len(data)/1e6:.2f} MB",flush=True)
        request(f"/storage/v1/object/{BUCKET}/{slug}/{revision}/{filename}",key,data,mime,method="POST",extra={"x-upsert":"true","cache-control":"31536000"})
    row={"slug":slug,"name":name,"year":year,"longitude":lon,"latitude":lat,"size_m":round(scene["size"]),"revision":revision,
         "updated_at":datetime.now(timezone.utc).isoformat()}
    # Publish catalog entry only after every file has uploaded successfully.
    request("/rest/v1/historical_places?on_conflict=slug",key,json_bytes(row),method="POST",extra={"Prefer":"resolution=merge-duplicates,return=minimal"})
    print(f"Fertig: https://facidra.com/historical-view.html?place={slug}",flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("places",nargs="+",choices=list(PLACES))
    parser.add_argument("--year",type=int,default=1830)
    args=parser.parse_args()
    if not 1808<=args.year<=1864:parser.error("Jahr muss zwischen 1808 und 1864 liegen.")
    if input("Fertige historische Modelle öffentlich auf Facidra bereitstellen? Nutzungsrechte der Ableitungen müssen geklärt sein. [j/N] ").strip().lower() not in ("j","y","ja"):return
    key=os.getenv("SUPABASE_SECRET_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY") or getpass.getpass("Supabase Secret / service_role key (bleibt lokal): ")
    if not key:parser.error("Kein Schlüssel eingegeben.")
    ensure_bucket(key)
    failed=[]
    for slug in args.places:
        try:publish(slug,args.year,key)
        except Exception as e:print(f"{slug}: {e}",file=sys.stderr);failed.append(slug)
    if failed:sys.exit(1)
if __name__=="__main__":main()


