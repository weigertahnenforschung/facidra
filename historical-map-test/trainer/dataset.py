"""Local dataset collection; maps and teacher labels never enter Git."""
import io,json,math,random,time,os,tempfile
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.parse import urlparse
import numpy as np
from PIL import Image,ImageDraw
from pydantic import BaseModel

ROOT=Path(__file__).resolve().parents[1]
DATA=ROOT/'.local'/'segmentation-training'
RAW=ROOT/'.local'/'raw'
SIZE=512; Z=18
CLASSES=[('building','Gebäude','#000000'),('water','Wasser','#0000FF'),('meadow','Wiese','#00FF00'),('field','Acker','#FFFF00'),('forest','Wald','#006400'),('garden','Garten','#90EE90'),('road','Weg','#8B4513'),('bridge','Brücke','#FF8000'),('courtyard','Hof/Platz','#808080')]
IGNORE=255
COLORS=np.array([[int(c[i:i+2],16) for i in (1,3,5)] for _,_,c in CLASSES]+[[255,0,255]],np.uint8)
META='https://services.atlas.bayern.de/georesources/byId/historisch'
MODEL='gemini-nano-banana-3'
HELIUM='gemini-helium'
LITE='gemini-3.5-flash-lite'
SAM31='sam-3.1'
SAM31_RATE=.0025
SAM31_BUILDINGS=[(0,'red rectangular shapes'),(0,'yellow building polygons'),(0,'solid black building shapes')]
SAM31_LAND=[(2,'meadow parcel on a historical cadastral map'),(3,'cultivated field parcel on a historical cadastral map'),(4,'woodland parcel on a historical cadastral map'),(5,'garden or orchard parcel on a historical cadastral map'),(8,'village courtyard on a historical cadastral map'),(1,'river or pond on a historical cadastral map'),(6,'road surface on a historical cadastral map'),(7,'bridge on a historical cadastral map')]
TEACHERS={MODEL:'nano',HELIUM:'helium',SAM31:'sam31'}
CONTOUR_RATES={HELIUM:(1.50,7.50),LITE:(.30,2.50)}
MAX_OUTPUT=8192
# Current published Flash-Lite rates, USD per million tokens; estimate only.
IN_RATE=.25;OUT_RATE=1.50
PROMPT='''You are annotating an original Bavarian 19th-century cadastral map (Uraufnahme) for pixel-level semantic segmentation. Use the actual historical ink, not modern geography. Trace areas as polygons, following the original boundaries closely. Coordinates are integers 0..1000 relative to the 512 x 512 image, x first, y second. Do NOT redraw or resize the map. Classes: building (red/brown enclosed architectural footprints, solid black churches; no parcel boundaries, handwriting, hill hachures or numbered open lots); water (actual rivers/ponds); meadow (grass/pasture); field (cultivated/arable fields); forest (woodland symbols only, not hachures); garden (garden/orchard); road (drawn road surface, not field boundary); bridge (only marked crossing); courtyard (actual open village square/courtyard). Leave ambiguous areas unlabeled, never guess. Trace every clearly visible house separately, including irregular outlines. For larger areas use simplified polygons; include holes for islands or courtyards when evidenced. Classes may overlap only where a small building or road is over a broad background. Each polygon has label, points [[x,y],...], holes (list of point lists; empty if none). Return only the specified JSON, no explanations. Prioritize precise small structures and boundaries. Use a short compact response.'''
class Region(BaseModel):
    label:str
    points:list[list[int]]
    holes:list[list[list[int]]]
class Annotation(BaseModel):
    regions:list[Region]

def atomic_json(path,obj):
    path.parent.mkdir(parents=True,exist_ok=True)
    t=path.with_suffix(path.suffix+'.tmp');t.write_text(json.dumps(obj,ensure_ascii=False),encoding='utf-8');t.replace(path)

def write_png(path,im):
    path.parent.mkdir(parents=True,exist_ok=True); t=path.with_suffix('.tmp.png');im.save(t,format='PNG');t.replace(path)

def fetch(url,path):
    if path.exists():return path.read_bytes()
    path.parent.mkdir(parents=True,exist_ok=True)
    with urlopen(Request(url,headers={'User-Agent':'Facidra private historical training/1.0'}),timeout=30) as f:raw=f.read()
    t=path.with_suffix(path.suffix+'.tmp');t.write_bytes(raw);t.replace(path);return raw

def template():
    meta=json.loads(fetch(META,RAW/'historisch.json'))
    url=meta['urls'][0]
    if meta.get('type')!='xyz' or meta.get('tileGridId') or urlparse(url).hostname not in {f'intergeo{i}.bayernwolke.de' for i in range(31,41)}:raise RuntimeError('Uraufnahme-Kachelquelle hat sich geändert.')
    return url

def xy(lon,lat):
    n=2**Z;return int((lon+180)/360*n),int((1-math.asinh(math.tan(math.radians(lat)))/math.pi)/2*n)

