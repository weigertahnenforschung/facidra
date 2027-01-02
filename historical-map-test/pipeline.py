#!/usr/bin/env python3
"""Private historical-map experiment, stages 1–3. No generative models."""
import argparse, concurrent.futures, fcntl, io, json, math, os, tempfile, time, threading, socket, http.client
from urllib.error import HTTPError, URLError
from pathlib import Path
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen
import cv2
import numpy as np
from PIL import Image
import rasterio
from rasterio.transform import from_bounds
from rasterio.warp import reproject, Resampling, transform_bounds
from rasterio.features import shapes
from shapely.geometry import shape, mapping
from shapely.geometry.polygon import orient
from shapely import transform as transform_geom
from pyproj import Transformer

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / ".local"
PLACE = os.getenv("FACIDRA_PLACE","kallmuenz").lower()
# Fixed public village-center coordinates, not a residential address.
LON, LAT = 11.957, 49.160
CRS = "EPSG:25832"
SIZE_M, N, Z = 500, 1280, 18
DOP = "https://geoservices.bayern.de/od/wms/dop/v1/dop20"
HIST_META = "https://services.atlas.bayern.de/georesources/byId/historisch"
DGM = "https://download1.bayernwolke.de/a/dgm/dgm1"
WORLD = 20037508.342789244
VERSION = "phase1-3-v1"
if os.getenv("FACIDRA_EXTENT")=="castle":
    # Keep the entire old scene and add the northwestern Schlossberg.
    LON,LAT=11.955,49.1612
    SIZE_M,N=840,2048
    VERSION="phase1-3-castle-v3"
# Public village/city centres; one square map per place, independent caches.
from place_registry import places, source_version, extent_suffix, region
PLACES=places()
if PLACE not in PLACES:raise ValueError("Unbekannter Ort: "+PLACE)
TITLE=PLACES[PLACE][0]
REGION=region(PLACE)
if PLACE!="kallmuenz" or extent_suffix(PLACE):
    TITLE,LON,LAT,SIZE_M=PLACES[PLACE]
    N=2048
    VERSION=source_version(PLACE)
CLASSES = [
 ("building","Gebäude","#000000"), ("water","Wasser","#0000FF"),
 ("meadow","Wiese","#00FF00"), ("field","Acker","#FFFF00"),
 ("forest","Wald","#006400"), ("garden","Garten","#90EE90"),
 ("road","Weg","#8B4513"), ("bridge","Brücke","#FF8000"),
 ("courtyard","Hof/Platz","#808080"), ("unknown","Unbekannt","#FF00FF"),
]
UNKNOWN=9
PALETTE=np.array([[int(c[k:k+2],16) for k in (1,3,5)] for _,_,c in CLASSES],dtype=np.uint8)
ATTR="Datenquelle: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de"
if REGION=="bw":
    import bw_sources as bw
    ATTR=bw.attribution()
    DOP=bw.DOP
XY = Transformer.from_crs(4326, CRS, always_xy=True)
LL = Transformer.from_crs(CRS,4326,always_xy=True)
X,Y=XY.transform(LON,LAT)
BBOX=(X-SIZE_M/2,Y-SIZE_M/2,X+SIZE_M/2,Y+SIZE_M/2)
GRID=from_bounds(*BBOX,N,N)
OUT=CACHE/PLACE/VERSION

# Shared download gate: transient network problems automatically reduce
# concurrency from four requests to two or one; sustained success restores it.
_download_condition=threading.Condition()
_download_active=0
_download_limit=4
_download_successes=0

def _download_enter():
    global _download_active
    with _download_condition:
        _download_condition.wait_for(lambda: _download_active < _download_limit)
        _download_active+=1

