"""Special historical features. Semantic IDs are stable; no additional AI calls."""
import cv2,numpy as np
from shapely.geometry import shape, Point
from shapely.ops import unary_union
from shapely import make_valid
from rasterio.features import shapes,rasterize

CHURCH,CEMETERY,WOOD,STONE,ECONOMY,RUIN,TOWER=10,11,12,13,14,15,16
WELL=17
KITCHEN_GARDEN=18
BRIDGES=(7,WOOD,STONE)
SPECIAL_COLORS={KITCHEN_GARDEN:(164,198,57),WELL:(255,102,204),RUIN:(102,51,153),TOWER:(0,200,255),ECONOMY:(212,0,0),CHURCH:(64,64,64),CEMETERY:(0,166,166),WOOD:(192,96,32),STONE:(112,128,224),7:(255,128,0)}
def parts(g):
    if g.is_empty:return []
    if g.geom_type=="Polygon":return [g]
    return [p for q in getattr(g,"geoms",[]) for p in parts(q)]
def polygons(mask,grid,minimum=2):
    if not mask.any():return []
    result=[]
    for gm,_ in shapes(mask.astype(np.uint8),mask=mask,transform=grid):
        for g in parts(make_valid(shape(gm))):
            if g.area>=minimum:result.extend(parts(g.simplify(.3,preserve_topology=True)))
    return result

def church_kind(g,churches,cemeteries):
    if not any(g.intersection(q).area>=.40*g.area for q in churches):return None
    return "cemetery_chapel" if any(g.distance(q)<=5 for q in cemeteries) else "church"

def decorations(ids,grid,bounds,preserved,modern_water,modern_cemetery,building_mask,s):
    """Vectorize bridge footprints and burial grounds, and infer water beneath new decks."""
    cemetery=polygons(ids==CEMETERY,grid,20)
    water=ids==1
    distance=cv2.distanceTransform((~water).astype(np.uint8),cv2.DIST_L2,5)*s
    wet=water|modern_water
    under=np.zeros_like(water);bridges=[]
    def ring(poly):
        cx=(bounds[0]+bounds[2])/2;cy=(bounds[1]+bounds[3])/2
        return [[round(x-cx,3),round(cy-y,3)] for x,y in list(poly.coords)[:-1]]
    def raster(g):return rasterize([(g,1)],out_shape=ids.shape,transform=grid,dtype="uint8")>0
    for code,kind in [(WOOD,"wood"),(STONE,"stone"),(7,"unknown")]:
        for g in polygons(ids==code,grid,3):
            m=raster(g)
            if not m.any():continue
            rect=g.minimum_rotated_rectangle
            if rect.geom_type!="Polygon":continue
            edges=np.diff(np.asarray(rect.exterior.coords),axis=0);lengths=np.linalg.norm(edges,axis=1)
            width,length=float(lengths.min()),float(lengths.max())
            if width<.65 or length<2 or length>180 or width>35:continue
            nearby=(distance<=max(2.5,min(width*.75+1,8)))|modern_water
            crossing=m&nearby
            if crossing.sum()<max(2,m.sum()*.12):continue
            keep=kind!="wood" and (preserved&m).sum()/m.sum()>=.45
            if kind=='stone' or (not keep and kind!='unknown'):under|=crossing
            axis=edges[int(lengths.argmax())]/max(length,.001)
            # Convert UTM axis to scene X/Z coordinates.
            bridges.append({"ring":ring(g.exterior),"holes":[ring(r) for r in g.interiors],"kind":kind,"preserved":bool(keep),"axis":[float(axis[0]),float(-axis[1])],"length":round(length,2),"width":round(width,2)})
    cemeteries=[]
    for g in cemetery:
        mask=raster(g);existing=bool(mask.any() and (mask&modern_cemetery).sum()/mask.sum()>.60)
        # Sparse illustrative positions, never pretend these are identified individual graves.
        pts=[]
        if not existing:
            x0,y0,x1,y1=g.bounds;step=max(3.2,(g.area/100)**.5)
            inner=g.buffer(-1.3)
            for x in np.arange(x0+step/2,x1,step):
                for y in np.arange(y0+step/2,y1,step):
                    if len(pts)>=100:break
                    q=Point(x,y)
                    if not inner.contains(q):continue
                    col,row=~grid*(x,y);i,j=int(row),int(col)
                    if 0<=i<ids.shape[0] and 0<=j<ids.shape[1] and not building_mask[i,j]:
                        pts.append([round(x-(bounds[0]+bounds[2])/2,3),round((bounds[1]+bounds[3])/2-y,3)])
                if len(pts)>=100:break
        cemeteries.append({"ring":ring(g.exterior),"holes":[ring(r) for r in g.interiors],"grave_markers":pts,"modern_match":existing})
    return bridges,cemeteries,under

def bank_relief(water,buildings,bridges,s,grid_n=257):
    """Only raise dry banks, zero at water and outside a narrow band. Never dig terrain."""
    if not water.any():return []
    d=cv2.distanceTransform((~water).astype(np.uint8),cv2.DIST_L2,5)*s
    # Smooth ramp from shore to a low shoulder, then blend back into DGM.
    smooth=lambda a: a*a*(3-2*a)
    up=smooth(np.clip(d/2.5,0,1));down=1-smooth(np.clip((d-4)/5,0,1))
    delta=.75*up*down
    protected=(buildings|bridges).astype(np.uint8)
    protected=cv2.dilate(protected,np.ones((max(3,round(2/s)|1),)*2,np.uint8))>0
    delta[water|protected]=0
    h=cv2.resize(delta,(grid_n,grid_n),interpolation=cv2.INTER_AREA)
    h[cv2.resize((water|protected).astype(np.uint8),(grid_n,grid_n),interpolation=cv2.INTER_NEAREST)>0]=0
    h[:1,:]=h[-1:,:]=h[:,:1]=h[:,-1:]=0
    return [[int(i),round(float(v),3)] for i,v in enumerate(h.ravel()) if v>=.025]

def field_regions(mask,grid,bounds,minimum=18,tolerance=.65,limit=500):
    """Compact scene-local historical arable polygons, including holes."""
    cx=(bounds[0]+bounds[2])/2;cy=(bounds[1]+bounds[3])/2
    def ring(r):
        return [[round(x-cx,2),round(cy-y,2)] for x,y in list(r.coords)[:-1]]
    fields=[]
    for g in sorted(polygons(mask,grid,minimum),key=lambda q:q.area,reverse=True)[:limit]:
        for q in parts(g.simplify(tolerance,preserve_topology=True)):
            if q.area>=minimum:fields.append({"ring":ring(q.exterior),"holes":[ring(h) for h in q.interiors],"area_m2":round(q.area,1)})
    return fields

def fields_from_saved_mask(path,meta):
    """Upgrade published cached scenes without Gemini or PatchMatch."""
    from PIL import Image
    from rasterio.transform import from_bounds
    if not (path/"mask.png").exists():return []
    a=np.asarray(Image.open(path/"mask.png").convert("RGB"))
    return field_regions(np.all(a==(255,255,0),axis=2),from_bounds(*meta["bbox"],a.shape[1],a.shape[0]),meta["bbox"])
