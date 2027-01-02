// Private, account-scoped archive of family-map PNG exports.
const bucket='historical-memories';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function encodeName(name){
 const encoder=new TextEncoder();let value='',bytes=0;
 for(const ch of String(name||'Family map').replace(/\.png$/i,'')){const n=encoder.encode(ch).length;if(bytes+n>180)break;value+=ch;bytes+=n}
 return Array.from(encoder.encode(value||'Family map'),b=>b.toString(16).padStart(2,'0')).join('');
}
function decodeName(s){return new TextDecoder().decode(Uint8Array.from(s.match(/../g)||[],h=>parseInt(h,16)))+'.png'}
async function requireOwner(client,user){const {data,error}=await client.auth.getSession();if(error||!data.session||data.session.user.id!==user)throw Error('Sign in to save or view your maps.')}
function thumbnail(blob){
 return new Promise((resolve,reject)=>{const src=URL.createObjectURL(blob),img=new Image();img.onload=()=>{try{const scale=Math.min(1,420/Math.max(img.naturalWidth,img.naturalHeight)),c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.naturalWidth*scale));c.height=Math.max(1,Math.round(img.naturalHeight*scale));c.getContext('2d').drawImage(img,0,0,c.width,c.height);c.toBlob(b=>b?resolve(b):reject(Error('Preview unavailable')),'image/jpeg',.84)}catch(e){reject(e)}finally{URL.revokeObjectURL(src)}};img.onerror=()=>{URL.revokeObjectURL(src);reject(Error('Preview unavailable'))};img.src=src});
}
export async function saveMapExport(client,user,blob,filename,exportId){
 await requireOwner(client,user);
 if(!(blob instanceof Blob)||blob.type!=='image/png'||!blob.size||blob.size>50*1024*1024||!uuid.test(exportId))throw Error('Invalid map or image exceeds the storage limit.');
 const stem=exportId+'--'+encodeName(filename),file=stem+'.png',dir=user+'/images/maps',path=dir+'/'+file,storage=client.storage.from(bucket);
 const {error}=await storage.upload(path,blob,{contentType:'image/png',upsert:false,cacheControl:'3600'});
 if(error){const check=await storage.list(dir,{search:file,limit:10});if(check.error||!check.data?.some(o=>o.name===file))throw error}
 try{const thumb=await thumbnail(blob);await requireOwner(client,user);await storage.upload(user+'/thumbs/maps/'+stem+'.jpg',thumb,{contentType:'image/jpeg',upsert:false,cacheControl:'3600'})}catch{}
 return path;
}
export async function listMapExports(client,user){
 await requireOwner(client,user);const storage=client.storage.from(bucket),rows=[];
 for(let offset=0;;offset+=100){const {data,error}=await storage.list(user+'/images/maps',{limit:100,offset,sortBy:{column:'created_at',order:'desc'}});if(error)throw error;
 for(const o of data||[]){const match=/^([0-9a-f-]{36})--([0-9a-f]+)\.png$/i.exec(o.name||'');if(!match||!uuid.test(match[1]))continue;rows.push({id:match[1],filename:decodeName(match[2]),path:user+'/images/maps/'+o.name,thumb:user+'/thumbs/maps/'+o.name.replace(/\.png$/i,'.jpg'),date:o.created_at})}
 if(!data||data.length<100)break;}
 return rows.sort((a,b)=>Date.parse(b.date||0)-Date.parse(a.date||0));
}
export async function mapSignedUrl(client,user,path){await requireOwner(client,user);if(!path.startsWith(user+'/'))throw Error('Invalid map path.');const {data,error}=await client.storage.from(bucket).createSignedUrl(path,1800);if(error||!data?.signedUrl)throw error||Error('Map unavailable.');return data.signedUrl}
export async function downloadMap(client,user,row){await requireOwner(client,user);if(!row.path.startsWith(user+'/images/maps/'))throw Error('Invalid map path.');const {data,error}=await client.storage.from(bucket).download(row.path);if(error)throw error;const href=URL.createObjectURL(data),a=document.createElement('a');a.href=href;a.download=row.filename;a.click();setTimeout(()=>URL.revokeObjectURL(href),30000)}
