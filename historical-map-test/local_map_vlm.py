"""Semantic screening of actual historic contours plus grounded new candidates.
Coordinates returned by the VLM are hints only: original ink defines outlines.
"""
import hashlib,json,os,subprocess
from pathlib import Path
import cv2,numpy as np
from PIL import Image,ImageDraw
from shapely.geometry import Polygon,box
from shapely import make_valid
from shapely.strtree import STRtree
import pipeline as p

PROMPT='''You are interpreting an original nineteenth-century Bavarian cadastral survey map (Uraufnahme). The cyan outlines and cyan ID labels prefixed B were added by software and are NOT historical ink. Inspect the original underlying map. For each marked candidate decide if it is an actual historical building footprint. Red/brown enclosed rectilinear structures, often with a handwritten house number, are houses. Solid black architecturally shaped blocks can be churches, even without numbers. Mountains, hachures, rocky slopes, forest symbols, waterfalls, weirs, parcel boundaries, handwriting and roads are NOT buildings. Do not confuse red parcel boundaries with houses. Only keep IDs with affirmative building evidence. Reject false or uncertain candidates. Also find any clearly evidenced missed buildings and give tight bounding boxes. Mark only clearly identifiable woodland areas (not mountain hachures) with rough polygons. All coordinates are normalized integer 0..1000 relative to the entire image, x first, y second. Return ONLY compact JSON: {"keep":[1,2],"reject":[3],"new":[[x1,y1,x2,y2]],"forest":[[[x,y],[x,y],[x,y]]]} . Use empty lists if none. No explanation, no markdown. Do not include an already numbered object in new. IDs are the numbers after B, not the historical house numbers.'''

def parts(g):
    if g.is_empty:return []
    if g.geom_type=='Polygon':return [g]
    return [q for sub in getattr(g,'geoms',[]) for q in parts(sub)]

def from_px(points):
    return make_valid(Polygon([p.GRID*(float(x)+.5,float(y)+.5) for x,y in points]))

def normalized_bbox(raw,w,h):
    if not isinstance(raw,list) or len(raw)!=4:return None
    try: x1,y1,x2,y2=[float(v) for v in raw]
    except (ValueError,TypeError):return None
    if not 0<=x1<x2<=1000 or not 0<=y1<y2<=1000:return None
    return (x1*w/1000,y1*h/1000,x2*w/1000,y2*h/1000)

