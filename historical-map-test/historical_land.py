"""Whole-area historical land-use grounding and semantic change detection."""
import hashlib,json,os,subprocess
from pathlib import Path
import cv2,numpy as np
from PIL import Image

PROMPT='''Interpret this unaltered early 19th-century Bavarian cadastral map. Trace LAND USE, not text, as polygons using actual parcel edges and map symbols. Label areas as meadow (open grass/pasture), field (cultivated/arable), forest (clear woodland symbols), water (river/pond, not hill shading), yard (visible unbuilt village courtyard or square). Trace historical roads and paths as centerlines with approximate width_m in metres, typically 2–6m, only if actually drawn as roads, not parcel edges or hachures. Distinguish river/island edges and hills from buildings and roads. Leave ambiguous land unclassified. Use normalized integer x,y coordinates 0..1000 for the entire image. Return compact JSON ONLY: {"meadow":[[[x,y],[x,y],[x,y]]],"field":[],"forest":[],"water":[],"yard":[],"roads":[{"points":[[x,y],[x,y]],"width_m":4}]}. Empty lists if none. Describe the entire visible area as accurately as possible, including regions outside the village. No markdown.'''
KEYS={'meadow':2,'field':3,'forest':4,'water':1,'yard':7}

def ground_map(image,folder,meters_per_px,log):
    root=Path(folder)/'qwen-landuse';root.mkdir(parents=True,exist_ok=True)
    h,w=image.shape[:2];core=512;pad=72;jobs=[];tiles=[]
    for y0 in range(0,h,core):
        for x0 in range(0,w,core):
            x,y=max(0,x0-pad),max(0,y0-pad);x2,y2=min(w,x0+core+pad),min(h,y0+core+pad)
            src=image[y:y2,x:x2];key=hashlib.sha256(src.tobytes()+PROMPT.encode()+b'landuse-v7').hexdigest()[:20]
            inp=root/(key+'.png');out=root/(key+'.json')
            if not out.exists():
                Image.fromarray(src).save(inp);jobs.append({'image':str(inp),'output':str(out),'prompt':PROMPT,'kind':'landuse'})
            tiles.append((x0,y0,x,y,x2,y2,out))
    if jobs:
        f=root/'jobs.json';f.write_text(json.dumps(jobs),encoding='utf-8')
        worker=Path(__file__).with_name('local_vlm_worker.py')
        python=os.getenv('FACIDRA_VLM_PYTHON',str(Path(__file__).parent/'.venv-vlm/bin/python'))
        subprocess.run([python,str(worker),str(f)],check=True)
    result=np.full((h,w),6,np.uint8);route=np.zeros((h,w),np.uint8)
    for x0,y0,x,y,x2,y2,out in tiles:
        data=json.loads(out.read_text());tw,th=x2-x,y2-y
        local=np.full((th,tw),6,np.uint8);r=np.zeros((th,tw),np.uint8)
        def points(raw,minimum):
            try:
                p=np.array(raw,dtype=float)
                if p.ndim!=2 or p.shape[1]!=2 or not minimum<=len(p)<=120 or not np.isfinite(p).all() or (p<0).any() or (p>1000).any():return None
                return np.round(p*np.array([tw-1,th-1])/1000).astype(np.int32)
            except (TypeError,ValueError):return None
        for name,cls in KEYS.items():
            for raw in data.get(name,[]):
                pts=points(raw,3)
                if pts is not None and abs(cv2.contourArea(pts))>120:cv2.fillPoly(local,[pts],cls)
        for item in data.get('roads',[]):
            if not isinstance(item,dict):continue
            pts=points(item.get('points'),2)
            if pts is None:continue
            try:width=float(item.get('width_m',3.5))
            except (ValueError,TypeError):width=3.5
            if not np.isfinite(width):width=3.5
            cv2.polylines(r,[pts],False,1,max(2,round(np.clip(width,1.3,9)/meters_per_px)),cv2.LINE_8)
        sl=np.s_[y0:min(h,y0+core),x0:min(w,x0+core)];inside=np.s_[y0-y:min(h,y0+core)-y,x0-x:min(w,x0+core)-x]
        result[sl]=local[inside];route[sl]=r[inside]
    log('Historische Flächennutzung und Wegenetz lokal ausgewertet.')
    return result,route>0

def dilate(mask,metres,s):
    k=max(1,round(metres/s));return cv2.dilate(mask.astype(np.uint8),cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(2*k+1,2*k+1)))>0

def photo_classes(photo,buildings,roads,water,urban_osm,meadow_osm,field_osm,forest_osm,s):
    hsv=cv2.cvtColor(photo,cv2.COLOR_RGB2HSV);lab=cv2.cvtColor(photo,cv2.COLOR_RGB2LAB)
    H,S,V=cv2.split(hsv);L,A,B=cv2.split(lab);lum=L.astype(np.float32)
    mean=cv2.blur(lum,(15,15));rough=np.sqrt(np.maximum(0,cv2.blur(lum*lum,(15,15))-mean*mean))
    green=((H>=24)&(H<=95)&(S>=28)&(A<130))|((A<123)&(B>133)&(S>24))
    density=cv2.blur(green.astype(np.float32),(11,11))
    # Urban fabric includes adjoining gardens, yards, driveways and gaps
    # between buildings, not just individual building/road polygons.
    barea=dilate(buildings,9,s)
    connected=cv2.morphologyEx(barea.astype(np.uint8),cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(round(22/s)|1,round(22/s)|1)))>0
    urban=(connected|urban_osm|(dilate(roads,4,s)&dilate(buildings,18,s)))&~water
    classes=np.full(water.shape,6,np.uint8)
    classes[(density>.52)&(mean>=96)&(rough<21)]=2
    classes[(density>.45)&(mean<145)&(rough>=13)]=4
    classes[meadow_osm]=2;classes[field_osm]=3;classes[forest_osm]=4
    classes[urban]=7;classes[roads]=5;classes[buildings]=0;classes[water]=1
    return classes,urban

