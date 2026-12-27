"""Optional, cached high-detail passes for unread house numbers and parcel boundaries."""
import argparse, base64, getpass, hashlib, importlib.util, io, json, math, os
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from shapely.geometry import Polygon,box
from shapely import make_valid
from reconstruction import OUT,SOURCE,write_json
from historical_details import read,footprint,build_details

spec=importlib.util.spec_from_file_location("crop_helper",Path(__file__).with_name("annotate-house-numbers.py"))
helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)

def ask(key,model,im,prompt,schema,cache):
    buf=io.BytesIO();im.save(buf,"PNG")
    payload={"model":model,"input":[{"type":"image","mime_type":"image/png","data":base64.b64encode(buf.getvalue()).decode()},{"type":"text","text":prompt}],"generation_config":{"thinking_level":"minimal","max_output_tokens":16384},"response_format":{"type":"text","mime_type":"application/json","schema":schema}}
    req=Request("https://generativelanguage.googleapis.com/v1beta/interactions",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json","x-goog-api-key":key,"Api-Revision":"2026-05-20"},method="POST")
    try:
        with urlopen(req,timeout=300) as r: response=json.load(r)
    except HTTPError as exc:
        cache.with_suffix(".error.json").write_bytes(exc.read());raise SystemExit(f"Gemini HTTP {exc.code}; kein Neuversuch. Bisherige Daten bleiben gespeichert.")
    write_json(cache.with_suffix(".raw.json"),response)
    if response.get("status") not in (None,"completed"):raise SystemExit("Unvollständige Gemini-Antwort; kein Neuversuch.")
    raw=json.loads("".join(c.get("text","") for step in response.get("steps",[]) if step.get("type")=="model_output" for c in step.get("content",[]) if c.get("type")=="text"))
    required=schema["required"][0]
    if not isinstance(raw.get(required),list):raise SystemExit("Unbrauchbare Antwort, Rohantwort gespeichert.")
    write_json(cache,raw);return raw

def approve(n,model):
    if not n:return None
    print(f"{n} zusätzliche kostenpflichtige Gemini-Anfragen ({model}); keine automatische Wiederholung.",flush=True)
    if input("Fortfahren? [j/N] ").strip().lower() not in ("j","y"):raise SystemExit(0)
    return os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or getpass.getpass("Gemini API-Key: ")

def crop_reader(meta,source,zoom):
    im=Image.open(source).convert("RGB");west,south,east,north=meta["bbox"];size=east-west
    # Prefer authentic tiles over enlarged scans. Fall back only if unavailable.
    p=helper.p;url=None
    if zoom>p.Z:
        try:
            src=json.loads(p.fetch(p.HIST_META,"historisch.json"));u=src["urls"][0]
            from urllib.parse import urlparse
            if src.get("type")=="xyz" and not src.get("tileGridId") and urlparse(u).hostname in {f"intergeo{i}.bayernwolke.de" for i in range(31,41)}:
                mx=src.get("maxZoom",src.get("maxzoom"));zoom=min(zoom,int(mx)) if isinstance(mx,(int,float)) else zoom
                if zoom>p.Z:url=u
        except (OSError,ValueError,TypeError,KeyError):pass
    def crop(bounds):
        nonlocal url
        a,b,c,d=bounds
        if url:
            try:return helper.native_crop((west+a*size,north-d*size,west+c*size,north-b*size),zoom,url)
            except (OSError,ValueError,RuntimeError) as exc:
                print(f"Höherer Zoom nicht verfügbar ({exc}); verwende Originalscan.",flush=True);url=None
        w,h=im.size
        return im.crop((round(a*w),round(b*h),round(c*w),round(d*h)))
    return crop

def house_pass(scene,meta,source,model,args,digest):
    details=build_details(OUT)
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    def norm(x,z):return ((x-dx)/size+.5,(z+dy)/size+.5)
    fingerprint=hashlib.sha256((OUT/"scene.json").read_bytes()).hexdigest()[:12]
    previous_path=OUT/"house-annotations.json";previous=read(previous_path) if previous_path.exists() else {}
    attempted=set(previous.get("target_attempted",[])) if previous.get("target_scene")==fingerprint else set()
    targets=[]
    for i,b in enumerate(scene["historical"]):
        if details["buildings"][i].get("number") or (i in attempted and not args.retry_unread):continue
        g=footprint(b)
        if g.is_empty or g.area<3:continue
        q=g.representative_point();u,v=norm(q.x,q.y)
        if not (0<=u<=1 and 0<=v<=1):continue
        x0,z0,x1,z1=g.bounds;a,b0=norm(x0,z0);c,d=norm(x1,z1)
        span=max(c-a,d-b0,13/size)*1.6
        center=((a+c)/2,(b0+d)/2)
        bounds=(max(0,center[0]-span/2),max(0,center[1]-span/2),min(1,center[0]+span/2),min(1,center[1]+span/2))
        targets.append((i,[u*1000,v*1000],bounds))
    # Stable batches of 12; use scene digest so indices cannot reference a different scene.
    folder=OUT/"house-target-ocr"/f"{model}-{args.zoom}-{digest[:10]}-{fingerprint}"
    folder.mkdir(parents=True,exist_ok=True)
    batches=[targets[i:i+12] for i in range(0,len(targets),12)]
    paths=[folder/("batch-"+hashlib.sha256(str([i for i,_,_ in group]).encode()).hexdigest()[:16]+".json") for group in batches]
    print(f"{len(targets)} noch nicht zugeordnete Gebäude · {len(batches)} Bildtafeln.",flush=True)
    key=approve(sum(args.retry_unread or not f.exists() for f in paths),model)
    crop=crop_reader(meta,source,args.zoom) if key else None
    if previous.get("bbox")!=meta["bbox"]:
        prev=OUT/"parcel-annotations.json";previous=read(prev) if prev.exists() else {}
    found=list(previous.get("house_numbers",[])) if previous.get("bbox")==meta["bbox"] else []
    schema={"type":"object","properties":{"readings":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string"},"number":{"type":"string"}},"required":["id","number"]}}},"required":["readings"]}
    prompt="Read the historical house number of ONLY the centered target building in each separate image panel. The B identifiers printed on the outside header are artificial reference IDs, NEVER historical numbers. Use only a legible number actually in or clearly attached to the centered building, not a neighbor or parcel number. Preserve suffixes and fractions, omit unreadable numbers. Return JSON readings with id (the B identifier from the header) and number (historical number). Do not guess or repeat IDs as numbers. Check every panel."
    for j,(group,path) in enumerate(zip(batches,paths),1):
        lookup={f"B{i}":point for i,point,_ in group}
        if path.exists() and not args.retry_unread:raw=read(path)
        else:
            board=Image.new("RGB",(4*440,math.ceil(len(group)/4)*472),"white");draw=ImageDraw.Draw(board)
            try:font=ImageFont.truetype("DejaVuSans.ttf",25)
            except OSError:font=ImageFont.load_default()
            for k,(i,point,bounds) in enumerate(group):
                xx=(k%4)*440;yy=(k//4)*472
                draw.text((xx+12,yy+4),f"B{i}",fill="black",font=font)
                patch=crop(bounds);patch.thumbnail((424,424),Image.Resampling.LANCZOS)
                if max(patch.size)<424:patch=patch.resize(tuple(round(d*424/max(patch.size)) for d in patch.size),Image.Resampling.LANCZOS)
                board.paste(patch,(xx+(440-patch.width)//2,yy+35+(424-patch.height)//2))
            board.save(path.with_suffix(".png"))
            raw=ask(key,model,board,prompt,schema,path)
        seen=set()
        for item in raw["readings"]:
            try:
                ident=item["id"];n=item["number"].strip()
                if ident not in lookup or ident in seen or not n or len(n)>24:continue
                seen.add(ident);found.append({"number":n,"point":lookup[ident],"building_index":int(ident[1:]),"scene_fingerprint":fingerprint})
            except (KeyError,AttributeError,TypeError):continue
        print(f"Hausnummern: Tafel {j}/{len(batches)} · {len(found)} Lesungen insgesamt.",flush=True)
        attempted.update(i for i,_,_ in group)
        write_json(previous_path,{"bbox":meta["bbox"],"source_sha256":digest,"house_numbers":found,"grid":previous.get("grid"),"target_scene":fingerprint,"target_attempted":sorted(attempted)})
    return

def polygons(g):
    if g.geom_type=="Polygon":return [g]
    return [p for child in getattr(g,"geoms",[]) for p in polygons(child)]

def parcel_pass(scene,meta,source,model,args,digest):
    grid=args.grid;size=scene["size"];margin=min(.08,35/size)
    folder=OUT/"parcel-tile-ocr"/f"{model}-{args.zoom}-{grid}-{digest[:12]}"
    folder.mkdir(parents=True,exist_ok=True)
    jobs=[(x,y) for y in range(grid) for x in range(grid)]
    key=approve(sum(not (folder/f"{x}-{y}.json").exists() for x,y in jobs),model)
    crop=crop_reader(meta,source,args.zoom) if key else None
    point={"type":"array","items":{"type":"number"}}
    schema={"type":"object","properties":{"parcels":{"type":"array","items":{"type":"object","properties":{"number":{"type":"string"},"boundary":{"type":"array","items":point},"house_number":{"type":"string"},"association_evidence":{"type":"string"},"open_at_edge":{"type":"boolean"}},"required":["boundary","open_at_edge"]}}},"required":["parcels"]}
    prompt="""Trace ALL individual cadastral parcels visible in this historical Bavarian cadastral map crop, including small yards, gardens, fields, woodland plots, and unnumbered parcels. Do not group nearby parcels into a big polygon. Follow the actual visible dividing lines, not land-use colors. Return one polygon per plot with its printed parcel number when readable, otherwise omit number. Coordinates [x,y] 0..1000 across the entire crop, x from left to right, y from top to bottom. Trace precisely; mark open_at_edge true when a plot runs beyond crop. Include optional house_number and quote association_evidence only if explicitly printed; do not infer ownership. Ignore house numbers as parcel numbers. Return JSON parcels. Do not invent boundaries, do not stop after the largest plots."""
    collected=[]
    for j,(x,y) in enumerate(jobs,1):
        a,b,c,d=x/grid,y/grid,(x+1)/grid,(y+1)/grid
        u0,v0,u1,v1=max(0,a-margin),max(0,b-margin),min(1,c+margin),min(1,d+margin)
        path=folder/f"{x}-{y}.json"
        if path.exists():raw=read(path)
        else:
            im=helper.upscale(crop((u0,v0,u1,v1)));im.save(path.with_suffix(".png"));raw=ask(key,model,im,prompt,schema,path)
        for item in raw["parcels"]:
            try:
                pts=item["boundary"]
                if not all(len(v)==2 and all(isinstance(n,(int,float)) and 0<=n<=1000 for n in v) for v in pts):continue
                geom=make_valid(Polygon([(u0+px/1000*(u1-u0),v0+py/1000*(v1-v0)) for px,py in pts])).intersection(box(0,0,1,1))
                for g in polygons(geom):
                    if g.area*size*size<3:continue
                    collected.append((g,dict(item)))
            except (TypeError,ValueError,KeyError):continue
        print(f"Flurstücke: Ausschnitt {j}/{len(jobs)} · {len(collected)} Konturen vor Zusammenführung.",flush=True)
    # Merge overlapping fragments of the same numbered plot conservatively.
    # Prefer refined polygons over older coarse polygons, but retain old isolated ones.
    old=OUT/"parcel-annotations.json";old_raw=read(old) if old.exists() else {}
    merged=[]
    for g,item in sorted(collected,key=lambda pair:pair[0].area,reverse=True):
        number=str(item.get("number") or "").strip()
        match=None;duplicate=False
        for k,(h,other) in enumerate(merged):
            overlap=g.intersection(h).area/min(g.area,h.area)
            same=number and number==str(other.get("number") or "").strip()
            if same and overlap>=.12:
                ug=g.union(h)
                if ug.geom_type=="Polygon":match=(k,ug);break
            if overlap>=.65 and (not number or not other.get("number") or same):duplicate=True;break
        if match:
            k,ug=match;prior=merged[k][1];merged[k]=(ug,{**item,**prior,"open_at_edge":bool(prior.get("open_at_edge") or item.get("open_at_edge"))})
        elif not duplicate:merged.append((g,item))
    for item in old_raw.get("parcels",[]) if old_raw.get("bbox")==meta["bbox"] else []:
        try:
            g=Polygon([(x/1000,y/1000) for x,y in item["boundary"]])
            if not g.is_valid or g.area<=0:continue
            if all(g.intersection(h).area/min(g.area,h.area)<.25 for h,_ in merged):merged.append((g,item))
        except (TypeError,ValueError,KeyError):continue
    result=[]
    for g,item in merged:
        result.append({**item,"boundary":[[round(x*1000,4),round(y*1000,4)] for x,y in g.exterior.coords]})
    write_json(OUT/"parcel-refined.json",{"bbox":meta["bbox"],"source_sha256":digest,"parcels":result,"grid":grid,"model":model})
    print(f"{len(result)} Flurstückskonturen nach Zusammenführung.",flush=True)

def main():
    parser=argparse.ArgumentParser();parser.add_argument("mode",choices=["houses","parcels"]);parser.add_argument("--zoom",type=int,choices=[18,19,20],default=20);parser.add_argument("--grid",type=int,choices=[2,3,4,5],default=3);parser.add_argument("--retry-unread",action="store_true");args=parser.parse_args()
    if not (OUT/"scene.json").exists():raise SystemExit("Zuerst die Rekonstruktion abschließen.")
    scene=read(OUT/"scene.json");meta=read(OUT/"manifest.json");source=SOURCE/"historic.png";digest=hashlib.sha256(source.read_bytes()).hexdigest()
    model=os.getenv("FACIDRA_HOUSE_MODEL" if args.mode=="houses" else "FACIDRA_PARCEL_MODEL","gemini-helium")
    (house_pass if args.mode=="houses" else parcel_pass)(scene,meta,source,model,args,digest)
    details=build_details(OUT);write_json(OUT/"details.json",details)
    print(f'{sum(bool(b.get("number")) for b in details["buildings"])} Hausnummern · {len(details["parcels"])} Flurstücke. Boden unverändert.',flush=True)
if __name__=="__main__":main()
