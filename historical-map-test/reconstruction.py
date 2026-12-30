"""Stages 4–8: private Kallmünz reconstruction; GIS, local MLX semantic grounding and photographic patch completion."""
from pathlib import Path
import argparse, io, json, math, os, shutil, sys, fcntl, hashlib, time
import xml.etree.ElementTree as ET
import numpy as np
import cv2
from PIL import Image
import rasterio
from rasterio.features import rasterize
from shapely import transform as geom_transform, make_valid
from shapely.affinity import translate
from shapely.geometry import Polygon, Point, LineString, box, shape, mapping
from shapely.ops import unary_union, split, polygonize
from shapely.strtree import STRtree
from urllib.parse import urlencode
import pipeline as p

GEMINI=os.getenv("FACIDRA_RECONSTRUCTION")=="gemini"
OUT=p.CACHE/p.PLACE/(("reconstruction-castle-gemini-v1" if p.VERSION.endswith("castle-v3") else "reconstruction-eraser-gemini-v1") if GEMINI else ("reconstruction-castle-v7" if p.VERSION.endswith("castle-v3") else "reconstruction-eraser-v7"))
if p.PLACE=="burglengenfeld": OUT=OUT.with_name(OUT.name+"-centre-v2")
from place_registry import extent_suffix,reconstruction_dir
if extent_suffix(p.PLACE):OUT=reconstruction_dir(p.PLACE,GEMINI)
SOURCE=p.OUT
S=p.SIZE_M/p.N
A=p.BBOX
BOUNDS=box(*A)
N=p.N
PALETTE=np.array([[0,0,0],[0,0,255],[86,169,66],[255,255,0],[64,100,60],[139,69,19],[255,0,255],[142,135,125]],np.uint8)
CLASSES=["Gebäude","Wasser","Vegetation","Offenland","Wald","Weg","Unbekannt","Hof / Platz"]
from historical_features import CHURCH,CEMETERY,WOOD,STONE,ECONOMY,RUIN,TOWER,WELL,KITCHEN_GARDEN,BRIDGES,SPECIAL_COLORS,polygons,church_kind,decorations,bank_relief,field_regions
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
    """Official 2-km CityGML (BY GML / BW ZIP), in ETRS89 UTM32 meters."""
    import zipfile
    out=[];errors=[];sources=[];seen=set()
    bw=p.REGION=="bw"
    # BW's 2-km ZIPs have odd east and even north kilometre origins.
    xoffset=1 if bw else 0
    x0=int(math.floor((A[0]/1000-xoffset)/2))*2+xoffset
    x1=int(math.floor((A[2]/1000-xoffset)/2))*2+xoffset
    y0=int(math.floor(A[1]/2000))*2
    y1=int(math.floor(A[3]/2000))*2
    def parse(stream):
        for event,elem in ET.iterparse(stream,events=("end",)):
            if elem.tag.split("}")[-1]!="cityObjectMember":continue
            faces=[];ground=[];roofs=[]
            for surf in elem.iter():
                kind=surf.tag.split("}")[-1]
                if kind not in ("RoofSurface","WallSurface","GroundSurface","ClosureSurface"):continue
                for pg in (v for v in surf.iter() if v.tag.split("}")[-1]=="Polygon"):
                    rings=[]
                    for ring in (v for v in pg.iter() if v.tag.split("}")[-1]=="LinearRing"):
                        pos=next((v for v in ring.iter() if v.tag.split("}")[-1]=="posList"),None)
                        if pos is not None and pos.text:
                            v=np.fromstring(pos.text,sep=" ")
                        else:
                            v=np.fromstring(" ".join(v.text or "" for v in ring.iter() if v.tag.split("}")[-1]=="pos"),sep=" ")
                        if len(v)<9 or len(v)%3:continue
                        rr=v.reshape(-1,3)
                        # Some UTM32 exports include the zone prefix (EPSG:4647).
                        if bw and np.all((rr[:,0]>32000000)&(rr[:,0]<33000000)):
                            rr=rr.copy();rr[:,0]-=32000000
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
                    faces.append({"kind":"roof" if kind=="RoofSurface" else "ground" if kind=="GroundSurface" else "wall","rings":[[local_xyz(*v) for v in r] for r in rings]})
            base=unary_union(ground or roofs)
            if not base.is_empty and base.intersects(BOUNDS) and base.area>4:
                bld=next((v for v in elem.iter() if v.tag.split("}")[-1]=="Building"),None)
                ident=next((v for k,v in bld.attrib.items() if k.split("}")[-1]=="id"),"lod-"+str(len(out))) if bld is not None else "lod-"+str(len(out))
                if ident not in seen:
                    seen.add(ident);out.append({"id":ident,"poly":base,"faces":faces,"source":"LoD2","tags":{}})
            elem.clear()
    for east in range(x0,x1+1,2):
        for north in range(y0,y1+1,2):
            name=f"LoD2_32_{east}_{north}_2_bw.zip" if bw else f"{east}_{north}.gml"
            url=f"https://opengeodata.lgl-bw.de/data/lod2/{name}" if bw else f"{LOD}/{name}"
            try:
                raw=p.fetch(url,("lod2-bw/" if bw else "lod2/")+name)
                if bw:
                    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
                        members=[v for v in archive.infolist() if v.filename.lower().endswith((".gml",".xml")) and not v.is_dir()]
                        if not members:raise ValueError("Keine CityGML-Dateien im ZIP")
                        for member in members:
                            with archive.open(member) as stream:parse(stream)
                else:parse(io.BytesIO(raw))
                sources.append(url)
            except Exception as e:errors.append(f"{name}: {e}")
    if bw:
        log(f"LGL-BW LoD2: {len(out)} Gebäude aus {len(sources)} Kacheln; {len(errors)} Kachelfehler.")
        for error in errors:log("LGL-BW: "+error)
        if not out and sources:log("LGL-BW: ZIP empfangen, aber keine passenden Gebäude im ausgewählten Ausschnitt gefunden.")
    return out,sources,errors

def osm_data():
    w,s,e,n=p.LL.transform_bounds(*A,densify_pts=21)
    bb=f"{s},{w},{n},{e}"
    q=f'''[out:json][timeout:35];(way["building"]({bb});way["amenity"="place_of_worship"]({bb});way["landuse"="cemetery"]({bb});way["amenity"="grave_yard"]({bb});way["highway"]({bb});way["railway"]({bb});way["amenity"="parking"]({bb});way["power"="plant"]({bb});way["power"="generator"]({bb});way["man_made"="bridge"]({bb});way["landuse"~"^(industrial|residential|commercial|retail|construction|farmland|meadow|forest|grass)$"]({bb});way["natural"~"^(wood|grassland)$"]({bb});way["natural"="water"]({bb});way["waterway"="riverbank"]({bb});relation["natural"="water"]({bb});relation["waterway"="riverbank"]({bb});node["historic"="castle"]({bb});way["historic"~"^(castle|ruins|citywalls)$"]({bb});relation["historic"~"^(castle|ruins|citywalls)$"]({bb});way["barrier"="wall"]({bb}););out tags geom;'''
    last=None
    for host in ("https://overpass-api.de/api/interpreter","https://overpass.kumi.systems/api/interpreter"):
        try:
            v=json.loads(p.fetch(host+"?"+urlencode({"data":q}),f"osm/{p.PLACE}-{p.VERSION}-landuse-v10.json"))
            if "elements" not in v or v.get("remark"):raise ValueError(v.get("remark","No elements"))
            return v["elements"],host,None
        except Exception as ex:last=str(ex)
    # Earlier cached OSM data remains a usable fallback if the broader query fails.
    for version in ("landuse-v9","landuse-v8","landuse-v7","heritage-v4"):
        old=p.CACHE/"raw"/f"osm/{p.PLACE}-{p.VERSION}-{version}.json"
        try:
            v=json.loads(old.read_text());return v["elements"],"cached OSM "+version,last
        except (OSError,ValueError,KeyError):pass
    return [],None,last

def osm_geoms(items):
    bld=[]; roads=[]; changed=[]; waters=[]; bridges=[]
    widths={"motorway":22,"trunk":13,"primary":9,"secondary":8,"tertiary":7,"residential":5,"unclassified":5,"service":3,"track":2.5,"path":1.3,"footway":1.5,"cycleway":2}
    for v in items:
        tags=v.get("tags",{}); geom=v.get("geometry",[])
        if v.get("type")=="relation" and (tags.get("natural")=="water" or tags.get("waterway")=="riverbank"):
            # Assemble outer/inner rings separately; islands are land, not water.
            members=v.get("members",[])
            def polygons(role):
                lines=[]
                for member in members:
                    if member.get("role") not in (("outer","") if role=="outer" else ("inner",)):continue
                    pts=[p.XY.transform(g["lon"],g["lat"]) for g in member.get("geometry",[]) if g]
                    if len(pts)>=2:lines.append(LineString(pts))
                return unary_union(list(polygonize(unary_union(lines)))) if lines else Polygon()
            outer=polygons("outer");inner=polygons("inner")
            if not outer.is_empty:waters.append(make_valid(outer.difference(inner)))
            continue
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
            if tags.get("bridge") not in (None,"no","false","0","aqueduct"):
                bridges.append(g)
            if k in ("motorway","trunk","motorway_link","trunk_link") or "railway" in tags or tags.get("bridge") in ("yes","viaduct","aqueduct"):changed.append(g)
        if poly is not None:
            if tags.get("man_made")=="bridge":bridges.append(poly)
            if tags.get("amenity")=="parking" or tags.get("power") in ("plant","generator") or tags.get("man_made")=="bridge" or tags.get("landuse")=="industrial":
                changed.append(poly)
            if tags.get("natural")=="water" or tags.get("waterway")=="riverbank":waters.append(poly)
    return bld,roads,changed,waters,bridges

def osm_landuse(items):
    groups={"urban":[],"meadow":[],"field":[],"forest":[]}
    for item in items:
        t=item.get("tags",{});lu=t.get("landuse");natural=t.get("natural")
        kind=("urban" if lu in ("industrial","residential","commercial","retail","construction") else "meadow" if lu in ("meadow","grass") or natural=="grassland" else "field" if lu=="farmland" else "forest" if lu=="forest" or natural=="wood" else None)
        if not kind:continue
        pts=[p.XY.transform(g["lon"],g["lat"]) for g in item.get("geometry",[]) if g and "lon" in g and "lat" in g]
        if len(pts)>=4 and pts[0]==pts[-1]:groups[kind].append(make_valid(Polygon(pts)))
    return {k:mask_of(v)>0 for k,v in groups.items()}

