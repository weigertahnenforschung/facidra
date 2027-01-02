import * as THREE from 'three';

// Shadow maps are world-space and cached until the sun or scene actually changes.
// Fit the orthographic light frustum to the terrain instead of wasting texels on empty space.
export function configureHistoricalShadows(renderer,sun,data){
 const size=data.size, mobile=typeof matchMedia==='function'&&matchMedia('(pointer: coarse)').matches;
 const resolution=Math.min(mobile?2048:4096,renderer.capabilities.maxTextureSize);
 renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFShadowMap;renderer.shadowMap.autoUpdate=false;
 sun.castShadow=true;sun.shadow.mapSize.set(resolution,resolution);sun.shadow.radius=1.35;
 let low=Infinity,high=-Infinity;for(const row of data.elevation||[])for(const v of row){if(Number.isFinite(v)){low=Math.min(low,v-data.minElevation);high=Math.max(high,v-data.minElevation)}}
 if(!Number.isFinite(low)){low=0;high=size*.15}
 for(const b of [...(data.historical||[]),...(data.today||[])])for(const f of b.faces||[])for(const ring of f.rings||[])for(const p of ring){if(Number.isFinite(p[1]))high=Math.max(high,p[1]-data.minElevation)}
 high+=12;low-=4;
 const corners=[];for(const x of [-size*.51,size*.51])for(const y of [low,high])for(const z of [-size*.51,size*.51])corners.push(new THREE.Vector3(x,y,z));
 const v=new THREE.Vector3(),cam=sun.shadow.camera,extent=new THREE.Box3();
 return function fit(){
  cam.position.copy(sun.position);cam.lookAt(sun.target.position);cam.updateMatrixWorld(true);extent.makeEmpty();
  for(const p of corners)extent.expandByPoint(v.copy(p).applyMatrix4(cam.matrixWorldInverse));
  const pad=Math.max(3,size*.008),width=Math.max(extent.max.x-extent.min.x,extent.max.y-extent.min.y)+pad*2,texel=width/resolution;
  const cx=Math.round((extent.min.x+extent.max.x)*.5/texel)*texel,cy=Math.round((extent.min.y+extent.max.y)*.5/texel)*texel;
  Object.assign(cam,{left:cx-width/2,right:cx+width/2,bottom:cy-width/2,top:cy+width/2,near:Math.max(.5,-extent.max.z-pad),far:Math.max(1,-extent.min.z+pad)});
  cam.updateProjectionMatrix();const e=Math.max(0,sun.position.y/sun.position.length());
  sun.shadow.bias=-THREE.MathUtils.lerp(.000065,.000025,THREE.MathUtils.smoothstep(e,.08,.55));
  sun.shadow.normalBias=THREE.MathUtils.clamp(texel*.55+(1-e)*.06,.08,.33);
  renderer.shadowMap.needsUpdate=true;
 };
}

