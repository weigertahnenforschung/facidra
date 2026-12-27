"""Full-sheet boundary image, local partition and point-only historical OCR."""
import argparse, base64, getpass, hashlib, io, json, os, re
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
import cv2
import numpy as np
from PIL import Image, ImageDraw
from rasterio.features import shapes
from shapely.geometry import shape, Point, Polygon
from shapely import make_valid
from reconstruction import OUT, SOURCE, write_json
from historical_details import read, build_details

VERSION=1
BOUNDARY_PROMPT="""Edit the supplied historical Bavarian cadastral map into a strictly pixel-aligned black-and-white subdivision map. Return only one square 2K PNG. White interiors, thin continuous black boundary lines (about 1-2 pixels), no other ink. Keep all four corners, orientation, exact shapes, dimensions, and every position; no crop, zoom, rotation, mirroring, padding, shifting, re-layout or invented geometry.
Trace EVERY actual visible boundary of individual areas throughout the entire sheet, not merely large fields. Include each house footprint (even a tiny or irregular outbuilding), each separate garden, yard, meadow, arable plot, woodland parcel, path/road corridor, river, stream, pond, island, and any other clearly bounded area. Include house footprints inside larger yards as nested boundaries. Keep neighboring parcels sharing a single boundary. Preserve irregular curves and corners and separate adjacent tiny village plots. Continue genuine boundaries to the image edge. Close a boundary interrupted solely by its printed label or an obvious small ink interruption, but do not extrapolate new boundaries through an unmarked area. Do not divide a forest into separate trees, or fields into vegetation symbols or hatching. Remove ALL text, letters, numerals, dots representing symbols, survey points, decorative marks, tree symbols, terrain hachures, field texture, color fills, and shadows. A printed G/g or 9 is never a boundary. No filled black buildings: outline them with a white interior. No invented visual grid, no modern geography. Preserve all real subdivisions, including those without a number. This is a tracing operation, not a reconstruction or a stylized drawing. Output only the black lines on pure white."""
OCR_PROMPT="""Image 1 is the ORIGINAL historical Bavarian cadastral map. Image 2 is a thin-line subdivision guide of the SAME full extent. Read the actual ink on image 1, using image 2 to distinguish individual areas; do not generate or modify any boundaries. Return JSON readings only, including every legible house or parcel identifier, including tiny village plots, gardens, woodland and fields. Each reading: exact transcription 'number', 'kind' (house, parcel or other), and 'point' normalized [x,y] 0..1000 in the FULL image 1, x rightward, y downward, point strictly inside the specific region to which the printed identifier belongs (inside the actual building for a house). Do not combine adjoining regions or reuse a number unless it is actually printed again. Preserve suffixes, fractions, and multiple distinct labels as separate readings. The handwritten lowercase g or g. means Gemeinde, NOT numeral 9. Transcribe it as G, kind parcel if it identifies a region, never as a house number. Distinguish genuine 9 from g using lettering context. Do not infer unreadable numbers, ownership or house numbers from proximity; leave them absent. Map names, elevations, symbols and administrative markings are not house or parcel numbers. Return compact complete JSON. Do not use any generated grid line as evidence of a printed number."""
SCHEMA={"type":"object","properties":{"readings":{"type":"array","items":{"type":"object","properties":{"number":{"type":"string"},"kind":{"type":"string","enum":["house","parcel","other"]},"point":{"type":"array","items":{"type":"number"}}},"required":["number","kind","point"]}}},"required":["readings"]}

def digest(data):return hashlib.sha256(data).hexdigest()
def image_input(im):
    buf=io.BytesIO();im.save(buf,"PNG");data=buf.getvalue();mime="image/png"
    if len(data)>6*1024*1024:
        buf=io.BytesIO();im.convert("RGB").save(buf,"JPEG",quality=97,subsampling=0);data=buf.getvalue();mime="image/jpeg"
    return {"type":"image","mime_type":mime,"data":base64.b64encode(data).decode()}
