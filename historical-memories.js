/* Private historical photo collection. Original and edits share a capture UUID. */
(()=>{
'use strict';
const bucket='historical-memories',uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encode=s=>Array.from(new TextEncoder().encode(Array.from(String(s||'')).slice(0,100).join('')),b=>b.toString(16).padStart(2,'0')).join('');
const decode=s=>new TextDecoder().decode(Uint8Array.from(s.match(/../g)||[],h=>parseInt(h,16)));
const effects={original:'Original view',realistic:'Photorealistic',depth:'Depth map',two:'Two colors',painting:'Oil painting',engraving:'Copper engraving'};
let standaloneClient;
async function getClient(){
 if(!standaloneClient)standaloneClient=Promise.all([window.facidraGetPublicConfig(),window.facidraLoadAuthSdk()]).then(([config])=>window.supabase.createClient(config.supabase_url,config.supabase_publishable_key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}})).catch(e=>{standaloneClient=null;throw e});
 return standaloneClient;
}
async function owner(client){const {data,error}=await client.auth.getSession();if(error)throw error;if(!data.session?.user?.id)throw Error('Sign in to save to Historical Memories.');return data.session.user.id;}
function thumbnail(blob){
 return new Promise((resolve,reject)=>{const src=URL.createObjectURL(blob),img=new Image();img.onload=()=>{try{const scale=Math.min(1,420/Math.max(img.naturalWidth,img.naturalHeight)),c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.naturalWidth*scale));c.height=Math.max(1,Math.round(img.naturalHeight*scale));c.getContext('2d').drawImage(img,0,0,c.width,c.height);c.toBlob(b=>b?resolve(b):reject(Error('Preview unavailable')),'image/jpeg',.84)}catch(e){reject(e)}finally{URL.revokeObjectURL(src)}};img.onerror=()=>{URL.revokeObjectURL(src);reject(Error('Preview unavailable'))};img.src=src});
}
async function save(client,photo,expectedOwner){
 const user=await owner(client);if(expectedOwner&&user!==expectedOwner)throw Error('Account changed. Sign in again.');
 const {id,group,place,effect,image}=photo;if(!uuid.test(id)||!uuid.test(group)||!Object.hasOwn(effects,effect)||typeof image!=='string')throw Error('Invalid photo.');
 const match=/^data:image\/(png|jpeg|webp);base64,/i.exec(image);if(!match)throw Error('Unsupported image format.');
 if(image.length>72*1024*1024)throw Error('Image exceeds the storage limit.');
 const blob=await (await fetch(image)).blob(),ext=match[1].toLowerCase()==='jpeg'?'jpg':match[1].toLowerCase();
 const stem=[group,id,encode(place||'Historical view'),effect].join('_'),filename=stem+'.'+ext,path=user+'/images/'+filename,storage=client.storage.from(bucket);
 const {error}=await storage.upload(path,blob,{contentType:blob.type,upsert:false,cacheControl:'3600'});
 if(error){const {data}=await storage.list(user+'/images',{search:filename,limit:10});if(!data?.some(o=>o.name===filename))throw error;}
 // A preview is optional; the full-resolution image is saved first.
 try{const thumb=await thumbnail(blob);await storage.upload(user+'/thumbs/'+stem+'.jpg',thumb,{contentType:'image/jpeg',upsert:false,cacheControl:'3600'})}catch{}
 return path;
}
async function list(client,user){
 const storage=client.storage.from(bucket),out=[];
 for(let offset=0;;offset+=100){const {data,error}=await storage.list(user+'/images',{limit:100,offset,sortBy:{column:'created_at',order:'desc'}});if(error)throw error;
 for(const o of data||[]){const match=/^([0-9a-f-]{36})_([0-9a-f-]{36})_([0-9a-f]+)_([a-z]+)\.(png|jpg|webp)$/i.exec(o.name||'');if(!match||!uuid.test(match[1])||!uuid.test(match[2])||!Object.hasOwn(effects,match[4]))continue;out.push({group:match[1],id:match[2],place:decode(match[3]),effect:match[4],path:user+'/images/'+o.name,thumb:user+'/thumbs/'+o.name.replace(/\.[^.]+$/,'.jpg'),date:o.created_at});}if(!data||data.length<100)break;}
 return out.sort((a,b)=>Date.parse(b.date||0)-Date.parse(a.date||0));
}
function mountGallery(client,user){
 const root=document.getElementById('dashboard-memory-list'),count=document.getElementById('dashboard-memory-count'),dialog=document.getElementById('memory-dialog'),preview=document.getElementById('memory-preview'),heading=document.getElementById('memory-title'),caption=document.getElementById('memory-caption'),variants=document.getElementById('memory-variants'),download=document.getElementById('memory-download'),storage=client.storage.from(bucket);
 if(!root||!dialog)return null;let groups=[],page=0,revision=0,previewRevision=0,busy=false;
 const node=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt)n.textContent=txt;return n};
 const dateText=d=>d?new Date(d).toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}):'';
 async function signed(path){const {data,error}=await storage.createSignedUrl(path,1800);if(error||!data?.signedUrl)throw error||Error('Photo unavailable');return data.signedUrl}
 async function open(group,photo){
  const token=++previewRevision;heading.textContent=photo.place;caption.textContent=effects[photo.effect]+' · '+dateText(photo.date);preview.removeAttribute('src');preview.alt='Loading image…';download.removeAttribute('href');variants.replaceChildren();
  for(const p of group){const b=node('button','memory-version',effects[p.effect]);b.type='button';b.setAttribute('aria-pressed',String(p.id===photo.id));b.onclick=()=>open(group,p);variants.append(b)}
  if(!dialog.open)dialog.showModal();
  try{const url=await signed(photo.path);if(token!==previewRevision)return;preview.src=url;preview.alt=effects[photo.effect]+' — '+photo.place;download.href=url;download.download=photo.place+'-'+photo.effect+'.'+photo.path.split('.').pop()}catch{if(token===previewRevision)preview.alt='Could not load this image.'}
  download.onclick=async e=>{e.preventDefault();try{const {data,error}=await storage.download(photo.path);if(error)throw error;const href=URL.createObjectURL(data),a=document.createElement('a');a.href=href;a.download=photo.place+'-'+photo.effect+'.'+photo.path.split('.').pop();a.click();setTimeout(()=>URL.revokeObjectURL(href),30000)}catch{caption.textContent='Download failed. Please try again.'}};
 }
 dialog.addEventListener('close',()=>{++previewRevision;preview.removeAttribute('src');download.removeAttribute('href')});
 document.getElementById('memory-close').onclick=()=>dialog.close();
 function render(){const token=++revision;root.replaceChildren();if(!groups.length){root.append(node('p','memory-empty','No memories yet. Take a photo in a historical reconstruction to start your collection.'));return;}
  const grid=node('div','memory-grid');root.append(grid);const max=Math.ceil(groups.length/6);page=Math.min(page,max-1);
  for(const group of groups.slice(page*6,page*6+6)){const cover=group.find(p=>p.effect!=='original')||group[0],card=node('button','memory-card'),img=node('img');card.type='button';img.alt='';img.loading='lazy';img.decoding='async';const label=node('span','memory-name',cover.place),meta=node('span','memory-meta',group.length>1?group.length+' versions':effects[cover.effect]);card.append(img,label,meta);card.onclick=()=>open(group,cover);grid.append(card);
    signed(cover.thumb).then(url=>{if(token!==revision)return;img.onerror=()=>{img.onerror=null;signed(cover.path).then(u=>{if(token===revision)img.src=u}).catch(()=>{})};img.src=url}).catch(()=>signed(cover.path).then(url=>{if(token===revision)img.src=url}).catch(()=>{}));
  }
  if(max>1){const nav=node('div','dashboard-pagination'),prev=node('button','','‹'),next=node('button','','›');prev.type=next.type='button';prev.disabled=page===0;next.disabled=page>=max-1;prev.setAttribute('aria-label','Previous memories');next.setAttribute('aria-label','Next memories');prev.onclick=()=>{page--;render()};next.onclick=()=>{page++;render()};nav.append(prev,node('span','',String(page+1)+' / '+max),next);root.append(nav);}
 }
 async function refresh(){if(busy)return;busy=true;try{const photos=await list(client,user),byGroup=new Map();for(const photo of photos){if(!byGroup.has(photo.group))byGroup.set(photo.group,[]);byGroup.get(photo.group).push(photo)}groups=[...byGroup.values()];count.textContent=photos.length+' '+(photos.length===1?'image':'images');render()}catch(error){root.replaceChildren(node('p','memory-empty','Could not load memories.'));const retry=node('button','memory-version','Retry');retry.onclick=refresh;root.append(retry)}finally{busy=false}}
 refresh();return {refresh};
}
window.FacidraHistoricalMemories={getClient,save,list,mountGallery};
})();
