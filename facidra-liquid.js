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

  const heading = section.querySelector('h2');
  const mark = document.createElement('span'), baseline = document.createElement('span');
  mark.className = 'lq-mark'; mark.textContent = '?'; mark.setAttribute('aria-hidden', 'true');
  baseline.className = 'lq-base';
  heading.append(mark, baseline);

  const style = document.createElement('style');
  style.textContent = `
#step-by-step{position:relative}
#step-by-step .product-progress{display:none}
#step-by-step h2{white-space:nowrap}
#step-by-step .lq-mark{display:inline-block;color:${BLUE};transform-origin:bottom;margin-left:.14em}
#step-by-step .lq-base{display:inline-block;width:0;height:0}
#step-by-step .lq{position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:4}
#step-by-step .lq path{fill:none;stroke:${BLUE};stroke-width:5;stroke-linecap:butt;stroke-linejoin:round}
#step-by-step .lq circle{fill:${BLUE}}
#step-by-step .lq .wrap{stroke-width:3;stroke-linejoin:miter}
#step-by-step .product-cta{border:3px solid transparent;padding:10px 15px;transition:background-color .35s,color .35s}
#step-by-step .product-cta.lq-white{background:#fff;color:${BLUE}}
#step-by-step .product-cta.lq-done{border-color:${BLUE};animation:lq-pop .45s ease-out}
@keyframes lq-pop{40%{transform:scale(1.02,.975)}70%{transform:scale(.995,1.006)}}`;
  document.head.append(style);

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'lq');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = '<g></g>';
  section.append(svg);
  const g = svg.querySelector('g');
  const make = (tag, cls = '') => { const el = document.createElementNS(NS, tag); el.setAttribute('class', cls); g.append(el); return el; };
  const path = cls => { const p = make('path', cls); p.setAttribute('pathLength', '1'); return p; };
  const under = path(), bar = path(), lead = path(), top = path('wrap'), bottom = path('wrap');
  const dot = make('circle');

  const show = (p, from, to) => {
    p.style.display = to - from > .002 ? '' : 'none';
    p.setAttribute('stroke-dasharray', `${to - from} 2`);
    p.setAttribute('stroke-dashoffset', -from);
  };
  const blob = (c, x, y, r) => { c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', Math.max(0, r)); };

  let q = { x: 0, y: 0, r: 4 }, run = 0, started = false;

  function layout() {
    const s = section.getBoundingClientRect();
    const rel = r => ({ l: r.left - s.left, t: r.top - s.top, r: r.right - s.left, b: r.bottom - s.top });
    const m = rel(mark.getBoundingClientRect()), base = rel(baseline.getBoundingClientRect()).t;
    const st = rel(section.querySelector('.product-steps').getBoundingClientRect());
    const F = parseFloat(getComputedStyle(heading).fontSize);
    const barX = st.l + 2.5;
    const uy = Math.min(base + .2 * F, st.t - 6), r = Math.min(10, st.t - uy);
    q = { x: m.l + (m.r - m.l + .045 * F) * .45, y: base - .07 * F, r: Math.max(3.5, .075 * F) };

    // Fragezeichen -> Unterstrich -> Ladebalken
    under.setAttribute('d', `M${q.x},${q.y}Q${q.x},${uy} ${q.x - .25 * F},${uy}H${barX + r}Q${barX},${uy} ${barX},${uy + r}V${st.t + 3}`);
    bar.setAttribute('d', `M${barX},${st.t + 3}V${st.b - 3}`);

    // Vom Balken um den sichtbaren Button (Desktop oder Mobil)
    const k = rel(buttons.find(el => el.offsetParent).getBoundingClientRect());
    const x0 = k.l + 1.5, x1 = k.r - 1.5, y0 = k.t + 1.5, y1 = k.b - 1.5, ym = (y0 + y1) / 2;
    // Steht der Balken bündig über dem Button, an der oberen Ecke andocken, sonst seitlich in der Mitte.
    const sy = barX <= k.l + 8 ? y0 : ym;
    lead.setAttribute('d', `M${barX},${st.b - 3}V${sy}L${x0},${sy}`);
    top.setAttribute('d', `M${x0},${sy}V${y0}H${x1}V${ym}`);
    bottom.setAttribute('d', `M${x0},${sy}V${y1}H${x1}V${ym}`);
  }

  function step(i) {
    steps.forEach((el, j) => { el.classList.toggle('is-current', j === i); el.classList.toggle('is-complete', j < i); });
    images.forEach((img, j) => img.classList.toggle('is-current', j === Math.min(i, 2) || (j === 3 && i === 3)));
  }

  function reset() {
    run++; started = false; layout(); step(0);
    dot.setAttribute('r', 0); mark.style.visibility = mark.style.clipPath = mark.style.transform = ''; 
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
    await tween(2000, id);
    // 1. Fragezeichen schmilzt
    await tween(600, id, u => {
      const e = ease(u);
      mark.style.clipPath = `inset(${100 * e}% -10% -10% -10%)`;
      mark.style.transform = `scaleY(${1 - .25 * e})`;
      blob(dot, q.x, q.y, q.r * Math.min(1, 1.6 * e));
    });
    mark.style.visibility = 'hidden';
    // 2. Fließt als Unterstrich nach links in den Balken
    await tween(1100, id, u => { show(under, 0, ease(u)); blob(dot, q.x, q.y, q.r * (1 - ease(u))); });
    await tween(600, id, u => { const t = .25 * ease(u); show(bar, 0, t); });
    // 3. Schlange wächst Schritt für Schritt
    for (let i = 1; i < 4; i++) {
      await tween(1150, id);
      await tween(550, id, u => show(bar, 0, (i + ease(u)) / 4));
      step(i);
    }
    // 4. Zum Button und außen herum
    await tween(1150, id);
    const len = lead.getTotalLength(), k = len / (len + top.getTotalLength());
    await tween(1300, id, u => {
      const t = ease(u), w = Math.max(0, (t - k) / (1 - k));
      show(lead, w, Math.min(1, t / k));
      show(top, 0, w); show(bottom, 0, w);
      if (w > 0) buttons.forEach(el => el.classList.add('lq-white'));
    });
    buttons.forEach(el => el.classList.add('lq-done'));
    top.style.opacity = bottom.style.opacity = 0;
    await tween(250, id);
    const l1 = under.getTotalLength(), l2 = bar.getTotalLength();
    await tween(800, id, u => {
      const d = ease(u) * (l1 + l2);
      show(under, Math.min(1, d / l1), 1);
      show(bar, Math.max(0, (d - l1) / l2), 1);
    });
    await tween(4000, id);
    reset();
    play();
  }

  function finish() {
    started = true; step(3); dot.setAttribute('r', 0);
    mark.style.visibility = 'hidden';
    buttons.forEach(el => el.classList.add('lq-white', 'lq-done'));
  }

  document.fonts.ready.then(() => {
    reset();
    new ResizeObserver(() => { layout(); }).observe(section);
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return finish();
    new IntersectionObserver(([e]) => { if (e.intersectionRatio >= .89 && !started) play(); }, { threshold: .9 })
      .observe(section.querySelector('.product-steps'));
    new IntersectionObserver(([e]) => { if (!e.isIntersecting && started) reset(); }).observe(section);
  });
})();
