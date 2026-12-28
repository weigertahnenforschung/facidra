import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.160.1/build/three.module.js';
import {placeAsset} from './historical-catalog.js';
import {terrain,makeBuildings,installBuildingPicker,legacyBuildingDetails,historicalLife,historicalSpecials,historicalBankOverlay} from './historical-scene.js?v=historical-specials-1';

const ID='facidra-historic-model',RASTER='facidra-historic-ground';
const json=async url=>{const r=await fetch(url);if(!r.ok)throw Error('Historical asset unavailable');return r.json()};
const loader=new THREE.TextureLoader();
const texture=url=>new Promise((resolve,reject)=>loader.load(url,t=>{t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;resolve(t)},undefined,reject));
const cache=new Map();
async function load(row){
 const key=row.slug+'/'+row.revision;
 if(!cache.has(key))cache.set(key,(async()=>{
  const [data,details,roof]=await Promise.all([json(placeAsset(row,'scene.json')),json(placeAsset(row,'details.json')).catch(()=>null),texture(placeAsset(row,'roof.webp'))]);
  let corners=data.corners;
  if(!corners){
   const meta=await json(placeAsset(row,'sources.json')),b=meta.bbox;
   if(!b||!meta.crs)throw Error('Historical extent missing');
   const {default:proj4}=await import('https://cdn.jsdelivr.net/npm/proj4@2.15.0/+esm');
   if(meta.crs==='EPSG:25832')proj4.defs(meta.crs,'+proj=utm +zone=32 +ellps=GRS80 +units=m +no_defs');
   corners=[[b[0],b[3]],[b[2],b[3]],[b[2],b[1]],[b[0],b[1]]].map(p=>proj4(meta.crs,'EPSG:4326',p));
  }
  const ground=(data.bridges?.length||data.shore_relief?.length)?await texture(placeAsset(row,'ground.webp')).catch(()=>null):null;
  return {data,ground,details:details||await json(placeAsset(row,'vectors.geojson')).then(v=>legacyBuildingDetails(data,v)).catch(()=>({buildings:[],parcels:[]})),roof,corners};
 })().catch(e=>{cache.delete(key);throw e}));
 return cache.get(key);
}
export function preloadHistorical(row){return load(row)}
export async function showHistoricalOnMap(map,row,{container,onHouse,house,valid=()=>true}={}){
 const asset=await load(row);if(!valid())return null;
 const {data:original,details,roof,ground:groundTexture,corners}=asset,lib=window.maplibregl,MC=lib.MercatorCoordinate;
 const s=original.size,ps=corners.map(v=>MC.fromLngLat(v)),nw=ps[0],ne=ps[1],sw=ps[3];
 const center=new MC((nw.x+ps[2].x)/2,(nw.y+ps[2].y)/2),unit=center.meterInMercatorCoordinateUnits();
 const dx=[(ne.x-nw.x)/s,(ne.y-nw.y)/s],dz=[(sw.x-nw.x)/s,(sw.y-nw.y)/s];
 const ll=(x,z)=>new MC(center.x+x*dx[0]+z*dz[0],center.y+x*dx[1]+z*dz[1]).toLngLat();
 const model=new THREE.Matrix4().set(dx[0],0,dz[0],center.x,dx[1],0,dz[1],center.y,0,unit,0,0,0,0,0,1);
 const bounds={minX:Math.min(...ps.map(p=>p.x)),maxX:Math.max(...ps.map(p=>p.x)),minY:Math.min(...ps.map(p=>p.y)),maxY:Math.max(...ps.map(p=>p.y))};
 // Keep the native terrain and drape only the replacement image on it.
 const buildingLayer='facidra-place-buildings',oldFilter=map.getFilter(buildingLayer);
 // A modest buffer prevents modern boundary-crossing buildings overlapping the historic edge.
 const pad=12*unit,exclude={type:'Polygon',coordinates:[[[bounds.minX-pad,bounds.minY-pad],[bounds.maxX+pad,bounds.minY-pad],[bounds.maxX+pad,bounds.maxY+pad],[bounds.minX-pad,bounds.maxY+pad],[bounds.minX-pad,bounds.minY-pad]].map(([x,y])=>{const p=new MC(x,y).toLngLat();return [p.lng,p.lat]})]};
 let scene,renderer,camera,picker,life,ground,houses,sun,ambient,credits,disposed=false,start=performance.now(),last=0,localData,baseGrid,originY=0,timer=0,filterTimer=0,filterKey='';
 const combined=new THREE.Matrix4(),inv=new THREE.Matrix4(),clipNear=new THREE.Vector3(),clipFar=new THREE.Vector3();
 function rayAt(ray,p){clipNear.set(p.x,p.y,-1).applyMatrix4(inv);clipFar.set(p.x,p.y,1).applyMatrix4(inv);ray.ray.origin.copy(clipNear);ray.ray.direction.copy(clipFar).sub(clipNear).normalize();ray.camera=camera}
 function sample(h,x,z){const n=h.length,u=THREE.MathUtils.clamp((x/s+.5)*(n-1),0,n-1),v=THREE.MathUtils.clamp((z/s+.5)*(n-1),0,n-1),i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),fx=u-i,fz=v-j;return fx+fz<=1?h[j][i]+fx*(h[j][i+1]-h[j][i])+fz*(h[j+1][i]-h[j][i]):h[j+1][i+1]+(1-fx)*(h[j+1][i]-h[j+1][i+1])+(1-fz)*(h[j+1][i]-h[j+1][i+1])}
 function elevationAt(p){return typeof map.queryTerrainElevation==='function'?map.queryTerrainElevation(p):map.terrain?.getElevationForLngLatZoom?.(p,map.transform?.tileZoom??Math.floor(map.getZoom()))}
 function rebased(){
  const elevation=original.elevation,n=33,centerGround=elevationAt(ll(0,0)),base=Number.isFinite(centerGround)?centerGround:sample(elevation,0,0)*1.8;
  baseGrid=Array.from({length:n},(_,j)=>Array.from({length:n},(_,i)=>{const x=s*(i/(n-1)-.5),z=s*(j/(n-1)-.5),v=elevationAt(ll(x,z));return Number.isFinite(v)?v:base+1.8*(sample(elevation,x,z)-sample(elevation,0,0))}));
  let h=baseGrid;
  if(original.shore_relief?.length){const count=elevation.length;h=Array.from({length:count},(_,j)=>Array.from({length:count},(_,i)=>sample(baseGrid,s*(i/(count-1)-.5),s*(j/(count-1)-.5))));for(const [i,d] of original.shore_relief)if(i>=0&&i<count*count)h[Math.floor(i/count)][i%count]+=d;}
  // Building heights stay in real metres, only terrain elevation conforms to hybrid DEM.
  originY=base;
  const historical=original.historical.map(b=>({...b,faces:(b.faces||[]).map(f=>({...f,rings:f.rings.map(r=>r.map(([x,y,z])=>[x,y-sample(elevation,x,z)+sample(h,x,z),z]))}))}));
  return {...original,elevation:h,minElevation:originY,historical};
 }
 map.addSource(RASTER,{type:'image',url:placeAsset(row,'ground.webp'),coordinates:corners});
 map.addLayer({id:RASTER,type:'raster',source:RASTER,paint:{'raster-fade-duration':0,'raster-opacity':1}},map.getLayer(buildingLayer)?buildingLayer:undefined);
 function filterBuildings(){
  filterTimer=0;if(disposed||!map.getLayer(buildingLayer))return;
  const ids=new Set();
  try{for(const f of map.querySourceFeatures('openfreemap',{sourceLayer:'building'})){
   const g=f.geometry,polys=g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:[];
   for(const p of polys){let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;for(const v of p[0]||[]){const c=MC.fromLngLat(v);minX=Math.min(minX,c.x);maxX=Math.max(maxX,c.x);minY=Math.min(minY,c.y);maxY=Math.max(maxY,c.y)}
    if(maxX>=bounds.minX&&minX<=bounds.maxX&&maxY>=bounds.minY&&minY<=bounds.maxY){if(f.id!=null)ids.add(String(f.id));break}}
  }}catch{}
  const list=[...ids].sort(),key=list.join(',')||'-';
  if(filterKey===key)return;filterKey=key;
  map.setFilter(buildingLayer,['all',...(oldFilter?[oldFilter]:[]),['!', ['within',exclude]],...(list.length?[['!', ['in',['to-string',['id']],['literal',list]]]]:[])]);
 }
 function onSource(e){if(e.sourceId==='openfreemap'&&!filterTimer)filterTimer=setTimeout(filterBuildings,100)}
 filterBuildings();map.on('sourcedata',onSource);

 map.__facidraHistoricalBounds=bounds;map.fire('facidra-historical-bounds');
 const layer={id:ID,type:'custom',renderingMode:'3d',onAdd(_map,gl){
  localData=rebased();
  renderer=new THREE.WebGLRenderer({canvas:map.getCanvas(),context:gl,antialias:true});renderer.autoClear=false;renderer.outputColorSpace=THREE.SRGBColorSpace;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;
  scene=new THREE.Scene();camera=new THREE.PerspectiveCamera();
  ambient=new THREE.HemisphereLight(0xfff0da,0xa0aaa1,1.35);scene.add(ambient);
  sun=new THREE.DirectionalLight(0xffe6c2,2.2);sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);Object.assign(sun.shadow.camera,{left:-s*.65,right:s*.65,top:s*.65,bottom:-s*.65,near:1,far:s*3});sun.shadow.camera.updateProjectionMatrix();sun.shadow.normalBias=.5;sun.shadow.bias=-.0002;scene.add(sun,sun.target);
  ground=terrain(localData,null);ground.material.dispose();ground.material=new THREE.ShadowMaterial({opacity:.27,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-2});ground.castShadow=false;ground.receiveShadow=true;ground.position.y=.2;scene.add(ground);
  houses=makeBuildings(localData,localData.historical,roof);scene.add(houses,historicalSpecials(localData,groundTexture));
  const bank=historicalBankOverlay(localData,groundTexture,(x,z)=>{const actual=elevationAt(ll(x,z));return Number.isFinite(actual)?actual:sample(baseGrid,x,z)});if(bank)scene.add(bank);
  life=historicalLife(localData,details);scene.add(life.group);
  picker=installBuildingPicker({renderer,camera,scene,data:localData,getGroup:()=>houses,ground,container:container||map.getContainer(),rayForNDC:rayAt,onChange:()=>map.triggerRepaint()});picker.setDetails(details);
  credits=document.createElement('a');credits.href=placeAsset(row,'sources.json');credits.target='_blank';credits.rel='noopener';credits.textContent='Historische Rekonstruktion · Quellen / Lizenzen';credits.style.cssText='position:absolute;bottom:26px;left:8px;z-index:3;font:10px system-ui;background:#fffd;padding:3px 6px;border-radius:4px;color:#24312c';(container||map.getContainer()).append(credits);
  if(house){const norm=v=>String(v??'').toLowerCase().replace(/\s+/g,'');const hits=(details.buildings||[]).map((b,i)=>({b,i})).filter(({b})=>norm(b.number)===norm(house));if(hits.length===1){const {b,i}=hits[0],p=b.point||localData.historical[i]?.faces?.[0]?.rings?.[0]?.[0]?.filter((_,j)=>j!==1);if(p){picker.selectHouse(i);const pos=ll(...p);map.easeTo({center:pos,zoom:Math.max(map.getZoom(),18.6),duration:800});onHouse?.(b.number,pos)}}}
 },render(gl,args){
  if(disposed||!renderer)return;const m=args?.defaultProjectionData?.mainMatrix||args;if(!m||m.length!==16)return;
  model.elements[14]=originY*unit;
  combined.fromArray(m).multiply(model);inv.copy(combined).invert();
  // Factor the view out of the combined MapLibre matrix so Three's billboards and picking use the same camera.
  clipNear.set(0,0,-1).applyMatrix4(inv);clipFar.set(0,0,1).applyMatrix4(inv);
  camera.position.copy(clipNear);camera.up.set(0,1,0);camera.lookAt(clipFar);camera.updateMatrixWorld(true);
  camera.projectionMatrix.copy(combined).multiply(camera.matrixWorld);camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  const now=performance.now(),reduced=matchMedia('(prefers-reduced-motion: reduce)').matches,t=reduced?1:Math.min(1,(now-start)/4800),ease=1-(1-t)**3,solar=original.solar||{azimuth:305,elevation:47},a=(solar.azimuth-22*(1-ease))*Math.PI/180,e=(3+(solar.elevation-3)*ease)*Math.PI/180;
  if(t<1||!last||last<start+4800){sun.position.set(s*Math.sin(a)*Math.cos(e),s*Math.sin(e),-s*Math.cos(a)*Math.cos(e));sun.color.set(0xffba86).lerp(new THREE.Color(0xfff4df),ease);sun.intensity=.8+1.65*ease;renderer.shadowMap.needsUpdate=true}
  const distance=40075016.68557849*Math.cos(row.latitude*Math.PI/180)/(512*2**map.getZoom())*map.getCanvas().clientHeight;
  life.update(now,distance);last=now;
  renderer.resetState();renderer.render(scene,camera);renderer.resetState();
  if(!timer&&!document.hidden&&map.getZoom()>13.5&&(!reduced||t<1))timer=setTimeout(()=>{timer=0;if(!disposed)map.triggerRepaint()},75);
 },onRemove(){disposed=true;clearTimeout(timer);clearTimeout(filterTimer);map.off('sourcedata',onSource);credits?.remove();picker?.dispose();life?.dispose();scene?.traverse(o=>{o.geometry?.dispose();if(o.material){if(o.material.map!==roof&&o.material.map!==groundTexture)o.material.map?.dispose();o.material.dispose()}});renderer?.dispose()}};
 try{map.addLayer(layer)}catch(e){clearTimeout(filterTimer);map.off('sourcedata',onSource);if(map.getLayer(RASTER))map.removeLayer(RASTER);if(map.getSource(RASTER))map.removeSource(RASTER);if(map.getLayer(buildingLayer))map.setFilter(buildingLayer,oldFilter||null);delete map.__facidraHistoricalBounds;map.fire('facidra-historical-bounds');throw e}
 return {remove(){if(disposed)return;if(map.getLayer(ID))map.removeLayer(ID);if(map.getLayer(RASTER))map.removeLayer(RASTER);if(map.getSource(RASTER))map.removeSource(RASTER);if(map.getLayer(buildingLayer))map.setFilter(buildingLayer,oldFilter||null);delete map.__facidraHistoricalBounds;map.fire('facidra-historical-bounds');map.triggerRepaint()}};
}
