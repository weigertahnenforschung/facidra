import * as THREE from 'three';

// Contemporary OSM geometry, rendered independently of the historical world.
const cache=new Map(), RAD=Math.PI/180;
function projection(data,row){
 let c=data.corners;
 if(!Array.isArray(c)||c.length!==4){const x=data.size/(2*111320*Math.cos(row.latitude*RAD)),y=data.size/(2*111320);c=[[row.longitude-x,row.latitude+y],[row.longitude+x,row.latitude+y],[row.longitude+x,row.latitude-y],[row.longitude-x,row.latitude-y]]}
 const [nw,ne,se,sw]=c,ax=ne[0]-nw[0],ay=ne[1]-nw[1],bx=sw[0]-nw[0],by=sw[1]-nw[1],cx=se[0]-ne[0]-sw[0]+nw[0],cy=se[1]-ne[1]-sw[1]+nw[1],det=ax*by-ay*bx;
 if(!Number.isFinite(det)||Math.abs(det)<1e-14)throw Error('Keine gültige Georeferenzierung');
 return {bbox:[Math.min(...c.map(p=>p[1])),Math.min(...c.map(p=>p[0])),Math.max(...c.map(p=>p[1])),Math.max(...c.map(p=>p[0]))].join(','),local(lon,lat){
  const dx=lon-nw[0],dy=lat-nw[1];let u=(dx*by-dy*bx)/det,v=(ax*dy-ay*dx)/det;
  for(let i=0;i<3;i++){const ex=ax*u+bx*v+cx*u*v-dx,ey=ay*u+by*v+cy*u*v-dy,a=ax+cx*v,b=bx+cx*u,d=ay+cy*v,e=by+cy*u,k=a*e-b*d;if(Math.abs(k)<1e-14)break;u-=(ex*e-ey*b)/k;v-=(a*ey-d*ex)/k}
  return [(u-.5)*data.size,(v-.5)*data.size];
 }};
}
async function osm(bbox){
 if(cache.has(bbox))return cache.get(bbox);
 const query='[out:json][timeout:35];(way["building"]('+bbox+');relation["building"]["type"="multipolygon"]('+bbox+');way["highway"]('+bbox+');way["railway"]('+bbox+');way["waterway"]('+bbox+');way["place"="square"]('+bbox+');way["leisure"="park"]('+bbox+');nwr["name"]["shop"]('+bbox+');nwr["name"]["amenity"~"^(restaurant|cafe|pub|school|townhall|place_of_worship|hospital|pharmacy|library|marketplace)$"]('+bbox+');nwr["name"]["tourism"~"^(attraction|museum|hotel|viewpoint)$"]('+bbox+');node["name"]["place"="square"]('+bbox+'););out geom;';
 const task=(async()=>{const r=await fetch('https://overpass-api.de/api/interpreter',{method:'POST',body:new URLSearchParams({data:query}),signal:AbortSignal.timeout?.(55000)});if(!r.ok)throw Error('OSM momentan nicht erreichbar ('+r.status+')');const d=await r.json();if(!Array.isArray(d.elements)||d.remark)throw Error('OSM-Abfrage unvollständig');return d.elements})();
 cache.set(bbox,task);try{return await task}catch(e){cache.delete(bbox);throw e}
}
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
const num=v=>{const n=parseFloat(v);return Number.isFinite(n)?n:0};
const mean=r=>r.reduce((a,p)=>[a[0]+p[0]/r.length,a[1]+p[1]/r.length],[0,0]);
const same=(a,b)=>a&&b&&Math.hypot(a[0]-b[0],a[1]-b[1])<.025;
function clean(r){const out=[];for(const p of r)if(p.every(Number.isFinite)&&!same(p,out.at(-1)))out.push(p);if(same(out[0],out.at(-1)))out.pop();return out}
function inside(r,x,z){let hit=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])hit=!hit}return hit}
function polygonIndex(rings){
 const cells=new Map(),step=40;
 for(const r of rings){if(!r||r.length<3)continue;let x0=Infinity,z0=Infinity,x1=-Infinity,z1=-Infinity;for(const [x,z] of r){x0=Math.min(x0,x);z0=Math.min(z0,z);x1=Math.max(x1,x);z1=Math.max(z1,z)}if(!Number.isFinite(x0+z0+x1+z1))continue;for(let x=Math.floor(x0/step);x<=Math.floor(x1/step);x++)for(let z=Math.floor(z0/step);z<=Math.floor(z1/step);z++){const k=x+':'+z;if(!cells.has(k))cells.set(k,[]);cells.get(k).push(r)}}
 return (x,z)=>(cells.get(Math.floor(x/step)+':'+Math.floor(z/step))||[]).some(r=>inside(r,x,z));
}
function clipPolygon(r,half){for(const [k,s] of [[0,1],[0,-1],[1,1],[1,-1]]){const next=[];for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],ai=s*a[k]<=half,bi=s*b[k]<=half;if(ai)next.push(a);if(ai!==bi){const t=(s*half-a[k])/(b[k]-a[k]);next.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t])}}r=next;if(!r.length)break}return clean(r)}
function clipLine(a,b,h){let u=0,v=1;for(let k=0;k<2;k++){const d=b[k]-a[k];if(Math.abs(d)<1e-8){if(Math.abs(a[k])>h)return null;continue}const p=(-h-a[k])/d,q=(h-a[k])/d;u=Math.max(u,Math.min(p,q));v=Math.min(v,Math.max(p,q));if(u>v)return null}return [[a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u],[a[0]+(b[0]-a[0])*v,a[1]+(b[1]-a[1])*v]]}
function batch(){return {p:[],c:[],tri(a,b,c,color){this.p.push(...a,...b,...c);for(let i=0;i<3;i++)this.c.push(color.r,color.g,color.b)},quad(a,b,c,d,color){this.tri(a,b,c,color);this.tri(a,c,d,color)}}}
function meshFor(b,uniforms,opacity,order){
 if(!b.p.length)return null;
 const geometry=new THREE.BufferGeometry();geometry.setAttribute('position',new THREE.Float32BufferAttribute(b.p,3));geometry.setAttribute('color',new THREE.Float32BufferAttribute(b.c,3));geometry.computeBoundingSphere();
 const material=new THREE.MeshBasicMaterial({vertexColors:true,transparent:true,opacity,depthWrite:false,side:THREE.DoubleSide,forceSinglePass:true,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1});
 material.onBeforeCompile=s=>{Object.assign(s.uniforms,uniforms);s.vertexShader='varying vec2 nowPosition;\n'+s.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nnowPosition=position.xz;');s.fragmentShader='uniform vec2 nowOrigin;uniform float nowRadius;varying vec2 nowPosition;\n'+s.fragmentShader.replace('#include <alphatest_fragment>','#include <alphatest_fragment>\ndiffuseColor.a *= 1.0-smoothstep(nowRadius-18.0,nowRadius,length(nowPosition-nowOrigin));if(diffuseColor.a<0.015)discard;')};
 material.customProgramCacheKey=()=> 'historical-current-state-v1';
 const mesh=new THREE.Mesh(geometry,material);mesh.renderOrder=order;return mesh;
}
function roadWidth(t){
 const raw=String(t.width||t['width:carriageway']||'').trim().replace(',','.'),m=raw.match(/^(\d+(?:\.\d+)?)\s*(m|metres?|meters?|ft|feet|')?$/i);
 if(m&&+m[1]>0)return clamp(+m[1]*(/^(ft|feet|')$/i.test(m[2]||'')?.3048:1),.6,40);
 const fallback={motorway:12,trunk:10,primary:8.5,secondary:7.5,tertiary:6.5,residential:5.5,unclassified:5,service:3.5,living_street:4.5,path:1.2,footway:1.6,cycleway:2.5,track:3,pedestrian:6,steps:1.5};
 const kind=t.highway.replace(/_link$/,''),oneway=['yes','1','-1'].includes(t.oneway),lanes=num(t.lanes)||num(t['lanes:forward'])+num(t['lanes:backward']);
 return clamp(lanes>0?lanes*(['motorway','trunk','primary'].includes(kind)?3.5:3.05)+.75:oneway&&kind!== 'motorway'&&['trunk','primary','secondary','tertiary','residential','unclassified'].includes(kind)?3.8:fallback[kind]||3.2,.8,40)
}
function joinRings(segments){const rings=[];while(segments.length){let r=segments.pop();while(r.length>1&&!same(r[0],r.at(-1))){const i=segments.findIndex(s=>same(r.at(-1),s[0])||same(r.at(-1),s.at(-1)));if(i<0)break;const s=segments.splice(i,1)[0];if(!same(r.at(-1),s[0]))s.reverse();r=r.concat(s.slice(1))}if(same(r[0],r.at(-1)))rings.push(clean(r))}return rings}

export function installCurrentState({row,data,scene,camera,container,toolbar,terrainY,origin,roads,onChange}){
 const button=document.createElement('button');button.dataset.current='';button.className='hg-icon current-toggle';button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21h18M5 21V10h5v11m0-16h9v16M13 8h3m-3 4h3m-3 4h3M3 7l4-4 4 4"/></svg>';const labelButton=label=>{button.title=label;button.setAttribute('aria-label',label)};labelButton('Gegenwart anzeigen');button.setAttribute('aria-pressed','false');toolbar.append(button);
 const layer=document.createElement('div');layer.hidden=true;layer.style.cssText='position:absolute;inset:0;pointer-events:none;overflow:hidden;z-index:1';container.append(layer);
 const legend=document.createElement('div');legend.className='current-state-legend';legend.hidden=true;legend.style.cssText='position:absolute;left:12px;top:56px;z-index:4;pointer-events:none;padding:7px 10px;background:#20313de8;color:#fff;border-radius:7px;font:11px system-ui;line-height:1.5';legend.innerHTML='<span style="color:#63d7ff">■</span> Heutige Gebäude / Straßen<br><span style="color:#b4c6cf">■</span> Historische Lage ähnlich<br><span style="color:#91dca8">■</span> Plätze / Grünanlagen';container.append(legend);
 const group=new THREE.Group();group.name='Gegenwart (OSM)';group.visible=false;scene.add(group);
 const root=origin.clone(),half=data.size/2,uniforms={nowOrigin:{value:new THREE.Vector2(root.x,root.z)},nowRadius:{value:-1}},maxRadius=Math.max(...[[-half,-half],[-half,half],[half,-half],[half,half]].map(p=>Math.hypot(p[0]-root.x,p[1]-root.z)))+30;
 let enabled=false,ready=false,loading=false,dead=false,start=0,labels=[],labelNodes=[],radius=-1,lastLabel=0;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 const historical=polygonIndex((data.historical||[]).map(b=>b.outline?.length>=3?b.outline:(b.faces||[]).filter(f=>f.kind==='roof'||f.kind==='estimated-roof').sort((a,b)=>(b.rings?.[0]?.length||0)-(a.rings?.[0]?.length||0))[0]?.rings?.[0]?.map(p=>[p[0],p[2]])));
 const oldRoad=polygonIndex((roads||[]).map(p=>p.ring));
 const col={newBuilding:new THREE.Color('#71d8ff'),oldBuilding:new THREE.Color('#adbfcd'),newRoad:new THREE.Color('#42c8ee'),oldRoad:new THREE.Color('#a5b8c2'),park:new THREE.Color('#76c998'),rail:new THREE.Color('#dbb98b'),water:new THREE.Color('#438cbd')};
 function build(elements,project){
  const buildings=batch(),surface=batch(),labelKeys=new Set(),relationWays=new Set();
  const geo=g=>(g||[]).filter(p=>Number.isFinite(p?.lat)&&Number.isFinite(p?.lon)).map(p=>project.local(p.lon,p.lat));
  function label(name,p,kind){if(!name||!p||Math.abs(p[0])>half||Math.abs(p[1])>half)return;const key=kind+'|'+name+'|'+Math.round(p[0]/45)+'|'+Math.round(p[1]/45);if(labelKeys.has(key))return;labelKeys.add(key);labels.push({name,kind,p:new THREE.Vector3(p[0],terrainY(...p)+.8,p[1]),r:Math.hypot(p[0]-root.x,p[1]-root.z)})}
  function building(r,t,holes=[]){
   r=clipPolygon(r,half);if(r.length<3)return;holes=holes.map(h=>clipPolygon(h,half)).filter(h=>h.length>=3&&h.every(p=>inside(r,...p)));
   const c=mean(r),similar=historical(...c)&&r.filter(p=>historical(p[0]*.78+c[0]*.22,p[1]*.78+c[1]*.22)).length>=r.length*.65;
   const color=similar?col.oldBuilding:col.newBuilding,side=color.clone().multiplyScalar(.69);
   const h=clamp(num(t.height)||((num(t['building:levels'])||(/^(garage|shed|hut|carport)$/.test(t.building)?1:2))*3+(num(t['roof:height'])||.6)),2,120);
   const rings=[r,...holes],all=rings.flat(),base=all.map(p=>terrainY(...p));if(!base.every(Number.isFinite))return;
   const low=Math.min(...base),high=Math.max(...base),top=high+h,minH=clamp(num(t.min_height)||num(t['building:min_level'])*3,0,h-.3);
   const roof=all.map(p=>[p[0],top,p[1]]),tri=THREE.ShapeUtils.triangulateShape(r.map(p=>new THREE.Vector2(...p)),holes.map(r=>r.map(p=>new THREE.Vector2(...p))));
   for(const [a,b,c] of tri)buildings.tri(roof[a],roof[b],roof[c],color);
   let k=0;for(const ring of rings){for(let i=0;i<ring.length;i++){const j=(i+1)%ring.length,a=k+i,b=k+j;buildings.quad([all[a][0],minH?low+minH:base[a]-.1,all[a][1]],[all[b][0],minH?low+minH:base[b]-.1,all[b][1]],roof[b],roof[a],side)}k+=ring.length}
  }
  function area(r,color){r=clipPolygon(r,half);if(r.length<3)return;const pts=r.map(p=>[p[0],terrainY(...p)+.16,p[1]]);for(const [a,b,c] of THREE.ShapeUtils.triangulateShape(r.map(p=>new THREE.Vector2(...p)),[]))surface.tri(pts[a],pts[b],pts[c],color)}
  function street(r,t){
   const width=t.highway?roadWidth(t):t.railway?2.4:clamp(num(t.width)||2.8,1,16),bridge=t.bridge&&t.bridge!=='no',bridgeY=bridge&&r.length>1?[terrainY(...r[0]),terrainY(...r.at(-1))]:null;
   const distance=[0];for(let i=1;i<r.length;i++)distance.push(distance.at(-1)+Math.hypot(r[i][0]-r[i-1][0],r[i][1]-r[i-1][1]));
   if(!distance.at(-1))return;let labelPoint=null,longest=0;
   for(let i=1;i<r.length;i++){const seg=clipLine(r[i-1],r[i],half-width/2);if(!seg)continue;const [a,b]=seg,dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz);if(len<.05)continue;const nx=-dz/len*width/2,nz=dx/len*width/2,n=Math.ceil(len/1.6),mid=[(a[0]+b[0])/2,(a[1]+b[1])/2];
    if(len>longest){longest=len;labelPoint=mid}
    const across=Math.max(2,Math.ceil(width/1.6));
    function section(s){const x=a[0]+dx*s,z=a[1]+dz*s,local=distance[i-1]+Math.hypot(x-r[i-1][0],z-r[i-1][1]);const y=bridgeY?Math.max(terrainY(x,z),THREE.MathUtils.lerp(...bridgeY,local/distance.at(-1)))+.35:null;return Array.from({length:across+1},(_,k)=>{const u=1-2*k/across,px=x+nx*u,pz=z+nz*u;return [px,y??terrainY(px,pz)+.27,pz]})}
    let prev=section(0);for(let j=1;j<=n;j++){const next=section(j/n),s=(j-.5)/n,color=t.railway?col.rail:t.waterway?col.water:oldRoad(a[0]+dx*s,a[1]+dz*s)?col.oldRoad:col.newRoad;for(let k=0;k<across;k++)surface.quad(prev[k],prev[k+1],next[k+1],next[k],color);prev=next}
   }
   if(t.name&&t.highway)label(t.name,labelPoint,'road');
  }
  for(const e of elements){if(e.type!=='relation'||!e.tags?.building)continue;const outer=[],inner=[];for(const m of e.members||[]){const r=geo(m.geometry);if(r.length>1)(m.role==='inner'?inner:outer).push(r)}const rings=joinRings(outer),holes=joinRings(inner);for(const r of rings)building(r,e.tags,holes.filter(h=>inside(r,...h[0])));if(rings.length)for(const m of e.members||[])if(m.type==='way')relationWays.add(m.ref)}
  for(const e of elements){const t=e.tags||{},r=geo(e.geometry);
   if(e.type==='way'&&r.length>1){if(t.building&&t.building!=='no'&&!relationWays.has(e.id))building(clean(r),t);if(t.highway&&!['proposed','construction','raceway'].includes(t.highway)||t.railway&&!['abandoned','disused','proposed','construction'].includes(t.railway)||t.waterway&&['river','stream','canal'].includes(t.waterway)){if(t.area==='yes'&&t.highway)area(clean(r),col.newRoad);else street(r,t)}if(t.place==='square'||t.leisure==='park')area(clean(r),col.park)}
   if(t.name&&(t.shop||t.amenity||t.tourism||t.place==='square'||t.leisure==='park')){const p=e.type==='node'?project.local(e.lon,e.lat):r.length?mean(r):e.center?project.local(e.center.lon,e.center.lat):null;label(t.name,p,'poi')}
  }
  for(const m of [meshFor(surface,uniforms,.68,10),meshFor(buildings,uniforms,.47,11)])if(m)group.add(m);
  labels=labels.filter(l=>Number.isFinite(l.p.x+l.p.y+l.p.z));
  const count=Math.min(36,labels.length);for(let i=0;i<count;i++){const el=document.createElement('span');el.hidden=true;el.style.cssText='position:absolute;transform:translate(-50%,-50%);white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis;color:#fff;padding:3px 6px;border-radius:4px;background:#183647dd;font:11px system-ui;text-shadow:0 1px 2px #000;box-shadow:0 1px 3px #0003';layer.append(el);labelNodes.push(el)}
 }
 function show(){group.visible=layer.hidden===false;start=performance.now();radius=reduced?maxRadius:-1;uniforms.nowRadius.value=radius;onChange()}
 function toggleOff(){enabled=false;group.visible=false;layer.hidden=legend.hidden=true;labelButton('Gegenwart anzeigen');button.setAttribute('aria-pressed','false');onChange()}
 button.onclick=async()=>{if(enabled){toggleOff();return}if(loading)return;enabled=true;button.setAttribute('aria-pressed','true');if(!ready){loading=true;labelButton('Gegenwart lädt …');button.setAttribute('aria-busy','true');try{const project=projection(data,row),elements=await osm(project.bbox);if(dead)return;build(elements,project);ready=true}catch(e){if(!dead){toggleOff();labelButton('Gegenwart erneut laden');button.title=e.message||'OSM konnte nicht geladen werden'}return}finally{loading=false;button.removeAttribute('aria-busy')}}
  if(!enabled||dead)return;labelButton('Gegenwart ausblenden');layer.hidden=legend.hidden=false;show();
 };
 const point=new THREE.Vector3(),vp=new THREE.Vector3();
 function update(now){if(!enabled||!ready||!group.visible)return false;let anim=false;if(radius<maxRadius){radius=Math.min(maxRadius,maxRadius*clamp((now-start)/2800,0,1));uniforms.nowRadius.value=radius;anim=true}
  if(now-lastLabel>90){lastLabel=now;camera.updateMatrixWorld();const w=container.clientWidth,h=container.clientHeight,candidates=[];for(const l of labels){if(l.r>radius-8)continue;point.copy(l.p).sub(camera.position);const distance=point.length();vp.copy(l.p).project(camera);if(vp.z< -1||vp.z>1||Math.abs(vp.x)>.95||Math.abs(vp.y)>.92||distance>Math.max(280,data.size*1.6))continue;candidates.push({l,x:(vp.x*.5+.5)*w,y:(.5-vp.y*.5)*h,distance})}candidates.sort((a,b)=>a.distance-b.distance+(a.l.kind==='poi'?-45:0)-(b.l.kind==='poi'?-45:0));const used=[],seen=new Set();let n=0;for(const v of candidates){if(n>=labelNodes.length)break;const key=v.l.kind+'|'+v.l.name;if(seen.has(key))continue;const width=Math.min(180,v.l.name.length*6.2+14);if(used.some(p=>Math.abs(p.x-v.x)<(p.w+width)/2+7&&Math.abs(p.y-v.y)<22))continue;seen.add(key);used.push({x:v.x,y:v.y,w:width});const el=labelNodes[n++];el.hidden=false;el.textContent=(v.l.kind==='poi'?'• ':'')+v.l.name;el.style.left=v.x+'px';el.style.top=v.y+'px'}for(;n<labelNodes.length;n++)labelNodes[n].hidden=true}
  return anim;
 }
 return {update,dispose(){dead=true;group.removeFromParent();group.traverse(m=>{m.geometry?.dispose();m.material?.dispose()});layer.remove();legend.remove();button.remove()}};
}
