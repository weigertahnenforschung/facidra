"""Road-constrained historical terrain correction (local, no AI).
Cross-section interpolation inspired by transportation embankment mapping.
Raw DGM and raw scene never change; corrections are a reversible sidecar.
"""
import argparse,json,math,os
from pathlib import Path
import cv2
import numpy as np
from PIL import Image
import rasterio
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from pyproj import Transformer
from shapely.geometry import Polygon,LineString
from shapely import make_valid
from place_registry import BASE,places,source_version,reconstruction_dir

VERSION=1
FILENAME="terrain-correction.json"
WIDTHS={"motorway":22,"trunk":13,"primary":9,"secondary":8,"tertiary":7,"unclassified":5,"residential":5,"living_street":4,"service":3,"railway":5}

def read(p):return json.loads(p.read_text())
def write(p,obj):
    tmp=p.with_suffix(".tmp");tmp.write_text(json.dumps(obj,separators=(",",":")));tmp.replace(p)
def smooth(t):
    t=np.clip(t,0,1);return t*t*(3-2*t)
def geometry_mask(path,shape,colors=None):
    if not path.is_file():return np.zeros(shape,bool)
    with Image.open(path) as im:
        if colors is None:a=np.asarray(im.convert("L"))>127
        else:
            rgb=np.asarray(im.convert("RGB"));a=np.zeros(rgb.shape[:2],bool)
            for color in colors:a|=np.all(rgb==color,axis=2)
    return cv2.resize(a.astype(np.float32),(shape[1],shape[0]),interpolation=cv2.INTER_AREA)>.20
def osm_items(slug):
    folder=BASE/"raw"/"osm";prefix=f"{slug}-{source_version(slug)}-"
    for path in sorted(folder.glob(prefix+"*.json"),key=lambda p:p.stat().st_mtime,reverse=True):
        try:
            d=read(path)
            if isinstance(d.get("elements"),list) and not d.get("remark"):return d["elements"]
        except (OSError,ValueError):pass
    # Reuse the project's public OSM source acquisition if its cache is absent.
    from reconstruction import osm_data
    items,_,error=osm_data()
    if not items:raise RuntimeError("OSM-Straßendaten fehlen: "+str(error))
    return items

