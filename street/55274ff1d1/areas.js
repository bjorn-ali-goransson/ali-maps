/**
 * Water and pitches in the street: ponds, basins, pools, sports pitches with their lines (services/maps/areas.py).
 *
 *   const wet = openAreas({ stage, ground })
 *   wet.enter(file, at, middle, land)   another town: the file, or null; how [lon, lat] comes to metres there; the car's place; how high the land is
 *   wet.at(x, z)                   what lies there: 0 water, 1 a dry bed, 2 turf, 3 a court, 4 sand; or -1
 *   wet.frame(dt)                  it fades in once
 *
 * Goals, nets and baskets are one small mesh. The rest has none: the ground reads, for cells of 2 m, which area it lies in, and for water how far it is to the bank;
 * then, in a small table, where that pitch lies, how it is turned, how large it is, its colour and its game. Edges and lines
 * are calculated from that (LIES in ground_glsl.js), so they are sharp however coarse the cells, and follow every slope.
 */

import { high } from './land.js';

const FORMAT = 'ali.maps.areas/1';
/** Cells on a side and metres of a cell. What is further from the middle of the town than half of that is left out. */
const SIZE = { low: [512, 3], mid: [1024, 2], high: [1024, 2] };
/** Areas in the table at the most, and the metres a byte tells apart on both sides of a bank. */
const MOST = 1024, BANK = 8;
/** Games with lines of their own; what is larger or smaller than they are played on, in metres across, has only its colour. */
const GAMES = { s: [1, 9, 90], t: [2, 7, 19], b: [3, 9, 24], v: [4, 7, 20], p: [5, 7, 14], h: [6, 14, 30], d: [5, 5, 14] };

