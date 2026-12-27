"""Recover cadastral geometry from real scan pixels, not Gemini vertices.

Scan geometry is recovered independently of Gemini. Saved AI polygons are
used only to transfer sufficiently corroborated printed labels.
No AI calls; no image generation; no change to ground or buildings.
"""
import argparse, hashlib, math
from pathlib import Path
import cv2
import numpy as np
from PIL import Image
from shapely.geometry import Polygon
from shapely.strtree import STRtree

VERSION=2

def proposals(raw,refined,bbox,digest):
    result=[]
    for data in (refined,raw):
        if data.get("bbox")!=bbox or data.get("source_sha256")!=digest:continue
        for item in data.get("parcels",[]):
            try:
                g=Polygon(item["boundary"],item.get("holes",[]))
                if not g.is_valid or g.area<=0 or not all(0<=v<=1000 for v in g.bounds):continue
                result.append((g,item))
            except (TypeError,ValueError,KeyError):continue
    return result

def _long_ink(ink):
    # Isolate extended strokes from handwriting, hill hachures and dots.
    out=np.zeros_like(ink)
    for angle in range(0,180,15):
        kernel=np.zeros((11,11),np.uint8)
        rad=math.radians(angle);dx=round(4*math.cos(rad));dy=round(4*math.sin(rad))
        cv2.line(kernel,(5-dx,5-dy),(5+dx,5+dy),1,1)
        out|=cv2.morphologyEx(ink,cv2.MORPH_OPEN,kernel)
    return cv2.dilate(out,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(3,3)))

