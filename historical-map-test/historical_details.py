"""Historical building lookup and optional cadastral annotations; no AI on viewing."""
import json, hashlib, re
from pathlib import Path
from pyproj import Transformer
from shapely.geometry import Polygon, Point, shape
from shapely.ops import transform, unary_union
from shapely import make_valid

def read(path):
    return json.loads(Path(path).read_text())

def footprint(b):
    if len(b.get("outline",[]))>=3:return make_valid(Polygon(b["outline"],b.get("holes",[])))
    rings=[]
    faces=b.get("faces",[])
    ground=[f for f in faces if f.get("kind")=="ground"]
    for f in ground or faces:
        if f["kind"] not in ("roof","estimated-roof","ground"):continue
        for ring in f.get("rings",[])[:1]:
            if len(ring)>=3:
                g=make_valid(Polygon([(x,z) for x,y,z in ring], [[(x,z) for x,y,z in h] for h in f.get("rings",[])[1:] if len(h)>=3]))
                if g.area>0:rings.append(g)
    return unary_union(rings)

def fetch_modern_names(path,meta):
    """One optional free OSM request during preparation, never during viewing."""
    path=Path(path); file=path/"modern-names.json"
    if file.exists():return
    try:
        from urllib.request import Request,urlopen
        from urllib.parse import urlencode
        west,south,east,north=Transformer.from_crs(meta["crs"],"EPSG:4326",always_xy=True).transform_bounds(*meta["bbox"])
        bb=f"{south},{west},{north},{east}"
        query=f'[out:json][timeout:12];(nwr["name"]["amenity"="place_of_worship"]({bb});nwr["name"]["historic"]({bb});way["name"]["building"]({bb});way["name"]["highway"]({bb});way["name"]["waterway"]({bb});way["name"]["landuse"]({bb});way["name"]["natural"]({bb}););out tags geom;'
        req=Request("https://overpass-api.de/api/interpreter?"+urlencode({"data":query}),headers={"User-Agent":"Facidra historical reconstruction"})
        with urlopen(req,timeout=18) as response:raw=json.load(response)
        if isinstance(raw.get("elements"),list) and not raw.get("remark"):
            file.write_text(json.dumps(raw,ensure_ascii=False))
    except Exception as exc:print(f"Zusätzliche OSM-Namen nicht verfügbar: {exc}",flush=True)

def modern_named_features(path,proj,cx,cy):
    from shapely.geometry import LineString
    from shapely.strtree import STRtree
    root=path.parent.parent/"raw"/"osm"
    files=list(root.glob(path.parent.name+"-*.json")) if root.exists() else []
    files.sort(key=lambda f:f.stat().st_mtime,reverse=True)
    files.insert(0,path/"modern-names.json")
    found={}
    for file in files:
        try:items=read(file).get("elements",[])
        except (OSError,ValueError):continue
        for item in items:
            t=item.get("tags",{});name=t.get("name")
            if not name or not isinstance(name,str):
                if t.get("amenity")!="place_of_worship" and t.get("building") not in ("church","chapel","cathedral"):continue
                name=""
            key=(item.get("type"),item.get("id"))
            if key in found:continue
            try:
                def xy(v):
                    x,y=proj(v["lon"],v["lat"]);return (x-cx,cy-y)
                pts=[xy(v) for v in item.get("geometry",[]) if v]
                if not pts and item.get("type")=="relation":continue
                if len(pts)>=4 and pts[0]==pts[-1]:g=make_valid(Polygon(pts))
                elif len(pts)>=2:g=LineString(pts)
                elif "lat" in item:g=Point(xy(item))
                else:continue
                if g.is_empty:continue
                kind="church" if t.get("amenity")=="place_of_worship" or t.get("building") in ("church","chapel","cathedral") else "castle" if t.get("historic") in ("castle","ruins") else "building" if t.get("building") else "road" if t.get("highway") else "water" if t.get("waterway") or t.get("natural")=="water" else "forest" if t.get("landuse")=="forest" or t.get("natural")=="wood" else "field" if t.get("landuse")=="farmland" else "vegetation" if t.get("landuse") in ("meadow","grass") else "garden" if t.get("landuse") in ("orchard","allotments","vineyard") else "other"
                found[key]=(g,{"modern_name":name[:150],"name_source":"OpenStreetMap (heute)","modern_kind":kind,"osm_id":str(item.get("type"))+"/"+str(item.get("id"))})
            except (ValueError,TypeError,KeyError):continue
    values=list(found.values());tree=STRtree([g for g,_ in values])
    def match(g,allowed):
        if g.is_empty or not g.area:return {}
        candidates=[]
        for i in tree.query(g):
            q,info=values[int(i)]
            if info["modern_kind"] not in allowed:continue
            if q.geom_type=="Point":score=.55 if g.contains(q) else 0
            elif q.area:score=g.intersection(q).area/g.area
            else:score=min(1,g.intersection(q).length/max(1,g.area**.5))
            if score>=.5:candidates.append((score,info))
        candidates.sort(key=lambda v:v[0],reverse=True)
        if not candidates or any(v[0]>=candidates[0][0]-.12 and v[1]["modern_name"]!=candidates[0][1]["modern_name"] for v in candidates[1:]):return {}
        return candidates[0][1]
    return match