def refine(image,b):
    """Recover actual outline within a Qwen bounding box. Never emit the box itself."""
    h,w=image.shape[:2];x1,y1,x2,y2=b
    bw,bh=x2-x1,y2-y1
    if min(bw,bh)<5 or max(bw,bh)>150:return None
    x,y=max(0,int(x1)-5),max(0,int(y1)-5);xx,yy=min(w,int(x2)+6),min(h,int(y2)+6)
    crop=image[y:yy,x:xx]
    L,A,B=[c.astype(np.float32) for c in cv2.split(cv2.cvtColor(crop,cv2.COLOR_RGB2LAB))]
    red=(A>134)&((A-128)>(B-128)*.27)&(L<225)
    black=(L<112)&(A<145)
    wanted=box(x1,y1,x2,y2);best=None;score=0.
    masks=[black.astype(np.uint8),red.astype(np.uint8)]
    for source in (red,red|(L<130)):
        closed=cv2.morphologyEx(source.astype(np.uint8),cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
        _,cc,st,_=cv2.connectedComponentsWithStats(1-closed,8)
        for k in range(1,len(st)):
            a,b,c,d,area=st[k]
            if a>0 and b>0 and a+c<crop.shape[1] and b+d<crop.shape[0] and area>25:masks.append((cc==k).astype(np.uint8))
    for m in masks:
        for c in cv2.findContours(m,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)[0]:
            area=cv2.contourArea(c)
            if area<30:continue
            rw,rh=cv2.minAreaRect(c)[1]
            if min(rw,rh)<4 or area/max(1,rw*rh)<.42:continue
            simp=cv2.approxPolyDP(c,1.1,True)[:,0,:]+[x,y]
            if len(simp)<3 or len(simp)>18:continue
            q=make_valid(Polygon(simp))
            if q.is_empty or q.area<30:continue
            overlap=q.intersection(wanted).area/q.union(wanted).area
            if overlap>score and overlap>.37:best=simp;score=overlap
    return best

def screen(image,candidates,modern,terrain,water,folder,log):
    cache=Path(folder)/'qwen-grounding';cache.mkdir(parents=True,exist_ok=True)
    h,w=image.shape[:2];core=512;pad=72
    centres=[(~p.GRID)*(g.centroid.x,g.centroid.y) for _,g in candidates]
    tiles=[];pending=[]
    for y0 in range(0,h,core):
        for x0 in range(0,w,core):
            x,y=max(0,x0-pad),max(0,y0-pad);x2,y2=min(w,x0+core+pad),min(h,y0+core+pad)
            src=image[y:y2,x:x2]; ids=[i for i,(cx,cy) in enumerate(centres) if x0<=cx<min(w,x0+core) and y0<=cy<min(h,y0+core)]
            im=Image.fromarray(src);draw=ImageDraw.Draw(im)
            for i in ids:
                g=candidates[i][1]
                for part in parts(g):
                    pts=[((~p.GRID)*(a,b)) for a,b in part.exterior.coords];pts=[(a-x,b-y) for a,b in pts]
                    draw.line(pts,fill='#00d7e8',width=1)
                cx,cy=centres[i];label='B'+str(i+1);at=(max(0,cx-x-8),max(0,cy-y-13))
                draw.text(at,label,fill='#003b54',stroke_width=1,stroke_fill='#e4ffff')
            prompt=PROMPT+' Candidate IDs on this tile: '+','.join(str(i+1) for i in ids)+'.'
            key=hashlib.sha256(im.tobytes()+prompt.encode()+b'qwen3vl8b-q4-v6').hexdigest()[:20]
            inp=cache/(key+'.png');out=cache/(key+'.json')
            if not out.exists():
                im.save(inp);pending.append({'image':str(inp),'output':str(out),'prompt':prompt})
            tiles.append((x0,y0,x,y,x2,y2,ids,out))
    if pending:
        jobfile=cache/'jobs.json';jobfile.write_text(json.dumps(pending),encoding='utf-8')
        worker=Path(__file__).with_name('local_vlm_worker.py')
        python=os.getenv('FACIDRA_VLM_PYTHON',str(Path(__file__).parent/'.venv-vlm/bin/python'))
        subprocess.run([python,str(worker),str(jobfile)],check=True)
    accepted=set();new=[];forest=np.zeros((h,w),np.uint8)
    modern_tree=STRtree([b['poly'] for b in modern]) if modern else None
    for x0,y0,x,y,x2,y2,ids,out in tiles:
        data=json.loads(out.read_text());allowed=set(ids)
        for raw in data.get('keep',[]):
            try:i=int(str(raw).removeprefix('B'))-1
            except (ValueError,TypeError):continue
            if i in allowed:accepted.add(i)
        tw,th=x2-x,y2-y
        for raw in data.get('new',[]):
            b=normalized_bbox(raw,tw,th)
            if b is None:continue
            cx,cy=x+(b[0]+b[2])/2,y+(b[1]+b[3])/2
            if not (x0<=cx<min(w,x0+core) and y0<=cy<min(h,y0+core)):continue
            pts=refine(image[y:y2,x:x2],b)
            if pts is None:continue
            pts=pts+np.array([x,y]);g=from_px(pts)
            for q in parts(g):
                if 7<=q.area<=2000:new.append((.70,q))
        for raw in data.get('forest',[]):
            try:
                arr=np.array(raw,dtype=float)
                if arr.ndim!=2 or arr.shape[1]!=2 or not 3<=len(arr)<=80 or not np.isfinite(arr).all() or (arr<0).any() or (arr>1000).any():continue
                poly=np.round(arr*np.array([tw,th])/1000+[x,y]).astype(np.int32)
                local=np.zeros((h,w),np.uint8);cv2.fillPoly(local,[poly],1)
                sl=np.s_[y0:min(h,y0+core),x0:min(w,x0+core)];forest[sl]|=local[sl]
            except (ValueError,TypeError):continue
    keep=[]
    for i,(score,g) in enumerate(candidates):
        # Preserve a strongly supported black church or independently matching
        # historic outline if the language model omitted its ID.
        match=False
        if modern_tree is not None and score>=.53:
            for j in modern_tree.query(g):
                m=modern[int(j)]['poly'];inter=g.intersection(m).area
                if inter/max(1,g.union(m).area)>.42:match=True;break
        if i in accepted or match:keep.append((score,g))
    for score,g in new:
        if any(g.intersection(q).area/min(g.area,q.area)>.48 for _,q in keep if q.intersects(g)):continue
        # No new objects on water, and no new uncorroborated marks on steep slopes.
        x,y=(~p.GRID)*(g.centroid.x,g.centroid.y);r,c=int(np.clip(y,2,h-3)),int(np.clip(x,2,w-3))
        slope=np.hypot((terrain[r+2,c]-terrain[r-2,c])/(4*p.SIZE_M/p.N),(terrain[r,c+2]-terrain[r,c-2])/(4*p.SIZE_M/p.N))
        if water[r,c] or slope>.40:continue
        keep.append((score,g))
    log(f'Qwen: {len(keep)} Gebäude mit visueller oder unabhängiger Grundriss-Evidenz, vorher {len(candidates)}.')
    return keep,forest.astype(bool)
