import * as THREE from 'three';
function material(color,map=null){return new THREE.MeshStandardMaterial({color,map,roughness:.93,side:THREE.DoubleSide})}
export function terrain(data,texture){
 const h=data.elevation,n=h.length,s=data.size;const geom=new THREE.PlaneGeometry(s,s,n-1,n-1);geom.rotateX(-Math.PI/2);
 const pos=geom.attributes.position;for(let i=0;i<pos.count;i++)pos.setY(i,h[Math.floor(i/n)][i%n]-data.minElevation);
 geom.computeVertexNormals();
 const mat=new THREE.MeshStandardMaterial({map:texture,roughness:1});
 const mesh=new THREE.Mesh(geom,mat);mesh.receiveShadow=true;mesh.castShadow=true;
 return mesh;
}
function faceGeometry(face,datum,size){
 const rings=face.rings.map(r=>r.map(v=>new THREE.Vector3(v[0],v[1]-datum,v[2])));let r=rings[0];if(!r||r.length<3)return null;
 let origin=r[0],axis=null,normal=null;
 for(let i=1;i<r.length;i++){let d=r[i].clone().sub(origin);if(d.length()>.001){axis=d.normalize();break}}
 if(!axis)return null;
 for(let i=2;i<r.length;i++){let c=axis.clone().cross(r[i].clone().sub(origin));if(c.length()>.0001){normal=c.normalize();break}}
 if(!normal)return null;let second=normal.clone().cross(axis).normalize();
 const flat=rings.map(r=>r.map(v=>{let d=v.clone().sub(origin);return new THREE.Vector2(d.dot(axis),d.dot(second))}));
 const tris=THREE.ShapeUtils.triangulateShape(flat[0],flat.slice(1));let vs=rings.flat(),pts=[],uv=[];
 for(let tri of tris)for(let k of tri){let v=vs[k];pts.push(v.x,v.y,v.z);uv.push(v.x/size+.5,.5-v.z/size)}
 if(!pts.length)return null;let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pts,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.computeVertexNormals();return g;
}
export function makeBuildings(data,items,texture){
 const group=new THREE.Group(),walls=Array.from({length:32},(_,i)=>{const hues=[.10,.115,.085,.12,.08,.105,.095,.13];return material(new THREE.Color().setHSL(hues[i%8],.10+(i%4)*.045,.56+Math.floor(i/8)*.075,THREE.SRGBColorSpace))}),roof=material(0xffffff,texture),estimated=[0x865241,0x70483b,0x97644c,0x674c44].map(c=>material(c));
 const frameMat=material(0x9a8d7a),glassMat=material(0x474a44),buckets=new Map();let buildingIndex=0;group.userData.items=items;
 function append(g,mat){let b=buckets.get(mat);if(!b){b={p:[],uv:[],n:[],ranges:[]};buckets.set(mat,b)}const start=b.p.length/9;for(const v of g.attributes.position.array)b.p.push(v);const last=b.ranges.at(-1);if(last?.index===buildingIndex)last.end=b.p.length/9;else b.ranges.push({start,end:b.p.length/9,index:buildingIndex});for(const v of g.attributes.uv.array)b.uv.push(v);for(const v of g.attributes.normal.array)b.n.push(v);g.dispose()}
 function inside(poly,x,y){let c=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])c=!c}return c}
 function windows(f,center){
  if(f.kind!=='wall'||!f.rings?.[0]||f.rings[0].length<4)return;
  // Do not embellish the castle ruin with guessed residential windows.
  if(data.castle&&Math.hypot(center[0]-data.castle[0],center[1]-data.castle[1])<95)return;
  const r=f.rings[0],yMin=Math.min(...r.map(x=>x[1])),yMax=Math.max(...r.map(x=>x[1]));
  if(yMax-yMin<2.6||yMax-yMin>17)return;
  let a=r[0],b=r[1],width=0;
  for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){let d=Math.hypot(r[j][0]-r[i][0],r[j][2]-r[i][2]);if(d>width){width=d;a=r[i];b=r[j]}}
  if(width<2.7||width>34)return;
  let ux=(b[0]-a[0])/width,uz=(b[2]-a[2])/width,nx=-uz,nz=ux;
  // A true vertical wall projects to a narrow strip in plan, not a roof.
  if(r.some(v=>Math.abs((v[0]-a[0])*nx+(v[2]-a[2])*nz)>.35))return;
  if((a[0]+b[0])*.5*nx+(a[2]+b[2])*.5*nz-center[0]*nx-center[1]*nz<0){nx=-nx;nz=-nz}
  const poly=r.map(v=>[(v[0]-a[0])*ux+(v[2]-a[2])*uz,v[1]-yMin]);
  function quad(u,v,w,h,off,mat){const rr=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j])=>[a[0]+ux*(u+i*w/2)+nx*off,yMin+v+j*h/2,a[2]+uz*(u+i*w/2)+nz*off]);const g=faceGeometry({rings:[rr]},data.minElevation,data.size);if(g)append(g,mat)}
  const cols=Math.floor((width-1.0)/2.3);if(cols<1)return;
  const floors=Math.min(5,Math.floor((yMax-yMin-.5)/2.5));
  for(let j=0;j<floors;j++)for(let i=0;i<cols;i++){
   let u=(i+1)*width/(cols+1),v=1.5+j*2.6;
   if(![[-.46,-.65],[.46,-.65],[.46,.65],[-.46,.65]].every(([dx,dy])=>inside(poly,u+dx,v+dy)))continue;
   quad(u,v,.91,1.26,.045,frameMat);quad(u,v,.69,1.04,.057,glassMat);
  }
 }
 // Use the very same triangulated heightfield as the ground mesh, not a
 // single average ground height. Foundations continue existing walls downwards.
 function heightAt(x,z){
  const n=data.elevation.length,s=data.size,u=THREE.MathUtils.clamp((x/s+.5)*(n-1),0,n-1),v=THREE.MathUtils.clamp((z/s+.5)*(n-1),0,n-1);
  const i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),fx=u-i,fz=v-j,h=data.elevation;
  return fx+fz<=1?h[j][i]+fx*(h[j][i+1]-h[j][i])+fz*(h[j+1][i]-h[j][i]):h[j+1][i+1]+(1-fx)*(h[j+1][i]-h[j+1][i+1])+(1-fz)*(h[j][i+1]-h[j+1][i+1]);
 }
 function foundation(f,mat){
  if(f.kind!=='wall')return;
  const r=f.rings?.[0];if(!r||r.length<3)return;
  let a=r[0],b=r[1],width=0;
  for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){let d=Math.hypot(r[j][0]-r[i][0],r[j][2]-r[i][2]);if(d>width){width=d;a=r[i];b=r[j]}}
  if(width<.1)return;
  const ux=(b[0]-a[0])/width,uz=(b[2]-a[2])/width;
  if(r.some(v=>Math.abs((v[0]-a[0])*uz-(v[2]-a[2])*ux)>.15)||Math.max(...r.map(v=>v[1]))-Math.min(...r.map(v=>v[1]))<.15)return;
  const line=r.map(v=>[(v[0]-a[0])*ux+(v[2]-a[2])*uz,v[1]]);
  function lower(u){let lo=Infinity;for(let i=0;i<line.length;i++){const [x,y]=line[i],[xx,yy]=line[(i+1)%line.length];if(u<Math.min(x,xx)-1e-6||u>Math.max(x,xx)+1e-6)continue;if(Math.abs(xx-x)<1e-6)lo=Math.min(lo,y,yy);else lo=Math.min(lo,y+(yy-y)*(u-x)/(xx-x));}return lo}
  const us=[...new Set(line.map(v=>v[0]).concat(Array.from({length:Math.ceil(width/1.2)+1},(_,i)=>width*i/Math.ceil(width/1.2))))].sort((a,b)=>a-b);
  function point(u){const x=a[0]+u*ux,z=a[2]+u*uz,top=lower(u);return {x,z,top,bottom:Math.min(top,heightAt(x,z)-.35)}}
  for(let i=1;i<us.length;i++){const p=point(us[i-1]),q=point(us[i]);if(!Number.isFinite(p.top+q.top)||q.x===p.x&&q.z===p.z||p.top-p.bottom<.01&&q.top-q.bottom<.01)continue;
   const ring=[[p.x,p.top,p.z],[q.x,q.top,q.z]];if(q.top-q.bottom>.01)ring.push([q.x,q.bottom,q.z]);if(p.top-p.bottom>.01)ring.push([p.x,p.bottom,p.z]);
   const g=faceGeometry({rings:[ring]},data.minElevation,data.size);if(g)append(g,mat);
  }
 }
 function wallIndex(b,center){let hash=2166136261;for(const c of String(b.id)+'@'+center.map(v=>v.toFixed(2)).join(',')){hash=Math.imul(hash^c.charCodeAt(0),16777619)}return (hash>>>0)%walls.length}
 items.forEach((b,i)=>{buildingIndex=i;const all=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);let center=all.length?[all.reduce((a,v)=>a+v[0],0)/all.length,all.reduce((a,v)=>a+v[2],0)/all.length]:[0,0];const wall=walls[wallIndex(b,center)];for(const f of b.faces||[]){const g=faceGeometry(f,data.minElevation,data.size);if(!g)continue;append(g,f.kind==='roof'?roof:f.kind==='estimated-roof'?estimated[i%4]:wall);foundation(f,wall);windows(f,center)}});

 for(const [mat,b] of buckets){let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(b.p,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(b.uv,2));g.setAttribute('normal',new THREE.Float32BufferAttribute(b.n,3));const mesh=new THREE.Mesh(g,mat);mesh.castShadow=true;mesh.receiveShadow=true;mesh.userData.pickRanges=b.ranges;group.add(mesh)}
 return group;
}


