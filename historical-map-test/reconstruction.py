"""Stages 4–8: private Kallmünz reconstruction; deterministic GIS + one local MLX model."""
from pathlib import Path
import argparse, io, json, math, os, shutil, sys, fcntl, hashlib
import xml.etree.ElementTree as ET
import numpy as np
import cv2
from PIL import Image
import rasterio
from rasterio.features import rasterize
from shapely import transform as geom_transform, make_valid
from shapely.affinity import translate
from shapely.geometry import Polygon, Point, LineString, box, shape, mapping
from shapely.ops import unary_union, split
from shapely.strtree import STRtree
from urllib.parse import urlencode
import pipeline as p

OUT=p.CACHE/p.PLACE/"reconstruction-v2"
SOURCE=p.OUT
S=p.SIZE_M/p.N
A=p.BBOX
BOUNDS=box(*A)
N=p.N
PALETTE=np.array([[0,0,0],[0,0,255],[86,169,66],[255,255,0],[64,100,60],[139,69,19],[255,0,255]],np.uint8)
CLASSES=["Gebäude","Wasser","Vegetation","Offenland","Wald","Weg / Platz","Unbekannt"]
GML="{http://www.opengis.net/gml}"
LOD="https://download1.bayernwolke.de/a/lod2/citygml"
def log(s): print(s,flush=True)
def write_json(path,obj):
    tmp=path.with_suffix(path.suffix+".tmp");tmp.write_text(json.dumps(obj,ensure_ascii=False,separators=(",",":")),encoding="utf-8");tmp.replace(path)
def parts(g):
    if g.is_empty:return []
    if g.geom_type=="Polygon":return [g]
    return [q for sub in getattr(g,"geoms",[]) for q in parts(sub)]
def poly_from_px(q):
    xy=[p.GRID*(float(x)+.5,float(y)+.5) for x,y in q]
    return make_valid(Polygon(xy))
def mask_of(gs):
    gs=[(g,1) for g in gs if not g.is_empty]
    return rasterize(gs,out_shape=(N,N),transform=p.GRID,fill=0,dtype="uint8") if gs else np.zeros((N,N),np.uint8)
def local_xyz(x,y,z):
    return [round(x-p.X,3),round(z,3),round(p.Y-y,3)]
def rgb(name):return np.array(Image.open(SOURCE/name).convert("RGB"))

