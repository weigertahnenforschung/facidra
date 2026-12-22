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
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const endpoint = 'https://heritageprint-backend.onrender.com/api/homepage-frames?v=2';
  let frames = [], tiles = [], cycle = 0, cycleStart = 0, pos = 0, middleCopy = 2;
  let active = -1, activeTile = null, inView = false, paused = reduced.matches;
  let dragging = false, motion = null, resumeAt = 0, last = 0, raf = 0;
  let gesture = null, suppressUntil = 0, loaded = false, loading = false;
  const delayAuto = (ms = 2600) => { resumeAt = performance.now() + ms; };
  const mod = (value, n) => ((value % n) + n) % n;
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
    preview.src = frame.url;
    preview.hidden = false;
    art.classList.add('has-frame');
    caption.textContent = frame.label;
    art.setAttribute('aria-label', frame.label + ' decoration around a sample genealogy name box');
    tiles.forEach(t => {
      if (t.dataset.primary === 'true') t.setAttribute('aria-pressed', String(Number(t.dataset.index) === index));
    });
  }
  function centerOf(tile) { return tile.offsetLeft + tile.offsetWidth / 2 - track.clientWidth / 2; }
  function nearest() {
    if (!tiles.length) return null;
    const middle = track.scrollLeft + track.clientWidth / 2;
    let selected = tiles[0], distance = Infinity;
    for (const tile of tiles) {
      const d = Math.abs(tile.offsetLeft + tile.offsetWidth / 2 - middle);
      if (d < distance) { distance = d; selected = tile; }
    }
    return selected;
  }
  function sync() {
    const tile = nearest();
    if (tile) show(Number(tile.dataset.index), tile);
    return tile;
  }
  // Every input uses the same cyclic coordinate. The real scrollbar is only
  // a rendering surface: it is always rebased into the central identical copy.
  function normalize(value) {
    return cycle > 0 ? cycleStart + mod(value - cycleStart, cycle) : value;
  }
  function applyPosition(value) {
    pos = normalize(value);
    track.scrollLeft = pos;
    sync();
  }
  function measure(keep = active >= 0 ? active : 0) {
    if (!tiles.length || !track.clientWidth) return;
    motion = null;
    cycle = tiles[frames.length].offsetLeft - tiles[0].offsetLeft;
    cycleStart = centerOf(tiles[frames.length * middleCopy]);
    applyPosition(centerOf(tiles[frames.length * middleCopy + keep]));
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
      // Keep fractional movement to avoid stalling on rounded scrollLeft.
      applyPosition(pos + 44 * dt);
    }
    if (inView && !document.hidden && loaded && (motion || (!paused && frames.length > 1))) raf = requestAnimationFrame(tick);
  }
  function wake() {
    if (!raf && inView && loaded && !document.hidden && (motion || (!paused && frames.length > 1))) {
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
    animateBy(centerOf(tile) - track.scrollLeft);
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
  track.addEventListener('scroll', () => {
    // Programmatic writes may round by a pixel. Do not lose fractional
    // motion, but keep focus/native scroll actions cyclic as well.
    if (!cycle) return;
    if (Math.abs(track.scrollLeft - pos) > 1.1) applyPosition(track.scrollLeft);
    else sync();
  }, {passive:true});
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
        animateBy(Math.max(-480,Math.min(480,finished.velocity*170)),380);
      }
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
    paused=!paused; setPlayLabel(); delayAuto(0); wake();
  });
  reduced.addEventListener('change',()=>{paused=reduced.matches;setPlayLabel();wake();});
  document.addEventListener('visibilitychange',wake);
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
      const img=document.createElement('img');img.src=frame.url;img.alt='';img.draggable=false;
      tile.append(img);fragment.append(tile);tiles.push(tile);
    });
    track.replaceChildren(fragment);
    shell.hidden=false;
    controls.hidden=frames.length<2;
    status.hidden=true;
    loaded=true;setPlayLabel();
    measure(0); wake();
  }
  async function load() {
    if (loading || loaded) return;
    loading=true;
    status.hidden=false;status.textContent='Loading frames…';
    try {
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),60000);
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
      status.textContent='Frame preview is temporarily unavailable.';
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
    preloadObserver.observe(section);
    const visibilityObserver=new IntersectionObserver(entries=>{
      inView=entries[0].isIntersecting;
      if (inView) wake();
    },{threshold:0});
    visibilityObserver.observe(section);
  } else {inView=true;load();}
  if('ResizeObserver' in window) new ResizeObserver(()=>{if(loaded)measure();}).observe(track);
  else window.addEventListener('resize',()=>{if(loaded)measure();},{passive:true});
})();
