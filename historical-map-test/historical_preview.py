"""Small, deterministic static city previews from published historical geometry.
No browser, GPU, external AI or scene simulation is needed.
Run this module directly to backfill missing preview.webp objects only.
"""
import io
import json
import math
import os
import statistics
import sys
from pathlib import Path
from urllib.parse import quote
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from PIL import Image, ImageDraw, ImageEnhance

BASE="https://iehjmgwvdocbtawulduc.supabase.co"
BUCKET="historical-places"
WIDTH, HEIGHT = 800, 450
# High bird's-eye view matching the direction of the normal scene overview.
DX,DZ=.65/math.hypot(.65,.76),.76/math.hypot(.65,.76)
RX,RZ=DZ,-DX
S,C=math.sin(math.radians(53)),math.cos(math.radians(53))

def median(values, fallback=0):
    return statistics.median(values) if values else fallback

def vertices(face):
    ring=(face.get("rings") or [[]])[0]
    return [tuple(map(float,p[:3])) for p in ring if len(p)>=3 and all(isinstance(v,(int,float)) and math.isfinite(v) for v in p[:3])]

def preview_webp(data, ground):
    """Render a very lightweight axonometric view of actual reconstructed faces."""
    size=max(1,float(data.get("size") or 840))
    buildings=[]
    for i,b in enumerate(data.get("historical",[])):
        faces=[(f.get("kind"),vertices(f)) for f in b.get("faces",[])]
        faces=[(k,v) for k,v in faces if len(v)>=3]
        pts=[p for _,v in faces for p in v]
        if not pts:continue
        low=[min(p[j] for p in pts) for j in range(3)]
        high=[max(p[j] for p in pts) for j in range(3)]
        center=tuple((a+b)*.5 for a,b in zip(low,high))
        buildings.append((i,faces,pts,center,low[1]))
    cx=median([b[3][0] for b in buildings]);cz=median([b[3][2] for b in buildings])
    base_y=median([b[4] for b in buildings],float(data.get("minElevation") or 0))
    def project(p):
        x,y,z=p
        return RX*x+RZ*z, S*(DX*x+DZ*z)-C*(y-base_y)
    core=sorted(buildings,key=lambda b:(b[3][0]-cx)**2+(b[3][2]-cz)**2)[:max(1,math.ceil(len(buildings)*.8))]
    core_pts=[project(p) for b in core for p in b[2]]
    if not core_pts:core_pts=[project((x,base_y,z)) for x in (-size/2,size/2) for z in (-size/2,size/2)]
    lo_u,hi_u=min(p[0] for p in core_pts),max(p[0] for p in core_pts)
    lo_v,hi_v=min(p[1] for p in core_pts),max(p[1] for p in core_pts)
    scale=min((WIDTH-90)/max(40,hi_u-lo_u),(HEIGHT-72)/max(30,hi_v-lo_v))
    ox=WIDTH/2-(lo_u+hi_u)*scale/2;oy=HEIGHT/2-(lo_v+hi_v)*scale/2
    def screen(p):
        u,v=project(p)
        return ox+scale*u,oy+scale*v
    # The published ground image supplies the actual field, road and water colors.
    canvas=Image.new("RGB",(WIDTH,HEIGHT),(160,169,132))
    if ground is not None:
        try:
            with Image.open(ground) as src:
                src=src.convert("RGB")
                src.thumbnail((1800,1800))
                w,h=src.size
                # Invert the bird's-eye projection on the median terrain level.
                ax=RX/scale;bx=DX/(S*scale);cx0=-ax*ox-bx*oy
                az=RZ/scale;bz=DZ/(S*scale);cz0=-az*ox-bz*oy
                coeff=(ax*w/size,bx*w/size,(cx0/size+.5)*w,
                       az*h/size,bz*h/size,(cz0/size+.5)*h)
                canvas=src.transform((WIDTH,HEIGHT),Image.Transform.AFFINE,coeff,Image.Resampling.BICUBIC,fillcolor=(160,169,132))
                canvas=ImageEnhance.Color(canvas).enhance(.76)
        except (OSError,ValueError):
            pass
    draw=ImageDraw.Draw(canvas)
    # Ground shadows and faces are drawn far-to-near. Geometry is real; materials are illustrative.
    def depth(p):return C*(DX*p[0]+DZ*p[2])+S*(p[1]-base_y)
    roofs=[(150,90,67),(133,81,63),(171,111,78),(125,86,71),(156,104,75)]
    walls=[(219,201,170),(200,181,146),(229,213,181),(191,172,140)]
    polys=[]
    for i,faces,pts,center,low in buildings:
        projected=[screen(p) for p in pts]
        if max(p[0] for p in projected)<-10 or min(p[0] for p in projected)>WIDTH+10 or max(p[1] for p in projected)<-10 or min(p[1] for p in projected)>HEIGHT+10:continue
        # Roof outlines provide subdued contact shadows.
        for kind,ring in faces:
            if kind in ("roof","estimated-roof","masonry-top"):
                shadow=[screen((x+1.5,low,z+1.9)) for x,y,z in ring]
                draw.polygon(shadow,fill=(107,106,84))
        for kind,ring in faces:
            if kind in ("roof","estimated-roof"):base=roofs[i%len(roofs)]
            elif kind=="masonry-top":base=(157,146,124)
            else:base=walls[i%len(walls)]
            a,b,c=ring[:3];u=[b[j]-a[j] for j in range(3)];v=[c[j]-a[j] for j in range(3)]
            nx,ny,nz=u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]
            norm=math.sqrt(nx*nx+ny*ny+nz*nz) or 1
            if kind in ("roof","estimated-roof") and ny<0:nx,ny,nz=-nx,-ny,-nz
            # Face winding may vary; wall contrast is intentionally subtle.
            light=.78+.22*max(0,(nx*.4+ny*.78+nz*.47)/norm)
            color=tuple(min(255,round(ch*light)) for ch in base)
            poly=[screen(p) for p in ring]
            d=sum(depth(p) for p in ring)/len(ring)
            polys.append((d,poly,color))
    for _,poly,color in sorted(polys,key=lambda p:p[0]):
        draw.polygon(poly,fill=color)
    out=io.BytesIO()
    canvas.save(out,"WEBP",quality=82,method=4)
    return out.getvalue()

