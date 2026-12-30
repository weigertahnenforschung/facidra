"""Free dated gazetteers, cached per reconstruction. No generative calls."""
import json,re,datetime
from urllib.request import Request,urlopen
from urllib.parse import urlencode
from pathlib import Path
from pyproj import Transformer
from shapely.geometry import Point
from shapely.ops import nearest_points

def get(url,params):
    req=Request(url+'?'+urlencode(params),headers={'User-Agent':'Facidra historical reconstruction (facidra.com)','Accept':'application/json'})
    with urlopen(req,timeout=22) as r:return json.load(r)

def year_of(s):
    m=re.match(r'^(\d{3,4})(?:$|[-T])',str(s or ''))
    return int(m[1]) if m else None

def present(start,end,year):
    return start is not None and start<=year and (end is None or end>year)

def fetch(path,meta,year=1830):
    path=Path(path); west,south,east,north=Transformer.from_crs(meta['crs'],4326,always_xy=True).transform_bounds(*meta['bbox'])
    files=[]
    for source in ('ohm','wikidata','gov'):
        file=path/('historical-objects-'+source+'.json');files.append(file)
        if file.exists():
            try:
                old=json.loads(file.read_text())
                if old.get('year')==year and old.get('bbox')==meta['bbox']:continue
            except (OSError,ValueError):pass
        print('Historische Objekte: '+source,flush=True)
        rows=[]
        try:
            if source=='ohm':
                bb=f'{south},{west},{north},{east}'
                data=get('https://overpass-api.openhistoricalmap.org/api/interpreter',{'data':f'[out:json][timeout:15];(nwr["place"]["name"]({bb});nwr["name"]["amenity"="place_of_worship"]({bb});nwr["man_made"="watermill"]({bb});nwr["historic"="mill"]({bb});nwr["building"="church"]({bb}););out center tags;'})
                if data.get('remark'):raise ValueError(data['remark'])
                for e in data['elements']:
                    t=e.get('tags',{});p=e.get('center',e);start=year_of(t.get('start_date'));end=year_of(t.get('end_date'))
                    if not present(start,end,year) or (t.get('license') and t['license'].upper() not in ('CC0','CC0-1.0')):continue
                    kind='watermill' if t.get('man_made')=='watermill' else 'mill' if t.get('historic')=='mill' else 'church' if t.get('amenity')=='place_of_worship' or t.get('building')=='church' else 'place' if t.get('place') in ('city','town','village','hamlet','isolated_dwelling','locality','suburb','neighbourhood') else None
                    if kind and 'lon' in p and 'lat' in p:rows.append(dict(name=t.get('name:de') or t.get('name') or '',kind=kind,lon=p['lon'],lat=p['lat'],start=start,end=end,source='OpenHistoricalMap',license='CC0',url=f"https://www.openhistoricalmap.org/{e['type']}/{e['id']}"))
            elif source=='wikidata':
                query=f'''SELECT DISTINCT ?item ?itemLabel ?loc ?class ?start ?end WHERE {{
 SERVICE wikibase:box {{ ?item wdt:P625 ?loc . bd:serviceParam wikibase:cornerWest "Point({west} {south})"^^geo:wktLiteral ; wikibase:cornerEast "Point({east} {north})"^^geo:wktLiteral . }}
 VALUES ?class {{ wd:Q486972 wd:Q16970 wd:Q185187 wd:Q23413 }}
 ?item wdt:P31/wdt:P279* ?class ; wdt:P571 ?start .
 OPTIONAL {{ ?item wdt:P576 ?end }}
 FILTER(YEAR(?start)<={year})
 SERVICE wikibase:label {{ bd:serviceParam wikibase:language "de,en". }}
 }} LIMIT 500'''
                data=get('https://query.wikidata.org/sparql',{'query':query,'format':'json'})
                for e in data['results']['bindings']:
                    val=lambda k:e.get(k,{}).get('value','')
                    start=year_of(val('start'));end=year_of(val('end'));m=re.fullmatch(r'Point\(([-.\d]+) ([-.\d]+)\)',val('loc'))
                    if not m or not present(start,end,year):continue
                    kind={'Q486972':'place','Q16970':'church','Q185187':'watermill','Q23413':'castle'}.get(val('class').split('/')[-1])
                    if kind:rows.append(dict(name=val('itemLabel'),kind=kind,lon=float(m[1]),lat=float(m[2]),start=start,end=end,source='Wikidata',license='CC0',url=val('item')))
            else:
                data=get('https://gov.genealogy.net/api/searchByBoundingBox',{'latitude0':south,'latitude1':north,'longitude0':west,'longitude1':east})
                date=datetime.date(year,7,1).toordinal()+1721425
                def interval(t):
                    ts=t.get('timespan') or {};lo=(ts.get('begin') or {}).get('jd');hi=(ts.get('end') or {}).get('jd')
                    start=t.get('beginYear',t.get('year'));end=t.get('endYear',t.get('year'))
                    if lo is None and start is not None:lo=datetime.date(int(start),1,1).toordinal()+1721425
                    if hi is None and end is not None:hi=datetime.date(int(end),12,31).toordinal()+1721425
                    return lo,hi
                def valid(t,dated=False):
                    lo,hi=interval(t)
                    return (not dated or lo is not None or hi is not None) and (lo is None or lo<=date) and (hi is None or date<=hi)
                for e in data:
                    p=e.get('position') or {}
                    if p.get('type')!='p' or 'lat' not in p or 'lon' not in p:continue
                    types=[t for t in e.get('type',[]) if valid(t)]
                    if not types or not any(valid(t,True) for t in types+e.get('partOf',[])+e.get('name',[])):continue
                    codes={str(t.get('value')) for t in types}
                    kind='mill' if '87' in codes else 'church' if codes & {'244','245'} else 'place' if codes & {'51','54','55','65','66','67','68','69','120','229','230','231','233','236'} and '90' not in codes else None
                    names=sorted([n for n in e.get('name',[]) if valid(n)],key=lambda n:(n.get('lang')!='deu',not valid(n,True)))
                    if kind and names:rows.append(dict(name=names[0]['value'],kind=kind,lon=p['lon'],lat=p['lat'],source='GOV / CompGen',license='CC BY-SA 4.0',url='https://gov.genealogy.net/item/show/'+e['id']))
            file.write_text(json.dumps({'year':year,'bbox':meta['bbox'],'objects':rows,'license':'CC BY-SA 4.0' if source=='gov' else 'CC0'},ensure_ascii=False))
            print(f'  {len(rows)} zeitlich passende Objekte',flush=True)
        except Exception as e:print(f'  Quelle momentan nicht verfügbar: {e}',flush=True)
    from monument_architecture import fetch_monuments
    files.append(fetch_monuments(path,meta,year))
    return files

