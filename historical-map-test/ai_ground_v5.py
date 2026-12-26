"""Local MLX image-conditioned refinement, restricted by the GIS change mask.
The model sees photographs, not flat RGB class labels. No cloud inference.
"""
import hashlib
from pathlib import Path
import cv2
import numpy as np
from PIL import Image
from context_eraser import erase, near

PROMPT = (
    "Retouch this true-color overhead orthophoto as a photographic restoration. "
    "Remove unnatural repeated cloned textures, patch boundaries, and traces of removed modern roofs, "
    "asphalt and vehicles. Continue existing neighboring ground naturally as continuous muted grass, "
    "soil, gardens, dirt tracks or farmland, as appropriate to the local image context. "
    "Use the exact original aerial survey viewpoint, geographic scale, season, lighting and muted "
    "natural color palette. Keep all riverbanks, islands and water outlines exactly as they are; "
    "never create new water or channels, buildings, cars, new roads, text or illustrations. "
    "Make the repaired surfaces look like the same real aerial photograph, not a game texture."
)


def colour_match(generated,reference,mask):
    """Correct low-frequency hue/exposure drift but retain generated detail.
    Compare against nearby measured photography rather than a synthetic palette.
    """
    lab=cv2.cvtColor(generated,cv2.COLOR_RGB2LAB).astype(np.float32)
    ref=cv2.cvtColor(reference,cv2.COLOR_RGB2LAB).astype(np.float32)
    collar=near(mask,20)&~mask
    if collar.sum()>100:
        shift=np.median((lab-ref)[collar],axis=0)
        lab-=np.clip(shift,[-20,-12,-12],[20,12,12])*.75
    # Large-scale chroma and luminance remain consistent with the preliminary
    # ground, but fine-scale detail comes from diffusion, not cloned patches.
    low_ref=cv2.GaussianBlur(ref,(0,0),12)
    low_gen=cv2.GaussianBlur(lab,(0,0),12)
    delta=low_gen-low_ref
    lab-=delta*np.array([.59,.87,.87],np.float32)
    lab[:,:,0]=np.clip(lab[:,:,0],low_ref[:,:,0]-42,low_ref[:,:,0]+42)
    for c in (1,2):lab[:,:,c]=np.clip(lab[:,:,c],low_ref[:,:,c]-13,low_ref[:,:,c]+13)
    corrected=cv2.cvtColor(np.clip(lab,0,255).astype(np.uint8),cv2.COLOR_LAB2RGB)
    # Saturated blue water on land is an explicit failure, not a valid artistic
    # choice. Restore the preliminary land surface there, blended locally.
    hsv=cv2.cvtColor(corrected,cv2.COLOR_RGB2HSV)
    orig_hsv=cv2.cvtColor(reference,cv2.COLOR_RGB2HSV)
    blue=(hsv[:,:,0]>=83)&(hsv[:,:,0]<=135)&(hsv[:,:,1]>65)
    orig_blue=(orig_hsv[:,:,0]>=83)&(orig_hsv[:,:,0]<=135)&(orig_hsv[:,:,1]>45)
    bad=blue&~orig_blue&mask
    if bad.any():
        fade=cv2.GaussianBlur(cv2.dilate(bad.astype(np.float32),np.ones((5,5),np.uint8)),(0,0),2)
        corrected=np.rint(corrected*(1-fade[:,:,None])+reference*fade[:,:,None]).astype(np.uint8)
    return corrected