def _download_leave(success, transient=False):
    global _download_active,_download_limit,_download_successes
    with _download_condition:
        _download_active-=1
        if transient:
            _download_limit=max(1,_download_limit//2)
            _download_successes=0
        elif success:
            _download_successes+=1
            if _download_successes>=8:
                _download_limit=min(4,_download_limit+1)
                _download_successes=0
        _download_condition.notify_all()
        return _download_limit

def fetch(url, key, *, alternatives=(), validate=None):
    """Persistent raw cache; retry only failed downloads, never cache bad responses."""
    p=CACHE/"raw"/key
    if p.exists():
        body=p.read_bytes()
        if body:
            try:
                if validate is not None: validate(body)
                return body
            except (ValueError, OSError):
                print(f"Ungültige Cache-Kachel wird erneut geladen: {key}",flush=True)
    p.parent.mkdir(parents=True,exist_ok=True)
    urls=list(dict.fromkeys([url,*alternatives]))
    for attempt in range(5):
        endpoint=urls[attempt%len(urls)]
        host=urlparse(endpoint).hostname or "(unbekannter Host)"
        failure=None;transient=False
        _download_enter()
        try:
            with urlopen(Request(endpoint,headers={"User-Agent":"Facidra historical-map private test/1.0"}),timeout=45) as r:
                body=r.read()
            if not body: raise ValueError("Leere Serverantwort")
            if validate is not None: validate(body)
        except (HTTPError, URLError, OSError, http.client.HTTPException, ValueError) as exc:
            failure=exc
            transient=not isinstance(exc,HTTPError) or exc.code in (408,425,429,500,502,503,504)
        finally:
            limit=_download_leave(failure is None,transient)
        if failure is None:
            tmp=None
            try:
                with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as t:
                    tmp=t.name;t.write(body)
                os.replace(tmp,p)
            finally:
                if tmp and os.path.exists(tmp):os.unlink(tmp)
            return body
        reason=getattr(failure,"reason",failure)
        label="DNS-Fehler" if isinstance(reason,socket.gaierror) else type(failure).__name__
        if not transient or attempt==4:
            raise RuntimeError(f"Karten-Download fehlgeschlagen: {host} · {key} · {label}: {reason} (Versuch {attempt+1}/5). Bereits geladene Kacheln bleiben im Cache.") from failure
        delay=2**(attempt+1)
        if isinstance(failure,HTTPError):
            retry_after=(failure.headers or {}).get("Retry-After","")
            if retry_after.isdigit():delay=max(delay,min(120,int(retry_after)))
        print(f"{label}: {host} · {key} · Versuch {attempt+1}/5; neuer Versuch in {delay}s, max. {limit} parallele Downloads.",flush=True)
        time.sleep(delay)

def image_bytes(raw):
    with Image.open(io.BytesIO(raw)) as im:
        im.load()
        return np.asarray(im.convert("RGB"))

def save_rgb(name,a):
    Image.fromarray(a).save(OUT/name)

def historical(zoom=Z, pixels=N, bbox=None,source_region=None):
    """Only for a locally authorized private analysis. No restricted outputs in Git."""
    bbox=BBOX if bbox is None else bbox
    if (source_region or REGION)=="bw":
        import bw_sources as bw
        return bw.map_image(fetch,bw.HISTORY,bbox,pixels,history=True)
    meta=json.loads(fetch(HIST_META,"historisch.json"))
    if meta.get("type")!="xyz" or meta.get("tileGridId"):
        raise RuntimeError("Historical tile grid changed; refuse to guess coordinates.")
    providers={f"intergeo{i}.bayernwolke.de" for i in range(31,41)}
    urls=[u for u in meta.get("urls",[]) if isinstance(u,str) and urlparse(u).scheme=="https" and urlparse(u).hostname in providers and all(v in u for v in ("{z}","{x}","{y}"))]
    if not urls:raise RuntimeError("Unexpected history provider")
    url=urls[0]
    bb=transform_bounds(CRS,"EPSG:3857",*bbox,densify_pts=21)
    tile=2*WORLD/(2**zoom); res=tile/256
    x0=math.floor((bb[0]+WORLD)/tile); x1=math.floor((bb[2]+WORLD)/tile)
    y0=math.floor((WORLD-bb[3])/tile); y1=math.floor((WORLD-bb[1])/tile)
    jobs=[(x,y) for y in range(y0,y1+1) for x in range(x0,x1+1)]
    mosaic=np.empty(((y1-y0+1)*256,(x1-x0+1)*256,3),np.uint8)
    def validate_tile(raw):
        with Image.open(io.BytesIO(raw)) as im:
            if im.size!=(256,256):raise ValueError("Unexpected historical tile shape")
            im.load()
    def get(job):
        x,y=job
        candidates=[u.format(z=zoom,x=x,y=y) for u in urls]
        a=image_bytes(fetch(candidates[0],f"hist/{zoom}/{x}/{y}.jpg",alternatives=candidates[1:],validate=validate_tile))
        return x,y,a
    print(f"Uraufnahme: {len(jobs)} Kacheln",flush=True)
    pool=concurrent.futures.ThreadPoolExecutor(max_workers=4)
    futures=[pool.submit(get,job) for job in jobs]
    try:
        for future in concurrent.futures.as_completed(futures):
            x,y,a=future.result()
            mosaic[(y-y0)*256:(y-y0+1)*256,(x-x0)*256:(x-x0+1)*256]=a
    finally:
        # A persistent outage should not queue hundreds of pointless retries.
        pool.shutdown(wait=True,cancel_futures=True)
    bounds=(-WORLD+x0*tile,WORLD-(y1+1)*tile,-WORLD+(x1+1)*tile,WORLD-y0*tile)
    src=from_bounds(*bounds,mosaic.shape[1],mosaic.shape[0])
    dst=np.zeros((pixels,pixels,3),np.uint8)
    for c in range(3):
        reproject(mosaic[:,:,c],dst[:,:,c],src_transform=src,src_crs="EPSG:3857",dst_transform=from_bounds(*bbox,pixels,pixels),dst_crs=CRS,resampling=Resampling.bilinear)
    return dst, {"layer":meta["id"],"description":"Uraufnahme (1808–1864)","tile_template":url,"zoom":zoom,"tile_count":len(jobs),"metadata_url":HIST_META,"license":"Private test only; not verified CC BY. Publication requires clearance."}

def dop():
    if REGION=="bw":
        a,meta=bw.map_image(fetch,bw.DOP,BBOX,N)
        return a,meta["url"]
    params={"SERVICE":"WMS","VERSION":"1.1.1","REQUEST":"GetMap","LAYERS":"by_dop20c","STYLES":"","FORMAT":"image/png","TRANSPARENT":"FALSE","SRS":CRS,"BBOX":",".join(f"{v:.6f}" for v in BBOX),"WIDTH":N,"HEIGHT":N}
    url=DOP+"?"+urlencode(params)
    a=image_bytes(fetch(url,f"dop/{PLACE}-{N}-{SIZE_M}{'-centre-v2' if PLACE=='burglengenfeld' else ''}{extent_suffix(PLACE)} .png".replace(" .png",".png")))
    if a.shape!=(N,N,3): raise RuntimeError("DOP20 size mismatch")
    return a, url


def dop_hd(pixels):
    """Native WMS samples, tiled at the existing request size; exact shared bbox."""
    pixels=int(pixels)
    if pixels==N:return dop()[0]
    if pixels<N or pixels>8192:raise ValueError("DOP-Auflösung außerhalb des unterstützten Bereichs")
    if REGION=="bw":return bw.map_image(fetch,bw.DOP,BBOX,pixels)[0]
    import hashlib
    key=hashlib.sha256(repr((BBOX,pixels,DOP)).encode()).hexdigest()[:20]
    path=OUT/f"dop-hd-{key}.png"
    if path.exists():
        a=image_bytes(path.read_bytes())
        if a.shape==(pixels,pixels,3):return a
    bounds=BBOX;west,south,east,north=bounds
    result=np.empty((pixels,pixels,3),np.uint8)
    jobs=[(x,y,min(x+N,pixels),min(y+N,pixels)) for y in range(0,pixels,N) for x in range(0,pixels,N)]
    def tile(job):
        x,y,x1,y1=job
        bbox=(west+(east-west)*x/pixels,north-(north-south)*y1/pixels,west+(east-west)*x1/pixels,north-(north-south)*y/pixels)
        params={"SERVICE":"WMS","VERSION":"1.1.1","REQUEST":"GetMap","LAYERS":"by_dop20c","STYLES":"","FORMAT":"image/png","TRANSPARENT":"FALSE","SRS":CRS,"BBOX":",".join(f"{v:.6f}" for v in bbox),"WIDTH":x1-x,"HEIGHT":y1-y}
        a=image_bytes(fetch(DOP+"?"+urlencode(params),f"dop/hd-{key}-{x}-{y}.png"))
        if a.shape!=(y1-y,x1-x,3):raise RuntimeError("HD-DOP-Kachel hat falsche Abmessungen")
        return job,a
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        for (x,y,x1,y1),a in pool.map(tile,jobs):result[y:y1,x:x1]=a
    OUT.mkdir(parents=True,exist_ok=True)
    tmp=path.with_suffix(".tmp");Image.fromarray(result).save(tmp,format="PNG");tmp.replace(path)
    return result

def elevation():
    lo_e,lo_n,hi_e,hi_n=BBOX
    dest=np.full((N,N),np.nan,np.float32)
    urls=[]
    if REGION=="bw":
        dest,urls=bw.elevation(fetch,BBOX,GRID,N)
    else:
        for e in range(math.floor(lo_e/1000),math.floor(hi_e/1000)+1):
            for n in range(math.floor(lo_n/1000),math.floor(hi_n/1000)+1):
                name=f"{e}_{n}.tif"; url=f"{DGM}/{name}"
                raw=fetch(url,f"dgm/{name}"); urls.append(url)
                with rasterio.MemoryFile(raw) as mem, mem.open() as ds:
                    a=np.full((N,N),np.nan,np.float32)
                    reproject(rasterio.band(ds,1),a,src_transform=ds.transform,src_crs=ds.crs,src_nodata=ds.nodata,dst_transform=GRID,dst_crs=CRS,dst_nodata=np.nan,resampling=Resampling.bilinear)
                    valid=np.isfinite(a); dest[valid]=a[valid]
    if not np.isfinite(dest).all(): raise RuntimeError("Terrain has gaps")
    with rasterio.open(OUT/"terrain.tif","w",driver="GTiff",height=N,width=N,count=1,dtype="float32",crs=CRS,transform=GRID,compress="deflate") as dst: dst.write(dest,1)
    g_y,g_x=np.gradient(dest,SIZE_M/N)
    slope=np.arctan(np.hypot(g_x,g_y)); aspect=np.arctan2(-g_x,g_y)
    shade=(np.cos(slope)*math.sin(math.pi/4)+np.sin(slope)*math.cos(math.pi/4)*np.cos(7*math.pi/4-aspect))
    shade=(np.clip(shade,0,1)*200+35).astype(np.uint8)
    save_rgb("terrain.png",np.repeat(shade[:,:,None],3,2))
    return {"minimum_m":float(dest.min()),"maximum_m":float(dest.max()),"urls":urls}

def segment(rgb):
    """Deterministic cartographic symbol/region segmentation (no generative editor).

    The old survey uses linework and hatching, not a standardized flat RGB palette.
    Estimate ink locally, recover enclosed regions, then use color, shape and
    boundary evidence. Reject ambiguous regions instead of treating paper as land.
    The input is processed in overlapping tiles for local statistics; connected
    components run once on the unified grid, so parcel boundaries do not split
    at processing tile edges. Thresholds are scale-dependent and unvalidated.
    """
    lab=cv2.cvtColor(rgb,cv2.COLOR_RGB2LAB)
    L,A,B=[c.astype(np.float32) for c in cv2.split(lab)]
    H,W=L.shape
    ink=np.zeros((H,W),np.uint8)
    # Overlap exceeds the support of the local filters.
    for y in range(0,H,512):
        for x in range(0,W,512):
            y1,x1=min(H,y+512),min(W,x+512)
            ya,xa=max(0,y-24),max(0,x-24);yb,xb=min(H,y1+24),min(W,x1+24)
            l=L[ya:yb,xa:xb]; a=A[ya:yb,xa:xb]
            bg=cv2.morphologyEx(l,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(17,17)))
            t=((bg-l>27)|(l<104)|((a>138)&(l<190))).astype(np.uint8)
            ink[y:y1,x:x1]=t[y-ya:y1-ya,x-xa:x1-xa]
    kernel=cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(5,5))
    boundary=cv2.morphologyEx(ink,cv2.MORPH_CLOSE,kernel)
    count,labels,stats,_=cv2.connectedComponentsWithStats(1-boundary,8)
    red=(A>137)&((A-128)>(B-128)*.32)&(L<210)
    cool=(A<125)&(B<150)&(L>120)
    green=(A<123)&(B>157)&(L>90)
    result=np.full((H,W),UNKNOWN,np.uint8)
    # Avoid expanding a small class into a large neighbor, only use enclosed
    # parcels and keep the original map's boundaries/corrections for later.
    predicted=[]
    for i in range(1,count):
        x,y,w,h,area=[int(v) for v in stats[i]]
        if area<35: continue
        xa,ya=max(0,x-5),max(0,y-5);xb,yb=min(W,x+w+5),min(H,y+h+5)
        sl=np.s_[ya:yb,xa:xb]
        interior=(labels[sl]==i).astype(np.uint8)
        contours,_=cv2.findContours(interior,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        if not contours: continue
        cnt=max(contours,key=cv2.contourArea)
        filled=cv2.drawContours(np.zeros_like(interior),[cnt],-1,1,-1).astype(bool)
        # Fill annotation/number holes but do not assume there are no islands.
        edges=cv2.dilate(interior,np.ones((7,7),np.uint8)).astype(bool)&~interior.astype(bool)
        ring=red[sl][edges].mean() if edges.any() else 0
        cool_edge=cool[sl][edges].mean() if edges.any() else 0
        cool_inside=cool[sl][interior.astype(bool)].mean()
        l,a,b=np.median(lab[sl][interior.astype(bool)],axis=0)
        rect=cv2.minAreaRect(cnt); rw,rh=rect[1]; rectangle=max(1,rw*rh)
        compact=filled.sum()/rectangle
        ink_ratio=ink[sl][filled].mean()
        thin=min(rw,rh); long=max(rw,rh)
        # Codes are the exact class table indices. No spatial anchors from present-day datasets.
        cls=UNKNOWN
        if area>1800 and cool_inside>.012 and cool_edge>.035 and l<208:
            cls=1
        elif 60<area<3800 and ring>.23 and compact>.68 and thin>7 and long/thin<5 and filled.sum()<5000:
            cls=0
        elif area>200 and green[sl][filled].mean()>.24:
            cls=5
        elif area>2000 and (long/max(1,thin)>4 or compact<.28) and ink_ratio<.16 and cool_inside<.012 and (ring>.12 or thin<32):
            cls=6
        elif area>2600 and ring<.17 and compact>.52 and ink_ratio<.11 and l>=202 and cool_inside<.01 and b>147:
            cls=3
        # The historic stipple is ambiguous between pasture, meadow and scrub.
        # Forest, meadow, courtyard and bridges are deliberately not inferred
        # from a single color or geometry alone in v1.
        if cls!=UNKNOWN:
            predicted.append((cls,sl,filled))
    for cls,sl,filled in predicted:
        if cls!=0: result[sl][filled]=cls
    # Second pass: remove isolated glyphs and stipple before finding parcel
    # regions. This recovers agricultural polygons on noisier map sheets.
    n_ink, ink_ids, ink_stats, _=cv2.connectedComponentsWithStats(ink,8)
    long_ink=(ink_stats[:,4]>=40)&(np.maximum(ink_stats[:,2],ink_stats[:,3])>=13)
    long_ink[0]=False
    lines=cv2.morphologyEx(long_ink[ink_ids].astype(np.uint8),cv2.MORPH_CLOSE,kernel)
    n_parcels, parcels, parcel_stats, _=cv2.connectedComponentsWithStats(1-lines,8)
    # Distinguish repeated small ink dots from a large handwritten annotation.
    dots=((ink_stats[:,4]>=2)&(ink_stats[:,4]<=38)&(np.maximum(ink_stats[:,2],ink_stats[:,3])<=11))
    dots[0]=False
    fine_stipple=dots[ink_ids]
    for i in range(1,n_parcels):
        x,y,w,h,area=[int(v) for v in parcel_stats[i]]
        if area<1800: continue
        sl=np.s_[max(0,y-3):min(H,y+h+3),max(0,x-3):min(W,x+w+3)]
        r=(parcels[sl]==i).astype(np.uint8)
        cs,_=cv2.findContours(r,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        if not cs: continue
        cnt=max(cs,key=cv2.contourArea)
        filled=cv2.drawContours(np.zeros_like(r),[cnt],-1,1,-1).astype(bool)
        if filled.sum()<1800: continue
        rect=cv2.minAreaRect(cnt);rw,rh=rect[1];compact=filled.sum()/max(1,rw*rh)
        edge=cv2.dilate(r,np.ones((7,7),np.uint8)).astype(bool)&~r.astype(bool)
        ring=red[sl][edge].mean() if edge.any() else 0
        l,a,b=np.median(lab[sl][r.astype(bool)],axis=0)
        known=result[sl][filled]
        water=(known==1).mean()
        if water>.08 or cool[sl][filled].mean()>.012: continue
        if compact>.54 and min(rw,rh)>25 and ring<.17 and a>=126 and l>=192 and b>=138:
            ink_fraction=ink[sl][filled].mean()
            stipple=fine_stipple[sl][filled].mean()
            cls=UNKNOWN
            if ink_fraction<.105: cls=3
            # Repeated compact dot glyphs are a *candidate* for meadow/open
            # grassland, not an exact distinction between pasture and marsh.
            elif .09<stipple<.25 and .12<ink_fraction<.33 and area>3800: cls=2
            if cls!=UNKNOWN:
                result[sl][filled & (result[sl]==UNKNOWN)]=cls
    # Green garden hatch survives dark-line segmentation. Grow only into a
    # coherent, sufficiently green patch; do not color isolated labels.
    green_seed=green.astype(np.uint8)
    density=cv2.boxFilter(green_seed.astype(np.float32),-1,(15,15),normalize=True)
    garden=(density>.30).astype(np.uint8)
    garden=cv2.morphologyEx(garden,cv2.MORPH_CLOSE,np.ones((7,7),np.uint8))
    _, gl, gs, _=cv2.connectedComponentsWithStats(garden,8)
    good=np.flatnonzero(gs[:,4]>=180); good=good[good!=0]
    result[np.isin(gl,good)]=5
    # Expand compact building interiors to their ink border by at most 2 pixels.
    # Restrict to unknown/building pixels; never overwrite recognized water.
    building=np.zeros_like(result)
    for cls,sl,filled in predicted:
        if cls==0: building[sl][filled]=1
    building=cv2.dilate(building,np.ones((3,3),np.uint8)).astype(bool)
    result[building & (result!=1) & (result!=5)]=0
    # Fill small unassigned gaps between neighboring non-building surfaces,
    # leaving broad unknowns intact. Never fill through historical building lines.
    for cls in (1,3,5,6):
        base=(result==cls).astype(np.uint8)
        closed=cv2.morphologyEx(base,cv2.MORPH_CLOSE,np.ones((5,5),np.uint8)).astype(bool)
        result[closed & (result==UNKNOWN)]=cls
    # Remove tiny classified islands (one connected component at a time).
    for cls in range(9):
        n,labc,st,_=cv2.connectedComponentsWithStats((result==cls).astype(np.uint8),8)
        tiny=np.flatnonzero(st[:,4]<32);tiny=tiny[tiny!=0]
        if len(tiny):result[np.isin(labc,tiny)]=UNKNOWN
    return result


def geojson(mask):
    """Vectorize the categorical raster (no modern geometry used). EPSG:4326 RFC 7946."""
    features=[]
    for g,v in shapes(mask,mask=None,transform=GRID,connectivity=4):
        cls=int(v); p=shape(g)
        if p.is_empty or not p.is_valid:
            p=p.buffer(0)
        if p.is_empty: continue
        for poly in ([p] if p.geom_type=="Polygon" else getattr(p,"geoms",[])):
            if poly.geom_type!="Polygon" or poly.area<=0: continue
            rect=poly.minimum_rotated_rectangle
            edges=np.diff(np.asarray(rect.exterior.coords),axis=0)
            lengths=np.linalg.norm(edges,axis=1); d=edges[int(lengths.argmax())]
            bearing=(math.degrees(math.atan2(d[0],d[1]))+180)%180
            center=poly.centroid; lon,lat=LL.transform(center.x,center.y)
            wgs=orient(transform_geom(poly,LL.transform,interleaved=False),sign=1.0)
            features.append({"type":"Feature","geometry":mapping(wgs),"properties":{"class":CLASSES[cls][0],"color":CLASSES[cls][2],"area_m2":round(poly.area,2),"length_m":round(float(lengths.max()),2),"width_m":round(float(lengths.min()),2),"bearing_deg":round(bearing,2),"centroid":[lon,lat],"status":"unreviewed","interpretation":("meadow/open grassland candidate; pasture or marsh possible" if cls==2 else "automatic candidate"),"source":"Historical cadastral map-derived local test" if REGION=="bw" else "Uraufnahme-derived local test"}})
    return {"type":"FeatureCollection","features":features}

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--private-test",action="store_true",help="Local analysis only; do not publish historical derivatives without clearance.")
    parser.add_argument("--rebuild",action="store_true",help="Explicitly regenerate cached results (raw downloads reused).")
    parser.add_argument("--source-only",action="store_true",help="Retrieve aligned inputs, but stop before classification.")
    args=parser.parse_args()
    if not args.private_test: parser.error("Pass --private-test for private historical analysis only.")
    OUT.mkdir(parents=True,exist_ok=True)
    manifest=OUT/"manifest.json"
    if manifest.exists() and all((OUT/n).exists() for n in ["historic.png","dop.png","terrain.png","terrain.tif","mask.png","vectors.geojson","mask.tif","mask.pgw"]) and not args.rebuild:
        print(f"Cached result: {OUT}"); return
    # A missing manifest marks an incomplete run, including failed rebuilds.
    manifest.unlink(missing_ok=True)
    print("Step 1: aligned source rasters",flush=True)
    historical_rgb,history=historical();save_rgb("historic.png",historical_rgb)
    dop_rgb,dop_url=dop();save_rgb("dop.png",dop_rgb)
    terrain=elevation()
    if args.source_only: print(OUT);return
    print("Step 2: categorical segmentation",flush=True)
    mask=segment(historical_rgb);assert mask.shape==(N,N) and mask.dtype==np.uint8 and mask.max()<len(CLASSES)
    save_rgb("mask.png",PALETTE[mask])
    # PNG is lossless; companion world file and manifest contain its exact grid.
    for stem in ("mask","historic","dop","terrain"):
        (OUT/f"{stem}.pgw").write_text("\n".join(str(v) for v in (GRID.a,GRID.d,GRID.b,GRID.e,GRID.c+GRID.a/2,GRID.f+GRID.e/2))+"\n")
    with rasterio.open(OUT/"mask.tif","w",driver="GTiff",height=N,width=N,count=1,dtype="uint8",crs=CRS,transform=GRID,compress="deflate") as dst:
        dst.write(mask,1)
        dst.write_colormap(1,{i:tuple(int(c) for c in PALETTE[i])+(255,) for i in range(len(CLASSES))})

    print("Step 3: georeferenced polygons",flush=True)
    vectors=geojson(mask)
    (OUT/"vectors.geojson").write_text(json.dumps(vectors,separators=(",",":")),encoding="utf-8")
    stats=np.bincount(mask.ravel(),minlength=len(CLASSES))
    info={"version":VERSION,"place":PLACE,"title":TITLE,"phase":3,"private_only":True,"crs":CRS,"bbox":BBOX,"width":N,"height":N,"pixel_m":SIZE_M/N,"attribution":ATTR,"region":REGION,"source":{"historical":history,"dop20":{"url":dop_url,"license":bw.LICENSE if REGION=="bw" else "CC BY 4.0"},"terrain":{"license":bw.LICENSE if REGION=="bw" else "CC BY 4.0",**terrain}},"corners":[LL.transform(x,y) for x,y in [(BBOX[0],BBOX[3]),(BBOX[2],BBOX[3]),(BBOX[2],BBOX[1]),(BBOX[0],BBOX[1])]],"classes":[{"id":i,"class":k,"label":label,"color":c,"pixels":int(count),"area_m2":float(count)*(SIZE_M/N)**2} for i,((k,label,c),count) in enumerate(zip(CLASSES,stats))],"feature_count":len(vectors["features"]),"status":"Unreviewed classification; no alignment correction or reconstruction yet."}
    tmp=manifest.with_suffix(".tmp"); tmp.write_text(json.dumps(info,indent=2,ensure_ascii=False),encoding="utf-8");os.replace(tmp,manifest)
    print(f"Complete: {OUT}")
if __name__=="__main__":
    CACHE.mkdir(parents=True,exist_ok=True)
    with (CACHE/"pipeline.lock").open("w") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        main()