def request(key,payload,name):
    req=Request("https://generativelanguage.googleapis.com/v1beta/interactions",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json","x-goog-api-key":key,"Api-Revision":"2026-05-20"},method="POST")
    try:
        with urlopen(req,timeout=300) as r:response=json.load(r)
    except HTTPError as exc:
        error=exc.read(65536).decode(errors="replace").replace(key,"[API-Key]")
        (OUT/(name+"-error.txt")).write_text(error);raise RuntimeError(f"Gemini HTTP {exc.code}; Details in {name}-error.txt. Kein Neuversuch.") from None
    except (URLError,TimeoutError):raise RuntimeError("Gemini-Verbindung/Timeout; kein automatischer Neuversuch.") from None
    if response.get("status") not in (None,"completed"):raise RuntimeError("Gemini-Antwort unvollständig; kein Neuversuch.")
    return [c for s in response.get("steps",[]) if s.get("type")=="model_output" for c in s.get("content",[])],response.get("usage",{})
def atomic_bytes(path,data):
    tmp=path.with_suffix(".tmp");tmp.write_bytes(data);tmp.replace(path)
def cached(path,signature):
    try:return read(path).get("signature")==signature
    except (OSError,ValueError,TypeError):return False

def partition(im):
    gray=np.asarray(im.convert("L"))
    ink=(gray<145).astype(np.uint8)
    # Only bridge very small breaks; never use the original's texture as borders.
    ink=cv2.morphologyEx(ink,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
    count,labels,stats,_=cv2.connectedComponentsWithStats(1-ink,connectivity=4)
    keep=stats[:,cv2.CC_STAT_AREA]>=8;keep[0]=False
    if keep.sum()<2 or ink.mean()>.35:raise ValueError("Grenzbild enthält keine plausible Unterteilung. Rohbild bleibt zur Kontrolle gespeichert.")
    seeds=keep[labels]
    # Allocate the boundary pixels and tiny residue to their nearest real interior,
    # leaving a single shared edge rather than gaps or overlapping polygons.
    _,nearest=cv2.distanceTransformWithLabels((~seeds).astype(np.uint8),cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL)
    lookup=np.zeros(int(nearest.max())+1,np.int32);lookup[nearest[seeds]]=labels[seeds]
    region=lookup[nearest]
    h,w=region.shape
    parcels=[];by_region={}
    def coords(ring):return [[round(x/w*1000,5),round(y/h*1000,5)] for x,y in ring.coords]
    for geom,val in shapes(region,mask=region>0,connectivity=4):
        g=make_valid(shape(geom))
        # Exact shared pixel edges; retain every polygon after validity repair.
        def polygons(q):
            if q.geom_type=="Polygon":yield q
            else:
                for child in getattr(q,"geoms",[]):yield from polygons(child)
        ident=int(val)
        for g in polygons(g):
            p={"region_id":ident,"boundary":coords(g.exterior),"holes":[coords(r) for r in g.interiors],"boundary_source":"gemini-line-grid","open_at_edge":g.bounds[0]<=0 or g.bounds[1]<=0 or g.bounds[2]>=w or g.bounds[3]>=h,"number":None}
            parcels.append(p);by_region.setdefault(ident,[]).append(p)
    return region,parcels,by_region

def normalize_number(value):
    s=str(value).strip()
    if re.fullmatch(r"g\s*\.?|gem\s*\.?|gemeinde",s,re.I):return "G"
    return s[:40]

def apply_readings(raw,region,by_region):
    h,w=region.shape
    houses=[];unassigned=[]
    for r in raw.get("readings",[]):
        try:
            number=normalize_number(r["number"]);kind=r["kind"];x,y=r["point"]
            if not number or not all(isinstance(v,(int,float)) and 0<=v<=1000 for v in (x,y)):continue
            if number=="G" and kind=="house":kind="parcel"
            if kind=="house" and not re.search(r"\d",number):continue
            if kind not in ("house","parcel"):continue
            px=min(w-1,int(x*w/1000));py=min(h-1,int(y*h/1000))
            ident=int(region[py,px]);options=by_region.get(ident,[])
            if len(options)>1:
                q=Point(x,y)
                options=[p for p in options if Polygon(p["boundary"],p["holes"]).covers(q)]
            if len(options)!=1:
                unassigned.append(r);continue
            p=options[0]
            entry={"number":number,"kind":kind,"point":[x,y]}
            if entry not in p.setdefault("readings",[]):p["readings"].append(entry)
            if kind=="house":houses.append({"number":number,"point":[x,y]})
        except (KeyError,TypeError,ValueError):continue
    for options in by_region.values():
        for p in options:
            readings=p.get("readings",[])
            distinct=sorted({r["number"] for r in readings})
            if len(distinct)==1:p["number"]=distinct[0]
            elif len(distinct)>1:p["number_conflict"]=True
            p["label_kind"]="house" if readings and all(r["kind"]=="house" for r in readings) else "parcel" if readings else ""
    return houses,unassigned

def refine_buildings(meta,parcels):
    import rasterio
    from shapely.geometry import Polygon
    from shapely.ops import unary_union
    from shapely.affinity import affine_transform
    from reconstruction import model_building, parts
    from historical_details import footprint
    scene_path=OUT/"scene.json"
    backup=OUT/"scene-before-grid.json"
    if not backup.exists():atomic_bytes(backup,scene_path.read_bytes())
    scene=read(backup)
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    west,south,east,north=meta["bbox"];cx=(west+east)/2;cy=(south+north)/2
    regions=[]
    for p in parcels:
        g=Polygon(p["boundary"],p.get("holes",[]))
        if not g.is_valid:continue
        g=affine_transform(g,[size/1000,0,0,size/1000,-size/2+dx,-size/2-dy])
        if g.area>=7:regions.append((g,p))
    # Recover numeric labels classified as parcels only where the region
    # closely matches a building footprint. Never infer from nearby labels.
    from shapely.strtree import STRtree
    footprints=[footprint(b) for b in scene["historical"]]
    footprints=[g for g in footprints if not g.is_empty and g.area>=7]
    index=STRtree(footprints)
    recovered=0
    for g,p in regions:
        if p.get("label_kind")!="parcel" or p.get("number_conflict") or not re.fullmatch(r"\d+[a-zA-Z]?",str(p.get("number") or "")):continue
        matches=[]
        for i in index.query(g):
            fp=footprints[int(i)]
            overlap=g.intersection(fp).area
            if overlap/g.area>=.75 and overlap/fp.area>=.60:matches.append(fp)
        if len(matches)==1:
            p["label_kind"]="house"
            p["house_number_inferred"]=True
            recovered+=1
    print(f"{recovered} numerische Flächenbeschriftungen geometrisch als Hausnummern zugeordnet (nicht separat OCR-bestätigt).",flush=True)
    with rasterio.open(SOURCE/"terrain.tif") as ds:terrain=ds.read(1)
    import math
    output=[];changed=0;rejected=[];removed_shapes=[]
    if not regions:raise RuntimeError('Keine verwertbaren Grenzflächen; Gebäude bleiben unverändert.')
    def reject(b,fp,reason):
        if not fp.is_empty:removed_shapes.append(fp)
        rect=fp.minimum_rotated_rectangle
        dims=[math.dist(a,c) for a,c in zip(list(rect.exterior.coords),list(rect.exterior.coords)[1:])] if rect.geom_type=='Polygon' else [0]
        rejected.append({'id':b['id'],'width':round(min(dims),2),'length':round(max(dims),2),'area':round(fp.area,2),'reason':reason})
    for b in scene["historical"]:
        fp=footprint(b)
        if fp.is_empty or fp.area<7:output.append(b);continue
        candidates=[]
        for g,p in regions:
            overlap=g.intersection(fp).area
            if overlap/g.area>=.75 and overlap>=7:
                candidates.append((g,p))
        coverage=unary_union([g for g,p in candidates]).intersection(fp).area/fp.area if candidates else 0
        if coverage<.80:
            rect=fp.minimum_rotated_rectangle
            dims=[math.dist(a,c) for a,c in zip(list(rect.exterior.coords),list(rect.exterior.coords)[1:])] if rect.geom_type=='Polygon' else [0]
            length=max(dims)
            effective=fp.area/max(length,.01)
            compactness=4*math.pi*fp.area/max(fp.length**2,.01)
            # Curved paths can have a wide bounding box despite being thin.
            strip_width=2*fp.area/max(fp.length,.01)
            if coverage<.15 and b.get('type')=='estimated' and length>=15 and ((length/max(min(dims),.01)>=5 and effective<4) or (compactness<.18 and strip_width<4)):
                reject(b,fp,'Wegverdacht: schmaler oder gekrümmter Streifen ohne passenden Grenzumriss');continue
            output.append(b);continue
        if b.get('type')!='estimated':
            # Preserve original detailed roof, tower and wall geometry.
            numbers={str(p["number"]) for g,p in candidates if p.get("label_kind")=="house" and p.get("number") and not p.get("number_conflict")}
            if len(numbers)==1:b["grid_house_number"]=next(iter(numbers))
            output.append(b);continue
        pieces=[]
        for j,(g,p) in enumerate(candidates):
            smooth=g.simplify(max(.30,size/2048*1.5),preserve_topology=True)
            for k,q in enumerate(parts(smooth)):
                if q.area<7:continue
                world=affine_transform(q,[1,0,0,-1,cx,cy])
                item=model_building(world,terrain,str(b["id"])+"-grid-"+str(j)+"-"+str(k))
                if p.get("label_kind")=="house" and p.get("number") and not p.get("number_conflict"):
                    item["grid_house_number"]=p["number"]
                pieces.append(item)
        if pieces:output.extend(pieces);changed+=1
        else:output.append(b)
    clean=[]
    for b in output:
        fp=footprint(b)
        if b.get("type")=="estimated" and not fp.is_empty:
            rect=fp.minimum_rotated_rectangle
            if rect.geom_type=="Polygon":
                c=list(rect.exterior.coords)
                dims=[math.dist(c[i],c[i+1]) for i in range(4)]
                width,length=min(dims),max(dims)
                effective=fp.area/max(length,.01)
                if length>=12 and length/max(width,.01)>=7 and effective<2.2:
                    reject(b,fp,"Extrem schmaler, langgezogener Grundriss")
                    continue
        clean.append(b)
    from PIL import Image,ImageDraw
    import io
    base=Image.open(OUT/"registered.png").convert("RGBA")
    w,h=base.size
    overlay=Image.new("RGBA",base.size)
    def pixels(ring):
        return [((x/size+.5)*w,(z/size+.5)*h) for x,z in ring.coords]
    for shape in removed_shapes:
        for poly in parts(shape):
            layer=Image.new("RGBA",base.size)
            draw=ImageDraw.Draw(layer)
            draw.polygon(pixels(poly.exterior),fill=(255,0,0,125),outline=(200,0,0,255),width=3)
            for hole in poly.interiors:draw.polygon(pixels(hole),fill=(0,0,0,0))
            overlay=Image.alpha_composite(overlay,layer)
    buf=io.BytesIO()
    Image.alpha_composite(base,overlay).convert("RGB").save(buf,format="PNG")
    atomic_bytes(OUT/"removed-buildings.png",buf.getvalue())
    scene["building_cleanup"]={"removed":rejected}
    for b in rejected:print(f"Gebäude entfernt: {b['id']} · {b['width']} × {b['length']} m · {b['reason']}",flush=True)
    scene["historical"]=clean
    write_json(scene_path,scene)
    print(f"{changed} Gebäudegrundrisse aus Grenzkarte aktualisiert; {len(clean)} historische Gebäude.",flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--refresh",action="store_true",help="Grenzbild und OCR neu abrufen (kostenpflichtig)")
    parser.add_argument("--refresh-ocr",action="store_true",help="Nur Nummern neu lesen")
    parser.add_argument("--boundaries-only",action="store_true",help="Nur Grenzbild erzeugen, keine OCR-Anfrage")
    args=parser.parse_args()
    if not (OUT/"scene.json").exists():raise SystemExit("Zuerst die Rekonstruktion dieses Ortes abschließen.")
    source=SOURCE/"historic.png";sd=digest(source.read_bytes());meta=read(OUT/"manifest.json")
    original=Image.open(source).convert("RGB")
    if original.width!=original.height:raise SystemExit("Für die deckungsgleiche 2K-Grenzkarte wird ein quadratischer Originalscan benötigt.")
    image_model=os.getenv("FACIDRA_BOUNDARY_MODEL","gemini-nano-banana-3")
    text_model=os.getenv("FACIDRA_PARCEL_MODEL","gemini-helium")
    raw_path=OUT/"parcel-grid-raw.png";raw_meta=OUT/"parcel-grid-meta.json";ocr_path=OUT/"parcel-grid-ocr.json"
    sig={"version":VERSION,"source":sd,"model":image_model}
    need_image=args.refresh or not raw_path.exists() or not cached(raw_meta,sig)
    def ocr_signature():return {"version":VERSION,"source":sd,"grid":digest(raw_path.read_bytes()),"model":text_model}
    need_ocr=not args.boundaries_only and (need_image or args.refresh_ocr or not cached(ocr_path,ocr_signature()))
    key=None
    if need_image or need_ocr:
        print(f"Kostenpflichtig: {int(need_image)} Nano-Banana-2K-Bildanfrage + {int(need_ocr)} Gemini-Leseanfrage. Keine automatischen Wiederholungen.",flush=True)
        if input("Fortfahren? [j/N] ").strip().lower() not in ("j","y"):return
        key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or getpass.getpass("Gemini API-Key: ")
    if need_image:
        print("Gemini zeichnet alle Grenzlinien (ganzer Ausschnitt, 2K) …",flush=True)
        content,usage=request(key,{"model":image_model,"input":[image_input(original),{"type":"text","text":BOUNDARY_PROMPT}],"generation_config":{"thinking_level":"high"},"response_format":{"type":"image","mime_type":"image/png","image_size":"2K","aspect_ratio":"1:1"}},"parcel-grid-image")
        images=[c for c in content if c.get("type")=="image" and c.get("data")]
        if len(images)!=1:raise RuntimeError("Gemini lieferte nicht genau ein Grenzbild.")
        data=base64.b64decode(images[0]["data"],validate=True)
        with Image.open(io.BytesIO(data)) as im:
            if im.format!="PNG" or im.width!=im.height or not 1800<=im.width<=2304:raise ValueError("Grenzbild hat nicht das erwartete quadratische 2K-PNG-Format.")
            im.verify()
        atomic_bytes(raw_path,data);write_json(raw_meta,{"signature":sig,"usage":usage})
        print("Gemini-Grenzbild gespeichert; im Browser sichtbar. Verbrauch:",json.dumps(usage),flush=True)
    else:print("Gespeichertes Grenzbild verwendet (kostenlos).",flush=True)
    grid=Image.open(raw_path).convert("RGB")
    region,parcels,by_region=partition(grid)
    print(f"{len(parcels)} Flächen aus zusammenhängenden Bildregionen — einschließlich kleiner und unnummerierter Flächen.",flush=True)
    osig=ocr_signature()
    if need_ocr:
        print("Gemini liest Nummern im Original mit Grenzbild als Referenz …",flush=True)
        content,usage=request(key,{"model":text_model,"input":[image_input(original),image_input(grid),{"type":"text","text":OCR_PROMPT}],"generation_config":{"thinking_level":"minimal","max_output_tokens":32768},"response_format":{"type":"text","mime_type":"application/json","schema":SCHEMA}},"parcel-grid-ocr")
        text="".join(c.get("text","") for c in content if c.get("type")=="text")
        atomic_bytes(OUT/"parcel-grid-ocr-response.txt",text.encode())
        raw=json.loads(text)
        if not isinstance(raw.get("readings"),list):raise ValueError("Keine verwertbare OCR-Antwort.")
        raw.update(signature=osig,usage=usage);write_json(ocr_path,raw)
        print("Gemini-Verbrauch:",json.dumps(usage),flush=True)
    raw=read(ocr_path) if cached(ocr_path,osig) else {}
    houses,unassigned=apply_readings(raw,region,by_region)
    from collections import Counter
    print('OCR-Kategorien:',dict(Counter(r.get('kind') for r in raw.get('readings',[]))),flush=True)
    refine_buildings(meta,parcels)
    write_json(OUT/"parcel-grid.json",{"version":VERSION,"bbox":meta["bbox"],"source_sha256":sd,"grid_sha256":osig["grid"],"ocr_complete":bool(raw),"parcels":parcels,"house_numbers":houses,"unassigned":unassigned})
    details=build_details(OUT);write_json(OUT/"details.json",details)
    print(f"{len(parcels)} Flächen · {sum(bool(p.get('number')) for p in parcels)} mit Nummer/Buchstabe · {len(houses)} direkt gelesene Hausnummern · {sum(bool(p.get('house_number_inferred')) for p in parcels)} geometrisch zugeordnete Nummern. Bodentextur bleibt unverändert.",flush=True)
if __name__=="__main__":main()
