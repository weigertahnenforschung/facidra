/* Public homepage frame carousel. No login, editor state, or private tree data. */
(() => {
  'use strict';
  const section = document.getElementById('frame-showcase');
  if (!section) return;
  const track = document.getElementById('frame-strip');
  const shell = document.getElementById('frame-strip-shell');
  const controls = document.getElementById('frame-showcase-controls');
  const status = document.getElementById('frame-status');
  const art = document.getElementById('frame-stage-art');
  const preview = document.getElementById('frame-stage-image');
  const caption = document.getElementById('frame-current');
  const play = document.getElementById('frame-play');
  const confirm=document.getElementById('frame-confirm');
  let confirmedId=null,hasSeenFrameStep=false;
  const row=art.closest('.step-frame-row');
  if(row)row.append(shell); art.style.pointerEvents='none'; preview.style.display='none';
  const style=document.createElement('style'); style.textContent=`
  .step-frame-row #frame-strip-shell{position:absolute;inset:0;z-index:5;display:grid;grid-template-columns:minmax(0,1fr);align-items:center;width:100%;margin:0}
  .step-frame-row #frame-strip-shell[hidden]{display:none}
  .step-frame-row #frame-strip-shell::before{display:none}
  .step-frame-row .frame-strip{padding:0;overflow:hidden;width:100%;min-width:0;background:transparent;mask-image:none;-webkit-mask-image:none}
  .step-frame-row .frame-belt{gap:4vw}
  .step-frame-row .frame-option{flex:0 0 30.05vw;width:30.05vw;height:13.8vw;min-height:0;padding:0;overflow:visible;border:0;opacity:1;background:none}
  .step-frame-row .frame-thumb-card{width:100%;background:transparent;transition:none}
  .step-frame-row .frame-thumb-image{opacity:1}
  .step-frame-gap{min-height:70px!important}
  .step-frame-gap .frame-showcase{background:none;width:100%}
  .step-frame-gap #frame-confirm{background:none;border:0;border-bottom:1px solid currentColor;padding:0 4px;min-width:0;font:500 1rem Georgia,serif}
  .step-frame-gap #frame-play{display:none}
  .step-node .step-applied-frame{position:absolute;inset:0;pointer-events:none;width:100%;height:100%;object-fit:fill;transform:scale(1.12);z-index:4}
  .step-design-options{background:none;gap:clamp(12px,3vw,40px);padding:12px 0;max-width:90%}
  .step-design-option,.step-design-option[aria-pressed=true]{border:0;background:none;padding:0 0 5px;min-height:0;flex-basis:clamp(85px,15vw,180px)}
  .step-design-option img{height:clamp(50px,8vw,100px);object-fit:cover;object-position:center 35%;border-radius:0}
  .step-design-option[aria-pressed=true]{box-shadow:0 1px 0 #795339}
  .step-design-option:hover{background:none;color:#795339}
  `;document.head.append(style);
  function applyAll(frame){document.querySelectorAll('.step-node:not(.step-frame-mask)').forEach(node=>{let img=node.querySelector('.step-applied-frame');if(!img){img=document.createElement('img');img.className='step-applied-frame';img.alt='';node.append(img);}img.src=frame.url;applyFrameGeometry(img,frame);img.style.width='var(--frame-w)';img.style.height='var(--frame-h)';img.style.left='var(--frame-x)';img.style.top='var(--frame-y)';img.style.transform='translate(-50%,-50%)';});}
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const endpoint = 'https://heritageprint-backend.onrender.com/api/homepage-frames?v=3';
  const belt=document.createElement('div');belt.className='frame-belt';track.replaceChildren(belt);
  let frames = [], tiles = [], centers = [], viewportWidth=0, cycle = 0, cycleStart = 0, pos = 0, middleCopy = 2;
  let active = -1, activeTile = null, inView = true, paused = true;
  let dragging = false, motion = null, resumeAt = 0, last = 0, raf = 0;
  let gesture = null, suppressUntil = 0, loaded = false, loading = false;
  const delayAuto = (ms = 2600) => { resumeAt = performance.now() + ms; };
  const mod = (value, n) => ((value % n) + n) % n;
  // Match the editor's frame geometry on a fixed 2.5:1 name box.
  function applyFrameGeometry(img,frame) {
    const a=frame.adjustment||{};
    const number=(value,fallback)=>Number.isFinite(Number(value))&&value!=null?Number(value):fallback;
    img.style.setProperty('--frame-w', (1.24*Math.max(1,number(a.scaleX,100)))+'%');
    img.style.setProperty('--frame-h', (1.28*Math.max(1,number(a.scaleY,100)))+'%');
    img.style.setProperty('--frame-x', (50+Math.max(-30,Math.min(30,number(a.offsetX,0))))+'%');
    img.style.setProperty('--frame-y', (50+Math.max(-30,Math.min(30,number(a.offsetY,0))))+'%');
  }
  function updateConfirmation(){
    if(!confirm)return;
    const selected=frames[active];
    confirm.disabled=!selected;
    const confirmed=!!selected&&confirmedId===selected.id;
    confirm.textContent=confirmed?'Frame selected ✓':'Use this frame';
    confirm.setAttribute('aria-pressed',String(confirmed));
  }
  function show(index, tile) {
    if (!frames[index]) return;
    if (tile !== activeTile) {
      activeTile?.classList.remove('is-selected');
      tile?.classList.add('is-selected');
      activeTile = tile;
    }
    if (index === active) return;
    active = index;
    const frame = frames[index];
    applyFrameGeometry(preview,frame);
    preview.src = frame.url;
    preview.hidden = !hasSeenFrameStep;
    art.classList.add('has-frame');
    if(confirmedId && confirmedId!==frame.id){confirmedId=null;document.querySelectorAll('.step-applied-frame').forEach(img=>img.remove());}
    updateConfirmation();
    caption.textContent = frame.label;
    if(hasSeenFrameStep && confirmedId)applyAll(frame);
    art.setAttribute('aria-label', 'Choose your frame: '+frame.label);
    tiles.forEach(t => {
      if (t.dataset.primary === 'true') t.setAttribute('aria-pressed', String(Number(t.dataset.index) === index));
    });
  }
  function centerOf(tile) { return centers[tiles.indexOf(tile)] - viewportWidth / 2; }
  function nearest() {
    if (!tiles.length) return null;
    const middle = pos + viewportWidth / 2;
    let selected = tiles[0], distance = Infinity;
    for (let i=0;i<centers.length;i++) {
      const d = Math.abs(centers[i] - middle);
      if (d < distance) { distance = d; selected = tiles[i]; }
    }
    return selected;
  }
  function sync() {
    const tile = nearest();
    if (tile) show(Number(tile.dataset.index), tile);
    return tile;
  }
  // Move a compositor-transformed belt, not a browser scrollbar. The cyclic
  // coordinate is always rebased into the central identical copy.
  function normalize(value) {
    return cycle > 0 ? cycleStart + mod(value - cycleStart, cycle) : value;
  }
  function applyPosition(value) {
    pos = normalize(value);
    belt.style.transform='translate3d('+(-pos)+'px,0,0)';
    sync();
    const middle=pos+viewportWidth/2;
    tiles.forEach((tile,i)=>{const d=Math.abs(centers[i]-middle)/Math.max(1,tile.offsetWidth);const t=Math.max(0,1-d);const card=tile.firstElementChild;card.style.transform='scale('+(.36+.64*t*t)+')';card.style.opacity='1';});
  }
  function measure(keep = active >= 0 ? active : 0) {
    if (!tiles.length || !track.clientWidth) return;
    motion = null;
    viewportWidth=track.clientWidth;
    centers=tiles.map(tile=>tile.offsetLeft+tile.offsetWidth/2);
    cycle = centers[frames.length]-centers[0];
    cycleStart = centerOf(tiles[frames.length * middleCopy]);
    applyPosition(centerOf(tiles[frames.length * middleCopy + keep]));
    wake();
  }
  function setPlayLabel() {
    play.textContent = paused ? 'Play' : 'Pause';
    play.setAttribute('aria-label', paused ? 'Resume automatic frame scrolling' : 'Pause automatic frame scrolling');
  }
  function shouldMove(now) {
    return loaded && inView && !document.hidden && !paused && !dragging && frames.length > 1 && now >= resumeAt && cycle > 0;
  }
  function tick(now) {
    raf = 0;
    const dt = last ? Math.min((now - last) / 1000, .05) : 0;
    last = now;
    if (motion && !dragging) {
      const t = Math.min(1, (now - motion.start) / motion.duration);
      const ease = 1 - Math.pow(1 - t, 3);
      applyPosition(motion.from + motion.distance * ease);
      if (t >= 1) motion = null;
    } else if (shouldMove(now)) {
      applyPosition(pos + (reduced.matches?35:64) * dt);
    }
    if (!document.hidden && loaded && (motion || (!paused && frames.length > 1))) raf = requestAnimationFrame(tick);
  }
  function wake() {
    if (!raf && loaded && !document.hidden && (motion || (!paused && frames.length > 1))) {
      last = 0; raf = requestAnimationFrame(tick);
    }
  }
  function animateBy(distance, duration = 320) {
    motion = null;
    if (reduced.matches || Math.abs(distance) < 1) {
      applyPosition(pos + distance);
      return;
    }
    motion = {from:pos,distance,start:performance.now(),duration};
    wake();
  }
  function chooseTile(tile) {
    if (!tile) return;
    delayAuto();
    animateBy(centerOf(tile) - pos);
  }
  function step(direction) {
    if (!tiles.length) return;
    // The logical next tile is in a duplicate set when we cross a seam.
    // Rebase before choosing so the destination is always in reach.
    motion=null;
    applyPosition(pos);
    const current=nearest();
    chooseTile(tiles[tiles.indexOf(current)+direction]);
  }
  track.addEventListener('wheel', event => {
    if (!cycle || (!event.shiftKey && Math.abs(event.deltaX) <= Math.abs(event.deltaY))) return;
    event.preventDefault();
    let delta = event.deltaX || event.deltaY;
    if(event.deltaMode===1)delta*=16;
    else if(event.deltaMode===2)delta*=track.clientWidth;
    motion=null;
    delayAuto();
    applyPosition(pos + delta);
    wake();
  }, {passive:false});
  track.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      step(event.key === 'ArrowRight' ? 1 : -1);
    }
  });
  // Horizontal pointer movement is handled identically for mouse and touch.
  // touch-action:pan-y leaves normal vertical page scrolling to the browser.
  track.addEventListener('pointerdown', event => {
    if (!event.isPrimary || (event.pointerType==='mouse' && event.button!==0)) return;
    motion=null;
    gesture={id:event.pointerId,type:event.pointerType,x:event.clientX,y:event.clientY,lastX:event.clientX,lastT:performance.now(),velocity:0,moved:false};
    dragging=true;
    suppressUntil=0;
    delayAuto();
  });
  window.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx=event.clientX-gesture.x,dy=event.clientY-gesture.y;
    if (!gesture.moved) {
      if (gesture.type==='touch' && Math.abs(dy)>7 && Math.abs(dy)>Math.abs(dx)) {
        gesture=null;dragging=false;delayAuto();wake();return;
      }
      if (Math.abs(dx)<5) return;
      gesture.moved=true;
      track.classList.add('is-dragging');
      if (!track.hasPointerCapture(event.pointerId)) track.setPointerCapture(event.pointerId);
    }
    const now=performance.now();
    const delta=gesture.lastX-event.clientX;
    const ms=Math.max(1,now-gesture.lastT);
    gesture.velocity=.55*gesture.velocity+.45*(delta/ms);
    gesture.lastX=event.clientX;
    gesture.lastT=now;
    // Incremental movement stays continuous across any number of repetitions.
    applyPosition(pos+delta);
    if(event.cancelable)event.preventDefault();
  },{passive:false});
  function endDrag(event) {
    if (!gesture || event.pointerId!==gesture.id) return;
    const finished=gesture;
    gesture=null;
    dragging=false;
    if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
    track.classList.remove('is-dragging');
    delayAuto();
    if(finished.moved){
      suppressUntil=performance.now()+350;
      if(finished.type==='touch' && event.type!=='pointercancel' && performance.now()-finished.lastT<100 && !reduced.matches){
        chooseTile(nearest());
      }
      else chooseTile(nearest());
    }
    wake();
  }
  window.addEventListener('pointerup',endDrag);
  window.addEventListener('pointercancel',endDrag);
  track.addEventListener('lostpointercapture',endDrag);
  track.addEventListener('click', event => {
    if (event.detail!==0 && performance.now()<suppressUntil) {event.preventDefault();return;}
    chooseTile(event.target.closest('.frame-option'));
  });
  document.getElementById('frame-prev').addEventListener('click',()=>step(-1));
  document.getElementById('frame-next').addEventListener('click',()=>step(1));
  play.addEventListener('click',()=>{
    paused=!paused;
    if(!paused){confirmedId=null;updateConfirmation();}
    setPlayLabel(); delayAuto(0); wake();
  });
  if(confirm)confirm.addEventListener('click',()=>{
    if(!frames[active])return;
    motion=null;
    paused=true;hasSeenFrameStep=true;preview.hidden=false;
    const tile=nearest();if(tile)applyPosition(centerOf(tile));
    confirmedId=frames[active].id;applyAll(frames[active]);
    setPlayLabel();updateConfirmation();
  });
  reduced.addEventListener('change',wake);
  document.addEventListener('visibilitychange',()=>{last=0;wake();});
  window.addEventListener('pageshow',()=>{last=0;wake();});
  window.addEventListener('blur',()=>{if(gesture){gesture=null;dragging=false;track.classList.remove('is-dragging');delayAuto(700);wake();}});
  function preload(frame) {
    return new Promise(resolve=>{
      const image=new Image();
      const timeout=setTimeout(()=>resolve(null),18000);
      image.onload=()=>{clearTimeout(timeout);resolve(frame);};
      image.onerror=()=>{clearTimeout(timeout);resolve(null);};
      image.src=frame.url;
    });
  }
  function render(items) {
    frames=items;
    const fragment=document.createDocumentFragment();
    // Even a single available frame fills both sides of the viewport.
    middleCopy=Math.max(2,Math.ceil(1050/(112*frames.length))+2);
    for(let copy=0;copy<middleCopy*2+1;copy++) frames.forEach((frame,index)=>{
      const tile=document.createElement('button');
      tile.type='button';tile.className='frame-option';
      tile.dataset.index=String(index);
      tile.setAttribute('aria-label',frame.label+' frame');
      const primary=copy===middleCopy;
      if(primary){tile.dataset.primary='true';tile.setAttribute('aria-pressed','false');}
      else{tile.tabIndex=-1;tile.setAttribute('aria-hidden','true');}
      const card=document.createElement('span');card.className='frame-thumb-card';
      const img=document.createElement('img');img.className='frame-thumb-image';img.src=frame.url;img.alt='';img.draggable=false;applyFrameGeometry(img,frame);
      card.append(img);tile.append(card);fragment.append(tile);tiles.push(tile);
    });
    belt.replaceChildren(fragment);
    shell.hidden=false;
    controls.hidden=frames.length<2&&!confirm;
    if(frames.length<2){play.disabled=true;document.getElementById('frame-prev').disabled=true;document.getElementById('frame-next').disabled=true;}
    status.hidden=true;
    loaded=true;setPlayLabel();
    measure(0); updateConfirmation(); wake();
  }
  async function load() {
    if (loading || loaded) return;
    loading=true;
    status.hidden=false;status.textContent='Loading frames…';
    try {
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),20000);
      let result;
      try{
        const response=await fetch(endpoint,{signal:controller.signal});
        if(!response.ok)throw Error('Frame showcase unavailable');
        result=await response.json();
      }finally{clearTimeout(timeout);}
      const items=(Array.isArray(result.frames)?result.frames:[]).filter(f=>
        typeof f.id==='string' && typeof f.label==='string' &&
        typeof f.url==='string' && f.url.startsWith('https://res.cloudinary.com/')
      ).slice(0,12);
      const ready=(await Promise.all(items.map(preload))).filter(Boolean);
      if(!ready.length)throw Error('No frame images could be loaded');
      render(ready);
    } catch (error) {
      status.textContent='Frames could not be loaded.';
      const retry=document.createElement('button');retry.type='button';retry.textContent='Try again';
      retry.style.cssText='display:block;margin:4px auto;background:transparent;border:0;text-decoration:underline;color:inherit;font:inherit;';
      retry.addEventListener('click',load,{once:true});status.append(retry);
      console.warn('Homepage frame preview:',error);
    } finally { loading=false; }
  }
  if ('IntersectionObserver' in window) {
    const preloadObserver=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){preloadObserver.disconnect();load();}
    },{rootMargin:'1200px 0px'});
    preloadObserver.observe(row||section);
    load();
    const visibilityObserver=new IntersectionObserver(entries=>{
      inView=entries[0].isIntersecting;
      if (inView) {hasSeenFrameStep=true;if(active>=0){preview.hidden=false;if(confirmedId)applyAll(frames[active]);}wake();}
    },{threshold:0});
    visibilityObserver.observe(row||track);
  } else {inView=true;hasSeenFrameStep=true;load();}
  if('ResizeObserver' in window) new ResizeObserver(()=>{if(loaded)measure();}).observe(track);
  else window.addEventListener('resize',()=>{if(loaded)measure();},{passive:true});
})();

