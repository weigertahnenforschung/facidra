"""Whole-area, class-constrained photographic completion (no diffusion)."""
import cv2,numpy as np
import os,json
from pathlib import Path
from PIL import Image
from concurrent.futures import ThreadPoolExecutor, as_completed
from context_eraser import near,fill_patches

def water_reference(photo,water,excluded=None):
    """Select a robust colour from actual interior water, never copy donor patches."""
    safe=water.copy()
    if excluded is not None:safe&=~excluded
    dist=cv2.distanceTransform(safe.astype(np.uint8),cv2.DIST_L2,5)
    hsv=cv2.cvtColor(photo,cv2.COLOR_RGB2HSV);lab=cv2.cvtColor(photo,cv2.COLOR_RGB2LAB)
    h,s,v=cv2.split(hsv);_,a,b=cv2.split(lab)
    # Reject brightly green vegetation, yellow banks and high saturation.
    vegetation=((h>=25)&(h<=95)&(s>45)&(a<123))|((a<120)&(b>135))
    clean=safe&(v<170)&(s<135)&(a>=111)&(a<=143)&~vegetation
    interior=clean&(dist>=3)
    if interior.sum()<60:interior=clean&(dist>=1.5)
    if interior.sum()<60:return None
    return np.median(photo[interior],axis=0).astype(np.float32)