def enrich(path,meta,scene,result,outlines):
    from shapely.geometry import Polygon
    path=Path(path);cx=(meta['bbox'][0]+meta['bbox'][2])/2;cy=(meta['bbox'][1]+meta['bbox'][3])/2
    proj=Transformer.from_crs(4326,meta['crs'],always_xy=True)
    objects=[]
    for f in path.glob('historical-objects-*.json'):
        try:
            raw=json.loads(f.read_text())
            if raw.get('bbox')!=meta['bbox'] or raw.get('year')!=meta.get('historical_year',1830):continue
            for obj in raw.get('objects',[]):
                x,y=proj.transform(obj['lon'],obj['lat']);x-=cx;z=cy-y
                if max(abs(x),abs(z))>scene['size']/2:continue
                objects.append(dict(obj,point=[x,z]))
        except (OSError,ValueError,KeyError):continue
    monuments=[o for o in objects if o.get('kind')=='monument']
    objects=[o for o in objects if o.get('kind')!='monument']
    from monument_architecture import match_monuments
    match_monuments(monuments,outlines,result,scene)
    water=[]
    for p in result['parcels']:
        if p.get('land_use')=='water':
            try:
                g=Polygon(p['ring'],p.get('holes',[]))
                if g.is_valid:water.append(g)
            except ValueError:pass
    # Prefer the classified water raster even when no cadastral grid exists.
    try:
        from PIL import Image
        import numpy as np
        from rasterio.features import shapes
        from rasterio.transform import from_bounds
        from shapely.geometry import shape
        a=np.asarray(Image.open(path/'mask.png').convert('RGB'));m=np.all(a==[0,0,255],axis=2);s=scene['size']/2
        for g,v in shapes(m.astype('uint8'),mask=m,transform=from_bounds(-s,s,s,-s,a.shape[1],a.shape[0])):
            p=shape(g)
            if p.area>=4:water.append(p)
    except Exception:pass
    labels=[]
    for obj in objects:
        q=Point(obj['point']);kind=obj['kind']
        if kind=='place':
            if obj['name'] and not any(l['name'].casefold()==obj['name'].casefold() and Point(l['point']).distance(q)<100 for l in labels):labels.append(obj)
            continue
        hits=sorted((g.distance(q),i) for i,g in enumerate(outlines) if not g.is_empty and g.distance(q)<=12)
        if not hits or (len(hits)>1 and hits[1][0]-hits[0][0]<3):continue
        i=hits[0][1];b=result['buildings'][i]
        if b.get('historical_object') and b['historical_object']['source']!='GOV / CompGen':continue
        b['historical_object']=obj
        if obj['name']:b['historical_name']=obj['name']
        g=outlines[i]
        if kind in ('watermill','mill') and water:
            w=min(water,key=lambda w:g.distance(w))
            if g.distance(w)<=12:
                a,c=nearest_points(g,w)
                b['waterwheel']={'wall':[a.x,a.y],'water':[c.x,c.y],'inferred':kind!='watermill'}
    # A name actually read on the historical sheet is additional evidence,
    # unlike a modern OSM mill name alone.
    for i,b in enumerate(result['buildings']):
        if b.get('waterwheel') or not water:continue
        historic_name=b.get('historical_name') or ''
        modern_name=b.get('modern_name') or ''
        pattern=r'\b(?:[\wäöüß-]*mühle|[\wäöüß-]*mühl|[\w-]*mill)\b'
        historical_evidence=bool(re.search(pattern,historic_name,re.I))
        modern_evidence=bool(re.search(pattern,modern_name,re.I))
        if not (historical_evidence or modern_evidence):continue
        g=outlines[i]
        if g.is_empty:continue
        w=min(water,key=lambda w:g.distance(w))
        if g.distance(w)>(12 if historical_evidence else 5):continue
        a,c=nearest_points(g.boundary,w.boundary)
        if a.distance(c)<.1:
            c=w.representative_point()
            a=g.boundary.interpolate(g.boundary.project(c))
        if not b.get('historical_object'):
            b['historical_object']={'name':historic_name if historical_evidence else modern_name,'kind':'mill','source':'Uraufnahme (KI-Lesung)' if historical_evidence else 'OSM-Name + historischer Gebäudeumriss am Wasser (Hypothese)','license':'CC BY 4.0' if historical_evidence else 'ODbL'}
        b['waterwheel']={'wall':[a.x,a.y],'water':[c.x,c.y],'inferred':True}
    result['historical_places']=labels
    return result

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser();parser.add_argument('folder',type=Path);parser.add_argument('--refresh',action='store_true');args=parser.parse_args()
    if args.refresh:
        for f in args.folder.glob('historical-objects-*.json'):f.unlink()
    fetch(args.folder,json.loads((args.folder/'manifest.json').read_text()))
