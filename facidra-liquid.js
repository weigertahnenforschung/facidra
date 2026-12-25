/* Liquid-Animation für „How it works“. Direkt vor </body> einbinden. */
(() => {
  const section = document.getElementById('step-by-step');
  if (!section) return;
  // Kopien ersetzen die Originale, damit das alte Schritt-Skript nicht mehr dazwischenfunkt.
  section.querySelectorAll('.product-steps, .step-preview').forEach(el => el.replaceWith(el.cloneNode(true)));
  const steps = [...section.querySelectorAll('.product-step')];
  const images = [...section.querySelectorAll('.step-preview img')];
  const buttons = [...section.querySelectorAll('.product-cta')];
  const loader=document.createElement('div');
  loader.className='lq-file-loader';loader.hidden=true;
  loader.setAttribute('aria-hidden','true');
  loader.innerHTML='<span>File is loading</span><div class="lq-file-track"><i></i></div>';
  section.querySelector('.step-preview').append(loader);
  const fill=loader.querySelector('i');
  const empty=document.createElement('div');empty.className='lq-file-loader';empty.hidden=true;empty.textContent='No file yet';empty.setAttribute('aria-hidden','true');section.querySelector('.step-preview').append(empty);
  const progress=u=>fill.style.transform='scaleX('+Math.max(0,Math.min(1,u))+')';
  const BLUE = '#293e5b', NS = 'http://www.w3.org/2000/svg';

  const heading = section.querySelector('h2');
  const mark = document.createElement('span'), baseline = document.createElement('span');
  mark.className = 'lq-mark'; mark.setAttribute('aria-hidden', 'true');
  baseline.className = 'lq-base';
  const upper = document.createElement('span'), dotEl = document.createElement('span');
  upper.textContent = dotEl.textContent = '?'; dotEl.className = 'lq-dot';
  mark.append(upper, dotEl);
  heading.append(mark, baseline);

  const style = document.createElement('style');
  style.textContent = `
#step-by-step{position:relative}
#step-by-step .lq-file-loader{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;z-index:2;color:#293e5b;font:500 clamp(11px,1.4vw,15px)/1.3 system-ui,sans-serif;pointer-events:none}
#step-by-step .lq-file-loader[hidden]{display:none}
#step-by-step .lq-file-track{width:64%;max-width:180px;height:4px;background:#293e5b20;overflow:hidden;border-radius:2px}
#step-by-step .lq-file-track i{display:block;width:100%;height:100%;background:#293e5b;transform:scaleX(0);transform-origin:left center}
#step-by-step .product-progress{display:none}
#step-by-step .product-step h3,#step-by-step .product-step>span{transition:none!important}
body #step-by-step .product-step h3{white-space:nowrap!important;font-weight:600!important}
@media(max-width:767px){body #step-by-step .product-step h3{font-size:clamp(8px,2.55vw,12px)!important;letter-spacing:-.035em!important}body #step-by-step .product-step{gap:3px!important;padding-inline:5px!important}}
#step-by-step h2{white-space:nowrap;transform:scaleY(1.16);transform-origin:left center}
#step-by-step .lq-mark{display:inline-block;color:${BLUE};position:relative;margin-left:.09em}
#step-by-step .lq-mark span{display:block}
#step-by-step .lq-mark .lq-dot{position:absolute;left:0;top:0}
#step-by-step .lq-base{display:inline-block;width:0;height:0}
#step-by-step .lq{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:4}
#step-by-step .lq path{fill:none;stroke:${BLUE};stroke-width:4;stroke-linecap:butt;stroke-linejoin:round}
#step-by-step .lq circle{fill:${BLUE}}
#step-by-step .lq .wrap{stroke-width:4;stroke-linejoin:miter;stroke-linecap:square}
#step-by-step .product-cta{border:4px solid transparent;padding:9px 14px;transition:background-color .35s,color .35s}
#step-by-step .product-cta.lq-white{background:#fff;color:${BLUE}}
#step-by-step .product-cta.lq-done{border-color:${BLUE};animation:lq-pop .45s ease-out}
@media(max-width:767px){
#step-by-step{padding:34px 5vw 30px;gap:22px;grid-template-columns:minmax(0,1fr)}
#step-by-step .product-copy h2{font-size:clamp(29px,8vw,38px);margin:0 0 24px;text-align:left;transform-origin:left center}
#step-by-step .product-steps{margin:0;position:relative}
#step-by-step .product-step{padding:12px 10px 12px 12px;border:0;position:relative;min-height:44px;box-sizing:border-box}
#step-by-step .product-step:not(:first-of-type)::before{content:'';position:absolute;top:0;left:12px;right:12px;border-top:1px solid #ded9ce}
#step-by-step .product-step h3{font-size:15px;line-height:1.35;margin:0}
#step-by-step .product-preview{display:flex;flex-direction:column;align-items:stretch;gap:0;width:100%}
#step-by-step .product-preview .step-preview{order:1;margin:0 0 18px;width:100%}
#step-by-step .product-preview .step-preview img.step-detail{width:43%;right:0;bottom:-6%}
#step-by-step .product-note{order:2;font-size:11px;margin:6px 0 0;text-align:left}
#step-by-step .product-cta-mobile{order:0;align-self:flex-start;margin:0 0 22px 12px;font-size:14px;border-width:2px;padding:10px 14px}
#step-by-step .lq path,#step-by-step .lq .wrap{stroke-width:2.5}
}
@keyframes lq-pop{40%{transform:scale(1.02,.975)}70%{transform:scale(.995,1.006)}}`;
  document.head.append(style);

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'lq');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<g></g>';
  section.append(svg);
  const g = svg.querySelector('g');
  const make = (tag, cls = '') => { const el = document.createElementNS(NS, tag); el.setAttribute('class', cls); g.append(el); return el; };
  const path = cls => { const p = make('path', cls); return p; };
  const under = path(), bar = path(), lead = path(), top = path('wrap'), bottom = path('wrap');
  const loops = steps.map(()=>[path('wrap'),path('wrap')]); const links = steps.map(()=>path());

  const show = (p, from, to) => {
    p.style.visibility = to - from > .002 ? 'visible' : 'hidden';
    const length = p.getTotalLength(); if (!Number.isFinite(length) || length <= 0) return;
    p.removeAttribute('pathLength');
    p.setAttribute('stroke-dasharray', `${Math.max(0,to-from)*length} ${2*length}`);
    p.setAttribute('stroke-dashoffset', -from*length);
  };

  let q = { x: 0, y: 0, clip: 0 }, run = 0, started = false;

  // Lage des unteren Punkts im „?“ der Überschriftenschrift
  function measureDot() {
    const cs = getComputedStyle(heading), F = parseFloat(cs.fontSize), S = Math.ceil(F * 2);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = S;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    ctx.fillText('?', F * .5, F * 1.4);
    const px = ctx.getImageData(0, 0, S, S).data;
    const columns = y => [...Array(S).keys()].filter(x => px[(y * S + x) * 4 + 3] > 127);
    let bottom = S - 1;
    while (bottom > 0 && !columns(bottom).length) bottom--;
    let top = bottom, ink = columns(bottom);
    if (!ink.length) return {x: F*.23,y:-F*.08,top:-F*.14};
    while (top > 0 && columns(top - 1).length) ink = ink.concat(columns(--top));
    return { x: (Math.min(...ink) + Math.max(...ink) + 1) / 2 - F * .5, y: (top + bottom + 1) / 2 - F * 1.4, top: top - F * 1.4 };
  }

  function layout() {
    const s = section.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${section.clientWidth} ${section.clientHeight}`);
    const rel = r => ({ l: r.left - s.left, t: r.top - s.top, r: r.right - s.left, b: r.bottom - s.top });
    const m = rel(mark.getBoundingClientRect()), base = rel(baseline.getBoundingClientRect()).t;
    const st = rel(section.querySelector('.product-steps').getBoundingClientRect());
    const F = parseFloat(getComputedStyle(heading).fontSize);
    const barX = st.l + 2;
    const uy = Math.min(base + .38 * F, st.t - 6), r = 4;
    const d = measureDot();
    const scaleY = 1.16;
    q = { x: m.l + d.x, y: base + d.y*scaleY, clip: (base-m.t)/scaleY + d.top - 1 };
    upper.style.transformOrigin = dotEl.style.transformOrigin = `${d.x}px ${(base-m.t)/scaleY + d.y}px`;
    upper.style.clipPath = `inset(-20% -10% calc(100% - ${q.clip}px) -10%)`;
    dotEl.style.clipPath = `inset(${q.clip}px -10% -20% -10%)`;

    const boxes=steps.map(el=>rel(el.getBoundingClientRect()));
    const button=buttons.find(el=>el.getClientRects().length);
    if(!button)return;
    const k=rel(button.getBoundingClientRect());
    const outline=(box,el)=>{
      const x=box.l,y=box.t,X=box.r,Y=box.b,c=Math.max(x,Math.min(X,q.x));
      const r=Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius)||0,(X-x)/2,(Y-y)/2);
      return {c,y,Y,d:[`M${c},${y}H${X-r}Q${X},${y} ${X},${y+r}V${Y-r}Q${X},${Y} ${X-r},${Y}H${c}`,`M${c},${y}H${x+r}Q${x},${y} ${x},${y+r}V${Y-r}Q${x},${Y} ${x+r},${Y}H${c}`]};
    };
    const outlines=boxes.map((box,i)=>outline(box,steps[i]));
    const target=outline(k,button);
    const first=outlines[0];
    under.setAttribute('d',`M${q.x},${q.y}V${first.y}`);
    outlines.forEach((o,i)=>{
      loops[i].forEach((p,j)=>p.setAttribute('d',o.d[j]));
      const next=outlines[i+1]||target;
      // Travel down the centre, behind the compartment, then emerge below it.
      links[i].setAttribute('d',`M${o.c},${o.Y}V${next.y}`);
    });
    top.setAttribute('d',target.d[0]); bottom.setAttribute('d',target.d[1]);
    [bar,lead].forEach(p=>p.setAttribute('d','M0,0'));

  }

  function step(i) {
    loader.hidden=true;empty.hidden=i>=0;if(i<0)progress(0);
    steps.forEach((el, j) => { el.classList.toggle('is-current', j === i); el.classList.toggle('is-complete', j < i); });
    images.forEach((img, j) => img.classList.toggle('is-current', i >= 0 && (j === Math.min(i, 2) || (j === 3 && i === 3))));
  }

  function reset() {
    run++; started = false; layout(); step(-1);
    upper.style.visibility = upper.style.transform = dotEl.style.transform = dotEl.style.visibility = ''; 
    [under, bar, lead, top, bottom,...loops.flat(),...links].forEach(p => show(p, 0, 0));
    top.style.opacity = bottom.style.opacity = 1;
    buttons.forEach(el => el.classList.remove('lq-white', 'lq-done'));
  }

  // Bricht bei reset() ab; pausiert automatisch in verdeckten Tabs.
  const tween = (ms, id, fn = () => {}) => new Promise(done => {
    let t0;
    const frame = now => {
      if (id !== run) return;
      t0 ??= now;
      const u = Math.min(1, (now - t0) / ms);
      fn(u);
      if (u < 1) requestAnimationFrame(frame); else done();
    };
    requestAnimationFrame(frame);
  });
  const ease = u => u < .5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;

  const hero = document.querySelector('.facidra-hero');
  const phase = () => Number(hero?.dataset.heroSlide || 0);
  const waitPhase = (target,id) => new Promise(done=>{const start=performance.now();function tick(){if(id!==run)return;if(phase()===target || performance.now()-start>=2500)done();else requestAnimationFrame(tick)}tick()});
  async function play() {
    const id = run; started = true; layout();
    if(phase()!==0) await waitPhase(0,id);
    await tween(700, id);
    // 1. Fragezeichen schmilzt
    const F = parseFloat(getComputedStyle(heading).fontSize);
    await tween(450, id, u => {
      const hop = Math.sin(Math.min(1, u / .35) * Math.PI / 2), e = Math.max(0, (u - .35) / .65) ** 2;
      upper.style.transform = `translateY(${-.14 * F * hop * (1 - e)}px) scale(${1 - e})`;
    });
    upper.style.visibility = 'hidden';
    // 2. Schlange verlässt den Punkt und wandert zum ersten Schritt
    // One continuous distance interval, measured in actual SVG pixels.
    function snake(paths, head, length) {
      let offset=0;
      for(const p of paths){
        const n=p.getTotalLength();
        const from=Math.max(0,Math.min(n,head-length-offset));
        const to=Math.max(0,Math.min(n,head-offset));
        show(p, n?from/n:0, n?to/n:0);
        offset+=n;
      }
    }
    await tween(320,id,u=>{show(under,0,ease(u));if(u>=.75){loader.hidden=false;empty.hidden=true;progress((u-.75)*.8);}});
    for(let i=0;i<4;i++){
      await waitPhase((i+1)%4,id);
      if(i!==0)step(i);
      await tween(420,id,u=>{show(i?links[i-1]:under,ease(u),1);loops[i].forEach(p=>show(p,0,ease(u)));if(i===0&&u<.55){loader.hidden=false;empty.hidden=true;progress(.2+.8*u/.55);}else if(i===0&& !loader.hidden){progress(1);step(0);}});
      await tween(140,id);
      await tween(240,id,u=>{loops[i].forEach(p=>show(p,ease(u),1));show(links[i],0,ease(u));});
    }
    await tween(520,id,u=>{
      show(links[3],ease(u),1);show(top,0,ease(u));show(bottom,0,ease(u));
      buttons.forEach(el=>el.classList.add('lq-white'));
    });
    buttons.forEach(el => el.classList.add('lq-done'));
    top.style.opacity = bottom.style.opacity = 0;
    await tween(100,id);
    reset();
    play();
  }

  function finish() {
    started = true; step(3);
    upper.style.visibility = 'hidden';
    buttons.forEach(el => el.classList.add('lq-white', 'lq-done'));
  }

  Promise.race([document.fonts.ready, new Promise(resolve=>setTimeout(resolve,1500))]).then(() => {
    reset();
    if ('ResizeObserver' in window) new ResizeObserver(() => { layout(); }).observe(section);
    // Mobile keeps the requested liquid demo even when iOS Reduce Motion is enabled.
    // Keep the workflow demonstration active on desktop and mobile.
    const check = () => { const r=section.getBoundingClientRect(), h=heading.getBoundingClientRect(), vh=window.visualViewport?.height || innerHeight; if(r.bottom<=0 || r.top>=vh){if(started)reset();} else if(!started && h.bottom+24<vh && r.bottom>0){play();} };
    window.addEventListener('scroll',check,{passive:true});window.addEventListener('resize',check,{passive:true});window.addEventListener('pageshow',check);if ('IntersectionObserver' in window) new IntersectionObserver(check,{threshold:[0,.1,.5]}).observe(section);window.visualViewport?.addEventListener('resize',check);check();
  });
})();
