"""Read house numbers separately, at the highest practical source resolution."""
import argparse, base64, getpass, hashlib, io, json, math, os
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlparse
from urllib.request import Request, urlopen
from urllib.error import HTTPError

import numpy as np
from PIL import Image, ImageOps
from rasterio.transform import from_bounds
from rasterio.warp import reproject, Resampling, transform_bounds
import pipeline as p
from reconstruction import OUT, SOURCE, write_json
from historical_details import read, footprint, build_details

def native_crop(bounds, zoom, url):
    """Retrieve actual higher-zoom tiles, then rectify only the small OCR window."""
    bb=transform_bounds(p.CRS,"EPSG:3857",*bounds,densify_pts=21)
    tile=2*p.WORLD/2**zoom
    x0=math.floor((bb[0]+p.WORLD)/tile); x1=math.floor((bb[2]+p.WORLD)/tile)
    y0=math.floor((p.WORLD-bb[3])/tile); y1=math.floor((p.WORLD-bb[1])/tile)
    jobs=[(x,y) for y in range(y0,y1+1) for x in range(x0,x1+1)]
    mosaic=np.empty(((y1-y0+1)*256,(x1-x0+1)*256,3),np.uint8)
    def get(xy):
        x,y=xy
        a=p.image_bytes(p.fetch(url.format(z=zoom,x=x,y=y),f"hist/{zoom}/{x}/{y}.jpg"))
        if a.shape!=(256,256,3):raise ValueError("Unerwartete Kachelgröße")
        return x,y,a
    with ThreadPoolExecutor(max_workers=4) as pool:
        for x,y,a in pool.map(get,jobs):
            mosaic[(y-y0)*256:(y-y0+1)*256,(x-x0)*256:(x-x0+1)*256]=a
    src_bounds=(-p.WORLD+x0*tile,p.WORLD-(y1+1)*tile,-p.WORLD+(x1+1)*tile,p.WORLD-y0*tile)
    res=tile/256*math.cos(math.radians(p.LAT))
    w=max(1,min(2048,math.ceil((bounds[2]-bounds[0])/res)))
    h=max(1,min(2048,math.ceil((bounds[3]-bounds[1])/res)))
    dst=np.zeros((h,w,3),np.uint8)
    for c in range(3):
        reproject(mosaic[:,:,c],dst[:,:,c],src_transform=from_bounds(*src_bounds,mosaic.shape[1],mosaic.shape[0]),src_crs="EPSG:3857",dst_transform=from_bounds(*bounds,w,h),dst_crs=p.CRS,resampling=Resampling.bilinear)
    return Image.fromarray(dst)

def upscale(im):
    # If the service has no higher native zoom, magnification still improves
    # readability for the model but cannot restore genuinely missing detail.
    factor=min(2,2048/max(im.size))
    if factor>1:im=im.resize(tuple(round(d*factor) for d in im.size),Image.Resampling.LANCZOS)
    return im

def jobs_for_scene(scene,meta,grid):
    dx,dy=meta.get("shift_m",[0,0]); size=scene["size"]
    active=set()
    for b in scene["historical"]:
        g=footprint(b)
        if g.is_empty:continue
        q=g.representative_point()
        u=(q.x-dx)/size+.5;v=(q.y+dy)/size+.5
        if 0<=u<=1 and 0<=v<=1:
            active.add((min(grid-1,int(u*grid)),min(grid-1,int(v*grid))))
    return sorted(active,key=lambda xy:(xy[1],xy[0]))

