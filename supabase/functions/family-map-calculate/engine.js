// Generated from Facidra's existing geocoding and inference engine; no DOM code runs on the server.
export function createEngine(){
    'use strict';
    const $ = id => document.getElementById(id);
    const workerMode=typeof document==='undefined';
    const scriptUrl=workerMode?'':document.currentScript?.src;
    const STYLES = {light:'https://tiles.openfreemap.org/styles/positron',dark:'https://tiles.openfreemap.org/styles/dark',color:'https://tiles.openfreemap.org/styles/liberty'};
    const CACHE_KEY = 'facidra-place-candidates-v1';
    const norm = s => String(s||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/ß/g,'ss').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
    const id = v => String(v);
    const valid = c => c && Number.isFinite(c.lon) && Number.isFinite(c.lat) && Math.abs(c.lon)<=180 && Math.abs(c.lat)<=85;
    const placeType=c=>c?.placeType||'';
    const label = c => [c.name,c.admin,c.region,c.country].filter((v,i,a)=>v&&a.indexOf(v)===i).join(', ');
    const km = (a,b) => {
        const rad = Math.PI/180, dLat=(a.lat-b.lat)*rad, dLon=(a.lon-b.lon)*rad;
        const h=Math.sin(dLat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dLon/2)**2;
        return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
    };
    const street = /(?:\b(?:street|road|avenue|lane|rue|strasse|straße|str\.?|housenumber|hausnummer|house|apartment)\b|[\p{L}]+(?:straße|strasse|str\.|gasse|weg|allee)\b)/iu;
    // A county, historic district or government region is not the town
    // of the same name. Municipalities and inhabited districts are not
    // automatically excluded, because they may be valid residential places.
    const administrativePrefix=/^(?:(?:ehemaliger|historischer|historical|former)\s+)?(?:landkreis|regierungsbezirk|verwaltungsbezirk|oberamt|bezirksamt|kreis|county|administrative district|rural district|government district|district)\b/i;
    function isAdministrative(c){
        const type=norm(c?.placeType),name=norm(c?.name);
        if(administrativePrefix.test(name))return true;
        if(/\b(?:county seat|kreisstadt|kreisfreie stadt|city district|urban district|ortsteil)\b/.test(type))return false;
        return /\b(?:landkreis|regierungsbezirk|verwaltungsbezirk|bezirksamt|oberamt|county|administrative district|rural district|government district|administrative region|historischer kreis|historical district)\b/.test(type)||/^(?:kreis|district)(?:$| in | of )/.test(type);
    }
    // Expand dotted geographical connectors without dropping the distinguishing suffix.
    function expandPlaceAbbreviations(value){
        return String(value||'').replace(/\ba\s*\.\s*d\s*\.\s*/gi,'an der ').replace(/\bi\s*\.\s*d\s*\.\s*/gi,'in der ').replace(/\ba\s*\.\s*(?=\p{L})/giu,'am ').replace(/\bb\s*\.\s*(?=\p{L})/giu,'bei ').replace(/\bi\s*\.\s*(?=\p{L})/giu,'in ');
    }
    const placeForms=value=>{const full=expandPlaceAbbreviations(value);return [...new Set([value,full,full.replace(/\b(an der|in der|am|bei|in)\s+/gi,(_,w)=>({'an der':'a.d.','in der':'i.d.',am:'a.',bei:'b.',in:'i.'}[w.toLowerCase()])),full.replace(/\b(an der|in der|am|bei|in)\s+/gi,(_,w)=>({'an der':'a. d. ','in der':'i. d. ',am:'a. ',bei:'b. ',in:'i. '}[w.toLowerCase()]))])];};
    const canonicalPlace=value=>norm(expandPlaceAbbreviations(value)).replace(/\b(a d|i d|a|b|i)\s+(?=\p{L})/gu,(_,w)=>({'a d':'an der','i d':'in der',a:'am',b:'bei',i:'in'}[w])+' ');
    const exactPlaceName=(c,base)=>[c.name,...(c.aliases||[])].some(n=>canonicalPlace(n)===canonicalPlace(base));
    const nonSettlement=c=>/\b(?:flugplatz|flughafen|airport|airfield|military base|truppenübungsplatz|military training area|bahnhof|railway station)\b/i.test([c.name,c.placeType].join(' '));
    const sourceAgreement=c=>new Set((c.sources||[]).map(s=>s.name).filter(Boolean)).size>=2;
    function parsePlace(value) {
        const clean = String(value||'').replace(/\?/g,'').replace(/\([^)]*(?:haus|house|nr\.?|nummer|street|straße|\d)[^)]*\)/gi,' ')
            .replace(/[\r\n]+/g,',').trim();
        if (!clean || /^(?:unknown|unbekannt|n\/a|not specified|[-?]+)$/i.test(clean)) return null;
        const segments=clean.split(/[,;|]/).map(s=>s.replace(/[\s·•.:;()]+$/u,'').trim()).filter(s=>norm(s));
        const administrative=administrativePrefix.test(norm(segments[0]));
        const stripped=[];
        for (let part of segments) {
            part=part.replace(/^\s*\d{4,6}\s+/,'').replace(/\s+(?:nr\.?|no\.?|hausnummer|house\s*no\.?)?\s*\d+[a-z]?(?:\s*[/.-]\s*\d+)?\s*$/i,'').trim();
            if (!part||/^\d+$/.test(part)||/^(?:nr\.?|no\.?|hausnummer)\b/i.test(part)) continue;
            const m=street.exec(part);
            if(m) {
                // In "Town Mainstraße 2" retain Town; standalone street fields are dropped.
                part=part.slice(0,m.index).trim().replace(/\s+(?:am|an der|in der|auf der)$/i,'');
                if(!part)continue;
            }
            if(/\d/.test(part))continue;
            stripped.push(part.replace(/^(?:Bezirk|Landkreis|Kreis|district|county|province|state)\s+/i,'').trim());
        }
        if(!stripped.length)return null;
        const main=stripped[0].replace(/[().]+$/g,'').trim();
        if(!main||main.length>100)return null;
        const suffix=main.match(/^(.+?)\s+(?:bei|near|b\.)\s+(.+)$/i);
        const names=[...placeForms(main),...(suffix?[suffix[1]]:[]),...(administrative&&segments[0]!==main?[segments[0]]:[])];
        return {main,administrative,names:[...new Set(names)],qualifiers:[...stripped.slice(1),...(suffix?[suffix[2]]:[])],query:main};
    }
    function familyGraph(people,root) {
        const graph=new Map(people.map(p=>[id(p.id),[]])), byId=new Map(people.map(p=>[id(p.id),p]));
        function edge(a,b,delta,weight) {
            a=id(a);b=id(b);
            if(a===b||!graph.has(a)||!graph.has(b))return;
            if(!graph.get(a).some(x=>x.to===b&&x.delta===delta))graph.get(a).push({to:b,delta,weight});
            if(!graph.get(b).some(x=>x.to===a&&x.delta===-delta))graph.get(b).push({to:a,delta:-delta,weight});
        }
        for(const p of people){
            for(const parent of [p.fatherId,p.motherId])if(parent!=null)edge(p.id,parent,1,1);
            for(const sib of p.siblingIds||[])edge(p.id,sib,0,1.1);
            for(const partner of p.spouseIds||[])edge(p.id,partner,0,.8);
            if(p.fatherId!=null&&p.motherId!=null)edge(p.fatherId,p.motherId,0,.8);
        }
        const generation=new Map();
        const rootKey=id(root);
        if(graph.has(rootKey)) {
            generation.set(rootKey,0);
            // Direct ancestry/descendancy takes precedence over collateral paths.
            for(const sign of [1,-1]){
                const q=[rootKey],seen=new Set(q);
                for(let i=0;i<q.length;i++)for(const e of graph.get(q[i])||[]){
                    if(e.delta!==sign||seen.has(e.to))continue;
                    seen.add(e.to);q.push(e.to);
                    if(!generation.has(e.to))generation.set(e.to,generation.get(q[i])+sign);
                }
            }
            const queue=[rootKey,...[...generation.keys()].filter(k=>k!==rootKey).sort((a,b)=>Math.abs(generation.get(a))-Math.abs(generation.get(b)))];
            for(let i=0;i<queue.length;i++)for(const e of graph.get(queue[i])||[]){
                if(generation.has(e.to))continue;
                generation.set(e.to,generation.get(queue[i])+e.delta);queue.push(e.to);
            }
        }
        return {graph,byId,generation};
    }
    function loadCache(){
        try{const c=JSON.parse(localStorage.getItem(CACHE_KEY)||'{}');return new Map(Object.entries(c).filter(([,v])=>v?.time>Date.now()-30*864e5&&Array.isArray(v.items)));}catch{return new Map();}
    }
    const cache=workerMode?new Map():loadCache();
    let cacheDb=null,cacheTimer=0,cacheLoaded=workerMode;
    const dirtyCache=new Map();
    function flushCache(){
        clearTimeout(cacheTimer);cacheTimer=0;
        if(!dirtyCache.size)return;
        if(cacheDb){
            try{
                const changes=new Map(dirtyCache);
                const tx=cacheDb.transaction('places','readwrite'),store=tx.objectStore('places');
                for(const [key,value] of changes)value?store.put({key,...value}):store.delete(key);
                dirtyCache.clear();
                tx.oncomplete=()=>{try{localStorage.removeItem(CACHE_KEY);}catch{}};
                tx.onabort=()=>{for(const [k,v] of changes)if(!dirtyCache.has(k))dirtyCache.set(k,v);cacheDb=null;scheduleCache();};
                return;
            }catch{cacheDb=null;}
        }
        try{
            const entries=[...cache].reverse(),saved={};let size=0;
            for(const [key,value] of entries){const n=JSON.stringify(value).length+key.length;if(size+n>1800000)continue;size+=n;saved[key]=value;}
            localStorage.setItem(CACHE_KEY,JSON.stringify(saved));
            dirtyCache.clear();
        }catch{}
    }
    function scheduleCache(){
        if(!workerMode&&!cacheTimer)cacheTimer=setTimeout(flushCache,2000);
    }
    const cacheReady=workerMode?Promise.resolve():new Promise(resolve=>{
        const finish=()=>{cacheLoaded=true;resolve();};
        try{
            const request=indexedDB.open('facidra-map-cache',1);
            request.onupgradeneeded=()=>request.result.createObjectStore('places',{keyPath:'key'});
            request.onerror=request.onblocked=finish;
            request.onsuccess=()=>{
                if(cacheLoaded){request.result.close();return;}
                cacheDb=request.result;
                const read=cacheDb.transaction('places','readonly').objectStore('places').getAll();
                read.onerror=()=>{cacheDb=null;finish();};
                read.onsuccess=()=>{
                    const cutoff=Date.now()-30*864e5;
                    const legacy=new Map(cache);
                    for(const {key,time,items} of read.result){if(time>cutoff&&Array.isArray(items)){cache.set(key,{time,items});legacy.delete(key);}else dirtyCache.set(key,null);}
                    for(const [k,v] of legacy)dirtyCache.set(k,v);
                    if(dirtyCache.size)scheduleCache();
                    finish();
                };
            };
        }catch{finish();}
    });
    if(!workerMode)window.addEventListener('pagehide',flushCache);
    function cacheSet(key,items){
        cache.delete(key);const value={time:Date.now(),items};cache.set(key,value);
        dirtyCache.set(key,value);scheduleCache();
    }
    function cacheDelete(key){cache.delete(key);dirtyCache.set(key,null);scheduleCache();}
    const readCache=name=>cache.get(norm(name))?.items;
    const readGov=name=>cache.get('gov:'+norm(name))?.items;
    const MEYERS='https://www.meyersgaz.org/place/';
    const meyersSource=ref=>({name:'Meyers Gazetteer (historical reference)',url:MEYERS+encodeURIComponent(ref)});
    function meyersId(value){return String(value||'').trim().match(/^(?:https?:\/\/(?:www\.)?meyersgaz\.org\/place\/)?(\d{7,10})(?:[?#].*)?$/i)?.[1]||null;}
    function govMeyersIds(o){return [...new Set((o.externalReference||[]).map(r=>String(r.value||'').match(/^meyersgaz:(\d+)$/i)?.[1]).filter(Boolean))];}
    // A documented historical location from the Bavarian regional gazetteer.
    // Other historical names are searched dynamically via GOV, not hardcoded.
    const regionalHistoricalPlaces=[{
        key:'bavaria:y0wv5',name:'Christlmühle',admin:'Hohenfels',region:'Oberpfalz, Neumarkt in der Oberpfalz',country:'Germany',
        lon:11.85506,lat:49.20025,source:'Historische Ortsnamen – Oberpfalz',sourceUrl:'https://geschichte-bayerns.de/ortsnamen/artikel/y0wv5?lang=de',
        historical:true,placeType:'Historical mill',aliases:['Christlmühle','Christlmuhl','Chrislmühl','Kristlmühl']
    },{
        key:'meyers:20144037',name:'Markhof',admin:'Schmidmühlen, Höchensee, Burglengenfeld',region:'Oberpfalz, Bayern',country:'Germany',
        lon:11.9371,lat:49.2772,historical:true,approximate:true,placeType:'Einöde',aliases:['Markhof'],meyersIds:['20144037'],
        source:'Meyers Gazetteer (historical reference)',sourceUrl:MEYERS+'20144037',sources:[meyersSource('20144037'),
            {name:'Markt Schmidmühlen (locality type)',url:'https://www.schmidmuehlen.de/gemeinde-wirtschaft/kurzportrait/ortsteile-ortsplan'},
            {name:'Höchensee (historical municipality)',url:'https://de.wikipedia.org/wiki/H%C3%B6chensee'},
            {name:'Falling Rain (approximate coordinates)',url:'https://www.fallingrain.com/world/GM/02/Markhof.html'}]
    }];
    const regionalMatches=name=>regionalHistoricalPlaces.filter(c=>c.aliases.some(a=>norm(a)===norm(name))).map(c=>({...c,matched:name}));
    function historicalYear(value){
        if(!value)return null;
        if(Number.isFinite(Number(value.jd)))return new Date((Number(value.jd)-2440588)*86400000).getUTCFullYear();
        return null;
    }
    function govNamePeriod(entry){
        return {
            value:entry.value,
            from:entry.year??entry.beginYear??historicalYear(entry.timespan?.begin),
            to:entry.year??entry.endYear??historicalYear(entry.timespan?.end)
        };
    }
    // CompGen's historical gazetteer includes mills, hamlets, abandoned villages
    // and historical names. Keep its attribution and licence with each candidate.
    const GOV='https://gov.genealogy.net/api/';
    const GOV_TYPES='8,17,18,21,24,51,54,55,64,65,66,67,68,69,85,87,90,93,95,102';
    let govLast=0,govRetryAt=0;
    async function govRequest(endpoint,params,signal,{single=false}={}){
        if(Date.now()<govRetryAt)throw Error('Historical gazetteer temporarily unavailable.');
        const wait=Math.max(0,1100-(Date.now()-govLast));
        if(wait)await new Promise(resolve=>setTimeout(resolve,wait));
        if(signal?.aborted)throw new DOMException('Aborted','AbortError');
        govLast=Date.now();
        const url=new URL(endpoint,GOV);
        Object.entries(params).forEach(([k,v])=>url.searchParams.set(k,v));
        const ctl=new AbortController(),abort=()=>ctl.abort();
        signal?.addEventListener('abort',abort,{once:true});
        const timer=setTimeout(abort,12000);
        try{
            const response=await fetch(url,{signal:ctl.signal,credentials:'omit',headers:{Accept:'application/json'}});
            if(single&&response.status===404)return [];
            if(!response.ok)throw Error('Historical gazetteer temporarily unavailable.');
            const data=await response.json();
            if(single&&data?.id)return [data];
            if(!Array.isArray(data))throw Error('Unexpected historical gazetteer response.');
            return data;
        }catch(error){
            if(!signal?.aborted){govRetryAt=Date.now()+60000;throw Error('Historical GOV search unavailable. Retry later.');}
            throw error;
        }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    }
    function govCandidates(rows,query,relatedTo=''){
        return rows.filter(o=>o&&!o.deprecated&&o.position&&o.position.lon!=null&&o.position.lat!=null).map(o=>{
            const names=Array.isArray(o.name)?o.name.filter(n=>n.value):[];
            const exact=names.find(n=>norm(n.value)===norm(query));
            const chosen=exact||names.find(n=>n.lang==='deu')||names[0];
            const refs=[...(o.partOf||[]),...(o.locatedIn||[])].map(v=>v.ref).filter(Boolean);
            const meyersIds=govMeyersIds(o),govUrl='https://gov.genealogy.net/item/show/'+encodeURIComponent(o.id);
            const types={'51':'City','55':'Village','67':'Einöde','87':'Mill','90':'Abandoned settlement'};
            return {
                key:'gov:'+o.id,govId:o.id,lon:Number(o.position.lon),lat:Number(o.position.lat),
                name:chosen?.value||query,matched:query,admin:relatedTo,region:'',country:'',
                parentRefs:refs,aliases:names.map(n=>n.value),namePeriods:names.map(govNamePeriod),
                source:'Geschichtliches Ortsverzeichnis (GOV)',sourceUrl:govUrl,
                sources:[{name:'Geschichtliches Ortsverzeichnis (GOV)',url:govUrl,license:'CC BY-SA 4.0'},...meyersIds.map(meyersSource)],meyersIds,
                placeType:(o.type||[]).map(t=>types[t.value]).find(Boolean)||'',
                license:'CC BY-SA 4.0',historical:true,approximate:o.position.type&&o.position.type!=='p'
            };
        }).filter(valid);
    }
    async function lookupGov(name,signal){
        const rows=await govRequest('searchByNameAndType',{placename:name,types:GOV_TYPES},signal);
        if(signal?.aborted)return;
        cacheSet('gov:'+norm(name),uniqueOptions(govCandidates(rows,name)));
    }
    async function lookupMeyersRef(ref,signal){
        const local=regionalHistoricalPlaces.filter(c=>c.meyersIds?.includes(ref));
        const rows=await govRequest('getObjectByExternalId',{system:'meyersgaz',ref},signal,{single:true});
        const linked=govCandidates(rows,'').map(c=>({...c,meyersIds:[...new Set([...(c.meyersIds||[]),ref])],sources:[...(c.sources||[]),meyersSource(ref)]}));
        return uniqueOptions([...linked,...local]);
    }
    function knownGovParents(candidate){
        if(!candidate.parentRefs?.length)return [];
        const refs=new Set(candidate.parentRefs),names=[];
        for(const [key,value] of cache)if(key.startsWith('gov:')){
            for(const place of value.items)if(refs.has(place.govId))names.push(place.name);
        }
        return [...new Set(names)];
    }
    function historicalOptions(names,index){
        return names.flatMap(n=>[...regionalMatches(n),...(index?index.regions.get(norm(n))||[]:[...cache.entries()].filter(([key])=>key.startsWith('gov-region:'+norm(n)+':')).flatMap(([,v])=>v.items)),...(readGov(n)||[]).map(c=>{
            const parents=index?[...new Set((c.parentRefs||[]).flatMap(ref=>index.parents.get(ref)||[]))]:knownGovParents(c);
            return parents.length?{...c,admin:c.admin||parents.join(', ')}:c;
        })]);
    }
    function sameLocality(a,b){
        if(a.key&&a.key===b.key)return true;
        if(isAdministrative(a)!==isAdministrative(b))return false;
        const names=c=>new Set([c.name,...(c.aliases||[])].map(norm).filter(Boolean));
        const first=names(a), second=names(b);
        if(![...first].some(n=>second.has(n)))return false;
        const dist=km(a,b);
        const sameAdmin=norm(a.admin)&&norm(a.admin)===norm(b.admin);
        const differentAdmin=norm(a.admin)&&norm(b.admin)&&norm(a.admin)!==norm(b.admin);
        // Slightly different survey points or modern municipal centres are not
        // separate inhabited places. Keep distinct nearby homonyms separate.
        return dist<.8||dist<2.1&&!differentAdmin||dist<4&&sameAdmin;
    }
    function uniqueOptions(list){
        const arr=[];
        for(const c of list.filter(valid)){
            const same=arr.find(x=>sameLocality(x,c));
            const sources=c.sources||[{name:c.source||'Local record',url:c.sourceUrl,license:c.license}];
            if(!same){arr.push({...c,sources:[...sources]});continue;}
            const combined=[...(same.sources||[]),...sources].filter((x,i,a)=>a.findIndex(y=>y.name===x.name&&y.url===x.url)===i);
            const aliases=[...new Set([same.name,c.name,...(same.aliases||[]),...(c.aliases||[])].filter(Boolean))];
            const periods=[...(same.namePeriods||[]),...(c.namePeriods||[])];
            const admin=same.admin||c.admin,region=same.region||c.region,country=same.country||c.country;
            const meyersIds=[...new Set([...(same.meyersIds||[]),...(c.meyersIds||[])])];
            if((!same.historical&&c.historical&&!c.approximate)||(same.approximate&&!c.approximate))Object.assign(same,c);
            Object.assign(same,{sources:combined,aliases,namePeriods:periods,admin,region,country,placeType:same.placeType||c.placeType,meyersIds});
        }
        return arr;
    }
    // Wikidata exact-label lookup: small batched queries, not a global fuzzy scan.
    // Includes aliases, geographical coordinates and administrative context.
    let lastQuery=0, busyUntil=0;
    async function gazetteer(names,signal) {
        const distinct=[...new Map(names.map(n=>[norm(n),n])).values()].filter(n=>n&&n.length<=100);
        if(!distinct.length)return;
        if(Date.now()<busyUntil)throw Error('The place database is busy. Please try again later.');
        const wait=Math.max(0,1600-(Date.now()-lastQuery));if(wait)await new Promise(r=>setTimeout(r,wait));
        if(signal?.aborted)throw new DOMException('Aborted','AbortError');
        const langs=['de','en','fr','it','pl','cs','es','nl'];
        const rows=distinct.flatMap((name,i)=>{
            const title=name.replace(/(^|[\s-])\p{L}/gu,m=>m.toUpperCase());
            return [...new Set([name,title])].flatMap(word=>langs.map(lang=>'('+JSON.stringify(String(i))+' '+JSON.stringify(word)+'@'+lang+')'));
        }).join('\n');
        const query='SELECT DISTINCT ?idx ?item ?coord ?itemLabel ?adminLabel ?regionLabel ?countryLabel ?typeLabel WHERE {\n'+
            'VALUES (?idx ?lookup) {\n'+rows+'\n}\n'+
            '{ ?item rdfs:label ?lookup. } UNION { ?item skos:altLabel ?lookup. }\n'+
            '?item wdt:P625 ?coord. FILTER(EXISTS {?item wdt:P31/wdt:P279* wd:Q486972} || EXISTS {?item wdt:P31/wdt:P279* wd:Q56061})\n'+
            'OPTIONAL {?item wdt:P31 ?type.} OPTIONAL {?item wdt:P131 ?admin. OPTIONAL {?admin wdt:P131 ?region.}} OPTIONAL {?item wdt:P17 ?country.}\n'+
            'SERVICE wikibase:label { bd:serviceParam wikibase:language "de,en,fr,it,pl,cs,es,nl". }\n} LIMIT 1500';
        const url='https://query.wikidata.org/sparql?format=json&query='+encodeURIComponent(query);
        const timeout=new AbortController(),abort=()=>timeout.abort();
        signal?.addEventListener('abort',abort,{once:true});
        const timer=setTimeout(abort,24000);
        const started=Date.now();lastQuery=started;
        try{
            const response=await fetch(url,{headers:{Accept:'application/sparql-results+json'},signal:timeout.signal,credentials:'omit'});
            if(response.status===429||response.status===503){busyUntil=Date.now()+Math.max(60000,(Number(response.headers.get('Retry-After'))||0)*1000);throw Error('The place database is temporarily rate-limited. Try again in a minute.');}
            if(!response.ok)throw Error('The place database could not be reached. Try again later.');
            const data=await response.json(), all=distinct.map(()=>[]);
            for(const row of data?.results?.bindings||[]){
                const index=Number(row.idx?.value);
                const coord=row.coord?.value?.match(/Point\(([-.\d]+) ([-.\d]+)\)/i);
                if(!all[index]||!coord)continue;
                const text=field=>{const value=row[field]?.value||'';return /^Q\d+$/.test(value)?'':value;};
                all[index].push({key:row.item?.value,lon:Number(coord[1]),lat:Number(coord[2]),name:text('itemLabel')||distinct[index],admin:text('adminLabel'),region:text('regionLabel'),country:text('countryLabel'),matched:distinct[index],placeType:text('typeLabel'),source:'Wikidata'});
            }
            distinct.forEach((name,i)=>cacheSet(norm(name),uniqueOptions(all[i])));
            // Keep the shared query service within its processing budget.
            if(Date.now()-started>10000)busyUntil=Date.now()+Math.min(60000,Date.now()-started);
        }catch(e){if(!signal?.aborted){busyUntil=Math.max(busyUntil,Date.now()+15000);if(e.name==='AbortError')throw Error('Place lookup timed out. Please try again later.');}throw e;}
        finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    }
    // Optional manual refinement only: public Photon is intended for occasional
    // interactive searches, never automatic tree-wide geocoding.
    let lastManual=0;
    async function manualSearch(text,anchor,signal) {
        const parsed=parsePlace(text);if(!parsed)return [];
        if(Date.now()-lastManual<1500)throw Error('Please wait a moment before searching again.');
        lastManual=Date.now();
        const u=new URL('https://photon.komoot.io/api/');u.searchParams.set('q',[parsed.main,...parsed.qualifiers].join(', '));
        u.searchParams.set('limit','12');
        for(const layer of ['city','district','locality'])u.searchParams.append('layer',layer);
        if(anchor){u.searchParams.set('lat',anchor.lat);u.searchParams.set('lon',anchor.lon);u.searchParams.set('zoom','11');}
        const res=await fetch(u,{signal,credentials:'omit'});
        if(!res.ok)throw Error('Search is temporarily unavailable. You can also choose a point on the map.');
        return uniqueOptions((await res.json()).features?.map(f=>{
            const p=f.properties||{},[lon,lat]=f.geometry?.coordinates||[];
            return {key:'osm:'+p.osm_type+':'+p.osm_id,lon,lat,name:p.name||p.city||parsed.main,admin:p.city||p.county,region:p.state,country:p.country,matched:parsed.main,placeType:p.type||p.osm_value||'',source:'OpenStreetMap / Photon'};
        })||[]);
    }
    function regionalHubs(previous){
        const clusters=[];
        for(const [key,r] of previous){
            if(!r?.candidate||r.confidence==='Low'||r.spellingVariant)continue;
            const person=key.slice(0,key.lastIndexOf(':'));
            const term=r.term||norm(r.candidate.name);
            let hub=clusters.find(h=>km(h.c,r.candidate)<95);
            if(!hub){hub={c:r.candidate,people:new Set(),terms:new Set(),weight:0};clusters.push(hub);}
            hub.terms.add(term);
            if(hub.people.has(person))continue;
            hub.people.add(person);
            hub.weight+=r.confidence==='Confirmed'?2:r.confidence==='High'?1.5:.65;
        }
        return clusters.sort((a,b)=>b.weight-a.weight).slice(0,8);
    }
    function familyContext(state,event,previous,hubs=regionalHubs(previous)){
        const near=[],p=id(event.person.id),term=norm(event.parsed?.main);
        const useful=r=>r?.candidate&&r.confidence!=='Low'&&!r.spellingVariant&&(r.confidence==='Confirmed'||r.term!==term);
        const other=previous.get(p+':'+(event.kind==='birth'?'death':'birth'));
        if(useful(other))near.push({c:other.candidate,weight:2.5,confidence:other.confidence,person:p});
        const graphCache=state.contextPaths||(state.contextPaths=new Map());
        let paths=graphCache.get(p);
        if(!paths){
            paths=[];const seen=new Set([p]),queue=[{person:p,depth:0}];
            for(let i=0;i<queue.length&&queue.length<180;i++){
                const v=queue[i];if(v.depth>=6)continue;
                for(const edge of state.graph.graph.get(v.person)||[]){
                    if(seen.has(edge.to))continue;seen.add(edge.to);
                    const dep=v.depth+1;queue.push({person:edge.to,depth:dep});
                    paths.push({person:edge.to,weight:4/(dep**1.25)/edge.weight});
                }
            }
            graphCache.set(p,paths);
        }
        for(const path of paths){
            const results=['birth','death'].map(k=>previous.get(path.person+':'+k)).filter(useful);
            for(const result of results){
                const certainty=result.confidence==='Confirmed'?1.5:result.confidence==='High'?1:.45;
                near.push({c:result.candidate,weight:certainty*path.weight/Math.max(1,results.length),confidence:result.confidence,person:path.person});
            }
        }
        // The dominant region of the family is useful even if this particular
        // branch has few other recorded events. Do not let one homonym create
        // its own evidence by repeating it in a number of people.
        const eligible=hubs.filter(h=>h.people.size>=2&&(h.terms.size>1||!h.terms.has(term)));
        const peak=eligible[0]?.weight||0;
        for(const h of eligible.filter(h=>h.weight>=peak*.28).slice(0,4))
            near.push({c:h.c,weight:h.weight/peak,global:true});
        return near;
    }
    function rank(event,near,items) {
        if(!event.parsed)return [];
        const p=event.parsed;
        const base=norm(p.main), qualifiers=p.qualifiers.map(norm).filter(Boolean);
        const hasNamedSettlement=items.some(c=>!c.spellingVariant&&!isAdministrative(c)&&exactPlaceName(c,base));
        const combine=anchors=>{
            const map=new Map();
            for(const a of anchors){
                const key=a.c.lat+','+a.c.lon;
                const old=map.get(key);if(old)old.weight+=a.weight;else map.set(key,{c:a.c,weight:a.weight});
            }
            return [...map.values()];
        };
        const local=combine(near.filter(x=>!x.global)),regional=combine(near.filter(x=>x.global));
        function proximity(candidate,anchors,amplitude){
            if(!anchors.length)return {score:0,closest:Infinity,total:0};
            let weighted=0,total=0,closest=Infinity,support=0;
            for(const a of anchors){
                const d=km(candidate,a.c);
                closest=Math.min(closest,d);total+=a.weight;
                weighted+=a.weight*(Math.exp(-d/38)*.7+Math.exp(-d/150)*.3-Math.min(1.15,Math.log1p(d/150)*.48));
                if(d<75)support+=a.weight;
            }
            // A plausible nearby match should beat a distant same-name result,
            // even if its database label or historical date is less complete.
            const best=Math.exp(-closest/55)-Math.min(1,Math.log1p(closest/150)*.5);
            return {score:amplitude*(.55*best+.45*weighted/total)+3*support/total,closest,total};
        }
        return items.map(c=>{
            const cname=norm(c.name),matched=norm(c.matched),place=norm(label(c));
            const exact=!c.spellingVariant&&exactPlaceName(c,base);
            let textual=c.spellingVariant?(base.length>=8?4.8:3.2):exact?6:-5;
            if(exact&&sourceAgreement(c))textual+=2;
            if(nonSettlement(c)&&hasNamedSettlement&&!exact)textual-=12;
            if(cname===base)textual+=.7;
            const administrative=isAdministrative(c);
            if(p.administrative)textual+=administrative?9:-9;
            else if(administrative&&hasNamedSettlement)textual-=12;
            const matchCount=qualifiers.filter(q=>(' '+place+' ').includes(' '+q+' ')).length;
            textual+=matchCount*24-(qualifiers.length-matchCount)*2.5;
            const eventYear=Number(String(event.date||'').match(/\b\d{3,4}\b/g)?.at(-1));
            const periods=(c.namePeriods||[]).filter(n=>norm(n.value)===base||p.names.some(x=>norm(x)===norm(n.value)));
            const bounded=periods.filter(x=>x.from!=null||x.to!=null);
            if(Number.isFinite(eventYear)&&eventYear>0&&bounded.length){
                if(bounded.some(x=>(x.from==null||eventYear>=x.from)&&(x.to==null||eventYear<=x.to)))textual+=1.3;
                else if(periods.every(x=>x.from!=null||x.to!=null))textual-=1.1;
            }
            // A linked 1912 gazetteer entry supports the historical identity, but never overrides written district or family-distance evidence.
            if(c.meyersIds?.length)textual+=.6;
            if(c.approximate)textual-=1.5;
            const family=proximity(c,local,19),region=proximity(c,regional,local.length?7:17);
            const closest=Math.min(family.closest,region.closest);
            return {candidate:c,score:textual+family.score+region.score,closest,localClosest:family.closest,regionalClosest:region.closest,total:family.total+region.total,matchCount,exact,administrative,actualName:exactPlaceName(c,base)};
        }).sort((a,b)=>b.matchCount-a.matchCount||b.score-a.score||a.closest-b.closest||label(a.candidate).localeCompare(label(b.candidate)));
    }
    function confidenceOptions(event,ranked){
        const first=ranked[0];
        if(!first||event.parsed?.administrative||first.administrative||!first.actualName||first.candidate.spellingVariant)return ranked;
        // A historic county named after an exact matching town should not
        // make that town uncertain. Keep it in the manual alternatives list.
        return ranked.filter((r,i)=>i===0||(!r.administrative&&!nonSettlement(r.candidate)&&(r.actualName||r.candidate.spellingVariant)));
    }
    // A one-character spelling difference is only a suggestion, never a
    // confirmed identification. Index deletion signatures for recorded names
    // rather than comparing every person with every gazetteer result.
    function typoSignatures(word){
        if(word.length<4||word.length>100)return [];
        const keys=new Set([word]);
        for(let i=0;i<word.length;i++)keys.add(word.slice(0,i)+word.slice(i+1));
        return [...keys];
    }
    function oneLetterOff(a,b){
        if(a===b||Math.min(a.length,b.length)<4||Math.abs(a.length-b.length)>1)return false;
        if(a.length===b.length){
            const diff=[];for(let i=0;i<a.length;i++)if(a[i]!==b[i])diff.push(i);
            return diff.length===1||(diff.length===2&&diff[1]===diff[0]+1&&a[diff[0]]===b[diff[1]]&&a[diff[1]]===b[diff[0]]);
        }
        if(a.length>b.length)[a,b]=[b,a];
        let i=0;while(i<a.length&&a[i]===b[i])i++;
        return a.slice(i)===b.slice(i+1);
    }
    function buildTypoOptions(state,eventOptions){
        const queryIndex=new Map(),options=new Map(),pool=new Map();
        for(const e of state.items){
            if(e.override||!e.parsed)continue;
            for(const word of e.parsed.names.map(norm)){
                if(options.has(word))continue;
                options.set(word,new Map());
                for(const signature of typoSignatures(word)){
                    if(!queryIndex.has(signature))queryIndex.set(signature,new Set());
                    queryIndex.get(signature).add(word);
                }
            }
        }
        const add=c=>{
            if(!valid(c))return;
            const key=c.key||[norm(c.name),c.lat,c.lon].join(':');
            const old=pool.get(key);
            if(!old)pool.set(key,c);
            else if(!old.admin&&c.admin)pool.set(key,{...old,...c,aliases:[...new Set([old.name,c.name,...(old.aliases||[]),...(c.aliases||[])])]});
        };
        for(const candidates of eventOptions.values())for(const c of candidates)add(c);
        for(const e of state.items)if(e.override)add(e.override);
        for(const c of regionalHistoricalPlaces)add(c);
        for(const {items} of cache.values())for(const c of items)add(c);
        for(const [key,c] of pool){
            const names=[...new Set([c.name,...(c.aliases||[])].map(norm).filter(Boolean))];
            const words=new Set();
            for(const alias of names)for(const signature of typoSignatures(alias))
                for(const word of queryIndex.get(signature)||[])if(oneLetterOff(word,alias))words.add(word);
            for(const word of words){
                if(names.includes(word))continue;
                options.get(word)?.set(key,c);
            }
        }
        return options;
    }
    function nearbySpellingOptions(e,standard,near,typos){
        if(!e.parsed)return [];
        const anchors=near;
        if(!anchors.length)return [];
        const found=new Map();
        for(const word of e.parsed.names.map(norm))for(const [key,c] of typos.get(word)||[]){
            if(found.has(key))continue;
            if(standard.some(x=>sameLocality(x,c)))continue;
            const nearby=anchors.filter(a=>km(a.c,c)<=35);
            if(!nearby.some(a=>a.confidence==='High'||a.confidence==='Confirmed')&&new Set(nearby.map(a=>a.person)).size<2)continue;
            found.set(key,{...c,spellingVariant:true});
        }
        return [...found.values()];
    }
    function calculateInference(state,maxPasses=5){
        const groups=new Map(),eventOptions=new Map(),index={regions:new Map(),parents:new Map()};
        for(const [key,value] of cache){
            if(key.startsWith('gov-region:')){const term=key.split(':')[1];if(!index.regions.has(term))index.regions.set(term,[]);index.regions.get(term).push(...value.items);}
            else if(key.startsWith('gov:'))for(const c of value.items){if(!c.govId)continue;if(!index.parents.has(c.govId))index.parents.set(c.govId,[]);index.parents.get(c.govId).push(c.name);}
        }
        for(const e of state.items){
            if(!e.parsed||e.override)continue;
            const key=JSON.stringify(e.parsed.names);
            if(!groups.has(key))groups.set(key,uniqueOptions([...historicalOptions(e.parsed.names,index),...e.parsed.names.flatMap(n=>readCache(n)||[])]));
            const candidates=groups.get(key);
            eventOptions.set(e.key,e.regional?.length?uniqueOptions([...candidates,...e.regional]):candidates);
        }
        const typos=buildTypoOptions(state,eventOptions);
        let previous=new Map();
        for(let pass=0;pass<maxPasses;pass++){
            const next=new Map(),hubs=regionalHubs(previous);
            for(const e of state.items){
                const term=norm(e.parsed?.main);
                if(e.excluded){e.ranked=[];next.set(e.key,null);continue;}
                if(e.override){e.ranked=[];next.set(e.key,{candidate:e.override,confidence:'Confirmed',term});continue;}
                const candidates=eventOptions.get(e.key)||[];if(e.saved&&!candidates.length){e.ranked=e.saved.ranked||[];next.set(e.key,e.saved.result);continue;}
                const hasTypos=e.parsed?.names.some(n=>typos.get(norm(n))?.size);
                const near=pass&&(candidates.length||hasTypos)?familyContext(state,e,previous,hubs):[];
                let ranked=rank(e,near,candidates);
                const first=ranked[0],initialOptions=confidenceOptions(e,ranked),marginBefore=initialOptions.length>1?first.score-initialOptions[1].score:Infinity;
                const reliable=first?.exact&&(!e.parsed.qualifiers.length||first.matchCount>0)&&first.closest<65&&marginBefore>=2.5;
                const explicitReliable=first?.exact&&first.matchCount>0&&marginBefore>=2;
                if(pass&&hasTypos&&!reliable&&!explicitReliable){
                    const alternatives=nearbySpellingOptions(e,candidates,near,typos);
                    if(alternatives.length)ranked=rank(e,near,[...candidates,...uniqueOptions(alternatives)]);
                }
                e.ranked=ranked;
                if(!ranked.length){next.set(e.key,null);continue;}
                const credible=confidenceOptions(e,ranked),best=ranked[0],margin=credible.length>1?best.score-credible[1].score:Infinity;
                const explicit=best.matchCount>0,close=best.closest<65;
                // Explicit administrative qualifiers are constraints, not just scoring bonuses.
                if(e.parsed.qualifiers.length&&!explicit){next.set(e.key,null);continue;}
                let confidence='Low';
                if(explicit&&margin>=2||best.exact&&close&&margin>=2.5)confidence='High';
                else if(best.exact&&(margin>=1.15||credible.length===1)&&(!best.total||best.closest<230))confidence='Medium';
                if(credible.length===1&&best.exact&&(e.parsed.main.trim().includes(' ')||explicit)&&(!Number.isFinite(best.closest)||best.closest<230))confidence='High';
                if(margin<1.6)confidence='Low';
                if(best.candidate.approximate&&confidence==='High')confidence='Medium';
                if(best.exact&&close&&margin>=4&&(!best.candidate.approximate||best.closest<15))confidence='High';
                if(best.exact&&best.actualName&&sourceAgreement(best.candidate)&&close&&margin>=2.5&&!best.administrative&&!nonSettlement(best.candidate)&&!best.candidate.approximate)confidence='High';
                if(best.candidate.spellingVariant)confidence=best.closest<=35&&margin>=2.5?'Medium':'Low';
                if(best.administrative&&!e.parsed.administrative)confidence='Low';
                if(String(e.raw||'').includes('?'))confidence='Low';
                const far=pass>0&&best.total&&best.closest>180&&!explicit;
                // If the only plausible-name match is a distant outlier, keep
                // the alternatives in the review list instead of drawing a
                // potentially fictitious migration line across countries.
                if(far){next.set(e.key,null);continue;}
                next.set(e.key,{candidate:best.candidate,confidence,margin,term,alternativeCount:credible.length,spellingVariant:!!best.candidate.spellingVariant});
            }
            previous=next;
        }
        for(const e of state.items)e.result=previous.get(e.key)||null;
    }

return {cooldowns:()=>({gov:Math.max(govRetryAt,govLast+1100),wiki:Math.max(busyUntil,lastQuery+1600)}),cache,cacheSet,cacheDelete,readCache,readGov,parsePlace,valid,norm,familyGraph,calculateInference,lookupGov,gazetteer,govRequest,govCandidates,uniqueOptions,familyContext,regionalHubs,oneLetterOff};
}
