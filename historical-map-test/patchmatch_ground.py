"""Whole-area, class-constrained photographic completion (no diffusion)."""
import cv2,numpy as np
import os
from concurrent.futures import ThreadPoolExecutor, as_completed
from context_eraser import near,fill_patches

def erase(photo,labels,change,buildings,roads,water,meters_per_px,log,progress,modern_cls=None):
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
    if target_water.any() and not water_donor.any():
        log("Wasserfläche erkannt, aber keine sicheren Wassertexturen verfügbar; keine Grasfüllung.")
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
    workers=min(len(jobs),max(1,int(os.getenv("FACIDRA_PATCH_WORKERS","3"))),os.cpu_count() or 1)
    def run(job):
        name,target,donors=job
        log(f'3/4 – PatchMatch gestartet: {name}')
        patched=fill_patches(photo,target,donors,log,name,propagate=True)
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
