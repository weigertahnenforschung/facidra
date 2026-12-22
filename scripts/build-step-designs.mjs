// Generate the public homepage design catalogue from actual repository assets.
// No generated/private user designs, API keys, or network requests are involved.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const base='image_assets/designs';
const template='image_assets/step_by_step.png';
const names={
  '1940s':'1940s print',atlas:'Atlas',baroque:'Baroque',carolingian:'Carolingian',
  copperplate:'Copper engraving',early:'Early print',early_print:'Early print',
  'early-print':'Early print','high-medieval':'High Medieval',illuminated:'Illuminated manuscript',
  medieval:'Medieval',nouveau:'Art Nouveau',nouveau2:'Art Nouveau II',
  painting:'Baroque painting',renaissance:'Renaissance'
};
const isStepImage=name=>/^step[ _-]*by[ _-]*step(?:[ _-]*template)?\.(?:png|webp|jpe?g)$/i.test(name);
const hash=file=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const designs=[];
for(const dir of fs.readdirSync(base,{withFileTypes:true}).filter(item=>item.isDirectory()).sort((a,b)=>a.name.localeCompare(b.name))){
  const folder=path.join(base,dir.name);
  const files=fs.readdirSync(folder,{withFileTypes:true}).filter(item=>item.isFile()&&isStepImage(item.name)).sort((a,b)=>a.name.localeCompare(b.name));
  if(!files.length)continue;
  const file=files.find(item=>item.name.toLowerCase()==='step_by_step.png')||files[0];
  const image=path.posix.join(base,dir.name,file.name);
  designs.push({id:dir.name,name:names[dir.name]||dir.name.replace(/[_-]+/g,' ').replace(/\b\w/g,c=>c.toUpperCase()),image});
}
const templateHash=fs.existsSync(template)?hash(template):null;
const catalogue={template,templateIsDesign:!!templateHash&&designs.some(d=>hash(d.image)===templateHash),designs};
fs.writeFileSync('step-designs.json',JSON.stringify(catalogue,null,2)+'\n');
console.log('Available homepage styles:',designs.map(d=>d.name).join(', '));