/** The points of a ring, in metres. */
function ringOf(flat, at) {
  const out = []; let x = 0, y = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; out.push(at([x / 1e6, y / 1e6])); }
  return out;
}
const linear = (v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;

/** Whether four points are the corners of a rectangle: its diagonals are as long as each other and halve each other. */
const square = ([a, b, c, d]) => Math.hypot(a[0] + c[0] - b[0] - d[0], a[1] + c[1] - b[1] - d[1]) < 0.6 && Math.abs(Math.hypot(a[0] - c[0], a[1] - c[1]) - Math.hypot(b[0] - d[0], b[1] - d[1])) < 0.6;

/** Calls put(i, j) for every cell whose middle lies inside the rings. */
function fill(rings, x0, z0, cell, size, put) {
  let top = Infinity, low = -Infinity; for (const [, z] of rings[0]) { top = Math.min(top, z); low = Math.max(low, z); }
  for (let j = Math.max(0, Math.ceil((top - z0) / cell - 0.5)); j < size && z0 + (j + 0.5) * cell < low; j++) {
    const z = z0 + (j + 0.5) * cell, cuts = [];
    for (const r of rings) for (let k = 0, l = r.length - 1; k < r.length; l = k++) { const [a, b] = r[k], [c, d] = r[l]; if (b > z !== d > z) cuts.push(a + (z - b) / (d - b) * (c - a)); }
    cuts.sort((a, b) => a - b);
    for (let k = 0; k + 1 < cuts.length; k += 2) for (let i = Math.max(0, Math.ceil((cuts[k] - x0) / cell - 0.5)); i < size && x0 + (i + 0.5) * cell < cuts[k + 1]; i++) put(i, j);
  }
}

/** Poles and nets. aTone: the colour, and 1 for a net, whose place in its weave is aWeave, in metres. */
const KIT = { name: 'goals', attributes: ['vec4 aTone', 'vec2 aWeave'], varyings: ['vec4 vTone', 'vec2 vWeave'],
  shape: 'void shape(inout vec3 p, inout vec3 n) { vTone = aTone; vWeave = aWeave; }',
  surface: 'void surface(inout Surface s) { s.color = vTone.rgb; s.rough = mix(.45, .9, vTone.a); if (!gl_FrontFacing) s.normal = -s.normal; }',
  cut: `bool cut() {
    if (vTone.a < .5) return false;
    vec2 w = vWeave / .11, d = fwidth(w), f = min(fract(w), 1. - fract(w)); float far = max(d.x, d.y);
    if (far < .5) return min(f.x, f.y) > .07 + .35 * far;
    vec2 p = floor(gl_FragCoord.xy); return mod(p.x + 2. * p.y, 3.) > .5;       // from afar every third point, in rows: it does not glitter
  }` };

/** Goals, nets and baskets of the pitches, or null. put(u, v): metres along and across from the middle -> [x, y, z] of the ground there. */
function kitOf(T, near, land) {
  const pos = [], nor = [], tone = [], weave = [], index = [];
  const face = (q, c, net = 0, uv = null) => {
    const [a, b, , d] = q, e = b.map((v, i) => v - a[i]), f = d.map((v, i) => v - a[i]), n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]], l = Math.hypot(...n) || 1, k = pos.length / 3;
    const w = Math.hypot(...e), h = Math.hypot(...f); q.forEach((p, i) => { pos.push(...p); nor.push(n[0] / l, n[1] / l, n[2] / l); tone.push(...c, net); weave.push(...(uv ? uv[i] : [[0, 0], [w, 0], [w, h], [0, h]][i])); });
    index.push(k, k + 1, k + 2, k, k + 2, k + 3);
  };
  /** A square pole from a to b. */
  const pole = (a, b, r, c) => {
    const d = b.map((v, i) => v - a[i]), l = Math.hypot(...d), t = d.map((v) => v / l), u = Math.abs(t[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
    let s = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]]; const m = Math.hypot(...s); s = s.map((v) => v / m);
    const o = [t[1] * s[2] - t[2] * s[1], t[2] * s[0] - t[0] * s[2], t[0] * s[1] - t[1] * s[0]], at = (p, i, j) => p.map((v, k) => v + r * (i * s[k] + j * o[k]));
    for (const [i, j, p, q] of [[1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1], [-1, -1, 1, -1]]) face([at(a, i, j), at(a, p, q), at(b, p, q), at(b, i, j)], c);
    face([at(b, 1, -1), at(b, 1, 1), at(b, -1, 1), at(b, -1, -1)], c);
  };
  const WHITE = [0.78, 0.78, 0.75], STEEL = [0.10, 0.12, 0.14], CORD = [0.72, 0.72, 0.69], DARK = [0.03, 0.035, 0.03], RED = [0.45, 0.06, 0.02];
  for (const a of near) {
    if (!a.game) continue;
    const [L, B] = a.half, on = (u, v, up) => { const x = a.c[0] + u * a.dir[0] - v * a.dir[1], z = a.c[1] + u * a.dir[1] + v * a.dir[0]; return [x, high(land, x, z) + up, z]; };
    if (a.game === 1 || a.game === 6) {
      const inset = a.game === 1 ? Math.min(1.4, B * 0.06) : 0.12 * B, k = Math.min(1, (B - inset) / 30), w = a.game === 6 ? 1.5 : Math.max(1.5, 3.66 * Math.sqrt(k)), h = a.game === 6 ? 2 : Math.max(2, 2.44 * Math.sqrt(k));
      for (const s of [1, -1]) {
        const u = s * (L - inset), deep = s * Math.min(1.8, 0.75 * w), p = (q, v, y) => on(u + q * deep, v, y);
        pole(p(0, -w, 0), p(0, -w, h), 0.05, WHITE); pole(p(0, w, 0), p(0, w, h), 0.05, WHITE); pole(p(0, -w, h), p(0, w, h), 0.05, WHITE);
        for (const v of [-w, w]) { pole(p(0.35, v, h), p(0, v, h), 0.025, WHITE); pole(p(1, v, 0), p(0.35, v, h), 0.025, WHITE); face([p(0, v, 0), p(1, v, 0), p(0.35, v, h), p(0, v, h)], CORD, 1); }
        pole(p(1, -w, 0.03), p(1, w, 0.03), 0.025, WHITE); face([p(1, -w, 0), p(1, w, 0), p(0.35, w, h), p(0.35, -w, h)], CORD, 1); face([p(0.35, -w, h), p(0.35, w, h), p(0, w, h), p(0, -w, h)], CORD, 1);
      }
    } else if (a.game === 2 || a.game === 4 || a.game === 5) {
      const w = a.game === 2 ? Math.min(B, 6.4) : B * 0.95, [low, up] = a.game === 4 ? [1.43, 2.43] : [0.04, 0.95];
      for (const v of [-w, w]) pole(on(0, v, 0), on(0, v, up + 0.06), 0.045, STEEL);
      face([on(0, -w, low), on(0, w, low), on(0, w, up), on(0, -w, up)], DARK, 1); pole(on(0, -w, up), on(0, w, up), 0.03, WHITE);
    } else if (a.game === 3) for (const s of [1, -1]) {
      const g = B - Math.min(0.8, B * 0.08), k = Math.min(1, g / 7.5), e = s * (L - Math.min(0.8, B * 0.08)), p = (back, v, y) => on(e - s * back, v, y);
      pole(p(-0.5, 0, 0), p(-0.5, 0, 3.2), 0.08, STEEL); pole(p(-0.5, 0, 3.2), p(1.15 * k, 0, 3.35), 0.06, STEEL);
      pole(p(1.2 * k, 0, 2.9), p(1.2 * k, 0, 3.95), 0.02, STEEL);
      const b = [p(1.22 * k, -0.9, 2.9), p(1.22 * k, 0.9, 2.9), p(1.22 * k, 0.9, 3.95), p(1.22 * k, -0.9, 3.95)]; face(b, WHITE);
      const ring = (n) => p(1.22 * k + 0.38 + 0.23 * Math.cos(n * Math.PI / 4), 0.23 * Math.sin(n * Math.PI / 4), 3.05), foot = (n) => p(1.22 * k + 0.38 + 0.13 * Math.cos(n * Math.PI / 4), 0.13 * Math.sin(n * Math.PI / 4), 2.62);
      for (let n = 0; n < 8; n++) { pole(ring(n), ring(n + 1), 0.012, RED); face([foot(n), foot(n + 1), ring(n + 1), ring(n)], CORD, 1); }
    }
  }
  if (!index.length) return null;
  const g = new T.BufferGeometry(); for (const [k, d, n] of [['position', pos, 3], ['normal', nor, 3], ['aTone', tone, 4], ['aWeave', weave, 2]]) g.setAttribute(k, new T.BufferAttribute(new Float32Array(d), n));
  g.setIndex(index); return g;
}

