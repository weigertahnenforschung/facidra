import * as THREE from 'three';

// Same local east/north metre coordinates as the historical world catalogue.
// Only the currently visible neighbourhood of raster tiles is requested.
export function createWorldBasemap({row,catalog,scene,camera,controls,onChange}){
 const group=new THREE.Group(),markers=new THREE.Group(),rasters=new THREE.Group(),tiles=new Map(),loader=new THREE.TextureLoader();group.add(rasters,markers);scene.add(group);
 const lon=Number(row.longitude),lat=Number(row.latitude),mx=111320*Math.cos(lat*Math.PI/180),mz=111320;
 const xy=(longitude,latitude)=>[(longitude-lon)*mx,(lat-latitude)*mz];
 const tileXY=(x,y,n)=>xy(x/n*360-180,Math.atan(Math.sinh(Math.PI*(1-2*y/n)))*180/Math.PI);
 const projection=(longitude,latitude,n)=>[(longitude+180)/360*n,(1-Math.asinh(Math.tan(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(latitude,-85,85))))/Math.PI)*n/2];
 const material=()=>{const m=new THREE.MeshBasicMaterial({color:0xffffff,side:THREE.DoubleSide,fog:false,depthWrite:false,toneMapped:false});m.onBeforeCompile=shader=>{shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>','#include <map_fragment>\nfloat grey=dot(diffuseColor.rgb,vec3(.299,.587,.114));diffuseColor.rgb=mix(vec3(grey),vec3(1.),.38);')};m.customProgramCacheKey=()=> 'historical-pale-map';return m};
 const backdrop=new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({color:0xf4f3ef,depthWrite:false,fog:false,toneMapped:false}));backdrop.rotation.x=-Math.PI/2;backdrop.renderOrder=-99;group.add(backdrop);
 const records=catalog.map(c=>{const width=Number(c.row.size_m||840),ring=new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,z])=>new THREE.Vector3(x*width/2,0,z*width/2))),new THREE.LineBasicMaterial({color:0x507765,transparent:true,opacity:.8,depthTest:false,fog:false}));ring.position.set(c.x,0,c.z);ring.renderOrder=10;markers.add(ring);
  const canvas=document.createElement('canvas');canvas.width=512;canvas.height=96;const ctx=canvas.getContext('2d');ctx.fillStyle='#f9faf5ed';ctx.fillRect(0,8,512,80);ctx.strokeStyle='#87a595';ctx.strokeRect(1,8,510,80);ctx.fillStyle='#24483b';ctx.font='bold 34px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(c.row.name,256,48,480);
  const tex=new THREE.CanvasTexture(canvas);tex.colorSpace=THREE.SRGBColorSpace;const label=new THREE.Sprite(new THREE.SpriteMaterial({map:tex,depthTest:false,depthWrite:false,toneMapped:false,fog:false}));label.position.set(c.x,2,c.z);label.renderOrder=11;markers.add(label);return {c,ring,label,width}});
 let visible=false,disposed=false,stamp=0,currentLevel=-1;group.visible=false;
 function drop(k,t){rasters.remove(t.mesh);t.mesh.geometry.dispose();t.mesh.material.map?.dispose();t.mesh.material.dispose();tiles.delete(k)}
 function add(z,x,y){const n=2**z,wrap=(x%n+n)%n,k=z+'/'+x+'/'+y;if(tiles.has(k))return tiles.get(k);const [a,b]=tileXY(x,y,n),[c,d]=tileXY(x+1,y+1,n),geo=new THREE.BufferGeometry();geo.setAttribute('position',new THREE.Float32BufferAttribute([a,0,b,c,0,b,c,0,d,a,0,d],3));geo.setAttribute('uv',new THREE.Float32BufferAttribute([0,1,1,1,1,0,0,0],2));geo.setIndex([0,2,1,0,3,2]);const mesh=new THREE.Mesh(geo,material());mesh.position.y=-1;mesh.renderOrder=-98;mesh.visible=false;rasters.add(mesh);const t={mesh,stamp,ready:false};tiles.set(k,t);loader.load('https://tile.openstreetmap.org/'+z+'/'+wrap+'/'+y+'.png',texture=>{if(disposed||tiles.get(k)!==t){texture.dispose();return}texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=4;mesh.material.map=texture;mesh.material.needsUpdate=true;t.ready=true;mesh.visible=t.stamp===stamp&&visible;onChange?.()},undefined,()=>{if(tiles.get(k)===t)t.failed=true});return t}
 function update(loaded=[]){if(!visible||disposed)return;stamp++;const target=controls.target,dist=Math.max(50,camera.position.distanceTo(target)),height=Math.max(1,camera.position.y-target.y),span=Math.max(350,dist*Math.max(1,camera.aspect)*1.25,dist*dist/Math.max(height,dist*.3)*.65),level=THREE.MathUtils.clamp(Math.floor(Math.log2(40075016*Math.cos(lat*Math.PI/180)/Math.max(180,span/3))),6,15),n=2**level,[cx,cy]=projection(lon+target.x/mx,lat-target.z/mz,n),ix=Math.floor(cx),iy=Math.floor(cy);
  backdrop.position.set(target.x,-1.02,target.z);backdrop.scale.set(span*8,span*8,1);
  // 3 × 3 around the active viewport, no prefetching outside the visible map.
  for(let x=ix-1;x<=ix+1;x++)for(let y=Math.max(0,iy-1);y<=Math.min(n-1,iy+1);y++)add(level,x,y).stamp=stamp;
  const keep=new Set(loaded);for(const r of records){const d=Math.hypot(target.x-r.c.x,target.z-r.c.z),show=!keep.has(r.c.row.slug)&&d<span*2.5;r.ring.visible=show;r.label.visible=show;r.label.scale.set(Math.max(r.width*.75,dist*.12),Math.max(r.width*.75,dist*.12)*.1875,1)}
  for(const [k,t] of tiles){t.mesh.visible=t.ready&&t.stamp===stamp;if(stamp-t.stamp>35)drop(k,t)}
  if(tiles.size>30){for(const [k,t] of [...tiles].sort((a,b)=>a[1].stamp-b[1].stamp)){if(tiles.size<=30)break;if(t.stamp!==stamp)drop(k,t)}}
  currentLevel=level;
 }
 const attribution=document.createElement('a');attribution.href='https://www.openstreetmap.org/copyright';attribution.target='_blank';attribution.rel='noopener';attribution.textContent='Grundkarte © OpenStreetMap-Mitwirkende';attribution.style.cssText='position:absolute;left:8px;top:8px;z-index:11;background:#fffe;padding:3px 6px;border-radius:4px;color:#31483c;font:11px system-ui;';attribution.hidden=true;document.getElementById('view')?.append(attribution);
 return {update,setVisible(v){visible=v;group.visible=v;attribution.hidden=!v;onChange?.()},dispose(){disposed=true;attribution.remove();for(const [k,t] of tiles)drop(k,t);group.traverse(o=>{o.geometry?.dispose();o.material?.map?.dispose();o.material?.dispose()});group.removeFromParent()}};
}