def build_details(path, scene=None, meta=None):
    path=Path(path)
    scene=scene or read(path/"scene.json")
    meta=meta or read(path/"manifest.json")
    west,south,east,north=meta["bbox"]; cx=(west+east)/2; cy=(south+north)/2
    proj=Transformer.from_crs("EPSG:4326",meta["crs"],always_xy=True).transform
    named=modern_named_features(path,proj,cx,cy)
    candidates={}
    for f in read(path/"vectors.geojson")["features"]:
        pr=f["properties"]
        if pr.get("class")!="building" or not pr.get("id"):continue
        g=transform(proj,shape(f["geometry"]))
        from shapely.affinity import affine_transform
        g=affine_transform(g,[1,0,0,-1,-cx,cy])
        candidates.setdefault(str(pr.get("modern_id") if pr.get("matched") else pr["id"]),[]).append((g,pr))
    details=[]
    outlines=[]
    from historical_objects import enrich
    from additional_map import attach
    def finish(result,outlines):
        return attach(path,meta,scene,enrich(path,meta,scene,result,outlines),outlines)
    for b in scene["historical"]:
        fp=footprint(b)
        options=candidates.get(str(b["id"]),[])
        chosen=max(options,key=lambda item:item[0].intersection(fp).area,default=None)
        if chosen is not None and not fp.is_empty and chosen[0].intersection(fp).area<=0:chosen=None
        g,pr=chosen if chosen else (fp,{})
        if b.get("grid_region_id") is not None:g=fp
        details.append({"area_m2":round(g.area,1) if g.area else None,"modern_match": bool(pr["matched"]) if "matched" in pr else None})
        if b.get("historical_model_match"):details[-1]["modern_match"]=True
        details[-1].update(named(fp,{"church","castle","building"}))
        if b.get("building_use"):details[-1]["building_use"]=b["building_use"]
        if b.get("building_use_evidence"):details[-1]["building_use_evidence"]=b["building_use_evidence"]
        if b.get("special_kind"):
            details[-1]["special_kind"]=b["special_kind"];details[-1]["modern_match"]=b.get("church_modern_match",details[-1]["modern_match"])
        outlines.append(g)
    result={"buildings":details,"parcels":[],"diagnostic_version":19,"readings":[]}
    annotation=path/"parcel-annotations.json"
    raw=read(annotation) if annotation.exists() else {}
    if raw.get("bbox")!=meta["bbox"]:raw={}
    refined_path=path/"parcel-refined.json"
    refined=read(refined_path) if refined_path.exists() else {}
    if refined.get("bbox")==meta["bbox"]:raw={**raw,"parcels":refined.get("parcels",[])}
    verified_path=path/"parcel-verified.json"
    verified=read(verified_path) if verified_path.exists() else {}
    ink_verified=verified.get("bbox")==meta["bbox"] and verified.get("version") in (1,2)
    if ink_verified:raw={**raw,"parcels":verified.get("parcels",[])}
    grid_path=path/"parcel-grid.json"
    grid=read(grid_path) if grid_path.exists() else {}
    grid_valid=grid.get("bbox")==meta["bbox"] and grid.get("version") in (1,2)
    if grid_valid:raw={**raw,"parcels":grid.get("parcels",[])}
    house_path=path/"house-annotations.json"
    house_raw=read(house_path) if house_path.exists() else {}
    separate=house_raw.get("bbox")==meta["bbox"]
    if not raw and not separate:return finish(result,outlines)
    dx,dy=meta.get("shift_m",[0,0]); size=scene["size"]
    def point(v):
        if not isinstance(v,list) or len(v)!=2 or not all(isinstance(n,(int,float)) and 0<=n<=1000 for n in v):raise ValueError("invalid point")
        return (v[0]/1000*size-size/2+dx,v[1]/1000*size-size/2-dy)
    fingerprint=hashlib.sha256((path/"scene.json").read_bytes()).hexdigest()[:12] if separate else None
    direct={}
    house_readings=(house_raw if separate else raw).get("house_numbers",[])
    if grid_valid:
        house_readings=[{**r,"region_id":p.get("region_id")} for p in grid.get("parcels",[]) for r in p.get("readings",[]) if r.get("kind") in ("house","parcel")]
        known={(str(r.get("number")),tuple(r.get("point") or [])) for r in house_readings}
        house_readings.extend(r for r in grid.get("house_numbers",[]) if (str(r.get("number")),tuple(r.get("point") or [])) not in known)
        from shapely.strtree import STRtree
        building_fps=[footprint(b) for b in scene["historical"]]
        building_tree=STRtree(building_fps)
    for h in house_readings:
        try:
            q=Point(point(h["point"])); number=str(h["number"]).strip()
            if not number or len(number)>24 or not re.search(r"\d",number):continue
            diag={"number":number,"point":[round(q.x,3),round(q.y,3)],"source_point":h["point"],"region_id":h.get("region_id"),"building_index":None}
            result["readings"].append(diag)
            if grid_valid:
                hits=[int(i) for i in building_tree.query(q) if building_fps[int(i)].covers(q)]
                if len(hits)==1:
                    diag["building_index"]=hits[0]
                    direct.setdefault(hits[0],set()).add(number)
                continue
            bi=h.get("building_index")
            if separate and isinstance(bi,int) and 0<=bi<len(outlines) and h.get("scene_fingerprint")==fingerprint:
                diag["building_index"]=bi;direct.setdefault(bi,set()).add(number);continue
            hits=[i for i,g in enumerate(outlines) if not g.is_empty and g.covers(q)]
            if separate and not hits:
                # Small residual OCR/registration error: only accept an isolated
                # nearby footprint; never choose arbitrarily among neighbors.
                near=sorted((g.distance(q),i) for i,g in enumerate(outlines) if not g.is_empty and g.distance(q)<=2.5)
                if len(near)==1:hits=[near[0][1]]
            if len(hits)!=1:continue
            diag["building_index"]=hits[0];d=details[hits[0]]
            if d.get("number") and d["number"]!=number:d["number_conflict"]=True
            else:d["number"]=number;d["number_source"]="house-ocr" if separate else "parcel-ocr"
        except (ValueError,TypeError,KeyError):continue
    for d in details:
        if d.pop("number_conflict",False):d.pop("number",None)
    for i,ns in direct.items():
        if len(ns)==1:details[i]["number"]=next(iter(ns));details[i]["number_source"]="target-ocr"
        else:details[i].pop("number",None)
    for i,b in enumerate(scene["historical"]):
        if b.get("grid_house_number") and not (grid_valid and grid.get("ocr_skipped")):
            details[i]["number"]=b["grid_house_number"]
            details[i]["number_source"]="grid-region-ocr"
    for i,g in enumerate(outlines):
        if not g.is_empty:
            q=g.representative_point();details[i]["point"]=[round(q.x,3),round(q.y,3)]
    from shapely.geometry import box
    bounds=box(-size/2,-size/2,size/2,size/2)
    from PIL import Image
    import numpy as np
    from rasterio.features import geometry_mask
    from rasterio.transform import from_bounds
    mask_path=path/"mask.png"
    land=np.asarray(Image.open(mask_path).convert("RGB")) if mask_path.exists() else None
    raw_mask=path/"gemini-raw.png"
    raw_land=np.asarray(Image.open(raw_mask).convert("RGB")) if raw_mask.exists() else None
    palette=[(0,0,0),(0,0,255),(86,169,66),(255,255,0),(64,100,60),(139,69,19),(255,0,255),(142,135,125),(64,64,64),(0,166,166),(192,96,32),(112,128,224),(255,128,0),(212,0,0),(102,51,153),(0,200,255),(164,198,57),(255,102,204)]
    def classify(g):
        if land is None:return "unknown"
        h,w=land.shape[:2]; x0,z0,x1,z1=g.bounds
        a=max(0,int((x0/size+.5)*w));b=min(w,int((x1/size+.5)*w)+1)
        c=max(0,int((z0/size+.5)*h));d=min(h,int((z1/size+.5)*h)+1)
        if a>=b or c>=d:return "unknown"
        from affine import Affine
        t=Affine(size/w,0,-size/2+a*size/w,0,size/h,-size/2+c*size/h)
        pixels=land[c:d,a:b][geometry_mask([g],out_shape=(d-c,b-a),transform=t,invert=True)]
        if not len(pixels):return "unknown"
        counts=[int(np.all(pixels==color,axis=1).sum()) for color in palette]
        k=int(np.argmax(counts))
        return ["building","water","vegetation","field","forest","road","unknown","yard","building","cemetery","road","road","road","building","building","building","kitchen_garden","well"][k] if counts[k]>=len(pixels)*.45 else "unknown"
    def garden_from_raw(g):
        if raw_land is None:return False
        from shapely.affinity import translate
        from affine import Affine
        q=translate(g,xoff=-dx,yoff=dy)
        h,w=raw_land.shape[:2];x0,z0,x1,z1=q.bounds
        a=max(0,int((x0/size+.5)*w));b=min(w,int((x1/size+.5)*w)+1)
        c=max(0,int((z0/size+.5)*h));d=min(h,int((z1/size+.5)*h)+1)
        if a>=b or c>=d:return False
        t=Affine(size/w,0,-size/2+a*size/w,0,size/h,-size/2+c*size/h)
        pix=raw_land[c:d,a:b][geometry_mask([q],out_shape=(d-c,b-a),transform=t,invert=True)].astype(np.int32)
        return bool(len(pix) and (((pix-[144,238,144])**2).sum(axis=1)<=45**2).mean()>=.55)
    for p in raw.get("parcels",[]):
        try:
            g=Polygon([point(v) for v in p["boundary"]],[[point(v) for v in ring] for ring in p.get("holes",[])])
            if not g.is_valid or g.area<(0.01 if grid_valid else 3):continue
            clipped=g.intersection(bounds)
            if clipped.geom_type=="MultiPolygon" and not grid_valid:clipped=max(clipped.geoms,key=lambda q:q.area)
            def polygon_parts(g):
                if g.geom_type=="Polygon":yield g
                else:
                    for part in getattr(g,"geoms",[]):yield from polygon_parts(part)
            number=str(p.get("number") or "").strip()[:40]
            if re.fullmatch(r"g\s*\.?|gem\s*\.?|gemeinde",number,re.I):number="G"
            owner=str(p.get("house_number") or "").strip()[:24]
            evidence=str(p.get("association_evidence") or "").strip()[:300]
            for clipped in polygon_parts(clipped):
                if clipped.area<(0.01 if grid_valid else 3):continue
                result["parcels"].append({"number":number,"historical_names":p.get("historical_names",[]),"label_kind":p.get("label_kind"),"region_id":p.get("region_id"),"number_conflict":bool(p.get("number_conflict")),"readings":p.get("readings",[]),"ring":[[round(x,3),round(z,3)] for x,z in clipped.exterior.coords],"holes":[[[round(x,3),round(z,3)] for x,z in ring.coords] for ring in clipped.interiors],"label_point":[round(clipped.representative_point().x,3),round(clipped.representative_point().y,3)],"boundary_source":p.get("boundary_source","gemini-estimate"),"ink_support":p.get("ink_support"),"seam_uncertain":bool(p.get("seam_uncertain")),"boundary_uncertain":bool(p.get("boundary_uncertain")),"area_m2":round(clipped.area,1),"house_number":owner if evidence else None,"evidence":evidence,"ownership_group":p.get("ownership_group"),"ownership_inferred":bool(p.get("ownership_inferred")),"ownership_ink_support":p.get("ownership_ink_support"),"clipped":bool(p.get("open_at_edge")) or not bounds.contains(g) or g.boundary.intersects(bounds.boundary)})
        except (ValueError,TypeError,KeyError):continue
    for p in result["parcels"]:
        g=Polygon(p["ring"],p["holes"])
        if not g.is_valid:continue
        p["land_use"]=classify(g)
        if p["land_use"] in ("vegetation","unknown","field") and garden_from_raw(g):p["land_use"]="garden"
        if p["land_use"] in ("garden","kitchen_garden") and 8<=g.area<=3500 and not p.get("clipped"):
            simple=g.simplify(.45,preserve_topology=True)
            if simple.geom_type=="Polygon":p["fence_ring"]=[[round(x,3),round(z,3)] for x,z in simple.exterior.coords]
        p.update(named(g,{p["land_use"]}))
        if p.get("historical_names"):
            p["historical_name"]=" / ".join(p["historical_names"][:3])
            # Transfer a printed building name only on substantial unique overlap.
            hits=[i for i,f in enumerate(outlines) if not f.is_empty and f.intersection(g).area>=.55*g.area and f.intersection(g).area>=.5*f.area]
            if len(hits)==1:details[hits[0]]["historical_name"]=p["historical_name"]
        if p["land_use"] in ("road","water","cemetery","well"):
            p.update(number="",house_number=None,evidence="",ownership_group=None,ownership_inferred=False,label_kind="",readings=[],number_conflict=False,ownership_excluded=True,adjacent_buildings=[])
            continue
        p["adjacent_buildings"]=[i for i,f in enumerate(outlines) if not f.is_empty and f.distance(g)<=2.0] if p["number"] or p["house_number"] else []
    result["annotated"]=True
    result["parcel_geometry_source"]="gemini-line-grid" if grid_valid else "original-ink" if ink_verified else "gemini-estimate"
    result["parcel_grid_ocr_complete"]=grid.get("ocr_complete") if grid_valid else None
    if grid_valid and grid.get("ocr_skipped"):result["parcel_grid_ocr_skipped"]=True
    result["parcel_proposal_count"]=verified.get("proposal_count") if ink_verified else None
    result["parcel_independent_count"]=verified.get("independent_count") if ink_verified else None
    result["parcel_grid"]=refined.get("grid") if not grid_valid and refined.get("bbox")==meta["bbox"] else None
    result["house_grid"]=house_raw.get("grid")
    result["parcel_wide_overlap"]=bool(refined.get("wide_overlap"))
    result["house_number_rule"]="same-number"
    return finish(result,outlines)

