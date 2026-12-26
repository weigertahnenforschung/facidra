// @ts-nocheck
import { createEngine } from './engine.js';
const URL_BASE=Deno.env.get('SUPABASE_URL')!;
const ANON=Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store'};
const reply=(body,status=200)=>Response.json(body,{status,headers:cors});
const eq=v=>'eq.'+String(v);
const query=o=>new URLSearchParams(o).toString();
async function request(path,token,apikey,method='GET',body,prefer){
  const res=await fetch(URL_BASE+path,{method,headers:{Authorization:token,apikey,'Content-Type':'application/json',...(prefer?{Prefer:prefer}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  if(!res.ok){const error=new Error('Database request failed ('+res.status+') at '+method+' '+path.split('?')[0]);error.status=res.status;throw error;}
  const bodyText=await res.text();return bodyText?JSON.parse(bodyText):null;
}
// Lossless gzip, stored as JSONB string so PostgREST no longer parses megabytes of duplicate candidates.
async function pack(value){
  const bytes=new TextEncoder().encode(JSON.stringify(value));
  const compressed=new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
  let binary='';for(let i=0;i<compressed.length;i+=16384)binary+=String.fromCharCode(...compressed.subarray(i,i+16384));
  return {gzip:btoa(binary),format:1};
}
async function unpack(value){
  if(!value||value.format!==1||typeof value.gzip!=='string')return value;
  const data=Uint8Array.from(atob(value.gzip),c=>c.charCodeAt(0));
  return JSON.parse(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
}
async function decodeRow(row){
  if(!row)return null;
  const packed=!!row.results?.gzip;
  return {...row,results:await unpack(row.results),candidates:await unpack(row.candidates),packed};
}
async function storedRecord(record){return {...record,results:await pack(record.results),candidates:await pack(record.candidates)};}
function graphOnly(tree){
  return {...tree,data:{rootId:tree.data.rootId,people:Object.fromEntries(Object.entries(tree.data.people||{}).map(([id,p])=>{const {mapResults,...rest}=p;return [id,rest];}))}};
}
function personRecordEvents(person){
    if(!person)return [];
    const result=['birth','death'].map(kind=>({kind,type:kind,date:person[kind]||'',raw:String(person[kind+'Place']||'').trim()}));
    const marriages=Object.entries(person.partnerships||{}).filter(([,r])=>r&&(r.marriage||r.marriagePlace)).map(([partnerId,r])=>({kind:'marriage@'+partnerId,type:'marriage',partnerId,date:r.marriage||'',raw:String(r.marriagePlace||'').trim()}));
    const legacy={kind:'marriage',type:'marriage',date:person.marriage||'',raw:String(person.marriagePlace||'').trim()};
    if((legacy.date||legacy.raw)&&!marriages.some(m=>(!legacy.date||m.date===legacy.date)&&(!legacy.raw||m.raw===legacy.raw)))marriages.push(legacy);
    return result.concat(marriages);
}

function build(tree,eng){
  const people=Object.values(tree.data?.people||{});
  if(people.length>10000)throw new Error('This map exceeds the current server calculation limit.');
  const graph=eng.familyGraph(people,tree.data.rootId),items=[];
  for(const p of people)for(const {kind,raw,date} of personRecordEvents(p)){
    if(!raw)continue;
    const e={key:String(p.id)+':'+kind,person:{id:p.id},kind,raw,date,parsed:eng.parsePlace(raw),result:null,ranked:[]};
    const manual=p.mapLocations?.[kind],saved=p.mapResults?.[kind];
    if(manual?.raw===raw&&manual.excluded){e.excluded=true;e.parsed=null;}
    else if(manual?.raw===raw&&eng.valid(manual.candidate)){e.override=manual.candidate;e.result={candidate:e.override,confidence:'Confirmed'};}
    else if(saved?.raw===raw&&saved.date===e.date&&eng.valid(saved.result?.candidate)){e.saved=saved;e.result=saved.result;e.ranked=saved.ranked||[];}
    items.push(e);
  }
  return {people,graph,items};
}
async function fingerprint(tree,canonical=false){
  const source=Object.values(tree.data?.people||{}).map(p=>canonical?[String(p.id),p.birth||'',p.death||'',p.birthPlace||'',p.deathPlace||'',p.marriage||'',p.marriagePlace||'',p.partnerships||{},p.fatherId??null,p.motherId??null,p.siblingIds||[],p.spouseIds||[],p.mapLocations||{}]:[String(p.id),p.birth,p.death,p.birthPlace,p.deathPlace,p.marriage,p.marriagePlace,p.partnerships,p.fatherId,p.motherId,p.siblingIds,p.spouseIds,p.mapLocations]).sort((a,b)=>a[0].localeCompare(b[0]));
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['facidra-server-v2-marriages',String(tree.data.rootId),source],canonical?((key,value)=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value):undefined)));
  return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
const unsure=e=>!e.override&&(!e.result||String(e.raw).includes('?')||e.result.spellingVariant||e.result.confidence==='Low'||e.result.confidence==='Medium'&&(e.result.alternativeCount??e.ranked.length)>1);
function publicJob(row,entries=row?.results?.entries||[],extra={}){
  if(!row)return {exists:false,done:false,entries:[],remainingKeys:null};
  return {exists:true,jobId:row.job_id,status:row.status,done:row.status==='completed',paused:['partial','failed','paused'].includes(row.status),entries,remainingKeys:row.results?.remainingKeys||[],total:row.input?.names?.length||0,completed:row.searched?.length||0,note:row.note||null,...extra};
}
function pendingKeys(state,input,searched,eng){
  const done=new Set(searched),targets=new Set(input.targetKeys||[]);
  return state.items.filter(e=>targets.has(e.key)&&e.parsed?.names.some(n=>!done.has(eng.norm(n)))).map(e=>e.key);
}
function entriesFor(state,eng){
  return state.items.filter(e=>!e.excluded&&!e.override).map(e=>({personId:e.person.id,kind:e.kind,raw:e.raw,date:e.date,result:eng.valid(e.result?.candidate)?e.result:null,ranked:(e.ranked||[]).slice(0,12)}));
}
function loadCache(eng,row){
  for(const [k,v] of Object.entries(row?.candidates||{}))if(v?.time>Date.now()-30*864e5&&Array.isArray(v.items))eng.cache.set(k,v);
}
function targetNames(state,scope,eng){
  const targets=state.items.filter(e=>!e.excluded&&!e.override&&e.parsed&&(scope==='all'||scope==='uncertain'&&unsure(e)||scope==='pending'&&!e.saved));
  return {targetKeys:targets.map(e=>e.key),names:[...new Map(targets.flatMap(e=>e.parsed.names).map(n=>[eng.norm(n),n])).values()]};
}
Deno.serve(async req=>{
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  if(req.method!=='POST')return reply({error:'Method not allowed'},405);
  const authorization=req.headers.get('Authorization')||'';
  if(!authorization.startsWith('Bearer '))return reply({error:'Sign in required'},401);
  let releaseLease=null;
  try{
    // Verify the actual user, then obtain the tree through the user's own RLS-scoped API.
    const user=await request('/auth/v1/user',authorization,ANON);
    if(!user?.id)return reply({error:'Sign in required'},401);
    const {action,treeId,scope='pending',localFingerprint,summary=false}=await req.json();
    if(typeof treeId!=='string'||treeId.length>200||!['status','start','step'].includes(action)||!['pending','all','uncertain'].includes(scope))return reply({error:'Invalid map request'},400);
    // Check ownership and the revision without reading the full family tree.
    const meta=(await request('/rest/v1/family_trees?'+query({select:'id,user_id,updated_at',id:eq(treeId),user_id:eq(user.id),limit:1}),authorization,ANON))?.[0];
    if(!meta||meta.user_id!==user.id)return reply({error:'Tree not found or not permitted'},404);
    const where={tree_id:eq(treeId),user_id:eq(user.id)};
    const jobReq=(filters={},method='GET',body,prefer)=>request('/rest/v1/family_map_jobs?'+query({...where,...filters}),'Bearer '+SERVICE,SERVICE,method,body,prefer);
    const latest=async()=>decodeRow((await jobReq({select:action==='status'?'job_id,status,fingerprint,input,searched,results,note':'*',limit:1}))?.[0]||null);
    let row=await latest();
    if(action==='status'&&!row)return reply(publicJob(null));
    const graphCached=!!row?.input?.graph&&row.input.treeVersion===meta.updated_at;
    let tree=graphCached?await unpack(row.input.graph):await request('/rest/v1/rpc/'+(row?'get_facidra_map_graph':'get_facidra_map_input'),authorization,ANON,'POST',{p_id:treeId});
    if(!tree||tree.user_id!==user.id)return reply({error:'Tree not found or not permitted'},404);
    if(action==='start'&&localFingerprint&&localFingerprint!==await fingerprint(tree,true))return reply({error:'Map input has unsaved changes.',needsSync:true},409);
    const fingerprintValue=graphCached?row.fingerprint:await fingerprint(tree);
    const matches=row?.fingerprint===fingerprintValue;
    // Convert an existing job in place, retaining every candidate and without resetting its progress.
    if(action!=='status'&&matches&&(!row.packed||!graphCached)&&(!row.lease_until||Date.parse(row.lease_until)<=Date.now())){
      const input={...row.input,graph:await pack(graphOnly(tree)),treeVersion:meta.updated_at};
      const patch={input,revision:row.revision+1};
      if(!row.packed){patch.results=await pack(row.results);patch.candidates=await pack(row.candidates||{});}
      const updated=await jobReq({revision:eq(row.revision),select:'revision'},'PATCH',patch,'return=representation');
      if(!updated?.length)return reply(publicJob(await latest(),[],{waiting:true,retryAfterMs:1000}));
      row={...row,input,revision:updated[0].revision,packed:true};
    }
    // A changed tree may include newly saved legacy coordinates not yet present in the job.
    if(action==='start'&&row&&!matches){
      const full=await request('/rest/v1/rpc/get_facidra_map_input',authorization,ANON,'POST',{p_id:treeId});
      if(full?.user_id===user.id)tree=full;
    }
    if(action==='status'){
      if(matches||!row)return reply(publicJob(matches?row:null,summary?(row?.results?.entries||[]).filter(e=>e.result).map(({ranked,...e})=>e):undefined));
      // A tree can change after a completed search. Recover still-matching
      // records from its authorized job without re-running geocoding.
      const current=new Map(Object.values(tree.data?.people||{}).flatMap(p=>personRecordEvents(p).filter(r=>r.raw).map(r=>[String(p.id)+':'+r.kind,{person:p,...r}])));
      const entries=(row.results?.entries||[]).filter(e=>{
        const r=current.get(String(e.personId)+':'+e.kind),c=e.result?.candidate;
        return r&&r.raw===e.raw&&r.date===e.date&&r.person.mapLocations?.[e.kind]?.raw!==r.raw&&c&&Number.isFinite(c.lon)&&Number.isFinite(c.lat)&&Math.abs(c.lon)<=180&&Math.abs(c.lat)<=85;
      });
      return reply({...publicJob(null),recovered:true,entries:summary?entries.map(({ranked,...e})=>e):entries});
    }
    if(action==='step'&&matches&&row.status==='completed')return reply(publicJob(row));
    if(action==='step'&&matches&&row.lease_until&&Date.parse(row.lease_until)>Date.now())return reply(publicJob(row,[],{waiting:true,retryAfterMs:1000}));
    const eng=createEngine(),state=build(tree,eng);
    if(action==='start'){
      if(matches&&row.lease_until&&Date.parse(row.lease_until)>Date.now())return reply(publicJob(row));
      if(matches&&scope==='pending'&&row.status!=='completed'){
        if(row.status==='queued')return reply(publicJob(row));
        const patch={status:'queued',lease:null,lease_until:null,note:null,revision:row.revision+1,updated_at:new Date().toISOString()};
        const updated=await jobReq({revision:eq(row.revision),select:'revision'},'PATCH',patch,'return=representation');
        return reply(publicJob(updated?.length?{...row,...patch}:await latest()));
      }
      if(matches&&scope==='pending'&&row.status==='completed')return reply(publicJob(row));
      if(row){loadCache(eng,row);const previous=new Map((row.results?.entries||[]).map(e=>[String(e.personId)+':'+e.kind,e]));for(const e of state.items){const old=previous.get(e.key);if(!e.override&&!e.excluded&&!e.saved&&old?.raw===e.raw&&old.date===e.date&&eng.valid(old.result?.candidate)){e.saved=old;e.result=old.result;e.ranked=old.ranked||[];}}}
      const {names,targetKeys}=targetNames(state,scope,eng);
      if(scope!=='pending'){
        const terms=new Set(names.map(eng.norm));
        for(const key of [...eng.cache.keys()])if(terms.has(key)||terms.has(key.replace(/^gov:/,''))||key.startsWith('gov-region:')&&terms.has(key.split(':')[1]))eng.cacheDelete(key);
      }
      const input={names,targetKeys,refined:[],refineCount:0,graph:await pack(graphOnly(tree)),treeVersion:meta.updated_at};
      const searched=names.filter(n=>eng.readGov(n)!==undefined&&eng.readCache(n)!==undefined).map(eng.norm);
      const record={tree_id:treeId,user_id:user.id,job_id:crypto.randomUUID(),status:'queued',scope,fingerprint:fingerprintValue,input,candidates:Object.fromEntries(eng.cache),results:{entries:entriesFor(state,eng),remainingKeys:pendingKeys(state,input,searched,eng)},searched,reset_search:false,lease:null,lease_until:null,note:null,updated_at:new Date().toISOString(),revision:(row?.revision||0)+1};
      const packedRecord=await storedRecord(record);
      if(row){const updated=await jobReq({revision:eq(row.revision),select:'revision'},'PATCH',packedRecord,'return=representation');return reply(publicJob(updated?.length?record:await latest()));}
      try{await request('/rest/v1/family_map_jobs','Bearer '+SERVICE,SERVICE,'POST',packedRecord,'return=minimal');return reply(publicJob(record));}
      catch(e){if(e.status===409)return reply(publicJob(await latest()));throw e;}
    }
    if(!matches)return reply({error:'The tree changed. Start the map search again.'},409);
    const input=row.input||{},searched=new Set(row.searched||[]),warnings=[];
    loadCache(eng,row);
    const names=input.names||[],pending=names.filter(n=>!searched.has(eng.norm(n)));
    // Independent queues: neither provider blocks new work at the other.
    // Preserve provider cooldowns across Edge Function invocations.
    const now=Date.now(),govReady=now>=(input.govRetryAt||0),wikiReady=now>=(input.wikiRetryAt||0);
    const govBatch=govReady?pending.filter(n=>eng.readGov(n)===undefined).slice(0,5):[];
    const wikiBatch=wikiReady?pending.filter(n=>eng.readCache(n)===undefined).slice(0,input.wikiBatchSize||6):[];
    const cachedProgress=pending.some(n=>eng.readGov(n)!==undefined&&eng.readCache(n)!==undefined);
    if(pending.length&&!govBatch.length&&!wikiBatch.length&&!cachedProgress){
      const retries=[...((pending.some(n=>eng.readGov(n)===undefined))?[input.govRetryAt||now]:[]),...((pending.some(n=>eng.readCache(n)===undefined))?[input.wikiRetryAt||now]:[])];
      return reply(publicJob({...row,status:'queued'},[],{waiting:true,retryAfterMs:Math.max(1000,Math.min(...retries)-now)}));
    }
    if(!pending.length&&!govReady&&(input.refineCount||0)<24)return reply(publicJob({...row,status:'queued'},[],{waiting:true,retryAfterMs:Math.max(1000,input.govRetryAt-now)}));
    const lease=crypto.randomUUID(),leaseUntil=new Date(Date.now()+90000).toISOString();
    const claim=await jobReq({revision:eq(row.revision),select:'revision'},'PATCH',{lease,lease_until:leaseUntil,revision:row.revision+1,status:'running',updated_at:new Date().toISOString()},'return=representation');
    if(!claim?.length)return reply(publicJob(await latest()));
    row={...row,revision:claim[0].revision,lease,lease_until:leaseUntil,status:'running'};
    releaseLease=()=>jobReq({revision:eq(row.revision),lease:eq(lease),job_id:eq(row.job_id)},'PATCH',{lease:null,lease_until:null,status:'queued',revision:row.revision+1},'return=minimal');
    const signal=new AbortController().signal;
    const previous=new Map((row.results?.entries||[]).map(e=>[String(e.personId)+':'+e.kind,e]));
    for(const e of state.items){
      const old=previous.get(e.key);
      if(!e.override&&!e.excluded&&old?.raw===e.raw&&old.date===e.date&&eng.valid(old.result?.candidate)){e.saved=old;e.result=old.result;e.ranked=old.ranked||[];}
    }
    if(govBatch.length||wikiBatch.length){
      const gov=async()=>{for(const n of govBatch)await eng.lookupGov(n,signal);};
      const wiki=async()=>{if(wikiBatch.length)await eng.gazetteer(wikiBatch,signal);};
      const settled=await Promise.allSettled([gov(),wiki()]);
      const cooldowns=eng.cooldowns();
      if(settled[0].status==='rejected'){warnings.push(settled[0].reason?.message||'GOV temporarily unavailable');input.govRetryAt=Math.max(cooldowns.gov,Date.now()+15000);}
      else if(govBatch.length)input.govRetryAt=cooldowns.gov;
      if(settled[1].status==='rejected'){warnings.push(settled[1].reason?.message||'Wikidata temporarily unavailable');input.wikiRetryAt=Math.max(cooldowns.wiki,Date.now()+15000);input.wikiBatchSize=Math.max(2,Math.floor((input.wikiBatchSize||6)/2));}
      else if(wikiBatch.length){input.wikiRetryAt=cooldowns.wiki;input.wikiBatchSize=Math.min(6,(input.wikiBatchSize||6)+1);}
    }
    for(const n of pending)if(eng.readGov(n)!==undefined&&eng.readCache(n)!==undefined)searched.add(eng.norm(n));
    eng.calculateInference(state,pending.length?2:5);
    let moreRefinement=false;
    if(!pending.length&&!warnings.length&&(input.refineCount||0)<24){
      const attempted=new Set(input.refined||[]),old=new Map(state.items.map(e=>[e.key,e.result])),hubs=eng.regionalHubs(old);
      const candidates=state.items.filter(e=>e.parsed&&!e.override&&(unsure(e)||e.parsed.qualifiers.length&&!e.ranked?.[0]?.matchCount)).sort((a,b)=>Number(!!b.parsed.qualifiers.length)-Number(!!a.parsed.qualifiers.length));
      let refinementBatch=0;
      for(const e of candidates){
        if(refinementBatch>=3||(input.refineCount||0)>=24)break;
        const near=eng.familyContext(state,e,old,hubs).sort((a,b)=>Number(!!a.global)-Number(!!b.global)||b.weight-a.weight);
        const area=e.parsed.qualifiers[0]||near.flatMap(a=>[a.c.admin,a.c.name,a.c.region]).flatMap(s=>String(s||'').split(',').map(x=>x.trim())).find(s=>s&&eng.norm(s)!==eng.norm(e.parsed.main));
        if(!area)continue;
        const q=e.parsed.names.at(-1),key='gov-region:'+eng.norm(q)+':'+eng.norm(area);
        if(attempted.has(key)||eng.cache.has(key))continue;
        moreRefinement=true;
        try{const rows=await eng.govRequest('searchRelatedByName',{superordinateName:area,subordinateName:q},signal);eng.cacheSet(key,eng.uniqueOptions(eng.govCandidates(rows,q,area)));attempted.add(key);input.refined=[...attempted];input.refineCount=(input.refineCount||0)+1;refinementBatch++;}
        catch(error){warnings.push(error.message||'Historical search unavailable');input.govRetryAt=Math.max(eng.cooldowns().gov,Date.now()+15000);break;}
      }
      if(refinementBatch)eng.calculateInference(state);
    }
    const entries=entriesFor(state,eng),remainingKeys=pendingKeys(state,input,[...searched],eng);
    const complete=!warnings.length&&searched.size===names.length&&!pending.length&&!moreRefinement;
    const record={status:complete?'completed':'queued',lease:null,lease_until:null,revision:row.revision+1,input,candidates:Object.fromEntries(eng.cache),searched:[...searched],results:{entries,remainingKeys},note:warnings.length?[...new Set(warnings)].join(' '):null,updated_at:new Date().toISOString()};
    const updated=await jobReq({revision:eq(row.revision),lease:eq(lease),job_id:eq(row.job_id),select:'revision'},'PATCH',await storedRecord(record),'return=representation');
    releaseLease=null;
    if(!updated?.length)return reply(publicJob(await latest()));
    // A start/status/final response remains a full snapshot for recovery.
    // Intermediate responses only include changed entries, not the entire map.
    const changes=complete?entries:entries.filter(e=>JSON.stringify(e)!==JSON.stringify(previous.get(String(e.personId)+':'+e.kind)));
    return reply(publicJob({...row,...record},changes));
  }catch(e){if(releaseLease)try{await releaseLease();}catch{}if(e.status===401||e.status===403)return reply({error:'Sign in or permission required'},401);console.error('Map job error',e.message);return reply({error:'Server map calculation unavailable. Saved data is retained; try again.'},500);}
});