function material(color,map=null){return new THREE.MeshStandardMaterial({color,map,roughness:.93,side:THREE.DoubleSide})}
export function terrain(data,texture){
 const h=data.elevation,n=h.length,s=data.size;const geom=new THREE.PlaneGeometry(s,s,n-1,n-1);geom.rotateX(-Math.PI/2);
 const pos=geom.attributes.position;for(let i=0;i<pos.count;i++)pos.setY(i,h[Math.floor(i/n)][i%n]-data.minElevation);
 geom.computeVertexNormals();
 const mat=new THREE.MeshStandardMaterial({map:texture,roughness:1,shadowSide:THREE.FrontSide});
 const mesh=new THREE.Mesh(geom,mat);mesh.receiveShadow=true;mesh.castShadow=true;
 return mesh;
}
function faceGeometry(face,datum,size){
 const rings=face.rings.map(r=>r.map(v=>new THREE.Vector3(v[0],v[1]-datum,v[2])).filter((v,i,a)=>i===0||v.distanceToSquared(a[i-1])>1e-10)).map(r=>r.length>1&&r[0].distanceToSquared(r.at(-1))<1e-10?r.slice(0,-1):r).filter(r=>r.length>=3);let r=rings[0];if(!r||r.length<3)return null;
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
function historicSurface(kind){
 const c=document.createElement('canvas');c.width=c.height=256;const ctx=c.getContext('2d'),rng=histRandom(913+kind.length);
 ctx.fillStyle=kind==='stone'?'#777777':'#c8c8c8';ctx.fillRect(0,0,256,256);
 if(kind==='stone'||kind==='tile'||kind==='shingle'){const h=kind==='stone'?32:kind==='tile'?32:24,w=kind==='stone'?48:kind==='tile'?20:24;
 for(let y=-h;y<256;y+=h)for(let x=-w;x<256;x+=w){const xx=x+((y/h)%2)*w/2,v=155+Math.floor(rng()*65);ctx.fillStyle='rgb('+v+','+v+','+v+')';ctx.fillRect(xx+1,y+1,w-2,h-2);ctx.fillStyle='#777777';ctx.fillRect(xx+1,y+h-3,w-2,2)}}
 else if(kind==='thatch'){for(let i=0;i<2300;i++){const x=rng()*256,y=rng()*256,v=130+Math.floor(rng()*100);ctx.strokeStyle='rgb('+v+','+v+','+v+')';ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(x+2,y+5+rng()*18);ctx.stroke()}}
 for(let i=0;i<9000;i++){const v=150+Math.floor(rng()*100);ctx.fillStyle='rgba('+v+','+v+','+v+',.25)';ctx.fillRect(rng()*256,rng()*256,1+rng()*2,1+rng()*2)}
 const tex=new THREE.CanvasTexture(c);tex.wrapS=tex.wrapT=THREE.RepeatWrapping;return tex;
}
export function makeBuildings(data,items,texture){
 const explicitCastle=(data.historical||[]).some(b=>['castle_ruin','castle_tower'].includes(b.special_kind));
 const group=new THREE.Group(),walls=Array.from({length:32},(_,i)=>{const hues=[.10,.115,.085,.12,.08,.105,.095,.13];return material(new THREE.Color().setHSL(hues[i%8],.10+(i%4)*.045,.56+Math.floor(i/8)*.075,THREE.SRGBColorSpace))}),roof=material(0xffffff,texture),estimated=[0x865241,0x70483b,0x97644c,0x674c44].map(c=>material(c));
 // One small repeatable plank texture, not one texture per barn.
 const plankCanvas=document.createElement('canvas');plankCanvas.width=128;plankCanvas.height=128;
 const pc=plankCanvas.getContext('2d');pc.fillStyle='#775b41';pc.fillRect(0,0,128,128);
 for(let i=0;i<8;i++){const shade=86+(i*29%37);pc.fillStyle='rgb('+Math.round(shade*1.25)+','+shade+','+Math.round(shade*.75)+')';pc.fillRect(i*16,0,15,128);pc.fillStyle='#44382c';pc.fillRect(i*16,0,1,128);pc.fillStyle='#b2957130';pc.fillRect(i*16+3,0,1,128)}
 const plankTex=new THREE.CanvasTexture(plankCanvas);plankTex.colorSpace=THREE.SRGBColorSpace;plankTex.wrapS=plankTex.wrapT=THREE.RepeatWrapping;
 const barnWalls=[0xb6a48e,0xbbaa94,0xb2a08a,0xc0af99,0xb8a38b,0xb3a38f,0xbca991,0xa39380,0xcbbba5,0xb7a58f,0xb9a892,0xb4a28d].map(c=>material(c,plankTex)),barnRoof=[0x705c4e,0x746052,0x786252,0x6d594c].map(c=>material(c)),barnDoor=material(0x48392b),barnTrim=material(0x9a8060);
 const castleStone=material(0x968a76),castleTop=material(0xb1a28d);
 const plaster=historicSurface("plaster"),stone=historicSurface("stone"),tiles=historicSurface("tile"),shingles=historicSurface("shingle"),thatch=historicSurface("thatch");
 const surface=new Map();function finish(m,t,scale,bump){m.bumpMap=t;m.bumpScale=bump;surface.set(m,scale)}
 walls.forEach(m=>finish(m,plaster,0.65,.035));[castleStone,castleTop].forEach(m=>{m.map=stone;finish(m,stone,2,.055)});
 const oldRoofs=[...estimated, ...barnRoof];oldRoofs.forEach((m,i)=>{const t=i===3||i===5?shingles:i===7?thatch:tiles;m.map=t;finish(m,t,2,.035)});barnRoof[3].color.setHex(0x9b865d);estimated[3].color.setHex(0x71665a);
 const frameMat=material(0x9a8d7a),glassMat=material(0x474a44),buckets=new Map();let buildingIndex=0;group.userData.items=items;
 function append(g,mat){if(surface.has(mat)){const a=g.attributes.position,n=g.attributes.normal,u=g.attributes.uv,k=surface.get(mat);for(let i=0;i<a.count;i++){const nx=Math.abs(n.getX(i)),ny=Math.abs(n.getY(i)),nz=Math.abs(n.getZ(i));if(ny>.35)u.setXY(i,a.getX(i)/k,a.getZ(i)/k);else u.setXY(i,(nx>nz?a.getZ(i):a.getX(i))/k,a.getY(i)/k)}}if(barnWalls.includes(mat)){const a=g.attributes.position,n=g.attributes.normal,u=g.attributes.uv;for(let i=0;i<a.count;i++){const t=Math.abs(n.getX(i))>Math.abs(n.getZ(i))?a.getZ(i):a.getX(i);u.setXY(i,t/2.0,a.getY(i)/4)}}let b=buckets.get(mat);if(!b){b={p:[],uv:[],n:[],ranges:[]};buckets.set(mat,b)}const start=b.p.length/9;for(const v of g.attributes.position.array)b.p.push(v);const last=b.ranges.at(-1);if(last?.index===buildingIndex)last.end=b.p.length/9;else b.ranges.push({start,end:b.p.length/9,index:buildingIndex});for(const v of g.attributes.uv.array)b.uv.push(v);for(const v of g.attributes.normal.array)b.n.push(v);g.dispose()}
 function inside(poly,x,y){let c=false;for(let i=0,j=poly.length-1;i<poly.length;j=i++){const a=poly[i],b=poly[j];if((a[1]>y)!==(b[1]>y)&&x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])c=!c}return c}
 function windows(f,center,economy=false,mainDoor=false,church=false){
  if(f.kind!=='wall'||!f.rings?.[0]||f.rings[0].length<4)return;
  // Do not embellish the castle ruin with guessed residential windows.
  if(data.castle&&!explicitCastle&&Math.hypot(center[0]-data.castle[0],center[1]-data.castle[1])<95)return;
  const r=f.rings[0],yMin=Math.min(...r.map(x=>x[1])),yMax=Math.max(...r.map(x=>x[1]));
  if(yMax-yMin<2.6||(!church&&yMax-yMin>22))return;
  let a=r[0],b=r[1],width=0;
  for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){let d=Math.hypot(r[j][0]-r[i][0],r[j][2]-r[i][2]);if(d>width){width=d;a=r[i];b=r[j]}}
  if(width<2.7||width>34)return;
  let ux=(b[0]-a[0])/width,uz=(b[2]-a[2])/width,nx=-uz,nz=ux;
  // A true vertical wall projects to a narrow strip in plan, not a roof.
  if(r.some(v=>Math.abs((v[0]-a[0])*nx+(v[2]-a[2])*nz)>.35))return;
  if((a[0]+b[0])*.5*nx+(a[2]+b[2])*.5*nz-center[0]*nx-center[1]*nz<0){nx=-nx;nz=-nz}
  const poly=r.map(v=>[(v[0]-a[0])*ux+(v[2]-a[2])*uz,v[1]-yMin]);
  function quad(u,v,w,h,off,mat){const rr=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j])=>[a[0]+ux*(u+i*w/2)+nx*off,yMin+v+j*h/2,a[2]+uz*(u+i*w/2)+nz*off]);const g=faceGeometry({rings:[rr]},data.minElevation,data.size);if(g)append(g,mat)}
  if(economy){
   // Farm buildings have broad doors and small ventilation openings, not domestic rows of windows.
   const w=Math.min(3.2,width*.55),h=Math.min(2.9,(yMax-yMin)*.72),u=width*.5,v=h*.5+.08;
   if(mainDoor&&w>1.3&&[[-w/2,-h/2],[w/2,-h/2],[w/2,h/2],[-w/2,h/2]].every(([dx,dy])=>inside(poly,u+dx,v+dy))){quad(u,v,w+.15,h+.12,.045,barnTrim);quad(u,v,w,h,.065,barnDoor);quad(u,v,.07,h,.078,barnTrim)}
   const ventY=Math.min(yMax-yMin-.5,3.8);if(ventY>1.9)for(let k=1;k<=Math.min(3,Math.floor(width/3));k++){let x=k*width/(Math.min(3,Math.floor(width/3))+1);if([[-.17,-.28],[.17,-.28],[.17,.28],[-.17,.28]].every(([dx,dy])=>inside(poly,x+dx,ventY+dy)))quad(x,ventY,.34,.56,.05,barnDoor)}
   return;
  }
  const seed=(Math.imul(buildingIndex+1,2654435761)>>>0),style=seed%4,w=[.87,1.10,.77,.95][style],h=[1.30,1.16,1.48,1.36][style];
  if(church){
   const cols=Math.max(1,Math.floor(width/3.5)),ww=Math.min(1.35,width/(cols+1)*.66),hh=Math.min(4.5,(yMax-yMin)*.53);
   function arch(u,v,w,h,off,mat){const rr=[[-.5,-.5],[.5,-.5],[.5,.20],[.29,.36],[0,.5],[-.29,.36],[-.5,.20]].map(([i,j])=>[a[0]+ux*(u+i*w)+nx*off,yMin+v+j*h,a[2]+uz*(u+i*w)+nz*off]);const g=faceGeometry({rings:[rr]},data.minElevation,data.size);if(g)append(g,mat)}
   for(let i=0;i<cols;i++){const u=(i+1)*width/(cols+1),v=Math.min(yMax-yMin-hh/2-.3,Math.max(hh/2+1.1,(yMax-yMin)*.46));if(![[-ww/2,-hh/2],[ww/2,-hh/2],[ww/2,hh*.2],[-ww/2,hh*.2],[0,hh/2]].every(([dx,dy])=>inside(poly,u+dx,v+dy)))continue;arch(u,v,ww,hh,.045,frameMat);arch(u,v,ww*.77,hh*.87,.057,glassMat);quad(u,v-.07,.065,hh*.76,.072,frameMat);quad(u,v-.18,ww*.76,.07,.073,frameMat)}return;
  }
  const cols=Math.floor((width-.8)/(w+1.15));if(cols<1)return;
  const floors=Math.min(5,Math.floor((yMax-yMin-.5)/2.5)),shift=(seed%3-1)*.13;
  for(let j=0;j<floors;j++)for(let i=0;i<cols;i++){
   let u=(i+1)*width/(cols+1)+shift,v=1.5+j*2.6;
   if(cols>2&&((seed+i*17+j*31)%23===0))continue;
   if(![[-w/2,-h/2],[w/2,-h/2],[w/2,h/2],[-w/2,h/2]].every(([dx,dy])=>inside(poly,u+dx,v+dy)))continue;
   if(yMin+v-h/2<heightAt(a[0]+ux*u,a[2]+uz*u)+.18)continue;
   quad(u,v,w,h,.045,frameMat);quad(u,v,w*.77,h*.83,.057,glassMat);
   if(seed%11!==0)quad(u,v,.052,h*.83,.071,frameMat);
   if(seed%3===0)quad(u,v,w*.77,.052,.072,frameMat);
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
 // Seal only exposed roof edges that have no matching wall. Keep real
 // LoD2 facades/towers and roofless ruins; do not extrude every roof face.
 function closeMissingWalls(b,mat,renderedWalls,center,economy,church){
  if(b.type==='ruin')return;
  const roofs=(b.faces||[]).filter(f=>['roof','estimated-roof'].includes(f.kind));
  const walls=renderedWalls;
  const edges=[];
  for(const f of roofs)for(const r of f.rings||[])for(let i=0;i<r.length;i++){const a=r[i],q=r[(i+1)%r.length];if(Math.hypot(q[0]-a[0],q[2]-a[2])>.08)edges.push({a,q,f})}
  function nearLine(a,q,x,z,tol){const dx=q[0]-a[0],dz=q[2]-a[2],d=dx*dx+dz*dz;if(d<.0064)return null;const t=((x-a[0])*dx+(z-a[2])*dz)/d;if(t<-.02||t>1.02||Math.hypot(x-a[0]-t*dx,z-a[2]-t*dz)>tol)return null;return t}
  if(edges.length>700)return;
  const wallLines=[];
  for(const f of walls){const r=f.rings?.[0]||[];let a=r[0],q=r[0],d=0;for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){let v=Math.hypot(r[i][0]-r[j][0],r[i][2]-r[j][2]);if(v>d){d=v;a=r[i];q=r[j]}}if(d>.1&&r.every(v=>nearLine(a,q,v[0],v[2],.2)!==null)&&Math.max(...r.map(v=>v[1]))-Math.min(...r.map(v=>v[1]))>.2)wallLines.push({a,q,r})}
  function wallTop(x,z,y){let top=-Infinity;for(const e of wallLines){const u=nearLine(e.a,e.q,x,z,.45);if(u===null)continue;const dx=e.q[0]-e.a[0],dz=e.q[2]-e.a[2],d=dx*dx+dz*dz;
   const line=e.r.map(v=>[((v[0]-e.a[0])*dx+(v[2]-e.a[2])*dz)/d,v[1]]);
   for(let i=0;i<line.length;i++){const [a,b]=line[i],[c,f]=line[(i+1)%line.length];if(u<Math.min(a,c)-.015||u>Math.max(a,c)+.015)continue;if(Math.abs(a-c)<1e-6)top=Math.max(top,b,f);else top=Math.max(top,b+(f-b)*THREE.MathUtils.clamp((u-a)/(c-a),0,1));}}
   return Math.min(y,top);
  }
  function roofBelow(x,z,y,ignore){
   let base=heightAt(x,z)-.25;
   for(const f of roofs){if(f===ignore)continue;const r=f.rings?.[0]||[];if(r.length<3||!inside(r.map(p=>[p[0],p[2]]),x,z)||(f.rings||[]).slice(1).some(h=>inside(h.map(p=>[p[0],p[2]]),x,z)))continue;
    let a=new THREE.Vector3(...r[0]),n=null;for(let i=1;i<r.length-1;i++){let c=new THREE.Vector3(...r[i]).sub(a).cross(new THREE.Vector3(...r[i+1]).sub(a));if(Math.abs(c.y)>1e-5){n=c;break}}if(!n)continue;let h=a.y-(n.x*(x-a.x)+n.z*(z-a.z))/n.y;if(h<y-.15)base=Math.max(base,h);
   }return Math.min(base,y);
  }
  for(const edge of edges){const {a,q,f}=edge,len=Math.hypot(q[0]-a[0],q[2]-a[2]),n=Math.max(1,Math.ceil(len/1.1));const at=t=>a.map((v,i)=>v+(q[i]-v)*t);let run=-1;
   function cap(first,last){if(last<=first)return;const top=[],bottom=[];for(let j=first;j<=last;j++){const v=at(j/n);top.push(v);bottom.push([v[0],Math.min(v[1]-.02,roofBelow(v[0],v[2],v[1],f)),v[2]])}const face={kind:'wall',rings:[top.concat(bottom.reverse())]},g=faceGeometry(face,data.minElevation,data.size);if(g){append(g,mat);windows(face,center,economy,false,church)}}
   for(let i=0;i<n;i++){const [x,y,z]=at((i+.5)/n);const seam=edges.some(e=>{if(e.f===f)return false;const t=nearLine(e.a,e.q,x,z,.12);return t!==null&&Math.abs(e.a[1]+(e.q[1]-e.a[1])*t-y)<.25});const missing=!seam&&wallTop(x,z,y)<y-.18;
    if(missing&&run<0)run=i;if(!missing&&run>=0){cap(run,i);run=-1}}
   if(run>=0)cap(run,n);
  }
 }
 function wallIndex(b,center,count=walls.length){let hash=2166136261;for(const c of String(b.id)+'@'+center.map(v=>v.toFixed(2)).join(',')){hash=Math.imul(hash^c.charCodeAt(0),16777619)}return (hash>>>0)%count}
 items.forEach((b,i)=>{buildingIndex=i;const all=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);let center=all.length?[all.reduce((a,v)=>a+v[0],0)/all.length,all.reduce((a,v)=>a+v[2],0)/all.length]:[0,0];const masonry=b.type==='ruin'||['castle_ruin','castle_tower'].includes(b.special_kind),economy=b.building_use==='economy',church=['church','chapel','cemetery_chapel'].includes(b.special_kind)||b.kind==='church',wall=masonry?castleStone:economy?barnWalls[wallIndex(b,center,barnWalls.length)]:walls[wallIndex(b,center)],renderedWalls=[];let doorWall=null,doorWidth=0;if(economy)for(const f of b.faces||[]){if(f.kind!=='wall')continue;const r=f.rings?.[0]||[];for(const a of r)for(const q of r){const w=Math.hypot(a[0]-q[0],a[2]-q[2]);if(w>doorWidth){doorWidth=w;doorWall=f}}}for(const f of b.faces||[]){const g=faceGeometry(f,data.minElevation,data.size);if(!g)continue;if(f.kind==='wall')renderedWalls.push(f);append(g,f.kind==='masonry-top'?castleTop:f.kind==='roof'?roof:f.kind==='estimated-roof'?(economy?barnRoof[i%4]:estimated[i%4]):wall);foundation(f,wall);if(!masonry)windows(f,center,economy,f===doorWall,church)}closeMissingWalls(b,wall,renderedWalls,center,economy,church)});

 for(const [mat,b] of buckets){let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(b.p,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(b.uv,2));g.setAttribute('normal',new THREE.Float32BufferAttribute(b.n,3));const mesh=new THREE.Mesh(g,mat);mesh.castShadow=true;mesh.receiveShadow=true;mesh.userData.pickRanges=b.ranges;group.add(mesh)}
 return group;
}


