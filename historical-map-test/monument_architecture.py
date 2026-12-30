"""Monument architecture from public Wikipedia lists (factual fields only).
No BLfD WFS, no modern 3D download, no AI requests.
"""
import json, math, re
from collections import defaultdict
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlparse, parse_qs
from pyproj import Transformer
from shapely.geometry import Point, Polygon, LineString
from shapely.errors import GEOSException
from shapely.affinity import affine_transform

class Cells(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows=[];self.row=None;self.cell=None;self.depth=0
    def handle_starttag(self,tag,attrs):
        attrs=dict(attrs)
        if tag=='tr':
            if self.row is None:self.row=[];self.depth=0
            else:self.depth+=1
        elif tag=='td' and self.row is not None and not self.depth:
            self.cell={'text':[],'links':[]};self.row.append(self.cell)
        elif self.cell is not None:
            if tag=='a':self.cell['links'].append(attrs.get('href',''))
            elif tag in ('br','p','li'):self.cell['text'].append(' ')
    def handle_endtag(self,tag):
        if tag=='td' and not self.depth:self.cell=None
        if tag=='tr' and self.row is not None:
            if self.depth:self.depth-=1
            else:self.rows.append(self.row);self.row=None;self.cell=None
    def handle_data(self,data):
        if self.cell is not None:self.cell['text'].append(data)

def coordinates(link):
    url=urlparse(link)
    if 'geohack' not in url.path.lower() and 'geohack' not in url.netloc.lower():return
    p=parse_qs(url.query).get('params',[''])[0].split('_')
    try:
        lat_end=next(i for i,v in enumerate(p) if v in ('N','S'))
        lon_end=next(i for i,v in enumerate(p) if v in ('E','W','O'))
        def deg(vals):return sum(float(x)/60**i for i,x in enumerate(vals))
        lat=deg(p[:lat_end])*(-1 if p[lat_end]=='S' else 1)
        lon=deg(p[lat_end+1:lon_end])*(-1 if p[lon_end]=='W' else 1)
        if 47<=lat<=51 and 8<=lon<=14:return lon,lat
    except (ValueError,StopIteration,IndexError):pass

def architecture(text,year):
    s=text.casefold()
    roofs=[]
    for pattern,label in [('mansard','Mansarddach'),('halbwalm|krüppelwalm','Halbwalmdach'),('satteldach','Satteldach'),('(?<!halb)(?<!krüppel)walmdach','Walmdach'),('zeltdach','Zeltdach'),('pultdach','Pultdach'),('flachdach','Flachdach')]:
        if re.search(pattern,s):roofs.append(label)
    nums={'ein':1,'zwei':2,'drei':3,'vier':4,'fünf':5,'sechs':6}
    storeys=set(nums[a] for a in re.findall(r'\b(ein|zwei|drei|vier|fünf|sechs)geschossig',s))
    storeys.update(int(a) for a in re.findall(r'\b([1-6])[- ]?geschossig',s))
    features=[label for pattern,label in [('zwiebelhaube|zwiebelturm','Zwiebelhaube'),('flankenturm','Flankenturm'),('dachreiter','Dachreiter'),('pilaster','Pilastergliederung'),('lisene','Lisenen'),('stuckfassade|fassadenstuck','Stuckfassade'),('fachwerk','Fachwerk'),('erker','Erker'),('kniestock','Kniestock'),('giebelständig','giebelständig'),('traufständig','traufständig'),('barock','Barock'),('renaissance','Renaissance'),('gotisch','Gotik'),('schweifgiebel','Schweifgiebel'),('treppengiebel','Treppengiebel'),('stufengiebel','Stufengiebel'),('gesims','Gesims'),('quader','Quadergliederung'),('segmentbog','Segmentbogen'),('rundbog','Rundbogen'),('korbbog','Korbbogen'),('zierfachwerk','Zierfachwerk'),('bruchstein','Bruchstein'),('sandstein','Sandstein'),('putzbau','Putzbau'),('mauerwerk','Mauerwerk'),('zwiebelhaube','Turmhaube')] if re.search(pattern,s)]
    dates=[]; spans=[]
    for m in re.finditer(r'\b(1[0-9]{3}|20[0-9]{2})(?:\s*[-–/]\s*(\d{2,4}))?\b',s):
        a=int(m[1]);b=int(m[2]) if m[2] else a
        if m[2] and len(m[2])==2:b=(a//100)*100+b
        if b<a:b=a
        spans.append((a,b));dates.append(str(a) if a==b else f'{a}–{b}')
    for m in re.finditer(r'(?:(anfang|mitte|ende|[1-4]\.\s*viertel|erste hälfte|zweite hälfte)\s+)?(\d{1,2})\.\s*(?:jahrhundert|jh\.?)',s):
        c=int(m[2]);a=(c-1)*100;b=c*100
        if not 10<=c<=21:continue
        part=m[1] or ''
        if 'viertel' in part:a+=25*(int(part[0])-1);b=a+25
        elif part in ('anfang','erste hälfte'):b=a+(25 if part=='anfang' else 50)
        elif part in ('ende','zweite hälfte'):a=b-(25 if part=='ende' else 50)
        elif part=='mitte':a+=25;b-=25
        spans.append((a,b));dates.append(f'{c}. Jh.'+(f' ({part})' if part else ''))
    # Never assume that the current roof or facade already existed in the scene year.
    usable=bool(spans) and max(b for a,b in spans)<=year and not re.search(r'\b(?:erneuert|umbau|umgebaut|wiederaufgebaut|rekonstruiert|modernisiert)\b',s)
    return dict(roof_forms=roofs,storeys=next(iter(storeys)) if len(storeys)==1 else None,
                features=features,dates=list(dict.fromkeys(dates)),period_compatible=usable)

def fetch_monuments(path,meta,year):
    from historical_objects import get
    path=Path(path); file=path/'historical-objects-monuments-v1.json'
    if file.exists():
        try:
            old=json.loads(file.read_text())
            if old.get('year')==year and old.get('bbox')==meta['bbox']:return file
        except (OSError,ValueError):pass
    west,south,east,north=Transformer.from_crs(meta['crs'],4326,always_xy=True).transform_bounds(*meta['bbox'])
    api='https://de.wikipedia.org/w/api.php'
    names=[str(meta.get('place','')).split(' · ')[0].strip()]
    rows=[];seen=set();searched=set();successful=False
    def search(name):
        nonlocal successful
        if not name or name in searched:return
        searched.add(name)
        data=get(api,{'action':'query','list':'search','srsearch':'intitle:"Liste der Baudenkmäler in" '+name,'srlimit':4,'format':'json'})
        for hit in data.get('query',{}).get('search',[]):
            title=hit.get('title','')
            if not title.startswith('Liste der Baudenkmäler in ') or title in seen:continue
            seen.add(title)
            data=get(api,{'action':'parse','page':title,'prop':'text|revid','redirects':1,'format':'json','formatversion':2})
            parsed=data.get('parse',{})
            if not parsed.get('text') or not parsed.get('revid'):continue
            successful=True
            parser=Cells();parser.feed(parsed['text'])
            for cells in parser.rows:
                texts=[' '.join(''.join(c['text']).split()) for c in cells]
                for i,t in enumerate(texts):
                    m=re.search(r'\bD-\d+-\d+-\d+-\d+\b',t)
                    if not m or i<3:continue
                    point=next((v for c in cells[:i] for link in c['links'] if (v:=coordinates(link))),None)
                    if not point or not (west<=point[0]<=east and south<=point[1]<=north):continue
                    name=re.sub(r'\(?\s*Wikidata\s*\)?','',texts[i-2]).strip(' ()')
                    desc=texts[i-1]
                    if not name or re.search(r'kriegerdenkmal|bildstock|brunnen|grabmal|wegkreuz|brücke|meilenstein|friedhofsmauer|steinfigur',name,re.I):continue
                    a=architecture(desc,year)
                    if not (a['roof_forms'] or a['storeys'] or re.search(r'haus|rathaus|kirche|kapelle|stadel|scheune|mühle|schloss|pfarrhof|gasthof|gebäude',name,re.I)):continue
                    rows.append(dict(kind='monument',name=name,lon=point[0],lat=point[1],monument_id=m[0],
                                     address=texts[i-3].replace('(Standort)','').strip(),architecture=a,
                                     source='Wikipedia – '+title,license='CC BY-SA 4.0',
                                     url='https://de.wikipedia.org/w/index.php?oldid='+str(parsed['revid']),
                                     official_url='https://geoportal.bayern.de/denkmalatlas/'))
    try:
        search(names[0])
        if not rows:
            # One reverse lookup for an indexed village or suburb, not per house.
            data=get('https://nominatim.openstreetmap.org/reverse',{'lat':(south+north)/2,'lon':(west+east)/2,'format':'jsonv2','zoom':10,'addressdetails':1})
            addr=data.get('address',{})
            for k in ('municipality','town','city','village'):
                if addr.get(k):search(addr[k])
                if rows:break
        if successful:
            rows=list({(r['monument_id'],r['lon'],r['lat']):r for r in rows}.values())
            file.write_text(json.dumps({'year':year,'bbox':meta['bbox'],'objects':rows,'license':'CC BY-SA 4.0','source':'Wikipedia; structured factual extraction, no descriptions copied'},ensure_ascii=False))
        print(f'Denkmallisten: {len(rows)} Gebäude im Ausschnitt',flush=True)
    except Exception as e:print(f'Denkmalliste momentan nicht verfügbar: {e}',flush=True)
    return file

def main_wall_height(b,ground,roof_pts):
    if b.get('type')=='estimated' and isinstance(b.get('wall'),(int,float)) and b['wall']>=1:
        return float(b['wall'])
    levels=[]
    for f in b.get('faces',[]):
        if f['kind']!='wall' or not f.get('rings'):continue
        r=f['rings'][0]
        if len(r)<3:continue
        bottom=min(v[1] for v in r)
        for u,v in zip(r,r[1:]+r[:1]):
            length=math.hypot(u[0]-v[0],u[2]-v[2]);y=(u[1]+v[1])/2
            if length>=.8 and abs(u[1]-v[1])<=.18 and y>=max(bottom,ground)+1.5:
                levels.append((y,length))
    best=None
    for y,_ in levels:
        nearby=[(h,w) for h,w in levels if abs(h-y)<=.40]
        weight=sum(w for _,w in nearby)
        if weight:
            candidate=(weight,sum(h*w for h,w in nearby)/weight)
            if best is None or candidate>best:best=candidate
    return (best[1] if best else min(v[1] for v in roof_pts))-ground

def model(b,g,a):
    # Storey count does not depend on whether the footprint is rectangular or
    # the documented roof can be reconstructed. Preserve the existing plan.
    if not a['period_compatible'] or b.get('type')=='ruin' or b.get('special_kind') or 'Flankenturm' in a['features']:return
    forms=a['roof_forms'];storeys=a['storeys']
    if 'Dachreiter' in a['features'] and b.get('type')!='estimated':forms=[]
    pts=[v for f in b.get('faces',[]) for r in f.get('rings',[]) for v in r]
    if not pts:return
    ground=float(b.get('ground',min(v[1] for v in pts)))
    roof_pts=[v for f in b.get('faces',[]) if f['kind'] in ('roof','estimated-roof') for r in f['rings'] for v in r]
    if not roof_pts:return
    oldwall=main_wall_height(b,ground,roof_pts)
    wall=storeys*2.85+.22 if storeys else oldwall
    fallback=None
    if storeys and 1<=storeys<=6 and 1<=oldwall<=50:
        # Keep every existing roof plane, gable, recess and wall corner.
        def resize(faces):
            return [{**f,'rings':[[[x,ground+(y-ground)*wall/oldwall if y<=ground+oldwall else y+wall-oldwall,z] for x,y,z in r] for r in f['rings']]} for f in faces]
        fallback=dict(faces=resize(b['faces']),ground=ground,wall=wall,estimated_storeys=storeys,applied_storeys=storeys)
        if b.get('unflaredRoofFaces'):fallback['unflaredRoofFaces']=resize(b['unflaredRoofFaces'])
    if len(forms)!=1 or forms[0] not in ('Walmdach','Satteldach'):return fallback
    if g.geom_type!='Polygon' or g.interiors or g.area<7:return fallback
    rect=g.minimum_rotated_rectangle
    if not rect.area or g.area/rect.area<.87:return fallback
    corners=list(rect.exterior.coords);a0,c=max(zip(corners,corners[1:]),key=lambda v:math.dist(*v))
    length=math.dist(a0,c);ux=(c[0]-a0[0])/length;uz=(c[1]-a0[1])/length
    cx,cz=g.centroid.coords[0]
    p=affine_transform(g,[ux,uz,-uz,ux,-cx*ux-cz*uz,cx*uz-cz*ux])
    u0,v0,u1,v1=p.bounds;half=(v1-v0)/2
    if half<.7 or not 2<=wall<=20:return fallback
    rise=max(1.0,min(5.5,half*.74))
    planes=[(0,1,-v0),(0,-1,v1)]
    if forms[0]=='Walmdach':planes.extend([(1,0,-u0),(-1,0,u1)])
    def roof(u,v):return ground+wall+rise*max(0,min(i*u+j*v+k for i,j,k in planes))/half
    def xyz(u,v,y):return [cx+ux*u-uz*v,y,cz+uz*u+ux*v]
    def face(kind,ring):return {'kind':kind,'rings':[ring]}
    faces=[];edges=[];span=max(u1-u0,v1-v0)*8+10
    for i,(a,b,c) in enumerate(planes):
        q=p
        for j,(d,e,f) in enumerate(planes):
            if i==j:continue
            x,y,k=d-a,e-b,f-c;norm=math.hypot(x,y)
            if norm<1e-9:continue
            nx,ny=x/norm,y/norm;ox,oy=-k/norm*nx,-k/norm*ny
            tx,ty=-ny,nx
            q=q.intersection(Polygon([(ox+tx*span,oy+ty*span),(ox-tx*span,oy-ty*span),(ox-tx*span+nx*span,oy-ty*span+ny*span),(ox+tx*span+nx*span,oy+ty*span+ny*span)]))
        parts=[q] if q.geom_type=='Polygon' else getattr(q,'geoms',[])
        for r in parts:
            if r.geom_type!='Polygon' or r.area<.00001:continue
            ring=list(r.exterior.coords)[:-1];edges.extend(ring)
            faces.append(face('estimated-roof',[xyz(u,v,roof(u,v)) for u,v in ring]))
    ring=list(p.exterior.coords)
    for a,b in zip(ring,ring[1:]):
        line=LineString([a,b])
        if line.length<1e-6:continue
        ticks=sorted({0.0,line.length,*[line.project(Point(v)) for v in edges if line.distance(Point(v))<1e-6]})
        for lo,hi in zip(ticks,ticks[1:]):
            if hi-lo<1e-6:continue
            u,v=line.interpolate(lo).coords[0];x,y=line.interpolate(hi).coords[0]
            faces.append(face('wall',[xyz(u,v,ground),xyz(x,y,ground),xyz(x,y,roof(x,y)),xyz(u,v,roof(u,v))]))
    if not any(f['kind']=='estimated-roof' for f in faces):return fallback
    return dict(faces=faces,applied_roof=forms[0],applied_storeys=storeys,outline=[list(v) for v in g.exterior.coords[:-1]],ground=ground,wall=wall,roof=rise,estimated_storeys=storeys,estimated_roof_form='straight')

def match_monuments(objects,outlines,result,scene):
    hits=defaultdict(list)
    for o in objects:
        q=Point(o['point'])
        found=sorted((g.distance(q),i) for i,g in enumerate(outlines) if not g.is_empty and g.distance(q)<=3)
        if not found or (len(found)>1 and found[1][0]-found[0][0]<1.5):continue
        hits[found[0][1]].append(o)
    for i,items in hits.items():
        if len(items)!=1:continue
        o=items[0];d=result['buildings'][i]
        d['monument']=o
        try:
            geometry=model(scene['historical'][i],outlines[i],o['architecture'])
            if geometry:d['monument_model']=geometry
        except (ValueError,TypeError,ArithmeticError,GEOSException):pass
