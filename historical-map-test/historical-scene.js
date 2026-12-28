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
 // Seal only exposed roof edges that have no matching wall. Keep real
 // LoD2 facades/towers and roofless ruins; do not extrude every roof face.
 function closeMissingWalls(b,mat,renderedWalls){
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
  for(const edge of edges){const {a,q,f}=edge,len=Math.hypot(q[0]-a[0],q[2]-a[2]),n=Math.max(1,Math.ceil(len/1.5));const at=t=>a.map((v,i)=>v+(q[i]-v)*t);
   for(let i=0;i<n;i++){const p=at(i/n),v=at((i+1)/n),m=at((i+.5)/n),[x,y,z]=m;
    // Internal roof seams (including split gables) do not need walls.
    if(edges.some(e=>{if(e.f===f)return false;const t=nearLine(e.a,e.q,x,z,.12);return t!==null&&Math.abs(e.a[1]+(e.q[1]-e.a[1])*t-y)<.25}))continue;
    if(wallTop(x,z,y)>=y-.35)continue;
    const bp=Math.max(roofBelow(p[0],p[2],p[1],f),wallTop(p[0],p[2],p[1])),bv=Math.max(roofBelow(v[0],v[2],v[1],f),wallTop(v[0],v[2],v[1]));if(p[1]-bp<.2&&v[1]-bv<.2)continue;
    const g=faceGeometry({rings:[[p,v,[v[0],bv,v[2]],[p[0],bp,p[2]]]]},data.minElevation,data.size);if(g)append(g,mat);
   }
  }
 }
 function wallIndex(b,center){let hash=2166136261;for(const c of String(b.id)+'@'+center.map(v=>v.toFixed(2)).join(',')){hash=Math.imul(hash^c.charCodeAt(0),16777619)}return (hash>>>0)%walls.length}
 items.forEach((b,i)=>{buildingIndex=i;const all=(b.faces||[]).flatMap(f=>f.rings?.[0]||[]);let center=all.length?[all.reduce((a,v)=>a+v[0],0)/all.length,all.reduce((a,v)=>a+v[2],0)/all.length]:[0,0];const wall=walls[wallIndex(b,center)],renderedWalls=[];for(const f of b.faces||[]){const g=faceGeometry(f,data.minElevation,data.size);if(!g)continue;if(f.kind==='wall')renderedWalls.push(f);append(g,f.kind==='roof'?roof:f.kind==='estimated-roof'?estimated[i%4]:wall);foundation(f,wall);windows(f,center)}closeMissingWalls(b,wall,renderedWalls)});

 for(const [mat,b] of buckets){let g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(b.p,3));g.setAttribute('uv',new THREE.Float32BufferAttribute(b.uv,2));g.setAttribute('normal',new THREE.Float32BufferAttribute(b.n,3));const mesh=new THREE.Mesh(g,mat);mesh.castShadow=true;mesh.receiveShadow=true;mesh.userData.pickRanges=b.ranges;group.add(mesh)}
 return group;
}


