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
MODEL='gemini-3.1-flash-lite'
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

def sample_positions(bounds,mode,seed=2027):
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

def legend_context(legend):
    from google.genai import types
    contents=[PROMPT]
    if legend:
        contents[0]+=" The reference legend precedes the final map image. Annotate ONLY the final map image."
        contents.append(types.Part.from_bytes(data=legend[0],mime_type=legend[1]))
    return contents

def annotate(client,folder,legend=None,cache=None):
    from google.genai import types
    contents=[] if cache else legend_context(legend)
    contents.append(types.Part.from_bytes(data=(folder/'map.png').read_bytes(),mime_type='image/png'))
    response=client.models.generate_content(model=MODEL,contents=contents,config=types.GenerateContentConfig(response_mime_type='application/json',response_schema=Annotation,max_output_tokens=MAX_OUTPUT,temperature=0.1,cached_content=cache))
    usage=response.usage_metadata
    ins=int(getattr(usage,'prompt_token_count',0) or 0);outs=int(getattr(usage,'candidates_token_count',0) or 0)+int(getattr(usage,'thoughts_token_count',0) or 0)
    cached=int(getattr(usage,'cached_content_token_count',0) or 0)
    # Conservative estimate: cached input charged at full input rate here.
    cost=(ins*IN_RATE+outs*OUT_RATE)/1e6
    # Persist actual token usage even if the response proves unusable.
    meta=json.loads((folder/'meta.json').read_text());meta['cached_tokens']=meta.get('cached_tokens',0)+cached;meta['input_tokens']=meta.get('input_tokens',0)+ins;meta['output_tokens']=meta.get('output_tokens',0)+outs;meta['cost_usd']=meta.get('cost_usd',0)+cost;atomic_json(folder/'meta.json',meta)
    raw=response.text or '';(folder/'teacher.json').write_text(raw,encoding='utf-8')
    ann=Annotation.model_validate_json(raw)
    mask=Image.new('L',(SIZE,SIZE),IGNORE)
    lookup={name:i for i,(name,_,_) in enumerate(CLASSES)}
    # Background first; exact building and bridge polygons take precedence.
    order={'meadow':0,'field':0,'forest':0,'garden':1,'courtyard':2,'water':3,'road':4,'building':5,'bridge':6}
    def points(raw):
        if len(raw)<3 or len(raw)>500:return None
        if any(len(v)!=2 or not (0<=v[0]<=1000 and 0<=v[1]<=1000) for v in raw):return None
        return [(round(x*(SIZE-1)/1000),round(y*(SIZE-1)/1000)) for x,y in raw]
    for region in sorted(ann.regions,key=lambda r:order.get(r.label,-1)):
        if region.label not in lookup:continue
        pts=points(region.points)
        if pts is None:continue
        layer=Image.new('L',(SIZE,SIZE),0);draw=ImageDraw.Draw(layer);draw.polygon(pts,fill=255)
        for hole in region.holes:
            hp=points(hole)
            if hp:draw.polygon(hp,fill=0)
        mask.paste(lookup[region.label],mask=layer)
    a=np.asarray(mask)
    if (a!=IGNORE).mean()<.01:raise ValueError('Gemini lieferte nahezu keine verwertbaren Flächen.')
    save_mask(folder,a)
    return cost