// Selection keeps batched building meshes and their shadow performance intact.
export function installBuildingPicker({renderer,camera,scene,data,getGroup,ground,container,details=null,onChange=()=>{},isHistorical=()=>true,rayForNDC=null,pickPerson=null,onNonPersonPick=()=>{}}){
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
 toolbar.append(numbers,toggle);container.append(toolbar);
 toggle.onclick=()=>{showParcels=!showParcels;toggle.textContent='Flurstücke';toggle.setAttribute('aria-pressed',String(showParcels));toggle.style.background=showParcels?'#d1e8d5':'white';if(!showParcels&&selected?.kind==='parcel')clear();if(selected?.kind==='house')selectHouse(selected.i);refreshCadastre();onChange()};
 housesList.onchange=()=>{if(housesList.value!=='')selectHouse(Number(housesList.value))};
 plotsList.onchange=()=>{if(plotsList.value!=='')selectParcel(Number(plotsList.value))};
 function updateMode(){if(fences)fences.visible=isHistorical();toolbar.hidden=!details?.annotated||!isHistorical();cadastral.visible=!!details?.annotated&&(showCadastre||showParcels)&&isHistorical();onChange()}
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

 // Instanced fruit-tree and hedge models: asymmetric branching, rough leaf
 // silhouettes and muted aerial-photo colours; no external assets or downloads.
 function gardenPlants(){
  const occupied=buildFootprintIndex(data),half=data.size/2,branches=[],treeSets=[[],[],[]],shrubSets=[[],[]];
  const mobile=typeof matchMedia==='function'&&matchMedia('(pointer:coarse)').matches;
  const treePalette=[0x65705a,0x6b745e,0x606e59,0x71765e,0x64705e,0x767b65];
  const shrubPalette=[0x606b55,0x68715c,0x636e59,0x6d755f,0x72765f];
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
  function tree(x,z,h,r,rng){
   const random=histRandom(visualSeed(x,z)),variant=Math.floor(random()*treeSets.length),angle=random()*Math.PI*2;
   const y=height(x,z),leanX=(random()-.5)*h*.065,leanZ=(random()-.5)*h*.065;
   const start=new THREE.Vector3(x,y-.04,z),fork=new THREE.Vector3(x+leanX,y+h*.38,z+leanZ),tip=new THREE.Vector3(x+leanX*1.35,y+h*.68,z+leanZ*1.35);
   branch(start,fork,h*.026,0x5c4a36);branch(fork,tip,h*.015,0x66523b);
   for(let k=0;k<4;k++){
    const a=angle+k*Math.PI*.5+(random()-.5)*.6,root=fork.clone().lerp(tip,random()*.35);
    const end=new THREE.Vector3(x+Math.cos(a)*r*(.5+random()*.18),y+h*(.62+random()*.12),z+Math.sin(a)*r*(.5+random()*.18));
    branch(root,end,h*(.009+random()*.004),0x6a563e);
   }
   treeSets[variant].push({p:[x+leanX,y,z+leanZ],s:[r,h,r*(.87+random()*.17)],a:angle,c:treePalette[Math.floor(random()*treePalette.length)]});
   for(let i=0;i<23;i++)rng();
  }
  // Procedural bark/foliage models are shared between instances. Each leaf mass
  // is sculpted in 3D with non-spherical lobes and local shaded colour pockets.
  function crownGeometry(seed,isShrub){
   const rng=histRandom(seed),positions=[],normals=[],uv=[],colours=[];
   function clump(cx,cy,cz,sx,sy,sz,detail){
    const g=new THREE.IcosahedronGeometry(1,detail),p=g.attributes.position,n=g.attributes.normal,u=g.attributes.uv,phase=rng()*6.28,shade=.88+rng()*.10;
    for(let i=0;i<p.count;i++){
     const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
     const broad=Math.sin(x*5.7+y*3.4+phase)*Math.cos(z*4.8-y*2.9+phase*.6),fine=Math.sin(x*15.3+z*13.7+phase)*Math.sin(y*12.9-z*9.2+phase);
     const rad=1+broad*.15+fine*.065;
     positions.push(cx+x*sx*rad,cy+y*sy*rad,cz+z*sz*rad);
     // Keep the shared smooth source normals but account for ellipsoid scaling.
     const nx=n.getX(i)/sx,ny=n.getY(i)/sy,nz=n.getZ(i)/sz,l=Math.hypot(nx,ny,nz)||1;normals.push(nx/l,ny/l,nz/l);
     uv.push(u.getX(i)+phase*.17,u.getY(i)+phase*.13);
     const brightness=THREE.MathUtils.clamp(shade+(y*.10)+(broad*.055)+(fine*.035),.60,1);
     colours.push(brightness,brightness*.99,brightness*.98);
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
    clump(0,.69,0,.62,.27,.62,mobile?1:2);
    const count=mobile?6:8;
    for(let k=0;k<count;k++){
     const a=k*Math.PI*2/count+rng()*.7,dist=.35+rng()*.35;
     clump(Math.cos(a)*dist,.55+rng()*.27,Math.sin(a)*dist,.31+rng()*.17,.14+rng()*.135,.32+rng()*.14,mobile?1:2);
    }
    const tips=mobile?5:10;
    for(let k=0;k<tips;k++){
     const a=rng()*Math.PI*2,dist=.40+rng()*.39;
     clump(Math.cos(a)*dist,.59+rng()*.30,Math.sin(a)*dist,.14+rng()*.13,.09+rng()*.10,.15+rng()*.11,mobile?0:1);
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
  function addMesh(group,items,geometry,mat){
   if(!items.length){geometry.dispose();mat.dispose();return}const mesh=new THREE.InstancedMesh(geometry,mat,items.length),o=new THREE.Object3D(),color=new THREE.Color();
   items.forEach((v,i)=>{o.position.set(...v.p);o.scale.set(...v.s);if(v.q)o.quaternion.copy(v.q);else o.rotation.set(0,v.a,0);o.updateMatrix();mesh.setMatrixAt(i,o.matrix);mesh.setColorAt(i,color.setHex(v.c))});
   mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh);
  }
  return {boxFree,shrub,tree,finish(group){
   addMesh(group,branches,new THREE.CylinderGeometry(.56,1,1,7),new THREE.MeshStandardMaterial({color:0xffffff,roughness:1}));
   if(!treeSets.some(s=>s.length)&&!shrubSets.some(s=>s.length))return;
   const tex=leafTexture(),mat=()=>new THREE.MeshStandardMaterial({color:0xffffff,map:tex,vertexColors:true,roughness:1,metalness:0});
   treeSets.forEach((items,i)=>{if(items.length)addMesh(group,items,crownGeometry(241+i*53,false),mat())});
   shrubSets.forEach((items,i)=>{if(items.length)addMesh(group,items,crownGeometry(831+i*71,true),mat())});
  }};
 }
 function clearFences(){
  if(!fences)return;fences.removeFromParent();const maps=new Set();fences.traverse(o=>{o.geometry?.dispose();if(o.material?.map)maps.add(o.material.map);o.material?.dispose()});for(const tex of maps)tex.dispose();fences=null;
 }
 function rebuildFences(){
  clearFences();
  const vertices=[],seen=new Set(),plants=gardenPlants();let segments=0,plantCount=0;
  function quad(a,b,c,d){vertices.push(...a,...b,...c,...a,...c,...d)}
  function rail(a,b,low,high){quad([a[0],a[1]+low,a[2]],[b[0],b[1]+low,b[2]],[b[0],b[1]+high,b[2]],[a[0],a[1]+high,a[2]])}
  const hash=(x,z)=>Math.imul(Math.round(x*8),73856093)^Math.imul(Math.round(z*8),19349663);
  for(const p of details?.parcels||[]){
   if(p.land_use!=='garden'||p.area_m2<8||!p.ring||p.ring.length<3)continue;
   const [x0,z0,x1,z1]=regionBounds(p),rng=histRandom(hash(x0,z0)),spots=[];
   // Small vegetable gardens stay mostly open; larger gardens can have a few fruit trees.
   const count=Math.min(8,Math.floor(p.area_m2/65)+(rng()<.40?1:0));
   for(let j=0;j<count*14&&spots.length<count&&plantCount<1800;j++){
    const x=x0+(x1-x0)*rng(),z=z0+(z1-z0)*rng(),isTree=p.area_m2>45&&rng()<.56,h=isTree?2.8+rng()*3.2:.65+rng()*.95,r=isTree?h*(.36+rng()*.08):.65+rng()*.42;
    if(!inRegion(p,x,z)||!plants.boxFree(x,z,r+0.65)||spots.some(v=>Math.hypot(x-v.x,z-v.z)<v.r+r+1))continue;
    if(![0,1,2,3,4,5,6,7].every(i=>inRegion(p,x+Math.cos(i*Math.PI/4)*(r+.55),z+Math.sin(i*Math.PI/4)*(r+.55))))continue;
    spots.push({x,z,r});plantCount++;if(isTree)plants.tree(x,z,h,r,rng);else plants.shrub(x,z,h,r,rng);
   }
   if(p.clipped||p.area_m2>3500||segments>=7000)continue;
   const r=p.fence_ring||p.ring;if(r.length<3)continue;
   for(let i=0;i<r.length;i++){
    let a=r[i],b=r[(i+1)%r.length];const len=Math.hypot(b[0]-a[0],b[1]-a[1]);if(len<.2)continue;
    const ka=a.map(v=>Math.round(v*2)).join(','),kb=b.map(v=>Math.round(v*2)).join(','),key=[ka,kb].sort().join('/');
    if(seen.has(key))continue;seen.add(key);if(ka>kb)[a,b]=[b,a];
    const blocks=Math.max(1,Math.ceil(len/10)),at=t=>{const x=a[0]+(b[0]-a[0])*t,z=a[1]+(b[1]-a[1])*t;return [x,height(x,z),z]};
    for(let k=0;k<blocks&&segments<7000;k++){
     const mid=at((k+.5)/blocks),rand=histRandom(hash(mid[0],mid[2])),hedge=rand()<.40&&len/blocks>1.3;
     const n=Math.max(1,Math.ceil(len/blocks/(hedge?1.15:2.5)));
     for(let j=0;j<n&&segments<7000;j++,segments++){
      const v=at((k+j/n)/blocks),w=at((k+(j+1)/n)/blocks),x=(v[0]+w[0])*.5,z=(v[2]+w[2])*.5;
      if(!plants.boxFree(x,z,.35))continue;
      if(hedge){const d=Math.hypot(w[0]-v[0],w[2]-v[2])||1,nx=-(w[2]-v[2])/d*.60,nz=(w[0]-v[0])/d*.60;const side=[1,-1].find(sign=>inRegion(p,x+nx*sign,z+nz*sign)&&plants.boxFree(x+nx*sign,z+nz*sign,.85));if(side){plants.shrub(x+nx*side,z+nz*side,1.05+rand()*.45,.67+rand()*.19,rand);continue}}
      rail(v,w,.48,.66);rail(v,w,.9,1.08);
      rail([v[0]-.10,v[1],v[2]],[v[0]+.10,v[1],v[2]],0,1.18);
      rail([v[0],v[1],v[2]-.10],[v[0],v[1],v[2]+.10],0,1.18);
     }
    }
   }
  }
  fences=new THREE.Group();
  if(vertices.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));g.computeVertexNormals();const mesh=new THREE.Mesh(g,new THREE.MeshStandardMaterial({color:0x74604b,roughness:1,side:THREE.DoubleSide}));mesh.castShadow=mesh.receiveShadow=true;fences.add(mesh)}
  plants.finish(fences);fences.visible=isHistorical();scene.add(fences);renderer.shadowMap.needsUpdate=true;
 }
 const landLabel=p=>({building:'Gebäudegrundstück',water:'Gewässer',vegetation:'Wiese',field:'Acker',forest:'Wald',garden:'Garten',cemetery:'Friedhof',road:'Straße / Weg',yard:'Hof / Platz',unknown:'Fläche (Nutzung unklar)'})[p?.land_use]||'Fläche (Nutzung unklar)';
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
 function selectHouse(i){
  clear();const b=getGroup()?.userData.items[i];if(!b)return;selected={kind:'house',i};
  const d=isHistorical()?details?.buildings?.[i]:null;if(d?.number!=null)housesList.value=String(i);
  for(const f of b.faces||[]){const g=faceGeometry(f,data.minElevation,data.size);if(!g)continue;
   const edges=new THREE.EdgesGeometry(g,20);g.dispose();const l=new THREE.LineSegments(edges,new THREE.LineBasicMaterial({color:0xffe254,depthTest:false}));l.renderOrder=11;overlay.add(l)}
  const buildingKind=b.special_kind==='castle_tower'?'Burgturm':b.special_kind==='castle_ruin'||b.type==='ruin'?'Burgruine':(d?.special_kind||b.special_kind)==='cemetery_chapel'?'Friedhofskapelle':(d?.special_kind||b.special_kind)==='church'?'Kirche': ['watermill','mill'].includes(d?.historical_object?.kind)?'Mühle':d?.historical_object?.kind==='church'||d?.modern_kind==='church'?'Kirche / Kapelle':d?.modern_kind==='castle'?'Burg / Schloss':(d?.building_use||b.building_use)==='economy'?'Ökonomiegebäude':isHistorical()?'Historisches Gebäude':'Heutiges Gebäude';
  title((d?.special_kind||b.special_kind)==='cemetery_chapel'?'Friedhofskapelle':d?.historical_name||d?.modern_name|| ((d?.special_kind||b.special_kind)==='church'?buildingKind:d?.number?'Haus '+d.number:buildingKind));
  if(d?.historical_name||d?.modern_name){row('Art',buildingKind);if(d.historical_name)row('Historischer Kartenname',d.historical_name);if(d.modern_name)row('Heutiger Name (OSM)',d.modern_name);if(d.number)row('Hausnummer',String(d.number));}
  if((d?.building_use||b.building_use)==='economy'){if(!d?.historical_name&&!d?.modern_name)row('Art','Ökonomiegebäude');row('Bauweise','Holzfassade modelliert; Nutzung aus der Kartenfarbe abgeleitet')}
  if(['castle_ruin','castle_tower'].includes(b.special_kind))row('Bauform','Mauerwerk und Höhen rekonstruiert');
  row('Grundfläche',format(d?.area_m2??area(b)));
  if(d?.additional_map_items?.length){const entries=(details?.additional_map?.items||[]).filter(v=>d.additional_map_items.includes(v.id));for(const item of entries){if(item.kind==='building_name'&&item.text&&item.text!==d.historical_name)row(item.association==='visual-target'?'Historischer Kartenname':'Möglicher Kartenname',item.text);if(extraSymbolNames[item.kind])row(item.association==='visual-target'?'Historisches Kartensymbol':'Mögliches Kartensymbol',extraSymbolNames[item.kind]+(item.confidence==='low'?' (unsicher)':''));}if(d.waterwheels?.length)row('Mühlräder',String(d.waterwheels.length)+' · Position aus Karte, Konstruktion modelliert');}
  if(d?.historical_object){const o=d.historical_object;if(o.start)row('Datierung / Beginn',String(o.start));row('Historischer Nachweis',o.source+' · '+o.license);if(o.url){const a=document.createElement('a');a.href=o.url;a.target='_blank';a.rel='noopener';a.textContent='Quelle öffnen';panel.append(a)}if(d.waterwheel)row('Mühlrad','Modellierte Lage und Bewegung (Näherung)')}
  if(isHistorical()){
   row('Heutiger Bestand',d?.modern_match===true?'Ähnlicher Grundriss am selben Ort gefunden':d?.modern_match===false?'Kein passender heutiger Grundriss erkannt':'Nicht sicher zugeordnet');
   if(!d?.number)row('Hausnummer',details?.annotated?'Nicht eindeutig gelesen':'Noch nicht ausgewertet');
   if(d?.number){
    const related=(details?.parcels||[]).filter(p=>normNumber(p.house_number)===normNumber(d.number)&&p.evidence);
    const same=(details?.parcels||[]).filter(p=>normNumber(p.number)===normNumber(d.number)&&!related.includes(p));
    const total=[...related,...same].filter(p=>p.label_kind!=='house'&&!p.ownership_excluded&&!['building','road','water','cemetery'].includes(p.land_use));
    const gardens=total.filter(p=>p.land_use==='garden');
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
 function selectRoad(p,i,point){
  selected={kind:'parcel',i,point};plotsList.value=String(i);
  const x=point?.x,z=point?.z,known=Number.isFinite(x)&&Number.isFinite(z)?extraStreetAt(details,x,z):null;
  title(known?.text||'Straße / Weg');
  if(known){row('Historischer Kartenname',known.text);row('Zuordnung','Nur im Bereich der Beschriftung; genauer Straßenverlauf und Endpunkte nicht belegt');line(known.road_trace.map(([x,z])=>[x,height(x,z)+.4,z]),0xffd24b)}
  else{row('Historischer Kartenname','An dieser Stelle nicht eindeutig belegt');if(Number.isFinite(x)&&Number.isFinite(z)){const points=[];for(let j=0;j<20;j++){const a=j*Math.PI/10,xx=x+Math.cos(a)*1.6,zz=z+Math.sin(a)*1.6;points.push([xx,height(xx,zz)+.35,zz])}line(points,0xffd24b,true)}}
  onChange();
 }
 function selectParcel(i,point=null){clear();const p=details?.parcels?.[i];if(!p)return;if(p.land_use==='road'){selectRoad(p,i,point);return}selected={kind:'parcel',i};plotsList.value=String(i);plotOutline(p,0xffd24b);const extraNames=extraParcelNames(details,i,point);const uniqueNames=[...new Set(extraNames.map(v=>v.text))];title(p.historical_name||(uniqueNames.length===1?uniqueNames[0]:null)||p.modern_name||landLabel(p));for(const name of uniqueNames)if(name!==p.historical_name)row(p.land_use==='water'?'Historischer Gewässername':'Historischer Flurname',name+' · kartografischer Bezug');if(p.historical_name||p.modern_name)row('Art',landLabel(p));if(p.historical_name)row('Historischer Kartenname',p.historical_name);if(p.modern_name)row('Heutiger Name (OSM)',p.modern_name);if(p.number&&!p.ownership_excluded)row('Flurnummer',String(p.number));if(p.land_use==='garden')row('Gartenbepflanzung & Grenze','Veranschaulichung, historisch nicht belegt');row('Grundfläche',format(p.area_m2)+(p.clipped?' (nur Ausschnitt)':''));if(p.boundary_uncertain)row('Grenze','Unsicher / teilweise rekonstruiert');if(p.ownership_excluded||['road','water','cemetery'].includes(p.land_use)){onChange();return}const matches=(details?.buildings||[]).map((b,j)=>[b,j]).filter(([b])=>b.number&&normNumber(b.number)===normNumber(p.number));row('Hausbezug',matches.length?'Haus '+p.number+' (Nummernübereinstimmung)':p.house_number?'Gelesener Verweis auf Haus '+p.house_number:'Nicht belegt');if(matches.length===1){const btn=document.createElement('button');btn.textContent='Zu Haus '+matches[0][0].number;btn.onclick=()=>selectHouse(matches[0][1]);btn.style.marginTop='8px';panel.append(btn)}if(p.evidence)row('Gelesener Hinweis',p.evidence);onChange()}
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
  if(hit&&(!land||hit.distance<=land.distance+.05)){const ranges=hit.object.userData.pickRanges||[];let lo=0,hi=ranges.length-1;while(lo<=hi){const m=(lo+hi)>>1,r=ranges[m];if(hit.faceIndex<r.start)hi=m-1;else if(hit.faceIndex>=r.end)lo=m+1;else{selectHouse(r.index);return}}}
  if(land&&isHistorical()){const {x,z}=land.point;const overBridge=(data.bridges||[]).find(b=>contains(b.ring,x,z)&&!(b.holes||[]).some(r=>contains(r,x,z)));if(overBridge){clear();title(overBridge.kind==='wood'?'Holzbrücke':overBridge.kind==='stone'?'Steinbrücke':'Historische Brücke');row('Grundriss','Aus der Uraufnahme erkannt');row('Material',overBridge.kind==='unknown'?'Nicht eindeutig':overBridge.kind==='wood'?'Holz (KI-Zuordnung)':'Stein (KI-Zuordnung)');if(overBridge.kind!=='unknown')row('Aufbau',overBridge.preserved?'Heutige passende Decktextur erhalten; Höhe und Bögen illustrativ modelliert':'Prozedural rekonstruiert');onChange();return}let best=-1,min=Infinity;(details?.parcels||[]).forEach((p,i)=>{if(p.area_m2<min&&contains(p.ring,x,z)&&!(p.holes||[]).some(h=>contains(h,x,z))&&!(p.holes||[]).some(r=>contains(r,x,z))){best=i;min=p.area_m2}});if(best>=0){selectParcel(best,land.point);return}const burial=(data.cemeteries||[]).find(c=>contains(c.ring,x,z)&&!(c.holes||[]).some(r=>contains(r,x,z)));if(burial){clear();title('Friedhof');row('Nachweis','Gräberzeichen auf der historischen Karte (KI-Erkennung)');row('Darstellung','Mauer und Gräber illustrativ rekonstruiert');onChange();return}}
  clear();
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
function inRing(r,x,z){let inside=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])inside=!inside}return inside}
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
 for(let y=0;y<128;y++)for(let x=0;x<128;x++){const i=(y*128+x)*4,v=(rng()-.5)*24+Math.sin(x*.31+y*.12)*3+(rows?Math.sin(x*Math.PI/4)*7:0);for(let k=0;k<3;k++)image.data[i+k]=base[k]+v;image.data[i+3]=255}ctx.putImageData(image,0,0);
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
function addCemeteries(group,data){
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
   const at=(t,w,y)=>{const x=a[0]+dx*t+nx*w,z=a[1]+dz*t+nz*w;return [x,h(a[0]+dx*t,a[1]+dz*t)+y,z]};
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
 meshFromTriangles(group,wall,material(0x9a8c77));meshFromTriangles(group,cap,material(0x865b49));
 instanceBoxes(group,slabs,material(0x755c45),false);instanceBoxes(group,crosses,material(0x746e62));instanceBoxes(group,headstones,material(0xa69b87));
}
// Cross-sections of the actual deck: compare local width with the narrow deck.
function addMasonryBridge(group,data,b,axis,t0,t1,top,stone){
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
 const piers=[];for(const p of peaks){const prev=piers.at(-1);if(prev&&p.t-prev.t<Math.max(2.3,base*.65)){if(p.w>prev.w)piers[piers.length-1]=p}else piers.push(p)}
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
 for(let k=0;k<samples.length-1;k++){const a=samples[k],c=samples[k+1];if(c.t-a.t>1.5)continue;for(const side of ['lo','hi']){const sign=side==='lo'?1:-1;const p=(s,d,y)=>{const [x,z]=world(s.t,s[side]+sign*d);return [x,top(x,z)-datum+y,z]};quadTo(trim,p(a,.03,0),p(c,.03,0),p(c,.03,.65),p(a,.03,.65));quadTo(trim,p(a,.27,0),p(c,.27,0),p(c,.27,.65),p(a,.27,.65));quadTo(trim,p(a,.03,.65),p(c,.03,.65),p(c,.27,.65),p(a,.27,.65))}}
 meshFromTriangles(group,positions,stone);meshFromTriangles(group,trim,material(0xb1a692));
}
function makeCrops(data,details){
 const fields=[...(data.fields||[]),...(details.parcels||[]).filter(p=>p.land_use==='field')].filter(p=>p.ring?.length>=3&&(p.area_m2??15)>=15);if(!fields.length)return null;
 const group=new THREE.Group();
 const occupied=buildFootprintIndex(data),cells=new Map(),cell=24;
 for(const p of fields){const [x0,z0,x1,z1]=regionBounds(p);for(let x=Math.floor(x0/cell);x<=Math.floor(x1/cell);x++)for(let z=Math.floor(z0/cell);z<=Math.floor(z1/cell);z++){const key=x+':'+z;if(!cells.has(key))cells.set(key,[]);cells.get(key).push(p)}}
 const fieldAt=(x,z)=>(cells.get(Math.floor(x/cell)+':'+Math.floor(z/cell))||[]).find(p=>inRegion(p,x,z));
 const max=18000,o=new THREE.Object3D(),tint=new THREE.Color(),meshes=[];
 const cropMat=new THREE.MeshStandardMaterial({color:0xffffff,vertexColors:true,side:THREE.DoubleSide,roughness:1});
 for(const count of [24,12,5]){
  const rng=histRandom(739),points=[],colors=[],stem=new THREE.Color(0x9e9162);
  function tri(a,b,c,color){points.push(...a,...b,...c);for(let i=0;i<3;i++)colors.push(...color)}
  for(let i=0;i<count;i++){const x=(rng()-.5)*.88,z=(rng()-.5)*.88,hh=.65+rng()*.42;for(const a of [0,Math.PI/2]){const dx=Math.cos(a),dz=Math.sin(a);tri([x-dx*.022,0,z-dz*.022],[x+dx*.022,0,z+dz*.022],[x+dx*.035,hh,z+dz*.035],stem.toArray());}}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(points,3));g.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));g.computeVertexNormals();
  const mesh=new THREE.InstancedMesh(g,cropMat,max);mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);mesh.frustumCulled=false;mesh.count=0;mesh.receiveShadow=true;group.add(mesh);meshes.push(mesh)
 }
 let lastX=Infinity,lastZ=Infinity,lastStep=0,lastLod=-1;
 return {group,update(distance,target){if(!target||distance>data.size*4){if(lastLod!==-1){meshes.forEach(m=>m.count=0);lastLod=-1;return true}return false}
  const lod=distance<150?0:distance<400?1:2;
  // Coverage grows with the visible map, density decreases instead of a tiny fixed circle.
  const radius=Math.min(data.size*1.42,Math.max(180,distance*1.25)),step=Math.max([.85,1.8,3.5][lod],Math.ceil(radius*Math.sqrt(Math.PI/max)*2)/2);
  if(lastLod===lod&&lastStep===step&&Math.hypot(target.x-lastX,target.z-lastZ)<Math.max(10,step*2))return false;
  lastX=target.x;lastZ=target.z;lastStep=step;lastLod=lod;meshes.forEach(m=>m.count=0);const mesh=meshes[lod];
  const half=data.size/2,x0=Math.ceil(Math.max(-half,target.x-radius)/step),x1=Math.floor(Math.min(half,target.x+radius)/step),z0=Math.ceil(Math.max(-half,target.z-radius)/step),z1=Math.floor(Math.min(half,target.z+radius)/step);let i=0;
  for(let xi=x0;xi<=x1&&i<max;xi++)for(let zi=z0;zi<=z1&&i<max;zi++){const x=xi*step,z=zi*step;if(Math.hypot(x-target.x,z-target.z)>radius)continue;const p=fieldAt(x,z);if(!p||occupied(x,z)||![[.15,.15],[.15,-.15],[-.15,.15],[-.15,-.15]].every(([a,b])=>inRegion(p,x+a*step,z+b*step)&&!occupied(x+a*step,z+b*step)))continue;
   const rand=histRandom((Math.imul(xi,73856093)^Math.imul(zi,19349663))>>>0),k=rand();o.position.set(x,terrainHeight(data,x,z)-data.minElevation+.12,z);o.rotation.y=rand()*Math.PI;o.scale.set(Math.min(step,7),.76+k*.36,Math.min(step,7));o.updateMatrix();mesh.setMatrixAt(i,o.matrix);mesh.setColorAt(i,tint.setRGB(.86+k*.14,.83+k*.17,.76+k*.24));i++}
  mesh.count=i;mesh.instanceMatrix.needsUpdate=true;if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;return true;
 }};
}
function makeSmoke(origins){
 if(!origins.length)return null;const points=[],phase=[],rng=histRandom(876),count=Math.min(320,origins.length),stride=origins.length/count;
 for(let i=0;i<count;i++){const p=origins[Math.floor(i*stride)];for(let j=0;j<6;j++){points.push(p.x,p.y,p.z);phase.push((j/6+i*.618)%1,rng())}}
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(points,3));g.setAttribute('phase',new THREE.Float32BufferAttribute(phase,2));
 const mat=new THREE.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{time:{value:0},pixelHeight:{value:800}},vertexShader:`
 attribute vec2 phase;uniform float time,pixelHeight;varying float age,seed;
 void main(){age=fract(time*.19+phase.x);seed=phase.y;vec3 p=position+vec3(age*4.5+sin(age*4.+seed*6.28)*age*.65,age*7.8,age*1.4+sin(age*5.+seed*6.28)*age*.72);
 vec4 mv=modelViewMatrix*vec4(p,1.);gl_Position=projectionMatrix*mv;
 gl_PointSize=clamp((.9+age*3.1)*pixelHeight*projectionMatrix[1][1]*.5/max(1.,-mv.z),1.,65.);}
 `,fragmentShader:`
 varying float age,seed;
 void main(){vec2 p=gl_PointCoord*2.-1.;float r=dot(p,p);float cloud=exp(-r*3.8)*(1.-smoothstep(.55,1.,r));float uneven=.84+.16*sin(p.x*7.+seed*17.)*cos(p.y*8.-seed*11.);
 float alpha=cloud*uneven*.21*smoothstep(0.,.10,age)*(1.-smoothstep(.35,1.,age));gl_FragColor=vec4(vec3(.77,.75,.70),alpha);
 #include <colorspace_fragment>
 }`});
 const smoke=new THREE.Points(g,mat);smoke.frustumCulled=false;smoke.renderOrder=5;return smoke;
}
function makeBirds(data){
 const group=new THREE.Group(),flocks=3,per=6,count=flocks*per,s=data.size,rng=histRandom(1978),seeds=Array.from({length:flocks},()=>[rng(),rng(),rng()]);
 // One tiny swept-wing triangle pair per bird, flapping in vertex shader.
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute([0,0,.24,-.52,0,-.08,-.08,0,-.14,0,0,.24,.08,0,-.14,.52,0,-.08,0,0,.29,-.07,0,-.35,.07,0,-.35],3));
 const mat=new THREE.MeshStandardMaterial({color:0x42413a,side:THREE.DoubleSide,roughness:1});
 const uniform={value:0};mat.onBeforeCompile=shader=>{shader.uniforms.birdTime=uniform;shader.vertexShader='uniform float birdTime;\n'+shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\n transformed.y += abs(position.x)*sin(birdTime*10.0+instanceMatrix[3].x*.17)*.65;')};
 const mesh=new THREE.InstancedMesh(g,mat,count);mesh.frustumCulled=false;group.add(mesh);const o=new THREE.Object3D();
 return {group,update(t,distance){group.visible=distance<850;if(!group.visible)return;uniform.value=t;
  for(let f=0;f<flocks;f++){const [a,b,c]=seeds[f],r=s*(.12+a*.08),phase=t*.10+a*6.28,x0=(b-.5)*s*.45,z0=(c-.5)*s*.45;
   const visible=(t+f*21)%58<36;
   for(let i=0;i<per;i++){const off=i*.018,theta=phase-off,x=x0+Math.cos(theta)*r+(i%2?1:-1)*i*1.8,z=z0+Math.sin(theta)*r*.68,alt=terrainHeight(data,x,z)-data.minElevation+20+f*6+Math.sin(theta*2)*4;
    o.position.set(x,alt,z);o.rotation.set(0,Math.atan2(-Math.sin(theta),Math.cos(theta)*.68),.15);o.scale.setScalar(visible?.85+i*.035:.0001);o.updateMatrix();mesh.setMatrixAt(f*per+i,o.matrix)}}
  mesh.instanceMatrix.needsUpdate=true;
 }};
}

