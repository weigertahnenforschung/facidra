"""Reconcile overlapping cadastral OCR windows without new AI calls.

Coordinates are normalized to the whole map (0..1). Tile-cut edges are
tracked separately from actual outer map boundaries. Ambiguity is retained,
not converted into an assertion of an exact cadastral boundary.
"""
from shapely.geometry import Polygon, LineString, box
from shapely.ops import unary_union
from shapely import make_valid

def polygons(g):
    if g.geom_type=="Polygon":
        return [g] if not g.is_empty else []
    return [p for child in getattr(g,"geoms",[]) for p in polygons(child)]

def number(item):
    return "".join(str(item.get("number") or "").lower().split()).strip(".")

def cut_edges(g,bounds,size):
    a,b,c,d=bounds
    eps=2.3/size
    edges=[]
    for internal,line in [
        (a>0,LineString([(a,b),(a,d)])),(c<1,LineString([(c,b),(c,d)])),
        (b>0,LineString([(a,b),(c,b)])),(d<1,LineString([(a,d),(c,d)]))]:
        if not internal:continue
        cut=g.boundary.intersection(line.buffer(eps,cap_style=2))
        if cut.length>=max(2.5/size,eps*1.1):edges.append(cut)
    return edges

def candidate(g,item,bounds,core,tile,size):
    cuts=cut_edges(g,bounds,size)
    # A model open-at-edge flag alone isn't enough to identify an internal seam.
    outer=g.boundary.intersection(box(0,0,1,1).boundary.buffer(2.3/size)).length>2/size
    rep=g.representative_point()
    return {"g":g,"item":dict(item),"cuts":cuts,"tiles":{tile},
            "core":core.covers(rep),"outer":outer,"old":False,
            "uncertain":bool(item.get("open_at_edge")) and not cuts and not outer}

def quality(c):
    return (not c["old"],not c["cuts"],not c["uncertain"],c["core"],bool(number(c["item"])))

def compatible(a,b):
    na,nb=number(a["item"]),number(b["item"])
    return not na or not nb or na==nb

def merge_metadata(a,b):
    ia,ib=a["item"],b["item"]
    item=dict(ia)
    for k in ("number","house_number","association_evidence"):
        if not item.get(k) and ib.get(k):item[k]=ib[k]
    # Explicit contradictory references do not survive reconciliation.
    if ia.get("house_number") and ib.get("house_number") and ia["house_number"]!=ib["house_number"]:
        item.pop("house_number",None);item.pop("association_evidence",None)
    return item

def seam_supported(a,b,size):
    # A cut must be covered by the other observation, which must extend
    # beyond that edge. Merely touching or sharing a printed number is not enough.
    if not a["cuts"] or a["tiles"] & b["tiles"]:return False
    h=b["g"]
    eps=1.5/size
    for edge in a["cuts"]:
        if edge.length and edge.intersection(h.buffer(eps)).length/edge.length>=.55:
            if edge.intersection(h.buffer(-eps)).length/edge.length>=.25:return True
    return False

def stitched(c,d,size):
    a,b=c["g"],d["g"]
    union=a.union(b)
    if union.geom_type!="Polygon":return None
    # Remove tiny zig-zags introduced by almost coincident hand-traced edges.
    # No large morphological closing: that would invent land.
    union=union.simplify(.35/size,preserve_topology=True)
    if union.geom_type!="Polygon":return None
    cuts=[]
    for cut in c["cuts"]+d["cuts"]:
        remaining=cut.intersection(union.boundary.buffer(1.7/size))
        if remaining.length>max(2/size,.28*cut.length):cuts.append(remaining)
    return {"g":union,"item":merge_metadata(c,d),"cuts":cuts,
            "tiles":c["tiles"]|d["tiles"],"core":c["core"] or d["core"],
            "outer":c["outer"] or d["outer"],"old":False,
            "uncertain":c["uncertain"] or d["uncertain"]}

