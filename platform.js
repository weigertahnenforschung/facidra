/* Public, read-only platform presentation. The design homepage remains independent. */
const $=id=>document.getElementById(id);
// Public catalogue: only completed and uploaded reconstructions are registered.
const base='https://iehjmgwvdocbtawulduc.supabase.co';
const publishable="sb_publishable_krLS1BuT7zB0Wtnp3oi_ag_dEirx76E";
let catalogue;
function getHistoricalPlaces(){
 if(!catalogue)catalogue=fetch(base+'/rest/v1/historical_places?select=slug,name,year,longitude,latitude,size_m,revision&order=name',{headers:{apikey:publishable},cache:'no-store',signal:AbortSignal.timeout?.(6000)}).then(r=>{if(!r.ok)throw Error('Historical catalogue unavailable');return r.json()}).catch(e=>{catalogue=null;throw e});
 return catalogue;
}
function placeAsset(row,file){return base+'/storage/v1/object/public/historical-places/'+encodeURIComponent(row.slug)+'/'+encodeURIComponent(row.revision)+'/'+file}

function updateStartLinks(){
  const signedIn=window.facidraHasStoredSession?.()===true;
  document.querySelectorAll('[data-start]').forEach(a=>a.href=signedIn?'main.html':'guest.html');
  document.querySelectorAll('[data-account]').forEach(a=>a.href=signedIn?'main.html':'login.html');
}
updateStartLinks();
addEventListener('pageshow',updateStartLinks);
addEventListener('storage',updateStartLinks);
$('footer-year').textContent=new Date().getFullYear();

const journey=document.querySelector('.journey'),stage=document.querySelector('.story-stage'),steps=[...document.querySelectorAll('.story-step')],visuals=new Map(steps.map(step=>[step.dataset.story,step.querySelector('.story-visual')]));
const nav=[...document.querySelectorAll('.chapter-nav a')],desktop=matchMedia('(min-width:901px)'),reduce=matchMedia('(prefers-reduced-motion: reduce)');
let current='',scheduled=false;
function setActive(key){
  if(key===current)return;
  current=key;
  for(const [id,visual] of visuals){
    const active=id===key;
    visual.classList.toggle('is-current',active);
    if(journey.classList.contains('is-sticky')){visual.inert=!active;visual.setAttribute('aria-hidden',String(!active))}
    else{visual.inert=false;visual.removeAttribute('aria-hidden')}
  }
  const linkKey=key==='designs'?'photos':key;
  for(const link of nav){const active=link.hash==='#'+linkKey;link.classList.toggle('is-current',active);if(active)link.setAttribute('aria-current','location');else link.removeAttribute('aria-current')}
}
function syncScroll(){
  scheduled=false;
  const target=window.innerHeight*.52;
  let active=steps[0];
  for(const step of steps){if(step.getBoundingClientRect().top<=target)active=step;}
  setActive(active.dataset.story);
}
function schedule(){if(!scheduled){scheduled=true;requestAnimationFrame(syncScroll)}}
function syncLayout(){
  const sticky=desktop.matches&&!reduce.matches;
  journey.classList.toggle('is-sticky',sticky);
  if(sticky){stage.hidden=false;for(const visual of visuals.values())stage.append(visual)}
  else{for(const step of steps)step.append(visuals.get(step.dataset.story));stage.hidden=true}
  current='';syncScroll();
}
desktop.addEventListener('change',syncLayout);reduce.addEventListener('change',syncLayout);
addEventListener('scroll',schedule,{passive:true});addEventListener('resize',schedule,{passive:true});
syncLayout();
function whenVisible(el,fn){
  if(!('IntersectionObserver' in window)){fn();return}
  const observer=new IntersectionObserver(entries=>{
    if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();fn()}
  },{rootMargin:'220px'});
  observer.observe(el);
}

async function loadHistorical(){
  const container=$('historical-previews'),status=$('historical-status');
  try{
    const rows=await getHistoricalPlaces();
    if(!Array.isArray(rows)||!rows.length){status.textContent='See the historical gallery for published reconstructions.';return}
    const priority=row=>/kallmünz/i.test(row.name)?0:/hohenfels/i.test(row.name)?1:2;
    const available=[...rows].sort((a,b)=>priority(a)-priority(b)||String(a.name).localeCompare(String(b.name))).slice(0,2);
    for(const row of available){
      const a=document.createElement('a');a.className='place-card';a.href='historical-view.html?place='+encodeURIComponent(row.slug);
      const img=document.createElement('img');img.alt='Historical 3D model preview of '+row.name;img.loading='lazy';img.decoding='async';img.width=800;img.height=450;
      img.addEventListener('error',()=>img.remove(),{once:true});
      const caption=document.createElement('div');caption.className='place-caption';
      const copy=document.createElement('span'),name=document.createElement('strong'),year=document.createElement('small'),arrow=document.createElement('span');
      name.textContent=row.name;year.textContent='Around '+row.year+' · 3D reconstruction';arrow.textContent='→';arrow.setAttribute('aria-hidden','true');
      copy.append(name,year);caption.append(copy,arrow);a.append(img,caption);container.append(a);
      img.src=placeAsset(row,'preview.webp');
    }
    status.hidden=true;
  }catch{status.textContent='The live previews are currently unavailable. You can still open the historical gallery.'}
}
whenVisible($('experience'),loadHistorical);

