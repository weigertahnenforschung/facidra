/* Interactive, public step-by-step demonstration. Uses only repository artwork. */
(() => {
  'use strict';
  const demo=document.getElementById('step-by-step');
  if(!demo)return;
  const options=document.getElementById('step-design-options');
  const status=document.getElementById('step-design-status');
  const select=document.getElementById('step-design-select');
  select.addEventListener('change',()=>{const button=[...options.querySelectorAll('button[data-design]')].find(b=>b.dataset.design===select.value);if(button)button.click();});
  const completionTitle=document.getElementById('step-completion-title');
  const completionDetail=document.getElementById('step-completion-detail');
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const backLayers=[...demo.querySelectorAll('.step-art-back')];
  let painted=null,selection=0;
  let catalogueLoaded=false;
  const fallback={template:'image_assets/step_by_step.png',templateIsDesign:true,designs:[{id:'early_print',name:'Early print',image:'image_assets/designs/early_print/step_by_step.png'}]};
  const samples={build:[250,210],import:[693,210],design:[470,494],frame:[470,777],export:[470,1060],digital:[250,1342],physical:[693,1342]};
  function urlFor(file){
    if(typeof file!=='string'||!/^image_assets\/(?:designs\/[^/]+\/[^/]+|step_by_step\.png)$/i.test(file))return null;
    return './'+file.split('/').map(encodeURIComponent).join('/');
  }
  function background(url){return 'url("'+url+'")';}
  function setBack(url){
    if(url)demo.style.setProperty('--step-art-back',background(url));
    backLayers.forEach(layer=>layer.hidden=!url);
  }
  function sampleFills(image){
    const c=document.createElement('canvas');c.width=c.height=1;
    let ctx;
    try{ctx=c.getContext('2d',{willReadFrequently:true});}catch{return;}
    if(!ctx)return;
    for(const [key,[x,y]] of Object.entries(samples)){
      try{
        ctx.clearRect(0,0,1,1);
        ctx.drawImage(image,Math.floor(x/1311*image.naturalWidth),Math.floor(y/1673*image.naturalHeight),1,1,0,0,1,1);
        const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;
        if(a>200)demo.querySelectorAll('[data-fill="'+key+'"]').forEach(node=>node.style.setProperty('--step-fill','rgb('+r+','+g+','+b+')'));
      }catch{}
    }
  }
  function selectDesign(button,design){
    const url=urlFor(design.image);
    if(!url)return;
    if(painted===url){button.setAttribute('aria-pressed','true');return;}
    const nonce=++selection;
    const image=new Image();
    button.setAttribute('aria-busy','true');
    image.onload=()=>{
      button.removeAttribute('aria-busy');
      if(nonce!==selection)return;
      if(painted)setBack(painted);
      demo.classList.add('is-switching');
      demo.classList.remove('is-painted');
      demo.style.setProperty('--step-art',background(url));
      sampleFills(image);
      options.querySelectorAll('button[data-design]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
      painted=url;select.value=design.id;
      const paint=()=>{
        if(nonce!==selection)return;
        demo.classList.remove('is-switching');demo.classList.add('is-painted');
        setTimeout(()=>{if(nonce===selection)setBack(null);},reduce.matches?0:750);
      };
      if(reduce.matches)paint();else requestAnimationFrame(()=>requestAnimationFrame(paint));
    };
    image.onerror=()=>{
      button.removeAttribute('aria-busy');
      if(nonce===selection){button.setAttribute('aria-pressed','false');button.title='Could not load this design. Try again.';select.value='';}
    };
    image.src=url;
  }
  function addOption(design){
    const url=urlFor(design.image);
    if(!url||typeof design.name!=='string'||typeof design.id!=='string')return;
    if([...options.querySelectorAll('button[data-design]')].some(b=>b.dataset.design===design.id))return;
    const button=document.createElement('button');
    button.type='button';button.className='step-design-option';button.dataset.design=design.id;
    button.setAttribute('aria-pressed','false');
    const img=document.createElement('img');img.src=url;img.alt='';img.loading='lazy';img.decoding='async';
    const label=document.createElement('span');label.textContent=design.name;
    button.append(img,label);
    button.addEventListener('click',()=>selectDesign(button,design));
    options.append(button);
    const option=document.createElement('option');option.value=design.id;option.textContent=design.name;select.append(option);select.disabled=false;
  }
  function activateCatalogue(catalogue){
    const items=Array.isArray(catalogue.designs)?catalogue.designs:[];status.hidden=true;
    items.forEach(addOption);
    if(!items.length){status.textContent='No designs available yet.';status.hidden=false;}
    // If a genuinely blank template is uploaded later, display it unchanged.
    // Today the root template and Early Print are byte-identical, so the
    // initial neutral boxes/lines reproduce the template's exact layout.
    if(!catalogue.templateIsDesign){
      const url=urlFor(catalogue.template);
      if(url){
        const image=new Image();image.onload=()=>{if(!painted){setBack(url);sampleFills(image);}};
        image.src=url;
      }
    }
  }
  async function loadCatalogue(){
    if(catalogueLoaded)return;catalogueLoaded=true;
    try{
      const response=await fetch('./step-designs.json');
      if(!response.ok)throw Error('catalogue unavailable');
      const data=await response.json();
      activateCatalogue(data);
    }catch{activateCatalogue(fallback);}
  }
  if('IntersectionObserver' in window){
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){observer.disconnect();loadCatalogue();}
    },{rootMargin:'800px 0px'});
    observer.observe(demo);
  }else loadCatalogue();
  const originButtons=[...demo.querySelectorAll('[data-step-origin]')];
  originButtons.forEach(button=>button.addEventListener('click',()=>{
    originButtons.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
    document.getElementById('step-design-title').scrollIntoView({block:'center',behavior:reduce.matches?'auto':'smooth'});
  }));
  const exportButtons=[...demo.querySelectorAll('[data-step-export]')];
  exportButtons.forEach(button=>button.addEventListener('click',()=>{
    exportButtons.forEach(item=>item.setAttribute('aria-pressed',String(item===button)));
    completionTitle.textContent='Congratulations — your first sample family tree is ready!';
    completionDetail.textContent=button.dataset.stepExport==='physical'?'You chose a printed family tree. Create your own tree to order a real print.':'You chose a digital family tree. Create your own tree to export a high-resolution file.';
    completionDetail.hidden=false;
    completionTitle.scrollIntoView({block:'center',behavior:reduce.matches?'auto':'smooth'});
  }));
})();