def polish(photo,labels,change,buildings,roads,water,meters_per_px,out_dir,log,progress):
    if not change.any():return photo.copy()
    root=Path(out_dir);tiles=root/'ai-tiles';tiles.mkdir(exist_ok=True)
    # First remove the GIS-determined modern objects using actual nearby
    # photography. This preserves valley shape and gives the AI meaningful
    # context instead of telling it to fill artificial blue or yellow regions.
    preliminary=root/'preliminary.png'
    if preliminary.exists():
        base=np.asarray(Image.open(preliminary).convert('RGB')).copy()
    else:
        log('3/4 – Fotobasierte Vorreinigung für die lokale KI')
        base=erase(photo,labels,change,buildings,roads,water,meters_per_px,log)
        tmp=root/'preliminary-tmp.png';Image.fromarray(base).save(tmp);tmp.replace(preliminary)
    # River surfaces are handled by the class-constrained photo eraser. AI is
    # not allowed to redraw either known water or an island shoreline.
    protected_water=water|((labels==1)&(near(water,max(2,round(10/meters_per_px))) if water.any() else np.ones_like(water)))
    land=change&~protected_water
    if not land.any():return base
    from mflux.models.common.config import ModelConfig
    from mflux.models.flux2.variants import Flux2KleinEdit
    import mlx.core as mx
    model=None
    h,w=land.shape;T=512;stride=384
    def starts(n):
        coords=list(range(0,n-T+1,stride));last=max(0,n-T)
        if not coords or coords[-1]!=last:coords.append(last)
        return coords
    jobs=[(y,x) for y in starts(h) for x in starts(w) if land[y:y+T,x:x+T].any()]
    ramp=np.ones(T,np.float32);ramp[:80]=np.linspace(.025,1,80);ramp[-80:]=np.linspace(1,.025,80)
    window=np.outer(ramp,ramp)
    accum=np.zeros_like(photo,dtype=np.float32);weights=np.zeros(land.shape,np.float32)
    preview=base.copy()
    alpha=np.minimum(cv2.distanceTransform(land.astype(np.uint8),cv2.DIST_L2,5)/6,1)*.94
    def publish(done):
        tmp=root/'ground-preview-tmp.png'
        Image.fromarray(preview).save(tmp,compress_level=1)
        tmp.replace(root/'ground.png')
        progress(done,len(jobs))
    publish(0)
    for i,(y,x) in enumerate(jobs,1):
        sl=np.s_[y:y+T,x:x+T];mask=land[sl];ref=base[sl]
        key=hashlib.sha256(ref.tobytes()+mask.tobytes()+PROMPT.encode()+b'klein4b-q4-retouch-v5').hexdigest()[:20]
        result=tiles/(key+'.png');inp=tiles/(key+'-input.png')
        log(f'3/4 – KI-Boden: Kachel {i}/{len(jobs)}')
        if not result.exists():
            if model is None:
                log('Lade FLUX.2 Klein 4B (4-bit, MLX; bereits heruntergeladene Gewichte werden verwendet)')
                model=Flux2KleinEdit(model_config=ModelConfig.flux2_klein_4b(),quantize=4,small_text_encoder=True,small_decoder=True)
                if hasattr(mx,'set_cache_limit'):mx.set_cache_limit(512*1024*1024)
            Image.fromarray(ref).save(inp)
            img=model.generate_image(seed=5200+i,prompt=PROMPT,image_paths=[str(inp)],width=T,height=T,num_inference_steps=4)
            tmp=tiles/(key+'-tmp.png');img.image.convert('RGB').save(tmp);tmp.replace(result)
            del img
            if hasattr(mx,'clear_cache'):mx.clear_cache()
        generated=np.asarray(Image.open(result).convert('RGB').resize((T,T),Image.Resampling.BICUBIC))
        corrected=colour_match(generated,ref,mask)
        wt=window*mask
        accum[sl]+=corrected.astype(np.float32)*wt[:,:,None];weights[sl]+=wt
        valid=mask&(weights[sl]>0)
        patch=preview[sl]
        blend=alpha[sl][valid,None]
        patch[valid]=np.clip(np.rint(accum[sl][valid]/weights[sl][valid,None]*blend+ref[valid]*(1-blend)),0,255).astype(np.uint8)
        publish(i)
    if model is not None:
        del model
        if hasattr(mx,'clear_cache'):mx.clear_cache()
    preview[~change]=photo[~change]
    return preview
