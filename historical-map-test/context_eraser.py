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

def fill_patches(photo,target,donors,log,name,propagate=False,patch_scale=1):
    """Large, irregularly placed photographic patches, with varied donors and
    context matching. Work in a small set of patch scales and blend only inside
    the mask. No independently repeated 24px texture tiles.
    """
    if not target.any():return photo
    if not donors.any():
        log(f"Keine sicheren {name}-Texturspender – unverändert belassen.")
        return photo
    h,w=target.shape
    # Smooth the low-frequency colour by interpolating actual valid surroundings
    # at increasing scales. Do not copy the same nearest pixel over long rays.
    # A half-resolution pyramid keeps the temporary arrays small.
    scale=max(1,int(patch_scale))
    sw,sh=max(1,w//(4*scale)),max(1,h//(4*scale))
    valid=cv2.resize(donors.astype(np.float32),(sw,sh),interpolation=cv2.INTER_AREA)
    weighted=np.stack([cv2.resize(photo[:,:,i].astype(np.float32)*donors,(sw,sh),interpolation=cv2.INTER_AREA) for i in range(3)],axis=2)
    small=np.zeros((sh,sw,3),np.float32);unfilled=np.ones((sh,sw),bool)
    for sigma in (2,5,12,25,55,110):
        weight=cv2.GaussianBlur(valid,(0,0),sigma)
        colour=cv2.GaussianBlur(weighted,(0,0),sigma)/np.maximum(weight[:,:,None],1e-6)
        take=unfilled&(weight>.08)
        small[take]=colour[take];unfilled[take]=False
    small[unfilled]=np.median(photo[donors],axis=0)
    base=cv2.resize(small,(w,h),interpolation=cv2.INTER_LINEAR)
    # Build maps of fully valid donor centres at three sizes. A 40m wide
    # continuous piece of field is preferred over many tiny square stamps.
    widths=[pw*scale for pw in (112,72,40,20,10)]
    donor_u8=donors.astype(np.uint8)
    def eligible_at(pw):return cv2.erode(donor_u8,np.ones((pw+1,pw+1),np.uint8),borderType=cv2.BORDER_CONSTANT,borderValue=0)>0
    smallest=widths[-1]
    has_donors=eligible_at(smallest).any()
    result=photo.copy()
    if not has_donors:
        result[target]=np.clip(base[target],0,255).astype(np.uint8);return result
    accum=np.zeros_like(photo,dtype=np.float32);weights=np.zeros((h,w),np.float32)
    # Penalize repeated source neighbourhoods, not just identical coordinates.
    reuse=np.zeros(((h+15)//16,(w+15)//16),np.float32)
    rng=np.random.default_rng(2027)
    remaining=target.copy()
    for pw in widths:
        eligible=eligible_at(pw)
        if not eligible.any():continue
        distance,ids,ey,ex=nearest(eligible)
        del eligible
        half=pw//2;step=max(5,int(pw*.59))
        ramp=np.maximum(.035,np.hanning(pw).astype(np.float32));win=ramp[:,None]*ramp[None,:]
        field={}
        # Jittered staggered lattice (only placement; never a repeated tile).
        for row,y0 in enumerate(range(0,h,step)):
            for gridcol,x0 in enumerate(range(-step//2 if row%2 else 0,w,step)):
                cy=int(np.clip(y0+step//2+rng.integers(-step//4,step//4+1),0,h-1))
                cx=int(np.clip(x0+step//2+rng.integers(-step//4,step//4+1),0,w-1))
                y,x=max(0,cy-half),max(0,cx-half);y1,x1=min(h,cy+half),min(w,cx+half)
                if y1<=y or x1<=x:continue
                sl=np.s_[y:y1,x:x1];m=target[sl]
                if not (remaining[sl]&m).any():continue
                # Never borrow large pieces from the opposite end of the village.
                if distance[cy,cx]>max(65*scale,pw*1.6) and pw!=smallest:continue
                oy,ox=y-(cy-half),x-(cx-half)
                crop=np.s_[oy:oy+y1-y,ox:ox+x1-x]
                local=base[sl];tone=np.mean(local[m],axis=0)
                observed=~m&donors[sl]
                overlap=m&(weights[sl]>.12)
                expected=photo[sl].astype(np.float32)
                expected[overlap]=accum[sl][overlap]/weights[sl][overlap,None]
                support=observed|overlap
                # A variety of nearby positions, chosen using colour, overlap
                # and a reuse penalty. Sampling costs are bounded per patch.
                candidates=set()
                for n in range(25):
                    radius=0 if n==0 else max(30,int(pw*(.65+n/18)))
                    qy=int(np.clip(cy+rng.integers(-radius,radius+1),0,h-1));qx=int(np.clip(cx+rng.integers(-radius,radius+1),0,w-1))
                    j=ids[qy,qx];candidates.add((int(ey[j]),int(ex[j])))
                if propagate:
                    # PatchMatch-style nearest-neighbour propagation: inherit
                    # translation offsets from adjacent patches, then search at
                    # exponentially smaller radii around those matches. Every
                    # proposal is snapped to the same-class donor set.
                    for key in ((row,gridcol-1),(row-1,gridcol),(row-1,gridcol-1),(row-1,gridcol+1)):
                        if key not in field:continue
                        py,px,sy,sx=field[key]
                        qy=int(np.clip(sy+cy-py,0,h-1));qx=int(np.clip(sx+cx-px,0,w-1))
                        for radius in (0,pw, max(3,pw//2),max(2,pw//4),max(1,pw//8)):
                            ry=int(np.clip(qy+rng.integers(-radius,radius+1),0,h-1));rx=int(np.clip(qx+rng.integers(-radius,radius+1),0,w-1))
                            j=ids[ry,rx];candidates.add((int(ey[j]),int(ex[j])))
                best=None;best_score=float('inf')
                for dy,dx in sorted(candidates):
                    patch=photo[dy-half:dy+half,dx-half:dx+half]
                    if patch.shape[:2]!=(pw,pw):continue
                    patch=patch[crop].astype(np.float32)
                    col=patch[m].mean(axis=0)
                    # Tone match before adjustment. Keep actual local variation.
                    shift=np.clip(tone-col,-20,20)*.50
                    score=float(np.mean(np.abs(tone-col)))*.85
                    if support.any():score+=float(np.mean(np.abs((patch+shift)[support]-expected[support])))*.85
                    score+=.075*np.hypot(dy-cy,dx-cx)+12*reuse[dy//16,dx//16]
                    if score<best_score:best_score=score;best=(dy,dx,np.clip(patch+shift,0,255))
                if best is None:continue
                dy,dx,patch=best
                field[(row,gridcol)]=(cy,cx,dy,dx)
                by,bx=dy//16,dx//16
                reuse[max(0,by-1):by+2,max(0,bx-1):bx+2]+=.7
                wt=win[crop]*m
                accum[sl]+=patch*wt[:,:,None];weights[sl]+=wt
                remaining[sl]&=weights[sl]<.20
        del distance,ids,ey,ex
        if not remaining.any():break
    good=target&(weights>0)
    result[target]=np.clip(base[target],0,255).astype(np.uint8)
    # A low-frequency colour field aligns the large samples with the actual
    # surrounding landscape without making the texture unrealistically smooth.
    result[good]=np.clip(.87*accum[good]/weights[good,None]+.13*base[good],0,255).astype(np.uint8)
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
    land_donors=~blocked & ~near(buildings|roads, max(1,round(1.0/meters_per_px)))
    if not land_donors.any():land_donors=~blocked
    # Route surfaces use measured low-chroma dirt/stone only where the historical
    # map actually shows a road; otherwise use nearby real land texture.
    road_target=change&~target_water&(labels==5)
    dirt=(hsv[:,:,0]>=5)&(hsv[:,:,0]<=40)&(hsv[:,:,1]<115)&(hsv[:,:,2]>95)&~buildings&~modern_water&~historical_water
    road_donors=(roads&(labels==5)&dirt&~change)| (land_donors&dirt)
    if not road_donors.any():road_donors=land_donors
    land_target=change&~target_water&~road_target
    output=photo.copy()
    log("3/4 – Radierer v4: großflächige, überlappende Luftbildstücke mit Kontextabgleich")
    # Historical vegetation is a preference when clear, not a fictional colour.
    greenish=(hsv[:,:,0]>=24)&(hsv[:,:,0]<=100)&(hsv[:,:,1]>24)
    veg_target=land_target&((labels==2)|(labels==4))
    veg_donors=land_donors&greenish
    if not veg_donors.any():veg_target=np.zeros_like(land_target)
    for name,target,donors in (("Land",land_target&~veg_target,land_donors),("Vegetation",veg_target,veg_donors),("Weg",road_target,road_donors),("Wasser",target_water,water_donors)):
        if not target.any():continue
        patched=fill_patches(photo,target,donors,log,name)
        output[target]=patched[target]
    # Feather only the outer change boundary, not the water/land class boundary.
    alpha=np.minimum(cv2.distanceTransform(change.astype(np.uint8),cv2.DIST_L2,5)/3,1)[:,:,None]
    final=photo.copy()
    final[change]=np.round((output*alpha+photo*(1-alpha))[change]).astype(np.uint8)
    return final
