/* Liquid-Animation für „How it works“. Direkt vor </body> einbinden. */
(() => {
  const section = document.getElementById('step-by-step');
  if (!section) return;
  // Kopien ersetzen die Originale, damit das alte Schritt-Skript nicht mehr dazwischenfunkt.
  section.querySelectorAll('.product-steps, .step-preview').forEach(el => el.replaceWith(el.cloneNode(true)));
  const steps = [...section.querySelectorAll('.product-step')];
  const images = [...section.querySelectorAll('.step-preview img')];
  const buttons = [...section.querySelectorAll('.product-cta')];
  const BLUE = '#293e5b', NS = 'http://www.w3.org/2000/svg';

  const style = document.createElement('style');
  style.textContent = `
#step-by-step{position:relative}
#step-by-step .product-progress{display:none}
#step-by-step .lq{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:4}
#step-by-step .lq path{fill:none;stroke:${BLUE};stroke-width:5;stroke-linecap:round;stroke-linejoin:round}
#step-by-step .lq circle{fill:${BLUE}}
#step-by-step .lq .wrap{stroke-width:4;transition:opacity .35s}
#step-by-step .product-cta{border:3px solid transparent;padding:10px 15px;transition:background-color .35s,color .35s,border-color .25s}
#step-by-step .product-cta.lq-white{background:#fff;color:${BLUE}}
#step-by-step .product-cta.lq-done{border-color:${BLUE};animation:lq-pop .6s ease-out}
@keyframes lq-pop{30%{transform:scale(1.06,.94)}55%{transform:scale(.97,1.04)}80%{transform:scale(1.015,.99)}}`;
  document.head.append(style);

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'lq');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<filter id="lq-goo" filterUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB"><feGaussianBlur stdDeviation="2.2"/><feColorMatrix values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 20 -8"/></filter><g filter="url(#lq-goo)"></g>';
  section.append(svg);
  const g = svg.querySelector('g');
  const make = (tag, cls = '') => { const el = document.createElementNS(NS, tag); el.setAttribute('class', cls); g.append(el); return el; };
  const path = cls => { const p = make('path', cls); p.setAttribute('pathLength', '1'); return p; };
  const hook = path(), under = path(), bar = path(), lead = path(), top = path('wrap'), bottom = path('wrap');
  const dot = make('circle'), a = make('circle'), b = make('circle');

  const show = (p, from, to) => {
    p.style.display = to - from > .002 ? '' : 'none';
    p.setAttribute('stroke-dasharray', `${to - from} 2`);
    p.setAttribute('stroke-dashoffset', -from);
  };
  const blob = (c, x, y, r) => { c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', Math.max(0, r)); };
  const at = (c, p, t, r) => { const pt = p.getPointAtLength(p.getTotalLength() * t); blob(c, pt.x, pt.y, r); };
  const hide = (...circles) => circles.forEach(c => c.setAttribute('r', 0));

  let q = { x: 0, y: 0, r: 4 }, run = 0, started = false;

  function layout() {
    const s = section.getBoundingClientRect();
    const rel = r => ({ l: r.left - s.left, t: r.top - s.top, r: r.right - s.left, b: r.bottom - s.top });
    const title = section.querySelector('h2'), range = document.createRange();
    range.selectNodeContents(title);
    const h = rel(title.getBoundingClientRect()), text = rel(range.getBoundingClientRect());
    const st = rel(section.querySelector('.product-steps').getBoundingClientRect());
    const F = parseFloat(getComputedStyle(title).fontSize);
    const base = h.t + .89 * F, x = text.r + .14 * F, barX = st.l + 2.5;
    const uy = Math.min(base + .2 * F, st.t - 6), r = Math.min(10, st.t - uy);
    q = { x: x + .2 * F, y: base - .05 * F, r: Math.max(3.5, .075 * F) };

    // Fragezeichen -> Unterstrich -> Ladebalken
    hook.setAttribute('d', `M${x},${base - .55 * F}C${x},${base - .8 * F} ${x + .4 * F},${base - .8 * F} ${x + .4 * F},${base - .56 * F}C${x + .4 * F},${base - .4 * F} ${q.x},${base - .42 * F} ${q.x},${base - .24 * F}`);
    hook.style.strokeWidth = Math.max(4.5, .12 * F) + 'px';
    under.setAttribute('d', `M${q.x},${q.y}Q${q.x},${uy} ${q.x - .25 * F},${uy}H${barX + r}Q${barX},${uy} ${barX},${uy + r}V${st.t + 3}`);
    bar.setAttribute('d', `M${barX},${st.t + 3}V${st.b - 3}`);

    // Vom Balken um den sichtbaren Button (Desktop oder Mobil)
    const k = rel(buttons.find(el => el.offsetParent).getBoundingClientRect());
    const x0 = k.l + 1.5, x1 = k.r - 1.5, y0 = k.t + 1.5, y1 = k.b - 1.5, ym = (y0 + y1) / 2;
    lead.setAttribute('d', `M${barX},${st.b - 3}V${ym}H${x0}`);
    top.setAttribute('d', `M${x0},${ym}V${y0}H${x1}V${ym}`);
    bottom.setAttribute('d', `M${x0},${ym}V${y1}H${x1}V${ym}`);
  }

  function step(i) {
    steps.forEach((el, j) => { el.classList.toggle('is-current', j === i); el.classList.toggle('is-complete', j < i); });
    images.forEach((img, j) => img.classList.toggle('is-current', j === Math.min(i, 2) || (j === 3 && i === 3)));
  }

  function reset() {
    run++; started = false; layout(); step(0);
    show(hook, 0, 1); blob(dot, q.x, q.y, q.r); hide(a, b);
    [under, bar, lead, top, bottom].forEach(p => show(p, 0, 0));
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

  async function play() {
    const id = run; started = true; layout();
    await tween(900, id);
    // 1. Fragezeichen schmilzt
    await tween(600, id, u => { show(hook, ease(u), 1); blob(dot, q.x, q.y, q.r * (1 + .7 * u)); });
    // 2. Fließt als Unterstrich nach links in den Balken
    await tween(1100, id, u => { show(under, 0, ease(u)); at(a, under, ease(u), 6 - u); blob(dot, q.x, q.y, q.r * 1.7 * (1 - u)); });
    await tween(600, id, u => { const t = .25 * ease(u); show(bar, 0, t); at(a, bar, t, 5); });
    hide(a);
    // 3. Tropfen für Tropfen
    for (let i = 1; i < 4; i++) {
      await tween(1400, id);
      const from = i / 4, to = (i + 1) / 4;
      await tween(320, id, u => at(a, bar, from, 2.5 + 3.5 * u));
      await tween(520, id, u => {
        at(a, bar, from + (to - from) * u * u, 6 - u);
        show(bar, 0, from + (to - from) * ease(Math.max(0, (u - .3) / .7)));
      });
      step(i);
      await tween(260, id, u => at(a, bar, to, 4.5 + 3 * Math.sin(Math.PI * u)));
      hide(a);
    }
    // 4. Zum Button und außen herum
    await tween(1200, id);
    await tween(700, id, u => { show(lead, 0, ease(u)); at(a, lead, ease(u), 6); });
    buttons.forEach(el => el.classList.add('lq-white'));
    await tween(900, id, u => {
      const t = ease(u);
      show(lead, t, 1); show(top, 0, t); show(bottom, 0, t);
      at(a, top, t, 5 - 2 * u); at(b, bottom, t, 5 - 2 * u);
    });
    hide(a, b);
    buttons.forEach(el => el.classList.add('lq-done'));
    top.style.opacity = bottom.style.opacity = 0;
  }

  function finish() {
    started = true; step(3); hide(dot, a, b);
    show(hook, 0, 0); show(under, 0, 1); show(bar, 0, 1);
    buttons.forEach(el => el.classList.add('lq-white', 'lq-done'));
  }

  document.fonts.ready.then(() => {
    reset();
    new ResizeObserver(() => { layout(); if (!started) blob(dot, q.x, q.y, q.r); }).observe(section);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
    new IntersectionObserver(([e]) => { if (e.intersectionRatio >= .89 && !started) play(); }, { threshold: .9 })
      .observe(section.querySelector('.product-steps'));
    new IntersectionObserver(([e]) => { if (!e.isIntersecting && started) reset(); }).observe(section);
  });
})();