// Selection keeps batched building meshes and their shadow performance intact.
export function installBuildingPicker({renderer,camera,scene,data,getGroup,ground,container,details=null,onChange=()=>{},isHistorical=()=>true,rayForNDC=null}){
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
 function rebuildFences(){
  if(fences){scene.remove(fences);fences.geometry.dispose();fences.material.dispose();fences=null}
  const vertices=[],seen=new Set();let segments=0;
  function quad(a,b,c,d){vertices.push(...a,...b,...c,...a,...c,...d)}
  function rail(a,b,low,high){quad([a[0],a[1]+low,a[2]],[b[0],b[1]+low,b[2]],[b[0],b[1]+high,b[2]],[a[0],a[1]+high,a[2]])}
  for(const p of details?.parcels||[]){
   if(p.land_use!=='garden'||p.clipped||p.area_m2<8||p.area_m2>3500)continue;
   const r=p.fence_ring||p.ring;if(!r||r.length<3)continue;
   for(let i=0;i<r.length;i++){
    const a=r[i],b=r[(i+1)%r.length],len=Math.hypot(b[0]-a[0],b[1]-a[1]);if(len<.2)continue;
    const ka=a.map(v=>Math.round(v*2)).join(','),kb=b.map(v=>Math.round(v*2)).join(','),key=[ka,kb].sort().join('/');
    if(seen.has(key))continue;seen.add(key);
    const n=Math.max(1,Math.ceil(len/2.5));const at=t=>{const x=a[0]+(b[0]-a[0])*t,z=a[1]+(b[1]-a[1])*t;return [x,height(x,z),z]};
    for(let j=0;j<n&&segments<7000;j++,segments++){
     const v=at(j/n),w=at((j+1)/n);rail(v,w,.48,.66);rail(v,w,.9,1.08);
     // A pair of crossed post faces remains readable at oblique angles.
     rail([v[0]-.10,v[1],v[2]],[v[0]+.10,v[1],v[2]],0,1.18);
     rail([v[0],v[1],v[2]-.10],[v[0],v[1],v[2]+.10],0,1.18);
    }
    if(segments>=7000)break;
   }
   if(segments>=7000)break;
  }
  if(vertices.length){const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));g.computeVertexNormals();fences=new THREE.Mesh(g,new THREE.MeshStandardMaterial({color:0x74604b,roughness:1,side:THREE.DoubleSide}));fences.receiveShadow=true;fences.visible=isHistorical();scene.add(fences)}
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
  const buildingKind=(d?.special_kind||b.special_kind)==='cemetery_chapel'?'Friedhofskapelle':(d?.special_kind||b.special_kind)==='church'?'Kirche': ['watermill','mill'].includes(d?.historical_object?.kind)?'Mühle':d?.historical_object?.kind==='church'||d?.modern_kind==='church'?'Kirche / Kapelle':d?.modern_kind==='castle'?'Burg / Schloss':isHistorical()?'Historisches Gebäude':'Heutiges Gebäude';
  title((d?.special_kind||b.special_kind)==='cemetery_chapel'?'Friedhofskapelle':d?.historical_name||d?.modern_name|| ((d?.special_kind||b.special_kind)==='church'?buildingKind:d?.number?'Haus '+d.number:buildingKind));
  if(d?.historical_name||d?.modern_name){row('Art',buildingKind);if(d.historical_name)row('Historischer Kartenname',d.historical_name);if(d.modern_name)row('Heutiger Name (OSM)',d.modern_name);if(d.number)row('Hausnummer',String(d.number));}
  row('Grundfläche',format(d?.area_m2??area(b)));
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
 function selectParcel(i){clear();const p=details?.parcels?.[i];if(!p)return;selected={kind:'parcel',i};plotsList.value=String(i);plotOutline(p,0xffd24b);title(p.historical_name||p.modern_name||landLabel(p));if(p.historical_name||p.modern_name)row('Art',landLabel(p));if(p.historical_name)row('Historischer Kartenname',p.historical_name);if(p.modern_name)row('Heutiger Name (OSM)',p.modern_name);if(p.number&&!p.ownership_excluded)row('Flurnummer',String(p.number));if(p.land_use==='garden')row('Zaun','Veranschaulichung, historisch nicht belegt');row('Grundfläche',format(p.area_m2)+(p.clipped?' (nur Ausschnitt)':''));if(p.boundary_uncertain)row('Grenze','Unsicher / teilweise rekonstruiert');if(p.ownership_excluded||['road','water','cemetery'].includes(p.land_use)){onChange();return}const matches=(details?.buildings||[]).map((b,j)=>[b,j]).filter(([b])=>b.number&&normNumber(b.number)===normNumber(p.number));row('Hausbezug',matches.length?'Haus '+p.number+' (Nummernübereinstimmung)':p.house_number?'Gelesener Verweis auf Haus '+p.house_number:'Nicht belegt');if(matches.length===1){const btn=document.createElement('button');btn.textContent='Zu Haus '+matches[0][0].number;btn.onclick=()=>selectHouse(matches[0][1]);btn.style.marginTop='8px';panel.append(btn)}if(p.evidence)row('Gelesener Hinweis',p.evidence);onChange()}
 function contains(r,x,z){let c=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])c=!c}return c}
 canvas.addEventListener('pointerdown',e=>{pointers.add(e.pointerId);if(pointers.size===1&&e.button===0){down=[e.clientX,e.clientY,e.pointerId];moved=false}else moved=true},{signal:events.signal});
 canvas.addEventListener('pointermove',e=>{if(down&&Math.hypot(e.clientX-down[0],e.clientY-down[1])>7)moved=true},{signal:events.signal});
 canvas.addEventListener('pointercancel',e=>{pointers.delete(e.pointerId);down=null},{signal:events.signal});
 canvas.addEventListener('pointerup',e=>{
  pointers.delete(e.pointerId);if(!down||moved||down[2]!==e.pointerId||e.button!==0){down=null;return}down=null;
  const box=canvas.getBoundingClientRect();mouse.set((e.clientX-box.left)/box.width*2-1,-(e.clientY-box.top)/box.height*2+1);if(rayForNDC)rayForNDC(ray,mouse);else ray.setFromCamera(mouse,camera);
  if(cadastral.visible&&isHistorical()){const label=ray.intersectObjects(cadastral.children.filter(o=>o.isSprite),false)[0];if(label){selectHouse(label.object.userData.houseIndex);return}}
  const group=getGroup(),hit=group&&ray.intersectObjects(group.children,false)[0],land=ground&&ray.intersectObject(ground,false)[0];
  if(hit&&(!land||hit.distance<=land.distance+.05)){const ranges=hit.object.userData.pickRanges||[];let lo=0,hi=ranges.length-1;while(lo<=hi){const m=(lo+hi)>>1,r=ranges[m];if(hit.faceIndex<r.start)hi=m-1;else if(hit.faceIndex>=r.end)lo=m+1;else{selectHouse(r.index);return}}}
  if(land&&isHistorical()){const {x,z}=land.point;const overBridge=(data.bridges||[]).find(b=>contains(b.ring,x,z)&&!(b.holes||[]).some(r=>contains(r,x,z)));if(overBridge){clear();title(overBridge.kind==='wood'?'Holzbrücke':overBridge.kind==='stone'?'Steinbrücke':'Historische Brücke');row('Grundriss','Aus der Uraufnahme erkannt');row('Material',overBridge.kind==='unknown'?'Nicht eindeutig':overBridge.kind==='wood'?'Holz (KI-Zuordnung)':'Stein (KI-Zuordnung)');if(overBridge.kind!=='unknown')row('Aufbau',overBridge.preserved?'Heutige übereinstimmende Textur erhalten; Höhe modelliert':'Prozedural rekonstruiert');onChange();return}let best=-1,min=Infinity;(details?.parcels||[]).forEach((p,i)=>{if(p.area_m2<min&&contains(p.ring,x,z)&&!(p.holes||[]).some(h=>contains(h,x,z))&&!(p.holes||[]).some(r=>contains(r,x,z))){best=i;min=p.area_m2}});if(best>=0){selectParcel(best);return}const burial=(data.cemeteries||[]).find(c=>contains(c.ring,x,z)&&!(c.holes||[]).some(r=>contains(r,x,z)));if(burial){clear();title('Friedhof');row('Nachweis','Gräberzeichen auf der historischen Karte (KI-Erkennung)');row('Darstellung',burial.modern_match?'Heutige Fläche stimmt räumlich überein':'Grabzeichen nur illustrative Rekonstruktion');onChange();return}}
  clear();
 },{signal:events.signal});
 return {clear,selectHouse,selectParcel,updateMode,dispose(){events.abort();clear();panel.remove();toolbar.remove();overlay.removeFromParent();cadastral.removeFromParent();fences?.removeFromParent()},setDetails(value){details=value;rebuildFences();refreshCadastre();if(selected?.kind==='house')selectHouse(selected.i);else if(selected?.kind==='parcel')selectParcel(selected.i)}};

}
// Published revisions without details.json can still show the old footprint/match attributes.
export function legacyBuildingDetails(data,vectors){
 const index=new Map();for(const f of vectors.features||[]){const p=f.properties;if(p?.class!=='building'||!p.id)continue;const key=String(p.matched?p.modern_id:p.id);const old=index.get(key);index.set(key,{area_m2:(old?.area_m2||0)+(p.area_m2||0),modern_match:!!p.matched})}
 return {buildings:data.historical.map(b=>index.get(String(b.id))||{}),parcels:[]};
}


