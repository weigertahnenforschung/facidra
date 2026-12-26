"""Conservative, non-generative texture inpainting from the original DOP.
Never paints arbitrary colors. Land/water donor sets do not cross shorelines.
"""
import numpy as np
import cv2

def near(mask, radius):
    if not mask.any(): return np.zeros_like(mask,dtype=bool)
    return cv2.distanceTransform((~mask).astype(np.uint8),cv2.DIST_L2,5)<=radius

def nearest(mask):
    """Return labels -> donor coordinates for a binary eligible donor mask."""
    if not mask.any():return None
    d,idx=cv2.distanceTransformWithLabels((~mask).astype(np.uint8),cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL)
    yy,xx=np.where(mask)
    lookup_y=np.zeros(int(idx.max())+1,np.int32);lookup_x=lookup_y.copy()
    lookup_y[idx[yy,xx]]=yy;lookup_x[idx[yy,xx]]=xx
    return d,idx,lookup_y,lookup_x

def fill_patches(photo,target,donors,log,name):
    """Quilt genuine nearby photo patches, weighted in overlap; use a
    class-specific local low-frequency tone to avoid harsh patch boundaries."""
    if not target.any():return photo
    if not donors.any():
        log(f"Keine sicheren {name}-Texturspender – unverändert belassen.")
        return photo
    h,w=target.shape
    d,idx,yy,xx=nearest(donors)
    # Exact same-material nearest-color baseline; water never samples grass.
    low=cv2.GaussianBlur(photo.astype(np.float32)*donors[:,:,None],(0,0),4)
    div=cv2.GaussianBlur(donors.astype(np.float32),(0,0),4)
    low/=np.maximum(div[:,:,None],.00001)
    base=low[yy[idx],xx[idx]]
    # Patches are wholly contained within the donor region wherever possible.
    pw=24;step=16;half=pw//2
    eligible=cv2.erode(donors.astype(np.uint8),np.ones((pw+1,pw+1),np.uint8),borderType=cv2.BORDER_CONSTANT,borderValue=0)>0
    if not eligible.any():
        pw=12;step=8;half=pw//2
        eligible=cv2.erode(donors.astype(np.uint8),np.ones((pw+1,pw+1),np.uint8),borderType=cv2.BORDER_CONSTANT,borderValue=0)>0
    result=photo.copy()
    if not eligible.any():
        result[target]=np.clip(base[target],0,255).astype(np.uint8)
        return result
    _,di,ey,ex=nearest(eligible)
    accum=np.zeros_like(photo,dtype=np.float32);weights=np.zeros((h,w),np.float32)
    ramp=np.maximum(.08,np.hanning(pw).astype(np.float32));win=ramp[:,None]*ramp[None,:]
    rng=np.random.default_rng(42)
    # Iterate only the lattice patches actually touching a change.
    for y in range(0,h,step):
        for x in range(0,w,step):
            y1=min(h,y+pw);x1=min(w,x+pw)
            m=target[y:y1,x:x1]
            if not m.any():continue
            cy=min(h-1,y+(y1-y)//2);cx=min(w-1,x+(x1-x)//2)
            # Vary offsets deterministically within local neighborhood to avoid repeated texture.
            qy=int(np.clip(cy+rng.integers(-15,16),0,h-1));qx=int(np.clip(cx+rng.integers(-15,16),0,w-1))
            j=di[qy,qx];dy=int(ey[j]);dx=int(ex[j])
            patch=photo[dy-half:dy-half+pw,dx-half:dx-half+pw].astype(np.float32)
            if patch.shape[:2]!=(pw,pw):continue
            patch=patch[:y1-y,:x1-x]
            # Blend subtle patch detail into the local measured color, not a fictional palette.
            patch_color=np.median(patch.reshape(-1,3),axis=0)
            local=base[y:y1,x:x1]
            tone=np.median(local[m],axis=0)
            shift=np.clip(tone-patch_color,-18,18)
            patch=np.clip(patch+shift*.65,0,255)
            wt=win[:y1-y,:x1-x]*m
            accum[y:y1,x:x1]+=patch*wt[:,:,None];weights[y:y1,x:x1]+=wt
    good=target&(weights>0)
    result[target]=np.clip(base[target],0,255).astype(np.uint8)
    result[good]=np.clip(accum[good]/weights[good][:,None],0,255).astype(np.uint8)
    return result

def erase(photo,labels,change,buildings,roads,modern_water,meters_per_px,log=print):
    if not change.any():return photo.copy()
    # Strong water evidence is constrained spatially to the Naab/Vils geometry.
    # Historical labels are noisy: use actual dark, low-chroma orthophoto samples
    # only in/near known water; never classify a road as blue by its label alone.
    hsv=cv2.cvtColor(photo,cv2.COLOR_RGB2HSV)
    lab=cv2.cvtColor(photo,cv2.COLOR_RGB2LAB)
    historical_water=labels==1
    r=max(1,round(10/meters_per_px))
    possible=near(historical_water|modern_water,r)
    # River water has muted green/brown hues; exclude bright roofs and vegetation.
    dark=(hsv[:,:,2]<145)&(hsv[:,:,1]<125)&(lab[:,:,1]>=113)&(lab[:,:,1]<=139)
    water_evidence=possible&dark&~buildings&~roads
    if modern_water.any():
        water_donors=modern_water&dark&~change&~buildings&~roads
    else:
        water_donors=historical_water&water_evidence&~change
    # Where the modern bridge crosses water, use the actual water polygon;
    # if it crosses an island, its hole remains land.
    if modern_water.any():
        # An accurately mapped modern shoreline is a hard limit for replacing
        # bridges. Historical map labels alone must not flood an island.
        target_water=change&modern_water&((labels==1)|(labels==6))
    else:
        target_water=change&historical_water&near(water_donors,r) 
    # Historical water can extend across changed banks, but never invent a
    # waterway without a nearby verified genuine water donor.
    target_water &= near(water_donors,max(r,round(20/meters_per_px)))
    # Protect known modern water and true riverbank edges from land donors.
    blocked=change|buildings|roads|modern_water|historical_water|water_evidence
    land_donors=~blocked
    # Route surfaces use measured low-chroma dirt/stone only where the historical
    # map actually shows a road; otherwise use nearby real land texture.
    road_target=change&~target_water&(labels==5)
    dirt=(hsv[:,:,0]>=5)&(hsv[:,:,0]<=40)&(hsv[:,:,1]<115)&(hsv[:,:,2]>95)&~buildings&~modern_water&~historical_water
    road_donors=(roads&(labels==5)&dirt&~change)| (land_donors&dirt)
    if not road_donors.any():road_donors=land_donors
    land_target=change&~target_water&~road_target
    output=photo.copy()
    log("3/4 – Radierer: echtes umliegendes Land, Wege und Wasser als getrennte Texturspender")
    for name,target,donors in (("Land",land_target,land_donors),("Weg",road_target,road_donors),("Wasser",target_water,water_donors)):
        if not target.any():continue
        patched=fill_patches(photo,target,donors,log,name)
        output[target]=patched[target]
    # Feather only the outer change boundary, not the water/land class boundary.
    alpha=np.minimum(cv2.distanceTransform(change.astype(np.uint8),cv2.DIST_L2,5)/3,1)[:,:,None]
    final=photo.copy()
    final[change]=np.round((output*alpha+photo*(1-alpha))[change]).astype(np.uint8)
    return final
