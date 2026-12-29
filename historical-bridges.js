// Restore bridge decks from mapped crossings, independently of costly image generation.
const ringScanCache=new WeakMap();
function inside(r,x,z){let edges=r;if(r.length>32){let cache=ringScanCache.get(r);if(!cache){let lo=Infinity,hi=-Infinity;for(const p of r){lo=Math.min(lo,p[1]);hi=Math.max(hi,p[1])}const step=Math.max(.5,(hi-lo)/128),bins=Array.from({length:129},()=>[]);for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if(a[1]===b[1])continue;for(let k=Math.floor((Math.min(a[1],b[1])-lo)/step);k<=Math.min(128,Math.floor((Math.max(a[1],b[1])-lo)/step));k++)bins[k].push(a,b)}cache={lo,hi,step,bins};ringScanCache.set(r,cache)}if(z<cache.lo||z>cache.hi)return false;edges=cache.bins[Math.min(128,Math.floor((z-cache.lo)/cache.step))];let hit=false;for(let i=0;i<edges.length;i+=2){const a=edges[i],b=edges[i+1];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])hit=!hit}return hit}let hit=false;for(let i=0,j=r.length-1;i<r.length;j=i++){const a=r[i],b=r[j];if((a[1]>z)!==(b[1]>z)&&x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0])hit=!hit}return hit}
export const inRegion=(p,x,z)=>inside(p.ring,x,z)&&!(p.holes||[]).some(r=>inside(r,x,z));
export function regionsIndex(regions=[],cell=24){
 const bins=new Map();for(const p of regions){if(!p.ring||p.ring.length<3)continue;const xs=p.ring.map(v=>v[0]),zs=p.ring.map(v=>v[1]);for(let i=Math.floor(Math.min(...xs)/cell);i<=Math.floor(Math.max(...xs)/cell);i++)for(let j=Math.floor(Math.min(...zs)/cell);j<=Math.floor(Math.max(...zs)/cell);j++){const k=i+':'+j;if(!bins.has(k))bins.set(k,[]);bins.get(k).push(p)}}
 return (x,z)=>(bins.get(Math.floor(x/cell)+':'+Math.floor(z/cell))||[]).find(p=>inRegion(p,x,z));
}
function rect(x,z,ax,az,l,w){return [[-l/2,-w/2],[l/2,-w/2],[l/2,w/2],[-l/2,w/2]].map(([u,v])=>[x+ax*u-az*v,z+az*u+ax*v])}
function refine(b){
 const r=b.ring;if(!r||r.length<3)return b;
 let ax=b.axis?.[0],az=b.axis?.[1];if(!Number.isFinite(ax)||!Number.isFinite(az)||Math.hypot(ax,az)<.1){let longest=0;for(let i=0;i<r.length;i++)for(let j=i+1;j<r.length;j++){const dx=r[j][0]-r[i][0],dz=r[j][1]-r[i][1],l=Math.hypot(dx,dz);if(l>longest){longest=l;ax=dx/l;az=dz/l}}}const norm=Math.hypot(ax,az);if(!norm)return b;ax/=norm;az/=norm;
 const u=r.map(p=>p[0]*ax+p[1]*az),v=r.map(p=>-p[0]*az+p[1]*ax),l=Math.max(...u)-Math.min(...u),w=Math.max(...v)-Math.min(...v),a=(Math.max(...u)+Math.min(...u))/2,c=(Math.max(...v)+Math.min(...v))/2;
 const area=Math.abs(r.reduce((s,p,i)=>{const q=r[(i+1)%r.length];return s+p[0]*q[1]-q[0]*p[1]},0))/2;
 const inferred=!['wood','stone'].includes(b.kind),kind=inferred?(w>=4.5?'stone':'wood'):b.kind;
 return {...b,kind,axis:[ax,az],length:l,width:w,estimated_material:inferred||b.estimated_material,holes:kind==='wood'?[]:b.holes,ring:kind==='wood'||area/(l*w)>.64&&!(b.holes||[]).length?rect(a*ax-c*az,a*az+c*ax,ax,az,l,w):r};
}
export function updateBridges(data,roads=[],water=[]){
 const bridges=(data.bridges||[]).filter(b=>b.ring?.length>=3).map(refine),roadAt=regionsIndex(roads),wetAt=regionsIndex(water);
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