def compute(slug,out,source):
    meta=read(out/"manifest.json");scene=read(out/"scene.json")
    bbox=meta["bbox"];size=float(scene["size"]);n=max(2,round(size));shape=(n,n);s=size/n
    with rasterio.open(source/"terrain.tif") as ds:
        if not ds.crs or ds.crs!=rasterio.crs.CRS.from_string(meta["crs"]) or max(abs(a-b) for a,b in zip(ds.bounds,bbox))>.1:raise ValueError("DGM und Rekonstruktion haben unterschiedliche Kartenausschnitte.")
        height=ds.read(1,out_shape=shape,resampling=rasterio.enums.Resampling.bilinear).astype(np.float32)
    if not np.isfinite(height).all():raise ValueError("DGM enthält fehlende Höhen.")
    if not (out/"mask.png").is_file():raise ValueError("Historische Flächenmaske fehlt.")
    hist_road=geometry_mask(out/"mask.png",shape,[(139,69,19)])
    hist_bridge=geometry_mask(out/"mask.png",shape,[(255,128,0),(192,96,32),(112,128,224)])
    water=geometry_mask(out/"mask.png",shape,[(0,0,255)])|geometry_mask(out/"modern-water.png",shape)
    building=geometry_mask(out/"modern-buildings.png",shape)
    # Keep surviving historic masonry at its measured ground height.
    west,south,east,north=bbox;cx=(west+east)/2;cy=(south+north)/2
    grid=from_bounds(*bbox,n,n)
    polys=[]
    for b in scene["historical"]:
        if b.get("type")!="lod2" and not b.get("special_kind"):continue
        r=b.get("outline",[])
        if len(r)>=3:
            try:polys.append((make_valid(Polygon([(cx+x,cy-z) for x,z in r])).buffer(1.5),1))
            except (ValueError,TypeError):pass
    masonry=rasterize(polys,out_shape=shape,transform=grid,dtype="uint8")>0 if polys else np.zeros(shape,bool)
    protected=water|hist_bridge|masonry
    bad_reference=protected|building
    protected_dist=cv2.distanceTransform((~protected).astype(np.uint8),cv2.DIST_L2,5)*s
    road_dist=cv2.distanceTransform((~hist_road).astype(np.uint8),cv2.DIST_L2,5)*s
    bridge_dist=cv2.distanceTransform((~hist_bridge).astype(np.uint8),cv2.DIST_L2,5)*s
    proj=Transformer.from_crs(4326,meta["crs"],always_xy=True).transform
    candidates=[];bridges=[]
    for item in osm_items(slug):
        t=item.get("tags",{});kind=t.get("highway","railway" if t.get("railway") in ("rail","light_rail","narrow_gauge") else "")
        if kind.endswith("_link"):kind=kind[:-5]
        if kind not in WIDTHS or t.get("tunnel") not in (None,"no","false","0") or t.get("covered")=="yes":continue
        pts=[proj(v["lon"],v["lat"]) for v in item.get("geometry",[]) if v and "lon" in v and "lat" in v]
        if len(pts)<2:continue
        line=LineString(pts);width=WIDTHS[kind]
        try:width=float(np.clip(float(str(t.get("width",width)).split()[0]),2,32))
        except (ValueError,TypeError):pass
        isbridge=t.get("bridge") not in (None,"no","false","0","aqueduct")
        if isbridge:bridges.append(line)
        if line.length>=4:candidates.append((line,width,isbridge,t.get("embankment")=="yes",t.get("cutting")=="yes"))
    if not candidates:print("Keine geeigneten modernen Straßen oder Bahntrassen.",flush=True)
    # Bridge approaches can be new even if an old footpath follows the same direction.
    newbridge=[]
    for line in bridges:
        q=line.interpolate(.5,normalized=True);col,row=~grid*(q.x,q.y)
        if 0<=col<n and 0<=row<n and bridge_dist[int(row),int(col)]>8:newbridge.append((line.buffer(65),1))
    approach=rasterize(newbridge,out_shape=shape,transform=grid,dtype="uint8")>0 if newbridge else np.zeros(shape,bool)
    total=np.zeros(shape,np.float32);weight=np.zeros(shape,np.float32);sections=0
    def samples(x,y,ux,uy,offset):
        c=np.asarray((x+ux*offset-west)/s-.5,dtype=np.float32)[None,:]
        r=np.asarray((north-y-uy*offset)/s-.5,dtype=np.float32)[None,:]
        if (c<1).any() or (c>n-2).any() or (r<1).any() or (r>n-2).any():return None
        h=cv2.remap(height,c,r,cv2.INTER_LINEAR).ravel()
        return h,r.ravel().round().astype(int),c.ravel().round().astype(int)
    for line,width,isbridge,tag_dam,tag_cut in candidates:
        # DGM1 normally omits bridge decks; only dry approach earthworks are considered.
        if isbridge:continue
        steps=max(2,math.ceil(line.length/3.0));stations=np.linspace(0,line.length,steps+1)
        if len(stations)>5000:continue
        found=[]
        for t in stations:
            q=line.interpolate(t);x,y=q.x,q.y
            col,row=~grid*(x,y);i,j=int(row),int(col)
            if not (2<=row<n-2 and 2<=col<n-2) or protected[i,j]:found.append(None);continue
            if road_dist[i,j]<max(3,width*.45) and not approach[i,j]:found.append(None);continue
            a=line.interpolate(max(0,t-3));b=line.interpolate(min(line.length,t+3))
            dx,dy=b.x-a.x,b.y-a.y;norm=math.hypot(dx,dy)
            if norm<.1:found.append(None);continue
            ux,uy=-dy/norm,dx/norm
            center=samples(x,y,ux,uy,np.array([-width*.22,0,width*.22]))
            if center is None:found.append(None);continue
            center_h=float(np.median(center[0]));best=None
            for radius in sorted(set([max(width*.8+5,10),max(width+8,17),max(width+14,25),max(width+24,36),max(width+36,48)])):
                # Two undisturbed shoulders, with explicit support samples away from the corridor.
                outer=samples(x,y,ux,uy,np.array([-radius-6,-radius-3,-radius,radius,radius+3,radius+6]))
                if outer is None:continue
                h,rr,cc=outer
                if bad_reference[rr,cc].any():continue
                left,right=float(np.median(h[:3])),float(np.median(h[3:]))
                transverse=(right-left)/(2*(radius+3))
                if abs(transverse)>.38:continue
                if max(abs((h[2]-h[0])/6-transverse),abs((h[5]-h[3])/6-transverse))>.24:continue
                baseline=(left+right)/2;residual=center_h-baseline
                if tag_dam and residual<0 or tag_cut and residual>0:continue
                threshold=.8 if (tag_dam or tag_cut or approach[i,j]) else 1.35
                if abs(residual)<threshold or abs(residual)>12:continue
                inner=samples(x,y,ux,uy,np.array([-radius,-radius*.65,0,radius*.65,radius]))
                if inner is None:continue
                hh=inner[0];rr,cc=inner[1:]
                if water[rr,cc].any():continue
                r=hh-(baseline+transverse*np.array([-radius,-radius*.65,0,radius*.65,radius]))
                if max(abs(r[0]),abs(r[-1]))>max(.65,abs(residual)*.38):continue
                # Both flanks converge towards the same central mound/cut.
                if (r[2]-r[1])*residual<-.12 or (r[2]-r[3])*residual<-.12:continue
                best=(x,y,ux,uy,radius,baseline,transverse,residual);break
            found.append(best)
        for k,f in enumerate(found):
            if f is None:continue
            near=[a for a in found[max(0,k-2):k+3] if a is not None and a[-1]*f[-1]>0]
            if len(near)<3:continue
            x,y,ux,uy,radius,base,slope,residual=f
            c,r=~grid*(x,y);span=math.ceil((radius+5)/s)
            x0,x1=max(0,int(c)-span),min(n,int(c)+span+1);y0,y1=max(0,int(r)-span),min(n,int(r)+span+1)
            yy,xx=np.ogrid[y0:y1,x0:x1];dx=(xx+.5)*s+west-x;dy=north-(yy+.5)*s-y
            across=dx*ux+dy*uy;along=-dx*uy+dy*ux
            h=height[y0:y1,x0:x1];err=base+slope*across-h
            fade=smooth((radius-np.abs(across))/max(3,radius*.20))
            w=np.maximum(0,1-np.abs(along)/5)*fade*(np.abs(across)<radius)
            valid=(err*residual<0)&(np.abs(err)>.15)
            w*=valid
            total[y0:y1,x0:x1]+=np.clip(err,-12,12)*w
            weight[y0:y1,x0:x1]+=w;sections+=1
    delta=np.divide(total,np.maximum(weight,1e-6))*np.minimum(weight,1)
    # Smooth within evidence, never spread corrections onto unrelated terrain.
    support=(weight>.01).astype(np.float32)
    delta=cv2.GaussianBlur(delta,(0,0),max(.7,1.3/s))*support
    delta*=smooth(protected_dist/3)
    delta[:3]=delta[-3:]=0;delta[:,:3]=delta[:,-3:]=0
    delta[np.abs(delta)<.05]=0
    h0=np.asarray(scene["elevation"],dtype=np.float32);rows,cols=h0.shape
    d=cv2.resize(delta,(cols,rows),interpolation=cv2.INTER_AREA)
    d=np.round(d,3);d[np.abs(d)<.025]=0
    stats={"sections":sections,"area_m2":round(float(np.count_nonzero(delta)*s*s),1),"max_lowering_m":round(float(max(0,-delta.min())),2),"max_raising_m":round(float(max(0,delta.max())),2)}
    # DGM hillshade + red lowering / blue raising, shared physical scale (max 4 m).
    def shade(h):
        dy,dx=np.gradient(h,s);light=(.85+.45*dx-.45*dy)/np.sqrt(1+dx*dx+dy*dy)
        gray=np.uint8(np.clip(light*.65+.26,0,1)*255)
        return np.repeat(gray[:,:,None],3,axis=2)
    before=shade(height);after=shade(height+delta);effect=after.copy()
    alpha=np.clip(np.abs(delta)/4,0,1)*.75
    alpha=np.where(delta!=0,np.maximum(alpha,.24),0)
    color=np.where((delta<0)[:,:,None],np.array([220,62,38]),np.array([35,110,235]))
    effect=np.uint8(effect*(1-alpha[:,:,None])+color*alpha[:,:,None])
    for name,pic in [("terrain-original.png",before),("terrain-corrected.png",after),("terrain-difference.png",effect)]:
        tmp=out/(name+".tmp.png");Image.fromarray(pic).save(tmp);tmp.replace(out/name)
    write(out/FILENAME,{"version":VERSION,"bbox":bbox,"shape":[rows,cols],"stats":stats,"delta":[[int(i),float(d.ravel()[i])] for i in np.flatnonzero(d)]})
    print(f"Relief: {sections} bestätigte Querprofile, {stats['area_m2']} m² korrigiert, bis {stats['max_lowering_m']} m abgesenkt / {stats['max_raising_m']} m angehoben. Keine Gemini-Anfrage.",flush=True)

