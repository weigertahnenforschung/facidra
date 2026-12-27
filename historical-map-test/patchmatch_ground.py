"""Whole-area, class-constrained photographic completion (no diffusion)."""
import cv2,numpy as np
import os,json
from pathlib import Path
from PIL import Image
from concurrent.futures import ThreadPoolExecutor, as_completed
from context_eraser import near,fill_patches

def water_fallback(photo,target,cache_root,log):
    """Use clean real water from previously computed local places. No API.
    If no such sample exists, use a deliberately muted illustrative surface."""
    rng=np.random.default_rng(2027)
    sample=None;patch=None
    if cache_root:
        for record in sorted(Path(cache_root).glob("*/reconstruction-*/modern-water.png")):
            try:
                masks=np.asarray(Image.open(record).convert("L"))>0
                manifest=json.loads((record.parent/"manifest.json").read_text())
                if manifest.get("status")!="complete":continue
                for source in record.parent.parent.glob("phase1-3-*/dop.png"):
                    ref=np.asarray(Image.open(source).convert("RGB"))
                    if ref.shape[:2]!=masks.shape:continue
                    safe=masks.copy()
                    for name in ("modern-roads.png","modern-buildings.png"):
                        file=record.parent/name
                        if file.exists():safe&=~(np.asarray(Image.open(file).convert("L"))>0)
                    hsv=cv2.cvtColor(ref,cv2.COLOR_RGB2HSV);lab=cv2.cvtColor(ref,cv2.COLOR_RGB2LAB)
                    safe&=(hsv[:,:,2]<160)&(lab[:,:,1]>=112)&(lab[:,:,1]<=141)&(hsv[:,:,1]<140)
                    if safe.sum()<60:continue
                    sample=np.median(ref[safe],axis=0)
                    dist=cv2.distanceTransform(safe.astype(np.uint8),cv2.DIST_L2,5)
                    y,x=np.unravel_index(dist.argmax(),dist.shape)
                    half=min(32,int(dist[y,x]/1.5))
                    if half>=3:patch=ref[y-half:y+half,x-half:x+half].astype(np.float32)
                    break
                if sample is not None:break
            except (OSError,ValueError,KeyError):continue
    h,w=target.shape
    if sample is None:
        sample=np.array([77,82,66],np.float32)
        log("Wasser: keine reale Wasserreferenz im Cache; dezente modellierte Wasseroberfläche als Fallback.")
    else:log("Wasser: echte Wasserfarbe und Textur aus lokal gespeicherten DOP-Daten.")
    if patch is not None:
        # Randomize real donor texture, blend into a low-frequency water tone.
        detail=patch-cv2.GaussianBlur(patch,(0,0),max(1,patch.shape[0]/5))
        ys,xs=np.where(target)
        offsets=rng.integers(0,patch.shape[0],size=(max(1,(h+63)//64),max(1,(w+63)//64),2))
        shifts=offsets[ys//64,xs//64]
        texture=detail[(ys+shifts[:,0])%detail.shape[0],(xs+shifts[:,1])%detail.shape[1]]
    else:
        ys,xs=np.where(target);texture=rng.normal(0,1.4,(len(ys),1))
    low=cv2.resize(rng.normal(0,2.1,(max(3,h//35),max(3,w//35))).astype(np.float32),(w,h),interpolation=cv2.INTER_CUBIC)
    out=photo.copy()
    out[target]=np.clip(sample+texture+low[ys,xs,None],0,255).astype(np.uint8)
    return out

def erase(photo,labels,change,buildings,roads,water,meters_per_px,log,progress,modern_cls=None,cache_root=None):
    if not change.any():return photo.copy()
    hsv=cv2.cvtColor(photo,cv2.COLOR_RGB2HSV);lab=cv2.cvtColor(photo,cv2.COLOR_RGB2LAB)
    H,S,V=cv2.split(hsv);L,A,B=cv2.split(lab)
    radius=max(1,round(10/meters_per_px));historical_water=labels==1
    dark=(V<145)&(S<125)&(A>=113)&(A<=139)
    clean=~(change|near(buildings|roads,max(1,round(1.0/meters_per_px)))|water|historical_water)
    lum=L.astype(np.float32);mean=cv2.blur(lum,(15,15));var=np.maximum(0,cv2.blur(lum*lum,(15,15))-mean*mean);rough=np.sqrt(var)
    green=((H>=24)&(H<=95)&(S>=28)&(A<130))|((A<123)&(B>133)&(S>24))
    green_density=cv2.blur(green.astype(np.float32),(11,11))
    grassy=clean&(green_density>=.60)&(mean>=99)&(rough<19)
    wooded=clean&(green_density>=.48)&(mean<145)&(rough>=13)
    if modern_cls is not None:
        grassy|=clean&(modern_cls==2)&(green_density>.40)
        wooded|=clean&(modern_cls==4)&(green_density>.35)
    if grassy.sum()<200:grassy=clean&(green_density>=.45)&(rough<24)
    if wooded.sum()<200:wooded=clean&(green_density>=.40)&(mean<150)
    field=clean&(modern_cls==3) if modern_cls is not None else np.zeros_like(clean)
    if field.sum()<200:field=grassy
    # Real unpaved track/earth surface donors, not asphalt. Use natural warm
    # dirt on known roads as possible donor, and reject grey/paved surfaces.
    dirt=(~change)&~buildings&~water&(H>=6)&(H<=40)&(S>=27)&(S<145)&(V>105)&~green
    dirt &= (roads|clean)&(rough<26)
    water_donor=(water if water.any() else historical_water)&dark&~change&~buildings&~roads
    target_water=change&historical_water
    # Never choose grass donors for a river gap. Obtain clean water tones
    # from the real DOP, preferably from the interior of mapped water.
    if target_water.any() and water_donor.sum()<200:
        safe=~change&~near(buildings|roads,max(1,round(1.0/meters_per_px)))
        interior=cv2.erode(water.astype(np.uint8),np.ones((5,5),np.uint8))>0
        water_donor|=interior&safe&~((green_density>.65)&(rough>16))
        if water_donor.sum()<200:
            water_donor|=historical_water&safe&dark&~((green_density>.65)&(rough>16))
    if target_water.any() and water_donor.sum()<60:
        water_donor[:]=False
        log("Historischer Wasserlauf benötigt externe lokale Wasserreferenz.")
    road_target=change&(labels==5)
    yard_target=change&(labels==7)
    land=change&~target_water&~road_target&~yard_target
    forest_target=land&(labels==4);field_target=land&(labels==3)
    meadow_target=land&~forest_target&~field_target
    # Missing appropriate donors must not manufacture gravel or blue water.
    if not wooded.any():meadow_target|=forest_target;forest_target[:]=False
    if not dirt.any():meadow_target|=road_target|yard_target;road_target[:]=False;yard_target[:]=False
    jobs=[(n,t,d) for n,t,d in [('Wiese',meadow_target,grassy),('Acker',field_target,field),('Wald',forest_target,wooded),('Historischer Weg',road_target,dirt),('Hof / Platz',yard_target,dirt),('Wasser',target_water,water_donor)] if t.any()]
    output=photo.copy();alpha=np.minimum(cv2.distanceTransform(change.astype(np.uint8),cv2.DIST_L2,5)/3,1)
    # Do not blend the former bridge deck into the reconstructed river.
    alpha[target_water]=1
    workers=min(len(jobs),max(1,int(os.getenv("FACIDRA_PATCH_WORKERS","2"))),os.cpu_count() or 1)
    def run(job):
        name,target,donors=job
        log(f'3/4 – PatchMatch gestartet: {name}')
        patched=water_fallback(photo,target,cache_root,log) if name=="Wasser" and not donors.any() else fill_patches(photo,target,donors,log,name,propagate=True)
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
    output[~change]=photo[~change]
    return output