def ask(key,model,im,path,core):
    buf=io.BytesIO();im.save(buf,"PNG")
    prompt=f"""Read historical HOUSE NUMBERS only in this high-resolution crop of a Bavarian Uraufnahme cadastral map. Inspect the figures printed inside buildings or explicitly next to them. The handwritten standalone g or g. means Gemeinde, not 9; never return it as a house number. Do not copy field/parcel numbers, road numbers, elevations or map annotations. Preserve letter suffixes and fractions; do not guess obscured characters. The original artwork is unchanged. For each confidently readable house number, report its exact transcription and a point INSIDE the corresponding actual building footprint, not the nearby printed text. Coordinates are normalized [x,y] from 0 to 1000 over the entire supplied crop; x left to right, y top to bottom. No swapping axes. The central target rectangle is x={core[0]:.1f}..{core[2]:.1f}, y={core[1]:.1f}..{core[3]:.1f}; only return points inside that rectangle. Margins provide context. Return only JSON {{"house_numbers":[{{"number":"122a","point":[x,y]}}]}}. Return an empty list if no trustworthy number is readable. Read every eligible building separately, not parcel labels."""
    schema={"type":"object","properties":{"house_numbers":{"type":"array","items":{"type":"object","properties":{"number":{"type":"string"},"point":{"type":"array","items":{"type":"number"}}},"required":["number","point"]}}},"required":["house_numbers"]}
    payload={"model":model,"input":[{"type":"image","mime_type":"image/png","data":base64.b64encode(buf.getvalue()).decode()},{"type":"text","text":prompt}],"generation_config":{"thinking_level":"minimal","max_output_tokens":8192},"response_format":{"type":"text","mime_type":"application/json","schema":schema}}
    req=Request("https://generativelanguage.googleapis.com/v1beta/interactions",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json","x-goog-api-key":key,"Api-Revision":"2026-05-20"},method="POST")
    try:
        with urlopen(req,timeout=300) as r:response=json.load(r)
    except HTTPError as exc:
        path.with_suffix(".error.json").write_bytes(exc.read());raise SystemExit(f"Gemini HTTP {exc.code}; kein automatischer Neuversuch. Bisherige Ergebnisse gespeichert.")
    write_json(path.with_suffix(".raw.json"),response)
    if response.get("status") not in (None,"completed"):raise SystemExit("Unvollständige Gemini-Antwort; Rohantwort gespeichert.")
    raw=json.loads("".join(c.get("text","") for step in response.get("steps",[]) if step.get("type")=="model_output" for c in step.get("content",[]) if c.get("type")=="text"))
    if not isinstance(raw.get("house_numbers"),list):raise SystemExit("Unbrauchbare Antwort; keine bisherigen Nummern überschrieben.")
    write_json(path,raw)
    return raw

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--refresh",action="store_true",help="Alle OCR-Ausschnitte erneut kostenpflichtig lesen")
    parser.add_argument("--zoom",type=int,choices=[18,19,20],default=19,help="Gewünschte native historische Zoomstufe")
    parser.add_argument("--grid",type=int,choices=[3,4,5,6],default=4,help="Ausschnitte je Kartenachse; nur Bereiche mit Gebäuden")
    args=parser.parse_args()
    if not (OUT/"scene.json").exists():raise SystemExit("Zuerst die Rekonstruktion dieses Ortes abschließen.")
    scene=read(OUT/"scene.json");meta=read(OUT/"manifest.json");source=SOURCE/"historic.png"
    digest=hashlib.sha256(source.read_bytes()).hexdigest()
    model=os.getenv("FACIDRA_HOUSE_MODEL",os.getenv("FACIDRA_PARCEL_MODEL","gemini-helium"))
    grid=args.grid
    jobs=jobs_for_scene(scene,meta,grid)
    if not jobs:raise SystemExit("Keine Gebäude im Kartenbereich erkannt.")
    # Raw per-crop OCR is kept independently of the parcel annotations.
    cache=OUT/"house-ocr"/f"{model}-{args.zoom}-{grid}-{digest[:12]}"
    cache.mkdir(parents=True,exist_ok=True)
    missing=[(x,y) for x,y in jobs if args.refresh or not (cache/f"{x}-{y}.json").exists()]
    if missing:
        print(f"{len(jobs)} Ausschnitte mit Gebäuden; {len(missing)} kostenpflichtige Gemini-Anfragen ({model}). Flurstücke bleiben unverändert. Kein automatischer KI-Neuversuch.",flush=True)
        if input("Fortfahren? [j/N] ").strip().lower() not in ("j","y"):return
        key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or getpass.getpass("Gemini API-Key: ")
    else:
        print("Alle OCR-Ausschnitte aus dem Speicher; keine Gemini-Anfrage.",flush=True)
        key=None
    west,south,east,north=meta["bbox"]; size=east-west
    original=Image.open(source).convert("RGB")
    zoom=args.zoom; url=None
    if missing and zoom>p.Z:
        try:
            src=json.loads(p.fetch(p.HIST_META,"historisch.json"))
            url=src["urls"][0]
            if src.get("type")!="xyz" or src.get("tileGridId") or urlparse(url).hostname not in {f"intergeo{i}.bayernwolke.de" for i in range(31,41)}:raise ValueError("Unbekanntes historisches Kachelformat")
            maxzoom=src.get("maxZoom",src.get("maxzoom"))
            if isinstance(maxzoom,(int,float)):zoom=min(zoom,int(maxzoom))
            if zoom<=p.Z:url=None
        except (OSError,ValueError,KeyError,TypeError) as exc:
            print(f"Höher aufgelöste Quelle nicht verfügbar ({exc}); Originalausschnitte werden vergrößert.",flush=True)
            url=None
    found=[]
    margin=min(.04,18/size)
    for i,(x,y) in enumerate(jobs,1):
        a,b,c,d=x/grid,y/grid,(x+1)/grid,(y+1)/grid
        u0,v0,u1,v1=max(0,a-margin),max(0,b-margin),min(1,c+margin),min(1,d+margin)
        path=cache/f"{x}-{y}.json"
        if (x,y) not in missing:raw=read(path)
        else:
            crop=None
            if url:
                try:
                    crop=native_crop((west+u0*size,north-v1*size,west+u1*size,north-v0*size),zoom,url)
                    print(f"OCR {i}/{len(jobs)}: native Zoomstufe {zoom}, {crop.width} × {crop.height} px",flush=True)
                except (OSError,ValueError,RuntimeError) as exc:
                    print(f"Zoom {zoom} nicht verfügbar ({exc}); ab jetzt Originalausschnitte, keine zusätzliche echte Bildinformation.",flush=True)
                    url=None
            if crop is None:
                w,h=original.size
                crop=original.crop((round(u0*w),round(v0*h),round(u1*w),round(v1*h)))
                print(f"OCR {i}/{len(jobs)}: Originalausschnitt {crop.width} × {crop.height} px (vergrößert)",flush=True)
            crop=upscale(crop)
            crop.save(path.with_suffix(".png"))
            core=((a-u0)/(u1-u0)*1000,(b-v0)/(v1-v0)*1000,(c-u0)/(u1-u0)*1000,(d-v0)/(v1-v0)*1000)
            raw=ask(key,model,crop,path,core)
        for h in raw["house_numbers"]:
            try:
                px,py=h["point"]
                if not all(isinstance(v,(int,float)) and 0<=v<=1000 for v in (px,py)):continue
                u=u0+px/1000*(u1-u0);v=v0+py/1000*(v1-v0)
                if min(grid-1,int(u*grid))!=x or min(grid-1,int(v*grid))!=y:continue
                if not isinstance(h["number"],str) or not h["number"].strip():continue
                found.append({"number":h["number"].strip(),"point":[round(u*1000,4),round(v*1000,4)]})
            except (TypeError,KeyError,ValueError):continue
        print(f"OCR {i}/{len(jobs)}: bisher {len(found)} gelesene Nummern.",flush=True)
    write_json(OUT/"house-annotations.json",{"bbox":meta["bbox"],"source_sha256":digest,"model":model,"requested_zoom":args.zoom,"grid":grid,"house_numbers":found})
    details=build_details(OUT);write_json(OUT/"details.json",details)
    print(f'{len(found)} Lesungen, {sum(bool(b.get("number")) for b in details["buildings"])} eindeutig Gebäuden zugeordnet; {len(details["parcels"])} Flurstücke unverändert.',flush=True)

if __name__=="__main__":main()

