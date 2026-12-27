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
 const frameMat=material(0x9a8d7a),glassMat=material(0x474a44),buckets=new Map();
 function append(g,mat){let b=buckets.get(mat);if(!b){b={p:[],uv:[],n:[]};buckets.set(mat,b)}for(const v of g.attributes.position.array)b.p.push(v);for(const v of g.attributes.uv.array)b.uv.push(v);for(const v of g.attributes.normal.array)b.n.push(v);g.dispose()}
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
 items.forEach((b,i)=>{const all=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);let center=all.length?[all.reduce((a,v)=>a+v[0],0)/all.length,all.reduce((a,v)=>a+v[2],0)/all.length]:[0,0];const wall=walls[wallIndex(b,center)];for(const f of b.faces||[]){const g=faceGeometry(f,data.minElevation,data.size);if(!g)continue;append(g,f.kind==='roof'?roof:f.kind==='estimated-roof'?estimated[i%4]:wall);foundation(f,wall);windows(f,center)}});

 for(const [mat,b] of buckets){let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(b.p,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(b.uv,2));g.setAttribute('normal',new THREE.Float32BufferAttribute(b.n,3));const mesh=new THREE.Mesh(g,mat);mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh)}
 return group;
}
