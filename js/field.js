/*
 * field.js — the computed plate behind the page.
 *
 * A fixed pool of points on one Canvas 2D surface. Each section of the page names a
 * formation; every point springs toward the target that formation assigns it, so
 * changing the formation makes the swarm re-form.
 *
 * The physics follows si.gov (spring 0.045, damping 0.84, glyphs sampled from an
 * offscreen canvas). Its known weaknesses are fixed here:
 *   - fixed-timestep physics, so motion runs at the same speed at 60 or 120 Hz;
 *   - no per-frame allocation: state lives in typed arrays, and points are drawn in
 *     colour/alpha batches built by a counting sort;
 *   - the loop stops while the tab is hidden;
 *   - prefers-reduced-motion gets a true still image, with no animation loop at all.
 *
 * Formations are engraved rather than filled: most are polylines in a small design
 * space, with points laid at even intervals along them, so the figure reads as
 * line-work and can be "drawn" in construction order (the reveal).
 */
(function () {
  'use strict';

  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const Q = new URLSearchParams(location.search);
  const canvas = document.getElementById('field');
  const g = canvas.getContext('2d');

  const TAU = Math.PI * 2;
  const GOLD = Math.PI * (3 - Math.sqrt(5)); // the golden angle
  const STEP = 1 / 60;                        // physics tick, seconds
  const K = 0.045;                            // spring toward target, per tick
  const DAMP = 0.84;                          // velocity kept per tick
  const REPEL_R = 110, REPEL_F = 4.5;
  const DISPLAY = '"Libre Caslon Display", "Adobe Caslon Pro", Georgia, serif';
  const ALPHA = [0.14, 0.38, 0.66, 0.94];     // four alpha levels per colour

  let W = 0, H = 0, N = 0;
  let px, py, vx, vy, tx, ty, ta, ts, tc, tang, hx, hy, hr, ds, bucket, perm, order;
  const counts = new Uint32Array(12), cursor = new Uint32Array(12);
  let colors = ['#1f1a14', '#7a2230', '#6b5e4e']; // ink, oxblood, ink-muted
  const pointer = { x: -1e4, y: -1e4 };
  const waves = [];
  let dim = 1, dimTo = 1;
  let active = null;
  const cache = new Map();
  let clock = 0, last = 0, acc = 0, raf = 0, lastScroll = scrollY;
  const fpsOn = Q.has('fps');
  const MARK = window.Marks.get(Q.get('mark'));   // ?mark=<id>: the shape of each point
  const MS = parseFloat(Q.get('ms')) || 1;          // ?ms=<n>: scale every mark
  const HATCH = window.Marks.HATCH;
  let fps = 60;

  /* ---------- pool ---------- */

  function cssColors() {
    const cs = getComputedStyle(document.documentElement);
    return ['--ink', '--oxblood', '--ink-muted'].map(v => cs.getPropertyValue(v).trim() || '#000');
  }
  function readColors() { colors = cssColors(); fade = null; }

  /* On a theme change the ink fades to the new colours over FADE seconds, with the page. */
  const FADE = 0.55;
  let fade = null;
  function rgb(c) {
    if (c[0] === '#') {
      let h = c.slice(1);
      if (h.length === 3) h = h.replace(/./g, x => x + x);
      const n = parseInt(h.slice(0, 6), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    }
    const m = c.match(/[\d.]+/g) || [0, 0, 0];
    return [+m[0], +m[1], +m[2]];
  }
  function fadeColors() {
    const to = cssColors();
    fade = { from: colors.map(rgb), to: to.map(rgb), toStr: to, t0: clock };
  }
  function stepFade() {
    const k = Math.min(1, (clock - fade.t0) / FADE), e = k * k * (3 - 2 * k);
    if (k >= 1) { colors = fade.toStr; fade = null; return; }
    for (let j = 0; j < 3; j++) {
      const f = fade.from[j], t = fade.to[j];
      colors[j] = `rgb(${Math.round(f[0] + (t[0] - f[0]) * e)},${Math.round(f[1] + (t[1] - f[1]) * e)},${Math.round(f[2] + (t[2] - f[2]) * e)})`;
    }
  }

  function poolSize() {
    const n = parseInt(Q.get('n'), 10);
    if (n > 0) return Math.min(n, 12000);
    return W < 700 ? 1400 : 2400;
  }

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = innerWidth; H = innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const n = poolSize();
    if (n !== N) {
      N = n;
      px = new Float32Array(N); py = new Float32Array(N);
      vx = new Float32Array(N); vy = new Float32Array(N);
      tx = new Float32Array(N); ty = new Float32Array(N);
      ta = new Float32Array(N); ts = new Float32Array(N); tc = new Uint8Array(N);
      hx = new Float32Array(N); hy = new Float32Array(N); hr = new Float32Array(N);
      ds = new Float32Array(N); bucket = new Uint8Array(N); tang = new Float32Array(N).fill(HATCH);
      order = new Uint32Array(N); perm = new Uint32Array(N);
      for (let i = 0; i < N; i++) {
        hx[i] = Math.random(); hy[i] = Math.random(); hr[i] = Math.random();
        px[i] = hx[i] * W; py[i] = hy[i] * H;
        perm[i] = i;
      }
      for (let i = N - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const t = perm[i]; perm[i] = perm[j]; perm[j] = t; }
      active = null;
    }
    cache.clear();
    readColors();
  }

  /* Points not in the figure drift faintly across the page, like grain in the paper. */
  function dust(i, t) {
    tx[i] = ((hx[i] * (W + 40) + t * 5 * (hr[i] + 0.3)) % (W + 40)) - 20;
    ty[i] = hy[i] * H + 6 * Math.sin(t * 0.4 + hr[i] * 9);
    ta[i] = 0.05 + 0.08 * hr[i];
    ts[i] = 1;
    tc[i] = 2;
    tang[i] = HATCH;
  }

  /* ---------- formation data ---------- */

  function data(box) {
    return {
      box, cx: box.x + box.w / 2, cy: box.y + box.h / 2,
      x: new Float32Array(N), y: new Float32Array(N),
      a: new Float32Array(N), s: new Float32Array(N),
      c: new Uint8Array(N), u: new Float32Array(N).fill(-1), // u: reveal order 0..1; -1 = dust
    };
  }

  /* Lay points at even intervals along polylines given in a design space. */
  function strokes(paths, bounds, box, cover = 0.9) {
    const d = data(box);
    const k = Math.min(box.w / bounds.w, box.h / bounds.h);
    const ox = box.x + (box.w - bounds.w * k) / 2 - bounds.x * k;
    const oy = box.y + (box.h - bounds.h * k) / 2 - bounds.y * k;
    const seg = [];
    let L = 0;
    for (const P of paths) {
      const p = P.p;
      for (let q = 0; q + 3 < p.length; q += 2) {
        const x1 = ox + p[q] * k, y1 = oy + p[q + 1] * k, x2 = ox + p[q + 2] * k, y2 = oy + p[q + 3] * k;
        const l = Math.hypot(x2 - x1, y2 - y1);
        if (l < 1e-6) continue;
        seg.push({ x1, y1, x2, y2, l, L0: L, P });
        L += l;
      }
    }
    if (!seg.length) return d;
    const M = Math.floor(N * cover);
    let si = 0;
    for (let j = 0; j < M; j++) {
      const s = ((j + 0.5) / M) * L;
      while (si < seg.length - 1 && seg[si].L0 + seg[si].l < s) si++;
      const S = seg[si], f = (s - S.L0) / S.l, i = perm[j];
      const nx = -(S.y2 - S.y1) / S.l, ny = (S.x2 - S.x1) / S.l, jit = (hr[i] - 0.5) * 0.8;
      d.x[i] = S.x1 + (S.x2 - S.x1) * f + nx * jit;
      d.y[i] = S.y1 + (S.y2 - S.y1) * f + ny * jit;
      d.a[i] = S.P.a; d.s[i] = S.P.s; d.c[i] = S.P.c;
      d.u[i] = s / L;
      (d.t || (d.t = new Float32Array(N)))[i] = Math.atan2(S.y2 - S.y1, S.x2 - S.x1);
    }
    return d;
  }

  /* Draw a shape offscreen, then sample its pixels on a grid sized to the pool.
     Black pixels become ink points, red pixels become oxblood points. */
  function sampled(draw, box, cover = 0.92) {
    const d = data(box);
    const sc = Math.min(1, 720 / Math.max(box.w, box.h));
    const w = Math.max(8, Math.round(box.w * sc)), h = Math.max(8, Math.round(box.h * sc));
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const c = cv.getContext('2d', { willReadFrequently: true });
    draw(c, w, h);
    const img = c.getImageData(0, 0, w, h).data;
    let area = 0;
    for (let q = 3; q < img.length; q += 4) if (img[q] > 128) area++;
    if (!area) return d;
    const want = N * cover;
    let step = Math.max(1, Math.sqrt(area / want)), pts = [];
    for (let t = 0; t < 8; t++) {
      pts = [];
      for (let y = step / 2; y < h; y += step) {
        for (let x = step / 2; x < w; x += step) {
          const q = ((y | 0) * w + (x | 0)) * 4;
          if (img[q + 3] > 128) pts.push(x, y, img[q] > 128 ? 1 : 0);
        }
      }
      if (pts.length / 3 <= N) break;
      step *= 1.02 * Math.sqrt(pts.length / 3 / want);
    }
    const M = Math.min(N, pts.length / 3);
    const size = Math.min(3, Math.max(1.3, (step / sc) * 0.6));
    for (let j = 0; j < M; j++) {
      const i = perm[j];
      d.x[i] = box.x + pts[3 * j] / sc;
      d.y[i] = box.y + pts[3 * j + 1] / sc;
      d.c[i] = pts[3 * j + 2];
      d.a[i] = 0.92; d.s[i] = size;
      d.u[i] = pts[3 * j + 1] / h; // raster order: the figure is pulled from the press, top to bottom
    }
    return d;
  }

  /* ---------- path helpers (design units) ---------- */

  const INK = { c: 0, a: 0.92, s: 1.6 };
  const FAINT = { c: 2, a: 0.5, s: 1.15 };
  const RUB = { c: 1, a: 0.95, s: 1.8 };
  const line = (x1, y1, x2, y2, o) => ({ p: [x1, y1, x2, y2], ...o });
  const poly = (p, o) => ({ p, ...o });
  const rect = (x1, y1, x2, y2, o) => ({ p: [x1, y1, x2, y1, x2, y2, x1, y2, x1, y1], ...o });
  function arc(cx, cy, r, a0, a1, o, n = 48) {
    const p = [];
    for (let k = 0; k <= n; k++) { const a = a0 + ((a1 - a0) * k) / n; p.push(cx + r * Math.cos(a), cy + r * Math.sin(a)); }
    return { p, ...o };
  }
  function quad(x0, y0, cx, cy, x1, y1, o, n = 16) {
    const p = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n, u = 1 - t;
      p.push(u * u * x0 + 2 * u * t * cx + t * t * x1, u * u * y0 + 2 * u * t * cy + t * t * y1);
    }
    return { p, ...o };
  }
  function cubic(x0, y0, c1x, c1y, c2x, c2y, x1, y1, o, n = 24) {
    const p = [];
    for (let k = 0; k <= n; k++) {
      const t = k / n, u = 1 - t;
      p.push(u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x1,
             u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y1);
    }
    return { p, ...o };
  }

  /* A fluted column with entasis, standing at cx between yBase and yTop. */
  function column(P, cx, yBase, yTop, r0, cap) {
    const shaft = side => {
      const p = [];
      for (let k = 0; k <= 14; k++) {
        const t = k / 14, r = r0 - r0 * 0.21 * t + r0 * 0.05 * Math.sin(Math.PI * t);
        p.push(cx + side * r, yBase - (yBase - yTop) * t);
      }
      return p;
    };
    P.push(rect(cx - r0 * 1.25, yBase, cx + r0 * 1.25, yBase + r0 * 0.42, INK));
    P.push(poly(shaft(-1), INK), poly(shaft(1), INK));
    for (const f of [-0.6, -0.2, 0.2, 0.6]) {
      const p = [];
      for (let k = 0; k <= 14; k++) {
        const t = k / 14, r = r0 - r0 * 0.21 * t + r0 * 0.05 * Math.sin(Math.PI * t);
        p.push(cx + f * r, yBase - (yBase - yTop) * t);
      }
      P.push(poly(p, FAINT));
    }
    const rt = r0 * 0.79;
    P.push(quad(cx - rt, yTop, cx - cap * 0.95, yTop - 0.4, cx - cap, yTop - r0 * 0.42, INK));
    P.push(quad(cx + rt, yTop, cx + cap * 0.95, yTop - 0.4, cx + cap, yTop - r0 * 0.42, INK));
    P.push(rect(cx - cap * 1.08, yTop - r0 * 0.42 - r0 * 0.42, cx + cap * 1.08, yTop - r0 * 0.42, INK));
  }

  /* ---------- the figures ---------- */

  // Fig. 1: three orders under one entablature, built from the ground up; the pediment in the rubric.
  function templePaths() {
    const P = [];
    P.push(line(6, 98, 114, 98, INK), line(9, 94, 111, 94, INK), line(12, 90, 108, 90, INK));
    for (const cx of [30, 60, 90]) column(P, cx, 87, 32, 7.2, 9.5);
    P.push(rect(4, 18, 116, 25.3, INK));
    for (let x = 8; x <= 110; x += 12.75) P.push(line(x, 10.5, x, 18, FAINT), line(x + 2.2, 10.5, x + 2.2, 18, FAINT));
    P.push(line(1, 10.5, 119, 10.5, INK), line(0, 8, 120, 8, INK));
    P.push(poly([10, 6, 60, -4.5, 110, 6], FAINT));
    P.push(poly([0, 8, 60, -8, 120, 8], RUB));
    return P;
  }

  // Fig. 2: a wafer of dies. Circle, then scribe lines, then the chokepoint dies in the rubric.
  function waferPaths() {
    const P = [], R = 48, n = 0.08;
    const a0 = Math.PI / 2 + n, a1 = Math.PI / 2 - n + TAU;
    const c = arc(0, 0, R, a0, a1, INK, 96);
    c.p.push(0, R - 4, c.p[0], c.p[1]); // the orientation notch
    P.push(c);
    for (let y = -42; y <= 42; y += 7) { const h = Math.sqrt(46 * 46 - y * y); P.push(line(-h, y, h, y, FAINT)); }
    for (let x = -45; x <= 45; x += 9) { const h = Math.sqrt(46 * 46 - x * x); P.push(line(x, -h, x, h, FAINT)); }
    for (const [m, r] of [[4, 5], [6, 3], [2, 7], [7, 8], [5, 10]]) {
      const x0 = -45 + 9 * m, y0 = -42 + 7 * r;
      P.push(rect(x0 + 1, y0 + 1, x0 + 8, y0 + 6, RUB), line(x0 + 1, y0 + 1, x0 + 8, y0 + 6, RUB), line(x0 + 8, y0 + 1, x0 + 1, y0 + 6, RUB));
    }
    return P;
  }

  // Fig. 5: after the frontispiece of Bacon's Instauratio Magna (1620): a ship passing the pillars.
  function shipPaths() {
    const P = [];
    for (let r = 0; r < 5; r++) {
      const p = [];
      for (let x = 0; x <= 120; x += 2) p.push(x, 81 + r * 4 + 1.1 * Math.sin(x * 0.26 + r * 1.7));
      P.push(poly(p, { c: 2, a: 0.62 - r * 0.08, s: 1.15 }));
    }
    column(P, 14, 72, 16, 5.2, 7);
    column(P, 106, 72, 16, 5.2, 7);
    // a distant ship
    P.push(quad(80, 74, 86, 77, 92, 74, FAINT), line(86, 75, 86, 64, FAINT), quad(86, 65, 83.5, 68.5, 86, 72, FAINT));
    // the ship: hull, castle, bowsprit
    P.push(cubic(36, 70, 42, 80, 76, 80, 82, 70, INK), line(36, 70, 82, 70, INK));
    P.push(poly([75, 70, 77, 63.5, 85, 63.5, 82, 70], INK), line(36, 70, 26, 62, INK));
    // masts
    P.push(line(49, 70, 49, 34, INK), line(60, 70, 60, 21, INK), line(71, 63.5, 71, 38, INK));
    // square sails, bellied toward the bow
    const sail = (mx, y1, y2, w) => {
      P.push(line(mx - w, y1, mx + w, y1, INK), line(mx - w, y2, mx + w, y2, INK));
      P.push(quad(mx - w, y1, mx - w - 2.6, (y1 + y2) / 2, mx - w, y2, INK));
      P.push(quad(mx + w, y1, mx + w - 2.6, (y1 + y2) / 2, mx + w, y2, INK));
      P.push(quad(mx, y1, mx - 2.2, (y1 + y2) / 2, mx, y2, FAINT));
    };
    sail(49, 37, 49, 6); sail(49, 51, 65, 8);
    sail(60, 25, 42, 8); sail(60, 44, 64, 10);
    P.push(poly([71, 40, 79, 61, 66, 61, 71, 40], INK));
    P.push(line(26, 62, 49, 37, FAINT), line(60, 21, 71, 38, FAINT));
    // the pennant, in the rubric
    P.push(line(60, 21, 60, 15, RUB), poly([60, 15, 71, 16.6, 60, 18.4], RUB));
    return P;
  }

  // Fig. 6: the Van de Graaf canon, drawn in construction order; the text blocks in the rubric.
  function canonPaths() {
    const P = [], w = 60, h = 90;
    P.push(rect(0, 0, w, h, INK), rect(w, 0, 2 * w, h, INK));
    P.push(line(0, 0, 2 * w, h, FAINT), line(0, h, 2 * w, 0, FAINT));
    P.push(line(w, 0, 0, h, FAINT), line(w, 0, 2 * w, h, FAINT));
    P.push(line(40, 30, 40, 0, FAINT), line(80, 30, 80, 0, FAINT));
    P.push(line(40, 0, 80, 30, FAINT), line(80, 0, 40, 30, FAINT));
    P.push(rect(w * 2 / 9, h / 9, w * 8 / 9, h * 7 / 9, RUB));
    P.push(rect(w + w / 9, h / 9, w + w * 7 / 9, h * 7 / 9, RUB));
    return P;
  }

  function fitText(str) {
    return (c, w, h) => {
      c.textBaseline = 'alphabetic';
      c.font = `400 100px ${DISPLAY}`;
      const m = c.measureText(str);
      const asc = m.actualBoundingBoxAscent, desc = m.actualBoundingBoxDescent;
      const wid = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
      const k = Math.min((w * 0.94) / wid, (h * 0.86) / (asc + desc));
      c.font = `400 ${100 * k}px ${DISPLAY}`;
      c.fillStyle = '#000';
      c.fillText(str, w / 2 - (wid * k) / 2 + m.actualBoundingBoxLeft * k, h / 2 + ((asc - desc) * k) / 2);
    };
  }

  // The device: O (rubric) and I (ink) interlaced; the O passes over the I below the waist.
  function drawMonogram(c, w, h) {
    c.textBaseline = 'alphabetic';
    c.font = `400 100px ${DISPLAY}`;
    const mo = c.measureText('O');
    const asc = mo.actualBoundingBoxAscent, desc = mo.actualBoundingBoxDescent;
    const ow = mo.actualBoundingBoxLeft + mo.actualBoundingBoxRight;
    const xi = ow * 0.84, iw = c.measureText('I').width;
    const total = Math.max(ow, xi + iw / 2);
    const k = Math.min((w * 0.9) / total, (h * 0.86) / (asc + desc));
    c.font = `400 ${100 * k}px ${DISPLAY}`;
    const x0 = (w - total * k) / 2, y = h / 2 + ((asc - desc) * k) / 2;
    const O = () => { c.fillStyle = '#f00'; c.textAlign = 'left'; c.fillText('O', x0 + mo.actualBoundingBoxLeft * k, y); };
    O();
    c.fillStyle = '#000'; c.textAlign = 'center'; c.fillText('I', x0 + xi * k, y);
    c.save(); c.beginPath(); c.rect(0, h / 2, w, h / 2); c.clip(); O(); c.restore();
  }

  // Fig. 3: the compound republic, as an orrery. Authority is held at every ring; the outermost
  // ring (townships, associations) is in the rubric. Alternate rings turn in opposite senses.
  const RINGS = [0, 0.22, 0.38, 0.54, 0.7, 0.85, 1];
  const NODES = [1, 4, 7, 11, 15, 20, 26];
  const TILT = 0.5;
  function buildRepublic(box) {
    const d = data(box);
    d.R = Math.min(box.w * 0.47, (box.h * 0.46) / TILT);
    d.ring = new Uint8Array(N); d.th = new Float32Array(N); d.ph = new Float32Array(N);
    d.kind = new Int8Array(N).fill(-1);
    const M = Math.floor(N * 0.9), NP = 8, CENTRE = 30;
    let nodes = CENTRE, sr = 0;
    for (let k = 1; k < RINGS.length; k++) { nodes += NODES[k] * NP; sr += RINGS[k]; }
    const lineBudget = Math.max(0, M - nodes);
    let j = 0;
    const put = (ring, kind, th, ph) => { if (j >= N) return; const i = perm[j++]; d.ring[i] = ring; d.kind[i] = kind; d.th[i] = th; d.ph[i] = ph; };
    for (let p = 0; p < CENTRE; p++) put(0, 1, 0, (p / CENTRE) * TAU);
    for (let k = 1; k < RINGS.length; k++) {
      for (let n = 0; n < NODES[k]; n++) for (let p = 0; p < NP; p++) put(k, 1, k * 0.7 + (n / NODES[k]) * TAU, (p / NP) * TAU);
    }
    for (let k = 1; k < RINGS.length; k++) {
      const cnt = Math.floor((lineBudget * RINGS[k]) / sr);
      for (let q = 0; q < cnt; q++) put(k, 0, (q / cnt) * TAU, 0);
    }
    return d;
  }
  function frameRepublic(d, lt, t, oy) {
    const last = RINGS.length - 1;
    for (let i = 0; i < N; i++) {
      const kind = d.kind[i], k = d.ring[i];
      if (kind < 0 || lt < k * 0.22) { dust(i, t); continue; }
      const dir = k & 1 ? 1 : -1;
      const ang = d.th[i] + dir * t * (0.12 / (1 + k * 0.5));
      const r = d.R * RINGS[k], c = Math.cos(ang), s = Math.sin(ang);
      let x = d.cx + r * c, y = d.cy + r * s * TILT;
      const depth = k === 0 ? 1 : (s + 1) / 2; // 1 = nearest the viewer
      if (kind === 1) {
        const nr = d.R * (k === 0 ? 0.05 : 0.022);
        x += nr * Math.cos(d.ph[i]); y += nr * Math.sin(d.ph[i]);
        ta[i] = 0.45 + 0.5 * depth; ts[i] = 1.4 + 0.6 * depth; tc[i] = k === last ? 1 : 0;
      } else {
        ta[i] = 0.16 + 0.36 * depth; ts[i] = 1.1; tc[i] = 2;
      }
      tx[i] = x; ty[i] = y - oy;
      tang[i] = Math.atan2(c * TILT, -s);
    }
  }

  // Fig. 4: phyllotaxis. Each seed is set at the golden angle from the last; the head grows
  // outward from its centre, and the newest seeds, at the centre, are in the rubric.
  function buildPhyllo(box) {
    const d = data(box);
    d.R = Math.min(box.w, box.h) * 0.47;
    d.M = Math.floor(N * 0.92);
    return d;
  }
  function framePhyllo(d, lt, t, oy) {
    const lim = d.M * Math.min(1, lt / 2.6);
    for (let j = 0; j < N; j++) {
      const i = perm[j];
      if (j >= lim) { dust(i, t); continue; }
      const f = (j + 0.5) / d.M, r = d.R * Math.sqrt(f), ang = j * GOLD + t * 0.035;
      tx[i] = d.cx + r * Math.cos(ang);
      ty[i] = d.cy + r * Math.sin(ang) - oy;
      tang[i] = ang + Math.PI / 2;
      const young = j < d.M * 0.03;
      ta[i] = young ? 0.95 : 0.5 + 0.45 * Math.sqrt(f);
      ts[i] = young ? 2.2 : 1 + 1.6 * f;
      tc[i] = young ? 1 : 0;
    }
  }

  // Fig. 2: the cable globe. Faint coastlines in ink and the submarine cables in the rubric,
  // with a signal running along each; landing stations pulse. The far side shows through, as
  // on a glass globe, faintly. It turns west to east, first showing Europe, Africa and the Atlantic.
  const DEG = Math.PI / 180;
  const VIEW_LAT = 22 * DEG; // the viewer stands a little north of the equator
  const START_LON = 15 * DEG;
  const TURN = 0.045;        // radians a second: about two minutes a revolution
  function sphereLine(c) {
    const v = [], cum = [0];
    for (let k = 0; k < c.length; k += 2) {
      const lo = c[k] * DEG, la = c[k + 1] * DEG;
      v.push([Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)]);
    }
    for (let k = 1; k < v.length; k++) {
      const a = v[k - 1], b = v[k];
      cum.push(cum[k - 1] + Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))));
    }
    return { v, cum, L: cum[cum.length - 1] };
  }
  function along(line, s, out) { // the point at arc length s, on great circles between vertices
    const { v, cum } = line;
    let k = 1;
    while (k < cum.length - 1 && cum[k] < s) k++;
    const a = v[k - 1], b = v[k], w = cum[k] - cum[k - 1];
    if (w < 1e-6) { out[0] = a[0]; out[1] = a[1]; out[2] = a[2]; return; }
    const f = Math.max(0, Math.min(1, (s - cum[k - 1]) / w)), sw = Math.sin(w);
    const p = Math.sin((1 - f) * w) / sw, q = Math.sin(f * w) / sw;
    out[0] = a[0] * p + b[0] * q; out[1] = a[1] * p + b[1] * q; out[2] = a[2] * p + b[2] * q;
  }
  function buildGlobe(box) {
    const d = data(box), G = window.GLOBE;
    d.R = Math.min(box.w, box.h) * 0.47;
    d.X = new Float32Array(N); d.Y = new Float32Array(N); d.Z = new Float32Array(N);
    d.arc = new Float32Array(N); d.rev = new Float32Array(N); d.kind = new Int8Array(N).fill(-1);
    let j = 0;
    const put = (kind, p, arc, rev) => {
      if (j >= N) return;
      const i = perm[j++];
      d.kind[i] = kind; d.X[i] = p[0]; d.Y[i] = p[1]; d.Z[i] = p[2]; d.arc[i] = arc; d.rev[i] = rev;
    };
    const p = [0, 0, 0];
    // Landing stations: the ends of every cable, once each.
    const seen = new Set();
    for (const c of G.CABLES) for (const e of [0, c.length - 2]) {
      const key = `${Math.round(c[e])},${Math.round(c[e + 1])}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const line = sphereLine([c[e], c[e + 1]]);
      put(3, line.v[0], 0, Math.random());
    }
    // The limb, then coasts and cables in proportion to their length.
    const limb = Math.round(N * 0.07);
    for (let q = 0; q < limb; q++) { p[0] = (q / limb) * TAU; put(0, p, 0, q / limb); }
    const rest = Math.floor(N * 0.97) - j;
    const land = G.LAND.map(sphereLine), cables = G.CABLES.map(sphereLine);
    const landN = Math.round(rest * 0.52), cableN = rest - landN;
    const LL = land.reduce((a, l) => a + l.L, 0), CL = cables.reduce((a, l) => a + l.L, 0);
    let done = 0;
    for (const l of land) {
      const n = Math.max(3, Math.round((landN * l.L) / LL));
      for (let q = 0; q < n; q++) { const s = ((q + 0.5) / n) * l.L; along(l, s, p); put(1, p, s, (done + s) / LL); }
      done += l.L;
    }
    for (const l of cables) {
      const n = Math.max(3, Math.round((cableN * l.L) / CL));
      for (let q = 0; q < n; q++) { const s = ((q + 0.5) / n) * l.L; along(l, s, p); put(2, p, s, s / l.L); }
    }
    return d;
  }
  function frameGlobe(d, lt, t, oy) {
    const lon = START_LON - TURN * lt, cl = Math.cos(lon), sl = Math.sin(lon);
    const cv = Math.cos(VIEW_LAT), sv = Math.sin(VIEW_LAT), R = d.R;
    for (let i = 0; i < N; i++) {
      const k = d.kind[i], rev = d.rev[i];
      if (k < 0
        || (k === 0 && lt < rev * 0.5)
        || (k === 1 && lt < 0.3 + rev * 1.3)
        || (k === 2 && lt < 1.3 + rev * 1.5)
        || (k === 3 && lt < 2.6 + rev * 0.5)) { dust(i, t); continue; }
      if (k === 0) {
        const th = d.X[i];
        tx[i] = d.cx + R * Math.cos(th); ty[i] = d.cy + R * Math.sin(th) - oy;
        ta[i] = 0.3; ts[i] = 1; tc[i] = 2;
        continue;
      }
      const X = d.X[i], Y = d.Y[i], Z = d.Z[i];
      const xr = X * cl + Y * sl, yr = Y * cl - X * sl; // longitude measured from the centre of view
      const depth = sv * Z + cv * xr;                   // > 0: the near side
      tx[i] = d.cx + R * yr;
      ty[i] = d.cy - R * (cv * Z - sv * xr) - oy;
      const near = depth > 0, f = near ? depth : 0;
      if (k === 1) {
        ta[i] = near ? 0.4 + 0.45 * f : 0.035; ts[i] = near ? 1.3 + 0.5 * f : 0.9; tc[i] = 0;
      } else if (k === 2) {
        const ph = (((d.arc[i] * 2.2 - t * 0.35) % 1) + 1) % 1, hot = near && ph < 0.05;
        ta[i] = hot ? 1 : near ? 0.55 + 0.4 * f : 0.045; ts[i] = hot ? 2.6 : near ? 1.6 + 0.4 * f : 1; tc[i] = 1;
      } else {
        const beat = Math.sin(t * 2.4 + rev * 40);
        ta[i] = near ? 0.75 + 0.25 * beat : 0; ts[i] = near ? 2.8 + 0.7 * beat : 1.4; tc[i] = 1;
      }
    }
  }

  const FORMS = {
    monogram:    { follow: true, reveal: 1.1, build: b => sampled(drawMonogram, b) },
    instauratio: { follow: true, reveal: 0.9, build: b => sampled(fitText('Instauratio'), b) },
    temple:      { reveal: 2.4, build: b => strokes(templePaths(), { x: -1, y: -10, w: 122, h: 110 }, b) },
    wafer:       { reveal: 2.2, spin: 0.05, build: b => strokes(waferPaths(), { x: -52, y: -52, w: 104, h: 104 }, b) },
    globe:       { build: buildGlobe, frame: frameGlobe },
    republic:    { build: buildRepublic, frame: frameRepublic },
    phyllo:      { build: buildPhyllo, frame: framePhyllo },
    ship:        { reveal: 2.8, build: b => strokes(shipPaths(), { x: -2, y: 6, w: 124, h: 96 }, b) },
    canon:       { reveal: 3.2, build: b => strokes(canonPaths(), { x: -3, y: -3, w: 126, h: 96 }, b) },
    mmxxvi:      { reveal: 1.2, build: b => sampled(fitText('MMXXVI'), b) },
    dust:        { build: b => data(b) },
  };

  /* ---------- targets ---------- */

  function targets(t, lt, sy) {
    const a = active;
    if (!a) { for (let i = 0; i < N; i++) dust(i, t); return; }
    if (a.def.frame) { tang.fill(HATCH); a.def.frame(a.data, lt, t, a.follow ? sy : 0); return; }
    const d = a.data, rev = a.def.reveal ? lt / a.def.reveal : 2;
    const spin = a.def.spin ? a.def.spin * lt : 0, cs = Math.cos(spin), sn = Math.sin(spin);
    const off = a.follow ? sy : 0, still = RM;
    for (let i = 0; i < N; i++) {
      const u = d.u[i];
      if (u < 0 || u > rev) { dust(i, t); continue; }
      let x = d.x[i], y = d.y[i];
      if (spin) { const dx = x - d.cx, dy = y - d.cy; x = d.cx + dx * cs - dy * sn; y = d.cy + dx * sn + dy * cs; }
      if (!still) { x += 0.5 * Math.sin(t * 1.3 + hr[i] * 20); y += 0.5 * Math.cos(t * 1.1 + hr[i] * 17); }
      tx[i] = x; ty[i] = y - off;
      ta[i] = d.a[i]; ts[i] = d.s[i]; tc[i] = d.c[i];
      tang[i] = d.t ? d.t[i] + spin : HATCH;
    }
  }

  /* ---------- physics and drawing ---------- */

  function physics() {
    dim += (dimTo - dim) * 0.08;
    const reach = 1.3 * Math.max(W, H);
    for (let w = waves.length - 1; w >= 0; w--) { waves[w].r += 16; if (waves[w].r > reach) waves.splice(w, 1); }
    const mx = pointer.x, my = pointer.y, R2 = REPEL_R * REPEL_R, nw = waves.length;
    for (let i = 0; i < N; i++) {
      let ax = (tx[i] - px[i]) * K, ay = (ty[i] - py[i]) * K;
      const dx = px[i] - mx, dy = py[i] - my, q = dx * dx + dy * dy;
      if (q < R2) { const d = Math.sqrt(q) || 1, f = ((REPEL_R - d) / REPEL_R) * REPEL_F; ax += (dx / d) * f; ay += (dy / d) * f; }
      for (let w = 0; w < nw; w++) {
        const wv = waves[w], ex = px[i] - wv.x, ey = py[i] - wv.y, e = Math.hypot(ex, ey) || 1;
        if (Math.abs(e - wv.r) < 26) { ax += (ex / e) * 10; ay += (ey / e) * 10; }
      }
      vx[i] = (vx[i] + ax) * DAMP; vy[i] = (vy[i] + ay) * DAMP;
      px[i] += vx[i]; py[i] += vy[i];
    }
  }

  /* Fast points brighten and swell; the fastest flash in the rubric, then cool to ink. */
  function prep() {
    for (let i = 0; i < N; i++) {
      const sp = Math.min(1, Math.hypot(vx[i], vy[i]) / 9);
      const a = ta[i] * dim + 0.25 * sp;
      if (a < 0.04) { bucket[i] = 255; continue; }
      const lvl = a < 0.26 ? 0 : a < 0.52 ? 1 : a < 0.8 ? 2 : 3;
      bucket[i] = (sp > 0.55 ? 1 : tc[i]) * 4 + lvl;
      ds[i] = ts[i] + 1.4 * sp;
    }
  }

  function draw() {
    g.clearRect(0, 0, W, H);
    counts.fill(0);
    for (let i = 0; i < N; i++) if (bucket[i] !== 255) counts[bucket[i]]++;
    let s = 0;
    for (let b = 0; b < 12; b++) { cursor[b] = s; s += counts[b]; }
    for (let i = 0; i < N; i++) { const b = bucket[i]; if (b !== 255) order[cursor[b]++] = i; }
    let k = 0;
    for (let b = 0; b < 12; b++) {
      const n = counts[b];
      if (!n) continue;
      g.fillStyle = colors[b >> 2];
      g.globalAlpha = ALPHA[b & 3];
      window.Marks.draw(g, MARK, order, k, k + n, px, py, ds, tang, vx, vy, colors[b >> 2], MS);
      k += n;
    }
    g.globalAlpha = 1;
    if (fpsOn) {
      g.fillStyle = colors[1];
      g.font = '600 11px "Libre Franklin", system-ui, sans-serif';
      g.fillText(`${fps.toFixed(0)} FPS · ${N} POINTS · ${MARK.name.toUpperCase()} · ${active ? active.name.toUpperCase() : '—'}`, 16, H - 16);
    }
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.1) dt = 0.1;
    if (dt > 0) fps += (1 / dt - fps) * 0.05;
    clock += dt; acc += dt;
    const sy = scrollY, dy = sy - lastScroll;
    lastScroll = sy;
    if (dy && active && active.follow) for (let i = 0; i < N; i++) py[i] -= dy; // the device scrolls with its frame, rigidly
    targets(clock, active ? clock - active.t0 : 0, sy);
    let steps = 0;
    while (acc >= STEP && steps < 6) { physics(); acc -= STEP; steps++; }
    if (steps === 6) acc = 0;
    if (fade) stepFade();
    prep();
    draw();
    if (debugOn && (debugTick++ & 31) === 0) debugDump();
  }

  /* ?debug: write engine stats to <html data-field> so headless runs can read them. */
  const debugOn = Q.has('debug');
  let debugTick = 0;
  function debugDump() {
    let nan = 0, drawn = 0, fast = 0, err = 0;
    for (let i = 0; i < N; i++) {
      if (!Number.isFinite(px[i]) || !Number.isFinite(tx[i])) nan++;
      if (bucket[i] !== 255) drawn++;
      if (Math.hypot(vx[i], vy[i]) > 5) fast++;
      err += Math.hypot(tx[i] - px[i], ty[i] - py[i]);
    }
    const i0 = perm[0];
    document.documentElement.dataset.field = JSON.stringify({
      active: active && active.name, clock: +clock.toFixed(2), N, nan, drawn, fast,
      meanErr: +(err / N).toFixed(1), p0: [px[i0], py[i0], tx[i0], ty[i0], vx[i0]].map(v => +v.toFixed(1)),
    });
  }

  function still() {
    targets(0, 1e3, scrollY);
    for (let i = 0; i < N; i++) { px[i] = tx[i]; py[i] = ty[i]; vx[i] = 0; vy[i] = 0; }
    dim = dimTo;
    prep();
    draw();
  }

  function start() {
    if (RM || raf) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  }
  function stop() { cancelAnimationFrame(raf); raf = 0; }

  /* ---------- public ---------- */

  /* box: where the figure sits. With follow, box is in page coordinates and the figure
     scrolls with the page, like an illustration set in the text; without it, box is in
     viewport coordinates and the figure stays put while the text scrolls past. */
  function set(name, box, opts = {}) {
    const def = FORMS[name] || FORMS.dust;
    const follow = opts.follow == null ? !!def.follow : !!opts.follow;
    const key = `${name}|${box.x | 0},${box.y | 0},${box.w | 0},${box.h | 0}|${N}|${follow ? 'f' : 'v'}`;
    dimTo = opts.dim == null ? 1 : opts.dim;
    if (active && active.key === key) { if (RM) still(); return; }
    let d = cache.get(key);
    if (!d) { d = def.build(box); cache.set(key, d); }
    active = { name, def, key, data: d, t0: clock, follow };
    if (RM) still();
  }

  addEventListener('pointermove', e => { pointer.x = e.clientX; pointer.y = e.clientY; }, { passive: true });
  document.addEventListener('pointerleave', () => { pointer.x = pointer.y = -1e4; });
  addEventListener('pointerdown', e => {
    if (RM || e.target.closest('a, button, input, label, summary')) return;
    waves.push({ x: e.clientX, y: e.clientY, r: 0 });
  });
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { readColors(); if (RM) still(); });
  if (RM) addEventListener('scroll', () => { if (active && active.follow) still(); }, { passive: true });

  resize();
  start();

  window.Field = {
    set,
    resize() { resize(); if (RM) still(); },
    /* Re-read the theme colours; with a point, fade to them and send a ring out from it. */
    recolor(x, y) {
      if (RM || x == null) { readColors(); if (RM) still(); return; }
      fadeColors();
      waves.push({ x, y, r: 0 });
    },
    names: Object.keys(FORMS),
    get active() { return active ? active.name : null; },
  };
})();