def shift_model(b,d):
    if abs(d)<.015:return b
    b={**b}
    for key in ("faces","unflaredRoofFaces"):
        if key in b:b[key]=[{**f,"rings":[[[x,round(y+d,3),z] for x,y,z in r] for r in f["rings"]]} for f in b[key]]
    if isinstance(b.get("ground"),(float,int)):b["ground"]=round(b["ground"]+d,3)
    return b

def apply(out,scene,meta=None,keep_original=False):
    """Apply once to a fresh raw scene. Historical buildings shift rigidly, not deform."""
    path=Path(out)/FILENAME
    if not path.is_file():return scene
    meta=meta or read(Path(out)/"manifest.json")
    c=read(path);e=np.asarray(scene["elevation"],np.float32)
    if c.get("version")!=VERSION or c.get("bbox")!=meta.get("bbox") or c.get("shape")!=list(e.shape):return scene
    delta=np.zeros(e.shape,np.float32)
    for i,v in c["delta"]:
        if 0<=i<delta.size:delta.flat[i]=v
    size=float(scene["size"]);rows,cols=e.shape
    def at(x,z):
        u=float(np.clip((x/size+.5)*cols-.5,0,cols-1));v=float(np.clip((z/size+.5)*rows-.5,0,rows-1))
        i,j=int(v),int(u);ii,jj=min(i+1,rows-1),min(j+1,cols-1);a,b=u-j,v-i
        return float((1-b)*((1-a)*delta[i,j]+a*delta[i,jj])+b*((1-a)*delta[ii,j]+a*delta[ii,jj]))
    buildings=[];shifts=[]
    for b in scene["historical"]:
        d=0.
        if b.get("type")!="lod2" and not b.get("special_kind"):
            r=b.get("outline",[])
            try:
                if len(r)>=3:
                    q=make_valid(Polygon(r)).representative_point();d=at(q.x,q.y)
            except (ValueError,TypeError):pass
        buildings.append(shift_model(b,d));shifts.append(round(d,3))
    result={**scene,"elevation":np.round(e+delta,2).tolist(),"historical":buildings,"terrain_correction":c["stats"]}
    if keep_original:result["original_elevation"]=scene["elevation"];result["terrain_building_shifts"]=shifts
    return result

def main():
    parser=argparse.ArgumentParser();parser.add_argument("--restore",action="store_true");args=parser.parse_args()
    slug=os.environ.get("FACIDRA_PLACE","kallmuenz")
    if slug not in places():raise SystemExit("Unbekannter Ort.")
    out=reconstruction_dir(slug,os.environ.get("FACIDRA_RECONSTRUCTION","gemini")=="gemini")
    if args.restore:
        for name in (FILENAME,"terrain-original.png","terrain-corrected.png","terrain-difference.png"):(out/name).unlink(missing_ok=True)
        (out/"auto-published.json").unlink(missing_ok=True)
        print("Originalrelief wiederhergestellt. Neu veröffentlichen, um die öffentliche Ansicht zu aktualisieren.",flush=True);return
    compute(slug,out,BASE/slug/source_version(slug))
if __name__=="__main__":main()