def _regions(rgb,size_m,items,nonparcel=None):
    """Use a full-map barrier image, so OCR window seams have no geometric role."""
    h,w=rgb.shape[:2]
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    # Illumination-independent local ink contrast, including sepia/red strokes.
    background=cv2.morphologyEx(gray,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(15,15)))
    contrast=cv2.subtract(background,gray)
    min_area=max(24,math.ceil(3*w*h/(size_m*size_m)))
    px_per_m=w/size_m
    independent_min=120*px_per_m**2
    geoms=[g for g,_ in items];index=STRtree(geoms)
    matches=[]
    # Multiple barrier hypotheses recover faded and interrupted property lines.
    passes=((19,3,False),(13,3,False),(19,5,False),(10,5,False),(13,7,False),(12,5,True),(10,7,True))
    for pass_no,(threshold,closing,directional) in enumerate(passes,1):
        print(f'Kartenlinien {pass_no}/{len(passes)} …',flush=True)
        ink=(contrast>=threshold).astype(np.uint8)
        # Discard isolated specks, but retain connected line work.
        _,il,ist,_=cv2.connectedComponentsWithStats(ink,connectivity=8)
        ink=(ist[il,cv2.CC_STAT_AREA]>=5).astype(np.uint8)*ink
        linework=_long_ink(ink) if directional else ink
        barrier=cv2.morphologyEx(linework,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(closing,closing)))
        # Every region is derived from the image, never from a model's vertices.
        n,labels,stats,_=cv2.connectedComponentsWithStats(1-barrier,connectivity=8)
        dist,nearest=cv2.distanceTransformWithLabels(barrier,cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_CCOMP)
        ink_distance=cv2.distanceTransform(1-ink,cv2.DIST_L2,5)
        for i in range(1,n):
            x,y,rw,rh,area=map(int,stats[i])
            if area<min_area or rw<4 or rh<4:continue
            local=labels[y:y+rh,x:x+rw]==i
            yy,xx=np.unravel_index(local.argmax(),local.shape)
            lab=nearest[y+yy,x+xx]
            a,b,c,d=max(0,x-5),max(0,y-5),min(w,x+rw+5),min(h,y+rh+5)
            # Extend each interior up to the nearest ink centerline, not through
            # adjacent cells. Pixels are never assigned to multiple regions.
            cell=((nearest[b:d,a:c]==lab)&(dist[b:d,a:c]<=3.5)).astype(np.uint8)
            contours,_=cv2.findContours(cell,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_NONE)
            if not contours:continue
            contour=max(contours,key=cv2.contourArea)
            if cv2.contourArea(contour)<min_area:continue
            coords=contour[:,0,:]+np.array([a,b])
            px,py=coords.T
            on_frame=(px<=1)|(py<=1)|(px>=w-2)|(py>=h-2)
            observed=~on_frame
            if observed.sum()<12:continue
            # Check against ORIGINAL ink, not artificially closed gaps.
            evidence=ink_distance[py,px]
            supported=float(np.mean(evidence[observed]<=1.8))
            if supported<.92:continue
            # Only bridge tiny breaks (at most a few source pixels).
            missing=observed&(evidence>2.2)
            if missing.any():
                run=longest=0
                for m in np.concatenate((missing,missing)):
                    run=run+1 if m else 0;longest=max(longest,run)
                    if longest>max(7,closing+3):break
                if longest>max(7,closing+3):continue
            # Subpixel simplification removes raster stairs without replacing
            # irregular cadastral geometry with ideal rectangles.
            contour_area=cv2.contourArea(contour)
            solidity=contour_area/max(1,cv2.contourArea(cv2.convexHull(contour)))
            narrow=min(cv2.minAreaRect(contour)[1])
            outline_length=cv2.arcLength(contour,True)
            contour=cv2.approxPolyDP(contour,.55,True)[:,0,:]+np.array([a,b])
            ring=[[(float(x)+.5)*1000/w,(float(y)+.5)*1000/h] for x,y in contour]
            if len(ring)<3:continue
            g=Polygon(ring)
            if not g.is_valid or g.area<=0:continue
            hits=[]
            for j in index.query(g):
                j=int(j);q=geoms[j]
                overlap=g.intersection(q).area
                coverage=overlap/g.area;agreement=overlap/q.area
                iou=overlap/(g.area+q.area-overlap)
                # A rough proposal spanning several parcels cannot nominate a
                # single one; conversely a tiny label inside a field is rejected.
                if coverage<.60 or agreement<.60 or iou<.46:continue
                hits.append((iou,j))
            hits.sort(reverse=True)
            iou,j=hits[0] if hits else (0,None)
            # Map-first: a genuine enclosed region can be accepted independently.
            # Unmatched cells are held to geometric quality and semantic checks
            # to avoid tiny lettering loops, building roofs, streams and roads.
            if not hits:
                if supported<.94 or contour_area<max(independent_min,min_area) or narrow<max(8,5*px_per_m) or solidity<.68:continue
                if area/max(1,contour_area)<.48 or outline_length**2/max(1,contour_area)>115:continue
                if nonparcel is not None and float(nonparcel[y:y+rh,x:x+rw][local].mean())>.25:continue
            # A number needs strong mutual overlap, even when geometry is valid.
            reliable=[]
            for score,k in hits:
                q=geoms[k];overlap=g.intersection(q).area
                if overlap/g.area>=.68 and overlap/q.area>=.68 and score>=iou-.12:
                    reliable.append(k)
            readings={str(items[k][1].get("number") or "").strip() for k in reliable}
            readings.discard("")
            # Small enclosed symbols need corroboration by a printed parcel number.
            if not readings and contour_area<independent_min:continue
            # Unnumbered independent cells need extended line evidence, not just enclosed ink glyphs.
            if not hits and (supported<.97 or contour_area<2*independent_min):continue
            if not readings and nonparcel is not None and float(nonparcel[y:y+rh,x:x+rw][local].mean())>.25:continue
            item=items[reliable[0]][1] if reliable else {}
            clean={k:item[k] for k in ("house_number","association_evidence") if item.get(k) and len(readings)<=1}
            number=next(iter(readings)) if len(readings)==1 else ""
            clean.update(number=number,boundary=[[round(x,6),round(y,6)] for x,y in g.exterior.coords],
                holes=[],open_at_edge=bool(on_frame.any()),seam_uncertain=False,
                boundary_uncertain=not reliable or closing>3 or supported<.96,ocr_number_conflict=len(readings)>1,
                boundary_source="original-ink",ink_support=round(supported,3),ocr_matched=bool(reliable))
            # Prioritize geometry; OCR boosts confidence, but cannot create a
            # boundary or suppress all independently recognized neighboring plots.
            score=.55*supported+.18*solidity+.32*iou+.08*math.log1p(contour_area/max(1,independent_min))-.015*(closing-3)-(.025 if directional else 0)
            matches.append((score,g,clean))
    # Prefer the strongest original-ink observation, not a model-drawn union.
    # No trimming/intersection to manufacture new parcel edges.
    matches.sort(key=lambda t:t[0],reverse=True)
    accepted=[]
    if not matches:return []
    match_index=STRtree([g for _,g,_ in matches]);used=set()
    for i,(_,g,item) in enumerate(matches):
        if i in used:continue
        accepted.append(item)
        for j in match_index.query(g):
            j=int(j)
            if j<=i or j in used:continue
            q=matches[j][1]
            if g.intersection(q).area>max(.000001,.035*min(g.area,q.area)):used.add(j)
    return accepted

