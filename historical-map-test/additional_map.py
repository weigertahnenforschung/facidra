"""Fourth image-reading cycle: verbatim map labels and historical legend symbols.

Coordinates are normalized against the original scan, never the generated masks.
Raw tile evidence is cached independently from building/parcel associations.
"""
import argparse, getpass, hashlib, json, math, os, unicodedata
from pathlib import Path
from PIL import Image

VERSION=2
from difflib import SequenceMatcher
TARGET_KINDS=['building','water','road','field','meadow','forest','garden','land_area','settlement','point','none']
LEGEND=Path(__file__).with_name("additional-map-legend.jpg")
TEXT_KINDS=["street","field_name","settlement","district","water_name","building_name","destination","other_text"]
SYMBOL_KINDS=["waterwheel","sawmill","hammer_mill","windmill","ornamental_fountain","arcade","gold","silver","copper","alum","mercury","iron","lead","salt","sulfur","wayside_cross","field_chapel","wayside_shrine","glassworks","smelter","shaft","adit","lime_kiln","charcoal_site","signpost","milestone","toll_sign","sluice","ship_mill"]
BUILDING_KINDS={"waterwheel","sawmill","hammer_mill","windmill","arcade","gold","silver","copper","alum","mercury","iron","lead","salt","sulfur","glassworks","smelter","shaft","adit","ship_mill"}
METRICS={"waterwheel":18,"sawmill":18,"ship_mill":18}
PROMPT="""Read historical cartographic evidence, NOT a reconstruction. Image 1 is the actual original map. If provided, image 2 is the Bavarian Uraufnahme legend, a REFERENCE ONLY; never report its contents as map findings. Read every visible meaningful historical inscription (street names, alley names, road destinations, field and meadow names, names spanning many plots, water names, settlement and district names, named houses, mills, other meaningful words/abbreviations and notes). Preserve original spelling, capitalization and diacritics; mark uncertainty rather than inventing text. Return individual printed occurrences, not one row per parcel. Ignore ordinary house/parcel numbers (separate OCR), isolated survey numbers and pure map decoration. Include meaningful mixed text and numbers. For long curved or widely spaced labels, give one bounding box around all the letters and one centre point. A label's ink extent is NOT its geographic boundary.
Read actual tiny historical symbols using the legend: waterwheel = small dark circle with outward radial strokes, often in water adjoining a building via an outlined rectangular wheel housing; record EVERY distinct wheel even if two or three belong to one building. Mark the wheel centre itself and give a separate building_point inside the associated actual footprint ONLY when the original shows a visible connection or clear immediate relation. A sawmill has a wheel and a comb-like saw mark; record the saw mark separately as sawmill, and each actual wheel as waterwheel (do not duplicate a single symbol). Hammer mill has two crossed hammers at/on a building, not a random cross. Windmill is a four-blade windmill sign, ornamental fountain (Prachtbrunnen) is a radial blue fountain sign, not an ordinary well or survey point; arcade (Bögen) is a rectangular strip subdivided by diagonal dashed X marks, not an ordinary house, bridge or crossed hammers. Mineral marks: gold circle with central dot, silver crescent, copper Venus-like sign, alum small ring, mercury Mercury-like sign, iron Mars-like sign, lead circle with small star/cross strokes above (as drawn in legend), salt circle/oval with horizontal stroke, sulfur triangle with cross below. Record the symbol only when it clearly matches the reference; these do NOT prove a particular industry or ownership. Also look for wayside crosses, field chapels, wayside shrines, glassworks, smelters, mine shafts/adits, lime kilns, charcoal sites, road signs, milestones, toll signs, sluices and ship mills as explicitly marked. Do not confuse markings with letters, survey points, cemetery crosses, boundary ticks, plain buildings or bridges. On non-Bavarian sheets use legend only as comparison, not as proof of the same conventions.
For every item return kind, exact text for inscriptions (empty for symbols), central point [x,y], bbox [left,top,right,bottom] of actual ink, confidence high/medium/low, brief visible evidence, and building_point [x,y] only if identifiable, otherwise omit. All coordinates are normalized 0..1000 relative to IMAGE 1 ONLY, x right y down. For every inscription separately locate its actual geographic referent using visual context, not merely the ink centre or closest object. Return target_kind, target_points (array of normalized [x,y] pairs on image 1), target_shape (point/line/area/none), target_confidence and target_evidence explaining the visible connection. A mill or named house must have a target inside the actual building footprint even when the ink is on an adjacent field; use mill race and wheel housing context. A river, lake or stream must have targets INSIDE the mapped water, never in adjacent gardens or houses. For street labels use points on the actual named lane, not the entire connected network. For field, meadow or forest names spanning several parcels give two points along the extent or three or more forming a plausible area, inside the actual relevant land, not inside buildings or waterways. Do not infer exact boundaries. Choose target_kind by semantic meaning and map evidence. For symbols indicate the related building if visible, otherwise the symbol itself. If unclear return target_kind none, target_points [], target_shape none, low confidence. Do not guess missing letters or objects. Inspect watercourses and wheel housings systematically, including small adjacent wheels. Return empty list if no evidence."""
SCHEMA={"type":"object","properties":{"items":{"type":"array","items":{"type":"object","properties":{
    "kind":{"type":"string","enum":TEXT_KINDS+SYMBOL_KINDS},"text":{"type":"string"},"point":{"type":"array","items":{"type":"number"}},"bbox":{"type":"array","items":{"type":"number"}},"confidence":{"type":"string","enum":["high","medium","low"]},"evidence":{"type":"string"},"building_point":{"type":"array","items":{"type":"number"}},"target_kind":{"type":"string","enum":TARGET_KINDS},"target_points":{"type":"array","items":{"type":"array","items":{"type":"number"}}},"target_shape":{"type":"string","enum":["point","line","area","none"]},"target_confidence":{"type":"string","enum":["high","medium","low"]},"target_evidence":{"type":"string"}},"required":["kind","text","point","bbox","confidence","evidence","target_kind","target_points","target_shape","target_confidence","target_evidence"]}}},"required":["items"]}