/** Lightweight, explicitly illustrative historical details, in one instanced batch. */
function makeVillageAnimals(data,details,ground){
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
 for(const p of waters){const [a,b,c,d]=regionBounds(p);for(let i=0;i<250&&boatSites.length<2;i++){const x=a+Math.random()*(c-a),z=b+Math.random()*(d-b);if(![[0,0],[4,0],[-4,0],[0,4],[0,-4],[3,3],[-3,-3],[3,-3],[-3,3]].every(([dx,dz])=>inside(p,x+dx,z+dz)))continue;if(boatSites.some(q=>Math.hypot(q[0]-x,q[1]-z)<12))continue;boatSites.push([x,z]);const g=new THREE.Group();part(g,wood,0,.18,0,.65,.25,1.65);part(g,cloth,0,.65,0,.22,.38,.17);part(g,skin,0,1.05,0,.13,.15,.13);part(g,wood,0,.48,0,2.4,.045,.07,box);g.position.set(x,ground(x,z)+.12,z);group.add(g);actors.push({g,p,r:4,kind:'boat',home:[x,z],phase:Math.random()*6.28})}}
 return {group,update(t,distance){group.visible=distance<1800;if(!group.visible)return false;for(const a of actors){const radius=a.kind==='boat'?2:a.kind==='hen'?.7:1.5,theta=t*(a.kind==='boat'?.12:.22)+a.phase,x=a.home[0]+Math.cos(theta)*radius,z=a.home[1]+Math.sin(theta)*radius;const ok=a.kind==='boat'?[[0,0],[4,0],[-4,0],[0,4],[0,-4]].every(([dx,dz])=>inside(a.p,x+dx,z+dz)):safe(a.p,x,z,a.r,a.kind);if(ok){a.g.position.set(x,ground(x,z)+(a.kind==='boat'?.12:0),z);a.g.rotation.y=-theta}}return actors.length>0}};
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

export function historicalLife(data,details={}){
 const explicitCastle=(data.historical||[]).some(b=>['castle_ruin','castle_tower'].includes(b.special_kind));
 const group=new THREE.Group(),smokePoints=[],wheels=[],labels=[],chimneys=[];
 const reduced=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
 const n=data.elevation.length,s=data.size;
 function ground(x,z){const u=THREE.MathUtils.clamp((x/s+.5)*(n-1),0,n-1),v=THREE.MathUtils.clamp((z/s+.5)*(n-1),0,n-1),i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),a=u-i,b=v-j,h=data.elevation;return (a+b<=1?h[j][i]+a*(h[j][i+1]-h[j][i])+b*(h[j+1][i]-h[j][i]):h[j+1][i+1]+(1-a)*(h[j+1][i]-h[j+1][i+1])+(1-b)*(h[j][i+1]-h[j+1][i+1]))-data.minElevation}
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
   for(const p of spots){const h=.95+(i%4)*.12;chimneys.push({x:p.x,y:p.y+h*.15,z:p.z,h});smokePoints.push(new THREE.Vector3(p.x,p.y+h*.8+.06,p.z))}
  }
  for(const wheelData of (d.waterwheels?.length?d.waterwheels:d.waterwheel?[d.waterwheel]:[])){const a=wheelData.wall,c=wheelData.water;if(!a||!c)continue;let dx=c[0]-a[0],dz=c[1]-a[1];if(Math.hypot(dx,dz)<.1){dx=a[0]-center.x;dz=a[1]-center.z}const len=Math.hypot(dx,dz);if(len<.1)continue;dx/=len;dz/=len;
   const wheel=new THREE.Group(),spin=new THREE.Group();wheel.add(spin);const exact=wheelData.source==='historical map symbol',wx=exact?c[0]:a[0]+dx*.8,wz=exact?c[1]:a[1]+dz*.8;wheel.position.set(wx,Math.max(ground(a[0],a[1]),ground(c[0],c[1]))+1.15,wz);wheel.rotation.y=Math.atan2(dx,dz);
   const radius=1.5;for(const z of [-.30,.30]){const rim=new THREE.Mesh(new THREE.TorusGeometry(radius,.105,5,20),wood);rim.position.z=z;spin.add(rim)}
   for(let j=0;j<10;j++){const t=j*Math.PI/5;const blade=new THREE.Mesh(cube,wood);blade.scale.set(.14,1.42,.66);blade.position.set(Math.sin(t)*.75,Math.cos(t)*.75,0);blade.rotation.z=-t;spin.add(blade);const paddle=new THREE.Mesh(cube,wood);paddle.scale.set(.42,.12,.76);paddle.position.set(Math.sin(t)*1.46,Math.cos(t)*1.46,0);paddle.rotation.z=-t;spin.add(paddle)}
   group.add(wheel);wheels.push(spin);
  }
 }
 if(chimneys.length){const body=new THREE.InstancedMesh(cube,brick,chimneys.length),top=new THREE.InstancedMesh(cube,cap,chimneys.length);chimneys.forEach((v,i)=>{dummy.position.set(v.x,v.y,v.z);dummy.scale.set(.58,v.h,.58);dummy.updateMatrix();body.setMatrixAt(i,dummy.matrix);dummy.position.y=v.y+v.h/2;dummy.scale.set(.73,.15,.73);dummy.updateMatrix();top.setMatrixAt(i,dummy.matrix)});body.castShadow=top.castShadow=true;group.add(body,top)}
 const smoke=!reduced?makeSmoke(smokePoints):null;if(smoke)group.add(smoke);
 const birds=!reduced?makeBirds(data):null;if(birds)group.add(birds.group);
 const animals=makeVillageAnimals(data,details,ground);group.add(animals.group);
 const flowers=[],rng=histRandom(7621),occupied=buildFootprintIndex(data);
 for(const p of details.parcels||[]){if(p.land_use!=='garden'||!p.ring?.length)continue;const [a,b,c,d]=regionBounds(p);for(let i=0;i<60&&flowers.length<1800;i++){const x=a+rng()*(c-a),z=b+rng()*(d-b);if(!inRing(p.ring,x,z)||(p.holes||[]).some(h=>inRing(h,x,z))||occupied(x,z))continue;if(![[-1,0],[1,0],[0,-1],[0,1],[-2,0],[2,0],[0,-2],[0,2]].some(([dx,dz])=>occupied(x+dx,z+dz)))continue;flowers.push([x,ground(x,z),z,.25+rng()*.25]);}}
 if(flowers.length){const stems=new THREE.InstancedMesh(new THREE.CylinderGeometry(.012,.017,1,5),material(0x546744),flowers.length),blooms=new THREE.InstancedMesh(new THREE.SphereGeometry(1,7,5),material(0xb73531),flowers.length),o=new THREE.Object3D();flowers.forEach(([x,y,z,h],i)=>{o.position.set(x,y+h/2,z);o.scale.set(1,h,1);o.updateMatrix();stems.setMatrixAt(i,o.matrix);o.position.y=y+h;o.scale.set(.075,.045,.075);o.updateMatrix();blooms.setMatrixAt(i,o.matrix)});group.add(stems,blooms)}

 const crops=makeCrops(data,details);if(crops)group.add(crops.group);
 historicalExtraProps(data,details,ground,group,wheels);
 addHistoricalTextLabels(data,details,ground,group,labels);
 for(const p of details.historical_places||[]){
  if(!p.name||!p.point)continue;const [x,z]=p.point;if(Math.hypot(x,z)<s*.07)continue;
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=96;const ctx=canvas.getContext('2d');ctx.font='bold 42px Georgia';ctx.textAlign='center';ctx.textBaseline='middle';ctx.strokeStyle='#26352be0';ctx.lineWidth=7;ctx.strokeText(p.name,256,48,490);ctx.fillStyle='#fff9e8';ctx.fillText(p.name,256,48,490);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false,depthWrite:false}));sprite.position.set(x,ground(x,z)+22,z);sprite.scale.set(112,21,1);sprite.renderOrder=12;group.add(sprite);labels.push(sprite)
 }
 let last=-Infinity;
 return {group,update(now,distance=500,target=null){if(now-last<50)return false;last=now;const t=now/1000;for(const w of wheels)w.rotation.z=reduced?0:-t*.75;
  if(smoke){smoke.visible=distance<850;if(smoke.visible){smoke.material.uniforms.time.value=t;smoke.material.uniforms.pixelHeight.value=Math.min(1800,window.innerHeight*(window.devicePixelRatio||1))}}
  if(birds)birds.update(t,distance);
  const cropsChanged=crops?.update(distance,target);
  const animalsChanged=!reduced&&animals.update(t,distance);


  for(const l of labels){l.material.opacity=l.userData.extraMapLabel?1-THREE.MathUtils.smoothstep(distance,Math.max(100,s*.34),Math.max(200,s*.7)):THREE.MathUtils.smoothstep(distance,s*.23,s*.62);l.visible=l.material.opacity>.02}
  return !!(animalsChanged||cropsChanged||wheels.length||smoke?.visible||birds?.group.visible||labels.length);
 },dispose(){group.traverse(o=>{o.geometry?.dispose();o.material?.map?.dispose();o.material?.dispose()});group.removeFromParent()}};
}