/** Lightweight, explicitly illustrative historical details, in one instanced batch. */
export function historicalLife(data,details={}){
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
  const nonResidential=!!b.special_kind||!!d.special_kind||b.type==='ruin'||['church','castle'].includes(obj?.kind)||['church','castle'].includes(d.modern_kind)||(data.castle&&Math.hypot(center.x-data.castle[0],center.z-data.castle[1])<65);
  if(!nonResidential&&area>=9){
   const triangles=[];
   for(const f of faces){const g=faceGeometry(f,data.minElevation,s);if(!g)continue;const a=g.attributes.position;for(let j=0;j<a.count;j+=3){const p=new THREE.Vector3().fromBufferAttribute(a,j),q=new THREE.Vector3().fromBufferAttribute(a,j+1),r=new THREE.Vector3().fromBufferAttribute(a,j+2),area=Math.abs((q.x-p.x)*(r.z-p.z)-(q.z-p.z)*(r.x-p.x))/2;if(area>.8)triangles.push({p:p.add(q).add(r).multiplyScalar(1/3),area})}g.dispose()}
   triangles.sort((a,b)=>b.area-a.area);
   const spots=[],count=area>260?3:area>110?2:1;
   for(const t of triangles){if(spots.length>=count)break;if(spots.some(p=>p.distanceTo(t.p)<3))continue;spots.push(t.p)}
   for(const p of spots){const h=.95+(i%4)*.12;chimneys.push({x:p.x,y:p.y+h*.15,z:p.z,h});smokePoints.push(new THREE.Vector3(p.x,p.y+h*.8,p.z))}
  }
  if(d.waterwheel){const a=d.waterwheel.wall,c=d.waterwheel.water;let dx=c[0]-a[0],dz=c[1]-a[1];if(Math.hypot(dx,dz)<.1){dx=a[0]-center.x;dz=a[1]-center.z}const len=Math.hypot(dx,dz);if(len<.1)continue;dx/=len;dz/=len;
   const wheel=new THREE.Group(),spin=new THREE.Group();wheel.add(spin);wheel.position.set(a[0]+dx*.8,Math.max(ground(a[0],a[1]),ground(c[0],c[1]))+1.35,a[1]+dz*.8);wheel.rotation.y=Math.atan2(dx,dz);
   const radius=1.5;for(const z of [-.30,.30]){const rim=new THREE.Mesh(new THREE.TorusGeometry(radius,.105,5,20),wood);rim.position.z=z;spin.add(rim)}
   for(let j=0;j<10;j++){const t=j*Math.PI/5;const blade=new THREE.Mesh(cube,wood);blade.scale.set(.14,1.42,.66);blade.position.set(Math.sin(t)*.75,Math.cos(t)*.75,0);blade.rotation.z=-t;spin.add(blade);const paddle=new THREE.Mesh(cube,wood);paddle.scale.set(.42,.12,.76);paddle.position.set(Math.sin(t)*1.46,Math.cos(t)*1.46,0);paddle.rotation.z=-t;spin.add(paddle)}
   group.add(wheel);wheels.push(spin);
  }
 }
 if(chimneys.length){const body=new THREE.InstancedMesh(cube,brick,chimneys.length),top=new THREE.InstancedMesh(cube,cap,chimneys.length);chimneys.forEach((v,i)=>{dummy.position.set(v.x,v.y,v.z);dummy.scale.set(.58,v.h,.58);dummy.updateMatrix();body.setMatrixAt(i,dummy.matrix);dummy.position.y=v.y+v.h/2;dummy.scale.set(.73,.15,.73);dummy.updateMatrix();top.setMatrixAt(i,dummy.matrix)});body.castShadow=top.castShadow=true;group.add(body,top)}
 let smoke=null;const smokeGeo=new THREE.SphereGeometry(1,5,4);
 if(smokePoints.length&&!reduced){smoke=new THREE.InstancedMesh(smokeGeo,new THREE.MeshBasicMaterial({color:0xd9d8d0,transparent:true,opacity:.10,depthWrite:false}),smokePoints.length*3);smoke.frustumCulled=false;group.add(smoke)}
 for(const p of details.historical_places||[]){
  if(!p.name||!p.point)continue;const [x,z]=p.point;if(Math.hypot(x,z)<s*.07)continue;
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=96;const ctx=canvas.getContext('2d');ctx.font='bold 42px Georgia';ctx.textAlign='center';ctx.textBaseline='middle';ctx.strokeStyle='#26352be0';ctx.lineWidth=7;ctx.strokeText(p.name,256,48,490);ctx.fillStyle='#fff9e8';ctx.fillText(p.name,256,48,490);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,transparent:true,depthTest:false,depthWrite:false}));sprite.position.set(x,ground(x,z)+22,z);sprite.scale.set(112,21,1);sprite.renderOrder=12;group.add(sprite);labels.push(sprite)
 }
 let last=-Infinity;
 return {group,update(now,distance=500){if(now-last<75)return false;last=now;const t=now/1000;for(const w of wheels)w.rotation.z=reduced?0:-t*.75;
  if(smoke){smoke.visible=distance<1000; if(smoke.visible){smokePoints.forEach((p,i)=>{for(let j=0;j<3;j++){const f=(t*.24+j/3+i*.618)%1;dummy.position.set(p.x+f*2.6,p.y+f*5,p.z+Math.sin(i+f*2)*f*.7);dummy.scale.setScalar((.35+f*.9)*(1-f*.65));dummy.updateMatrix();smoke.setMatrixAt(i*3+j,dummy.matrix)}});smoke.instanceMatrix.needsUpdate=true}}
  for(const l of labels){l.material.opacity=THREE.MathUtils.smoothstep(distance,s*.23,s*.62);l.visible=l.material.opacity>.02}
  return !!(wheels.length||smoke?.visible||labels.length);
 },dispose(){group.traverse(o=>{o.geometry?.dispose();o.material?.map?.dispose();o.material?.dispose()});group.removeFromParent()}};
}