# Random settlement centres from OpenStreetMap, cached locally for one week.
def settlement_positions(mode,seed,bounds):
    from urllib.parse import urlencode
    west,south,east,north=bounds
    tag='city|town' if mode=='cities' else 'village|hamlet'
    def cache_path(w,s,e,n):
        return RAW/('settlements-'+mode+'-'+str(abs(int(w*1000)))+'-'+str(int(s*1000))+'-'+str(int(e*1000))+'-'+str(int(n*1000))+'.json')
    rng=random.Random(seed);seen=set()
    full=cache_path(west,south,east,north)
    # Reuse the already downloaded statewide settlement index if available.
    # Otherwise query shuffled smaller regions lazily, so the first map
    # does not have to wait for an entire Bavaria-wide Overpass response.
    if full.exists() and time.time()-full.stat().st_mtime<=604800:
        windows=[(west,south,east,north)]
    else:
        nx=max(1,math.ceil((east-west)/.55));ny=max(1,math.ceil((north-south)/.40))
        windows=[(west+(east-west)*i/nx,south+(north-south)*j/ny,
                  west+(east-west)*(i+1)/nx,south+(north-south)*(j+1)/ny)
                 for i in range(nx) for j in range(ny)]
    rng.shuffle(windows)
    for w,s,e,n in windows:
        path=cache_path(w,s,e,n)
        if not path.exists() or time.time()-path.stat().st_mtime>604800:
            query=f'[out:json][timeout:35];node["place"~"^({tag})$"]({s},{w},{n},{e});out center;'
            req=Request('https://overpass-api.de/api/interpreter',data=urlencode({'data':query}).encode(),headers={'User-Agent':'Facidra historical training/1.0'})
            try:
                with urlopen(req,timeout=50) as f:data=json.load(f)
                if data.get('remark') and not data.get('elements'):raise ValueError('OSM-Ortsabfrage unvollständig.')
                atomic_json(path,data)
            except (OSError,ValueError):
                if not path.exists():
                    if full.exists():
                        rows=json.loads(full.read_text()).get('elements',[])
                    else:raise
                else:rows=json.loads(path.read_text()).get('elements',[])
            else:rows=data.get('elements',[])
        else:rows=json.loads(path.read_text()).get('elements',[])
        rng.shuffle(rows)
        local=set()
        for row in rows:
            lon,lat=row.get('lon'),row.get('lat')
            if lon is None or lat is None or not(w<=lon<=e and s<=lat<=n):continue
            x,y=xy(lon,lat);x-=x%2;y-=y%2
            if (x,y) not in seen:local.add((x,y))
        candidates=sorted(local);rng.shuffle(candidates)
        # Distribute large-area collection across multiple different regions.
        # The complete regional pool is available on small local selections.
        if len(windows)>1:candidates=candidates[:24]
        for x,y in candidates:
            seen.add((x,y));yield x,y
    if not seen:raise ValueError('Keine Orte im gewählten Ausschnitt gefunden.')

def likely_buildings(im):
    # Historical red/brown ink is a cheap heuristic, not a building classifier.
    a=np.asarray(im,dtype=np.int16);r,g,b=a[:,:,0],a[:,:,1],a[:,:,2]
    red=(r-g>30)&(r-b>25)&(g<175)&(r>75)
    return float(red.mean())>=.003

def water_positions(bounds,seed):
    """Random historical tile locations along modern OSM water geometry.
    OSM is only a sampling hint, never a historical training label.
    Query small areas lazily rather than all of Bavaria in one Overpass call.
    """
    from urllib.parse import urlencode
    west,south,east,north=bounds
    nx=max(1,math.ceil((east-west)/.30));ny=max(1,math.ceil((north-south)/.22))
    windows=[(west+(east-west)*i/nx,south+(north-south)*j/ny,
              west+(east-west)*(i+1)/nx,south+(north-south)*(j+1)/ny)
             for i in range(nx) for j in range(ny)]
    rng=random.Random(seed);rng.shuffle(windows);seen=set()
    for w,s,e,n in windows:
        bbox=f'{s:.6f},{w:.6f},{n:.6f},{e:.6f}'
        cache=RAW/('waterways-v1-'+bbox.replace(',','_')+'.json')
        if not cache.exists() or time.time()-cache.stat().st_mtime>604800:
            query=f'''[out:json][timeout:45];(
              way["waterway"~"^(river|stream|canal|riverbank)$"]({bbox});
              way["natural"="water"]({bbox});
              relation["natural"="water"]({bbox});
              way["landuse"="reservoir"]({bbox});
              relation["landuse"="reservoir"]({bbox});
            );out geom({bbox});'''
            req=Request('https://overpass-api.de/api/interpreter',data=urlencode({'data':query}).encode(),headers={'User-Agent':'Facidra historical training/1.0'})
            try:
                with urlopen(req,timeout=60) as f:data=json.load(f)
                if data.get('remark') and not data.get('elements'):raise ValueError('OSM-Gewässerabfrage unvollständig.')
                atomic_json(cache,data)
            except (OSError,ValueError):
                if not cache.exists():raise
        rows=json.loads(cache.read_text()).get('elements',[])
        lines=set();areas=set()
        def add(lon,lat,target):
            if w<=lon<=e and s<=lat<=n:
                x,y=xy(lon,lat);target.add((x-x%2,y-y%2))
        def trace(geometry,target):
            prev=None
            for point in geometry or []:
                if not point or 'lon' not in point or 'lat' not in point:
                    prev=None;continue
                lon,lat=point['lon'],point['lat']
                add(lon,lat,target)
                if prev:
                    a,b=prev;x0,y0=xy(a,b);x1,y1=xy(lon,lat)
                    steps=max(1,abs(x1-x0),abs(y1-y0))
                    for k in range(1,steps):
                        t=k/steps;add(a+(lon-a)*t,b+(lat-b)*t,target)
                prev=(lon,lat)
        for row in rows:
            tags=row.get('tags',{})
            target=lines if tags.get('waterway') in ('river','stream','canal') else areas
            trace(row.get('geometry'),target)
            for member in row.get('members',[]):
                if member.get('type')=='way' and member.get('role')!='inner':
                    trace(member.get('geometry'),target)
        a=sorted(areas-seen);b=sorted(lines-seen);rng.shuffle(a);rng.shuffle(b)
        candidates=[]
        while a or b:
            if a:candidates.append(a.pop())
            if b:candidates.append(b.pop())
        # For a large region, spread the samples across multiple random areas.
        if len(windows)>1:candidates=candidates[:32]
        for pos in candidates:
            if pos not in seen:
                seen.add(pos);yield pos
    if not seen:raise ValueError('Keine Gewässer im gewählten Ausschnitt gefunden.')

