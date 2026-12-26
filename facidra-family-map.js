/* Facidra family geography — open map tiles, public gazetteer and local inference. */
(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const STYLES = {light:'https://tiles.openfreemap.org/styles/positron',dark:'https://tiles.openfreemap.org/styles/dark',color:'https://tiles.openfreemap.org/styles/liberty'};
    const CACHE_KEY = 'facidra-place-candidates-v1';
    const norm = s => String(s||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/ß/g,'ss').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
    const id = v => String(v);
    const valid = c => c && Number.isFinite(c.lon) && Number.isFinite(c.lat) && Math.abs(c.lon)<=180 && Math.abs(c.lat)<=85;
    const label = c => [c.name,c.admin,c.region,c.country].filter((v,i,a)=>v&&a.indexOf(v)===i).join(', ');
    const km = (a,b) => {
        const rad = Math.PI/180, dLat=(a.lat-b.lat)*rad, dLon=(a.lon-b.lon)*rad;
        const h=Math.sin(dLat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dLon/2)**2;
        return 12742*Math.asin(Math.sqrt(Math.min(1,h)));
    };
    const street = /(?:\b(?:street|road|avenue|lane|rue|strasse|straße|str\.?|housenumber|hausnummer|house|apartment)\b|[\p{L}]+(?:straße|strasse|str\.|gasse|weg|allee)\b)/iu;
    function parsePlace(value) {
        const clean = String(value||'').replace(/\([^)]*(?:haus|house|nr\.?|nummer|street|straße|\d)[^)]*\)/gi,' ')
            .replace(/[\r\n]+/g,',').trim();
        if (!clean || /^(?:unknown|unbekannt|n\/a|not specified|[-?]+)$/i.test(clean)) return null;
        const segments=clean.split(/[,;|]/).map(s=>s.trim()).filter(Boolean);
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
        const names=[main,...(suffix?[suffix[1]]:[])];
        return {main,names:[...new Set(names)],qualifiers:[...stripped.slice(1),...(suffix?[suffix[2]]:[])],query:main};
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
    const cache=loadCache();
    function cacheSet(key,items){
        cache.delete(key);cache.set(key,{time:Date.now(),items});
        while(cache.size>1200)cache.delete(cache.keys().next().value);
        try{localStorage.setItem(CACHE_KEY,JSON.stringify(Object.fromEntries(cache)));}catch{}
    }
    const readCache=name=>cache.get(norm(name))?.items;
    const readGov=name=>cache.get('gov:'+norm(name))?.items;
    // A documented historical location from the Bavarian regional gazetteer.
    // Other historical names are searched dynamically via GOV, not hardcoded.
    const regionalHistoricalPlaces=[{
        key:'bavaria:y0wv5',name:'Christlmühle',admin:'Hohenfels',region:'Oberpfalz, Neumarkt in der Oberpfalz',country:'Germany',
        lon:11.85506,lat:49.20025,source:'Historische Ortsnamen – Oberpfalz',sourceUrl:'https://geschichte-bayerns.de/ortsnamen/artikel/y0wv5?lang=de',
        historical:true,aliases:['Christlmühle','Christlmuhl','Chrislmühl','Kristlmühl']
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
    async function govRequest(endpoint,params,signal){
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
            if(!response.ok)throw Error('Historical gazetteer temporarily unavailable.');
            const data=await response.json();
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
            return {
                key:'gov:'+o.id,govId:o.id,lon:Number(o.position.lon),lat:Number(o.position.lat),
                name:chosen?.value||query,matched:query,admin:relatedTo,region:'',country:'',
                parentRefs:refs,aliases:names.map(n=>n.value),namePeriods:names.map(govNamePeriod),
                source:'Geschichtliches Ortsverzeichnis (GOV)',sourceUrl:'https://gov.genealogy.net/item/show/'+encodeURIComponent(o.id),
                license:'CC BY-SA 4.0',historical:true,approximate:o.position.type&&o.position.type!=='p'
            };
        }).filter(valid);
    }
    async function lookupGov(name,signal){
        const rows=await govRequest('searchByNameAndType',{placename:name,types:GOV_TYPES},signal);
        if(signal?.aborted)return;
        cacheSet('gov:'+norm(name),uniqueOptions(govCandidates(rows,name)));
    }
    function knownGovParents(candidate){
        if(!candidate.parentRefs?.length)return [];
        const refs=new Set(candidate.parentRefs),names=[];
        for(const [key,value] of cache)if(key.startsWith('gov:')){
            for(const place of value.items)if(refs.has(place.govId))names.push(place.name);
        }
        return [...new Set(names)];
    }
    function historicalOptions(names){
        return names.flatMap(n=>[...regionalMatches(n),...(readGov(n)||[]).map(c=>{
            const parents=knownGovParents(c);
            return parents.length?{...c,admin:c.admin||parents.join(', ')}:c;
        })]);
    }
    function uniqueOptions(list){
        const arr=[];
        for(const c of list.filter(valid)){
            const same=arr.find(x=>x.key===c.key||(norm(x.name)===norm(c.name)&&km(x,c)<1));
            if(!same)arr.push({...c});
            else if(same.historical&&!c.historical){
                same.admin ||= c.admin; same.region ||= c.region; same.country ||= c.country;
            }else if(!same.historical&&c.historical){
                Object.assign(same,{...c,admin:c.admin||same.admin,region:c.region||same.region,country:c.country||same.country});
            }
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
        const query='SELECT DISTINCT ?idx ?item ?coord ?itemLabel ?adminLabel ?regionLabel ?countryLabel WHERE {\n'+
            'VALUES (?idx ?lookup) {\n'+rows+'\n}\n'+
            '{ ?item rdfs:label ?lookup. } UNION { ?item skos:altLabel ?lookup. }\n'+
            '?item wdt:P625 ?coord. FILTER(EXISTS {?item wdt:P31/wdt:P279* wd:Q486972} || EXISTS {?item wdt:P31/wdt:P279* wd:Q56061})\n'+
            'OPTIONAL {?item wdt:P131 ?admin. OPTIONAL {?admin wdt:P131 ?region.}} OPTIONAL {?item wdt:P17 ?country.}\n'+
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
                all[index].push({key:row.item?.value,lon:Number(coord[1]),lat:Number(coord[2]),name:text('itemLabel')||distinct[index],admin:text('adminLabel'),region:text('regionLabel'),country:text('countryLabel'),matched:distinct[index],source:'Wikidata'});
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
            return {key:'osm:'+p.osm_type+':'+p.osm_id,lon,lat,name:p.name||p.city||parsed.main,admin:p.city||p.county,region:p.state,country:p.country,matched:parsed.main,source:'OpenStreetMap / Photon'};
        })||[]);
    }
    function create(options) {
        const state={map:null,lib:null,visible:false,tree:null,signature:'',items:[],people:[],byEvent:new Map(),graph:null,selected:null,style:'light',busy:false,job:null,pick:null,needsFit:true,manualJob:null};
        const panel=$('panel-map'), mapEl=$('family-map'), viewport=$('family-map-viewport');
        const status=$('map-status'), locate=$('map-locate'), from=$('map-gen-from'),to=$('map-gen-to'),mode=$('map-gen-mode');
        const fc=features=>({type:'FeatureCollection',features});
        function name(p){return options.personName(p)||'Unnamed person';}
        function refreshData(){
            const snapshot=options.snapshot();
            const all=Object.values(snapshot.people||{});
            const signature=JSON.stringify([snapshot.rootId,...all.map(p=>[p.id,p.firstName,p.lastName,p.maidenName,p.marriedName,p.birth,p.death,p.birthPlace,p.deathPlace,p.fatherId,p.motherId,p.spouseIds,p.siblingIds,p.mapLocations])]);
            if(state.tree===snapshot.treeId&&state.signature===signature)return false;
            const sameTree=state.tree===snapshot.treeId;
            state.job?.abort();state.manualJob?.abort();state.busy=false;state.pick=null;$('map-pick-hint').hidden=true;
            state.tree=snapshot.treeId;state.signature=signature;state.people=all;
            state.graph=familyGraph(all,snapshot.rootId);state.items=[];state.byEvent=new Map();
            for(const p of all)for(const kind of ['birth','death']){
                const raw=String(p[kind+'Place']||'').trim();
                if(!raw)continue;
                const event={key:id(p.id)+':'+kind,person:p,kind,raw,date:p[kind]||'',parsed:parsePlace(raw),generation:state.graph.generation.get(id(p.id)),result:null,ranked:[]};
                const override=p.mapLocations?.[kind];
                if(override?.raw===raw&&valid(override.candidate))event.override=override.candidate;
                state.items.push(event);state.byEvent.set(event.key,event);
            }
            const gens=[...state.graph.generation.values()],min=Math.min(0,...gens),max=Math.max(0,...gens);
            for(const input of [from,to]){input.min=min;input.max=max;}
            if(!sameTree){mode.value='all';from.value=min;to.value=max;state.selected=null;state.needsFit=true;}
            else if(state.selected&&!state.byEvent.has(state.selected))state.selected=null;
            updateGenControls();infer();render();return true;
        }
        function contextFor(event,previous){
            const near=[],p=id(event.person.id);
            const other=previous.get(p+':'+(event.kind==='birth'?'death':'birth'));
            if(other?.candidate&&other.confidence!=='Low')near.push({c:other.candidate,weight:3});
            const seen=new Set([p]),queue=[{person:p,depth:0,weight:1}];
            for(let i=0;i<queue.length&&queue.length<100;i++){
                const v=queue[i];if(v.depth>=4)continue;
                for(const edge of state.graph.graph.get(v.person)||[]){
                    if(seen.has(edge.to))continue;seen.add(edge.to);
                    const dep=v.depth+1;queue.push({person:edge.to,depth:dep,weight:v.weight*edge.weight});
                    for(const k of ['birth','death']){
                        const result=previous.get(edge.to+':'+k);
                        if(result?.candidate&&['High','Confirmed'].includes(result.confidence)){
                            near.push({c:result.candidate,weight:(3/(dep**1.5))/edge.weight});
                        }else if(result?.candidate&&result.confidence==='Medium'){
                            near.push({c:result.candidate,weight:(.7/(dep**1.5))/edge.weight});
                        }
                    }
                }
            }
            if(near.length)return near;
            // A weak tree-wide fallback never outranks explicit qualifiers or close kin.
            const anchors=[...previous.entries()].filter(([key,r])=>!key.startsWith(p+':')&&r?.candidate&&['High','Confirmed'].includes(r.confidence)).map(([,r])=>r);
            if(anchors.length){const step=Math.max(1,Math.ceil(anchors.length/24));for(let i=0;i<anchors.length;i+=step)near.push({c:anchors[i].candidate,weight:.12,global:true});}
            return near;
        }
        function rank(event,near) {
            if(!event.parsed)return [];
            const p=event.parsed,items=uniqueOptions([...historicalOptions(p.names),...p.names.flatMap(n=>readCache(n)||[])]);
            const base=norm(p.main), qualifiers=p.qualifiers.map(norm).filter(Boolean);
            return items.map(c=>{
                const cname=norm(c.name),matched=norm(c.matched),place=norm(label(c));
                const exact=cname===base||matched===base;
                let textual=exact?5:3;
                if(cname===base)textual+=1;
                // Districts, counties and regions are evaluated as evidence rather than discarded.
                const matchCount=qualifiers.filter(q=>place.includes(q)).length;
                textual+=matchCount*5-(qualifiers.length-matchCount)*1.5;
                const eventYear=Number(String(event.date||'').match(/\b\d{3,4}\b/g)?.at(-1));
                const periods=(c.namePeriods||[]).filter(n=>norm(n.value)===base||p.names.some(x=>norm(x)===norm(n.value)));
                const bounded=periods.filter(x=>x.from!=null||x.to!=null);
                if(Number.isFinite(eventYear)&&eventYear>0&&bounded.length){
                    if(bounded.some(x=>(x.from==null||eventYear>=x.from)&&(x.to==null||eventYear<=x.to)))textual+=1.3;
                    else if(periods.every(x=>x.from!=null||x.to!=null))textual-=1.1;
                }
                if(c.approximate)textual-=1.5;
                let weighted=0,total=0,closest=Infinity,close=0;
                for(const {c:anchor,weight} of near){
                    const d=km(c,anchor);closest=Math.min(closest,d);
                    weighted+=weight*(4*Math.exp(-d/28)+2*Math.exp(-d/130)-Math.min(3,Math.log1p(d/180)));
                    total+=weight;if(d<80)close+=weight;
                }
                const context=total?weighted/total:0;
                const localClosest=Math.min(Infinity,...near.filter(x=>!x.global).map(x=>km(c,x.c)));
                return {candidate:c,score:textual+context*(near.every(x=>x.global) ? .35 : 1),closest,localClosest,close,total,matchCount,exact};
            }).sort((a,b)=>b.score-a.score||a.closest-b.closest||label(a.candidate).localeCompare(label(b.candidate)));
        }
        function infer(){
            let previous=new Map();
            // Start with exact, unambiguous or manually verified places. Then
            // progressively incorporate close family and multi-generation evidence.
            for(let pass=0;pass<4;pass++){
                const next=new Map();
                for(const e of state.items){
                    if(e.override){e.ranked=[];next.set(e.key,{candidate:e.override,confidence:'Confirmed'});continue;}
                    const near=pass?contextFor(e,previous):[], ranked=rank(e,near);
                    e.ranked=ranked;
                    if(!ranked.length){next.set(e.key,null);continue;}
                    const best=ranked[0],margin=ranked.length>1?best.score-ranked[1].score:Infinity;
                    const explicit=best.matchCount>0,close=best.localClosest<65;
                    let confidence='Low';
                    if(explicit&&margin>=2||best.exact&&close&&margin>=2)confidence='High';
                    else if(best.exact&&(margin>=1.15||ranked.length===1)&&(!best.total||best.closest<230))confidence='Medium';
                    // Seed only exact, distinctive or explicitly qualified names;
                    // a lone distant homonym is never treated as certainly correct.
                    if(ranked.length===1&&best.exact&&(e.parsed.main.trim().includes(' ')||explicit)&&(!Number.isFinite(best.localClosest)||best.localClosest<230))confidence='High';
                    if(pass>0&&best.total&&best.closest>250&&!explicit)confidence='Low';
                    if(margin<.85)confidence='Low';
                    next.set(e.key,{candidate:best.candidate,confidence,margin});
                }
                previous=next;
            }
            for(const e of state.items)e.result=previous.get(e.key)||null;
        }
        const unknown=e=>!e.result;
        const pending=e=>!e.override&&e.parsed&&e.parsed.names.some(n=>readCache(n)===undefined||readGov(n)===undefined);
        function updateGenControls(){
            const all=mode.value==='all',range=mode.value==='range';
            $('map-gen-fields').hidden=all;$('map-gen-to-wrap').hidden=!range;
            $('map-gen-from-label').textContent=range?'From generation':'Generation';
        }
        function passes(personId){
            if(mode.value==='all')return true;
            const g=state.graph.generation.get(id(personId));
            if(g===undefined)return false;
            const a=Number(from.value),b=mode.value==='exact'?a:Number(to.value);
            return g>=Math.min(a,b)&&g<=Math.max(a,b);
        }
        const badge=(e)=>e.result?.confidence||(pending(e)?'Not located':'Unresolved');
        function eventText(e){return (e.kind==='birth'?'Birth':'Death')+' · '+e.raw;}
        function renderList(el,items,description){
            el.replaceChildren();
            const frag=document.createDocumentFragment();
            for(const item of items){
                const b=document.createElement('button');b.type='button';b.className='map-list-item';
                const title=document.createElement('strong');title.textContent=name(item.person||item);
                const extra=document.createElement('small');extra.textContent=description(item);b.append(title,extra);
                b.onclick=()=>item.key?selectEvent(item.key,true):options.openPerson(item.id);
                frag.append(b);
            }
            el.append(frag);
        }
        function render(){
            const visible=state.items.filter(e=>passes(e.person.id));
            const located=visible.filter(e=>e.result);
            const missing=state.people.filter(p=>passes(p.id)&&!String(p.birthPlace||'').trim()&&!String(p.deathPlace||'').trim());
            const unresolved=visible.filter(unknown),review=visible.filter(e=>e.result?.confidence==='Low'||e.result?.confidence==='Medium');
            const totalPending=state.items.filter(pending).length;
            locate.disabled=state.busy||!totalPending;
            locate.textContent=state.busy?'Locating places…':totalPending?'Locate places ('+totalPending+' events)':'Places up to date';
            if(!state.busy)status.textContent=located.length+' of '+visible.length+' place entries located · '+new Set(located.map(e=>id(e.person.id))).size+' people';
            $('map-review-count').textContent=review.length;$('map-unresolved-count').textContent=unresolved.length;$('map-missing-count').textContent=missing.length;
            renderList($('map-review-list'),review,e=>eventText(e)+' · '+badge(e));
            renderList($('map-unresolved-list'),unresolved,e=>eventText(e)+' · '+badge(e));
            renderList($('map-missing-list'),missing,p=>[p.birth,p.death].filter(Boolean).join(' – ')||'No birth or death place');
            renderList($('map-all-list'),located,e=>eventText(e));
            $('map-all-count').textContent=located.length;
            drawFeatures(visible);
            if(state.selected)renderDetail(state.byEvent.get(state.selected));
        }
        function drawFeatures(events){
            const points=[],lines=[],groups=new Map();
            for(const e of events){
                const c=e.result?.candidate;if(!c)continue;
                const coords=[c.lon,c.lat], props={event:e.key,kind:e.kind,confidence:e.result.confidence};
                points.push({type:'Feature',geometry:{type:'Point',coordinates:coords},properties:props});
                const k=id(e.person.id);if(!groups.has(k))groups.set(k,{});groups.get(k)[e.kind]={coords,confidence:e.result.confidence};
            }
            for(const [person,g] of groups){
                if(g.birth&&g.death&&(g.birth.coords[0]!==g.death.coords[0]||g.birth.coords[1]!==g.death.coords[1])){
                    lines.push({type:'Feature',geometry:{type:'LineString',coordinates:[g.birth.coords,g.death.coords]},properties:{person,confidence:[g.birth.confidence,g.death.confidence].includes('Low')?'Low':'Other'}});
                }
            }
            state.points=points;state.lines=lines;
            if(!state.map?.isStyleLoaded())return;
            state.map.getSource('facidra-events')?.setData(fc(points));
            state.map.getSource('facidra-lives')?.setData(fc(lines));
        }
        function fit(){
            if(!state.map||!state.points?.length)return;
            const bounds=new state.lib.LngLatBounds();
            for(const p of state.points)bounds.extend(p.geometry.coordinates);
            state.map.fitBounds(bounds,{padding:48,maxZoom:12,duration:650});
            state.needsFit=false;
        }
        function renderDetail(e){
            const box=$('map-detail');box.hidden=!e;box.replaceChildren();if(!e)return;
            const title=document.createElement('strong');title.textContent=name(e.person);box.append(title);
            const sub=document.createElement('small');sub.textContent=eventText(e)+(e.date?' · '+e.date:'')+' · '+(e.generation===undefined?'Unknown generation':'Generation '+e.generation);box.append(sub);
            const result=document.createElement('p');result.textContent=e.result?label(e.result.candidate)+' — '+badge(e)+' confidence':'No reliable location selected.';box.append(result);
            if(e.result?.candidate?.sourceUrl){
                const source=document.createElement('a');source.href=e.result.candidate.sourceUrl;source.target='_blank';source.rel='noopener noreferrer';
                source.textContent=e.result.candidate.source+(e.result.candidate.license?' · '+e.result.candidate.license:'');box.append(source);
            }
            const other=state.byEvent.get(id(e.person.id)+':'+(e.kind==='birth'?'death':'birth'));
            if(other){const b=document.createElement('button');b.type='button';b.className='secondary';b.textContent='Show '+other.kind+' place';b.onclick=()=>selectEvent(other.key,true);box.append(b);}
            const candidates=uniqueOptions([...(e.result?[e.result.candidate]:[]),...(e.manual||[]),...(e.ranked||[]).map(x=>x.candidate)]);
            for(const c of candidates.slice(0,12)){
                const b=document.createElement('button');b.type='button';b.className='map-list-item';const text=document.createElement('strong');text.textContent=label(c);
                const hint=document.createElement('small');hint.textContent=(e.override&&km(c,e.override)<.01?'Confirmed · ':e.result&&km(c,e.result.candidate)<.01?'Current suggestion · ':'Use this place · ')+(c.source||'Manual');b.append(text,hint);
                b.onclick=()=>confirmLocation(e,c);box.append(b);
            }
            const search=document.createElement('input');search.type='text';search.placeholder='Refine town / district';search.value=e.parsed?[e.parsed.main,...e.parsed.qualifiers].join(', '):'';search.setAttribute('aria-label','Refine locality search');
            const searchButton=document.createElement('button');searchButton.type='button';searchButton.className='secondary';searchButton.textContent='Search other places (GOV / Photon)';
            searchButton.onclick=async()=>{
                searchButton.disabled=true;state.manualJob?.abort();const job=new AbortController();state.manualJob=job;
                try{
                    const near=contextFor(e,new Map(state.items.map(x=>[x.key,x.result]))).sort((a,b)=>b.weight-a.weight);
                    const parsed=parsePlace(search.value);
                    let historical=[];
                    if(parsed){
                        try{
                            const rows=parsed.qualifiers.length
                                ? await govRequest('searchRelatedByName',{superordinateName:parsed.qualifiers[0],subordinateName:parsed.names.at(-1)},job.signal)
                                : await govRequest('searchByNameAndType',{placename:parsed.main,types:GOV_TYPES},job.signal);
                            historical=govCandidates(rows,parsed.names.at(-1),parsed.qualifiers[0]||'');
                        }catch(error){if(job.signal.aborted)return;}
                    }
                    let modern=[];
                    try{modern=await manualSearch(search.value,near[0]?.c,job.signal);}
                    catch(error){if(!historical.length)throw error;}
                    const choices=uniqueOptions([...historical,...modern]);
                    if(job.signal.aborted||state.byEvent.get(e.key)!==e)return;
                    e.manual=choices;
                    if(!choices.length){result.textContent='No matching localities. Choose a point on the map or refine the name.';return;}
                    renderDetail(e);
                }catch(err){if(!job.signal.aborted)result.textContent=err.message||'Search failed.';}
                finally{searchButton.disabled=false;}
            };
            const pick=document.createElement('button');pick.type='button';pick.className='secondary';pick.textContent='Choose location on map';pick.onclick=()=>{state.pick=e.key;$('map-pick-hint').hidden=false;};
            const open=document.createElement('button');open.type='button';open.className='secondary';open.textContent='Open person in family tree';open.onclick=()=>options.openPerson(e.person.id);
            box.append(search,searchButton,pick,open);
            if(e.override){const reset=document.createElement('button');reset.type='button';reset.className='secondary';reset.textContent='Use automatic suggestion again';reset.onclick=()=>{options.setLocation(e.person.id,e.kind,e.raw,null);refreshData();};box.append(reset);}
        }
        function confirmLocation(e,c){
            if(state.byEvent.get(e.key)!==e||!valid(c))return;
            options.setLocation(e.person.id,e.kind,e.raw,c);
            refreshData();selectEvent(e.key,true);
        }
        function selectEvent(key,move){
            const e=state.byEvent.get(key);if(!e)return;
            state.selected=key;state.pick=null;$('map-pick-hint').hidden=true;renderDetail(e);
            if(move&&e.result&&state.map)state.map.easeTo({center:[e.result.candidate.lon,e.result.candidate.lat],zoom:Math.max(state.map.getZoom(),10),duration:600});
            if(move)$('map-detail').scrollIntoView({block:'nearest',behavior:'smooth'});
        }
        async function locatePlaces(){
            if(state.busy||!state.visible)return;
            const names=[...new Map(state.items.filter(pending).flatMap(e=>e.parsed.names.filter(n=>readCache(n)===undefined||readGov(n)===undefined)).map(n=>[norm(n),n])).values()];
            if(!names.length)return;
            // Explicit user action; small batches, one query at a time, cache once
            // per unique locality, never send a person record or raw address.
            state.busy=true;const job=new AbortController();state.job=job;render();
            try{
                const limit=Math.min(names.length,20);
                const failures=new Set();
                for(let i=0;i<limit;i+=4){
                    if(job.signal.aborted||!state.visible)break;
                    const batch=names.slice(i,Math.min(i+4,limit));
                    status.textContent='Looking up '+Math.min(i+4,limit)+' / '+limit+' localities in GOV and Wikidata…';
                    for(const n of batch){
                        if(job.signal.aborted||!state.visible)break;
                        if(readGov(n)===undefined&&Date.now()>=govRetryAt){
                            try{await lookupGov(n,job.signal);}
                            catch(err){if(!job.signal.aborted)failures.add(err.message);}
                        }
                    }
                    const modern=batch.filter(n=>readCache(n)===undefined);
                    if(modern.length&&!job.signal.aborted&&Date.now()>=busyUntil){
                        try{await gazetteer(modern,job.signal);}
                        catch(err){if(!job.signal.aborted)failures.add(err.message);}
                    }
                    if(job.signal.aborted)break;
                    infer();render();
                    if(state.needsFit&&state.points?.length)fit();
                    if(Date.now()<busyUntil&&Date.now()<govRetryAt)break;
                }
                if(!job.signal.aborted&&failures.size)state.lastError=[...failures].join(' ');
            }catch(err){if(!job.signal.aborted)status.textContent=err.message||'Lookup interrupted.';state.lastError=!job.signal.aborted?(err.message||'Lookup interrupted.'):'';}
            finally{
                if(state.job===job){state.busy=false;infer();render();if(state.lastError){status.textContent=state.lastError;state.lastError='';}else if(state.points?.length)fit();}
            }
        }
        let libraryPromise;
        function library(){
            if(!libraryPromise){
                const version='5.6.1',base='https://cdn.jsdelivr.net/npm/maplibre-gl@'+version+'/dist/';
                const css=document.createElement('link');css.rel='stylesheet';css.href=base+'maplibre-gl.css';document.head.append(css);
                libraryPromise=new Promise((resolve,reject)=>{
                    if(window.maplibregl){resolve(window.maplibregl);return;}
                    const script=document.createElement('script');script.src=base+'maplibre-gl.js';
                    script.onload=()=>window.maplibregl?resolve(window.maplibregl):reject(Error('Map engine unavailable.'));
                    script.onerror=()=>reject(Error('Map engine unavailable.'));document.head.append(script);
                }).catch(e=>{libraryPromise=null;throw e;});
            }
            return libraryPromise;
        }
        function addLayers(){
            const map=state.map;if(!map||map.getSource('facidra-events'))return;
            map.addSource('facidra-lives',{type:'geojson',data:fc(state.lines||[])});
            map.addSource('facidra-events',{type:'geojson',data:fc(state.points||[]),cluster:false});
            const line=state.style==='dark'?'#d9d3c8':'#536a7b';
            map.addLayer({id:'facidra-life-lines',type:'line',source:'facidra-lives',paint:{'line-color':line,'line-width':1.5,'line-opacity':.58}});
            map.addLayer({id:'facidra-deaths',type:'circle',source:'facidra-events',filter:['==',['get','kind'],'death'],paint:{'circle-radius':['interpolate',['linear'],['zoom'],2,4,12,8,18,10],'circle-color':'#914d4d','circle-stroke-width':1.6,'circle-stroke-color':'#fff','circle-opacity':['case',['==',['get','confidence'],'Low'],.55,.95]}});
            map.addLayer({id:'facidra-births',type:'circle',source:'facidra-events',filter:['==',['get','kind'],'birth'],paint:{'circle-radius':['interpolate',['linear'],['zoom'],2,3,12,5,18,7],'circle-color':'#407eaa','circle-stroke-width':1.4,'circle-stroke-color':'#fff','circle-opacity':['case',['==',['get','confidence'],'Low'],.55,.98]}});
            drawFeatures(state.items.filter(e=>passes(e.person.id)));
            if(state.needsFit)fit();
        }
        async function ensureMap(){
            if(state.map){state.map.resize();return;}
            try{
                state.lib=await library();if(!state.visible||state.map)return;
                state.map=new state.lib.Map({container:mapEl,style:STYLES[state.style],center:[10,50],zoom:3,minZoom:1,maxZoom:19,attributionControl:true,renderWorldCopies:false,dragRotate:false,pitchWithRotate:false});
                const map=state.map;
                map.addControl(new state.lib.NavigationControl({showCompass:false}),'top-right');
                map.on('style.load',addLayers);
                map.on('error',()=>{if(!map.isStyleLoaded())$('map-load-message').textContent='Map tiles are temporarily unavailable.';});
                map.on('load',()=>{$('map-load-message').hidden=true;addLayers();});
                map.on('click',ev=>{
                    if(state.pick){
                        const e=state.byEvent.get(state.pick);state.pick=null;$('map-pick-hint').hidden=true;
                        if(e)confirmLocation(e,{key:'manual:'+ev.lngLat.lng+','+ev.lngLat.lat,lon:ev.lngLat.lng,lat:ev.lngLat.lat,name:e.parsed?.main||e.raw,source:'Manual map location'});
                        return;
                    }
                    const hitLayers=['facidra-births','facidra-deaths'].filter(layer=>map.getLayer(layer));
                    if(!hitLayers.length)return;
                    const features=map.queryRenderedFeatures([[ev.point.x-8,ev.point.y-8],[ev.point.x+8,ev.point.y+8]],{layers:hitLayers});
                    const keys=[...new Set(features.map(f=>f.properties.event))];
                    if(!keys.length)return;
                    const content=document.createElement('div');content.className='map-popover';
                    for(const key of keys){
                        const e=state.byEvent.get(key);if(!e)continue;
                        const b=document.createElement('button');b.type='button';b.textContent=name(e.person)+' · '+(e.kind==='birth'?'Born':'Died');
                        b.onclick=()=>{selectEvent(key,true);popup.remove();};content.append(b);
                    }
                    const popup=new state.lib.Popup({maxWidth:'290px'}).setLngLat(ev.lngLat).setDOMContent(content).addTo(map);
                    if(keys.length===1)selectEvent(keys[0],false);
                });
                map.on('mousemove',ev=>{
                    if(state.pick){map.getCanvas().style.cursor='crosshair';return;}
                    const layers=['facidra-births','facidra-deaths'].filter(l=>map.getLayer(l));
                    map.getCanvas().style.cursor=layers.length&&map.queryRenderedFeatures(ev.point,{layers}).length?'pointer':'';
                });
            }catch(err){$('map-load-message').hidden=false;$('map-load-message').textContent='Map could not load. Reopen the tab to retry.';}
        }
        locate.onclick=locatePlaces;
        mode.onchange=()=>{updateGenControls();render();fit();};
        for(const el of [from,to])el.onchange=()=>{render();fit();};
        $('map-fit').onclick=fit;
        $('map-style').onchange=()=>{
            state.style=$('map-style').value;
            if(state.map){state.map.setStyle(STYLES[state.style]);}
        };
        $('map-pick-cancel').onclick=()=>{state.pick=null;$('map-pick-hint').hidden=true;};
        return {
            show(){state.visible=true;viewport.hidden=false;refreshData();ensureMap();requestAnimationFrame(()=>state.map?.resize());},
            hide(){state.visible=false;state.job?.abort();state.manualJob?.abort();state.pick=null;$('map-pick-hint').hidden=true;viewport.hidden=true;},
            refresh(){if(state.visible)refreshData();}
        };
    }
    window.FacidraFamilyMap={create};
})();
