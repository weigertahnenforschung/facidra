import * as THREE from 'three';
import {regionsIndex,inRegion,updateBridges} from './historical-bridges.js?v=2';
import {historicalWalkways,historicalTerrainData,flattenHistoricalWater,terrain,terrainHeight,waterSurfaceAt,loadHistoricalMaterialMaps,makeBuildings,historicalSpecials} from './historical-scene.js?v=river-window-18';
import {placeAsset} from './historical-catalog.js';

const clamp=THREE.MathUtils.clamp;
const icons={foot:'<circle cx="13" cy="4" r="2"/><path d="m8 21 3-7-2-4 4-3 3 5 4 1M9 10l-4 4m7 0 4 3 2 4"/>',horse:'<path d="m5 21 1-10 5-6 2-3 2 3 5 2-1 5-5-1-2 4 3 6M6 17h7"/>',carriage:'<path d="M3 16h18l-2-7-6-4-7 4-3 7Zm3 0V9m7-4v11"/><circle cx="7" cy="18" r="3"/><circle cx="18" cy="18" r="3"/>',boat:'<path d="M3 16h18l-4 5H7l-4-5Zm9-14v14M12 3 4 13h8m0-8 7 8h-7"/>'};
const labels={foot:'Zu Fuß',horse:'Pferd',carriage:'Kutsche',boat:'Boot'};
const speeds={foot:4.2,horse:8,carriage:5.5,boat:4.5},eyes={foot:1.75,horse:2.55,carriage:2.85,boat:1.35},radii={foot:.31,horse:.7,carriage:1.05,boat:.75};
function yTerrain(d,x,z){return terrainHeight(d,x,z)-d.minElevation}
function colliders(d,details){
 const out=[];for(const b of d.historical||[]){const r=b.outline?.length>=3?[b.outline]:(b.faces||[]).filter(f=>['roof','estimated-roof','masonry-top'].includes(f.kind)).map(f=>(f.rings?.[0]||[]).map(v=>[v[0],v[2]]));for(const ring of r)if(ring.length>=3)out.push({ring});if(!r.some(q=>q.length>=3)){const p=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);if(p.length){const xs=p.map(v=>v[0]),zs=p.map(v=>v[2]),a=Math.min(...xs),right=Math.max(...xs),c=Math.min(...zs),e=Math.max(...zs);out.push({ring:[[a,c],[right,c],[right,e],[a,e]]})}}}
 return regionsIndex(out);
}
function bridgeHeight(d,b,x,z){const a=b.axis||[1,0],dot=p=>p[0]*a[0]+p[1]*a[1],t0=Math.min(...b.ring.map(dot)),t1=Math.max(...b.ring.map(dot)),len=t1-t0;if(len<1)return yTerrain(d,x,z);const c=b.ring.reduce((v,p)=>[v[0]+p[0]/b.ring.length,v[1]+p[1]/b.ring.length],[0,0]),end=t=>[c[0]+a[0]*(t-dot(c)),c[1]+a[1]*(t-dot(c))],u=clamp((dot([x,z])-t0)/len,0,1),y0=yTerrain(d,...end(t0))+.20,y1=yTerrain(d,...end(t1))+.20;return Math.max(yTerrain(d,x,z)+.12,y0+(y1-y0)*u+Math.sin(Math.PI*u)*Math.min(b.kind==='stone'?2.8:.42,len*(b.kind==='stone'?.075:.025)))}
function tileInfo(row,data,details,roads,water,group,x=0,z=0,y=0){const t={row,data,details,roads,water,group,x,z,y};t.building=colliders(data,details);const walls=[];for(const c of data.cemeteries||[]){const r=c.ring||[];let longest=0,gate=-1;for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],l=Math.hypot(b[0]-a[0],b[1]-a[1]);if(l>longest){longest=l;gate=i}}for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz);if(l<.15||[0,1].some(k=>Math.abs(a[k])>data.size/2-.5&&Math.abs(b[k])>data.size/2-.5&&Math.sign(a[k])===Math.sign(b[k])))continue;const nx=-dz/l*.32,nz=dx/l*.32,spans=i===gate&&l>4?[[0,.5-1/l],[.5+1/l,1]]:[[0,1]];for(const [u,v] of spans){const p=[a[0]+dx*u,a[1]+dz*u],q=[a[0]+dx*v,a[1]+dz*v];walls.push({ring:[[p[0]+nx,p[1]+nz],[q[0]+nx,q[1]+nz],[q[0]-nx,q[1]-nz],[p[0]-nx,p[1]-nz]]})}}}t.wall=regionsIndex(walls);t.road=regionsIndex(roads);t.wet=regionsIndex(data.flatWaterRegions||water);t.refresh=()=>{t.bridge=regionsIndex(data.bridges||[])};t.refresh();return t}
export function placeStatus(details,data){if(data?.coverage==='generated'||details?.coverage==='generated')return 'Generiert';if(data?.coverage==='indexed'||details?.coverage==='indexed'||details?.parcels?.some(p=>String(p.number??p.parcel_number??p.flurnummer??'').trim())||details?.parcels?.length&&details?.buildings?.some(b=>String(b.number??'').trim()))return 'Generiert & indexiert';return 'Generiert'}
function vehicle(mode){const g=new THREE.Group(),wood=new THREE.MeshStandardMaterial({color:0x62432b,roughness:.9}),dark=new THREE.MeshStandardMaterial({color:0x39251c}),leather=new THREE.MeshStandardMaterial({color:0x805b3b}),iron=new THREE.MeshStandardMaterial({color:0x322c25});
 const box=(x,y,z,w,h,d,m=wood)=>{const a=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);a.position.set(x,y,z);g.add(a);return a};
 const ball=(x,y,z,w,h,d,m=leather)=>{const a=new THREE.Mesh(new THREE.SphereGeometry(1,10,7),m);a.position.set(x,y,z);a.scale.set(w,h,d);g.add(a);return a};
 const horse=(z)=>{const start=g.children.length;ball(0,1.05,z,.31,.4,.77);ball(0,1.48,z-.55,.22,.46,.24);ball(0,1.76,z-.83,.19,.23,.37);for(const x of [-.22,.22])for(const v of [-.48,.48])box(x,.45,z+v,.12,.8,.13,dark);for(const x of [-.1,.1])box(x,2.01,z-.73,.07,.19,.1,dark);box(0,1.04,z+.78,.10,.55,.12,dark);const fallback=g.children.slice(start);import('https://polyfork.dev/cdn/horse-base.mjs').then(({createAsset})=>{if(g.userData.disposed)return;const model=createAsset();model.position.z=z;model.rotation.y=Math.PI;model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true}});for(const o of fallback)o.visible=false;g.add(model);g.userData.horseModel=model;}).catch(()=>{});};
 if(mode==='foot'){ball(0,1.15,0,.24,.42,.15,wood);ball(0,1.72,0,.13,.16,.13,leather);for(const x of [-.12,.12])box(x,.45,0,.15,.86,.17,dark);}
 if(mode==='horse')horse(-.42);
 if(mode==='carriage'){horse(-3);box(0,.82,.16,1.35,.17,2.1);box(0,1.28,.25,1.2,.30,.67);box(0,1.52,.62,1.2,.55,.12);for(const x of [-.78,.78])for(const z of [-.7,.85]){const wheel=new THREE.Mesh(new THREE.TorusGeometry(.48,.045,7,18),iron);wheel.rotation.y=Math.PI/2;wheel.position.set(x,.51,z);g.add(wheel);for(let n=0;n<6;n++){const a=n*Math.PI/3,p=box(x,.51,z,.04,.86,.04);p.rotation.x=a}}for(const x of [-.47,.47])box(x,.85,-1.7,.07,.07,2.5);}
 if(mode==='boat'){box(0,.1,0,1.15,.22,2.5);for(const x of [-.58,.58])box(x,.35,0,.13,.5,2.4);for(const z of [-1.25,1.25])box(0,.35,z,1.15,.5,.13);box(0,.43,.13,1.12,.10,.45);}
 return g;
}
function dispose(g){if(!g)return;g.userData.disposed=true;g.traverse(o=>{o.geometry?.dispose();if(o.material){for(const m of Array.isArray(o.material)?o.material:[o.material])m.dispose()}});g.removeFromParent()}
export function installHistoricalGame({row,places,data,details,roads,water,scene,camera,renderer,controls,container,onEnter,onExit,loadJson,loadTexture,onChange}){
 const base=tileInfo(row,data,details,roads,water,null),tiles=[base],pending=new Set(),failed=new Set(),catalog=places.map(p=>({row:p,x:(Number(p.longitude)-Number(row.longitude))*111320*Math.cos(Number(row.latitude)*Math.PI/180),z:(Number(row.latitude)-Number(p.latitude))*111320,status:p.slug===row.slug?placeStatus(details,data):'Generiert · Indexstatus lädt'})).filter(t=>Number.isFinite(t.x)&&Number.isFinite(t.z));
 const ui=document.createElement('div');ui.innerHTML='<style>.hg{position:absolute;z-index:8;pointer-events:none;inset:0}.hg button{pointer-events:auto;background:#fffef4ee;border:1px solid #d1d6ce;box-shadow:0 2px 8px #0002;min-height:38px;touch-action:none}.hg button[aria-pressed=true]{background:#263b32;color:white}.hg button:disabled{opacity:.4;cursor:not-allowed}.hg-top{position:absolute;right:12px;top:100px;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:65%}.hg-bar{position:absolute;bottom:calc(44px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);display:flex;gap:6px;align-items:center}.hg-bar button{width:44px;height:44px;padding:8px}.hg-bar svg{width:24px;height:24px}.hg-note{position:absolute;bottom:calc(96px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);background:#23342cdd;color:white;padding:6px 10px;border-radius:6px;white-space:nowrap;max-width:90%;font:12px system-ui}.hg-aim{position:absolute;left:50%;top:50%;width:5px;height:5px;background:white;border-radius:50%;box-shadow:0 0 3px #000;transform:translate(-50%,-50%)}.hg-stick{pointer-events:auto;position:absolute;bottom:calc(108px + env(safe-area-inset-bottom));left:18px;width:104px;height:104px;border-radius:50%;border:1px solid #fff9;background:#ffffff25;touch-action:none}.hg-stick i{position:absolute;width:37px;height:37px;border-radius:50%;background:#fffd;left:33px;top:33px;pointer-events:none}.hg-jump{position:absolute;right:20px;bottom:calc(116px + env(safe-area-inset-bottom))}.hg-map{pointer-events:auto;position:absolute;inset:58px 12px 110px;background:#f8f6ef;border:1px solid #ccc;border-radius:10px;padding:10px;display:flex;flex-direction:column;max-width:680px;margin:auto;box-shadow:0 10px 40px #0005}.hg-map canvas{width:100%;height:100%;min-height:120px;object-fit:contain;touch-action:none}.hg-map p{margin:4px 0;color:#35473c}.hg-map select{margin:4px 0;padding:6px;font:inherit}.hg-map header{position:static;transform:none;color:inherit;text-shadow:none;text-align:left;display:flex;align-items:center;justify-content:space-between;pointer-events:auto}.hg-map header button{min-height:32px}.hg-map header strong{font-size:16px}@media(pointer:fine){.hg-stick,.hg-jump{display:none}}@media(max-width:700px){.hg-top{top:100px;right:8px;max-width:75%}.hg-top button{padding:7px}.hg-bar button{width:39px;height:39px}.hg-note{white-space:normal;text-align:center;width:max-content;max-width:90%;bottom:calc(90px + env(safe-area-inset-bottom))}.hg-map{bottom:135px}.hg-stick{width:88px;height:88px}.hg-stick i{left:25px;top:25px}}.hg-minimap{position:absolute;left:14px;bottom:calc(18px + env(safe-area-inset-bottom));width:146px;height:146px;padding:3px!important;overflow:hidden;border-radius:12px;background:#dfe3d2!important;pointer-events:auto}.hg-minimap canvas{display:block;width:100%;height:100%;border-radius:8px}.hg-minimap[hidden],.hg-map[hidden]{display:none!important}.hg-map canvas{flex:1;min-height:0;height:auto;cursor:crosshair;object-fit:fill}.hg-map [hidden]{display:none!important}@media(pointer:coarse){.hg-minimap{width:96px;height:96px;bottom:calc(218px + env(safe-area-inset-bottom));left:12px}}@media(max-height:500px) and (pointer:coarse){.hg-minimap{bottom:calc(130px + env(safe-area-inset-bottom));left:120px;width:78px;height:78px}}</style><div class="hg"><div class="hg-top"><button data-game>Game Mode</button><button data-world hidden>Open World</button><button data-map hidden>Karte</button></div><div class="hg-aim" hidden></div><div class="hg-note" hidden></div><div class="hg-bar" hidden></div><div class="hg-stick" hidden><i></i></div><button class="hg-jump" hidden>Springen</button><button class="hg-minimap" hidden aria-label="Karte vergrößern" title="Karte vergrößern"><canvas></canvas></button><section class="hg-map" hidden><header><strong data-map-heading>Open World · historische Flächen</strong><button data-close>×</button></header><p data-map-description>Grün: generiert & indexiert · Ocker: generiert · Grau: nicht rekonstruiert</p><canvas></canvas><select aria-label="Reiseziel"></select><p data-destination></p></section></div>';
 container.append(ui);const q=s=>ui.querySelector(s),btn=q('[data-game]'),worldBtn=q('[data-world]'),mapBtn=q('[data-map]'),bar=q('.hg-bar'),note=q('.hg-note'),aim=q('.hg-aim'),stick=q('.hg-stick'),jumpBtn=q('.hg-jump'),map=q('.hg-map'),mapCanvas=q('.hg-map canvas'),select=q('select'),destination=q('[data-destination]'),mini=q('.hg-minimap'),miniCanvas=q('.hg-minimap canvas'),mapHeading=q('[data-map-heading]'),mapDescription=q('[data-map-description]');
 const standalone=new URLSearchParams(location.search).get('embed')!=='1';worldBtn.hidden=!standalone;
 let active=false,world=false,mode='carriage',yaw=0,pitch=0,px=0,pz=0,py=0,vy=0,grounded=true,ride=null,look=null,lookX=0,lookY=0,joy=null,jx=0,jz=0,chosen=null,landscape=null,lastPatch=null,frame=0,requestMap=false,parked=null;
 const keys=new Set(),canvas=renderer.domElement,old={};let third=false,blockedFor=0,mapMode='world',localMapView=null,localTransform=null;const tileMapCache=new WeakMap();
 const perspective=document.createElement('button');perspective.textContent='Third Person';perspective.hidden=true;ui.querySelector('.hg-top').append(perspective);
 perspective.onclick=()=>{third=!third;perspective.textContent=third?'First Person':'Third Person';};
 const events=new AbortController(),opt={signal:events.signal};const buttons={};
 for(const m of Object.keys(icons)){const el=document.createElement('button');el.title=labels[m];el.setAttribute('aria-label',labels[m]);el.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+icons[m]+'</svg>';el.onclick=()=>switchMode(m);bar.append(el);buttons[m]=el}
 const tileAt=(x,z)=>tiles.find(t=>Math.abs(x-t.x)<=t.data.size/2&&Math.abs(z-t.z)<=t.data.size/2);
 function fallback(x,z){let y=0,weight=0;for(const t of tiles){const h=t.data.size/2,xx=clamp(x-t.x,-h,h),zz=clamp(z-t.z,-h,h),d=Math.hypot(x-t.x-xx,z-t.z-zz),w=1/Math.max(1,d*d);y+=(yTerrain(t.data,xx,zz)+t.y)*w;weight+=w}return weight?y/weight:0}
 function surface(x,z){const t=tileAt(x,z);if(!t)return {y:fallback(x,z),water:false,bridge:false,t:null};const a=x-t.x,b=z-t.z,bridge=t.bridge(a,b),level=waterSurfaceAt(t.data,a,b);return {y:(mode==='boat'&&level!==undefined?level:bridge?bridgeHeight(t.data,bridge,a,b):yTerrain(t.data,a,b))+t.y,water:level!==undefined,bridge:!!bridge,t}}
 function collisionCount(x,z,r=radii[mode],m=mode){
  if(!world&&(Math.abs(x)>data.size/2-r||Math.abs(z)>data.size/2-r))return 100;
  let hits=parked&&m==='foot'&&Math.hypot(x-parked.position.x,z-parked.position.z)<r+1.05?3:0;
  for(let i=-1;i<12;i++){const a=i*Math.PI/6,xx=x+(i<0?0:Math.cos(a)*r),zz=z+(i<0?0:Math.sin(a)*r),t=tileAt(xx,zz);if(t?.building(xx-t.x,zz-t.z)||t?.wall(xx-t.x,zz-t.z))hits+=i<0?20:1}return hits
 }
 function clear(x,z,r=radii[mode]){return collisionCount(x,z,r)===0}
 function allowed(x,z,m=mode){const s=surface(x,z);if(m==='boat'?!s.water:s.water&&!s.bridge)return false;return collisionCount(x,z,radii[m],m)===0}
 function nearest(x,z,m,max=9){if(allowed(x,z,m))return [x,z];for(let r=.35;r<=max;r+=.35)for(let k=0;k<24;k++){const a=k*Math.PI/12,xx=x+Math.cos(a)*r,zz=z+Math.sin(a)*r;if(allowed(xx,zz,m))return [xx,zz]}return null}
 function nearWater(){if(surface(px,pz).water)return true;for(let r=1;r<=4;r++)for(let k=0;k<8;k++){const a=k*Math.PI/4;if(surface(px+Math.cos(a)*r,pz+Math.sin(a)*r).water)return true}return false}
 // Recover only from an already invalid footprint, never teleport through a valid wall.
 function recover(){if(allowed(px,pz))return false;
  const initial=collisionCount(px,pz),limit=mode==='carriage'?4.2:3;
  for(let r=.35;r<=limit;r+=.35)for(let k=0;k<24;k++){const a=k*Math.PI/12,x=px+Math.cos(a)*r,z=pz+Math.sin(a)*r;if(!allowed(x,z))continue;
   let safe=true;for(let t=.2;t<1;t+=.2){if(collisionCount(px+(x-px)*t,pz+(z-pz)*t)>initial){safe=false;break}}if(!safe)continue;
   px=x;pz=z;py=surface(x,z).y;vy=0;grounded=true;blockedFor=0;return true
  }return false;
 }

 function makeRide(){dispose(ride);ride=vehicle(mode);scene.add(ride)}
 function switchMode(m){if(!active||m===mode)return;let p;if(m==='foot'&&(mode==='carriage'||mode==='horse')){for(const side of [1,-1]){const off=mode==='carriage'?2.2:1.55;p=nearest(px+Math.cos(yaw)*off*side,pz-Math.sin(yaw)*off*side,m,1);if(p)break}}else p=nearest(px,pz,m,m==='boat'?4:mode==='boat'?5:2);if(!p)return;dispose(parked);parked=null;if(m==='foot'&&mode!=='foot'){parked=ride;ride=null;parked.visible=true}mode=m;[px,pz]=p;py=surface(px,pz).y;vy=0;grounded=true;blockedFor=0;makeRide();refresh()}
 function refresh(){for(const [m,b] of Object.entries(buttons)){b.setAttribute('aria-pressed',String(m===mode));b.hidden=m==='boat'&&mode!=='boat'&&!nearWater()}jumpBtn.disabled=mode==='boat';const t=tileAt(px,pz);note.textContent=labels[mode]+' · '+(t?t.row.name+' · '+placeStatus(t.details,t.data):'Nicht rekonstruiertes Gelände')+(chosen?' · '+Math.round(Math.hypot(px-chosen.x,pz-chosen.z))+' m bis '+chosen.row.name:'');note.title='WASD / Pfeile · Mausziehen · Leertaste springen'}
 function spawn(){const h=data.size/2;let best=null;for(let z=-h+3;z<h-3;z+=3)for(let x=-h+3;x<h-3;x+=3){if(!base.road(x,z)||!allowed(x,z,'carriage'))continue;const edge=h-Math.max(Math.abs(x),Math.abs(z)),score=edge+Math.hypot(x,z)*.005;if(!best||score<best[0])best=[score,x,z]}let p=best?[best[1],best[2]]:nearest(0,0,'carriage',Math.min(h,50));if(!p){mode='foot';p=nearest(0,0,'foot',h)}if(!p)return false;[px,pz]=p;py=surface(px,pz).y;yaw=Math.atan2(px,pz);pitch=0;vy=0;grounded=true;blockedFor=0;return true}
 function nearestRoad(x,z){
  const t=tileAt(x,z)||base;let best=null,bestDist=Infinity;
  function candidate(xx,zz){const d=Math.hypot(xx-x,zz-z);if(d>=bestDist||!t.road(xx-t.x,zz-t.z)||!allowed(xx,zz,'foot'))return;best=[xx,zz];bestDist=d}
  candidate(x,z);
  for(const p of t.roads||[])for(const ring of [p.ring,...(p.holes||[])]){if(!ring?.length)continue;for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length],dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz);if(l<.01)continue;const u=clamp(((x-t.x-a[0])*dx+(z-t.z-a[1])*dz)/(l*l),0,1),xx=t.x+a[0]+u*dx,zz=t.z+a[1]+u*dz;if(Math.hypot(xx-x,zz-z)>bestDist+2)continue;
    for(const n of [.15,.45,.85,1.4])for(const sign of [-1,1])candidate(xx-dz/l*n*sign,zz+dx/l*n*sign);
    candidate(xx,zz);
  }}return best;
 }
 function chooseSpawn(target){
  if(!target||!Number.isFinite(target.x)||!Number.isFinite(target.z))return null;
  const {x,z,road}=target;if(!world&&(Math.abs(x)>data.size/2||Math.abs(z)>data.size/2))return null;
  const t=tileAt(x,z),building=t?.building(x-t.x,z-t.z);return (road||building?nearestRoad(x,z):null)||nearest(x,z,'foot',25)||nearestRoad(x,z);
 }
 function placePlayer(p,target){
  dispose(parked);parked=null;mode='foot';[px,pz]=p;py=surface(px,pz).y;vy=0;grounded=true;blockedFor=0;pitch=0;
  if(target&&Math.hypot(target.x-px,target.z-pz)>.6)yaw=Math.atan2(px-target.x,pz-target.z);
  keys.clear();jx=jz=0;look=joy=null;stick.firstElementChild.style.transform='';map.hidden=true;
 }
 function enter(target=null){
  if(active)return target?spawnAt(target):true;
  if(target){const p=chooseSpawn(target);if(!p)return false;placePlayer(p,target)}else{mode='carriage';if(!spawn()){note.hidden=false;note.textContent='Kein sicherer Startpunkt gefunden.';return false}}
  active=true;perspective.hidden=false;old.pos=camera.position.clone();old.quat=camera.quaternion.clone();old.target=controls.target.clone();old.near=camera.near;old.fov=camera.fov;onEnter?.();controls.enabled=false;camera.near=.08;camera.fov=65;camera.updateProjectionMatrix();btn.textContent='Game Mode beenden';bar.hidden=note.hidden=aim.hidden=stick.hidden=jumpBtn.hidden=mini.hidden=false;makeRide();refresh();drawMini();return true;
 }
 function spawnAt(target){if(!active)return enter(target);const p=chooseSpawn(target);if(!p)return false;placePlayer(p,target);makeRide();refresh();drawMini();if(world){stream();buildLandscape(true)}onChange?.();return true}

 function exit(){if(!active)return;active=false;perspective.hidden=true;keys.clear();jx=jz=0;look=joy=null;document.exitPointerLock?.();dispose(ride);dispose(parked);ride=parked=null;camera.position.copy(old.pos);camera.quaternion.copy(old.quat);controls.target.copy(old.target);camera.near=old.near;camera.fov=old.fov;camera.updateProjectionMatrix();controls.enabled=true;controls.update();btn.textContent='Game Mode';bar.hidden=note.hidden=aim.hidden=stick.hidden=jumpBtn.hidden=mini.hidden=true;map.hidden=true;onExit?.()}
 btn.onclick=()=>active?exit():enter();
 function enableWorld(){if(!world){world=true;for(const t of tiles.slice(1))t.group.visible=true;worldBtn.setAttribute('aria-pressed','true');mapBtn.hidden=false;enter();buildLandscape(true);loadMap();}else{world=false;worldBtn.setAttribute('aria-pressed','false');mapBtn.hidden=true;map.hidden=true;exit();dispose(landscape);landscape=null;lastPatch=null;for(const t of tiles.slice(1))t.group.visible=false;onChange?.()}}
 worldBtn.onclick=enableWorld;mapBtn.onclick=()=>{if(!world)return;if(!map.hidden&&mapMode==='world'){map.hidden=true;return}openGameMap('world');loadMap()};mini.onclick=()=>{if(!map.hidden&&mapMode==='local'){map.hidden=true;return}openGameMap('local')};
 q('[data-close]').onclick=()=>map.hidden=true;
 function jump(){if(!active||mode==='boat')return;recover();if(grounded){vy=mode==='carriage'?5.8:mode==='horse'?6.1:5.1;grounded=false}}
 jumpBtn.onclick=jump;
 const keyHandler=(e,down)=>{if(!active||['INPUT','SELECT','TEXTAREA'].includes(e.target?.tagName))return;const k=e.code;if(k==='Escape'&&down){if(!map.hidden)map.hidden=true;else exit();return}if(!['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','ShiftLeft','ShiftRight'].includes(k))return;e.preventDefault();e.stopImmediatePropagation();if(down){keys.add(k);if(k==='Space'&&!e.repeat)jump()}else keys.delete(k)};
 window.addEventListener('keydown',e=>keyHandler(e,true),{...opt,capture:true});window.addEventListener('keyup',e=>keyHandler(e,false),{...opt,capture:true});window.addEventListener('blur',()=>{keys.clear();jx=jz=0},opt);
 canvas.addEventListener('pointerdown',e=>{if(!active)return;e.preventDefault();e.stopImmediatePropagation();if(look===null){look=e.pointerId;lookX=e.clientX;lookY=e.clientY;canvas.setPointerCapture?.(e.pointerId)}},{...opt,capture:true});
 canvas.addEventListener('pointermove',e=>{if(!active)return;e.stopImmediatePropagation();if(look===e.pointerId||document.pointerLockElement===canvas){const dx=e.clientX-lookX,dy=e.clientY-lookY;lookX=e.clientX;lookY=e.clientY;yaw-=dx*.003;pitch=clamp(pitch-dy*.003,-1.35,1.35)}},{...opt,capture:true});
 for(const type of ['pointerup','pointercancel','lostpointercapture','click','dblclick','wheel','contextmenu'])canvas.addEventListener(type,e=>{if(!active)return;if(look===e.pointerId)look=null;e.preventDefault();e.stopImmediatePropagation()},{...opt,capture:true,passive:false});
 const joyMove=e=>{const r=stick.getBoundingClientRect(),dx=(e.clientX-r.left-r.width/2)/(r.width*.34),dz=(e.clientY-r.top-r.height/2)/(r.height*.34),l=Math.max(1,Math.hypot(dx,dz));jx=dx/l;jz=dz/l;stick.firstElementChild.style.transform='translate('+jx*r.width*.30+'px,'+jz*r.height*.30+'px)'};
 stick.addEventListener('pointerdown',e=>{joy=e.pointerId;stick.setPointerCapture(joy);joyMove(e)},opt);stick.addEventListener('pointermove',e=>{if(joy===e.pointerId)joyMove(e)},opt);for(const type of ['pointerup','pointercancel','lostpointercapture'])stick.addEventListener(type,()=>{joy=null;jx=jz=0;stick.firstElementChild.style.transform=''},opt);
 function buildLandscape(force=false){if(!world)return;const cx=Math.round(px/160)*160,cz=Math.round(pz/160)*160;if(!force&&lastPatch?.[0]===cx&&lastPatch?.[1]===cz)return;lastPatch=[cx,cz];dispose(landscape);
  const reach=1600,xx=new Set([cx-reach,cx+reach]),zz=new Set([cz-reach,cz+reach]);for(let i=-reach;i<=reach;i+=40){xx.add(cx+i);zz.add(cz+i)}for(const t of tiles){const h=t.data.size/2;for(const a of [t.x-h,t.x+h])if(Math.abs(a-cx)<reach)xx.add(a);for(const a of [t.z-h,t.z+h])if(Math.abs(a-cz)<reach)zz.add(a)}
  const xs=[...xx].sort((a,b)=>a-b),zs=[...zz].sort((a,b)=>a-b),vertices=[],indices=[];for(const z of zs)for(const x of xs)vertices.push(x,fallback(x,z)-.025,z);for(let j=0;j<zs.length-1;j++)for(let i=0;i<xs.length-1;i++){if(tileAt((xs[i]+xs[i+1])/2,(zs[j]+zs[j+1])/2))continue;const a=j*xs.length+i,b=a+1,c=a+xs.length,d=c+1;indices.push(a,c,b,b,c,d)}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));g.setIndex(indices);g.computeVertexNormals();landscape=new THREE.Mesh(g,new THREE.MeshStandardMaterial({color:0x858d64,roughness:1}));landscape.receiveShadow=true;scene.add(landscape)
 }
 async function loadTile(c){if(pending.has(c.row.slug)||failed.has(c.row.slug)||tiles.some(t=>t.row.slug===c.row.slug))return;pending.add(c.row.slug);try{const p=c.row,[raw,g,r,v,d]=await Promise.all([loadJson(placeAsset(p,'scene.json')),loadTexture(placeAsset(p,'ground.webp')),loadTexture(placeAsset(p,'roof.webp')),loadJson(placeAsset(p,'vectors.geojson')).catch(()=>null),loadJson(placeAsset(p,'details.json')).catch(()=>null)]),model=historicalTerrainData(raw),rs=historicalWalkways(model,v),ws=historicalWalkways(model,v,'water');model.bridges=updateBridges(model,rs,ws);flattenHistoricalWater(model,ws);const group=new THREE.Group(),y=model.minElevation-data.minElevation;group.position.set(c.x,y,c.z);group.add(terrain(model,g),makeBuildings(model,model.historical,r,await loadHistoricalMaterialMaps()),historicalSpecials(model,g,r,await loadHistoricalMaterialMaps()));// Earlier loaded tiles own their overlap; keep both visual surface and
 // collision lookup on the same precedence rule.
 const clips=tiles.filter(t=>Math.abs(t.x-c.x)<(t.data.size+model.size)/2&&Math.abs(t.z-c.z)<(t.data.size+model.size)/2).map(t=>[t.x-t.data.size/2,t.z-t.data.size/2,t.x+t.data.size/2,t.z+t.data.size/2]);
 if(clips.length){const materials=new Set();group.traverse(o=>{if(o.isMesh)for(const m of Array.isArray(o.material)?o.material:[o.material])materials.add(m)});for(const m of materials){const previous=m.onBeforeCompile,key=m.customProgramCacheKey();m.onBeforeCompile=function(shader,renderer){previous.call(this,shader,renderer);shader.vertexShader='varying vec2 tileWorldXZ;\n'+shader.vertexShader;shader.vertexShader=shader.vertexShader.replace('#include <worldpos_vertex>','#include <worldpos_vertex>\ntileWorldXZ=(modelMatrix*vec4(transformed,1.0)).xz;');shader.fragmentShader='varying vec2 tileWorldXZ;\n'+shader.fragmentShader;const tests=clips.map(r=>{const [a,b,c,d]=r.map(v=>Number(v).toFixed(3));return 'if(tileWorldXZ.x>='+a+'&&tileWorldXZ.y>='+b+'&&tileWorldXZ.x<='+c+'&&tileWorldXZ.y<='+d+')discard;'}).join('\n');shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',tests+'\n#include <opaque_fragment>')};m.customProgramCacheKey=()=>key+'-tileclip-'+JSON.stringify(clips)}}
 scene.add(group);group.visible=world;const t=tileInfo(p,model,d,rs,ws,group,c.x,c.z,y);tiles.push(t);c.status=placeStatus(d,model);c.details=d;if(world)buildLandscape(true);onChange?.();if(!map.hidden)drawMap()}catch(e){failed.add(c.row.slug);console.warn('Open world tile unavailable',c.row.slug,e)}finally{pending.delete(c.row.slug)}}
 function stream(){for(const t of tiles.slice(1))t.group.visible=world&&Math.hypot(px-t.x,pz-t.z)<3000;for(const c of catalog)if(Math.hypot(px-c.x,pz-c.z)<Number(c.row.size_m||840)*.72+650&&pending.size<2)loadTile(c)}
 async function loadMap(){if(requestMap)return;requestMap=true;for(const c of catalog){const o=document.createElement('option');o.value=c.row.slug;o.textContent=c.row.name+' · '+c.status;select.append(o)}const empty=document.createElement('option');empty.value='';empty.textContent='Reiseziel wählen';select.prepend(empty);select.value='';select.onchange=()=>{chosen=catalog.find(c=>c.row.slug===select.value)||null;drawMap()};drawMap();for(const c of catalog){try{c.details=c.row.slug===row.slug?details:await loadJson(placeAsset(c.row,'details.json'));c.status=placeStatus(c.details,c.row.slug===row.slug?data:null);const o=[...select.options].find(o=>o.value===c.row.slug);if(o)o.textContent=c.row.name+' · '+c.status;if(!map.hidden)drawMap()}catch{c.status='Generiert · Indexstatus unbekannt'}}}
 function paintTile(t){
  if(tileMapCache.has(t))return tileMapCache.get(t);
  const c=document.createElement('canvas');c.width=c.height=768;const ctx=c.getContext('2d'),scale=c.width/t.data.size,h=t.data.size/2;
  ctx.fillStyle='#d9ddc9';ctx.fillRect(0,0,c.width,c.height);
  function paint(p,color,stroke=null){if(!p.ring?.length)return;ctx.beginPath();for(const ring of [p.ring,...(p.holes||[])]){if(!ring?.length)continue;ring.forEach(([x,z],i)=>{const a=(x+h)*scale,b=(z+h)*scale;i?ctx.lineTo(a,b):ctx.moveTo(a,b)});ctx.closePath()}ctx.fillStyle=color;ctx.fill('evenodd');if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=.65;ctx.stroke()}}
  const colors={field:'#d3c298',forest:'#a1b298',garden:'#c1d1b3',vegetation:'#c9d8bd',cemetery:'#bfc3ad',yard:'#e2d7bf',building:'#d5b9a3'};
  for(const p of t.details?.parcels||[])paint(p,colors[p.land_use]||'#dce0cf','#bec5b2');
  for(const p of t.data.forestRegions||[])paint(p,'#9fb194');
  for(const p of t.data.flatWaterRegions||t.water||[])paint(p,'#83b1c0');
  for(const p of t.roads||[])paint(p,'#f8f3df','#b9ac92');
  for(const p of t.data.bridges||[])paint(p,'#f2e4c6','#a8997f');
  for(const b of t.data.historical||[]){const ring=b.outline?.length>=3?b.outline:(b.faces||[]).find(f=>['roof','estimated-roof'].includes(f.kind))?.rings?.[0]?.map(v=>[v[0],v[2]]);if(ring)paint({ring},'#9b7966','#80604e')}
  tileMapCache.set(t,c);return c;
 }
 function drawLocal(canvas,view,miniature=false){
  const w=Math.max(1,canvas.clientWidth),h=Math.max(1,canvas.clientHeight),dpr=Math.min(2,devicePixelRatio||1);if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr)}
  const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.fillStyle='#e3e5d7';ctx.fillRect(0,0,w,h);
  const scale=Math.min(w,h)/view.span,X=x=>w/2+(x-view.x)*scale,Z=z=>h/2+(z-view.z)*scale;
  for(const t of tiles){if(!world&&t!==base)continue;const size=t.data.size,dx=X(t.x-size/2),dz=Z(t.z-size/2),l=size*scale;if(dx+l<0||dz+l<0||dx>w||dz>h)continue;ctx.drawImage(paintTile(t),dx,dz,l,l);ctx.strokeStyle='#81917c';ctx.lineWidth=.7;ctx.strokeRect(dx,dz,l,l)}
  const x=X(px),z=Z(pz);ctx.save();ctx.translate(x,z);ctx.rotate(-yaw);ctx.beginPath();ctx.moveTo(0,-10);ctx.lineTo(5.5,6);ctx.lineTo(0,3);ctx.lineTo(-5.5,6);ctx.closePath();ctx.fillStyle='#245fb5';ctx.strokeStyle='white';ctx.lineWidth=1.6;ctx.fill();ctx.stroke();ctx.restore();
  ctx.fillStyle='#273b31';ctx.font=(miniature?'bold 11px':'bold 13px')+' system-ui';ctx.fillText('N ↑',7,15);
  const meters=miniature?25:Math.max(10,Math.round(view.span/5/10)*10),length=meters*scale;ctx.strokeStyle='#34473a';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(8,h-12);ctx.lineTo(8+length,h-12);ctx.stroke();ctx.font='10px system-ui';ctx.fillText(meters+' m',8,h-16);
  return {x:view.x,z:view.z,scale,w,h};
 }
 function drawMini(){if(!active||mini.hidden)return;drawLocal(miniCanvas,{x:px,z:pz,span:165},true)}
 function openGameMap(kind){
  mapMode=kind;map.hidden=false;keys.clear();jx=jz=0;mapHeading.textContent=kind==='local'?'Karte':'Open World · historische Flächen';mapDescription.textContent=kind==='local'?'Tippe auf einen Ort, um dich dort hinzustellen.':'Grün: generiert & indexiert · Ocker: generiert · Grau: nicht rekonstruiert';select.hidden=kind==='local';
  if(kind==='local'){const t=tileAt(px,pz);localMapView=t?{x:t.x,z:t.z,span:t.data.size*1.08}:{x:px,z:pz,span:850};destination.textContent='Blauer Pfeil: deine Position und Blickrichtung.'}
  drawMap();
 }
 function drawMap(){if(map.hidden)return;if(mapMode==='local'){localTransform=drawLocal(mapCanvas,localMapView);return}drawWorldMap()}
 mapCanvas.addEventListener('click',e=>{if(mapMode!=='local'||!active||!localTransform)return;const r=mapCanvas.getBoundingClientRect(),t=localTransform,x=t.x+((e.clientX-r.left)*t.w/r.width-t.w/2)/t.scale,z=t.z+((e.clientY-r.top)*t.h/r.height-t.h/2)/t.scale;if(!spawnAt({x,z,road:false})){destination.textContent='Kein sicherer Standort an dieser Stelle.'}},opt);
 function drawWorldMap(){if(map.hidden)return;const w=Math.max(250,mapCanvas.clientWidth),h=Math.max(120,mapCanvas.clientHeight),dpr=Math.min(2,devicePixelRatio);mapCanvas.width=w*dpr;mapCanvas.height=h*dpr;const ctx=mapCanvas.getContext('2d');ctx.scale(dpr,dpr);ctx.fillStyle='#dedfd5';ctx.fillRect(0,0,w,h);const xs=[px,...catalog.flatMap(c=>[c.x-Number(c.row.size_m||840)/2,c.x+Number(c.row.size_m||840)/2])],zs=[pz,...catalog.flatMap(c=>[c.z-Number(c.row.size_m||840)/2,c.z+Number(c.row.size_m||840)/2])],minX=Math.min(...xs),maxX=Math.max(...xs),minZ=Math.min(...zs),maxZ=Math.max(...zs),s=Math.min((w-45)/Math.max(1,maxX-minX),(h-45)/Math.max(1,maxZ-minZ)),X=x=>w/2+(x-(minX+maxX)/2)*s,Z=z=>h/2+(z-(minZ+maxZ)/2)*s;
  for(const c of catalog){const m=Number(c.row.size_m||840),a=X(c.x-m/2),b=Z(c.z-m/2);ctx.fillStyle=c.status.includes('& indexiert')?'#78a68b':'#c6a469';ctx.fillRect(a,b,m*s,m*s);ctx.strokeStyle='#4b6455';ctx.strokeRect(a,b,m*s,m*s);ctx.beginPath();for(const p of c.details?.parcels||[]){if(!p.ring?.length)continue;for(let i=0;i<p.ring.length;i++){const v=p.ring[i],x=X(c.x+v[0]),z=Z(c.z+v[1]);i?ctx.lineTo(x,z):ctx.moveTo(x,z)}ctx.closePath()}ctx.strokeStyle='#3c534d88';ctx.lineWidth=.6;ctx.stroke();ctx.fillStyle='#23342c';ctx.font='11px system-ui';ctx.fillText(c.row.name,a,b-3)}
  if(chosen){ctx.beginPath();ctx.setLineDash([5,4]);ctx.moveTo(X(px),Z(pz));ctx.lineTo(X(chosen.x),Z(chosen.z));ctx.strokeStyle='#345345';ctx.lineWidth=1.5;ctx.stroke();ctx.setLineDash([])}ctx.beginPath();ctx.arc(X(px),Z(pz),5,0,Math.PI*2);ctx.fillStyle='#2163b9';ctx.fill();ctx.fillStyle='#23342c';ctx.fillText('N ↑',8,14);destination.textContent=chosen?chosen.row.name+' · '+(Math.hypot(px-chosen.x,pz-chosen.z)/1000).toFixed(2)+' km Luftlinie · '+chosen.status:'Blauer Punkt: deine Position. Wähle einen Ort als Reiseziel.'}
 function tick(dt){if(!active)return false;const t=Math.min(.075,dt/1000);let dx=jx+(keys.has('KeyD')||keys.has('ArrowRight')?1:0)-(keys.has('KeyA')||keys.has('ArrowLeft')?1:0),dz=jz+(keys.has('KeyS')||keys.has('ArrowDown')?1:0)-(keys.has('KeyW')||keys.has('ArrowUp')?1:0);if(!map.hidden)dx=dz=0;const len=Math.max(1,Math.hypot(dx,dz));dx/=len;dz/=len;const speed=speeds[mode]*(mode==='foot'&&(keys.has('ShiftLeft')||keys.has('ShiftRight'))?1.4:1),vx=(dx*Math.cos(yaw)+dz*Math.sin(yaw))*speed*t,vz=(-dx*Math.sin(yaw)+dz*Math.cos(yaw))*speed*t,n=Math.max(1,Math.ceil(Math.hypot(vx,vz)/.16));
  const beforeX=px,beforeZ=pz;
  function advance(mx,mz){
   if(!mx&&!mz)return false;
   const x=px+mx,z=pz+mz,nextSurface=surface(x,z),currentSurface=surface(px,pz);
   if(mode==='boat'?!nextSurface.water:nextSurface.water&&!nextSurface.bridge)return false;
   const nextHits=collisionCount(x,z);if(nextHits){const currentHits=collisionCount(px,pz);if(!currentHits||nextHits>=currentHits)return false}
   const next=nextSurface.y,cur=currentSurface.y,grade=mode==='foot'?2.0:1.55,step=mode==='foot'?.36:.32;
   if(mode!=='boat'){
    if(grounded&&next>cur+Math.max(step+.18,Math.hypot(mx,mz)*grade))return false;
    if(!grounded&&next>py+.25)return false;
    if(grounded&&next>py)py=next;
   }
   px=x;pz=z;return true
  }
  for(let i=0;i<n;i++){
   const x=vx/n,z=vz/n;
   if(advance(x,z))continue;
   let moved=false;for(const angle of [.35,-.35,.7,-.7,1.15,-1.15]){const a=Math.cos(angle),b=Math.sin(angle);if(advance(x*a-z*b,x*b+z*a)){moved=true;break}}
   if(!moved){if(Math.abs(x)>Math.abs(z)){if(!advance(x,0))advance(0,z)}else if(!advance(0,z))advance(x,0)}
  }
  if(Math.hypot(vx,vz)>.005&&Math.hypot(px-beforeX,pz-beforeZ)<.008){blockedFor+=t;if(blockedFor>.35&&!allowed(px,pz)){recover();blockedFor=0}}else blockedFor=0;
  const floor=surface(px,pz).y;
  if(mode!=='boat'){if(!grounded||py>floor+.03){vy-=12*t;py+=vy*t;if(py<=floor){py=floor;vy=0;grounded=true}else grounded=false}else py=floor}else{py=floor;vy=0;grounded=true}

  camera.position.set(px,py+eyes[mode],pz);camera.rotation.order='YXZ';camera.rotation.set(pitch,yaw,0);if(third){const d=mode==='carriage'?7:4.5;for(let s=.2;s<=d;s+=.2){const x=px+Math.sin(yaw)*s,z=pz+Math.cos(yaw)*s,y=py+eyes[mode]+s*.38;if(!clear(x,z,.22)||surface(x,z).y+.3>y)break;camera.position.set(x,y,z)}camera.lookAt(px,py+eyes[mode]*.75,pz);}controls.target.set(px-Math.sin(yaw)*10,py+eyes[mode],pz-Math.cos(yaw)*10);if(ride){ride.visible=mode!=='foot'||third;ride.position.set(px,py,pz);ride.rotation.y=yaw;const model=ride.userData.horseModel;if(model){const phase=performance.now()*.008,amount=Math.min(1,Math.hypot(dx,dz))*.45;for(const [name,sign] of [['LeftFrontUpLeg',1],['RightFrontUpLeg',-1],['LeftHindUpLeg',-1],['RightHindUpLeg',1]]){const leg=model.getObjectByName(name);if(leg)leg.rotation.x=Math.sin(phase)*amount*sign}}}
  if(++frame%12===0){refresh();drawMini();if(world){stream();buildLandscape()}if(!map.hidden)drawMap()}return true
 }
 return {get active(){return active},tick,exit,spawnAt,refreshBridges(){base.refresh();tileMapCache.delete(base)},dispose(){exit();events.abort();ui.remove();dispose(landscape);for(const t of tiles.slice(1))dispose(t.group)}};
}