def water_fallback(photo,target,cache_root,log,water=None,excluded=None):
    """Use a real measured water tone; synthesize a continuous, untiled surface."""
    if not target.any():return photo
    sample=water_reference(photo,water,excluded) if water is not None and water.any() else None
    if sample is not None:log("Wasser: gleichmäßiger Farbton aus dem örtlichen DOP.")
    if sample is None and cache_root:
        for record in sorted(Path(cache_root).glob("*/reconstruction-*/modern-water.png")):
            try:
                masks=np.asarray(Image.open(record).convert("L"))>0
                manifest=json.loads((record.parent/"manifest.json").read_text())
                if manifest.get("status")!="complete":continue
                for source in record.parent.parent.glob("phase1-3-*/dop.png"):
                    ref=np.asarray(Image.open(source).convert("RGB"))
                    if ref.shape[:2]!=masks.shape:continue
                    blocked=np.zeros_like(masks)
                    for name in ("modern-roads.png","modern-buildings.png"):
                        file=record.parent/name
                        if file.exists():blocked|=np.asarray(Image.open(file).convert("L"))>0
                    sample=water_reference(ref,masks,blocked)
                    if sample is not None:break
                if sample is not None:
                    log("Wasser: gemessener Farbton aus lokaler externer DOP-Referenz, keine kopierten Bildkacheln.");break
            except (OSError,ValueError,KeyError):continue
    if sample is None:
        sample=np.array([77,88,87],np.float32)
        log("Wasser: dezenter, zusammenhängender Ersatzfarbton (keine saubere DOP-Referenz).")
    # Keep natural olive/grey water, but suppress strong green dominance.
    sample=sample.copy();sample[1]=min(sample[1],max(sample[0],sample[2])+9)
    h,w=target.shape;rng=np.random.default_rng(2027)
    # Very slight continuous luminance variation only; no texture samples, modulo or tile grid.
    smooth=cv2.resize(rng.normal(0,.8,(max(3,h//150),max(3,w//150))).astype(np.float32),(w,h),interpolation=cv2.INTER_CUBIC)
    out=photo.copy();out[target]=np.clip(np.rint(sample+np.clip(smooth[target,None],-2,2)),0,255).astype(np.uint8)
    return out

ROAD_SURFACE_VERSION="earth-cobbles-v2-brown-yards"

def road_surfaces(photo,labels,change,historic_buildings,meters_per_px,log,reference=True):
    """Make only reconstructed road/yard pixels look like historical surfaces.
    Paving is inferred from historical building density and nearby courtyards,
    not claimed as a surveyed material. The texture is deterministic and
    scaled in metres; individual cobbles are often subpixel at DOP20 scale.
    """
    road=(labels==5);yard=(labels==7);target=change&(road|yard)
    if not target.any():return photo
    h,w=target.shape
    rng=np.random.default_rng(59183)
    m=max(float(meters_per_px),.01)
    def noise(scale):
        # Continuous, irregular texture in physical metres, not repeating tiles.
        a=rng.standard_normal((max(2,round(h*m/scale)),max(2,round(w*m/scale)))).astype(np.float32)
        a=cv2.resize(a,(w,h),interpolation=cv2.INTER_CUBIC)
        return np.clip(a,-2.5,2.5)
    def smoothstep(x,a,b):
        u=np.clip((x-a)/(b-a),0,1)
        return u*u*(3-2*u)
    hist=historic_buildings.astype(np.float32)
    # Typical village core: several roofs within about 35m. Isolated houses
    # alone should not turn surrounding country tracks into paved roads.
    radius=max(3,round(34/m))|1
    density=cv2.blur(hist,(radius,radius))
    house_near=cv2.distanceTransform((~historic_buildings).astype(np.uint8),cv2.DIST_L2,5)*m
    paved=smoothstep(density,.065,.19)* (1-smoothstep(house_near,9,24))
    paved=np.clip(cv2.GaussianBlur(paved,(0,0),max(.65,1.3/m)),0,1)
    paved[yard]=0
    # Dark damp patches and slightly lighter dry ground, with real-looking
    # low-frequency variation rather than a single bright sand colour.
    moisture=smoothstep(noise(5.5)*.8+noise(17)*.65,-.65,1.1)
    fine=noise(max(.22,m))
    medium=noise(1.7)
    edge=cv2.distanceTransform(road.astype(np.uint8),cv2.DIST_L2,5)*m
    edge_light=1-smoothstep(edge,.15,.95)
    yd,xd=np.where(target)
    wet=moisture[yd,xd];pv=paved[yd,xd]
    dirt=np.array([139,119,94],np.float32)[None,:]*(1-wet[:,None])+np.array([98,84,66],np.float32)[None,:]*wet[:,None]
    is_yard=yard[yd,xd]
    dirt[is_yard]=np.array([143,108,76],np.float32)*(1-wet[is_yard,None])+np.array([94,66,45],np.float32)*wet[is_yard,None]
    dirt+=((medium[yd,xd]*5.5+fine[yd,xd]*4.0+edge_light[yd,xd]*2.8)[:,None])
    # Small irregular stone aggregate and joints. At coarse map resolution,
    # avoid a giant checkerboard: the fine component is aerial-scale grain.
    stone=noise(max(.16,m))
    joint=np.minimum(stone[yd,xd]+.5,0)*5.0
    stone_tone=medium[yd,xd]*4.5+fine[yd,xd]*3.1+stone[yd,xd]*5.0+joint
    cobble=np.array([126,126,122],np.float32)[None,:]+stone_tone[:,None]
    cobble+=((wet-.5)*8)[:,None]*np.array([-1,-1,-.8],np.float32)
    out=dirt*(1-pv[:,None])+cobble*pv[:,None]
    if reference:
        # Keep a modest amount of the PatchMatch donor's genuine photo
        # variation, but don't preserve its uniform bright sand hue.
        lum=cv2.cvtColor(photo,cv2.COLOR_RGB2GRAY).astype(np.float32)
        low=cv2.GaussianBlur(lum,(0,0),max(.9,1.8/m))
        detail=np.clip(lum[yd,xd]-low[yd,xd],-23,23)
        out+=detail[:,None]*.20
    # Make the road transition subtle at mask edges without washing the
    # texture out; unchanged pixels remain bit-identical.
    alpha=np.minimum(cv2.distanceTransform(target.astype(np.uint8),cv2.DIST_L2,5)[yd,xd]/max(1,.75/m),1)
    alpha=.65+.35*alpha
    alpha[is_yard]=np.maximum(alpha[is_yard],.90)
    result=photo.copy()
    result[yd,xd]=np.clip(np.rint(out*alpha[:,None]+photo[yd,xd]*(1-alpha[:,None])),0,255).astype(np.uint8)
    log(f"Wege/Höfe: {int((pv>=.55).sum())} Pixel mit historisch angenäherter Pflasterung, {int((pv<.55).sum())} Pixel Erd-/Fahrweg.")
    return result

FIELD_WATER_VERSION="parcel-colours-water-v6"
FIELD_TONES=np.array([[153,137,100],[169,151,110],[145,132,105],[180,163,120],[160,145,112],[173,158,126],[148,135,110],[165,150,118]],np.uint8)

def field_surfaces(photo,labels,meters_per_px,log,parcels=None):
    """Subtle parcel-specific tint over the original PatchMatch texture."""
    fields=labels==3
    if not fields.any():return photo
    h,w=fields.shape;m=float(meters_per_px)
    from affine import Affine
    from rasterio.features import rasterize
    from shapely.geometry import Polygon
    import hashlib
    def colour(x,z):
        key=f"{round(x,1)}:{round(z,1)}".encode()
        return int.from_bytes(hashlib.blake2s(key,digest_size=4).digest(),"little")%len(FIELD_TONES)
    shapes=[];tones=[0];offsets=[0]
    for p in parcels or []:
        if p.get("land_use") not in ("field","unknown","vegetation") or len(p.get("ring",[]))<3:continue
        try:
            g=Polygon(p["ring"],p.get("holes",[]))
            if not g.is_valid or g.is_empty:continue
            q=g.representative_point();tones.append(colour(q.x,q.y));offsets.append((colour(q.x,q.y)*5%8-3.5)*3.2);shapes.append((g,len(tones)-1))
        except (ValueError,TypeError):continue
    ids=rasterize(shapes,out_shape=(h,w),transform=Affine(m,0,-w*m/2,0,m,-h*m/2),dtype="int32") if shapes else np.zeros((h,w),np.int32)
    ids[~fields]=0
    # Cover tiny rasterization seams with the neighbouring parcel instead of adding coloured stripes.
    if shapes:
        remaining=fields&(ids==0)
        if remaining.any():
            near_ids=cv2.dilate(ids.astype(np.float32),np.ones((3,3),np.uint8),iterations=min(4,max(1,round(.65/m)))).astype(np.int32)
            fill=remaining&(near_ids>0);ids[fill]=near_ids[fill]
    out=photo.copy()
    # Neutralize strong green while retaining pixel-level aerial detail.
    base=photo.astype(np.float32)
    rgb=base[fields];green=np.maximum(0,rgb[:,1]-rgb[:,0]);rgb[:,0]+=green*.32;rgb[:,1]-=green*.04;rgb[:,2]+=green*.08
    base[fields]=np.clip(rgb,0,255)
    assigned=fields&(ids>0)
    if assigned.any():out[assigned]=np.rint(np.clip(base[assigned]*.86+FIELD_TONES[np.asarray(tones,np.uint8)[ids[assigned]]].astype(np.float32)*.14+np.asarray(offsets,np.float32)[ids[assigned],None],0,255)).astype(np.uint8)
    # When no cadastral boundary is available, retain the actual connected semantic field.
    missing=fields&~assigned
    if missing.any():
        n,components,stats,centres=cv2.connectedComponentsWithStats(missing.astype(np.uint8),connectivity=8)
        fallback=np.zeros(n,np.uint8)
        for i in range(1,n):fallback[i]=colour((centres[i,0]-w/2)*m,(centres[i,1]-h/2)*m)
        out[missing]=np.rint(np.clip(base[missing]*.86+FIELD_TONES[fallback[components[missing]]].astype(np.float32)*.14+((fallback[components[missing]].astype(np.float32)*5%8-3.5)*3.2)[:,None],0,255)).astype(np.uint8)
    log(f"Ackerflächen: {len(np.unique(ids[assigned]))} Katasterpolygone; 14% dezenter Farbton und individuelle Helligkeit je Feld, 86% Bodentextur.")
    return out


SEMANTIC_SURFACE_VERSION="semantic-splat-v1"

def semantic_surfaces(photo,original,labels,change,meters_per_px,log,modern_cls=None,blocked=None):
    """Bake class-conditioned photographic statistics and soft material weights."""
    h,w=labels.shape;m=max(float(meters_per_px),.01)
    rng=np.random.default_rng(81471)
    def noise(scale):
        # Independent isotropic random fields, never repeated image tiles.
        a=rng.standard_normal((max(2,round(h*m/scale)),max(2,round(w*m/scale)))).astype(np.float32)
        return np.clip(cv2.resize(a,(w,h),interpolation=cv2.INTER_LINEAR),-2.5,2.5)
    broad=noise(12);medium=noise(2.4);fine=noise(max(.35,m*1.5))
    valid=~change
    if blocked is not None:valid &= ~blocked
    out=photo.astype(np.float32)
    palette={2:[104,122,77],3:[151,135,101],4:[65,87,52],5:[131,111,86],7:[133,103,75]}
    material={}
    for k,fallback in palette.items():
        donors=valid&((modern_cls==k) if modern_cls is not None else (labels==k))
        samples=original[donors]
        if len(samples)>50000:samples=samples[rng.choice(len(samples),50000,replace=False)]
        if len(samples)>100:
            center=np.median(samples,axis=0).astype(np.float32)
            spread=np.clip(np.percentile(samples,75,axis=0)-np.percentile(samples,25,axis=0),7,36).astype(np.float32)
            if k in (5,7):center=center*.35+np.asarray(fallback,np.float32)*.65
        else:center=np.asarray(fallback,np.float32);spread=np.array([19,19,15],np.float32)
        material[k]=(center,spread)
    land=np.isin(labels,list(palette))
    target=change&land
    # Splat weights are blurred semantic masks; original water/buildings stay protected.
    weights={k:cv2.GaussianBlur((labels==k).astype(np.float32),(0,0),max(.65,.65/m)) for k in palette}
    total=np.maximum(sum(weights.values()),1e-6)
    ys,xs=np.where(target)
    if len(ys):
        mixed=np.zeros((len(ys),3),np.float32)
        for k,(center,spread) in material.items():
            a=weights[k][ys,xs]/total[ys,xs]
            variation=(broad[ys,xs]*.55+medium[ys,xs]*.38+fine[ys,xs]*.28)
            tone=center+variation[:,None]*spread*.65
            mixed+=tone*a[:,None]
        # Retain low-frequency donor colour but suppress repetitive high-frequency seams.
        smooth=cv2.GaussianBlur(photo,(0,0),max(.7,.7/m))
        out[ys,xs]=mixed*.76+smooth[ys,xs]*.24
        # Preserve fine photographic detail rather than smoothing it away at HD.
        if m<.35:out[ys,xs]+=np.clip(photo[ys,xs].astype(np.float32)-smooth[ys,xs],-25,25)*.65
    # Blend the immediate land-to-land edge on both sides, not water or roofs.
    boundary=land & (np.maximum.reduce(list(weights.values()))<.94)
    near_change=cv2.dilate(change.astype(np.uint8),np.ones((3,3),np.uint8),iterations=max(1,min(6,round(.7/m))))>0
    edge=boundary&near_change
    ys,xs=np.where(edge)
    if len(ys):
        mixed=np.zeros((len(ys),3),np.float32)
        for k,(center,spread) in material.items():
            mixed+=(center+(broad[ys,xs]*.55+medium[ys,xs]*.38+fine[ys,xs]*.28)[:,None]*spread*.65)*(weights[k][ys,xs]/total[ys,xs])[:,None]
        out[ys,xs]=out[ys,xs]*.65+mixed*.35
    log("Semantic Texture Synthesis + Splat Mapping: natürliche Materialvariation und weiche Landgrenzen gebacken.")
    return np.clip(np.rint(out),0,255).astype(np.uint8)

def erase(photo,labels,change,buildings,roads,water,meters_per_px,log,progress,modern_cls=None,cache_root=None,historic_buildings=None,parcels=None,base_callback=None,patch_scale=1):
    if not change.any():
        if base_callback:base_callback(photo)
        return field_surfaces(photo,labels,meters_per_px,log,parcels)
    hsv=cv2.cvtColor(photo,cv2.COLOR_RGB2HSV);lab=cv2.cvtColor(photo,cv2.COLOR_RGB2LAB)
    H,S,V=cv2.split(hsv);L,A,B=cv2.split(lab)
    historical_water=labels==1
    clean=~(change|near(buildings|roads,max(1,round(1.0/meters_per_px)))|water|historical_water)
    scale=max(1,int(patch_scale));window=15*scale|1
    lum=L.astype(np.float32);mean=cv2.blur(lum,(window,window));var=np.maximum(0,cv2.blur(lum*lum,(window,window))-mean*mean);rough=np.sqrt(var)
    green=((H>=24)&(H<=95)&(S>=28)&(A<130))|((A<123)&(B>133)&(S>24))
    green_density=cv2.blur(green.astype(np.float32),(11*scale|1,11*scale|1))
    grassy=clean&(green_density>=.60)&(mean>=99)&(rough<19)
    wooded=clean&(green_density>=.48)&(mean<145)&(rough>=13)
    if modern_cls is not None:
        grassy|=clean&(modern_cls==2)&(green_density>.40)
        wooded|=clean&(modern_cls==4)&(green_density>.35)
    if grassy.sum()<200:grassy=clean&(green_density>=.45)&(rough<24)
    if wooded.sum()<200:wooded=clean&(green_density>=.40)&(mean<150)
    # Real unpaved track/earth surface donors, not asphalt. Use natural warm
    # dirt on known roads as possible donor, and reject grey/paved surfaces.
    dirt=(~change)&~buildings&~water&(H>=6)&(H<=40)&(S>=27)&(S<145)&(V>105)&~green
    dirt &= (roads|clean)&(rough<26)
    target_water=change&historical_water
    road_target=change&(labels==5)
    yard_target=change&(labels==7)
    land=change&~target_water&~road_target&~yard_target
    forest_target=land&(labels==4);field_target=land&(labels==3)
    meadow_target=land&~forest_target&~field_target
    # Missing appropriate donors must not manufacture gravel or blue water.
    if not wooded.any():meadow_target|=forest_target;forest_target[:]=False
    # A missing dirt donor is handled by procedural earthen road material, never grass.
    field_donors=clean&(modern_cls==3) if modern_cls is not None else clean&~wooded
    if not field_donors.any():field_donors=grassy if grassy.any() else clean
    del hsv,lab,H,S,V,L,A,B,lum,mean,var,rough,green,green_density
    jobs=[(n,t,d) for n,t,d in [('Acker',field_target,field_donors),('Wiese',meadow_target,grassy),('Wald',forest_target,wooded),('Historischer Weg',road_target,dirt),('Hof / Platz',yard_target,dirt)] if t.any()]
    output=photo.copy();alpha=np.minimum(cv2.distanceTransform(change.astype(np.uint8),cv2.DIST_L2,5)/(3*scale),1)
    # Do not blend the former bridge deck into the reconstructed river.
    alpha[target_water]=1
    workers=min(len(jobs),1 if scale>1 else max(1,int(os.getenv("FACIDRA_PATCH_WORKERS","2"))),os.cpu_count() or 1)
    def run(job):
        name,target,donors=job
        log(f'3/4 – PatchMatch gestartet: {name}')
        patched=fill_patches(photo,target,donors,log,name,propagate=True,patch_scale=scale)
        return name,target,np.rint(patched[target]*alpha[target,None]+photo[target]*(1-alpha[target,None])).astype(np.uint8)
    if workers:
        log(f'PatchMatch: {workers} parallele Bodenklassen')
        previous_threads=cv2.getNumThreads()
        cv2.setNumThreads(max(1,(os.cpu_count() or 1)//workers))
        try:
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futures=[pool.submit(run,job) for job in jobs]
                for i,future in enumerate(as_completed(futures),1):
                    name,target,pixels=future.result()
                    output[target]=pixels
                    log(f'3/4 – PatchMatch {i}/{len(jobs)} fertig: {name}')
                    progress(i,len(jobs),output)
        finally:
            cv2.setNumThreads(previous_threads)
    output=road_surfaces(output,labels,change,(labels==0) if historic_buildings is None else historic_buildings,meters_per_px,log,reference=bool(dirt.any()))
    output[~change]=photo[~change]
    if target_water.any():
        wet=water_fallback(photo,target_water,cache_root,log,water,change|near(buildings|roads,max(1,round(1.0/meters_per_px))))
        output[target_water]=wet[target_water]
    if base_callback:base_callback(output)
    output=field_surfaces(output,labels,meters_per_px,log,parcels)
    return semantic_surfaces(output,photo,labels,change,meters_per_px,log,modern_cls,buildings|roads|water)

