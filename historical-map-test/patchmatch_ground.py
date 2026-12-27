"""Class-constrained, multi-scale PatchMatch-style photography completion.
Only real DOP pixels, no synthetic/gravel fallback and no diffusion model.
"""
import cv2,numpy as np
from context_eraser import near,fill_patches

def erase(photo,labels,change,buildings,roads,water,meters_per_px,log,progress):
    if not change.any():return photo.copy()
    hsv=cv2.cvtColor(photo,cv2.COLOR_RGB2HSV);lab=cv2.cvtColor(photo,cv2.COLOR_RGB2LAB)
    H,S,V=cv2.split(hsv);L,A,B=cv2.split(lab)
    historical_water=labels==1
    radius=max(1,round(10/meters_per_px))
    dark=(V<145)&(S<125)&(A>=113)&(A<=139)
    blocked=change|near(buildings|roads,max(1,round(1.0/meters_per_px)))|water|historical_water
    clean=~blocked
    # Tree crowns have dark green tones and a high spatial contrast. Grass
    # donors are smooth green, avoiding tree canopies, roofs and grey gravel.
    lum=L.astype(np.float32);mean=cv2.blur(lum,(15,15));var=np.maximum(0,cv2.blur(lum*lum,(15,15))-mean*mean);rough=np.sqrt(var)
    green=((H>=24)&(H<=95)&(S>=28)&(A<130))|((A<123)&(B>133)&(S>24))
    green_density=cv2.blur(green.astype(np.float32),(11,11))
    grassy=clean&(green_density>=.60)&(mean>=99)&(rough<19)
    wooded=clean&(green_density>=.48)&(mean<145)&(rough>=13)
    if grassy.sum()<200:grassy=clean&(green_density>=.45)&(rough<24)
    if wooded.sum()<200:wooded=clean&(green_density>=.40)&(mean<150)
    # Never substitute bare dirt for a missing meadow donor. Uncertain pixels
    # remain unchanged if there is no suitable vegetation in the whole image.
    if water.any():
        water_donor=water&dark&~change&~buildings&~roads
        target_water=change&water&((labels==1)|(labels==6)|(labels==5))
    else:
        water_donor=historical_water&dark&~change&~buildings&~roads
        target_water=change&historical_water&near(water_donor,radius)
    target_water &= near(water_donor,max(radius,round(20/meters_per_px)))
    # Roads are eligible only on confirmed historical routes aligned to an
    # existing route; a removed house, asphalt road or parking lot defaults to grass.
    old_route=labels==5
    road_target=change&~target_water&old_route&near(roads&old_route,max(1,round(2/meters_per_px)))&~buildings&~water
    dirt=clean&(H>=6)&(H<=40)&(S<115)&(V>110)&~green
    if not dirt.any():road_target[:]=False
    land=change&~target_water&~road_target
    # Do not let land patches cover known water even where the historic mask is uncertain.
    land &= ~water
    forest_target=land&(labels==4)
    if not wooded.any():forest_target[:]=False
    meadow_target=land&~forest_target
    jobs=[(n,t,d) for n,t,d in [('Wiese',meadow_target,grassy),('Wald',forest_target,wooded),('Historischer Weg',road_target,dirt),('Wasser',target_water,water_donor)] if t.any()]
    output=photo.copy();alpha=np.minimum(cv2.distanceTransform(change.astype(np.uint8),cv2.DIST_L2,5)/3,1)
    for i,(name,target,donors) in enumerate(jobs,1):
        log(f'3/4 – PatchMatch {i}/{len(jobs)}: {name}')
        patched=fill_patches(photo,target,donors,log,name,propagate=True)
        output[target]=np.rint(patched[target]*alpha[target,None]+photo[target]*(1-alpha[target,None])).astype(np.uint8)
        progress(i,len(jobs),output)
    output[~change]=photo[~change]
    return output
