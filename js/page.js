/*
 * page.js — ties the page to the field.
 * The section crossing the viewport's midline names the formation (data-form) and where
 * it sits (data-box: "device" for the title-page device, otherwise the right half on wide
 * screens, or a dimmed band behind the text on narrow ones).
 *
 * Iteration aids: ?form=<name> pins one formation; ?fps shows frame rate; ?n=<count>
 * sets the pool size.
 */
(function () {
  'use strict';

  const F = window.Field;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const Q = new URLSearchParams(location.search);
  const pinned = Q.get('form');
  const bare = Q.has('bare'); // ?bare: the figure alone, filling the window

  /* Figure captions live in index.html (#captions), so they are encrypted with the copy. */
  const CAPTIONS = JSON.parse($('#captions').textContent);

  const device = $('.device');
  const plate = $('#plate'), plateNo = $('#plateNo'), plateTxt = $('#plateTxt');
  /* Wide screens: figures stand in the right half, and the pinned pillars switch figure by
     scroll step. Narrow screens: no pinning; each figure is set in its section's .slot. */
  const formsWide = $$('[data-form]');
  const formsNarrow = $$('[data-form]:not(.step), [data-form-narrow]');
  const rail = $$('.rail a');
  const pillars = $('#pillars'), pills = $$('.pillar'), bars = $$('.progress b');
  const ask = $('#ask');
  let heroAlt = false, shown = '';

  /* A box in page coordinates that scrolls with the page (follow), or a fixed viewport box. */
  function pageBox(el) {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top + scrollY, w: r.width, h: r.height, dim: 1, follow: true };
  }
  function box(kind, el) {
    const w = innerWidth, h = innerHeight;
    if (bare) return { x: w * 0.05, y: h * 0.07, w: w * 0.9, h: h * 0.86, dim: 1, follow: false };
    if (kind === 'device') return pageBox(device);
    if (w < 900) {
      const slot = el && el.querySelector('.slot');
      return slot ? pageBox(slot) : { x: w * 0.06, y: h * 0.1, w: w * 0.88, h: h * 0.4, dim: 0.3 };
    }
    return { x: w * 0.5, y: h * 0.11, w: w * 0.45, h: h * 0.7, dim: 1 };
  }

  function show(name, kind, el) {
    const b = box(kind, el);
    F.set(name, b, { dim: b.dim, follow: !!b.follow });
    if (name === shown) return;
    shown = name;
    const c = CAPTIONS[name];
    plate.classList.toggle('on', !!c);
    if (c) { plateNo.textContent = c[0]; plateTxt.textContent = c[1]; }
  }

  /* Split the question into words, so they can be lit one by one as it scrolls past. */
  function split(el) {
    const out = [];
    (function walk(n) {
      for (const c of [...n.childNodes]) {
        if (c.nodeType !== 3) { walk(c); continue; }
        const frag = document.createDocumentFragment();
        for (const tok of c.textContent.split(/(\s+)/)) {
          if (!tok) continue;
          if (/^\s+$/.test(tok)) { frag.append(tok); continue; }
          const s = document.createElement('span');
          s.className = 'w'; s.textContent = tok;
          frag.append(s); out.push(s);
        }
        c.replaceWith(frag);
      }
    })(el);
    return out;
  }
  const words = split(ask);
  if (RM) words.forEach(w => w.classList.add('on'));

  let ticking = false;
  function update() {
    ticking = false;
    // On narrow screens the figure sits at the top of its section, so hand over earlier.
    const vh = innerHeight, mid = vh * (innerWidth >= 900 ? 0.5 : 0.75);

    if (!pinned) {
      let best = null, bh = Infinity;
      for (const el of innerWidth >= 900 ? formsWide : formsNarrow) {
        const r = el.getBoundingClientRect();
        if (r.top <= mid && r.bottom > mid && r.height < bh) { best = el; bh = r.height; }
      }
      if (best) {
        let name = best.dataset.form || best.dataset.formNarrow;
        if (name === 'monogram' && heroAlt) name = 'instauratio';
        show(name, best.dataset.box || 'right', best);
        if (best.dataset.step) pills.forEach((p, k) => p.classList.toggle('on', k === +best.dataset.step));
        const sec = best.closest('[data-rail]');
        rail.forEach(a => a.classList.toggle('on', !!sec && a.hash === '#' + sec.id));
      }
    }

    const pr = pillars.getBoundingClientRect();
    const p = clamp(-pr.top / (pr.height - vh), 0, 1);
    bars.forEach((b, k) => { b.style.transform = `scaleX(${clamp(3 * p - k, 0, 1)})`; });

    if (!RM) {
      const ar = ask.getBoundingClientRect();
      const q = clamp((vh * 0.85 - ar.top) / (ar.height + vh * 0.35), 0, 1);
      words.forEach((w, k) => w.classList.toggle('on', (k + 0.5) / words.length < q));
    }
  }
  const req = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
  addEventListener('scroll', req, { passive: true });

  let rt;
  addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => { F.resize(); shown = ''; if (pinned) pin(); update(); }, 150);
  });

  /* Hovering the device lets the monogram spell out the motto; a tap does the same on touch. */
  device.addEventListener('pointerenter', e => { if (e.pointerType !== 'touch') { heroAlt = true; req(); } });
  device.addEventListener('pointerleave', e => { if (e.pointerType !== 'touch') { heroAlt = false; req(); } });
  device.addEventListener('click', () => { heroAlt = !heroAlt; req(); });

  /* The contents: like a quarterly's cover, the page's own table of contents. */
  const btn = $('.contents-btn'), panel = $('#contents');
  function contents(open) {
    document.body.classList.toggle('contents-open', open);
    btn.setAttribute('aria-expanded', String(open));
    btn.textContent = open ? 'Close' : 'Contents';
    panel.hidden = !open;
    if (open) $('a', panel).focus();
  }
  btn.addEventListener('click', () => contents(panel.hidden));
  $$('a', panel).forEach(a => a.addEventListener('click', () => contents(false)));
  addEventListener('keydown', e => { if (e.key === 'Escape' && !panel.hidden) { contents(false); btn.focus(); } });

  /* Lux / Nox: light and dark. Follows the system until the reader chooses, and the choice
     is remembered. Both states are always shown; the current one carries the rubric
     underline. Changing it fades the page and re-inks the figures, with a ring from the switch. */
  const root = document.documentElement, themeBtns = $$('.theme button');
  const sysDark = matchMedia('(prefers-color-scheme: dark)');
  const isDark = () => (root.dataset.theme ? root.dataset.theme === 'dark' : sysDark.matches);
  function markTheme() {
    const cur = isDark() ? 'dark' : 'light';
    themeBtns.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.set === cur)));
  }
  let turning;
  themeBtns.forEach(b => b.addEventListener('click', () => {
    const next = b.dataset.set;
    if ((next === 'dark') === isDark()) return;
    if (!RM) {
      root.classList.add('turning');
      clearTimeout(turning);
      turning = setTimeout(() => root.classList.remove('turning'), 700);
    }
    root.dataset.theme = next;
    try { localStorage.setItem('oi-theme', next); } catch (e) { /* private browsing */ }
    markTheme();
    const r = b.getBoundingClientRect();
    F.recolor(r.left + r.width / 2, r.top + r.height / 2);
  }));
  sysDark.addEventListener('change', markTheme);
  markTheme();

  /* Gentle reveal of text blocks. */
  if (!RM && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver(es => es.forEach(e => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }), { rootMargin: '0px 0px -12% 0px' });
    $$('.rv').forEach(el => io.observe(el));
  } else {
    $$('.rv').forEach(el => el.classList.add('in'));
  }

  function pin() {
    const kind = pinned === 'monogram' || pinned === 'instauratio' ? 'device' : 'right';
    show(pinned, kind);
  }

  /* Text formations are sampled from Libre Caslon, so wait (briefly) for it. */
  const fontReady = document.fonts
    ? Promise.race([document.fonts.load('400 100px "Libre Caslon Display"'), new Promise(r => setTimeout(r, 2500))])
    : Promise.resolve();
  fontReady.then(() => { if (pinned) pin(); update(); });
})();
