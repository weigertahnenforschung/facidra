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
  const endpoint = 'https://heritageprint-backend.onrender.com/api/homepage-frames';
  let frames = [], tiles = [], cycle = 0, cycleStart = 0, pos = 0;
  let active = -1, activeTile = null, inView = false, paused = reduced.matches;
  let dragging = false, touching = false, resumeAt = 0, last = 0, raf = 0;
  let gesture = null, suppressClick = false, loaded = false, loading = false;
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
  function measure(keep = active >= 0 ? active : 0) {
    if (!tiles.length || !track.clientWidth) return;
    cycle = tiles[frames.length].offsetLeft - tiles[0].offsetLeft;
    cycleStart = centerOf(tiles[frames.length * 2]);
    // Start in the middle of five identical sets; the outer sets buffer manual swipes.
    pos = centerOf(tiles[frames.length * 2 + keep]);
    track.scrollLeft = pos;
    sync();
  }
  function normalize(value) {
    return cycle > 0 ? cycleStart + mod(value - cycleStart, cycle) : value;
  }
  function setPlayLabel() {
    play.textContent = paused ? 'Play' : 'Pause';
    play.setAttribute('aria-label', paused ? 'Resume automatic frame scrolling' : 'Pause automatic frame scrolling');
  }
  function shouldMove(now) {
    return loaded && inView && !document.hidden && !paused && !dragging && !touching && frames.length > 1 && now >= resumeAt && cycle > 0;
  }
  function tick(now) {
    raf = 0;
    const dt = last ? Math.min((now - last) / 1000, .05) : 0;
    last = now;
    if (shouldMove(now)) {
      // Fractional accumulator matters on browsers which round scrollLeft to whole pixels.
      pos = normalize(pos + 44 * dt);
      track.scrollLeft = pos;
      sync();
    } else {
      pos = track.scrollLeft;
    }
    if (inView && !document.hidden && loaded && !paused && frames.length > 1) raf = requestAnimationFrame(tick);
  }
  function wake() {
    if (!raf && inView && loaded && !paused && !document.hidden && frames.length > 1) {
      pos = track.scrollLeft; last = 0; raf = requestAnimationFrame(tick);
    }
  }
  function chooseTile(tile) {
    if (!tile) return;
    delayAuto();
    // Native smooth scrolling is used only for intentional selection; manual drag is immediate.
    const dest = centerOf(tile);
    track.scrollTo({left:dest,behavior:reduced.matches?'auto':'smooth'});
    wake();
  }
  function step(direction) {
    const current = nearest();
    if (!current) return;
    let i = tiles.indexOf(current);
    if (i <= 0 || i >= tiles.length - 1) {
      track.scrollLeft = normalize(track.scrollLeft);
      i = tiles.indexOf(nearest());
    }
    chooseTile(tiles[i + direction]);
  }
  track.addEventListener('scroll', sync, {passive:true});
  track.addEventListener('wheel', event => {
    if (Math.abs(event.deltaX) > 0 || event.shiftKey) { delayAuto(); wake(); }
  }, {passive:true});
  track.addEventListener('keydown', event => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      step(event.key === 'ArrowRight' ? 1 : -1);
    }
  });
  // Touch devices use the browser's native horizontal scroll and inertial swiping.
  track.addEventListener('touchstart',()=>{touching=true;delayAuto();},{passive:true});
  const endTouch=()=>{touching=false;delayAuto(3500);wake();};
  track.addEventListener('touchend',endTouch,{passive:true});
  track.addEventListener('touchcancel',endTouch,{passive:true});
  // Mouse drag for desktop (clicking a frame without dragging still selects it).
  track.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' || event.button !== 0) return;
    gesture={id:event.pointerId,x:event.clientX,scroll:track.scrollLeft};
    dragging=true; suppressClick=false; delayAuto();
  });
  track.addEventListener('pointermove', event => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx=event.clientX-gesture.x;
    if (Math.abs(dx)<5 && !suppressClick) return;
    suppressClick=true;
    track.classList.add('is-dragging');
    if (!track.hasPointerCapture(event.pointerId)) track.setPointerCapture(event.pointerId);
    track.scrollLeft=gesture.scroll-dx;
    event.preventDefault();
  });
  function endDrag(event) {
    if (!gesture || event.pointerId!==gesture.id) return;
    if (track.hasPointerCapture(event.pointerId)) track.releasePointerCapture(event.pointerId);
    gesture=null;
    dragging=false;
    track.classList.remove('is-dragging');
    delayAuto(); wake();
    setTimeout(()=>{suppressClick=false;},0);
  }
  window.addEventListener('pointerup',endDrag);
  window.addEventListener('pointercancel',endDrag);
  track.addEventListener('click', event => {
    if (suppressClick) {event.preventDefault();return;}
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
    for(let copy=0;copy<5;copy++) frames.forEach((frame,index)=>{
      const tile=document.createElement('button');
      tile.type='button';tile.className='frame-option';
      tile.dataset.index=String(index);
      tile.setAttribute('aria-label',frame.label+' frame');
      const primary=copy===2;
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
