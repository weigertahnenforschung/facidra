import * as THREE from 'three';
import {regionsIndex,inRegion,updateBridges} from './historical-bridges.js?v=4';
import {historicalWalkways,historicalTerrainData,flattenHistoricalWater,terrain,terrainHeight,bridgeDeckHeight,waterSurfaceAt,loadHistoricalMaterialMaps,makeBuildings,historicalSpecials,makeCrops,repairHistoricalGeometry,prepareHistoricalShadowCasters} from './historical-scene.js?v=historical-symbols-68';
import {installHistoricalCombat} from './historical-combat.js?v=1';
import {createWorldBasemap} from './historical-world-map.js?v=1';
import {placeAsset} from './historical-catalog.js';

const clamp=THREE.MathUtils.clamp;
const icons={foot:'<circle cx="13" cy="4" r="2"/><path d="m8 21 3-7-2-4 4-3 3 5 4 1M9 10l-4 4m7 0 4 3 2 4"/>',horse:'<path d="m5 21 1-10 5-6 2-3 2 3 5 2-1 5-5-1-2 4 3 6M6 17h7"/>',carriage:'<path d="M3 16h18l-2-7-6-4-7 4-3 7Zm3 0V9m7-4v11"/><circle cx="7" cy="18" r="3"/><circle cx="18" cy="18" r="3"/>',boat:'<path d="M3 16h18l-4 5H7l-4-5Zm9-14v14M12 3 4 13h8m0-8 7 8h-7"/>'};
const gameIcons={play:'<path d="M7 8h10a4 4 0 0 1 4 3l1 5a2 2 0 0 1-3 2l-4-3H9l-4 3a2 2 0 0 1-3-2l1-5a4 4 0 0 1 4-3Z"/><path d="M6 12h4m-2-2v4m8-1h.01m3-2h.01"/>',exit:'<path d="M10 4H4v16h6m4-13 5 5-5 5m5-5H9"/>',world:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c-6 6-6 12 0 18 6-6 6-12 0-18Z"/>',map:'<path d="m3 5 6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16m6-14v16"/>',third:'<circle cx="12" cy="6" r="3"/><path d="M5 21v-3a7 7 0 0 1 14 0v3M2 9V3h5m15 6V3h-5"/>',first:'<path d="M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',jump:'<path d="M12 3 5 10h4v6h6v-6h4L12 3Z"/><path d="M7 19h10M9 22h6"/>',info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',close:'<path d="m6 6 12 12M18 6 6 18"/>'};
function gameIcon(button,name,label){button.title=label;button.setAttribute('aria-label',label);button.classList.add('hg-icon');button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+gameIcons[name]+'</svg>'}
const labels={foot:'Zu Fuß',horse:'Pferd',carriage:'Kutsche',boat:'Boot'};
const speeds={foot:4.2,horse:8,carriage:5.5,boat:4.5},sprint={foot:2.8,horse:2.7,carriage:2.8,boat:2.2},eyes={foot:1.75,horse:2.55,carriage:2.85,boat:1.35},radii={foot:.31,horse:.7,carriage:1.05,boat:.75};
function yTerrain(d,x,z){return terrainHeight(d,x,z)-d.minElevation}
function colliders(d,details){
 const out=[];for(const b of d.historical||[]){const r=b.outline?.length>=3?[b.outline]:(b.faces||[]).filter(f=>['roof','estimated-roof','masonry-top'].includes(f.kind)).map(f=>(f.rings?.[0]||[]).map(v=>[v[0],v[2]]));for(const ring of r)if(ring.length>=3)out.push({ring});if(!r.some(q=>q.length>=3)){const p=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);if(p.length){const xs=p.map(v=>v[0]),zs=p.map(v=>v[2]),a=Math.min(...xs),right=Math.max(...xs),c=Math.min(...zs),e=Math.max(...zs);out.push({ring:[[a,c],[right,c],[right,e],[a,e]]})}}}
 return regionsIndex(out);
}
function bridgeHeight(d,b,x,z){return bridgeDeckHeight(d,b,x,z)-d.minElevation}
function tileInfo(row,data,details,roads,water,group,x=0,z=0,y=0){const t={row,data,details,roads,water,group,x,z,y};t.building=colliders(data,details);const walls=[];for(const c of data.cemeteries||[]){const r=c.ring||[];let longest=0,gate=-1;for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],l=Math.hypot(b[0]-a[0],b[1]-a[1]);if(l>longest){longest=l;gate=i}}for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz);if(l<.15||[0,1].some(k=>Math.abs(a[k])>data.size/2-.5&&Math.abs(b[k])>data.size/2-.5&&Math.sign(a[k])===Math.sign(b[k])))continue;const nx=-dz/l*.32,nz=dx/l*.32,spans=i===gate&&l>4?[[0,.5-1/l],[.5+1/l,1]]:[[0,1]];for(const [u,v] of spans){const p=[a[0]+dx*u,a[1]+dz*u],q=[a[0]+dx*v,a[1]+dz*v];walls.push({ring:[[p[0]+nx,p[1]+nz],[q[0]+nx,q[1]+nz],[q[0]-nx,q[1]-nz],[p[0]-nx,p[1]-nz]]})}}}t.wall=regionsIndex(walls);t.road=regionsIndex(roads);t.wet=regionsIndex(data.flatWaterRegions||water);t.refresh=()=>{t.bridge=regionsIndex(data.bridges||[])};t.refresh();return t}
export function placeStatus(details,data){if(data?.coverage==='generated'||details?.coverage==='generated')return 'Generiert';if(data?.coverage==='indexed'||details?.coverage==='indexed'||details?.parcels?.some(p=>String(p.number??p.parcel_number??p.flurnummer??'').trim())||details?.parcels?.length&&details?.buildings?.some(b=>String(b.number??'').trim()))return 'Generiert & indexiert';return 'Generiert'}
function vehicle(mode){const g=new THREE.Group(),wood=new THREE.MeshStandardMaterial({color:0x62432b,roughness:.9}),dark=new THREE.MeshStandardMaterial({color:0x39251c}),leather=new THREE.MeshStandardMaterial({color:0x805b3b}),iron=new THREE.MeshStandardMaterial({color:0x322c25});
 const box=(x,y,z,w,h,d,m=wood)=>{const a=new THREE.Mesh(new THREE.BoxGeometry(w,h,d),m);a.position.set(x,y,z);g.add(a);return a};
 const ball=(x,y,z,w,h,d,m=leather)=>{const a=new THREE.Mesh(new THREE.SphereGeometry(1,10,7),m);a.position.set(x,y,z);a.scale.set(w,h,d);g.add(a);return a};
 const horse=(z)=>{const start=g.children.length;ball(0,1.05,z,.31,.4,.77);ball(0,1.48,z-.55,.22,.46,.24);ball(0,1.76,z-.83,.19,.23,.37);for(const x of [-.22,.22])for(const v of [-.48,.48])box(x,.45,z+v,.12,.8,.13,dark);for(const x of [-.1,.1])box(x,2.01,z-.73,.07,.19,.1,dark);box(0,1.04,z+.78,.10,.55,.12,dark);const fallback=g.children.slice(start);import('https://polyfork.dev/cdn/horse-base.mjs').then(({createAsset})=>{if(g.userData.disposed)return;const model=createAsset();model.position.z=z;model.rotation.y=Math.PI;model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true}});for(const o of fallback)o.visible=false;g.add(model);g.userData.horseModel=model;}).catch(()=>{});};

 if(mode==='horse')horse(-.42);
 if(mode==='carriage'){horse(-3);box(0,.82,.16,1.35,.17,2.1);box(0,1.28,.25,1.2,.30,.67);box(0,1.52,.62,1.2,.55,.12);for(const x of [-.78,.78])for(const z of [-.7,.85]){const wheel=new THREE.Mesh(new THREE.TorusGeometry(.48,.045,7,18),iron);wheel.rotation.y=Math.PI/2;wheel.position.set(x,.51,z);g.add(wheel);for(let n=0;n<6;n++){const a=n*Math.PI/3,p=box(x,.51,z,.04,.86,.04);p.rotation.x=a}}for(const x of [-.47,.47])box(x,.85,-1.7,.07,.07,2.5);}
 if(mode==='boat'){box(0,.1,0,1.15,.22,2.5);for(const x of [-.58,.58])box(x,.35,0,.13,.5,2.4);for(const z of [-1.25,1.25])box(0,.35,z,1.15,.5,.13);box(0,.43,.13,1.12,.10,.45);}
 // A visible player character in third person, including seated riders.
 const actor=new THREE.Group(),coat=new THREE.MeshStandardMaterial({color:0x5e6250,roughness:.96}),skin=new THREE.MeshStandardMaterial({color:0xc2a087,roughness:.95}),trousers=new THREE.MeshStandardMaterial({color:0x49443a,roughness:1}),hat=new THREE.MeshStandardMaterial({color:0x47372b,roughness:1});
 const part=(parent,geo,mat,x,y,z)=>{const mesh=new THREE.Mesh(geo,mat);mesh.position.set(x,y,z);parent.add(mesh);return mesh};
 const seated=mode!=='foot';actor.position.set(0,mode==='horse'?1.16:mode==='carriage'?.96:mode==='boat'?.30:0,mode==='carriage'?.25:mode==='horse'?-.10:0);
 const torso=part(actor,new THREE.CylinderGeometry(.18,.22,.58,10),coat,0,1.00,0);torso.scale.z=.72;
 part(actor,new THREE.SphereGeometry(.14,12,8),skin,0,1.44,0).scale.set(.91,1.10,.92);
 part(actor,new THREE.CylinderGeometry(.195,.195,.035,14),hat,0,1.55,0);part(actor,new THREE.CylinderGeometry(.115,.13,.105,12),hat,0,1.61,0);
 const limbs=[];for(const sign of [-1,1]){const leg=new THREE.Group();leg.position.set(sign*.095,.69,0);part(leg,new THREE.CylinderGeometry(.064,.078,.60,8),trousers,0,-.30,0);part(leg,new THREE.BoxGeometry(.145,.105,.25),dark,0,-.59,-.055);actor.add(leg);limbs.push(leg);
  const arm=new THREE.Group();arm.position.set(sign*.205,1.23,0);part(arm,new THREE.CylinderGeometry(.057,.071,.45,8),coat,0,-.225,0);part(arm,new THREE.SphereGeometry(.058,8,6),skin,0,-.47,0);actor.add(arm);limbs.push(arm);if(seated){leg.rotation.x=-1.1;arm.rotation.x=.45}}
 if(seated){actor.position.y-=.40;actor.scale.setScalar(.96)}actor.visible=false;g.add(actor);g.userData.actor=actor;g.userData.actorLimbs=limbs;
 return g;
}
function dispose(g){if(!g)return;g.userData.disposed=true;g.traverse(o=>{o.geometry?.dispose();if(o.material){for(const m of Array.isArray(o.material)?o.material:[o.material])m.dispose()}});g.removeFromParent()}
export function installHistoricalGame({row,places,data,details,roads,water,scene,camera,renderer,controls,container,onEnter,onExit,loadJson,loadTexture,onChange,onWorldChange,onWorldFocus,baseObjects=()=>[],crowdCollision=null,crowdCombat=null,setCrowdPlayer=null}){
 const base=tileInfo(row,data,details,roads,water,null),tiles=[base],pending=new Set(),failed=new Set(),catalog=places.map(p=>({row:p,x:(Number(p.longitude)-Number(row.longitude))*111320*Math.cos(Number(row.latitude)*Math.PI/180),z:(Number(row.latitude)-Number(p.latitude))*111320,status:p.slug===row.slug?placeStatus(details,data):'Generiert · Indexstatus lädt'})).filter(t=>Number.isFinite(t.x)&&Number.isFinite(t.z));
 const ui=document.createElement('div');ui.innerHTML='<style>.hg{position:absolute;z-index:8;pointer-events:none;inset:0}.hg button{pointer-events:auto;background:#fffef4ee;border:1px solid #d1d6ce;box-shadow:0 2px 8px #0002;min-height:38px;touch-action:none}.hg button[aria-pressed=true]{background:#263b32;color:white}.hg button:disabled{opacity:.4;cursor:not-allowed}.hg-top{position:absolute;right:12px;top:100px;display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:65%}.hg-bar{position:absolute;bottom:calc(44px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);display:flex;gap:6px;align-items:center}.hg-bar button{width:44px;height:44px;padding:8px}.hg-bar svg{width:24px;height:24px}.hg-note{position:absolute;bottom:calc(96px + env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);background:#23342cdd;color:white;padding:6px 10px;border-radius:6px;white-space:nowrap;max-width:90%;font:12px system-ui}.hg-aim{position:absolute;left:50%;top:50%;width:5px;height:5px;background:white;border-radius:50%;box-shadow:0 0 3px #000;transform:translate(-50%,-50%)}.hg-stick{pointer-events:auto;position:absolute;bottom:calc(108px + env(safe-area-inset-bottom));left:18px;width:104px;height:104px;border-radius:50%;border:1px solid #fff9;background:#ffffff25;touch-action:none}.hg-stick i{position:absolute;width:37px;height:37px;border-radius:50%;background:#fffd;left:33px;top:33px;pointer-events:none}.hg-jump{position:absolute;right:20px;bottom:calc(116px + env(safe-area-inset-bottom))}.hg-map{pointer-events:auto;position:absolute;inset:58px 12px 110px;background:#f8f6ef;border:1px solid #ccc;border-radius:10px;padding:10px;display:flex;flex-direction:column;max-width:680px;margin:auto;box-shadow:0 10px 40px #0005}.hg-map canvas{width:100%;height:100%;min-height:120px;object-fit:contain;touch-action:none}.hg-map p{margin:4px 0;color:#35473c}.hg-map select{margin:4px 0;padding:6px;font:inherit}.hg-map header{position:static;transform:none;color:inherit;text-shadow:none;text-align:left;display:flex;align-items:center;justify-content:space-between;pointer-events:auto}.hg-map header button{min-height:32px}.hg-map header strong{font-size:16px}@media(pointer:fine){.hg-stick,.hg-jump{display:none}}@media(max-width:700px){.hg-top{top:100px;right:8px;max-width:75%}.hg-top button{padding:7px}.hg-bar button{width:39px;height:39px}.hg-note{white-space:normal;text-align:center;width:max-content;max-width:90%;bottom:calc(90px + env(safe-area-inset-bottom))}.hg-map{bottom:135px}.hg-stick{width:88px;height:88px}.hg-stick i{left:25px;top:25px}}.hg-minimap{position:absolute;left:14px;bottom:calc(18px + env(safe-area-inset-bottom));width:146px;height:146px;padding:3px!important;overflow:hidden;border-radius:12px;background:#dfe3d2!important;pointer-events:auto}.hg-minimap canvas{display:block;width:100%;height:100%;border-radius:8px}.hg-minimap[hidden],.hg-map[hidden]{display:none!important}.hg-map canvas{flex:1;min-height:0;height:auto;cursor:crosshair;object-fit:fill}.hg-map [hidden]{display:none!important}@media(pointer:coarse){.hg-minimap{width:96px;height:96px;bottom:calc(218px + env(safe-area-inset-bottom));left:12px}}@media(max-height:500px) and (pointer:coarse){.hg-minimap{bottom:calc(130px + env(safe-area-inset-bottom));left:120px;width:78px;height:78px}}.hg-info{display:none!important}@media(pointer:coarse){.hg-info:not([hidden]){display:grid!important;place-items:center;position:absolute;top:calc(10px + env(safe-area-inset-top));left:calc(105px + env(safe-area-inset-left));width:36px;height:36px;padding:0;border-radius:50%;font-size:20px}.hg-note{display:none!important;top:calc(54px + env(safe-area-inset-top));bottom:auto;left:50%;max-width:85%;white-space:normal;text-align:center}.hg-note.hg-info-open:not([hidden]){display:block!important}.hg-minimap{top:calc(8px + env(safe-area-inset-top));bottom:auto;left:calc(8px + env(safe-area-inset-left));width:86px;height:86px}.hg-stick{bottom:calc(16px + env(safe-area-inset-bottom));left:calc(20px + env(safe-area-inset-left));width:100px;height:100px}.hg-stick i{left:31px;top:31px}.hg-jump{bottom:calc(28px + env(safe-area-inset-bottom));right:calc(18px + env(safe-area-inset-right));width:65px;height:65px;border-radius:50%;font-size:12px}.hg-bar{bottom:calc(10px + env(safe-area-inset-bottom));gap:4px}.hg-bar button{width:37px;height:37px;padding:6px;min-height:0}.hg-map{inset:calc(8px + env(safe-area-inset-top)) 8px calc(8px + env(safe-area-inset-bottom));max-height:none}}@media(pointer:coarse) and (orientation:portrait){.hg-bar{bottom:calc(128px + env(safe-area-inset-bottom))}}@media(pointer:coarse) and (max-height:500px){.hg-minimap{width:68px;height:68px;left:calc(8px + env(safe-area-inset-left));top:calc(8px + env(safe-area-inset-top))}.hg-info:not([hidden]){left:calc(83px + env(safe-area-inset-left))}.hg-stick{width:82px;height:82px}.hg-stick i{left:22px;top:22px}.hg-jump{width:56px;height:56px}.hg-bar button{width:34px;height:34px}}.hg .hg-icon{display:inline-grid;place-items:center;padding:7px}.hg-icon svg{width:22px;height:22px;display:block;pointer-events:none}.hg .hg-jump svg{width:31px;height:31px}.hg .hg-info svg{width:21px;height:21px}.hg-stick,.hg-jump,.hg-bar,.hg-minimap{touch-action:none}.hg-map header{left:auto;top:auto} @media(pointer:coarse){.hg .hg-jump{display:grid;place-items:center;padding:0}.hg-bar button{min-width:37px}.hg-bar{max-width:calc(100% - 24px)}} .hg-run{position:absolute;right:calc(18px + env(safe-area-inset-right));bottom:calc(102px + env(safe-area-inset-bottom));width:45px;height:34px;min-height:0!important;padding:0!important;border-radius:20px;font:bold 10px system-ui;letter-spacing:1px;touch-action:none}.hg-run[aria-pressed=true]{background:#263b32;color:#fff;border-color:#263b32}@media(pointer:fine){.hg-run{display:none}}@media(pointer:coarse) and (max-height:500px){.hg-run{bottom:calc(92px + env(safe-area-inset-bottom));width:42px;height:31px}} </style><div class="hg"><div class="hg-top"><button data-game>Game Mode</button><button data-world hidden>Open World</button><button data-map hidden>Karte</button></div><div class="hg-aim" hidden></div><div class="hg-note" hidden></div><div class="hg-bar" hidden></div><div class="hg-stick" hidden><i></i></div><button class="hg-jump" hidden>Springen</button><button class="hg-run" type="button" aria-label="RUN" aria-pressed="false" title="Schnell bewegen ein- und ausschalten" hidden>RUN</button><button class="hg-minimap" hidden aria-label="Karte vergrößern" title="Karte vergrößern"><canvas></canvas></button><section class="hg-map" hidden><header><strong data-map-heading>Open World · historische Flächen</strong><button data-close>×</button></header><p data-map-description>Grün: generiert & indexiert · Ocker: generiert · Grau: nicht rekonstruiert</p><canvas></canvas><select aria-label="Reiseziel"></select><p data-destination></p></section></div>';
 container.append(ui);const q=s=>ui.querySelector(s),btn=q('[data-game]'),worldBtn=q('[data-world]'),mapBtn=q('[data-map]'),bar=q('.hg-bar'),note=q('.hg-note'),aim=q('.hg-aim'),stick=q('.hg-stick'),jumpBtn=q('.hg-jump'),runBtn=q('.hg-run'),map=q('.hg-map'),mapCanvas=q('.hg-map canvas'),select=q('select'),destination=q('[data-destination]'),mini=q('.hg-minimap'),miniCanvas=q('.hg-minimap canvas'),mapHeading=q('[data-map-heading]'),mapDescription=q('[data-map-description]');
 gameIcon(btn,'play','Game Mode');gameIcon(worldBtn,'world','Open World');gameIcon(mapBtn,'map','Karte');gameIcon(jumpBtn,'jump','Springen');gameIcon(q('[data-close]'),'close','Karte schließen');
 const info=document.createElement('button');info.className='hg-info';gameIcon(info,'info','Spielinformationen');info.hidden=true;q('.hg').append(info);info.onclick=()=>{const open=note.classList.toggle('hg-info-open');document.body.classList.toggle('game-info-open',open);info.setAttribute('aria-expanded',String(open))};
 const standalone=new URLSearchParams(location.search).get('embed')!=='1';worldBtn.hidden=!standalone;
 let worldSaved=null,worldMap=null,lastOverview=0,worldFocus=null,baseVisible=true,active=false,world=false,mode='carriage',yaw=0,bodyYaw=0,pitch=0,px=0,pz=0,py=0,vy=0,grounded=true,ride=null,look=null,lookX=0,lookY=0,joy=null,joyTouchId=null,jx=0,jz=0,chosen=null,landscape=null,lastPatch=null,frame=0,requestMap=false,parked=null;
 const keys=new Set(),canvas=renderer.domElement,old={};let third=false,runLocked=false,cameraDistance=0,zoomScale=1,zoomCurrent=1,blockedFor=0,impactSlowUntil=0,mapMode='world',localMapView=null,localTransform=null,vehiclePitch=0,vehicleRoll=0;const tileMapCache=new WeakMap(),lookTouches=new Map();let lookPinch=0;
 const perspective=document.createElement('button');perspective.className='hg-perspective';gameIcon(perspective,'third','Third Person');perspective.hidden=true;ui.querySelector('.hg-top').append(perspective);
 perspective.onclick=()=>{resetLook();lookTouches.clear();lookPinch=0;third=!third;cameraDistance=0;gameIcon(perspective,third?'first':'third',third?'First Person':'Third Person');};
 const events=new AbortController(),opt={signal:events.signal};const buttons={};
 for(const m of Object.keys(icons)){const el=document.createElement('button');el.title=labels[m];el.setAttribute('aria-label',labels[m]);el.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+icons[m]+'</svg>';el.onclick=()=>switchMode(m);bar.append(el);buttons[m]=el}
 const tileAt=(x,z)=>tiles.find(t=>Math.abs(x-t.x)<=t.data.size/2&&Math.abs(z-t.z)<=t.data.size/2);
 const combat=installHistoricalCombat({container:q('.hg'),bar,scene,camera,pose:()=>active&&map.hidden?{x:px,y:py,z:pz,eye:eyes[mode],yaw,pitch,third,distance:cameraDistance}:null,surface,blocked:(x,z)=>{const t=tileAt(x,z);return !!(t&&(t.building(x-t.x,z-t.z)||t.wall(x-t.x,z-t.z)))},onCombat:crowdCombat,onChange});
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

 function makeRide(){dispose(ride);ride=vehicle(mode);vehiclePitch=vehicleRoll=0;scene.add(ride)}
 function switchMode(m){if(!active||m===mode)return;let p;if(m==='foot'&&(mode==='carriage'||mode==='horse')){for(const side of [1,-1]){const off=mode==='carriage'?2.2:1.55;p=nearest(px+Math.cos(bodyYaw)*off*side,pz-Math.sin(bodyYaw)*off*side,m,1);if(p)break}}else p=nearest(px,pz,m,m==='boat'?4:mode==='boat'?5:2);if(!p)return;dispose(parked);parked=null;if(m==='foot'&&mode!=='foot'){parked=ride;ride=null;parked.visible=true;if(parked.userData.actor)parked.userData.actor.visible=false}mode=m;bodyYaw=yaw;[px,pz]=p;py=surface(px,pz).y;vy=0;grounded=true;blockedFor=0;makeRide();refresh()}
 function refresh(){for(const [m,b] of Object.entries(buttons)){b.setAttribute('aria-pressed',String(m===mode));b.hidden=m==='boat'&&mode!=='boat'&&!nearWater()}jumpBtn.disabled=mode==='boat';const t=tileAt(px,pz);note.textContent=labels[mode]+' · '+(t?t.row.name+' · '+placeStatus(t.details,t.data):'Nicht rekonstruiertes Gelände')+(chosen?' · '+Math.round(Math.hypot(px-chosen.x,pz-chosen.z))+' m bis '+chosen.row.name:'');note.title='WASD / Joystick: bewegen und lenken · Ziehen: umsehen · Mausrad / Pinch: Third-Person-Zoom · Leertaste: springen'}
 function spawn(){const h=data.size/2;let best=null;for(let z=-h+3;z<h-3;z+=3)for(let x=-h+3;x<h-3;x+=3){if(!base.road(x,z)||!allowed(x,z,'carriage'))continue;const edge=h-Math.max(Math.abs(x),Math.abs(z)),score=edge+Math.hypot(x,z)*.005;if(!best||score<best[0])best=[score,x,z]}let p=best?[best[1],best[2]]:nearest(0,0,'carriage',Math.min(h,50));if(!p){mode='foot';p=nearest(0,0,'foot',h)}if(!p)return false;[px,pz]=p;py=surface(px,pz).y;yaw=bodyYaw=Math.atan2(px,pz);pitch=0;vy=0;grounded=true;blockedFor=0;return true}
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
  if(target&&Math.hypot(target.x-px,target.z-pz)>.6)yaw=Math.atan2(px-target.x,pz-target.z);bodyYaw=yaw;
  resetInputs();map.hidden=true;
 }
 function enter(target=null){
  if(active)return target?spawnAt(target):true;
  if(world&&!target){const t=tileAt(controls.target.x,controls.target.z);if(t)target={x:controls.target.x,z:controls.target.z,road:true};else return false;}
  if(target){const p=chooseSpawn(target);if(!p)return false;placePlayer(p,target)}else{mode='carriage';if(!spawn()){note.hidden=false;note.textContent='Kein sicherer Startpunkt gefunden.';return false}}
  resetInputs();active=true;combat.setActive(true);setRun(false);cameraDistance=0;zoomScale=zoomCurrent=1;perspective.hidden=false;old.pos=camera.position.clone();old.quat=camera.quaternion.clone();old.target=controls.target.clone();old.near=camera.near;old.fov=camera.fov;onEnter?.();controls.enabled=false;camera.near=.08;camera.fov=65;camera.updateProjectionMatrix();gameIcon(btn,'exit','Game Mode beenden');btn.setAttribute('aria-pressed','true');bar.hidden=note.hidden=aim.hidden=stick.hidden=jumpBtn.hidden=runBtn.hidden=mini.hidden=info.hidden=false;worldMap?.setVisible(false);if(world){stream();buildLandscape(true)}makeRide();refresh();drawMini();return true;
 }
 function spawnAt(target){if(!active)return enter(target);const p=chooseSpawn(target);if(!p)return false;placePlayer(p,target);makeRide();refresh();drawMini();if(world){stream();buildLandscape(true)}onChange?.();return true}

 function exit(){if(!active)return;setCrowdPlayer?.(null);active=false;combat.setActive(false);setRun(false);cameraDistance=0;perspective.hidden=true;resetInputs();document.exitPointerLock?.();dispose(ride);dispose(parked);ride=parked=null;camera.position.copy(old.pos);camera.quaternion.copy(old.quat);controls.target.copy(old.target);camera.near=old.near;camera.fov=old.fov;camera.updateProjectionMatrix();controls.enabled=true;controls.update();gameIcon(btn,'play','Game Mode');btn.setAttribute('aria-pressed','false');bar.hidden=note.hidden=aim.hidden=stick.hidden=jumpBtn.hidden=runBtn.hidden=mini.hidden=info.hidden=true;note.classList.remove('hg-info-open');document.body.classList.remove('game-info-open');map.hidden=true;dispose(landscape);landscape=null;lastPatch=null;onExit?.();if(world){worldMap?.setVisible(true);overviewTick(true)}}
 btn.onclick=()=>active?exit():enter();
 function setBaseVisible(visible){baseVisible=visible;for(const o of baseObjects())if(o)o.visible=visible}
 const worldReach=Math.max(data.size*8,...catalog.map(c=>Math.hypot(c.x,c.z)+Number(c.row.size_m||840)*2));
 function enableWorld(){
  if(!world){if(active)exit();world=true;worldSaved={position:camera.position.clone(),target:controls.target.clone(),maxDistance:controls.maxDistance,far:camera.far,near:camera.near,zoom:controls.enableZoom,screenPan:controls.screenSpacePanning,mouse:{...controls.mouseButtons},touch:{...controls.touches},fogNear:scene.fog?.near,fogFar:scene.fog?.far};controls.maxDistance=worldReach*1.6;camera.far=worldReach*4;camera.near=Math.max(.15,camera.position.distanceTo(controls.target)/50000);camera.updateProjectionMatrix();controls.enableZoom=true;controls.screenSpacePanning=false;controls.mouseButtons.LEFT=THREE.MOUSE.PAN;controls.mouseButtons.RIGHT=THREE.MOUSE.ROTATE;controls.touches.ONE=THREE.TOUCH.PAN;controls.touches.TWO=THREE.TOUCH.DOLLY_PAN;worldBtn.setAttribute('aria-pressed','true');mapBtn.hidden=false;worldMap??=createWorldBasemap({row,catalog,scene,camera,controls,onChange});worldMap.setVisible(true);onWorldChange?.(true);const xs=catalog.map(c=>c.x),zs=catalog.map(c=>c.z);if(xs.length>1){const x=(Math.min(...xs)+Math.max(...xs))/2,z=(Math.min(...zs)+Math.max(...zs))/2,span=Math.max(1500,Math.hypot(Math.max(...xs)-Math.min(...xs),Math.max(...zs)-Math.min(...zs))),distance=Math.min(controls.maxDistance,span/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov*.5))*Math.min(1,camera.aspect))*1.18);controls.target.set(x,0,z);camera.position.copy(controls.target).add(new THREE.Vector3(0,.92,.39).normalize().multiplyScalar(distance));controls.update()}overviewTick(true);
  }else{if(active)exit();world=false;worldBtn.setAttribute('aria-pressed','false');mapBtn.hidden=true;map.hidden=true;worldMap?.setVisible(false);dispose(landscape);landscape=null;lastPatch=null;for(const t of tiles.slice(1))t.group.visible=false;setBaseVisible(true);const s=worldSaved;if(s){camera.position.copy(s.position);controls.target.copy(s.target);controls.maxDistance=s.maxDistance;controls.enableZoom=s.zoom;controls.screenSpacePanning=s.screenPan;Object.assign(controls.mouseButtons,s.mouse);Object.assign(controls.touches,s.touch);camera.far=s.far;camera.near=s.near;camera.updateProjectionMatrix();if(scene.fog){scene.fog.near=s.fogNear;scene.fog.far=s.fogFar;}controls.update();}worldSaved=null;worldFocus=null;onWorldFocus?.(base);onWorldChange?.(false);onChange?.()}
 }
 worldBtn.onclick=enableWorld;mapBtn.onclick=()=>{if(!world)return;if(!map.hidden&&mapMode==='world'){map.hidden=true;return}openGameMap('world');loadMap()};mini.onclick=()=>{if(!map.hidden&&mapMode==='local'){map.hidden=true;return}openGameMap('local')};
 q('[data-close]').onclick=()=>map.hidden=true;
 function setRun(value){runLocked=!!value;runBtn.setAttribute('aria-pressed',String(runLocked))}
 function jump(){if(!active||mode==='boat'||!map.hidden)return;if(grounded){vy=mode==='carriage'?5.8:mode==='horse'?6.1:5.1;grounded=false}}
 // Touch controls act on their own pointer without releasing the movement stick.
 function touchAction(button,handler){button.addEventListener('pointerdown',e=>{if(!active||e.button>0)return;e.preventDefault();e.stopPropagation();handler()});button.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();if(e.detail===0&&!e.pointerType)handler()})}
 touchAction(jumpBtn,jump);touchAction(runBtn,()=>setRun(!runLocked));
 const keyHandler=(e,down)=>{if(!active)return;if((['INPUT','SELECT','TEXTAREA'].includes(e.target?.tagName)||e.target?.isContentEditable)&&(down||!keys.has(e.code)))return;const k=e.code;if(k==='Escape'&&down){if(!map.hidden)map.hidden=true;else exit();return}if(!['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space','ShiftLeft','ShiftRight','KeyF'].includes(k))return;e.preventDefault();e.stopImmediatePropagation();if(down){keys.add(k);if(k==='Space'&&!e.repeat)jump();if(k==='KeyF'&&!e.repeat)combat.use()}else keys.delete(k)};
 window.addEventListener('keydown',e=>keyHandler(e,true),{...opt,capture:true});window.addEventListener('keyup',e=>keyHandler(e,false),{...opt,capture:true});window.addEventListener('blur',resetInputs,opt);window.addEventListener('pagehide',resetInputs,opt);window.addEventListener('orientationchange',resetInputs,opt);document.addEventListener('visibilitychange',()=>{if(document.hidden)resetInputs()},opt);
 // The desired follow distance is separate from the collision-limited camera.
 function zoomThird(delta){if(active&&third&&map.hidden)zoomScale=clamp(zoomScale*Math.exp(delta),.70,1.65)}
 function pinchDistance(){const [a,b]=lookTouches.values();return a&&b?Math.hypot(a.x-b.x,a.y-b.y):0}
 canvas.addEventListener('wheel',e=>{if(!active)return;e.preventDefault();e.stopImmediatePropagation();const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);zoomThird(clamp(delta,-160,160)*.0025)},{...opt,capture:true,passive:false});
 canvas.addEventListener('pointerdown',e=>{if(!active)return;e.preventDefault();e.stopImmediatePropagation();if(!map.hidden)return;
  if(third&&e.pointerType==='touch'){lookTouches.set(e.pointerId,{x:e.clientX,y:e.clientY});lookPinch=pinchDistance();try{canvas.setPointerCapture?.(e.pointerId)}catch{}}
  if(look===null){look=e.pointerId;lookX=e.clientX;lookY=e.clientY;try{canvas.setPointerCapture?.(e.pointerId)}catch{}}
 },{...opt,capture:true});
 canvas.addEventListener('pointermove',e=>{if(!active)return;e.stopImmediatePropagation();if(lookTouches.has(e.pointerId)){lookTouches.set(e.pointerId,{x:e.clientX,y:e.clientY});if(lookTouches.size>=2){const d=pinchDistance();if(d>0&&lookPinch>0)zoomThird(Math.log(lookPinch/d));lookPinch=d;return}}
  if(look===e.pointerId||document.pointerLockElement===canvas){const dx=e.clientX-lookX,dy=e.clientY-lookY;lookX=e.clientX;lookY=e.clientY;yaw-=dx*.003;pitch=clamp(pitch-dy*.003,-1.35,1.35)}
 },{...opt,capture:true});
 function releaseLookPointer(id){
  const tracked=lookTouches.delete(id);
  if(look===id)resetLook(id);
  if(tracked){lookPinch=pinchDistance();if(lookTouches.size===1){const [next,p]=lookTouches.entries().next().value;look=next;lookX=p.x;lookY=p.y}}
 }
 for(const type of ['pointerup','pointercancel','lostpointercapture','click','dblclick','contextmenu'])canvas.addEventListener(type,e=>{if(!active)return;if(type==='pointerup'||type==='pointercancel'||type==='lostpointercapture')releaseLookPointer(e.pointerId);e.preventDefault();e.stopImmediatePropagation()},{...opt,capture:true,passive:false});
 // The joystick owns exactly one pointer. Always clear both its value and visual knob.
 function resetJoystick(id=null){
  if(id!==null&&joy!==id)return;
  const previous=joy;joy=null;joyTouchId=null;jx=jz=0;stick.firstElementChild.style.transform='';
  if(previous!==null){try{if(stick.hasPointerCapture?.(previous))stick.releasePointerCapture(previous)}catch{}}
 }
 function resetLook(id=null){if(id!==null&&look!==id)return;const previous=look;look=null;if(previous!==null){try{if(canvas.hasPointerCapture?.(previous))canvas.releasePointerCapture(previous)}catch{}}}
 function resetInputs(){keys.clear();resetJoystick();const touches=[...lookTouches.keys()];lookTouches.clear();lookPinch=0;resetLook();for(const id of touches){try{if(canvas.hasPointerCapture?.(id))canvas.releasePointerCapture(id)}catch{}}}
 function joyMove(e){const r=stick.getBoundingClientRect();if(!r.width||!r.height){resetJoystick();return}const dx=(e.clientX-r.left-r.width/2)/(r.width*.34),dz=(e.clientY-r.top-r.height/2)/(r.height*.34),l=Math.max(1,Math.hypot(dx,dz));jx=dx/l;jz=dz/l;stick.firstElementChild.style.transform='translate('+jx*r.width*.30+'px,'+jz*r.height*.30+'px)'}
 stick.addEventListener('pointerdown',e=>{if(!active||!map.hidden||e.button>0)return;e.preventDefault();e.stopPropagation();if(joy!==null&&joy!==e.pointerId)resetJoystick();joy=e.pointerId;try{stick.setPointerCapture(joy)}catch{}joyMove(e)},opt);
 // Window-level handlers also work when capture fails or the finger leaves the control.
 window.addEventListener('pointermove',e=>{if(joy!==e.pointerId)return;if(!active||!map.hidden||(e.pointerType==='mouse'&&e.buttons===0)){resetJoystick(e.pointerId);return}e.preventDefault();e.stopPropagation();joyMove(e)},{...opt,capture:true,passive:false});
 for(const type of ['pointerup','pointercancel'])window.addEventListener(type,e=>{if(joy===e.pointerId)resetJoystick(e.pointerId);if(look===e.pointerId||lookTouches.has(e.pointerId))releaseLookPointer(e.pointerId)},{...opt,capture:true});
 stick.addEventListener('lostpointercapture',e=>resetJoystick(e.pointerId),opt);
 window.addEventListener('pointerout',e=>{if(e.relatedTarget===null){if(joy===e.pointerId&&!stick.hasPointerCapture?.(e.pointerId))resetJoystick(e.pointerId);if(look===e.pointerId&&!canvas.hasPointerCapture?.(e.pointerId))resetLook(e.pointerId)}},opt);
 // Safari can send touch cancellation without a matching pointer event. Do not
 // release the movement stick when a second finger (look/jump/run) is lifted.
 stick.addEventListener('touchstart',e=>{if(joy!==null&&e.changedTouches.length)joyTouchId=e.changedTouches[e.changedTouches.length-1].identifier},{...opt,passive:true});
 for(const type of ['touchend','touchcancel'])window.addEventListener(type,e=>{if(joy===null)return;if(!e.touches.length||(joyTouchId!==null&&Array.from(e.changedTouches).some(t=>t.identifier===joyTouchId)))resetJoystick()},{...opt,capture:true,passive:true});
 function buildLandscape(force=false){if(!world)return;const cx=Math.round(px/160)*160,cz=Math.round(pz/160)*160;if(!force&&lastPatch?.[0]===cx&&lastPatch?.[1]===cz)return;lastPatch=[cx,cz];dispose(landscape);
  const reach=1600,xx=new Set([cx-reach,cx+reach]),zz=new Set([cz-reach,cz+reach]);for(let i=-reach;i<=reach;i+=40){xx.add(cx+i);zz.add(cz+i)}for(const t of tiles){const h=t.data.size/2;for(const a of [t.x-h,t.x+h])if(Math.abs(a-cx)<reach)xx.add(a);for(const a of [t.z-h,t.z+h])if(Math.abs(a-cz)<reach)zz.add(a)}
  const xs=[...xx].sort((a,b)=>a-b),zs=[...zz].sort((a,b)=>a-b),vertices=[],indices=[];for(const z of zs)for(const x of xs)vertices.push(x,fallback(x,z)-.025,z);for(let j=0;j<zs.length-1;j++)for(let i=0;i<xs.length-1;i++){if(tileAt((xs[i]+xs[i+1])/2,(zs[j]+zs[j+1])/2))continue;const a=j*xs.length+i,b=a+1,c=a+xs.length,d=c+1;indices.push(a,c,b,b,c,d)}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));g.setIndex(indices);g.computeVertexNormals();landscape=new THREE.Mesh(g,new THREE.MeshStandardMaterial({color:0x858d64,roughness:1}));landscape.receiveShadow=true;scene.add(landscape)
 }
 async function loadTile(c){if(pending.has(c.row.slug)||failed.has(c.row.slug)||tiles.some(t=>t.row.slug===c.row.slug))return;pending.add(c.row.slug);try{const p=c.row,[raw,g,r,v,d]=await Promise.all([loadJson(placeAsset(p,'scene.json')),loadTexture(placeAsset(p,'ground.webp')),loadTexture(placeAsset(p,'roof.webp')),loadJson(placeAsset(p,'vectors.geojson')).catch(()=>null),loadJson(placeAsset(p,'details.json')).catch(()=>null)]),model=historicalTerrainData(raw,d),rs=historicalWalkways(model,v),ws=historicalWalkways(model,v,'water');model.bridges=updateBridges(model,rs,ws);flattenHistoricalWater(model,ws);const group=new THREE.Group(),y=model.minElevation-data.minElevation;group.position.set(c.x,y,c.z);const materials=await loadHistoricalMaterialMaps();model.vegetationRegions={fields:historicalWalkways(model,v,'field'),grass:historicalWalkways(model,v,'grass'),yards:historicalWalkways(model,v,'yard'),roads:rs,forest:historicalWalkways(model,v,'forest')};group.add(terrain(model,g,d,materials),makeBuildings(model,model.historical,r,materials),historicalSpecials(model,g,r,materials));const vegetation=makeCrops(model,d);
 // Keep complete historical buildings and terrain; never discard individual roof pixels at tile borders.
 if(vegetation)group.add(vegetation.group);repairHistoricalGeometry(group);prepareHistoricalShadowCasters(group);scene.add(group);group.visible=false;const t=tileInfo(p,model,d,rs,ws,group,c.x,c.z,y);t.vegetation=vegetation;t.textures=[g,r];t.lastUsed=performance.now();tiles.push(t);c.status=placeStatus(d,model);c.details=d;if(world){if(active){stream();buildLandscape(true)}else overviewTick(true)}onChange?.();if(!map.hidden)drawMap()}catch(e){failed.add(c.row.slug);console.warn('Open world tile unavailable',c.row.slug,e)}finally{pending.delete(c.row.slug)}}
 function stream(x=px,z=pz,distance=0){
  const overview=!active,near=overview?distance<2300:true,radius=overview?Math.max(650,distance*.9):1500;
  const ranked=catalog.map(c=>({c,d:Math.hypot(x-c.x,z-c.z)-Number(c.row.size_m||840)*.55})).sort((a,b)=>a.d-b.d);
  const desired=near?ranked.filter(p=>p.d<radius).slice(0,3).map(p=>p.c.row.slug):[];
  let changed=false;
  for(const t of tiles){const show=world&&desired.includes(t.row.slug);if(t===base){if(baseVisible!==show){setBaseVisible(show);changed=true}}else{if(t.group.visible!==show){t.group.visible=show;changed=true}if(show)t.lastUsed=performance.now()}}
  for(const p of ranked){if(!desired.includes(p.c.row.slug)||pending.size>=1)continue;loadTile(p.c)}
  const dormant=tiles.slice(1).filter(t=>!t.group.visible).sort((a,b)=>b.lastUsed-a.lastUsed);for(const t of dormant.slice(2)){t.vegetation?.dispose();dispose(t.group);for(const tex of t.textures||[])tex?.dispose();tiles.splice(tiles.indexOf(t),1)}
  const focus=tiles.filter(t=>t===base?baseVisible:t.group.visible).sort((a,b)=>Math.hypot(x-a.x,z-a.z)-Math.hypot(x-b.x,z-b.z))[0];if(focus&&worldFocus!==focus){worldFocus=focus;onWorldFocus?.(focus)}
  if(changed)onChange?.();
 }
 function overviewTick(force=false){if(!world||active)return false;const now=performance.now();if(!force&&now-lastOverview<160)return false;lastOverview=now;const target=controls.target,distance=camera.position.distanceTo(target);if(Math.abs(target.x)>worldReach*1.5||Math.abs(target.z)>worldReach*1.5){const x=clamp(target.x,-worldReach*1.5,worldReach*1.5),z=clamp(target.z,-worldReach*1.5,worldReach*1.5);camera.position.x+=x-target.x;camera.position.z+=z-target.z;target.x=x;target.z=z}
  const near=Math.max(.15,distance/50000);if(Math.abs(camera.near-near)>.03){camera.near=near;camera.updateProjectionMatrix()}
  if(scene.fog){scene.fog.near=Math.max(worldSaved.fogNear,distance*2.5,1500);scene.fog.far=Math.max(worldSaved.fogFar,worldReach*3,distance*8)}
  stream(target.x,target.z,distance);const tile=tileAt(target.x,target.z);if(tile&&distance<1500){const y=yTerrain(tile.data,target.x-tile.x,target.z-tile.z)+tile.y,shift=y-target.y;if(Math.abs(shift)>1){const move=shift*.35;target.y+=move;camera.position.y+=move}}worldMap?.update(tiles.filter(t=>t===base?baseVisible:t.group.visible).map(t=>t.row.slug));return true
 }
 async function loadMap(){if(requestMap)return;requestMap=true;for(const c of catalog){const o=document.createElement('option');o.value=c.row.slug;o.textContent=c.row.name+' · '+c.status;select.append(o)}const empty=document.createElement('option');empty.value='';empty.textContent='Reiseziel wählen';select.prepend(empty);select.value='';select.onchange=()=>{chosen=catalog.find(c=>c.row.slug===select.value)||null;if(chosen&&world&&!active){const offset=camera.position.clone().sub(controls.target).setLength(Math.max(350,Number(chosen.row.size_m||840)*1.25));controls.target.set(chosen.x,0,chosen.z);camera.position.copy(controls.target).add(offset);controls.update();map.hidden=true;overviewTick(true);onChange?.()}drawMap()};drawMap();}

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
  const x=X(px),z=Z(pz);ctx.save();ctx.translate(x,z);ctx.rotate(-bodyYaw);ctx.beginPath();ctx.moveTo(0,-10);ctx.lineTo(5.5,6);ctx.lineTo(0,3);ctx.lineTo(-5.5,6);ctx.closePath();ctx.fillStyle='#245fb5';ctx.strokeStyle='white';ctx.lineWidth=1.6;ctx.fill();ctx.stroke();ctx.restore();
  ctx.fillStyle='#273b31';ctx.font=(miniature?'bold 11px':'bold 13px')+' system-ui';ctx.fillText('N ↑',7,15);
  const meters=miniature?25:Math.max(10,Math.round(view.span/5/10)*10),length=meters*scale;ctx.strokeStyle='#34473a';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(8,h-12);ctx.lineTo(8+length,h-12);ctx.stroke();ctx.font='10px system-ui';ctx.fillText(meters+' m',8,h-16);
  return {x:view.x,z:view.z,scale,w,h};
 }
 function drawMini(){if(!active||mini.hidden)return;drawLocal(miniCanvas,{x:px,z:pz,span:165},true)}
 function openGameMap(kind){
  mapMode=kind;map.hidden=false;resetInputs();mapHeading.textContent=kind==='local'?'Karte':'Open World · historische Flächen';mapDescription.textContent=kind==='local'?'Tippe auf einen Ort, um dich dort hinzustellen.':'Grün: generiert & indexiert · Ocker: generiert · Grau: nicht rekonstruiert';select.hidden=kind==='local';
  if(kind==='local'){const t=tileAt(px,pz);localMapView=t?{x:t.x,z:t.z,span:t.data.size*1.08}:{x:px,z:pz,span:850};destination.textContent='Blauer Pfeil: deine Position und Blickrichtung.'}
  drawMap();
 }
 function drawMap(){if(map.hidden)return;if(mapMode==='local'){localTransform=drawLocal(mapCanvas,localMapView);return}drawWorldMap()}
 mapCanvas.addEventListener('click',e=>{if(mapMode!=='local'||!active||!localTransform)return;const r=mapCanvas.getBoundingClientRect(),t=localTransform,x=t.x+((e.clientX-r.left)*t.w/r.width-t.w/2)/t.scale,z=t.z+((e.clientY-r.top)*t.h/r.height-t.h/2)/t.scale;if(!spawnAt({x,z,road:false})){destination.textContent='Kein sicherer Standort an dieser Stelle.'}},opt);
 function drawWorldMap(){if(map.hidden)return;const w=Math.max(250,mapCanvas.clientWidth),h=Math.max(120,mapCanvas.clientHeight),dpr=Math.min(2,devicePixelRatio);mapCanvas.width=w*dpr;mapCanvas.height=h*dpr;const ctx=mapCanvas.getContext('2d');ctx.scale(dpr,dpr);ctx.fillStyle='#dedfd5';ctx.fillRect(0,0,w,h);const xs=[px,...catalog.flatMap(c=>[c.x-Number(c.row.size_m||840)/2,c.x+Number(c.row.size_m||840)/2])],zs=[pz,...catalog.flatMap(c=>[c.z-Number(c.row.size_m||840)/2,c.z+Number(c.row.size_m||840)/2])],minX=Math.min(...xs),maxX=Math.max(...xs),minZ=Math.min(...zs),maxZ=Math.max(...zs),s=Math.min((w-45)/Math.max(1,maxX-minX),(h-45)/Math.max(1,maxZ-minZ)),X=x=>w/2+(x-(minX+maxX)/2)*s,Z=z=>h/2+(z-(minZ+maxZ)/2)*s;
  for(const c of catalog){const m=Number(c.row.size_m||840),a=X(c.x-m/2),b=Z(c.z-m/2);ctx.fillStyle=c.status.includes('& indexiert')?'#78a68b':'#c6a469';ctx.fillRect(a,b,m*s,m*s);ctx.strokeStyle='#4b6455';ctx.strokeRect(a,b,m*s,m*s);ctx.beginPath();for(const p of c.details?.parcels||[]){if(!p.ring?.length)continue;for(let i=0;i<p.ring.length;i++){const v=p.ring[i],x=X(c.x+v[0]),z=Z(c.z+v[1]);i?ctx.lineTo(x,z):ctx.moveTo(x,z)}ctx.closePath()}ctx.strokeStyle='#3c534d88';ctx.lineWidth=.6;ctx.stroke();ctx.fillStyle='#23342c';ctx.font='11px system-ui';ctx.fillText(c.row.name,a,b-3)}
  if(chosen){ctx.beginPath();ctx.setLineDash([5,4]);ctx.moveTo(X(px),Z(pz));ctx.lineTo(X(chosen.x),Z(chosen.z));ctx.strokeStyle='#345345';ctx.lineWidth=1.5;ctx.stroke();ctx.setLineDash([])}ctx.beginPath();ctx.arc(X(px),Z(pz),5,0,Math.PI*2);ctx.fillStyle='#2163b9';ctx.fill();ctx.fillStyle='#23342c';ctx.fillText('N ↑',8,14);destination.textContent=chosen?chosen.row.name+' · '+(Math.hypot(px-chosen.x,pz-chosen.z)/1000).toFixed(2)+' km Luftlinie · '+chosen.status:'Blauer Punkt: deine Position. Wähle einen Ort als Reiseziel.'}
 let stridePhase=0;
 function tick(dt){if(!active)return overviewTick();setCrowdPlayer?.({x:px,z:pz,y:py,mode,yaw:bodyYaw});const t=Math.min(.075,dt/1000);let dx=jx+(keys.has('KeyD')||keys.has('ArrowRight')?1:0)-(keys.has('KeyA')||keys.has('ArrowLeft')?1:0),dz=jz+(keys.has('KeyS')||keys.has('ArrowDown')?1:0)-(keys.has('KeyW')||keys.has('ArrowUp')?1:0);if(!map.hidden)dx=dz=0;const len=Math.max(1,Math.hypot(dx,dz));dx/=len;dz/=len;const fast=keys.has('ShiftLeft')||keys.has('ShiftRight')||runLocked;stridePhase+=t*(fast?16:9);const speed=speeds[mode]*(performance.now()<impactSlowUntil?.48:1)*(fast?sprint[mode]:1);
  // Re-evaluate the view heading every frame while moving forward, including touch controls.
  // At rest/reversing the camera remains independent; A/D still steer normally.
  const mounted=mode!=='foot';
  if(mounted){
   const rate=mode==='horse'?2.1:mode==='carriage'?1.45:1.75;
   if(Math.abs(dx)>.06){
    const turn=-dx*t*rate*(dz>.12?-1:1);bodyYaw+=turn;yaw+=turn;
   }
   if(dz<-.08){
    const delta=Math.atan2(Math.sin(yaw-bodyYaw),Math.cos(yaw-bodyYaw));
    bodyYaw+=clamp(delta,-rate*t,rate*t);
   }
  }
  const moveX=mounted?0:dx,moveZ=dz,heading=mounted?bodyYaw:yaw,vx=(moveX*Math.cos(heading)+moveZ*Math.sin(heading))*speed*t,vz=(-moveX*Math.sin(heading)+moveZ*Math.cos(heading))*speed*t,n=Math.max(1,Math.ceil(Math.hypot(vx,vz)/.16));
  const beforeX=px,beforeZ=pz;
  // Integrate upward motion before checking the next horizontal step.
  if(mode!=='boat'&&!grounded){vy-=12*t;py+=vy*t;}
  function advance(mx,mz){
   if(!mx&&!mz)return false;
   const x=px+mx,z=pz+mz,nextSurface=surface(x,z),currentSurface=surface(px,pz);
   if(mode==='boat'?!nextSurface.water:nextSurface.water&&!nextSurface.bridge)return false;
   const nextHits=collisionCount(x,z);if(nextHits){const currentHits=collisionCount(px,pz);if(!currentHits||nextHits>=currentHits)return false}
   const next=nextSurface.y,cur=currentSurface.y,grade=mode==='foot'?2.0:1.55,step=mode==='foot'?.36:.32;
   if(mode!=='boat'){
    if(grounded&&next>cur+Math.max(step+.18,Math.hypot(mx,mz)*grade))return false;
    if(!grounded&&next>py+.25)return false;
    }
   const duration=Math.max(.001,t/n),contact=crowdCollision?.({x,z,fromX:px,fromZ:pz,y:py,yaw:bodyYaw,mode,vx:mx/duration,vz:mz/duration});if(contact==='impact')impactSlowUntil=performance.now()+180;else if(contact)return false
   if(mode!=='boat'&&grounded){if(next>=cur||cur-next<=Math.max(.18,Math.hypot(mx,mz)*grade))py=next;else{grounded=false;vy=0}}
   px=x;pz=z;return true
  }
  for(let i=0;i<n;i++){
   const x=vx/n,z=vz/n;
   if(advance(x,z))continue;
   let moved=false;for(const angle of [.35,-.35,.7,-.7,1.15,-1.15]){const a=Math.cos(angle),b=Math.sin(angle);if(advance(x*a-z*b,x*b+z*a)){moved=true;break}}
   if(!moved){if(Math.abs(x)>Math.abs(z)){if(!advance(x,0))advance(0,z)}else if(!advance(0,z))advance(x,0)}
  }
  if(Math.hypot(vx,vz)>.005&&Math.hypot(px-beforeX,pz-beforeZ)<.008){blockedFor+=t;if(blockedFor>.35&&!allowed(px,pz)){recover();blockedFor=0}}else blockedFor=0;
  if(mode==='foot'&&Math.hypot(px-beforeX,pz-beforeZ)>.002){const target=Math.atan2(beforeX-px,beforeZ-pz);bodyYaw+=Math.atan2(Math.sin(target-bodyYaw),Math.cos(target-bodyYaw))*Math.min(1,t*7)}
  setCrowdPlayer?.({x:px,z:pz,y:py,mode,yaw:bodyYaw});const floor=surface(px,pz).y;
  if(mode!=='boat'){if(!grounded){if(py<=floor&&vy<=0){py=floor;vy=0;grounded=true}}else if(py>floor+.03){grounded=false;vy=0}else py=floor}else{py=floor;vy=0;grounded=true}

  camera.position.set(px,py+eyes[mode],pz);camera.rotation.order='YXZ';camera.rotation.set(pitch,yaw,0);if(third){zoomCurrent=THREE.MathUtils.lerp(zoomCurrent,zoomScale,1-Math.exp(-11*t));const d=(mode==='carriage'?7:4.5)*zoomCurrent,baseY=py+eyes[mode],orbitPitch=clamp(pitch-.24,-1.35,1.35),horizontal=Math.cos(orbitPitch),ux=Math.sin(yaw)*horizontal,uz=Math.cos(yaw)*horizontal,uy=-Math.sin(orbitPitch);
   // Probe only along the current viewing ray. Never rotate to another side of a building.
   let reach=d;for(let dist=.16;dist<=d+.16;dist+=.16){const sample=Math.min(d,dist),xx=px+ux*sample,zz=pz+uz*sample,yy=baseY+uy*sample;if(!clear(xx,zz,.24)||surface(xx,zz).y+.26>yy){reach=Math.max(0,sample-.20);break}}
   // Clamp inward immediately to keep the camera out of walls, ease outward when clear.
   cameraDistance=reach<cameraDistance?reach:THREE.MathUtils.lerp(cameraDistance,reach,1-Math.exp(-7*t));
   camera.position.set(px+ux*cameraDistance,baseY+uy*cameraDistance,pz+uz*cameraDistance);camera.rotation.set(orbitPitch,yaw,0);
  }controls.target.set(px-Math.sin(yaw)*10,py+eyes[mode],pz-Math.cos(yaw)*10);if(ride){ride.visible=mode!=='foot'||third;ride.position.set(px,py,pz);// Model forward is local -Z; sample the driving surface (including bridge decks).
   let targetPitch=0,targetRoll=0;
   if((mode==='horse'||mode==='carriage')&&grounded){
    const long=mode==='carriage'?1.15:.72,wide=mode==='carriage'?.78:.32,sin=Math.sin(bodyYaw),cos=Math.cos(bodyYaw);
    const height=(right,forward)=>{const q=surface(px+cos*right-sin*forward,pz-sin*right-cos*forward);return q.water&&!q.bridge?floor:q.y};
    targetPitch=clamp(Math.atan2(height(0,long)-height(0,-long),2*long),-.65,.65);
    targetRoll=clamp(Math.atan2(height(wide,0)-height(-wide,0),2*wide),-.48,.48);
   }
   const blend=1-Math.exp(-11*t);vehiclePitch+=(targetPitch-vehiclePitch)*blend;vehicleRoll+=(targetRoll-vehicleRoll)*blend;
   ride.rotation.set(vehiclePitch,bodyYaw,vehicleRoll,'YXZ');const actor=ride.userData.actor;if(actor){actor.visible=third&&cameraDistance>.75;if(mode==='foot'){const amount=Math.min(1,Math.hypot(dx,dz))*(fast?.68:.48),phase=stridePhase;ride.userData.actorLimbs.forEach((limb,i)=>limb.rotation.x=Math.sin(phase)*(i===0||i===3?1:-1)*amount);}}const model=ride.userData.horseModel;if(model){const phase=stridePhase,amount=Math.min(1,Math.hypot(dx,dz))*(fast?.65:.45);for(const [name,sign] of [['LeftFrontUpLeg',1],['RightFrontUpLeg',-1],['LeftHindUpLeg',-1],['RightHindUpLeg',1]]){const leg=model.getObjectByName(name);if(leg)leg.rotation.x=Math.sin(phase)*amount*sign}}}
  combat.update(t);
  if(world&&frame%3===0){camera.updateMatrixWorld();for(const tile of tiles.slice(1))if(tile.group.visible&&Math.hypot(px-tile.x,pz-tile.z)<tile.data.size*.8+180)tile.vegetation?.update(0,performance.now()/1000,camera)}if(++frame%12===0){refresh();drawMini();if(world){stream();buildLandscape()}if(!map.hidden)drawMap()}return true
 }
 return {get active(){return active},get world(){return world},tick,exit,spawnAt,refreshBridges(){base.refresh();tileMapCache.delete(base)},dispose(){exit();combat.dispose();worldMap?.dispose();events.abort();ui.remove();dispose(landscape);for(const t of tiles.slice(1)){t.vegetation?.dispose();dispose(t.group);for(const tex of t.textures||[])tex?.dispose()}}};
}