def lod2():
    """Official 2-km CityGML. Roof/wall coordinates remain in original UTM meters."""
    out=[]; errors=[]; sources=[]
    for east in range(int(A[0]//2000)*2,int(A[2]//2000)*2+1,2):
        for north in range(int(A[1]//2000)*2,int(A[3]//2000)*2+1,2):
            name=f"{east}_{north}.gml"; url=f"{LOD}/{name}"
            try:
                raw=p.fetch(url,"lod2/"+name)
                sources.append(url)
                for event,elem in ET.iterparse(io.BytesIO(raw),events=("end",)):
                    if elem.tag.split("}")[-1]!="cityObjectMember":continue
                    faces=[]; ground=[]; roofs=[]
                    for surf in elem.iter():
                        kind=surf.tag.split("}")[-1]
                        if kind not in ("RoofSurface","WallSurface","GroundSurface","ClosureSurface"):continue
                        for pg in surf.iter(GML+"Polygon"):
                            rings=[]
                            for ring in pg.iter(GML+"LinearRing"):
                                pos=ring.find(GML+"posList")
                                if pos is None or not pos.text:continue
                                v=np.fromstring(pos.text,sep=" ")
                                if len(v)<9 or len(v)%3:continue
                                rr=v.reshape(-1,3)
                                if np.linalg.norm(rr[0]-rr[-1])<.001:rr=rr[:-1]
                                if len(rr)>=3:rings.append(rr)
                            if not rings:continue
                            outer=rings[0]
                            if kind in ("RoofSurface","GroundSurface"):
                                try:
                                    q=make_valid(Polygon(outer[:,:2],[r[:,:2] for r in rings[1:]]))
                                    if kind=="GroundSurface":ground.extend(parts(q))
                                    else:roofs.extend(parts(q))
                                except Exception:pass
                            faces.append({"kind":"roof" if kind=="RoofSurface" else "wall","rings":[[local_xyz(*v) for v in r] for r in rings]})
                    base=unary_union(ground or roofs)
                    if not base.is_empty and base.intersects(BOUNDS) and base.area>4:
                        bld=next((v for v in elem.iter() if v.tag.split("}")[-1]=="Building"),None)
                        ident=bld.get(GML+"id","lod-"+str(len(out))) if bld is not None else "lod-"+str(len(out))
                        out.append({"id":ident,"poly":base,"faces":faces,"source":"LoD2","tags":{}})
                    elem.clear()
            except Exception as e: errors.append(f"{name}: {e}")
    return out,sources,errors

def osm_data():
    w,s,e,n=p.LL.transform_bounds(*A,densify_pts=21)
    bb=f"{s},{w},{n},{e}"
    q=f'''[out:json][timeout:35];(way["building"]({bb});way["highway"]({bb});way["railway"]({bb});way["amenity"="parking"]({bb});way["power"="plant"]({bb});way["power"="generator"]({bb});way["man_made"="bridge"]({bb});way["landuse"="industrial"]({bb});way["natural"="water"]({bb});way["waterway"="riverbank"]({bb});relation["natural"="water"]({bb}););out tags geom;'''
    last=None
    for host in ("https://overpass-api.de/api/interpreter","https://overpass.kumi.systems/api/interpreter"):
        try:
            v=json.loads(p.fetch(host+"?"+urlencode({"data":q}),"osm/kallmuenz-v2.json"))
            if "elements" not in v or v.get("remark"):raise ValueError(v.get("remark","No elements"))
            return v["elements"],host,None
        except Exception as ex:last=str(ex)
    return [],None,last

def osm_geoms(items):
    bld=[]; roads=[]; changed=[]; waters=[]
    widths={"motorway":22,"trunk":13,"primary":9,"secondary":8,"tertiary":7,"residential":5,"unclassified":5,"service":3,"track":2.5,"path":1.3,"footway":1.5,"cycleway":2}
    for v in items:
        tags=v.get("tags",{}); geom=v.get("geometry",[])
        if len(geom)<2:continue
        xy=[p.XY.transform(g["lon"],g["lat"]) for g in geom]
        closed=xy[0]==xy[-1] and len(xy)>=4
        poly=make_valid(Polygon(xy)) if closed else None
        if poly is not None and poly.is_empty:poly=None
        if "building" in tags and poly is not None:
            bld.append({"id":"osm-"+str(v["id"]),"poly":poly,"faces":[],"source":"OSM","tags":tags})
        if "highway" in tags or "railway" in tags:
            k=tags.get("highway","railway"); width=widths.get(k,4)
            try:width=max(1,min(35,float(tags.get("width",width).split()[0] if isinstance(tags.get("width"),str) else width)))
            except (TypeError,ValueError):pass
            g=LineString(xy).buffer(width/2,cap_style=2,join_style=2)
            roads.append(g)
            if k in ("motorway","trunk","motorway_link","trunk_link") or "railway" in tags:changed.append(g)
        if poly is not None:
            if tags.get("amenity")=="parking" or tags.get("power") in ("plant","generator") or tags.get("man_made")=="bridge" or tags.get("landuse")=="industrial":
                changed.append(poly)
            if tags.get("natural")=="water" or tags.get("waterway")=="riverbank":waters.append(poly)
    return bld,roads,changed,waters

def building_candidates(img,old,modern):
    """Multiple line thresholds; glyph holes removed, straight-edged polygons rather than blobs."""
    lab=cv2.cvtColor(img,cv2.COLOR_RGB2LAB)
    L,C,B=[x.astype(np.float32) for x in cv2.split(lab)]
    bg=cv2.morphologyEx(L,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(17,17)))
    red=(C>136)&((C-128)>(B-128)*.30)&(L<217)
    dark=(bg-L>24)|(L<116)
    ink=(red|dark).astype(np.uint8)
    # Number/text islands are disconnected from outline; dropping them recovers the full enclosed parcel.
    _, ids, stats,_=cv2.connectedComponentsWithStats(ink,8)
    keep=(stats[:,4]>=19)&(np.maximum(stats[:,2],stats[:,3])>=10);keep[0]=False
    principal=keep[ids].astype(np.uint8)
    modern_near=STRtree([b["poly"] for b in modern]) if modern else None
    proposals=[]
    def add(cnt, red_support, score_bias=0):
        area=cv2.contourArea(cnt)
        if not 65<=area<=6800:return
        rect=cv2.minAreaRect(cnt);rw,rh=rect[1];r_area=rw*rh
        if min(rw,rh)<6 or max(rw,rh)>130 or r_area<=0 or max(rw,rh)/min(rw,rh)>6:return
        compact=area/r_area
        if compact<.49:return
        x,y,w,h=cv2.boundingRect(cnt); sl=np.s_[y:y+h,x:x+w]
        cm=np.zeros((h,w),np.uint8);cv2.drawContours(cm,[cnt-np.array([[[x,y]]])],-1,1,-1)
        if (old[sl][cm!=0]==1).mean()>.2:return
        # A polygon follows actual boundaries. Rectangular footprints are snapped
        # to their dominant axes; irregular ones keep simplified corner geometry.
        simplified=cv2.approxPolyDP(cnt,max(1.0,cv2.arcLength(cnt,True)*.010),True)[:,0,:]
        if len(simplified)<3:return
        q=poly_from_px(simplified)
        if compact>.74:
            r=poly_from_px(cv2.boxPoints(rect))
            if q.intersection(r).area/max(q.union(r).area,1e-6)>.62:q=r
        elif len(simplified)>12:return
        q=q.intersection(BOUNDS)
        if q.area<9 or q.area>1000:return
        # Modern footprints are weak corroboration only, never automatic historical seeds.
        support=0
        if modern_near is not None:
            for j in modern_near.query(q.buffer(7)):
                m=modern[int(j)]["poly"]
                if m.area>0 and q.distance(m)<4:support=max(support,min(q.area,m.area)/max(q.area,m.area))
        local_red=red[sl][cm!=0].mean()
        confidence=.40*red_support+.25*compact+.16*support+.10*min(local_red*4,1)+score_bias
        if red_support<.09 and support<.55 and score_bias<.2:return
        if confidence<.27:return
        for g in parts(q):proposals.append((confidence,g))
    for k in (3,5,7):
        contour_mask=cv2.morphologyEx(principal,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(k,k)))
        count,label,st,_=cv2.connectedComponentsWithStats(1-contour_mask,8)
        for i in range(1,count):
            x,y,w,h,area=[int(v) for v in st[i]]
            if not 65<=area<=7000 or min(w,h)<7 or max(w,h)>140:continue
            xa,ya=max(0,x-4),max(0,y-4);xb,yb=min(N,x+w+4),min(N,y+h+4)
            sl=np.s_[ya:yb,xa:xb]; m=(label[sl]==i).astype(np.uint8)
            cs,_=cv2.findContours(m,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
            if not cs:continue
            c=max(cs,key=cv2.contourArea)
            # expand to center of drawn ink line rather than leave small eroded blobs
            filled=np.zeros_like(m);cv2.drawContours(filled,[c],-1,1,-1)
            rim=cv2.dilate(filled,np.ones((9,9),np.uint8)).astype(bool)&~filled.astype(bool)
            rs=float(red[sl][rim].mean()) if rim.any() else 0
            c2,_=cv2.findContours(cv2.dilate(filled,np.ones((3,3),np.uint8)),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
            add(max(c2,key=cv2.contourArea)+np.array([[[xa,ya]]]),rs)
    # Rescue compact dark-filled church/building symbols and V1 candidates.
    for binary,bias in (((old==0).astype(np.uint8),.19),((L<94).astype(np.uint8),.10)):
        cs,_=cv2.findContours(binary,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        for c in cs:
            if cv2.contourArea(c)<65:continue
            x,y,w,h=cv2.boundingRect(c); sl=np.s_[max(0,y-4):min(N,y+h+4),max(0,x-4):min(N,x+w+4)]
            add(c,float(red[sl].mean())*2,bias)
    # Deduplicate multi-scale detections. Do not retain a big merged proposal
    # over several more precise high-scoring individual footprints.
    chosen=[]
    for score,q in sorted(proposals,key=lambda x:(-x[0],x[1].area)):
        overlap=[a for _,a in chosen if a.intersects(q) and a.intersection(q).area/min(a.area,q.area)>.38]
        if overlap:continue
        chosen.append((score,q))
    return chosen

def register(candidates,modern):
    """Robust translation voting from similar-size footprint centres; reject weak alignment."""
    if not candidates or not modern:return 0.,0.,0
    mt=STRtree([b["poly"] for b in modern]); votes={}
    for score,h in candidates:
        if score<.32:continue
        c=h.centroid
        for j in mt.query(c.buffer(18)):
            m=modern[int(j)]["poly"];d=m.centroid
            if min(h.area,m.area)/max(h.area,m.area)<.55 or c.distance(d)>18:continue
            dx,dy=d.x-c.x,d.y-c.y
            key=(round(dx/3),round(dy/3));votes.setdefault(key,[]).append((dx,dy))
    if not votes:return 0.,0.,0
    key,peak=max(votes.items(),key=lambda kv:len(kv[1]))
    vs=[v for k,vals in votes.items() if abs(k[0]-key[0])<=1 and abs(k[1]-key[1])<=1 for v in vals if math.hypot(v[0]-key[0]*3,v[1]-key[1]*3)<3.8]
    if len(peak)<4 or len(vs)<6:return 0.,0.,0
    dx,dy=np.median(vs,axis=0)
    return float(dx),float(dy),len(vs)

def match(candidates,modern):
    if not modern:return {},set()
    tree=STRtree([b["poly"] for b in modern]); pairs=[]
    for i,(_,h) in enumerate(candidates):
        for j in tree.query(h):
            m=modern[int(j)]["poly"]; inter=h.intersection(m).area
            if inter/h.area>=.42 and inter/m.area>=.42 and inter/h.union(m).area>=.30:
                pairs.append((inter/h.union(m).area,i,int(j)))
    matches={};used=set()
    for quality,i,j in sorted(pairs,reverse=True):
        if i not in matches and j not in used:matches[i]=j;used.add(j)
    return matches,used

def feature(g,props):
    if props.get("class")=="building":
        r=g.minimum_rotated_rectangle
        ed=np.diff(np.asarray(r.exterior.coords),axis=0);lens=np.linalg.norm(ed,axis=1);v=ed[int(lens.argmax())]
        props=dict(props,length_m=round(float(lens.max()),2),width_m=round(float(lens.min()),2),bearing_deg=round(math.degrees(math.atan2(v[0],v[1]))%180,2),centroid=list(p.LL.transform(g.centroid.x,g.centroid.y)))
    return {"type":"Feature","geometry":mapping(geom_transform(g,p.LL.transform,interleaved=False)),"properties":props}
def ring_local(g):return [[round(x-p.X,3),round(p.Y-y,3)] for x,y in list(g.exterior.coords)[:-1]]
def terrain_at(terrain,g):
    x,y=g.representative_point().coords[0]
    col,row=~p.GRID*(x,y)
    return float(terrain[int(np.clip(row,0,N-1)),int(np.clip(col,0,N-1))])
def model_building(g,terrain,ident,tags=None):
    tags=tags or {}
    h=5.5
    try:h=float(tags.get("height",float(tags.get("building:levels",2))*2.8))
    except (TypeError,ValueError):pass
    h=float(np.clip(h,3.2,18))
    r=g.minimum_rotated_rectangle; c=list(r.exterior.coords); dims=[math.dist(c[i],c[i+1]) for i in range(4)]
    roof=float(np.clip(min(dims)*.30,1.3,4.2))
    base=terrain_at(terrain,g)
    coords=np.array(c[:-1],dtype=float); center=np.mean(coords,axis=0)
    k=int(np.argmax(dims)); axis=(np.array(c[k+1])-np.array(c[k]))/max(dims)
    perp=np.array([-axis[1],axis[0]]); half=max(.5,min(dims)/2)
    def roofz(pt):return float(base+h+roof*max(0,1-abs(np.dot(np.array(pt)-center,perp))/half))
    def face(kind,pts):return {"kind":kind,"rings":[[local_xyz(*pt) for pt in pts]]}
    ridge=LineString([center-axis*150,center+axis*150])
    pieces=parts(split(g,ridge))
    faces=[]
    for q in pieces:
        ring=list(q.exterior.coords)[:-1]
        faces.append(face("estimated-roof",[(x,y,roofz((x,y))) for x,y in ring]))
    ring=list(g.exterior.coords)
    for a,b in zip(ring,ring[1:]):
        da=np.dot(np.array(a)-center,perp);db=np.dot(np.array(b)-center,perp)
        pts=[a]
        if da*db<0:
            t=da/(da-db);pts.append(tuple(np.array(a)+t*(np.array(b)-np.array(a))))
        pts.append(b)
        for u,v in zip(pts,pts[1:]):
            faces.append(face("wall",[(u[0],u[1],base),(v[0],v[1],base),(v[0],v[1],roofz(v)),(u[0],u[1],roofz(u))]))
    return {"id":ident,"type":"estimated","faces":faces,"outline":ring_local(g),"ground":round(base,2),"wall":round(h,2),"roof":round(roof,2)}

def record_modern(b,terrain):
    if b["faces"]:return {"id":b["id"],"type":"lod2","faces":b["faces"]}
    return model_building(max(parts(b["poly"]),key=lambda g:g.area),terrain,b["id"],b["tags"])

def prepare():
    OUT.mkdir(parents=True,exist_ok=True)
    original=rgb("historic.png"); photo=rgb("dop.png")
    with rasterio.open(SOURCE/"mask.tif") as d:old=d.read(1)
    with rasterio.open(SOURCE/"terrain.tif") as d:terrain=d.read(1)
    log("1/4 – LoD2 und OpenStreetMap beziehen")
    modern,urls,errors=lod2()
    osm,osm_url,osm_error=osm_data()
    ob,roads,changed,waters=osm_geoms(osm)
    # LoD2 is authoritative; OSM fills gaps rather than creates duplicate walls.
    tree=STRtree([b["poly"] for b in modern]) if modern else None
    for b in ob:
        if tree is None or not any(modern[int(i)]["poly"].intersection(b["poly"]).area/b["poly"].area>.35 for i in tree.query(b["poly"])):
            modern.append(b)
    if osm_error:log("OSM nicht erreichbar: Wege und weitere moderne Flächen können fehlen.")
    if not modern:raise RuntimeError("Keine heutigen Gebäude verfügbar; keine belastbare Differenzmaske möglich. Netzwerk/LoD2 prüfen.")
    log(f"2/4 – historische Konturen, {len(modern)} moderne Gebäude")
    hist=building_candidates(original,old,modern)
    if not hist:raise RuntimeError("Keine historischen Gebäudeumrisse erkannt.")
    dx,dy,anchors=register(hist,modern)
    hist=[(score,translate(g,dx,dy).intersection(BOUNDS)) for score,g in hist]
    hist=[(s,g) for s,g in hist if g.area>7]
    pairs,kept=match(hist,modern)
    # Apply same translation to all historical classes; nearest-neighbor preserves labels.
    old=cv2.warpAffine(old,np.float32([[1,0,dx/S],[0,1,-dy/S]]),(N,N),flags=cv2.INTER_NEAREST,borderValue=9)
    historic_img=cv2.warpAffine(original,np.float32([[1,0,dx/S],[0,1,-dy/S]]),(N,N),flags=cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
    Image.fromarray(historic_img).save(OUT/"registered.png")
    # The old labels collapse to actionable ground classes. Unknown is never counted as a change by itself.
    labels=np.take(np.array([6,1,2,3,4,2,5,5,5,6],np.uint8),old)
    labels[mask_of([g for _,g in hist])>0]=0
    Image.fromarray(PALETTE[labels]).save(OUT/"mask.png")
    # Current roads with no historical counterpart, modern footprints without a historical match.
    historic_roads=np.uint8(labels==5); near=cv2.dilate(historic_roads,np.ones((29,29),np.uint8))
    modern_road=mask_of(roads);modern_unmatched=mask_of([b["poly"].buffer(2.2) for j,b in enumerate(modern) if j not in kept])
    road_remove=(modern_road>0)&(near==0)
    changed_surface=mask_of(changed)>0
    # Never overwrite retained roofs. Historical water/road additions only where the historical class is positively identified.
    retained=mask_of([modern[j]["poly"] for j in kept])>0
    old_water=(labels==1); modern_water=mask_of(waters)>0
    # Water additions only with OSM-water evidence; otherwise avoid declaring all water missing.
    water_change=(old_water & ~modern_water) if modern_water.any() else np.zeros_like(old_water)
    # OSM often lacks full multipolygon river water; do not generate where merely missing.
    water_change &= (modern_road>0)|(modern_unmatched>0)
    historic_road_add=(historic_roads>0)&(cv2.dilate(modern_road,np.ones((13,13),np.uint8))==0)
    change=(modern_unmatched>0)|road_remove|changed_surface|water_change|historic_road_add
    change=cv2.dilate(change.astype(np.uint8),np.ones((7,7),np.uint8)).astype(bool)&~retained
    Image.fromarray(np.uint8(change)*255).save(OUT/"difference.png")
    # Historical 3D buildings: exact current geometry only where a historic footprint independently matches it.
    today=[];reconstructed=[];features=[]
    for b in modern:
        try:today.append(record_modern(b,terrain))
        except ValueError:pass
    for i,(score,g) in enumerate(hist):
        for part in parts(g):
            ident=f"historic-{i}"
            if i in pairs:
                b=modern[pairs[i]]; record=record_modern(b,terrain)
                if part==max(parts(g),key=lambda q:q.area):reconstructed.append(record)
            else:
                reconstructed.append(model_building(part,terrain,ident))
            features.append(feature(part,{"class":"building","id":ident,"area_m2":round(part.area,2),"confidence_score":round(score,3),"matched":i in pairs,"modern_id":modern[pairs[i]]["id"] if i in pairs else None,"status":"candidate"}))
    for idx in range(1,len(CLASSES)):
        for gm,v in rasterio.features.shapes(labels,mask=labels==idx,transform=p.GRID):
            g=make_valid(shape(gm))
            for q in parts(g):
                if q.area>=2:features.append(feature(q,{"class":CLASSES[idx],"area_m2":round(q.area,2)}))
    write_json(OUT/"vectors.geojson",{"type":"FeatureCollection","features":features})
    heights=cv2.resize(terrain,(129,129),interpolation=cv2.INTER_AREA)
    write_json(OUT/"scene.json",{"size":p.SIZE_M,"elevation":heights.round(2).tolist(),"minElevation":float(terrain.min()),"today":today,"historical":reconstructed})
    # Explicit provisional ground keeps original image available if AI fails; never presented as completed.
    Image.fromarray(photo).save(OUT/"ground.png")
    info={"phase":8,"private_only":True,"status":"geometry_ready","place":"Kallmünz","size_m":p.SIZE_M,"bbox":A,"crs":p.CRS,"classes":[{"label":name,"color":"#"+bytes(PALETTE[i]).hex(),"pixels":int(np.count_nonzero(labels==i))} for i,name in enumerate(CLASSES)],"buildings":len(hist),"matched":len(pairs),"modern":len(modern),"lod2_count":sum(b["source"]=="LoD2" for b in modern),"osm_count":len(osm),"modern_source_errors":errors+([osm_error] if osm_error else []),"shift_m":[dx,dy],"anchors":anchors,"changed_pixels":int(change.sum()),"total_pixels":N*N,"sources":{"lod2":urls,"osm":osm_url,"historical":"BayernAtlas Uraufnahme, private test","dop":"DOP20 CC BY 4.0","terrain":"DGM1 CC BY 4.0"}}
    write_json(OUT/"manifest.json",info)
    return info,photo,labels,change

def ai_ground(photo,labels,change,info):
    """One MLX model; partially overlapping reference-image edits, exact binary composite."""
    if not change.any():return photo
    from mflux.models.common.config import ModelConfig
    from mflux.models.flux2.variants import Flux2KleinEdit
    import mlx.core as mx
    tiles=OUT/"tiles"; tiles.mkdir(exist_ok=True)
    # Quantized built-in weights resolve to the prequantized Hugging Face model.
    model=None
    accum=np.zeros_like(photo,dtype=np.float32); weights=np.zeros(photo.shape[:2],np.float32)
    T=512; stride=384
    starts=list(range(0,N-T+1,stride))
    if starts[-1]!=N-T:starts.append(N-T)
    ramp=np.ones(T,np.float32);ramp[:64]=np.linspace(.025,1,64);ramp[-64:]=np.linspace(1,.025,64)
    window=np.outer(ramp,ramp)
    # Reference input with color-coded changed region; all other source pixels untouched here.
    fill=np.array([[156,141,111],[46,112,151],[120,158,81],[177,152,98],[77,121,68],[181,155,122],[145,162,100]],np.uint8)
    prompt="Strictly photorealistic nadir orthographic aerial survey photograph, identical scale, lighting, season and geographic alignment. Replace ONLY the artificial flat-color painted regions with plausible early 19th-century Bavarian village ground: blue means river water; tan means unpaved dirt lane or courtyard; yellow-brown means farmland; green means meadow or garden. Brownish grey building footprint areas should be bare earth, grass or yard without buildings because 3D houses are rendered separately. Remove modern buildings, parking, solar panels, asphalt and cars inside painted regions. Continue neighboring terrain naturally. No new houses, no modern objects, no lettering, no perspective; preserve existing surrounding photographic detail."
    jobs=[(y,x) for y in starts for x in starts if change[y:y+T,x:x+T].any()]
    for idx,(y,x) in enumerate(jobs,1):
        m=change[y:y+T,x:x+T]
        src=photo[y:y+T,x:x+T]
        guided=src.copy();guided[m]=fill[labels[y:y+T,x:x+T][m]]
        # Cache by reference bytes, settings and mask: interrupted runs resume.
        key=hashlib.sha256(guided.tobytes()+m.tobytes()+b"klein4b-q4-v2").hexdigest()[:16]
        result=tiles/(key+".png"); inp=tiles/(key+"-input.png")
        log(f"3/4 – MLX Kachel {idx}/{len(jobs)}")
        info["progress"]=[idx,len(jobs)];write_json(OUT/"manifest.json",info)
        if not result.exists():
            if model is None:
                log("Lade FLUX.2 Klein 4B, 4-bit; erster Download kann mehrere GB umfassen.")
                model=Flux2KleinEdit(model_config=ModelConfig.flux2_klein_4b(),quantize=4,small_text_encoder=True,small_decoder=True)
                if hasattr(mx,"set_cache_limit"):mx.set_cache_limit(512*1024*1024)
            Image.fromarray(guided).save(inp)
            img=model.generate_image(seed=3100+idx,prompt=prompt,image_paths=[str(inp)],width=T,height=T,num_inference_steps=4)
            img.image.convert("RGB").save(result)
            del img
            if hasattr(mx,"clear_cache"):mx.clear_cache()
        out=np.array(Image.open(result).convert("RGB").resize((T,T),Image.Resampling.BICUBIC))
        w=window*m
        accum[y:y+T,x:x+T]+=out.astype(np.float32)*w[:,:,None]
        weights[y:y+T,x:x+T]+=w
    generated=photo.copy()
    valid=change & (weights>0)
    generated[valid]=np.clip(accum[valid]/weights[valid][:,None],0,255).astype(np.uint8)
    # Feather only inward, never modify one pixel outside the difference mask.
    alpha=np.minimum(cv2.distanceTransform(change.astype(np.uint8),cv2.DIST_L2,5)/8,1)[:,:,None]
    final=photo.copy(); final[change]=np.round((generated*alpha+photo*(1-alpha))[change]).astype(np.uint8)
    return final

def vendor():
    for name,url in [("three.module.js","https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.js"),("OrbitControls.js","https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/controls/OrbitControls.js")]:
        p.fetch(url,"vendor/"+name)

def main():
    args=argparse.ArgumentParser();args.add_argument("--rebuild",action="store_true");args.add_argument("--geometry-only",action="store_true");args=args.parse_args()
    OUT.mkdir(parents=True,exist_ok=True)
    with (OUT/"run.lock").open("w") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        vendor()
        manifest=OUT/"manifest.json"
        info=None
        if manifest.exists() and not args.rebuild:
            info=json.loads(manifest.read_text())
            if info.get("status")=="complete" and all((OUT/n).exists() for n in ("ground.png","scene.json","vectors.geojson")):
                log("Gespeicherte vollständige Rekonstruktion wird verwendet.");return
            if not all((OUT/n).exists() for n in ("scene.json","mask.png","difference.png","ground.png","vectors.geojson")):info=None
        if info is None:
            info,photo,labels,change=prepare()
        else:
            if args.geometry_only:return
            photo=rgb("dop.png")
            mask=np.asarray(Image.open(OUT/"mask.png").convert("RGB"))
            labels=np.full((N,N),6,np.uint8)
            for i,c in enumerate(PALETTE):labels[np.all(mask==c,axis=2)]=i
            change=np.asarray(Image.open(OUT/"difference.png").convert("L"))>0
        if args.geometry_only:return
        info["status"]="geometry_ready";info.pop("error",None);write_json(manifest,info)
        try:
            result=ai_ground(photo,labels,change,info)
            Image.fromarray(result).save(OUT/"ground-tmp.png"); (OUT/"ground-tmp.png").replace(OUT/"ground.png")
            info["status"]="complete";info["model"]="FLUX.2 Klein 4B, MLX 4-bit; reference-guided edit + exact mask composite"
            log("4/4 – Rekonstruktion gespeichert")
        except Exception as exc:
            info["status"]="ai_error";info["error"]=str(exc)
            log(f"KI fehlgeschlagen: {exc}. 3D-Geometrie und Debug-Ansichten bleiben verfügbar; Boden ist noch unverändert.")
        write_json(manifest,info)
if __name__=="__main__":main()