def verify(path,source,meta,write_json,read):
    path=Path(path);source=Path(source)
    raw=read(path/"parcel-annotations.json") if (path/"parcel-annotations.json").exists() else {}
    refined=read(path/"parcel-refined.json") if (path/"parcel-refined.json").exists() else {}
    digest=hashlib.sha256(source.read_bytes()).hexdigest()
    items=proposals(raw,refined,meta["bbox"],digest)
    if not items:print("Keine gespeicherten KI-Lesungen. Flurstücke werden ohne Nummern erkannt.",flush=True)
    print(f"Prüfe {len(items)} vorhandene Flurvorschläge an den Original-Kartenlinien (lokal) …",flush=True)
    rgb=np.array(Image.open(source).convert("RGB"))
    nonparcel=None
    # The semantic mask is registered; undo its known global offset so it
    # aligns with the unmodified scan. Only use it to reject overwhelmingly
    # non-parcel independent candidates, never to draw or adjust their outline.
    if (path/"mask.png").exists():
        mask=np.array(Image.open(path/"mask.png").convert("RGB"))
        h,w=rgb.shape[:2];mask=cv2.resize(mask,(w,h),interpolation=cv2.INTER_NEAREST)
        dx,dy=meta.get("shift_m",[0,0]);size=float(meta["size_m"])
        bad=np.all(mask==[0,0,0],axis=2)|np.all(mask==[0,0,255],axis=2)|np.all(mask==[139,69,19],axis=2)
        nonparcel=cv2.warpAffine(bad.astype(np.uint8),np.float32([[1,0,-dx*w/size],[0,1,dy*h/size]]),(w,h),flags=cv2.INTER_NEAREST,borderValue=0)
    result=_regions(rgb,float(meta["size_m"]),items,nonparcel)
    # Keep raw/refined predictions for comparison and later reprocessing, even
    # when zero boundaries are trustworthy. Never silently fall back to them.
    write_json(path/"parcel-verified.json",{"bbox":meta["bbox"],"source_sha256":digest,"version":VERSION,
        "parcels":result,"proposal_count":len(items),"independent_count":sum(not p["ocr_matched"] for p in result),"grid":refined.get("grid"),"wide_overlap":refined.get("wide_overlap")})
    print(f"{len(result)} Flurstücke aus Kartenlinien, davon {sum(not p['ocr_matched'] for p in result)} unabhängig von Gemini. {sum(bool(p['number']) for p in result)} mit Nummer. Keine API-Kosten.",flush=True)
    return result

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.parse_args()
    from reconstruction import OUT,SOURCE,write_json
    from historical_details import read,build_details
    if not (OUT/"scene.json").exists():raise SystemExit("Zuerst die Rekonstruktion dieses Ortes abschließen.")
    verify(OUT,SOURCE/"historic.png",read(OUT/"manifest.json"),write_json,read)
    write_json(OUT/"details.json",build_details(OUT))

if __name__=="__main__":main()