/** A small dry-bank shoulder on the existing official DGM; no holes or water excavation. */
export function historicalTerrainData(data){
 if(!data.shore_relief?.length)return data;
 const h=data.elevation.map(r=>r.slice()),n=h.length;
 for(const [i,d] of data.shore_relief)if(i>=0&&i<n*n)h[Math.floor(i/n)][i%n]+=d;
 return {...data,elevation:h};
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
/** Bridge decks follow the recognized footprint. No invented masonry arches. */
export function historicalSpecials(data,groundTexture){
 const group=new THREE.Group(),wood=new THREE.MeshStandardMaterial({color:0xffffff,roughness:.96,side:THREE.DoubleSide}),woodSide=new THREE.MeshStandardMaterial({color:0x66513b,roughness:1,side:THREE.DoubleSide}),stone=new THREE.MeshStandardMaterial({color:0x9b9180,roughness:.96,side:THREE.DoubleSide}),oldStone=new THREE.MeshStandardMaterial({color:0xffffff,map:groundTexture,roughness:.97,side:THREE.DoubleSide}),rail=new THREE.MeshStandardMaterial({color:0x66513b,roughness:.96}),grave=new THREE.MeshStandardMaterial({color:0x8e8d80,roughness:1});
 const canvas=document.createElement('canvas');canvas.width=128;canvas.height=64;const ctx=canvas.getContext('2d');ctx.fillStyle='#9a8060';ctx.fillRect(0,0,128,64);for(let y=0;y<64;y+=4){ctx.fillStyle=y%8?'#887052':'#a28a69';ctx.globalAlpha=.35;ctx.fillRect(0,y,128,1)}ctx.globalAlpha=1;ctx.fillStyle='#62513b';ctx.fillRect(0,0,3,64);ctx.fillRect(125,0,3,64);wood.map=new THREE.CanvasTexture(canvas);wood.map.colorSpace=THREE.SRGBColorSpace;wood.map.wrapS=wood.map.wrapT=THREE.RepeatWrapping;
 const elements=[],graves=[],box=new THREE.BoxGeometry(1,1,1),dummy=new THREE.Object3D();
 function bar(a,b,width,height){const diff=new THREE.Vector3().subVectors(b,a),center=a.clone().add(b).multiplyScalar(.5);elements.push({center,scale:new THREE.Vector3(width,height,diff.length()),q:new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,0,1),diff.normalize())})}
 for(const b of data.bridges||[]){
  if(!b.ring||b.ring.length<3||b.kind==='unknown')continue;
  const axis=b.axis||[1,0],dot=p=>p[0]*axis[0]+p[1]*axis[1],t0=Math.min(...b.ring.map(dot)),t1=Math.max(...b.ring.map(dot)),len=t1-t0;if(len<1)continue;
  const center=b.ring.reduce((a,p)=>[a[0]+p[0]/b.ring.length,a[1]+p[1]/b.ring.length],[0,0]);
  const end=t=>[center[0]+axis[0]*(t-dot(center)),center[1]+axis[1]*(t-dot(center))];
  const e0=end(t0),e1=end(t1),y0=terrainHeight(data,...e0)+.16,y1=terrainHeight(data,...e1)+.16;
  const top=(x,z)=>{const u=THREE.MathUtils.clamp((dot([x,z])-t0)/len,0,1),rise=Math.sin(Math.PI*u)*Math.min(b.kind==='stone'?.65:.42,len*.025);return Math.max(terrainHeight(data,x,z)+.12,y0+(y1-y0)*u+rise)};
  const rings=[b.ring,...(b.holes||[])].map(r=>r.map(([x,z])=>new THREE.Vector2(x,z))),pts=rings.flat(),tri=THREE.ShapeUtils.triangulateShape(rings[0],rings.slice(1)),positions=[],uv=[];
  function vertex(p){positions.push(p.x,top(p.x,p.y)-data.minElevation,p.y);if(b.kind==='wood')uv.push((dot([p.x,p.y])-t0)/.34,(-p.x*axis[1]+p.y*axis[0])/2.0);else uv.push(p.x/data.size+.5,.5-p.y/data.size)}
  // Split long triangles so a subtle raised deck follows the banks instead of being flat.
  function split(a,c,d,depth=0){const lengths=[a.distanceTo(c),c.distanceTo(d),d.distanceTo(a)],mx=Math.max(...lengths);if(mx<=3||depth>=8){vertex(a);vertex(c);vertex(d);return}const k=lengths.indexOf(mx);if(k===0){const m=a.clone().lerp(c,.5);split(a,m,d,depth+1);split(m,c,d,depth+1)}else if(k===1){const m=c.clone().lerp(d,.5);split(a,c,m,depth+1);split(a,m,d,depth+1)}else{const m=d.clone().lerp(a,.5);split(a,c,m,depth+1);split(m,c,d,depth+1)}}
  for(const [a,c,d] of tri)split(pts[a],pts[c],pts[d]);
  if(!positions.length)continue;
  const geom=new THREE.BufferGeometry();geom.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));geom.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));geom.computeVertexNormals();const deck=new THREE.Mesh(geom,b.kind==='wood'?wood:b.preserved&&groundTexture?oldStone:stone);deck.castShadow=deck.receiveShadow=true;group.add(deck);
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
 for(const c of data.cemeteries||[])for(const [x,z] of c.grave_markers||[]){const y=terrainHeight(data,x,z)-data.minElevation;graves.push({center:new THREE.Vector3(x,y+.32,z),scale:new THREE.Vector3(.10,.64,.12),q:new THREE.Quaternion()},{center:new THREE.Vector3(x,y+.45,z),scale:new THREE.Vector3(.39,.10,.12),q:new THREE.Quaternion()})}
 for(const [items,mat] of [[elements,rail],[graves,grave]])if(items.length){const mesh=new THREE.InstancedMesh(box,mat,items.length);items.forEach((v,i)=>{dummy.position.copy(v.center);dummy.scale.copy(v.scale);dummy.quaternion.copy(v.q);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix)});mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh)}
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