def stitch(candidates,old,size):
    # Prefer full contours from the center of a crop. Smaller complete plots
    # take priority over broad low-detail contours covering multiple plots.
    pending=sorted(candidates,key=lambda c:(quality(c),-c["g"].area),reverse=True)
    reconciled=[]
    for current in pending:
        dropped=False
        while True:
            hit=False
            for i,prior in enumerate(reconciled):
                g,h=current["g"],prior["g"]
                inter=g.intersection(h).area
                if inter<=0:continue
                small=inter/min(g.area,h.area)
                iou=inter/(g.area+h.area-inter)
                same=number(current["item"]) and number(current["item"])==number(prior["item"])
                # If a full observation covers a clipped one, use the full
                # observation instead of growing its outline by a noisy union.
                if compatible(current,prior) and ((iou>=.55) or (small>=.88 and same)):
                    better=max((prior,current),key=lambda c:(quality(c),c["g"].area if c["cuts"] else -c["g"].area))
                    other=current if better is prior else prior
                    if not better["cuts"] or small>=.96:
                        better={**better,"item":merge_metadata(better,other)}
                        reconciled[i]=better;dropped=True;hit=False;break
                # Stitch different windows only when their shared area and
                # actual cut edges corroborate the continuation.
                cross=seam_supported(current,prior,size) or seam_supported(prior,current,size)
                if compatible(current,prior) and cross and small>= (.10 if same else .25):
                    joined=stitched(prior,current,size)
                    if joined is not None:
                        reconciled.pop(i);current=joined;hit=True;break
                # Nearly identical polygons with different OCR numbers are
                # duplicate geometry; keep the strongest observation and flag
                # the disagreement rather than draw both.
                if iou>=.72:
                    better=max((prior,current),key=lambda c:quality(c))
                    if not compatible(prior,current):better={**better,"uncertain":True}
                    reconciled[i]=better;dropped=True;hit=False;break
            if dropped or not hit:break
        if not dropped:reconciled.append(current)
    # Old whole-map predictions are only a fallback in genuinely empty areas.
    for item in old:
        try:
            g=Polygon([(x/1000,y/1000) for x,y in item["boundary"]])
            if not g.is_valid or g.area*size*size<3:continue
            if all(g.intersection(c["g"]).area/min(g.area,c["g"].area)<.12 for c in reconciled):
                reconciled.append({"g":g,"item":dict(item),"cuts":[],"tiles":set(),"core":False,
                    "outer":g.boundary.intersects(box(0,0,1,1).boundary),"old":True,"uncertain":True})
        except (TypeError,ValueError,KeyError):continue
    # Produce a non-overlapping subdivision, using only observed geometry.
    # Resolve residual conflicts using higher-quality contours, do not fill gaps.
    accepted=[];occupied=Polygon()
    for c in sorted(reconciled,key=lambda c:(quality(c),-c["g"].area),reverse=True):
        g=c["g"];remaining=g.difference(occupied)
        pieces=sorted(polygons(remaining),key=lambda p:p.area,reverse=True)
        if not pieces:continue
        p=pieces[0]
        if p.area*size*size<3 or p.area<.25*g.area:continue
        # A split can hide a second real plot; do not attach disconnected
        # leftover slivers to the same parcel number.
        adjusted=(g.area-p.area)>max(1/size**2,.025*g.area)
        c={**c,"g":p,"uncertain":bool(c["uncertain"] or c["cuts"] or adjusted)}
        accepted.append(c);occupied=unary_union([occupied,p])
    result=[]
    for c in accepted:
        g=c["g"]
        def coords(r):return [[round(x*1000,6),round(y*1000,6)] for x,y in r.coords]
        result.append({**c["item"],"boundary":coords(g.exterior),"holes":[coords(r) for r in g.interiors],
                       "open_at_edge":bool(c["outer"]),"seam_uncertain":bool(c["cuts"]),
                       "boundary_uncertain":bool(c["uncertain"])})
    return result