// Selection keeps batched building meshes and their shadow performance intact.
export function installBuildingPicker({renderer,camera,scene,data,getGroup,ground,container,details=null,onChange=()=>{},isHistorical=()=>true}){
 const overlay=new THREE.Group(), cadastral=new THREE.Group();scene.add(overlay,cadastral);
 const ray=new THREE.Raycaster(),mouse=new THREE.Vector2(),canvas=renderer.domElement;
 const panel=document.createElement('section');panel.hidden=true;
 Object.assign(panel.style,{position:'absolute',right:'12px',top:'12px',zIndex:'5',background:'#fffffff5',color:'#26332b',padding:'13px 15px',border:'1px solid #d5dad3',borderRadius:'9px',boxShadow:'0 4px 20px #0002',width:'min(300px, calc(100% - 24px))',maxHeight:'65%',overflow:'auto',font:'13px/1.5 system-ui',textAlign:'left'});
 if(getComputedStyle(container).position==='static')container.style.position='relative';container.append(panel);
 let selected=null,down=null,pointers=new Set(),moved=false,showCadastre=false,showParcels=false;
 const toolbar=document.createElement('div');toolbar.hidden=true;
 Object.assign(toolbar.style,{position:'absolute',top:'12px',left:'12px',zIndex:'4',maxWidth:'min(300px, calc(100% - 24px))',background:'#fffffff2',border:'1px solid #d5dad3',borderRadius:'8px',padding:'8px',font:'12px/1.4 system-ui',color:'#26332b'});
 const count=document.createElement('div'), toggle=document.createElement('button'), housesList=document.createElement('select'), plotsList=document.createElement('select');
 toggle.type='button';toggle.textContent='Flurstücke einblenden';toggle.style.cssText='padding:5px 8px;display:block;margin:5px 0;width:100%;cursor:pointer';
 for(const el of [housesList,plotsList])el.style.cssText='display:block;width:100%;max-width:250px;padding:5px;margin-top:4px;background:white;border:1px solid #ccc;border-radius:4px';
 const numbers=document.createElement('button');numbers.type='button';numbers.textContent='Hausnummern';numbers.setAttribute('aria-pressed','false');
 numbers.onclick=()=>{showCadastre=!showCadastre;numbers.setAttribute('aria-pressed',String(showCadastre));numbers.style.background=showCadastre?'#d1e8d5':'white';refreshCadastre()};
 toolbar.style.cssText='position:absolute;top:10px;right:10px;z-index:5;display:flex;gap:6px;flex-wrap:wrap;max-width:90%';
 toggle.style.cssText='padding:8px;cursor:pointer';toggle.textContent='Flurstücke';
 toolbar.append(numbers,toggle);container.append(toolbar);
 toggle.onclick=()=>{showParcels=!showParcels;toggle.textContent='Flurstücke';toggle.setAttribute('aria-pressed',String(showParcels));toggle.style.background=showParcels?'#d1e8d5':'white';if(!showParcels&&selected?.kind==='parcel')clear();if(selected?.kind==='house')selectHouse(selected.i);refreshCadastre();onChange()};
 housesList.onchange=()=>{if(housesList.value!=='')selectHouse(Number(housesList.value))};
 plotsList.onchange=()=>{if(plotsList.value!=='')selectParcel(Number(plotsList.value))};
 function updateMode(){toolbar.hidden=!details?.annotated||!isHistorical();cadastral.visible=!!details?.annotated&&(showCadastre||showParcels)&&isHistorical();onChange()}
 const format=n=>Number.isFinite(n)?'ca. '+Math.round(n).toLocaleString('de-DE')+' m²':'nicht verfügbar';
 function clear(){selected=null;housesList.value='';plotsList.value='';for(const o of [...overlay.children]){overlay.remove(o);o.geometry.dispose();o.material.dispose()}panel.hidden=true;onChange()}
 function row(label,value){const r=document.createElement('div');r.style.marginTop='5px';const b=document.createElement('b');b.textContent=label+': ';r.append(b,document.createTextNode(value));panel.append(r)}
 function title(value){panel.replaceChildren();const h=document.createElement('strong');h.style.fontSize='16px';h.textContent=value;const btn=document.createElement('button');btn.textContent='×';btn.setAttribute('aria-label','Auswahl schließen');Object.assign(btn.style,{float:'right',padding:'0 7px',fontSize:'20px',cursor:'pointer',lineHeight:'1.2'});btn.onclick=clear;panel.append(btn,h);panel.hidden=false}
 function line(points,color,loop=false){
  const coords=[];for(let i=1;i<points.length;i++)coords.push(...points[i-1],...points[i]);if(loop&&points.length>2)coords.push(...points.at(-1),...points[0]);if(!coords.length)return;
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(coords,3));const l=new THREE.LineSegments(g,new THREE.LineBasicMaterial({color,depthTest:false,transparent:true,opacity:.95}));l.renderOrder=10;overlay.add(l);
 }
 function height(x,z){
  const h=data.elevation,n=h.length,s=data.size,u=THREE.MathUtils.clamp((x/s+.5)*(n-1),0,n-1),v=THREE.MathUtils.clamp((z/s+.5)*(n-1),0,n-1),i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),fx=u-i,fz=v-j;
  return (fx+fz<=1?h[j][i]+fx*(h[j][i+1]-h[j][i])+fz*(h[j+1][i]-h[j][i]):h[j+1][i+1]+(1-fx)*(h[j+1][i]-h[j+1][i+1])+(1-fz)*(h[j][i+1]-h[j+1][i+1]))-data.minElevation;
 }
 function plotPoints(p){
  const points=[];for(let i=0;i<p.ring.length;i++){const a=p.ring[i],b=p.ring[(i+1)%p.ring.length],n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/2));for(let k=0;k<n;k++){let x=a[0]+(b[0]-a[0])*k/n,z=a[1]+(b[1]-a[1])*k/n;points.push([x,height(x,z)+.35,z])}}
  return points;
 }
 function plotOutline(p,color){if(!showParcels)return;for(const ring of [p.ring,...(p.holes||[])])line(plotPoints({ring}),color,true)}
 function refreshCadastre(){
  for(const o of [...cadastral.children]){cadastral.remove(o);o.geometry?.dispose();o.material?.map?.dispose();o.material?.dispose()}
  housesList.replaceChildren(new Option('Hausnummer auswählen …',''));plotsList.replaceChildren(new Option('Flurstück auswählen …',''));
  const known=[];for(const [i,d] of (details?.buildings||[]).entries())if(d.number!=null&&String(d.number).trim())known.push([i,d]);
  known.sort((a,b)=>String(a[1].number).localeCompare(String(b[1].number),'de',{numeric:true}));
  const coords=[];
  for(const [i,p] of (details?.parcels||[]).entries()){
   plotsList.add(new Option('Flurstück '+(p.number||'–')+' · '+format(p.area_m2),String(i)));
   for(const ring of [p.ring,...(p.holes||[])]){const points=plotPoints({ring});for(let j=0;j<points.length;j++)coords.push(...points[j],...points[(j+1)%points.length]);}
  }
  if(showParcels&&coords.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(coords,3));const l=new THREE.LineSegments(g,new THREE.LineBasicMaterial({color:0x84e8ff,depthTest:true,depthWrite:false,transparent:true,opacity:.85}));l.renderOrder=8;cadastral.add(l)}
  for(const [i,d] of known){
   housesList.add(new Option('Haus '+d.number,String(i)));
   if(!showCadastre)continue;
   const b=data.historical[i];if(!b)continue;const pts=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);if(!pts.length)continue;
   const box=new THREE.Box3().setFromPoints(pts.map(v=>new THREE.Vector3(v[0],v[1]-data.minElevation,v[2]))),center=box.getCenter(new THREE.Vector3());
   const label=document.createElement('canvas');label.width=160;label.height=72;const ctx=label.getContext('2d');ctx.fillStyle='#193e54';ctx.fillRect(2,2,156,68);ctx.strokeStyle='#a5edff';ctx.lineWidth=3;ctx.strokeRect(2,2,156,68);ctx.fillStyle='white';ctx.font='bold 45px sans-serif';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(d.number),80,37,145);
   const tex=new THREE.CanvasTexture(label);tex.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,depthTest:false,depthWrite:false,transparent:true}));sprite.position.set(center.x,box.max.y+4,center.z);sprite.scale.set(15,6.75,1);sprite.renderOrder=9;sprite.userData.houseIndex=i;cadastral.add(sprite);
  }
  housesList.disabled=!known.length;plotsList.hidden=!showParcels;plotsList.disabled=!(details?.parcels?.length);
  count.textContent=known.length+' Hausnummern · '+(details?.parcels?.length||0)+' Flurstücke';
  updateMode();
 }
 function area(b){let a=0;for(const f of b.faces||[]){if(!['roof','estimated-roof'].includes(f.kind))continue;const r=f.rings?.[0]||[];let sum=0;for(let i=0;i<r.length;i++){let p=r[i],q=r[(i+1)%r.length];sum+=p[0]*q[2]-q[0]*p[2]}a+=Math.abs(sum)/2}return a||null}
 function normNumber(v){return String(v??"").trim().toLowerCase().replace(/\s+/g,"")}
 function selectHouse(i){
  clear();const b=getGroup()?.userData.items[i];if(!b)return;selected={kind:'house',i};
  const d=isHistorical()?details?.buildings?.[i]:null;if(d?.number!=null)housesList.value=String(i);
  for(const f of b.faces||[]){const g=faceGeometry(f,data.minElevation,data.size);if(!g)continue;
   const edges=new THREE.EdgesGeometry(g,20);g.dispose();const l=new THREE.LineSegments(edges,new THREE.LineBasicMaterial({color:0xffe254,depthTest:false}));l.renderOrder=11;overlay.add(l)}
  title(d?.number?'Haus '+d.number:isHistorical()?'Historisches Gebäude':'Heutiges Gebäude');
  row('Grundfläche',format(d?.area_m2??area(b)));
  if(isHistorical()){
   row('Heutiger Bestand',d?.modern_match===true?'Ähnlicher Grundriss am selben Ort gefunden':d?.modern_match===false?'Kein passender heutiger Grundriss erkannt':'Nicht sicher zugeordnet');
   if(!d?.number)row('Hausnummer',details?.annotated?'Nicht eindeutig gelesen':'Noch nicht ausgewertet');
   if(d?.number){
    const related=(details?.parcels||[]).filter(p=>normNumber(p.house_number)===normNumber(d.number)&&p.evidence);
    const same=(details?.parcels||[]).filter(p=>normNumber(p.number)===normNumber(d.number)&&!related.includes(p));
    const total=[...related,...same].filter(p=>p.label_kind!=='house'&&!p.ownership_excluded&&!['building','road','water'].includes(p.land_use));
    const gardens=total.filter(p=>['vegetation','field','forest'].includes(p.land_use)&&p.adjacent_buildings?.includes(i));
    const fields=total.filter(p=>p.land_use==='field'&&!gardens.includes(p));
    const other=total.filter(p=>!gardens.includes(p)&&!fields.includes(p));
    const sum=ps=>ps.reduce((a,p)=>a+(Number(p.area_m2)||0),0);
    for(const [ps,color] of [[gardens,0x66ee77],[fields,0xffcf55],[other,0xffd24b]])for(const p of ps)for(const ring of [p.ring,...(p.holes||[])])line(plotPoints({ring}),color,true);
    if(gardens.length)row('Gartenfläche',format(sum(gardens)));
    if(fields.length)row('Ackerland',format(sum(fields)));
    if(other.length)row('Weitere Flächen',format(sum(other)));
    if(total.length){row('Zugeordnete Flurstücke',total.length+' · '+format(sum(total)));row('Gesamtfläche inkl. Haus',format(sum(total)+(d.area_m2??area(b)??0)))}
    else row('Flurstücke','Keine Zuordnung erkannt');

   }
   const note=document.createElement('small');note.style.cssText='display:block;margin-top:8px;color:#66736a';note.textContent='KI-Lesung und Flächen sind Näherungen. Ähnliche Grundrisse beweisen keinen erhaltenen Baukörper; gleiche Nummern oder gelesene Verweise beweisen kein Eigentum.';panel.append(note);
  }
  onChange();
 }
 function selectParcel(i){clear();const p=details?.parcels?.[i];if(!p)return;selected={kind:'parcel',i};plotsList.value=String(i);plotOutline(p,0xffd24b);title('Flurstück '+(p.number||'ohne lesbare Nummer'));row('Grundfläche',format(p.area_m2)+(p.clipped?' (nur Ausschnitt)':''));if(p.boundary_uncertain)row('Grenze','Unsicher / teilweise rekonstruiert');const matches=(details?.buildings||[]).map((b,j)=>[b,j]).filter(([b])=>b.number&&normNumber(b.number)===normNumber(p.number));row('Hausbezug',matches.length?'Haus '+p.number+' (Nummernübereinstimmung)':p.house_number?'Gelesener Verweis auf Haus '+p.house_number:'Nicht belegt');if(matches.length===1){const btn=document.createElement('button');btn.textContent='Zu Haus '+matches[0][0].number;btn.onclick=()=>selectHouse(matches[0][1]);btn.style.marginTop='8px';panel.append(btn)}if(p.evidence)row('Gelesener Hinweis',p.evidence);onChange()}
 function contains(r,x,z){let c=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])c=!c}return c}
 canvas.addEventListener('pointerdown',e=>{pointers.add(e.pointerId);if(pointers.size===1&&e.button===0){down=[e.clientX,e.clientY,e.pointerId];moved=false}else moved=true});
 canvas.addEventListener('pointermove',e=>{if(down&&Math.hypot(e.clientX-down[0],e.clientY-down[1])>7)moved=true});
 canvas.addEventListener('pointercancel',e=>{pointers.delete(e.pointerId);down=null});
 canvas.addEventListener('pointerup',e=>{
  pointers.delete(e.pointerId);if(!down||moved||down[2]!==e.pointerId||e.button!==0){down=null;return}down=null;
  const box=canvas.getBoundingClientRect();mouse.set((e.clientX-box.left)/box.width*2-1,-(e.clientY-box.top)/box.height*2+1);ray.setFromCamera(mouse,camera);
  if(cadastral.visible&&isHistorical()){const label=ray.intersectObjects(cadastral.children.filter(o=>o.isSprite),false)[0];if(label){selectHouse(label.object.userData.houseIndex);return}}
  const group=getGroup(),hit=group&&ray.intersectObjects(group.children,false)[0],land=ground&&ray.intersectObject(ground,false)[0];
  if(hit&&(!land||hit.distance<=land.distance+.05)){const ranges=hit.object.userData.pickRanges||[];let lo=0,hi=ranges.length-1;while(lo<=hi){const m=(lo+hi)>>1,r=ranges[m];if(hit.faceIndex<r.start)hi=m-1;else if(hit.faceIndex>=r.end)lo=m+1;else{selectHouse(r.index);return}}}
  if(showParcels&&land&&isHistorical()){const {x,z}=land.point;let best=-1,min=Infinity;(details?.parcels||[]).forEach((p,i)=>{if(p.area_m2<min&&contains(p.ring,x,z)&&!(p.holes||[]).some(h=>contains(h,x,z))&&!(p.holes||[]).some(r=>contains(r,x,z))){best=i;min=p.area_m2}});if(best>=0){selectParcel(best);return}}
  clear();
 });
 return {clear,selectHouse,selectParcel,updateMode,setDetails(value){details=value;refreshCadastre();if(selected?.kind==='house')selectHouse(selected.i);else if(selected?.kind==='parcel')selectParcel(selected.i)}};

}
// Published revisions without details.json can still show the old footprint/match attributes.
export function legacyBuildingDetails(data,vectors){
 const index=new Map();for(const f of vectors.features||[]){const p=f.properties;if(p?.class!=='building'||!p.id)continue;const key=String(p.matched?p.modern_id:p.id);const old=index.get(key);index.set(key,{area_m2:(old?.area_m2||0)+(p.area_m2||0),modern_match:!!p.matched})}
 return {buildings:data.historical.map(b=>index.get(String(b.id))||{}),parcels:[]};
}