/* High-resolution print detail: the lens enlarges the exact point beneath it. */
(() => {
  const figure=document.getElementById('print-showcase');
  const image=document.getElementById('print-artwork');
  const lens=document.getElementById('print-loupe');
  const glass=document.getElementById('print-loupe-glass');
  if(!figure||!image||!lens||!glass)return;
  let fx=.68,fy=.50;
  function paint(){
    if(!image.complete||!image.naturalWidth)return;
    const w=image.clientWidth,h=image.clientHeight;
    if(!w||!h)return;
    const radius=lens.offsetWidth/2;
    const x=Math.max(radius,Math.min(w-radius,fx*w));
    const y=Math.max(radius,Math.min(h-radius,fy*h));
    const zoom=Math.max(2,Math.min(3.2,image.naturalWidth/w));
    lens.style.left=x+'px';lens.style.top=y+'px';
    glass.style.backgroundImage='url("'+image.currentSrc+'")';
    glass.style.backgroundSize=(w*zoom)+'px '+(h*zoom)+'px';
    glass.style.backgroundPosition=(glass.clientWidth/2-x*zoom)+'px '+(glass.clientHeight/2-y*zoom)+'px';
    lens.classList.add('is-ready');
  }
  function point(event){
    const rect=image.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    fx=(event.clientX-rect.left)/rect.width;
    fy=(event.clientY-rect.top)/rect.height;
    paint();
  }
  figure.addEventListener('pointermove',point,{passive:true});
  figure.addEventListener('pointerdown',point,{passive:true});
  figure.addEventListener('keydown',event=>{
    const moves={ArrowLeft:[-.04,0],ArrowRight:[.04,0],ArrowUp:[0,-.06],ArrowDown:[0,.06]};
    const delta=moves[event.key];if(!delta)return;
    event.preventDefault();
    fx=Math.max(0,Math.min(1,fx+delta[0]));fy=Math.max(0,Math.min(1,fy+delta[1]));
    paint();
  });
  image.addEventListener('load',paint);
  if('ResizeObserver' in window)new ResizeObserver(paint).observe(image);
  else window.addEventListener('resize',paint,{passive:true});
  paint();
})();
