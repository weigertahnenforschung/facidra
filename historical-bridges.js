// Restore bridge decks from mapped crossings, independently of costly image generation.
const ringScanCache=new WeakMap();
function inside(r,x,z){let edges=r;if(r.length>32){let cache=ringScanCache.get(r);if(!cache){let lo=Infinity,hi=-Infinity;for(const p of r){lo=Math.min(lo,p[1]);hi=Math.max(hi,p[1])}const step=Math.max(.5,(hi-lo)/128),bins=Array.from({length:129},()=>[]);for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if(a[1]===b[1])continue;for(let k=Math.floor((Math.min(a[1],b[1])-lo)/step);k<=Math.min(128,Math.floor((Math.max(a[1],b[1])-lo)/step));k++)bins[k].push(a,b)}cache={lo,hi,step,bins};ringScanCache.set(r,cache)}if(z<cache.lo||z>cache.hi)return false;edges=cache.bins[Math.min(128,Math.floor((z-cache.lo)/cache.step))];let hit=false;for(let i=0;i<edges.length;i+=2){const a=edges[i],b=edges[i+1];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])hit=!hit}return hit}let hit=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])hit=!hit}return hit}
export const inRegion=(p,x,z)=>inside(p.ring,x,z)&&!(p.holes||[]).some(r=>inside(r,x,z));
export function regionsIndex(regions=[],cell=24){
 const bins=new Map();for(const p of regions){if(!p.ring||p.ring.length<3)continue;const xs=p.ring.map(v=>v[0]),zs=p.ring.map(v=>v[1]);for(let i=Math.floor(Math.min(...xs)/cell);i<=Math.floor(Math.max(...xs)/cell);i++)for(let j=Math.floor(Math.min(...zs)/cell);j<=Math.floor(Math.max(...zs)/cell);j++){const k=i+':'+j;if(!bins.has(k))bins.set(k,[]);bins.get(k).push(p)}}
 return (x,z)=>(bins.get(Math.floor(x/cell)+':'+Math.floor(z/cell))||[]).find(p=>inRegion(p,x,z));
}
function rect(x,z,ax,az,l,w){return [[-l/2,-w/2],[l/2,-w/2],[l/2,w/2],[-l/2,w/2]].map(([u,v])=>[x+ax*u-az*v,z+az*u+ax*v])}
// Remove raster steps in the surveyed outline, not the bridge's real pier widenings.
function ringArea(r){return Math.abs(r.reduce((a,p,i)=>{const q=r[(i+1)%r.length];return a+p[0]*q[1]-q[0]*p[1]},0))/2}
function normalizeRing(input,tolerance){
 let r=input.filter((p,i)=>!i||Math.hypot(p[0]-input[i-1][0],p[1]-input[i-1][1])>.015);
 if(r.length>3&&Math.hypot(r[0][0]-r.at(-1)[0],r[0][1]-r.at(-1)[1])<.015)r.pop();
 if(r.length<=4)return r;
 let a=0,b=0;for(let i=1;i<r.length;i++)if(r[i][0]<r[a][0])a=i;
 for(let i=0;i<r.length;i++)if(Math.hypot(r[i][0]-r[a][0],r[i][1]-r[a][1])>Math.hypot(r[b][0]-r[a][0],r[b][1]-r[a][1]))b=i;
 const chain=(u,v)=>{const out=[r[u]];while(u!==v){u=(u+1)%r.length;out.push(r[u])}return out};
 function simplify(arr,tol){const keep=new Uint8Array(arr.length);keep[0]=keep[arr.length-1]=1;const stack=[[0,arr.length-1]];while(stack.length){const [i,j]=stack.pop(),p=arr[i],q=arr[j],dx=q[0]-p[0],dz=q[1]-p[1],l=Math.max(1e-9,dx*dx+dz*dz);let best=tol*tol,k=-1;for(let h=i+1;h<j;h++){const x=arr[h][0]-p[0],z=arr[h][1]-p[1],t=Math.max(0,Math.min(1,(x*dx+z*dz)/l)),d=(x-t*dx)**2+(z-t*dz)**2;if(d>best){best=d;k=h}}if(k>=0){keep[k]=1;stack.push([i,k],[k,j])}}return arr.filter((_,i)=>keep[i])}
 const area=ringArea(r);for(const tol of [tolerance,tolerance*.5]){const out=[...simplify(chain(a,b),tol).slice(0,-1),...simplify(chain(b,a),tol).slice(0,-1)];if(out.length>=3&&Math.abs(ringArea(out)-area)<=area*.10)return out}
 return r;
}
// Reconstruct stone decks as a coherent geometric corridor rather than
// retaining individual raster steps. Keep original pier measurements separately.
function fitStoneCourse(shape,ax,az){
 const {u,v,ulo,uhi,l,w}=shape;if(l<1.6||w<.65)return null;
 const n=Math.max(9,Math.min(220,Math.ceil(l/.45))),samples=[];
 for(let i=0;i<n;i++){
  const t=ulo+(i+.5)*l/n,hits=[];
  for(let j=0;j<u.length;j++){const k=(j+1)%u.length,a=u[j],b=u[k];if((a<=t&&b>t)||(b<=t&&a>t))hits.push(v[j]+(v[k]-v[j])*(t-a)/(b-a))}
  hits.sort((a,b)=>a-b);let best=null;
  for(let j=0;j+1<hits.length;j+=2)if(!best||hits[j+1]-hits[j]>best[1]-best[0])best=[hits[j],hits[j+1]];
  if(best&&best[1]-best[0]>.35)samples.push({t,c:(best[0]+best[1])/2,w:best[1]-best[0]});
 }
 if(samples.length<n*.8)return null;
 const quantile=(a,q)=>{const s=a.slice().sort((x,y)=>x-y);return s[Math.floor((s.length-1)*q)]};
 const core=samples.filter(p=>p.t>ulo+l*.08&&p.t<uhi-l*.08);if(core.length<4)return null;
 const base=quantile(core.map(p=>p.w),.40);if(base<.65||base>w)return null;
 const pierSections=[];let run=[];
 const finish=()=>{if(!run.length)return;const t=run.reduce((a,p)=>a+p.t,0)/run.length,peak=Math.max(...run.map(p=>p.w));
  if(t>ulo+Math.max(1.5,base*.4)&&t<uhi-Math.max(1.5,base*.4)&&run.length>=2)pierSections.push({t,half:Math.min(base*.75,Math.max(.65,(run.at(-1).t-run[0].t)/2+.35)),w:peak});run=[]};
 for(const p of samples){if(p.w>base+Math.max(.65,base*.18))run.push(p);else finish()}finish();
 // Robust straight-line fit for straight bridges; smooth centerline for a
 // genuinely curved crossing. Both sides are offsets of the same centerline.
 let centers=samples.map((p,i)=>quantile(samples.slice(Math.max(0,i-2),i+3).map(q=>q.c),.5));
 const tm=samples.reduce((a,p)=>a+p.t,0)/samples.length,cm=centers.reduce((a,c)=>a+c,0)/centers.length;
 let num=0,den=0;for(let i=0;i<samples.length;i++){const d=samples[i].t-tm;num+=d*(centers[i]-cm);den+=d*d}
 const slope=num/Math.max(1e-8,den),line=t=>cm+slope*(t-tm),error=quantile(samples.map((p,i)=>Math.abs(centers[i]-line(p.t))),.90);
 let path;
 if(error<=Math.max(.45,Math.min(.85,base*.12)))path=[[ulo,line(ulo)],[uhi,line(uhi)]];
 else{
  for(let j=0;j<4;j++)centers=centers.map((c,i)=>i===0||i===centers.length-1?c:.25*centers[i-1]+.5*c+.25*centers[i+1]);
  const step=Math.max(1,Math.round(1.1*n/l)),first=samples[0],last=samples.at(-1);
  path=[[ulo,centers[0]]];for(let i=0;i<samples.length;i+=step)path.push([samples[i].t,centers[i]]);
  if(path.at(-1)[0]<last.t)path.push([last.t,centers.at(-1)]);
  path.push([uhi,centers.at(-1)]);
 }
 const world=(t,c)=>[t*ax-c*az,t*az+c*ax],ring=[...path.map(([t,c])=>world(t,c-base/2)),...path.slice().reverse().map(([t,c])=>world(t,c+base/2))];
 return {ring,width:base,landConnections:[world(...path[0]),world(...path.at(-1))],pierSections};
}
function refine(b,roadAt,wetAt){
 const r=b.ring;if(!r||r.length<3)return b;
 let ax=b.axis?.[0],az=b.axis?.[1];if(!Number.isFinite(ax)||!Number.isFinite(az)||Math.hypot(ax,az)<.1){let longest=0;for(let i=0;i<r.length;i++){const a=r[i],q=r[(i+1)%r.length],dx=q[0]-a[0],dz=q[1]-a[1],l=Math.hypot(dx,dz);if(l>longest){longest=l;ax=dx/l;az=dz/l}}}const norm=Math.hypot(ax,az);if(!norm)return b;ax/=norm;az/=norm;
 function bounds(x,z){const u=r.map(p=>p[0]*x+p[1]*z),v=r.map(p=>-p[0]*z+p[1]*x),ulo=Math.min(...u),uhi=Math.max(...u),vlo=Math.min(...v),vhi=Math.max(...v);return {u,v,ulo,uhi,vlo,vhi,l:uhi-ulo,w:vhi-vlo,a:(ulo+uhi)/2,c:(vlo+vhi)/2}}
 let shape=bounds(ax,az),bankAligned=false;
 if(b.kind!=='wood'&&shape.l>.5&&shape.w>.5){
  const angles=[Math.atan2(az,ax)];for(let i=0;i<r.length;i++){const p=r[i],q=r[(i+1)%r.length],l=Math.hypot(q[0]-p[0],q[1]-p[1]);if(l>.5){const t=Math.atan2(q[1]-p[1],q[0]-p[0]);angles.push(t,t+Math.PI/2)}}for(let i=0;i<36;i++)angles.push(i*Math.PI/36);
  const seen=new Set();let best=null;
  for(let t of angles){t=(t%Math.PI+Math.PI)%Math.PI;const key=Math.round(t*180/Math.PI);if(seen.has(key))continue;seen.add(key);const x=Math.cos(t),z=Math.sin(t),s=bounds(x,z);if(s.l<1||s.w<.5)continue;
   const at=(u,v)=>[u*x-v*z,u*z+v*x],end=(sign)=>{let dry=0,road=0,total=0;for(const d of [1,2.7,5.5])for(const q of [-.23,0,.23]){const p=at(s.a+sign*(s.l/2+d),s.c+s.w*q),wet=!!wetAt(...p);dry+=Number(!wet);road+=Number(!wet&&!!roadAt(...p));total++}return {dry:dry/total,road:road/total}},
   side=(sign)=>{let wet=0,total=0;for(const q of [-.28,0,.28])for(const d of [.8,2.4,4.8]){wet+=Number(!!wetAt(...at(s.a+s.l*q,s.c+sign*(s.w/2+d))));total++}return wet/total},
   opening=(u)=>{const hits=[];for(let i=0;i<r.length;i++){const j=(i+1)%r.length,a=s.u[i],b=s.u[j];if((a<=u&&b>u)||(b<=u&&a>u))hits.push(s.v[i]+(s.v[j]-s.v[i])*(u-a)/(b-a))}hits.sort((a,b)=>a-b);let width=0;for(let i=0;i+1<hits.length;i+=2)width=Math.max(width,hits[i+1]-hits[i]);return Math.min(1,width/s.w)};
   const e0=end(-1),e1=end(1),w0=side(-1),w1=side(1),entry=Math.min(opening(s.ulo+s.l*.09),opening(s.uhi-s.l*.09)),wetBoth=Math.min(w0,w1),roadBoth=Math.min(e0.road,e1.road),dryBoth=Math.min(e0.dry,e1.dry);
   if(dryBoth<.44||wetBoth<.22&&roadBoth<.34)continue;
   const score=6.2*wetBoth+2*(w0+w1)+4.8*roadBoth+1.6*(e0.road+e1.road)+3.3*dryBoth+2.6*entry+.20*Math.abs(x*ax+z*az);
   if(!best||score>best.score)best={score,x,z,s};
  }
  if(best){ax=best.x;az=best.z;shape=best.s;bankAligned=true}
 }
 const {l,w,a,c}=shape;
 const area=Math.abs(r.reduce((s,p,i)=>{const q=r[(i+1)%r.length];return s+p[0]*q[1]-q[0]*p[1]},0))/2;
 const inferred=!['wood','stone'].includes(b.kind),kind=inferred?(w>=4.5?'stone':'wood'):b.kind;
 const tolerance=Math.max(.35,Math.min(.85,w*.13)),hasHoles=!!b.holes?.length;
 // A raster rectangle is snapped to its real diagonal axis only when the
 // surveyed perimeter actually agrees. Preserve curved banks and pier bays.
 const rectangle=!hasHoles&&area>=l*w*.90&&shape.u.every((u,i)=>Math.min(u-shape.ulo,shape.uhi-u,shape.v[i]-shape.vlo,shape.vhi-shape.v[i])<=tolerance);
 const course=kind==='stone'&&!hasHoles?fitStoneCourse(shape,ax,az):null;
 const ring=course?.ring||((kind==='wood'||rectangle)?rect(a*ax-c*az,a*az+c*ax,ax,az,l,w):normalizeRing(r,tolerance));
 const u=ring.map(p=>p[0]*ax+p[1]*az),lo=Math.min(...u),hi=Math.max(...u);
 const landConnections=course?.landConnections||[lo,hi].map(t=>[t*ax-c*az,t*az+c*ax]);
 return {...b,kind,axis:[ax,az],length:hi-lo,width:course?.width||w,bankAligned,landConnections,pierSections:course?.pierSections||b.pierSections,estimated_material:inferred||b.estimated_material,holes:kind==='wood'?[]:(b.holes||[]).map(h=>normalizeRing(h,tolerance*.5)),ring};
}
export function updateBridges(data,roads=[],water=[]){
 const roadAt=regionsIndex(roads),wetAt=regionsIndex(water),bridges=(data.bridges||[]).filter(b=>b.ring?.length>=3).map(b=>refine(b,roadAt,wetAt));
 // Search only water-adjacent road points: require water on BOTH sides of a
 // continuous road, so a road merely following a river bank isn't a bridge.
 const seen=new Set(),candidates=[];
 for(const p of water){const r=p.ring||[];for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length],n=Math.max(1,Math.ceil(Math.hypot(b[0]-a[0],b[1]-a[1])/2));for(let j=0;j<=n;j++){const t=j/n,x=a[0]+(b[0]-a[0])*t,z=a[1]+(b[1]-a[1])*t;for(let dx=-2;dx<=2;dx+=2)for(let dz=-2;dz<=2;dz+=2){const u=x+dx,v=z+dz,k=Math.round(u/2)+':'+Math.round(v/2);if(seen.has(k))continue;seen.add(k);if(roadAt(u,v))candidates.push([u,v]);}}}}
 for(const [x,z] of candidates){if(bridges.some(b=>inRegion(b,x,z)||b.ring.some(p=>Math.hypot(p[0]-x,p[1]-z)<4)))continue;
  let best=null;for(let t=0;t<Math.PI;t+=Math.PI/18){const a=Math.cos(t),b=Math.sin(t);if(!roadAt(x+a*4,z+b*4)||!roadAt(x-a*4,z-b*4))continue;
   let w1=0,w2=0;while(w1<8&&roadAt(x-b*(w1+.5),z+a*(w1+.5)))w1+=.5;while(w2<8&&roadAt(x+b*(w2+.5),z-a*(w2+.5)))w2+=.5;
   if(w1+w2<1.4||w1+w2>13)continue;const wet=(u,v)=>[1,2.5].some(d=>wetAt(u-b*(w1+d),v+a*(w1+d)))&&[1,2.5].some(d=>wetAt(u+b*(w2+d),v-a*(w2+d)));
   if(!wet(x,z))continue;let l1=0,l2=0;while(l1<45&&roadAt(x+a*(l1+1),z+b*(l1+1))&&wet(x+a*l1,z+b*l1))l1++;while(l2<45&&roadAt(x-a*(l2+1),z-b*(l2+1))&&wet(x-a*l2,z-b*l2))l2++;
   const len=l1+l2;if(len<3||len>85)continue;const score=len/(w1+w2);if(!best||score>best.score)best={score,a,b,l1,l2,w1,w2};
  }
  if(best){const {a,b,l1,l2,w1,w2}=best,l=l1+l2+2,w=w1+w2,xx=x+a*(l1-l2)/2-b*(w1-w2)/2,zz=z+b*(l1-l2)/2+a*(w1-w2)/2;bridges.push({ring:rect(xx,zz,a,b,l,w),holes:[],kind:w>=4.5?'stone':'wood',axis:[a,b],length:l,width:w,estimated_material:true,inferred_crossing:true,preserved:false})}
  if(bridges.length>=150)break;
 }
 // Sample the smaller deck against the accepted footprint to catch offset duplicates.
 const accepted=[];
 for(const bridge of bridges){
  const duplicate=accepted.some(other=>{
   const [small,large]=bridge.length*bridge.width<other.length*other.width?[bridge,other]:[other,bridge];
   const center=small.ring.reduce((c,p)=>[c[0]+p[0]/small.ring.length,c[1]+p[1]/small.ring.length],[0,0]);
   const [ax,az]=small.axis;let overlap=0,total=0;
   for(let i=-2;i<=2;i++)for(let j=-1;j<=1;j++){
    const u=i*.2*small.length,v=j*.32*small.width;
    const x=center[0]+ax*u-az*v,z=center[1]+az*u+ax*v;
    if(inRegion(small,x,z)){total++;if(inRegion(large,x,z))overlap++}
   }
   return total>0&&overlap/total>.44
  });
  if(!duplicate)accepted.push(bridge)
 }
 return accepted;
}
