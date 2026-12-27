"""Recover cadastral geometry from real scan pixels, not Gemini vertices.

Conservative by design: Gemini polygons nominate a parcel and its printed
number. Only an independently closed, ink-supported region can become a plot.
No AI calls; no image generation; no change to ground or buildings.
"""
import argparse, hashlib, math
from pathlib import Path
import cv2
import numpy as np
from PIL import Image
from shapely.geometry import Polygon
from shapely.strtree import STRtree

VERSION=1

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

def _regions(rgb,size_m,items):
    """Use a full-map barrier image, so OCR window seams have no geometric role."""
    h,w=rgb.shape[:2]
    gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
    # Illumination-independent local ink contrast, including sepia/red strokes.
    background=cv2.morphologyEx(gray,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(15,15)))
    contrast=cv2.subtract(background,gray)
    min_area=max(24,math.ceil(3*w*h/(size_m*size_m)))
    geoms=[g for g,_ in items];index=STRtree(geoms)
    matches=[]
    for threshold,closing in ((19,3),(13,3),(19,5)):
        ink=(contrast>=threshold).astype(np.uint8)
        # Discard isolated specks, but retain connected line work.
        _,il,ist,_=cv2.connectedComponentsWithStats(ink,connectivity=8)
        ink=(ist[il,cv2.CC_STAT_AREA]>=5).astype(np.uint8)*ink
        barrier=cv2.morphologyEx(ink,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(closing,closing)))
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
            a,b,c,d=max(0,x-3),max(0,y-3),min(w,x+rw+3),min(h,y+rh+3)
            # Extend each interior up to the nearest ink centerline, not through
            # adjacent cells. Pixels are never assigned to multiple regions.
            cell=((nearest[b:d,a:c]==lab)&(dist[b:d,a:c]<=2.6)).astype(np.uint8)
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
            if supported<.90:continue
            # Only bridge tiny breaks (at most a few source pixels).
            missing=observed&(evidence>2.2)
            if missing.any():
                run=longest=0
                for m in np.concatenate((missing,missing)):
                    run=run+1 if m else 0;longest=max(longest,run)
                    if longest>max(5,closing+2):break
                if longest>max(5,closing+2):continue
            # Subpixel simplification removes raster stairs without replacing
            # irregular cadastral geometry with ideal rectangles.
            contour=cv2.approxPolyDP(contour,.65,True)[:,0,:]+np.array([a,b])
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
                if coverage<.70 or agreement<.70 or iou<.58:continue
                hits.append((iou,j))
            if not hits:continue
            hits.sort(reverse=True);iou,j=hits[0]
            # Multiple OCR transcriptions for the same real cell: preserve a
            # number only when the plausible readings agree.
            readings={str(items[k][1].get("number") or "").strip() for score,k in hits if score>=iou-.12}
            readings.discard("")
            item=items[j][1]
            clean={k:item[k] for k in ("house_number","association_evidence") if item.get(k) and len(readings)<=1}
            number=next(iter(readings)) if len(readings)==1 else ""
            clean.update(number=number,boundary=[[round(x,6),round(y,6)] for x,y in g.exterior.coords],
                holes=[],open_at_edge=bool(on_frame.any()),seam_uncertain=False,
                boundary_uncertain=closing>3 or supported<.96,ocr_number_conflict=len(readings)>1,
                boundary_source="original-ink",ink_support=round(supported,3))
            matches.append((iou+.20*supported-.025*(closing-3),g,clean))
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
            if g.intersection(q).area>max(.000001,.005*min(g.area,q.area)):used.add(j)
    return accepted

def verify(path,source,meta,write_json,read):
    path=Path(path);source=Path(source)
    raw=read(path/"parcel-annotations.json") if (path/"parcel-annotations.json").exists() else {}
    refined=read(path/"parcel-refined.json") if (path/"parcel-refined.json").exists() else {}
    digest=hashlib.sha256(source.read_bytes()).hexdigest()
    items=proposals(raw,refined,meta["bbox"],digest)
    if not items:raise SystemExit("Keine zum Originalscan passenden gespeicherten Flurvorschläge. Zuerst Gemini-Flurerkennung ausführen.")
    print(f"Prüfe {len(items)} vorhandene Flurvorschläge an den Original-Kartenlinien (lokal) …",flush=True)
    rgb=np.array(Image.open(source).convert("RGB"))
    result=_regions(rgb,float(meta["size_m"]),items)
    # Keep raw/refined predictions for comparison and later reprocessing, even
    # when zero boundaries are trustworthy. Never silently fall back to them.
    write_json(path/"parcel-verified.json",{"bbox":meta["bbox"],"source_sha256":digest,"version":VERSION,
        "parcels":result,"proposal_count":len(items),"grid":refined.get("grid"),"wide_overlap":refined.get("wide_overlap")})
    print(f"{len(result)} Flurstücke mit belegten Kartenlinien; unbestätigte KI-Konturen ausgeblendet. Keine API-Kosten.",flush=True)
    return result

def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.parse_args()
    from reconstruction import OUT,SOURCE,write_json
    from historical_details import read,build_details
    if not (OUT/"scene.json").exists():raise SystemExit("Zuerst die Rekonstruktion dieses Ortes abschließen.")
    verify(OUT,SOURCE/"historic.png",read(OUT/"manifest.json"),write_json,read)
    write_json(OUT/"details.json",build_details(OUT))

if __name__=="__main__":main()