/** A small dry-bank shoulder on the existing official DGM; no holes or water excavation. */
/** Fit estimated houses to slopes without altering their plan or LoD2 geometry. */
function fitSlopeBuilding(data,b){
 if(b.type!=='estimated'||b.special_kind||!b.faces?.length)return b;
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
export function historicalTerrainData(data){
 let fitted=data;
 if(data.shore_relief?.length){const h=data.elevation.map(r=>r.slice()),n=h.length;for(const [i,d] of data.shore_relief)if(i>=0&&i<n*n)h[Math.floor(i/n)][i%n]+=d;fitted={...data,elevation:h}}
 return {...fitted,historical:(fitted.historical||[]).map(b=>fitSlopeBuilding(fitted,b))};
}
export function updateTerrain(mesh,data){
 const h=data.elevation,n=h.length,p=mesh.geometry.attributes.position;
 for(let i=0;i<p.count;i++)p.setY(i,h[Math.floor(i/n)][i%n]-data.minElevation);
 p.needsUpdate=true;mesh.geometry.computeVertexNormals();mesh.geometry.computeBoundingSphere();
}
function terrainHeight(data,x,z){
 const h=data.elevation,n=h.length,s=data.size,u=THREE.MathUtils.clamp((x/s+.5)*(n-1),0,n-1),v=THREE.MathUtils.clamp((z/s+.5)*(n-1),0,n-1),i=Math.min(n-2,Math.floor(u)),j=Math.min(n-2,Math.floor(v)),fx=u-i,fz=v-j;
 return fx+fz<=1?h[j][i]+fx*(h[j][i+1]-h[j][i])+fz*(h[j+1][i]-h[j][i]):h[j+1][i+1]+(1-fx)*(h[j+1][i]-h[j+1][i+1])+(1-fz)*(h[j+1][i]-h[j+1][i+1]);
}
/** Illustrative masonry arches follow mapped bridge widths; burial details follow mapped enclosures. */
export function historicalSpecials(data,groundTexture,originalTexture=groundTexture){
 const group=new THREE.Group(),wood=new THREE.MeshStandardMaterial({color:0xffffff,roughness:.96,side:THREE.DoubleSide}),woodSide=new THREE.MeshStandardMaterial({color:0x66513b,roughness:1,side:THREE.DoubleSide}),stone=new THREE.MeshStandardMaterial({color:0x9b9180,roughness:.96,side:THREE.DoubleSide}),oldStone=new THREE.MeshStandardMaterial({color:0xffffff,map:originalTexture,roughness:.97,side:THREE.DoubleSide}),rail=new THREE.MeshStandardMaterial({color:0x66513b,roughness:.96}),grave=new THREE.MeshStandardMaterial({color:0x8e8d80,roughness:1});
 const canvas=document.createElement('canvas');canvas.width=128;canvas.height=64;const ctx=canvas.getContext('2d');ctx.fillStyle='#9a8060';ctx.fillRect(0,0,128,64);for(let y=0;y<64;y+=4){ctx.fillStyle=y%8?'#887052':'#a28a69';ctx.globalAlpha=.35;ctx.fillRect(0,y,128,1)}ctx.globalAlpha=1;ctx.fillStyle='#62513b';ctx.fillRect(0,0,3,64);ctx.fillRect(125,0,3,64);wood.map=new THREE.CanvasTexture(canvas);wood.map.colorSpace=THREE.SRGBColorSpace;wood.map.wrapS=wood.map.wrapT=THREE.RepeatWrapping;
 const elements=[],box=new THREE.BoxGeometry(1,1,1),dummy=new THREE.Object3D();
 function bar(a,b,width,height){const diff=new THREE.Vector3().subVectors(b,a),center=a.clone().add(b).multiplyScalar(.5);elements.push({center,scale:new THREE.Vector3(width,height,diff.length()),q:new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,0,1),diff.normalize())})}
 for(const b of data.bridges||[]){
  if(!b.ring||b.ring.length<3||b.kind==='unknown')continue;
  const axis=b.axis||[1,0],dot=p=>p[0]*axis[0]+p[1]*axis[1],t0=Math.min(...b.ring.map(dot)),t1=Math.max(...b.ring.map(dot)),len=t1-t0;if(len<1)continue;
  const center=b.ring.reduce((a,p)=>[a[0]+p[0]/b.ring.length,a[1]+p[1]/b.ring.length],[0,0]);
  const end=t=>[center[0]+axis[0]*(t-dot(center)),center[1]+axis[1]*(t-dot(center))];
  const e0=end(t0),e1=end(t1),y0=terrainHeight(data,...e0)+.20,y1=terrainHeight(data,...e1)+.20;
  const top=(x,z)=>{const u=THREE.MathUtils.clamp((dot([x,z])-t0)/len,0,1),rise=Math.sin(Math.PI*u)*Math.min(b.kind==='stone'?2.8:.42,len*(b.kind==='stone'?.075:.025));return Math.max(terrainHeight(data,x,z)+.12,y0+(y1-y0)*u+rise)};
  const rings=[b.ring,...(b.holes||[])].map(r=>r.map(([x,z])=>new THREE.Vector2(x,z))),pts=rings.flat(),tri=THREE.ShapeUtils.triangulateShape(rings[0],rings.slice(1)),positions=[],uv=[];
  function vertex(p){positions.push(p.x,top(p.x,p.y)-data.minElevation,p.y);if(b.kind==='wood')uv.push((dot([p.x,p.y])-t0)/.34,(-p.x*axis[1]+p.y*axis[0])/2.0);else uv.push(p.x/data.size+.5,.5-p.y/data.size)}
  // Split long triangles so a subtle raised deck follows the banks instead of being flat.
  function split(a,c,d,depth=0){const lengths=[a.distanceTo(c),c.distanceTo(d),d.distanceTo(a)],mx=Math.max(...lengths);if(mx<=3||depth>=8){vertex(a);vertex(c);vertex(d);return}const k=lengths.indexOf(mx);if(k===0){const m=a.clone().lerp(c,.5);split(a,m,d,depth+1);split(m,c,d,depth+1)}else if(k===1){const m=c.clone().lerp(d,.5);split(a,c,m,depth+1);split(a,m,d,depth+1)}else{const m=d.clone().lerp(a,.5);split(a,c,m,depth+1);split(m,c,d,depth+1)}}
  for(const [a,c,d] of tri)split(pts[a],pts[c],pts[d]);
  if(!positions.length)continue;
  const geom=new THREE.BufferGeometry();geom.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geom.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));geom.computeVertexNormals();const deck=new THREE.Mesh(geom,b.kind==='wood'?wood:b.preserved&&originalTexture?oldStone:stone);deck.castShadow=deck.receiveShadow=true;group.add(deck);
  if(b.kind==='stone')addMasonryBridge(group,data,b,axis,t0,t1,top,stone);
  const sidePositions=[];const thickness=b.kind==='wood'?.24:.42;
  for(const ring of [b.ring,...(b.holes||[])])for(let i=0;i<ring.length;i++){
   const a=ring[i],c=ring[(i+1)%ring.length],span=Math.hypot(c[0]-a[0],c[1]-a[1]);if(span<.06)continue;const n=Math.max(1,Math.ceil(span/1.5)),at=t=>[a[0]+(c[0]-a[0])*t,a[1]+(c[1]-a[1])*t];
   for(let j=0;j<n;j++){const v=at(j/n),w=at((j+1)/n),p=[v[0],top(...v)-data.minElevation,v[1]],q=[w[0],top(...w)-data.minElevation,w[1]],r=[q[0],q[1]-thickness,q[2]],f=[p[0],p[1]-thickness,p[2]];sidePositions.push(...p,...q,...r,...p,...r,...f)}
   if(b.kind==='wood'&&ring===b.ring&&Math.abs(dot(c)-dot(a))/span>.68&&span>.55){
    const steps=Math.max(1,Math.ceil(span/2.1));let prev=null;
    for(let j=0;j<=steps;j++){const v=at(j/steps),y=top(...v)-data.minElevation,p=new THREE.Vector3(v[0],y+.88,v[1]);elements.push({center:new THREE.Vector3(v[0],y+.44,v[1]),scale:new THREE.Vector3(.11,.88,.11),q:new THREE.Quaternion()});if(prev)bar(prev,p,.10,.12);prev=p}
   }
  }
  if(sidePositions.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(sidePositions,3));g.computeVertexNormals();const side=new THREE.Mesh(g,b.kind==='wood'?woodSide:stone);side.castShadow=true;group.add(side)}
 }
 if(elements.length){const mesh=new THREE.InstancedMesh(box,rail,elements.length);elements.forEach((v,i)=>{dummy.position.copy(v.center);dummy.scale.copy(v.scale);dummy.quaternion.copy(v.q);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix)});mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh)}
 addCemeteries(group,data);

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