def building_candidates(img,old,modern,terrain,water):
    """Independent solid-ink, enclosed-outline and tinted-footprint detectors.
    No rectangle requirement: preserve L-shaped, cross-shaped and angled wings.
    A modern footprint can corroborate an ink feature, never create one alone.
    """
    L,C,B=[x.astype(np.float32) for x in cv2.split(cv2.cvtColor(img,cv2.COLOR_RGB2LAB))]
    bg=cv2.morphologyEx(L,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(21,21)))
    red=(C>134)&((C-128)>(B-128)*.27)&(L<225)
    dark=(bg-L>23)|(L<116)
    ink=(red|dark).astype(np.uint8)
    _, ids, stats,_=cv2.connectedComponentsWithStats(ink,8)
    keep=(stats[:,4]>=12)&(np.maximum(stats[:,2],stats[:,3])>=7);keep[0]=False
    principal=keep[ids].astype(np.uint8)
    # Strong black ink has a separate path. In particular a solid church has
    # no white interior and must not be forced through the red-outline test.
    black=(L<112)&(bg-L>27)&(C<145)
    modern_near=STRtree([b["poly"] for b in modern]) if modern else None
    # Terrain and waterways supply negative evidence, not a blanket ban on
    # historical buildings uphill or beside changed rivers.
    smooth_height=cv2.GaussianBlur(terrain.astype(np.float32),(0,0),3)
    gy,gx=np.gradient(smooth_height,S)
    grade=np.hypot(gx,gy)
    del smooth_height,gx,gy
    proposals=[]
    rejected={"water":0,"slope":0,"weak":0}
    def add(cnt, red_support=0., mode="outline"):
        area=cv2.contourArea(cnt)
        if not 42<=area<=16000:return
        rect=cv2.minAreaRect(cnt);rw,rh=rect[1]
        if min(rw,rh)<4.5 or max(rw,rh)>220:return
        compact=area/max(1,rw*rh)
        if compact<.32 or max(rw,rh)/min(rw,rh)>7.5:return
        x,y,w,h=cv2.boundingRect(cnt);sl=np.s_[y:y+h,x:x+w]
        cm=np.zeros((h,w),np.uint8);cv2.drawContours(cm,[cnt-np.array([[[x,y]]])],-1,1,-1)
        inside=cm>0
        if not inside.any():return
        thick=float(cv2.distanceTransform(np.pad(cm,1),cv2.DIST_L2,5).max())
        if thick<2.1:return
        black_fill=float(black[sl][inside].mean());local_red=float(red[sl][inside].mean())
        if mode=="black":
            if black_fill<.56 or thick<2.7 or area<55:return
        elif (old[sl][inside]==1).mean()>.45:return
        # Douglas–Peucker follows the actual ink edge; no bounding-box replacement.
        simplified=cv2.approxPolyDP(cnt,max(.75,min(1.7,cv2.arcLength(cnt,True)*.006)),True)[:,0,:]
        if len(simplified)<3:return
        # Prefer identifiable straight segments, not pixel blobs, hachures
        # or wavy stream lines. Right angles are not mandatory.
        edge=np.linalg.norm(np.diff(np.vstack([simplified,simplified[0]]),axis=0),axis=1)
        straight_share=float(edge[edge>=3.5].sum()/max(1,edge.sum()))
        hull=cv2.convexHull(cnt);solidity=area/max(1,cv2.contourArea(hull))
        if straight_share<.78 or solidity<.46 or len(simplified)>24:return
        inner=cv2.erode(np.pad(cm,1),np.ones((5,5),np.uint8))[1:-1,1:-1]>0
        # Look for discrete ink glyphs IN the outline, not for an OCR number.
        # The interior is eroded so the perimeter/parcel lines are excluded.
        glyphs=0
        if mode!="black" and inner.any():
            marks=((dark[sl]&~red[sl])&inner).astype(np.uint8)
            n,ids_g,st_g,_=cv2.connectedComponentsWithStats(marks,8)
            for k in range(1,n):
                _,_,gw,gh,ga=st_g[k]
                if 2<=ga<=100 and 1<=gw<=17 and 3<=gh<=19 and gh/max(1,gw)<6 and gw/max(1,gh)<3:glyphs+=1
        number_hint=1<=glyphs<=5
        q=poly_from_px(simplified).intersection(BOUNDS)
        if q.area<5 or q.area>2300:return
        support=0.
        if modern_near is not None:
            for j in modern_near.query(q.buffer(5)):
                m=modern[int(j)]["poly"]
                if m.area>0 and q.distance(m)<4:
                    support=max(support,min(q.area,m.area)/max(q.area,m.area)*(1-min(1,q.centroid.distance(m.centroid)/15)))
        # A waterfall, weir or river hachure is not a roof. Allow a genuine
        # mapped building beside or across water only with very strong ink and
        # independent footprint support. Old river and current river together
        # are especially strong counterevidence.
        historical_wet=float((old[sl][inside]==1).mean())
        modern_wet=float(water[sl][inside].mean())
        if (modern_wet>.20 or historical_wet>.22) and support<.60:
            rejected["water"]+=1;return
        steep=float(np.median(grade[sl][inside]))>.29
        if mode=="black":
            # A solid black church is exempt from the number requirement, but
            # not from the solid shape and slope/water checks.
            if support<.45 and (black_fill<.73 or thick<3.6 or compact<.45 or solidity<.64 or len(simplified)>16 or area<85):
                rejected["weak"]+=1;return
            if steep and support<.48 and (black_fill<.86 or compact<.61 or area<150):
                rejected["slope"]+=1;return
            confidence=.56+.29*black_fill+.12*support
        else:
            # A reddish perimeter with actual geometric straight edges is
            # independent evidence; a number-like glyph helps weak outlines.
            strong_outline=red_support>=.24 and compact>=.43 and solidity>=.60 and straight_share>=.88
            if mode=="tint" and (local_red<.58 or (not number_hint and support<.43 and (compact<.60 or solidity<.73))):return
            if mode=="outline" and not (strong_outline or (red_support>=.14 and (number_hint or support>=.43))):
                rejected["weak"]+=1;return
            if mode=="legacy" and not (red_support>=.18 or (red_support>=.09 and number_hint) or support>=.48):return
            if steep and support<.48 and not (strong_outline and number_hint and red_support>=.30 and compact>=.50):
                rejected["slope"]+=1;return
            confidence=.10+.40*min(1,red_support*2)+.10*compact+.18*support+.14*min(local_red*2,1)+.09*number_hint
            if mode=="tint":confidence+=.08
            if confidence<.34:return
        for g in parts(q):
            if g.area>=5:proposals.append((confidence,g))
    # Filled black marks tested at two levels, with small gaps closed. Thicker
    # filled symbols survive; isolated house numbers and thin parcel lines do not.
    for threshold in (94,124):
        solid=((L<threshold)&(bg-L>25)&(C<145)).astype(np.uint8)
        solid=cv2.morphologyEx(solid,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
        cs,_=cv2.findContours(solid,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        for c in cs:add(c,mode="black")
    # Red-only ink level also separates footprints joined to black parcel lines.
    for source,kernels in ((principal,(2,3,5,7)),(red.astype(np.uint8),(2,3,5,7))):
        for k in kernels:
            contour_mask=cv2.morphologyEx(source,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(k,k)))
            count,label,st,_=cv2.connectedComponentsWithStats(1-contour_mask,8)
            for i in range(1,count):
                x,y,w,h,area=[int(v) for v in st[i]]
                if not 42<=area<=16500 or min(w,h)<5 or max(w,h)>220:continue
                if x==0 or y==0 or x+w==N or y+h==N:continue
                xa,ya=max(0,x-4),max(0,y-4);xb,yb=min(N,x+w+4),min(N,y+h+4)
                sl=np.s_[ya:yb,xa:xb]; m=(label[sl]==i).astype(np.uint8)
                cs,_=cv2.findContours(m,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
                if not cs:continue
                c=max(cs,key=cv2.contourArea)
                filled=np.zeros_like(m);cv2.drawContours(filled,[c],-1,1,-1)
                rim=cv2.dilate(filled,np.ones((5,5),np.uint8)).astype(bool)&~filled.astype(bool)
                rs=float(red[sl][rim].mean()) if rim.any() else 0
                cs2,_=cv2.findContours(cv2.dilate(filled,np.ones((3,3),np.uint8)),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
                add(max(cs2,key=cv2.contourArea)+np.array([[[xa,ya]]]),rs)
    # Filled red footprints, including faint colour and non-square wings.
    tint=cv2.morphologyEx(red.astype(np.uint8),cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
    for binary,mode in ((tint,"tint"),((old==0).astype(np.uint8),"legacy")):
        cs,_=cv2.findContours(binary,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        for c in cs:
            x,y,w,h=cv2.boundingRect(c);sl=np.s_[max(0,y-3):min(N,y+h+3),max(0,x-3):min(N,x+w+3)]
            add(c,float(red[sl].mean()),mode)
    # Reject large merged proposals when multiple smaller independent objects
    # already explain them. Prefer a complete outline to clipped wing pieces.
    chosen=[]
    for score,q in sorted(proposals,key=lambda x:(-x[0],-x[1].area)):
        overlaps=[(i,a,a.intersection(q).area) for i,(_,a) in enumerate(chosen) if a.intersects(q)]
        duplicates=[(i,a,v) for i,a,v in overlaps if v/min(a.area,q.area)>.48]
        if duplicates:
            if len(duplicates)==1:
                i,a,v=duplicates[0]
                if v/a.area>.86 and q.area>a.area*1.12 and q.area<a.area*2.7 and score>=chosen[i][0]-.10:
                    chosen[i]=(score,q)
            continue
        chosen.append((score,q))
    log(f"Konturfilter: {rejected['water']} Wasser-, {rejected['slope']} Hang- und {rejected['weak']} schwache Vorschläge verworfen (vor Deduplizierung).")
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
            if inter/h.area>=.78 and inter/m.area>=.78 and inter/h.union(m).area>=.68:
                pairs.append((inter/h.union(m).area,i,int(j)))
    matches={};used=set()
    for quality,i,j in sorted(pairs,reverse=True):
        if i not in matches and j not in used:matches[i]=j;used.add(j)
    return matches,used

def substantial_remainder(g,min_width=1.8,min_area=7.0):
    """Keep actual room-sized cores of a synthetic difference, not wall-width strips.

    Opening only applies to generated fragments, never to the original
    independent map footprints. A mitred offset keeps diagonal and square
    corners, and the final intersection cannot expand beyond the evidence.
    """
    result=[]
    radius=min_width/2
    for part in parts(make_valid(g)):
        if part.area<min_area:continue
        cores=part.buffer(-radius,join_style=2)
        for core in parts(cores):
            if core.area<1.4:continue
            for q in parts(make_valid(core.buffer(radius,join_style=2).intersection(part))):
                if q.area>=min_area and core.intersection(q).area>=max(1.4,q.area*.10):
                    result.append(q)
    return parts(unary_union(result)) if result else []

def is_wall_strip(g):
    """Recognize long narrow enclosing walls even when their plan bends.
    An oriented bounding box alone misses a curved or L-shaped strip.
    Never use this to discard independently identified official 3D buildings.
    """
    if g.is_empty or g.geom_type!="Polygon" or g.area<=0 or g.length<=0:return False
    width=2*g.area/g.length
    length=g.length/2-width
    if length<42 or width>5.2 or length/max(width,.01)<10:return False
    return g.buffer(-2.6,join_style=2).area/g.area<.23

def split_removed_record(g,ident,reason):
    rect=g.minimum_rotated_rectangle
    coords=list(rect.exterior.coords)
    dims=[math.dist(a,b) for a,b in zip(coords,coords[1:])]
    return {"id":ident,"width":round(min(dims),2),"length":round(max(dims),2),"area":round(g.area,2),
            "reason":reason,"outline":ring_local(g),"holes":[[[round(x-p.X,3),round(p.Y-y,3)] for x,y in list(r.coords)[:-1]] for r in g.interiors]}

def show_split_removed(image,removed):
    from PIL import ImageDraw
    base=Image.fromarray(image).convert("RGBA")
    overlay=Image.new("RGBA",base.size);w,h=base.size
    def pixels(r):return [((x/p.SIZE_M+.5)*w,(z/p.SIZE_M+.5)*h) for x,z in r]
    for item in removed:
        layer=Image.new("RGBA",base.size);draw=ImageDraw.Draw(layer)
        draw.polygon(pixels(item["outline"]),fill=(255,0,0,125),outline=(200,0,0,255),width=2)
        for hole in item.get("holes",[]):draw.polygon(pixels(hole),fill=(0,0,0,0))
        overlay=Image.alpha_composite(overlay,layer)
    Image.alpha_composite(base,overlay).convert("RGB").save(OUT/"removed-buildings.png")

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
    ridge=LineString([center-axis*(max(dims)+1),center+axis*(max(dims)+1)])
    pieces=parts(split(g,ridge))
    faces=[]
    for q in pieces:
        ring=list(q.exterior.coords)[:-1]
        f=face("estimated-roof",[(x,y,roofz((x,y))) for x,y in ring])
        f["rings"].extend([[local_xyz(x,y,roofz((x,y))) for x,y in list(h.coords)[:-1]] for h in q.interiors])
        faces.append(f)
    for boundary in [g.exterior,*g.interiors]:
        ring=list(boundary.coords)
        for a,b in zip(ring,ring[1:]):
            da=np.dot(np.array(a)-center,perp);db=np.dot(np.array(b)-center,perp)
            pts=[a]
            if da*db<0:
                t=da/(da-db);pts.append(tuple(np.array(a)+t*(np.array(b)-np.array(a))))
            pts.append(b)
            for u,v in zip(pts,pts[1:]):
                faces.append(face("wall",[(u[0],u[1],base),(v[0],v[1],base),(v[0],v[1],roofz(v)),(u[0],u[1],roofz(u))]))
    return {"id":ident,"type":"estimated","faces":faces,"outline":ring_local(g),"holes":[[[round(x-p.X,3),round(p.Y-y,3)] for x,y in list(h.coords)[:-1]] for h in g.interiors],"ground":round(base,2),"wall":round(h,2),"roof":round(roof,2)}

def model_castle(g,terrain,ident,tower=False):
    """Illustrative roofless masonry following mapped footprints and terrain."""
    rect=g.minimum_rotated_rectangle
    lengths=[math.dist(a,b) for a,b in zip(rect.exterior.coords,list(rect.exterior.coords)[1:])]
    width=max(.5,min(lengths))
    height=float(np.clip(width*.62,4.0,9.0)) if tower else 2.8
    # Keep hollow interiors already drawn; for broad filled ruin/tower footprints
    # leave a visible interior rather than invent a modern roof.
    shell=g
    if not g.interiors and width>3.5:
        inset=g.buffer(-min(1.05,max(.65,width*.17)))
        if not inset.is_empty and inset.area>2:shell=g.difference(inset)
    faces=[]
    def z(x,y):return terrain_at(terrain,Point(x,y))
    top= max(z(x,y) for x,y in g.exterior.coords)+height if tower else None
    def roofz(x,y):return top if top is not None else z(x,y)+height
    for part in parts(shell):
        for ring in [part.exterior,*part.interiors]:
            for a,b in zip(ring.coords,list(ring.coords)[1:]):
                faces.append({"kind":"wall","rings":[[local_xyz(*a,z(*a)-.20),local_xyz(*b,z(*b)-.20),local_xyz(*b,roofz(*b)),local_xyz(*a,roofz(*a))]]})
        faces.append({"kind":"masonry-top","rings":[[local_xyz(x,y,roofz(x,y)) for x,y in list(r.coords)[:-1]] for r in [part.exterior,*part.interiors]]})
    return {"id":ident,"type":"ruin","special_kind":"castle_tower" if tower else "castle_ruin","faces":faces,"outline":ring_local(g)}

def round_footprint(g):
    if g.area<7 or g.area>650 or g.geom_type!="Polygon":return False
    r=g.minimum_rotated_rectangle
    dims=[math.dist(a,b) for a,b in zip(r.exterior.coords,list(r.exterior.coords)[1:])]
    # Round rather than merely square, with a circular/elliptical perimeter.
    return len(g.exterior.coords)>=7 and min(dims)/max(dims)>.72 and 4*math.pi*g.area/max(g.length*g.length,.01)>.72 and .60<g.area/r.area<.91

def record_modern(b,terrain):
    if b["faces"]:
        item={"id":b["id"],"type":"lod2","faces":b["faces"]}
        g=b["poly"]
        if g.geom_type=="Polygon":
            item["outline"]=ring_local(g)
            item["holes"]=[[[round(x-p.X,3),round(p.Y-y,3)] for x,y in list(h.coords)[:-1]] for h in g.interiors]
        if b.get("church_overlap"):item["special_kind"]="church";item["church_evidence"]="modern-footprint"
        return item
    return model_building(max(parts(b["poly"]),key=lambda g:g.area),terrain,b["id"],b["tags"])

def fit_building_outline(g, pixel_size=S):
    """Fit actual facade lines at the source raster resolution, not the map axes."""
    pixel_size = max(.001, float(pixel_size))
    # The longest facades can contain metre-scale segmentation jitter even
    # when the underlying raster is high resolution. Accept a stronger fit
    # only if the resulting footprint still matches the source.
    span=max(g.bounds[2]-g.bounds[0],g.bounds[3]-g.bounds[1]) if not g.is_empty else 0
    tolerance = max(.22, pixel_size * 2.1)
    limit = max(.80, pixel_size * 4.5, min(1.6,span*.035))
    if g.geom_type != "Polygon" or g.is_empty:
        return g
    coarse = g.simplify(tolerance, preserve_topology=True)
    if coarse.geom_type != "Polygon" or round_footprint(g) or round_footprint(coarse):
        return coarse
    if g.interiors:
        # A courtyard must not prevent the exterior facade line fit.
        shell=fit_building_outline(Polygon(g.exterior),pixel_size)
        candidate=Polygon(shell.exterior.coords,[r.coords for r in g.interiors])
        if candidate.is_valid and candidate.intersection(g).area/candidate.union(g).area>=.88:
            return candidate
        return coarse

    def acceptable(poly, overlap=.88):
        return (poly.geom_type == "Polygon" and poly.is_valid and poly.area > 0
                and poly.intersection(g).area / poly.union(g).area >= overlap
                and poly.hausdorff_distance(g) <= limit)

    # A second, resolution-limited simplification removes multi-pixel jitter
    # without replacing irregular plans by rectangles.
    for tol in (max(.38,pixel_size*3.0),max(.65,pixel_size*4.0,min(1.35,span*.028))):
        cleaner=g.simplify(tol,preserve_topology=True)
        if acceptable(cleaner,.89) and len(cleaner.exterior.coords)<len(coarse.exterior.coords):
            coarse=cleaner

    # Fit each run of the original staircase with a length-weighted line.
    # This also handles trapezoids and wings with genuinely different angles.
    # Adjacent fitted walls meet at their intersection, rather than at a bevel.
    raw = np.asarray(g.exterior.coords[:-1], dtype=float)
    points = np.asarray(coarse.exterior.coords[:-1], dtype=float)
    lookup = {tuple(v): i for i,v in enumerate(raw)}
    lines = []
    for a,b in zip(points, np.roll(points,-1,axis=0)):
        d = b-a
        length = np.linalg.norm(d)
        if length < 1e-8:
            break
        axis = d/length
        origin = (a+b)/2
        i,j = lookup.get(tuple(a)),lookup.get(tuple(b))
        if i is not None and j is not None and i != j and length >= 2.5*pixel_size:
            run = raw[i:j+1] if i<j else np.concatenate((raw[i:],raw[:j+1]))
            delta = np.diff(run,axis=0)
            weights = np.linalg.norm(delta,axis=1)
            mids = (run[1:]+run[:-1])/2
            if len(mids)>=2 and weights.sum()>0:
                center = np.average(mids,axis=0,weights=weights)
                centered = mids-center
                cov = (centered*weights[:,None]).T @ centered
                _,vectors = np.linalg.eigh(cov)
                direction = vectors[:,-1]
                if abs(np.dot(direction,axis)) >= .95:
                    axis,origin = direction,center
        lines.append((origin,axis))
    general = coarse
    if len(lines)==len(points) and len(lines)>=3:
        corners=[]
        for i,corner in enumerate(points):
            a,u=lines[i-1];b,v=lines[i]
            mat=np.column_stack((u,-v))
            if abs(np.linalg.det(mat))<.20:
                corners.append(corner);continue
            hit=a+u*np.linalg.solve(mat,b-a)[0]
            corners.append(hit if np.linalg.norm(hit-corner)<=limit else corner)
        candidate=Polygon(corners).simplify(max(.015,pixel_size*.12),preserve_topology=True)
        if acceptable(candidate):
            general=candidate

    # Remove tiny raster bevels between substantial walls by intersecting
    # the two wall trends. Leave longer bevels and real recesses untouched.
    ring=list(np.asarray(general.exterior.coords[:-1],dtype=float))
    for _ in range(min(32,len(ring))):
        if len(ring)<=4:break
        merged=False
        for i in range(len(ring)):
            a,u,v,b=(ring[(i+j)%len(ring)] for j in (-1,0,1,2))
            left,right=np.linalg.norm(u-a),np.linalg.norm(b-v)
            middle=np.linalg.norm(v-u)
            if not .015<middle<=max(.60,pixel_size*3.4) or min(left,right)<max(1.0,middle*2.5):continue
            du,dv=(u-a)/left,(b-v)/right
            mat=np.column_stack((du,-dv))
            if abs(np.linalg.det(mat))<.55 or abs(np.dot(du,dv))>.70:continue
            t,w=np.linalg.solve(mat,v-u)
            hit=u+t*du
            if t<-.05 or w>.05 or max(np.linalg.norm(hit-u),np.linalg.norm(hit-v))>max(.55,pixel_size*3.2):continue
            ordered=ring[i:]+ring[:i]
            trial=[hit]+ordered[2:]
            candidate=Polygon(trial)
            if acceptable(candidate,.91):
                ring=trial;general=candidate;merged=True;break
        if not merged:break

    # Only use a common pair of perpendicular axes when supported by the
    # actual walls. A real diagonal facade or kink must not be forced square.
    points = np.asarray(general.exterior.coords)
    edges = np.diff(points, axis=0)
    lengths = np.linalg.norm(edges, axis=1)
    angles = np.arctan2(edges[:, 1], edges[:, 0])
    vote = np.sum(lengths ** 2 * np.exp(4j * angles))
    if abs(vote) < .68 * np.sum(lengths ** 2):
        return general
    theta = np.angle(vote) / 4
    axes = np.array([[math.cos(theta), -math.sin(theta)], [math.sin(theta), math.cos(theta)]])
    outline = np.asarray(g.exterior.coords) @ axes
    lo, hi = np.percentile(outline, [1, 99], axis=0)
    candidate = Polygon(np.array([[lo[0],lo[1]], [hi[0],lo[1]], [hi[0],hi[1]], [lo[0],hi[1]]]) @ axes.T)
    q = points @ axes
    # Do not discard substantial non-perpendicular runs just to get a rectangle.
    for a,b in zip(q[:-1],q[1:]):
        d=np.abs(b-a)
        if np.linalg.norm(d)>=max(.65,3*pixel_size) and min(d)>.25*max(d):
            return general
    if acceptable(candidate,.91) and candidate.hausdorff_distance(g)<=max(.50,2.4*pixel_size):
        return candidate
    # Retain separate runs for recesses and extensions in L/U-shaped houses.
    runs = []
    for a, b in zip(q[:-1], q[1:]):
        d = b-a
        length = np.linalg.norm(d)
        axis = int(np.argmax(np.abs(d)))
        if length < max(.30, 2*pixel_size) or abs(d[1-axis]) > .45*abs(d[axis]):
            continue
        offset = (a[1-axis]+b[1-axis])/2
        if runs and runs[-1][0] == axis and abs(runs[-1][1]-offset) <= max(.20, 1.4*pixel_size):
            _, old, weight = runs[-1]
            runs[-1] = (axis, (old*weight+offset*length)/(weight+length), weight+length)
        else:
            runs.append((axis, offset, length))
    if len(runs)>1 and runs[0][0]==runs[-1][0] and abs(runs[0][1]-runs[-1][1])<=max(.20,1.4*pixel_size):
        a,b=runs[0],runs.pop()
        runs[0]=(a[0],(a[1]*a[2]+b[1]*b[2])/(a[2]+b[2]),a[2]+b[2])
    if len(runs)<4 or any(a[0]==b[0] for a,b in zip(runs,runs[1:]+runs[:1])):
        return general
    corners=[]
    for a,b in zip(runs,runs[1:]+runs[:1]):
        corners.append([a[1] if a[0]==1 else b[1], a[1] if a[0]==0 else b[1]])
    fitted=Polygon(np.asarray(corners) @ axes.T)
    return fitted if acceptable(fitted,.90) else general


def prepare(refresh_mask=False):
    OUT.mkdir(parents=True,exist_ok=True)
    original=rgb("historic.png"); photo=rgb("dop.png")
    with rasterio.open(SOURCE/"mask.tif") as d:old=d.read(1)
    with rasterio.open(SOURCE/"terrain.tif") as d:terrain=d.read(1)
    gemini_meta=None
    if GEMINI:
        from gemini_reconstruction import whole_mask
        ids,gemini_meta=whole_mask(SOURCE/"historic.png",OUT,N,log,refresh=refresh_mask)
    log("1/4 – LoD2 und OpenStreetMap beziehen")
    modern,urls,errors=lod2()
    osm,osm_url,osm_error=osm_data()
    ob,roads,changed,waters,bridges=osm_geoms(osm)
    # LoD2 is authoritative; OSM fills gaps rather than creates duplicate walls.
    tree=STRtree([b["poly"] for b in modern]) if modern else None
    for b in ob:
        if tree is None or not any(modern[int(i)]["poly"].intersection(b["poly"]).area/b["poly"].area>.35 for i in tree.query(b["poly"])):
            modern.append(b)
    if osm_error:log("OSM nicht erreichbar: Wege und weitere moderne Flächen können fehlen.")
    if not modern:raise RuntimeError("Keine heutigen Gebäude verfügbar; keine belastbare Differenzmaske möglich. Netzwerk/LoD2 prüfen.")
    log(f"2/4 – historische Konturen, {len(modern)} moderne Gebäude")
    from historical_land import photo_classes,difference,dilate,matching_bridges,photographed_water
    historic_bridge=np.zeros((N,N),bool)
    special=np.full((N,N),9,np.uint8)
    if GEMINI:
        historic_bridge=np.isin(ids,BRIDGES)
        special=ids.copy()
        from rasterio.features import shapes
        # The model's pixel mask is the sole source of historical building outlines.
        hist=[]
        native=np.asarray(Image.open(OUT/"gemini-native-ids.png"))
        from rasterio.transform import from_bounds
        native_grid=from_bounds(*p.BBOX,native.shape[1],native.shape[0])
        building_ids=np.where(np.isin(native,[0,CHURCH,ECONOMY,RUIN,TOWER]),native+1,0).astype(np.uint8)
        for gm,value in shapes(building_ids,mask=building_ids>0,transform=native_grid):
            min_area=4 if value in (ECONOMY+1,RUIN+1,TOWER+1) else 7
            for g in parts(make_valid(shape(gm))):
                if g.area>=min_area:
                    # Remove raster stair steps with a tolerance tied to pixel size.
                    # Preserve diagonal walls, real corners and irregular footprints.
                    # Simplify the vector boundary, not the semantic raster.
                    for part in parts(fit_building_outline(g, S*N/native.shape[1])):
                        if part.area>=min_area:hist.append((.7,part))
        semantic=np.take(np.array([6,1,2,3,4,2,5,5,7,6,6,2,5,5,6,6,6,7,2],np.uint8),ids)
        route=(ids==6)|historic_bridge
        forest=ids==4
        log(f"{len(hist)} Gebäudeumrisse aus Gemini-Maske; keine Qwen-Anfrage.")
    else:
        hist=building_candidates(original,old,modern,terrain,mask_of(waters)>0)
        from local_map_vlm import screen
        old_cache=OUT if extent_suffix(p.PLACE) else OUT.parent/("reconstruction-castle-v6" if p.VERSION.endswith("castle-v3") else "reconstruction-eraser-v6")
        hist,forest=screen(original,hist,modern,terrain,mask_of(waters)>0,old_cache if (old_cache/"qwen-grounding").exists() else OUT,log)
        from historical_land import ground_map
        semantic,route=ground_map(original,OUT,S,log)
    if not hist:raise RuntimeError("Keine historischen Gebäudeumrisse erkannt.")
    dx,dy,anchors=register(hist,modern)
    hist=[(score,translate(g,dx,dy).intersection(BOUNDS)) for score,g in hist]
    hist=[(s,g) for s,g in hist if g.area>=(4 if GEMINI else 7)]
    # Do not let subtractions produce independent wall-width "houses".
    # First validate complete modern matches, then retain only room-sized
    # historical remainders. Independent scan footprints remain untouched.
    split_hist=[];split_remainders=set();removed_fragments=[]
    mt=STRtree([b["poly"] for b in modern])
    protected_split=[translate(g,dx,dy) for g in polygons(np.isin(special,[CHURCH,RUIN,TOWER]),p.GRID,4)] if GEMINI else []
    protected_tree=STRtree(protected_split)
    for block_id,(score,g) in enumerate(hist):
        if any(g.intersection(protected_split[int(j)]).area/g.area>.40 for j in protected_tree.query(g)):
            split_hist.append((score,g));continue
        hits=[]
        for j in mt.query(g):
            m=modern[int(j)]["poly"]
            if m.area<=0:continue
            q=g.intersection(m)
            # One credible piece per today's building. Small detached remnants
            # are not eligible as independent matches.
            candidates=parts(q)
            if not candidates or q.area/m.area<.85:continue
            part=max(candidates,key=lambda v:v.area)
            if part.area>=7 and part.area/m.area>=.80 and part.area/q.area>=.88:
                hits.append((part.area/m.area,part.area,m,part))
        hits.sort(key=lambda item:(item[0],item[1]),reverse=True)
        accepted=[];occupied=Polygon()
        for _,_,m,part in hits:
            if not occupied.is_empty and part.intersection(occupied).area/part.area>.04:continue
            accepted.append((m,part));occupied=occupied.union(m)
        if len(accepted)<2 or g.intersection(occupied).area/g.area<.65:
            split_hist.append((score,g));continue
        # The full modern footprint is what is ultimately drawn for confirmed
        # matches; subtract it exactly once, not each noisy intersection.
        for m,part in accepted:split_hist.append((score,part))
        remaining=make_valid(g.difference(occupied))
        viable=substantial_remainder(remaining,min_width=max(1.8,2.4*S))
        for part in viable:
            split_remainders.add(len(split_hist));split_hist.append((score,part))
        discarded=make_valid(remaining.difference(unary_union(viable))) if viable else remaining
        for num,part in enumerate(parts(discarded)):
            if part.area>=2:
                removed_fragments.append(split_removed_record(part,f"block-{block_id}-rest-{num}","Künstlicher schmaler Rest nach Gebäudeblock-Abgleich"))
    hist=split_hist
    log(f"Gebäudeblöcke: {len(split_remainders)} tragfähige historische Restflächen, {len(removed_fragments)} schmale Restpolygone entfernt.")
    pairs,kept=match(hist,modern)
    # Apply same translation to all historical classes; nearest-neighbor preserves labels.
    old=cv2.warpAffine(old,np.float32([[1,0,dx/S],[0,1,-dy/S]]),(N,N),flags=cv2.INTER_NEAREST,borderValue=9)
    historic_img=cv2.warpAffine(original,np.float32([[1,0,dx/S],[0,1,-dy/S]]),(N,N),flags=cv2.INTER_LINEAR,borderMode=cv2.BORDER_REPLICATE)
    Image.fromarray(historic_img).save(OUT/"registered.png")
    show_split_removed(historic_img,removed_fragments)
    # Original classification and Qwen land-use polygons both follow the
    # same registration. Class precedence: building > route > land use.
    affine=np.float32([[1,0,dx/S],[0,1,-dy/S]])
    classical=np.take(np.array([6,1,2,3,4,2,5,5,7,6],np.uint8),old)
    semantic=cv2.warpAffine(semantic,affine,(N,N),flags=cv2.INTER_NEAREST,borderValue=6)
    route=cv2.warpAffine(route.astype(np.uint8),affine,(N,N),flags=cv2.INTER_NEAREST,borderValue=0)>0
    forest=cv2.warpAffine(forest.astype(np.uint8),affine,(N,N),flags=cv2.INTER_NEAREST,borderValue=0)>0
    historic_bridge=cv2.warpAffine(historic_bridge.astype(np.uint8),affine,(N,N),flags=cv2.INTER_NEAREST,borderValue=0)>0
    special=cv2.warpAffine(special,affine,(N,N),flags=cv2.INTER_NEAREST,borderValue=9)
    churches=polygons(special==CHURCH,p.GRID,7)
    cemeteries=polygons(special==CEMETERY,p.GRID,20)
    economy_polys=polygons(special==ECONOMY,p.GRID,4)
    economy_tree=STRtree(economy_polys)
    economy_types={i for i,(_,g) in enumerate(hist) if any(g.intersection(economy_polys[int(j)]).area/g.area>=.50 for j in economy_tree.query(g))}
    ruin_polys=polygons(special==RUIN,p.GRID,4)
    tower_polys=polygons(special==TOWER,p.GRID,4)
    explicit_castle={i for i,(_,g) in enumerate(hist) if any(g.intersection(q).area>=g.area*.43 for q in ruin_polys+tower_polys)}
    # Dark ink alone is not proof of a church (monochrome surveys also
    # contain black secular buildings). Require independent spatial evidence.
    known_churches=[b["poly"] for b in ob if b["tags"].get("building") in ("church","chapel","cathedral") or b["tags"].get("amenity")=="place_of_worship"]
    for v in osm:
        tags=v.get("tags",{})
        if tags.get("amenity")!="place_of_worship" and tags.get("building") not in ("church","chapel","cathedral"):continue
        pts=[p.XY.transform(q["lon"],q["lat"]) for q in v.get("geometry",[]) if q]
        if len(pts)>=4 and pts[0]==pts[-1]:known_churches.append(make_valid(Polygon(pts)))
    church_index=STRtree(known_churches)
    church_types={};church_evidence={}
    proposed_churches={i:kind for i,(_,g) in enumerate(hist) if (kind:=church_kind(g,churches,cemeteries))}
    # Sparse explicit semantic church markings may identify a simple chapel
    # by its cross or label, even when modern geometry is unavailable.
    sparse_church_mask=len(proposed_churches)<=max(2,round(len(hist)*.035))
    for i,(_,g) in enumerate(hist):
        if i in explicit_castle:continue
        proposed=proposed_churches.get(i)
        modern_match=any(g.intersection(known_churches[int(j)]).area>=.45*g.area and g.intersection(known_churches[int(j)]).area>=.35*known_churches[int(j)].area for j in church_index.query(g))
        if modern_match:
            church_types[i]=proposed or "church";church_evidence[i]="modern-footprint"
            economy_types.discard(i)
        elif proposed and i not in economy_types:
            near_cemetery=any(g.distance(q)<=3 for q in cemeteries)
            # A distinctive cross-shaped or multi-wing footprint can support
            # an otherwise undocumented historic church, but not a rectangle.
            rect=g.minimum_rotated_rectangle
            distinctive=g.area>=90 and rect.area>0 and g.area/rect.area<.76 and len(g.simplify(1,preserve_topology=True).exterior.coords)>=7 if g.geom_type=="Polygon" else False
            if near_cemetery or distinctive:
                church_types[i]="cemetery_chapel" if near_cemetery else "church"
                church_evidence[i]="cemetery" if near_cemetery else "distinctive-footprint"
            elif sparse_church_mask:
                church_types[i]=proposed;church_evidence[i]="semantic-symbol-unverified"

    for b in modern:
        g=b['poly']
        b['church_overlap']=any(g.intersection(known_churches[int(j)]).area>=.55*g.area for j in church_index.query(g))
    # Allow a modestly changed footprint only with independent modern church evidence.
    if known_churches:
        known=unary_union(known_churches)
        for i in church_types:
            if i in pairs:continue
            g=hist[i][1];hits=[]
            for j,b in enumerate(modern):
                if j in kept or not b["poly"].intersects(g):continue
                q=b["poly"];ov=g.intersection(q).area
                if ov/g.area>=.75 and ov/q.area>=.75 and ov/g.union(q).area>=.65 and q.intersection(known).area/q.area>=.45:hits.append((ov/g.union(q).area,j))
            hits.sort(reverse=True)
            if hits and (len(hits)==1 or hits[0][0]-hits[1][0]>.12):pairs[i]=hits[0][1];kept.add(hits[0][1])
    labels=np.full_like(classical,6) if GEMINI else classical.copy()
    labels[forest&(labels!=1)&(labels!=5)]=4
    labels[semantic!=6]=semantic[semantic!=6]
    # Broad old road blobs are not assumed to be accurate. Keep unconfirmed
    # classical roads only where they actually meet a present linear route.
    current_path=mask_of(roads)>0
    uncertain_path=(labels==5)&~route
    labels[uncertain_path&~dilate(current_path,1.5,S)]=6
    # Recover paths drawn in the historic map, not simply modern alignments.
    labels[route&(labels!=1)]=5
    labels[mask_of([g for _,g in hist])>0]=0
    # Explicit historical water wins over inferred building footprints.
    if GEMINI:labels[(semantic==1)&~historic_bridge]=1
    display=PALETTE[labels].copy()
    for code,color in SPECIAL_COLORS.items():display[special==code]=color
    Image.fromarray(display).save(OUT/"mask.png")
    modern_road=mask_of(roads)>0
    modern_unmatched=mask_of([b["poly"].buffer(2.2) for j,b in enumerate(modern) if j not in kept])>0
    changed_surface=mask_of(changed)>0
    # General castle context: explicitly mapped castle sites or historical
    # masonry from the scan. Other modern walls, cliffs and property fences
    # are not evidence of a castle. Broad castle grounds are never buildings.
    castle_sites=[];heritage=[];walls=[];known_ruins=[]
    def item_geometries(item):
        if item.get("type")=="node" and "lon" in item and "lat" in item:
            return [Point(*p.XY.transform(item["lon"],item["lat"]))]
        geometries=[item.get("geometry",[])] if item.get("type")!="relation" else [m.get("geometry",[]) for m in item.get("members",[]) if m.get("role")!="inner"]
        result=[]
        for geom in geometries:
            pts=[p.XY.transform(k["lon"],k["lat"]) for k in geom if k and "lon" in k and "lat" in k]
            if len(pts)<2:continue
            result.append(make_valid(Polygon(pts)) if len(pts)>=4 and pts[0]==pts[-1] else LineString(pts))
        return result
    for item in osm:
        tags=item.get("tags",{})
        name=str(tags.get("name","")).casefold()
        is_castle=tags.get("historic")=="castle" or (tags.get("historic")=="ruins" and (tags.get("ruins")=="castle" or "burg" in name or "schloss" in name))
        if not is_castle:continue
        for g in item_geometries(item):
            site=g.buffer(50 if g.geom_type=="Point" else 7).intersection(BOUNDS)
            if not site.is_empty:castle_sites.append(site)
            if g.geom_type in ("Polygon","MultiPolygon") and (tags.get("historic")=="ruins" or tags.get("ruins")=="yes" or tags.get("castle_type")=="ruins"):known_ruins.append(g.intersection(BOUNDS))
    # Map-derived castle traces establish local context even without OSM.
    context=unary_union(castle_sites+[q.buffer(18) for q in ruin_polys+tower_polys])
    for item in osm:
        tags=item.get("tags",{})
        if not(tags.get("historic")=="citywalls" or tags.get("barrier")=="wall"):continue
        for g in item_geometries(item):
            line=g.boundary if g.geom_type=="Polygon" else g
            # Only documented defensive masonry within a castle site, or a
            # wall corroborated by the historical segmentation.
            if line.is_empty or context.is_empty or line.intersection(context).length<line.length*.75:continue
            if tags.get("historic")!="citywalls" and not any(line.distance(q)<=2 for q in ruin_polys+tower_polys) and not any(line.intersection(q).length>=line.length*.8 for q in known_ruins):continue
            walls.extend(parts(line.buffer(.8,cap_style=2,join_style=2).intersection(BOUNDS)))
    def overlap(g,regions):return any(g.intersection(q).area>=g.area*.43 for q in regions)
    castle_types={}
    for i,(_,g) in enumerate(hist):
        if i in church_types or i in economy_types:continue
        if overlap(g,tower_polys) or (not context.is_empty and context.covers(g.representative_point()) and round_footprint(g)):
            castle_types[i]="castle_tower"
        elif overlap(g,ruin_polys):castle_types[i]="castle_ruin"
        elif any(g.intersection(q).area/g.area>=.80 for q in known_ruins):
            # A ruin site may contain ordinary modern buildings; only map-backed
            # footprints, not broad grounds, can become masonry.
            castle_types[i]="castle_ruin"
    heritage=list(ruin_polys)+list(tower_polys)+walls
    heritage_union=unary_union(heritage) if heritage else Polygon()
    castle_zone=unary_union([q.buffer(2) for q in heritage]).intersection(BOUNDS) if heritage else Polygon()
    protected=mask_of([castle_zone])>0
    log(f"Historische Burgstruktur: {len(castle_types)} Gebäude/Türme, {len(walls)} belegte heutige Mauerabschnitte.")
    retained=mask_of([modern[j]["poly"] for j in kept])>0
    modern_water=mask_of(waters)>0
    modern_bridge=mask_of(bridges)>0
    modern_buildings=mask_of([b["poly"].buffer(1.0) for b in modern])>0
    preserved_bridges=matching_bridges(modern_bridge,historic_bridge,semantic,modern_water,S)
    preserved_bridges &= ~dilate(special==WOOD,1.3,S)
    modern_cemetery=mask_of([make_valid(Polygon([p.XY.transform(v["lon"],v["lat"]) for v in item["geometry"]])) for item in osm if (item.get("tags",{}).get("landuse")=="cemetery" or item.get("tags",{}).get("amenity")=="grave_yard") and len(item.get("geometry",[]))>=4 and item["geometry"][0]==item["geometry"][-1]])>0
    bridge_data,cemetery_data,under_bridge=decorations(special,p.GRID,A,preserved_bridges,modern_water,modern_cemetery,dilate(labels==0,1.2,S),S)
    retained &= ~(modern_bridge&~preserved_bridges&~historic_bridge)
    if heritage:protected|=mask_of([g.buffer(3) for g in heritage])>0
    lu=osm_landuse(osm)
    modern_cls,urban=photo_classes(photo,modern_buildings,modern_road,modern_water,lu["urban"],lu["meadow"],lu["field"],lu["forest"],S)
    target,change=difference(labels,semantic,classical,modern_cls,urban,modern_buildings,modern_road,modern_water,modern_unmatched,changed_surface,retained,protected,S,bridges=modern_bridge,historical_bridges=historic_bridge,trust_semantic_water=GEMINI,preserved_bridges=preserved_bridges)
    # Include edge pixels of real modern infrastructure, but never expand
    # into preserved roofs, castle, or matching natural water.
    fringe=dilate(change&(~modern_water),1.2,S)&(target!=6)&~modern_water
    change=(change|fringe)&~retained&~protected&~preserved_bridges
    visible_water=photographed_water(photo,modern_water,modern_buildings,modern_road,modern_bridge,S)
    # A mapped historic stream must be restored even if the modern channel
    # is buried, paved or no longer present in the DOP. Known old bridges win.
    if GEMINI:
        target[(semantic==1)&~historic_bridge&~preserved_bridges]=1
    # Repaint newly inundated land and every obsolete deck over historical water.
    restore_water=(target==1)&(~visible_water|modern_buildings|modern_road|(modern_bridge&~preserved_bridges))&~historic_bridge&~preserved_bridges
    change|=(modern_water&np.isin(target,[2,3,4,7]))&~protected
    change|=restore_water
    # An unpreserved bridge is a 3D deck, not a strip of road painted into water.
    target[under_bridge&~protected]=1
    change|=under_bridge&~protected
    # Modern grave positions are replaced visually by the historical scene; the photographic soil remains a source.
    change[(special==CEMETERY)&modern_cemetery&~modern_unmatched&~modern_road&~changed_surface]=False
    if restore_water.any():log(f"Historisches Wasser wiederherstellen: {int(restore_water.sum())} Pixel.")
    modern_cls[modern_water&~visible_water]=6
    modern_cls[modern_road]=5;modern_cls[modern_buildings]=0
    modern_cls[modern_bridge]=5
    Image.fromarray(np.uint8(change)*255).save(OUT/"difference.png")
    Image.fromarray(PALETTE[target]).save(OUT/"target.png")
    Image.fromarray(PALETTE[modern_cls]).save(OUT/"modern-land.png")
    Image.fromarray(np.uint8(modern_buildings)*255).save(OUT/"modern-buildings.png")
    Image.fromarray(np.uint8(modern_road)*255).save(OUT/"modern-roads.png")
    Image.fromarray(np.uint8(visible_water)*255).save(OUT/"modern-water.png")
    log(f"Flächendifferenz: {100*change.mean():.1f}% der Karte, einschließlich moderner Zwischenflächen und historischer Wege.")

    # Historical 3D buildings: exact current geometry only where a historic footprint independently matches it.
    today=[];reconstructed=[];features=[]
    for b in modern:
        try:today.append(record_modern(b,terrain))
        except ValueError:pass
    for i,(score,g) in enumerate(hist):
        for part in parts(g):
            ident=f"historic-{i}"
            if i not in castle_types and (i not in pairs or not modern[pairs[i]]["faces"]) and is_wall_strip(part):
                removed_fragments.append(split_removed_record(part,ident,"Lange schmale Mauer statt Gebäude"))
                continue
            if i in castle_types:
                record=model_castle(part,terrain,ident,castle_types[i]=="castle_tower")
            elif i in pairs:
                b=modern[pairs[i]]; record=record_modern(b,terrain)
                if i not in church_types:record.pop("special_kind",None);record.pop("church_evidence",None)
            else:
                kind=church_types.get(i)
                record=model_building(part,terrain,ident,{"height":4.5 if kind=="cemetery_chapel" else 7.0} if kind else {"height":4.0} if i in economy_types else None)
            if i in split_remainders and i not in pairs:record["split_remainder"]=True
            if i in economy_types and i not in church_types:record["building_use"]="economy"
            if i in church_types:record["special_kind"]=church_types[i];record["church_modern_match"]=i in pairs;record["church_evidence"]=church_evidence[i]
            if i in castle_types or i not in pairs or part==max(parts(g),key=lambda q:q.area):reconstructed.append(record)
            features.append(feature(part,{"class":"building","id":ident,"area_m2":round(part.area,2),"confidence_score":None if GEMINI else round(score,3),"matched":i in pairs and i not in castle_types,"modern_id":modern[pairs[i]]["id"] if i in pairs and i not in castle_types else None,"status":"candidate","special_kind":record.get("special_kind"),"building_use":record.get("building_use")}))
    # Keep only explicitly documented, unmixed modern castle geometry; preserve
    # surviving mapped walls as provisional roofless masonry, never a gabled house.
    # Surviving wall segments add evidence only outside already recognized
    # castle footprints, preserving the original scan as primary geometry.
    recognized=unary_union([hist[i][1] for i in castle_types]) if castle_types else Polygon()
    for i,g in enumerate(walls):
        for k,q in enumerate(parts(g.difference(recognized.buffer(.6)))):
            if q.area<2:continue
            ident=f"castle-wall-{i}-{k}"
            record=model_castle(q,terrain,ident)
            reconstructed.append(record)
            features.append(feature(q,{"class":"building","id":ident,"matched":False,"special_kind":"castle_ruin","status":"OSM surviving wall, height estimated"}))
    for idx in range(1,len(CLASSES)):
        for gm,v in rasterio.features.shapes(labels,mask=labels==idx,transform=p.GRID):
            g=make_valid(shape(gm))
            for q in parts(g):
                if q.area>=2:features.append(feature(q,{"class":CLASSES[idx],"area_m2":round(q.area,2)}))
    for code,kind in [(KITCHEN_GARDEN,"kitchen_garden"),(CEMETERY,"cemetery"),(WOOD,"wood_bridge"),(STONE,"stone_bridge"),(7,"bridge")]:
        for q in polygons(special==code,p.GRID,2):features.append(feature(q,{"class":kind,"area_m2":round(q.area,2),"status":"historical semantic candidate"}))
    write_json(OUT/"vectors.geojson",{"type":"FeatureCollection","features":features})
    heights=cv2.resize(terrain,(257,257),interpolation=cv2.INTER_AREA)
    center=max(parts(context),key=lambda q:q.area).representative_point() if not context.is_empty and parts(context) else None
    relief=bank_relief(target==1,labels==0,historic_bridge,S)
    (OUT/"scene-before-grid.json").unlink(missing_ok=True)
    well_data=[]
    if GEMINI:
        for g in polygons(native==WELL,native_grid,.3):
            if not .3<=g.area<=55:continue
            c=g.centroid
            well_data.append({"center":[round(c.x-p.X,3),round(p.Y-c.y,3)],"radius":round(float(np.clip(math.sqrt(g.area/math.pi),.35,4)),3),"source":"gemini-semantic"})
    kitchen_gardens=field_regions(special==KITCHEN_GARDEN,p.GRID,A,minimum=3,tolerance=.22,limit=1800)
    write_json(OUT/"scene.json",{"kitchen_gardens":kitchen_gardens,"wells":well_data,"building_cleanup":{"removed":removed_fragments},"bridges":bridge_data,"cemeteries":cemetery_data,"fields":field_regions((special==3)&(labels==3) if GEMINI else labels==3,p.GRID,A),"shore_relief":relief,"castle":[center.x-p.X,p.Y-center.y] if center is not None else None,"size":p.SIZE_M,"elevation":heights.round(2).tolist(),"minElevation":float(terrain.min()),"today":today,"historical":reconstructed})
    # Explicit provisional ground keeps original image available if AI fails; never presented as completed.
    Image.fromarray(photo).save(OUT/"ground.png")
    info={"phase":8,"private_only":True,"status":"geometry_ready","place":p.TITLE,"size_m":p.SIZE_M,"bbox":A,"crs":p.CRS,"classes":[{"label":name,"color":"#"+bytes(PALETTE[i]).hex(),"pixels":int(np.count_nonzero(labels==i))} for i,name in enumerate(CLASSES)],"buildings":len(hist),"matched":len(pairs),"modern":len(modern),"lod2_count":sum(b["source"]=="LoD2" for b in modern),"osm_count":len(osm),"castle_protected_pixels":int(protected.sum()),"castle_walls":len(walls),"modern_source_errors":errors+([osm_error] if osm_error else []),"shift_m":[dx,dy],"anchors":anchors,"changed_pixels":int(change.sum()),"total_pixels":N*N,"sources":{"lod2":urls,"osm":osm_url,"historical":"LGL-BW Historische Flurkarte Württemberg 1:2500" if p.REGION=="bw" else "BayernAtlas Uraufnahme, private test","dop":"LGL-BW DOP20, dl-de/by-2-0" if p.REGION=="bw" else "DOP20 CC BY 4.0","terrain":"LGL-BW DGM1, dl-de/by-2-0" if p.REGION=="bw" else "DGM1 CC BY 4.0"}}
    if GEMINI:
        names={KITCHEN_GARDEN:"Nutz-/Beetgarten",WELL:"Brunnen",RUIN:"Burgruine",TOWER:"Burgturm",ECONOMY:"Ökonomiegebäude",CHURCH:"Kirchliches Gebäude",CEMETERY:"Friedhof",WOOD:"Holzbrücke",STONE:"Steinbrücke",7:"Brücke (Material unbekannt)"}
        info["classes"].extend({"label":names[code],"color":"#"+bytes(color).hex(),"pixels":int((special==code).sum())} for code,color in SPECIAL_COLORS.items())
    info["special_features"]={"economy_buildings":len(economy_types-set(church_types)),"churches":len(church_types),"cemeteries":len(cemetery_data),"wells":len(well_data),"kitchen_gardens":len(kitchen_gardens),"bridges":len(bridge_data),"shore_relief":len(relief)}
    if p.REGION=="bw":info["region"]="bw";info["attribution"]=p.ATTR
    if GEMINI:info["segmentation"]=gemini_meta;info["model"]="Nano Banana 3 · 4K (gesamte Uraufnahme); PatchMatch lokal"
    write_json(OUT/"manifest.json",info)
    return info,photo,target,change


def surface_parcels(path):
    # Existing cadastral geometry only; never request another Gemini image.
    from historical_details import load_details
    try:return load_details(path).get("parcels",[])
    except (OSError,ValueError,TypeError,KeyError) as exc:
        log(f"Kataster für Ackerfarben noch nicht verfügbar: {exc}")
        return []

GROUND_VERSION="native-dop-patchmatch-v1"

def resize_grid(a, size):
    if a.shape[:2]==(size,size):return a
    if a.dtype==bool:return cv2.resize(a.astype(np.uint8),(size,size),interpolation=cv2.INTER_NEAREST)>0
    return cv2.resize(a,(size,size),interpolation=cv2.INTER_NEAREST)

def ground_photo(photo,size):
    if size==photo.shape[1]:return photo,"original-dop"
    try:
        log(f"DOP: Luftbild direkt mit {size} × {size} Pixeln laden.")
        return p.dop_hd(size),"wms-dop"
    except (OSError,ValueError,RuntimeError) as exc:
        log(f"HD-DOP nicht verfügbar ({exc}); vorhandenes Luftbild vor PatchMatch interpolieren.")
        return cv2.resize(photo,(size,size),interpolation=cv2.INTER_CUBIC),"interpolated-dop"

def refresh_field_water(path=OUT,source=SOURCE/"dop.png",details=None):
    """Update only fields and reconstructed water in an already completed place."""
    from patchmatch_ground import field_surfaces,water_fallback,erase,FIELD_WATER_VERSION
    import shutil
    path=Path(path);manifest=path/"manifest.json"
    required=("ground.png","target.png","difference.png","modern-water.png","modern-buildings.png","modern-roads.png")
    if not manifest.exists() or not all((path/n).is_file() for n in required) or not Path(source).is_file():
        raise ValueError("Vollständige Rekonstruktion und originales DOP-Bild erforderlich.")
    info=json.loads(manifest.read_text())
    if info.get("status")!="complete":raise ValueError("Zuerst die Bodenberechnung abschließen.")
    ground=np.asarray(Image.open(path/"ground.png").convert("RGB"))
    if info.get("ground_hd_version")=="2x-detail-v1" and (path/"ground-before-hd.png").exists():
        ground=np.asarray(Image.open(path/"ground-before-hd.png").convert("RGB"))
    original=np.asarray(Image.open(source).convert("RGB"))
    target=np.asarray(Image.open(path/"target.png").convert("RGB"))
    size=ground.shape[1]
    if ground.shape[:2]!=(size,size):raise ValueError("Boden muss quadratisch sein.")
    if original.shape!=ground.shape:
        if path==OUT and info.get("ground_photo_source")!="interpolated-dop":original,_=ground_photo(original,size)
        else:original=cv2.resize(original,(size,size),interpolation=cv2.INTER_CUBIC)
    target=resize_grid(target,size)
    def read(name):
        mask=np.asarray(Image.open(path/name).convert("L"))>0
        return resize_grid(mask,size)
    labels=np.full(target.shape[:2],6,np.uint8)
    for i,c in enumerate(PALETTE):labels[np.all(target==c,axis=2)]=i
    change=read("difference.png");water=read("modern-water.png")
    metre=float(info["size_m"])/ground.shape[1]
    fields=labels==3
    base_path=path/"ground-untinted-v4.png"
    base=None
    if base_path.exists():
        candidate=np.asarray(Image.open(base_path).convert("RGB"))
        if candidate.shape==ground.shape:base=candidate
    if base is None:
        modern_cls=None
        if (path/"modern-land.png").exists():
            modern_rgb=resize_grid(np.asarray(Image.open(path/"modern-land.png").convert("RGB")),size)
            modern_cls=np.full(labels.shape,6,np.uint8)
            for i,c in enumerate(PALETTE):modern_cls[np.all(modern_rgb==c,axis=2)]=i
        def save_base(image):
            Image.fromarray(image).save(base_path)
        erase(original,labels,change&fields,read("modern-buildings.png"),read("modern-roads.png"),water,metre,log,lambda *args:None,modern_cls,cache_root=p.CACHE,base_callback=save_base,patch_scale=max(1,size//N))
        base=np.asarray(Image.open(base_path).convert("RGB"))
    # Existing meadows and arable land are valid photographic ground donors.
    base=base.copy()
    if (path/"modern-land.png").exists():
        modern_rgb=resize_grid(np.asarray(Image.open(path/"modern-land.png").convert("RGB")),size)
        compatible=fields&(np.all(modern_rgb==PALETTE[2],axis=2)|np.all(modern_rgb==PALETTE[3],axis=2))
        compatible &= ~(read("modern-buildings.png")|read("modern-roads.png")|water)
        base[compatible]=original[compatible]
    result=ground.copy()
    tinted=field_surfaces(base,labels,metre,log,details if details is not None else surface_parcels(path))
    result[fields]=tinted[fields]
    wet=change&(labels==1)
    if wet.any():
        from context_eraser import near
        excluded=change|near(read("modern-buildings.png")|read("modern-roads.png"),max(1,round(1.0/metre)))
        filled=water_fallback(original,wet,p.CACHE,log,water,excluded)
        result[wet]=filled[wet]
    backup=path/"ground-before-field-water.png"
    if not backup.exists():shutil.copy2(path/"ground.png",backup)
    tmp=path/"ground-field-water-tmp.png";Image.fromarray(result).save(tmp);tmp.replace(path/"ground.png")
    if info.get("ground_hd_version")=="2x-detail-v1":info.pop("ground_hd_version",None)
    info["field_water_version"]=FIELD_WATER_VERSION;info["preview_revision"]=str(time.time_ns());write_json(manifest,info)
    log("Ackerfarben und rekonstruiertes Wasser aktualisiert. Andere Bodenflächen, Geometrie und Kataster unverändert.")

def ai_ground(photo,labels,change,info,preview=True):
    from patchmatch_ground import erase
    # Keep terrain/registration grids unchanged. Only the photographic bake grows.
    factor=2
    size=labels.shape[1]*factor
    photo,source_kind=ground_photo(photo,size)
    labels=resize_grid(labels,size);change=resize_grid(change,size)
    def read(name):return resize_grid(np.asarray(Image.open(OUT/name).convert("L"))>0,size)
    def progress(done,total,image):
        if not preview:return
        tmp=OUT/"ground-preview-tmp.png";Image.fromarray(cv2.resize(image,(N,N),interpolation=cv2.INTER_AREA)).save(tmp,compress_level=1);tmp.replace(OUT/"ground.png")
        info["progress"]=[done,total];info["preview_revision"]=str(time.time_ns());write_json(OUT/"manifest.json",info)
    modern_rgb=resize_grid(np.asarray(Image.open(OUT/"modern-land.png").convert("RGB")),size)
    modern_cls=np.full(labels.shape,6,np.uint8)
    for i,c in enumerate(PALETTE):modern_cls[np.all(modern_rgb==c,axis=2)]=i
    historical_rgb=resize_grid(np.asarray(Image.open(OUT/"mask.png").convert("RGB")),size)
    historical_buildings=np.all(historical_rgb==PALETTE[0],axis=2)|np.all(historical_rgb==SPECIAL_COLORS[CHURCH],axis=2)
    del modern_rgb,historical_rgb
    result=erase(photo,labels,change,read("modern-buildings.png"),read("modern-roads.png"),read("modern-water.png"),S/factor,log,progress,modern_cls,cache_root=p.CACHE,historic_buildings=historical_buildings,parcels=surface_parcels(OUT),base_callback=lambda image:Image.fromarray(image).save(OUT/"ground-untinted-v4.png"),patch_scale=factor)
    info["ground_hd_version"]=GROUND_VERSION;info["ground_photo_source"]=source_kind;info["ground_resolution"]=size
    return result

def vendor():
    for name,url in [("three.module.js","https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.js"),("OrbitControls.js","https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/controls/OrbitControls.js")]:
        p.fetch(url,"vendor/"+name)

def upscale_ground():
    import base64, urllib.request
    env={}
    for file in (Path(__file__).resolve().parent.parent/".env",Path(__file__).resolve().parent/".env"):
        if file.exists():
            for line in file.read_text().splitlines():
                line=line.strip().removeprefix("export ")
                if "=" in line and not line.startswith("#"):
                    k,v=line.split("=",1)
                    env[k.strip()]=v.strip().strip(chr(39)+chr(34))
    token=os.getenv("REPLICATE_API_TOKEN") or env.get("REPLICATE_API_TOKEN")
    model=os.getenv("REPLICATE_UPSCALE_MODEL") or env.get("REPLICATE_UPSCALE_MODEL") or "prunaai/p-image-upscale"
    if not token or not model:raise SystemExit("REPLICATE_API_TOKEN und REPLICATE_UPSCALE_MODEL in .env hinterlegen.")
    ground=OUT/"ground.png";manifest=OUT/"manifest.json"
    if not ground.exists() or not manifest.exists():raise SystemExit("Zuerst den Boden rekonstruieren.")
    info=json.loads(manifest.read_text())
    if info.get("status")!="complete":raise SystemExit("Bodenberechnung zuerst abschließen.")
    digest=hashlib.sha256(ground.read_bytes()).hexdigest()
    if info.get("replicate_output_sha")==digest:log("Boden bereits hochskaliert.");return
    inp={"upscale_mode":"factor","factor":2,"output_format":"png","enhance_details":True,"enhance_realism":False} if model.split(":")[0]=="prunaai/p-image-upscale" else {}
    inp.update(json.loads(os.getenv("REPLICATE_UPSCALE_INPUT") or env.get("REPLICATE_UPSCALE_INPUT") or "{}"))
    image_key=os.getenv("REPLICATE_UPSCALE_IMAGE_KEY") or env.get("REPLICATE_UPSCALE_IMAGE_KEY") or "image"
    inp[image_key]="data:image/png;base64,"+base64.b64encode(ground.read_bytes()).decode()
    headers={"Authorization":"Bearer "+token,"Content-Type":"application/json","Prefer":"wait=60","User-Agent":"Facidra/1.0","Accept":"application/json"}
    if ":" in model:
        url="https://api.replicate.com/v1/predictions";payload={"version":model.split(":",1)[1],"input":inp}
    else:
        url="https://api.replicate.com/v1/models/"+model+"/predictions";payload={"input":inp}
    def call(url,payload=None):
        import urllib.error
        try:
            with urllib.request.urlopen(urllib.request.Request(url,data=json.dumps(payload).encode() if payload is not None else None,headers=headers),timeout=90) as response:return json.load(response)
        except urllib.error.HTTPError as exc:
            body=exc.read(8192).decode("utf-8",errors="replace").replace(token,"[REDACTED]")
            raise SystemExit(f"Replicate HTTP {exc.code}: {body}") from None
    log("Sende vollständigen bearbeiteten Boden an Replicate …")
    result=call(url,payload)
    deadline=time.monotonic()+300
    while result.get("status") in ("starting","processing") and time.monotonic()<deadline:
        time.sleep(2);result=call(result["urls"]["get"])
    if result.get("status")!="succeeded":raise RuntimeError("Replicate: "+str(result.get("error") or result.get("status")))
    output=result.get("output")
    if isinstance(output,list):output=output[0] if output else None
    if not isinstance(output,str) or not output.startswith("https://"):raise RuntimeError("Replicate lieferte keine Bild-URL.")
    with urllib.request.urlopen(output,timeout=120) as response:raw=response.read()
    with Image.open(io.BytesIO(raw)) as im:
        original=Image.open(ground)
        if abs(im.width/im.height-original.width/original.height)>.005 or im.width<=original.width:raise RuntimeError("Upscale hat unerwartete Abmessungen.")
        tmp=OUT/"ground-upscale-tmp.png";im.convert("RGB").save(tmp)
    shutil.copy2(ground,OUT/"ground-before-replicate.png")
    tmp.replace(ground);info["replicate_output_sha"]=hashlib.sha256(ground.read_bytes()).hexdigest();info["preview_revision"]=str(time.time_ns());write_json(manifest,info)
    log("Replicate-Upscale abgeschlossen; Original gesichert.")

def refresh_semantic_ground():
    from patchmatch_ground import semantic_surfaces,SEMANTIC_SURFACE_VERSION
    manifest=OUT/"manifest.json"
    info=json.loads(manifest.read_text())
    if info.get("status")!="complete":raise ValueError("Zuerst die Bodenberechnung abschließen.")
    original=rgb("dop.png")
    target=np.asarray(Image.open(OUT/"target.png").convert("RGB"))
    labels=np.full(target.shape[:2],6,np.uint8)
    for i,col in enumerate(PALETTE):labels[np.all(target==col,axis=2)]=i
    def read(name):return np.asarray(Image.open(OUT/name).convert("L"))>0
    modern=np.asarray(Image.open(OUT/"modern-land.png").convert("RGB"))
    modern_cls=np.full(labels.shape,6,np.uint8)
    for i,col in enumerate(PALETTE):modern_cls[np.all(modern==col,axis=2)]=i
    ground=OUT/"ground.png";backup=OUT/"ground-before-semantic-splat.png"
    with Image.open(ground) as current:
        current_size=current.size
    if backup.exists():
        with Image.open(backup) as old:stale=old.size!=current_size
        if stale:backup.unlink()
    if not backup.exists():shutil.copy2(ground,backup)
    photo=np.asarray(Image.open(backup).convert("RGB"))
    size=photo.shape[1]
    if photo.shape!=original.shape:
        original,_=ground_photo(original,size)
        labels=resize_grid(labels,size);modern_cls=resize_grid(modern_cls,size)
    def read(name):return resize_grid(np.asarray(Image.open(OUT/name).convert("L"))>0,size)
    result=semantic_surfaces(photo,original,labels,read("difference.png"),float(info["size_m"])/labels.shape[1],log,modern_cls,read("modern-buildings.png")|read("modern-roads.png")|read("modern-water.png"))
    tmp=OUT/"ground-semantic-tmp.png";Image.fromarray(result).save(tmp);tmp.replace(ground)
    info["semantic_surface_version"]=SEMANTIC_SURFACE_VERSION;info.pop("replicate_output_sha",None);info["preview_revision"]=str(time.time_ns());write_json(manifest,info)

def high_definition_ground():
    """Upgrade an existing texture without regenerating geometry or calling Gemini."""
    manifest=OUT/"manifest.json";info=json.loads(manifest.read_text())
    if info.get("status")!="complete":raise ValueError("Zuerst die Bodenberechnung abschließen.")
    ground=OUT/"ground.png"
    target=np.asarray(Image.open(OUT/"target.png").convert("RGB"))
    h,w=target.shape[:2]
    with Image.open(ground) as current:
        if current.size==(w*2,h*2) and info.get("ground_hd_version")==GROUND_VERSION:
            log("HD-PatchMatch bereits vorhanden.");return
    labels=np.full((h,w),6,np.uint8)
    for i,col in enumerate(PALETTE):labels[np.all(target==col,axis=2)]=i
    change=np.asarray(Image.open(OUT/"difference.png").convert("L"))>0
    result=ai_ground(rgb("dop.png"),labels,change,info,preview=False)
    tmp=OUT/"ground-hd-tmp.png";Image.fromarray(result).save(tmp);tmp.replace(ground)
    for name in ("ground-before-semantic-splat.png","ground-before-road-surface.png"):(OUT/name).unlink(missing_ok=True)
    info["preview_revision"]=str(time.time_ns());write_json(manifest,info)
    log("HD-PatchMatch-Boden gespeichert: %d × %d Pixel."%(w*2,h*2))

def main():
    args=argparse.ArgumentParser();args.add_argument("--rebuild",action="store_true");args.add_argument("--refresh-mask",action="store_true",help="Eine kostenpflichtige Nano-Banana-Bodenmaske neu erstellen");args.add_argument("--geometry-only",action="store_true");args.add_argument("--refresh-roads",action="store_true",help="Nur bereits rekonstruierte Wege und Höfe nachbearbeiten");args.add_argument("--refresh-surfaces",action="store_true",help="Nur Ackerfarben und rekonstruiertes Wasser lokal aktualisieren");args.add_argument("--restore-ground",action="store_true");args.add_argument("--upscale-ground",action="store_true");args.add_argument("--refresh-semantic-ground",action="store_true");args.add_argument("--hd-ground",action="store_true");args.add_argument("--export-ground-8k",action="store_true",help="Optionaler lokaler 2x-Export des HD-Bodens, ohne Upload");args=args.parse_args()
    if args.refresh_mask:
        if not GEMINI:raise SystemExit("--refresh-mask erfordert Gemini-Modus.")
        args.rebuild=True
    OUT.mkdir(parents=True,exist_ok=True)
    with (OUT/"run.lock").open("w") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if args.restore_ground:
            backup=OUT/"ground-before-replicate.png"
            if not backup.exists():raise SystemExit("Kein Boden vor Replicate gespeichert.")
            tmp=OUT/"ground-restore-tmp.png"
            shutil.copy2(backup,tmp);tmp.replace(OUT/"ground.png")
            manifest=OUT/"manifest.json"
            if manifest.exists():
                info=json.loads(manifest.read_text());info.pop("replicate_output_sha",None);info["preview_revision"]=str(time.time_ns());write_json(manifest,info)
            log("Originaler bearbeiteter Boden vor Replicate wiederhergestellt.");return
        if args.upscale_ground:
            upscale_ground();return
        if args.export_ground_8k:
            info=json.loads((OUT/"manifest.json").read_text())
            if info.get("ground_hd_version")!=GROUND_VERSION:raise SystemExit("Zuerst --hd-ground ausführen.")
            with Image.open(OUT/"ground.png") as im:
                final=im.convert("RGB").resize((im.width*2,im.height*2),Image.Resampling.LANCZOS)
            tmp=OUT/"ground-8k-tmp.png";final.save(tmp);tmp.replace(OUT/"ground-8k.png")
            log("Optionaler 2x-Export: ground-8k.png (kein Upload).");return
        if args.hd_ground:
            high_definition_ground();return
        if args.refresh_semantic_ground:
            refresh_semantic_ground();return
        if args.refresh_surfaces:
            refresh_field_water();return
        vendor()
        manifest=OUT/"manifest.json"
        if args.refresh_roads:
            from patchmatch_ground import road_surfaces,ROAD_SURFACE_VERSION
            if not manifest.exists() or not all((OUT/n).exists() for n in ("ground.png","target.png","mask.png","difference.png")):
                raise SystemExit("Zuerst eine vollständige Rekonstruktion erstellen.")
            info=json.loads(manifest.read_text())
            if info.get("status")!="complete":raise SystemExit("Erst die vollständige Bodenberechnung abschließen.")
            if info.get("road_surface_version")==ROAD_SURFACE_VERSION:
                log("Historische Wegoberflächen sind bereits aktuell.");return
            photo=np.asarray(Image.open(OUT/"ground.png").convert("RGB"))
            mask=np.asarray(Image.open(OUT/"target.png").convert("RGB"))
            labels=np.full(mask.shape[:2],6,np.uint8)
            for i,c in enumerate(PALETTE):labels[np.all(mask==c,axis=2)]=i
            historical=np.asarray(Image.open(OUT/"mask.png").convert("RGB"))
            hist_buildings=np.all(historical==PALETTE[0],axis=2)|np.all(historical==SPECIAL_COLORS[CHURCH],axis=2)|np.all(historical==SPECIAL_COLORS[ECONOMY],axis=2)|np.all(historical==SPECIAL_COLORS[RUIN],axis=2)|np.all(historical==SPECIAL_COLORS[TOWER],axis=2)
            change=np.asarray(Image.open(OUT/"difference.png").convert("L"))>0
            size=photo.shape[1];labels=resize_grid(labels,size);hist_buildings=resize_grid(hist_buildings,size);change=resize_grid(change,size)
            backup=OUT/"ground-before-road-surface.png"
            if not backup.exists():shutil.copy2(OUT/"ground.png",backup)
            result=road_surfaces(photo,labels,change,hist_buildings,p.SIZE_M/size,log)
            Image.fromarray(result).save(OUT/"ground-tmp.png");(OUT/"ground-tmp.png").replace(OUT/"ground.png")
            info["road_surface_version"]=ROAD_SURFACE_VERSION;info["preview_revision"]=str(time.time_ns());write_json(manifest,info)
            log("Wege und Höfe aktualisiert. Andere Pixel, Geometrie und Kataster unverändert.");return
        if args.rebuild:
            (OUT/"preliminary.png").unlink(missing_ok=True)
        info=None
        if manifest.exists() and not args.rebuild:
            info=json.loads(manifest.read_text())
            if GEMINI and (info.get("segmentation") or {}).get("requested_size")!="4K":
                info=None
            if info is not None and info.get("status")=="complete" and all((OUT/n).exists() for n in ("ground.png","scene.json","vectors.geojson")):
                log("Gespeicherte vollständige Rekonstruktion wird verwendet.");return
            if not all((OUT/n).exists() for n in ("scene.json","mask.png","difference.png","ground.png","vectors.geojson","modern-buildings.png","modern-roads.png","modern-water.png","target.png","modern-land.png")):info=None
        if info is None:
            for name in ("ground-before-hd.png","scene-before-grid.json","ground-untinted-v4.png"):(OUT/name).unlink(missing_ok=True)
            info,photo,labels,change=prepare(refresh_mask=args.refresh_mask)
        else:
            if args.geometry_only:return
            photo=rgb("dop.png")
            mask=np.asarray(Image.open(OUT/"target.png").convert("RGB"))
            labels=np.full((N,N),6,np.uint8)
            for i,c in enumerate(PALETTE):labels[np.all(mask==c,axis=2)]=i
            change=np.asarray(Image.open(OUT/"difference.png").convert("L"))>0
        if args.geometry_only:return
        info["status"]="geometry_ready";info.pop("error",None);write_json(manifest,info)
        try:
            result=ai_ground(photo,labels,change,info)
            Image.fromarray(result).save(OUT/"ground-tmp.png"); (OUT/"ground-tmp.png").replace(OUT/"ground.png")
            from patchmatch_ground import ROAD_SURFACE_VERSION,FIELD_WATER_VERSION
            info["road_surface_version"]=ROAD_SURFACE_VERSION;info["field_water_version"]=FIELD_WATER_VERSION
            from patchmatch_ground import SEMANTIC_SURFACE_VERSION
            info["semantic_surface_version"]=SEMANTIC_SURFACE_VERSION
            (OUT/"ground-before-semantic-splat.png").unlink(missing_ok=True)
            (OUT/"ground-before-road-surface.png").unlink(missing_ok=True)
            info["status"]="complete";info["model"]="Nano Banana 3 (4K, ganze Karte) + lokale PatchMatch-Bodenbearbeitung" if GEMINI else "Qwen3-VL 8B Q4 (local semantic grounding) + area-based historical land-use and PatchMatch-style completion v7"
            log("4/4 – Rekonstruktion gespeichert")
        except Exception as exc:
            info["status"]="ai_error";info["error"]=str(exc)
            log(f"Bodenbearbeitung fehlgeschlagen: {exc}. 3D-Geometrie und Debug-Ansichten bleiben verfügbar; Letzte verfügbare Vorschau bleibt erhalten.")
        write_json(manifest,info)
if __name__=="__main__":main()