def sample_positions(bounds,mode,seed=2027):
    if mode=='water':
        yield from water_positions(bounds,seed);return
    if mode in ('cities','villages'):
        yield from settlement_positions(mode,seed,bounds);return
    west,south,east,north=bounds;x0,y0=xy(west,north);x1,y1=xy(east,south)
    x0+=x0%2;y0+=y0%2
    nx=max(0,(x1-x0+1)//2);ny=max(0,(y1-y0+1)//2)
    if nx*ny==0:raise ValueError('Ausschnitt zu klein für eine 512px-Kachel.')
    if mode=='grid':
        for i in range(nx*ny):yield x0+2*(i%nx),y0+2*(i//nx)
    else:
        rng=random.Random(seed);seen=set()
        for _ in range(nx*ny):
            if len(seen)==nx*ny:break
            while True:
                i=rng.randrange(nx*ny)
                if i not in seen:seen.add(i);break
            yield x0+2*(i%nx),y0+2*(i//nx)

def mosaic(url,x,y):
    im=Image.new('RGB',(SIZE,SIZE))
    for dy in (0,1):
        for dx in (0,1):
            tx,ty=x+dx,y+dy
            raw=fetch(url.format(z=Z,x=tx,y=ty),RAW/'hist'/str(Z)/str(tx)/f'{ty}.jpg')
            with Image.open(io.BytesIO(raw)) as src:
                if src.size!=(256,256):raise ValueError('Unexpected source tile size')
                im.paste(src.convert('RGB'),(dx*256,dy*256))
    a=np.asarray(im)
    # Reject blank/out-of-coverage tiles before any paid request.
    if (a.std(axis=(0,1)).mean()<7 or np.mean(a.min(axis=2)>248)>.92):return None
    return im

def records():
    (DATA/'samples').mkdir(parents=True,exist_ok=True)
    result=[]
    for p in (DATA/'samples').glob('*/meta.json'):
        try:
            r=json.loads(p.read_text());r['id']=p.parent.name
            if (p.parent/'map.png').exists():result.append(r)
        except (OSError,ValueError):pass
    return sorted(result,key=lambda r:r.get('created',0),reverse=True)

def palette_mask(mask):
    return Image.fromarray(COLORS[np.where(mask==IGNORE,len(CLASSES),mask).clip(0,len(CLASSES))])

def save_mask(folder,mask,reviewed=False):
    mask=np.asarray(mask,dtype=np.uint8)
    if mask.shape!=(SIZE,SIZE) or not np.isin(mask,list(range(len(CLASSES)))+[IGNORE]).all():raise ValueError('Ungültige Klassenmaske')
    write_png(folder/'mask.png',Image.fromarray(mask,'L'))
    write_png(folder/'colors.png',palette_mask(mask))
    meta=json.loads((folder/'meta.json').read_text());meta.update(status='reviewed' if reviewed else 'annotated',reviewed=reviewed,coverage=float((mask!=IGNORE).mean()),updated=time.time());atomic_json(folder/'meta.json',meta)

# Dense RGB perception: Google's documented Nano Banana 3 image segmentation.
# Use official v1beta Interactions REST endpoint; no SDK-version dependency.
import base64
from urllib.error import HTTPError

def prepare_legend(legend,compact=False):
    if not legend:return []
    data,mime=legend
    if mime!='application/pdf':return [(data,mime)]
    import pypdfium2 as pdfium
    doc=pdfium.PdfDocument(data)
    result=[]
    try:
        if compact:
            if len(doc)!=3:raise ValueError('Kurzlegende ist nur für die dreiseitige Uraufnahme-Legende vorgesehen.')
            # The compact mode is explicitly for the user's three-page legend.
            # Keep original symbol drawings and captions, not the irrelevant boundary tables.
            rendered=[]
            for i in (0,1):
                page=doc[i];w,h=page.get_size()
                bitmap=page.render(scale=1800/max(w,h))
                rendered.append(bitmap.to_pil().convert('RGB').copy())
                bitmap.close();page.close()
            def crop(im,box):
                w,h=im.size
                return im.crop(tuple(round(v*(w if j%2==0 else h)) for j,v in enumerate(box)))
            fragments=[
                crop(rendered[0],(.035,.16,.50,.635)), # land use, buildings
                crop(rendered[1],(.025,.16,.385,.36)), # church, buildings
                crop(rendered[1],(.39,.115,.99,.36)), # rivers and bridges
                crop(rendered[1],(.50,.40,.98,.79)), # roads and markers
            ]
            sheet=Image.new('RGB',(1024,1024),(250,248,241))
            for fragment,(x,y,w,h) in zip(fragments,[(8,8,500,1008),(520,8,496,285),(520,300,496,285),(520,592,496,424)]):
                fragment.thumbnail((w,h),Image.Resampling.LANCZOS)
                sheet.paste(fragment,(x,y))
            buf=io.BytesIO();sheet.save(buf,format='JPEG',quality=90)
            return [(buf.getvalue(),'image/jpeg')]
        if len(doc)>12:raise ValueError('PDF-Legende maximal 12 Seiten.')
        for page in doc:
            w,h=page.get_size()
            bitmap=page.render(scale=min(2.5,1600/max(w,h)))
            im=bitmap.to_pil().convert('RGB');buf=io.BytesIO()
            im.save(buf,format='JPEG',quality=95)
            result.append((buf.getvalue(),'image/jpeg'))
            bitmap.close();page.close()
    finally:doc.close()
    return result

def reset_legacy():
    """Remove obsolete Gemini labels, never source rasters or independent SAM results."""
    count=0
    for r in records():
        d=DATA/'samples'/r['id'];meta=json.loads((d/'meta.json').read_text())
        flash_active=meta.get('active_teacher_model')==LITE or (not meta.get('active_teacher_model') and meta.get('teacher_model')==LITE and not meta.get('sam_approved'))
        for p in d.glob('lite-*'):p.unlink(missing_ok=True)
        if flash_active:
            for name in ('mask.png','colors.png','prediction.png'):(d/name).unlink(missing_ok=True)
            meta.update(status='pending',reviewed=False,coverage=0,active_teacher_model=None,updated=time.time())
        if meta.get('teacher_model')==LITE:meta['teacher_model']=meta.get('active_teacher_model')
        meta['pending_teacher_candidates']=[m for m in meta.get('pending_teacher_candidates',[]) if m!=LITE]
        if flash_active or r.get('teacher_model')==LITE or LITE in r.get('pending_teacher_candidates',[]):atomic_json(d/'meta.json',meta)
        if flash_active or r.get('teacher_model')==LITE:continue
        if meta.get('teacher_model') in TEACHERS or meta.get('legacy_gemini_removed') or (meta.get('nano_source') and (d/'nano-mask.png').exists()):continue
        old=(d/'teacher.json').exists() or (d/'gemini-colors.png').exists() or (not meta.get('sam_approved') and (d/'mask.png').exists())
        if not old and meta.get('status') not in ('annotated','reviewed','failed'):continue
        for name in ('teacher.json','gemini-colors.png','gemini-mask.png','gemini-raw.png'):
            (d/name).unlink(missing_ok=True)
        if not meta.get('sam_approved'):
            for name in ('mask.png','colors.png','prediction.png'):(d/name).unlink(missing_ok=True)
            meta.update(status='pending',reviewed=False,coverage=0)
        meta.update(legacy_gemini_removed=True,updated=time.time())
        atomic_json(d/'meta.json',meta);count+=1
    return count

def nano_prompt():
    prompt="""Perform pixel-aligned dense semantic segmentation of the FIRST image, a historical Bavarian cadastral map. Return ONLY a lossless PNG semantic label map of exactly the same entire square geographic extent; no crop, zoom, translation, rotation, margins, legend, borders, handwriting or original texture. Subsequent reference images, if present, are pages of the historical symbol legend, not targets. Inspect them for authentic map notation. Preserve original object positions, scale, boundaries and shapes, including tiny or irregular buildings. Do not invent objects or use modern geography. Paint all pixels with the following EXACT solid RGB colors, no antialiasing, shades, labels or gradients:
""" + '\n'.join(f'{name}: {hexcolor}' for name,_,hexcolor in CLASSES) + """
unknown/ambiguous: #FF00FF. Black is ONLY actual building footprints (including solid black churches). Do not label numerals, text, mountain hachures, waterfalls, individual tree marks or parcel borders as buildings. Distinguish water from road and terrain. Keep each footprint precisely where it exists; preserve narrow roads and actual river banks. If a land class cannot reliably be inferred, use magenta. No regularized geometric approximations. Return the colored mask only, aligned to the first image."""
    prompt += "\nHistorical legend rules (Bavarian survey drawing instructions): Distinguish plain arable fields from meadow/pasture patterns, dense woodland (leaf or conifer symbols), brushwood and gardens. Repeated vegetation symbols inside a parcel are significant: do not flatten them into a plain field automatically. Use garden for clearly identifiable orchards, tree gardens, vineyards or hop gardens; use forest only for actually wooded land, not every tree mark; open grass or pasture with sparse trees remains meadow unless the legend indicates another use. Do not invent a class for uncertain symbols; preserve unknown areas. A church can be a compact dark, filled or hatched architectural footprint, sometimes inside a separately outlined churchyard; only the building itself belongs to building. A clearly depicted chapel footprint or ruined building footprint is also building, not its surrounding plot; a standalone chapel map symbol without a visible footprint must not become an invented building polygon. Ordinary red, yellow, pale or hatched architectural footprints, including farm outbuildings, count too. True roads have their own mapped corridor; coloured cadastral boundaries, fences, parcel lines and height hachures are not roads, buildings or water. Follow the historical legend. Buildings and land use are equally important. Cover the entire first image with confidently identifiable regions, including fields, meadows, forest, gardens, courtyards, roads and water wherever present. Do not stop after buildings. Use economical polygons for large regions and preserve genuinely uncertain areas."
    prompt += """
AUTHORITATIVE TEXT GUIDE TO THE BAVARIAN URAUFNAHME (three-page historical drawing legend, including 1808 instructions). Source-map ink colors are NOT semantic output colors. Interpret geometry, line style, symbols and surrounding context together.

BOUNDARIES AND ENCLOSURES (critical): A pale blue band along a thin line is a Flurgrenze (subdivision of a tax municipality), NOT a river. Blue/cyan also denotes fishing-right boundaries. Such lines may cross villages, roads, buildings or fields without any physical watercourse. Pink/red bands denote state, district, court or tax-municipality boundaries, with different black dash/bar patterns. Thin brown/orange denotes house boundaries; yellow denotes disputed boundaries; turquoise denotes town-quarter or street delimitation; green denotes main-field or hunting boundaries; orange denotes Gewann boundaries; ochre denotes tithe boundaries; yellow-green denotes alpine grazing boundaries. Do not paint these administrative lines as water, road, building or forest. Continue the underlying land class across them where identifiable. Boundaries cutting parcels may be elongated dotted lines; lithographic versions may omit colored bands. Fences, park fences, pickets, hedges, plank fences and walls around gardens/yards have characteristic ticks, dots or double strokes; they are not roads.

ROADS AND PATHS (critical): Recognize the complete connected network, especially narrow lanes between houses, village streets, junctions and paths continuing into fields. Chaussee: prominent paired parallel edges, often with milestones or signposts. Vicinal roads and communication roads: paired lines of varying weight. Allees may have rows of tree symbols alongside a road. Field and woodland tracks may be thin paired or broken/dotted lines; footpaths may be very fine discontinuous lines; corduroy roads have textured sections; sunken roads have shaded/hatched sides. Follow actual visible corridors and their width; for a single-line footpath use a narrow mask centered on the trace. Do not require brown ink or a filled surface. At village junctions trace the connected open corridor between building footprints, including short links and narrow alleys; do not classify entire yards as roads. A parcel boundary or fence alone is insufficient evidence of a path. Railway tracks are not ordinary roads. Turquoise street delimitation can support road recognition only when actual street geometry is present.

WATER: Rivers and streams have coherent channels, banks, often pale blue wash within the channel, meanders and connections to other water features. Narrow genuine streams can be single traces; distinguish them from blue administrative lines by hydrological continuity and channel evidence. Ponds have enclosed water surfaces; canals have defined channels. Old abandoned channels, dried ponds, underground canals, dams, embankments, weirs, fascine works, bank protection and water-control structures are not automatically open water. Bridges (wood, stone, iron, chain, pontoon and footbridges) cross actual channels; label only the crossing structure as bridge. Mills and sawmills may have separate building footprints and wheel symbols; a wheel symbol is not a pond or building by itself.

BUILDINGS: In the monochrome legend inhabited and uninhabited buildings have distinct solid or shaded footprint symbols. In the colored legend residential buildings can be pale, agricultural/outbuildings yellow, public buildings hatched reddish, ruins yellow outlines, burned sites diagonally marked. Churches may be dark or hatched footprints within a separate churchyard. Preserve each visible footprint, including small outbuildings, not whole parcels. Geometric survey points, wells, mining symbols, standalone field chapels, crosses, boundary stones, trees, milestones and lettering are not building footprints. Do not fill the empty interior of a ruin unless the mapped footprint supports it.

LAND USE: Blank agricultural parcels denote fields; deciduous and coniferous woodland have distinct repeated tree patterns; brushwood has shrub symbols. Meadows, marshy meadows, pastures/waste ground and bogs have distinct sparse or dense vegetation marks; use meadow for clearly grassy land, forest for actual woodland, and unknown for ambiguous bog/waste surfaces. Gardens have bounded patterned beds; vineyards and hop gardens have repeated specialized plant/support symbols. Use garden for these identifiable cultivated plots. Courtyards are actual open domestic or farmyard surfaces, not entire settlements. Quarry, clay pit, sand pit, rock hachures, lime kiln and charcoal-site symbols do not by themselves imply any of the target land classes.

Before returning the mask, visually recheck every blue line crossing a settlement and every connected village lane. Preserve the exact source alignment. Use the specified output palette only; genuinely uncertain pixels remain magenta. This text guide applies even when no PDF reference is uploaded.
"""
    prompt += "\nSTRICT IMAGE EDIT, NOT A REDRAW: Use the first image as an immutable spatial template. Output a single flat RGB PNG raster mask, not SVG, JSON, polygons or text. Keep the original square 1:1 aspect ratio, all four corners, exact geographic extent, orientation and relative coordinates. Recolor the existing pixels in place. No shifting, stretching, perspective correction, cropping, padding, rotation, mirroring, or simplification of footprints. At any output resolution every normalized pixel coordinate must refer to the identical location in the original 512 x 512 map. Use only the exact solid class colors, with no gradients or antialiasing. Preserve narrow paths and tiny buildings. The output will be used as pixel-aligned supervision for a segmentation neural network."
    return prompt

def annotate(key,folder,legend_pages=None,log=lambda message:None):
    def part(data,mime):return {'type':'image','mime_type':mime,'data':base64.b64encode(data).decode('ascii')}
    prompt=nano_prompt()
    inputs=[part((folder/'map.png').read_bytes(),'image/png')]
    inputs.extend(part(data,mime) for data,mime in (legend_pages or []))
    inputs.append({'type':'text','text':prompt})
    log(f'Nano Banana: Anfrage wird gesendet ({len(inputs)-1} Referenzbilder, Timeout 300 s).')
    payload={'model':MODEL,'input':inputs,'generation_config':{'thinking_level':'high'},'response_format':{'type':'image','mime_type':'image/png','image_size':'1K','aspect_ratio':'1:1'}}
    req=Request('https://generativelanguage.googleapis.com/v1beta/interactions',data=json.dumps(payload).encode(),headers={'x-goog-api-key':key,'Content-Type':'application/json','Api-Revision':'2026-05-20'},method='POST')
    try:
        with urlopen(req,timeout=300) as f:response=json.load(f)
    except HTTPError as exc:
        # No retry: image calls can incur charges. Never print key or uploaded bytes.
        raise RuntimeError(f'Nano Banana 3 API HTTP {exc.code}: Modellzugriff, Abrechnung oder Kontingent prüfen.') from None
    log('Nano Banana: API-Antwort erhalten; Bildmaske wird extrahiert.')
    usage=response.get('usage') or {}
    ins=int(usage.get('total_input_tokens') or 0)
    thoughts=int(usage.get('total_thought_tokens') or 0)
    outs=int(usage.get('total_output_tokens') or 0)
    image_parts=[c for step in response.get('steps',[]) if step.get('type')=='model_output' for c in step.get('content',[]) if c.get('type')=='image' and c.get('data')]
    # 1K image price plus reported input/thinking; conservatively cover any excess output tokens.
    cost=(ins*1.50+thoughts*7.50+max(0,outs-1120*len(image_parts))*7.50)/1e6+.0336*len(image_parts)
    meta=json.loads((folder/'meta.json').read_text());meta.update(teacher_model=MODEL,last_request_cost_usd=cost,last_request_model=MODEL,last_request_input_tokens=ins,last_request_output_tokens=outs+thoughts,input_tokens=meta.get('input_tokens',0)+ins,output_tokens=meta.get('output_tokens',0)+outs+thoughts,cost_usd=meta.get('cost_usd',0)+cost)
    atomic_json(folder/'meta.json',meta)
    log(f'Nano Banana: {len(image_parts)} Bildteile, {ins} Eingabe-, {outs} Ausgabe-, {thoughts} Thinking-Tokens; ca. ${cost:.4f}.')
    if len(image_parts)!=1:raise ValueError(f'Nano Banana: {len(image_parts)} statt einer Bildmaske erhalten.')
    raw=base64.b64decode(image_parts[0]['data'],validate=True)
    store_nano_image(folder,raw,source='api',log=log)
    return cost

def store_nano_image(folder,raw,source='gemini-chat',log=lambda message:None):
    """Import a raster mask locally, sharing the API's palette conversion."""
    with Image.open(io.BytesIO(raw)) as im:
        formats=('PNG',) if source=='api' else ('PNG','JPEG','WEBP')
        if im.format not in formats or im.width!=im.height or not SIZE<=im.width<=4096:
            raise ValueError('Quadratische Bildmaske mit 512–4096 Pixeln erforderlich (PNG empfohlen).')
        if getattr(im,'is_animated',False):raise ValueError('Nur einzelne Standbilder sind zulässig.')
        if 'A' in im.getbands() or 'transparency' in im.info:
            rgba=im.convert('RGBA')
            rgb=Image.new('RGB',im.size,(255,0,255));rgb.paste(rgba,mask=rgba.getchannel('A'))
        else:rgb=im.convert('RGB')
        a=np.array(rgb.resize((SIZE,SIZE),Image.Resampling.NEAREST),dtype=np.int32)
    distances=np.stack([((a-c.astype(np.int32))**2).sum(axis=2) for c in COLORS],axis=0)
    nearest=distances.argmin(0);closest=distances.min(0)
    mask=np.where((closest<=45**2)&(nearest<len(CLASSES)),nearest,IGNORE).astype(np.uint8)
    coverage=float((mask!=IGNORE).mean())
    if coverage<.01:raise ValueError('Bildmaske enthält nahezu keine verwertbaren Klassen.')
    write_png(folder/'gemini-raw.png',rgb)
    save_candidate(folder,mask,MODEL)
    meta=json.loads((folder/'meta.json').read_text())
    if meta.get('reviewed'):
        pending=set(meta.get('pending_teacher_candidates',[]));pending.add(MODEL)
        meta['pending_teacher_candidates']=sorted(pending)
    meta.update(nano_source=source,nano_coverage=coverage,updated=time.time())
    atomic_json(folder/'meta.json',meta)
    log(f'Nano Banana ({source}): {coverage:.1%} verwertbare Pixel; Kandidatenmaske gespeichert.')
    return coverage

def candidate_exists(folder,model):
    return (folder/(TEACHERS[model]+'-mask.png')).exists()

def save_candidate(folder,mask,model):
    prefix=TEACHERS[model]
    write_png(folder/(prefix+'-mask.png'),Image.fromarray(mask,'L'))
    write_png(folder/(prefix+'-colors.png'),palette_mask(mask))
    meta=json.loads((folder/'meta.json').read_text())
    # Never overwrite reviewed labels until the user expressly approves a candidate.
    if not meta.get('reviewed'):
        save_mask(folder,mask,reviewed=False)
        meta=json.loads((folder/'meta.json').read_text())
        meta['active_teacher_model']=model
    meta['updated']=time.time()
    atomic_json(folder/'meta.json',meta)

def migrate_nano_candidates():
    import shutil
    for row in records():
        d=DATA/'samples'/row['id']
        if row.get('teacher_model')==MODEL and row.get('active_teacher_model') in (None,MODEL) and not row.get('sam_approved') and (d/'mask.png').exists() and not candidate_exists(d,MODEL):
            shutil.copy2(d/'mask.png',d/'nano-mask.png')
            shutil.copy2(d/'colors.png',d/'nano-colors.png')
            meta=json.loads((d/'meta.json').read_text());meta['active_teacher_model']=MODEL;atomic_json(d/'meta.json',meta)

def annotate_helium(key,folder,legend_pages=None,model=HELIUM,max_tokens=4096):
    """Documented structured segmentation format, not a native RGB image."""
    def part(data,mime):return {'type':'image','mime_type':mime,'data':base64.b64encode(data).decode('ascii')}
    prompt="""Give segmentation masks for objects and land-use regions in the FIRST image, a historical Bavarian cadastral map. Subsequent reference images are the map legend, not targets. Output JSON boxes with box_2d [ymin,xmin,ymax,xmax] and mask as a closed contour polygon of [x,y] in FULL IMAGE coordinates (both normalized 0..1000), label exactly one of: """+', '.join(c[0] for c in CLASSES)+""". Trace true outlines, not bounding rectangles. Every real building footprint separately; solid black churches count as buildings, but letters, mountain hachures, waterfalls, field boundaries and tree symbols never do. Preserve irregular outlines. Identify true water, roads and bridges. Do not invent objects. Leave uncertain areas unlabeled. Use the fewest contour vertices that preserve shape, especially for large simple areas. Add no explanatory text."""
    prompt += "\nHistorical legend rules (Bavarian survey drawing instructions): Distinguish plain arable fields from meadow/pasture patterns, dense woodland (leaf or conifer symbols), brushwood and gardens. Repeated vegetation symbols inside a parcel are significant: do not flatten them into a plain field automatically. Use garden for clearly identifiable orchards, tree gardens, vineyards or hop gardens; use forest only for actually wooded land, not every tree mark; open grass or pasture with sparse trees remains meadow unless the legend indicates another use. Do not invent a class for uncertain symbols; preserve unknown areas. A church can be a compact dark, filled or hatched architectural footprint, sometimes inside a separately outlined churchyard; only the building itself belongs to building. A clearly depicted chapel footprint or ruined building footprint is also building, not its surrounding plot; a standalone chapel map symbol without a visible footprint must not become an invented building polygon. Ordinary red, yellow, pale or hatched architectural footprints, including farm outbuildings, count too. True roads have their own mapped corridor; coloured cadastral boundaries, fences, parcel lines and height hachures are not roads, buildings or water. Follow the full historical legend. FIRST output broad land-use polygons covering the map from top to bottom, including parcels touching image edges. Blank agricultural parcels are field when supported by the legend; patterned grass parcels are meadow. Trace the full width of roads as corridors, not centerlines. Include gardens, courtyards, forest and water wherever evidenced. THEN output individual buildings and bridges. Broad background polygons may underlie smaller objects; the renderer overlays buildings and roads. Do not trace elaborate holes around buildings or repeat shared boundaries unnecessarily. Use compact contours for broad parcels, retaining precise building outlines. Do not leave recognizable land blank merely because it lacks a discrete object. Unknown is reserved for genuinely ambiguous regions. Inspect small enclosed cultivated plots beside houses, striped vegetable beds and ornamental gardens carefully; label these garden, not courtyard. Courtyard is only actual open yard or square, not an entire built-up district. Identify internal streets separately. Look for historical watermill wheel symbols along waterways; report only clearly visible symbols in the separate mill_wheels array, with x and y normalized to the first image, not as buildings or land-use polygons."
    if model==LITE:
        prompt="""Segment the FIRST image, a historical Bavarian cadastral map. Other images are reference legends only. Identify both individual building footprints and land-use regions with equal priority. Return boxes with label and mask. Each mask is a FLAT list of alternating x,y coordinates normalized to 0..1000 relative to the entire first image. Example of a four-corner polygon: [120,200,160,200,160,240,120,240]. Use at least three distinct vertices, tracing actual outlines, not bounding boxes. Never repeat a rectangle's four bounds as vertices. Include all confidently identified land-use regions; do not stop after buildings. Labels: """+', '.join(c[0] for c in CLASSES)+""". Buildings may be red, yellow, pale, black or hatched. Ignore text, vegetation symbols, fences and parcel boundaries. Leave uncertain areas unlabeled."""
    inputs=[part((folder/'map.png').read_bytes(),'image/png')]
    inputs.extend(part(data,mime) for data,mime in (legend_pages or []))
    inputs.append({'type':'text','text':prompt})
    schema={'type':'object','properties':{'boxes':{'type':'array','items':{'type':'object','properties':{'box_2d':{'type':'array','items':{'type':'integer'}},'mask':{'type':'array','items':{'type':'array','items':{'type':'integer'}}},'label':{'type':'string'}},'required':['box_2d','mask','label']}}},'required':['boxes']}
    schema['properties']['mill_wheels']={'type':'array','items':{'type':'object','properties':{'x':{'type':'integer'},'y':{'type':'integer'}},'required':['x','y']}}
    schema['required'].append('mill_wheels')
    if model==LITE:
        schema={'type':'object','properties':{'boxes':{'type':'array','items':{'type':'object','properties':{'mask':{'type':'array','items':{'type':'integer','minimum':0,'maximum':1000}},'label':{'type':'string','enum':[c[0] for c in CLASSES]}},'required':['mask','label']}}},'required':['boxes']}
    payload={'model':model,'input':inputs,'generation_config':{'thinking_level':'minimal','max_output_tokens':max_tokens},'response_format':{'type':'text','mime_type':'application/json','schema':schema}}
    if not max_tokens:payload['generation_config'].pop('max_output_tokens',None)
    req=Request('https://generativelanguage.googleapis.com/v1beta/interactions',data=json.dumps(payload).encode(),headers={'x-goog-api-key':key,'Content-Type':'application/json','Api-Revision':'2026-05-20'},method='POST')
    try:
        with urlopen(req,timeout=300) as f:response=json.load(f)
    except HTTPError as exc:
        raise RuntimeError(f'{model} API HTTP {exc.code}: Modellzugriff, Abrechnung oder Kontingent prüfen.') from None
    usage=response.get('usage') or {};ins=int(usage.get('total_input_tokens') or 0);outs=int(usage.get('total_output_tokens') or 0)+int(usage.get('total_thought_tokens') or 0)
    in_rate,out_rate=CONTOUR_RATES[model];cost=(ins*in_rate+outs*out_rate)/1e6
    meta=json.loads((folder/'meta.json').read_text());meta.update(teacher_model=model,last_request_cost_usd=cost,last_request_model=model,last_request_input_tokens=ins,last_request_output_tokens=outs,input_tokens=meta.get('input_tokens',0)+ins,output_tokens=meta.get('output_tokens',0)+outs,cost_usd=meta.get('cost_usd',0)+cost);atomic_json(folder/'meta.json',meta)
    raw=''.join(c.get('text','') for step in response.get('steps',[]) if step.get('type')=='model_output' for c in step.get('content',[]) if c.get('type')=='text')
    (folder/(TEACHERS[model]+'-response.json')).write_text(raw,encoding='utf-8')
    data=json.loads(raw)
    mask=Image.new('L',(SIZE,SIZE),IGNORE);draw=ImageDraw.Draw(mask)
    lookup={name:i for i,(name,_,_) in enumerate(CLASSES)}
    order={name:i for i,name in enumerate(('meadow','field','forest','garden','courtyard','water','road','building','bridge'))}
    from collections import Counter
    supplied=Counter(obj.get('label') for obj in data['boxes'])
    accepted=Counter()
    # Infer a consistent axis convention from the response bounding boxes.
    axis_votes=[0,0]
    for obj in data['boxes']:
        p=obj.get('mask'); b=obj.get('box_2d')
        if not isinstance(b,list) or len(b)!=4 or not all(isinstance(v,int) for v in b) or not isinstance(p,list) or not p or not all(isinstance(q,list) and len(q)==2 and all(isinstance(v,int) for v in q) for q in p):continue
        x0,x1=min(q[0] for q in p),max(q[0] for q in p)
        y0,y1=min(q[1] for q in p),max(q[1] for q in p)
        e0=sum(abs(u-v) for u,v in zip(b,[y0,x0,y1,x1]))
        e1=sum(abs(u-v) for u,v in zip(b,[x0,y0,x1,y1]))
        if abs(e0-e1)>20:axis_votes[int(e1<e0)]+=1
    swap_axes=model==HELIUM and axis_votes[1]>axis_votes[0]
    for obj in sorted(data['boxes'],key=lambda x:order.get(x.get('label'),-1)):
        label=obj.get('label');pts=obj.get('mask');box=obj.get('box_2d')
        if model==LITE:
            if not isinstance(pts,list) or len(pts)<6 or len(pts)%2 or not all(isinstance(v,int) and 0<=v<=1000 for v in pts):continue
            pts=[pts[i:i+2] for i in range(0,len(pts),2)]
            if len(set(map(tuple,pts)))<3:continue
            area=abs(sum(x*v-u*y for (x,y),(u,v) in zip(pts,pts[1:]+pts[:1])))
            if area==0:continue
            box=[min(p[1] for p in pts),min(p[0] for p in pts),max(p[1] for p in pts),max(p[0] for p in pts)]
        if label not in lookup or not isinstance(pts,list) or len(pts)<3:continue
        if not all(isinstance(p,list) and len(p)==2 and all(isinstance(v,int) and 0<=v<=1000 for v in p) for p in pts):continue
        if len(set(map(tuple,pts)))<3:continue
        if not abs(sum(x*v-u*y for (x,y),(u,v) in zip(pts,pts[1:]+pts[:1]))):continue
        if swap_axes:pts=[[y,x] for x,y in pts]
        # The polygon is authoritative; redundant model bounding boxes are not.
        accepted[label]+=1
        draw.polygon([(round(x*(SIZE-1)/1000),round(y*(SIZE-1)/1000)) for x,y in pts],fill=lookup[label])
    a=np.asarray(mask)
    if (a!=IGNORE).mean()<(.001 if model==LITE else .01):raise ValueError('Modell lieferte nahezu keine verwertbaren Konturen.')
    meta=json.loads((folder/'meta.json').read_text());meta['contour_diagnostics']={name:{'received':supplied[name],'accepted':accepted[name],'pixels':int((a==idx).sum())} for name,idx in lookup.items()};atomic_json(folder/'meta.json',meta)
    wheels=[]
    for w in data.get('mill_wheels',[]):
        if isinstance(w,dict) and all(isinstance(w.get(k),int) and 0<=w[k]<=1000 for k in ('x','y')):
            x,y=w['x'],w['y']
            if swap_axes:x,y=y,x
            wheels.append({'x':x,'y':y,'reviewed':False})
    atomic_json(folder/'helium-mill-wheels.json',{'coordinate_system':'xy_normalized_1000','features':wheels})
    meta=json.loads((folder/'meta.json').read_text());meta['helium_mill_wheels']=wheels;atomic_json(folder/'meta.json',meta)
    save_candidate(folder,a,model)
    return cost


def sam31_prompts(buildings_only=True):
    return SAM31_BUILDINGS if buildings_only else SAM31_LAND+SAM31_BUILDINGS

def resolve_sam31_prompts(buildings_only,custom=None):
    if not custom:return sam31_prompts(buildings_only)
    if not isinstance(custom,list) or not 1<=len(custom)<=30:raise ValueError('1–30 SAM-Prompts erforderlich.')
    result=[]
    for label,prompt in custom:
        if type(label) is not int or not 0<=label<len(CLASSES) or not isinstance(prompt,str) or not 1<=len(prompt.strip())<=200:raise ValueError('Ungültiger SAM-Prompt.')
        if not buildings_only or label==0:result.append((label,prompt.strip()))
    if not result:raise ValueError('Keine passenden SAM-Prompts.')
    return result

def annotate_sam31(key,folder,buildings_only,threshold,log,stop,custom_prompts=None):
    """Meta Responses API: native cropped binary rasters, not generated polygons."""
    from meta_sam_parser import CompletedOutcome,image_segmentation_format,records_of_kind,decode_mask_to_raster
    from urllib.error import URLError
    image='data:image/png;base64,'+base64.b64encode((folder/'map.png').read_bytes()).decode('ascii')
    with Image.open(folder/'map.png') as im:
        if im.size!=(SIZE,SIZE):raise ValueError('SAM 3.1 benötigt die unveränderte Originalkachel.')
    mask=np.full((SIZE,SIZE),IGNORE,np.uint8)
    prompts=resolve_sam31_prompts(buildings_only,custom_prompts)
    preview=folder/'sam31-preview.png'
    preview.unlink(missing_ok=True)
    total=0
    for i,(label,prompt) in enumerate(prompts,1):
        if stop.is_set():return False
        log(f'SAM 3.1 · {folder.name} · {CLASSES[label][1]} ({i}/{len(prompts)})')
        payload={'model':SAM31,'input':[{'type':'message','role':'user','content':[{'type':'input_text','text':prompt},{'type':'input_image','image_url':image}]}],'stream':True,'metadata':{'mask_encoding':'one_bit','include_confidence':'true'}}
        request=Request('https://api.meta.ai/v1/responses',data=json.dumps(payload).encode(),headers={'Authorization':'Bearer '+key,'Content-Type':'application/json','Accept':'text/event-stream'},method='POST')
        # Reserve one request against the local budget, even if its billing status is unknown.
        meta=json.loads((folder/'meta.json').read_text())
        meta.update(teacher_model=SAM31,last_request_model=SAM31,last_request_input_tokens=0,last_request_output_tokens=0,last_request_cost_usd=i*SAM31_RATE,cost_usd=meta.get('cost_usd',0)+SAM31_RATE,updated=time.time())
        atomic_json(folder/'meta.json',meta)
        parser=image_segmentation_format().create_parser()
        parts=[];terminal=False;final_text=None;completed_text=[]
        try:
            with urlopen(request,timeout=90) as response, (folder/f'sam31-stream-{i:02d}.jsonl').open('wb') as trace:
                for line in response:
                    if not line.startswith(b'data:'):continue
                    data=line[5:].strip()
                    if not data or data==b'[DONE]':continue
                    trace.write(data+b'\n');trace.flush()
                    event=json.loads(data);kind=event.get('type')
                    if kind=='response.output_text.delta':
                        parts.append(event.get('delta',''))
                    elif kind=='response.output_text.done':
                        final_text=event.get('text')
                    elif kind=='response.content_part.done' and event.get('part',{}).get('type')=='output_text':
                        final_text=event['part'].get('text')
                    elif kind=='response.completed':
                        terminal=True
                        for item in event.get('response',{}).get('output',[]):
                            for part in item.get('content',[]):
                                if part.get('type')=='output_text' and isinstance(part.get('text'),str):completed_text.append(part['text'])
                        break
                    elif kind in ('response.failed','response.incomplete','error'):
                        raise RuntimeError('Meta hat die Segmentierung nicht abgeschlossen.')
        except HTTPError as exc:
            raise RuntimeError(f'Meta API HTTP {exc.code}: API-Key, Abrechnung und Modellzugriff prüfen.') from None
        except (URLError,TimeoutError) as exc:
            raise RuntimeError('Meta API: Netzwerkfehler oder Zeitlimit (90 s). Kein automatischer Neuversuch.') from None
        if not terminal:raise RuntimeError('Meta API: Antwortstream vorzeitig beendet.')
        raw=''.join(parts) or final_text or ''.join(completed_text) or ''
        (folder/f'sam31-response-{i:02d}.txt').write_text(raw,encoding='utf-8')
        if not raw.strip():raise RuntimeError('Meta-Antwort ohne extrahierbare Textdaten. Vollständiger Stream: '+str(folder/f'sam31-stream-{i:02d}.jsonl'))
        parser.push(raw)
        result=parser.finish(CompletedOutcome()).result
        matches=records_of_kind(result.records,'mask')
        if raw.strip() and not matches:raise RuntimeError('SAM 3.1: Antwort enthält keine dekodierbaren Masken.')
        accepted=0
        for record in matches:
            if record.confidence is not None and record.confidence<threshold:continue
            b=record.bounds
            if b is None:continue
            x0,y0,x1,y1=b.left,b.top,b.right,b.bottom
            if not (0<=x0<x1<=SIZE and 0<=y0<y1<=SIZE):raise RuntimeError('SAM 3.1: Maskenposition liegt außerhalb der Originalkachel.')
            m=record.mask
            raster=np.frombuffer(decode_mask_to_raster(m),dtype=np.uint8).reshape((m.height,m.width))
            local=np.asarray(Image.fromarray(raster).resize((x1-x0,y1-y0),Image.Resampling.NEAREST),dtype=bool)
            if not local.any():continue
            mask[y0:y1,x0:x1][local]=label
            accepted+=1
        total+=accepted
        write_png(preview,palette_mask(mask))
        meta=json.loads((folder/'meta.json').read_text());meta.update(updated=time.time(),sam31_objects=total);atomic_json(folder/'meta.json',meta)
        log(f'SAM 3.1 · {prompt}: {len(matches)} erkannt, {accepted} nach Filter · {i}/{len(prompts)} abgeschlossen')
    meta=json.loads((folder/'meta.json').read_text());meta.update(sam31_buildings_only=buildings_only,sam31_threshold=threshold,sam31_objects=total);atomic_json(folder/'meta.json',meta)
    if total==0:raise ValueError('SAM 3.1: Keine verwendbaren Masken. Prompts oder Schwelle ändern; keine neue Trainingsmaske gespeichert.')
    save_candidate(folder,mask,SAM31)
    preview.unlink(missing_ok=True)
    return True
