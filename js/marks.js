/*
 * marks.js — the shape each point of the field is drawn with.
 * Pick one with ?mark=<id> on any page; see them side by side at /marks.html.
 *
 * Every mark draws a whole colour/alpha batch at once: filled shapes and strokes go into
 * one path per batch (one fill or stroke call), glyphs are blitted from cached sprites.
 * Sizes are relative to the point's size (ds), which tracks the spacing of its figure.
 */
(function () {
  'use strict';

  const TAU = Math.PI * 2;
  const HATCH = -Math.PI / 4; // the engraver's default angle
  const TEXT = '"Libre Caslon Text", "Janson Text", Georgia, serif';

  function star(n, inner, rot = -Math.PI / 2) {
    const p = [];
    for (let j = 0; j < n * 2; j++) {
      const a = rot + (j * TAU) / (n * 2), r = j % 2 ? inner : 1;
      p.push(Math.cos(a) * r, Math.sin(a) * r);
    }
    return p;
  }
  function ngon(n, rot) {
    const p = [];
    for (let j = 0; j < n; j++) { const a = rot + (j * TAU) / n; p.push(Math.cos(a), Math.sin(a)); }
    return p;
  }

  const LIST = [
    { id: 'square', name: 'Square', kind: 'rect', scale: 1,
      note: 'The current mark: a square of ink a pixel or two across.' },
    { id: 'hatch', name: 'Hatch', kind: 'line', fixed: true, scale: 1.7,
      note: 'A short stroke at 45°, so every figure reads as cross-hatched engraving.' },
    { id: 'burin', name: 'Burin', kind: 'line', scale: 1.9,
      note: 'The engraver’s cut: each stroke follows its line, and turns to its direction of travel in flight.' },
    { id: 'lozenge', name: 'Lozenge', kind: 'poly', shape: [0, -1, 0.62, 0, 0, 1, -0.62, 0], scale: 1.9,
      note: 'The printer’s diamond, the same device that marks the rubric in the brand book.' },
    { id: 'mullet', name: 'Mullet', kind: 'poly', shape: star(5, 0.42), scale: 1.9,
      note: 'The heraldic five-pointed star, as on the flag: the republic drawn in stars.' },
    { id: 'cell', name: 'Cell', kind: 'poly', shape: ngon(6, 0), scale: 1.3,
      note: 'A hexagon, after the hive: association, and Mandeville’s fable of the bees.' },
    { id: 'quad', name: 'Quad', kind: 'outline', shape: [-1, -1, 1, -1, 1, 1, -1, 1], scale: 1.2,
      note: 'A hollow square, after the blank spacing sort in a compositor’s case.' },
    { id: 'registration', name: 'Registration', kind: 'cross', scale: 1.5,
      note: 'The printer’s crosshair, used to align the ink and the rubric on the press.' },
    { id: 'asterisk', name: 'Asterisk', kind: 'aster', scale: 1.7,
      note: 'Six arms, after the footnote mark: the scholarly apparatus as texture.' },
    { id: 'apparatus', name: 'Apparatus', kind: 'glyph', glyphs: '§¶†‡', scale: 3.6,
      note: 'Section, pilcrow, dagger, double dagger: the marks of a scholarly edition.' },
    { id: 'type', name: 'Type', kind: 'glyph', glyphs: 'INSTAVRATIO', scale: 3.6,
      note: 'Roman capitals from INSTAVRATIO: each figure composed from loose type.' },
  ];
  const BY_ID = Object.fromEntries(LIST.map(m => [m.id, m]));

  /* Glyph sprites, cached per mark, colour and glyph. Colours change every frame during a
     theme fade, so the cache is simply dropped when it grows. */
  const sprites = new Map();
  function sprite(m, color, j) {
    const key = `${m.id}|${color}|${j}`;
    let c = sprites.get(key);
    if (c) return c;
    if (sprites.size > 400) sprites.clear();
    c = document.createElement('canvas');
    c.width = c.height = 48;
    const x = c.getContext('2d');
    x.fillStyle = color;
    x.font = `400 40px ${TEXT}`;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.fillText(m.glyphs[j], 24, 27);
    sprites.set(key, c);
    return c;
  }

  const AST = [[0, 1], [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)], [Math.cos(-Math.PI / 6), Math.sin(-Math.PI / 6)]];

  /* Draw points order[k0..k1) in the current fill colour. ms scales every mark. */
  function draw(g, m, order, k0, k1, px, py, ds, ang, vx, vy, color, ms) {
    const sc = m.scale * ms;
    switch (m.kind) {
      case 'rect':
        for (let k = k0; k < k1; k++) { const i = order[k], z = ds[i] * ms; g.fillRect(px[i] - z / 2, py[i] - z / 2, z, z); }
        return;
      case 'poly': {
        const s = m.shape;
        g.beginPath();
        for (let k = k0; k < k1; k++) {
          const i = order[k], r = ds[i] * sc * 0.5, x = px[i], y = py[i];
          g.moveTo(x + s[0] * r, y + s[1] * r);
          for (let q = 2; q < s.length; q += 2) g.lineTo(x + s[q] * r, y + s[q + 1] * r);
          g.closePath();
        }
        g.fill();
        return;
      }
      case 'outline': {
        const s = m.shape;
        g.beginPath();
        for (let k = k0; k < k1; k++) {
          const i = order[k], r = ds[i] * sc * 0.5, x = px[i], y = py[i];
          g.moveTo(x + s[0] * r, y + s[1] * r);
          for (let q = 2; q < s.length; q += 2) g.lineTo(x + s[q] * r, y + s[q + 1] * r);
          g.closePath();
        }
        g.strokeStyle = color; g.lineWidth = 0.9; g.stroke();
        return;
      }
      case 'line': {
        g.beginPath();
        for (let k = k0; k < k1; k++) {
          const i = order[k], L = ds[i] * sc * 0.5, x = px[i], y = py[i];
          let a = HATCH;
          if (!m.fixed) a = vx[i] * vx[i] + vy[i] * vy[i] > 1.5 ? Math.atan2(vy[i], vx[i]) : ang[i];
          const c = Math.cos(a) * L, s = Math.sin(a) * L;
          g.moveTo(x - c, y - s); g.lineTo(x + c, y + s);
        }
        g.strokeStyle = color; g.lineWidth = 1.1; g.lineCap = 'round'; g.stroke();
        return;
      }
      case 'cross': {
        g.beginPath();
        for (let k = k0; k < k1; k++) {
          const i = order[k], L = ds[i] * sc * 0.5, x = px[i], y = py[i];
          g.moveTo(x - L, y); g.lineTo(x + L, y); g.moveTo(x, y - L); g.lineTo(x, y + L);
        }
        g.strokeStyle = color; g.lineWidth = 0.9; g.lineCap = 'butt'; g.stroke();
        return;
      }
      case 'aster': {
        g.beginPath();
        for (let k = k0; k < k1; k++) {
          const i = order[k], L = ds[i] * sc * 0.5, x = px[i], y = py[i];
          for (const [c, s] of AST) { g.moveTo(x - c * L, y - s * L); g.lineTo(x + c * L, y + s * L); }
        }
        g.strokeStyle = color; g.lineWidth = 0.85; g.lineCap = 'round'; g.stroke();
        return;
      }
      case 'glyph': {
        const n = m.glyphs.length;
        for (let k = k0; k < k1; k++) {
          const i = order[k], z = ds[i] * sc;
          g.drawImage(sprite(m, color, i % n), px[i] - z / 2, py[i] - z / 2, z, z);
        }
        return;
      }
    }
  }

  window.Marks = { list: LIST, get: id => BY_ID[id] || BY_ID.square, draw, HATCH };
})();