def digest(data):return hashlib.sha256(data).hexdigest()
def load(path):
    try:
        value=json.loads(path.read_text())
        return value if isinstance(value,dict) else {}
    except (OSError,ValueError):return {}
def coords(v,n):
    if not isinstance(v,list) or len(v)!=n or any(isinstance(x,bool) or not isinstance(x,(int,float)) or not math.isfinite(x) or not 0<=x<=1000 for x in v):raise ValueError("invalid coordinates")
    return v
def normalized_text(t):
    return " ".join(unicodedata.normalize("NFKC",t).casefold().split())

def scan(original,region,out,source_hash,extent,key,model,refresh=False):
    from parcel_grid import image_input, request, atomic_bytes
    cache=out/"additional-map-tiles"
    if refresh and cache.exists():
        import time
        cache.rename(out/("additional-map-tiles-backup-"+str(time.time_ns())))
    cache.mkdir(exist_ok=True)
    legend=Image.open(LEGEND).convert("RGB")
    signature={"version":VERSION,"source_sha256":source_hash,"scan_sha256":digest(original.tobytes()),"scan_size":list(original.size),"legend_sha256":digest(LEGEND.read_bytes()),"bbox":extent,"model":model,"region":region}
    w,h=original.size
    tiles=[("overview",(0,0,w,h),True)]
    for row in range(2):
        for col in range(2):
            marginx=round(w*.12);marginy=round(h*.12)
            tiles.append((f"{row}-{col}",(max(0,col*w//2-marginx),max(0,row*h//2-marginy),min(w,(col+1)*w//2+marginx),min(h,(row+1)*h//2+marginy)),False))
    tiles += [("mills-"+ident,crop,False) for ident,crop,overview in tiles if not overview]
    from concurrent.futures import ThreadPoolExecutor,as_completed
    from threading import Event
    stopped=Event()
    legend_input=image_input(legend)
    def fetch_tile(i,tile):
        ident,(a,b,c,d),overview=tile
        if stopped.is_set():raise RuntimeError("Zusatzanfragen nach Fehler gestoppt.")
        sig={**signature,"tile":ident,"crop":[a,b,c,d]}
        file=cache/(ident+".json");raw=load(file)
        if raw.get("signature")!=sig or not isinstance(raw.get("items"),list):
            crop=original.crop((a,b,c,d))
            if overview:crop.thumbnail((2400,2400),Image.Resampling.LANCZOS)
            prompt=PROMPT+("\nThis is a full-sheet context pass: return text labels, particularly long names crossing parcels, and their geographic referents." if overview else "\nThis is a detail crop. Return all complete labels and all symbols in the crop, including its margins. Do not return a truncated name as if complete.")
            if ident.startswith("mills-"):prompt=PROMPT+"\nFocused second inspection: return ONLY waterwheel, sawmill, hammer_mill, windmill and ship_mill symbols. Sweep every watercourse and attachment, including very small marks and each distinct wheel. No text readings."
            payload={"model":model,"input":[image_input(crop),legend_input,{"type":"text","text":prompt}],"generation_config":{"thinking_level":"medium","max_output_tokens":32768},"response_format":{"type":"text","mime_type":"application/json","schema":SCHEMA}}
            print(f"Gemini Zusatzinformationen · {i+1}/{len(tiles)} ({ident})",flush=True)
            if stopped.is_set():raise RuntimeError("Zusatzanfragen nach Fehler gestoppt.")
            try:content,usage=request(key,payload,"additional-map-"+ident)
            except Exception:
                stopped.set();raise
            txt="".join(v.get("text","") for v in content if v.get("type")=="text")
            atomic_bytes(cache/(ident+"-response.txt"),txt.encode())
            raw=json.loads(txt)
            if not isinstance(raw,dict) or not isinstance(raw.get("items"),list):raise ValueError("Keine verwertbare Zusatzinformationen-Antwort.")
            raw.update(signature=sig,usage=usage);atomic_bytes(file,json.dumps(raw,ensure_ascii=False).encode())
        else:print(f"Zusatzinformationen {i+1}/{len(tiles)} · gespeicherte Antwort",flush=True)
        return raw
    # Keep concurrent image-analysis calls bounded so large map scans do not
    # create a burst of unbounded requests. Commit each successful tile first.
    workers=1 if os.getenv("FACIDRA_PARALLEL_AI","1")=="0" else max(1,min(3,int(os.getenv("FACIDRA_ADDITIONAL_WORKERS","2"))))
    responses={}
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures={pool.submit(fetch_tile,i,tile):i for i,tile in enumerate(tiles)}
        error=None
        for future in as_completed(futures):
            try:responses[futures[future]]=future.result()
            except Exception as exc:
                if error is None:error=exc
                stopped.set()
                for pending in futures:pending.cancel()
        if error is not None:raise error
    found=[];usages=[]
    for i,(ident,(a,b,c,d),overview) in enumerate(tiles):
        raw=responses[i]
        usages.append(raw.get("usage",{}))
        def point(v):
            x,y=coords(v,2)
            return [round((a+x/1000*(c-a))/w*1000,4),round((b+y/1000*(d-b))/h*1000,4)]
        for r in raw["items"]:
            try:
                kind=r["kind"]
                if kind not in TEXT_KINDS+SYMBOL_KINDS or (overview and kind not in TEXT_KINDS):continue
                t=str(r["text"]).strip()[:300] if kind in TEXT_KINDS else ""
                if kind in TEXT_KINDS and (not t or not any(ch.isalpha() for ch in t)):continue
                p=point(r["point"]);x0,y0,x1,y1=coords(r["bbox"],4)
                if x0>=x1 or y0>=y1:continue
                box=point([x0,y0])+point([x1,y1])
                confidence=r["confidence"]
                if confidence not in ("high","medium","low"):continue
                item={"kind":kind,"text":t,"source_point":p,"source_bbox":box,"confidence":confidence,"evidence":str(r["evidence"])[:500],"tile":ident}
                if (kind in BUILDING_KINDS or kind=="building_name") and r.get("building_point"):
                    try:item["source_building_point"]=point(r["building_point"])
                    except ValueError:pass
                try:
                    tk=r.get("target_kind","none")
                    if tk in TARGET_KINDS and tk!="none":
                        item.update(target_kind=tk,source_target_points=[point(v) for v in r.get("target_points",[])[:20]],target_shape=r.get("target_shape","point"),target_confidence=r.get("target_confidence","low"),target_evidence=str(r.get("target_evidence",""))[:500])
                except (ValueError,TypeError):pass
                found.append(item)
            except (TypeError,KeyError,ValueError):continue
        print(f"Zusatzinformationen · {len(raw['items'])} Lesungen im Abschnitt",flush=True)
    # Merge matching observations only across overlapping images. Never collapse
    # separate wheels within one image or identical names in distant locations.
    def overlap(a,b):
        x0,y0,x1,y1=a;x2,y2,x3,y3=b
        common=max(0,min(x1,x3)-max(x0,x2))*max(0,min(y1,y3)-max(y0,y2))
        return common/max(1e-8,min((x1-x0)*(y1-y0),(x3-x2)*(y3-y2)))
    priority={"high":3,"medium":2,"low":1}
    unique=[]
    for r in sorted(found,key=lambda r:(r["tile"]=="overview",-priority[r["confidence"]])):
        match=None
        for old in unique:
            if old["kind"]!=r["kind"]:continue
            a,b=normalized_text(old["text"]),normalized_text(r["text"])
            similar=a==b or (min(len(a),len(b))>=5 and SequenceMatcher(None,a,b).ratio()>=.82)
            if not similar:continue
            dist=math.dist(r["source_point"],old["source_point"])
            ov=overlap(r["source_bbox"],old["source_bbox"])
            same_tile=r["tile"] in old["observed_tiles"]
            if r["kind"] in TEXT_KINDS:
                if ov>=(.65 if same_tile else .18):match=old;break
            elif not same_tile and ov>=.35 and dist<=2.5:match=old;break
        if match:
            match["observed_tiles"].append(r["tile"])
            # Retain independent observations, including potentially conflicting building points.
            match["observations"].append(r)
            if r["text"] and r["text"]!=match["text"]:
                match["alternative_readings"]=list(dict.fromkeys(match.get("alternative_readings",[])+[r["text"]]))
            if priority.get(r.get("target_confidence"),0)>priority.get(match.get("target_confidence"),0) or (r["kind"]=="field_name" and r.get("target_confidence") in ("high","medium") and r.get("target_kind")==match.get("target_kind") and len(r.get("source_target_points",[]))>len(match.get("source_target_points",[]))):
                for key in ("target_kind","source_target_points","target_shape","target_confidence","target_evidence"):
                    if key in r:match[key]=r[key]
        else:
            unique.append({**r,"observed_tiles":[r["tile"]],"observations":[r]})
    for i,r in enumerate(unique):r["id"]=f"extra-{i+1}"
    return {"version":VERSION,"bbox":extent,"source_sha256":source_hash,"signature":signature,"items":unique,"usage":usages}

def street_trace(entry,roads):
    """Bounded medial trace near the printed name, not a street boundary."""
    import numpy as np
    from shapely.geometry import Point,box
    from shapely.ops import unary_union
    from rasterio.features import rasterize
    from affine import Affine
    p=entry.get("target_point") or entry["point"];a,b,c,d=entry["bbox_local"];q=Point(p)
    length=max(8,math.hypot(c-a,d-b))
    radius=min(65,max(15,length*.65+8))
    # Limit work and prevent the label from spreading through connected streets.
    clip=box(p[0]-radius,p[1]-radius,p[0]+radius,p[1]+radius)
    nearby=[g.intersection(clip) for g in roads if g.intersects(clip)]
    if not nearby:return
    g=unary_union(nearby)
    if g.is_empty or g.distance(q)>14:return
    step=max(.4,radius/100)
    n=math.ceil(2*radius/step)+3;x0=p[0]-n*step/2;z0=p[1]-n*step/2
    mask=rasterize([(g,1)],out_shape=(n,n),transform=Affine(step,0,x0,0,step,z0),fill=0,dtype="uint8")
    # Zhang-Suen skeletonisation, only inside this small local window.
    m=np.pad(mask,1).astype(bool)
    for _ in range(n):
        changed=False
        for phase in (0,1):
            c=m[1:-1,1:-1]
            ns=[m[:-2,1:-1],m[:-2,2:],m[1:-1,2:],m[2:,2:],m[2:,1:-1],m[2:,:-2],m[1:-1,:-2],m[:-2,:-2]]
            count=sum(v.astype(np.uint8) for v in ns)
            transitions=sum((~ns[i]&ns[(i+1)%8]).astype(np.uint8) for i in range(8))
            extra=(~(ns[0]&ns[2]&ns[4])&~(ns[2]&ns[4]&ns[6])) if phase==0 else (~(ns[0]&ns[2]&ns[6])&~(ns[0]&ns[4]&ns[6]))
            remove=c&(count>=2)&(count<=6)&(transitions==1)&extra
            if remove.any():c[remove]=False;changed=True
        if not changed:break
    pixels={tuple(v) for v in np.argwhere(m[1:-1,1:-1])}
    if not pixels:return
    def world(v):return [round(x0+(v[1]+.5)*step,3),round(z0+(v[0]+.5)*step,3)]
    def neighbors(v):
        y,x=v;out=[]
        for dy,dx in ((0,1),(1,0),(0,-1),(-1,0),(1,1),(1,-1),(-1,1),(-1,-1)):
            u=(y+dy,x+dx)
            if u not in pixels:continue
            if dx and dy and ((y+dy,x) in pixels or (y,x+dx) in pixels):continue
            out.append(u)
        return out
    seed=min(pixels,key=lambda v:math.dist(world(v),p))
    if math.dist(world(seed),p)>min(16,max(8,length*.35)) or len(neighbors(seed))!=2:return
    # If two distinct nearby arms could be the label's street, do not propagate
    # across a junction. End at the first branch or a bounded evidence length.
    extent=min(42,max(6,length*.55+3))
    def walk(first):
        prev=seed;cur=first;out=[];distance=0;seen={seed}
        while cur not in seen:
            distance+=math.dist(world(prev),world(cur))
            if distance>extent:break
            seen.add(cur);out.append(world(cur))
            ns=[v for v in neighbors(cur) if v!=prev]
            if len(ns)!=1:break
            prev,cur=cur,ns[0]
        return out
    arms=neighbors(seed);trace=list(reversed(walk(arms[0])))+[world(seed)]+walk(arms[1])
    if len(trace)<3:return
    # A thin centre line shows only the vicinity of the printed name. It is
    # deliberately not used to split cadastral geometry or infer road endpoints.
    from shapely.geometry import LineString
    trace=LineString(trace).simplify(step*.6,preserve_topology=False)
    entry["road_trace"]=[list(v) for v in trace.coords]
    entry["road_anchor"]=world(seed)
    entry["road_association"]="local-label-evidence"

def attach(path,meta,scene,result,outlines):
    """Apply scan-relative findings to the current geometry, without changing it."""
    from shapely.geometry import Point,box,LineString,MultiPoint
    from shapely.ops import nearest_points
    path=Path(path);raw=load(path/"additional-map.json")
    if raw.get("bbox")!=meta.get("bbox") or raw.get("version") not in (1,VERSION):return result
    # The parcel grid records the exact source scan hash where available.
    grid=load(path/"parcel-grid.json")
    if grid.get("bbox")==meta.get("bbox") and grid.get("source_sha256") and raw.get("source_sha256")!=grid["source_sha256"]:return result
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    def local(p):return [round(p[0]*size/1000-size/2+dx,3),round(p[1]*size/1000-size/2-dy,3)]
    def unique_hit(q,limit):
        hits=sorted((g.distance(q),i) for i,g in enumerate(outlines) if not g.is_empty and g.distance(q)<=limit)
        if not hits:return None
        if len(hits)>1 and hits[1][0]-hits[0][0]<1.5:return None
        return hits[0][1]
    result["additional_map"]={"version":VERSION,"source_version":raw["version"],"source":"historical cadastral scan / Gemini","items":[]}
    parcels=[]
    from shapely.geometry import Polygon
    for p in result.get("parcels",[]):
        try:
            g=Polygon(p["ring"],p.get("holes",[]))
            if g.is_valid:parcels.append((p,g))
        except (ValueError,TypeError,KeyError):continue
    roads=[g for p,g in parcels if p.get("land_use")=="road"]
    allowed={"road":{"road"},"water":{"water"},"field":{"field"},"meadow":{"vegetation"},"forest":{"forest"},"garden":{"garden","kitchen_garden"},"land_area":{"field","vegetation","forest","garden","kitchen_garden"}}
    mask_path=path/"mask.png";mask=Image.open(mask_path).convert("RGB") if mask_path.exists() else None
    colors={"water":{(0,0,255)},"road":{(139,69,19),(192,96,32),(112,128,224)},"field":{(255,255,0)},"vegetation":{(86,169,66)},"forest":{(64,100,60)},"garden":{(164,198,57)},"kitchen_garden":{(164,198,57)}}
    def source(p):return [round((p[0]+size/2-dx)*1000/size,4),round((p[1]+size/2+dy)*1000/size,4)]
    def mask_match(p,uses):
        if mask is None:return False
        x=round((p[0]/size+.5)*(mask.width-1));y=round((p[1]/size+.5)*(mask.height-1))
        return 0<=x<mask.width and 0<=y<mask.height and any(mask.getpixel((x,y)) in colors.get(k,set()) for k in uses)
    def set_target(entry,points,shape):
        entry.update(target_point=points[0],target_points=points,target_source_points=[source(v) for v in points],target_shape=shape)
    def land_target(entry,item):
        tk=item.get("target_kind");kind=item["kind"]
        if (kind=="street" and tk!="road") or (kind=="water_name" and tk!="water") or (kind=="field_name" and tk not in {"field","meadow","forest","garden","land_area"}):return
        if kind not in {"street","water_name","field_name"} or tk not in allowed or item.get("target_confidence") not in ("high","medium"):return
        uses=allowed[tk];compatible=[(p,g) for p,g in parcels if p.get("land_use") in uses]
        points=[]
        for v in item.get("source_target_points",[]):
            t=local(v);q=Point(t)
            if mask_match(t,uses) or (mask is None and any(g.covers(q) for p,g in compatible)):
                points.append(t);continue
            hits=sorted((g.distance(q),j) for j,(p,g) in enumerate(compatible) if g.distance(q)<=2.0)
            if hits:
                g=compatible[hits[0][1]][1];near=nearest_points(g,q)[0];t=[round(near.x,3),round(near.y,3)]
                if mask is None or mask_match(t,uses):points.append(t)
        if not points:return
        points=[list(p) for p in dict.fromkeys(tuple(p) for p in points)]
        shape=item.get("target_shape")
        if shape=="area" and len(points)>=3:
            geom=MultiPoint(points).convex_hull
            shape="area" if geom.geom_type=="Polygon" else "line"
            if shape=="area":points=[list(v) for v in list(geom.exterior.coords)[:-1]]
        elif len(points)>=2:
            geom=LineString(points);shape="line"
        else:geom=Point(points[0]);shape="point"
        set_target(entry,points,shape)
        ids=[]
        for p,g in compatible:
            inter=g.intersection(geom)
            if any(g.covers(Point(v)) for v in points) or (shape=="area" and inter.area>=1) or (shape=="line" and inter.length>=.5):ids.append(p)
        entry["target_parcel_indices"]=[j for j,p in enumerate(result.get("parcels",[])) if any(p is v for v in ids)]
        entry["target_parcel_ids"]=list(dict.fromkeys(p["region_id"] for p in ids if p.get("region_id") is not None))
        entry["association"]=tk+"-target"
    for item in raw.get("items",[]):
        kind=item["kind"];p=local(item["source_point"]);q=Point(p)
        bounds=local(item["source_bbox"][:2])+local(item["source_bbox"][2:])
        entry={**item,"point":p,"bbox_local":bounds,"building_index":None,"association":"unassigned"}
        result["additional_map"]["items"].append(entry)
        if raw["version"]>=2:
            land_target(entry,item)
            if kind in {"settlement","district","destination","other_text"} and item.get("target_kind") in {"settlement","point"} and item.get("target_confidence") in ("high","medium") and item.get("source_target_points"):
                set_target(entry,[local(item["source_target_points"][0])],"point");entry["association"]="visual-location"
        if kind=="street" and item["confidence"]!="low" and (raw["version"]==1 or entry.get("target_point")):
            try:street_trace(entry,roads)
            except (ValueError,TypeError,RuntimeError):entry["road_association"]="unresolved"
        if kind in TEXT_KINDS:
            # Ink overlap is only evidence of a label's extent, not cadastral ownership.
            span=box(*bounds)
            entry["overlapping_parcel_ids"]=list(dict.fromkeys(p["region_id"] for p,g in parcels if p.get("region_id") is not None and g.intersects(span)))
        if kind not in BUILDING_KINDS and kind!="building_name":continue
        limit=60 if kind=="building_name" else METRICS.get(kind,5)
        targets=[]
        for o in item.get("observations",[item]):
            if o.get("target_kind")=="building" and o.get("target_confidence") in ("high","medium"):
                targets.extend(local(v) for v in o.get("source_target_points",[]))
            elif o.get("source_building_point") and o.get("confidence")!="low" and raw["version"]==1:targets.append(local(o["source_building_point"]))
        proposed={unique_hit(Point(t),2.0) for t in targets}
        proposed.discard(None)
        idx=None
        if len(proposed)==1 and len(targets)>0 and all(unique_hit(Point(t),2.0) in proposed for t in targets):
            candidate=next(iter(proposed))
            if outlines[candidate].distance(q)<=limit:
                idx=candidate;entry["association"]="visual-target"
                target=Point(targets[0]);g=outlines[idx]
                if not g.covers(target):target=g.representative_point()
                set_target(entry,[[round(target.x,3),round(target.y,3)]],"point")
        elif not proposed and not targets and (kind!="building_name" or raw["version"]==1):
            idx=unique_hit(q,limit if kind in METRICS else 2.5)
            if idx is not None:entry["association"]="geometry-candidate"
        if idx is None:continue
        entry["building_index"]=idx;entry["building_id"]=str(scene["historical"][idx]["id"])
        detail=result["buildings"][idx]
        detail.setdefault("additional_map_items",[]).append(entry["id"])
        # Uncertain or merely nearest associations remain candidates; do not overwrite existing historical evidence.
        if item["confidence"]=="low" or (entry["association"]!="visual-target" and kind!="waterwheel"):continue
        if kind=="building_name" and not detail.get("historical_name"):detail["historical_name"]=item["text"]
        if kind=="waterwheel":
            wall,_=nearest_points(outlines[idx].boundary,q)
            wheel={"wall":[round(wall.x,3),round(wall.y,3)],"water":p,"inferred":entry["association"]!="visual-target","source":"historical map symbol","id":entry["id"]}
            wheels=detail.setdefault("waterwheels",[]);wheels.append(wheel)
            if len(wheels)==1:detail["waterwheel"]=wheel
    return result

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--refresh",action="store_true",help="Alle neun Zusatzlesungen neu starten (kostenpflichtig)")
    parser.add_argument("--prefetch",action="store_true",help="Nur Gemini-Lesungen vorbereiten, ohne Szene/Details zu verändern")
    parser.add_argument("--apply-prefetched",action="store_true",help="Vorbereitete Lesungen lokal in die fertige Szene übernehmen")
    args=parser.parse_args()
    if args.prefetch and args.apply_prefetched:parser.error("Nur ein Vorbereitungsmodus zulässig.")
    from reconstruction import OUT,SOURCE,write_json
    from pipeline import REGION,BBOX
    from parcel_grid import high_scan,atomic_bytes
    from historical_details import build_details
    original_path=SOURCE/"historic.png";meta={"bbox":list(BBOX)} if args.prefetch else load(OUT/"manifest.json")
    if not original_path.is_file() or (not args.prefetch and not (OUT/"scene.json").is_file()) or not meta.get("bbox"):raise SystemExit("Zuerst den Ort rekonstruieren.")
    OUT.mkdir(parents=True,exist_ok=True)
    source_hash=digest(original_path.read_bytes())
    original=Image.open(original_path).convert("RGB")
    model=os.getenv("FACIDRA_ADDITIONAL_MODEL") or os.getenv("FACIDRA_PARCEL_MODEL","gemini-helium")
    prepared=OUT/"additional-map-prefetched.json"
    if args.apply_prefetched:
        data=load(prepared)
        if data.get("version")!=VERSION or data.get("bbox")!=meta["bbox"] or data.get("source_sha256")!=source_hash or data.get("signature",{}).get("model")!=model or not isinstance(data.get("items"),list):raise SystemExit("Passende vorbereitete Zusatzinformationen fehlen. Keine neue Gemini-Anfrage.")
        atomic_bytes(OUT/"additional-map.json",json.dumps(data,ensure_ascii=False).encode())
        write_json(OUT/"details.json",build_details(OUT));print(f"Zusatzinformationen lokal übernommen: {len(data['items'])} Namen und Symbole.",flush=True);return
    print("Zusatzinformationen: bis zu 9 Gemini-Textanfragen (Übersicht + 4 Ausschnitte + 4 gezielte Mühlensuchen); vorhandene Teilantworten werden wiederverwendet.",flush=True)
    if input("Fortfahren? [j/N] ").strip().lower() not in ("j","y"):return
    key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or getpass.getpass("Gemini API-Key: ")
    try:scan_image=high_scan(original)
    except (OSError,ValueError) as exc:
        print(f"HD-Original nicht verfügbar ({exc}); vorhandener Originalscan wird verwendet.",flush=True);scan_image=original
    data=scan(scan_image,REGION,OUT,source_hash,meta["bbox"],key,model,args.refresh)
    if args.prefetch:
        atomic_bytes(prepared,json.dumps(data,ensure_ascii=False).encode())
        print(f"Zusatzinformationen vorbereitet: {len(data['items'])} Namen und Symbole.",flush=True);return
    atomic_bytes(OUT/"additional-map.json",json.dumps(data,ensure_ascii=False).encode())
    write_json(OUT/"details.json",build_details(OUT))
    print(f"Zusatzinformationen gespeichert: {len(data['items'])} Namen und Symbole.",flush=True)
if __name__=="__main__":main()
