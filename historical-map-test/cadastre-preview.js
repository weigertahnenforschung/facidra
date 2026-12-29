export function cadastrePreview(host,details,size,{onHouse,onParcel}={}){
 host.replaceChildren();host.style.cssText='display:flex;flex-direction:column;gap:10px;width:100%;padding:12px';
 const bar=document.createElement('div');bar.style.cssText='display:flex;gap:12px;flex-wrap:wrap;align-items:center';
 const toggles={};for(const [id,label,checked] of [['map','Originalkarte',true],['parcels','Flurstücke',true],['ownership','Anwesen',true],['houses','Gebäude',true],['raw','Unzugeordnete Lesungen',true],['grid','Gemini-Kachelraster',false]]){
  const wrap=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=checked;toggles[id]=input;wrap.append(input,' '+label);bar.append(wrap);input.onchange=draw;
 }
 const status=document.createElement('div');status.style.cssText='font-size:13px;color:#4b5952';
 const recognized=new Set(details.parcels.flatMap(p=>[p.number,p.house_number].filter(Boolean).map(n=>String(p.region_id)+'|'+String(n))));const unassigned=r=>r.building_index==null&&!recognized.has(String(r.region_id)+'|'+String(r.number));
 const known=details.buildings.filter(b=>b.number).length;status.textContent=(details.parcel_geometry_source==='gemini-line-grid'?'Lokale Flächen aus Gemini-Grenzbild (geschätzte Ausrichtung) · ':details.parcel_geometry_source==='original-ink'?'Grenzen aus Original-Kartenlinien · '+(details.parcel_proposal_count??0)+' KI-Vorschläge geprüft · '+(details.parcel_independent_count??0)+' zusätzliche lokale Flurstücke · ':'Geschätzte Gemini-Grenzen · ')+known+' / '+details.buildings.length+' Häuser mit Nummer · '+details.parcels.length+' Flurstücke · '+(details.readings||[]).filter(unassigned).length+' unzugeordnete Gemini-Lesungen · '+details.parcels.filter(p=>p.boundary_uncertain).length+' unsichere Grenzen. Blau: Flurstücke · Orange: zusammengehöriges Anwesen (hell = erschlossen) · Grün: Hausnummern · Rot: ohne Nummer.';
 const scroll=document.createElement('div');scroll.style.cssText='overflow:auto;max-height:75vh;background:#f4f3ef;border:1px solid #ddd;border-radius:6px;touch-action:pan-x pan-y';
 const canvas=document.createElement('canvas');canvas.width=2048;canvas.height=2048;canvas.style.cssText='display:block;width:100%;height:auto;max-width:none;cursor:crosshair;touch-action:pan-x pan-y';scroll.append(canvas);
 const slider=document.createElement('input');slider.type='range';slider.min=100;slider.max=340;slider.step=20;slider.value=100;slider.setAttribute('aria-label','Karte vergrößern');slider.oninput=()=>canvas.style.width=slider.value+'%';bar.append('Zoom ',slider);
 const info=document.createElement('div');info.style.cssText='font-size:13px;color:#3c4c43;min-height:20px';host.append(bar,status,scroll,info);
 const ctx=canvas.getContext('2d'),im=new Image();im.onload=draw;im.src='/reconstruction/registered.png';
 const n=canvas.width;const px=v=>(v/size+.5)*n;let selected=null;
 function text(value,x,y,color){ctx.font='bold 14px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.strokeStyle='#fff';ctx.lineWidth=3;ctx.strokeText(value,x,y);ctx.fillStyle=color;ctx.fillText(value,x,y)}
 function polygon(p){ctx.beginPath();for(const ring of [p.ring,...(p.holes||[])]){ring.forEach(([x,z],i)=>i?ctx.lineTo(px(x),px(z)):ctx.moveTo(px(x),px(z)));ctx.closePath()}}
 function draw(){
  ctx.fillStyle='#f8f6ed';ctx.fillRect(0,0,n,n);if(toggles.map.checked&&im.complete&&im.naturalWidth)ctx.drawImage(im,0,0,n,n);
  if(toggles.parcels.checked)details.parcels.forEach((p,i)=>{polygon(p);const active=selected?.kind==='parcel'&&selected.i===i;ctx.fillStyle=active?'#ffcd4270':toggles.ownership.checked&&p.house_number?(p.ownership_inferred?'#f7b34240':'#ed8d1555'):'#2786cd20';ctx.fill('evenodd');ctx.strokeStyle=active?'#ce8300':'#1668b1';ctx.lineWidth=active?5:2.4;ctx.setLineDash(p.boundary_uncertain?[10,6]:[]);ctx.stroke();ctx.setLineDash([]);const c=p.label_point||p.ring.reduce((a,[x,z])=>[a[0]+x,a[1]+z],[0,0]).map(v=>v/p.ring.length);if(p.number)text(p.number,px(c[0]),px(c[1]),'#114b87');if(toggles.ownership.checked&&p.house_number&&String(p.house_number)!==String(p.number||''))text('H '+p.house_number,px(c[0]),px(c[1])+(p.number?15:0),'#a85b12')});
  if(toggles.houses.checked)details.buildings.forEach((b,i)=>{if(!b.point)return;const x=px(b.point[0]),y=px(b.point[1]);ctx.beginPath();ctx.arc(x,y,b.number?6:3,0,Math.PI*2);ctx.fillStyle=b.number?'#087646':'#c03338';ctx.fill();if(b.number)text(b.number,x,y-11,'#075c38')});
  if(toggles.raw.checked)for(const r of details.readings||[]){if(!unassigned(r))continue;const x=px(r.point[0]),y=px(r.point[1]);ctx.strokeStyle='#a436bc';ctx.lineWidth=3;ctx.beginPath();ctx.arc(x,y,7,0,Math.PI*2);ctx.stroke();text(r.number,x,y-12,'#8a218e')}
  if(toggles.grid.checked){const grid=details.parcel_grid||details.house_grid;if(grid){ctx.strokeStyle='#d27a00';ctx.lineWidth=3;ctx.setLineDash([12,8]);for(let k=1;k<grid;k++){const v=k*n/grid;ctx.beginPath();ctx.moveTo(v,0);ctx.lineTo(v,n);ctx.moveTo(0,v);ctx.lineTo(n,v);ctx.stroke()}ctx.setLineDash([])}}
 }
 canvas.onclick=e=>{const r=canvas.getBoundingClientRect(),x=((e.clientX-r.left)/r.width-.5)*size,z=((e.clientY-r.top)/r.height-.5)*size;let closest=-1,dist=Infinity;
  if(toggles.houses.checked)details.buildings.forEach((b,i)=>{if(!b.point)return;const d=Math.hypot(x-b.point[0],z-b.point[1]);if(d<dist){dist=d;closest=i}});
  if(closest>=0&&dist<size/r.width*12){const i=closest,b=details.buildings[i];info.replaceChildren(document.createTextNode((b.number?'Haus '+b.number:'Haus ohne gelesene Nummer')+' · '+(b.area_m2??'–')+' m² '));const btn=document.createElement('button');btn.textContent='In 3D anzeigen';btn.onclick=()=>onHouse?.(i);info.append(btn);return}
  if(toggles.parcels.checked){const hits=[];details.parcels.forEach((p,i)=>{polygon(p);if(ctx.isPointInPath(px(x),px(z),'evenodd'))hits.push([i,p])});hits.sort((a,b)=>a[1].area_m2-b[1].area_m2);if(hits.length){const [i,p]=hits[0];selected={kind:'parcel',i};info.replaceChildren(document.createTextNode('Flurstück '+(p.number==='G'?'G (Gemeinde)':p.number||'–')+(p.number_conflict?' (mehrere Lesungen)':'')+' · ca. '+p.area_m2+' m²'+(p.boundary_uncertain?' · Grenze unsicher ':' ')+(p.house_number?' · Anwesen '+p.house_number+(p.ownership_inferred?' (erschlossen)':'')+' · '+(p.evidence||''):'')));const btn=document.createElement('button');btn.textContent='In 3D anzeigen';btn.onclick=()=>onParcel?.(i);info.append(btn);draw();return}}
  selected=null;info.textContent='Keine erkannte Fläche an dieser Position.';draw();
 };
 draw();
}

