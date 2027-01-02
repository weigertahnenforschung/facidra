import {getHistoricalPlaces,placeAsset} from './historical-catalog.js';
import {listMapExports,mapSignedUrl,downloadMap} from './facidra-map-exports.js?v=1';
const archiveBase='https://facidra-image-grouping.onrender.com';
const $=id=>document.getElementById(id);
function el(tag,cls,txt){const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n}
const normalize=s=>String(s||'').toLocaleLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim();
const dateText=d=>d&&Number.isFinite(Date.parse(d))?new Date(d).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'}):'';
function message(root,text,retry){root.replaceChildren(el('p','dashboard-empty',text));if(retry){const b=el('button','dashboard-text-button','Retry');b.type='button';b.onclick=retry;root.append(b)}}
function pages(root,page,total,change){if(total<=1)return;const nav=el('div','dashboard-pagination'),prev=el('button','','‹'),next=el('button','','›');prev.type=next.type='button';prev.disabled=page<=0;next.disabled=page>=total-1;prev.setAttribute('aria-label','Previous page');next.setAttribute('aria-label','Next page');prev.onclick=()=>change(page-1);next.onclick=()=>change(page+1);nav.append(prev,el('span','',String(page+1)+' / '+total),next);root.append(nav);}
function drawList(root,rows,page,size,make,change,empty){
 root.replaceChildren();if(!rows.length){root.append(el('p','dashboard-empty',empty));return}
 const pagesCount=Math.ceil(rows.length/size),shown=Math.min(page,pagesCount-1),list=el('div','dashboard-item-list');
 rows.slice(shown*size,shown*size+size).forEach(item=>list.append(make(item)));
 root.append(list);pages(root,shown,pagesCount,change);
}
export function mountDashboard(client,user){
 // Only the verified account's token is used for the existing archive API.
 async function archiveFetch(path){
  const target=new URL(path,archiveBase);if(target.origin!==archiveBase)throw Error('Invalid archive URL.');
  const send=async()=>{const {data,error}=await client.auth.getSession();if(error||data.session?.user.id!==user)throw Error('Sign in again.');return fetch(target.href,{headers:{Authorization:'Bearer '+data.session.access_token},signal:AbortSignal.timeout?.(45000)})};
  let r=await send();if(r.status===401){await client.auth.refreshSession();r=await send()}if(!r.ok)throw Error('Archive request failed ('+r.status+').');return r;
 }
 const listUrls=new Set(),dialogUrls=new Set();
 const revoke=set=>{for(const u of set)URL.revokeObjectURL(u);set.clear()};
 function protectedCrop(img,face,set){
  if(!face?.face_id)return;
  archiveFetch('/api/crop/'+encodeURIComponent(face.face_id)+'?viewer_id='+encodeURIComponent(user)).then(r=>r.blob()).then(blob=>{if(!img.isConnected)return;const u=URL.createObjectURL(blob);set.add(u);img.src=u}).catch(()=>{});
 }
 const placesRoot=$('dashboard-places-list'),placeSearch=$('dashboard-place-search'),placesCount=$('dashboard-place-count');
 let places=[],placePage=0,placeBusy=false,placeLoaded=false;
 const visitsKey='facidraDashboardPlacesV1:'+user;let visits={};try{visits=JSON.parse(localStorage.getItem(visitsKey)||'{}')||{}}catch{}
 function visit(row){const prev=visits[row.slug];visits[row.slug]={last:Date.now(),count:(Number(prev?.count)||0)+1};const recent=Object.entries(visits).sort((a,b)=>b[1].last-a[1].last).slice(0,100);visits=Object.fromEntries(recent);try{localStorage.setItem(visitsKey,JSON.stringify(visits))}catch{}}
 function renderPlaces(){
  if(!placeLoaded)return;const q=normalize(placeSearch.value);
  const rows=places.filter(p=>normalize(p.name).includes(q)).sort((a,b)=>q?a.name.localeCompare(b.name,'de'):(Number(visits[b.slug]?.last)||0)-(Number(visits[a.slug]?.last)||0)||a.name.localeCompare(b.name,'de'));
  placesCount.textContent=q?rows.length+' / '+places.length+' places':places.length+' places';
  drawList(placesRoot,rows,placePage,5,row=>{const link=el('a','dashboard-item');link.href='historical-view.html?place='+encodeURIComponent(row.slug);link.onclick=()=>visit(row);const img=el('img','dashboard-item-image place-thumb');img.alt='';img.loading='lazy';img.decoding='async';img.src=placeAsset(row,'preview.webp');img.onerror=()=>img.removeAttribute('src');const info=el('div','dashboard-item-info');info.append(el('strong','',row.name),el('small','',[(row.year?'c. '+row.year:''),visits[row.slug]?.last?'Opened '+dateText(new Date(visits[row.slug].last).toISOString()):''].filter(Boolean).join(' · ')));link.append(img,info,el('span','dashboard-item-arrow','↗'));return link},p=>{placePage=p;renderPlaces()},q?'No matching places.':'No historical places published yet.');
 }
 async function refreshPlaces(){if(placeBusy)return;placeBusy=true;try{places=await getHistoricalPlaces();placeLoaded=true;renderPlaces()}catch{message(placesRoot,'Could not load historical places.',refreshPlaces)}finally{placeBusy=false}}
 placeSearch.oninput=()=>{placePage=0;renderPlaces()};
 const peopleRoot=$('dashboard-people-list'),peopleSearch=$('dashboard-people-search'),peopleCount=$('dashboard-people-count'),peopleDialog=$('dashboard-person-dialog'),peopleDialogTitle=$('dashboard-person-title'),peopleDialogMeta=$('dashboard-person-meta'),peopleDialogList=$('dashboard-person-faces');
 let people=[],peoplePage=0,peopleBusy=false,peopleLoaded=false,lastPeople=0,detailPerson=null,detailPage=0;
 function renderPersonDetail(){
  revoke(dialogUrls);peopleDialogList.replaceChildren();if(!detailPerson)return;
  const faces=Array.isArray(detailPerson.faces)?detailPerson.faces:[],total=Math.ceil(faces.length/18),grid=el('div','dashboard-face-grid');
  if(!faces.length){peopleDialogList.append(el('p','dashboard-empty','No face previews available.'));return}
  for(const face of faces.slice(detailPage*18,detailPage*18+18)){const img=el('img','dashboard-face');img.alt='Detected face';img.loading='lazy';grid.append(img);protectedCrop(img,face,dialogUrls)}
  peopleDialogList.append(grid);pages(peopleDialogList,detailPage,total,p=>{detailPage=p;renderPersonDetail()});
 }
 function openPerson(person){detailPerson=person;detailPage=0;peopleDialogTitle.textContent=person.name||'Unknown person';peopleDialogMeta.textContent=(person.face_count??person.faces?.length??0)+' detected faces';if(!peopleDialog.open)peopleDialog.showModal();renderPersonDetail()}
 $('dashboard-person-close').onclick=()=>peopleDialog.close();
 peopleDialog.addEventListener('close',()=>{detailPerson=null;peopleDialogList.replaceChildren();revoke(dialogUrls)});
 function renderPeople(){
  if(!peopleLoaded)return;revoke(listUrls);const q=normalize(peopleSearch.value);
  const rows=people.filter(p=>normalize(p.name||'Unknown person').includes(q));
  peopleCount.textContent=q?rows.length+' / '+people.length+' groups':people.length+' groups';
  drawList(peopleRoot,rows,peoplePage,6,person=>{const btn=el('button','dashboard-item');btn.type='button';const img=el('img','dashboard-item-image person-thumb');img.alt='';img.loading='lazy';const info=el('div','dashboard-item-info');info.append(el('strong','',person.name||'Unknown person'),el('small','',(person.face_count??person.faces?.length??0)+' detected faces'));btn.append(img,info,el('span','dashboard-item-arrow','›'));btn.onclick=()=>openPerson(person);
  // Start after insertion, so late responses from old pages are discarded.
  queueMicrotask(()=>{if(img.isConnected)protectedCrop(img,person.faces?.[0],listUrls)});return btn},p=>{peoplePage=p;renderPeople()},q?'No matching people.':'No face groups yet. Upload photographs in a family tree’s Photos tab.');
 }
 async function refreshPeople(){if(peopleBusy)return;peopleBusy=true;try{const r=await archiveFetch('/api/persons/'+encodeURIComponent(user)),data=await r.json();if(!Array.isArray(data))throw Error('Invalid archive response');people=data.sort((a,b)=>String(a.name||'Unknown person').localeCompare(String(b.name||'Unknown person'))||Number(b.face_count||0)-Number(a.face_count||0));peopleLoaded=true;lastPeople=Date.now();renderPeople()}catch{if(!peopleLoaded)message(peopleRoot,'Could not load your face groups.',refreshPeople)}finally{peopleBusy=false}}
 peopleSearch.oninput=()=>{peoplePage=0;renderPeople()};
 const mapsRoot=$('dashboard-maps-list'),mapsCount=$('dashboard-map-count'),mapDialog=$('dashboard-map-dialog'),mapTitle=$('dashboard-map-title'),mapMeta=$('dashboard-map-meta'),mapImage=$('dashboard-map-preview'),mapDownload=$('dashboard-map-download');
 let maps=[],mapPage=0,mapBusy=false,mapRevision=0,mapDetailRevision=0;
 async function openMap(row){
  const rev=++mapDetailRevision;mapTitle.textContent=row.filename.replace(/\.png$/i,'');mapMeta.textContent=dateText(row.date);mapImage.removeAttribute('src');mapImage.alt='Loading map…';mapDownload.disabled=true;if(!mapDialog.open)mapDialog.showModal();
  try{const u=await mapSignedUrl(client,user,row.path);if(rev!==mapDetailRevision)return;mapImage.src=u;mapImage.alt=row.filename;mapDownload.disabled=false}catch{if(rev===mapDetailRevision)mapImage.alt='Could not load map.'}
  mapDownload.onclick=async()=>{try{await downloadMap(client,user,row)}catch{if(rev===mapDetailRevision)mapMeta.textContent='Download failed. Please try again.'}};
 }
 $('dashboard-map-close').onclick=()=>mapDialog.close();
 mapDialog.addEventListener('close',()=>{++mapDetailRevision;mapImage.removeAttribute('src');mapDownload.disabled=true;mapDownload.onclick=null});
 function renderMaps(){
  const rev=++mapRevision;mapsCount.textContent=maps.length+' '+(maps.length===1?'map':'maps');
  drawList(mapsRoot,maps,mapPage,5,row=>{const btn=el('button','dashboard-item');btn.type='button';const img=el('img','dashboard-item-image map-thumb');img.alt='';img.loading='lazy';const info=el('div','dashboard-item-info');info.append(el('strong','',row.filename.replace(/\.png$/i,'')),el('small','',dateText(row.date)));btn.append(img,info,el('span','dashboard-item-arrow','›'));btn.onclick=()=>openMap(row);
  const fallback=()=>mapSignedUrl(client,user,row.path).then(u=>{if(rev===mapRevision&&img.isConnected)img.src=u}).catch(()=>{});
  mapSignedUrl(client,user,row.thumb).then(u=>{if(rev!==mapRevision||!img.isConnected)return;img.onerror=()=>{img.onerror=null;fallback()};img.src=u}).catch(fallback);return btn},p=>{mapPage=p;renderMaps()},'No exported maps yet. Export a PNG from the Map tab of a family tree.');
 }
 async function refreshMaps(){if(mapBusy)return;mapBusy=true;try{maps=await listMapExports(client,user);renderMaps()}catch{message(mapsRoot,'Could not load your exported maps.',refreshMaps)}finally{mapBusy=false}}
 refreshPlaces();refreshPeople();refreshMaps();
 const onFocus=()=>{if(document.visibilityState!=='visible')return;renderPlaces();refreshMaps();if(Date.now()-lastPeople>30000)refreshPeople()};
 window.addEventListener('focus',onFocus);window.addEventListener('online',()=>{refreshPlaces();refreshMaps();refreshPeople()});
 window.addEventListener('pagehide',event=>{if(!event.persisted){revoke(listUrls);revoke(dialogUrls)}});
}