def call(path,key=None,body=None,method=None):
    headers={}
    if key:
        headers["apikey"]=key
        if not key.startswith("sb_secret_"):headers["Authorization"]="Bearer "+key
    if body is not None:
        headers.update({"Content-Type":"image/webp","x-upsert":"true","cache-control":"31536000"})
    req=Request(BASE+path,headers=headers,data=body,method=method)
    with urlopen(req,timeout=120) as res:return res.read()

def backfill():
    key=os.getenv("SUPABASE_SECRET_KEY") or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    if not key:raise SystemExit("Supabase publishing key missing")
    rows=json.loads(call("/rest/v1/historical_places?select=slug,revision&order=slug",key))
    failures=[]
    for row in rows:
        path="/".join(quote(str(row[k]),safe="") for k in ("slug","revision"))
        public=f"/storage/v1/object/public/{BUCKET}/{path}/"
        try:
            try:
                call(public+"preview.webp",method="HEAD")
                print(row["slug"],"already has a preview",flush=True)
                continue
            except HTTPError as e:
                if e.code not in (400,404):raise
            data=json.loads(call(public+"scene.json"))
            try:ground=io.BytesIO(call(public+"ground.webp"))
            except HTTPError:ground=None
            thumbnail=preview_webp(data,ground)
            call(f"/storage/v1/object/{BUCKET}/{path}/preview.webp",key,thumbnail,"POST")
            print(row["slug"],len(thumbnail),"bytes",flush=True)
        except Exception as e:
            print(row["slug"],str(e).replace(key,"[redacted]"),file=sys.stderr,flush=True)
            failures.append(row["slug"])
    if failures:raise SystemExit("Could not preview "+", ".join(failures))

if __name__=="__main__":
    backfill()