def photographed_water(photo,water,buildings,roads,bridges,s):
    """Mapped water is not necessarily exposed water (culverts, decks, infill).
    Reject only strong land evidence; retain uncertain dark water and weirs."""
    hsv=cv2.cvtColor(photo,cv2.COLOR_RGB2HSV);lab=cv2.cvtColor(photo,cv2.COLOR_RGB2LAB)
    h,sat,v=cv2.split(hsv);_,a,b=cv2.split(lab)
    green=((h>=25)&(h<=85)&(sat>38)&(a<123)&(v>95))
    dense_green=cv2.blur(green.astype(np.float32),(5,5))>.72
    # Asphalt/bright concrete evidence must sit on mapped infrastructure.
    covered=buildings|roads|bridges
    return water&~dense_green&~covered

def matching_bridges(bridges,historical_bridges,semantic,water,s):
    # Compare registered footprints, not place names. Allow small raster errors.
    preserved=np.zeros_like(bridges)
    _,components,stats,_=cv2.connectedComponentsWithStats(bridges.astype(np.uint8),8)
    historic=historical_bridges|((semantic==5)&dilate(water,2,s))
    nearby=dilate(historic,1.5,s)
    for i in range(1,len(stats)):
        component=components==i
        wet=component&dilate(water,2,s)
        if not wet.any():continue
        if nearby[wet].mean()>=.80 and historic[wet].mean()>=.45 and nearby[component].mean()>=.65:
            preserved|=component&nearby
    return preserved

def difference(labels,semantic,classical,modern,urban,buildings,roads,water,unmatched,special,retained,protected,s,bridges=None,historical_bridges=None,trust_semantic_water=False,preserved_bridges=None):
    """Historical target classes dominate the entire affected land-use region."""
    target=labels.copy()
    bridges=np.zeros_like(water) if bridges is None else bridges
    historical_bridges=np.zeros_like(water) if historical_bridges is None else historical_bridges
    preserved_bridges=np.zeros_like(water) if preserved_bridges is None else preserved_bridges
    obsolete=bridges&~preserved_bridges&~historical_bridges
    retained=retained&~obsolete
    # Rebuild all modern urban fabric: unknown urban land defaults to meadow,
    # but the historically recognised roads, fields, woodland and yards win.
    infrastructure=urban|dilate(unmatched|special,3,s)|roads|buildings|bridges
    target[(target==6)&infrastructure]=2
    # A model-only river outline is an approximation; keep today's river where
    # historical evidence is ambiguous, but allow confirmed changed banks.
    old_water=target==1
    # OSM water polygons sometimes stop at bridge decks. The original
    # historical water label may fill that gap without turning real islands into water.
    historic_water_on_bridge=(bridges|(roads&dilate(water,25,s)))&(semantic==1)&~historical_bridges
    trusted_water=((semantic==1)&(classical==1)&dilate(water,14,s))|historic_water_on_bridge
    if trust_semantic_water:
        trusted_water |= semantic==1
    target[old_water&~water&~trusted_water]=6
    # Explicit historical land at today's river is only trusted when both the
    # raster and semantic map agree; otherwise do not erase a river/island edge.
    land_evidence=np.isin(semantic,[2,3,4,7])&np.isin(classical,[2,3,4,7])
    reshape_bank=water&land_evidence&dilate(~water,5,s)
    if trust_semantic_water:
        reshape_bank |= water&np.isin(semantic,[2,3,4,7])
        target[reshape_bank]=semantic[reshape_bank]
    target[water&~reshape_bank]=1
    # A mapped modern bridge is a surface above the river, not land use.
    # Require old water or modern river continuity; preserve mapped historic
    # islands/land and explicitly mapped historical bridge crossings.
    bridge_water=historic_water_on_bridge|(bridges&~historical_bridges&water&~land_evidence)
    bridge_water |= obsolete&((semantic==1)|(water&~np.isin(semantic,[2,3,4,7])))
    target[bridge_water]=1
    target[historical_bridges]=5
    # Historic roads on land are material changes even if the modern road is
    # aligned. Old routes over actual water are handled separately as bridges.
    historical_road=(target==5)&~water
    comparable=np.isin(target,[1,2,3,4,7])
    different=comparable&(target!=modern)
    # Unknown current photographic class is not automatic evidence of a change
    # in natural terrain; within infrastructure it must still be reconstructed.
    different &= (modern!=6)|infrastructure|((semantic==target)&(semantic!=6))|((target==1)&trusted_water)
    change=(different|infrastructure|historical_road|unmatched|special)&~retained
    # Natural matching water remains unchanged unless infrastructure lies on it.
    change[water&(target==1)&~(roads|buildings|special|bridges)]=False
    change|=bridge_water&~retained
    change |= obsolete&~protected
    change &= ~(protected|preserved_bridges)
    target[preserved_bridges]=5
    return target,change

