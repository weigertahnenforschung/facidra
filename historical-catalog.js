// Public catalogue: only completed and uploaded reconstructions are registered.
const base='https://iehjmgwvdocbtawulduc.supabase.co';
const publishable="sb_publishable_krLS1BuT7zB0Wtnp3oi_ag_dEirx76E";
let catalogue;
export function getHistoricalPlaces(){
 if(!catalogue)catalogue=fetch(base+'/rest/v1/historical_places?select=slug,name,year,longitude,latitude,size_m,revision&order=name',{headers:{apikey:publishable},cache:'no-store',signal:AbortSignal.timeout?.(6000)}).then(r=>{if(!r.ok)throw Error('Historical catalogue unavailable');return r.json()}).catch(e=>{catalogue=null;throw e});
 return catalogue;
}
export function placeAsset(row,file){return base+'/storage/v1/object/public/historical-places/'+encodeURIComponent(row.slug)+'/'+encodeURIComponent(row.revision)+'/'+file}
export function findHistoricalPlace(rows,candidate){
 if(!candidate||!Number.isFinite(candidate.lat)||!Number.isFinite(candidate.lon))return null;
 const norm=s=>String(s||'').toLowerCase().replace(/ä/g,'ae').replace(/ö/g,'oe').replace(/ü/g,'ue').replace(/ß/g,'ss').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/g,'');
 const name=norm(candidate.name?.split(',')[0]);
 return rows.map(p=>({p,d:111320*Math.hypot(candidate.lat-p.latitude,(candidate.lon-p.longitude)*Math.cos(p.latitude*Math.PI/180))})).filter(({p,d})=>d<2500&&(name===norm(p.name)||name.startsWith(norm(p.name)+"oberpfalz")||name.startsWith(norm(p.name)+"bayern"))).sort((a,b)=>a.d-b.d)[0]?.p||null;
}