def load_details(path):
    """Serve the exact saved annotation result when the underlying scene has not changed."""
    path=Path(path)
    cached=path/"details.json"
    inputs=[path/"manifest.json",path/"scene.json",path/"vectors.geojson",path/"parcel-annotations.json",path/"house-annotations.json",path/"parcel-refined.json",path/"parcel-verified.json",path/"parcel-grid.json",path/"modern-names.json",path/"additional-map.json"]
    inputs.extend(path.glob("historical-objects-*.json"))
    if cached.is_file() and all(not f.exists() or f.stat().st_mtime_ns<=cached.stat().st_mtime_ns for f in inputs):
        try:
            result=read(cached)
            if result.get("diagnostic_version")==19 and isinstance(result.get("buildings"),list) and isinstance(result.get("parcels"),list):
                return result
        except (OSError,ValueError,TypeError):
            pass
    # Upgrade stale detail caches locally so repeated browser requests do not
    # recompute the full geometry. Never replace a cache if its inputs changed.
    def revisions():return [(str(f),f.stat().st_mtime_ns if f.exists() else None) for f in inputs]
    before=revisions();result=build_details(path)
    if before==revisions():
        import tempfile,os
        with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=path,prefix=".details-",suffix=".tmp",delete=False) as tmp:
            json.dump(result,tmp,ensure_ascii=False);name=tmp.name
        try:
            if before==revisions():os.replace(name,cached)
        finally:
            Path(name).unlink(missing_ok=True)
    return result

