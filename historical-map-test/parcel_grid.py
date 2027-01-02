"""Full-sheet boundary image, local partition and point-only historical OCR."""
import argparse, base64, getpass, hashlib, io, json, os, re, csv, shutil, subprocess
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from rasterio.features import shapes
from shapely.geometry import shape, Point, Polygon
from shapely.strtree import STRtree
from shapely import make_valid
from reconstruction import OUT, SOURCE, write_json
from pipeline import REGION
from historical_details import read, build_details

VERSION=2
BOUNDARY_PROMPT="""Edit the supplied historical Bavarian cadastral map into a strictly pixel-aligned subdivision map. Return only one square 4K PNG. White interiors, thin continuous black boundary lines (about 2-3 pixels), except house-property enclosure lines. Trace visible historical orange, reddish-brown or thin red ownership lines (some sheets use red house boundaries; distinguish them from filled red house footprints) in saturated orange #FF8000; complete missing or faded portions in dark orange #C06000. Every identifiable house-property enclosure MUST be individually closed. Black lines remain all individual plot and building boundaries, including inside the ownership enclosure. No other ink. Keep all four corners, orientation, exact shapes, dimensions, and every position; no crop, zoom, rotation, mirroring, padding, shifting, re-layout or invented geometry.
Trace EVERY actual visible boundary of individual areas throughout the entire sheet, not merely large fields. Include each house footprint (even a tiny or irregular outbuilding), each separate garden, yard, meadow, arable plot, woodland parcel, path/road corridor, river, stream, pond, island, and any other clearly bounded area. Include house footprints inside larger yards as nested boundaries. Keep neighboring parcels sharing a single boundary. Preserve irregular curves and corners and separate adjacent tiny village plots. Continue genuine boundaries to the image edge. Close ordinary parcel boundaries interrupted by their labels or small ink gaps; do not invent ordinary parcel divisions. For HOUSE-PROPERTY enclosures only, deliberately reconstruct missing stretches when the layout supports them, following existing parcel edges. Do not divide a forest into separate trees, or fields into vegetation symbols or hatching. Preserve the exact closed circular outline of identifiable wells (typically a small blue-filled ring on a square), not survey points. Remove ALL text, letters, numerals, dots representing other symbols, survey points, decorative marks, tree symbols, terrain hachures, field texture, color fills, and shadows. A printed G/g or 9 is never a boundary. No filled black buildings: outline them with a white interior. No invented visual grid, no modern geography. Preserve all real subdivisions, including those without a number. This is a tracing operation, not a reconstruction or a stylized drawing. Output black individual boundaries plus the two specified orange ownership colors on pure white. HOUSE-PROPERTY RECONSTRUCTION IS A PRIORITY: Examine every village street and each run of houses, yards, barns and rear gardens. Historic orange Hausgrenzen are frequently extremely faint, incomplete or absent in places. Follow visible orange fragments, aligned side boundaries, narrow long house plots, street frontage, adjoining courtyards, garden arrangements, access paths and the printed numbers to reconstruct the most plausible complete perimeter of each individual estate. A house number can be printed in the garden or yard rather than on the house itself; enclose that number and the associated houses, barns and connected domestic plots within the same closed orange perimeter. Reconstruct the perimeter even if large portions are faded, where the plot layout provides meaningful support. Never merely circle the ink of a number. Do not merge unrelated neighboring houses, separate estates with conflicting numbers, streets, rivers or disconnected farmland; do not invent an ownership perimeter where no plausible association is identifiable. Mark speculative segments dark orange, not as observed historical ink. Preserve the underlying subdivisions within every estate. Inspect that every reconstructed perimeter forms a closed loop; no decorative marks or labels in the output."""
OCR_PROMPT="""Image 1 is the ORIGINAL historical Bavarian cadastral map. Image 2 is a thin-line subdivision guide of the SAME full extent. Read the actual ink on image 1, using image 2 to distinguish individual areas; do not generate or modify any boundaries. Return JSON readings only, including every legible house or parcel identifier, including tiny village plots, gardens, woodland and fields. Each reading: exact transcription 'number', 'kind' (house, parcel or other), and 'point' normalized [x,y] 0..1000 in the FULL image 1, x rightward, y downward, point strictly inside the specific region to which the printed identifier belongs (inside the actual building for a house). Do not combine adjoining regions or reuse a number unless it is actually printed again. Preserve suffixes, fractions, and multiple distinct labels as separate readings. The handwritten lowercase g or g. means Gemeinde, NOT numeral 9. Transcribe it as G, kind parcel if it identifies a region, never as a house number. Distinguish genuine 9 from g using lettering context. Do not infer unreadable numbers, ownership or house numbers from proximity; leave them absent. Map names, elevations, symbols and administrative markings are not house or parcel numbers. Return compact complete JSON. Do not use any generated grid line as evidence of a printed number."""
if REGION=="bw":
    BOUNDARY_PROMPT="""Trace the actual monochrome historical Württemberg cadastral sheet into a strictly pixel-aligned square 4K PNG. Pure white interiors, thin black continuous boundaries (2–3 px) of every mapped individual building, parcel, courtyard, garden, road, stream, pond, island, woodland and field. Preserve every corner, tiny irregular building and genuine boundary; close small gaps caused by labels only when continuity is clear. No shifting, scaling, rotation, padding, crop, simplification, lettering, hachures, tree symbols or filled buildings. Do not apply Bavarian red/orange ownership conventions to this monochrome survey. Use dark orange #C06000 only for a clearly supported inferred house-property perimeter, following actual plot edges and explicit identifiers; never invent estates or merge unrelated parcels. Otherwise black boundaries only. Do not mark any black source ink as an observed orange boundary. Output only the aligned boundary image."""
    OCR_PROMPT=OCR_PROMPT.replace("Bavarian","Württemberg").replace("The handwritten lowercase g or g. means Gemeinde, NOT numeral 9.","Do not assume Bavarian abbreviation conventions: distinguish letters from digits using the actual local notation.")
SCHEMA={"type":"object","properties":{"readings":{"type":"array","items":{"type":"object","properties":{"number":{"type":"string"},"kind":{"type":"string","enum":["house","parcel","other"]},"point":{"type":"array","items":{"type":"number"}}},"required":["number","kind","point"]}}},"required":["readings"]}

def digest(data):return hashlib.sha256(data).hexdigest()
def image_input(im):
    buf=io.BytesIO();im.save(buf,"PNG");data=buf.getvalue();mime="image/png"
    if len(data)>6*1024*1024:
        buf=io.BytesIO();im.convert("RGB").save(buf,"JPEG",quality=97,subsampling=0);data=buf.getvalue();mime="image/jpeg"
    return {"type":"image","mime_type":mime,"data":base64.b64encode(data).decode()}
def request(key,payload,name):
    req=Request("https://generativelanguage.googleapis.com/v1beta/interactions",data=json.dumps(payload).encode(),headers={"Content-Type":"application/json","x-goog-api-key":key,"Api-Revision":"2026-05-20"},method="POST")
    try:
        with urlopen(req,timeout=300) as r:response=json.load(r)
    except HTTPError as exc:
        error=exc.read(65536).decode(errors="replace").replace(key,"[API-Key]")
        (OUT/(name+"-error.txt")).write_text(error);raise RuntimeError(f"Gemini HTTP {exc.code}; Details in {name}-error.txt. Kein Neuversuch.") from None
    except (URLError,TimeoutError):raise RuntimeError("Gemini-Verbindung/Timeout; kein automatischer Neuversuch.") from None
    if response.get("status") not in (None,"completed"):
        write_json(OUT/(name+"-incomplete.json"),response)
        raise RuntimeError(f"Gemini-Antwort unvollständig ({response.get('status')}); Details in {name}-incomplete.json. Erfolgreiche Abschnitte bleiben gespeichert.")
    return [c for s in response.get("steps",[]) if s.get("type")=="model_output" for c in s.get("content",[])],response.get("usage",{})
def atomic_bytes(path,data):
    tmp=path.with_suffix(".tmp");tmp.write_bytes(data);tmp.replace(path)
def cached(path,signature):
    try:return read(path).get("signature")==signature
    except (OSError,ValueError,TypeError):return False


LABEL_PROMPT="""Input 1 is the historical cadastral survey and the sole source of identifiers. Input 2 is the aligned boundary and building-footprint reference, for geometry only. Create a square 4K annotation layer, preserving the exact full extent, all four corners, every boundary and building footprint in its original position, as very thin pale gray (#DDDDDD) outlines on white. PRIORITY: exhaustive, literal transcription of EVERY visible numeric label in input 1, including tiny, faint, rotated and densely packed numbers in the village, fields, outbuildings and narrow parcels. Systematically inspect the entire map in small sections, row by row, and check every footprint and every parcel before finalizing. Do not select only prominent numbers or omit repeated numbers; transcribe every occurrence at its original location inside its corresponding region. Copy the actual digits and any original suffix or fraction exactly, never renumber, classify, infer ownership or add H, P or any other prefix. A house-property identifier may be printed in its yard or garden rather than on a house footprint: keep the number where it actually appears, including inside the closed ownership perimeter; do not relocate it to the house or duplicate it. The software propagates it to all members of that estate. Use only the original numeric labels in clear black sans-serif type; reduce font size as needed to fit without crossing boundaries or overlapping other labels. If a number cannot fit, use a unique colored dot at its exact location and a nearby matching colored number. Leave genuinely unreadable or unlabeled regions blank rather than guessing. No names, titles, axes, legend, margins, grid overlay, scale or decoration. No cropping, shifting, zooming or rearranging. Before returning, check the original again for missed labels, especially the smallest ones."""
def orange_pixels(im):
    rgb=np.asarray(im.convert("RGB"),dtype=np.int16)
    r,g,b=rgb[:,:,0],rgb[:,:,1],rgb[:,:,2]
    return (r>125)&(g>45)&(r>g+18)&(g>b+18)&(r>b+65)

def high_scan(original):
    from pipeline import historical,Z
    hd=SOURCE/"historic-ocr-z19.png"
    if not hd.exists():
        pixels,_=historical(zoom=Z+1,pixels=4096)
        buf=io.BytesIO();Image.fromarray(pixels).save(buf,format="PNG");atomic_bytes(hd,buf.getvalue())
    return Image.open(hd).convert("RGB")

def image_result(key,model,inputs,prompt,name):
    from gemini_reconstruction import upload_image, background_interaction
    job_path=OUT/(name+"-interaction.json")
    encoded=[image_input(im) for im in inputs]
    signature=hashlib.sha256(json.dumps({"model":model,"prompt":prompt,"inputs":encoded},sort_keys=True,separators=(",",":")).encode()).hexdigest()
    payload=None
    if not job_path.exists():
        items=[]
        for item in encoded:
            data=base64.b64decode(item.pop("data"))
            item["uri"]=upload_image(data,item["mime_type"],key);items.append(item)
        payload={"model":model,"input":items+[{"type":"text","text":prompt}],"generation_config":{"thinking_level":"high"},"response_format":{"type":"image","mime_type":"image/png","image_size":"4K","aspect_ratio":"1:1"}}
    try:
        response=background_interaction(key,payload,job_path,signature,lambda line:print(line,flush=True))
    except HTTPError as exc:
        error=exc.read(65536).decode(errors="replace").replace(key,"[API-Key]")
        (OUT/(name+"-error.txt")).write_text(error)
        raise RuntimeError(f"Gemini HTTP {exc.code}; Details in {name}-error.txt. Keine automatische neue Generierung.") from None
    content=[c for step in response.get("steps",[]) if step.get("type")=="model_output" for c in step.get("content",[])]
    usage=response.get("usage",{})
    images=[c for c in content if c.get("type")=="image" and c.get("data")]
    if len(images)!=1:raise RuntimeError("Gemini lieferte nicht genau ein Bild.")
    data=base64.b64decode(images[0]["data"],validate=True)
    with Image.open(io.BytesIO(data)) as im:
        if im.format not in ("PNG","JPEG","WEBP") or im.width!=im.height or not 3600<=im.width<=4608:raise ValueError("Keine native quadratische 4K-Bildantwort.")
        buf=io.BytesIO();im.convert("RGB").save(buf,format="PNG");data=buf.getvalue()
    return data,usage