// Public demo: fictional place counts, never read the visitor's tree or account.
const points=[
  {name:'Kallmünz',coordinates:[11.959,49.16],count:18},
  {name:'Hohenfels',coordinates:[11.848,49.203],count:10},
  {name:'Regensburg',coordinates:[12.095,49.014],count:14},
  {name:'Parsberg',coordinates:[11.718,49.16],count:6},
  {name:'Burglengenfeld',coordinates:[12.041,49.205],count:8},
  {name:'Schwandorf',coordinates:[12.11,49.323],count:4}
];
const feature=(geometry,properties={})=>({type:'Feature',geometry,properties});
const collection=features=>({type:'FeatureCollection',features});
const pointData=collection(points.map(p=>feature({type:'Point',coordinates:p.coordinates},{name:p.name,count:p.count})));
const columnData=collection(points.map(p=>{
  const [x,y]=p.coordinates,r=.006;
  const ring=Array.from({length:13},(_,i)=>[x+Math.cos(i*Math.PI/6)*r,y+Math.sin(i*Math.PI/6)*r*.66]);ring[12]=ring[0];
  return feature({type:'Polygon',coordinates:[ring]},{count:p.count,height:p.count*190});
}));
const lines=collection(points.slice(1).map(p=>feature({type:'LineString',coordinates:[points[0].coordinates,p.coordinates]},{count:p.count})));

function loadMapLibrary(){
  if(window.maplibregl)return Promise.resolve(window.maplibregl);
  return new Promise((resolve,reject)=>{
    const base='https://cdn.jsdelivr.net/npm/maplibre-gl@5.6.1/dist/';
    const css=document.createElement('link');css.rel='stylesheet';css.href=base+'maplibre-gl.css';document.head.append(css);
    const script=document.createElement('script');script.src=base+'maplibre-gl.js';script.async=true;
    const timeout=setTimeout(()=>reject(new Error('Map library timeout')),12000);
    script.onload=()=>{clearTimeout(timeout);window.maplibregl?resolve(window.maplibregl):reject(new Error('Map engine unavailable'))};
    script.onerror=()=>{clearTimeout(timeout);reject(new Error('Map engine unavailable'))};
    document.head.append(script);
  });
}
async function loadMap(){
  const status=$('map-status'),controls=[...$('map-modes').querySelectorAll('button')];
  let map,timer;
  try{
    const lib=await loadMapLibrary();
    const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
    const baseView={center:[11.93,49.17],zoom:8.3,bearing:0};
    map=new lib.Map({container:$('map-preview'),style:'https://tiles.openfreemap.org/styles/positron',...baseView,pitch:52,bearing:-18,scrollZoom:false,dragRotate:false,attributionControl:true,renderWorldCopies:false});
    map.addControl(new lib.NavigationControl({showCompass:false}),'top-right');
    // Keep an informative fallback when tiles or WebGL are unavailable.
    timer=setTimeout(()=>{if(!status.hidden)status.textContent='Map preview unavailable. Open the Map tab in your tree to explore your own geography.'},17000);
    map.once('load',()=>{
      clearTimeout(timer);
      try{
        map.addSource('demo-points',{type:'geojson',data:pointData});
        map.addSource('demo-columns',{type:'geojson',data:columnData});
        map.addSource('demo-lines',{type:'geojson',data:lines});
        map.addLayer({id:'demo-heat',type:'heatmap',source:'demo-points',layout:{visibility:'none'},paint:{'heatmap-weight':['interpolate',['linear'],['get','count'],0,0,18,1],'heatmap-radius':36,'heatmap-intensity':1.4,'heatmap-opacity':.88,'heatmap-color':['interpolate',['linear'],['heatmap-density'],0,'rgba(250,229,179,0)',.25,'#edc576',.5,'#d98d51',.75,'#b25443',1,'#52253b']}});
        map.addLayer({id:'demo-columns',type:'fill-extrusion',source:'demo-columns',paint:{'fill-extrusion-color':'#97694a','fill-extrusion-height':['get','height'],'fill-extrusion-opacity':.89}});
        map.addLayer({id:'demo-lines',type:'line',source:'demo-lines',layout:{visibility:'none','line-cap':'round'},paint:{'line-color':'#79533c','line-width':['interpolate',['linear'],['get','count'],4,1.3,18,3.8],'line-opacity':.8}});
        map.addLayer({id:'demo-dots',type:'circle',source:'demo-points',layout:{visibility:'none'},paint:{'circle-radius':['interpolate',['linear'],['get','count'],4,4,18,8],'circle-color':'#79533c','circle-stroke-width':1.3,'circle-stroke-color':'#fffaf0'}});
        const setMode=mode=>{
          for(const [id,visible] of [['demo-columns',mode==='columns'],['demo-heat',mode==='heat'],['demo-lines',mode==='spider'],['demo-dots',mode==='spider']])map.setLayoutProperty(id,'visibility',visible?'visible':'none');
          map.easeTo({...baseView,pitch:mode==='columns'?52:0,bearing:mode==='columns'?-18:0,duration:reduced?0:450});
          controls.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.mapMode===mode)));
        };
        controls.forEach(button=>{button.disabled=false;button.onclick=()=>setMode(button.dataset.mapMode)});
        status.hidden=true;
      }catch{status.textContent='Map preview unavailable. Open the Map tab in your tree to explore your own geography.'}
    });
  }catch{clearTimeout(timer);status.textContent='Map preview unavailable. Open the Map tab in your tree to explore your own geography.'}
}
whenVisible($('explore'),loadMap);