export function openAreas({ stage, ground }) {
  const { T, quality } = stage, [size, cell] = SIZE[quality], wide = size * cell, { picture, table, rect, sure } = ground.wet;
  let win = null, map = null, list = null, clear = 0;
  const drop = () => { map?.dispose(); list?.dispose(); map = list = win = null; sure.value = 0; kit.visible = false; };
  const kit = new T.Mesh(new T.BufferGeometry(), stage.material({ ...KIT, side: T.DoubleSide })); kit.name = 'goals'; kit.visible = false; stage.add(kit, 'near');

  return {
    enter(file, at, middle, land = null) {
      drop(); if (!file || file.format !== FORMAT) return;
      const [mx, mz] = at(middle), x0 = mx - wide / 2, z0 = mz - wide / 2, near = [], dLat = wide / 2 / 111132 * 1e6, dLon = dLat / Math.cos(middle[1] * Math.PI / 180);
      for (const a of file.areas) {
        // the first point is there as it is: most areas are nowhere near
        if (Math.abs(a[3][0] - middle[0] * 1e6) > dLon * 2 || Math.abs(a[3][1] - middle[1] * 1e6) > dLat * 2) continue;
        const rings = a.slice(3).map((r) => ringOf(r, at)); let w = Infinity, n = Infinity, e = -Infinity, s = -Infinity;
        for (const [x, z] of rings[0]) { w = Math.min(w, x); e = Math.max(e, x); n = Math.min(n, z); s = Math.max(s, z); }
        if (e > x0 && w < x0 + wide && s > z0 && n < z0 + wide && near.length < MOST - 1) near.push({ kind: a[0], sport: a[1], colour: a[2], rings });
      }
      if (!near.length) return;
      const cells = new Uint8Array(size * size * 4), rows = new Float32Array(MOST * 2 * 4); for (let k = 2; k < cells.length; k += 4) cells[k] = 255;
      near.forEach((a, k) => {
        const id = k + 1, mark = (i, j, kind = a.kind) => { const o = (j * size + i) * 4; cells[o] = id & 255; cells[o + 1] = id >> 8; cells[o + 3] = 16 + 32 * kind; };
        const r = a.rings[0], box = r.length === 4 && (a.kind > 1 || a.kind === 0 && a.rings.length === 1 && square(r));
        let c = [0, 0], dir = [1, 0], half = [0, 0], game = 0;
        if (box) {
          const long = Math.hypot(r[1][0] - r[0][0], r[1][1] - r[0][1]) >= Math.hypot(r[2][0] - r[1][0], r[2][1] - r[1][1]) ? 0 : 1, p = r[long], q = r[long + 1], o = r[(long + 2) % 4];
          c = [0, 1].map((n) => r.reduce((t, v) => t + v[n], 0) / 4); const l = Math.hypot(q[0] - p[0], q[1] - p[1]), b = Math.hypot(o[0] - q[0], o[1] - q[1]);
          dir = [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; half = [l / 2, b / 2];
          const g = GAMES[a.sport]; if (g && b > g[1] && b < g[2] && l < 2.9 * b) game = g[0]; Object.assign(a, { c, dir, half, game });
          // a cell more on every side: the edge itself is calculated
          const x = half[0] + cell, y = half[1] + cell, corner = (u, v) => [c[0] + u * dir[0] - v * dir[1], c[1] + u * dir[1] + v * dir[0]];
          fill([[corner(-x, -y), corner(x, -y), corner(x, y), corner(-x, y)]], x0, z0, cell, size, (i, j) => { const at_ = (j * size + i) * 4, u = x0 + (i + 0.5) * cell - c[0], v = z0 + (j + 0.5) * cell - c[1]; if (!cells[at_] && !cells[at_ + 1] || Math.abs(u * dir[0] + v * dir[1]) < half[0] && Math.abs(v * dir[0] - u * dir[1]) < half[1]) mark(i, j); });
        } else {
          // how far it is to the bank, close to it
          const far = new Map(), R = Math.ceil(BANK / cell) + 1;
          for (const ring of a.rings) for (let n = 0, l = ring.length - 1; n < ring.length; l = n++) {
            const [ax, az] = ring[l], [bx, bz] = ring[n], dx = bx - ax, dz = bz - az, ll = dx * dx + dz * dz || 1;
            const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - x0) / cell) - R), i1 = Math.min(size - 1, Math.ceil((Math.max(ax, bx) - x0) / cell) + R), j0 = Math.max(0, Math.floor((Math.min(az, bz) - z0) / cell) - R), j1 = Math.min(size - 1, Math.ceil((Math.max(az, bz) - z0) / cell) + R);
            for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
              const x = x0 + (i + 0.5) * cell - ax, z = z0 + (j + 0.5) * cell - az, t = Math.max(0, Math.min(1, (x * dx + z * dz) / ll)), d = Math.hypot(x - t * dx, z - t * dz), key = j * size + i;
              if (d < BANK && !(far.get(key) <= d)) far.set(key, d);
            }
          }
          const inside = new Set(); fill(a.rings, x0, z0, cell, size, (i, j) => { inside.add(j * size + i); });
          for (const key of new Set([...inside, ...far.keys()])) {
            const d = (far.get(key) ?? BANK) * (inside.has(key) ? -1 : 1), o = key * 4, v = Math.max(0, Math.min(255, Math.round(128 + d / BANK * 127)));
            if (v < cells[o + 2]) { cells[o + 2] = v; if (d < 1.5 * cell) mark(key % size, Math.floor(key / size)); }
          }
        }
        const rgb = [0, 2, 4].map((n) => linear(parseInt(a.colour.slice(n, n + 2), 16)));
        rows.set([c[0], c[1], dir[0], dir[1]], k * 4 + 4); rows.set([half[0], half[1], a.kind + 8 * game, Math.round(rgb[0] * 255) + Math.round(rgb[1] * 255) * 256 + Math.round(rgb[2] * 255) * 65536], (MOST + k + 1) * 4);
      });
      win = { x0, z0, cells, near };
      map = new T.DataTexture(cells, size, size, T.RGBAFormat); map.minFilter = map.magFilter = T.LinearFilter; map.generateMipmaps = false; map.needsUpdate = true;
      list = new T.DataTexture(rows, MOST, 2, T.RGBAFormat, T.FloatType); list.minFilter = list.magFilter = T.NearestFilter; list.generateMipmaps = false; list.needsUpdate = true;
      picture.value = map; table.value = list; rect.value.set(x0, z0, 1 / wide, size); sure.value = clear;
      const g = kitOf(T, near, land); if (g) { kit.geometry.dispose(); kit.geometry = g; kit.visible = true; if (stage.sun) stage.sun.farDirty = true; }
    },
    frame(dt) { if (win && clear < 1) { clear = Math.min(1, clear + dt); sure.value = clear; } },
    at(x, z) {
      if (!win) return -1;
      const i = Math.floor((x - win.x0) / cell), j = Math.floor((z - win.z0) / cell); if (i < 0 || j < 0 || i >= size || j >= size) return -1;
      const o = (j * size + i) * 4, c = win.cells; return c[o] || c[o + 1] ? c[o + 3] >> 5 : -1;
    },
    /** For the tests. */
    get size() { return win && { areas: win.near.length, clear, kinds: win.near.map((a) => a.kind), kit: kit.visible ? kit.geometry.index.count / 3 : 0 }; },
    dispose() { drop(); kit.geometry.dispose(); },
  };
}