def read_label_image(path,region):
    # Read the original Gemini image, never the downsampled partition raster.
    with Image.open(path) as im:rgb=np.asarray(im.convert("RGB"))
    h,w=rgb.shape[:2]
    hsv=cv2.cvtColor(rgb,cv2.COLOR_RGB2HSV)
    color=(hsv[:,:,1]>90)&(hsv[:,:,2]>45)
    # Retain earlier colored callouts: their text box still records the literal
    # midpoint; the unique matching dot is a separate assignment target.
    n,cc,stats,centers=cv2.connectedComponentsWithStats(color.astype(np.uint8),connectivity=8)
    dots=[]
    for i in range(1,n):
        x,y,bw,bh,area=map(int,stats[i])
        if not (4<=bw<=55 and 4<=bh<=55 and .78<=bw/bh<=1.28 and area/(bw*bh)>.65):continue
        contour,_=cv2.findContours((cc[y:y+bh,x:x+bw]==i).astype(np.uint8),cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        perimeter=cv2.arcLength(contour[0],True) if contour else 0
        if not perimeter or 4*np.pi*cv2.contourArea(contour[0])/perimeter**2<.72:continue
        dots.append((centers[i],np.median(rgb[y:y+bh,x:x+bw][cc[y:y+bh,x:x+bw]==i],axis=0)))
    del cc,stats,centers
    gray=np.min(rgb,axis=2).copy()
    readings=[];candidates=[]
    whitelist="0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ/.-½¼¾"
    env={**os.environ,"OMP_THREAD_LIMIT":"1"}
    # Dark typeset glyphs are generally much darker than the traced boundaries.
    # A second image removes long connected linework; the original pass rescues
    # glyphs touching a boundary. Both retain native pixel coordinates.
    ink=(gray<155).astype(np.uint8)
    n,cc,stats,_=cv2.connectedComponentsWithStats(ink,connectivity=8)
    limit=max(65,round(w*.022))
    keep=(stats[:,cv2.CC_STAT_WIDTH]<limit)&(stats[:,cv2.CC_STAT_HEIGHT]<limit)
    keep[0]=False
    clean=np.where(keep[cc],gray,255).astype(np.uint8)
    for divisions,scale,threshold,min_conf,source,psm in ((6,2,170,24,gray,11),(8,2,155,20,clean,11),(5,2,125,30,gray,11)):
        for iy in range(divisions):
            for ix in range(divisions):
                margin=max(35,round(w*.014))
                x0=max(0,ix*w//divisions-margin);x1=min(w,(ix+1)*w//divisions+margin)
                y0=max(0,iy*h//divisions-margin);y1=min(h,(iy+1)*h//divisions+margin)
                tile=source[y0:y1,x0:x1]
                if not (tile<threshold).any():continue
                tile=cv2.resize(tile,None,fx=scale,fy=scale,interpolation=cv2.INTER_CUBIC)
                tile=cv2.threshold(tile,threshold,255,cv2.THRESH_BINARY)[1]
                ok,buf=cv2.imencode(".png",tile)
                proc=subprocess.run(["tesseract","stdin","stdout","-l","eng","--psm",str(psm),"--dpi","300","-c","tessedit_char_whitelist="+whitelist,"tsv"],input=buf.tobytes(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True,env=env)
                for row in csv.DictReader(io.StringIO(proc.stdout.decode(errors="replace")),delimiter="\t"):
                    token=row.get("text","").strip()
                    if not re.fullmatch(r"[0-9]+[a-zA-Z]?(?:[/.-][0-9]+[a-zA-Z]?)*[½¼¾]?",token):continue
                    try:
                        conf=float(row["conf"])
                        x,y,bw,bh=[int(row[k]) for k in ("left","top","width","height")]
                    except (ValueError,KeyError):continue
                    if conf<min_conf or not bw or not bh:continue
                    x,y=x0+x/scale,y0+y/scale;bw,bh=bw/scale,bh/scale
                    candidates.append((conf,token,x,y,bw,bh))
        print(f"Lokale OCR · {divisions} × {divisions} Ausschnitte · {len(candidates)} Lesekandidaten",flush=True)
    # Sparse page OCR sometimes joins consecutive house numbers into one word.
    # Split the actual glyphs, not the numeric value: separate cadastral cells,
    # different baselines, different digit heights, and large inter-word gaps
    # are independent labels. Re-read each isolated group as a single word.
    rh,rw=region.shape
    def cell(x,y):
        return int(region[min(rh-1,max(0,int(y*rh/h))),min(rw-1,max(0,int(x*rw/w)))])
    reread_cache={}
    split_count=0;rejected=[]
    def isolate(conf,token,x,y,bw,bh):
        nonlocal split_count
        if not token.isdigit() or len(token)<2:return [(conf,token,x,y,bw,bh)]
        x0,y0=max(0,int(np.floor(x))),max(0,int(np.floor(y)))
        x1,y1=min(w,int(np.ceil(x+bw))),min(h,int(np.ceil(y+bh)))
        if x1<=x0 or y1<=y0:return [(conf,token,x,y,bw,bh)]
        # Work with native glyph components after long boundary lines were removed.
        binary=(clean[y0:y1,x0:x1]<155).astype(np.uint8)
        _,glyphs,stats,_=cv2.connectedComponentsWithStats(binary,connectivity=8)
        chars=[]
        for k,(gx,gy,gw,gh,area) in enumerate(stats[1:],1):
            if gh<max(4,bh*.25) or gw>gh*1.35 or gw<1 or area<max(4,gh*.6):continue
            chars.append((int(gx),int(gy),int(gw),int(gh),k))
        if len(chars)<2:return [(conf,token,x,y,bw,bh)]
        median=float(np.median([q[3] for q in chars]))
        chars=[q for q in chars if q[3]>=median*.55]
        chars.sort(key=lambda q:q[0]+q[2]*.5)
        if len(chars)<2:return [(conf,token,x,y,bw,bh)]
        groups=[[chars[0]]]
        for c in chars[1:]:
            prev=groups[-1][-1];ax,ay,aw,ah,_=prev;bx,by,bw2,bh2,_=c
            ca=cell(x0+ax+aw/2,y0+ay+ah/2);cb=cell(x0+bx+bw2/2,y0+by+bh2/2)
            offset=abs((ay+ah*.5)-(by+bh2*.5))
            baseline=abs((ay+ah)-(by+bh2));height_delta=abs(ah-bh2)
            gap=bx-(ax+aw);ref=max(ah,bh2,1)
            separate=(ca>0 and cb>0 and ca!=cb) or offset>ref*.35 or baseline>ref*.37 or height_delta>ref*.38 or gap>ref*.48
            if separate:groups.append([c])
            else:groups[-1].append(c)
        if len(groups)==1:return [(conf,token,x,y,bw,bh)]
        split_count+=1
        output=[]
        for group in groups:
            l=min(q[0] for q in group);t=min(q[1] for q in group)
            r=max(q[0]+q[2] for q in group);b=max(q[1]+q[3] for q in group)
            key=(x0+l,y0+t,x0+r,y0+b)
            if key not in reread_cache:
                component_ids=[q[4] for q in group]
                # Other labels and grid strokes are absent from this crop.
                tile=np.where(np.isin(glyphs[t:b,l:r],component_ids),0,255).astype(np.uint8)
                scale=max(2,min(5,round(46/max(1,b-t))))
                tile=cv2.resize(tile,None,fx=scale,fy=scale,interpolation=cv2.INTER_CUBIC)
                tile=cv2.copyMakeBorder(tile,12,12,12,12,cv2.BORDER_CONSTANT,value=255)
                _,buf=cv2.imencode(".png",tile)
                proc=subprocess.run(["tesseract","stdin","stdout","-l","eng","--psm","10" if len(group)==1 else "7","--dpi","300","-c","tessedit_char_whitelist="+whitelist,"tsv"],input=buf.tobytes(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=True,env=env)
                words=[]
                for row in csv.DictReader(io.StringIO(proc.stdout.decode(errors="replace")),delimiter="\t"):
                    try:
                        value=row.get("text","").strip();score=float(row["conf"])
                        if re.fullmatch(r"[0-9]+[a-zA-Z]?(?:[/.-][0-9]+[a-zA-Z]?)*[½¼¾]?",value) and score>=15:words.append((score,value))
                    except (ValueError,KeyError):continue
                reread_cache[key]=max(words,default=None)
            result=reread_cache[key]
            if result:
                score,value=result
                output.append((score,value,key[0],key[1],key[2]-key[0],key[3]-key[1]))
            elif len(chars)==len(token) and conf>=50:
                # If every original digit has a physical box, retain that
                # literal OCR character rather than inventing a concatenation.
                value="".join(token[chars.index(q)] for q in group)
                output.append((min(conf,45),value,key[0],key[1],key[2]-key[0],key[3]-key[1]))
        if not output:
            rejected.append({"number":token,"point":[(x+bw/2)/w*1000,(y+bh/2)/h*1000],"bbox":[x/w*1000,y/h*1000,(x+bw)/w*1000,(y+bh)/h*1000],"reason":"Mehrere getrennte Textgruppen; Einzel-OCR unsicher"})
        return output
    separated=[]
    for candidate in candidates:separated.extend(isolate(*candidate))
    print(f"Lokale OCR · {split_count} verbundene Lesungen in einzelne Beschriftungen aufgeteilt.",flush=True)
    # Another tile may still have reported the original merged word even
    # though isolated labels were recovered by a different tile. Reject it
    # before confidence sorting, otherwise a higher-confidence "1234" could
    # survive alongside its four component numbers.
    def overlap(a,b):
        _,_,x,y,w0,h0=a;_,_,u,v,w1,h1=b
        return max(0,min(x+w0,u+w1)-max(x,u))*max(0,min(y+h0,v+h1)-max(y,v))
    def independent(a,b):
        _,_,x,y,w0,h0=a;_,_,u,v,w1,h1=b
        if overlap(a,b)>.25*min(w0*h0,w1*h1):return False
        ca=cell(x+w0/2,y+h0/2);cb=cell(u+w1/2,v+h1/2)
        return (ca>0 and cb>0 and ca!=cb) or abs(y+h0/2-v-h1/2)>.35*max(h0,h1) or abs(h0-h1)>.38*max(h0,h1) or max(u-x-w0,x-u-w1)>.48*max(h0,h1)
    candidates=[]
    for a in separated:
        _,token,x,y,bw,bh=a
        if token.isdigit() and len(token)>1:
            inside=[b for b in separated if len(b[1])<len(token) and b[4]<bw*.88 and overlap(a,b)>=.72*b[4]*b[5]]
            # Distinct text boxes, not repeat reads of one label.
            if any(independent(b,c) for i,b in enumerate(inside) for c in inside[i+1:]):continue
        candidates.append(a)
    # Only deduplicate re-reads of the same physical glyph box, not equal
    # numbers on other plots. Preserve exact OCR bounding box and midpoint.
    accepted=[]
    for conf,number,x,y,bw,bh in sorted(candidates,reverse=True):
        cx,cy=x+bw/2,y+bh/2
        if not (0<=cx<w and 0<=cy<h):continue
        if any((abs(cx-u)<=max(2,min(bw,b)*.5) and abs(cy-v)<=max(2,min(bh,a)*.55)) or (cell(cx,cy)==cell(u,v) and max(0,min(x+bw,u+b/2)-max(x,u-b/2))*max(0,min(y+bh,v+a/2)-max(y,v-a/2))>=.68*min(bw*bh,b*a)) for u,v,b,a in accepted):continue
        accepted.append((cx,cy,bw,bh))
        bbox=[x/w*1000,y/h*1000,(x+bw)/w*1000,(y+bh)/h*1000]
        record={"number":number,"kind":"parcel","bbox":bbox,"point":[(bbox[0]+bbox[2])/2,(bbox[1]+bbox[3])/2],"confidence":round(conf,1)}
        x0,y0,x1,y1=int(x),int(y),min(w,int(np.ceil(x+bw))),min(h,int(np.ceil(y+bh)))
        colors=rgb[y0:y1,x0:x1][color[y0:y1,x0:x1]]
        if len(colors)>3:
            tint=np.median(colors,axis=0)
            matches=[pt for pt,c in dots if np.linalg.norm(c-tint)<55 and not (x<=pt[0]<=x+bw and y<=pt[1]<=y+bh)]
            if len(matches)==1:
                pt=matches[0];record["target_point"]=[pt[0]/w*1000,pt[1]/h*1000]
        readings.append(record)
    return readings,rejected

def propagate_ownership(grid,original,region,by_region,scene,meta):
    marked=orange_pixels(grid)
    if not marked.any():return
    original=original.resize(grid.size,Image.Resampling.BILINEAR)
    # Use both observed and reconstructed orange edges to close estates.
    # Measure original ink locally for provenance, not as a global veto.
    orig=np.asarray(original,dtype=np.int16)
    red_ink=(orig[:,:,0]>orig[:,:,1]+25)&(orig[:,:,0]>orig[:,:,2]+25)&(orig[:,:,1]<125)
    support=cv2.dilate((orange_pixels(original)|red_ink).astype(np.uint8),np.ones((13,13),np.uint8))>0
    rgb=np.asarray(grid.convert("RGB"))
    reconstructed=marked&(rgb[:,:,1]<112)
    ink=cv2.morphologyEx(marked.astype(np.uint8),cv2.MORPH_CLOSE,np.ones((7,7),np.uint8))
    _,groups,stats,_=cv2.connectedComponentsWithStats(1-ink,connectivity=4)
    h,w=region.shape
    sizes=np.bincount(region.ravel())
    from historical_details import footprint
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    buildings_by_group={}
    for building in scene["historical"]:
        fp=footprint(building)
        if fp.is_empty:continue
        q=fp.representative_point()
        x=int((q.x+size/2-dx)*w/size);y=int((q.y+size/2+dy)*h/size)
        if 0<=x<w and 0<=y<h:
            group=int(groups[y,x])
            if group:buildings_by_group.setdefault(group,[]).append(int(region[y,x]))
    assigned=0;ambiguous=0;inferred=0
    for i,building_regions in buildings_by_group.items():
        x,y,bw,bh,area=map(int,stats[i])
        if x==0 or y==0 or x+bw>=w or y+bh>=h or area<12:continue
        sub=region[y:y+bh,x:x+bw][groups[y:y+bh,x:x+bw]==i]
        ids,counts=np.unique(sub,return_counts=True)
        members=[p for ident,count in zip(ids,counts) if ident and count>=.65*sizes[ident] for p in by_region.get(int(ident),[])]
        if not members:continue
        # The sole literal identifier can sit in any garden, yard or building
        # within the closed estate. Never guess which of competing numbers wins.
        numbers={str(r["number"]) for p in members for r in p.get("readings",[]) if re.fullmatch(r"\d+[a-zA-Z]?",str(r["number"]))}
        if len(numbers)!=1 or any(p.get("number_conflict") for p in members):
            if numbers:ambiguous+=1
            continue
        if not any(p.get("region_id") in building_regions for p in members):continue
        number=next(iter(numbers))
        a,b,c,d=max(0,x-6),max(0,y-6),min(w,x+bw+6),min(h,y+bh+6)
        boundary=cv2.dilate((groups[b:d,a:c]==i).astype(np.uint8),np.ones((9,9),np.uint8))>0
        edge=boundary&marked[b:d,a:c]
        ink_ratio=float((edge&support[b:d,a:c]).sum()/max(1,edge.sum()))
        inferred_edge=bool((edge&reconstructed[b:d,a:c]).any()) or ink_ratio<.85
        # Reject implausibly large weakly supported village-wide enclosures.
        if len(building_regions)>16 and ink_ratio<.55:ambiguous+=1;continue
        evidence="Erschlossenes Anwesen: rekonstruierte orange Hausgrenze; eindeutige Nummer innerhalb" if inferred_edge else "Gemeinsame orange Hausgrenze mit historischer Tintenstützung; eindeutige Nummer innerhalb"
        for p in members:
            p["house_number"]=number
            p["association_evidence"]=evidence
            p["ownership_group"]=i
            p["ownership_inferred"]=inferred_edge
            p["ownership_ink_support"]=round(ink_ratio,3)
            if not p.get("number"):p["label_kind"]="ownership-inferred"
        assigned+=1;inferred+=int(inferred_edge)
    print(f"{assigned} nummerierte Anwesen aus geschlossenen Hausgrenzen ({inferred} erschlossen); {ambiguous} mehrdeutige Gruppen nicht automatisch zugeordnet.",flush=True)

def partition(im):
    gray=np.asarray(im.convert("L"))
    ink=((gray<190)|orange_pixels(im)).astype(np.uint8)
    # Only bridge very small breaks; never use the original's texture as borders.
    ink=cv2.morphologyEx(ink,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
    count,labels,stats,_=cv2.connectedComponentsWithStats(1-ink,connectivity=4)
    keep=stats[:,cv2.CC_STAT_AREA]>=12;keep[0]=False
    if keep.sum()<2 or ink.mean()>.35:raise ValueError("Grenzbild enthält keine plausible Unterteilung. Rohbild bleibt zur Kontrolle gespeichert.")
    seeds=keep[labels]
    # Allocate the boundary pixels and tiny residue to their nearest real interior,
    # leaving a single shared edge rather than gaps or overlapping polygons.
    _,nearest=cv2.distanceTransformWithLabels((~seeds).astype(np.uint8),cv2.DIST_L2,5,labelType=cv2.DIST_LABEL_PIXEL)
    lookup=np.zeros(int(nearest.max())+1,np.int32);lookup[nearest[seeds]]=labels[seeds]
    region=lookup[nearest]
    h,w=region.shape
    parcels=[];by_region={}
    def coords(ring):return [[round(x/w*1000,5),round(y/h*1000,5)] for x,y in ring.coords]
    for geom,val in shapes(region,mask=region>0,connectivity=4):
        g=make_valid(shape(geom))
        # Exact shared pixel edges; retain every polygon after validity repair.
        def polygons(q):
            if q.geom_type=="Polygon":yield q
            else:
                for child in getattr(q,"geoms",[]):yield from polygons(child)
        ident=int(val)
        for g in polygons(g):
            p={"region_id":ident,"boundary":coords(g.exterior),"holes":[coords(r) for r in g.interiors],"boundary_source":"gemini-line-grid","open_at_edge":g.bounds[0]<=0 or g.bounds[1]<=0 or g.bounds[2]>=w or g.bounds[3]>=h,"number":None}
            parcels.append(p);by_region.setdefault(ident,[]).append(p)
    return region,parcels,by_region

def normalize_number(value):
    s=str(value).strip()
    if re.fullmatch(r"g\s*\.?|gem\s*\.?|gemeinde",s,re.I):return "G"
    return s[:40]

# Read exact cropped originals alongside a locally numbered region reference.
OCR_ID_PROMPT="""Image 1 is the original cadastral scan crop; image 2 is the exact same crop with blue region IDs added by software (R followed by digits). Read ONLY numbers/letters actually printed in image 1. Return number, kind (house, parcel or other), region_id (integer from the R label of the area that actually contains the printed number), and point [x,y] of the actual printed ink in image 1, normalized 0..1000 over THIS crop, x right y down. Inspect the original systematically region by region, not the reference IDs as historical numbers. Read every printed number, including repeated numbers in different buildings, tiny digits and numbers in small adjoining boxes. Do not omit a reading because its kind or region ID is uncertain. Use region_id 0 if uncertain. Exhaustively scan all rows and columns before returning. A number inside a building is house; a number in a garden, courtyard or field is parcel. Never assign a field number to a nearby house. If the ID is illegible return 0; never guess. g/g. means G (Gemeinde), not 9. Preserve real suffixes, no invented numbers. Return one entry per printed identifier. Also read genuine printed names (field names, woodland names, named roads, rivers, churches, chapels, mills, castles) as separate entries with kind=name and number containing the exact historical name, including spaces. Assign the name to its actual region ID and mark the ink center. Do not copy decorative text, elevations or names of the whole settlement onto individual plots. For names use exact transcription only; never supply a modern name from memory. Ignore decorative marks. Only report ink centers inside the specified central rectangle; margins are context."""
ID_SCHEMA=json.loads(json.dumps(SCHEMA))
ID_SCHEMA["properties"]["readings"]["items"]["properties"]["kind"]["enum"].append("name")
ID_SCHEMA["properties"]["readings"]["items"]["properties"]["region_id"]={"type":"integer"}
ID_SCHEMA["properties"]["readings"]["items"]["required"].append("region_id")

def read_tiled(key,model,original,grid,region,osig,preview=False):
    h,w=region.shape
    cache=OUT/"parcel-grid-ocr-tiles"
    cache.mkdir(exist_ok=True)
    found=[];usages=[]
    for row in range(2):
        for col in range(2):
            x0,x1=col*w//2,(col+1)*w//2
            y0,y1=row*h//2,(row+1)*h//2
            margin=round(w*.065)
            a,b,c,d=max(0,x0-margin),max(0,y0-margin),min(w,x1+margin),min(h,y1+margin)
            sig={**osig,"method":"region-mapping-v5","tile":[row,col]}
            file=cache/f"{row}-{col}.json"
            ow,oh=original.size
            crop=original.crop((round(a/w*ow),round(b/h*oh),round(c/w*ow),round(d/h*oh)))
            native_size=crop.size
            crop=crop.resize((min(2304,max(1600,crop.width)),round(min(2304,max(1600,crop.width))*(d-b)/(c-a))),Image.Resampling.LANCZOS)
            ref=grid.crop((a,b,c,d)).resize(crop.size,Image.Resampling.NEAREST)
            sub=region[b:d,a:c];draw=ImageDraw.Draw(ref); anchors={}
            try:font=ImageFont.truetype("DejaVuSans.ttf",15)
            except OSError:font=ImageFont.load_default()
            for ident in np.unique(sub):
                if ident<=0:continue
                mask=(sub==ident).astype(np.uint8)
                xx,yy,ww,hh=cv2.boundingRect(mask)
                if ww*hh<8:continue
                local=np.pad(mask[yy:yy+hh,xx:xx+ww],1)
                dist=cv2.distanceTransform(local,cv2.DIST_L2,3)
                _,radius,_,(px,py)=cv2.minMaxLoc(dist)
                if radius<1.4:continue
                u=(xx+px-1)*ref.width/(c-a);v=(yy+py-1)*ref.height/(d-b)
                anchors[int(ident)]=(u,v)
                draw.text((u,v),f"R{ident}",font=font,anchor="mm",fill="#0049a9",stroke_width=1,stroke_fill="white")
            ref.save(cache/f"{row}-{col}-reference.png")
            crop.save(cache/f"{row}-{col}-original.png")
            print(f"Abschnitt {row*2+col+1}/4 · Original {native_size[0]} × {native_size[1]} px · OCR-Eingabe {crop.width} × {crop.height} px · Ausschnitt {a},{b}–{c},{d} · {cache / f'{row}-{col}-original.png'}",flush=True)

            if preview:continue
            if cached(file,sig):
                raw=read(file)
                print(f"Abschnitt {row*2+col+1}/4 · gespeicherte OCR-Antwort",flush=True)
            else:
                print(f"Gemini Nummern · Abschnitt {row*2+col+1}/4 (direkte Flächen-ID-Zuordnung)",flush=True)
                core=[(x0-a)/(c-a)*1000,(y0-b)/(d-b)*1000,(x1-a)/(c-a)*1000,(y1-b)/(d-b)*1000]
                prompt="Image 1 is the original historical map. Image 2 shows exactly the same area with blue region IDs R123 etc. Compare both images region by region. For every legible historical numeric identifier in image 1 return the corresponding region_id (integer without R) from image 2 and the exact number as a string. Read small buildings and fields exhaustively. Never copy blue reference IDs as historical numbers. Do not return coordinates or classify houses. Do not invent missing numbers. Include all visible regions including margins; duplicates across tiles will be merged."
                mapping_schema={"type":"object","properties":{"readings":{"type":"array","items":{"type":"object","properties":{"number":{"type":"string"},"region_id":{"type":"integer"}},"required":["number","region_id"]}}},"required":["readings"]}
                payload={"model":model,"input":[image_input(crop),image_input(ref),{"type":"text","text":prompt}],"generation_config":{"thinking_level":"medium","max_output_tokens":32768},"response_format":{"type":"text","mime_type":"application/json","schema":mapping_schema}}
                content,usage=request(key,payload,f"parcel-ocr-{row}-{col}")
                txt="".join(v.get("text","") for v in content if v.get("type")=="text")
                atomic_bytes(cache/f"{row}-{col}-response.txt",txt.encode())
                raw=json.loads(txt)
                if not isinstance(raw.get("readings"),list):raise ValueError("Keine verwertbare OCR-Antwort.")
                raw.update(signature=sig,usage=usage);write_json(file,raw)
            usages.append(raw.get("usage",{}))
            feedback=crop.copy(); fd=ImageDraw.Draw(feedback)
            for r in raw["readings"]:
                try:
                    ident=int(r["region_id"]);number=normalize_number(r["number"])
                    if ident not in anchors or not number:continue
                    u,v=anchors[ident]
                    x=a+u/ref.width*(c-a);y=b+v/ref.height*(d-b)
                    found.append({"region_id":ident,"number":number,"point":[x/w*1000,y/h*1000]})
                    fd.text((u,v),f"R{ident}: {number}",font=font,anchor="mm",fill="#d00000",stroke_width=2,stroke_fill="white")
                except (TypeError,ValueError,KeyError):continue
            feedback.save(cache/f"{row}-{col}-result.png")
            print(f"Gemini: {len(raw['readings'])} Zuordnungen · Ergebnisbild: {cache / f'{row}-{col}-result.png'}",flush=True)
    found=list({(r["region_id"],r["number"]):r for r in found}.values())
    return {"readings":found,"usage":usages,"signature":osig,"method":"region-mapping-v5"}

def apply_readings(raw,region,by_region):
    h,w=region.shape
    houses=[];unassigned=[]
    for r in raw.get("readings",[]):
        try:
            kind=r.get("kind","parcel");number=str(r["number"]).strip()[:100] if kind=="name" else normalize_number(r["number"]);x,y=r["point"]
            if r.get("bbox"):
                x0,y0,x1,y1=r["bbox"];x,y=(x0+x1)/2,(y0+y1)/2
            if r.get("target_point"):x,y=r["target_point"]
            if not number or not all(isinstance(v,(int,float)) and 0<=v<=1000 for v in (x,y)):continue
            if number=="G" and kind=="house":kind="parcel"
            if kind=="house" and not re.search(r"\d",number):continue
            if kind not in ("house","parcel","name"):continue
            px=min(w-1,int(x*w/1000));py=min(h-1,int(y*h/1000))
            ident=int(region[py,px])
            if raw.get("method")=="region-mapping-v5":ident=int(r["region_id"])
            options=by_region.get(ident,[])
            if len(options)>1:
                q=Point(x,y)
                options=[p for p in options if Polygon(p["boundary"],p["holes"]).covers(q)]
            if len(options)!=1:
                unassigned.append({**r,"reason":"no unique region at text centre"});continue
            p=options[0]
            if kind=="name":
                if len(number)>1 and any(c.isalpha() for c in number):
                    names=p.setdefault("historical_names",[])
                    if number not in names:names.append(number)
                continue
            entry={**r,"number":number,"kind":kind,"point":r.get("point",[x,y]),"assignment_point":[x,y],"region_id":ident}
            if entry not in p.setdefault("readings",[]):p["readings"].append(entry)
            if kind=="house":houses.append({"number":number,"point":[x,y],"region_id":ident})
        except (KeyError,TypeError,ValueError):continue
    for options in by_region.values():
        for p in options:
            readings=p.get("readings",[])
            distinct=sorted({r["number"] for r in readings})
            if len(distinct)==1:p["number"]=distinct[0]
            elif len(distinct)>1:p["number_conflict"]=True
            p["label_kind"]="house" if readings and all(r["kind"]=="house" for r in readings) else "parcel" if readings else ""
    return houses,unassigned

def assign_house_points(scene,parcels,meta):
    from historical_details import footprint
    from shapely.strtree import STRtree
    buildings=scene["historical"]
    fps=[footprint(b) for b in buildings]
    index=STRtree(fps)
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    assignments={};direct_assignments={}
    # Independently associate each text centre with its containing house,
    # even if several different texts share a larger cadastral polygon.
    for p in parcels:
        for r in p.get("readings",[]):
            number=str(r.get("number",""))
            if not re.fullmatch(r"\d+[a-zA-Z]?",number):continue
            x,y=r.get("assignment_point",r["point"])
            q=Point(x*size/1000-size/2+dx,y*size/1000-size/2-dy)
            matches=[int(i) for i in index.query(q) if fps[int(i)].covers(q)]
            if len(matches)==1:direct_assignments.setdefault(matches[0],set()).add(number)
    from shapely.affinity import affine_transform
    for p in parcels:
        number=p.get("house_number") or (p.get("number") if p.get("label_kind")=="house" else None)
        if not number or (p.get("number_conflict") and not p.get("house_number")) or not re.fullmatch(r"\d+[a-zA-Z]?",str(number)):continue
        g=affine_transform(Polygon(p["boundary"],p.get("holes",[])),[size/1000,0,0,size/1000,-size/2+dx,-size/2-dy])
        if not g.is_valid:g=make_valid(g)
        for i in index.query(g):
            i=int(i);fp=fps[i]
            if fp.is_empty:continue
            direct=any(fp.covers(Point(r.get("assignment_point",r["point"])[0]*size/1000-size/2+dx,r.get("assignment_point",r["point"])[1]*size/1000-size/2-dy)) for r in p.get("readings",[]) if str(r["number"])==str(number))
            if not direct and not g.covers(fp.representative_point()):continue
            assignments.setdefault(i,set()).add(str(number))
            if not p.get("house_number"):
                p["label_kind"]="house"
    for i,b in enumerate(buildings):
        b.pop("grid_house_number",None)
        ns=direct_assignments.get(i) or assignments.get(i,set())
        if len(ns)==1:b["grid_house_number"]=next(iter(ns))
    print(f"{sum(bool(b.get('grid_house_number')) for b in buildings)} Hausnummern über nummerierte Grenzflächen zugeordnet.",flush=True)

def classify_numeric_labels(scene,parcels,meta):
    # Assign untyped numerical labels using existing building footprints.
    from historical_details import footprint
    from shapely.affinity import affine_transform
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    regions=[]
    for p in parcels:
        g=Polygon(p["boundary"],p.get("holes",[]))
        if g.is_valid:
            g=affine_transform(g,[size/1000,0,0,size/1000,-size/2+dx,-size/2-dy])
            if g.area>=7:regions.append((g,p))
    from shapely.strtree import STRtree
    footprints=[footprint(b) for b in scene["historical"]]
    footprints=[g for g in footprints if not g.is_empty and g.area>=7]
    index=STRtree(footprints)
    recovered=0
    for g,p in regions:
        if p.get("label_kind")!="parcel" or p.get("number_conflict") or not re.fullmatch(r"\d+[a-zA-Z]?",str(p.get("number") or "")):continue
        matches=[]
        for i in index.query(g):
            fp=footprints[int(i)]
            overlap=g.intersection(fp).area
            if overlap/g.area>=.65 and overlap/fp.area>=.35:matches.append(fp)
        # A text centre directly inside a mapped building is stronger evidence
        # than the area ratio of an enclosing garden or footprint subdivision.
        pts=[Point(r["point"][0]*size/1000-size/2+dx,r["point"][1]*size/1000-size/2-dy) for r in p.get("readings",[])]
        direct={int(j) for q in pts for j in index.query(q) if footprints[int(j)].covers(q)}
        if len(direct)==1:matches=[footprints[next(iter(direct))]]
        if len(matches)==1:
            p["label_kind"]="house"
            p["house_number_inferred"]=True
            recovered+=1
    print(f"{recovered} numerische Flächenbeschriftungen geometrisch als Hausnummern zugeordnet (nicht separat OCR-bestätigt).",flush=True)

def refine_buildings(meta,parcels,ownership=None,grid_width=4096):
    import rasterio
    from shapely.geometry import Polygon
    from shapely.ops import unary_union
    from shapely.affinity import affine_transform
    from reconstruction import model_building, parts, substantial_remainder, fit_building_outline, lod2, record_modern, is_wall_strip, split_removed_record
    from historical_details import footprint
    scene_path=OUT/"scene.json"
    backup=OUT/"scene-before-grid.json"
    if not backup.exists():atomic_bytes(backup,scene_path.read_bytes())
    scene=read(backup)
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    west,south,east,north=meta["bbox"];cx=(west+east)/2;cy=(south+north)/2
    regions=[]
    for p in parcels:
        g=Polygon(p["boundary"],p.get("holes",[]))
        if not g.is_valid:continue
        g=affine_transform(g,[size/1000,0,0,size/1000,-size/2+dx,-size/2-dy])
        if g.area>=4:regions.append((g,p))
    if not regions:raise RuntimeError('Keine verwertbaren Grenzflächen; Gebäude bleiben unverändert.')
    with rasterio.open(SOURCE/"terrain.tif") as ds:terrain=ds.read(1)
    import math
    from reconstruction import PALETTE, SPECIAL_COLORS, CHURCH, ECONOMY, RUIN, TOWER
    from PIL import Image
    # The registered semantic raster supplies building evidence independently
    # of modern footprint matches (which may already have merged houses).
    rgb=np.asarray(Image.open(OUT/"mask.png").convert("RGB"))
    building_mask=np.all(rgb==PALETTE[0],axis=2)
    for code in (CHURCH,ECONOMY,RUIN,TOWER):
        building_mask|=np.all(rgb==SPECIAL_COLORS[code],axis=2)
    economy_mask=np.all(rgb==SPECIAL_COLORS[ECONOMY],axis=2)
    church_mask=np.all(rgb==SPECIAL_COLORS[CHURCH],axis=2)
    ih,iw=building_mask.shape
    def support(g):
        x0,z0,x1,z1=g.bounds
        a=max(0,int(math.floor((x0/size+.5)*iw)));b=max(0,int(math.floor((z0/size+.5)*ih)))
        c=min(iw,int(math.ceil((x1/size+.5)*iw))+1);d=min(ih,int(math.ceil((z1/size+.5)*ih))+1)
        if c<=a or d<=b:return 0.,0.,0.
        region_mask=np.zeros((d-b,c-a),np.uint8)
        def points(r):
            return np.round([[(x/size+.5)*iw-a,(z/size+.5)*ih-b] for x,z in r.coords]).astype(np.int32)
        cv2.fillPoly(region_mask,[points(g.exterior)],1)
        for hole in g.interiors:cv2.fillPoly(region_mask,[points(hole)],0)
        n=int(region_mask.sum())
        if not n:return 0.,0.,0.
        return float(np.count_nonzero(building_mask[b:d,a:c]&region_mask)/n),float(np.count_nonzero(economy_mask[b:d,a:c]&region_mask)/n),float(np.count_nonzero(church_mask[b:d,a:c]&region_mask)/n)
    original=scene["historical"]
    fps=[footprint(b) for b in original]
    fps=[make_valid(g) if not g.is_valid else g for g in fps]
    tree=STRtree(fps)
    # The historical vector layer records the scan geometry before a modern
    # LoD2 model replaced it. It is independent of the model's roof overhang.
    from shapely import transform as transform_geom
    from pyproj import Transformer
    proj=Transformer.from_crs("EPSG:4326",meta["crs"],always_xy=True).transform
    historical_shapes=[]
    for f in read(OUT/"vectors.geojson").get("features",[]):
        if f.get("properties",{}).get("class")!="building":continue
        g=affine_transform(transform_geom(shape(f["geometry"]),proj,interleaved=False),[1,0,0,-1,-cx,cy])
        if not g.is_empty:historical_shapes.append(make_valid(g))
    historical_tree=STRtree(historical_shapes)
    from historical_details import modern_named_features
    named=modern_named_features(OUT,proj,cx,cy)
    chosen=[]
    for g,p in regions:
        overlaps=[]
        for j in tree.query(g):
            j=int(j);a=g.intersection(fps[j]).area
            if a>=.5:overlaps.append((a,j))
        overlaps.sort(reverse=True)
        if not overlaps:best=0.;owner=None
        else:best,owner=overlaps[0]
        sem,econ,church=support(g)
        historic=[historical_shapes[int(j)] for j in historical_tree.query(g) if historical_shapes[int(j)].intersection(g).area>.1]
        hist_ratio=g.intersection(unary_union(historic)).area/g.area if historic else 0.
        # One black/orange-delimited cell = at most one building. Number and
        # ownership grouping must NEVER merge separate geometric cells.
        if not (sem>=.65 or hist_ratio>=.72 or (sem>=.32 and (best/g.area>=.75 or hist_ratio>=.55))):continue
        if p.get("open_at_edge") and best/g.area<.70:continue
        chosen.append((g,p,owner,econ,overlaps,church))
    output=[];changed=0
    rejected=list(scene.get("building_cleanup",{}).get("removed",[]))
    removed_shapes=[Polygon(v["outline"],v.get("holes",[])) for v in rejected if len(v.get("outline",[]))>=3]
    rejected_ids={str(v["id"]) for v in rejected}
    def reject_strip(g,ident):
        if not is_wall_strip(g):return False
        if str(ident) not in rejected_ids:
            world=affine_transform(g,[1,0,0,-1,cx,cy])
            rejected.append(split_removed_record(world,ident,"Lange schmale Umfassungsmauer, kein Haus"))
            removed_shapes.append(g);rejected_ids.add(str(ident))
        return True
    cell_tree=STRtree([g for g,*_ in chosen])
    preserved=set()
    # Preserve special historical geometry, then match the cached actual LoD2
    # inventory anew against each individual historical cell. A previous match
    # is not a prerequisite: the old reconstruction may have missed churches.
    church_count=sum(c[5]>=.45 for c in chosen)
    sparse_church_mask=church_count<=max(2,round(len(chosen)*.035))
    sparse_old_churches=sum(b.get('special_kind') in ('church','chapel','cemetery_chapel') for b in original)<=max(2,round(len(original)*.035))
    def church_info(g,source=None,ratio=0.):
        if is_wall_strip(g):return None,None
        if named(g,{"church"}):return "church","modern-footprint"
        if source and source.get("special_kind") in ("church","chapel","cemetery_chapel") and (sparse_old_churches or source.get("church_evidence") in ("modern-footprint","cemetery","distinctive-footprint")):
            return source["special_kind"],source.get("church_evidence") or "historical-source"
        if sparse_church_mask and ratio>=.50:return "church","semantic-symbol-unverified"
        return None,None
    def mark_church(item,kind,evidence):
        if kind:
            item["special_kind"]=kind;item["church_evidence"]=evidence
            item["church_modern_match"]=item.get("type")=="lod2"
            item.pop("building_use",None)
        return item
    # Existing BW projects were created without any official 3D models.
    # Enrich the cached modern inventory here, with no Gemini or ground rebuild.
    if REGION=="bw" and not any(b.get("type")=="lod2" for b in scene.get("today",[])):
        current=read(scene_path)
        official=[b for b in current.get("today",[]) if b.get("type")=="lod2"]
        if not official:
            downloaded,urls,errors=lod2()
            official=[record_modern(b,terrain) for b in downloaded]
            if official:
                meta.setdefault("sources",{})["lod2"]=urls
                meta["lod2_count"]=len(official)
                meta["modern_source_errors"]=errors
                write_json(OUT/"manifest.json",meta)
            elif errors:print("LGL-BW LoD2 noch nicht verfügbar: "+"; ".join(errors[:3]),flush=True)
        if official:
            official_fps=[footprint(b) for b in official];official_index=STRtree(official_fps)
            def covered(b):
                fp=footprint(b)
                return fp.area>0 and any(fp.intersection(official_fps[int(j)]).area/fp.area>.35 for j in official_index.query(fp))
            scene["today"]=official+[b for b in scene.get("today",[]) if not covered(b)]
            print(f"{len(official)} amtliche LGL-BW Gebäudemodelle in die vorhandene Szene übernommen.",flush=True)
    models={str(b["id"]):b for b in scene.get("today",[]) if b.get("type")=="lod2"}
    models.update({str(b["id"]):b for b in original if b.get("type")=="lod2"})
    modern=list(models.values());modern_fps=[footprint(b) for b in modern]
    matches=[]
    for j,b in enumerate(modern):
        fp=modern_fps[j]
        if fp.is_empty or fp.area<4:continue
        hits=[]
        for k in cell_tree.query(fp):
            k=int(k);g=chosen[k][0];ov=fp.intersection(g).area
            if ov>=max(1.5,min(g.area,fp.area)*.12):hits.append((ov,k))
        hits.sort(reverse=True)
        if not hits:continue
        inter,k=hits[0];g,p,owner,econ,overlaps,church=chosen[k]
        source=original[owner] if owner is not None else None
        kind,evidence=church_info(g,source if source and fps[owner].intersection(g).area>=.6*fps[owner].area else None,church)
        official_church=bool(named(fp,{"church"})) and not is_wall_strip(fp)
        if official_church:
            kind,evidence=kind or "church","modern-footprint"
            # An independently identified church can lie inside a single
            # oversized historical cell (e.g. a monastery compound). Match
            # the official model to the historical *coverage of the church*,
            # not to the total area of the oversized compound.
            covered=sum(a for a,_ in hits)
            if covered/fp.area>=.72:
                consumed=[k2 for a,k2 in hits if a/chosen[k2][0].area>=.76]
                matches.append((2,covered/fp.area,inter,j,k,kind,evidence,consumed))
                continue
            print(f"Kirchenmodell {b['id']}: nur {covered/fp.area:.0%} historische Deckung; nicht automatisch ersetzt.",flush=True)
        elif not kind:kind,evidence=church_info(fp,b,church)
        if is_wall_strip(fp) and not official_church:continue
        # A true church can consist of tower/nave outlines; ordinary models
        # must never cross an independent building cell, even within an estate.
        conflicts=[(a,k2) for a,k2 in hits[1:] if a>=max(1.5,chosen[k2][0].area*.12)]
        if conflicts:
            if not kind:continue
            if any(not church_info(chosen[k2][0],ratio=chosen[k2][5])[0] and not (official_church and a/chosen[k2][0].area>=.70) for a,k2 in conflicts):continue
        covered=sum(a for a,_ in hits) if kind else inter
        # A confirmed church may have an adjacent tower or sacristy cell;
        # use its full official geometry only when most historical area agrees.
        if inter/g.area<(.65 if official_church else .76) or covered/fp.area<(.70 if official_church else .76):continue
        # All other mapped historical building cells remain independent, including small sheds.
        if not kind and any(fp.intersection(chosen[int(k2)][0]).area>=max(1.,chosen[int(k2)][0].area*.16) for k2 in cell_tree.query(fp) if int(k2)!=k):continue
        # Prevent a model expanded beyond the scan from swallowing a neighbour.
        matches.append((int(bool(kind)),covered/fp.union(g).area,inter,j,k,kind,evidence,[k]+[k2 for _,k2 in conflicts]))
    used_models=set();used_cells=set();retained=[];retained_ids=[]
    for priority,score,inter,j,k,kind,evidence,ids in sorted(matches,key=lambda v:v[:3],reverse=True):
        fp=modern_fps[j]
        if j in used_models or any(k2 in used_cells for k2 in ids):continue
        if any(fp.intersection(q).area>1. for q in retained):continue
        item=mark_church(dict(modern[j]),kind,evidence)
        item["historical_model_match"]=True
        item["grid_region_id"]=chosen[k][1]["region_id"]
        output.append(item);retained.append(fp);retained_ids.append(str(item["id"]))
        if kind:print(f"Kirche/Kapelle durch amtliches LoD2 ersetzt: {item['id']} (Deckung {score:.0%}).",flush=True)
        used_models.add(j);used_cells.update(ids)
    # Previously estimated churches bypassed the entire wall-normalization
    # pass here. Rebuild them from fitted cells just like ordinary estimates.
    for j,b in enumerate(original):
        fp=fps[j]
        if fp.is_empty:continue
        if str(b["id"]) in retained_ids:
            preserved.add(j);continue
        if b.get("type")=="ruin" or b.get("special_kind") in ("castle_ruin","castle_tower"):
            if any(fp.intersection(q).area>=fp.area*.60 for q in retained):
                preserved.add(j);continue
            output.append(dict(b));retained.append(fp);preserved.add(j);continue
        if b.get("type")!="lod2" and reject_strip(fp,str(b["id"])):
            preserved.add(j);continue
        if b.get("special_kind") in ("church","chapel","cemetery_chapel"):
            if any(fp.intersection(q).area>=.60*min(fp.area,q.area) for q in retained):
                preserved.add(j);continue
            if b.get("type")=="lod2":
                kind,evidence=church_info(fp,b)
                if kind:output.append(mark_church(dict(b),kind,evidence));retained.append(fp);preserved.add(j)
            # Estimated churches proceed to the same final fit as other houses.
    retained_tree=STRtree(retained)
    # Fit actual walls at the resolution of the original boundary raster.
    # Only fitted neighbours can clip a fitted wall: subtracting the raw raster
    # cells here would put the staircase right back into the final building.
    pixel_size=size/max(1,grid_width)
    tol=max(.18,pixel_size*1.65)
    fitted_cells=[fit_building_outline(g,pixel_size) for g,*_ in chosen]
    fitted_tree=STRtree(fitted_cells)
    allocated=[];built_cells={}
    def create(g,ident,source,economy,region_id=None,church_kind=None,church_evidence=None):
        world=affine_transform(g,[1,0,0,-1,cx,cy])
        item=model_building(world,terrain,ident,{"height":7.0} if church_kind else {"height":4.0} if economy else None)
        if economy and not church_kind:item["building_use"]="economy"
        elif source and source.get("building_use") and region_id is None:item["building_use"]=source["building_use"]
        if region_id is not None:item["grid_region_id"]=region_id;item["footprint_locked"]=True
        mark_church(item,church_kind,church_evidence)
        output.append(item)
    # Use the exact grid coverage to resolve the rare overlap introduced by
    # simplification, without expanding into a neighbouring region.
    for i,(g,p,owner,econ,overlaps,church) in enumerate(chosen):
        if i in used_cells:continue
        occupied=[retained[int(k)] for k in retained_tree.query(g) if retained[int(k)].intersection(g).area>.05]
        if occupied and unary_union(occupied).intersection(g).area>=g.area*.80:continue
        # Do not recreate the old, oversized estimated church next to the
        # authenticated model as a second building from the same semantic cell.
        if occupied and owner in preserved and owner is not None and original[owner].get("special_kind") in ("church","chapel","cemetery_chapel") and church>=.50:
            continue
        smooth=fitted_cells[i]
        # Resolve overlaps only once, against already allocated straightened
        # buildings or retained real LoD2 footprints. Keep parcel borders intact.
        previous=[q for k in fitted_tree.query(smooth.buffer(tol)) for q in built_cells.get(int(k),[])]
        if previous:smooth=smooth.difference(unary_union(previous))
        occupied=[retained[int(k)] for k in retained_tree.query(smooth) if retained[int(k)].intersection(smooth).area>1e-6]
        if occupied:smooth=smooth.difference(unary_union(occupied))
        # Never split a genuine L-shaped cell into rectangular residual pieces.
        for k,q in enumerate(parts(make_valid(smooth))):
            if q.area<4 or reject_strip(q,f"grid-{p['region_id']}-{i}-{k}"):continue
            # A boolean cut can introduce a tiny corner even after line fitting.
            # Remove it only when the corrected polygon cannot invade another building.
            clean=fit_building_outline(q,pixel_size)
            if clean.geom_type=="Polygon" and clean.difference(q).area<=max(.12,min(.75,q.area*.025)):
                blockers=previous+occupied+built_cells.get(i,[])
                if not any(clean.intersection(other).area>1e-5 for other in blockers) and not any(clean.intersection(fitted_cells[int(j)]).area-q.intersection(fitted_cells[int(j)]).area>.05 for j in fitted_tree.query(clean) if int(j)!=i):
                    q=clean
            source=original[owner] if owner is not None else None
            q_church=support(q)[2]
            kind,evidence=church_info(q,source if source and owner not in preserved and fps[owner].intersection(q).area>=.65*fps[owner].area else None,q_church)
            create(q,f"grid-{p['region_id']}-{i}-{k}",source,econ>=.48 or (econ>=.25 and source and source.get("building_use")=="economy"),p["region_id"],kind,evidence)
            allocated.append(q);built_cells.setdefault(i,[]).append(q);changed+=1
    allocated_tree=STRtree(allocated)
    # Unmatched source footprints are a fallback only. Never keep a second
    # whole building over grid-defined cells, or create little subtraction scraps.
    fallback_allocated=[]
    for j,b in enumerate(original):
        if j in preserved:continue
        fp=fps[j]
        if fp.is_empty:continue
        overlaps=[allocated[int(k)] for k in allocated_tree.query(fp) if allocated[int(k)].intersection(fp).area>.05]
        occupied=overlaps+[retained[int(k)] for k in retained_tree.query(fp) if retained[int(k)].intersection(fp).area>.05]+[q for q in fallback_allocated if q.intersection(fp).area>.05]
        if not occupied:
            if fp.area>=4:
                kind,evidence=church_info(fp,b,support(fp)[2] if fp.geom_type=='Polygon' else 0.)
                item=mark_church(dict(b),kind,evidence)
                if not kind and item.get('special_kind') in ('church','chapel','cemetery_chapel'):item.pop('special_kind',None);item.pop('church_evidence',None)
                if b.get("type")=="estimated" and fp.geom_type=="Polygon":
                    fitted=fit_building_outline(fp,pixel_size)
                    if not any(fitted.intersection(other).area>.05 for other in retained+fallback_allocated) and not any(fitted.intersection(allocated[int(k)]).area>.05 for k in allocated_tree.query(fitted)):
                        world=affine_transform(fitted,[1,0,0,-1,cx,cy])
                        item.update(model_building(world,terrain,b["id"],{"height":b.get("wall",7.0 if kind else 5.5)}))
                        fp=fitted
                output.append(item);fallback_allocated.append(fp)
            continue
        union=unary_union(occupied)
        if fp.intersection(union).area/fp.area>=.96:continue
        for k,q in enumerate(substantial_remainder(fp.difference(union))):
            # Keep genuine extensions with independent historic ink, not modern-only strips.
            if q.area>=max(7.,fp.area*.07) and support(q)[0]>=.62 and not reject_strip(q,f"{b['id']}-grid-fallback-{k}"):
                create(q,f"{b['id']}-grid-fallback-{k}",b,b.get("building_use")=="economy");fallback_allocated.append(q);changed+=1
    print(f"{len(modern)} amtliche LoD2-Modelle im heutigen Bestand; {sum(1 for b in output if b.get('type')=='lod2' and b.get('special_kind') in ('church','chapel','cemetery_chapel'))} Kirchen/Kapellen mit Originalmodell.",flush=True)
    print(f'{len(used_models)} passende LoD2-Modelle beibehalten; {sum(b.get("special_kind") in ("church","chapel","cemetery_chapel") for b in output)} Kirchen/Kapellen.',flush=True)
    clean=output
    scene["historical"]=clean
    classify_numeric_labels(scene,parcels,meta)
    if ownership:ownership(scene)
    from PIL import Image,ImageDraw
    import io
    base=Image.open(OUT/"registered.png").convert("RGBA")
    w,h=base.size
    overlay=Image.new("RGBA",base.size)
    def pixels(ring):
        return [((x/size+.5)*w,(z/size+.5)*h) for x,z in ring.coords]
    for removed_shape in removed_shapes:
        for poly in parts(removed_shape):
            layer=Image.new("RGBA",base.size)
            draw=ImageDraw.Draw(layer)
            draw.polygon(pixels(poly.exterior),fill=(255,0,0,125),outline=(200,0,0,255),width=3)
            for hole in poly.interiors:draw.polygon(pixels(hole),fill=(0,0,0,0))
            overlay=Image.alpha_composite(overlay,layer)
    buf=io.BytesIO()
    Image.alpha_composite(base,overlay).convert("RGB").save(buf,format="PNG")
    atomic_bytes(OUT/"removed-buildings.png",buf.getvalue())
    scene["building_cleanup"]={"removed":rejected}
    for b in rejected:print(f"Gebäude entfernt: {b['id']} · {b['width']} × {b['length']} m · {b['reason']}",flush=True)
    scene["historical"]=clean
    assign_house_points(scene,parcels,meta)
    write_json(scene_path,scene)
    print(f"{changed} Gebäudegrundrisse aus Grenzkarte aktualisiert; {len(clean)} historische Gebäude.",flush=True)

def read_vision_regions(original,region):
    import subprocess,tempfile,sys
    if sys.platform!="darwin":raise RuntimeError("Apple Vision OCR benötigt macOS.")
    swift=r"""
import Foundation
import Vision
import AppKit
let input = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [String]
var output = [[String:Any]]()
for path in input {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["de-DE","en-US"]
    do {
        try VNImageRequestHandler(url: URL(fileURLWithPath:path),options:[:]).perform([request])
        for item in request.results ?? [] {
            guard let candidate = item.topCandidates(1).first else { continue }
            let b = item.boundingBox
            output.append(["path":path,"text":candidate.string,"confidence":candidate.confidence,"x":b.midX,"y":1-b.midY])
        }
    } catch { fputs("OCR: "+error.localizedDescription+"\\n",stderr) }
}
let data = try JSONSerialization.data(withJSONObject:output)
print(String(data:data,encoding:.utf8)!)
"""
    h,w=region.shape;ow,oh=original.size
    found=[]
    with tempfile.TemporaryDirectory() as tmp:
        from pathlib import Path
        root=Path(tmp);script=root/"ocr.swift";script.write_text(swift)
        paths=[];positions={}
        saved=OUT/"vision-ocr-inputs";saved.mkdir(exist_ok=True)
        for old in saved.glob("*.png"):old.unlink()
        for ident in np.unique(region):
            if ident<=0:continue
            mask=(region==ident).astype(np.uint8)
            x,y,bw,bh=cv2.boundingRect(mask)
            if bw<3 or bh<3:continue
            a,b,c,d=round(x*ow/w),round(y*oh/h),round((x+bw)*ow/w),round((y+bh)*oh/h)
            if c<=a or d<=b:continue
            crop=original.crop((a,b,c,d)).convert("L")
            m=Image.fromarray(mask[y:y+bh,x:x+bw]*255).resize(crop.size,Image.Resampling.NEAREST)
            crop=Image.composite(crop,Image.new("L",crop.size,255),m)
            scale=min(5,max(1,180/min(crop.size)))
            crop=crop.resize((round(crop.width*scale),round(crop.height*scale)),Image.Resampling.LANCZOS)
            from PIL import ImageOps
            crop=ImageOps.expand(ImageOps.autocontrast(crop),border=16,fill=255)
            file=str(saved/f"{ident}.png");crop.save(file);paths.append(file);positions[file]=(int(ident),a,b,c,d,crop.width,crop.height)
        manifest=root/"input.json";manifest.write_text(json.dumps(paths))
        print(f"Apple Vision: {len(paths)} einzelne Flächen werden lokal gelesen.",flush=True)
        proc=subprocess.run(["swift",str(script),str(manifest)],capture_output=True,text=True,check=True)
        atomic_bytes(saved/"response.json",proc.stdout.encode())
        print(f"Exakte Apple-Vision-Eingabebilder: {saved}",flush=True)
        for item in json.loads(proc.stdout):
            number=item["text"].strip().replace(" ","")
            if not re.fullmatch(r"\d+[a-zA-Z]?",number) or item["confidence"]<.35:continue
            ident,a,b,c,d,cw,ch=positions[item["path"]]
            x=a+(item["x"]*cw-16)/(cw-32)*(c-a);y=b+(item["y"]*ch-16)/(ch-32)*(d-b)
            if not (0<=x<ow and 0<=y<oh):continue
            if region[min(h-1,int(y/oh*h)),min(w-1,int(x/ow*w))]!=ident:continue
            found.append({"number":number,"kind":"parcel","region_id":ident,"point":[x/ow*1000,y/oh*1000]})
    print(f"Apple Vision: {len(found)} numerische Lesungen.",flush=True)
    return found

def refine_economy_context(scene,parcels,original,meta):
    """Distinguish a numbered main house from neighboring ancillary structures."""
    from historical_details import footprint
    from shapely.affinity import affine_transform
    from rasterio.features import geometry_mask
    from affine import Affine
    buildings=scene["historical"]
    fps=[footprint(b) for b in buildings]
    index=STRtree(fps)
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    transform=[size/1000,0,0,size/1000,-size/2+dx,-size/2-dy]
    groups={};direct=set()
    for p in parcels:
        for r in p.get("readings",[]):
            x,y=r.get("assignment_point",r["point"])
            pt=Point(x*size/1000-size/2+dx,y*size/1000-size/2-dy)
            for i in index.query(pt):
                i=int(i)
                if fps[i].covers(pt):direct.add(i)
        group=p.get("ownership_group")
        if group is None or not p.get("house_number"):continue
        g=affine_transform(Polygon(p["boundary"],p.get("holes",[])),transform)
        if not g.is_valid:continue
        for i in index.query(g):
            i=int(i)
            if not fps[i].is_empty and g.covers(fps[i].representative_point()):groups.setdefault(group,set()).add(i)
    img=np.asarray(original);h,w=img.shape[:2];colors={}
    def tint(i):
        if i in colors:return colors[i]
        from shapely.affinity import translate
        g=translate(fps[i],xoff=-dx,yoff=dy)
        inner=g.buffer(-min(.5,max(.1,g.area**.5*.075)))
        if not inner.is_empty:g=inner
        a,b,c,d=g.bounds
        x0=max(0,int((a/size+.5)*w));x1=min(w,int((c/size+.5)*w)+1)
        y0=max(0,int((b/size+.5)*h));y1=min(h,int((d/size+.5)*h)+1)
        if x1<=x0 or y1<=y0:return None
        grid=Affine(size/w,0,-size/2+x0*size/w,0,size/h,-size/2+y0*size/h)
        pix=img[y0:y1,x0:x1][geometry_mask([g],out_shape=(y1-y0,x1-x0),transform=grid,invert=True)]
        if len(pix)<4:return None
        colors[i]=np.median(pix,axis=0);return colors[i]
    count=0
    for members in groups.values():
        mains=[i for i in members if i in direct and buildings[i].get("building_use")!="economy" and not buildings[i].get("special_kind")]
        if len(mains)!=1:continue
        main=mains[0];mc=tint(main)
        for i in members:
            b=buildings[i]
            if i in direct or b.get("building_use")=="economy" or b.get("special_kind") or b.get("preserve_historical_dimensions"):continue
            if fps[i].area<4 or fps[i].distance(fps[main])>12:continue
            col=tint(i)
            yellow=col is not None and mc is not None and col[1]-col[2]>10 and (mc[0]-mc[1])/(mc.sum()+1)-(col[0]-col[1])/(col.sum()+1)>.014
            compact=fps[i].area<=fps[main].area*.58 and fps[i].distance(fps[main])<=2.5
            if not (yellow or compact):continue
            b["building_use"]="economy"
            b["building_use_evidence"]="Unnummeriertes Nebengebäude im nummerierten Anwesen; "+("hellerer/gelblicher Kartenfarbton" if yellow else "kleiner, unmittelbar angrenzender Grundriss")
            count+=1
    print(f"{count} Nebengebäude anhand des nummerierten Anwesens erschlossen.",flush=True)

def recover_wells(scene,parcels,original,meta):
    """Reuse existing boundary rings only when original ink supports a well."""
    from math import pi,sqrt
    size=scene["size"];dx,dy=meta.get("shift_m",[0,0])
    rgb=np.asarray(original)
    h,w=rgb.shape[:2]
    wells=[v for v in scene.get("wells",[]) if v.get("source")!="boundary-blue-symbol"]
    for p in parcels:
        if p.get("number") or p.get("readings"):continue
        g=Polygon(p["boundary"],p.get("holes",[]))
        area=g.area*(size/1000)**2
        if not g.is_valid or g.interiors or not .4<=area<=50:continue
        # Simplify staircase edges before measuring the circularity.
        q=g.simplify(max(.35,1000/w*1.1),preserve_topology=True)
        if not q.length or 4*pi*q.area/q.length**2<.72:continue
        x0,y0,x1,y1=g.bounds
        if not .76<=(x1-x0)/max(.001,y1-y0)<=1.32:continue
        c=g.centroid;x,y=c.x*w/1000,c.y*h/1000
        radius=sqrt(g.area/pi)*w/1000
        a,b=max(0,int(x-radius)),min(w,int(x+radius)+1)
        d,e=max(0,int(y-radius)),min(h,int(y+radius)+1)
        tile=rgb[d:e,a:b].astype(np.int16)
        if not tile.size:continue
        yy,xx=np.ogrid[d:e,a:b];inside=(xx-x)**2+(yy-y)**2<(.66*radius)**2
        blue=(tile[:,:,2]>tile[:,:,0]+7)&(tile[:,:,2]>=tile[:,:,1]-9)&(tile[:,:,2]>65)
        if not inside.any() or (blue&inside).sum()/inside.sum()<.28:continue
        center=[c.x*size/1000-size/2+dx,c.y*size/1000-size/2-dy]
        rr=max(.35,min(4,sqrt(area/pi)))
        if any(np.linalg.norm(np.asarray(v["center"])-center)<max(rr,v["radius"]) for v in wells):continue
        wells.append({"center":center,"radius":rr,"source":"boundary-blue-symbol"})
    scene["wells"]=wells
    print(f"{len(wells)} Brunnen (Semantik / historische blaue Kreissymbole).",flush=True)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--vision-ocr",action="store_true",help="Lokale Apple Vision OCR je Fläche")
    parser.add_argument("--assign-only",action="store_true",help="Nur vorhandene OCR-Positionen neu zuordnen")
    parser.add_argument("--reread-local",action="store_true",help="Gespeicherte Gemini-Nummernkarte erneut lokal lesen, keine API/Geometrieänderung")
    parser.add_argument("--preview-ocr",action="store_true",help="Nur hochauflösende OCR-Vorschau erzeugen, keine Gemini-Anfragen")
    parser.add_argument("--local-only",action="store_true",help="Nur vorhandene Daten verwenden; niemals API aufrufen")
    parser.add_argument("--refresh",action="store_true",help="Grenzbild und OCR neu abrufen (kostenpflichtig)")
    parser.add_argument("--refresh-ocr",action="store_true",help="Nur Nummern neu lesen")
    parser.add_argument("--resume-ocr",action="store_true",help="Nur Gemini-Nummernkarte ergänzen; vorhandenes Grenzbild und Boden bleiben erhalten")
    parser.add_argument("--skip-ocr",action="store_true",help="Flächen und Gebäude ohne Nummern verarbeiten; keine Nummernkarte/OCR")
    parser.add_argument("--boundaries-only",action="store_true",help="Nur Grenzbild erzeugen, keine OCR-Anfrage")
    parser.add_argument("--prefetch",action="store_true",help="Nur Gemini-Grenzbild und ggf. Nummernkarte vorbereiten; keine Geometrie ändern")
    parser.add_argument("--prepare-scan",action="store_true",help="Gemeinsamen HD-Originalscan für parallele Anfragen vorbereiten")
    parser.add_argument("--prefetched-only",action="store_true",help="Nur bereits vorbereitete KI-Bilder verwenden; keine neue Gemini-Anfrage")
    args=parser.parse_args()
    if args.skip_ocr and (args.vision_ocr or args.assign_only or args.reread_local or args.preview_ocr or args.refresh_ocr or args.resume_ocr):parser.error("--skip-ocr steht im Konflikt mit einer expliziten OCR-Aktion")
    if args.reread_local:args.local_only=True
    source=SOURCE/"historic.png"
    if args.prepare_scan:
        if not source.is_file():raise SystemExit("Historischer Originalscan fehlt.")
        high_scan(Image.open(source).convert("RGB"))
        print("Gemeinsamer HD-Originalscan vorbereitet.",flush=True);return
    if not args.prefetch and not (OUT/"scene.json").exists():raise SystemExit("Zuerst die Rekonstruktion dieses Ortes abschließen.")
    OUT.mkdir(parents=True,exist_ok=True)
    from pipeline import BBOX
    sd=digest(source.read_bytes());meta={"bbox":list(BBOX)} if args.prefetch else read(OUT/"manifest.json")
    original=Image.open(source).convert("RGB")
    if original.width!=original.height:raise SystemExit("Für die deckungsgleiche 4K-Grenzkarte wird ein quadratischer Originalscan benötigt.")
    image_model=os.getenv("FACIDRA_BOUNDARY_MODEL","gemini-nano-banana-3")
    text_model=os.getenv("FACIDRA_PARCEL_MODEL","gemini-helium")
    raw_path=OUT/"parcel-grid-raw.png";raw_meta=OUT/"parcel-grid-meta.json";ocr_path=OUT/"parcel-grid-ocr.json"
    sig={"version":VERSION,"source":sd,"model":image_model}
    grid_hash=digest(raw_path.read_bytes()) if raw_path.is_file() else None
    def saved_dict(path):
        try:
            value=read(path)
            return value if isinstance(value,dict) else {}
        except (OSError,ValueError,TypeError):return {}
    previous=saved_dict(raw_meta)
    old_sig=previous.get("signature") or {}
    old_sig=old_sig if isinstance(old_sig,dict) else {}
    prior_grid=saved_dict(OUT/"parcel-grid.json")
    # Boundary generation metadata is provenance, not a software cache key.
    # An existing raster remains valid across model/code upgrades, provided
    # either its original scan or its exact recorded extent and raster hash match.
    same_scan=old_sig.get("source")==sd
    same_extent=bool(grid_hash and (
        (prior_grid.get("bbox")==meta["bbox"] and prior_grid.get("grid_sha256")==grid_hash) or
        (previous.get("bbox")==meta["bbox"] and previous.get("grid_sha256")==grid_hash)))
    image_valid=bool(grid_hash and (same_scan or same_extent))
    if image_valid:
        try:
            with Image.open(raw_path) as im:
                image_valid=im.width==im.height and im.width>0
                im.verify()
        except (OSError,ValueError):image_valid=False
    need_image=args.refresh or not image_valid
    if (args.resume_ocr or (args.refresh_ocr and not args.refresh)) and need_image:
        reason="Datei fehlt" if not grid_hash else "Originalscan/Kartenausschnitt nicht nachweisbar oder Bilddatei beschädigt"
        raise SystemExit(f"Grenzbild kann nicht sicher wiederverwendet werden: {reason}. Keine API-Kosten.")
    if image_valid and not args.refresh and not cached(raw_meta,sig):
        print("Vorhandenes Grenzbild akzeptiert: gleicher Scan/Kartenausschnitt; ältere Modell- oder Cache-Version ist unerheblich.",flush=True)
    # OCR results belong to the exact boundary pixels, not to the configured
    # model name. Keep the label revision check so genuinely outdated labels
    # are not mistaken for current output.
    source_hashes={sd}
    if image_valid and same_extent:
        source_hashes.update(v for v in (old_sig.get("source"),prior_grid.get("source_sha256")) if isinstance(v,str) and v)
    def ocr_signature():return {"version":VERSION,"source":sd,"grid":grid_hash,"model":image_model,"method":"image-ocr-v1","label_revision":3}
    def cached_ocr(path,signature):
        record=saved_dict(path).get("signature")
        return isinstance(record,dict) and bool(signature["grid"]) and record.get("grid")==signature["grid"] and record.get("source") in source_hashes and record.get("method")==signature["method"] and record.get("label_revision")==signature["label_revision"]
    need_ocr=not args.skip_ocr and not args.boundaries_only and (need_image or args.refresh_ocr or args.reread_local or not cached_ocr(ocr_path,ocr_signature()) or read(ocr_path).get("method")!="image-ocr-v1" or (not args.assign_only and read(ocr_path).get("local_ocr_revision")!=4))
    if args.vision_ocr:
        if need_image:raise SystemExit("Passendes Grenzbild fehlt. Keine API-Anfrage.")
        need_ocr=False
    if args.preview_ocr:
        if not raw_path.exists():raise SystemExit("Grenzbild fehlt; keine API-Anfrage.")
        from pipeline import historical, Z
        hd=SOURCE/"historic-ocr-z19.png"
        if not hd.exists():
            pixels,_=historical(zoom=Z+1,pixels=original.width*2)
            buf=io.BytesIO();Image.fromarray(pixels).save(buf,format="PNG");atomic_bytes(hd,buf.getvalue())
        high=Image.open(hd).convert("RGB");grid=Image.open(raw_path).convert("RGB")
        region,_,_=partition(grid)
        print(f"Uraufnahme OCR: {high.width} × {high.height} px · {hd}",flush=True)
        read_tiled(None,text_model,high,grid,region,{},preview=True)
        return
    if need_ocr and not args.prefetch and not shutil.which("tesseract"):raise SystemExit("Tesseract fehlt: macOS brew install tesseract; Linux apt install tesseract-ocr.")
    key=None
    label_path=OUT/"parcel-grid-labels.png";label_meta=OUT/"parcel-grid-labels-meta.json"
    need_label=need_ocr and (need_image or args.refresh_ocr or not label_path.exists() or not cached_ocr(label_meta,ocr_signature()))
    if (args.local_only or args.assign_only or args.prefetched_only) and (need_image or need_label or (args.assign_only and need_ocr)):
        raise SystemExit("Passende gespeicherte Grenz-/Nummernkarte fehlt. Keine API-Kosten.")
    if need_image or need_label:
        print(f"Kostenpflichtig: {int(need_image)} 4K-Grenzbild + {int(need_label)} 4K-Nummernkarte. OCR ausschließlich auf dem Gemini-Ergebnis. Keine automatischen Wiederholungen.",flush=True)
        if input("Fortfahren? [j/N] ").strip().lower() not in ("j","y"):return
        key=os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or getpass.getpass("Gemini API-Key: ")
    if need_image:
        print("Gemini zeichnet alle Grenzlinien (ganzer Ausschnitt, 4K) …",flush=True)
        data,usage=image_result(key,image_model,[high_scan(original)],BOUNDARY_PROMPT,"parcel-grid-image")
        atomic_bytes(raw_path,data);grid_hash=digest(data);source_hashes={sd};write_json(raw_meta,{"signature":sig,"usage":usage,"bbox":meta["bbox"],"grid_sha256":grid_hash});(OUT/"parcel-grid-image-interaction.json").unlink(missing_ok=True)
        print("Gemini-Grenzbild gespeichert; im Browser sichtbar. Verbrauch:",json.dumps(usage),flush=True)
    else:print("Gespeichertes Grenzbild verwendet (kostenlos).",flush=True)
    if args.boundaries_only:return
    grid=Image.open(raw_path).convert("RGB")
    osig=ocr_signature()
    # The number image needs the boundary image, not its expensive local partition.
    if need_label:
        print("Gemini-Nummernkarte startet direkt nach dem Grenzbild.",flush=True)
        data,usage=image_result(key,image_model,[high_scan(original),grid],LABEL_PROMPT,"parcel-grid-labels")
        atomic_bytes(label_path,data);write_json(label_meta,{"signature":osig,"usage":usage});(OUT/"parcel-grid-labels-interaction.json").unlink(missing_ok=True)
        (OUT/"parcel-grid-labels-error.txt").unlink(missing_ok=True)
    if args.prefetch:
        print("Gemini-Katasterbilder vorbereitet; lokale Gebäude- und Nummernzuordnung folgt.",flush=True);return
    region,parcels,by_region=partition(grid)
    print(f"{len(parcels)} Flächen aus zusammenhängenden Bildregionen — einschließlich kleiner und unnummerierter Flächen.",flush=True)
    if need_ocr:
        if not label_path.exists() or not cached_ocr(label_meta,osig):raise RuntimeError("Gemini-Nummernkarte fehlt.")
        if not need_label:print("Gespeicherte Gemini-Nummernkarte wird erneut lokal gelesen (kostenlos).",flush=True)
        readings,rejected=read_label_image(label_path,region)
        if not readings:raise RuntimeError("Keine sicheren OCR-Nummern auf der Gemini-Nummernkarte. Vorhandene Bilder bleiben erhalten.")
        if not need_label and cached_ocr(ocr_path,osig):
            atomic_bytes(OUT/"parcel-grid-ocr-before-local-upgrade.json",ocr_path.read_bytes())
        raw={"signature":osig,"method":"image-ocr-v1","local_ocr_revision":4,"readings":readings,"unassigned":rejected,"usage":read(label_meta).get("usage",{})}
        write_json(ocr_path,raw)
    raw=read(ocr_path) if not args.skip_ocr and cached_ocr(ocr_path,osig) else {}
    if args.skip_ocr:print("Nummernerkennung bewusst übersprungen; keine Gemini-Nummernkarte und keine OCR.",flush=True)
    if raw.get("method")=="apple-vision-regions" and not args.vision_ocr:
        backup=OUT/"parcel-grid-ocr-before-vision.json"
        if cached_ocr(backup,osig) and read(backup).get("method")!="apple-vision-regions":
            raw=read(backup);write_json(ocr_path,raw)
            print(f"Ursprüngliche Gemini-Daten wiederhergestellt: {len(raw.get('readings',[]))} Lesungen.",flush=True)
        else:raise SystemExit("Nur Apple-Vision-Daten vorhanden. Bitte Nummern und Koordinaten mit Gemini lesen.")
    print(f"Erkennungsquelle: {raw.get('method','unbekannt')} · {len(raw.get('readings',[]))} Rohlesungen.",flush=True)
    if args.vision_ocr:
        hd=SOURCE/"historic-ocr-z19.png"
        if not hd.exists():
            from pipeline import historical,Z
            pixels,_=historical(zoom=Z+1,pixels=original.width*2)
            buf=io.BytesIO();Image.fromarray(pixels).save(buf,format="PNG");atomic_bytes(hd,buf.getvalue())
        readings=read_vision_regions(Image.open(hd).convert("RGB"),region)
        if not readings:raise RuntimeError("Apple Vision hat keine Zahlen erkannt; bisherige Daten bleiben erhalten.")
        raw={**raw,"readings":raw.get("readings",[])+readings,"signature":osig,"method":"apple-vision-regions"}
        if ocr_path.exists():atomic_bytes(OUT/"parcel-grid-ocr-before-vision.json",ocr_path.read_bytes())
        write_json(OUT/"vision-ocr-results.json",raw)
    houses,unassigned=apply_readings(raw,region,by_region)
    unassigned+=raw.get("unassigned",[])
    def ownership(scene):propagate_ownership(grid,high_scan(original),region,by_region,scene,meta)
    print('OCR-Nummern (vor geometrischer Zuordnung):',len(raw.get('readings',[])),flush=True)
    if args.assign_only or args.vision_ocr or args.refresh_ocr or args.reread_local:
        scene=read(OUT/"scene.json");classify_numeric_labels(scene,parcels,meta)
        ownership(scene)
        assign_house_points(scene,parcels,meta);write_json(OUT/"scene.json",scene)
    else:refine_buildings(meta,parcels,ownership,grid.width)
    scene=read(OUT/"scene.json");source_image=Image.open(SOURCE/"historic-ocr-z19.png").convert("RGB") if (SOURCE/"historic-ocr-z19.png").exists() else original
    refine_economy_context(scene,parcels,source_image,meta)
    recover_wells(scene,parcels,source_image,meta);write_json(OUT/"scene.json",scene)
    houses=[{"number":r["number"],"point":r["point"],"region_id":ident} for ident,options in by_region.items() for p in options for r in p.get("readings",[]) if r["kind"]=="house"]
    write_json(OUT/"parcel-grid.json",{"version":VERSION,"bbox":meta["bbox"],"source_sha256":sd,"grid_sha256":osig["grid"],"ocr_complete":bool(raw),"ocr_skipped":args.skip_ocr,"ocr_method":raw.get("method"),"parcels":parcels,"house_numbers":houses,"readings":raw.get("readings",[]),"unassigned":unassigned})
    from historical_details import fetch_modern_names
    if not args.local_only and not args.assign_only and not args.vision_ocr:fetch_modern_names(OUT,meta)
    details=build_details(OUT);write_json(OUT/"details.json",details)
    if not args.assign_only and not args.vision_ocr and not args.refresh_ocr and not args.resume_ocr and not args.reread_local and meta.get("status")=="complete":
        from reconstruction import refresh_field_water
        try:refresh_field_water(details=details.get("parcels",[]))
        except (OSError,ValueError,TypeError,KeyError) as exc:print(f"Acker-/Wasser-Aktualisierung übersprungen: {exc}. Über den lokalen Button erneut versuchen.",flush=True)
    print(f"{len(parcels)} Flächen · {sum(bool(p.get('number')) for p in parcels)} mit Nummer/Buchstabe · {len(houses)} direkt gelesene Hausnummern · {sum(bool(b.get('grid_house_number')) for b in read(OUT/'scene.json')['historical'])} geometrisch zugeordnete Nummern. Katasterauswertung gespeichert.",flush=True)
if __name__=="__main__":main()

