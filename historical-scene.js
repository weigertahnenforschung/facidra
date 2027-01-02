import * as THREE from 'three';

let historicalTreeModelsPromise;
function loadHistoricalTreeModels(){
 return historicalTreeModelsPromise??=(async()=>{
  const base=new URL('./image_assets/historical_trees/',import.meta.url),pattern=/^(deciduous|conifer)[-_]?\d+\.glb$/i;
  let files=[];
  try{const r=await fetch(new URL('manifest.json',base));if(r.ok)files=await r.json()}catch{}
  if(!Array.isArray(files))files=[];
  // Public repository uploads are discovered without editing application code.
  if(!files.length)try{const r=await fetch('https://api.github.com/repos/weigertahnenforschung/facidra/contents/image_assets/historical_trees?ref=main');if(r.ok){const list=await r.json();if(Array.isArray(list))files=list.filter(f=>f.type==='file').map(f=>f.name)}}catch{}
  files=[...new Set(files.filter(f=>typeof f==='string'&&pattern.test(f)))].sort().slice(0,8);
  if(!files.length)return [];
  const {GLTFLoader}=await import('https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/loaders/GLTFLoader.js'),loader=new GLTFLoader(),models=[];
  for(const name of files)try{
   const gltf=await loader.loadAsync(new URL(name,base).href),root=gltf.scene;root.updateMatrixWorld(true);
   const bounds=new THREE.Box3().setFromObject(root),size=bounds.getSize(new THREE.Vector3()),center=bounds.getCenter(new THREE.Vector3()),radius=Math.max(size.x,size.z)/2;
   if(!Number.isFinite(radius)||radius<.001||size.y<.001)continue;
   const sources=[];let triangles=0,invalid=false;
   root.traverse(o=>{if(!o.isMesh)return;if(o.isSkinnedMesh||o.isInstancedMesh||Array.isArray(o.material)||!o.geometry?.attributes.position){invalid=true;return}sources.push(o);triangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3});
   if(invalid||!sources.length||sources.length>4||triangles>6000)continue;
   const parts=sources.map(o=>{
    const g=o.geometry.clone().applyMatrix4(o.matrixWorld);g.translate(-center.x,-bounds.min.y,-center.z);g.scale(1/radius,1/size.y,1/radius);
    const mat=o.material.clone();if(mat.transparent&&mat.alphaTest===0&&mat.map){mat.alphaTest=.45;mat.transparent=false;mat.depthWrite=true}mat.needsUpdate=true;
    return {g,mat};
   });
   models.push({name,kind:name.toLowerCase().startsWith('conifer')?'conifer':'deciduous',parts,triangles});
  }catch(e){console.warn('Historical tree model skipped:',name,e)}
  return models;
 })().catch(()=>[]);
}


// Shadow maps are world-space and cached until the sun or scene actually changes.
// Fit the orthographic light frustum to the terrain instead of wasting texels on empty space.
export function configureHistoricalShadows(renderer,sun,data,origin=new THREE.Vector3()){
 const size=data.size, mobile=typeof matchMedia==='function'&&matchMedia('(pointer: coarse)').matches;
 const resolution=Math.min(mobile?2048:4096,renderer.capabilities.maxTextureSize);
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;
 sun.castShadow=true;sun.shadow.mapSize.set(resolution,resolution);sun.shadow.radius=1.15;
 let low=Infinity,high=-Infinity;for(const row of data.elevation||[])for(const v of row){if(Number.isFinite(v)){low=Math.min(low,v-data.minElevation);high=Math.max(high,v-data.minElevation)}}
 if(!Number.isFinite(low)){low=0;high=size*.15}
 for(const b of [...(data.historical||[]),...(data.today||[])])for(const f of b.faces||[])for(const ring of f.rings||[])for(const p of ring){if(Number.isFinite(p[1]))high=Math.max(high,p[1]-data.minElevation)}
 high+=12;low-=4;
 const corners=[];for(const x of [-size*.51,size*.51])for(const y of [low,high])for(const z of [-size*.51,size*.51])corners.push(new THREE.Vector3(x,y,z).add(origin));
 const v=new THREE.Vector3(),cam=sun.shadow.camera,extent=new THREE.Box3();
 return function fit(){
  cam.position.copy(sun.position);cam.lookAt(sun.target.position);cam.updateMatrixWorld(true);extent.makeEmpty();
  for(const p of corners)extent.expandByPoint(v.copy(p).applyMatrix4(cam.matrixWorldInverse));
  const pad=Math.max(3,size*.008),width=Math.max(extent.max.x-extent.min.x,extent.max.y-extent.min.y)+pad*2,texel=width/resolution;
  const cx=Math.round((extent.min.x+extent.max.x)*.5/texel)*texel,cy=Math.round((extent.min.y+extent.max.y)*.5/texel)*texel;
  Object.assign(cam,{left:cx-width/2,right:cx+width/2,bottom:cy-width/2,top:cy+width/2,near:Math.max(.5,-extent.max.z-pad),far:Math.max(1,-extent.min.z+pad)});
  cam.updateProjectionMatrix();const e=Math.max(0,sun.position.y/sun.position.length());
  // Bias only in light-space depth, scaled to the texel footprint, not to the total scene size.
  const depthRange=Math.max(1,cam.far-cam.near);
  sun.shadow.bias=-Math.max(.045,texel*.45)/depthRange;
  sun.shadow.normalBias=Math.min(.18,Math.max(.045,texel*.30));
  renderer.shadowMap.needsUpdate=true;
 };
}

// Offset the caster's stored depth by its actual light-space slope. This removes
// periodic quantization bands on shallow surfaces without a large receiver normal bias.
export function prepareHistoricalShadowCasters(root){
 const depth=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking});
 depth.onBeforeCompile=shader=>{
  shader.fragmentShader=shader.fragmentShader.replace(/packDepthToRGBA\s*\(\s*fragCoordZ\s*\)/,'packDepthToRGBA( min( 0.999999, fragCoordZ + min(0.008, 1.75 * (abs(dFdx(fragCoordZ)) + abs(dFdy(fragCoordZ))) + 0.000015) ) )');
 };
 depth.customProgramCacheKey=()=> 'historical-caster-slope-depth-v1';
 root.traverse(o=>{if(o.isMesh&&o.castShadow&&!o.customDepthMaterial&&!o.isSkinnedMesh)o.customDepthMaterial=depth});
 return depth;
}

function material(color,map=null){return new THREE.MeshStandardMaterial({color,map,roughness:.93,side:THREE.DoubleSide})}
// Round digitised right-angle steps without moving a mapped boundary by more than the tolerance.
// Remove raster stair-steps without moving surveyed boundaries by more than the chosen tolerance.
function normalizedBoundary(input,tolerance=.48){
 const r=input.filter((p,i)=>!i||Math.hypot(p[0]-input[i-1][0],p[1]-input[i-1][1])>.015);if(r.length>2&&Math.hypot(r[0][0]-r.at(-1)[0],r[0][1]-r.at(-1)[1])<.015)r.pop();if(r.length<=4)return r;
 let a=0,b=0;for(let i=1;i<r.length;i++)if(r[i][0]<r[a][0])a=i;for(let i=0;i<r.length;i++)if(Math.hypot(r[i][0]-r[a][0],r[i][1]-r[a][1])>Math.hypot(r[b][0]-r[a][0],r[b][1]-r[a][1]))b=i;
 const chain=(u,v)=>{const arr=[r[u]];while(u!==v){u=(u+1)%r.length;arr.push(r[u])}return arr};
 function simplify(arr){const keep=new Uint8Array(arr.length);keep[0]=keep[arr.length-1]=1;const stack=[[0,arr.length-1]];while(stack.length){const [i,j]=stack.pop(),p=arr[i],q=arr[j],dx=q[0]-p[0],dz=q[1]-p[1],l=Math.max(1e-9,dx*dx+dz*dz);let best=tolerance*tolerance,k=-1;for(let h=i+1;h<j;h++){const x=arr[h][0]-p[0],z=arr[h][1]-p[1],t=Math.max(0,Math.min(1,(x*dx+z*dz)/l)),d=(x-t*dx)**2+(z-t*dz)**2;if(d>best){best=d;k=h}}if(k>=0){keep[k]=1;stack.push([i,k],[k,j])}}return arr.filter((_,i)=>keep[i])}
 const out=[...simplify(chain(a,b)).slice(0,-1),...simplify(chain(b,a)).slice(0,-1)];return out.length>=3?out:r;
}
// Regularize the cadastral raster outline into actual boundary lines.
// Fit the original samples between simplification vertices; retain genuine bends.
function surveyBoundary(input,area=0,base=1.15){
 const r=input.filter((p,i)=>p?.every(Number.isFinite)&&(!i||Math.hypot(p[0]-input[i-1][0],p[1]-input[i-1][1])>.015));
 if(r.length>3&&Math.hypot(r[0][0]-r.at(-1)[0],r[0][1]-r.at(-1)[1])<.015)r.pop();
 if(r.length<5)return r;
 const polygonArea=p=>Math.abs(p.reduce((a,v,i)=>{const q=p[(i+1)%p.length];return a+v[0]*q[1]-q[0]*v[1]},0))/2;
 const originalArea=polygonArea(r);if(originalArea<1)return r;
 const tolerance=Math.min(base,Math.max(.45,Math.sqrt(area||originalArea)*.11));
 const simple=normalizedBoundary(r,tolerance);if(simple.length<3||simple.length>=r.length)return simple;
 const indices=simple.map(p=>r.indexOf(p)),fits=[];
 for(let i=0;i<simple.length;i++){
  const a=simple[i],b=simple[(i+1)%simple.length],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
  if(length<2*tolerance){fits.push(null);continue}
  const dx=(b[0]-a[0])/length,dz=(b[1]-a[1])/length,pts=[];
  let j=indices[i],end=indices[(i+1)%simple.length];while(j!==end){pts.push(r[j]);j=(j+1)%r.length}pts.push(r[end]);
  const keep=pts.filter(p=>{const t=(p[0]-a[0])*dx+(p[1]-a[1])*dz;return t>=length*.12&&t<=length*.88});
  if(keep.length<2){fits.push({p:a,d:[dx,dz]});continue}
  const x=keep.reduce((n,p)=>n+p[0],0)/keep.length,z=keep.reduce((n,p)=>n+p[1],0)/keep.length;
  let xx=0,zz=0,xz=0;for(const p of keep){const u=p[0]-x,v=p[1]-z;xx+=u*u;zz+=v*v;xz+=u*v}
  const theta=.5*Math.atan2(2*xz,xx-zz),vx=Math.cos(theta),vz=Math.sin(theta);
  fits.push(Math.abs(vx*dx+vz*dz)>.96?{p:[x,z],d:[vx,vz]}:{p:a,d:[dx,dz]});
 }
 const out=simple.map((p,i)=>{const a=fits[(i+fits.length-1)%fits.length],b=fits[i];if(!a||!b)return p;
  const det=a.d[0]*b.d[1]-a.d[1]*b.d[0];if(Math.abs(det)<.24)return p;
  const t=((b.p[0]-a.p[0])*b.d[1]-(b.p[1]-a.p[1])*b.d[0])/det,q=[a.p[0]+t*a.d[0],a.p[1]+t*a.d[1]];
  return Math.hypot(q[0]-p[0],q[1]-p[1])<=tolerance*1.25?q:p;
 });
 return Math.abs(polygonArea(out)-originalArea)<=originalArea*.14?out:simple;
}
function roundedRing(input,tolerance=.55){
 const ring=input.filter((p,i)=>!i||Math.hypot(p[0]-input[i-1][0],p[1]-input[i-1][1])>.001);
 if(ring.length>2&&Math.hypot(ring[0][0]-ring.at(-1)[0],ring[0][1]-ring.at(-1)[1])<.001)ring.pop();
 if(ring.length<3)return ring;
 const result=[];
 for(let i=0;i<ring.length;i++){const a=ring[(i+ring.length-1)%ring.length],b=ring[i],c=ring[(i+1)%ring.length],la=Math.hypot(a[0]-b[0],a[1]-b[1]),lc=Math.hypot(c[0]-b[0],c[1]-b[1]);
  const cut=Math.min(tolerance,la*.24,lc*.24);if(cut<.025){result.push(b);continue}
  const p=[b[0]+(a[0]-b[0])*cut/la,b[1]+(a[1]-b[1])*cut/la],q=[b[0]+(c[0]-b[0])*cut/lc,b[1]+(c[1]-b[1])*cut/lc];
  result.push(p,[(p[0]+2*b[0]+q[0])/4,(p[1]+2*b[1]+q[1])/4],q);
 }return result;
}
function sampleElevation(h,s,x,z){
 const n=h.length,u=THREE.MathUtils.clamp((x/s+.5)*(n-1),0,n-1),v=THREE.MathUtils.clamp((z/s+.5)*(n-1),0,n-1),i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),a=u-i,b=v-j;
 const q0=h[j][i],q1=h[j][i+1],q2=h[j+1][i],q3=h[j+1][i+1];if(!Number.isFinite(q0+q1+q2+q3)){const valid=[q0,q1,q2,q3].filter(Number.isFinite);return valid.length?valid.reduce((sum,v)=>sum+v,0)/valid.length:undefined}return a+b<=1?q0+a*(q1-q0)+b*(q2-q0):q3+(1-a)*(q2-q3)+(1-b)*(q1-q3);
}
// Smooth the geodata once, not every frame. The original terrain stays unchanged.
function smoothWaterDEM(h){
 const n=h.length,weights=[1,4,6,4,1],tmp=h.map(row=>Float32Array.from(row)),out=h.map(row=>Float32Array.from(row));
 for(let j=0;j<n;j++)for(let i=0;i<n;i++){let sum=0;for(let k=-2;k<=2;k++)sum+=h[j][Math.max(0,Math.min(n-1,i+k))]*weights[k+2];tmp[j][i]=sum/16}
 for(let j=0;j<n;j++)for(let i=0;i<n;i++){let sum=0;for(let k=-2;k<=2;k++)sum+=tmp[Math.max(0,Math.min(n-1,j+k))][i]*weights[k+2];out[j][i]=sum/16}return out;
}
function waterDEM(h,s,x,z){
 const n=h.length,u=THREE.MathUtils.clamp((x/s+.5)*(n-1),0,n-1),v=THREE.MathUtils.clamp((z/s+.5)*(n-1),0,n-1),i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),a=u-i,b=v-j;
 // Bilinear heights remove the diagonal crease from the terrain triangulation.
 return THREE.MathUtils.lerp(THREE.MathUtils.lerp(h[j][i],h[j][i+1],a),THREE.MathUtils.lerp(h[j+1][i],h[j+1][i+1],a),b);
}
function bridgeWaterConnections(data,regions){
 const extra=[],wet=(x,z)=>regions.some(p=>inRegion(p,x,z));
 for(const b of data.bridges||[]){if(!b.ring?.length)continue;const [ax,az]=b.axis||[1,0],u=b.ring.map(p=>p[0]*ax+p[1]*az),v=b.ring.map(p=>-p[0]*az+p[1]*ax),lo=Math.min(...u),hi=Math.max(...u),left=Math.min(...v),right=Math.max(...v);
  const at=(a,c)=>[a*ax-c*az,a*az+c*ax];let run=null,dl=0,dr=0;
  function flush(end){if(run===null)return;const start=run;run=null;if(end-start<.4)return;const a=left-dl-.35,c=right+dr+.35;extra.push({ring:[at(start-.15,a),at(end+.15,a),at(end+.15,c),at(start-.15,c)],holes:[],waterConnector:true,bridgeFlow:{ax,az,a,c}})}
  for(let t=lo;t<=hi+.25;t+=.5){const l=[.25,.8,1.5,2.5].find(d=>wet(...at(t,left-d))),r=[.25,.8,1.5,2.5].find(d=>wet(...at(t,right+d)));if(l!==undefined&&r!==undefined){if(run===null){run=t-.25;dl=dr=0}dl=Math.max(dl,l);dr=Math.max(dr,r)}else flush(t-.25)}flush(hi);
 }return extra;
}
export function flattenHistoricalWater(data,regions){
 data.originalElevation??=data.elevation;delete data.renderedGround;delete data.renderedWater;
 const base=(regions||[]).filter(p=>p.ring?.length>=3&&!p.waterConnector),all=[...base,...bridgeWaterConnections(data,base)];data.flatWaterRegions=all;if(!all.length)return;
 const h=smoothWaterDEM(data.originalElevation),s=data.size,source=(x,z)=>.78*waterDEM(h,s,x,z)+.22*waterDEM(data.originalElevation,s,x,z)-data.minElevation-1.25,bounds=all.map(regionBounds);
 const parent=all.map((p,i)=>i),root=i=>{while(parent[i]!==i){parent[i]=parent[parent[i]];i=parent[i]}return i};
 // Join nearby mapped sections (including bridge infill) without changing remote ponds.
 const nearIndexes=new WeakMap(),near=(a,b)=>{let distance=nearIndexes.get(b);if(!distance){distance=shorelineDistance([b.ring]);nearIndexes.set(b,distance)}for(let i=0;i<a.ring.length;i+=Math.max(1,Math.floor(a.ring.length/60))){const [x,z]=a.ring[i];if(inRegion(b,x,z)||distance(x,z,2.2)<2.2)return true}return false};
 for(let i=0;i<all.length;i++)for(let j=0;j<i;j++){const a=bounds[i],b=bounds[j];if(a[0]>b[2]+2.2||a[2]<b[0]-2.2||a[1]>b[3]+2.2||a[3]<b[1]-2.2)continue;if(near(all[i],all[j])||near(all[j],all[i]))parent[root(i)]=root(j)}
 const groups=new Map();
 for(let i=0;i<all.length;i++){const key=root(i);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(all[i])}
 for(const group of groups.values()){
  const points=group.flatMap(p=>p.ring),mean=points.reduce((a,p)=>[a[0]+p[0]/points.length,a[1]+p[1]/points.length],[0,0]);let xx=0,zz=0,xz=0;
  for(const [x,z] of points){const a=x-mean[0],b=z-mean[1];xx+=a*a;zz+=b*b;xz+=a*b}
  const angle=.5*Math.atan2(2*xz,xx-zz),ax=Math.cos(angle),az=Math.sin(angle);let first=Infinity,last=-Infinity,start=null,end=null;
  for(const p of points){const t=p[0]*ax+p[1]*az;if(t<first){first=t;start=p}if(t>last){last=t;end=p}}
  const river=group.some(p=>{const [x0,z0,x1,z1]=regionBounds(p),len=Math.hypot(x1-x0,z1-z0);let area=0,per=0;for(let i=0;i<p.ring.length;i++){const a=p.ring[i],b=p.ring[(i+1)%p.ring.length];area+=a[0]*b[1]-a[1]*b[0];per+=Math.hypot(a[0]-b[0],a[1]-b[1])}area=Math.abs(area)/2;return p.waterConnector||len>25&&(area/Math.max(1,len*len)<.19||per*per/Math.max(1,4*Math.PI*area)>3.8)})||group.length>1&&last-first>30;
  const dir=source(...start)>=source(...end)?1:-1,levels=points.map(p=>source(...p)).sort((a,b)=>a-b),level=levels[Math.floor(levels.length*.12)];
  for(const p of group){p.waterLevel=level;p.waterProfile=river?source:null;p.waterFlow=river?[ax*dir,az*dir]:[0,0];
   if(p.bridgeFlow){const {ax,az,a,c}=p.bridgeFlow,u=p.ring.reduce((sum,q)=>sum+(q[0]*ax+q[1]*az)/p.ring.length,0),at=v=>[u*ax-v*az,u*az+v*ax],ya=source(...at(a)),yc=source(...at(c)),sign=ya>=yc?1:-1;p.waterProfile=(x,z)=>{const u=x*ax+z*az,t=THREE.MathUtils.clamp((-x*az+z*ax-a)/(c-a),0,1);return THREE.MathUtils.lerp(source(u*ax-a*az,u*az+a*ax),source(u*ax-c*az,u*az+c*ax),t)};p.waterFlow=[-az*sign,ax*sign]}
  }
  // Fill narrow cadastral-line breaks only between sections of a flowing component.
  if(river&&group.length>1)for(let i=0;i<group.length;i++)for(let j=0;j<i;j++){
   const a=group[i],b=group[j];if(a.waterConnector||b.waterConnector)continue;
   const aa=regionBounds(a),bb=regionBounds(b);if(aa[0]>bb[2]+1.8||aa[2]<bb[0]-1.8||aa[1]>bb[3]+1.8||aa[3]<bb[1]-1.8)continue;
   let made=0;for(let k=0;k<a.ring.length&&made<12;k++){const p=a.ring[k],q=a.ring[(k+1)%a.ring.length],dx=q[0]-p[0],dz=q[1]-p[1],len=Math.hypot(dx,dz);if(len<.6)continue;const ux=dx/len,uz=dz/len,nx=-uz,nz=ux;
    for(let l=0;l<b.ring.length&&made<12;l++){const r=b.ring[l],t=b.ring[(l+1)%b.ring.length],ex=t[0]-r[0],ez=t[1]-r[1],el=Math.hypot(ex,ez);if(el<.6||Math.abs((ex*ux+ez*uz)/el)<.94)continue;const d0=(r[0]-p[0])*nx+(r[1]-p[1])*nz,d1=(t[0]-p[0])*nx+(t[1]-p[1])*nz,d=(d0+d1)/2;if(Math.abs(d)<.12||Math.abs(d)>1.8||Math.abs(d0-d1)>.55)continue;const u0=(r[0]-p[0])*ux+(r[1]-p[1])*uz,u1=(t[0]-p[0])*ux+(t[1]-p[1])*uz,lo=Math.max(0,Math.min(u0,u1)),hi=Math.min(len,Math.max(u0,u1));if(hi-lo<.65)continue;const mid=[p[0]+ux*(lo+hi)/2+nx*d/2,p[1]+uz*(lo+hi)/2+nz*d/2];if(inRegion(a,...mid)||inRegion(b,...mid))continue;
     const at=(u,v)=>[p[0]+ux*u+nx*v,p[1]+uz*u+nz*v],sign=Math.sign(d);all.push({ring:[at(lo,-sign*.18),at(hi,-sign*.18),at(hi,d+sign*.18),at(lo,d+sign*.18)],holes:[],waterConnector:true,waterLevel:level,waterProfile:source,waterFlow:a.waterFlow});made++;
    }
   }
  }
 }
}
export function waterElevation(p,x,z){return typeof p?.waterProfile==='function'?p.waterProfile(x,z):p?.waterLevel;}
export function waterSurfaceAt(data,x,z){
 const grid=data.renderedWater;if(!grid)return undefined;const n=grid.subdivisions,u=THREE.MathUtils.clamp((x/data.size+.5)*n,0,n),v=THREE.MathUtils.clamp((z/data.size+.5)*n,0,n),i=Math.min(n-1,Math.floor(u)),j=Math.min(n-1,Math.floor(v)),a=u-i,b=v-j,k=j*(n+1)+i;const ids=a+b<=1?[k,k+1,k+n+1]:[k+n+2,k+n+1,k+1],weights=a+b<=1?[1-a-b,a,b]:[a+b-1,1-a,1-b];let depth=0,y=0;
 for(let l=0;l<3;l++){depth+=grid.depth[ids[l]]*weights[l];y+=grid.level[ids[l]]*weights[l]}return depth>0.015?y+.012:undefined;
}
export function waterHeightAt(data,x,z){return waterSurfaceAt(data,x,z)??terrainHeight(data,x,z)-data.minElevation;}
// Placement-only vegetation mask; the original ground material and field colours stay untouched.
// Sample the actual reconstructed ground palette; never use one universal green/brown.
function historicalGroundPalette(data,texture){
 const c=document.createElement('canvas');c.width=c.height=160;const ctx=c.getContext('2d',{willReadFrequently:true});
 const grass=[0,0,0,0],soil=[0,0,0,0];
 if(texture?.image){ctx.drawImage(texture.image,0,0,160,160);const a=ctx.getImageData(0,0,160,160).data;
  for(let i=0;i<a.length;i+=4){const r=a[i],g=a[i+1],b=a[i+2];const out=g>r*1.025&&g>b*1.09&&g>62&&g<185?grass:r>g*1.055&&g>b*1.10&&r>74&&r<205?soil:null;if(out){out[0]+=r;out[1]+=g;out[2]+=b;out[3]++}}
 }
 const color=(p,fallback)=>p[3]>15?new THREE.Color().setRGB(p[0]/p[3]/255,p[1]/p[3]/255,p[2]/p[3]/255,THREE.SRGBColorSpace):new THREE.Color(fallback);
 data.localGrassColor=color(grass,0x77865a);data.localEarthColor=color(soil,0x947b5c);
}
// One-time yard traffic/grass atlas. Red=yard coverage, green=ruts, blue=regrowth.
function historicalYardSurface(data,details){
 const v=data.vegetationRegions||{},parcels=details?.parcels||[],yards=[...(v.yards||[]),...parcels.filter(p=>/^(yard|courtyard|farmyard|hof|hofraum|hofplatz|platz|square)$/i.test(p.land_use||''))].filter(p=>p.ring?.length>=3);
 if(!yards.length)return null;
 const n=Math.min(2048,Math.max(256,Math.ceil(data.size*2.3))),scale=n/data.size,half=data.size/2,sz=n*n;
 const canvas=()=>{const c=document.createElement('canvas');c.width=c.height=n;return c},shape=canvas(),ctx=shape.getContext('2d',{willReadFrequently:true}),roadCanvas=canvas(),rc=roadCanvas.getContext('2d',{willReadFrequently:true}),track=canvas(),tc=track.getContext('2d',{willReadFrequently:true});
 function draw(c,p,color){if(!p.ring?.length)return;c.beginPath();for(const r of [p.ring,...(p.holes||[])]){if(r.length<3)continue;r.forEach(([x,z],i)=>c[i?'lineTo':'moveTo']((x+half)*scale,(z+half)*scale));c.closePath()}c.fillStyle=color;c.fill('evenodd')}
 for(const p of yards)draw(ctx,p,'#fff');
 for(const p of v.roads||data.walkways||[]){draw(rc,p,'#fff');draw(ctx,p,'#000')}
 for(const p of [...(data.flatWaterRegions||[]),...(v.forest||[]),...(v.fields||[]),...(data.kitchen_gardens||[]),...(data.bridges||[]),...(v.exclude||[])])draw(ctx,p,'#000');
 for(const b of data.historical||[]){const r=b.outline?.length>=3?b.outline:(b.faces||[]).find(f=>/roof/.test(f.kind))?.rings?.[0]?.map(p=>[p[0],p[2]]);if(r?.length)draw(ctx,{ring:r},'#000')}
 const im=ctx.getImageData(0,0,n,n),a=im.data,road=rc.getImageData(0,0,n,n).data,dist=new Float32Array(sz);
 for(let k=0;k<sz;k++)if(a[k*4]>127)dist[k]=n;
 const diag=1.4142;
 for(let z=0;z<n;z++)for(let x=0;x<n;x++){const k=z*n+x;if(!dist[k])continue;dist[k]=Math.min(dist[k],x?dist[k-1]+1:1,z?dist[k-n]+1:1,x&&z?dist[k-n-1]+diag:n,x<n-1&&z?dist[k-n+1]+diag:n)}
 for(let z=n-1;z>=0;z--)for(let x=n-1;x>=0;x--){const k=z*n+x;if(!dist[k])continue;dist[k]=Math.min(dist[k],x<n-1?dist[k+1]+1:1,z<n-1?dist[k+n]+1:1,x<n-1&&z<n-1?dist[k+n+1]+diag:n,x&&z<n-1?dist[k+n-1]+diag:n)}
 const idx=(x,z)=>{const i=Math.floor((x+half)*scale),j=Math.floor((z+half)*scale);return i>=0&&j>=0&&i<n&&j<n?j*n+i:-1},clear=(x,z)=>{const k=idx(x,z);return k<0?0:dist[k]/scale};
 const nearRoad=(x,z)=>{for(const r of [0,1.5,3])for(let i=0;i<8;i++){const k=idx(x+Math.cos(i*Math.PI/4)*r,z+Math.sin(i*Math.PI/4)*r);if(k>=0&&road[k*4]>127)return true}return false};
 tc.scale(scale,scale);tc.translate(half,half);tc.lineCap='round';tc.lineJoin='round';
 function stroke(path,off,w,alpha){tc.beginPath();let last=null;for(let i=0;i<path.length;i++){const p=path[i],a=path[Math.max(0,i-1)],b=path[Math.min(path.length-1,i+1)],dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz)||1,x=p[0]-dz/l*off,z=p[1]+dx/l*off;if(clear(x,z)<.08){last=null;continue}if(last)tc.quadraticCurveTo(last[0],last[1],(last[0]+x)/2,(last[1]+z)/2);else tc.moveTo(x,z);last=[x,z]}if(last)tc.lineTo(...last);tc.strokeStyle='rgba(255,255,255,'+alpha+')';tc.lineWidth=w;tc.stroke()}
 function wheels(path,strength=1){if(path.length<3)return;stroke(path,0,1.65,.13*strength);for(const side of [-1,1]){stroke(path,side*.62,.36,.25*strength);stroke(path,side*.62,.19,.56*strength)}
  const seed=histRandom((Math.round(path[0][0]*917)^Math.round(path[0][1]*631)^Math.round(path.at(-1)[0]*127))>>>0);if(path.length<8||seed()<.20)return;
  const length=Math.max(5,Math.round(path.length*(.26+seed()*.12))),start=Math.floor(seed()*Math.max(1,path.length-length)),piece=path.slice(start,start+length);
  for(const side of [-1,1]){stroke(piece,side*.62,.44,.15*strength);stroke(piece.slice(1,-1),side*.62,.31,.26*strength);if(piece.length>7)stroke(piece.slice(2,-2),side*.62,.19,.32*strength)}
 }
 function curve(a,b,c){const p=[];for(let i=0;i<=40;i++){const t=i/40,u=1-t;p.push([u*u*a[0]+2*u*t*b[0]+t*t*c[0],u*u*a[1]+2*u*t*b[1]+t*t*c[1]])}return p}
 const handled=[];
 for(const p of yards){const [x0,z0,x1,z1]=regionBounds(p);if((x1-x0)*(z1-z0)<9)continue;
  const mid=[(x0+x1)/2,(z0+z1)/2],step=Math.max(.65,Math.max(x1-x0,z1-z0)/48);let center=null,best=0;
  for(let z=z0+step/2;z<z1;z+=step)for(let x=x0+step/2;x<x1;x+=step){const q=clear(x,z);if(q>best&&inRegion(p,x,z)){best=q;center=[x,z]}}
  if(!center||best<.9||handled.some(q=>Math.hypot(q[0]-center[0],q[1]-center[1])<Math.max(1.5,best*.60)))continue;handled.push(center);
  const rng=histRandom((Math.round(center[0]*1931)^Math.round(center[1]*7237))>>>0),ports=[];
  for(let i=0;i<p.ring.length;i++){const a=p.ring[i],b=p.ring[(i+1)%p.ring.length],len=Math.hypot(b[0]-a[0],b[1]-a[1]),m=Math.max(1,Math.ceil(len/3));for(let j=0;j<m;j++){const t=(j+.5)/m,x=a[0]+(b[0]-a[0])*t,z=a[1]+(b[1]-a[1])*t,l=Math.hypot(center[0]-x,center[1]-z)||1;let q=null;for(const d of [.8,1.4,2.1,3.2]){const xx=x+(center[0]-x)/l*d,zz=z+(center[1]-z)/l*d;if(clear(xx,zz)>.65){q=[xx,zz];break}}if(q)ports.push({p:q,road:nearRoad(x,z),d:l})}}
  ports.sort((a,b)=>Number(b.road)-Number(a.road)||a.d-b.d);const first=ports[0]?.p;if(!first)continue;
  const other=ports.find(q=>Math.hypot(q.p[0]-first[0],q.p[1]-first[1])>Math.max(4,best*1.3)&&Math.hypot(q.p[0]-center[0],q.p[1]-center[1])>best*.45);
  const end=other?.p||center;
  for(let j=0;j<(best>2.1?2:1);j++){const bend=[center[0]+(rng()-.5)*best*.65,center[1]+(rng()-.5)*best*.65],path=curve(first,bend,end);if(path.filter(q=>clear(...q)>.35).length>path.length*.83)wheels(path,j?.65:1)}
  if(best>3.1&&rng()<.66){const radius=Math.min(best-.95,best*(.54+rng()*.16)),angle=Math.atan2(first[1]-center[1],first[0]-center[0]),dir=rng()<.5?-1:1,loop=[];for(let i=0;i<=50;i++){const t=angle+dir*i/50*Math.PI*(1.55+rng()*.002),r=radius*(.90+.10*Math.sin(t*2+angle));loop.push([center[0]+Math.cos(t)*r,center[1]+Math.sin(t)*r])}if(loop.every(q=>clear(...q)>.82)){wheels(curve(first,[(first[0]+loop[0][0])/2,(first[1]+loop[0][1])/2],loop[0]),.78);wheels(loop,.84)}}
 }
 const tr=tc.getImageData(0,0,n,n).data;
 for(let k=0;k<sz;k++){const i=k*4,d=dist[k]/scale,x=k%n/scale,z=Math.floor(k/n)/scale;if(!d){a[i]=a[i+1]=a[i+2]=0;a[i+3]=255;continue}const rut=tr[i+3]/255,noise=.5+.24*Math.sin(x*1.9+Math.sin(z*.73)*1.8)+.20*Math.cos(z*1.71+x*.39),edge=1-THREE.MathUtils.smoothstep(d,.45,2.5+noise*.65),regrowth=Math.max(0,edge*(.66+.34*noise)+noise*.20-.10)*(1-rut*.95);a[i]=Math.round(255*THREE.MathUtils.smoothstep(d,0,.42));a[i+1]=Math.round(255*rut);a[i+2]=Math.round(255*Math.min(1,regrowth));a[i+3]=255}
 const tex=new THREE.DataTexture(new Uint8Array(a),n,n,THREE.RGBAFormat);tex.minFilter=tex.magFilter=THREE.LinearFilter;tex.needsUpdate=true;
 return {tex,pixels:a,n,sample(x,z){const k=idx(x,z);return k<0?-1:k*4}};
}
function gardenAngle(p){const a=rectangularAxis([p.ring]);return Math.round((((a%Math.PI)+Math.PI)%Math.PI)/Math.PI*255)/255*Math.PI}
function vegetationMask(data,texture,details){
 const n=Math.min(1024,Math.max(256,Math.ceil(data.size*1.3))),scale=n/data.size,half=data.size/2,c=document.createElement('canvas');c.width=c.height=n;const ctx=c.getContext('2d',{willReadFrequently:true});
 if(texture?.image){ctx.drawImage(texture.image,0,0,n,n);const im=ctx.getImageData(0,0,n,n),a=im.data;for(let i=0;i<a.length;i+=4){const r=a[i],g=a[i+1],b=a[i+2],green=g>r*1.025&&g>b*1.08&&g>42;a[i]=0;a[i+1]=green?Math.min(255,Math.round((g-r+8)*15)):0;a[i+2]=0;a[i+3]=255}ctx.putImageData(im,0,0)}else{ctx.fillStyle='#000';ctx.fillRect(0,0,n,n)}
 function draw(p,color,stroke=0){if(!p.ring?.length)return;ctx.beginPath();for(const r of [p.ring,...(p.holes||[])]){if(r.length<3)continue;r.forEach(([x,z],i)=>{const a=(x+half)*scale,b=(z+half)*scale;i?ctx.lineTo(a,b):ctx.moveTo(a,b)});ctx.closePath()}if(stroke){ctx.strokeStyle=color;ctx.lineWidth=stroke*scale;ctx.lineJoin='round';ctx.stroke()}else{ctx.fillStyle=color;ctx.fill('evenodd')}}
 const parcels=details?.parcels||[],v=data.vegetationRegions||{};
 data.kitchenGardenRegions=(data.kitchen_gardens?.length?data.kitchen_gardens:parcels.filter(p=>p.land_use==='kitchen_garden')).filter(p=>p.ring?.length>=3);
 for(const p of [...(v.grass||[]),...parcels.filter(p=>['garden','vegetation','meadow','grass'].includes(p.land_use))])draw(p,'#00ff00');
 for(const p of [...(data.fields||[]),...(v.fields||[]),...parcels.filter(p=>p.land_use==='field')])draw(p,'#ff0000');
 const fields=(v.fields?.length?v.fields:data.fields?.length?data.fields:parcels.filter(p=>p.land_use==='field')).filter(p=>p.ring?.length>=3);
 const harvest=fields.map((p,i)=>({p,i,key:histRandom((Math.imul(i+1,15823)^Math.round(p.ring[0][0]*31)^Math.round(p.ring[0][1]*53))>>>0)()})).sort((a,b)=>a.key-b.key).slice(0,Math.ceil(fields.length*.05));
 for(const {p,i} of harvest){const [x0,z0,x1,z1]=regionBounds(p),rng=histRandom(71371+i*37),a=(x0+half)*scale,b=(z0+half)*scale,w=(x1-x0)*scale,h=(z1-z0)*scale;if(w<1||h<1)continue;ctx.save();ctx.beginPath();for(const r of [p.ring,...(p.holes||[])]){r.forEach(([x,z],k)=>ctx[k?'lineTo':'moveTo']((x+half)*scale,(z+half)*scale));ctx.closePath()}ctx.clip('evenodd');ctx.fillStyle='#0000ff';ctx.beginPath();const edge=.32+rng()*.30,flip=rng()<.5;ctx.moveTo(a+(flip?1:0)*w,b);for(let j=0;j<=7;j++){const f=edge+(rng()-.5)*.16;ctx.lineTo(a+w*(flip?1-f:f),b+h*j/7)}ctx.lineTo(a+(flip?1:0)*w,b+h);ctx.closePath();ctx.fill();ctx.restore()}

 // Recover taller grass along yard margins and leave the actual wheel paths clear.
 if(data.yardSurface){const yard=data.yardSurface,im=ctx.getImageData(0,0,n,n),a=im.data;for(let j=0;j<n;j++)for(let i=0;i<n;i++){const k=(j*n+i)*4,q=yard.sample((i+.5)/scale-half,(j+.5)/scale-half);if(q<0||yard.pixels[q]<80)continue;const regrow=yard.pixels[q+2],rut=yard.pixels[q+1];a[k]=0;a[k+1]=rut<95&&regrow>65?Math.min(255,regrow*2.35):0;a[k+2]=a[k+1]>100?220:0;a[k+3]=255}ctx.putImageData(im,0,0)}
 // Riparian growth band; buildings, roads and water are excluded below.
 for(const p of data.flatWaterRegions||[]){if(!p.waterConnector)draw(p,'#00ff80',4.8);}
 for(const p of data.kitchenGardenRegions){const code=Math.round(gardenAngle(p)/Math.PI*255);draw(p,'rgb(64,'+code+',255)')}
 for(const b of data.historical||[]){const r=b.outline?.length>=3?b.outline:(b.faces||[]).find(f=>['roof','estimated-roof'].includes(f.kind))?.rings?.[0]?.map(p=>[p[0],p[2]]);if(!r?.length)continue;draw({ring:r},'#00ffff',1.45);draw({ring:r},'#000000')}
 for(const p of [...(data.walkways||[]),...(v.roads||[]),...(data.flatWaterRegions||[]),...(v.forest||[]),...parcels.filter(p=>['road','water','forest','cemetery'].includes(p.land_use)),...(v.exclude||[])]){draw(p,'#000000');if(p.land_use==='road'||p.waterLevel!==undefined)draw(p,'#000000',.35)}
 const pixels=ctx.getImageData(0,0,n,n).data,tex=new THREE.DataTexture(new Uint8Array(pixels),n,n,THREE.RGBAFormat);tex.minFilter=tex.magFilter=THREE.LinearFilter;tex.needsUpdate=true;
 return {tex,pixels,n,sample(x,z){const i=Math.floor((x+half)*scale),j=Math.floor((z+half)*scale);return i>=0&&j>=0&&i<n&&j<n?(j*n+i)*4:-1}};
}
// One-time validation at scene assembly, preserving triangle/selection indices.
export function repairHistoricalGeometry(root){
 const seen=new Set();root.traverse(o=>{const g=o.geometry,p=g?.attributes?.position;if(!p||seen.has(g)||g.userData.historicalFinite)return;seen.add(g);g.userData.historicalFinite=true;
  const bad=[];let first=-1;for(let i=0;i<p.count;i++){if(Number.isFinite(p.getX(i))&&Number.isFinite(p.getY(i))&&Number.isFinite(p.getZ(i))){if(first<0)first=i}else bad.push(i)}
  if(!bad.length)return;console.warn('Skipped invalid historical vertices:',o.name||o.type,bad.length);
  if(first<0){g.setDrawRange(0,0);for(const i of bad)p.setXYZ(i,0,0,0)}else{
   const invalid=new Set(bad),neighbors=new Map();if(g.index){for(let i=0;i<g.index.count;i+=3){const ids=[g.index.getX(i),g.index.getX(i+1),g.index.getX(i+2)],ok=ids.find(j=>!invalid.has(j));if(ok!==undefined)for(const j of ids)if(invalid.has(j)&&!neighbors.has(j))neighbors.set(j,ok)}}
   for(const i of bad){const start=Math.floor(i/3)*3;let j=g.index?neighbors.get(i):[start,start+1,start+2].find(k=>k<p.count&&!invalid.has(k));if(j===undefined)j=first;p.setXYZ(i,p.getX(j),p.getY(j),p.getZ(j))}
  }p.needsUpdate=true;g.boundingSphere=null;g.boundingBox=null;if(o.isMesh&&g.attributes.normal)g.computeVertexNormals();
 });
}
// Road-only mask: red = dirt road, green = wet wheel tracks. Never alters field colours.
function mudSurfaceMask(data){
 const roads=data.vegetationRegions?.roads||data.walkways||[],n=roads.length?Math.min(1536,Math.max(256,Math.ceil(data.size*1.65))):1,scale=n/data.size,half=data.size/2,c=document.createElement('canvas');c.width=c.height=n;const ctx=c.getContext('2d',{willReadFrequently:true});
 function draw(p,color){if(!p.ring?.length)return;ctx.beginPath();for(const r of [p.ring,...(p.holes||[])]){if(r.length<3)continue;r.forEach(([x,z],i)=>{const a=(x+half)*scale,b=(z+half)*scale;i?ctx.lineTo(a,b):ctx.moveTo(a,b)});ctx.closePath()}ctx.fillStyle=color;ctx.fill('evenodd')}
 for(const p of roads)draw(p,'#fff');for(const p of [...(data.flatWaterRegions||[]),...(data.bridges||[]),...(data.vegetationRegions?.exclude||[])])draw(p,'#000');
 const img=ctx.getImageData(0,0,n,n),a=img.data,width=new Uint16Array(n*n),offset=new Float32Array(n*n);
 for(const vertical of [false,true])for(let line=0;line<n;line++){let start=0;for(let p=0;p<=n;p++){const k=vertical?p*n+line:line*n+p;if(p<n&&a[k*4]>127)continue;const w=p-start;for(let q=start;q<p;q++){const k=vertical?q*n+line:line*n+q;if(!vertical||w<width[k]){width[k]=w;offset[k]=Math.abs(q+.5-(start+p)/2)/scale}}start=p+1}}
 for(let k=0;k<width.length;k++){const i=k*4,road=a[i]>127,w=width[k]/scale,x=k%n/scale,z=Math.floor(k/n)/scale,variation=Math.sin(x*.31+Math.sin(z*.27))*Math.cos(z*.23),merge=THREE.MathUtils.smoothstep(Math.max(0,Math.sin(x*.19+z*.13+Math.sin(z*.31))*Math.cos(z*.17-x*.09)),.35,.85),track=Math.min(.83,w*.22)*(1-.9*merge)+variation*.18,d=offset[k]-Math.max(0,track),wet=Math.exp(-d*d/(.075+.22*(variation*.5+.5)+merge*.8))*(.62+.26*merge);a[i]=road?255:0;a[i+1]=road?Math.round(255*THREE.MathUtils.clamp(wet,0,1)):0;a[i+2]=0;a[i+3]=255}
 const tex=new THREE.DataTexture(new Uint8Array(a),n,n,THREE.RGBAFormat);tex.minFilter=tex.magFilter=THREE.LinearFilter;tex.needsUpdate=true;
 return {tex,pixels:a,n,sample(x,z){const i=Math.floor((x+half)*scale),j=Math.floor((z+half)*scale);return i>=0&&j>=0&&i<n&&j<n?a[(j*n+i)*4]:0},rut(x,z){const im=tex.image,w=im.width,h=im.height,i=Math.floor((x/data.size+.5)*w),j=Math.floor((z/data.size+.5)*h);return i>=0&&j>=0&&i<w&&j<h?im.data[(j*w+i)*4+1]/255:1}};
}
const historicalPlantLight={value:new THREE.Color(1,1,1)};
const waterAir={waterSun:{value:new THREE.Vector3(0,1,0)},waterAirState:{value:new THREE.Vector4(0,1,0,0)},waterDawn:{value:0}};
export function setHistoricalWaterAtmosphere(direction,warmth,daylight,sunset,twilight,dawnGlow=0){waterAir.waterSun.value.copy(direction).normalize();waterAir.waterAirState.value.set(warmth,daylight,sunset,twilight);waterAir.waterDawn.value=dawnGlow}
// Shared candle time and night strength for windows and matching ground illumination.
// Planar reflection of the active 3D scene, shared by all river chunks.
const riverReflection={riverMirrorMap:{value:null},riverMirrorMatrix:{value:new THREE.Matrix4()},riverMirrorLevel:{value:0},riverMirrorEnabled:{value:0},riverTime:{value:0}};
export function createHistoricalWaterRenderer(renderer,scene,camera,drawSky){
 const mirror=new THREE.PerspectiveCamera(),up=new THREE.Vector3(0,1,0),point=new THREE.Vector3(),direction=new THREE.Vector3(),worldUp=new THREE.Vector3(),viewProjection=new THREE.Matrix4(),frustum=new THREE.Frustum(),sphere=new THREE.Sphere(),clip=new THREE.Plane(),c=new THREE.Vector4(),q=new THREE.Vector4(),bufferSize=new THREE.Vector2();
 const target=new THREE.WebGLRenderTarget(1,1,{type:renderer.extensions.has('EXT_color_buffer_float')?THREE.HalfFloatType:THREE.UnsignedByteType,minFilter:THREE.LinearFilter,magFilter:THREE.LinearFilter,depthBuffer:true});
 riverReflection.riverMirrorMap.value=target.texture;
 const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
 let visible=false,last=-Infinity,lockedTerrain=null;
 function draw(force=false){
  const now=performance.now();riverReflection.riverTime.value=reduced?0:now*.001;
  // Limit the additional render pass to 30 Hz; wave normals animate every draw.
  if(force||now-last>=33){
   last=now;scene.updateMatrixWorld(true);camera.updateMatrixWorld(true);
   frustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
   const water=[],hidden=[],terrains=new Set(),inView=new Set();let best=null,bestScore=Infinity;
   scene.traverseVisible(o=>{
    if(o.userData.historicalWaterFoam){hidden.push(o);return}
    if(!o.userData.historicalWaterSurface)return;
    water.push(o);terrains.add(o.parent);const bounds=o.geometry.boundingSphere;if(!bounds)return;
    sphere.copy(bounds).applyMatrix4(o.matrixWorld);
    if(!frustum.intersectsSphere(sphere))return;
    inView.add(o.parent);
    const distance=Math.max(0,camera.position.distanceTo(sphere.center)-sphere.radius),score=distance+camera.position.distanceTo(sphere.center)*.08;
    if(score<bestScore){bestScore=score;best={terrain:o.parent}}
   });
   visible=!!best;
   if(best){
    // Each reconstructed terrain owns a fixed reference height calculated once
    // from its water geometry. Neither camera height nor the nearest visible
    // water chunk can move the mirror plane. Only changing the loaded terrain can.
    if(!lockedTerrain||!inView.has(lockedTerrain))lockedTerrain=best.terrain;
    const plane=lockedTerrain.userData.historicalMirrorLevel+lockedTerrain.matrixWorld.elements[13];
    renderer.getDrawingBufferSize(bufferSize);const scale=Math.min(.65,1100/Math.max(bufferSize.x,bufferSize.y));
    const w=Math.max(1,Math.round(bufferSize.x*scale)),h=Math.max(1,Math.round(bufferSize.y*scale));
    if(target.width!==w||target.height!==h)target.setSize(w,h);
    mirror.copy(camera,false);mirror.position.copy(camera.position);mirror.position.y=2*plane-camera.position.y;
    camera.getWorldDirection(direction);direction.reflect(up);
    worldUp.set(0,1,0).applyQuaternion(camera.quaternion).reflect(up);mirror.up.copy(worldUp);
    mirror.lookAt(point.copy(mirror.position).add(direction));mirror.updateMatrixWorld(true);
    // Overscan keeps the reflected image available at the edges during waves and camera motion.
    mirror.projectionMatrix.elements[0]*=.82;mirror.projectionMatrix.elements[5]*=.82;
    // Oblique near plane clips submerged terrain, but preserves the geometry
    // above water: bridges, houses, trees, vehicles and illuminated windows.
    clip.setFromNormalAndCoplanarPoint(up,point.set(0,plane-.025,0)).applyMatrix4(mirror.matrixWorldInverse);
    c.set(clip.normal.x,clip.normal.y,clip.normal.z,clip.constant);
    const e=mirror.projectionMatrix.elements;
    q.set((Math.sign(c.x)+e[8])/e[0],(Math.sign(c.y)+e[9])/e[5],-1,(1+e[10])/e[14]);
    const denom=c.dot(q);
    if(Math.abs(denom)>1e-6){
     riverReflection.riverMirrorMatrix.value.multiplyMatrices(mirror.projectionMatrix,mirror.matrixWorldInverse);
     c.multiplyScalar(2/denom);e[2]=c.x;e[6]=c.y;e[10]=c.z+1-.002;e[14]=c.w;
     mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
     const oldTarget=renderer.getRenderTarget(),shadowDirty=renderer.shadowMap.needsUpdate;
     for(const o of [...water,...hidden])o.visible=false;
     try{
      renderer.shadowMap.needsUpdate=false;drawSky(mirror);renderer.setRenderTarget(target);renderer.clear();renderer.render(scene,mirror);
      riverReflection.riverMirrorLevel.value=plane;riverReflection.riverMirrorEnabled.value=1;
     }finally{
      renderer.setRenderTarget(oldTarget);renderer.shadowMap.needsUpdate=shadowDirty;
      for(const o of [...water,...hidden])o.visible=true;
     }
    }else riverReflection.riverMirrorEnabled.value=0;
   }else if(!terrains.has(lockedTerrain)){lockedTerrain=null;riverReflection.riverMirrorEnabled.value=0}
  }
  drawSky(camera);renderer.render(scene,camera);
 }
 return {draw,get visible(){return visible},dispose(){riverReflection.riverMirrorEnabled.value=0;riverReflection.riverMirrorMap.value=null;target.dispose()}};
}
const historicalCandle={candleNight:{value:0},candleTime:{value:0}};
export function setHistoricalWindowLighting(elevation,now){
 historicalCandle.candleNight.value=1-THREE.MathUtils.smoothstep(elevation,-9,-.35);
 historicalCandle.candleTime.value=now*.001;
 return historicalCandle.candleNight.value>.001;
}
const candleFlickerGLSL=`
 float candleFlicker(float phase){float t=candleTime,p=phase*5.73;return .88+.095*sin(t*4.1+p)+.055*sin(t*7.7+p*1.67)+.035*sin(t*13.9-p*.71)+.045*sin(t*1.17+p*2.1);}
`;
function candleGroundUniform(data){
 if(!data.candleGround){const empty=new THREE.DataTexture(new Uint8Array([0,0,0,255]),1,1,THREE.RGBAFormat);empty.needsUpdate=true;data.candleGround={value:empty};}
 return data.candleGround;
}
// Directional ground illumination: one mask per settlement instead of per-window point lights.
function makeCandleGround(data,sites){
 const u=candleGroundUniform(data);if(!sites.length)return;
 const n=Math.min(2048,Math.max(256,Math.ceil(data.size*2.5))),scale=n/data.size,c=document.createElement('canvas');c.width=c.height=n;const ctx=c.getContext('2d');
 ctx.fillStyle='#000';ctx.fillRect(0,0,n,n);ctx.globalCompositeOperation='lighter';
 for(const p of sites){
  const h=p.y-terrainHeight(data,p.x,p.z);if(!Number.isFinite(h)||h<.4||h>8.5)continue;
  const reach=THREE.MathUtils.clamp(3.85+h*.47,4.2,7.3),wide=THREE.MathUtils.clamp(p.w*.92+h*.30,1.45,2.8),power=Math.min(.66,p.power*.65/(1+.19*Math.max(0,h-1.6))),color=['255,0,0','0,255,0','0,0,255'][Math.min(2,Math.floor(p.phase))];
  ctx.save();ctx.translate((p.x/data.size+.5)*n,(p.z/data.size+.5)*n);ctx.transform(p.nx*scale,p.nz*scale,-p.nz*scale,p.nx*scale,0,0);
  ctx.beginPath();ctx.rect(.08,-wide*1.35,reach,wide*2.7);ctx.clip();ctx.translate(reach*.36,0);ctx.scale(reach*.68,wide);
  const g=ctx.createRadialGradient(0,0,0,0,0,1);g.addColorStop(0,'rgba('+color+','+power+')');g.addColorStop(.42,'rgba('+color+','+(power*.62)+')');g.addColorStop(.76,'rgba('+color+','+(power*.17)+')');g.addColorStop(1,'rgba('+color+',0)');ctx.fillStyle=g;ctx.fillRect(-1,-1,2,2);ctx.restore();
 }
 const tex=new THREE.CanvasTexture(c);tex.flipY=false;tex.colorSpace=THREE.NoColorSpace;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.magFilter=THREE.LinearFilter;u.value.dispose();u.value=tex;
}
// A batched, depth-tested glow keeps subpixel windows visible at overview distance.
function makeDistantCandleGlow(data,sites){
 if(!sites.length)return null;
 const p=[],n=[],info=[];
 for(const a of sites){
  p.push(a.x+a.nx*.06,a.y-data.minElevation,a.z+a.nz*.06);
  n.push(a.nx,0,a.nz);info.push(a.power,a.phase,a.w);
 }
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(p,3));g.setAttribute('glowNormal',new THREE.Float32BufferAttribute(n,3));g.setAttribute('glowInfo',new THREE.Float32BufferAttribute(info,3));g.computeBoundingSphere();
 const height={value:800};
 const mat=new THREE.ShaderMaterial({uniforms:{...historicalCandle,glowViewportHeight:height},transparent:true,depthTest:true,depthWrite:false,blending:THREE.AdditiveBlending,vertexShader:`
  uniform float candleNight,candleTime,glowViewportHeight;attribute vec3 glowNormal,glowInfo;varying float vGlow;
  ${candleFlickerGLSL}
  void main(){
   vec4 mv=modelViewMatrix*vec4(position,1.);float distanceToWindow=max(1.,-mv.z);
   vec3 norm=normalize(mat3(modelViewMatrix)*glowNormal);
   float facing=smoothstep(.06,.32,dot(norm,normalize(-mv.xyz)));
   float projected=glowInfo.z*projectionMatrix[1][1]*glowViewportHeight/(2.*distanceToWindow);
   float lod=(1.-smoothstep(3.,10.,projected))*smoothstep(.2,1.2,projected);
   vGlow=candleNight*glowInfo.x*candleFlicker(glowInfo.y)*facing*lod*(1.-smoothstep(750.,1450.,distanceToWindow));
   gl_PointSize=clamp(2.8+projected*.5,3.2,6.5);gl_Position=projectionMatrix*mv;
  }`,fragmentShader:`
   varying float vGlow;
   void main(){
    vec2 d=gl_PointCoord*2.-1.;float radial=dot(d,d);float alpha=vGlow*(1.-smoothstep(.05,1.,radial))*.65;
    if(alpha<.006)discard;gl_FragColor=vec4(1.,.51,.19,alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
   }`});
 const glow=new THREE.Points(g,mat),viewport=new THREE.Vector2();glow.name='Distant candle window glow';glow.raycast=()=>{};glow.renderOrder=3;
 glow.onBeforeRender=renderer=>{height.value=renderer.getDrawingBufferSize(viewport).y};
 return glow;
}
function candleHash(x){x^=x>>>16;x=Math.imul(x,0x7feb352d);x^=x>>>15;x=Math.imul(x,0x846ca68b);x^=x>>>16;return (x>>>0)/4294967296;}
export function terrain(data,texture,details=null,custom={}){
 historicalGroundPalette(data,texture);data.yardSurface=historicalYardSurface(data,details);const vegetation=vegetationMask(data,texture,details);data.vegetationMask=vegetation;data.vegetationGroundTexture=texture;const mud=mudSurfaceMask(data);data.mudSurface=mud;
 const h=data.originalElevation||data.elevation,n=h.length,s=data.size,regions=data.flatWaterRegions||[];
 delete data.renderedGround;
 const subdivisions=regions.length?Math.min(1024,Math.max((n-1)*3,Math.ceil(s/1.1))):n-1;
 const geom=new THREE.PlaneGeometry(s,s,subdivisions,subdivisions);geom.rotateX(-Math.PI/2);
 const pos=geom.attributes.position,spacing=s/subdivisions,half=s/2,stride=subdivisions+1,wetMask=new Float32Array(pos.count).fill(-10),wetLevel=new Float32Array(pos.count),shoreSigned=new Float32Array(pos.count).fill(-10);
 const sample=(x,z)=>sampleElevation(h,s,x,z)-data.minElevation;
 for(let i=0;i<pos.count;i++){const y=sample(pos.getX(i),pos.getZ(i));pos.setY(i,Number.isFinite(y)?y:0)}
 for(const p of regions){
  if(!Number.isFinite(p.waterLevel)||p.ring.length<3)continue;
  const shape={ring:roundedRing(p.ring,.5),holes:(p.holes||[]).map(r=>roundedRing(r,.5))};
  const [x0,z0,x1,z1]=regionBounds(shape),blend=Math.max(2.6,spacing*2.7),rings=[shape.ring,...shape.holes];
  const distance=shorelineDistance(rings);
  const i0=Math.max(0,Math.floor((x0+half-blend)/spacing)-1),i1=Math.min(subdivisions,Math.ceil((x1+half+blend)/spacing)+1),j0=Math.max(0,Math.floor((z0+half-blend)/spacing)-1),j1=Math.min(subdivisions,Math.ceil((z1+half+blend)/spacing)+1),w=i1-i0+1;

  for(let j=j0;j<=j1;j++)for(let i=i0;i<=i1;i++){
   const k=j*stride+i,x=pos.getX(k),z=pos.getZ(k),inside=inRegion(shape,x,z),edgeDist=distance(x,z,inside?Infinity:blend),d=inside?0:edgeDist;
   if(!inside&&d>=blend)continue;
   const level=waterElevation(p,x,z),original=sample(x,z);
   if(!Number.isFinite(level)||!Number.isFinite(original))continue;
   const variation=.5+.3*Math.sin(x*.071+Math.sin(z*.047))+.2*Math.cos(z*.092-x*.031),localBlend=blend*(.59+.40*variation),m=inside?1+edgeDist:1-d/localBlend;
   if(m<=wetMask[k]||!inside&&d>=localBlend)continue;
   wetMask[k]=m;wetLevel[k]=level;shoreSigned[k]=inside?edgeDist:-edgeDist;
   const inner=Math.max(.75,spacing*1.25)*(.85+.45*variation),bed=Math.min(original,level-(.85+.22*variation));
   const t=THREE.MathUtils.smoothstep(edgeDist,0,inside?inner:localBlend);
   const dry=THREE.MathUtils.lerp(level,original,t),lip=level+.08*t;
   const target=inside?THREE.MathUtils.lerp(level,bed,t):THREE.MathUtils.lerp(Math.max(dry,lip),dry,THREE.MathUtils.smoothstep(t,.3,1));
   // Meet precisely at the mapped shore; vary only the neighbouring profile.
   pos.setY(k,target);

  }

 }
 // Protect just the two abutments and approach roads, not the flowing channel.
 for(const b of data.bridges||[]){if(!b.ring?.length)continue;const axis=b.axis||[1,0],dot=p=>p[0]*axis[0]+p[1]*axis[1],t0=Math.min(...b.ring.map(dot)),t1=Math.max(...b.ring.map(dot)),len=t1-t0;if(len<1)continue;const center=b.ring.reduce((a,p)=>[a[0]+p[0]/b.ring.length,a[1]+p[1]/b.ring.length],[0,0]),w=(b.width||3)/2,inner=Math.min(1.05,len*.15),inFade=Math.min(2.0,len*.23),reach=w+7.5;
  for(const sign of [-1,1]){const t=sign<0?t0:t1,landing=b.landConnections?.[sign<0?0:1],x=landing?.[0]??center[0]+axis[0]*(t-dot(center)),z=landing?.[1]??center[1]+axis[1]*(t-dot(center));for(let j=Math.max(0,Math.floor((z+half-reach)/spacing));j<=Math.min(subdivisions,Math.ceil((z+half+reach)/spacing));j++)for(let i=Math.max(0,Math.floor((x+half-reach)/spacing));i<=Math.min(subdivisions,Math.ceil((x+half+reach)/spacing));i++){const k=j*(subdivisions+1)+i,xx=pos.getX(k),zz=pos.getZ(k),dx=xx-x,dz=zz-z,u=sign*(dx*axis[0]+dz*axis[1]),v=Math.abs(-dx*axis[1]+dz*axis[0]);if(u<-inner-inFade||u>6.0||v>w+2.2)continue;const original=sample(xx,zz);if(!Number.isFinite(original))continue;const f=THREE.MathUtils.smoothstep(u,-inner-inFade,-inner)*(1-THREE.MathUtils.smoothstep(u,1.1,6.0))*(1-THREE.MathUtils.smoothstep(v,w+.2,w+2.2));const target=wetMask[k]>.05?Math.max(original,wetLevel[k]+.10):original;pos.setY(k,THREE.MathUtils.lerp(pos.getY(k),target,f));}}
 }

 // Exact rendered triangle heights are shared by all ground-mounted objects.
 const heights=new Float32Array(pos.count);for(let i=0;i<pos.count;i++)heights[i]=pos.getY(i);
 data.renderedGround={heights,subdivisions};
 geom.computeVertexNormals();
 const mat=new THREE.MeshStandardMaterial({map:texture,roughness:1,shadowSide:THREE.FrontSide});
 const wellCuts=(data.wells||[]).filter(w=>w.center?.length===2&&Number.isFinite(w.radius)).map(w=>new THREE.Vector3(w.center[0],w.center[1],Math.max(.25,w.radius*.72)));
 const cloudTime={value:0},groundCandle=candleGroundUniform(data);mat.onBeforeCompile=shader=>{
 Object.assign(shader.uniforms,historicalCandle,{candleGroundMap:groundCandle});
 if(wellCuts.length)shader.uniforms.wellCuts={value:wellCuts};
 shader.uniforms.cloudTime=cloudTime;shader.uniforms.harvestMask={value:vegetation.tex};shader.uniforms.mudMask={value:mud.tex};shader.uniforms.yardMask={value:data.yardSurface?.tex||mud.tex};shader.uniforms.yardEnabled={value:data.yardSurface?1:0};shader.uniforms.localGrass={value:data.localGrassColor};shader.uniforms.localEarth={value:data.localEarthColor};shader.uniforms.mudTexel={value:1/mud.tex.image.width};shader.uniforms.yardTexel={value:1/(data.yardSurface?.n||1)};shader.uniforms.mudSize={value:s};shader.uniforms.mudColor={value:custom['mud-color']||texture};shader.uniforms.mudNormal={value:custom['mud-normal']||mud.tex};shader.uniforms.mudRoughness={value:custom['mud-roughness']||mud.tex};shader.uniforms.mudHeight={value:custom['mud-height']||mud.tex};
 shader.vertexShader='varying vec3 cloudWorld;varying vec2 mudLocal;\n'+shader.vertexShader;
 shader.vertexShader=shader.vertexShader.replace('#include <worldpos_vertex>','#include <worldpos_vertex>\ncloudWorld=(modelMatrix*vec4(transformed,1.0)).xyz;mudLocal=position.xz;');
 shader.fragmentShader=`${wellCuts.length?'uniform vec3 wellCuts['+wellCuts.length+'];':''}\nvarying vec3 cloudWorld;varying vec2 mudLocal;uniform float cloudTime,mudSize,yardEnabled,mudTexel,yardTexel;uniform vec3 localGrass,localEarth;uniform sampler2D mudMask,mudColor,mudNormal,mudRoughness,mudHeight,yardMask,harvestMask;
 uniform float candleNight,candleTime;uniform sampler2D candleGroundMap;\n ${candleFlickerGLSL}\n float groundHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
 float groundNoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(groundHash(i),groundHash(i+vec2(1,0)),f.x),mix(groundHash(i+vec2(0,1)),groundHash(i+vec2(1,1)),f.x),f.y);}
 `+shader.fragmentShader;
 shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
 ${wellCuts.length?'for(int wi=0;wi<'+wellCuts.length+';wi++){if(distance(mudLocal,wellCuts[wi].xy)<wellCuts[wi].z)discard;}':''}
 vec2 gp=cloudWorld.xz;
 float grass=smoothstep(.005,.075,diffuseColor.g-diffuseColor.r);
 float earth=smoothstep(.015,.10,diffuseColor.r-diffuseColor.b)*(1.-grass);
 float land=max(grass,earth);
 float broad=groundNoise(gp*.22)*.65+groundNoise(gp*.72)*.35-.5;
 float fine=(groundNoise(gp*5.5)-.5)*(1.-smoothstep(.15,.65,length(fwidth(gp))));
 diffuseColor.rgb*=1.+land*(broad*.32+fine*.19);
 vec2 maskUV=mudLocal/mudSize+.5,roadSample=texture2D(mudMask,maskUV).rg;
  vec3 harvest=texture2D(harvestMask,maskUV).rgb;
  float bed=smoothstep(.15,.23,harvest.r)*(1.-smoothstep(.28,.37,harvest.r))*smoothstep(.82,.98,harvest.b);
  if(bed>.01){float angle=harvest.g*3.14159265;vec2 side=vec2(-sin(angle),cos(angle));float cycle=dot(mudLocal,side)/.85;float row=1.-smoothstep(.22,.40,abs(fract(cycle+.5)-.5));row=mix(row,.58,smoothstep(.25,1.3,length(fwidth(mudLocal))));vec3 soilColor=localEarth*(.72+.18*broad);vec3 leafColor=localGrass*vec3(.82,.94,.64)*(1.+broad*.24);diffuseColor.rgb=mix(diffuseColor.rgb,mix(soilColor,leafColor,row),bed*.87);}
  float ploughed=smoothstep(.72,.97,harvest.b)*(1.-smoothstep(.02,.17,max(harvest.r,harvest.g)));diffuseColor.rgb=mix(diffuseColor.rgb,localEarth*(.80+.19*broad+.13*fine),ploughed*.68);
  vec3 yardSample=texture2D(yardMask,maskUV).rgb*yardEnabled;
  float grow=yardSample.r*yardSample.b,soil=yardSample.r*(1.-yardSample.b*.90);
  diffuseColor.rgb=mix(diffuseColor.rgb,localEarth,soil*.17);diffuseColor.rgb=mix(diffuseColor.rgb,localGrass*(1.+broad*.35+fine*.23),grow*.87);diffuseColor.rgb*=1.-yardSample.r*yardSample.g*.29;
 float road=max(roadSample.r,soil),wet=max(roadSample.g*roadSample.r,yardSample.r*yardSample.g);
 vec2 mudUV=gp/1.6;
 float mudDetail=1.-smoothstep(.10,.70,length(fwidth(gp)));
  float microMud=0.;if(road>.05&&mudDetail>.01)microMud=(groundNoise(gp*22.)-.5)*(1.-smoothstep(.035,.18,length(fwidth(gp))));
 ${custom['mud-color']?'diffuseColor.rgb=mix(diffuseColor.rgb,texture2D(mudColor,mudUV).rgb,road*.30*mudDetail);':''}
 `);
 shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
 float mudRough=${custom['mud-roughness']?'texture2D(mudRoughness,mudUV).r':'.91'};
 roughnessFactor=mix(roughnessFactor,clamp(mudRough-wet*.68+microMud*.27,.21,.98),road);
 `);
 shader.fragmentShader=shader.fragmentShader.replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
 if(road>.05&&mudDetail>.01){
 vec2 relief;
 ${custom['mud-normal']?'relief=texture2D(mudNormal,mudUV).rg*2.-1.;':custom['mud-height']?'relief=vec2(texture2D(mudHeight,mudUV+vec2(.004,0.)).r-texture2D(mudHeight,mudUV-vec2(.004,0.)).r,texture2D(mudHeight,mudUV+vec2(0.,.004)).r-texture2D(mudHeight,mudUV-vec2(0.,.004)).r)*5.;':'relief=vec2(groundNoise(gp*13.+vec2(.12,0.))-groundNoise(gp*13.-vec2(.12,0.)),groundNoise(gp*13.+vec2(0.,.12))-groundNoise(gp*13.-vec2(0.,.12)));'}
 vec2 rdx=vec2(mudTexel,0.),ydx=vec2(yardTexel,0.);
  vec2 rutSlope=vec2(texture2D(mudMask,maskUV+rdx).g-texture2D(mudMask,maskUV-rdx).g,texture2D(mudMask,maskUV+rdx.yx).g-texture2D(mudMask,maskUV-rdx.yx).g);
  if(yardSample.r>.01)rutSlope+=yardEnabled*vec2(texture2D(yardMask,maskUV+ydx).g-texture2D(yardMask,maskUV-ydx).g,texture2D(yardMask,maskUV+ydx.yx).g-texture2D(yardMask,maskUV-ydx.yx).g);
  normal=normalize(normal+mat3(viewMatrix)*vec3(relief.x*.26+rutSlope.x*.33,0.,relief.y*.26+rutSlope.y*.33)*mudDetail*road);
 }
 `);
 shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`vec2 cp=cloudWorld.xz/85.0+vec2(cloudTime*.045,cloudTime*.018);float cl=groundNoise(cp)*.72+groundNoise(cp*2.1)*.28;outgoingLight*=1.0-.19*smoothstep(.35,.68,cl);
 if(candleNight>.001){vec3 glow=texture2D(candleGroundMap,mudLocal/mudSize+.5).rgb;float spill=dot(glow,vec3(candleFlicker(.43),candleFlicker(1.43),candleFlicker(2.43)));outgoingLight+=vec3(1.,.47,.16)*mix(vec3(.18),diffuseColor.rgb,.78)*min(1.35,spill)*candleNight*1.12;}
 #include <opaque_fragment>`);
 };mat.customProgramCacheKey=()=> 'historical-ground-mud-yard-candle-v10-'+wellCuts.length+'-'+['mud-color','mud-normal','mud-roughness','mud-height'].map(k=>!!custom[k]).join('');
 // The heightfield receives shadows from buildings and trees but cannot cast onto itself.
 const mesh=new THREE.Mesh(geom,mat);mesh.receiveShadow=true;mesh.castShadow=false;geom.addEventListener('dispose',()=>{vegetation.tex.dispose();mud.tex.dispose();data.yardSurface?.tex.dispose();groundCandle.value.dispose()});
// A low-resolution, conservatively lowered terrain caster is sufficient for
 // long hillside shadows. The detailed ground remains a receiver only.
 const shadowGrid=Math.min(192,Math.max(48,Math.min(subdivisions,Math.ceil(s/7))));
 const shadowGeo=new THREE.PlaneGeometry(s,s,shadowGrid,shadowGrid);shadowGeo.rotateX(-Math.PI/2);
 const shadowPos=shadowGeo.attributes.position,shadowCell=s/shadowGrid;
 for(let k=0;k<shadowPos.count;k++){
  const x=shadowPos.getX(k),z=shadowPos.getZ(k),d=shadowCell*.38;
  let y=Infinity;for(const [dx,dz] of [[0,0],[-d,-d],[-d,d],[d,-d],[d,d]]){const h=sampleElevation(data.originalElevation||data.elevation,s,x+dx,z+dz);if(Number.isFinite(h))y=Math.min(y,h-data.minElevation)}
  shadowPos.setY(k,Number.isFinite(y)?y-Math.max(.35,shadowCell*.12):-1);
 }
 shadowGeo.computeVertexNormals();
 const shadowMaterial=new THREE.MeshBasicMaterial({colorWrite:false,depthWrite:false,side:THREE.FrontSide,shadowSide:THREE.FrontSide});
 const groundCaster=new THREE.Mesh(shadowGeo,shadowMaterial);groundCaster.name='Low-cost hillside shadow caster';groundCaster.castShadow=true;groundCaster.receiveShadow=false;groundCaster.raycast=()=>{};mesh.add(groundCaster);
 geom.addEventListener('dispose',()=>{shadowGeo.dispose();shadowMaterial.dispose()});
 // Clip water against the actual carved terrain triangles. Its perimeter
 // terminates at the bank intersection, not the original raster outline.
 // Construct one continuous surface, even where map polygons overlap.
 const waterChunks=new Map(),depth=new Float32Array(pos.count);let mirrorLevel=Infinity;
 for(let k=0;k<pos.count;k++){if(wetMask[k]<=0){wetLevel[k]=Math.min(wetMask[k]<=-9?heights[k]-.12:wetLevel[k],heights[k]-.07);depth[k]=wetLevel[k]-heights[k]}else{const actual=wetLevel[k]-heights[k];depth[k]=shoreSigned[k]<0?Math.min(actual,-.001):actual}}
 data.renderedWater={subdivisions,level:wetLevel,depth};
 // The lowest genuine wetted vertex supplies a fixed reference below every
 // part of this surface; the reflected shoreline projection still uses its
 // exact per-vertex height. Never derive the plane from bounding spheres.
 for(let k=0;k<depth.length;k++)if(depth[k]>.015&&Number.isFinite(wetLevel[k]))mirrorLevel=Math.min(mirrorLevel,wetLevel[k]+.012);
 const node=k=>({x:pos.getX(k),z:pos.getZ(k),y:wetLevel[k],d:depth[k]});
 function emit(tri){
  if(tri.some(v=>![v.x,v.y,v.z,v.d].every(Number.isFinite))||tri.every(v=>v.d<=0))return;const poly=[];
  for(let i=0;i<3;i++){const a=tri[i],b=tri[(i+1)%3];if(a.d>0)poly.push(a);if((a.d>0)!==(b.d>0)){const t=a.d/(a.d-b.d);poly.push({x:THREE.MathUtils.lerp(a.x,b.x,t),z:THREE.MathUtils.lerp(a.z,b.z,t),y:THREE.MathUtils.lerp(a.y,b.y,t),d:0})}}
  // Stable smooth normals: geometric slope remains, triangle boundaries do not shade individually.
  const key=Math.floor(tri[0].x/72)+':'+Math.floor(tri[0].z/72);let chunk=waterChunks.get(key);if(!chunk){chunk={p:[],n:[],d:[]};waterChunks.set(key,chunk)}for(let i=1;i+1<poly.length;i++)for(const v of [poly[0],poly[i],poly[i+1]]){chunk.p.push(v.x,v.y+.012,v.z);chunk.n.push(0,1,0);chunk.d.push(Math.max(0,v.d))}
 }
 for(let j=0;j<subdivisions;j++)for(let i=0;i<subdivisions;i++){const a=j*stride+i,b=a+1,c=a+stride,d=c+1;if(Math.max(depth[a],depth[b],depth[c],depth[d])<=0)continue;emit([node(a),node(c),node(b)]);emit([node(b),node(c),node(d)])}
 if(waterChunks.size){
  if(!Number.isFinite(mirrorLevel)){for(const chunk of waterChunks.values())for(let i=1;i<chunk.p.length;i+=3)mirrorLevel=Math.min(mirrorLevel,chunk.p[i])}
  mesh.userData.historicalMirrorLevel=mirrorLevel;
  // Single sheet: depth-dependent transmission and view-dependent Fresnel reflection.
  const wm=new THREE.MeshStandardMaterial({color:0x4c6769,roughness:.13,metalness:0,side:THREE.FrontSide,transparent:true,depthWrite:false});
  wm.customProgramCacheKey=()=> 'historical-fixed-water-plane-v10';
  wm.onBeforeCompile=shader=>{
   Object.assign(shader.uniforms,waterAir,riverReflection);
   shader.vertexShader='attribute float waterDepth;varying float riverDepth;varying vec3 riverWorld;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nriverDepth=waterDepth;riverWorld=(modelMatrix*vec4(position,1.0)).xyz;');
   shader.fragmentShader=`varying float riverDepth;varying vec3 riverWorld;uniform sampler2D riverMirrorMap;uniform mat4 riverMirrorMatrix;uniform float riverMirrorLevel,riverMirrorEnabled,riverTime;uniform vec3 waterSun;uniform vec4 waterAirState;uniform float waterDawn;
    vec3 reflectSky(vec3 d){
     float warmth=waterAirState.x,light=waterAirState.y,sunset=waterAirState.z,twilight=waterAirState.w,h=smoothstep(-.12,.86,d.y);
     vec3 horizon=mix(vec3(.62,.73,.79),vec3(.94,.64,.38),warmth*.55);
     vec3 c=mix(horizon,mix(vec3(.25,.47,.70),vec3(.20,.29,.49),warmth*.32),h);
     float toward=pow(max(0.,dot(normalize(vec3(d.x,.001,d.z)),normalize(vec3(waterSun.x,.001,waterSun.z)))),1.5);
     c=mix(c,mix(mix(vec3(.41,.19,.26),vec3(1.,.28,.045),toward*.76+.24),vec3(.095,.13,.29),smoothstep(-.05,.70,d.y)),sunset);
     c=mix(c,mix(vec3(.22,.15,.28),vec3(.035,.075,.19),h),twilight*.80);
     vec3 dawnH=mix(vec3(.54,.27,.31),vec3(1.,.34,.16),toward*.65+.35);
     c=mix(c,mix(dawnH,vec3(.19,.28,.46),smoothstep(-.04,.68,d.y)),waterDawn*.85);
     float skyLight=light*mix(.25,.92,smoothstep(-.035,.42,waterSun.y))*(1.-twilight*.56);
     float sunDot=max(0.,dot(d,waterSun)),sunVisible=smoothstep(-.008,.055,waterSun.y)*(1.-twilight);
     vec3 sunTint=mix(vec3(1.,.92,.76),vec3(1.,.49,.20),max(warmth*.65,waterDawn));
     float glint=.46*pow(sunDot,40.)+2.35*pow(sunDot,260.);
     return c*skyLight+sunTint*glint*sunVisible*light;
    }
   `+shader.fragmentShader;
   shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
    float shallow=1.-smoothstep(.06,1.15,riverDepth);
    diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.25,.27,.15),shallow*.35);
   `).replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
    vec2 p=riverWorld.xz;float detail=1.-smoothstep(.15,2.4,length(fwidth(p)));
    vec2 flow=p-vec2(.19,.11)*riverTime;
     vec2 ripple=vec2(sin(dot(flow,vec2(2.17,.71))+sin(flow.y*.57+riverTime*.31)-riverTime*1.35)*.014+sin(dot(flow,vec2(-.82,3.37))+riverTime*1.75)*.008,sin(dot(flow,vec2(.62,2.83))+sin(flow.x*.43)-riverTime*1.24)*.013+sin(dot(flow,vec2(3.43,-1.27))+riverTime*1.92)*.007);
    normal=normalize(normal+mat3(viewMatrix)*vec3(ripple.x,0.,ripple.y)*detail);
   `).replace('#include <opaque_fragment>',`
    vec3 V=normalize(vViewPosition);
    float cosV=clamp(dot(normal,V),0.,1.),F=.065+.935*pow(1.-cosV,5.);
    vec3 R=normalize(inverseTransformDirection(reflect(-V,normal),viewMatrix)),reflected=reflectSky(R);
    // Anchor the projected image to the actual water surface rather than
    // shifting the sample below it when its elevation differs from the plane.
    vec4 mirrorClip=riverMirrorMatrix*vec4(riverWorld,1.);
    float shoreRipple=smoothstep(.0,.18,riverDepth);
    vec2 mirrorUV=mirrorClip.xy/max(.001,mirrorClip.w)*.5+.5+ripple*detail*.22*shoreRipple;
    float mirrorWeight=riverMirrorEnabled*step(.001,mirrorClip.w);
    if(mirrorWeight>.001)reflected=mix(reflected,texture2D(riverMirrorMap,clamp(mirrorUV,0.,1.)).rgb,mirrorWeight);
     float waterLight=waterAirState.y*mix(.16,.76,smoothstep(-.035,.42,waterSun.y))*(1.-waterAirState.w*.65);
    float transmission=.91*exp(-riverDepth/max(.25,cosV)*1.32)*mix(.45,1.,smoothstep(.12,.65,waterLight)),opacity=1.-(1.-F)*transmission;
    vec3 waterBody=mix(vec3(.065,.13,.15),vec3(.15,.17,.105),1.-smoothstep(.15,1.3,riverDepth))*waterLight;
    vec3 body=outgoingLight*.22*mix(.20,.85,smoothstep(-.035,.42,waterSun.y))+waterBody*.78;
    outgoingLight=mix(body,reflected,clamp((F+.19*(1.-F))/max(.22,opacity),0.,.98));
    diffuseColor.a=clamp(opacity,.10,1.);
    #include <opaque_fragment>`);
  };
  for(const chunk of waterChunks.values()){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(chunk.p,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(chunk.n,3));g.setAttribute('waterDepth',new THREE.Float32BufferAttribute(chunk.d,1));g.computeBoundingSphere();const surface=new THREE.Mesh(g,wm);surface.receiveShadow=false;surface.renderOrder=2;surface.userData.historicalWaterSurface=true;mesh.add(surface)}
  const foam=makeLocalizedRiverFoam(data);if(foam){foam.userData.historicalWaterFoam=true;mesh.add(foam);}
 }


 mesh.onBeforeRender=()=>{cloudTime.value=matchMedia('(prefers-reduced-motion: reduce)').matches?0:performance.now()/1000};
 return mesh;
}
// Sparse, downstream-only surface particles. No foam texture or fluid simulation.
function makeLocalizedRiverFoam(data){
 data.waterFoamSites=[];if(typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches)return null;
 const candidates=[],half=data.size/2,norm=(x,z)=>{const l=Math.hypot(x,z)||1;return [x/l,z/l]},dot=(a,b)=>a[0]*b[0]+a[1]*b[1];
 const wet=(x,z)=>{if(Math.abs(x)>half-.25||Math.abs(z)>half-.25)return undefined;const y=waterSurfaceAt(data,x,z);return Number.isFinite(y)&&y-terrainHeight(data,x,z)+data.minElevation>.085?y:undefined};
 for(const p of data.flatWaterRegions||[]){
  const flow=p.waterFlow;if(p.waterConnector||!flow||Math.hypot(...flow)<.5)continue;
  for(const [ri,raw] of [p.ring,...(p.holes||[])].entries()){
   const ring=roundedRing(raw,.55);if(ring.length<3)continue;
   const lengths=[0];for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length];lengths.push(lengths.at(-1)+Math.hypot(b[0]-a[0],b[1]-a[1]))}
   const total=lengths.at(-1);if(total<15)continue;
   const at=t=>{t=(t%total+total)%total;let lo=0,hi=ring.length;while(lo+1<hi){const m=(lo+hi)>>1;if(lengths[m]<=t)lo=m;else hi=m}const a=ring[lo],b=ring[(lo+1)%ring.length],u=(t-lengths[lo])/Math.max(.0001,lengths[lo+1]-lengths[lo]);return [a[0]+(b[0]-a[0])*u,a[1]+(b[1]-a[1])*u]};
   for(let t=0;t<total;t+=Math.max(3.2,total/1000)){
    const c=at(t),a=at(t-5),b=at(t+5),axis=norm(b[0]-a[0],b[1]-a[1]);let inward=null,origin=null;
    for(const sign of [-1,1]){const n=[-axis[1]*sign,axis[0]*sign];if(wet(c[0]-n[0]*.85,c[1]-n[1]*.85)!==undefined)continue;for(const offset of [.55,.85,1.2,1.65]){const x=c[0]+n[0]*offset,z=c[1]+n[1]*offset,y=wet(x,z);if(y!==undefined){inward=n;origin=[x,y+.025,z];break}}if(origin)break}
    if(!origin)continue;
    // The local bank tangent follows the bend; use DEM fall to orient it if reliable,
    // otherwise retain the established downstream direction of the connected river.
    const delta=waterElevation(p,...a)-waterElevation(p,...b),sign=Math.abs(delta)>.14?Math.sign(delta):dot(axis,flow)>=0?1:-1;
    const upstream=sign>0?a:b,downstream=sign>0?b:a;
    const incoming=norm(c[0]-upstream[0],c[1]-upstream[1]),outgoing=norm(downstream[0]-c[0],downstream[1]-c[1]);
    const impact=-dot(incoming,inward),island=ri>0&&-dot(flow,inward)>.38;
    if(ri>0&&dot(flow,inward)>.18)continue; // never emit on the downstream/leeward face of an island
    const turn=1-dot(incoming,outgoing);
    if(!island&&(impact<.15||turn<.055))continue;
    let direction=norm(outgoing[0]+axis[0]*sign*.5+inward[0]*.10,outgoing[1]+axis[1]*sign*.5+inward[1]*.10);
    if(dot(direction,flow)<-.55&&Math.abs(delta)<.14)continue;
    for(const length of [2.4,1.7,1.1]){
     const end=[origin[0]+direction[0]*length,0,origin[2]+direction[1]*length],mid=[(origin[0]+end[0])*.5,0,(origin[2]+end[2])*.5];
     let ok=true;for(let u=.2;u<=1.001;u+=.2)if(wet(origin[0]+(end[0]-origin[0])*u,origin[2]+(end[2]-origin[2])*u)===undefined){ok=false;break}if(!ok)continue;
     end[1]=wet(end[0],end[2])+.025;mid[1]=wet(mid[0],mid[2])+.025;
     candidates.push({origin,mid,end,score:Math.max(impact,island?.45:0)+turn*.6});break
    }
   }
  }
 }
 candidates.sort((a,b)=>b.score-a.score);const chosen=[];
 for(const p of candidates){if(chosen.length>=60)break;if(chosen.some(q=>Math.hypot(p.origin[0]-q.origin[0],p.origin[2]-q.origin[2])<8))continue;chosen.push(p)}
 if(!chosen.length)return null;
 const pos=[],mid=[],end=[],meta=[],rng=histRandom(97461);
 for(const p of chosen){data.waterFoamSites.push(p.origin);for(let i=0;i<6;i++){pos.push(...p.origin);mid.push(...p.mid);end.push(...p.end);meta.push((i/6+rng()*.10)%1,.052+rng()*.075,.28+rng()*.20)}}
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));g.setAttribute('foamMid',new THREE.Float32BufferAttribute(mid,3));g.setAttribute('foamEnd',new THREE.Float32BufferAttribute(end,3));g.setAttribute('foamMeta',new THREE.Float32BufferAttribute(meta,3));g.computeBoundingSphere();g.boundingSphere.radius+=3;
 const mat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{time:{value:0},pixelHeight:{value:800},waterAirState:waterAir.waterAirState},vertexShader:`
  attribute vec3 foamMid,foamEnd,foamMeta;uniform float time,pixelHeight;varying float opacity,seed;
  void main(){float age=fract(time*(.28+foamMeta.z*.36)+foamMeta.x);vec3 p=age<.5?mix(position,foamMid,age*2.):mix(foamMid,foamEnd,(age-.5)*2.);
   seed=foamMeta.x;vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;
   float pixels=foamMeta.y*pixelHeight*projectionMatrix[1][1]*.5/max(1.,-mv.z);
   opacity=smoothstep(0.,.11,age)*(1.-smoothstep(.55,1.,age))*(1.-smoothstep(25.,70.,length(mv.xyz)))*min(1.,pixels)*foamMeta.z;
   gl_PointSize=clamp(pixels,1.,8.);
  }`,fragmentShader:`
  uniform vec4 waterAirState;varying float opacity,seed;
  void main(){vec2 p=gl_PointCoord*2.-1.;float r=dot(p,p);float alpha=(1.-smoothstep(.08,1.,r))*opacity;
   if(alpha<.012)discard;vec3 color=mix(vec3(.69,.73,.68),vec3(.86,.64,.45),waterAirState.z*.45)*waterAirState.y*mix(.22,1.,smoothstep(.15,.95,waterAirState.y))*(1.-waterAirState.w*.80);
   gl_FragColor=vec4(color,alpha);
   #include <colorspace_fragment>
  }`});
 const points=new THREE.Points(g,mat);points.renderOrder=4;points.onBeforeRender=renderer=>{mat.uniforms.time.value=performance.now()/1000;mat.uniforms.pixelHeight.value=Math.min(1800,renderer.domElement.height)};return points;
}
function faceGeometry(face,datum,size){
 if(!Number.isFinite(datum)||!face.rings?.[0]?.every(p=>p.length>=3&&p.slice(0,3).every(Number.isFinite)))return null;
 const rings=face.rings.map(r=>r.map(v=>new THREE.Vector3(v[0],v[1]-datum,v[2])).filter((v,i,a)=>i===0||v.distanceToSquared(a[i-1])>1e-10)).map(r=>r.length>1&&r[0].distanceToSquared(r.at(-1))<1e-10?r.slice(0,-1):r).filter(r=>r.length>=3);let r=rings[0];if(!r||r.length<3)return null;
 let origin=r[0],axis=null,normal=null;
 for(let i=1;i<r.length;i++){let d=r[i].clone().sub(origin);if(d.length()>.001){axis=d.normalize();break}}
 if(!axis)return null;
 for(let i=2;i<r.length;i++){let c=axis.clone().cross(r[i].clone().sub(origin));if(c.length()>.0001){normal=c.normalize();break}}
 if(!normal)return null;let second=normal.clone().cross(axis).normalize();
 const isRoof=face.kind==='roof'||face.kind==='estimated-roof';
 const flat=rings.map(r=>r.map(v=>{if(isRoof)return new THREE.Vector2(v.x,v.z);let d=v.clone().sub(origin);return new THREE.Vector2(d.dot(axis),d.dot(second))}));
 const tris=THREE.ShapeUtils.triangulateShape(flat[0],flat.slice(1));let vs=rings.flat(),pts=[],uv=[];
 for(let tri of tris){
  if(face.kind==='roof'||face.kind==='estimated-roof'){
   const [a,b,c]=tri.map(i=>vs[i]);if(b.clone().sub(a).cross(c.clone().sub(a)).y<0)tri=[tri[0],tri[2],tri[1]];
  }
  for(let k of tri){let v=vs[k];pts.push(v.x,v.y,v.z);uv.push(v.x/size+.5,.5-v.z/size)}
 }
 if(!pts.length)return null;let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pts,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.computeVertexNormals();return g;
}
function historicSurface(kind){
 const c=document.createElement('canvas');c.width=c.height=256;const ctx=c.getContext('2d'),rng=histRandom(913+kind.length),base=kind==='stone'?151:kind==='plaster'?201:178;
 ctx.fillStyle='rgb('+base+','+base+','+base+')';ctx.fillRect(0,0,256,256);
 for(let i=0;i<320;i++){const x=rng()*256,y=rng()*256,r=3+rng()*19,v=base+(rng()-.5)*24;const g=ctx.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,'rgba('+Math.round(v)+','+Math.round(v)+','+Math.round(v)+',.35)');g.addColorStop(1,'rgba(0,0,0,0)');ctx.fillStyle=g;ctx.fillRect(x-r,y-r,r*2,r*2)}
 const image=ctx.getImageData(0,0,256,256);for(let i=0;i<image.data.length;i+=4){const d=(rng()-.5)*(kind==='plaster'?29:9);for(let k=0;k<3;k++)image.data[i+k]+=d}ctx.putImageData(image,0,0);
 const tex=new THREE.CanvasTexture(c);tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.anisotropy=8;return tex;
}
function roofRelief(){
 const n=256,c=document.createElement('canvas');c.width=c.height=n;const ctx=c.getContext('2d'),im=ctx.createImageData(n,n),h=new Float32Array(n*n);
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){const row=Math.floor(y/64),u=((x+(row%2)*16)%32)/32,v=(y%64)/64;h[y*n+x]=.30*Math.pow(Math.sin(Math.PI*u),.65)+.13*Math.sin(Math.PI*v)+.25*THREE.MathUtils.smoothstep(v,.015,.11);}
 for(let y=0;y<n;y++)for(let x=0;x<n;x++){const dx=(h[y*n+(x+1)%n]-h[y*n+(x+n-1)%n])*3,dy=(h[((y+1)%n)*n+x]-h[((y+n-1)%n)*n+x])*3,l=Math.hypot(dx,dy,1),i=(y*n+x)*4;im.data[i]=128-127*dx/l;im.data[i+1]=128+127*dy/l;im.data[i+2]=128+127/l;im.data[i+3]=255}
 ctx.putImageData(im,0,0);const t=new THREE.CanvasTexture(c);t.wrapS=t.wrapT=THREE.RepeatWrapping;t.minFilter=THREE.LinearMipmapLinearFilter;t.anisotropy=8;return t;
}
let historicalMaterialPromise;
export function loadHistoricalMaterialMaps(){
 if(!historicalMaterialPromise){
  const files=[...['roof','historical-roof','economy-roof','plaster','economy-wall','wood','stone-floor','stone-wall'].flatMap(prefix=>['color','normal','roughness','ao','height'].map(kind=>prefix+'-'+kind)),...['color','normal','roughness','ao','height'].map(kind=>'historical-roof-'+kind+'2'),...['color','normal','roughness','height'].map(kind=>'mud-'+kind),...['window-interior-1','window-interior-2','window-interior-3','water-normal']];
  const loader=new THREE.TextureLoader(),base=new URL('./image_assets/historical_materials/',import.meta.url);
  historicalMaterialPromise=Promise.all(files.map(name=>new Promise(resolve=>loader.load(new URL(name+'.png',base).href,t=>{
   t.wrapS=t.wrapT=name.startsWith('window-')?THREE.ClampToEdgeWrapping:THREE.RepeatWrapping;t.minFilter=THREE.LinearMipmapLinearFilter;t.magFilter=THREE.LinearFilter;t.anisotropy=16;t.colorSpace=/-color2?$/.test(name)||name.startsWith('window-')?THREE.SRGBColorSpace:THREE.NoColorSpace;t.channel=/^(roof|historical-roof|economy-roof)-/.test(name)?1:0;resolve([name,t]);
  },undefined,()=>resolve([name,null]))))).then(entries=>{const maps=Object.fromEntries(entries);for(const kind of ['color','normal','roughness','ao','height'])maps['historical-roof-2-'+kind]=maps['historical-roof-'+kind+'2'];return maps;});
 }return historicalMaterialPromise;
}
// A custom material replaces the complete procedural layer, rather than stacking old relief over new colour.
const materialKinds=['color','normal','roughness','ao','height'];
function hasHistoricalMaps(custom,prefix){return materialKinds.some(k=>custom[prefix+'-'+k])}
function applyHistoricalMaps(m,custom,prefix,{normal=1,bump=.04,ao=.55,neutralColor=false}={}){
 if(!hasHistoricalMaps(custom,prefix))return false;
 m.map=m.bumpMap=m.normalMap=m.roughnessMap=m.aoMap=null;
 m.roughness=.92;m.aoMapIntensity=ao;
 if(custom[prefix+'-color']){m.map=custom[prefix+'-color'];if(neutralColor)m.color.setHex(0xffffff)}
 if(custom[prefix+'-normal']){m.normalMap=custom[prefix+'-normal'];m.normalScale.set(normal,normal);
  if(custom[prefix+'-height']){
   const height=custom[prefix+'-height'],channel=height.channel===1?'uv1':'uv';
   m.customProgramCacheKey=()=> 'historical-normal-height-'+channel;
   m.onBeforeCompile=shader=>{
    shader.uniforms.historicalHeightMap={value:height};shader.uniforms.historicalHeightScale={value:bump*.65};
    shader.vertexShader='varying vec2 historicalHeightUV;\n'+shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\nhistoricalHeightUV='+channel+';');
    shader.fragmentShader='uniform sampler2D historicalHeightMap; uniform float historicalHeightScale; varying vec2 historicalHeightUV;\n'+shader.fragmentShader.replace('#include <normal_fragment_maps>',`#include <normal_fragment_maps>
     float historicalHeight=texture2D(historicalHeightMap,historicalHeightUV).r;
     vec3 historicalDX=dFdx(-vViewPosition),historicalDY=dFdy(-vViewPosition);
     vec3 historicalR1=cross(historicalDY,normal),historicalR2=cross(normal,historicalDX);
     float historicalDet=dot(historicalDX,historicalR1)*faceDirection;
     if(abs(historicalDet)>1.e-8){vec3 historicalGrad=sign(historicalDet)*(dFdx(historicalHeight)*historicalR1+dFdy(historicalHeight)*historicalR2);
      normal=normalize(abs(historicalDet)*normal-historicalHeightScale*historicalGrad);}
    `);
   };
  }
 }
 else if(custom[prefix+'-height']){m.bumpMap=custom[prefix+'-height'];m.bumpScale=bump}
 if(custom[prefix+'-roughness']){m.roughnessMap=custom[prefix+'-roughness'];m.roughness=1}
 if(custom[prefix+'-ao'])m.aoMap=custom[prefix+'-ao'];
 return true;
}
// Stable horizontal roof axis shared by tiled roofs, overhangs and chimneys.
function roofRidgeAxis(faces){
 let best=0,axis=[1,0];for(const f of faces){if(!['roof','estimated-roof'].includes(f.kind))continue;const r=f.roofUVReference||f.rings?.[0]||[];for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],dx=b[0]-a[0],dz=b[2]-a[2],len=Math.hypot(dx,dz);if(len>best&&Math.abs(b[1]-a[1])<Math.max(.055,len*.035)){best=len;axis=[dx/len,dz/len]}}}
 if(best>.2)return axis;const ring=faces.filter(f=>['roof','estimated-roof'].includes(f.kind)).flatMap(f=>(f.rings?.[0]||[]).map(p=>[p[0],p[2]]));if(ring.length>2){const a=rectangularAxis([ring]);return [Math.cos(a),Math.sin(a)]}return axis;
}
// A closed building must have a roof over its footprint even when a LoD2
// source or an estimated roof subdivision omits a slope. Keep complete roofs.
function concaveBuildingPlan(b){
 const r=b.outline;if(!r||r.length<4)return false;if(b.holes?.length)return true;
 let sign=0;for(let i=0;i<r.length;i++){const a=r[i],q=r[(i+1)%r.length],c=r[(i+2)%r.length],v=(q[0]-a[0])*(c[1]-q[1])-(q[1]-a[1])*(c[0]-q[0]);if(Math.abs(v)<.025)continue;const n=Math.sign(v);if(sign&&n!==sign)return true;sign=n;}return false;
}
function ensureRoofCoverage(b){
 if(b.type!=='estimated'||b.footprint_locked||b.unflaredRoofFaces||/castle_ruin|castle_tower/.test(b.special_kind||''))return b;
 const faces=b.faces||[],roofs=faces.filter(f=>['roof','estimated-roof'].includes(f.kind)),walls=faces.filter(f=>f.kind==='wall');
 if(!walls.length)return b;
 const wallPts=walls.flatMap(f=>f.rings?.[0]||[]).filter(p=>p.every(Number.isFinite));
 if(wallPts.length<4)return b;
 let outline=b.outline?.length>=3?b.outline.slice():null;
 if(!outline)return b; // Never replace a concave or unknown plan with its convex hull.
 if(outline.length>3&&Math.hypot(outline[0][0]-outline.at(-1)[0],outline[0][1]-outline.at(-1)[1])<.001)outline.pop();
 if(outline.length<3)return b;
 const projected=roofs.map(f=>(f.rings||[]).map(r=>r.map(p=>[p[0],p[2]]))).filter(r=>r[0]?.length>=3);
 const [x0,z0,x1,z1]=regionBounds({ring:outline});if(Math.min(x1-x0,z1-z0)<.1)return b;
 let total=0,covered=0;for(let j=0;j<12;j++)for(let i=0;i<12;i++){
  const x=x0+(x1-x0)*(i+.5)/12,z=z0+(z1-z0)*(j+.5)/12;
  if(!inRing(outline,x,z)||(b.holes||[]).some(r=>inRing(r,x,z)))continue;total++;
  if(projected.some(r=>inRing(r[0],x,z)&&!r.slice(1).some(q=>inRing(q,x,z))))covered++;
 }
 if(!total||covered/total>=.94)return b;
 // Use the source ridge and eave heights (rather than a flat lid).
 const rp=roofs.flatMap(f=>f.rings?.[0]||[]).filter(p=>p.every(Number.isFinite));
 const theta=rectangularAxis([outline]),direction=roofs.length?roofRidgeAxis(roofs):[Math.cos(theta),Math.sin(theta)],n=[-direction[1],direction[0]],v=p=>p[0]*n[0]+p[1]*n[1];
 const values=outline.map(v),lo=Math.min(...values),hi=Math.max(...values);if(hi-lo<.1)return b;
 const top=Math.max(...wallPts.map(p=>p[1])),eave=rp.length?Math.min(...rp.map(p=>p[1])):top,ridge=rp.length?Math.max(...rp.map(p=>p[1])):top+Math.min(4,(hi-lo)*.3);
 const high=rp.filter(p=>p[1]>=ridge-.10),mid=high.length?high.reduce((a,p)=>a+v([p[0],p[2]])/high.length,0):(lo+hi)/2,peak=THREE.MathUtils.clamp(mid,lo+(hi-lo)*.20,hi-(hi-lo)*.20);
 const height=p=>eave+(ridge-eave)*THREE.MathUtils.clamp(v(p)<peak?(v(p)-lo)/(peak-lo):(hi-v(p))/(hi-peak),0,1);
 function clip(poly,sign){const out=[];for(let i=0;i<poly.length;i++){const a=poly[i],c=poly[(i+1)%poly.length],da=(v(a)-peak)*sign,dc=(v(c)-peak)*sign;if(da>=-1e-8)out.push(a);if((da>1e-8&&dc< -1e-8)||(da< -1e-8&&dc>1e-8)){const t=da/(da-dc);out.push([a[0]+(c[0]-a[0])*t,a[1]+(c[1]-a[1])*t])}}return out}
 const holes=(b.holes||[]).filter(r=>r.length>=3).map(r=>r.length>3&&Math.hypot(r[0][0]-r.at(-1)[0],r[0][1]-r.at(-1)[1])<.001?r.slice(0,-1):r),vertices=[outline,...holes].flat(),tri=THREE.ShapeUtils.triangulateShape(outline.map(p=>new THREE.Vector2(...p)),holes.map(r=>r.map(p=>new THREE.Vector2(...p)))),fixed=[];
 for(const t of tri)for(const sign of [-1,1]){const r=clip(t.map(i=>vertices[i]),sign);if(r.length>=3)fixed.push({kind:roofs[0]?.kind||'estimated-roof',rings:[r.map(p=>[p[0],height(p),p[1]])]})}
 const ground=Number.isFinite(b.ground)?b.ground:Math.min(...wallPts.map(p=>p[1]));
 const correctedWalls=[];for(const ring of [outline,...holes])for(let i=0;i<ring.length;i++){const a=ring[i],c=ring[(i+1)%ring.length],da=v(a)-peak,dc=v(c)-peak,pts=[a];if(da*dc<0){const t=da/(da-dc);pts.push([a[0]+(c[0]-a[0])*t,a[1]+(c[1]-a[1])*t])}pts.push(c);for(let k=1;k<pts.length;k++){const p=pts[k-1],q=pts[k];correctedWalls.push({kind:'wall',rings:[[[p[0],ground,p[1]],[q[0],ground,q[1]],[q[0],height(q),q[1]],[p[0],height(p),p[1]]]]})}}
 return fixed.length?{...b,faces:[...faces.filter(f=>!roofs.includes(f)&&f.kind!=='wall'),...fixed,...correctedWalls],unflaredRoofFaces:fixed,roof_coverage_repaired:true}:b;
}
export function makeBuildings(data,items,texture,custom={}){
 const explicitCastle=(data.historical||[]).some(b=>['castle_ruin','castle_tower'].includes(b.special_kind));
 const group=new THREE.Group(),walls=[0xd0c8b8,0xc0b9a9,0xcabda6,0xe3d7c0,0xe2c17c,0xd3ad62,0xeee0ca,0xe7d196,0xb8b3a5,0xd5a46f,0xe3b88b,0xd6cdb9,0xc5ac78,0xc5c4ba,0xbac8cb,0xc7d7d9,0x879a7d,0xcfcbb3,0xd5d0bf,0xb8b69e,0x9cae92,0xd7bba2,0xe9dcbf,0xe1c48b,0xb9c6bf,0xcac0ad,0x78918c,0xc9c3b4,0xe2c9b0,0xd7d5c9,0xb7b9b7,0xd5c8b2].map(c=>material(c)),roof=material(0xffffff,texture),estimated=[0x865241,0x70483b,0x97644c,0x674c44].map(c=>material(c));
 // One small repeatable plank texture, not one texture per barn.
 const plankCanvas=document.createElement('canvas');plankCanvas.width=128;plankCanvas.height=128;
 const pc=plankCanvas.getContext('2d');pc.fillStyle='#775b41';pc.fillRect(0,0,128,128);
 for(let i=0;i<8;i++){const shade=86+(i*29%37);pc.fillStyle='rgb('+Math.round(shade*1.25)+','+shade+','+Math.round(shade*.75)+')';pc.fillRect(i*16,0,15,128);pc.fillStyle='#44382c';pc.fillRect(i*16,0,1,128);pc.fillStyle='#b2957130';pc.fillRect(i*16+3,0,1,128)}
 const plankTex=new THREE.CanvasTexture(plankCanvas);plankTex.colorSpace=THREE.SRGBColorSpace;plankTex.wrapS=plankTex.wrapT=THREE.RepeatWrapping;
 const barnWalls=[0xc4b49e,0xa99a85,0xd4c0a3,0x948677].map(c=>material(c,plankTex)),barnRoof=[0x675247,0x604a3b,0x765844,0x7e6752].map(c=>material(c)),barnDoor=material(0x48392b),barnTrim=material(0x9a8060);
 const castleStone=material(0x968a76),castleTop=material(0xb1a28d);
 const plaster=historicSurface("plaster"),stone=historicSurface("stone"),tiles=historicSurface("tile"),shingles=historicSurface("shingle"),thatch=historicSurface("thatch");
 const surface=new Map();function finish(m,t,scale,bump){m.bumpMap=t;m.bumpScale=bump*.8;surface.set(m,scale)}
 const customPlaster=Object.keys(custom).some(k=>k.startsWith('plaster-')&&custom[k]);
 walls.forEach(m=>{finish(m,plaster,customPlaster?1:.72,.035);m.roughness=.98});[castleStone,castleTop].forEach(m=>{m.map=stone;finish(m,stone,2,.055)});applyHistoricalMaps(castleStone,custom,"stone-wall",{normal:1.05,bump:.075,ao:.48,neutralColor:true});applyHistoricalMaps(castleTop,custom,"stone-floor",{normal:1.05,bump:.065,ao:.48,neutralColor:true});
 const oldRoofs=[...estimated, ...barnRoof];oldRoofs.forEach((m,i)=>{const t=i===3||i===5?shingles:i===7?thatch:tiles;m.map=t;finish(m,t,2.25,.075)});const tileNormal=roofRelief();tileNormal.channel=1;
 for(const m of [roof,...oldRoofs]){if(m===roof||m.map===tiles){m.bumpMap=null;m.normalMap=tileNormal;m.normalScale.set(.78,.78);m.roughness=.88}}
 // The aerial roof is a separate material when a custom historical roof is supplied.
 const houseRoofPrefix=hasHistoricalMaps(custom,'historical-roof')?'historical-roof':'roof';
 const economyRoofPrefix=hasHistoricalMaps(custom,'economy-roof')?'economy-roof':houseRoofPrefix;
 const economyRealRoof=roof.clone();
 if(hasHistoricalMaps(custom,houseRoofPrefix)){if(!custom[houseRoofPrefix+'-color'])roof.color.setHex(0x865241);applyHistoricalMaps(roof,custom,houseRoofPrefix,{normal:1.15,bump:.045,neutralColor:true});}
 if(hasHistoricalMaps(custom,economyRoofPrefix)){if(!custom[economyRoofPrefix+'-color'])economyRealRoof.color.setHex(0x765844);applyHistoricalMaps(economyRealRoof,custom,economyRoofPrefix,{normal:1.15,bump:.045,neutralColor:true});}
 for(const m of estimated)applyHistoricalMaps(m,custom,houseRoofPrefix,{normal:1.15,bump:.045,neutralColor:true});
 for(const m of barnRoof)applyHistoricalMaps(m,custom,economyRoofPrefix,{normal:1.15,bump:.045,neutralColor:true});
 for(const m of walls){applyHistoricalMaps(m,custom,'plaster',{normal:1.05,bump:.035,ao:.50});m.shadowSide=THREE.BackSide;}
 const paintedTrim=[0xf1e8d6,0xe7e0d2].map(c=>material(c));for(const m of paintedTrim){finish(m,plaster,customPlaster?1:.72,.024);applyHistoricalMaps(m,custom,'plaster',{normal:.7,bump:.024,ao:.35});m.shadowSide=THREE.BackSide;}
 for(const [i,m] of barnWalls.entries()){applyHistoricalMaps(m,custom,'economy-wall',{normal:1.05,bump:.065,ao:.30});if(custom['economy-wall-color'])m.color.setScalar([1.30,1.18,1.42,1.24][i]);else m.color.multiplyScalar(1.13);m.emissive.setHex(0x48433c);m.emissiveIntensity=.30;m.shadowSide=THREE.BackSide;}
 if(!hasHistoricalMaps(custom,economyRoofPrefix))barnRoof[3].color.setHex(0x9b865d);
 if(!hasHistoricalMaps(custom,houseRoofPrefix))estimated[3].color.setHex(0x71665a);
 // Mild per-building colour accents, not a second strong brown filter over the supplied tile image.
 const roofTints=[0xffffff,0xefdfd9,0xdfd5c9,0xf7e7d0,0xe8cfc4,0xe7e4dc];
 const roofVariants=(base,prefix,tints=roofTints)=>tints.map(tint=>{const m=base.clone();if(hasHistoricalMaps(custom,prefix))applyHistoricalMaps(m,custom,prefix,{normal:1.15,bump:.045,neutralColor:true});if(custom[prefix+'-color'])m.color.setHex(tint);else if(!base.map)m.color.copy(base.color).multiplyScalar(.92+(tint&255)/255*.08);return m});
 const realRoofMats=roofVariants(roof,houseRoofPrefix),realEconomyRoofMats=roofVariants(economyRealRoof,economyRoofPrefix);for(const [i,m] of [...realRoofMats,...realEconomyRoofMats,...oldRoofs].entries()){m.roughness=m.map===thatch?.88:m.map===shingles?.71+.10*(i%4)/3:m.roughnessMap?.60+.12*(i%4)/3:.54+.14*(i%4)/3;m.metalness=0;m.color.multiplyScalar(.96+.10*(i%5)/4);m.polygonOffset=true;m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-1;}

 // Alternate historical wooden roof: all maps use the same roof UV channel.
 // Do not mix the original tile relief with a wooden colour texture.
 const woodRoofPrefix='historical-roof-2',woodRoofAvailable=!!custom[woodRoofPrefix+'-color'];
 const woodRoofMats=woodRoofAvailable?roofVariants(roof,woodRoofPrefix,[0xffffff,0xece7de,0xe3ded3,0xf4eee4,0xe6e1d8,0xe8e5df]):[];
 for(const [i,m] of woodRoofMats.entries()){m.roughness=m.roughnessMap?.83:.79+.10*(i%4)/3;m.metalness=0;m.color.multiplyScalar(.96+.08*(i%5)/4);m.polygonOffset=true;m.polygonOffsetFactor=-1;m.polygonOffsetUnits=-1;}
 function roofFootprintArea(b){
  const ringArea=r=>Math.abs(r.reduce((a,p,i)=>{const q=r[(i+1)%r.length];return a+p[0]*q[1]-q[0]*p[1]},0))*.5;
  if(b.outline?.length>=3)return Math.max(0,ringArea(b.outline)-(b.holes||[]).reduce((a,r)=>a+ringArea(r),0));
  return (b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind)).reduce((a,f)=>a+(f.rings?.[0]?.length>=3?ringArea(f.rings[0].map(p=>[p[0],p[2]])):0),0);
 }
 function chooseWoodRoof(b,center){
  if(!woodRoofAvailable)return false;
  const area=roofFootprintArea(b),probability=THREE.MathUtils.lerp(.88,.50,THREE.MathUtils.smoothstep(area,25,90));
  let seed=2166136261;for(const c of String(b.id)+'@'+center.map(v=>v.toFixed(2)).join(',')+'/roof-variant'){seed=Math.imul(seed^c.charCodeAt(0),16777619)}
  return candleHash(seed)<probability;
 }

 for(const [i,m] of estimated.entries())if(custom[houseRoofPrefix+'-color'])m.color.setHex(roofTints[i]);
 for(const [i,m] of barnRoof.entries())if(custom[economyRoofPrefix+'-color'])m.color.setHex(roofTints[(i+2)%roofTints.length]);
 const woodCustom=hasHistoricalMaps(custom,'wood'),frameMats=(woodCustom?[0xe0c7a6,0xc0a482,0xa48a70,0xd4b89c,0x92745a,0xe7d2b5]:[0x9a8d7a,0x69513b,0x815e42,0xb49b77,0x554433,0xa68a66]).map(c=>material(c));
 for(const m of [...frameMats,barnDoor,barnTrim]){applyHistoricalMaps(m,custom,'wood',{normal:1.0,bump:.045,ao:.5});if(woodCustom&&m===barnDoor)m.color.setHex(0x9c8065);if(woodCustom&&m===barnTrim)m.color.setHex(0xc9ae8c);}
 for(const m of frameMats)m.color.multiplyScalar(.72);
 const barnDoorMats=barnWalls.map(m=>{const door=m.clone();door.color.multiplyScalar(.94);door.aoMapIntensity=.28;door.emissive.copy(m.emissive);door.emissiveIntensity=m.emissiveIntensity;return door}),barnFrameMats=barnWalls.map(m=>{const frame=m.clone();frame.color.multiplyScalar(.80);frame.emissive.copy(m.emissive);frame.emissiveIntensity=m.emissiveIntensity;return frame});
 const barnPartMats=new Set([...barnDoorMats,...barnFrameMats]);let activeBarnDoor=barnDoorMats[0],activeBarnFrame=barnFrameMats[0];
 const woodFacadeMats=new Set([...frameMats,barnDoor,barnTrim]);
 // Ground-relative weathering, on the same batched wall materials (no overlay meshes).
 const wallDirtMats=new Set([...walls,...barnWalls,...paintedTrim]);
 for(const m of wallDirtMats){
  const prior=m.onBeforeCompile,priorKey=m.customProgramCacheKey.bind(m),groundColor=data.vegetationGroundTexture,earth=data.localEarthColor||new THREE.Color(0x947b5c),grass=data.localGrassColor||new THREE.Color(0x77865a);
  m.customProgramCacheKey=()=> 'historical-wall-weathering-candle-v3-'+Number(!!groundColor)+Number(!!custom['mud-color'])+'-'+priorKey();
  m.onBeforeCompile=shader=>{
   prior?.call(m,shader);
   Object.assign(shader.uniforms,historicalCandle,{wallCandleGround:candleGroundUniform(data)});
   shader.uniforms.wallEarth={value:earth};shader.uniforms.wallGrass={value:grass};shader.uniforms.wallGroundSize={value:data.size};shader.uniforms.wallGroundTex={value:groundColor||custom['mud-color']||null};shader.uniforms.wallMudTex={value:custom['mud-color']||groundColor||null};
   shader.vertexShader='attribute float groundDatum;varying vec3 dirtPos,candleWallNormal;varying float dirtHeight;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ndirtPos=position;dirtHeight=position.y-groundDatum;candleWallNormal=normal;');
   shader.fragmentShader=`varying vec3 dirtPos,candleWallNormal;varying float dirtHeight;uniform vec3 wallEarth,wallGrass;uniform float wallGroundSize,candleNight,candleTime;uniform sampler2D wallGroundTex,wallMudTex,wallCandleGround;
   ${candleFlickerGLSL}
   float wallHash(vec2 p){return fract(sin(dot(p,vec2(123.4,345.6)))*43758.5453);}
   float wallNoise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(wallHash(i),wallHash(i+vec2(1,0)),f.x),mix(wallHash(i+vec2(0,1)),wallHash(i+vec2(1,1)),f.x),f.y);}
   `+shader.fragmentShader;
   shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`#include <map_fragment>
    if(dirtHeight<1.15){
     vec2 p=dirtPos.xz;float broad=wallNoise(p*.72),fine=wallNoise(vec2(p.x+p.y*.83,dirtPos.y)*17.);
     float exposure=wallNoise(p*.13);float top=.12+.34*broad+.20*wallNoise(p*2.7)+.40*exposure*exposure,dirt=(1.-smoothstep(.025,top,max(0.,dirtHeight)))*(.40+.30*fine+.20*exposure);
     vec3 dirtColor=wallEarth;
     ${groundColor?'vec3 local=texture2D(wallGroundTex,vec2(p.x/wallGroundSize+.5,.5-p.y/wallGroundSize)).rgb;dirtColor=mix(dirtColor,local,.26);':''}
     ${custom['mud-color']?'vec3 dust=texture2D(wallMudTex,vec2(p.x+p.y,dirtPos.y)*1.6).rgb;dirtColor*=clamp(.65+dot(dust,vec3(.2126,.7152,.0722)),.73,1.12);':''}
     float moss=smoothstep(.70,.91,wallNoise(p*1.35))* (1.-smoothstep(.025,.20,max(0.,dirtHeight)));
     dirtColor=mix(dirtColor,wallGrass*.66,moss*.65);
     diffuseColor.rgb=mix(diffuseColor.rgb,dirtColor,dirt*(.88+.12*broad));
    }
   `).replace('#include <opaque_fragment>',`
    if(candleNight>.001&&abs(candleWallNormal.y)<.8&&dirtHeight<5.5){
     vec2 outward=normalize(candleWallNormal.xz+vec2(.0001));vec2 uv=(dirtPos.xz+outward*1.35)/wallGroundSize+.5;
     if(all(greaterThanEqual(uv,vec2(0.)))&&all(lessThanEqual(uv,vec2(1.)))){
      vec3 glow=texture2D(wallCandleGround,uv).rgb;float pool=dot(glow,vec3(candleFlicker(.43),candleFlicker(1.43),candleFlicker(2.43)));
      float heightFade=(1.-smoothstep(.85,5.5,max(0.,dirtHeight)));outgoingLight+=vec3(1.,.47,.16)*diffuseColor.rgb*min(1.2,pool)*candleNight*heightFade*.44;
     }
    }
    #include <opaque_fragment>`);
  }
 }
 const baroqueWindowMat=material(0xf4f0e6);baroqueWindowMat.roughness=.85;let frameMat=frameMats[0],buildingCenter=[0,0],facadeAccent=null;const glassMat=material(0x474a44),buckets=new Map();let buildingIndex=0,buildingStoreys=null,buildingFloorBase=null,buildingWallHeight=null,wallTriangles=new Set(),tileScale=1;const openingBounds=new WeakMap();group.userData.items=items;
 // Batched window interiors: one shared texture per pattern. Optional user images override the defaults.
 const interiorMats=[0,1,2].map(i=>{
  let tex=custom['window-interior-'+(i+1)];
  if(!tex){const c=document.createElement('canvas');c.width=128;c.height=192;const ctx=c.getContext('2d');const bg=ctx.createLinearGradient(0,0,0,192);bg.addColorStop(0,'#1c2425');bg.addColorStop(1,'#49443a');ctx.fillStyle=bg;ctx.fillRect(0,0,128,192);
   const colors=['#c9b8a0','#a4a89a','#b79b89'];ctx.fillStyle='#594d41';ctx.fillRect(0,172,128,20);
   for(const side of [0,1]){const edge=side?128:0,sign=side?-1:1,span=i===2?47:35;for(let x=0;x<span;x++){const f=.72+.28*Math.sin(x*.45+i);const col=new THREE.Color(colors[i]).multiplyScalar(f);ctx.fillStyle='#'+col.getHexString();const inset=Math.sin(x/span*Math.PI)*9;ctx.fillRect(edge+sign*x-(side?1:0),6+inset,1.3,168-inset)}}
   ctx.fillStyle='#8c7965';ctx.fillRect(0,3,128,4);tex=new THREE.CanvasTexture(c);tex.colorSpace=THREE.SRGBColorSpace;tex.minFilter=THREE.LinearMipmapLinearFilter;tex.anisotropy=4;
  }
  const m=new THREE.MeshStandardMaterial({color:0xffffff,map:tex,roughness:.92,side:THREE.DoubleSide});
  m.customProgramCacheKey=()=> 'historical-candle-window-v2-'+i;
  m.onBeforeCompile=shader=>{
   Object.assign(shader.uniforms,historicalCandle);
   shader.vertexShader='attribute vec2 candleRoom;varying vec2 vCandleRoom;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nvCandleRoom=candleRoom;');
   shader.fragmentShader='varying vec2 vCandleRoom;uniform float candleNight,candleTime;\n'+candleFlickerGLSL+shader.fragmentShader;
   shader.fragmentShader=shader.fragmentShader.replace('#include <emissivemap_fragment>',`#include <emissivemap_fragment>
    if(candleNight>.001&&vCandleRoom.x>.001){
     float strength=candleNight*vCandleRoom.x*candleFlicker(vCandleRoom.y);
     vec2 uv=vMapUv;
     float lum=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
     float middle=1.-smoothstep(.24,.43,abs(uv.x-.5));
     float edge=smoothstep(.018,.075,uv.y)*(1.-smoothstep(.94,.995,uv.y));
     float aperture=(1.-smoothstep(.018,.14,lum))*middle*edge;
     vec2 coreUV=(uv-vec2(.5,.40))*vec2(5.,2.1);float core=.65+.35*exp(-dot(coreUV,coreUV));
     float fabric=(.055+.20*sqrt(clamp(lum,0.,1.)))*(.48+.52*middle)*edge;
     // Once the aperture becomes subpixel, conserve room emission instead of letting texture mipmaps erase it.
     float distant=smoothstep(.085,.44,max(length(dFdx(uv)),length(dFdy(uv))));
     ${i===2?'float light=mix(fabric*.67,.13*edge,distant);':'float light=mix(aperture*core*2.35+fabric*(1.-aperture*.80),(.72+.14*middle)*edge,distant);'}
     totalEmissiveRadiance+=vec3(1.,.48,.16)*light*strength;
    }
   `);
  };
  return m;
 });
 const candleSites=[];
 const paneMat=new THREE.MeshStandardMaterial({color:0xb8c9cd,opacity:.12,transparent:true,roughness:.24,metalness:.1,depthWrite:false,side:THREE.DoubleSide});
 const revealMat=material(0x766c5c),churchStoneTrim=material(0xc3b59c),gutterMat=new THREE.MeshStandardMaterial({color:0x747775,roughness:.66,metalness:.35,side:THREE.DoubleSide});
 function gutterSegment(a,b){
  const dx=b[0]-a[0],dz=b[2]-a[2],len=Math.hypot(dx,dz);if(len<.65)return;
  const nx=-dz/len,nz=dx/len,pts=[],r=.085;
  const at=(p,t)=>[p[0]+nx*r*Math.cos(t),p[1]-data.minElevation-.055-r*Math.sin(t),p[2]+nz*r*Math.cos(t)];
  for(let i=0;i<6;i++){const u=i*Math.PI/6,v=(i+1)*Math.PI/6,p=at(a,u),q=at(b,u),c=at(b,v),d=at(a,v);pts.push(...p,...q,...c,...p,...c,...d)}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pts,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(new Float32Array(pts.length/3*2),2));g.computeVertexNormals();append(g,gutterMat);
 }
 function drainPipe(a,b,r=.037){
  const from=new THREE.Vector3(a[0],a[1]-data.minElevation,a[2]),to=new THREE.Vector3(b[0],b[1]-data.minElevation,b[2]),delta=new THREE.Vector3().subVectors(to,from),length=delta.length();if(length<.025)return;
  const base=new THREE.CylinderGeometry(r,r,length,7,1,false),g=base.toNonIndexed();base.dispose();const q=new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),delta.normalize());g.applyQuaternion(q);g.translate((from.x+to.x)/2,(from.y+to.y)/2,(from.z+to.z)/2);append(g,gutterMat);
 }
 // Separate physical relief UVs from the original aerial colour texture.
 function roofUV(g,face){
  const n=g.attributes.normal,p=g.attributes.position,ring=face.roofUVReference||face.rings[0];let ux=0,uz=0,best=0;
  for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length],dx=b[0]-a[0],dz=b[2]-a[2],len=Math.hypot(dx,dz);if(len>best&&Math.abs(b[1]-a[1])<Math.max(.055,len*.035)){best=len;ux=dx/len;uz=dz/len}}
  const normal=new THREE.Vector3(n.getX(0),n.getY(0),n.getZ(0));if(face.roofUVReference){const a=new THREE.Vector3(...ring[0]);for(let i=1;i<ring.length-1;i++){const cross=new THREE.Vector3(...ring[i]).sub(a).cross(new THREE.Vector3(...ring[i+1]).sub(a));if(cross.lengthSq()>1e-8){normal.copy(cross.normalize());break}}}if(normal.y<0)normal.negate();
  // For steep roofs a level eave/ridge is perpendicular to the actual fall line.
  const horizontal=Math.hypot(normal.x,normal.z);
  if(horizontal>.025){const ax=-normal.z/horizontal,az=normal.x/horizontal,sign=best&&ax*ux+az*uz<0?-1:1;ux=ax*sign;uz=az*sign}
  else if(!best){ux=1;uz=0}
  const up=new THREE.Vector3().crossVectors(normal,new THREE.Vector3(ux,0,uz)).normalize();if(up.y<0)up.negate();
  const origin=ring.reduce((a,b)=>a[1]<b[1]?a:b),uv=[];
  for(let i=0;i<p.count;i++){const x=p.getX(i)-origin[0],y=p.getY(i)-(origin[1]-data.minElevation),z=p.getZ(i)-origin[2];uv.push((x*ux+z*uz)/(3.20*tileScale),(x*up.x+y*up.y+z*up.z)/(2.85*tileScale))}
  g.setAttribute('uv1',new THREE.Float32BufferAttribute(uv,2));
 }
 function append(g,mat){
  const a=g.attributes.position,n=g.attributes.normal,u=g.attributes.uv,k=surface.get(mat),facade=(walls.includes(mat)||barnWalls.includes(mat))&&Math.abs(n.getY(0))<.85,barn=barnWalls.includes(mat)||barnPartMats.has(mat),trim=woodFacadeMats.has(mat)||barnPartMats.has(mat);let facadeX=0,facadeZ=0,flip=false;
  // One stable UV basis per face: no alternating per-triangle UV axes or mirrored relief.
  if(facade||trim){
   let vx=n.getX(0),vz=n.getZ(0),len=Math.hypot(vx,vz);if(len<.001){vx=0;vz=1;len=1}
   vx/=len;vz/=len;
   if(facade){let cx=0,cz=0;for(let i=0;i<a.count;i++){cx+=a.getX(i)/a.count;cz+=a.getZ(i)/a.count}
    if((cx-buildingCenter[0])*vx+(cz-buildingCenter[1])*vz<0){vx=-vx;vz=-vz}facadeX=vx;facadeZ=vz;flip=n.getX(0)*vx+n.getZ(0)*vz<0;}
   const scale=barn?(hasHistoricalMaps(custom,'economy-wall')?1:2):facade?(k||1):.7;
   for(let i=0;i<a.count;i++){
    if(barn&&!hasHistoricalMaps(custom,'economy-wall'))u.setXY(i,(a.getX(i)*vz-a.getZ(i)*vx)/2,a.getY(i)/4);
    else if(Math.abs(n.getY(i))>.85&&trim)u.setXY(i,a.getX(i)/scale,a.getZ(i)/scale);
    else if(trim&&g.userData.verticalGrain)u.setXY(i,a.getY(i)/scale,-(a.getX(i)*vz-a.getZ(i)*vx)/scale);
    else u.setXY(i,(a.getX(i)*vz-a.getZ(i)*vx)/scale,a.getY(i)/scale);
   }
  }else if(k){const uvScale=g.userData.roofRelief? k*tileScale:k;for(let i=0;i<a.count;i++){const nx=Math.abs(n.getX(i)),ny=Math.abs(n.getY(i)),nz=Math.abs(n.getZ(i));if(ny>.35){const vx=n.getX(i),vz=n.getZ(i),len=Math.hypot(vx,vz);if(len>.001)u.setXY(i,(a.getX(i)*vz-a.getZ(i)*vx)/len/uvScale,(a.getX(i)*vx+a.getZ(i)*vz)/len/Math.max(.35,ny)/uvScale);else u.setXY(i,a.getX(i)/uvScale,a.getZ(i)/uvScale)}else u.setXY(i,(nx>nz?a.getZ(i):a.getX(i))/uvScale,a.getY(i)/uvScale)}}
  let bucket=buckets.get(mat);if(!bucket){bucket={p:[],uv:[],uv1:[],n:[],ground:[],candle:[],ranges:[]};buckets.set(mat,bucket)}const start=bucket.p.length/9,u1=g.attributes.uv1||u,interior=interiorMats.includes(mat),candle=g.userData.candleRoom||[0,0];
  for(let i=0;i<a.count;i+=3){
   // Coincident input triangles (including reversed duplicates) must not compete for depth.
   if(facade){const key=[i,i+1,i+2].map(j=>[a.getX(j),a.getY(j),a.getZ(j)].map(v=>Math.round(v*1000)).join(',')).sort().join('|');if(wallTriangles.has(key))continue;wallTriangles.add(key)}
   for(const j of flip?[i,i+2,i+1]:[i,i+1,i+2]){bucket.p.push(a.getX(j),a.getY(j),a.getZ(j));bucket.n.push(facade?facadeX:n.getX(j),facade?0:n.getY(j),facade?facadeZ:n.getZ(j));bucket.uv.push(u.getX(j),u.getY(j));bucket.uv1.push(u1.getX(j),u1.getY(j));if(interior)bucket.candle.push(...candle);if(wallDirtMats.has(mat)){const y=terrainHeight(data,a.getX(j),a.getZ(j))-data.minElevation;bucket.ground.push(Number.isFinite(y)?y:0)}}
  }
  if(bucket.p.length/9>start){const last=bucket.ranges.at(-1);if(last?.index===buildingIndex)last.end=bucket.p.length/9;else bucket.ranges.push({start,end:bucket.p.length/9,index:buildingIndex})}g.dispose();
 }

 function inside(poly,x,y){let c=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])c=!c}return c}
 function windows(f,center,economy=false,mainDoor=false,church=false,allowCut=true){
  if(f.kind!=='wall'||!f.rings?.[0]||f.rings[0].length<3)return;
  // Do not embellish the castle ruin with guessed residential windows.
  if(data.castle&&!explicitCastle&&Math.hypot(center[0]-data.castle[0],center[1]-data.castle[1])<95)return;
  const r=f.rings[0],yMin=Math.min(...r.map(x=>x[1])),yMax=Math.max(...r.map(x=>x[1]));
  if(yMax-yMin<1.15)return;
  let a=r[0],b=r[1],width=0;
  for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){let d=Math.hypot(r[j][0]-r[i][0],r[j][2]-r[i][2]);if(d>width){width=d;a=r[i];b=r[j]}}
  if(width<1.35)return;
  let ux=(b[0]-a[0])/width,uz=(b[2]-a[2])/width,nx=-uz,nz=ux;
  // A true vertical wall projects to a narrow strip in plan, not a roof.
  if(r.some(v=>Math.abs((v[0]-a[0])*nx+(v[2]-a[2])*nz)>.35))return;
  if((a[0]+b[0])*.5*nx+(a[2]+b[2])*.5*nz-center[0]*nx-center[1]*nz<0){nx=-nx;nz=-nz}
  const poly=r.map(v=>[(v[0]-a[0])*ux+(v[2]-a[2])*uz,v[1]-yMin]);
  const openings=[];const cut=allowCut&&(f.rings||[]).length===1,frameBounds=[];openingBounds.set(f,frameBounds);
  const localDepth=r.map(p=>(p[0]-a[0])*nx+(p[2]-a[2])*nz),triangles=localDepth.some(d=>Math.abs(d)>.007)?THREE.ShapeUtils.triangulateShape(poly.map(p=>new THREE.Vector2(...p)),[]):[];
  function wallDepth(u,v){for(const [i,j,k] of triangles){const p=poly[i],q=poly[j],r=poly[k],dx=q[0]-p[0],dy=q[1]-p[1],ex=r[0]-p[0],ey=r[1]-p[1],det=dx*ey-dy*ex;if(Math.abs(det)<1e-8)continue;const x=u-p[0],y=v-p[1],m=(x*ey-y*ex)/det,n=(dx*y-dy*x)/det;if(m>=-.001&&n>=-.001&&m+n<=1.001)return localDepth[i]*(1-m-n)+localDepth[j]*m+localDepth[k]*n}return 0}
  const wallPoint=(u,v,off)=>{const d=wallDepth(u,v)+off;return [a[0]+ux*u+nx*d,yMin+v,a[2]+uz*u+nz*d]};
  function rememberOpening(u,v,w,h){frameBounds.push([wallPoint(u-w/2-.10,v-h/2-.10,0),wallPoint(u+w/2+.10,v+h/2+.10,0)])}
  function solidReturn(front,back,mat){for(let i=0;i<front.length;i++){const j=(i+1)%front.length,g=faceGeometry({rings:[[front[i],front[j],back[j],back[i]]]},data.minElevation,data.size);if(g)append(g,mat)}}

  function quad(u,v,w,h,off,mat,mapped=false,candleRoom=null){const shape=[[-1,-1],[1,-1],[1,1],[-1,1]],rr=shape.map(([i,j])=>wallPoint(u+i*w/2,v+j*h/2,off));const g=faceGeometry({rings:[rr]},data.minElevation,data.size);if(g){g.userData.verticalGrain=h>w*1.6;if(candleRoom)g.userData.candleRoom=candleRoom;if(mapped){const p=g.attributes.position,uv=g.attributes.uv;for(let i=0;i<p.count;i++)uv.setXY(i,((p.getX(i)-a[0])*ux+(p.getZ(i)-a[2])*uz-u+w/2)/w,(p.getY(i)+data.minElevation-yMin-v+h/2)/h)}append(g,mat);if(mat===frameMat&&off>.015)solidReturn(rr,shape.map(([i,j])=>wallPoint(u+i*w/2,v+j*h/2,Math.min(-.025,off-.045))),mat)}}
  // Stable occupancy independent of geometry RNG; adjacent windows often share a room.
  const houseSeed=(Math.imul(Math.round(center[0]*12),73856093)^Math.imul(Math.round(center[1]*12),19349663))|0;
  const occupancy=candleHash(houseSeed),facadeSeed=houseSeed^Math.imul(Math.round(nx*32),83492791)^Math.imul(Math.round(nz*32),2654435761);
  function roomLight(v,col,attic=false){
   if(occupancy<.30)return [0,0];
   const rowSeed=facadeSeed^Math.imul(Math.round((yMin+v)*2),1597334677),groupSize=candleHash(rowSeed^0x42c8)<.22?1:candleHash(rowSeed^0x95ac)<.65?2:3,offset=Math.floor(candleHash(rowSeed^0x6319)*groupSize);
   const roomSeed=rowSeed^Math.imul(Math.floor((col+offset)/groupSize)+1,0x45d9f3b);
   const chance=attic?.15:occupancy>.75?.73:.45;
   return candleHash(roomSeed^0x71a47)>chance?[0,0]:[.62+candleHash(roomSeed^0x4ca42)*.55,candleHash(roomSeed^0xabc23)*3];
  }
  function windowBox(u,v,w,h,variant,col=0,attic=false){
   const iw=w*.79,ih=h*.84,depth=cut?-.15:.018,point=wallPoint;rememberOpening(u,v,w,h);
   const corners=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>[u+x*iw/2,v+y*ih/2]);
   if(cut){openings.push(corners.map(([x,y])=>point(x,y,0)));
    for(let i=0;i<4;i++){const p=corners[i],q=corners[(i+1)%4],g=faceGeometry({rings:[[point(...p,0),point(...q,0),point(...q,depth),point(...p,depth)]]},data.minElevation,data.size);if(g)append(g,revealMat)}
   }
   const side=(w-iw)/2,top=(h-ih)/2;
   if(!cut)quad(u,v,w+.025,h+.025,.009,revealMat);
   for(const sign of [-1,1]){quad(u+sign*(iw+side)/2,v,side+.065,h+.045,.043,frameMat);quad(u,v+sign*(ih+top)/2,iw+.075,top+.065,.044,frameMat)}
   const pattern=Math.min(2,Math.floor(variant*3)),interior=interiorMats[pattern],room=roomLight(v,col,attic);
   quad(u,v,iw+.035,ih+.035,cut?depth:.023,interior,true,room);
   if(room[0]>0){const p=wallPoint(u,v,.10);candleSites.push({x:p[0],y:p[1],z:p[2],nx,nz,w:iw,power:room[0]*(pattern===2?.12:.92),phase:room[1]});}
   if(cut){quad(u,v,iw+.08,ih+.08,depth-.025,revealMat);quad(u,v,iw,ih,-.025,paneMat);}
  }
  if(economy){
   // Farm buildings have broad doors and small ventilation openings, not domestic rows of windows.
   const w=Math.min(3.2,width*.55),h=Math.min(2.9,(yMax-yMin)*.72),u=width*.5,v=h*.5+.08;
   if(mainDoor&&w>1.3&&[[-w/2,-h/2],[w/2,-h/2],[w/2,h/2],[-w/2,h/2]].every(([dx,dy])=>inside(poly,u+dx,v+dy))){const offset=.12,post=.09,leaf=(w-.08)/2;
    for(const side of [-1,1]){
     quad(u+side*(w+post)/2,v,post,h,offset,activeBarnFrame);
     quad(u+side*(w-leaf)/2,v,leaf,h,offset,activeBarnDoor);
    }
    quad(u,v,.08,h,offset,activeBarnFrame);
    quad(u,v+(h+post)/2,w+2*post,post,offset,activeBarnFrame)}
   const ventY=Math.min(yMax-yMin-.5,3.8);if(ventY>1.9)for(let k=1;k<=Math.min(3,Math.floor(width/3));k++){let x=k*width/(Math.min(3,Math.floor(width/3))+1);if((!mainDoor||Math.abs(x-u)>w/2+.3||ventY-.28>v+h/2+.12)&&[[-.17,-.28],[.17,-.28],[.17,.28],[-.17,.28]].every(([dx,dy])=>inside(poly,x+dx,ventY+dy)))quad(x,ventY,.34,.56,.05,activeBarnDoor)}
   return;
  }
  const seed=(Math.imul(buildingIndex+1,2654435761)>>>0),style=seed%4,w=[.87,1.10,.77,.95][style],h=[1.30,1.16,1.48,1.36][style];
  if(church){
   const cols=Math.max(1,Math.floor(width/3.5)),ww=Math.min(1.35,width/(cols+1)*.66),hh=Math.min(4.5,(yMax-yMin)*.53);
   const archShape=[[-.5,-.5],[.5,-.5],[.5,.20],[.29,.36],[0,.5],[-.29,.36],[-.5,.20]];
   const arch=(u,v,w,h,off)=>archShape.map(([i,j])=>wallPoint(u+i*w,v+j*h,off));
   function add(rings,mat){const g=faceGeometry({rings},data.minElevation,data.size);if(g)append(g,mat)}
   for(let i=0;i<cols;i++){
    const u=(i+1)*width/(cols+1),v=Math.min(yMax-yMin-hh/2-.3,Math.max(hh/2+1.1,(yMax-yMin)*.46));
    if(!archShape.every(([x,y])=>inside(poly,u+x*ww,v+y*hh)))continue;
    const iw=ww*.77,ih=hh*.87,front=.042,depth=cut?-.31:.014,outer=arch(u,v,ww,hh,front),inner=arch(u,v,iw,ih,front),back=arch(u,v,iw,ih,depth);
    if(cut)openings.push(arch(u,v,iw,ih,0));
    add([outer,inner],churchStoneTrim);solidReturn(outer,arch(u,v,ww,hh,-.025),churchStoneTrim);
    for(let k=0;k<inner.length;k++){const j=(k+1)%inner.length;add([[inner[k],inner[j],back[j],back[k]]],revealMat)}
    add([back],glassMat);quad(u,v-.07,.065,ih*.82,depth+.025,frameMat);quad(u,v-.18,iw*.94,.07,depth+.026,frameMat);
   }return openings;
  }
  const rng=histRandom(seed^Math.round(a[0]*137+a[2]*71)),total=yMax-yMin;
  const baseW=[.76,.94,1.08,1.28,1.48,.88][seed%6],baseH=[1.16,1.32,1.48,1.22][style];
  function span(v){const xs=[];for(let i=0;i<poly.length;i++){const p=poly[i],q=poly[(i+1)%poly.length];if((p[1]>v)===(q[1]>v))continue;xs.push(p[0]+(q[0]-p[0])*(v-p[1])/(q[1]-p[1]))}xs.sort((a,b)=>a-b);let best=null;for(let i=0;i+1<xs.length;i+=2)if(!best||xs[i+1]-xs[i]>best[1]-best[0])best=[xs[i],xs[i+1]];return best}
  function fits(u,v,ww,hh){return [[-1,-1],[1,-1],[1,1],[-1,1],[0,-1],[0,1]].every(([x,y])=>inside(poly,u+x*(ww/2+.12),v+y*(hh/2+.12)))}
  function roundWindow(u,v,radius,off,mat){const rr=Array.from({length:20},(_,i)=>{const t=i*Math.PI/10,x=u+Math.cos(t)*radius,y=v+Math.sin(t)*radius;return wallPoint(x,y,off)});const g=faceGeometry({rings:[rr]},data.minElevation,data.size);if(g)append(g,mat)}
  const lower=span(Math.min(1.5,total*.35)),upper=span(total*.78),gable=!!(lower&&upper&&(upper[1]-upper[0])<(lower[1]-lower[0])*.68);
  const knownLevels=buildingStoreys&&buildingFloorBase!==null&&buildingWallHeight!==null,floors=knownLevels?buildingStoreys:Math.min(buildingStoreys??5,Math.floor((total-.45)/2.5)),shift=(rng()-.5)*.24,step=knownLevels?buildingWallHeight/buildingStoreys:2.6;
  let highest=0;
  for(let j=0;j<floors;j++){
   const v=knownLevels?buildingFloorBase-yMin+(j+.53)*step:1.5+j*step,row=span(v);if(!row||v<=0||v>=total)continue;
   const available=row[1]-row[0],taper=gable&&available<width*.82;
   const ww=baseW,hh=baseH,cols=Math.min(taper?3:12,Math.max(1,Math.floor((available-.65)/(ww+.85))));if(cols<1)continue;
   for(let i=0;i<cols;i++){
    const u=row[0]+(i+1)*available/(cols+1)+shift;
    const variant=rng(),fw=ww*(variant<.12?1.22:variant>.92?.78:1),fh=hh*(variant>.92?.82:1);
    if(cols>2&&rng()<.055)continue;
    if(!fits(u,v,fw,fh)||yMin+v-fh/2<heightAt(a[0]+ux*u,a[2]+uz*u)+.18)continue;
    windowBox(u,v,fw,fh,variant,i);
    if(seed%11!==0)quad(u,v,.052,fh*.84,.047,frameMat);
    if(seed%3===0||fw>1.25)quad(u,v,fw*.79,.052,.048,frameMat);
    if(fw>1.25&&seed%2===0){quad(u-fw*.26,v,.04,fh*.84,.049,frameMat);quad(u+fw*.26,v,.04,fh*.84,.073,frameMat)}
    highest=Math.max(highest,v+fh/2);
   }
  }
  // Attic storeys are separate from the documented residential storeys.
  const eave=knownLevels?buildingFloorBase+buildingWallHeight-yMin:Math.max(0,highest+.45);
  const triangular=gable||r.length===3||(knownLevels&&total-eave>1.25&&upper&&(upper[1]-upper[0])<width*.85);
  if(triangular){
   for(let v=Math.max(baseH/2+.25,eave+baseH/2+.25,highest+baseH/2+.45);v<total-.55;v+=Math.max(2.05,baseH+.65)){
    const row=span(v);if(!row)continue;const available=row[1]-row[0],ww=baseW,hh=baseH;
    if(available<ww+.5)continue;
    for(let cols=Math.min(3,Math.max(1,Math.floor((available-.65)/(ww+.85))));cols>=1;cols--){
     const us=Array.from({length:cols},(_,i)=>row[0]+(i+1)*available/(cols+1));
     if((cols>1&&available/(cols+1)<ww+.65)||!us.every(u=>fits(u,v,ww,hh)&&yMin+v-hh/2>heightAt(a[0]+ux*u,a[2]+uz*u)+.18))continue;
     for(const [col,u] of us.entries()){windowBox(u,v,ww,hh,.5,col,true);quad(u,v,.045,hh*.84,.047,frameMat)}
     highest=Math.max(highest,v+hh/2);break;
    }
   }
   for(let v=total-.55;v>highest+.45;v-=.15){const row=span(v),rad=.25;if(!row||v-rad<highest+.22)continue;const u=(row[0]+row[1])/2;if(!fits(u,v,rad*2,rad*2))continue;rememberOpening(u,v,rad*2,rad*2);roundWindow(u,v,rad,.035,frameMat);roundWindow(u,v,rad*.76,.045,glassMat);quad(u,v,.045,rad*1.5,.055,frameMat);break}
  }
  if(!frameBounds.length&&!triangular){for(let v=Math.min(total-.65,1.5);v<total-.45;v+=.35){const row=span(v);if(!row)continue;const u=(row[0]+row[1])/2,ww=Math.min(.82,(row[1]-row[0])*.48),hh=Math.min(1.12,total*.55);if(ww>.4&&fits(u,v,ww,hh)&&yMin+v-hh/2>heightAt(a[0]+ux*u,a[2]+uz*u)+.18){windowBox(u,v,ww,hh,.5);quad(u,v,.045,hh*.84,.047,frameMat);break}}}


  return openings;
 }
 // Use the very same triangulated heightfield as the ground mesh, not a
 // single average ground height. Foundations continue existing walls downwards.
 function heightAt(x,z){return terrainHeight(data,x,z)}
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
 // Seal only exposed roof edges that have no matching wall. Keep real
 // LoD2 facades/towers and roofless ruins; do not extrude every roof face.
 // Connected paint runs: a slight facade bend is not a new decorative corner.
 function paintBuildingFacades(faces,center,trim,features=null){
  if(!trim)return;const walls=[];
  for(const f of faces){const r=f.rings?.[0];if(!r||r.length<3)continue;
   let a=r[0],b=r[1],w=0;for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){const l=Math.hypot(r[j][0]-r[i][0],r[j][2]-r[i][2]);if(l>w){w=l;a=r[i];b=r[j]}}
   if(w<.12)continue;const ux=(b[0]-a[0])/w,uz=(b[2]-a[2])/w;let nx=-uz,nz=ux;
   if(((a[0]+b[0])*.5-center[0])*nx+((a[2]+b[2])*.5-center[1])*nz<0){nx=-nx;nz=-nz}
   if(r.some(v=>Math.abs((v[0]-a[0])*nx+(v[2]-a[2])*nz)>.35))continue;
   const poly=r.map(p=>[(p[0]-a[0])*ux+(p[2]-a[2])*uz,p[1]]),lo=Math.min(...poly.map(p=>p[0])),hi=Math.max(...poly.map(p=>p[0])),base=Math.min(...poly.map(p=>p[1])),top=Math.max(...poly.map(p=>p[1]));
   if(top-base<.35)continue;
   const pos=(u,y,off=.025)=>[a[0]+ux*u+nx*off,y,a[2]+uz*u+nz*off],ends=[pos(lo,0,0),pos(hi,0,0)];
   function span(y){const xs=[];for(let i=0;i<poly.length;i++){const p=poly[i],q=poly[(i+1)%poly.length];if((p[1]>y)!==(q[1]>y))xs.push(p[0]+(q[0]-p[0])*(y-p[1])/(q[1]-p[1]))}return xs.length?Math.max(...xs)-Math.min(...xs):0}
   let eave=top;for(let y=base+Math.min(1.8,(top-base)*.55);y<top-.12;y+=.12){if(span(y)<(hi-lo)*.88){eave=y;break}}
   const openings=(openingBounds.get(f)||[]).map(r=>{const us=r.map(p=>(p[0]-a[0])*ux+(p[2]-a[2])*uz),ys=r.map(p=>p[1]);return [Math.min(...us),Math.max(...us),Math.min(...ys),Math.max(...ys)]});walls.push({poly,lo,hi,base,top,eave,ux,uz,nx,nz,pos,ends,openings,adj:[[],[]],group:walls.length});
  }
  if(!walls.length)return;const buildingBase=Math.min(...walls.map(w=>w.base));
  const root=i=>{while(walls[i].group!==i){walls[i].group=walls[walls[i].group].group;i=walls[i].group}return i},cos=Math.cos(12*Math.PI/180);
  for(let i=0;i<walls.length;i++)for(let j=0;j<i;j++){const a=walls[i],b=walls[j];if(a.nx*b.nx+a.nz*b.nz<cos||Math.min(a.top,b.top)-Math.max(a.base,b.base)<.15)continue;
   for(let k=0;k<2;k++)for(let l=0;l<2;l++){const sign=k===l?-1:1;if(sign*(a.ux*b.ux+a.uz*b.uz)<cos||Math.hypot(a.ends[k][0]-b.ends[l][0],a.ends[k][2]-b.ends[l][2])>.38)continue;a.adj[k].push([b,l]);b.adj[l].push([a,k]);walls[root(i)].group=root(j)}
  }
  const runs=new Map();
  for(let i=0;i<walls.length;i++){const w=walls[i],k=root(i);if(!runs.has(k))runs.set(k,[]);runs.get(k).push(w);w.corner=w.adj.map(a=>a.length?Infinity:0)}
  // Distance from the actual corner, including short adjoining kinked wall pieces.
  for(let n=0;n<Math.min(walls.length,12);n++)for(const w of walls)for(let k=0;k<2;k++){w.corner[k]=Math.min(w.corner[k],w.corner[1-k]+w.hi-w.lo,...w.adj[k].map(([q,l])=>q.corner[l]))}
  for(const run of runs.values()){
   const breadth=run.reduce((a,w)=>a+w.hi-w.lo,0),tops=run.map(w=>w.eave).sort((a,b)=>a-b),eave=buildingFloorBase!==null&&buildingWallHeight!==null?Math.min(tops[Math.floor(tops.length/2)],buildingFloorBase+buildingWallHeight):tops[Math.floor(tops.length/2)],stripe=.27;
   if(breadth<2.6||eave-buildingBase<2.2)continue;
   for(const w of run){
    function band(x0,x1,y0,y1,from=0){if(x1-x0<.005||y1-y0<.005)return;for(let i=from;i<w.openings.length;i++){const [a,b,c,d]=w.openings[i];if(b<=x0||a>=x1||d<=y0||c>=y1)continue;band(x0,Math.min(a,x1),y0,y1,i+1);band(Math.max(b,x0),x1,y0,y1,i+1);band(Math.max(a,x0),Math.min(b,x1),y0,Math.min(c,y1),i+1);band(Math.max(a,x0),Math.min(b,x1),Math.max(d,y0),y1,i+1);return}let r=w.poly.slice();for(const [k,s,limit] of [[0,-1,x0],[0,1,x1],[1,-1,y0],[1,1,y1]]){const out=[];for(let i=0;i<r.length;i++){const p=r[i],q=r[(i+1)%r.length],a=s*(p[k]-limit)<=0,b=s*(q[k]-limit)<=0;if(a)out.push(p);if(a!==b){const t=(limit-p[k])/(q[k]-p[k]);out.push([p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t])}}r=out;if(r.length<3)return}const g=faceGeometry({rings:[r.map(([x,y])=>w.pos(x,y))]},data.minElevation,data.size);if(g)append(g,trim)}
    function foot(u){let lo=Infinity;for(let i=0;i<w.poly.length;i++){const p=w.poly[i],q=w.poly[(i+1)%w.poly.length];if(u<Math.min(p[0],q[0])-.00001||u>Math.max(p[0],q[0])+.00001)continue;lo=Math.min(lo,Math.abs(p[0]-q[0])<.00001?Math.min(p[1],q[1]):p[1]+(q[1]-p[1])*(u-p[0])/(q[0]-p[0]))}return lo}
    function pilaster(a,b){if(b-a<.004)return;band(a,b,w.base-.005,Math.min(w.top,eave));const y0=foot(a),y1=foot(b),p=w.pos(a,y0),q=w.pos(b,y1),z0=Math.min(y0,heightAt(p[0],p[2])-.045),z1=Math.min(y1,heightAt(q[0],q[2])-.045);if(!Number.isFinite(y0+y1+z0+z1)||Math.max(y0-z0,y1-z1)<.01)return;const g=faceGeometry({rings:[[p,q,w.pos(b,z1),w.pos(a,z0)]]},data.minElevation,data.size);if(g)append(g,trim)}
    const left=w.lo+Math.max(0,Math.min(w.hi-w.lo,stripe-w.corner[0])),right=w.hi-Math.max(0,Math.min(w.hi-w.lo,stripe-w.corner[1]));
    if(!features||features.vertical){if(left>=right)pilaster(w.lo,w.hi);else{pilaster(w.lo,left);pilaster(right,w.hi)}}
    if(!features||features.horizontal){
    const floorBase=buildingFloorBase??buildingBase,floorStep=buildingWallHeight!==null&&buildingStoreys?buildingWallHeight/buildingStoreys:2.6;for(let floor=1;(!buildingStoreys||floor<buildingStoreys)&&floorBase+floor*floorStep+.10<eave-.12;floor++){const y=floorBase+floor*floorStep;const level=[0,-.16,.16,-.32,.32,-.48,.48].map(d=>y+d).find(h=>h+.12<eave-.12&&run.every(w=>w.openings.every(p=>h+.12<=p[2]||h-.12>=p[3])));if(level!==undefined)band(features&&!features.vertical?w.lo:left,features&&!features.vertical?w.hi:right,level-.09,level+.09);}
    band(features&&!features.vertical?w.lo:left,features&&!features.vertical?w.hi:right,eave-.23,eave-.06);}
   }
  }
 }
 function closeMissingWalls(b,mat,renderedWalls,center,economy,church){
  if(b.type==='ruin'||b.footprint_locked||b.roof_coverage_repaired)return;
  const roofs=b.unflaredRoofFaces||(b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind));
  const walls=renderedWalls;
  const edges=[];
  for(const f of roofs)for(const r of f.rings||[])for(let i=0;i<r.length;i++){const a=r[i],q=r[(i+1)%r.length];if(Math.hypot(q[0]-a[0],q[2]-a[2])>.08)edges.push({a,q,f})}
  function nearLine(a,q,x,z,tol){const dx=q[0]-a[0],dz=q[2]-a[2],d=dx*dx+dz*dz;if(d<.0064)return null;const t=((x-a[0])*dx+(z-a[2])*dz)/d;if(t<-.02||t>1.02||Math.hypot(x-a[0]-t*dx,z-a[2]-t*dz)>tol)return null;return t}
  if(edges.length>700)return;
  const wallLines=[];
  for(const f of walls){const r=f.rings?.[0]||[];let a=r[0],q=r[0],d=0;for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){let v=Math.hypot(r[i][0]-r[j][0],r[i][2]-r[j][2]);if(v>d){d=v;a=r[i];q=r[j]}}if(d>.1&&r.every(v=>nearLine(a,q,v[0],v[2],.2)!==null)&&Math.max(...r.map(v=>v[1]))-Math.min(...r.map(v=>v[1]))>.2)wallLines.push({a,q,r})}
  // Only collinear, overlapping facade segments may define the bottom of a
  // reconstructed wall. Perpendicular walls touching its corners must never
  // pull the foot of the missing facade upward into a trapezoid.
  function parallel(a,q,v,w){const dx=q[0]-a[0],dz=q[2]-a[2],ex=w[0]-v[0],ez=w[2]-v[2],l=Math.hypot(dx,dz)*Math.hypot(ex,ez);return l>1e-8&&Math.abs(dx*ex+dz*ez)/l>.985}
  function lineTop(e,x,z,y,extend=false){if(!e)return -Infinity;const dx=e.q[0]-e.a[0],dz=e.q[2]-e.a[2],d=dx*dx+dz*dz;
   const u=extend?THREE.MathUtils.clamp(((x-e.a[0])*dx+(z-e.a[2])*dz)/d,0,1):nearLine(e.a,e.q,x,z,.40);if(u===null)return -Infinity;
   const line=e.r.map(v=>[((v[0]-e.a[0])*dx+(v[2]-e.a[2])*dz)/d,v[1]]);let top=-Infinity;
   for(let i=0;i<line.length;i++){const [a,b]=line[i],[c,f]=line[(i+1)%line.length];if(u<Math.min(a,c)-.015||u>Math.max(a,c)+.015)continue;if(Math.abs(a-c)<1e-6)top=Math.max(top,b,f);else top=Math.max(top,b+(f-b)*THREE.MathUtils.clamp((u-a)/(c-a),0,1));}
   return Math.min(y,top);
  }
  function roofPlane(f){
   const r=f.rings?.[0]||[];if(r.length<3)return null;const a=new THREE.Vector3(...r[0]);let n=null;
   for(let i=1;i<r.length-1;i++){const c=new THREE.Vector3(...r[i]).sub(a).cross(new THREE.Vector3(...r[i+1]).sub(a));if(Math.abs(c.y)>1e-5){n=c;break}}
   if(!n)return null;const ring=r.map(p=>[p[0],p[2]]),holes=(f.rings||[]).slice(1).map(h=>h.map(p=>[p[0],p[2]]));
   return {f,inside:(x,z)=>inside(ring,x,z)&&!holes.some(h=>inside(h,x,z)),height:(x,z)=>a.y-(n.x*(x-a.x)+n.z*(z-a.z))/n.y};
  }
  const planes=roofs.map(roofPlane).filter(Boolean);
  for(const edge of edges){
   const {a,q,f}=edge,len=Math.hypot(q[0]-a[0],q[2]-a[2]),n=Math.max(1,Math.ceil(len/.65)),at=t=>a.map((v,i)=>v+(q[i]-v)*t);
   const candidates=wallLines.filter(e=>parallel(a,q,e.a,e.q)&&Math.abs((e.a[0]-a[0])*(q[2]-a[2])-(e.a[2]-a[2])*(q[0]-a[0]))/len<.40);
   const choose=(x,y,z)=>{let best=null,top=-Infinity;for(const e of candidates){const h=lineTop(e,x,z,y);if(h>top){top=h;best=e}}return {e:best,top}};
   let run=-1,support=null,lowerPlane=null;
   function cap(first,last,e,plane){
    if(last<=first)return;const top=[],bottom=[];
    for(let j=first;j<=last;j++){const v=at(j/n),ground=heightAt(v[0],v[2])-.25,h=e?lineTop(e,v[0],v[2],v[1],true):ground;
     // All vertices of an unsupported facade retain the same vertical outline.
     // A lower roof may be a real dormer base, but only when it supports the run.
     let base=Number.isFinite(h)?Math.max(ground,h):ground;if(plane)base=Math.max(base,plane.height(v[0],v[2]));
     top.push(v);bottom.push([v[0],Math.min(v[1],base),v[2]]);
    }
    const face={kind:'wall',rings:[top.concat(bottom.reverse())]},g=faceGeometry(face,data.minElevation,data.size);if(g){append(g,mat);windows(face,center,economy,false,church,false)}
   }
   for(let i=0;i<n;i++){
    const [x,y,z]=at((i+.5)/n),seam=edges.some(e=>{if(e.f===f||!parallel(a,q,e.a,e.q))return false;const t=nearLine(e.a,e.q,x,z,.12);return t!==null&&Math.abs(e.a[1]+(e.q[1]-e.a[1])*t-y)<.25});
    const {e,top}=choose(x,y,z),nx=-(q[2]-a[2])/len*.18,nz=(q[0]-a[0])/len*.18,internal=b.type==='lod2'&&planes.some(p=>p.inside(x+nx,z+nz))&&planes.some(p=>p.inside(x-nx,z-nz)),missing=!seam&&!internal&&top<y-.12;
    let plane=null,best=heightAt(x,z);
    if(missing){const p0=at((i+.18)/n),p1=at((i+.82)/n);for(const p of planes){if(p.f===f||!p.inside(x,z)||!p.inside(p0[0],p0[2])||!p.inside(p1[0],p1[2]))continue;const h=p.height(x,z);if(h<y-.15&&h>best){best=h;plane=p}}}
    if(run>=0&&(!missing||e!==support||plane!==lowerPlane)){cap(run,i,support,lowerPlane);run=-1}
    if(missing&&run<0){run=i;support=e;lowerPlane=plane}
   }
   if(run>=0)cap(run,n,support,lowerPlane);
  }
 }
 function wallIndex(b,center){let hash=2166136261;for(const c of String(b.id)+'@'+center.map(v=>v.toFixed(2)).join(',')){hash=Math.imul(hash^c.charCodeAt(0),16777619)}return (hash>>>0)%walls.length}
 // Repair short raster chamfers only when two much longer wall directions
 // meet close to a right angle. Preserve deliberate curves and irregular plans.
 function sharpenRasterCorners(b){
  if(b.type!=='estimated'||b.footprint_locked||b.preserve_historical_dimensions||b.unflaredRoofFaces||/tower|church|chapel|castle/i.test(String(b.special_kind||'')))return b;
  const ring=b.outline;if(!Array.isArray(ring)||ring.length<5)return b;
  const p=ring.slice();if(Math.hypot(p[0][0]-p.at(-1)[0],p[0][1]-p.at(-1)[1])<.001)p.pop();
  const n=p.length,changes=[],len=(a,b)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
  for(let i=0;i<n;i++){
   const a=p[(i+n-1)%n],u=p[i],v=p[(i+1)%n],d=p[(i+2)%n],l=len(a,u),m=len(u,v),r=len(v,d);
   if(m<.08||m>1.8||Math.min(l,r)<Math.max(2.5,m*2.7))continue;
   const ax=(u[0]-a[0])/l,az=(u[1]-a[1])/l,bx=(d[0]-v[0])/r,bz=(d[1]-v[1])/r,det=ax*bz-az*bx;
   if(Math.abs(ax*bx+az*bz)>.28||Math.abs(det)<.8)continue;
   const t=((v[0]-u[0])*bz-(v[1]-u[1])*bx)/det,q=[u[0]+t*ax,u[1]+t*az];
   if(t<.03||len(q,u)>1.4||len(q,v)>1.4||((v[0]-q[0])*bx+(v[1]-q[1])*bz)<.03)continue;
   if(changes.some(e=>len(e.from,u)<.01||len(e.from,v)<.01))continue;
   changes.push({from:u,to:q},{from:v,to:q});
  }
  if(!changes.length)return b;
  const snap=(x,z)=>{const e=changes.find(e=>Math.hypot(x-e.from[0],z-e.from[1])<.09);return e?e.to:[x,z]};
  const faces=(b.faces||[]).map(f=>({...f,rings:(f.rings||[]).map(r=>{const out=[];for(const [x,y,z] of r){const q=snap(x,z),v=[q[0],y,q[1]];if(!out.length||Math.hypot(...v.map((a,i)=>a-out.at(-1)[i]))>.001)out.push(v)}if(out.length>1&&Math.hypot(...out[0].map((a,i)=>a-out.at(-1)[i]))<.001)out.pop();return out}).filter(r=>r.length>=3)})).filter(f=>f.rings.length);
  return {...b,faces};
 }
 const roofNeighbours=new Map(),roofCell=12;
 for(const [index,b] of items.entries()){const pts=(b.faces||[]).flatMap(f=>(f.rings||[]).flat()),rings=b.outline?.length>=3?[b.outline]:(b.faces||[]).filter(f=>['roof','estimated-roof','masonry-top'].includes(f.kind)).map(f=>(f.rings?.[0]||[]).map(p=>[p[0],p[2]]));let low=Infinity,high=-Infinity;for(const p of pts){low=Math.min(low,p[1]);high=Math.max(high,p[1])}if(!Number.isFinite(low+high))continue;for(const ring of rings){if(ring.length<3)continue;const [x0,z0,x1,z1]=regionBounds({ring}),entry={index,ring,low,high,x0,z0,x1,z1};for(let x=Math.floor(x0/roofCell);x<=Math.floor(x1/roofCell);x++)for(let z=Math.floor(z0/roofCell);z<=Math.floor(z1/roofCell);z++){const key=x+':'+z;if(!roofNeighbours.has(key))roofNeighbours.set(key,[]);roofNeighbours.get(key).push(entry)}}}
 function nearbyRoof(index,x,z,y){return (roofNeighbours.get(Math.floor(x/roofCell)+':'+Math.floor(z/roofCell))||[]).some(e=>e.index!==index&&y>=e.low-.2&&y<=e.high+.12&&x>=e.x0-.01&&x<=e.x1+.01&&z>=e.z0-.01&&z<=e.z1+.01&&inRing(e.ring,x,z))}
 function roofClearance(index,p,dx,dz){const length=Math.hypot(dx,dz);if(length<.0001)return 1;if(nearbyRoof(index,p[0],p[2],p[1])&&nearbyRoof(index,p[0]+dx*Math.min(1,.035/length),p[2]+dz*Math.min(1,.035/length),p[1]))return 0;let last=0;const steps=Math.max(1,Math.ceil(length/.10));for(let j=1;j<=steps;j++){const t=j/steps;if(nearbyRoof(index,p[0]+dx*t,p[2]+dz*t,p[1])){let a=last,b=t;for(let k=0;k<8;k++){const m=(a+b)/2;if(nearbyRoof(index,p[0]+dx*m,p[2]+dz*m,p[1]))b=m;else a=m}return Math.max(0,a-.045/length)}last=t}return 1}
 items.forEach((original,i)=>{const b=ensureRoofCoverage(sharpenRasterCorners(original));buildingIndex=i;buildingStoreys=b.estimated_storeys??null;buildingFloorBase=buildingStoreys&&Number.isFinite(b.ground)?b.ground:null;buildingWallHeight=buildingStoreys&&Number.isFinite(b.wall)?b.wall:null;wallTriangles=new Set();const all=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);let center=all.length?[all.reduce((a,v)=>a+v[0],0)/all.length,all.reduce((a,v)=>a+v[2],0)/all.length]:[0,0];const masonry=b.type==='ruin'||['castle_ruin','castle_tower'].includes(b.special_kind),economy=b.building_use==='economy',church=['church','chapel','cemetery_chapel'].includes(b.special_kind)||b.kind==='church',wall=masonry?castleStone:economy?barnWalls[wallIndex(b,center)%barnWalls.length]:walls[wallIndex(b,center)],renderedWalls=[];let doorWall=null,doorWidth=0;if(economy)for(const f of b.faces||[]){if(f.kind!=='wall')continue;const r=f.rings?.[0]||[];for(const a of r)for(const q of r){const w=Math.hypot(a[0]-q[0],a[2]-q[2]);if(w>doorWidth){doorWidth=w;doorWall=f}}}buildingCenter=center;const colorIndex=wallIndex(b,center),ornate=[4,5,7,9,10,12,14,16,20,23,26,28].includes(colorIndex);facadeAccent=!masonry&&!economy&&!church&&(ornate||b.monument_facade)?paintedTrim[colorIndex%2]:null;frameMat=facadeAccent?baroqueWindowMat:frameMats[colorIndex%frameMats.length];activeBarnDoor=barnDoorMats[colorIndex%barnDoorMats.length];activeBarnFrame=barnFrameMats[colorIndex%barnFrameMats.length];const roofAccent=wallIndex(b,center)%roofTints.length,woodRoof=!masonry&&!church&&chooseWoodRoof(b,center);const roofEdges=new Map(),allRoofEdges=[],seenFaces=new Set();
  const roofRandom=histRandom((Math.imul(i+1,17431)^Math.round(center[0]*79)^Math.round(center[1]*113))>>>0);tileScale=1.18+roofRandom()*.26;
  const [rx,rz]=roofRidgeAxis(b.faces||[]),u=p=>(p[0]-center[0])*rx+(p[2]-center[1])*rz,v=p=>-(p[0]-center[0])*rz+(p[2]-center[1])*rx,ru=Math.max(1,...all.map(p=>Math.abs(u(p)))),rv=Math.max(1,...all.map(p=>Math.abs(v(p))));
  const canExtend=!masonry&&(b.faces||[]).some(f=>['roof','estimated-roof'].includes(f.kind)),gableHang=canExtend?.38+roofRandom()*.20:0,eaveHang=canExtend&&!concaveBuildingPlan(b)?.39+roofRandom()*.30:0;
  // Do not let a single adjoining corner repeatedly multiply away the entire facade overhang.
  const extent=(points,fn,sign)=>points.reduce((m,p)=>Math.max(m,fn(p)*sign),0),wallPoints=(b.faces||[]).filter(f=>f.kind==='wall').flatMap(f=>f.rings?.[0]||[]),roofPoints=(b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind)).flatMap(f=>f.rings?.[0]||[]);
  const ends=[-1,1,-1,1].map((sign,k)=>{const fn=k<2?u:v,roof=extent(roofPoints,fn,sign),wall=extent(wallPoints,fn,sign),hang=k<2?gableHang:eaveHang;return {roof,hang:canExtend?Math.max(hang,wall+.33-roof):0}});
  // One affine mapping for ALL roof triangles, including shared ridges and fascia.
  // Never remove triangles or move individual vertices independently.
  const limit=[1,1,1,1],samples=[];
  if(canExtend)for(const f of b.faces||[]){if(!['roof','estimated-roof'].includes(f.kind))continue;for(const ring of f.rings||[])for(let k=0;k<ring.length;k++){const a=ring[k],c=ring[(k+1)%ring.length],n=Math.max(1,Math.ceil(Math.hypot(c[0]-a[0],c[2]-a[2])/.55));for(let j=0;j<n;j++){const p=a.map((v,k)=>v+(c[k]-v)*j/n);samples.push(p);for(let side=0;side<4;side++){const coord=side<2?u(p):v(p),sign=side%2?1:-1,e=ends[side];if(coord*sign<e.roof-.25||e.hang<=0)continue;const d=sign*e.hang;if(side>=2)limit[side]=Math.min(limit[side],roofClearance(i,p,-d*rz,d*rx));}}}}
  const shift=p=>{const amount=(coord,a,b)=>{const t=THREE.MathUtils.clamp((coord+ends[a].roof)/Math.max(.001,ends[a].roof+ends[b].roof),0,1);return t*ends[b].hang*limit[b]-(1-t)*ends[a].hang*limit[a]};const du=amount(u(p),0,1),dv=amount(v(p),2,3);return [du*rx-dv*rz,du*rz+dv*rx]};
  // Each end has its own clearance; a blocked corner must not cancel the opposite gable.
  const safe=1;
  const expand=p=>{if(!canExtend||safe<=0)return p;const [dx,dz]=shift(p);return [p[0]+dx*safe,p[1],p[2]+dz*safe]};
  for(const f of b.faces||[]){
   if(f.kind==='wall'){const key=(f.rings||[]).map(r=>[...new Set(r.map(p=>p.map(v=>Math.round(v*1000)).join(',')))].sort().join('|')).sort().join('/');if(seenFaces.has(key))continue;seenFaces.add(key)}
   const isRoof=!masonry&&['roof','estimated-roof'].includes(f.kind);
   let g=faceGeometry(f,data.minElevation,data.size);
   if(isRoof&&g){
    const pos=g.attributes.position;
    for(let n=0;n<pos.count;n++){const [x,y,z]=expand([pos.getX(n),pos.getY(n)+data.minElevation,pos.getZ(n)]);pos.setXYZ(n,x,y-data.minElevation,z)}
    g.computeVertexNormals();g.userData.roofRelief=true;roofUV(g,f);
    for(const ring of f.rings)for(let n=0;n<ring.length;n++){
     const a=ring[n],b=ring[(n+1)%ring.length],key=[a,b].map(p=>p.map(v=>v.toFixed(2)).join(',')).sort().join('|');
     allRoofEdges.push([a,b]);if(roofEdges.has(key)){roofEdges.set(key,null);continue}
     roofEdges.set(key,[a,b]);
    }
   }if(!g)continue;if(f.kind==='wall'){renderedWalls.push(f);if(!masonry){const openings=windows(f,center,economy,f===doorWall,church);if(openings?.length){const cutGeometry=faceGeometry({...f,rings:[...f.rings,...openings]},data.minElevation,data.size);if(cutGeometry){g.dispose();g=cutGeometry}}}}append(g,f.kind==='masonry-top'?castleTop:f.kind==='roof'?(woodRoof?woodRoofMats[roofAccent]:economy?realEconomyRoofMats[roofAccent]:realRoofMats[roofAccent]):f.kind==='estimated-roof'?(woodRoof?woodRoofMats[roofAccent]:economy?barnRoof[i%4]:estimated[i%4]):wall);foundation(f,wall)}const drains=[],exteriorEdges=[];
  // A ridge can be split into different segment lengths on its two faces.
  // Remove every overlapping internal interval before creating fascia/gutters.
  for(const edge of roofEdges.values()){
   if(!edge)continue;const [a,b]=edge,dx=b.map((v,j)=>v-a[j]),d=dx.reduce((v,k)=>v+k*k,0);if(d<.0036)continue;
   const t=p=>dx.reduce((v,k,j)=>v+k*(p[j]-a[j]),0)/d,dist=p=>{const u=t(p);return Math.hypot(...p.map((v,j)=>v-a[j]-u*dx[j]))};
   const covered=[];for(const q of allRoofEdges){if(q[0]===a&&q[1]===b)continue;if(dist(q[0])>.035||dist(q[1])>.035)continue;const u=t(q[0]),v=t(q[1]),lo=Math.max(0,Math.min(u,v)),hi=Math.min(1,Math.max(u,v));if(hi-lo>.0001)covered.push([lo,hi])}
   covered.sort((p,q)=>p[0]-q[0]);let at=0;const point=u=>a.map((v,j)=>v+u*dx[j]);
   for(const [lo,hi] of covered){if(lo>at+.001)exteriorEdges.push([point(at),point(lo)]);at=Math.max(at,hi)}if(at<.999)exteriorEdges.push([point(at),b]);
  }
  for(const edge of exteriorEdges){
   const [a,b]=edge.map(expand),lower=p=>[p[0],p[1]-.16,p[2]];
   const edgeLength=Math.hypot(b[0]-a[0],b[2]-a[2]),overhang=Math.max(Math.hypot(a[0]-edge[0][0],a[2]-edge[0][2]),Math.hypot(b[0]-edge[1][0],b[2]-edge[1][2]));if(overhang<.045&&nearbyRoof(i,(a[0]+b[0])/2,(a[2]+b[2])/2,(a[1]+b[1])/2))continue;if(!masonry&&edgeLength>.65&&Math.abs(a[1]-b[1])<.12+edgeLength*.035){gutterSegment(a,b);const i=a[1]<=b[1]?0:1,tip=i?b:a,raw=edge[i],dx=raw[0]-center[0],dz=raw[2]-center[1],norm=Math.hypot(dx,dz)||1,x=raw[0]+dx/norm*.13,z=raw[2]+dz/norm*.13,ground=heightAt(x,z)+.07;if(edgeLength>1.3&&Math.abs(a[1]-b[1])<.18&&tip[1]>ground+.65&&drains.length<10&&!drains.some(p=>Math.hypot(p[0]-x,p[1]-z)<1.25)){drains.push([x,z]);const start=[tip[0],tip[1]-.12,tip[2]],elbow=[x,tip[1]-.34,z];drainPipe(start,elbow);drainPipe(elbow,[x,ground,z]);}}
   if(overhang<.045)continue;
   for(const ring of [[a,b,lower(b),lower(a)],[lower(a),lower(b),lower(edge[1]),lower(edge[0])]]){
    const trim=faceGeometry({rings:[ring]},data.minElevation,data.size);if(trim)append(trim,barnTrim)
   }
  }closeMissingWalls(b,wall,renderedWalls,center,economy,church);paintBuildingFacades(renderedWalls,center,facadeAccent,b.monument_facade||null)});

 for(const [mat,b] of buckets){let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(b.p,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(b.uv,2));g.setAttribute('uv1',new THREE.Float32BufferAttribute(b.uv1,2));g.setAttribute('normal',new THREE.Float32BufferAttribute(b.n,3));if(wallDirtMats.has(mat))g.setAttribute('groundDatum',new THREE.Float32BufferAttribute(b.ground,1));if(interiorMats.includes(mat))g.setAttribute('candleRoom',new THREE.Float32BufferAttribute(b.candle,2));const mesh=new THREE.Mesh(g,mat);mesh.castShadow=mat!==paneMat&&!paintedTrim.includes(mat);mesh.receiveShadow=mat!==paneMat;mesh.userData.pickRanges=b.ranges;group.add(mesh)}
 makeCandleGround(data,candleSites);const distantGlow=makeDistantCandleGlow(data,candleSites);if(distantGlow)group.add(distantGlow);
 return group;
}


// Selection keeps batched building meshes and their shadow performance intact.
export function installBuildingPicker({renderer,camera,scene,data,getGroup,ground,container,details=null,onChange=()=>{},isHistorical=()=>true,rayForNDC=null,pickPerson=null,onNonPersonPick=()=>{},housePeople=()=>[],onPersonSelect=()=>{},onSpawn=null,onFocusBuilding=null}){
 let fences=null;const overlay=new THREE.Group(), cadastral=new THREE.Group();scene.add(overlay,cadastral);
 const ray=new THREE.Raycaster(),mouse=new THREE.Vector2(),canvas=renderer.domElement,events=new AbortController();
 const panel=document.createElement('section');panel.hidden=true;
 Object.assign(panel.style,{position:'absolute',right:'12px',top:'60px',zIndex:'5',background:'#fffffff5',color:'#26332b',padding:'13px 15px',border:'1px solid #d5dad3',borderRadius:'9px',boxShadow:'0 4px 20px #0002',width:'min(300px, calc(100% - 24px))',maxHeight:'65%',overflow:'auto',font:'13px/1.5 system-ui',textAlign:'left'});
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
 const compact=location.pathname.endsWith('/historical-view.html')&&!document.body.classList.contains('embed');
 if(compact){toolbar.classList.add('historical-cadastre-toolbar');toolbar.style.top='auto';toolbar.style.left='auto';toolbar.style.bottom='40px';toolbar.style.right='12px';for(const [btn,label,svg] of [[numbers,'Hausnummern','<path d="m3 10 9-7 9 7v11H3z"/><path d="M9 13h6m-6 4h6"/>'],[toggle,'Flurstücke','<path d="M3 3h18v18H3zM3 10l18 4M10 3l4 18"/>']]){btn.title=label;btn.setAttribute('aria-label',label);btn.style.cssText='width:32px;height:32px;padding:5px;cursor:pointer';btn.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">'+svg+'</svg>'}}
 const monumentsButton=document.createElement('button');monumentsButton.type='button';monumentsButton.textContent='Denkmäler';monumentsButton.title='Denkmalbefunde und tatsächlich übernommene Architektur';monumentsButton.onclick=showMonuments;
 toolbar.append(numbers,toggle,monumentsButton);container.append(toolbar);
 toggle.onclick=()=>{showParcels=!showParcels;if(!compact)toggle.textContent='Flurstücke';toggle.setAttribute('aria-pressed',String(showParcels));toggle.style.background=showParcels?'#d1e8d5':'white';if(!showParcels&&selected?.kind==='parcel')clear();if(selected?.kind==='house')selectHouse(selected.i);refreshCadastre();onChange()};
 housesList.onchange=()=>{if(housesList.value!=='')selectHouse(Number(housesList.value))};
 plotsList.onchange=()=>{if(plotsList.value!=='')selectParcel(Number(plotsList.value))};
 function updateMode(){if(fences)fences.visible=isHistorical();toolbar.hidden=!isHistorical();numbers.hidden=toggle.hidden=!details?.annotated;cadastral.visible=!!details?.annotated&&(showCadastre||showParcels)&&isHistorical();onChange()}
 const format=n=>Number.isFinite(n)?'ca. '+Math.round(n).toLocaleString('de-DE')+' m²':'nicht verfügbar';
 function clear(){selected=null;housesList.value='';plotsList.value='';for(const o of [...overlay.children]){overlay.remove(o);o.geometry.dispose();o.material.dispose()}panel.hidden=true;onChange()}
 function row(label,value){const r=document.createElement('div');r.style.marginTop='5px';const b=document.createElement('b');b.textContent=label+': ';r.append(b,document.createTextNode(value));panel.append(r)}
 function title(value){panel.replaceChildren();const h=document.createElement('strong');h.style.fontSize='16px';h.textContent=value;const btn=document.createElement('button');btn.textContent='×';btn.setAttribute('aria-label','Auswahl schließen');Object.assign(btn.style,{float:'right',padding:'0 7px',fontSize:'20px',cursor:'pointer',lineHeight:'1.2'});btn.onclick=clear;panel.append(btn,h);panel.hidden=false}
 function monumentEffects(d){
  const a=d?.monument?.architecture||{},m=d?.monument_model,r=d?.monument_runtime;
  const applied=[];const roof=r?.roof||m?.applied_roof||(m?.estimated_roof_form&&a.roof_forms?.length===1?a.roof_forms[0]:null),count=r?.storeys||m?.applied_storeys||m?.estimated_storeys;if(roof)applied.push('Dachform: '+roof);if(Number(count)>0)applied.push('Geschosse: '+count);for(const f of r?.features||[])applied.push(f+' (angenähert)');
  return applied;
 }
 function showMonuments(){
  clear();title('Denkmäler');const entries=(details?.buildings||[]).map((d,i)=>({d,i})).filter(({d})=>d?.monument);
  const modeled=entries.filter(({d})=>monumentEffects(d).length>0);
  row('Zugeordnet',String(entries.length));row('Architektonisch angepasst',String(modeled.length));
  if(!entries.length){row('Status','Für diese veröffentlichte Rekonstruktion sind keine Denkmalbefunde hinterlegt.');return}
  for(const {d,i} of entries){
   const button=document.createElement('button');button.type='button';button.style.cssText='display:block;width:100%;margin-top:8px;padding:8px 10px;text-align:left;background:#f4f4ed;border:1px solid #d5dad3;border-radius:7px;cursor:pointer;color:#26332b;white-space:normal';
   const name=document.createElement('strong');name.textContent=d.monument.name||d.monument.monument_id||'Baudenkmal';button.append(name);
   const desc=document.createElement('small');desc.style.cssText='display:block;margin-top:3px;color:#58685d';desc.textContent=monumentEffects(d).join(' · ')||(d.monument_model?.faces?.length?'Geometrie angepasst; Einzelmerkmale nicht dokumentiert':'Nur als Quelle erfasst');button.append(desc);
   button.onclick=()=>{selectHouse(i);const b=getGroup()?.userData.items[i],points=(b?.faces||[]).flatMap(f=>f.rings?.[0]||[]);if(points.length){const bounds=new THREE.Box3().setFromPoints(points.map(p=>new THREE.Vector3(p[0],p[1]-data.minElevation,p[2])));onFocusBuilding?.(bounds.getCenter(new THREE.Vector3()),bounds.getSize(new THREE.Vector3()).length())}};
   panel.append(button);
  }
  onChange();
 }
 function spawnAction(x,z,road=false){if(!onSpawn||!Number.isFinite(x)||!Number.isFinite(z))return;const btn=document.createElement('button');btn.type='button';btn.textContent='Hier hinstellen';btn.style.cssText='display:block;width:100%;margin:12px 0 7px;padding:8px 10px;background:#315a46;color:white;border:0;border-radius:6px;cursor:pointer;font:600 13px system-ui';btn.onclick=()=>{if(onSpawn({x,z,road})===false)btn.textContent='Kein sicherer Standort gefunden'};panel.append(btn)}
 function ringCenter(r){if(!r?.length)return null;return r.reduce((a,p)=>[a[0]+p[0]/r.length,a[1]+p[1]/r.length],[0,0])}

 function line(points,color,loop=false){
  const coords=[];for(let i=1;i<points.length;i++)coords.push(...points[i-1],...points[i]);if(loop&&points.length>2)coords.push(...points.at(-1),...points[0]);if(!coords.length)return;
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(coords,3));const l=new THREE.LineSegments(g,new THREE.LineBasicMaterial({color,depthTest:false,transparent:true,opacity:.95}));l.renderOrder=10;overlay.add(l);
 }
 function height(x,z){return terrainHeight(data,x,z)-data.minElevation}

 // Instanced fruit-tree and hedge models: asymmetric branching, rough leaf
 // silhouettes and muted aerial-photo colours; no external assets or downloads.
 function gardenPlants(){
  const occupied=buildFootprintIndex(data),half=data.size/2,branches=[],gardenBranches=[],forestBranches=[],treeSets=[[],[],[]],forestSets=[[],[],[]],shrubSets=[[],[]];
  const mobile=typeof matchMedia==='function'&&matchMedia('(pointer:coarse)').matches;
  const treePalette=[0x597043,0x647849,0x526b3e,0x6a764a,0x536d46,0x718052];
  const shrubPalette=[0x526a3d,0x617647,0x526541,0x68764a,0x596f41];
  const boxFree=(x,z,r)=>Math.abs(x)+r<half&&Math.abs(z)+r<half&&!occupied(x,z)&&[0,1,2,3,4,5,6,7].every(i=>!occupied(x+Math.cos(i*Math.PI/4)*r,z+Math.sin(i*Math.PI/4)*r));
  const visualSeed=(x,z)=>Math.imul(Math.round(x*100),73856093)^Math.imul(Math.round(z*100),19349663);
  const axis=new THREE.Vector3(0,1,0);
  function branch(a,b,r,c){
   const delta=new THREE.Vector3().subVectors(b,a),len=delta.length();if(len<.02)return;
   branches.push({p:a.clone().lerp(b,.5).toArray(),s:[r,len,r],q:new THREE.Quaternion().setFromUnitVectors(axis,delta.normalize()),c});
  }
  function shrub(x,z,h,r,rng){
   const random=histRandom(visualSeed(x,z)),variant=Math.floor(random()*shrubSets.length);
   shrubSets[variant].push({p:[x,height(x,z),z],s:[r,h,r*(.83+random()*.24)],a:random()*Math.PI*2,c:shrubPalette[Math.floor(random()*shrubPalette.length)]});
   // Keep the existing seeded planting locations and hedge spacing unchanged.
   for(let i=0;i<14;i++)rng();
  }
  function tree(x,z,h,r,rng,tint){
   const branchStart=branches.length,random=histRandom(visualSeed(x,z)),variant=Math.floor(random()*treeSets.length),angle=random()*Math.PI*2;
   const y=height(x,z),leanX=(random()-.5)*h*.065,leanZ=(random()-.5)*h*.065;
   const start=new THREE.Vector3(x,Math.min(y,...[0,1,2,3].map(i=>height(x+Math.cos(i*Math.PI/2)*h*.035,z+Math.sin(i*Math.PI/2)*h*.035)))-.15,z),fork=new THREE.Vector3(x+leanX,y+h*.38,z+leanZ),tip=new THREE.Vector3(x+leanX*1.35,y+h*.68,z+leanZ*1.35);
   branch(start,fork,h*.026,tint?.map?0x38271c:0x5c4a36);branch(fork,tip,h*.015,tint?.map?0x443022:0x66523b);
   for(let k=0;k<4;k++){
    const a=angle+k*Math.PI*.5+(random()-.5)*.6,root=fork.clone().lerp(tip,random()*.35);
    const end=new THREE.Vector3(x+Math.cos(a)*r*(.5+random()*.18),y+h*(.62+random()*.12),z+Math.sin(a)*r*(.5+random()*.18));
    branch(root,end,h*(.009+random()*.004),0x6a563e);
   }
   (tint?.map?forestSets:treeSets)[variant].push({p:[x+leanX,y,z+leanZ],s:[r,h,r*(.87+random()*.17)],a:angle,c:tint?.map?0xffffff:tint??treePalette[Math.floor(random()*treePalette.length)]});
   (tint?.map?forestBranches:gardenBranches).push(...branches.splice(branchStart));
   for(let i=0;i<23;i++)rng();
  }
  // Procedural bark/foliage models are shared between instances. Each leaf mass
  // is sculpted in 3D with non-spherical lobes and local shaded colour pockets.
  function crownGeometry(seed,isShrub){
   const rng=histRandom(seed),positions=[],normals=[],uv=[],colours=[];
   function clump(cx,cy,cz,sx,sy,sz,detail){
    const g=new THREE.IcosahedronGeometry(1,detail),p=g.attributes.position,n=g.attributes.normal,u=g.attributes.uv,phase=rng()*6.28,shade=.80+rng()*.16;
    for(let i=0;i<p.count;i++){
     const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
     const broad=Math.sin(x*5.7+y*3.4+phase)*Math.cos(z*4.8-y*2.9+phase*.6),fine=Math.sin(x*15.3+z*13.7+phase)*Math.sin(y*12.9-z*9.2+phase);
     const rad=1+broad*.20+fine*.11;
     positions.push(cx+x*sx*rad,cy+y*sy*rad,cz+z*sz*rad);
     // Keep the shared smooth source normals but account for ellipsoid scaling.
     const nx=n.getX(i)/sx,ny=n.getY(i)/sy,nz=n.getZ(i)/sz,l=Math.hypot(nx,ny,nz)||1;normals.push(nx/l,ny/l,nz/l);
     uv.push(u.getX(i)+phase*.17,u.getY(i)+phase*.13);
     const brightness=THREE.MathUtils.clamp(shade+(y*.10)+(broad*.055)+(fine*.035),.60,1);
     colours.push(brightness,brightness*.99,brightness*.95);
    }
    g.dispose();
   }
   if(isShrub){
    clump(0,.40,0,.70,.42,.67,1);
    for(let k=0;k<4;k++){
     const a=k*Math.PI*.5+rng()*.58,dist=.34+rng()*.19;
     clump(Math.cos(a)*dist,.35+rng()*.19,Math.sin(a)*dist,.38+rng()*.15,.27+rng()*.14,.38+rng()*.13,mobile?0:1);
    }
   }else{
    clump(0,.69,0,.62,.27,.62,1);
    const count=7;
    for(let k=0;k<count;k++){
     const a=k*Math.PI*2/count+rng()*.7,dist=.35+rng()*.35;
     clump(Math.cos(a)*dist,.55+rng()*.27,Math.sin(a)*dist,.31+rng()*.17,.14+rng()*.135,.32+rng()*.14,1);
    }
    const tips=7;
    for(let k=0;k<tips;k++){
     const a=rng()*Math.PI*2,dist=.40+rng()*.39;
     clump(Math.cos(a)*dist,.59+rng()*.30,Math.sin(a)*dist,.14+rng()*.13,.09+rng()*.10,.15+rng()*.11,0);
    }
   }
   const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.setAttribute('color',new THREE.Float32BufferAttribute(colours,3));return g;
  }
  function leafTexture(){
   const c=document.createElement('canvas');c.width=c.height=128;
   const ctx=c.getContext('2d'),rng=histRandom(10978);ctx.fillStyle='#e5e5e5';ctx.fillRect(0,0,128,128);
   for(let i=0;i<1400;i++){const x=rng()*128,y=rng()*128,shade=188+Math.floor(rng()*61);
    ctx.fillStyle='rgb('+shade+','+shade+','+shade+')';ctx.beginPath();ctx.ellipse(x,y,.6+rng()*2.2,.35+rng()*.95,rng()*Math.PI,0,Math.PI*2);ctx.fill()}
   const tex=new THREE.CanvasTexture(c);tex.colorSpace=THREE.SRGBColorSpace;tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());return tex;
  }
  function addMesh(group,items,geometry,mat,chunkSize=48){
   if(!items.length){geometry.dispose();mat.dispose();return}
   const chunks=new Map(),o=new THREE.Object3D(),color=new THREE.Color();
   for(const v of items){const key=Math.floor(v.p[0]/chunkSize)+':'+Math.floor(v.p[2]/chunkSize);if(!chunks.has(key))chunks.set(key,[]);chunks.get(key).push(v)}
   for(const batch of chunks.values()){
    const mesh=new THREE.InstancedMesh(geometry,mat,batch.length);
    batch.forEach((v,i)=>{o.position.set(...v.p);o.scale.set(...v.s);if(v.q)o.quaternion.copy(v.q);else o.rotation.set(0,v.a,0);o.updateMatrix();mesh.setMatrixAt(i,o.matrix);mesh.setColorAt(i,color.setHex(v.c))});
    mesh.computeBoundingSphere();mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh);
   }
  }
  return {boxFree,shrub,tree,trunk(x,z,h,r){const y=height(x,z);branch(new THREE.Vector3(x,y,z),new THREE.Vector3(x,y+h,z),r,0x39271b)},finish(group){
   const gardenLayer=new THREE.Group(),forestLayer=new THREE.Group();group.add(gardenLayer,forestLayer);
   for(const [layer,items] of [[group,branches],[gardenLayer,gardenBranches],[forestLayer,forestBranches]])addMesh(layer,items,new THREE.CylinderGeometry(.56,1,1,7),new THREE.MeshStandardMaterial({color:0xffffff,roughness:1}));
   if(!treeSets.some(s=>s.length)&&!forestSets.some(s=>s.length)&&!shrubSets.some(s=>s.length))return;
   const tex=leafTexture(),mat=()=>new THREE.MeshStandardMaterial({color:0xffffff,map:tex,vertexColors:true,roughness:1,metalness:0});
   treeSets.forEach((items,i)=>{if(items.length)addMesh(gardenLayer,items,crownGeometry(241+i*53,false),mat())});
   const forestMap=ground?.material?.map;
   if(forestMap)forestSets.forEach((items,i)=>{
    if(!items.length)return;
    const material=new THREE.MeshStandardMaterial({color:0xffffff,map:forestMap,roughness:1,metalness:0});
    material.onBeforeCompile=shader=>{
     shader.vertexShader=shader.vertexShader.replace('#include <uv_vertex>',`
      #include <uv_vertex>
      #ifdef USE_MAP
       vec4 forestWorld=instanceMatrix*vec4(position,1.0);
       vMapUv=vec2(.5+forestWorld.x/${Number(data.size).toFixed(6)},.5-forestWorld.z/${Number(data.size).toFixed(6)});
      #endif
     `);
    };
    material.customProgramCacheKey=()=> 'forest-ground-projection-'+data.size;
    addMesh(forestLayer,items,crownGeometry(241+i*53,false),material);
   });
   shrubSets.forEach((items,i)=>{if(items.length)addMesh(group,items,crownGeometry(831+i*71,true),mat())});
   if(treeSets.some(s=>s.length)||forestSets.some(s=>s.length))loadHistoricalTreeModels().then(models=>{
    if(!group.parent||!models.length)return;
    const budget=mobile?300000:1250000;let remaining=budget;
    for(const [layer,items,forest] of [[gardenLayer,treeSets.flat(),false],[forestLayer,forestSets.flat(),true]]){
     if(!items.length)continue;
     const allowed=models.filter(m=>m.triangles<=remaining/items.length&&(!mobile||m.triangles<=2000));
     if(!allowed.length)continue;
     const deciduous=allowed.filter(m=>m.kind==='deciduous'),conifer=allowed.filter(m=>m.kind==='conifer');
     const batches=new Map();
     for(const v of items){
      const hash=visualSeed(v.p[0],v.p[2])>>>0,pool=forest&&hash%9===0&&conifer.length?conifer:deciduous.length?deciduous:allowed,m=pool[hash%pool.length];
      if(!batches.has(m))batches.set(m,[]);batches.get(m).push({...v,c:0xffffff});
      remaining-=m.triangles;
     }
     const replacement=new THREE.Group();replacement.userData.customTree=true;
     for(const [m,batch] of batches)for(const part of m.parts)addMesh(replacement,batch,part.g.clone(),part.mat.clone(),96);
     replacement.traverse(o=>{if(o.isMesh)o.userData.customTree=true});
     group.add(replacement);layer.removeFromParent();
     const geometries=new Set(),materials=new Set();layer.traverse(o=>{if(o.geometry)geometries.add(o.geometry);if(o.material)materials.add(o.material)});geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());
    }
    renderer.shadowMap.needsUpdate=true;
   });

  }};
 }
 function clearFences(){
  if(!fences)return;fences.removeFromParent();const maps=new Set();fences.traverse(o=>{o.geometry?.dispose();if(!o.userData.customTree&&o.material?.map&&o.material.map!==ground?.material?.map)maps.add(o.material.map);o.material?.dispose()});for(const tex of maps)tex.dispose();fences=null;
 }
 function rebuildFences(){
  clearFences();
  const vertices=[],fenceUV=[],seen=new Set(),plants=gardenPlants();let segments=0,plantCount=0;
  function quad(a,b,c,d){vertices.push(...a,...b,...c,...a,...c,...d);const w=Math.hypot(b[0]-a[0],b[2]-a[2])/.7,h=Math.abs(d[1]-a[1])/.7;fenceUV.push(...(h>w*2?[0,0,0,w,h,w,0,0,h,w,h,0]:[0,0,w,0,w,h,0,0,w,h,0,h]))}
  function rail(a,b,low,high){quad([a[0],a[1]+low,a[2]],[b[0],b[1]+low,b[2]],[b[0],b[1]+high,b[2]],[a[0],a[1]+high,a[2]])}
  const hash=(x,z)=>Math.imul(Math.round(x*8),73856093)^Math.imul(Math.round(z*8),19349663);
  for(const p of details?.parcels||[]){
   if(p.land_use!=='garden'||p.area_m2<8||!p.ring||p.ring.length<3)continue;
   const [x0,z0,x1,z1]=regionBounds(p),rng=histRandom(hash(x0,z0)),spots=[];
   // Small vegetable gardens stay mostly open; larger gardens can have a few fruit trees.
   const count=Math.min(11,Math.floor(p.area_m2/48)+(rng()<.58?1:0));
   for(let j=0;j<count*14&&spots.length<count&&plantCount<1800;j++){
    const x=x0+(x1-x0)*rng(),z=z0+(z1-z0)*rng(),isTree=p.area_m2>45&&rng()<.56,h=isTree?2.8+rng()*3.2:.65+rng()*.95,r=isTree?h*(.36+rng()*.08):.65+rng()*.42;
    if(!inRegion(p,x,z)||!plants.boxFree(x,z,r+0.65)||spots.some(v=>Math.hypot(x-v.x,z-v.z)<v.r+r+1))continue;
    if(![0,1,2,3,4,5,6,7].every(i=>inRegion(p,x+Math.cos(i*Math.PI/4)*(r+.55),z+Math.sin(i*Math.PI/4)*(r+.55))))continue;
    spots.push({x,z,r});plantCount++;if(isTree)plants.tree(x,z,h,r,rng);else plants.shrub(x,z,h,r,rng);
   }
   if(p.clipped||p.area_m2>3500||segments>=7000)continue;
   const r=roundedRing(surveyBoundary(p.fence_ring||p.ring,p.area_m2,1.35),.24);if(r.length<3)continue;
    let lastPost=null;
   for(let i=0;i<r.length;i++){
    let a=r[i],b=r[(i+1)%r.length];const len=Math.hypot(b[0]-a[0],b[1]-a[1]);if(len<.025)continue;
    const ka=a.map(v=>Math.round(v*2)).join(','),kb=b.map(v=>Math.round(v*2)).join(','),key=[ka,kb].sort().join('/');
    if(seen.has(key)&&ka!==kb)continue;if(ka!==kb)seen.add(key);
    const blocks=Math.max(1,Math.ceil(len/10)),at=t=>{const x=a[0]+(b[0]-a[0])*t,z=a[1]+(b[1]-a[1])*t;return [x,height(x,z),z]};
    for(let k=0;k<blocks&&segments<7000;k++){
     const mid=at((k+.5)/blocks),rand=histRandom(hash(mid[0],mid[2])),hedge=rand()<.40&&len/blocks>1.3;
     const n=Math.max(1,Math.ceil(len/blocks/(hedge?1.15:2.5)));
     for(let j=0;j<n&&segments<7000;j++,segments++){
      const v=at((k+j/n)/blocks),w=at((k+(j+1)/n)/blocks),x=(v[0]+w[0])*.5,z=(v[2]+w[2])*.5;
      if(!plants.boxFree(x,z,.35))continue;
      if(hedge){const d=Math.hypot(w[0]-v[0],w[2]-v[2])||1,nx=-(w[2]-v[2])/d*.60,nz=(w[0]-v[0])/d*.60;const side=[1,-1].find(sign=>inRegion(p,x+nx*sign,z+nz*sign)&&plants.boxFree(x+nx*sign,z+nz*sign,.85));if(side){plants.shrub(x+nx*side,z+nz*side,1.05+rand()*.45,.67+rand()*.19,rand);continue}}
      const pieces=Math.max(1,Math.ceil(Math.hypot(w[0]-v[0],w[2]-v[2])/.45));
       let from=v;for(let m=1;m<=pieces;m++){const t=m/pieces,px=THREE.MathUtils.lerp(v[0],w[0],t),pz=THREE.MathUtils.lerp(v[2],w[2],t),to=[px,height(px,pz),pz];rail(from,to,.48,.66);rail(from,to,.9,1.08);from=to}
       if(!lastPost||Math.hypot(v[0]-lastPost[0],v[2]-lastPost[2])>1.3){lastPost=v;
        rail([v[0]-.10,height(v[0]-.10,v[2])-.12,v[2]],[v[0]+.10,height(v[0]+.10,v[2])-.12,v[2]],0,1.30);
        rail([v[0],height(v[0],v[2]-.10)-.12],[v[0],height(v[0],v[2]+.10)-.12],0,1.30);
       }
     }
    }
   }
  }
  fences=new THREE.Group();
  if(vertices.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(fenceUV,2));g.computeVertexNormals();const mesh=new THREE.Mesh(g,new THREE.MeshStandardMaterial({color:0xbaa184,roughness:1,side:THREE.DoubleSide}));loadHistoricalMaterialMaps().then(maps=>{if(mesh.parent){const own={};for(const k of materialKinds){const t=maps['wood-'+k];if(t)own['wood-'+k]=t.clone()}applyHistoricalMaps(mesh.material,own,'wood');mesh.material.needsUpdate=true}});mesh.castShadow=mesh.receiveShadow=true;fences.add(mesh)}
  const woods=data.forestRegions?.length?data.forestRegions:(details?.parcels||[]).filter(p=>p.land_use==='forest');
  const map=ground?.material?.map;
  if(woods.length&&map?.image){
   const areaOf=ring=>Math.abs(ring.reduce((sum,p,i)=>{const q=ring[(i+1)%ring.length];return sum+p[0]*q[1]-q[0]*p[1]},0))/2;
   const patchArea=p=>areaOf(p.ring)-(p.holes||[]).reduce((sum,r)=>sum+areaOf(r),0);
   const large=p=>patchArea(p)>=120;
   const distanceToEdge=(p,x,z)=>{
    let best=Infinity;
    for(const ring of [p.ring,...(p.holes||[])])for(let i=0;i<ring.length;i++){
     const a=ring[i],b=ring[(i+1)%ring.length],dx=b[0]-a[0],dz=b[1]-a[1],t=THREE.MathUtils.clamp(((x-a[0])*dx+(z-a[1])*dz)/Math.max(.000001,dx*dx+dz*dz),0,1);
     best=Math.min(best,Math.hypot(x-a[0]-t*dx,z-a[1]-t*dz));
    }return best;
   };
   const canopyMeshes=[],forestTrees=new Map();
   const canopyMat=new THREE.MeshStandardMaterial({map,side:THREE.DoubleSide,roughness:1});
   // Independent area-adaptive grids: no shared vertex cap can starve later woods.
   for(const patch of woods){
    if(!patch.ring?.length||!large(patch))continue;
    const [x0,z0,x1,z1]=regionBounds(patch),step=Math.max(2.4,Math.sqrt((x1-x0)*(z1-z0)/14000)),inset=2.2,positions=[],uv=[],cache=new Map();
    const nx=Math.max(1,Math.ceil((x1-x0)/step)),nz=Math.max(1,Math.ceil((z1-z0)/step));
    function point(i,j){const key=j*(nx+1)+i;if(cache.has(key))return cache.get(key);const x=x0+(x1-x0)*i/nx,z=z0+(z1-z0)*j/nz;const p={x,z,ok:inRegion(patch,x,z)&&distanceToEdge(patch,x,z)>=inset};cache.set(key,p);return p}
    function emit(a,b,c){if(![a,b,c].every(p=>p.ok))return;for(const [u,v] of [[a,b],[b,c],[c,a]]){const x=(u.x+v.x)/2,z=(u.z+v.z)/2;if(!inRegion(patch,x,z)||distanceToEdge(patch,x,z)<inset)return}
     for(const p of [a,b,c]){const {x,z}=p,relief=.65*Math.sin(x*.71+Math.sin(z*.39)*1.3)*Math.cos(z*.67)+.38*Math.sin(x*1.17+z*.91)+.28*Math.cos(x*.43-z*.53);positions.push(x,height(x,z)+7.3+relief*.75,z);uv.push(.5+x/data.size,.5-z/data.size)}
    }
    for(let j=0;j<nz;j++)for(let i=0;i<nx;i++){const a=point(i,j),b=point(i+1,j),c=point(i,j+1),d=point(i+1,j+1);emit(a,c,b);emit(b,c,d)}
    if(positions.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.computeVertexNormals();const mesh=new THREE.Mesh(g,canopyMat);mesh.castShadow=mesh.receiveShadow=true;canopyMeshes.push({patch,mesh});}
   }
   const used=new Set();
   for(const patch of woods)for(const ring of [patch.ring,...(patch.holes||[])]){
    if(!ring?.length)continue;
    let carry=0;
    for(let i=0;i<ring.length;i++){
     const a=ring[i],b=ring[(i+1)%ring.length],dx=b[0]-a[0],dz=b[1]-a[1],length=Math.hypot(dx,dz);
     if(!length)continue;
     for(;carry<length;carry+=3.1){
      const bx=a[0]+dx*carry/length,bz=a[1]+dz*carry/length;
      const rng=histRandom(hash(bx,bz)),h=large(patch)?7.4+rng()*1.25:8.5+rng()*2.2;let r=2.7+rng()*1.25;
      const nx=-dz/length,nz=dx/length;
      let spot=null;
      for(const sign of [1,-1])for(const inset of [r*1.35,r*1.65,r*2]){
       const x=bx+nx*sign*inset,z=bz+nz*sign*inset;
       if(!spot&&inRegion(patch,x,z)&&plants.boxFree(x,z,r)&&Array.from({length:16},(_,j)=>j*Math.PI/8).every(t=>inRegion(patch,x+Math.cos(t)*r*1.28,z+Math.sin(t)*r*1.28)))spot=[x,z];
      }
      if(!spot){
       // A narrow strip has no full-size crown inset: follow its local medial line.
       let best=null;
       for(const sign of [1,-1])for(let d=.15;d<=7;d+=.25){
        const x=bx+nx*sign*d,z=bz+nz*sign*d;
        if(!inRegion(patch,x,z))continue;
        const clearance=distanceToEdge(patch,x,z);
        if(!plants.boxFree(x,z,.2))continue;
        if(!best||clearance>best.clearance)best={x,z,clearance};
       }
       if(best&&plants.boxFree(best.x,best.z,r*.65)){spot=[best.x,best.z]}
      }
      if(!spot)continue;
      const [x,z]=spot,key=Math.round(x/2)+','+Math.round(z/2);
      if(used.has(key))continue;used.add(key);
      plants.tree(x,z,h,r,rng,{map:true});
      if(!forestTrees.has(patch))forestTrees.set(patch,[]);forestTrees.get(patch).push({x,z,r,h,y:height(x,z)});
      for(let j=0;j<4;j++){const angle=rng()*Math.PI*2,d=2+rng()*5,tx=x+Math.cos(angle)*d,tz=z+Math.sin(angle)*d,tk='trunk:'+Math.round(tx*1.3)+','+Math.round(tz*1.3);if(!used.has(tk)&&inRegion(patch,tx,tz)&&distanceToEdge(patch,tx,tz)>1&&plants.boxFree(tx,tz,.25)){used.add(tk);plants.trunk(tx,tz,5.5+rng()*2,.10+rng()*.13)}}
     }
     carry-=length
    }
   }
   for(const {patch,mesh} of canopyMeshes){
    const trees=forestTrees.get(patch)||[],treeGrid=new Map();for(const t of trees){const k=Math.floor(t.x/8)+':'+Math.floor(t.z/8);if(!treeGrid.has(k))treeGrid.set(k,[]);treeGrid.get(k).push(t)}const nearby=(x,z)=>{const a=Math.floor(x/8),b=Math.floor(z/8),out=[];for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){const v=treeGrid.get((a+i)+':'+(b+j));if(v)out.push(...v)}return out};const pos=mesh.geometry.attributes.position,uv=mesh.geometry.attributes.uv,pp=[],uu=[];
    // Keep interior canopy only where a planted boundary encloses it; near the
    // perimeter require actual crown coverage, not just a forest polygon.
    if(trees.length)for(let i=0;i<pos.count;i+=3){
     const covered=(x,y,z)=>{const d=distanceToEdge(patch,x,z);return d>6||nearby(x,z).some(t=>{const horizontal=Math.hypot(x-t.x,z-t.z)/(t.r*.95),vertical=(y-t.y-t.h*.72)/(t.h*.32);return horizontal*horizontal+vertical*vertical<=1})};
     if(![i,i+1,i+2].every(k=>covered(pos.getX(k),pos.getY(k),pos.getZ(k))))continue;
     for(let k=i;k<i+3;k++){const x=pos.getX(k),z=pos.getZ(k);let y=pos.getY(k),sum=0,weight=0;for(const t of nearby(x,z)){const d=Math.hypot(x-t.x,z-t.z),w=Math.max(0,1-d/(t.r+3));if(w){sum+=(t.y+t.h*.88)*w;weight+=w}}if(weight)y=THREE.MathUtils.lerp(y,sum/weight,Math.min(1,weight));pp.push(x,y,z);uu.push(uv.getX(k),uv.getY(k))}
    }
    mesh.geometry.dispose();if(!pp.length)continue;
    const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pp,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uu,2));g.computeVertexNormals();const normals=g.attributes.normal,vertices=g.attributes.position,shared=new Map();for(let i=0;i<vertices.count;i++){const k=[vertices.getX(i),vertices.getY(i),vertices.getZ(i)].map(v=>Math.round(v*1000)).join(':');let v=shared.get(k);if(!v)shared.set(k,v=new THREE.Vector3());v.add(new THREE.Vector3(normals.getX(i),normals.getY(i),normals.getZ(i)))}for(let i=0;i<vertices.count;i++){const k=[vertices.getX(i),vertices.getY(i),vertices.getZ(i)].map(v=>Math.round(v*1000)).join(':');const v=shared.get(k).normalize();normals.setXYZ(i,v.x,v.y,v.z)}mesh.geometry=g;fences.add(mesh);
   }
  }
  // Sparse grouped riparian shrubs, never on roads, fields or in the river.
  const bankFilled=new Set();let bankCount=0;for(const p of data.flatWaterRegions||[])for(const ring of [p.ring,...(p.holes||[])]){if(!ring?.length)continue;for(let i=0;i<ring.length&&bankCount<420;i++){const a=ring[i],b=ring[(i+1)%ring.length],dx=b[0]-a[0],dz=b[1]-a[1],len=Math.hypot(dx,dz);if(len<.1)continue;const rng=histRandom(hash(a[0],a[1]));for(let d=rng()*6;d<len&&bankCount<420;d+=4+rng()*6){if(rng()<.36)continue;const bx=a[0]+dx*d/len,bz=a[1]+dz*d/len;for(const sign of [-1,1]){const x=bx-dz/len*sign*(1.1+rng()*1.7),z=bz+dx/len*sign*(1.1+rng()*1.7),key=Math.round(x/2)+','+Math.round(z/2);if(bankFilled.has(key)||!plants.boxFree(x,z,.85)||waterSurfaceAt(data,x,z)!==undefined)continue;const k=data.vegetationMask?.sample(x,z),pixel=data.vegetationMask?.pixels;if(k==null||k<0||!pixel||pixel[k+1]<110||pixel[k+2]>=195)continue;bankFilled.add(key);plants.shrub(x,z,.75+rng()*1.15,.65+rng()*.7,rng);bankCount++;break}}}}
  plants.finish(fences);fences.visible=isHistorical();scene.add(fences);renderer.shadowMap.needsUpdate=true;
 }
 const landLabel=p=>({building:'Gebäudegrundstück',water:'Gewässer',vegetation:'Wiese',field:'Acker',forest:'Wald',garden:'Garten',kitchen_garden:'Nutz-/Beetgarten',well:'Brunnen',cemetery:'Friedhof',road:'Straße / Weg',yard:'Hof / Platz',unknown:'Fläche (Nutzung unklar)'})[p?.land_use]||'Fläche (Nutzung unklar)';
 function plotPoints(p){
  const points=[];for(let i=0;i<p.ring.length;i++){const a=p.ring[i],b=p.ring[(i+1)%p.ring.length],n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/2));for(let k=0;k<n;k++){let x=a[0]+(b[0]-a[0])*k/n,z=a[1]+(b[1]-a[1])*k/n;points.push([x,height(x,z)+.35,z])}}
  return points;
 }
 function plotOutline(p,color){for(const ring of [p.ring,...(p.holes||[])])line(plotPoints({ring}),color,true)}
 function refreshCadastre(){
  for(const o of [...cadastral.children]){cadastral.remove(o);o.geometry?.dispose();o.material?.map?.dispose();o.material?.dispose()}
  housesList.replaceChildren(new Option('Hausnummer auswählen …',''));plotsList.replaceChildren(new Option('Flurstück auswählen …',''));
  const known=[];for(const [i,d] of (details?.buildings||[]).entries())if(d.number!=null&&String(d.number).trim())known.push([i,d]);
  known.sort((a,b)=>String(a[1].number).localeCompare(String(b[1].number),'de',{numeric:true}));
  const coords=[];
  for(const [i,p] of (details?.parcels||[]).entries()){
   plotsList.add(new Option(landLabel(p)+' '+(p.number||'–')+' · '+format(p.area_m2),String(i)));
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
 function selectHouse(i,point=null){
  clear();const b=getGroup()?.userData.items[i];if(!b)return;selected={kind:'house',i};
  const d=isHistorical()?details?.buildings?.[i]:null;if(d?.number!=null)housesList.value=String(i);
  for(const f of b.faces||[]){const g=faceGeometry(f,data.minElevation,data.size);if(!g)continue;
   const edges=new THREE.EdgesGeometry(g,20);g.dispose();const l=new THREE.LineSegments(edges,new THREE.LineBasicMaterial({color:0xffe254,depthTest:false}));l.renderOrder=11;overlay.add(l)}
  const buildingKind=b.special_kind==='castle_tower'?'Burgturm':b.special_kind==='castle_ruin'||b.type==='ruin'?'Burgruine':(d?.special_kind||b.special_kind)==='cemetery_chapel'?'Friedhofskapelle':(d?.special_kind||b.special_kind)==='church'?'Kirche': ['watermill','mill'].includes(d?.historical_object?.kind)?'Mühle':d?.historical_object?.kind==='church'||d?.modern_kind==='church'?'Kirche / Kapelle':d?.modern_kind==='castle'?'Burg / Schloss':(d?.building_use||b.building_use)==='economy'?'Ökonomiegebäude':isHistorical()?'Historisches Gebäude':'Heutiges Gebäude';
  title((d?.special_kind||b.special_kind)==='cemetery_chapel'?'Friedhofskapelle':d?.monument?.name||d?.historical_name||d?.modern_name|| ((d?.special_kind||b.special_kind)==='church'?buildingKind:d?.number?'Haus '+d.number:buildingKind));
  const footprint=b.outline?.length?b.outline:(b.faces||[]).find(f=>['roof','estimated-roof'].includes(f.kind))?.rings?.[0]?.map(v=>[v[0],v[2]])||((b.faces||[]).flatMap(f=>f.rings?.[0]||[]).map(v=>[v[0],v[2]])),center=point?[point.x,point.z]:ringCenter(footprint);if(center)spawnAction(center[0],center[1],true);
  if(d?.historical_name||d?.modern_name){row('Art',buildingKind);if(d.historical_name)row('Historischer Kartenname',d.historical_name);if(d.modern_name)row('Heutiger Name (OSM)',d.modern_name);if(d.number)row('Hausnummer',String(d.number));}
  if((d?.building_use||b.building_use)==='economy'){if(!d?.historical_name&&!d?.modern_name)row('Art','Ökonomiegebäude');row('Bauweise','Holzfassade modelliert; Nutzung aus der Kartenfarbe abgeleitet')}
  if(['castle_ruin','castle_tower'].includes(b.special_kind))row('Bauform','Mauerwerk und Höhen rekonstruiert');
  row('Grundfläche',format(d?.area_m2??area(b)));if(isHistorical()&&b.estimated_storeys)row('Geschosse',b.estimated_storeys+(d?.monument_runtime?.storeys||d?.monument_model?.estimated_storeys?' (nach Denkmalangabe, Höhe geschätzt)':' (modellierte Schätzung)'));
  if(d?.monument){const m=d.monument,a=m.architecture||{};row('Baudenkmal',m.monument_id);if(m.address)row('Adresse heute',m.address);if(a.dates?.length)row('Datierung',a.dates.join(' · '));if(a.roof_forms?.length)row('Dachform (Denkmalliste)',a.roof_forms.join(' / '));if(a.storeys)row('Geschosse (Denkmalliste)',String(a.storeys));if(a.features?.length)row('Architekturmerkmale',a.features.join(' · '));const effects=monumentEffects(d);row('Im 3D-Modell umgesetzt',effects.length?effects.join(' · '):d.monument_model?.faces?.length?'Geometrie angepasst; Einzelmerkmale nicht dokumentiert':'Keine nachgewiesene Geometrieänderung');if(effects.length)row('Maße','Gebäude- und Dachhöhen sind angenähert');const remaining=(a.features||[]).filter(f=>!(d.monument_runtime?.features||[]).includes(f));if(remaining.length)row('Weitere Merkmale (nicht umgesetzt)',remaining.join(' · '));row('Historischer Bezug',a.period_compatible?'Datierung mit Rekonstruktionsjahr vereinbar':'Heutiger Denkmalbefund; Bauform für das historische Jahr nicht bestätigt');row('Quelle',m.source+' · '+m.license);if(m.url){const a=document.createElement('a');a.href=m.url;a.target='_blank';a.rel='noopener';a.textContent='Denkmallisten-Eintrag öffnen';panel.append(a)}if(m.official_url){const link=document.createElement('a');link.href=m.official_url;link.target='_blank';link.rel='noopener';link.style.display='block';link.textContent='Bayerischen Denkmal-Atlas öffnen';panel.append(link)}}
  if(d?.additional_map_items?.length){const entries=(details?.additional_map?.items||[]).filter(v=>d.additional_map_items.includes(v.id));for(const item of entries){if(item.kind==='building_name'&&item.text&&item.text!==d.historical_name)row(item.association==='visual-target'?'Historischer Kartenname':'Möglicher Kartenname',item.text);if(extraSymbolNames[item.kind])row(item.association==='visual-target'?'Historisches Kartensymbol':'Mögliches Kartensymbol',extraSymbolNames[item.kind]+(item.confidence==='low'?' (unsicher)':''));}if(d.waterwheels?.length)row('Mühlräder',String(d.waterwheels.length)+' · Position aus Karte, Konstruktion modelliert');}
  if(d?.historical_object){const o=d.historical_object;if(o.start)row('Datierung / Beginn',String(o.start));row('Historischer Nachweis',o.source+' · '+o.license);if(o.url){const a=document.createElement('a');a.href=o.url;a.target='_blank';a.rel='noopener';a.textContent='Quelle öffnen';panel.append(a)}if(d.waterwheel)row('Mühlrad','Modellierte Lage und Bewegung (Näherung)')}
  if(isHistorical()){
   row('Heutiger Bestand',d?.modern_match===true?'Ähnlicher Grundriss am selben Ort gefunden':d?.modern_match===false?'Kein passender heutiger Grundriss erkannt':'Nicht sicher zugeordnet');
   if(!d?.number)row('Hausnummer',details?.annotated?'Nicht eindeutig gelesen':'Noch nicht ausgewertet');
   if(d?.number){
    const related=(details?.parcels||[]).filter(p=>normNumber(p.house_number)===normNumber(d.number)&&p.evidence);
    const same=(details?.parcels||[]).filter(p=>normNumber(p.number)===normNumber(d.number)&&!related.includes(p));
    const total=[...related,...same].filter(p=>p.label_kind!=='house'&&!p.ownership_excluded&&!['building','road','water','cemetery'].includes(p.land_use));
    const gardens=total.filter(p=>['garden','kitchen_garden'].includes(p.land_use));
    const fields=total.filter(p=>p.land_use==='field'&&!gardens.includes(p));
    const other=total.filter(p=>!gardens.includes(p)&&!fields.includes(p));
    const sum=ps=>ps.reduce((a,p)=>a+(Number(p.area_m2)||0),0);
    for(const [ps,color] of [[gardens,0x66ee77],[fields,0xffcf55],[other,0xffd24b]])for(const p of ps)for(const ring of [p.ring,...(p.holes||[])])line(plotPoints({ring}),color,true);
    if(gardens.length)row('Gartenfläche',format(sum(gardens)));
    if(fields.length)row('Ackerland',format(sum(fields)));
    if(other.length)row('Weitere Flächen',format(sum(other)));
    if(total.length){row('Zugeordnete Flurstücke',total.length+' · '+format(sum(total)));row('Gesamtfläche inkl. Haus',format(sum(total)+(d.area_m2??area(b)??0)))}
    else row('Flurstücke','Keine Zuordnung erkannt');
    const residents=housePeople(d.number);if(residents.length){row('Vorfahren mit Eintrag zu diesem Haus',String(residents.length));for(const p of residents){const btn=document.createElement('button');btn.type='button';btn.style.cssText='display:block;width:100%;text-align:left;margin-top:5px;padding:5px';btn.textContent=p.name+' · '+p.events.filter(e=>normNumber(e.house)===normNumber(d.number)).map(e=>e.type==='death'?'Tod':e.type==='birth'?'Geburt':'Heirat').join(', ');btn.onclick=()=>onPersonSelect(p.id);panel.append(btn)}}

   }
   const note=document.createElement('small');note.style.cssText='display:block;margin-top:8px;color:#66736a';note.textContent='KI-Lesung und Flächen sind Näherungen. Ähnliche Grundrisse beweisen keinen erhaltenen Baukörper; gleiche Nummern oder gelesene Verweise beweisen kein Eigentum.';panel.append(note);
  }
  onChange();
 }
 function selectRoad(p,i,point){
  selected={kind:'parcel',i,point};plotsList.value=String(i);
  const x=point?.x,z=point?.z,known=Number.isFinite(x)&&Number.isFinite(z)?extraStreetAt(details,x,z):null;
  title(known?.text||'Straße / Weg');
  if(known){row('Historischer Kartenname',known.text);row('Zuordnung','Nur im Bereich der Beschriftung; genauer Straßenverlauf und Endpunkte nicht belegt');line(known.road_trace.map(([x,z])=>[x,height(x,z)+.4,z]),0xffd24b)}
  else{row('Historischer Kartenname','An dieser Stelle nicht eindeutig belegt');if(Number.isFinite(x)&&Number.isFinite(z)){const points=[];for(let j=0;j<20;j++){const a=j*Math.PI/10,xx=x+Math.cos(a)*1.6,zz=z+Math.sin(a)*1.6;points.push([xx,height(xx,zz)+.35,zz])}line(points,0xffd24b,true)}}
  if(Number.isFinite(x)&&Number.isFinite(z))spawnAction(x,z);onChange();
 }
 function selectParcel(i,point=null){clear();const p=details?.parcels?.[i];if(!p)return;if(p.land_use==='road'){selectRoad(p,i,point);return}selected={kind:'parcel',i};plotsList.value=String(i);plotOutline(p,0xffd24b);const extraNames=extraParcelNames(details,i,point);const uniqueNames=[...new Set(extraNames.map(v=>v.text))];title(p.historical_name||(uniqueNames.length===1?uniqueNames[0]:null)||p.modern_name||landLabel(p));for(const name of uniqueNames)if(name!==p.historical_name)row(p.land_use==='water'?'Historischer Gewässername':'Historischer Flurname',name+' · kartografischer Bezug');const center=point?[point.x,point.z]:ringCenter(p.ring);if(center)spawnAction(center[0],center[1],p.land_use==='building');if(p.historical_name||p.modern_name)row('Art',landLabel(p));if(p.historical_name)row('Historischer Kartenname',p.historical_name);if(p.modern_name)row('Heutiger Name (OSM)',p.modern_name);if(p.number&&!p.ownership_excluded)row('Flurnummer',String(p.number));if(p.land_use==='garden')row('Gartenbepflanzung & Grenze','Veranschaulichung, historisch nicht belegt');row('Grundfläche',format(p.area_m2)+(p.clipped?' (nur Ausschnitt)':''));if(p.boundary_uncertain)row('Grenze','Unsicher / teilweise rekonstruiert');if(p.ownership_excluded||['road','water','cemetery'].includes(p.land_use)){onChange();return}const matches=(details?.buildings||[]).map((b,j)=>[b,j]).filter(([b])=>b.number&&normNumber(b.number)===normNumber(p.number));row('Hausbezug',matches.length?'Haus '+p.number+' (Nummernübereinstimmung)':p.house_number?'Gelesener Verweis auf Haus '+p.house_number:'Nicht belegt');if(matches.length===1){const btn=document.createElement('button');btn.textContent='Zu Haus '+matches[0][0].number;btn.onclick=()=>selectHouse(matches[0][1]);btn.style.marginTop='8px';panel.append(btn)}if(p.evidence)row('Gelesener Hinweis',p.evidence);onChange()}
 function contains(r,x,z){let c=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])c=!c}return c}
 canvas.addEventListener('pointerdown',e=>{pointers.add(e.pointerId);if(pointers.size===1&&e.button===0){down=[e.clientX,e.clientY,e.pointerId];moved=false}else moved=true},{signal:events.signal});
 canvas.addEventListener('pointermove',e=>{if(down&&Math.hypot(e.clientX-down[0],e.clientY-down[1])>7)moved=true},{signal:events.signal});
 canvas.addEventListener('pointercancel',e=>{pointers.delete(e.pointerId);down=null},{signal:events.signal});
 canvas.addEventListener('pointerup',e=>{
  pointers.delete(e.pointerId);if(!down||moved||down[2]!==e.pointerId||e.button!==0){down=null;return}down=null;
  const box=canvas.getBoundingClientRect();mouse.set((e.clientX-box.left)/box.width*2-1,-(e.clientY-box.top)/box.height*2+1);if(rayForNDC)rayForNDC(ray,mouse);else ray.setFromCamera(mouse,camera);
  const personGroup=getGroup(),personObstacle=personGroup&&ray.intersectObjects(personGroup.children,false)[0],personGround=ground&&ray.intersectObject(ground,false)[0];
  if(pickPerson&&isHistorical()&&pickPerson(ray,Math.min(personObstacle?.distance??Infinity,personGround?.distance??Infinity))){clear();return}onNonPersonPick();
  if(cadastral.visible&&isHistorical()){const label=ray.intersectObjects(cadastral.children.filter(o=>o.isSprite),false)[0];if(label){selectHouse(label.object.userData.houseIndex);return}}
  const hit=personObstacle,land=personGround;
  if(hit&&(!land||hit.distance<=land.distance+.05)){const ranges=hit.object.userData.pickRanges||[];let lo=0,hi=ranges.length-1;while(lo<=hi){const m=(lo+hi)>>1,r=ranges[m];if(hit.faceIndex<r.start)hi=m-1;else if(hit.faceIndex>=r.end)lo=m+1;else{selectHouse(r.index,hit.point);return}}}
  if(land&&isHistorical()){const {x,z}=land.point;const overBridge=(data.bridges||[]).find(b=>contains(b.ring,x,z)&&!(b.holes||[]).some(r=>contains(r,x,z)));if(overBridge){clear();title(overBridge.kind==='wood'?'Holzbrücke':overBridge.kind==='stone'?'Steinbrücke':'Historische Brücke');spawnAction(x,z);row('Grundriss',overBridge.inferred_crossing?'Aus Straßen- und Wasserflächen abgeleitet':'Aus der Uraufnahme erkannt');row('Material',overBridge.kind==='unknown'?'Nicht eindeutig':(overBridge.kind==='wood'?'Holz':'Stein')+(overBridge.estimated_material?' (geschätzt)':' (KI-Zuordnung)'));if(overBridge.kind!=='unknown')row('Aufbau',overBridge.preserved?'Heutige passende Decktextur erhalten; Höhe und Bögen illustrativ modelliert':'Prozedural rekonstruiert');onChange();return}let best=-1,min=Infinity;(details?.parcels||[]).forEach((p,i)=>{if(p.area_m2<min&&contains(p.ring,x,z)&&!(p.holes||[]).some(r=>contains(r,x,z))){best=i;min=p.area_m2}});if(best>=0){selectParcel(best,land.point);return}const burial=(data.cemeteries||[]).find(c=>contains(c.ring,x,z)&&!(c.holes||[]).some(r=>contains(r,x,z)));if(burial){clear();title('Friedhof');spawnAction(x,z);row('Nachweis','Gräberzeichen auf der historischen Karte (KI-Erkennung)');row('Darstellung','Mauer und Gräber illustrativ rekonstruiert');onChange();return}}
  if(land&&isHistorical()){clear();title('Gelände');spawnAction(land.point.x,land.point.z);onChange();return}clear();
 },{signal:events.signal});
 return {clear,selectHouse,selectParcel,updateMode,dispose(){events.abort();clear();panel.remove();toolbar.remove();overlay.removeFromParent();cadastral.removeFromParent();clearFences()},setDetails(value){details=value;rebuildFences();refreshCadastre();if(selected?.kind==='house')selectHouse(selected.i);else if(selected?.kind==='parcel')selectParcel(selected.i,selected.point)}};

}
// Published revisions without details.json can still show the old footprint/match attributes.
export function legacyBuildingDetails(data,vectors){
 const index=new Map();for(const f of vectors.features||[]){const p=f.properties;if(p?.class!=='building'||!p.id)continue;const key=String(p.matched?p.modern_id:p.id);const old=index.get(key);index.set(key,{area_m2:(old?.area_m2||0)+(p.area_m2||0),modern_match:!!p.matched})}
 return {buildings:data.historical.map(b=>index.get(String(b.id))||{}),parcels:[]};
}

// Procedural detail geometry: deterministic, shared materials, bounded instance counts.
const histRandom=(seed)=>{let n=seed>>>0;return ()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return n/4294967296}};
const ringScanCache=new WeakMap();
function inRing(r,x,z){let edges=r;if(r.length>32){let cache=ringScanCache.get(r);if(!cache){let lo=Infinity,hi=-Infinity;for(const p of r){lo=Math.min(lo,p[1]);hi=Math.max(hi,p[1])}const step=Math.max(.5,(hi-lo)/128),bins=Array.from({length:129},()=>[]);for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if(a[1]===b[1])continue;for(let k=Math.floor((Math.min(a[1],b[1])-lo)/step);k<=Math.min(128,Math.floor((Math.max(a[1],b[1])-lo)/step));k++)bins[k].push(a,b)}cache={lo,hi,step,bins};ringScanCache.set(r,cache)}if(z<cache.lo||z>cache.hi)return false;edges=cache.bins[Math.min(128,Math.floor((z-cache.lo)/cache.step))];let hit=false;for(let i=0;i<edges.length;i+=2){const a=edges[i],b=edges[i+1];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])hit=!hit}return hit}let hit=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])hit=!hit}return hit}
function shorelineDistance(rings){
 const edges=[];for(const r of rings)for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],dx=b[0]-a[0],dz=b[1]-a[1];edges.push({x:a[0],z:a[1],dx,dz,inv:1/Math.max(1e-9,dx*dx+dz*dz),l:Math.min(a[0],b[0]),r:Math.max(a[0],b[0]),t:Math.min(a[1],b[1]),b:Math.max(a[1],b[1])})}
 function build(es){let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;for(const e of es){l=Math.min(l,e.l);r=Math.max(r,e.r);t=Math.min(t,e.t);b=Math.max(b,e.b)}const node={l,r,t,b};if(es.length<=8){node.edges=es;return node}const byX=r-l>=b-t;es.sort(byX?(a,b)=>a.l+a.r-b.l-b.r:(a,b)=>a.t+a.b-b.t-b.b);const mid=es.length>>1;node.a=build(es.slice(0,mid));node.c=build(es.slice(mid));return node}
 const root=build(edges),box=(n,x,z)=>{const a=Math.max(n.l-x,0,x-n.r),b=Math.max(n.t-z,0,z-n.b);return a*a+b*b};
 function search(n,x,z,best){if(box(n,x,z)>=best)return best;if(n.edges){for(const e of n.edges){const u=Math.max(0,Math.min(1,((x-e.x)*e.dx+(z-e.z)*e.dz)*e.inv)),a=x-e.x-u*e.dx,b=z-e.z-u*e.dz;best=Math.min(best,a*a+b*b)}return best}const a=n.a,c=n.c;if(box(a,x,z)<box(c,x,z))return search(c,x,z,search(a,x,z,best));return search(a,x,z,search(c,x,z,best))}
 return (x,z,limit=Infinity)=>Math.sqrt(search(root,x,z,limit*limit));
}
function inRegion(p,x,z){return inRing(p.ring,x,z)&&!(p.holes||[]).some(h=>inRing(h,x,z))}
function regionBounds(p){let a=Infinity,b=Infinity,c=-Infinity,d=-Infinity;for(const [x,z] of p.ring){a=Math.min(a,x);b=Math.min(b,z);c=Math.max(c,x);d=Math.max(d,z)}return [a,b,c,d]}
function buildFootprintIndex(data){
 const cells=new Map(),cell=20;
 for(const b of data.historical||[]){
  const rings=b.outline?.length>=3?[b.outline]:(b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind)).map(f=>(f.rings?.[0]||[]).map(v=>[v[0],v[2]]));
  for(const r of rings){if(r.length<3)continue;const [x0,z0,x1,z1]=regionBounds({ring:r});for(let x=Math.floor(x0/cell);x<=Math.floor(x1/cell);x++)for(let z=Math.floor(z0/cell);z<=Math.floor(z1/cell);z++){const k=x+':'+z;if(!cells.has(k))cells.set(k,[]);cells.get(k).push(r)}}
 }
 return (x,z)=>(cells.get(Math.floor(x/cell)+':'+Math.floor(z/cell))||[]).some(r=>inRing(r,x,z));
}
function noiseTexture(base,seed,rows=false){
 const c=document.createElement('canvas');c.width=c.height=128;const ctx=c.getContext('2d'),rng=histRandom(seed),image=ctx.createImageData(128,128);
 for(let y=0;y<128;y++)for(let x=0;x<128;x++){const i=(y*128+x)*4,v=(rng()-.5)*12;for(let k=0;k<3;k++)image.data[i+k]=base[k]+v;image.data[i+3]=255}ctx.putImageData(image,0,0);
 const tex=new THREE.CanvasTexture(c);tex.colorSpace=THREE.SRGBColorSpace;tex.wrapS=tex.wrapT=THREE.RepeatWrapping;return tex;
}
function meshFromTriangles(group,positions,mat,uv=null,shadow=true){
 if(!positions.length)return null;const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));if(uv)g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.computeVertexNormals();const mesh=new THREE.Mesh(g,mat);mesh.castShadow=shadow;mesh.receiveShadow=true;group.add(mesh);return mesh;
}
function quadTo(out,a,b,c,d){out.push(...a,...b,...c,...a,...c,...d)}
// Subdivide long triangles to lay the surface on the official terrain, including slopes.
function drapedPatches(group,data,regions,mat,step,offset,limit=110000){
 const positions=[],uv=[];
 function vertex(p){positions.push(p.x,terrainHeight(data,p.x,p.y)-data.minElevation+offset,p.y);uv.push(p.x/8,p.y/8)}
 function split(a,b,c,depth=0){
  if(positions.length/3>=limit)return;
  const ds=[a.distanceTo(b),b.distanceTo(c),c.distanceTo(a)],m=Math.max(...ds);
  if(m<=step||depth>=11){vertex(a);vertex(b);vertex(c);return}
  switch(ds.indexOf(m)){case 0:{const q=a.clone().lerp(b,.5);split(a,q,c,depth+1);split(q,b,c,depth+1);break}case 1:{const q=b.clone().lerp(c,.5);split(a,b,q,depth+1);split(a,q,c,depth+1);break}default:{const q=c.clone().lerp(a,.5);split(a,b,q,depth+1);split(q,b,c,depth+1)}}
 }
 for(const p of regions){if(!p.ring||p.ring.length<3||positions.length/3>=limit)continue;const rings=[p.ring,...(p.holes||[])].filter(r=>r.length>=3).map(r=>r.map(([x,z])=>new THREE.Vector2(x,z))),pts=rings.flat();for(const [a,b,c] of THREE.ShapeUtils.triangulateShape(rings[0],rings.slice(1)))split(pts[a],pts[b],pts[c])}
 return meshFromTriangles(group,positions,mat,uv,false);
}
function instanceBoxes(group,boxes,mat,shadow=true){
 if(!boxes.length)return;const mesh=new THREE.InstancedMesh(new THREE.BoxGeometry(1,1,1),mat,boxes.length),o=new THREE.Object3D();
 boxes.forEach((v,i)=>{o.position.set(...v.p);o.scale.set(...v.s);o.rotation.set(0,v.rot||0,0);o.updateMatrix();mesh.setMatrixAt(i,o.matrix)});mesh.castShadow=shadow;mesh.receiveShadow=true;group.add(mesh);return mesh;
}
function rectangularAxis(rings){
 const pts=rings.flat();let best=Infinity,angle=0;
 for(const ring of rings)for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length];if(Math.hypot(b[0]-a[0],b[1]-a[1])<.6)continue;const t=Math.atan2(b[1]-a[1],b[0]-a[0]),cs=Math.cos(t),sn=Math.sin(t);let lo=Infinity,hi=-Infinity,lv=Infinity,hv=-Infinity;for(const [x,z] of pts){const u=x*cs+z*sn,v=-x*sn+z*cs;lo=Math.min(lo,u);hi=Math.max(hi,u);lv=Math.min(lv,v);hv=Math.max(hv,v)}const area=(hi-lo)*(hv-lv);if(area<best){best=area;angle=t+((hv-lv)>(hi-lo)?Math.PI/2:0)}}
 return angle;
}
function chapelAxis(data,c){
 const [x0,z0,x1,z1]=regionBounds(c),mid=[(x0+x1)/2,(z0+z1)/2];let best=null;
 for(const b of data.historical||[]){if(!['cemetery_chapel','church'].includes(b.special_kind))continue;
  const rings=b.outline?.length>=3?[b.outline]:(b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind)).map(f=>(f.rings?.[0]||[]).map(v=>[v[0],v[2]])).filter(r=>r.length>=3);if(!rings.length)continue;
  const pts=rings.flat(),cx=pts.reduce((a,p)=>a+p[0],0)/pts.length,cz=pts.reduce((a,p)=>a+p[1],0)/pts.length;
  const inside=inRegion(c,cx,cz)||pts.some(([x,z])=>inRegion(c,x,z))||inRing(c.ring,cx,cz);
  if(!inside&&(cx<x0-4||cx>x1+4||cz<z0-4||cz>z1+4))continue;
  const score=(inside?0:100)+(b.special_kind==='cemetery_chapel'?0:20)+Math.hypot(cx-mid[0],cz-mid[1])*.1;
  if(!best||score<best.score)best={score,ang:rectangularAxis(rings),center:[cx,cz]};
 }
 return best||{ang:rectangularAxis([c.ring]),center:mid};
}
// Small rounded wheel guards at exposed building corners facing two road sides.
// Consistent meter-based stone UVs for procedural masonry, including curved arches.
function masonryUV(positions,scale=1.6){
 const uv=[];for(let i=0;i<positions.length;i+=9){
  const ax=positions[i+3]-positions[i],ay=positions[i+4]-positions[i+1],az=positions[i+5]-positions[i+2],bx=positions[i+6]-positions[i],by=positions[i+7]-positions[i+1],bz=positions[i+8]-positions[i+2],nx=ay*bz-az*by,ny=az*bx-ax*bz,nz=ax*by-ay*bx;
  for(let j=i;j<i+9;j+=3){const x=positions[j],y=positions[j+1],z=positions[j+2];if(Math.abs(ny)>=Math.max(Math.abs(nx),Math.abs(nz)))uv.push(x/scale,z/scale);else uv.push((Math.abs(nx)>Math.abs(nz)?z:x)/scale,y/scale)}
 }return uv
}
function addCornerGuards(group,data,custom={}){
 const roads=data.vegetationRegions?.roads||data.walkways||[];if(!roads.length)return;
 const bins=new Map(),cell=20;for(const p of roads){if(!p.ring?.length)continue;const [a,b,c,d]=regionBounds(p);for(let x=Math.floor(a/cell);x<=Math.floor(c/cell);x++)for(let z=Math.floor(b/cell);z<=Math.floor(d/cell);z++){const key=x+':'+z;if(!bins.has(key))bins.set(key,[]);bins.get(key).push(p)}}
 const roadAt=(x,z)=>(bins.get(Math.floor(x/cell)+':'+Math.floor(z/cell))||[]).some(p=>inRegion(p,x,z)),occupied=buildFootprintIndex(data),items=[],rng=histRandom(4635);
 for(const b of data.historical||[]){if(b.special_kind||rng()>.68)continue;const ring=normalizedBoundary(b.outline?.length>=3?b.outline:(b.faces||[]).find(f=>['roof','estimated-roof'].includes(f.kind))?.rings?.[0]?.map(p=>[p[0],p[2]])||[],.25);if(ring.length<3)continue;
  const area=ring.reduce((s,p,i)=>{const q=ring[(i+1)%ring.length];return s+p[0]*q[1]-q[0]*p[1]},0),sign=Math.sign(area)||1;
  for(let i=0;i<ring.length;i++){const p=ring[(i+ring.length-1)%ring.length],q=ring[i],r=ring[(i+1)%ring.length],a=Math.hypot(q[0]-p[0],q[1]-p[1]),b=Math.hypot(r[0]-q[0],r[1]-q[1]);if(a<2||b<2)continue;
   const ux=(q[0]-p[0])/a,uz=(q[1]-p[1])/a,vx=(r[0]-q[0])/b,vz=(r[1]-q[1])/b;if((ux*vz-uz*vx)*sign<.42||Math.abs(ux*vx+uz*vz)>.75)continue;
   const ax=uz*sign,az=-ux*sign,bx=vz*sign,bz=-vx*sign,n=Math.hypot(ax+bx,az+bz)||1;
   const sideA=[.8,1.7,2.7].some(d=>roadAt(q[0]-ux*1.4+ax*d,q[1]-uz*1.4+az*d)),sideB=[.8,1.7,2.7].some(d=>roadAt(q[0]+vx*1.4+bx*d,q[1]+vz*1.4+bz*d));if(!sideA||!sideB)continue;
   const x=q[0]-(ax+bx)/n*.018,z=q[1]-(az+bz)/n*.018;if(items.some(p=>Math.hypot(p.x-x,p.z-z)<2))continue;items.push({x,z,y:terrainHeight(data,q[0]+(ax+bx)/n*.10,q[1]+(az+bz)/n*.10)-data.minElevation,scale:.82+rng()*.30});break;
  }if(items.length>=120)break;
 }
 if(!items.length)return;const geo=new THREE.LatheGeometry([[0,-.08],[.25,-.08],[.25,.25],[.23,.46],[.18,.59],[.10,.66],[0,.67]].map(p=>new THREE.Vector2(...p)),10),mat=new THREE.MeshStandardMaterial({color:0x918479,roughness:.98}),mesh=new THREE.InstancedMesh(geo,mat,items.length),o=new THREE.Object3D();applyHistoricalMaps(mat,custom,'stone-wall',{normal:.6,bump:.03,ao:.35,neutralColor:true});items.forEach((v,i)=>{o.position.set(v.x,v.y,v.z);o.scale.setScalar(v.scale);o.updateMatrix();mesh.setMatrixAt(i,o.matrix)});mesh.castShadow=mesh.receiveShadow=true;group.add(mesh);
}
function addCemeteries(group,data,custom={}){
 const regions=(data.cemeteries||[]).filter(p=>p.ring?.length>=3);if(!regions.length)return;
 const ground=new THREE.MeshStandardMaterial({color:0xffffff,map:noiseTexture([136,114,87],123),roughness:1,side:THREE.DoubleSide});
 drapedPatches(group,data,regions,ground,2.4,.15,45000);
 const wall=[],cap=[],crosses=[],slabs=[],headstones=[],paths=[],rng=histRandom(1830),occupied=buildFootprintIndex(data),half=data.size/2;
 const h=(x,z)=>terrainHeight(data,x,z)-data.minElevation;
 for(const c of regions){
  const ring=c.ring;let longest=0,gate=-1;for(let i=0;i<ring.length;i++){const a=ring[i],b=ring[(i+1)%ring.length],d=Math.hypot(b[0]-a[0],b[1]-a[1]);if(d>longest){longest=d;gate=i}}
  // Only one modest illustrative entrance. A clipped map edge is not a real wall.
  for(let i=0;i<ring.length&&wall.length<140000;i++){
   const a=ring[i],b=ring[(i+1)%ring.length],dx=b[0]-a[0],dz=b[1]-a[1],l=Math.hypot(dx,dz);if(l<.15)continue;
   if([0,1].some(k=>Math.abs(a[k])>half-.5&&Math.abs(b[k])>half-.5&&Math.sign(a[k])===Math.sign(b[k])))continue;
   const n=Math.max(1,Math.ceil(l/1.6)),nx=-dz/l,nz=dx/l;
   const join=k=>{const p=ring[(k+ring.length-1)%ring.length],q=ring[k],r=ring[(k+1)%ring.length],u=Math.hypot(q[0]-p[0],q[1]-p[1])||1,v=Math.hypot(r[0]-q[0],r[1]-q[1])||1,ax=-(q[1]-p[1])/u,az=(q[0]-p[0])/u,bx=-(r[1]-q[1])/v,bz=(r[0]-q[0])/v,den=Math.max(.35,1+ax*bx+az*bz);return [(ax+bx)/den,(az+bz)/den]};const ja=join(i),jb=join((i+1)%ring.length);
   const at=(t,w,y)=>{const normal=t===0?ja:t===1?jb:[nx,nz],x=a[0]+dx*t+normal[0]*w,z=a[1]+dz*t+normal[1]*w;return [x,h(a[0]+dx*t,a[1]+dz*t)+y,z]};
   for(let j=0;j<n;j++){
    const u=j/n,v=(j+1)/n,m=(u+v)/2,x=a[0]+dx*m,z=a[1]+dz*m;
    if((i===gate&&l>4&&Math.abs(m-.5)*l<.9)||occupied(x,z))continue;
    for(const side of [-.24,.24])quadTo(wall,at(u,side,-.08),at(v,side,-.08),at(v,side,1.22),at(u,side,1.22));
    // Full triangular coping, slightly overhanging the masonry.
    quadTo(cap,at(u,-.32,1.22),at(v,-.32,1.22),at(v,0,1.57),at(u,0,1.57));
    quadTo(cap,at(u,0,1.57),at(v,0,1.57),at(v,.32,1.22),at(u,.32,1.22));
    for(const t of [u,v]){quadTo(wall,at(t,-.24,-.08),at(t,.24,-.08),at(t,.24,1.22),at(t,-.24,1.22));cap.push(...at(t,-.32,1.22),...at(t,.32,1.22),...at(t,0,1.57))}
   }
  }
  // Chapel-aligned blocks, clear longitudinal and transverse aisles, and a central cross.
  const [x0,z0,x1,z1]=regionBounds(c),layout=chapelAxis(data,c),ang=layout.ang,cs=Math.cos(ang),sn=Math.sin(ang);
  const corners=ring.map(([x,z])=>[x*cs+z*sn,-x*sn+z*cs]);const us=corners.map(v=>v[0]),vs=corners.map(v=>v[1]),umin=Math.min(...us),umax=Math.max(...us),vmin=Math.min(...vs),vmax=Math.max(...vs);
  const cu=layout.center[0]*cs+layout.center[1]*sn,cv=-layout.center[0]*sn+layout.center[1]*cs;
  const world=(u,v)=>[u*cs-v*sn,u*sn+v*cs],free=(u,v)=>{const [x,z]=world(u,v);return inRegion(c,x,z)&&!occupied(x,z)};
  const mod=(a,b)=>((a%b)+b)%b,stepU=2.3,stepV=1.35,blockU=3*stepU+1.25,blockV=2*stepV+1.05;
  const aisle=(u,v)=>Math.abs(u-cu)<.68||Math.abs(v-cv)<.68||mod(u-cu-.68,blockU)>blockU-1.25||mod(v-cv-.68,blockV)>blockV-1.05;
  // Thin, softly coloured soil paths are clipped to the enclosure and stay outside buildings.
  const tile=.75;for(let u=umin;u<umax&&paths.length<135000;u+=tile)for(let v=vmin;v<vmax&&paths.length<135000;v+=tile){if(!aisle(u+tile/2,v+tile/2))continue;const corners=[[u,v],[u+tile,v],[u+tile,v+tile],[u,v+tile]];if(!corners.every(([a,b])=>free(a,b)))continue;quadTo(paths,...corners.map(([a,b])=>{const [x,z]=world(a,b);return [x,h(x,z)+.20,z]}))}
  // Three graves per longitudinal block and two rows; missing graves remain gaps.
  for(let blockX=Math.floor((umin-cu-.68)/blockU);cu+.68+blockX*blockU<umax&&slabs.length<1000;blockX++)
   for(let blockZ=Math.floor((vmin-cv-.68)/blockV);cv+.68+blockZ*blockV<vmax&&slabs.length<1000;blockZ++)
    for(let i=0;i<3;i++)for(let j=0;j<2;j++){
    if(slabs.length>=1000)continue;const u=cu+.68+blockX*blockU+(i+.5)*stepU,v=cv+.68+blockZ*blockV+(j+.5)*stepV;
    if(![[0,0],[-1.02,-.46],[-1.02,.46],[1.02,-.46],[1.02,.46]].every(([du,dv])=>free(u+du,v+dv)&&!aisle(u+du,v+dv)))continue;
    const [x,z]=world(u,v);if(rng()<.13)continue;const y=h(x,z),rot=-ang,headX=x-.72*cs,headZ=z-.72*sn,hy=h(headX,headZ),height=.57+rng()*.42;
    slabs.push({p:[x,y+.19,z],s:[1.65,.20,.63],rot});
    if(rng()<.78)crosses.push({p:[headX,hy+.16+height/2,headZ],s:[.12,height,.13],rot},{p:[headX,hy+.16+height*.72,headZ],s:[.15,.11,.5],rot});
    else headstones.push({p:[headX,hy+.48,headZ],s:[.19,.67,.53],rot});
   }
 }
 meshFromTriangles(group,paths,material(0xa58d6d),null,false);
 const masonry=material(0x9a8c77);applyHistoricalMaps(masonry,custom,'stone-wall',{normal:1.05,bump:.07,ao:.45,neutralColor:true});meshFromTriangles(group,wall,masonry,masonryUV(wall));meshFromTriangles(group,cap,material(0x865b49));
 instanceBoxes(group,slabs,material(0x755c45),false);instanceBoxes(group,crosses,material(0x746e62));instanceBoxes(group,headstones,material(0xa69b87));
}
// Cross-sections of the actual deck: compare local width with the narrow deck.
function addMasonryBridge(group,data,b,axis,t0,t1,top,stone,stoneTrim){
 const len=t1-t0,normal=[-axis[1],axis[0]],dot=p=>p[0]*axis[0]+p[1]*axis[1],cross=p=>p[0]*normal[0]+p[1]*normal[1];
 function section(t){
  const hits=[];for(const ring of [b.ring,...(b.holes||[])])for(let i=0;i<ring.length;i++){const a=ring[i],q=ring[(i+1)%ring.length],v=dot(a),w=dot(q);if((v<=t&&w>t)||(w<=t&&v>t))hits.push(cross(a)+(cross(q)-cross(a))*(t-v)/(w-v))}
  hits.sort((a,b)=>a-b);let best=null;for(let i=0;i+1<hits.length;i+=2)if(!best||hits[i+1]-hits[i]>best[1]-best[0])best=[hits[i],hits[i+1]];return best;
 }
 const world=(t,u)=>[axis[0]*t+normal[0]*u,axis[1]*t+normal[1]*u],N=Math.min(600,Math.max(12,Math.ceil(len/.4))),ts=Array.from({length:N+1},(_,i)=>t0+.03+(len-.06)*i/N);
 const samples=ts.map(t=>{const q=section(t);return q?{t,lo:q[0],hi:q[1],w:q[1]-q[0]}:null}).filter(Boolean);if(samples.length<4)return;
 const ws=samples.slice(Math.floor(samples.length*.12),Math.ceil(samples.length*.88)).map(s=>s.w).sort((a,b)=>a-b);if(!ws.length)return;
 const base=ws[Math.floor(ws.length*.28)],threshold=base+Math.max(.75,base*.18),peaks=[];let run=[];
 function finish(){if(!run.length)return;const peak=run.reduce((a,b)=>b.w>a.w?b:a),weight=run.reduce((a,v)=>a+Math.max(.1,v.w-base),0),t=run.reduce((a,v)=>a+v.t*Math.max(.1,v.w-base),0)/weight;
  if(t>t0+Math.max(2,base*.4)&&t<t1-Math.max(2,base*.4))peaks.push({t,half:Math.min(Math.max(.65,(run.at(-1).t-run[0].t)/2+.35),base*.75),w:peak.w});run=[]
 }
 for(const v of samples){if(v.w>=threshold)run.push(v);else finish()}finish();
 // Consolidate nearby peaks belonging to one widened pier.
 const piers=[];for(const p of (b.pierSections?.length?b.pierSections:peaks)){const prev=piers.at(-1);if(prev&&p.t-prev.t<Math.max(2.3,base*.65)){if(p.w>prev.w)piers[piers.length-1]=p}else piers.push(p)}
 // Where the drawing has no discernible pier widths, show a plausible regular
 // arcade, visibly illustrative rather than a claim about historical pier count.
 if(!piers.length&&len>13){const spans=Math.min(10,Math.max(2,Math.round(len/12)));for(let i=1;i<spans;i++)piers.push({t:t0+len*i/spans,half:Math.min(1.05,base*.25)})}
 const supports=[{t:t0,half:Math.min(1,len*.05)},...piers,{t:t1,half:Math.min(1,len*.05)}],positions=[],trim=[],datum=data.minElevation;
 const ground=(t,u)=>terrainHeight(data,...world(t,u))-datum;
 for(let k=0;k<samples.length-1;k++){
  const a=samples[k],c=samples[k+1];if(c.t-a.t>1.5)continue;
  const lower=(s)=>{
   const [x,z]=world(s.t,(s.lo+s.hi)/2),deck=top(x,z)-datum,bed=Math.min(ground(s.t,s.lo),ground(s.t,s.hi),ground(s.t,(s.lo+s.hi)/2))-.28;
   const j=supports.findIndex(p=>s.t<=p.t+p.half),right=supports[Math.max(1,j<0?supports.length-1:j)],left=supports[Math.max(0,supports.indexOf(right)-1)],l=left.t+left.half,r=right.t-right.half;
   let y=bed;if(r>l&&s.t>l&&s.t<r){const f=(s.t-l)/(r-l),arch=Math.sqrt(Math.max(0,1-Math.pow(2*f-1,2)));y=bed+(deck-.48-bed)*arch}
   return Math.min(deck-.36,y)
  };
  const botA=lower(a),botC=lower(c),at=(s,u,y)=>{const [x,z]=world(s.t,u);return [x,y,z]},upper=(s,u)=>top(...world(s.t,u))-datum-.14;
  for(const side of ['lo','hi']){const lowA=at(a,a[side],botA),lowC=at(c,c[side],botC);quadTo(positions,lowA,lowC,at(c,c[side],upper(c,c[side])),at(a,a[side],upper(a,a[side])));const yA=Math.min(upper(a,a[side]),botA+.18),yC=Math.min(upper(c,c[side]),botC+.18);quadTo(trim,at(a,a[side]+(side==='lo'?-.025:.025),botA),at(c,c[side]+(side==='lo'?-.025:.025),botC),at(c,c[side]+(side==='lo'?-.025:.025),yC),at(a,a[side]+(side==='lo'?-.025:.025),yA))}
  quadTo(positions,at(a,a.lo,botA),at(a,a.hi,botA),at(c,c.hi,botC),at(c,c.lo,botC));
 }
 // Abutments and parapets close the ends and frame the original deck texture.
 for(const s of [samples[0],samples.at(-1)]){const [x,z]=world(s.t,(s.lo+s.hi)/2),lo=world(s.t,s.lo),hi=world(s.t,s.hi),y=Math.min(ground(s.t,s.lo),ground(s.t,s.hi))-.3;quadTo(positions,[lo[0],y,lo[1]],[hi[0],y,hi[1]],[hi[0],top(...hi)-datum,hi[1]],[lo[0],top(...lo)-datum,lo[1]])}
 const entryGap=Math.min(1.15,len*.19);
 for(let k=0;k<samples.length-1;k++){const a=samples[k],c=samples[k+1];if(c.t-a.t>1.5||a.t<t0+entryGap||c.t>t1-entryGap)continue;for(const side of ['lo','hi']){if(Math.abs(c[side]-a[side])>(c.t-a.t)*1.65)continue;const sign=side==='lo'?1:-1;const p=(s,d,y)=>{const [x,z]=world(s.t,s[side]+sign*d);return [x,top(x,z)-datum+y,z]};quadTo(trim,p(a,.03,0),p(c,.03,0),p(c,.03,.65),p(a,.03,.65));quadTo(trim,p(a,.27,0),p(c,.27,0),p(c,.27,.65),p(a,.27,.65));quadTo(trim,p(a,.03,.65),p(c,.03,.65),p(c,.27,.65),p(a,.27,.65))}}
 meshFromTriangles(group,positions,stone,masonryUV(positions));meshFromTriangles(group,trim,stoneTrim,masonryUV(trim));
}
// Stream small deterministic patches. No full-map instance arrays and no thicker distant blades.
export function makeCrops(data,details){
 const mask=data.vegetationMask;if(!mask)return null;
 const group=new THREE.Group(),cache=new Map(),chunkSize=28,step=1.35,wind={value:0},o=new THREE.Object3D(),tint=new THREE.Color(),light={value:1};
 const grid=data.renderedGround,gridN=grid?grid.subdivisions+1:data.elevation.length,heights=grid?grid.heights:Float32Array.from(data.elevation.flat(),v=>v-data.minElevation);
 const heightTex=new THREE.DataTexture(heights,gridN,gridN,THREE.RedFormat,THREE.FloatType);heightTex.needsUpdate=true;
 const types=['grain','grass','roadGrass'],geom={},mats={};const stones=new THREE.MeshStandardMaterial({color:0xffffff,roughness:.89});const stoneGeo=new THREE.IcosahedronGeometry(1,1),sp=stoneGeo.attributes.position;for(let i=0;i<sp.count;i++){const x=sp.getX(i),y=sp.getY(i),z=sp.getZ(i),k=.86+.19*Math.sin(x*11+y*7-z*13);sp.setXYZ(i,x*k,y*k,z*k)}stoneGeo.computeVertexNormals();stoneGeo.computeBoundingSphere();stones.onBeforeCompile=shader=>{shader.vertexShader='varying float stoneDistance;\n'+shader.vertexShader.replace('#include <project_vertex>','#include <project_vertex>\nstoneDistance=length(mvPosition.xyz);');shader.fragmentShader='varying float stoneDistance;\n'+shader.fragmentShader.replace('#include <clipping_planes_fragment>','#include <clipping_planes_fragment>\nfloat stoneFade=smoothstep(28.,62.,stoneDistance);float stoneNoise=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));if(stoneNoise<stoneFade)discard;')};stones.customProgramCacheKey=()=> 'historic-road-stones-v1';let tickId=0,lastCull=-Infinity;
 function blades(kind,lod){
  const grain=kind==='grain',count=lod?5:grain?24:21,points=[],colors=[],roots=[],rng=histRandom(grain?1941:9812);
  const base=new THREE.Color(grain?0x8c784b:0x435b2a),tip=new THREE.Color(grain?0xc2aa70:0x77874b),ear=new THREE.Color(0xcab17a);
  function tri(a,b,c,root,cl){points.push(...a,...b,...c);for(let i=0;i<3;i++){colors.push(...(Array.isArray(cl)?cl[i]:cl).toArray());roots.push(...root)}}
  for(let i=0;i<count;i++){
   const x=(rng()-.5)*.98,z=(rng()-.5)*.98,a=rng()*Math.PI*2,dx=Math.cos(a),dz=Math.sin(a),h=(grain?.75:.62)+rng()*(grain?.42:.42),w=grain?.007+rng()*.003:.021+rng()*.018,bend=(rng()-.5)*(grain?.13:.37),root=[x,z],k=.85+rng()*.25,bc=base.clone().multiplyScalar(k),tc=tip.clone().multiplyScalar(k);
   const p=[x-dx*w,0,z-dz*w],q=[x+dx*w,0,z+dz*w],m=[x+bend*dz,h*.52,z-bend*dx],r=[m[0]+dx*w*.6,m[1],m[2]+dz*w*.6],l=[m[0]-dx*w*.6,m[1],m[2]-dz*w*.6],top=[x+bend*dz*1.6,h,z-bend*dx*1.6];
   tri(p,q,r,root,[bc,bc,tc]);tri(p,r,l,root,[bc,tc,tc]);tri(l,r,top,root,tc);
   if(grain){
    const e=.024+rng()*.009,eh=.12+rng()*.07,mid=[top[0],h-eh*.48,top[2]],lo=[top[0],h-eh,top[2]];
    for(const angle of [a,a+Math.PI/2]){const u=Math.cos(angle)*e,v=Math.sin(angle)*e;tri(lo,[mid[0]-u,mid[1],mid[2]-v],top,root,ear);tri(lo,top,[mid[0]+u,mid[1],mid[2]+v],root,ear)}
    if(!lod)tri([x,h*.36,z],[x+dx*.034,h*.48,z+dz*.034],[x+dx*.18,h*.70,z+dz*.18],root,bc);
   }
  }
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(points,3));g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));g.setAttribute('rootOffset',new THREE.Float32BufferAttribute(roots,2));g.computeBoundingSphere();return g;
 }
 for(const kind of types)for(let lod=0;lod<2;lod++){
  const key=kind+lod,grain=kind==='grain',near0=grain?35:25,near1=grain?62:46,far0=grain?95:58,far1=grain?150:100;
  geom[key]=blades(kind,lod);const mat=new THREE.MeshBasicMaterial({color:0xffffff,vertexColors:true,side:THREE.DoubleSide,fog:true});mats[key]=mat;
  mat.customProgramCacheKey=()=> 'historic-plant-fixed-'+key;
  mat.onBeforeCompile=shader=>{
   shader.uniforms.cropTime=wind;shader.uniforms.plantLighting=historicalPlantLight;shader.uniforms.plantGroundColor={value:data.vegetationGroundTexture||mask.tex};shader.uniforms.plantLocalGrass={value:data.localGrassColor||new THREE.Color(0x77865a)};shader.uniforms.cropGround={value:heightTex};shader.uniforms.cropMask={value:mask.tex};shader.uniforms.cropGrid={value:gridN};shader.uniforms.cropSize={value:data.size};
   shader.vertexShader=`attribute vec2 rootOffset;uniform float cropTime,cropGrid,cropSize;uniform sampler2D cropGround,cropMask;varying float plantDistance,plantValid;varying vec2 plantXZ,plantWorld;
   float sampleH(vec2 g){return texture2D(cropGround,(g+.5)/cropGrid).r;}
   float plantH(vec2 p){vec2 uv=clamp(p/cropSize+.5,0.,1.)*(cropGrid-1.),g=min(floor(uv),vec2(cropGrid-2.)),f=uv-g;float a=sampleH(g),b=sampleH(g+vec2(1.,0.)),c=sampleH(g+vec2(0.,1.)),d=sampleH(g+vec2(1.,1.));return f.x+f.y<=1.?a+f.x*(b-a)+f.y*(c-a):d+(1.-f.x)*(c-d)+(1.-f.y)*(b-d);}\n`+shader.vertexShader.replace('#include <project_vertex>',`
   vec4 root=instanceMatrix*vec4(rootOffset.x,0.,rootOffset.y,1.);
   vec4 mvPosition=instanceMatrix*vec4(transformed,1.);
   mvPosition.y+=plantH(root.xz)-root.y-.025;
   float gust=.65*sin(dot(root.xz,vec2(.13,.058))-cropTime*1.35)+.25*sin(root.z*.22+root.x*.11-cropTime*.78);
   mvPosition.xz+=vec2(.13,.075)*gust*position.y*position.y*length(instanceMatrix[1].xyz);
   plantDistance=length((modelViewMatrix*root).xyz);plantXZ=root.xz;plantWorld=(modelMatrix*root).xz;
   plantValid=${kind==='roadGrass'?'1.0':`texture2D(cropMask,root.xz/cropSize+.5).${grain?'r':'g'}`};
   gl_Position=projectionMatrix*(mvPosition=modelViewMatrix*mvPosition);`);
   shader.fragmentShader='varying float plantDistance,plantValid;varying vec2 plantXZ,plantWorld;uniform vec3 plantLighting,plantLocalGrass;uniform sampler2D plantGroundColor;uniform float cropSize,cropTime;\n'+shader.fragmentShader.replace('#include <clipping_planes_fragment>',`#include <clipping_planes_fragment>
   if(plantValid<.42)discard;
   float blend=smoothstep(${near0}.0,${near1}.0,plantDistance);
   float noise=fract(52.9829189*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
   ${lod?'if(noise>=blend || noise< smoothstep('+far0+'.0,'+far1+'.0,plantDistance)*blend)discard;':'if(noise<blend)discard;'}`).replace('#include <color_fragment>',`#include <color_fragment>
   vec3 under=texture2D(plantGroundColor,vec2(plantXZ.x/cropSize+.5,.5-plantXZ.y/cropSize)).rgb;
   float luma=dot(under,vec3(.2126,.7152,.0722));
   float cloud=.86+.12*sin(plantWorld.x*.012+plantWorld.y*.009+cropTime*.035);
   ${grain?'diffuseColor.rgb*=plantLighting*clamp(.65+luma*1.2,.65,1.12)*cloud;':'float hueMatch=smoothstep(-.012,.025,under.g-under.r)*smoothstep(.005,.04,under.g-under.b);vec3 groundGreen=mix(plantLocalGrass,under,hueMatch*.84);float blade=clamp(dot(diffuseColor.rgb,vec3(.2126,.7152,.0722))/.105,.74,1.23);diffuseColor.rgb=groundGreen*blade*plantLighting*cloud;'}
   `);
  };
 }
 function build(cx,cz){
  const key=cx+':'+cz,buckets={grain:[],grass:[],roadGrass:[],stone:[]},x0=cx*chunkSize,z0=cz*chunkSize,half=data.size/2;
  for(let ix=Math.ceil(x0/step);ix*step<x0+chunkSize;ix++)for(let iz=Math.ceil(z0/step);iz*step<z0+chunkSize;iz++){
   const rand=histRandom((Math.imul(ix,1597334677)^Math.imul(iz,3812015801)^739)>>>0),x=(ix+(rand()-.5)*.88)*step,z=(iz+(rand()-.5)*.88)*step;if(Math.abs(x)>half||Math.abs(z)>half)continue;
   const i=mask.sample(x,z);if(i<0)continue;if(data.mudSurface?.sample(x,z)>127){
    const road=data.mudSurface,rut=(xx,zz)=>road.rut?road.rut(xx,zz):0,free=(xx,zz)=>road.sample(xx,zz)>127&&rut(xx,zz)<.20;
    const edge=[[-.9,0],[.9,0],[0,-.9],[0,.9]].some(([dx,dz])=>road.sample(x+dx,z+dz)<128),cluster=histRandom((Math.imul(Math.floor(x/4),735193)^Math.imul(Math.floor(z/4),19349663)^817)>>>0)(),dense=cluster>(edge?.55:.76);
    const count=dense?3+Math.floor(rand()*3):rand()<(edge?.40:.16)?1:0;
    for(let j=0;j<count;j++){const spread=dense?.62:step,xx=x+(rand()-.5)*spread,zz=z+(rand()-.5)*spread;if(!free(xx,zz))continue;const y=terrainHeight(data,xx,zz)-data.minElevation;if(!Number.isFinite(y))continue;const r=.023+Math.pow(rand(),2)*.10;o.position.set(xx,y+r*.24,zz);o.rotation.set(rand()*.7,rand()*Math.PI*2,rand()*.65);o.scale.set(r*(.8+rand()*.7),r*(.36+rand()*.28),r*(.75+rand()*.65));o.updateMatrix();buckets.stone.push({matrix:o.matrix.clone(),color:tint.setHex([0x6a665b,0x857a66,0x9b8e79,0x686b66][Math.floor(rand()*4)]).clone()})}
    if(dense&&rand()<(edge?.56:.19)&&free(x,z)&&[[-.22,0],[.22,0],[0,-.22],[0,.22]].every(([dx,dz])=>free(x+dx,z+dz))){const y=terrainHeight(data,x,z)-data.minElevation;if(Number.isFinite(y)){o.position.set(x,y,z);o.rotation.set(0,rand()*Math.PI*2,0);o.scale.setScalar(.36+rand()*.13);o.scale.y=.25+rand()*.28;o.updateMatrix();buckets.roadGrass.push({matrix:o.matrix.clone(),color:tint.setScalar(.84+rand()*.14).clone()})}}
    continue;
   }const a=mask.pixels;if(a[i]>=45&&a[i]<=85&&a[i+2]>225)continue;const kind=a[i]>110?'grain':a[i+1]>100?'grass':null;if(!kind)continue;
   const grain=kind==='grain',k=rand(),shore=!grain&&a[i+2]>=70&&a[i+2]<195,h=grain?.78+k*.30:shore?.88+k*.82:a[i+2]>=195&&a[i+2]<245?.54+k*.48:a[i+2]>100?.40+k*.24:.17+k*.17;
   const y=terrainHeight(data,x,z)-data.minElevation;if(!Number.isFinite(y)||shore&&waterSurfaceAt(data,x,z)!==undefined)continue;o.position.set(x,y,z);o.rotation.set(0,rand()*Math.PI*2,0);o.scale.set(step*(.92+rand()*.16),h,step*(.92+rand()*.16));o.updateMatrix();buckets[kind].push({matrix:o.matrix.clone(),color:tint.setScalar(.87+rand()*.19).clone()});
    if(shore)for(let j=0;j<2;j++){const xx=x+(rand()-.5)*step,zz=z+(rand()-.5)*step,k=mask.sample(xx,zz);if(k<0||a[k+1]<110||a[k+2]<70||a[k+2]>=195||waterSurfaceAt(data,xx,zz)!==undefined)continue;const yy=terrainHeight(data,xx,zz)-data.minElevation;if(!Number.isFinite(yy))continue;o.position.set(xx,yy,zz);o.rotation.set(0,rand()*Math.PI*2,0);o.scale.set(step*.72,.83+Math.pow(rand(),.7)*1.02,step*.72);o.updateMatrix();buckets.grass.push({matrix:o.matrix.clone(),color:tint.setScalar(.83+rand()*.22).clone()})}
  }
  const meshes=[];for(const kind of types){const list=buckets[kind];if(!list.length)continue;for(let lod=0;lod<2;lod++){const k=kind+lod,m=new THREE.InstancedMesh(geom[k],mats[k],list.length);list.forEach((v,i)=>{m.setMatrixAt(i,v.matrix);m.setColorAt(i,v.color)});m.instanceMatrix.needsUpdate=true;m.instanceColor.needsUpdate=true;m.computeBoundingSphere();m.boundingSphere.radius+=2;m.userData.cropLod=lod;m.userData.plantKind=kind;m.castShadow=m.receiveShadow=false;m.visible=false;group.add(m);meshes.push(m)}}
  if(buckets.stone.length){const m=new THREE.InstancedMesh(stoneGeo,stones,buckets.stone.length);buckets.stone.forEach((v,i)=>{m.setMatrixAt(i,v.matrix);m.setColorAt(i,v.color)});m.instanceMatrix.needsUpdate=true;m.instanceColor.needsUpdate=true;m.computeBoundingSphere();m.userData.cropLod=2;m.userData.plantKind='stone';m.castShadow=false;m.receiveShadow=true;m.visible=false;group.add(m);meshes.push(m)}const out={meshes,last:0};cache.set(key,out);return out;
 }
 const frustum=new THREE.Frustum(),vp=new THREE.Matrix4(),localCam=new THREE.Vector3(),worldCenter=new THREE.Vector3(),sphere=new THREE.Sphere();
 return {group,setLight(value,color){historicalPlantLight.value.copy(color||new THREE.Color(1,1,1)).multiplyScalar(value)},dispose(){heightTex.dispose();stoneGeo.dispose();stones.dispose();for(const m of Object.values(mats))m.dispose();for(const g of Object.values(geom))g.dispose()},update(distance,t,camera){
  wind.value=t;if(!camera)return false;const clock=performance.now();if(clock-lastCull<120)return cache.size>0;lastCull=clock;tickId++;group.updateWorldMatrix(true,false);localCam.copy(camera.position);group.worldToLocal(localCam);frustum.setFromProjectionMatrix(vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
  const candidates=[],radius=150,half=data.size/2,range=Math.ceil(radius/chunkSize)+1,cx=Math.floor(localCam.x/chunkSize),cz=Math.floor(localCam.z/chunkSize);
  for(const entry of cache.values())for(const m of entry.meshes)m.visible=false;
  for(let x=cx-range;x<=cx+range;x++)for(let z=cz-range;z<=cz+range;z++){const mx=(x+.5)*chunkSize,mz=(z+.5)*chunkSize;if(Math.abs(mx)>half+chunkSize/2||Math.abs(mz)>half+chunkSize/2)continue;const y=terrainHeight(data,mx,mz)-data.minElevation;worldCenter.set(mx,y,mz).applyMatrix4(group.matrixWorld);sphere.set(worldCenter,chunkSize*.89+10);const d=worldCenter.distanceTo(camera.position);if(d>radius+sphere.radius||!frustum.intersectsSphere(sphere))continue;candidates.push({x,z,d})}
  candidates.sort((a,b)=>a.d-b.d);let budget=6,visible=false;
  for(const {x,z,d} of candidates){const key=x+':'+z;let entry=cache.get(key);if(!entry){if(budget<=0)continue;budget--;entry=build(x,z)}entry.last=tickId;for(const m of entry.meshes){const grain=m.userData.plantKind==='grain',lod=m.userData.cropLod;const r=m.boundingSphere.radius;m.visible=m.userData.plantKind==='stone'?d-r<62:lod?d+r>=(grain?35:25)&&d-r<(grain?150:100):d-r<(grain?62:46);visible||=m.visible}}
  if(cache.size>100){for(const [key,entry] of [...cache].sort((a,b)=>a[1].last-b[1].last)){if(cache.size<=100||entry.meshes.some(m=>m.visible))continue;for(const m of entry.meshes){group.remove(m);m.dispose()}cache.delete(key)}}
  return visible||budget<6;
 }};
}

function makeSmoke(origins){
 if(!origins.length)return null;const points=[],phase=[],activity=[],rng=histRandom(876),count=Math.min(320,origins.length),stride=origins.length/count;
 for(let i=0;i<count;i++){const p=origins[Math.floor(i*stride)],plume=rng(),offset=rng(),particles=THREE.MathUtils.clamp(Math.round(5+p.strength*11),5,22);for(let j=0;j<particles;j++){points.push(p.x,p.y,p.z);phase.push((j/particles+offset)%1,rng(),plume);activity.push(p.strength,p.duty,p.housePhase)}}
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(points,3));g.setAttribute('phase',new THREE.Float32BufferAttribute(phase,3));g.setAttribute('smokeActivity',new THREE.Float32BufferAttribute(activity,3));
 const mat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{time:{value:0},pixelHeight:{value:800}},vertexShader:`
 attribute vec3 phase,smokeActivity;uniform float time,pixelHeight;varying float age,seed,strength;
 void main(){seed=phase.y;float rate=.075+phase.z*.055;age=fract(time*rate+phase.x);
 // Gate at the particle's birth time, so residual smoke drifts away naturally.
 float birth=time-age/rate,period=68.+smokeActivity.z*105.,cycle=fract(birth/period+smokeActivity.z);
 float burn=smoothstep(0.,.065,cycle)*(1.-smoothstep(max(.075,smokeActivity.y-.085),smokeActivity.y,cycle));
 float pulse=.80+.20*sin(birth*.11+smokeActivity.z*6.283);strength=smokeActivity.x*burn*pulse;
 float scale=clamp(.65+smokeActivity.x*.35,.7,1.35);float lift=(5.0+phase.z*4.2)*scale*(1.-exp(-age*3.0));float drift=pow(age,1.35)*(7.0+phase.z*4.5);
 float spread=pow(age,.75)*(1.1+phase.z*.7)*scale;
 vec3 p=position+vec3(drift+sin(seed*6.28+age*5.)*spread,lift+cos(seed*12.56+age*4.)*spread*.46,drift*.30+cos(seed*6.28+age*6.)*spread);
 vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;
 gl_PointSize=clamp((.55+pow(age,.72)*3.9)*scale*pixelHeight*projectionMatrix[1][1]*.5/max(1.,-mv.z),1.,65.);}
 `,fragmentShader:`
 varying float age,seed,strength;
 void main(){vec2 p=gl_PointCoord*2.-1.;float r=dot(p,p);float cloud=exp(-r*3.6)*(1.-smoothstep(.42,1.,r));float uneven=.83+.17*sin(p.x*7.+seed*17.)*cos(p.y*8.-seed*11.);
 float diffusion=1./(1.+age*4.6);float alpha=cloud*uneven*.23*strength*diffusion*smoothstep(0.,.065,age)*(1.-smoothstep(.68,1.,age));gl_FragColor=vec4(vec3(.74,.73,.70),alpha);
 #include <colorspace_fragment>
 }`});
 const smoke=new THREE.Points(g,mat);smoke.frustumCulled=false;smoke.renderOrder=5;return smoke;
}
function makeBirds(data){
 const group=new THREE.Group(),flocks=7,per=6,count=flocks*per,s=data.size,rng=histRandom(1978),seeds=Array.from({length:flocks},()=>[rng(),rng(),rng()]);
 // One tiny swept-wing triangle pair per bird, flapping in vertex shader.
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute([0,0,.24,-.52,0,-.08,-.08,0,-.14,0,0,.24,.08,0,-.14,.52,0,-.08,0,0,.29,-.07,0,-.35,.07,0,-.35],3));
 const mat=new THREE.MeshStandardMaterial({color:0x42413a,side:THREE.DoubleSide,roughness:1});
 const uniform={value:0};mat.onBeforeCompile=shader=>{shader.uniforms.birdTime=uniform;shader.vertexShader='uniform float birdTime;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n transformed.y += abs(position.x)*sin(birdTime*10.0+instanceMatrix[3].x*.17)*.65;')};
 const mesh=new THREE.InstancedMesh(g,mat,count);mesh.frustumCulled=false;group.add(mesh);const o=new THREE.Object3D();
 return {group,update(t,distance){group.visible=distance<850;if(!group.visible)return;uniform.value=t;
  for(let f=0;f<flocks;f++){const [a,b,c]=seeds[f],r=s*(.12+a*.08),phase=t*.10+a*6.28,x0=(b-.5)*s*.45,z0=(c-.5)*s*.45;
   const visible=(t+f*21)%58<36;
   for(let i=0;i<per;i++){const off=i*.018,theta=phase-off,x=x0+Math.cos(theta)*r+(i%2?1:-1)*i*1.8,z=z0+Math.sin(theta)*r*.68,alt=terrainHeight(data,x,z)-data.minElevation+20+f*6+Math.sin(theta*2)*4;
    o.position.set(x,alt,z);o.rotation.set(0,Math.atan2(-Math.sin(theta),Math.cos(theta)*.68),.15);o.scale.setScalar(visible&&(f<4||i===0)?.85+i*.035:.0001);o.updateMatrix();mesh.setMatrixAt(f*per+i,o.matrix)}}
  mesh.instanceMatrix.needsUpdate=true;
 }};
}

/** Lightweight, explicitly illustrative historical details, in one instanced batch. */
function farmProps(data,details,ground){
 const group=new THREE.Group(),rng=histRandom(18309),occupied=buildFootprintIndex(data),roads=data.vegetationRegions?.roads||data.walkways||[],used=[];
 const mats=[0x745136,0xb38a5d,0x51402c,0xc2a45e,0xeee9dc].map(color=>new THREE.MeshStandardMaterial({color,roughness:1}));
 const box=new THREE.BoxGeometry(1,1,1),log=new THREE.CylinderGeometry(.13,.16,1,7),wheel=new THREE.TorusGeometry(.53,.065,5,16),hay=new THREE.ConeGeometry(1,1.5,9);
 const batches=new Map(),o=new THREE.Object3D();
 function part(g,m,x,y,z,sx,sy,sz,rx=0,ry=0,rz=0){const key=g.uuid+m.uuid;let b=batches.get(key);if(!b){b={g,m,matrices:[]};batches.set(key,b)}o.position.set(x,y,z);o.scale.set(sx,sy,sz);o.rotation.set(rx,ry,rz);o.updateMatrix();b.matrices.push(o.matrix.clone())}
 function clear(x,z,r){return Math.abs(x)<data.size/2-r&&Math.abs(z)<data.size/2-r&&!used.some(p=>Math.hypot(x-p[0],z-p[1])<r+p[2])&&[[0,0],[r,0],[-r,0],[0,r],[0,-r]].every(([a,b])=>!occupied(x+a,z+b)&&waterSurfaceAt(data,x+a,z+b)===undefined&&!roads.some(p=>inRegion(p,x+a,z+b)))}
 function place(x,z,r){if(!clear(x,z,r))return false;used.push([x,z,r]);return true}
 for(const [i,b] of (data.historical||[]).entries()){
  if(used.length>=100||b.special_kind||rng()>.32)continue;
  const pts=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);if(!pts.length)continue;
  const bounds=new THREE.Box3().setFromPoints(pts.map(p=>new THREE.Vector3(...p))),c=bounds.getCenter(new THREE.Vector3());
  const kind=i%3,r=kind===0?1.1:kind===1?2:2.5;
  const candidates=[[bounds.max.x+r+.25,c.z],[bounds.min.x-r-.25,c.z],[c.x,bounds.max.z+r+.25],[c.x,bounds.min.z-r-.25]];
  const p=candidates.find(([x,z])=>place(x,z,r));if(!p)continue;const [x,z]=p,y=ground(x,z);
  if(kind===0){for(let row=0;row<4;row++)for(let j=0;j<6-row%2;j++)part(log,mats[(j+row)%2],x+(j-2.5+row%2*.5)*.25,y+.15+row*.23,z,1,.85,1,Math.PI/2)}
  else if(kind===1){part(box,mats[0],x,y+.72,z,1.15,.16,2.1);for(const dx of [-.68,.68]){for(const dz of [-.73,.73]){part(wheel,mats[2],x+dx,y+.58,z+dz,1,1,1,0,Math.PI/2);for(let k=0;k<6;k++)part(box,mats[0],x+dx,y+.58,z+dz,.05,1,.05,k*Math.PI/6)}for(let j=0;j<5;j++)part(box,mats[0],x+dx,y+.98,z+(j-2)*.43,.07,.5,.07);part(box,mats[0],x+dx,y+1.23,z,.09,.09,2.2);part(box,mats[0],x+dx*.6,y+.65,z+1.55,.09,.09,1.2)}}
  else {for(const dx of [-2,2])part(box,mats[0],x+dx,y+1.15,z,.09,2.3,.09);part(box,mats[2],x,y+2.18,z,4,.025,.025);for(let j=0;j<3;j++)part(box,mats[4],x+(j-1)*1.12,y+1.75,z,.8,.82,.025,0,0,(rng()-.5)*.1)}
 }
 const fields=[...(details.parcels||[]).filter(p=>p.land_use==='field'),...(data.fields||[])].filter(p=>p.ring?.length>=3);
 const chosen=[];for(const p of fields){if(chosen.length>=2)break;const [a,b,c,d]=regionBounds(p);if((c-a)*(d-b)<100)continue;const center=[(a+c)/2,(b+d)/2];if(chosen.some(q=>inRegion(q,...center)||inRegion(p,...q.ring[0])))continue;
 const spots=[];for(let j=0;j<180&&spots.length<12;j++){const x=a+rng()*(c-a),z=b+rng()*(d-b);if(![[0,0],[1.4,0],[-1.4,0],[0,1.4],[0,-1.4]].every(([dx,dz])=>inRegion(p,x+dx,z+dz))||!clear(x,z,1.4)||spots.some(q=>Math.hypot(q[0]-x,q[1]-z)<4))continue;spots.push([x,z])}
 if(spots.length<3)continue;chosen.push(p);for(const [x,z] of spots){place(x,z,1.4);const k=.8+rng()*.45;part(hay,mats[3],x,ground(x,z)+.75*k,z,1.1*k,k,1.1*k,0,rng()*6)}}
 for(const p of roads.slice(0,25)){if(rng()>.25||!p.ring?.length)continue;const [x,z]=p.ring[0];for(const dx of [-2,2]){if(!place(x+dx,z,.6))continue;const y=ground(x+dx,z);part(box,mats[0],x+dx,y+1.2,z,.17,2.4,.17);part(box,mats[0],x+dx,y+1.85,z,1.1,.16,.17);break}}
 // Small, infrequent household objects rather than a village-wide repeated set.
 const barrel=new THREE.CylinderGeometry(.28,.29,.68,10),hoop=new THREE.CylinderGeometry(.295,.295,.042,10),crate=new THREE.BoxGeometry(1,1,1);
 let extras=0;
 for(const [i,b] of (data.historical||[]).entries()){
  if(extras>=24||b.special_kind||b.kind==='church'||rng()>.13)continue;
  const r=b.outline?.length?b.outline:(b.faces||[]).filter(f=>f.kind==='wall').flatMap(f=>(f.rings?.[0]||[]).map(p=>[p[0],p[2]]));if(r.length<3)continue;
  const [x0,z0,x1,z1]=regionBounds({ring:r}),cx=(x0+x1)/2,cz=(z0+z1)/2;
  const spots=[[x0-1.05,cz],[x1+1.05,cz],[cx,z0-1.05],[cx,z1+1.05]],pick=Math.floor(rng()*4);let p=null;for(let j=0;j<4;j++){const v=spots[(pick+j)%4];if(place(...v,.72)){p=v;break}}if(!p)continue;
  const [x,z]=p,y=ground(x,z);if(!Number.isFinite(y))continue;extras++;
  if(i%3===0){for(let j=0;j<4;j++){const xx=x+(rng()-.5)*.8,zz=z+(rng()-.5)*.65,len=.42+rng()*.49,rad=.46+rng()*.33;part(log,mats[j%2],xx,ground(xx,zz)+.13*rad,zz,rad,len,rad,Math.PI/2,0,(rng()-.5)*1.3)}}
  else if(i%3===1){const angle=rng()*6.28;part(barrel,mats[0],x,y+.34,z,1,1,1,0,angle);for(const h of [.14,.53])part(hoop,mats[2],x,y+h,z,1,1,1,0,angle);part(crate,mats[1],x+.43,y+.15,z+.34,.34,.30,.34,0,angle)}
  else{const angle=rng()*6.28;part(crate,mats[1],x,y+.23,z,.55,.46,.54,0,angle);part(crate,mats[0],x,y+.48,z,.43,.06,.42,0,angle);part(box,mats[2],x,y+.28,z,.59,.045,.58,0,angle)}
 }
 for(const b of batches.values()){const mesh=new THREE.InstancedMesh(b.g,b.m,b.matrices.length);b.matrices.forEach((m,i)=>mesh.setMatrixAt(i,m));mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh)}
 return group;
}

function makeVillageAnimals(data,details,ground,treeMode=false){
 const group=new THREE.Group(),actors=[],parcels=(details.parcels||[]).filter(p=>p.ring?.length>=3);
 const mat=c=>new THREE.MeshStandardMaterial({color:c,roughness:1});
 const brown=mat(0x80634c),cream=mat(0xd8d1b9),dark=mat(0x51483e),red=mat(0x9b4435),wood=mat(0x69513a),skin=mat(0xc5a080),cloth=mat(0x5c655c);
 const ball=new THREE.SphereGeometry(1,8,6),box=new THREE.BoxGeometry(1,1,1);
 function part(g,m,x,y,z,a,b,c,geom=ball){const o=new THREE.Mesh(geom,m);o.position.set(x,y,z);o.scale.set(a,b,c);g.add(o);return o}
 function animal(kind,i){const g=new THREE.Group(),hen=kind==='hen',cow=kind==='cow',m=hen?(i%2?brown:cream):cow?(i%2?brown:dark):cream;
 if(hen){part(g,m,0,.24,0,.15,.17,.22);part(g,m,0,.38,.15,.085,.12,.08);part(g,red,0,.49,.15,.04,.05,.05);part(g,brown,0,.37,.24,.045,.035,.07);for(const x of [-.06,.06])part(g,brown,x,.08,0,.025,.16,.025,box)}
 else{const k=cow?1:.58;part(g,m,0,1.05*k,0,.39*k,.45*k,.82*k);part(g,cow?m:dark,0,1.08*k,.83*k,.25*k,.28*k,.32*k);for(const x of [-.27,.27])for(const z of [-.5,.5])part(g,dark,x*k,.39*k,z*k,.12*k,.78*k,.12*k,box);if(cow)for(const x of [-.25,.25])part(g,cream,x,1.36,.88,.15,.06,.06)}
 return g}
 const inside=(p,x,z)=>inRing(p.ring,x,z)&&!(p.holes||[]).some(h=>inRing(h,x,z));
 const blocked=parcels.filter(p=>['road','building','water','cemetery'].includes(p.land_use));
 const buildings=(data.historical||[]).map(b=>b.outline?.length>=3?b.outline:null).filter(Boolean);
 function safe(p,x,z,r,kind){for(const [dx,dz] of [[0,0],[r,0],[-r,0],[0,r],[0,-r]]){const a=x+dx,b=z+dz;if(!inside(p,a,b)||blocked.some(q=>q!==p&&inside(q,a,b))||buildings.some(q=>inRing(q,a,b)))return false}return true}
 function sample(p,r,kind){const [a,b,c,d]=regionBounds(p);for(let i=0;i<80;i++){const x=a+Math.random()*(c-a),z=b+Math.random()*(d-b);if(safe(p,x,z,r,kind))return [x,z]}return null}
 let count=0;
 for(const p of parcels){const meadow=p.land_use==='vegetation',yard=['garden','yard'].includes(p.land_use);if(!meadow&&!yard)continue;if(count>=100)break;const area=p.area_m2||0;if(area<(meadow?100:12))continue;
 const kind=yard?'hen':count%3===0?'cow':'sheep',r=kind==='cow'?1.1:kind==='sheep'?.65:.25;
 for(let i=0;i<Math.min(meadow?5:3,Math.max(1,Math.floor(area/(meadow?180:35))));i++){const pos=sample(p,r,kind);if(!pos)continue;const g=animal(kind,count++);g.position.set(pos[0],ground(...pos),pos[1]);group.add(g);actors.push({g,p,r,kind,home:pos,phase:Math.random()*6.28})}}
 const waters=parcels.filter(p=>p.land_use==='water'&&(p.area_m2||0)>500);
 const boatSites=[];
 for(const p of waters){const [a,b,c,d]=regionBounds(p);for(let i=0;i<250&&boatSites.length<2;i++){const x=a+Math.random()*(c-a),z=b+Math.random()*(d-b);if(![[0,0],[4,0],[-4,0],[0,4],[0,-4],[3,3],[-3,-3],[3,-3],[-3,3]].every(([dx,dz])=>inside(p,x+dx,z+dz)))continue;if(boatSites.some(q=>Math.hypot(q[0]-x,q[1]-z)<12))continue;boatSites.push([x,z]);const g=new THREE.Group();part(g,wood,0,.18,0,.65,.25,1.65);part(g,cloth,0,.65,0,.22,.38,.17);part(g,skin,0,1.05,0,.13,.15,.13);part(g,wood,0,.48,0,2.4,.045,.07,box);g.position.set(x,waterHeightAt(data,x,z)+.12,z);g.visible=!treeMode;group.add(g);actors.push({g,p,r:4,kind:'boat',home:[x,z],phase:Math.random()*6.28})}}
 return {group,setPeople(people){const boats=actors.filter(a=>a.kind==='boat');boats.forEach((a,i)=>{a.g.visible=!treeMode||i===0&&people.length>0;a.person=treeMode&&i===0?people[0]:null})},update(t,distance,camera){if(distance>350)return false;const frustum=camera?new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)):null;for(const a of actors){if(!a.g.visible||frustum&&!frustum.containsPoint(a.g.position))continue;const radius=a.kind==='boat'?2:a.kind==='hen'?.7:1.5,theta=t*(a.kind==='boat'?.12:.22)+a.phase,x=a.home[0]+Math.cos(theta)*radius,z=a.home[1]+Math.sin(theta)*radius;const ok=a.kind==='boat'?[[0,0],[4,0],[-4,0],[0,4],[0,-4]].every(([dx,dz])=>inside(a.p,x+dx,z+dz)):safe(a.p,x,z,a.r,a.kind);if(ok){a.g.position.set(x,a.kind==='boat'?waterHeightAt(data,x,z)+.12:ground(x,z),z);a.g.rotation.y=-theta}}return actors.length>0}};
}

// Tiny animated silhouettes below the existing transparent water surface. All fish share one draw call.
function makeRiverFish(data){
 const grid=data.renderedWater;if(!grid)return null;
 const rng=histRandom(183043),n=grid.subdivisions,stride=n+1,half=data.size/2,step=Math.max(1,Math.floor(n/data.size*2.1)),schools=[],cells=new Set();
 const wet=(x,z)=>{if(Math.abs(x)>half-.4||Math.abs(z)>half-.4)return false;const y=waterSurfaceAt(data,x,z);return Number.isFinite(y)&&y-terrainHeight(data,x,z)+data.minElevation>.22};
 // Elliptical tracks, narrowed where a stream cannot accommodate a wider school.
 for(let j=0;j<=n&&schools.length<48;j+=step)for(let i=(j/step%2)*Math.floor(step/2);i<=n&&schools.length<48;i+=step){
  if(grid.depth[j*stride+i]<.28)continue;const x=(i/n-.5)*data.size,z=(j/n-.5)*data.size,k=Math.floor(x/19)+':'+Math.floor(z/19);if(cells.has(k)||rng()>.38)continue;
  let path=null;for(let attempt=0;attempt<10&&!path;attempt++){const angle=rng()*Math.PI,rx=Math.cos(angle),rz=Math.sin(angle),a=attempt<4?2.2:attempt<7?1.25:.65,b=attempt<4?.65:attempt<7?.35:.18;let ok=true;
   for(let q=0;q<16&&ok;q++){const t=q*Math.PI/8,px=x+rx*a*Math.cos(t)-rz*b*Math.sin(t),pz=z+rz*a*Math.cos(t)+rx*b*Math.sin(t);ok=wet(px,pz)&&wet(px+rx*.23,pz+rz*.23)&&wet(px-rx*.23,pz-rz*.23)}
   if(ok)path={x,z,rx,rz,a,b,phase:rng()*Math.PI*2,speed:.30+rng()*.16,count:3+Math.floor(rng()*2)}
  }if(path){cells.add(k);schools.push(path)}
 }
 if(!schools.length)return null;
 const p=[],tri=(a,b,c)=>p.push(...a,...b,...c),nose=[0,.014,.19],left=[-.047,0,.055],right=[.047,0,.055],root=[0,0,-.13],top=[0,.035,.01],bottom=[0,-.025,.01];
 for(const a of [top,bottom]){tri(nose,left,a);tri(nose,a,right);tri(left,root,a);tri(right,a,root)}
 tri(root,[-.052,.008,-.25],[0,0,-.205]);tri(root,[0,0,-.205],[.052,.008,-.25]);
 const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(p,3));geo.computeVertexNormals();
 const time={value:0},mat=new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide});
 mat.onBeforeCompile=shader=>{shader.uniforms.fishTime=time;shader.vertexShader='uniform float fishTime;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\nfloat tailWeight=smoothstep(.03,.25,-position.z);transformed.x+=sin(fishTime*8.0+instanceMatrix[3].x*1.7+instanceMatrix[3].z*.9)*tailWeight*.048;')};mat.customProgramCacheKey=()=> 'historical-fish-tail-v1';
 const mesh=new THREE.InstancedMesh(geo,mat,schools.length*4),o=new THREE.Object3D(),color=new THREE.Color();mesh.count=0;mesh.frustumCulled=false;mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
 return {mesh,update(t,camera){if(!camera)return false;const old=mesh.count;let k=0;time.value=t;for(const s of schools){if((camera.position.x-s.x)**2+(camera.position.z-s.z)**2>55**2)continue;
  for(let i=0;i<s.count;i++){const a=s.phase+t*s.speed-i*.29,cs=Math.cos(a),sn=Math.sin(a),x=s.x+s.rx*s.a*cs-s.rz*s.b*sn,z=s.z+s.rz*s.a*cs+s.rx*s.b*sn,y=waterSurfaceAt(data,x,z);if(!Number.isFinite(y)||y-terrainHeight(data,x,z)+data.minElevation<.22||Math.abs(camera.position.y-y)>32)continue;
   const dx=-s.rx*s.a*sn-s.rz*s.b*cs,dz=-s.rz*s.a*sn+s.rx*s.b*cs;o.position.set(x,y-.10-i*.025,z);o.rotation.set(0,Math.atan2(dx,dz),0);o.scale.setScalar(.78+i*.11);o.updateMatrix();mesh.setMatrixAt(k,o.matrix);mesh.setColorAt(k,color.setHex([0x525b47,0x69705a,0x5c6351,0x777866][i]));k++}
 }mesh.count=k;if(k){mesh.instanceMatrix.needsUpdate=true;mesh.instanceColor.needsUpdate=true}return k>0||old!==k}};
}


// Historical symbols are evidence of function/position, not exact architecture.
const extraSymbolNames={waterwheel:'Mühlrad',sawmill:'Sägemühle',hammer_mill:'Hammerschmiede',windmill:'Windmühle',ornamental_fountain:'Prachtbrunnen',arcade:'Bögen',gold:'Gold',silver:'Silber',copper:'Kupfer',alum:'Alaun',mercury:'Quecksilber',iron:'Eisen',lead:'Blei',salt:'Salz',sulfur:'Schwefel',wayside_cross:'Wegkreuz',field_chapel:'Feldkapelle',wayside_shrine:'Martersäule',glassworks:'Glashütte',smelter:'Schmelzhütte',shaft:'Schacht',adit:'Stollen',lime_kiln:'Kalkofen',charcoal_site:'Kohlstatt',signpost:'Wegweiser',milestone:'Stundensäule',toll_sign:'Zolltafel',sluice:'Schleuse',ship_mill:'Schiffmühle'};
function extraStreetDistance(trace,x,z){
 let distance=Infinity;
 for(let i=1;i<trace.length;i++){const a=trace[i-1],b=trace[i],dx=b[0]-a[0],dz=b[1]-a[1],t=THREE.MathUtils.clamp(((x-a[0])*dx+(z-a[1])*dz)/(dx*dx+dz*dz||1),0,1);distance=Math.min(distance,Math.hypot(x-a[0]-t*dx,z-a[1]-t*dz))}
 return distance;
}
function extraParcelNames(details,i,point){
 return (details?.additional_map?.items||[]).filter(v=>v.text&&v.confidence!=='low'&&v.target_parcel_indices?.includes(i)&&(['field_name'].includes(v.kind)||(v.kind==='water_name'&&(!point||extraStreetDistance(v.target_points||[],point.x,point.z)<=15||(v.target_points||[]).some(p=>Math.hypot(p[0]-point.x,p[1]-point.z)<=15)))));
}
function extraStreetAt(details,x,z){
 const candidates=(details?.additional_map?.items||[]).filter(i=>i.kind==='street'&&i.text&&i.road_trace?.length>1&&i.confidence!=='low').map(i=>({i,d:extraStreetDistance(i.road_trace,x,z)})).filter(r=>r.d<=5.5).sort((a,b)=>a.d-b.d);
 if(!candidates.length)return null;
 if(candidates.some(r=>r.i.text!==candidates[0].i.text&&r.d-candidates[0].d<2))return null;
 return candidates[0].i;
}
function historicalExtraProps(data,details,ground,group,wheels){
 const items=details.additional_map?.items||[],occupied=buildFootprintIndex(data),made=[];
 const timber=new THREE.MeshStandardMaterial({color:0x58432f,roughness:.94}),stone=new THREE.MeshStandardMaterial({color:0x998e78,roughness:.96}),dark=new THREE.MeshStandardMaterial({color:0x302b26,roughness:1}),iron=new THREE.MeshStandardMaterial({color:0x4c4942,roughness:.73,metalness:.45}),water=new THREE.MeshStandardMaterial({color:0x678e95,roughness:.35,metalness:.12}),plaster=new THREE.MeshStandardMaterial({color:0xc2b59b,roughness:1}),cloth=new THREE.MeshStandardMaterial({color:0xc9bb9b,roughness:.94,side:THREE.DoubleSide}),roof=new THREE.MeshStandardMaterial({color:0x795044,roughness:1});
 const cube=new THREE.BoxGeometry(1,1,1);
 function block(g,m,x,y,z,w,h,d,angle=0){const o=new THREE.Mesh(cube,m);o.position.set(x,y,z);o.scale.set(w,h,d);o.rotation.y=angle;g.add(o);return o}
 function cyl(g,m,x,y,z,r,h,top=r,segments=16){const o=new THREE.Mesh(new THREE.CylinderGeometry(top,r,h,segments),m);o.position.set(x,y,z);g.add(o);return o}
 function ring(g,m,x,y,z,r,t){const o=new THREE.Mesh(new THREE.TorusGeometry(r,t,6,24),m);o.rotation.x=-Math.PI/2;o.position.set(x,y,z);g.add(o);return o}
 function nearWall(b,p){const r=b?.outline;if(!r||r.length<3)return null;let best=null;
  for(let i=0;i<r.length;i++){const a=r[i],c=r[(i+1)%r.length],dx=c[0]-a[0],dz=c[1]-a[1],l=Math.hypot(dx,dz);if(l<.4)continue;const t=THREE.MathUtils.clamp(((p[0]-a[0])*dx+(p[1]-a[1])*dz)/(l*l),.12,.88),x=a[0]+t*dx,z=a[1]+t*dz,d=Math.hypot(p[0]-x,p[1]-z);let nx=-dz/l,nz=dx/l;if(occupied(x+nx*.8,z+nz*.8)){nx=-nx;nz=-nz}if(!best||d<best.d)best={x,z,nx,nz,l,d}}
  return best;
 }
 function modelPosition(item,margin=1){const p=item.point,b=data.historical?.[item.building_index],wall=nearWall(b,p);if(wall&&wall.d<12){const x=wall.x+wall.nx*margin,z=wall.z+wall.nz*margin;if(!occupied(x,z))return {x,z,rot:Math.atan2(wall.nx,wall.nz),wall,b}}
  if(!occupied(p[0],p[1]))return {x:p[0],z:p[1],rot:0,wall,b};return null}
 const freeKinds=new Set(['ornamental_fountain','wayside_cross','field_chapel','wayside_shrine','signpost','milestone','toll_sign','lime_kiln','charcoal_site','shaft','adit','windmill','sluice']);
 for(const item of items){
  if(item.confidence==='low'||!Array.isArray(item.point)||!extraSymbolNames[item.kind]||Math.max(...item.point.map(Math.abs))>data.size/2)continue;
  const k=item.kind,b=data.historical?.[item.building_index],linked=item.association==='visual-target'&&!!b;
  if(!freeKinds.has(k)&&!(['sawmill','hammer_mill','arcade','glassworks','smelter','ship_mill'].includes(k)&&linked))continue;
  if(made.some(o=>o.kind===k&&Math.hypot(o.x-item.point[0],o.z-item.point[1])<2))continue;
  const pos=modelPosition(item,k==='sawmill'?2.4:k==='arcade'?.15:k==='windmill'?1.5:1.6);if(!pos)continue;
  const {x,z,rot,wall}=pos,g=new THREE.Group();g.position.set(x,ground(x,z),z);g.rotation.y=rot;let built=true;
  if(k==='ornamental_fountain'){
   cyl(g,stone,0,.12,0,1.55,.24);cyl(g,water,0,.26,0,1.31,.04);ring(g,stone,0,.4,0,1.42,.15);cyl(g,stone,0,.8,0,.25,1.25,.17);cyl(g,stone,0,1.42,0,.68,.18,.55);cyl(g,water,0,1.54,0,.52,.025);cyl(g,stone,0,1.78,0,.10,.46,.075);for(let j=0;j<8;j++){const a=j*Math.PI/4;const curve=new THREE.QuadraticBezierCurve3(new THREE.Vector3(0,1.97,0),new THREE.Vector3(Math.cos(a)*.67,2.1,Math.sin(a)*.67),new THREE.Vector3(Math.cos(a)*1.12,.4,Math.sin(a)*1.12));g.add(new THREE.Mesh(new THREE.TubeGeometry(curve,10,.018,4,false),water))}
  }else if(k==='wayside_cross'||k==='wayside_shrine'){
   block(g,stone,0,.15,0,.74,.3,.68);block(g,k==='wayside_cross'?timber:stone,0,1.25,0,.19,2.2,.19);
   if(k==='wayside_cross')block(g,timber,0,1.85,0,1.12,.16,.17);else{block(g,stone,0,2.35,0,.66,.68,.42);block(g,dark,0,2.37,.218,.36,.45,.025);const top=new THREE.Mesh(new THREE.ConeGeometry(.52,.46,4),roof);top.rotation.y=Math.PI/4;top.position.y=2.92;g.add(top)}
  }else if(k==='field_chapel'){
   if(b){built=false}else{block(g,plaster,0,1.05,0,2.1,2.1,2.5);block(g,timber,0,.78,1.26,.66,1.55,.06);const r=new THREE.Mesh(new THREE.ConeGeometry(1.63,.95,4),roof);r.rotation.y=Math.PI/4;r.position.y=2.52;g.add(r);block(g,iron,0,3.15,0,.045,.58,.045);block(g,iron,0,3.27,0,.34,.045,.045)}
  }else if(['signpost','toll_sign','milestone'].includes(k)){
   if(k==='milestone'){block(g,stone,0,.6,0,.38,1.2,.38);cyl(g,stone,0,1.24,0,.25,.16,.13,8)}else{block(g,timber,0,1.1,0,.16,2.2,.16);block(g,timber,.34,1.94,0,.95,.27,.11);if(k==='signpost')block(g,timber,-.32,1.66,0,.85,.25,.11)}
  }else if(k==='windmill'){
   let hub=3.5;
   if(!b){cyl(g,plaster,0,1.75,0,1.55,3.5,1.13,12);const top=new THREE.Mesh(new THREE.ConeGeometry(1.4,1.25,12),roof);top.position.y=4.05;g.add(top)}
   else{hub=Math.max(2.4,Math.min(5.5,(Number(b.wall)||3)+.8));block(g,timber,0,hub*.5,0,.25,hub,.25)}
   const spin=new THREE.Group();spin.position.set(0,hub,1.55);g.add(spin);cyl(spin,iron,0,0,0,.16,.45).rotation.x=Math.PI/2;
   for(let j=0;j<4;j++){const arm=new THREE.Group();arm.rotation.z=j*Math.PI/2;block(arm,timber,0,1.35,0,.13,2.7,.11);block(arm,cloth,.38,1.72,.035,.68,1.85,.035);for(let q=0;q<5;q++)block(arm,timber,.38,.9+q*.4,.067,.71,.045,.045);spin.add(arm)}wheels.push(spin);
  }else if(k==='sawmill'||k==='hammer_mill'||k==='glassworks'||k==='smelter'){
   if(k==='sawmill'){for(const dx of [-.65,.65]){block(g,timber,dx,.55,0,.18,1.1,1.9);block(g,timber,dx,1.6,-.72,.14,3.2,.15)}block(g,timber,0,.96,0,1.65,.18,2);block(g,timber,0,3.1,-.72,1.5,.18,.17);const saw=new THREE.Mesh(new THREE.BoxGeometry(.045,1.35,.47),iron);saw.position.set(0,1.9,-.66);g.add(saw);cyl(g,timber,0,1.18,.15,.23,2.25).rotation.x=Math.PI/2}
   else if(k==='hammer_mill'){block(g,stone,0,.27,0,.76,.54,.85);block(g,iron,0,.65,0,.57,.23,.35);block(g,timber,0,1.25,-.65,.22,2.5,.22);block(g,timber,0,1.42,0,.15,.15,1.35);block(g,iron,0,1.29,.55,.31,.36,.38)}
   else{cyl(g,stone,0,.85,0,.88,1.7,.65);cyl(g,stone,0,2.03,0,.32,.82,.26);block(g,dark,0,.52,.82,.46,.5,.055)}
  }else if(k==='arcade'&&wall){
   const w=Math.min(9,Math.max(1.8,wall.l*.7)),count=Math.max(1,Math.round(w/2.2)),span=w/count;
   for(let j=0;j<count;j++){let cx=(j+.5)*span-w/2;block(g,stone,cx-span/2,.83,0,.23,1.66,.35);const curve=new THREE.EllipseCurve(cx,1.64,span/2-.10,.72,0,Math.PI,false,0);const points=curve.getPoints(12).map(v=>new THREE.Vector3(v.x,v.y,0));g.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points),16,.14,5,false),stone))}block(g,stone,w/2,.83,0,.23,1.66,.35);
  }else if(k==='lime_kiln'||k==='charcoal_site'){
   if(k==='lime_kiln'){cyl(g,stone,0,.95,0,1.3,1.9,1,12);cyl(g,dark,0,1.91,0,.65,.045);block(g,dark,0,.45,1.2,.55,.65,.055)}else{const o=new THREE.Mesh(new THREE.SphereGeometry(1.25,14,8,0,Math.PI*2,0,Math.PI/2),dark);o.scale.y=.7;g.add(o);block(g,timber,0,.78,0,.12,.55,.12)}
  }else if(k==='shaft'||k==='adit'){block(g,dark,0,.08,0,.85,.10,.85);for(const dx of [-.54,.54])block(g,timber,dx,k==='adit'?.75:.34,0,.13,k==='adit'?1.5:.65,.14);block(g,timber,0,k==='adit'?1.5:.68,0,1.25,.15,.15)}
  else if(k==='sluice'){block(g,timber,0,.65,0,2,.95,.16);for(const dx of [-1,1])block(g,timber,dx,1.05,0,.2,2.1,.2);block(g,timber,0,1.9,0,2.2,.16,.19)}
  else if(k==='ship_mill'){block(g,timber,0,.28,0,1.5,.45,3.5);block(g,timber,0,1.0,0,1.15,1.1,1.5)}
  else built=false;
  if(built){group.add(g);made.push({kind:k,x:item.point[0],z:item.point[1]})}
 }
}
function addHistoricalTextLabels(data,details,ground,group,labels){
 for(const p of details.additional_map?.items||[]){
  if(!p.text||p.confidence==='low'||!['street','field_name','water_name','settlement','district'].includes(p.kind)||!p.point)continue;
  if(details.additional_map?.source_version>=2&&['street','field_name','water_name'].includes(p.kind)&&!p.target_point)continue;
  const [x,z]=p.road_anchor||p.target_point||p.point,canvas=document.createElement('canvas');canvas.width=768;canvas.height=96;const ctx=canvas.getContext('2d');ctx.font='500 42px Georgia';ctx.textAlign='center';ctx.textBaseline='middle';ctx.strokeStyle='#302b26';ctx.lineWidth=5;ctx.strokeText(p.text,384,48,730);ctx.fillStyle='#fff7e6';ctx.fillText(p.text,384,48,730);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:true,depthWrite:false}));sprite.position.set(x,ground(x,z)+(p.kind==='street'?3.2:5),z);const w=Math.min(48,Math.max(12,p.text.length*1.35));sprite.scale.set(w,w/8,1);sprite.userData.extraMapLabel=true;sprite.renderOrder=12;group.add(sprite);labels.push(sprite);
 }
}

export function historicalLife(data,details={},treeMode=false){
 const explicitCastle=(data.historical||[]).some(b=>['castle_ruin','castle_tower'].includes(b.special_kind));
 const group=new THREE.Group(),smokePoints=[],wheels=[],labels=[],chimneys=[];
 const reduced=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
 const n=data.elevation.length,s=data.size;
 function ground(x,z){return terrainHeight(data,x,z)-data.minElevation}
 const brick=new THREE.MeshStandardMaterial({color:0x9a8172,roughness:1}),cap=new THREE.MeshStandardMaterial({color:0x736158,roughness:1}),wood=new THREE.MeshStandardMaterial({color:0x65503a,roughness:.95});
 const cube=new THREE.BoxGeometry(1,1,1),dummy=new THREE.Object3D();
 for(const [i,b] of data.historical.entries()){
  const d=details.buildings?.[i]||{},obj=d.historical_object,faces=(b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind)),pts=faces.flatMap(f=>f.rings?.[0]||[]);
  if(!pts.length)continue;
  const box=new THREE.Box3().setFromPoints(pts.map(p=>new THREE.Vector3(...p))),center=box.getCenter(new THREE.Vector3()),area=d.area_m2||((box.max.x-box.min.x)*(box.max.z-box.min.z));
  const nonResidential=b.building_use==='economy'||!!b.special_kind||!!d.special_kind||b.type==='ruin'||['church','castle'].includes(obj?.kind)||['church','castle'].includes(d.modern_kind)||(data.castle&&!explicitCastle&&Math.hypot(center.x-data.castle[0],center.z-data.castle[1])<65);
  if(!nonResidential&&area>=9){
   const triangles=[];
   for(const f of faces){const g=faceGeometry(f,data.minElevation,s);if(!g)continue;const a=g.attributes.position;for(let j=0;j<a.count;j+=3){const p=new THREE.Vector3().fromBufferAttribute(a,j),q=new THREE.Vector3().fromBufferAttribute(a,j+1),r=new THREE.Vector3().fromBufferAttribute(a,j+2),area=Math.abs((q.x-p.x)*(r.z-p.z)-(q.z-p.z)*(r.x-p.x))/2;if(area>.8)triangles.push({p:p.add(q).add(r).multiplyScalar(1/3),area})}g.dispose()}
   triangles.sort((a,b)=>b.area-a.area);
   const spots=[],count=area>260?3:area>110?2:1;
   for(const t of triangles){if(spots.length>=count)break;if(spots.some(p=>p.distanceTo(t.p)<3))continue;spots.push(t.p)}
   const [ax,az]=roofRidgeAxis(faces),rot=-Math.atan2(az,ax),rng=histRandom((Math.imul(i+1,17431)^Math.round(center.x*113)^Math.round(center.z*73))>>>0);
   const smokeSeed=Math.imul(Math.round(center.x*137),73856093)^Math.imul(Math.round(center.z*113),19349663),sizeFactor=THREE.MathUtils.smoothstep(area,26,260),housePhase=candleHash(smokeSeed^0x7d1a),houseBurn=candleHash(smokeSeed^0x61b8),smokeDuty=THREE.MathUtils.lerp(.38,.76,sizeFactor)*(.75+.25*candleHash(smokeSeed^0x3972));
   const smokeStrength=THREE.MathUtils.lerp(.44,1.24,sizeFactor)*(.52+.70*candleHash(smokeSeed^0x9ca5));
   for(const p of spots){const scale=THREE.MathUtils.clamp(Math.sqrt(area/65),.75,1.85),h=(.85+rng()*.66)*scale,w=(.48+rng()*.19)*Math.pow(scale,.8),depth=w*(.62+rng()*.26),lip=.085+rng()*.075,accent=.80+rng()*.23;chimneys.push({x:p.x,y:p.y+h*.12,z:p.z,h,w,depth,rot,lip,accent});const chimneySeed=smokeSeed^Math.imul(Math.round(p.x*19+p.z*31),0x45d9f3b);if(houseBurn>THREE.MathUtils.lerp(.30,.12,sizeFactor)&&candleHash(chimneySeed^0x56de)>.12)smokePoints.push({x:p.x,y:p.y+h*.62+lip+.08,z:p.z,strength:smokeStrength*(.70+.50*candleHash(chimneySeed^0xb261)),duty:smokeDuty,housePhase})}
  }
  for(const wheelData of (d.waterwheels?.length?d.waterwheels:d.waterwheel?[d.waterwheel]:[])){const a=wheelData.wall,c=wheelData.water;if(!a||!c)continue;let dx=c[0]-a[0],dz=c[1]-a[1];if(Math.hypot(dx,dz)<.1){dx=a[0]-center.x;dz=a[1]-center.z}const len=Math.hypot(dx,dz);if(len<.1)continue;dx/=len;dz/=len;
   const wheel=new THREE.Group(),spin=new THREE.Group();wheel.add(spin);const exact=wheelData.source==='historical map symbol',wx=exact?c[0]:a[0]+dx*.8,wz=exact?c[1]:a[1]+dz*.8;wheel.position.set(wx,(waterSurfaceAt(data,wx,wz)??Math.max(ground(a[0],a[1]),ground(c[0],c[1])))+1.15,wz);wheel.rotation.y=Math.atan2(dx,dz);
   const radius=1.5;for(const z of [-.30,.30]){const rim=new THREE.Mesh(new THREE.TorusGeometry(radius,.105,5,20),wood);rim.position.z=z;spin.add(rim)}
   for(let j=0;j<10;j++){const t=j*Math.PI/5;const blade=new THREE.Mesh(cube,wood);blade.scale.set(.14,1.42,.66);blade.position.set(Math.sin(t)*.75,Math.cos(t)*.75,0);blade.rotation.z=-t;spin.add(blade);const paddle=new THREE.Mesh(cube,wood);paddle.scale.set(.42,.12,.76);paddle.position.set(Math.sin(t)*1.46,Math.cos(t)*1.46,0);paddle.rotation.z=-t;spin.add(paddle)}
   group.add(wheel);wheels.push(spin);
  }
 }
 if(chimneys.length){const body=new THREE.InstancedMesh(cube,brick,chimneys.length),top=new THREE.InstancedMesh(cube,cap,chimneys.length),mouth=new THREE.InstancedMesh(cube,new THREE.MeshStandardMaterial({color:0x39322a,roughness:1}),chimneys.length),shade=new THREE.Color();chimneys.forEach((v,i)=>{dummy.position.set(v.x,v.y,v.z);dummy.rotation.set(0,v.rot,0);dummy.scale.set(v.w,v.h,v.depth);dummy.updateMatrix();body.setMatrixAt(i,dummy.matrix);body.setColorAt(i,shade.setScalar(v.accent));dummy.position.y=v.y+v.h/2;dummy.scale.set(v.w*1.20,v.lip,v.depth*1.20);dummy.updateMatrix();top.setMatrixAt(i,dummy.matrix);dummy.position.y+=v.lip*.5+.006;dummy.scale.set(v.w*.53,.012,v.depth*.52);dummy.updateMatrix();mouth.setMatrixAt(i,dummy.matrix)});dummy.rotation.set(0,0,0);body.castShadow=top.castShadow=true;group.add(body,top,mouth)}
 const smoke=!reduced?makeSmoke(smokePoints):null;if(smoke)group.add(smoke);
 const birds=!reduced?makeBirds(data):null;if(birds)group.add(birds.group);
 const fish=!reduced?makeRiverFish(data):null;if(fish)group.add(fish.mesh);
 group.add(farmProps(data,details,ground));
 const crops=makeCrops(data,details);if(crops)group.add(crops.group);
 const animals=makeVillageAnimals(data,details,ground,treeMode);group.add(animals.group);
 const flowers=[],rng=histRandom(7621),occupied=buildFootprintIndex(data);
 for(const p of details.parcels||[]){if(p.land_use!=='garden'||!p.ring?.length)continue;const [a,b,c,d]=regionBounds(p);for(let i=0;i<60&&flowers.length<1800;i++){const x=a+rng()*(c-a),z=b+rng()*(d-b);if(!inRing(p.ring,x,z)||(p.holes||[]).some(h=>inRing(h,x,z))||occupied(x,z))continue;if(![[-1,0],[1,0],[0,-1],[0,1],[-2,0],[2,0],[0,-2],[0,2]].some(([dx,dz])=>occupied(x+dx,z+dz)))continue;flowers.push([x,ground(x,z),z,.25+rng()*.25]);}}
 if(flowers.length){const stems=new THREE.InstancedMesh(new THREE.CylinderGeometry(.012,.017,1,5),material(0x546744),flowers.length),blooms=new THREE.InstancedMesh(new THREE.SphereGeometry(1,7,5),material(0xb73531),flowers.length),o=new THREE.Object3D();flowers.forEach(([x,y,z,h],i)=>{o.position.set(x,y+h/2,z);o.scale.set(1,h,1);o.updateMatrix();stems.setMatrixAt(i,o.matrix);o.position.y=y+h;o.scale.set(.075,.045,.075);o.updateMatrix();blooms.setMatrixAt(i,o.matrix)});group.add(stems,blooms)}


 historicalExtraProps(data,details,ground,group,wheels);
 addHistoricalTextLabels(data,details,ground,group,labels);
 for(const p of details.historical_places||[]){
  if(!p.name||!p.point)continue;const [x,z]=p.point;if(Math.hypot(x,z)<s*.07)continue;
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=96;const ctx=canvas.getContext('2d');ctx.font='bold 42px Georgia';ctx.textAlign='center';ctx.textBaseline='middle';ctx.strokeStyle='#26352be0';ctx.lineWidth=7;ctx.strokeText(p.name,256,48,490);ctx.fillStyle='#fff9e8';ctx.fillText(p.name,256,48,490);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false,depthWrite:false}));sprite.position.set(x,ground(x,z)+22,z);sprite.scale.set(112,21,1);sprite.renderOrder=12;group.add(sprite);labels.push(sprite)
 }
 let last=-Infinity;
 group.traverse(o=>{if(o.isMesh&&o.userData.cropLod===undefined&&!(Array.isArray(o.material)?o.material.some(m=>m.transparent):o.material?.transparent)){o.castShadow=true;o.receiveShadow=true;}});
 if(fish){fish.mesh.castShadow=false;fish.mesh.receiveShadow=false}animals.group.traverse(o=>{if(o.isMesh)o.castShadow=false});birds?.group.traverse(o=>{if(o.isMesh)o.castShadow=false});for(const w of wheels)w.traverse(o=>{if(o.isMesh)o.castShadow=false});
 let shadowChanged=false,lastShadow=-Infinity;
 return {group,get shadowChanged(){return shadowChanged},setCropLight(value,color){crops?.setLight(value,color)},setPeople:people=>animals.setPeople(people),update(now,distance=500,target=null,camera=null){shadowChanged=false;if(now-last<50)return false;last=now;const t=now/1000;for(const w of wheels)w.rotation.z=reduced?0:-t*.75;
  if(smoke){smoke.visible=distance<2200;if(smoke.visible){smoke.material.uniforms.time.value=t;smoke.material.uniforms.pixelHeight.value=Math.min(1800,window.innerHeight*(window.devicePixelRatio||1))}}
  if(birds)birds.update(t,distance);
  const fishChanged=fish?.update(t,camera);
  const animalsChanged=!reduced&&animals.update(t,distance,camera);
  const cropsChanged=crops?.update(distance,reduced?0:t,camera);


  for(const l of labels){l.material.opacity=l.userData.extraMapLabel?1-THREE.MathUtils.smoothstep(distance,Math.max(100,s*.34),Math.max(200,s*.7)):THREE.MathUtils.smoothstep(distance,s*.23,s*.62);l.visible=l.material.opacity>.02}
  return !!(fishChanged||cropsChanged||animalsChanged||wheels.length||smoke?.visible||birds?.group.visible||labels.length);
 },dispose(){crops?.dispose();group.traverse(o=>{o.geometry?.dispose();o.material?.map?.dispose();o.material?.dispose()});group.removeFromParent()}};
}

/** A small dry-bank shoulder on the existing official DGM; no holes or water excavation. */
/** Fit estimated houses to slopes without altering their plan or LoD2 geometry. */
function fitSlopeBuilding(data,b){
 if(b.type!=='estimated'||b.special_kind||b.preserve_historical_dimensions||!b.faces?.length)return b;
 const pts=b.faces.flatMap(f=>f.rings?.[0]||[]);if(pts.length<3)return b;
 const outline=b.outline?.length>=3?b.outline:null;if(!outline)return b;
 const [x0,z0,x1,z1]=regionBounds({ring:outline});if(x1-x0<.5||z1-z0<.5)return b;
 const base=Number.isFinite(b.ground)?b.ground:Math.min(...pts.map(v=>v[1])),wall=Number.isFinite(b.wall)?b.wall:Math.max(...pts.map(v=>v[1]))-base;
 if(wall<2)return b;
 const samples=[];for(let i=0;i<12;i++)for(let j=0;j<12;j++){const x=x0+(x1-x0)*(i+.5)/12,z=z0+(z1-z0)*(j+.5)/12;if(inRing(outline,x,z))samples.push(terrainHeight(data,x,z))}
 if(samples.length<4)return b;samples.sort((a,b)=>a-b);
 const lo=samples[0],hi=samples.at(-1),median=samples[Math.floor(samples.length/2)];
 const buried=y=>samples.reduce((a,h)=>a+THREE.MathUtils.clamp((h-y)/wall,0,1),0)/samples.length;
 if(hi-lo<1.6&&buried(base)<=.5&&base-lo<2)return b;
 let y=Math.min(base,median-Math.min(wall*.30,(hi-lo)*.28));
 // Find the lowest acceptable floor (at most half of estimated wall volume underground).
 if(buried(y)>.5){let a=y,c=Math.max(hi,y);for(let i=0;i<20;i++){const m=(a+c)/2;if(buried(m)>.5)a=m;else c=m}y=c}
 const dy=y-base;if(Math.abs(dy)<.12)return b;
 return {...b,ground:y,faces:b.faces.map(f=>({...f,rings:f.rings.map(r=>r.map(v=>[v[0],v[1]+dy,v[2]]))}))};
}
// Estimated dimensions are a reconstruction heuristic, not evidence of historic storeys.
function estimatedHouseDimensions(b,d,land){
 if(b.type!=='estimated'||!b.faces?.length)return b;
 if(d?.historical_object||d?.special_kind||b.faces.some(f=>f.kind==='roof'))return {...b,preserve_historical_dimensions:true};
 if(b.special_kind||b.building_use==='economy'||d?.building_use==='economy')return b;
 const roof=b.faces.filter(f=>f.kind==='estimated-roof').flatMap(f=>f.rings?.[0]||[]),walls=b.faces.filter(f=>f.kind==='wall').flatMap(f=>f.rings?.[0]||[]);
 if(!roof.length||!walls.length)return b;
 const r=b.outline||[],area=Number(d?.area_m2)||Math.abs(r.reduce((a,p,i)=>{const q=r[(i+1)%r.length];return a+p[0]*q[1]-p[1]*q[0]},0))*.5;
 const base=Number.isFinite(b.ground)?b.ground:Math.min(...walls.map(p=>p[1])),eave=Math.min(...roof.map(p=>p[1])),old=eave-base;
 if(old<1.6||old>15)return b;
 let seed=2166136261;for(const c of String(b.id)+'@'+walls[0][0].toFixed(2)+','+walls[0][2].toFixed(2))seed=Math.imul(seed^c.charCodeAt(0),16777619);
 const rng=histRandom(seed),clamp=THREE.MathUtils.clamp;
 // Around 5–12% on modest plots, more likely with a large plan or substantial associated land.
 const chance=clamp(.035+clamp((area-45)/180,0,1)*.31+clamp(Math.log1p(land/2500)/4,0,1)*.38,.035,.68);
 const storeys=rng()<chance?2:1,wall=storeys===1?2.96+rng()*.44:5.35+rng()*.65;
 const form=rng(),roofForm=form<.47?'curved-eave':form<.79?'kinked-eave':'straight';
 return {...b,ground:base,wall,estimated_storeys:storeys,estimated_roof_form:roofForm,faces:b.faces.map(f=>({...f,rings:f.rings.map(r=>r.map(([x,y,z])=>[x,y<=eave?base+(y-base)*wall/old:y+wall-old,z]))}))};
}
// Split the bottom quarter into narrow planar roof bands; all connected faces use
// exactly the same deformation at shared vertices, so hips and valleys stay closed.
function shapeEstimatedEaves(b){
 const form=b.estimated_roof_form;if(!form||form==='straight'||!b.outline?.length||concaveBuildingPlan(b))return b;
 const roofs=b.faces.filter(f=>f.kind==='estimated-roof'),pts=roofs.flatMap(f=>f.rings?.[0]||[]);
 if(!pts.length)return b;
 const lo=Math.min(...pts.map(p=>p[1])),hi=Math.max(...pts.map(p=>p[1])),rise=hi-lo;if(rise<.9)return b;
 const [x0,z0,x1,z1]=regionBounds({ring:b.outline}),cx=(x0+x1)/2,cz=(z0+z1)/2,extent=Math.max(2,(x1-x0)/2,(z1-z0)/2),stretch=Math.min(.09,.65/extent);
 const knee=lo+rise*.25,levels=form==='curved-eave'?[lo,lo+(knee-lo)*.2,lo+(knee-lo)*.4,lo+(knee-lo)*.6,lo+(knee-lo)*.8,knee,hi]:[lo,knee,hi];
 function clip(r,h,above){const result=[];for(let i=0;i<r.length;i++){const a=r[i],q=r[(i+1)%r.length],inside=p=>above?p[1]>=h-1e-8:p[1]<=h+1e-8,ia=inside(a),iq=inside(q);if(ia)result.push(a);if(ia!==iq&&Math.abs(q[1]-a[1])>1e-9){const t=(h-a[1])/(q[1]-a[1]);result.push([a[0]+(q[0]-a[0])*t,h,a[2]+(q[2]-a[2])*t])}}return result.filter((p,i)=>!i||Math.hypot(...p.map((v,j)=>v-result[i-1][j]))>1e-7)}
 function bend([x,y,z]){const t=THREE.MathUtils.clamp((knee-y)/(knee-lo),0,1),k=stretch*(form==='curved-eave'?t*t:t);return [x+(x-cx)*k,y,z+(z-cz)*k]}
 const faces=b.faces.flatMap(f=>{
  if(f.kind!=='estimated-roof'||f.rings.length!==1)return [f];
  const r=f.rings[0],min=Math.min(...r.map(p=>p[1])),max=Math.max(...r.map(p=>p[1]));
  if(max-min<.02)return [f];
  // Clipping a concave polygon can produce disconnected components. Triangulate
  // it first so each clipped piece remains convex and cannot lose a roof section.
  let sign=0,concave=false;
  for(let i=0;i<r.length;i++){const a=r[i],q=r[(i+1)%r.length],c=r[(i+2)%r.length],cross=(q[0]-a[0])*(c[2]-q[2])-(q[2]-a[2])*(c[0]-q[0]);if(Math.abs(cross)<1e-7)continue;const z=Math.sign(cross);if(sign&&z!==sign)concave=true;sign=z}
  const polygons=concave?THREE.ShapeUtils.triangulateShape(r.map(p=>new THREE.Vector2(p[0],p[2])),[]).map(t=>t.map(j=>r[j])):[r];
  if(!polygons.length)return [f];
  const result=[];
  for(const polygon of polygons)for(let i=1;i<levels.length;i++){
   const ys=polygon.map(p=>p[1]),pmin=Math.min(...ys),pmax=Math.max(...ys);
   if(pmax<=levels[i-1]+1e-7||pmin>=levels[i]-1e-7)continue;
   const ring=clip(clip(polygon,levels[i-1],true),levels[i],false);
   if(ring.length>2&&Math.hypot(...ring[0].map((v,j)=>v-ring.at(-1)[j]))<1e-7)ring.pop();
   if(ring.length>=3)result.push({...f,rings:[ring.map(bend)],roofUVReference:r});
  }
  return result.length?result:[f];
 });
 return {...b,faces,unflaredRoofFaces:roofs};
}
// Existing published details may contain the architectural facts but no
// geometry (the former compact-footprint filter rejected irregular houses).
// Apply height and facade evidence independently without changing the plan.
// Weighted upper horizontal facade edges identify the main eaves, not the
// lowest roof vertex (which can belong to a porch or adjoining extension).
function mainBuildingLevels(b){
 const walls=(b.faces||[]).filter(f=>f.kind==='wall'),roofs=(b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind)).flatMap(f=>f.rings?.[0]||[]);
 const all=walls.flatMap(f=>f.rings?.[0]||[]);if(!all.length||!roofs.length)return null;
 const ground=Number.isFinite(b.ground)?b.ground:Math.min(...all.map(p=>p[1]));
 if(b.type==='estimated'&&Number.isFinite(b.wall)&&b.wall>=1)return {ground,eave:ground+b.wall};
 const levels=[];
 for(const f of walls){const r=f.rings?.[0]||[];if(r.length<3)continue;
  const bottom=Math.min(...r.map(p=>p[1]));for(let i=0;i<r.length;i++){const a=r[i],q=r[(i+1)%r.length],length=Math.hypot(a[0]-q[0],a[2]-q[2]),y=(a[1]+q[1])/2;
   if(length<.8||Math.abs(a[1]-q[1])>.18||y<bottom+1.5||y<ground+1.5)continue;levels.push({y,length});
  }
 }
 let best=null;for(const c of levels){let weight=0,sum=0;for(const q of levels)if(Math.abs(q.y-c.y)<=.40){weight+=q.length;sum+=q.y*q.length}if(weight>0&&(!best||weight>best.weight+.01||(Math.abs(weight-best.weight)<=.01&&sum/weight>best.y)))best={weight,y:sum/weight};}
 return {ground,eave:best?.y??Math.min(...roofs.map(p=>p[1]))};
}
function applyMonumentArchitecture(b,d){
 const a=d?.monument?.architecture;if(!a?.period_compatible||b.type==='ruin'||/castle_ruin|castle_tower/.test(b.special_kind||''))return null;
 const complex=!!b.special_kind||a.features?.includes('Flankenturm'),model=b.type==='lod2'||(b.footprint_locked&&concaveBuildingPlan(b))||!d.monument_model?.applied_roof?null:d.monument_model;
 let out=model?.faces?.length?{...b,...model}:b;
 const runtime={storeys:model?.applied_storeys||model?.estimated_storeys||null,roof:model?.applied_roof||(model?.estimated_roof_form&&a.roof_forms?.length===1?a.roof_forms[0]:null),features:[]};
 const count=Number(a.storeys);
 if(!complex&&Number.isInteger(count)&&count>=1&&count<=6){
  const walls=(out.faces||[]).filter(f=>f.kind==='wall').flatMap(f=>f.rings?.[0]||[]),roof=(out.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind)).flatMap(f=>f.rings?.[0]||[]);
  if(walls.length&&roof.length){
   const levels=mainBuildingLevels(out);if(!levels)return null;const {ground,eave}=levels,old=eave-ground,wall=count*2.85+.22;
   if(old>=1&&old<=50&&Number.isFinite(ground)){
    const fit=faces=>faces.map(f=>({...f,rings:f.rings.map(r=>r.map(([x,y,z])=>[x,y<=eave?ground+(y-ground)*wall/old:y+wall-old,z]))}));
    out={...out,ground,wall,estimated_storeys:count,faces:fit(out.faces),...(out.unflaredRoofFaces?{unflaredRoofFaces:fit(out.unflaredRoofFaces)}:{})};runtime.storeys=count;
   }
  }
 }
 if(!complex&&out.building_use!=='economy'){
  runtime.features=(a.features||[]).filter(v=>['Lisenen','Pilastergliederung','Gesims'].includes(v));
  if(runtime.features.length)out={...out,monument_facade:{vertical:runtime.features.some(v=>v==='Lisenen'||v==='Pilastergliederung'),horizontal:runtime.features.includes('Gesims')}};
 }
 d.monument_runtime=runtime;
 if(out===b)return null;
 return {...out,preserve_historical_dimensions:true};
}
export function historicalTerrainData(data,details=null){
 // Repair implausible legacy mass classifications without regenerating the map.
 // New scenes carry independent church evidence from the reconstruction.
 const buildings=data.historical||[],isChurch=v=>['church','chapel','cemetery_chapel'].includes(v?.special_kind)||v?.kind==='church';
 const suspected=buildings.filter(isChurch).length;
 if(suspected>=4&&suspected/buildings.length>.15){
  const repaired=buildings.map((b,i)=>{
   if(!isChurch(b)||b.church_evidence)return b;
   const d=details?.buildings?.[i];
   if(d?.modern_kind==='church'||d?.historical_object?.kind==='church')return b;
   const r=b.outline||[],center=r.length?r.reduce((p,q)=>[p[0]+q[0]/r.length,p[1]+q[1]/r.length],[0,0]):null;
   if(center&&(data.cemeteries||[]).some(c=>c.ring?.length&&inRegion(c,...center)))return b;
   if(d){if(isChurch(d))delete d.special_kind;}
   const copy={...b};delete copy.special_kind;delete copy.church_modern_match;if(copy.kind==='church')delete copy.kind;return copy;
  });
  data={...data,historical:repaired};
 }
 let fitted=data;
 if(data.shore_relief?.length){const h=data.elevation.map(r=>r.slice()),n=h.length;for(const [i,d] of data.shore_relief)if(i>=0&&i<n*n)h[Math.floor(i/n)][i%n]+=d;fitted={...data,elevation:h}}
 const norm=v=>String(v??'').trim().toLowerCase().replace(/\s+/g,''),landByHouse=new Map();
 for(const p of details?.parcels||[]){if(p.label_kind==='house'||p.ownership_excluded||['building','road','water','cemetery'].includes(p.land_use))continue;const key=norm(p.evidence?p.house_number||p.number:p.number);if(key)landByHouse.set(key,(landByHouse.get(key)||0)+Math.max(0,Number(p.area_m2)||0))}
 return {...fitted,cemeteries:(fitted.cemeteries||[]).map(c=>({...c,ring:surveyBoundary(c.ring||[],c.area_m2,2.1),holes:(c.holes||[]).map(r=>surveyBoundary(r,0,1.1))})),historical:(fitted.historical||[]).map((b,i)=>{const d=details?.buildings?.[i];if(!b.special_kind&&(d?.historical_object?.kind==='church'||(d?.modern_kind==='church'&&(d?.modern_match===true||b.type==='lod2')))){b={...b,special_kind:'church',church_evidence:'spatial-source'};delete b.building_use;}const documented=applyMonumentArchitecture(b,d);if(documented)return ensureRoofCoverage(documented);return ensureRoofCoverage(shapeEstimatedEaves(fitSlopeBuilding(fitted,estimatedHouseDimensions(b,d,landByHouse.get(norm(d?.number))||0))))})};
}
export function updateTerrain(mesh,data){
 const h=data.elevation,n=h.length,p=mesh.geometry.attributes.position;
 for(let i=0;i<p.count;i++)p.setY(i,h[Math.floor(i/n)][i%n]-data.minElevation);
 p.needsUpdate=true;mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingSphere();
}
export function terrainHeight(data,x,z){
 const grid=data.renderedGround;if(!grid)return sampleElevation(data.elevation,data.size,x,z);
 const n=grid.subdivisions,u=THREE.MathUtils.clamp((x/data.size+.5)*n,0,n),v=THREE.MathUtils.clamp((z/data.size+.5)*n,0,n),i=Math.min(n-1,Math.floor(u)),j=Math.min(n-1,Math.floor(v)),a=u-i,b=v-j,k=j*(n+1)+i,h=grid.heights;
 const p=h[k],q=h[k+1],r=h[k+n+1],t=h[k+n+2];
 return data.minElevation+(a+b<=1?p+a*(q-p)+b*(r-p):t+(1-a)*(r-t)+(1-b)*(q-t));
}
// The same smooth deck profile serves the mesh, walkers and player collision.
const deckProfiles=new WeakMap();
export function bridgeDeckHeight(data,b,x,z){
 let cached=deckProfiles.get(b);
 if(!cached||cached.data!==data||cached.grid!==data.renderedGround){
  const axis=b.axis||[1,0],dot=p=>p[0]*axis[0]+p[1]*axis[1],t0=Math.min(...b.ring.map(dot)),t1=Math.max(...b.ring.map(dot)),len=t1-t0;
  const c=b.ring.reduce((v,p)=>[v[0]+p[0]/b.ring.length,v[1]+p[1]/b.ring.length],[0,0]),end=t=>[c[0]+axis[0]*(t-dot(c)),c[1]+axis[1]*(t-dot(c))];
  const y0=terrainHeight(data,...(b.landConnections?.[0]||end(t0))),y1=terrainHeight(data,...(b.landConnections?.[1]||end(t1))),fade=Math.min(3.2,len*.28);
  const height=(x,z)=>{const ground=terrainHeight(data,x,z);if(len<1)return ground;const u=THREE.MathUtils.clamp((dot([x,z])-t0)/len,0,1),join=THREE.MathUtils.smoothstep(Math.min(u,1-u)*len,0,fade),rise=Math.sin(Math.PI*u)*Math.min(b.kind==='stone'?2.8:.42,len*(b.kind==='stone'?.075:.025)),deck=Math.max(ground+.12,THREE.MathUtils.lerp(y0,y1,u)+rise+.08);return THREE.MathUtils.lerp(ground+.015,deck,join)};
  cached={data,grid:data.renderedGround,height};deckProfiles.set(b,cached);
 }
 return cached.height(x,z);
}
/** Illustrative masonry arches follow mapped bridge widths; burial details follow mapped enclosures. */
function kitchenGardenPlants(data,group){
 const regions=data.kitchenGardenRegions||[];if(!regions.length)return;
 const pos=[],colors=[],rng=histRandom(37192),color=new THREE.Color();
 // One small rosette mesh, reused by all planted beds; no per-plant animation.
 for(let i=0;i<6;i++){const a=i*Math.PI/3,dx=Math.cos(a),dz=Math.sin(a),l=.19+(i%2)*.07,w=.07,mid=[dx*l*.54,.13,dz*l*.54],left=[mid[0]-dz*w,.09,mid[2]+dx*w],right=[mid[0]+dz*w,.09,mid[2]-dx*w],tip=[dx*l,.055,dz*l],root=[0,.015,0];for(const v of [root,left,mid,root,mid,right,left,tip,mid,mid,tip,right]){pos.push(...v);colors.push(...color.setHex(v===mid?0x718848:0x495f30).toArray())}}
 const geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));geo.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));geo.computeVertexNormals();
 const mat=new THREE.MeshStandardMaterial({color:0xffffff,vertexColors:true,roughness:.95,side:THREE.DoubleSide}),chunks=new Map(),obj=new THREE.Object3D();let budget=18000;
 for(const p of regions){if(budget<=0)break;const a=gardenAngle(p),cs=Math.cos(a),sn=Math.sin(a),u=q=>q[0]*cs+q[1]*sn,v=q=>-q[0]*sn+q[1]*cs,us=p.ring.map(u),vs=p.ring.map(v),minU=Math.min(...us),maxU=Math.max(...us),minV=Math.min(...vs),maxV=Math.max(...vs);
  for(let row=Math.ceil(minV/.85);row*.85<maxV&&budget>0;row++)for(let col=Math.ceil(minU/.60);col*.60<maxU&&budget>0;col++){const uu=col*.60+(rng()-.5)*.11,vv=row*.85+(rng()-.5)*.08,x=uu*cs-vv*sn,z=uu*sn+vv*cs;if(!inRegion(p,x,z))continue;
   const mask=data.vegetationMask,i=mask?.sample(x,z)??-1;if(i<0||mask.pixels[i]<45||mask.pixels[i]>85||mask.pixels[i+2]<225)continue;
   const y=terrainHeight(data,x,z)-data.minElevation;if(!Number.isFinite(y))continue;
   obj.position.set(x,y-.025,z);obj.rotation.set(0,rng()*Math.PI*2,0);obj.scale.setScalar(.68+rng()*.49);obj.updateMatrix();const key=Math.floor(x/48)+':'+Math.floor(z/48);if(!chunks.has(key))chunks.set(key,[]);chunks.get(key).push(obj.matrix.clone());budget--;
  }
 }
 for(const list of chunks.values()){const mesh=new THREE.InstancedMesh(geo,mat,list.length);list.forEach((v,i)=>mesh.setMatrixAt(i,v));mesh.instanceMatrix.needsUpdate=true;mesh.computeBoundingSphere();mesh.receiveShadow=true;mesh.castShadow=false;group.add(mesh)}
}
export function historicalSpecials(data,groundTexture,originalTexture=groundTexture,custom={}){
 const group=new THREE.Group(),wood=new THREE.MeshStandardMaterial({color:0xffffff,roughness:.96,side:THREE.DoubleSide}),woodSide=new THREE.MeshStandardMaterial({color:0x66513b,roughness:1,side:THREE.DoubleSide}),stone=new THREE.MeshStandardMaterial({color:0x9b9180,roughness:.96,side:THREE.DoubleSide}),oldStone=new THREE.MeshStandardMaterial({color:0xffffff,map:originalTexture,roughness:.97,side:THREE.DoubleSide}),rail=new THREE.MeshStandardMaterial({color:0x66513b,roughness:.96}),grave=new THREE.MeshStandardMaterial({color:0x8e8d80,roughness:1});
 const stoneFloor=new THREE.MeshStandardMaterial({color:0x9b9180,roughness:.96,side:THREE.DoubleSide}),stoneTrim=material(0xb1a692);const customFloor=applyHistoricalMaps(stoneFloor,custom,'stone-floor',{normal:1.1,bump:.075,ao:.5,neutralColor:true});applyHistoricalMaps(stone,custom,'stone-wall',{normal:1.1,bump:.075,ao:.5,neutralColor:true});applyHistoricalMaps(stoneTrim,custom,'stone-wall',{normal:.85,bump:.055,ao:.45,neutralColor:true});stoneTrim.side=THREE.DoubleSide;
 const canvas=document.createElement('canvas');canvas.width=128;canvas.height=64;const ctx=canvas.getContext('2d');ctx.fillStyle='#9a8060';ctx.fillRect(0,0,128,64);for(let y=0;y<64;y+=4){ctx.fillStyle=y%8?'#887052':'#a28a69';ctx.globalAlpha=.35;ctx.fillRect(0,y,128,1)}ctx.globalAlpha=1;ctx.fillStyle='#62513b';ctx.fillRect(0,0,3,64);ctx.fillRect(125,0,3,64);wood.map=new THREE.CanvasTexture(canvas);wood.map.colorSpace=THREE.SRGBColorSpace;wood.map.wrapS=wood.map.wrapT=THREE.RepeatWrapping;
 const customWood=hasHistoricalMaps(custom,'wood'),woodColors=customWood?[0xc8ae8a,0xe0c7a6,0xa88d70,0xbda387]:[0xffffff,0xdfd5c7,0xb7aa96,0xf6e4cc];
 const deckMats=woodColors.map(c=>{const m=wood.clone();m.color.setHex(c);applyHistoricalMaps(m,custom,'wood',{normal:1.05,bump:.055,ao:.5});return m});
 const sideMats=woodColors.map((c,i)=>{const m=woodSide.clone();m.color.setHex(customWood?c:[0x66513b,0x806548,0x514330,0x97795a][i]);applyHistoricalMaps(m,custom,'wood',{normal:1.05,bump:.045,ao:.5});return m});
 const railMats=sideMats.map(m=>{const out=m.clone();applyHistoricalMaps(out,custom,'wood',{normal:1.05,bump:.045,ao:.5});return out});
 const elements=[],box=new THREE.BoxGeometry(1,1,1),dummy=new THREE.Object3D();let woodStyle=0;
 function bar(a,b,width,height){const diff=new THREE.Vector3().subVectors(b,a),center=a.clone().add(b).multiplyScalar(.5);elements.push({style:woodStyle,center,scale:new THREE.Vector3(width,height,diff.length()),q:new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,0,1),diff.normalize())})}

 kitchenGardenPlants(data,group);
 // A narrow open masonry shaft with dark water below ground level.
 const wellWater=new THREE.MeshStandardMaterial({color:0x344a43,roughness:.26,metalness:.05,side:THREE.DoubleSide});
 for(const w of data.wells||[]){
  if(!w.center?.every(Number.isFinite)||!Number.isFinite(w.radius))continue;
  const [x,z]=w.center,r=THREE.MathUtils.clamp(w.radius,.35,4),inner=r*.72,y=terrainHeight(data,x,z)-data.minElevation,depth=3.0,rim=.65,segments=32;
  const shaft=new THREE.Mesh(new THREE.CylinderGeometry(inner,inner,depth+rim,segments,1,true),stone);
  shaft.position.set(x,y+(rim-depth)/2,z);shaft.receiveShadow=true;group.add(shaft);
  const outer=new THREE.Mesh(new THREE.CylinderGeometry(r,r,rim+.25,segments,1,true),stone);
  outer.position.set(x,y+(rim-.25)/2,z);outer.castShadow=true;outer.receiveShadow=true;group.add(outer);
  const cap=new THREE.Mesh(new THREE.RingGeometry(inner,r,segments),stoneTrim);cap.rotation.x=-Math.PI/2;cap.position.set(x,y+rim,z);cap.receiveShadow=true;group.add(cap);
  const surface=new THREE.Mesh(new THREE.CircleGeometry(inner,segments),wellWater);surface.rotation.x=-Math.PI/2;surface.position.set(x,y-depth+.15,z);group.add(surface);
 }
 for(const b of data.bridges||[]){
  if(!b.ring||b.ring.length<3||b.kind==='unknown')continue;
  const axis=b.axis||[1,0],dot=p=>p[0]*axis[0]+p[1]*axis[1],t0=Math.min(...b.ring.map(dot)),t1=Math.max(...b.ring.map(dot)),len=t1-t0;if(len<1)continue;
  const center=b.ring.reduce((a,p)=>[a[0]+p[0]/b.ring.length,a[1]+p[1]/b.ring.length],[0,0]);woodStyle=((Math.imul(Math.round(center[0]*10),73856093)^Math.imul(Math.round(center[1]*10),19349663))>>>0)%woodColors.length;
  const end=t=>[center[0]+axis[0]*(t-dot(center)),center[1]+axis[1]*(t-dot(center))];
  const top=(x,z)=>bridgeDeckHeight(data,b,x,z);
  const rings=[b.ring,...(b.holes||[])].map(r=>r.map(([x,z])=>new THREE.Vector2(x,z))),pts=rings.flat(),tri=THREE.ShapeUtils.triangulateShape(rings[0],rings.slice(1)),positions=[],uv=[];
  function vertex(p){positions.push(p.x,top(p.x,p.y)-data.minElevation,p.y);if(b.kind==='wood')uv.push((-p.x*axis[1]+p.y*axis[0])/(customWood?.85:2.0),(dot([p.x,p.y])-t0)/(customWood?.85:.34));else if(customFloor)uv.push((-p.x*axis[1]+p.y*axis[0])/1.5,dot([p.x,p.y])/1.5);else uv.push(p.x/data.size+.5,.5-p.y/data.size)}
  // Split long triangles so a subtle raised deck follows the banks instead of being flat.
  function split(a,c,d,depth=0){const lengths=[a.distanceTo(c),c.distanceTo(d),d.distanceTo(a)],mx=Math.max(...lengths);if(mx<=1.2||depth>=10){vertex(a);vertex(c);vertex(d);return}const k=lengths.indexOf(mx);if(k===0){const m=a.clone().lerp(c,.5);split(a,m,d,depth+1);split(m,c,d,depth+1)}else if(k===1){const m=c.clone().lerp(d,.5);split(a,c,m,depth+1);split(a,m,d,depth+1)}else{const m=d.clone().lerp(a,.5);split(a,c,m,depth+1);split(m,c,d,depth+1)}}
  for(const [a,c,d] of tri)split(pts[a],pts[c],pts[d]);
  if(!positions.length)continue;
  const geom=new THREE.BufferGeometry();geom.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geom.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));geom.computeVertexNormals();const deck=new THREE.Mesh(geom,b.kind==='wood'?deckMats[woodStyle]:customFloor?stoneFloor:b.preserved&&originalTexture?oldStone:stoneFloor);deck.castShadow=deck.receiveShadow=true;group.add(deck);
  if(b.kind==='stone')addMasonryBridge(group,data,b,axis,t0,t1,top,stone,stoneTrim);
  const sidePositions=[],sideUV=[];const thickness=b.kind==='wood'?.24:.42;
  for(const ring of [b.ring,...(b.holes||[])])for(let i=0;i<ring.length;i++){
   const a=ring[i],c=ring[(i+1)%ring.length],span=Math.hypot(c[0]-a[0],c[1]-a[1]);if(span<.06)continue;const n=Math.max(1,Math.ceil(span/1.5)),at=t=>[a[0]+(c[0]-a[0])*t,a[1]+(c[1]-a[1])*t];
   for(let j=0;j<n;j++){const v=at(j/n),w=at((j+1)/n),p=[v[0],top(...v)-data.minElevation,v[1]],q=[w[0],top(...w)-data.minElevation,w[1]],r=[q[0],q[1]-thickness,q[2]],f=[p[0],p[1]-thickness,p[2]];sidePositions.push(...p,...q,...r,...p,...r,...f);const u=j*span/n/.85,vv=(j+1)*span/n/.85;sideUV.push(u,p[1]/.85,vv,q[1]/.85,vv,r[1]/.85,u,p[1]/.85,vv,r[1]/.85,u,f[1]/.85)}
   if(b.kind==='wood'&&ring===b.ring&&Math.abs(dot(c)-dot(a))/span>.68&&span>.55){
    const steps=Math.max(1,Math.ceil(span/2.1));let prev=null;
    for(let j=0;j<=steps;j++){const v=at(j/steps),y=top(...v)-data.minElevation,p=new THREE.Vector3(v[0],y+.88,v[1]);elements.push({style:woodStyle,center:new THREE.Vector3(v[0],y+.44,v[1]),scale:new THREE.Vector3(.11,.88,.11),q:new THREE.Quaternion()});if(prev)bar(prev,p,.10,.12);prev=p}
   }
  }
  if(sidePositions.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(sidePositions,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(sideUV,2));g.computeVertexNormals();const side=new THREE.Mesh(g,b.kind==='wood'?sideMats[woodStyle]:stone);side.castShadow=true;side.receiveShadow=true;group.add(side)}
 }
 for(let style=0;style<railMats.length;style++){const own=elements.filter(v=>v.style===style);if(!own.length)continue;const mesh=new THREE.InstancedMesh(box,railMats[style],own.length);own.forEach((v,i)=>{dummy.position.copy(v.center);dummy.scale.copy(v.scale);dummy.quaternion.copy(v.q);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix)});mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh)}
 addCemeteries(group,data,custom);addCornerGuards(group,data,custom);

 return group;
}
/** Only the raised shoreline cells are drawn over the native hybrid terrain. */
export function historicalBankOverlay(data,texture,baseHeight){
 if(!data.shore_relief?.length||!texture)return null;
 const n=data.elevation.length,s=data.size,relief=new Map(data.shore_relief),cells=new Set(),positions=[],uv=[],cache=new Map();
 for(const [i] of relief){const x=i%n,z=Math.floor(i/n);for(let j=z-1;j<=z;j++)for(let k=x-1;k<=x;k++)if(j>=0&&k>=0&&j<n-1&&k<n-1)cells.add(j*n+k)}
 function vertex(i){let p=cache.get(i);if(!p){const x=(i%n/(n-1)-.5)*s,z=(Math.floor(i/n)/(n-1)-.5)*s;p=[x,baseHeight(x,z)-data.minElevation+(relief.get(i)||0)+.10,z];cache.set(i,p)}positions.push(...p);uv.push(p[0]/s+.5,.5-p[2]/s)}
 for(const i of cells)for(const j of [i,i+n,i+1,i+1,i+n,i+n+1])vertex(j);
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));g.computeVertexNormals();return new THREE.Mesh(g,new THREE.MeshBasicMaterial({map:texture,side:THREE.DoubleSide}));
}


// Convert the published georeferenced vector roads to the same square scene.
// The official projection corners allow old publications to work without rebuilding.
export function historicalWalkways(data,vectors,kind='road'){
 const c=data.corners;if(!Array.isArray(c)||c.length!==4)return [];
 const [nw,ne,se,sw]=c,ax=ne[0]-nw[0],ay=ne[1]-nw[1],bx=sw[0]-nw[0],by=sw[1]-nw[1],cx=se[0]-ne[0]-sw[0]+nw[0],cy=se[1]-ne[1]-sw[1]+nw[1],det=ax*by-ay*bx;
 if(Math.abs(det)<1e-14)return [];
 function local([lon,lat]){let dx=lon-nw[0],dy=lat-nw[1],u=(dx*by-dy*bx)/det,v=(ax*dy-ay*dx)/det;
  for(let i=0;i<3;i++){const ex=ax*u+bx*v+cx*u*v-dx,ey=ay*u+by*v+cy*u*v-dy,a=ax+cx*v,b=bx+cx*u,d=ay+cy*v,e=by+cy*u,k=a*e-b*d;if(Math.abs(k)<1e-14)break;u-=(ex*e-ey*b)/k;v-=(a*ey-d*ex)/k}
  return [(u-.5)*data.size,(v-.5)*data.size]}
 const out=[];for(const f of vectors?.features||[]){if(!(kind==='forest'?/^(wald|forest|wood|waldfläche)$/i:kind==='water'?/^(wasser|water)$/i:kind==='field'?/^(acker|field|farmland|ackerfläche)$/i:kind==='grass'?/^(vegetation|wiese|meadow|grass|grünfläche|garten|garden)$/i:kind==='yard'?/^(hof|hofraum|hofplatz|hof ?\/ ?platz|hof ?\/ ?fläche|yard|courtyard|farmyard|court|platz|square)$/i:/^(weg|road|path|straße|strasse)$/i).test(String(f.properties?.class||'')))continue;
  const g=f.geometry,polys=g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:[];
  for(const p of polys)if(p[0]?.length>=4)out.push({ring:p[0].map(local),holes:p.slice(1).map(r=>r.map(local))})}
 return out;
}
/** Browser-only illustrative walkers: one per ancestor, on a connected historical road grid. */
export function historicalHouseIndex(data,details,number){
 const norm=v=>String(v??'').toLowerCase().replace(/\s+/g,'').replace(/^0+(?=\d)/,'');
 if(!norm(number))return -1;
 const hits=(details?.buildings||[]).map((b,i)=>({b,i,model:data.historical?.[i]})).filter(v=>v.model&&norm(v.b.number)===norm(number));
 if(hits.length===1)return hits[0].i;
 const residential=hits.filter(v=>(v.b.building_use||v.model.building_use)!=='economy');
 if(residential.length===1)return residential[0].i;
 return -1;
}
// Illustrative population estimate, not a census: roughly 4–6 inhabitants
// per ordinary household, of whom only a minority are outdoors at once.
export function estimatedVillageResidents(data,details={}){
 const rng=histRandom(49173),rows=[],male=['Johann','Georg','Michael','Josef','Andreas','Martin','Franz','Jakob'],female=['Maria','Anna','Katharina','Barbara','Margaretha','Elisabeth','Theresia'],last=['Bauer','Müller','Schmid','Fischer','Weber','Wagner','Huber','Meyer','Schneider','Wolf','Kraus','Lang'];
 const pick=a=>a[Math.floor(rng()*a.length)];
 for(const [i,b] of (data.historical||[]).entries()){
  const d=details.buildings?.[i]||{},kind=[b.building_use,d.building_use,b.special_kind,d.special_kind,b.type,d.modern_kind,d.historical_object?.kind,b.material,d.material].filter(Boolean).join(' ');
  if(/economy|barn|shed|stable|church|chapel|castle|ruin|tower|industrial|wood|timber|scheune|stall/i.test(kind))continue;
  const ring=b.outline?.length>=3?b.outline:(b.faces||[]).find(f=>['roof','estimated-roof'].includes(f.kind))?.rings?.[0]?.map(p=>[p[0],p[2]]);
  if(!ring||ring.length<3)continue;
  const area=Number(d.area_m2)||Math.abs(ring.reduce((sum,p,j)=>{const q=ring[(j+1)%ring.length];return sum+p[0]*q[1]-q[0]*p[1]},0))/2;
  if(area<25)continue;
  const residents=area<45?3:area<110?4+Math.floor(rng()*3):area<200?6+Math.floor(rng()*3):8+Math.floor(rng()*4);
  const surname=pick(last);
  for(let j=0;j<residents;j++){
   if(rng()>=.18)continue;
   const sex=rng()<.5?'male':'female';
   rows.push({id:'npc-'+i+'-'+j,name:pick(sex==='male'?male:female)+' '+surname,sex,events:[],houses:[],homeIndex:i,fictional:true});
  }
 }
 return rows;
}
// Optional real characters. GLBs are fetched once; only a small nearby pool uses animated rigs.
let historicalPeopleModels;
function loadHistoricalPeople(){
 if(!historicalPeopleModels)historicalPeopleModels=(async()=>{
  const base=new URL('./image_assets/historical_people/',import.meta.url),names=['male','female'];
  const files=await Promise.all(names.map(async name=>{try{const r=await fetch(new URL(name+'.glb',base));if(!r.ok)return null;const buffer=await r.arrayBuffer();return new DataView(buffer).getUint32(0,true)===0x46546c67?buffer:null}catch{return null}}));
  if(!files.some(Boolean))return {};
  const [{GLTFLoader},{clone}]=await Promise.all([import('https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/loaders/GLTFLoader.js'),import('https://cdn.jsdelivr.net/npm/three@0.160.1/examples/jsm/utils/SkeletonUtils.js')]),loader=new GLTFLoader(),models={};
  await Promise.all(files.map(async (buffer,i)=>{if(!buffer)return;try{const gltf=await loader.parseAsync(buffer,base.href),box=new THREE.Box3().setFromObject(gltf.scene),h=box.max.y-box.min.y;if(!Number.isFinite(h)||h<.01)return;models[names[i]]={gltf,clone,scale:1.66/h,center:new THREE.Vector3((box.min.x+box.max.x)*.5,box.min.y,(box.min.z+box.max.z)*.5)}}catch(e){console.warn('Historical character:',names[i],e)}}));return models;
 })().catch(e=>{console.warn('Historical characters:',e);return {}});
 return historicalPeopleModels;
}
export function ancestorWalkers(data,details,people,roads=[],waterRegions=[]){
 const group=new THREE.Group(),s=data.size,half=s/2,rng=histRandom(92437),reduced=false;if(!people.length)return {group,count:0,update:()=>false,focus:()=>null,select:()=>{},collidePlayer:()=>false,setPlayer:()=>{},pick:()=>null,dispose:()=>group.removeFromParent()};
 const resolution=Math.min(2048,Math.max(128,Math.ceil(s/.72))),canvas=document.createElement('canvas');canvas.width=canvas.height=resolution;
 const ctx=canvas.getContext('2d',{willReadFrequently:true}),pixel=resolution/s;
 function draw(p,color,stroke=false){if(!p.ring?.length)return;ctx.beginPath();for(const r of [p.ring,...(p.holes||[])]){if(r.length<3)continue;r.forEach(([x,z],i)=>{const a=(x+half)*pixel,b=(z+half)*pixel;i?ctx.lineTo(a,b):ctx.moveTo(a,b)});ctx.closePath()}ctx.fillStyle=color;ctx.fill('evenodd');if(stroke){ctx.strokeStyle=color;ctx.lineWidth=.65*pixel;ctx.stroke()}}
 const paths=roads.length?roads:data.walkways?.length?data.walkways:(details?.parcels||[]).filter(p=>p.land_use==='road');
 const bridges=(data.bridges||[]).filter(b=>b.ring?.length>=3);
 for(const p of paths)draw(p,'white');
 // Bridge polygons are walkable even when the underlying map class is water.
 for(const b of bridges)draw(b,'white');
 const occupied=buildFootprintIndex(data),centers=[];
 for(const b of data.historical||[]){const rs=b.outline?.length>=3?[b.outline]:(b.faces||[]).filter(f=>['roof','estimated-roof','masonry-top'].includes(f.kind)).map(f=>(f.rings?.[0]||[]).map(v=>[v[0],v[2]]));for(const r of rs){if(r.length<3)continue;draw({ring:r},'black',true)}if(rs[0]?.length){const [x0,z0,x1,z1]=regionBounds({ring:rs[0]});centers.push([(x0+x1)/2,(z0+z1)/2])}}
 const mask=ctx.getImageData(0,0,resolution,resolution).data;
 const walk=(x,z)=>{const u=Math.floor((x+half)*pixel),v=Math.floor((z+half)*pixel);if(u<0||v<0||u>=resolution||v>=resolution)return false;const i=(v*resolution+u)*4;return mask[i]>200&&mask[i+3]>200};
 const n=Math.max(2,Math.ceil(s/1.65)),step=s/n,nodes=new Map(),bridgeNodes=[],core=[],cells=new Map(),cell=34;
 for(const [x,z] of centers){const k=Math.floor(x/cell)+':'+Math.floor(z/cell);cells.set(k,(cells.get(k)||0)+1)}
 const density=(x,z)=>{let d=0;const a=Math.floor(x/cell),b=Math.floor(z/cell);for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)d+=(cells.get((a+i)+':'+(b+j))||0);return d};
 const bdata=bridges.map(b=>{const axis=b.axis||[1,0],dot=p=>p[0]*axis[0]+p[1]*axis[1],t0=Math.min(...b.ring.map(dot)),t1=Math.max(...b.ring.map(dot)),center=b.ring.reduce((a,p)=>[a[0]+p[0]/b.ring.length,a[1]+p[1]/b.ring.length],[0,0]),end=t=>[center[0]+axis[0]*(t-dot(center)),center[1]+axis[1]*(t-dot(center))];return {b,dot,t0,t1,len:t1-t0,y0:terrainHeight(data,...end(t0))+.20,y1:terrainHeight(data,...end(t1))+.20,box:regionBounds(b)}});
 const stones=bdata.filter(v=>v.b.kind==='stone').sort((a,b)=>b.len-a.len),mainBridge=stones[0]||null;
 function bridgeAt(x,z){return bdata.find(v=>x>=v.box[0]&&x<=v.box[2]&&z>=v.box[1]&&z<=v.box[3]&&inRegion(v.b,x,z))}
 function yAt(x,z){const v=bridgeAt(x,z);return (v&&v.b.kind!=='unknown'?bridgeDeckHeight(data,v.b,x,z):terrainHeight(data,x,z))-data.minElevation}
 for(let iz=0;iz<n;iz++)for(let ix=0;ix<n;ix++){const x=(ix+.5)*step-half,z=(iz+.5)*step-half;if(!walk(x,z)||occupied(x,z))continue;const id=iz*n+ix;nodes.set(id,{id,ix,iz,x,z,d:density(x,z),edges:[]})}
 for(const v of nodes.values()){for(let dz=-1;dz<=1;dz++)for(let dx=-1;dx<=1;dx++){if((!dx&&!dz)||v.ix+dx<0||v.ix+dx>=n||v.iz+dz<0||v.iz+dz>=n)continue;const w=nodes.get((v.iz+dz)*n+v.ix+dx);if(w&&[.25,.5,.75].every(t=>walk(v.x+(w.x-v.x)*t,v.z+(w.z-v.z)*t)))v.edges.push(w)}}
 for(const v of nodes.values())if(v.edges.length){core.push(v);if(mainBridge&&bridgeAt(v.x,v.z)===mainBridge)bridgeNodes.push(v)}
 core.sort((a,b)=>b.d-a.d);const town=core.slice(0,Math.max(1,Math.ceil(core.length*.55)));
 const empty={group,count:0,update:()=>false,pick:()=>null,focus:()=>null,select:()=>{},dispose(){}};
 if(!people.length||!core.length)return empty;
 function pickStart(pool,used){if(!pool.length)pool=town;for(let i=0;i<24;i++){const v=pool[Math.floor(rng()*pool.length)];if(!used.has(v.id)){used.add(v.id);return v}}return pool[Math.floor(rng()*pool.length)]}
 // Water routes use the historical mask, with a conservative minimum channel width.
 const fishingSpots=[],docks=new Map(),boatSlots=[],boatLimit=Math.round(people.length*.05);
 const water=waterRegions.length?waterRegions:(details?.parcels||[]).filter(p=>p.land_use==='water');
 if(water.length){
  ctx.clearRect(0,0,resolution,resolution);for(const r of water)draw(r,'white');for(const b of bridges)draw(b,'black',true);
  const wm=ctx.getImageData(0,0,resolution,resolution).data;
  const wet=(x,z)=>{const u=Math.floor((x+half)*pixel),v=Math.floor((z+half)*pixel);return u>=0&&v>=0&&u<resolution&&v<resolution&&wm[(v*resolution+u)*4]>200&&wm[(v*resolution+u)*4+3]>200};
  const dirs=Array.from({length:8},(_,i)=>[Math.cos(i*Math.PI/4),Math.sin(i*Math.PI/4)]);
  for(let k=0;k<core.length&&fishingSpots.length<Math.round(people.length*.05);k+=Math.max(1,Math.floor(core.length/1800))){const v=core[k];if(bridgeAt(v.x,v.z))continue;for(const [dx,dz] of dirs){const x=v.x+dx*2,z=v.z+dz*2,fx=x+dx*3.2,fz=z+dz*3.2;if(wet(x,z)||walk(x,z)||occupied(x,z)||!wet(fx,fz)||bridgeAt(fx,fz)||fishingSpots.some(p=>Math.hypot(p.x-x,p.z-z)<6))continue;fishingSpots.push({x,z,fx,fz,angle:Math.atan2(dx,dz)});break;}}const wide=(x,z)=>wet(x,z)&&dirs.every(([a,b])=>wet(x+a*4.5,z+b*4.5));
  const lineWet=(a,b)=>{const n=Math.max(1,Math.ceil(Math.hypot(a.x-b.x,a.z-b.z)));for(let i=0;i<=n;i++){const t=i/n;if(!wet(a.x+(b.x-a.x)*t,a.z+(b.z-a.z)*t))return false}return true};
  // Select accessible banks only; no boarding from buildings or bridge decks.
  for(let k=0;k<core.length&&docks.size<45;k+=Math.max(1,Math.floor(core.length/2200))){const v=core[k];if(bridgeAt(v.x,v.z)||!v.d||[...docks.values()].some(d=>Math.hypot(d.node.x-v.x,d.node.z-v.z)<9))continue;
   for(const [dx,dz] of dirs){let shore=null,deep=null,blocked=false;for(let j=1;j<=15;j++){const x=v.x+dx*j,z=v.z+dz*j;if(occupied(x,z)||bridgeAt(x,z)){blocked=true;break}if(wet(x,z)){if(!shore){if(j>4){blocked=true;break}shore={x,z}}if(wide(x,z)){deep={x,z};break}}else if(shore){blocked=true;break}}
    if(blocked||!shore||!deep||!lineWet(shore,deep))continue;
    const route=[shore,deep];let p=deep,angle=Math.atan2(dx,dz);for(let j=0;j<20;j++){let best=null,score=-Infinity;for(const [a,b] of dirs){const q={x:p.x+a*4,z:p.z+b*4};if(!wide(q.x,q.z)||!lineWet(p,q)||route.some(r=>Math.hypot(r.x-q.x,r.z-q.z)<2.8))continue;const dir=Math.atan2(a,b),rank=Math.cos(dir-angle)+rng()*.7;if(rank>score){best=q;score=rank}}if(!best)break;angle=Math.atan2(best.x-p.x,best.z-p.z);route.push(best);p=best}
    if(route.length<6)continue;docks.set(v.id,{node:v,route:[...route,...route.slice(0,-1).reverse(),{x:v.x,z:v.z}]});break;
   }
  }
  if(docks.size){const shape=new THREE.Shape();shape.moveTo(0,-1.65);shape.lineTo(.60,-.85);shape.lineTo(.57,.85);shape.lineTo(.29,1.42);shape.lineTo(-.29,1.42);shape.lineTo(-.57,.85);shape.lineTo(-.60,-.85);shape.closePath();
   const hullG=new THREE.ExtrudeGeometry(shape,{depth:.20,bevelEnabled:false});hullG.rotateX(-Math.PI/2);const hullMat=new THREE.MeshStandardMaterial({color:0x705038,roughness:.95}),rimMat=new THREE.MeshStandardMaterial({color:0xa08058,roughness:.95}),benchG=new THREE.BoxGeometry(1.02,.12,.27);
   for(let i=0;i<boatLimit;i++){const model=new THREE.Group(),hull=new THREE.Mesh(hullG,hullMat),bench=new THREE.Mesh(benchG,rimMat);bench.position.set(0,.27,0);model.add(hull,bench);model.visible=false;group.add(model);boatSlots.push({model,used:false})}
  }
 }
 const houseRoads=new Map();
 function nearHouse(i){
  if(houseRoads.has(i))return houseRoads.get(i);
  const b=data.historical[i],ring=b?.outline?.length>=3?b.outline:(b?.faces||[]).find(f=>f.kind==='roof'||f.kind==='estimated-roof')?.rings?.[0]?.map(v=>[v[0],v[2]]);
  if(!ring?.length)return [];
  const [x0,z0,x1,z1]=regionBounds({ring}),near=[];
  const low=v=>Math.max(0,Math.floor((v+half-25)/step)),high=v=>Math.min(n-1,Math.ceil((v+half+25)/step));
  for(let iz=low(z0);iz<=high(z1);iz++)for(let ix=low(x0);ix<=high(x1);ix++){const v=nodes.get(iz*n+ix);if(!v?.edges.length||bridgeAt(v.x,v.z))continue;
   let best=Infinity,ex=0,ez=0;
   for(let j=0;j<ring.length;j++){const a=ring[j],b=ring[(j+1)%ring.length],dx=b[0]-a[0],dz=b[1]-a[1],t=THREE.MathUtils.clamp(((v.x-a[0])*dx+(v.z-a[1])*dz)/Math.max(.0001,dx*dx+dz*dz),0,1),x=a[0]+t*dx,z=a[1]+t*dz,d=Math.hypot(v.x-x,v.z-z);if(d<best){best=d;ex=x;ez=z}}
   if(best>25||[.25,.5,.75].some(t=>occupied(v.x+(ex-v.x)*t,v.z+(ez-v.z)*t)))continue;near.push({v,best});
  }
  near.sort((a,b)=>a.best-b.best);const result=near.length?near.filter(a=>a.best<=near[0].best+4).map(a=>a.v):[];houseRoads.set(i,result);return result;
 }
 const used=new Set();let unassigned=0;const walkers=people.map((p,i)=>{let home=null;if(Number.isInteger(p.homeIndex)){const pool=nearHouse(p.homeIndex);if(pool.length)home=pickStart(pool,used)}for(const number of p.houses||[]){const hi=historicalHouseIndex(data,details,number);if(hi>=0){const pool=nearHouse(hi);if(pool.length){home=pickStart(pool,used);break}}}const start=p.fictional&&bridgeNodes.length&&rng()<.035?pickStart(bridgeNodes,used):home||pickStart(p.fictional?town.filter(v=>!bridgeAt(v.x,v.z)):unassigned++<Math.round(people.filter(p=>!p.houses?.length).length*.4)&&bridgeNodes.length?bridgeNodes:town,used);return {p,home:!!home,waitUntil:home?performance.now()+8500+rng()*3500:0,node:start,to:null,previous:null,progress:0,x:start.x,z:start.z,angle:rng()*Math.PI*2,goalAngle:rng()*Math.PI*2,steps:0,speed:1.18+rng()*.56,h:1.55+rng()*.20+(p.sex==='male'?.05:p.sex==='female'?-.025:0),phase:rng()*Math.PI*2}});
 const travelOrder=walkers.map((_,i)=>i).sort((a,b)=>((a*2654435761)>>>0)-((b*2654435761)>>>0));const horseMat=new THREE.MeshStandardMaterial({color:0x654332}),woodMat=new THREE.MeshStandardMaterial({color:0x59432e}),wheelMat=new THREE.MeshStandardMaterial({color:0x332a21});loadHistoricalMaterialMaps().then(maps=>{applyHistoricalMaps(woodMat,maps,'wood');woodMat.needsUpdate=true});const boxG=new THREE.BoxGeometry(1,1,1),wheelG=new THREE.TorusGeometry(.46,.065,6,16);function piece(g,x,y,z,sx,sy,sz,mat){const m=new THREE.Mesh(boxG,mat);m.position.set(x,y,z);m.scale.set(sx,sy,sz);g.add(m);return m}function horse(g,x,z){piece(g,x,1.05,z,.55,.65,1.45,horseMat);piece(g,x,1.47,z+.55,.32,.72,.36,horseMat);piece(g,x,1.76,z+.83,.34,.32,.55,horseMat);const legs=[];for(const dx of [-.2,.2])for(const dz of [-.48,.48])legs.push(piece(g,x+dx,.43,z+dz,.13,.86,.14,horseMat));return legs}for(let k=0;k<Math.round(walkers.length*.25);k++){const w=walkers[travelOrder[k]],g=new THREE.Group(),cart=k%2===1;w.vehicle=g;w.cart=cart;w.horseLegs=cart?[...horse(g,-.48,2.25),...horse(g,.48,2.25)]:horse(g,0,0);w.speed=cart?2.65:3.35;if(cart){piece(g,0,.78,0,1.45,.18,1.65,woodMat);piece(g,0,1.03,-.25,1.3,.22,.38,woodMat);for(const x of [-.82,.82])for(const z of [-.65,.65]){const wheel=new THREE.Mesh(wheelG,wheelMat);wheel.rotation.y=Math.PI/2;wheel.position.set(x,.48,z);g.add(wheel);}for(const x of [-.35,.35])piece(g,x,.78,1.25,.09,.09,1.9,woodMat);}group.add(g);}for(let k=Math.round(walkers.length*.25);k<Math.round(walkers.length*.25)+boatLimit&&k<walkers.length;k++)walkers[travelOrder[k]].boatEligible=true;const fishingMat=new THREE.MeshStandardMaterial({color:0x72583c}),rippleMat=new THREE.MeshBasicMaterial({color:0xc9e7e8,transparent:true,opacity:.55,depthWrite:false,side:THREE.DoubleSide});for(let k=0;k<fishingSpots.length;k++){const w=walkers[travelOrder[Math.round(walkers.length*.25)+boatLimit+k]];if(!w)break;const p=fishingSpots[k],g=new THREE.Group(),y=yAt(p.x,p.z),fy=terrainHeight(data,p.fx,p.fz)-data.minElevation+.12;w.fishing=p;w.x=p.x;w.z=p.z;w.angle=p.angle;w.to=null;w.waitUntil=Infinity;g.position.set(p.x,y,p.z);g.rotation.y=p.angle;piece(g,0,.45,0,.48,.1,.48,fishingMat);piece(g,0,.76,-.22,.48,.55,.09,fishingMat);for(const x of [-.19,.19])for(const z of [-.19,.19])piece(g,x,.22,z,.07,.44,.07,fishingMat);group.add(g);const start=new THREE.Vector3(p.x,y+.95,p.z),tip=new THREE.Vector3(p.x+Math.sin(p.angle)*2.5,y+1.6,p.z+Math.cos(p.angle)*2.5),end=new THREE.Vector3(p.fx,fy,p.fz);group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([start,tip]),new THREE.LineBasicMaterial({color:0x59432e})),new THREE.Line(new THREE.BufferGeometry().setFromPoints([tip,end]),new THREE.LineBasicMaterial({color:0xbab5a4})));p.rings=[];for(let j=0;j<3;j++){const ring=new THREE.Mesh(new THREE.RingGeometry(.85,1,24),rippleMat.clone());ring.rotation.x=-Math.PI/2;ring.position.copy(end);group.add(ring);p.rings.push(ring);}}function next(w){if(w.fishing)return;const now=performance.now();if(w.flee&&now<w.flee.until){if(!w.route?.length)w.route=escapeRoute(w);const target=w.route.shift();if(target){w.to=target;w.progress=0;w.angle=Math.atan2(target.x-w.node.x,target.z-w.node.z)}else{w.to=null;w.progress=0;w.waitUntil=now+400}return}if(w.flee){w.flee=null;w.route=[]}const dock=docks.get(w.node.id),slot=boatSlots.find(b=>!b.used);if(!reduced&&w.boatEligible&&dock&&slot&&rng()<.8&&(!w.lastBoat||w.lastBoat<previousTime-90000)){slot.used=true;w.boat={dock,slot,index:0,progress:0,from:{x:w.node.x,z:w.node.z}};return}// Plan a connected route toward a persistent destination, then simplify
  // grid stair-steps using unobstructed road-only line segments.
  const clearLine=(a,b)=>{const count=Math.ceil(Math.hypot(a.x-b.x,a.z-b.z)/.45);for(let i=1;i<=count;i++){const t=i/count,x=a.x+(b.x-a.x)*t,z=a.z+(b.z-a.z)*t;if(!walk(x,z)||occupied(x,z))return false}return true};
  if(!w.route?.length){
   const start=w.node,queue=[start],parent=new Map([[start.id,null]]),depth=new Map([[start.id,0]]),candidates=[];
   for(let i=0;i<queue.length&&i<1800;i++){const v=queue[i],d=depth.get(v.id);if(d>=12)candidates.push(v);if(d>=45)continue;for(const q of v.edges){if(parent.has(q.id))continue;parent.set(q.id,v);depth.set(q.id,d+1);queue.push(q)}}
   const pool=candidates.length?candidates:queue.slice(1);
   if(pool.length){
    let target=null,score=-Infinity;
    for(let i=0;i<Math.min(24,pool.length);i++){const q=pool[Math.floor(rng()*pool.length)],angle=Math.atan2(q.x-start.x,q.z-start.z),rank=Math.hypot(q.x-start.x,q.z-start.z)+12*Math.cos(angle-w.angle)+rng()*8;if(rank>score){target=q;score=rank}}
    const raw=[];for(let q=target;q&&q!==start;q=parent.get(q.id))raw.push(q);raw.reverse();
    const route=[];let from=start;
    for(let i=0;i<raw.length;){let j=Math.min(raw.length-1,i+12);while(j>i&&!clearLine(from,raw[j]))j--;route.push(raw[j]);from=raw[j];i=j+1}
    w.route=route;
   }
  }
  const best=w.route?.shift()||w.node.edges.find(v=>v!==w.previous)||w.node.edges[0]||null;
  w.to=best;w.progress=0;if(best)w.angle=Math.atan2(best.x-w.node.x,best.z-w.node.z)
 }
 const count=walkers.length,m=new THREE.MeshStandardMaterial({roughness:1}),skin=new THREE.MeshStandardMaterial({roughness:.95}),cloth=new THREE.MeshStandardMaterial({roughness:1});
 const torso=new THREE.LatheGeometry([new THREE.Vector2(0,-.32),new THREE.Vector2(.20,-.32),new THREE.Vector2(.185,-.17),new THREE.Vector2(.15,.06),new THREE.Vector2(.195,.22),new THREE.Vector2(.14,.29),new THREE.Vector2(.075,.32),new THREE.Vector2(0,.32)],10);torso.scale(1,1,.69);
 const faceGeo=new THREE.SphereGeometry(.151,12,8);faceGeo.scale(.88,1.10,.88);
 const hatGeo=new THREE.LatheGeometry([new THREE.Vector2(0,-.01),new THREE.Vector2(.18,-.01),new THREE.Vector2(.18,.018),new THREE.Vector2(.117,.022),new THREE.Vector2(.108,.105),new THREE.Vector2(0,.12)],12);
 const body=new THREE.InstancedMesh(torso,m,count),heads=new THREE.InstancedMesh(faceGeo,skin,count),legs=new THREE.InstancedMesh(new THREE.CylinderGeometry(.062,.078,.60,8),cloth,count*4),arms=new THREE.InstancedMesh(new THREE.CylinderGeometry(.055,.067,.49,8),m,count*4),hats=new THREE.InstancedMesh(hatGeo,cloth,count),feet=new THREE.InstancedMesh(new THREE.SphereGeometry(.1,8,5).scale(.68,.46,1.44),cloth,count*2),hands=new THREE.InstancedMesh(new THREE.SphereGeometry(.055,8,5).scale(.8,1.15,.85),skin,count*2);
 const instances=[body,heads,legs,arms,hats,feet,hands];const contact=new THREE.InstancedMesh(new THREE.CircleGeometry(.34,12).rotateX(-Math.PI/2),new THREE.MeshBasicMaterial({color:0x302a22,transparent:true,opacity:.19,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1}),count);contact.count=0;contact.frustumCulled=false;group.add(contact);
 for(const a of instances){a.count=0;a.instanceMatrix.setUsage(THREE.DynamicDrawUsage);a.frustumCulled=false;group.add(a)}
 let previousTime=0;
 const palette=[0x675448,0x737968,0x726556,0x4f616a,0x947b68,0x8c8a75,0x76616c,0x535953],skinTones=[0xc9a389,0xb98d72,0xd4b39a,0x987861],dummy=new THREE.Object3D(),color=new THREE.Color();
 for(let i=0;i<count;i++){const c=color.setHex(palette[Math.floor(rng()*palette.length)]);body.setColorAt(i,c);for(let j=0;j<4;j++)arms.setColorAt(i*4+j,c);const sk=color.setHex(skinTones[Math.floor(rng()*skinTones.length)]);heads.setColorAt(i,sk);hands.setColorAt(i*2,sk);hands.setColorAt(i*2+1,sk);color.setHex(0x514b44);for(let j=0;j<4;j++)legs.setColorAt(i*4+j,color);hats.setColorAt(i,color.setHex([0x4a3c30,0x776047,0x584e45,0x87785e][i%4]));feet.setColorAt(i*2,color.setHex(0x352e27));feet.setColorAt(i*2+1,color);if(!walkers[i].home)next(walkers[i])}
 let loadedModels={},disposed=false;const slots=[],assignments=new Map();loadHistoricalPeople().then(models=>{if(!disposed)loadedModels=models});
 function slotFor(kind){let slot=slots.find(v=>v.kind===kind&&!v.used);if(slot)return slot;if(slots.length>=6){const i=slots.findIndex(s=>!s.used&&s.kind!==kind);if(i<0)return null;const old=slots.splice(i,1)[0];old.mixer.stopAllAction();old.holder.removeFromParent()}const model=loadedModels[kind];if(!model)return null;const holder=new THREE.Group(),character=model.clone(model.gltf.scene),inner=new THREE.Group();inner.scale.setScalar(model.scale);character.position.sub(model.center);inner.add(character);holder.add(inner);holder.visible=false;group.add(holder);
  character.traverse(v=>{if(v.isMesh){v.castShadow=false;v.receiveShadow=true;v.frustumCulled=false}});const mixer=new THREE.AnimationMixer(character),clips=model.gltf.animations;
  const walk=clips.find(c=>/walk/i.test(c.name)),idle=clips.find(c=>/idle|stand/i.test(c.name)),actions={walk:walk?mixer.clipAction(walk):null,idle:idle?mixer.clipAction(idle):null};
  slot={kind,holder,character,mixer,actions,used:false,mode:null,index:-1};slots.push(slot);return slot;
 }
 function assignNearby(camera,frustum){assignments.clear();for(const slot of slots){slot.used=false;slot.holder.visible=false}if(!camera||!Object.keys(loadedModels).length)return;
  const p=new THREE.Vector3(),near=[];for(let i=0;i<count;i++){const w=walkers[i];if(w.vehicle||w.fishing||w.boat||w.ragdoll)continue;const kind=w.p.sex==='female'?'female':'male';if(!loadedModels[kind])continue;p.set(w.x,yAt(w.x,w.z)+.75,w.z);const d=p.distanceTo(camera.position);if(d<43&&(!frustum||frustum.containsPoint(p)))near.push({i,d,kind})}
  near.sort((a,b)=>a.d-b.d);for(const {i,kind} of near.slice(0,6)){const slot=slots.find(s=>!s.used&&s.index===i&&s.kind===kind)||slotFor(kind);if(!slot)continue;slot.used=true;slot.index=i;slot.holder.visible=true;assignments.set(i,slot)}
 }
 const marker=new THREE.Mesh(new THREE.RingGeometry(.62,.85,24),new THREE.MeshBasicMaterial({color:0xffcc58,side:THREE.DoubleSide,depthWrite:false}));marker.rotation.x=-Math.PI/2;marker.visible=false;group.add(marker);
 let selected=-1,last=-Infinity;const renderedWalkers=[],originalColors=instances.map(m=>m.instanceColor.array.slice()),probeSphere=new THREE.Sphere(new THREE.Vector3(),3.6),viewFrustum=new THREE.Frustum(),viewProjection=new THREE.Matrix4();for(const m of instances){m.boundingSphere=new THREE.Sphere(new THREE.Vector3(),s*2);m.count=0;}
 function set(mesh,i,x,y,z,angle,scale=1,swing=0){dummy.position.set(x,y,z);dummy.rotation.set(swing,angle,0,'YXZ');dummy.scale.setScalar(scale);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix)}
 // Joint-based procedural walking and local position-based ragdoll physics.
 const upAxis=new THREE.Vector3(0,1,0),jointDelta=new THREE.Vector3(),yawQuat=new THREE.Quaternion(),poseScratch=Array.from({length:15},()=>new THREE.Vector3()),headAxis=new THREE.Vector3();
 const jointLinks=[[0,1],[1,2],[0,3],[0,6],[3,6],[3,4],[4,5],[6,7],[7,8],[1,9],[1,12],[9,12],[9,10],[10,11],[12,13],[13,14],[0,9],[0,12],[1,3],[1,6]];
 const jointRadius=[.13,.14,.12,.08,.07,.07,.08,.07,.07,.075,.06,.055,.075,.06,.055];
 function poseFor(w,y,now,out,seated=false){
  const scale=w.h/1.66,angle=w.angle,sin=Math.sin(angle),cos=Math.cos(angle),lift=w.vehicle?(w.cart?.85:1.12):w.fishing?.25:w.boat?.afloat?.15:0;
  const point=(i,x,h,z)=>out[i].set(w.x+(cos*x+sin*z)*scale,y+lift+h*scale,w.z+(-sin*x+cos*z)*scale);
  const moving=!!w.to&&!seated,phase=now*.006*w.speed*(w.flee&&now<w.flee.until?1.8:1)+w.phase,base=seated?.34:.69,bob=moving?.018*(1-Math.cos(phase*2)):0;
  point(0,0,base+bob,0);point(1,0,base+.60+bob,0);point(2,0,base+.79+bob,0);
  for(let side=0;side<2;side++){const sign=side?1:-1,k=side?6:3,a=side?12:9,step=moving?Math.sin(phase+side*Math.PI):0,raise=moving?Math.max(0,Math.cos(phase+side*Math.PI))*.11:0,foot=seated?.37:step*.24;
   point(k,sign*.096,base-.035+bob,0);point(k+1,sign*.096,seated?base-.04:.34+raise*.55,foot*.55+.065);point(k+2,sign*.096,seated?.12:.07+raise,foot);
   const swing=seated?.20:-step*.22;point(a,sign*.196,base+.56+bob,0);point(a+1,sign*.218,base+.32+bob,swing*.48+.035);point(a+2,sign*.205,base+.09+bob,swing);}
  return out;
 }
 function segment(mesh,i,a,b,scale,height,angle=0){jointDelta.subVectors(b,a);const len=jointDelta.length();dummy.position.copy(a).add(b).multiplyScalar(.5);dummy.quaternion.setFromUnitVectors(upAxis,len>.00001?jointDelta.multiplyScalar(1/len):upAxis);dummy.quaternion.multiply(yawQuat.setFromAxisAngle(upAxis,angle));dummy.scale.set(scale,(len+.014)/height,scale);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix)}
 function skeleton(w,k,pose,scale,i){segment(body,k,pose[0],pose[1],scale,.64,w.angle);
  const head=pose[2];set(heads,k,head.x,head.y,head.z,w.angle,scale);headAxis.subVectors(head,pose[1]).normalize();dummy.position.copy(head).addScaledVector(headAxis,.12*scale);dummy.quaternion.setFromUnitVectors(upAxis,headAxis.lengthSq()>.1?headAxis:upAxis);dummy.quaternion.multiply(yawQuat.setFromAxisAngle(upAxis,w.angle));dummy.scale.setScalar(i%5===0?0:scale);dummy.updateMatrix();hats.setMatrixAt(k,dummy.matrix);
  for(let j=0;j<2;j++){const h=j?6:3,a=j?12:9;segment(legs,k*4+j*2,pose[h],pose[h+1],scale,.60,w.angle);segment(legs,k*4+j*2+1,pose[h+1],pose[h+2],scale,.60,w.angle);segment(arms,k*4+j*2,pose[a],pose[a+1],scale,.49,w.angle);segment(arms,k*4+j*2+1,pose[a+1],pose[a+2],scale,.49,w.angle);const ankle=pose[h+2],hand=pose[a+2],forward=w.ragdoll?0:.055*scale;if(w.ragdoll){jointDelta.subVectors(pose[h+1],ankle).normalize();dummy.position.copy(ankle);dummy.quaternion.setFromUnitVectors(upAxis,jointDelta.lengthSq()>.1?jointDelta:upAxis);dummy.quaternion.multiply(yawQuat.setFromAxisAngle(upAxis,w.angle));dummy.scale.setScalar(scale);dummy.updateMatrix();feet.setMatrixAt(k*2+j,dummy.matrix)}else set(feet,k*2+j,ankle.x+Math.sin(w.angle)*forward,ankle.y,ankle.z+Math.cos(w.angle)*forward,w.angle,scale);set(hands,k*2+j,hand.x,hand.y,hand.z,w.angle,scale)}
 }
 const crowdCells=new Map(),cellSize=8;let playerShapes=[],playerY=Infinity;
 function playerCircles(x,z,mode,yaw){const sx=-Math.sin(yaw),sz=-Math.cos(yaw),at=(d,r)=>[x+sx*d,z+sz*d,r];return mode==='carriage'?[at(-.52,1.03),at(.58,1.03),at(1.75,.65),at(2.85,.88),at(3.55,.65)]:mode==='horse'?[at(-.28,.53),at(.42,.60),at(1.02,.43)]:mode==='boat'?[at(-.55,.72),at(.55,.72)]:[at(0,.34)]}
 function walkerCircles(w,x=w.x,z=w.z){const sx=Math.sin(w.angle),sz=Math.cos(w.angle),at=(d,r)=>[x+sx*d,z+sz*d,r];return w.cart?[at(-.45,1.00),at(.55,1.00),at(1.5,.65),at(2.35,.96),at(3.1,.70)]:w.vehicle?[at(-.38,.55),at(.40,.58),at(.88,.43)]:w.ragdoll?[at(0,.52)]:[at(0,.30)]}
 function overlap(a,b){let penetration=0,nx=0,nz=0;for(const p of a)for(const q of b){const dx=q[0]-p[0],dz=q[1]-p[1],len=Math.hypot(dx,dz),d=p[2]+q[2]-len;if(d>penetration){penetration=d;nx=dx/Math.max(.001,len);nz=dz/Math.max(.001,len)}}return {penetration,nx,nz}}
 function rebuildCrowdCells(){crowdCells.clear();for(const w of walkers){if(w.boat?.afloat||w.ragdoll)continue;const key=Math.floor(w.x/cellSize)+':'+Math.floor(w.z/cellSize);if(!crowdCells.has(key))crowdCells.set(key,[]);crowdCells.get(key).push(w)}}
 function setPlayer(p){playerShapes=p?playerCircles(p.x,p.z,p.mode,p.yaw):[];playerY=p?.y??Infinity}
 function nearestWalkNode(x,z){const ix=Math.floor((x+half)/step),iz=Math.floor((z+half)/step);let best=null,d=Infinity;for(let j=-4;j<=4;j++)for(let i=-4;i<=4;i++){const a=ix+i,b=iz+j;if(a<0||b<0||a>=n||b>=n)continue;const q=nodes.get(b*n+a);if(q?.edges.length){const d2=(x-q.x)**2+(z-q.z)**2;if(d2<d){best=q;d=d2}}}return best}
 function startRagdoll(w,nx,nz,speed,now,vehicleImpact=false){
  if(w.ragdoll||w.vehicle&&!vehicleImpact||w.boat?.afloat)return;
  const p=poseFor(w,yAt(w.x,w.z),now,Array.from({length:15},()=>new THREE.Vector3()),!!w.vehicle),v=Math.min(13,speed*(vehicleImpact?.7:.92)),kick=Math.min(3.4,.28+speed*.26),previous=p.map((q,i)=>q.clone().add(new THREE.Vector3(-nx*v/60*(i===1||i===2?1.35:.85),-kick/60,-nz*v/60*(i===1||i===2?1.35:.85))));
  w.ragdoll={p,previous,links:jointLinks.map(([a,b])=>[a,b,p[a].distanceTo(p[b])]),created:now,recoverAt:vehicleImpact?now+8500:speed<5.4?now+3200+speed*460:Infinity,quiet:0,sleep:false,accumulator:0};w.to=null;w.route=[];w.progress=0;w.waitUntil=Infinity;w.fishing=null;
  if(vehicleImpact){const side=nx*Math.cos(w.angle)-nz*Math.sin(w.angle),direction=Math.abs(side)>.1?Math.sign(side):(w.phase>Math.PI?1:-1);w.vehicleCrash={x:w.x,z:w.z,vx:nx*Math.min(6.5,speed*.52),vz:nz*Math.min(6.5,speed*.52),angle:w.angle,spin:direction*Math.min(1.8,speed*.18),roll:0,sign:direction,age:0}}
 }
 // Lightweight rigid-body slide/tip for the vehicle itself; the rider uses the joint solver.
 function updateVehicleCrash(w,dt){const c=w.vehicleCrash;if(!c)return;
  if(w.ragdoll?.getUp){const r=w.ragdoll.getUp,t=Math.min(1,(last-r.at)/1150),ease=t*t*(3-2*t);c.x=THREE.MathUtils.lerp(c.restoreX,r.node.x,ease);c.z=THREE.MathUtils.lerp(c.restoreZ,r.node.z,ease);c.roll=c.restoreRoll*(1-ease);return}
  let remain=Math.min(.18,dt);while(remain>0){const t=Math.min(.025,remain);remain-=t;c.age+=t;
   const safe=(x,z)=>walkerCircles(w,x,z).every(([a,b,r])=>!occupied(a,b)&&!occupied(a-r*.65,b)&&!occupied(a+r*.65,b)&&!occupied(a,b-r*.65)&&!occupied(a,b+r*.65));
   if(Math.hypot(c.vx,c.vz)>.08){const x=c.x+c.vx*t,z=c.z+c.vz*t;if(safe(x,z)){c.x=x;c.z=z}else{if(safe(x,c.z))c.x=x;else c.vx*=-.23;if(safe(c.x,z))c.z=z;else c.vz*=-.23}}
   const drag=Math.exp(-2.2*t);c.vx*=drag;c.vz*=drag;c.angle+=c.spin*t;c.spin*=Math.exp(-2.8*t);c.roll=c.sign*(w.cart?1.32:1.48)*(1-Math.exp(-4.2*c.age));
  }
 }
 function updateRagdoll(w,dt,now){const r=w.ragdoll,scale=w.h/1.66;
  if(r.getUp){const t=Math.min(1,(now-r.getUp.at)/1150),ease=t*t*(3-2*t);for(let i=0;i<r.p.length;i++)r.p[i].copy(r.getUp.from[i]).lerp(r.getUp.target[i],ease);if(t===1){w.ragdoll=null;w.vehicleCrash=null;w.node=r.getUp.node;w.x=w.node.x;w.z=w.node.z;w.progress=0;w.waitUntil=now+350;}return}
  if(!r.sleep){r.accumulator+=Math.min(.20,dt);let motion=0;
   while(r.accumulator>=1/60){r.accumulator-=1/60;motion=0;
    for(let i=0;i<r.p.length;i++){const p=r.p[i],old=r.previous[i],dx=(p.x-old.x)*.985,dy=(p.y-old.y)*.985,dz=(p.z-old.z)*.985;old.copy(p);p.set(p.x+dx,p.y+dy-9.81/3600,p.z+dz);motion+=Math.abs(dx)+Math.abs(dy)+Math.abs(dz)}
    for(let k=0;k<5;k++){
     for(const [a,b,len] of r.links){const p=r.p[a],q=r.p[b];jointDelta.subVectors(q,p);const d=jointDelta.length();if(d<1e-6)continue;jointDelta.multiplyScalar((d-len)/d*.5);p.add(jointDelta);q.sub(jointDelta)}
     for(let i=0;i<r.p.length;i++){const p=r.p[i],old=r.previous[i];if(occupied(p.x,p.z)){const dx=p.x-old.x,dz=p.z-old.z;if(!occupied(old.x,p.z)){p.x=old.x;old.x=p.x+dx*.32}else if(!occupied(p.x,old.z)){p.z=old.z;old.z=p.z+dz*.32}else{p.x=old.x;p.z=old.z;old.x=p.x+dx*.26;old.z=p.z+dz*.26}}const floor=yAt(p.x,p.z)+jointRadius[i]*scale;if(p.y<floor){p.y=floor;old.y=floor;old.x=p.x+(old.x-p.x)*.40;old.z=p.z+(old.z-p.z)*.40}}
    }
    r.quiet=motion<.13?r.quiet+1:0;if(r.quiet>32||now-r.created>6500){r.sleep=true;break}
   }
   w.x=r.p[0].x;w.z=r.p[0].z;
  }
  if(now>=r.recoverAt&&r.sleep&&!overlap(playerShapes,walkerCircles(w)).penetration&&(!w.vehicleCrash||!overlap(playerShapes,walkerCircles(w,w.vehicleCrash.x,w.vehicleCrash.z)).penetration)){const node=nearestWalkNode(w.x,w.z);if(!node)return;const from=r.p.map(p=>p.clone());w.x=node.x;w.z=node.z;const target=poseFor(w,yAt(w.x,w.z),now,Array.from({length:15},()=>new THREE.Vector3()),!!w.vehicle);r.getUp={at:now,from,target,node};if(w.vehicleCrash){const c=w.vehicleCrash;c.restoreX=c.x;c.restoreZ=c.z;c.restoreRoll=c.roll;w.angle=c.angle}}
 }
 // Flee along the same connected road graph as everyday pedestrian and vehicle routes.
 function escapeRoute(w){const start=w.node,threat=w.flee;if(!start?.edges?.length||!threat)return [];const queue=[start],parents=new Map([[start,null]]),depths=new Map([[start,0]]);let best=start,bestScore=-Infinity;
  for(let i=0;i<queue.length&&i<720;i++){const q=queue[i],depth=depths.get(q),away=Math.hypot(q.x-threat.x,q.z-threat.z),score=away-depth*.12;if(q!==start&&score>bestScore){best=q;bestScore=score}if(depth>=22)continue;for(const m of q.edges){if(parents.has(m))continue;parents.set(m,q);depths.set(m,depth+1);queue.push(m)}}
  const out=[];for(let q=best;q&&q!==start;q=parents.get(q))out.push(q);return out.reverse()
 }
 function flee(w,x,z,now){if(w.ragdoll||w.boat?.afloat)return;if(w.fishing){const node=nearestWalkNode(w.x,w.z);if(!node)return;let safe=true;for(let i=1;i<=8;i++){const t=i/8;if(occupied(w.x+(node.x-w.x)*t,w.z+(node.z-w.z)*t)){safe=false;break}}if(!safe)return;for(const r of w.fishing.rings||[])r.visible=false;w.fishing=null;w.node={x:w.x,z:w.z,edges:[node]};w.to=node;w.progress=0;w.angle=Math.atan2(node.x-w.x,node.z-w.z)}
  if(w.boat)return;w.flee={x,z,until:now+10500};w.route=[];w.waitUntil=0
 }
 function combat(e){const now=performance.now();if(e.kind==='shot'){const a=e.from,b=e.to,dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,len=dx*dx+dy*dy+dz*dz;let hit=null,first=Infinity;if(len>.001)for(const w of walkers){if(w.ragdoll||w.boat?.afloat)continue;const y=yAt(w.x,w.z)+(w.vehicle?1.65:.85),f=((w.x-a.x)*dx+(y-a.y)*dy+(w.z-a.z)*dz)/len;if(f<0||f>1||f>=first)continue;if(Math.hypot(w.x-a.x-dx*f,y-a.y-dy*f,w.z-a.z-dz*f)<(w.vehicle?1.1:.7)){hit=w;first=f}}if(hit){const d=Math.hypot(dx,dz)||1;startRagdoll(hit,dx/d,dz/d,5.1,now,!!hit.vehicle)}for(const w of walkers)if(Math.hypot(w.x-a.x,w.z-a.z)<18)flee(w,a.x,a.z,now);return}
  for(const w of walkers){if(w.ragdoll||w.boat?.afloat)continue;const dx=w.x-e.x,dz=w.z-e.z,d=Math.hypot(dx,dz);if(e.kind==='blast'&&d<4.2){const angle=w.phase||0,nx=d>.01?dx/d:Math.cos(angle),nz=d>.01?dz/d:Math.sin(angle);startRagdoll(w,nx,nz,7.2*(1-d/6),now,!!w.vehicle)}else if(d<28)flee(w,e.x,e.z,now)}
 }
 function collidePlayer(p){if(!p||p.mode==='boat')return false;const a=playerCircles(p.x,p.z,p.mode,p.yaw),old=playerCircles(p.fromX,p.fromZ,p.mode,p.yaw),cx=Math.floor(p.x/cellSize),cz=Math.floor(p.z/cellSize),velocity=Math.hypot(p.vx,p.vz);let blocked=false,impact=false;
  for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++)for(const w of crowdCells.get((cx+i)+':'+(cz+j))||[]){
   if(w.ragdoll||w.boat?.afloat||Math.abs(yAt(w.x,w.z)-p.y)>1.65)continue;
   const b=walkerCircles(w),hit=overlap(a,b);if(hit.penetration<.001||hit.penetration<=overlap(old,b).penetration+.002)continue;
   const force=Math.max(0,p.vx*hit.nx+p.vz*hit.nz-(w.to?w.speed*(Math.sin(w.angle)*hit.nx+Math.cos(w.angle)*hit.nz):0));
   if(p.mode!=='foot'&&velocity>1.6&&force>1.25&&!w.vehicle){startRagdoll(w,hit.nx,hit.nz,force*(p.mode==='carriage'?1.16:1),performance.now());impact=true}
   else if(p.mode!=='foot'&&w.vehicle&&velocity>5&&force>3.5){startRagdoll(w,hit.nx,hit.nz,force,performance.now(),true);impact=true}
   else blocked=true;
  }
  return blocked?'blocked':impact?'impact':false
 }
 function yieldsToPlayer(w,dt){if(!playerShapes.length||!w.to||(w.x-playerShapes[0][0])**2+(w.z-playerShapes[0][1])**2>100||Math.abs(yAt(w.x,w.z)-playerY)>1.6)return false;const dx=w.to.x-w.x,dz=w.to.z-w.z,len=Math.hypot(dx,dz);if(len<.01)return false;const t=Math.min(1,dt*w.speed/len),a=overlap(playerShapes,walkerCircles(w,w.x+dx*t,w.z+dz*t)).penetration,b=overlap(playerShapes,walkerCircles(w)).penetration;return a>.01&&a>b+.002}
 function update(now,distance=300,camera=null){
  const interval=distance>650?100:distance>300?65:32;if(now-last<interval)return false;
  const dt=previousTime?Math.min(1.5,(now-previousTime)/1000):0;last=previousTime=now;
  camera?.updateMatrixWorld();const frustum=camera?viewFrustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)):null;
  // Simulate everyone, including hidden people. Only visible walkers get GPU instances.
  for(const w of walkers){
   if(w.ragdoll){updateVehicleCrash(w,dt);updateRagdoll(w,dt,now);continue;}if(yieldsToPlayer(w,dt))continue;
   if(!w.to&&!w.boat&&now>=w.waitUntil)next(w);
   if(w.boat&&!reduced){const b=w.boat,to=b.dock.route[b.index],len=Math.hypot(to.x-b.from.x,to.z-b.from.z);b.progress+=dt*1.13/Math.max(.15,len);const t=Math.min(1,b.progress);w.x=b.from.x+(to.x-b.from.x)*t;w.z=b.from.z+(to.z-b.from.z)*t;w.angle=Math.atan2(to.x-b.from.x,to.z-b.from.z);
    const afloat=b.index>0&&b.index<b.dock.route.length-1;b.afloat=afloat;
    if(t>=1){b.from=to;b.index++;b.progress=0;if(b.index>=b.dock.route.length){b.slot.model.visible=false;b.slot.used=false;w.boat=null;w.lastBoat=now;next(w)}}
   }else if(!reduced&&w.to){let remaining=dt*w.speed*(w.flee&&now<w.flee.until?(w.vehicle?2.05:2.55):1);for(let k=0;k<8&&w.to&&remaining>0;k++){const len=Math.max(.01,Math.hypot(w.to.x-w.node.x,w.to.z-w.node.z)),left=(1-w.progress)*len;if(remaining<left){w.progress+=remaining/len;remaining=0;}else{remaining-=left;w.previous=w.node;w.node=w.to;w.progress=0;next(w);if(w.boat)break}}
    const t=Math.min(1,w.progress);w.x=w.to?w.node.x+(w.to.x-w.node.x)*t:w.node.x;w.z=w.to?w.node.z+(w.to.z-w.node.z)*t:w.node.z;
   }
  }
  rebuildCrowdCells();assignNearby(camera,frustum);renderedWalkers.length=0;let visibleCount=0,contactCount=0;const visual=1;
  for(let i=0;i<count;i++){
   const w=walkers[i],x=w.x,z=w.z,afloat=!!w.boat?.afloat,y=afloat?waterHeightAt(data,x,z)+.08:yAt(x,z);
   const nearby=!camera||((x-camera.position.x)**2+(z-camera.position.z)**2+(y-camera.position.y)**2<550**2&&frustum.intersectsSphere(probeSphere.set(probeSphere.center.set(x,y+1,z),w.vehicle?5:3.6)));
   if(w.vehicle)w.vehicle.visible=nearby;
   if(w.boat)w.boat.slot.model.visible=nearby&&afloat;
   if(w.fishing)for(const ring of w.fishing.rings)ring.visible=nearby;
   if(!nearby&&i!==selected)continue;
   if(w.vehicle){const crash=w.vehicleCrash;if(crash){w.vehicle.position.set(crash.x,yAt(crash.x,crash.z)+Math.abs(Math.sin(crash.roll))*(w.cart?.86:.40),crash.z);w.vehicle.rotation.set(0,crash.angle,crash.roll,'YXZ');for(let j=0;j<w.horseLegs.length;j++)w.horseLegs[j].rotation.x=Math.sin(j*1.7+crash.age*9)*Math.exp(-2.2*crash.age)*.5;}
    else{w.vehicle.position.set(x,y,z);w.vehicle.rotation.set(0,w.angle,0,'YXZ');for(let j=0;j<w.horseLegs.length;j++)w.horseLegs[j].rotation.x=w.to?Math.sin(now*.008*(w.flee&&now<w.flee.until?1.8:1)+j*Math.PI/2)*.24:0;}}
   if(w.boat&&afloat){w.boat.slot.model.position.set(x,y,z);w.boat.slot.model.rotation.y=w.angle;}
   if(w.fishing){for(let j=0;j<w.fishing.rings.length;j++){const t=(now/2400+j/3)%1,ring=w.fishing.rings[j];ring.scale.setScalar(.06+t*.65);ring.material.opacity=(1-t)*.55;}}
   const seated=afloat||!!w.vehicle||!!w.fishing,scale=w.h/1.66,angle=w.angle,rx=Math.cos(angle),rz=-Math.sin(angle),stride=reduced||seated||!w.to?0:Math.sin(now*.006*w.speed+w.phase)*.43;
   if(!seated)set(contact,contactCount++,x,y+.035,z,angle,scale);
   const seatLift=w.vehicle?(w.cart?.85:1.12):w.fishing?.25:afloat?.15:0,slot=assignments.get(i);
   if(slot){slot.holder.position.set(x,y,z);slot.holder.rotation.y=angle;slot.holder.scale.setScalar(w.h/1.66);const mode=w.to?'walk':'idle',action=slot.actions[mode]||slot.actions.idle||slot.actions.walk;if(slot.mode!==mode){slot.mixer.stopAllAction();action?.reset().play();slot.mode=mode}slot.mixer.update(dt*(w.flee&&now<w.flee.until?1.8:1));continue}
   const k=visibleCount++;renderedWalkers.push(i);
   for(let j=0;j<instances.length;j++){const m=instances[j],per=m.instanceColor.count/count;for(let q=0;q<per;q++){const src=(i*per+q)*3,dst=(k*per+q)*3;for(let c=0;c<3;c++)m.instanceColor.array[dst+c]=originalColors[j][src+c]}}
   const pose=w.ragdoll?w.ragdoll.p:poseFor(w,y,now,poseScratch,seated);skeleton(w,k,pose,scale,i);
  }
  contact.count=contactCount;contact.instanceMatrix.needsUpdate=true;
  for(const m of instances){m.count=visibleCount*(m.instanceColor.count/count);m.instanceMatrix.needsUpdate=true;m.instanceColor.needsUpdate=true}
  if(selected>=0){const w=walkers[selected];marker.position.set(w.x,yAt(w.x,w.z)+(w.boat?.afloat?.36:.065),w.z);marker.scale.setScalar(visual)}
  return visibleCount>0||assignments.size>0||selected>=0;
 }
 function focus(id){const w=walkers.find(w=>String(w.p.id)===String(id));return w?new THREE.Vector3(w.x,yAt(w.x,w.z)+1,w.z):null}
 function select(id){selected=walkers.findIndex(w=>String(w.p.id)===String(id));marker.visible=selected>=0}
 group.traverse(o=>{if(o.isMesh&&!(Array.isArray(o.material)?o.material.some(m=>m.transparent):o.material?.transparent)){o.castShadow=false;o.receiveShadow=true;}});
 return {group,count,update,focus,select,collidePlayer,combat,setPlayer,pick(ray,maxDistance=Infinity){const hit=ray.intersectObjects([body,heads],false)[0];let best=hit?.distance??Infinity,index=renderedWalkers[hit?.instanceId];for(const slot of slots){if(!slot.used)continue;const h=ray.intersectObject(slot.holder,true)[0];if(h&&h.distance<best){best=h.distance;index=slot.index}}return best<=maxDistance+.10?walkers[index]?.p:null},dispose(){disposed=true;for(const slot of slots){slot.mixer.stopAllAction();slot.holder.removeFromParent()}group.traverse(o=>{o.geometry?.dispose();o.material?.dispose()});group.removeFromParent()}};
}
