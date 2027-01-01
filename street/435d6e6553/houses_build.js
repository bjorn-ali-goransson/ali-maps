/**
 * Houses, step one: from the measured solids to triangles. Pure JavaScript, no
 * DOM and no three.js, so that it can run in a worker, in Node and in the app.
 *
 * Every wall becomes flat panels: the parts of it that can be seen, cut where
 * other solids touch it. A panel carries a few numbers and the shader in
 * houses.js paints windows, stone and doors from them. What the satellite did
 * not see is made up here from the building's id, so it is always the same.
 *
 * In here a place is [e, n]: metres east and north. The mesh is x = e, z = -n.
 *
 * Heights count from the floor of the house. How high that floor is on the stage
 * goes with every point as aUp, so that windows and doors need not know about
 * hills. A house stands level, garden walls and lawns follow the land (land.js).
 */
import { drape, high } from './land.js';

/** What a triangle is. The shader knows the same numbers. */
export const KIND = { facade: 1, garden: 2, roof: 3, metal: 4, glass: 5, cloth: 6, dome: 7, trim: 8, steel: 9, field: 10, screen: 11, ac: 12, tank: 13, lamp: 14, dish: 15, pack: 16, clad: 17, clock: 18 };
/** The names of parts that have walls of sheet metal and no windows: docs/buildings.md. */
/** The paint of a freight container. A picture from above shows it with the haze of the air, so we take that out. */
const paint = (hex) => linear(hex || '#8a4b3f').map((c) => Math.max(0.012, Math.min(0.62, c * 0.8 - 0.004)));
const CLAD = /^(hall|tank|bare|box)\b/;
/** ...and of those with walls of glass however low they are: the stairs beside a metro station. */
const GLAZED = /^stairs\b/;
/** What is named so is a mosque, also when no dome stands on it... */
const PRAYER = /^mosque\b/;
/** The dial of a tower clock, on both wide sides of a thin upright body. */
const CLOCK = /^clock\b/, GOLD = [0.44, 0.27, 0.075];
/** What has this word in its name lies under floodlights at night: `lit`, `lit-west`, `bare-lit`. On a patch on the ground the light is in the picture
 *  of the lamps' light, like that of the squares of the two holy mosques. Any other body glows by itself, however high it is: a bridge, a station. */
const LIT = /(^|-)(lit|mataf)(-|$)/, shining = (s) => (LIT.test(s.part) && !(s.k === 'patch' && s.z1 < 1) ? 1 : 0);
/** ...and a roof on pillars that is named so belongs to a petrol station. */
const FUEL = /^fuel\b/, STRIPES = [[0.02, 0.2, 0.075], [0.42, 0.035, 0.03], [0.025, 0.09, 0.3], [0.55, 0.2, 0.02], [0.03, 0.26, 0.24]];
/** Openings on the ground floor. */
export const DOOR = { none: 0, house: 1, garage: 2, gate: 3, small: 4, service: 5 };
/** Windows, a column of them for each bay: half the width, sill and head above the floor. The shader has the same table. */
export const WINDOW = [null, [1.2, 0.5, 2.65], [1.02, 0.3, 2.7], [0.42, 0.3, 2.7], [0.7, 0.95, 2.4], [0.32, 1.7, 2.3], [0.55, 0, 9], [1.05, 0.06, 2.6]];

const PARAPET = 0.24, LIP = 0.05, GROUND = 0.15, FOOT = -0.3;

// --- numbers from names ---------------------------------------------------------
function seedOf(text) { let h = 2166136261; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function dice(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// --- colours -----------------------------------------------------------------------
const linear = (hex) => [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
/** A roof as the satellite saw it, without the green breath that its pictures lay over white and grey plaster. A roof that is really green keeps its colour. */
export const roofSeen = (hex) => { const [r, g, b] = linear(hex), over = g - (r + b) / 2; return over > 0 && g < 1.12 * r ? [r, g - 0.5 * over, b] : [r, g, b]; };
const light = (c) => c[0] * 0.21 + c[1] * 0.72 + c[2] * 0.07;
/** The colour that a flat roof wears. Its outline on the ground wears it too (footprints.js), so nothing changes when the house comes. */
export function roofWorn(hex) { const seen = roofSeen(hex || '#e0d8c4'), much = light(seen); return much < 0.1 ? [0.16, 0.14, 0.11] : scaled(seen, 0.4 / Math.max(0.35, much)); }
const mixed = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const scaled = (c, k) => c.map((v) => v * k);
const STONES = [[0.54, 0.42, 0.285], [0.57, 0.475, 0.355], [0.58, 0.51, 0.41], [0.5, 0.4, 0.29], [0.56, 0.5, 0.42], [0.63, 0.59, 0.51], [0.4, 0.375, 0.335]];
const PLASTERS = [[0.7, 0.67, 0.61], [0.62, 0.55, 0.44], [0.66, 0.61, 0.53], [0.56, 0.47, 0.35], [0.44, 0.425, 0.4], [0.6, 0.51, 0.38]];
const TONES = [[0.085, 0.06, 0.042], [0.12, 0.118, 0.115], [0.15, 0.1, 0.062], [0.27, 0.185, 0.115], [0.2, 0.185, 0.165], [0.06, 0.058, 0.06]];
const METALS = [[0.055, 0.036, 0.025], [0.022, 0.022, 0.024], [0.13, 0.082, 0.045], [0.09, 0.045, 0.024], [0.2, 0.19, 0.175]];

// --- flat geometry -------------------------------------------------------------------
const signed = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a / 2; };
function inRing(r, e, n) { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > n) !== (b[1] > n) && e < ((b[0] - a[0]) * (n - a[1])) / (b[1] - a[1]) + a[0]) c = !c; } return c; }
const insideOf = (s, e, n) => e >= s.box[0] && e <= s.box[2] && n >= s.box[1] && n <= s.box[3] && inRing(s.r, e, n) && !s.holes.some((h) => inRing(h, e, n));
function toSegment(p, a, b) { const x = b[0] - a[0], y = b[1] - a[1], k = Math.max(0, Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1))); return Math.hypot(a[0] + x * k - p[0], a[1] + y * k - p[1]); }
const toEdge = (s, p) => { let d = 1e9; for (const r of s.rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) d = Math.min(d, toSegment(p, r[j], r[i])); return d; };
/** Along p + t * d, where does it meet the segment a-b? */
function meet(p, d, a, b) { const x = b[0] - a[0], y = b[1] - a[1], k = d[0] * y - d[1] * x; if (Math.abs(k) < 1e-9) return null; const t = ((a[0] - p[0]) * y - (a[1] - p[1]) * x) / k, s = ((a[0] - p[0]) * d[1] - (a[1] - p[1]) * d[0]) / k; return s >= -1e-6 && s <= 1 + 1e-6 ? t : null; }
function tidy(r, ccw) {
  const o = []; for (const p of r) { const q = o[o.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.02) o.push(p); }
  while (o.length > 3 && Math.hypot(o[0][0] - o[o.length - 1][0], o[0][1] - o[o.length - 1][1]) < 0.02) o.pop();
  return (signed(o) > 0) === ccw ? o : o.reverse();
}
/** The ring moved d to its left: into the solid. */
function inset(r, d) {
  const n = r.length, out = [];
  for (let i = 0; i < n; i++) {
    const a = r[(i + n - 1) % n], b = r[i], c = r[(i + 1) % n];
    let u = [b[0] - a[0], b[1] - a[1]], v = [c[0] - b[0], c[1] - b[1]]; const lu = Math.hypot(...u) || 1, lv = Math.hypot(...v) || 1; u = [u[0] / lu, u[1] / lu]; v = [v[0] / lv, v[1] / lv];
    const m = [-u[1] - v[1], u[0] + v[0]], k = d / Math.max(0.35, (m[0] * -u[1] + m[1] * u[0]));
    out.push([b[0] + m[0] * k, b[1] + m[1] * k]);
  }
  return out;
}
/** Ear clipping, good enough for outlines of houses. Holes are cut open first. -> triangles of points */
function triangles(outer, holes) {
  let ring = outer.slice();
  for (const h of holes.slice().sort((a, b) => Math.max(...b.map((p) => p[0])) - Math.max(...a.map((p) => p[0])))) {
    let hi = 0; for (let i = 1; i < h.length; i++) if (h[i][0] > h[hi][0]) hi = i;
    const p = h[hi]; let best = -1, bd = 1e9;
    for (let i = 0; i < ring.length; i++) {
      const q = ring[i], d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d >= bd) continue;
      const dir = [q[0] - p[0], q[1] - p[1]]; let free = true;
      for (const r of [ring, ...holes]) for (let j = 0, k = r.length - 1; j < r.length && free; k = j++) { const t = meet(p, dir, r[k], r[j]); if (t !== null && t > 1e-6 && t < 1 - 1e-6) free = false; }
      if (free) { bd = d; best = i; }
    }
    if (best < 0) continue;
    ring = [...ring.slice(0, best + 1), ...h.slice(hi), ...h.slice(0, hi + 1), ...ring.slice(best)];
  }
  const out = [], cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  let guard = ring.length * ring.length;
  while (ring.length > 3 && guard-- > 0) {
    let cut = -1;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[(i + ring.length - 1) % ring.length], b = ring[i], c = ring[(i + 1) % ring.length], area = cross(a, b, c);
      if (area <= 1e-9) { if (area > -1e-9) { cut = i; break; } continue; }
      if (ring.every((p) => p === a || p === b || p === c || (p[0] === a[0] && p[1] === a[1]) || (p[0] === b[0] && p[1] === b[1]) || (p[0] === c[0] && p[1] === c[1]) || !(cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0))) { cut = i; break; }
    }
    if (cut < 0) break;
    const a = ring[(cut + ring.length - 1) % ring.length], b = ring[cut], c = ring[(cut + 1) % ring.length];
    if (cross(a, b, c) > 1e-9) out.push([a, b, c]);
    ring.splice(cut, 1);
  }
  if (ring.length === 3) out.push(ring);
  return out;
}

// --- triangles ----------------------------------------------------------------------------
const SIZES = { aUp: 1, position: 3, normal: 4, aAt: 2, aPanel: 4, aLook: 4, aGrid: 4, aDoorA: 4, aDoorB: 4, aTint: 4, aTone: 4 };
const BYTES = { normal: Int8Array, aTint: Uint8Array, aTone: Uint8Array };     // -1..1 and 0..1 in one byte each
const SHORTS = { aPanel: 80, aDoorA: 100, aDoorB: 100 };                        // steps in a metre, the shader turns them back
const WIDE = { aPanel: true }, DOWN = 100;                                      // from 100 m below the ground to 719 m above it, in steps of 1.25 cm: the clock tower of Mecca is 601 m high
const BEND = 11;                                                                // on a hill, what follows the land bends this often, in metres
const NONE = [0, 0, 0, 0], UNIT = [0, 1, 0, 1], FLOORS = [0, 0, 3.6, 3.3];
/** The roof of a shed: slopes of sheet metal that fall from ridges along its long side, one ridge for every 26 m of its width. The shader draws ribs, seams and
 *  the strips that let light in from the place across (metres from the middle) and along. Some have vents on the ridge that turn in the wind. */
function shedRoof(mesh, s, rings, [ , de, dn], y, tint, seed, simple) {
  const along = (p) => p[0] * de + p[1] * dn, across = (p) => p[1] * de - p[0] * dn, a = rings[0].map(along), c = rings[0].map(across);
  const a0 = Math.min(...a), a1 = Math.max(...a), c0 = Math.min(...c), c1 = Math.max(...c), m = (c0 + c1) / 2, W = c1 - c0, spans = Math.max(1, Math.round(W / 26)), w = { kind: KIND.roof, mat: 3, tint, seed, panel: [de, -dn, W / 2, W / spans] };
  for (const t of triangles(rings[0], rings.slice(1))) mesh.face(t.map((p) => [p[0], y, -p[1]]), [0, 1, 0], t.map((p) => [across(p) - m, 1 + along(p) - a0]), w, [0, 1, 2]);
  if (simple || W < 9 || a1 - a0 < 14 || seed > 0.45) return;
  for (let k = 0; k < spans; k++) for (let i = 0, n = Math.min(12, Math.floor((a1 - a0) / 9)); i < n; i++) {
    const u = a0 + ((i + 0.5) * (a1 - a0)) / n, v = c0 + ((k + 0.5) * W) / spans, p = [u * de - v * dn, u * dn + v * de]; if (!insideOf(s, p[0], p[1])) continue;
    mesh.round(p, y, [[0.2, 0], [0.2, 0.22], [0.36, 0.32], [0.4, 0.5], [0.3, 0.68], [0.01, 0.74]], 10, { kind: KIND.steel, tint: [0.5, 0.5, 0.48], seed });
  }
}
class Mesh {
  constructor() { this.up = 0; this.wait = 0; this.lit = 0; this.room = 4096; this.n = 0; this.ni = 0; this.index = new Uint32Array(12288); this.a = {}; for (const [k, s] of Object.entries(SIZES)) this.a[k] = new (BYTES[k] || (WIDE[k] ? Uint16Array : SHORTS[k] ? Int16Array : Float32Array))(this.room * s); }
  /** `lit`: 1 under floodlights. `wait`: 0 to 1, whether its house is one of the first or of the last to come down. `up`: how high the floor is under what comes now, metres or a function of (x, z). pts: [[x, y, z], ...], at: [[u, openness], ...], w: {panel, kind, mat, seed, roof, grid, a, b, tint, tone} */
  face(pts, normals, at, w, tris) {
    const s = this.n, m = pts.length, each = Array.isArray(normals[0]), bigger = (o, n) => { const c = new o.constructor(n); c.set(o); return c; };
    if (s + m > this.room) { this.room = Math.max(this.room * 2, s + m); for (const [k, z] of Object.entries(SIZES)) this.a[k] = bigger(this.a[k], this.room * z); }
    if (this.ni + tris.length > this.index.length) this.index = bigger(this.index, Math.max(this.index.length * 2, this.ni + tris.length));
    const { up } = this, late = Math.round(this.wait * 127), lift = typeof up === 'function', { aUp, position, normal, aAt, aPanel, aLook, aGrid, aDoorA, aDoorB, aTint, aTone } = this.a, panel = w.panel || UNIT, grid = w.grid || FLOORS, da = w.a || NONE, db = w.b || NONE, tint = w.tint, tone = w.tone || tint;
    for (let i = 0; i < m; i++) {
      const v = s + i, v3 = v * 3, v4 = v * 4, p = pts[i], nn = each ? normals[i] : normals, q = at[i] || at[0];
      for (let k = 0; k < 3; k++) { position[v3 + k] = p[k]; normal[v4 + k] = Math.round(nn[k] * 127); aTint[v4 + k] = Math.round(Math.min(1, tint[k]) * 255); aTone[v4 + k] = Math.round(Math.min(1, tone[k]) * 255); }
      normal[v4 + 3] = late; aTint[v4 + 3] = this.lit * 255;
      aUp[v] = lift ? up(p[0], p[2]) : up; aAt[v * 2] = q[0]; aAt[v * 2 + 1] = q[1];
      for (let k = 0; k < 4; k++) { aPanel[v4 + k] = Math.round((panel[k] + DOWN) * SHORTS.aPanel); aGrid[v4 + k] = grid[k]; aDoorA[v4 + k] = Math.round(da[k] * 100); aDoorB[v4 + k] = Math.round(db[k] * 100); }
      aLook[v4] = w.kind; aLook[v4 + 1] = w.mat || 0; aLook[v4 + 2] = w.seed || 0; aLook[v4 + 3] = w.roof || 0;
    }
    for (let k = 0; k < tris.length; k++) this.index[this.ni++] = s + tris[k];
    this.n += m;
  }
  /** An upright rectangle over the ground line p-q, seen from the right of p to q. */
  wall(p, q, y0, y1, w, u0 = 0, open = [1, 1, 1, 1]) {
    const x = q[0] - p[0], y = q[1] - p[1], l = Math.hypot(x, y); if (l < 1e-4 || y1 - y0 < 1e-4) return;
    if (l > BEND && typeof this.up === 'function') {                        // up and down hill in pieces
      const m = Math.ceil(l / BEND), at = (k) => [p[0] + (x * k) / m, p[1] + (y * k) / m], mix = (a, b, k) => a + ((b - a) * k) / m, panel = w.panel || [u0, u0 + l, y0, y1];
      for (let k = 0; k < m; k++) this.wall(at(k), at(k + 1), y0, y1, { ...w, panel }, u0 + (l * k) / m, [mix(open[0], open[1], k), mix(open[0], open[1], k + 1), mix(open[3], open[2], k + 1), mix(open[3], open[2], k)]);
      return;
    }
    const n = [y / l, 0, x / l];
    this.face([[p[0], y0, -p[1]], [q[0], y0, -q[1]], [q[0], y1, -q[1]], [p[0], y1, -p[1]]], n, [[u0, open[0]], [u0 + l, open[1]], [u0 + l, open[2]], [u0, open[3]]], { ...w, panel: w.panel || [u0, u0 + l, y0, y1] }, [0, 1, 2, 0, 2, 3]);
  }
  flat(tris, y, w, up = true) {
    for (const t of tris) this.face(t.map((p) => [p[0], y, -p[1]]), [0, up ? 1 : -1, 0], [[0, 1]], w, up ? [0, 1, 2] : [0, 2, 1]);
  }
  /** A box: middle c, direction d (unit), half length and half depth, heights. sides: which of front, right, back, left, top, bottom. */
  box(c, d, hu, hv, y0, y1, w, sides = 'frblt') {
    if (2 * hu > BEND && typeof this.up === 'function') {
      const m = Math.ceil((2 * hu) / BEND), h = hu / m;
      for (let k = 0; k < m; k++) { const u = -hu + h * (2 * k + 1); this.box([c[0] + d[0] * u, c[1] + d[1] * u], d, h, hv, y0, y1, w, [...sides].filter((s) => (s !== 'l' || !k) && (s !== 'r' || k === m - 1)).join('')); }
      return;
    }
    const n = [d[1], -d[0]], at = (u, v) => [c[0] + d[0] * u + n[0] * v, c[1] + d[1] * u + n[1] * v];
    const A = at(-hu, hv), B = at(hu, hv), C = at(hu, -hv), D = at(-hu, -hv);
    if (sides.includes('f')) this.wall(A, B, y0, y1, w);
    if (sides.includes('r')) this.wall(B, C, y0, y1, w);
    if (sides.includes('b')) this.wall(C, D, y0, y1, w);
    if (sides.includes('l')) this.wall(D, A, y0, y1, w);
    if (sides.includes('t')) this.flat([[A, C, D].reverse(), [A, B, C].reverse()].map((t) => (signed(t) > 0 ? t : t.reverse())), y1, w);
    if (sides.includes('u')) this.flat([[A, C, D], [A, B, C]].map((t) => (signed(t) > 0 ? t : t.reverse())), y0, w, false);
  }
  /** A round thing: rings of [radius, height], smooth. */
  round(c, y, profile, n, w, from = 0) {
    const pts = [], nor = [], at = [], tris = [];
    for (let j = 0; j < profile.length; j++) for (let i = 0; i <= n; i++) {
      const t = from + (i / n) * 2 * Math.PI, [r, h] = profile[j], a = profile[Math.max(0, j - 1)], b = profile[Math.min(profile.length - 1, j + 1)];
      let nr = b[1] - a[1], ny = a[0] - b[0]; const l = Math.hypot(nr, ny) || 1; nr /= l; ny /= l;
      pts.push([c[0] + Math.cos(t) * r, y + h, -(c[1] + Math.sin(t) * r)]); nor.push([Math.cos(t) * nr, ny, -Math.sin(t) * nr]); at.push([i / n, 1]);
      if (j && i) { const k = j * (n + 1) + i; tris.push(k - n - 2, k - n - 1, k, k - n - 2, k, k - 1); }
    }
    this.face(pts, nor, at, w, tris);
  }
  /** A leaning disc, seen from both sides: a satellite dish. */
  disc(c, y, r, h, w) {
    const f = [Math.sin(h), 0.75, Math.cos(h)], l = Math.hypot(...f), n = f.map((v) => v / l), s = [Math.cos(h), 0, -Math.sin(h)], t = [n[1] * s[2] - n[2] * s[1], n[2] * s[0] - n[0] * s[2], n[0] * s[1] - n[1] * s[0]];
    const M = 10, ring = Array.from({ length: M }, (_, i) => { const a = (i / M) * 2 * Math.PI; return [0, 1, 2].map((k) => (k === 0 ? c[0] : k === 1 ? y : -c[1]) + r * (Math.cos(a) * s[k] + Math.sin(a) * t[k])); });
    const mid = [c[0] - n[0] * r * 0.25, y - n[1] * r * 0.25, -c[1] - n[2] * r * 0.25];
    for (const side of [1, -1]) { const tris = []; for (let i = 1; i <= M; i++) { const j = (i % M) + 1; side > 0 ? tris.push(0, i, j) : tris.push(0, j, i); } this.face([mid, ...ring], n.map((v) => v * side), [[0, 1]], w, tris); }
  }
  /** Another mesh, finished: {name: [data, size]} and an index. */
  add(attributes, index) {
    const s = this.n, m = attributes.position[0].length / 3, bigger = (o, n) => { const c = new o.constructor(n); c.set(o); return c; };
    if (s + m > this.room) { this.room = Math.max(this.room * 2, s + m); for (const [k, z] of Object.entries(SIZES)) this.a[k] = bigger(this.a[k], this.room * z); }
    if (this.ni + index.length > this.index.length) this.index = bigger(this.index, Math.max(this.index.length * 2, this.ni + index.length));
    for (const [k, z] of Object.entries(SIZES)) { const [data, size] = attributes[k]; if (size === z) this.a[k].set(data, s * z); else for (let v = 0; v < m; v++) for (let q = 0; q < z; q++) this.a[k][(s + v) * z + q] = data[v * size + q]; }
    for (let v = 0; v < m; v++) this.a.normal[(s + v) * 4 + 3] = Math.round(this.wait * 127);
    for (let k = 0; k < index.length; k++) this.index[this.ni++] = s + index[k];
    this.n += m;
  }
  done() { const out = {}; for (const [k, n] of Object.entries(SIZES)) out[k] = { data: this.a[k].slice(0, this.n * n), size: n, normalized: !!BYTES[k] }; return { attributes: out, index: this.index.slice(0, this.ni) }; }
}

// --- which solids are near -------------------------------------------------------------------
function grid(items, cell = 8) {
  const m = new Map(), key = (i, j) => i * 73856093 ^ j * 19349663;
  for (const s of items) for (let i = Math.floor(s.box[0] / cell); i <= Math.floor(s.box[2] / cell); i++) for (let j = Math.floor(s.box[1] / cell); j <= Math.floor(s.box[3] / cell); j++) { const k = key(i, j); if (!m.has(k)) m.set(k, []); m.get(k).push(s); }
  return (e0, n0, e1, n1) => {
    const out = new Set();
    for (let i = Math.floor(e0 / cell); i <= Math.floor(e1 / cell); i++) for (let j = Math.floor(n0 / cell); j <= Math.floor(n1 / cell); j++) for (const s of m.get(key(i, j)) || []) if (s.box[0] <= e1 && s.box[2] >= e0 && s.box[1] <= n1 && s.box[3] >= n0) out.add(s);
    return [...out];
  };
}
/**
 * The two long sides of a piece of railway, from the same end to the other, with as many points on both.
 * Its ends are the two edges that lie most across it. parts: where along it, 0..1, instead of as many as there are.
 */
function sidesOf(r, parts = null) {
  let far = 0, way = [1, 0]; for (const a of r) for (const b of r) { const d = Math.hypot(b[0] - a[0], b[1] - a[1]); if (d > far) { far = d; way = [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; } }
  const [i, j] = r.map((p, k) => { const q = r[(k + 1) % r.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1; return [Math.abs((q[0] - p[0]) * way[0] + (q[1] - p[1]) * way[1]) / l, k]; }).sort((a, b) => a[0] - b[0]).slice(0, 2).map((x) => x[1]).sort((a, b) => a - b);
  const one = r.slice(i + 1, j + 1), two = [...r.slice(j + 1), ...r.slice(0, i + 1)].reverse(), m = parts ? parts.length : Math.max(one.length, two.length, 2);
  const even = (side) => {
    const to = [0]; for (let k = 1; k < side.length; k++) to.push(to[k - 1] + Math.hypot(side[k][0] - side[k - 1][0], side[k][1] - side[k - 1][1]));
    return Array.from({ length: m }, (_, q) => { const s = to[to.length - 1] * (parts ? parts[q] : q / (m - 1)); let k = 1; while (k < side.length - 1 && to[k] < s) k++; const a = side[k - 1], b = side[k] || a, f = (s - to[k - 1]) / (to[k] - to[k - 1] || 1); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]; });
  };
  return [even(one), even(two)];
}

/**
 * A piece of railway: a trough of concrete with a low wall on both sides, two beds with rails, and where it runs
 * above the ground one pillar with a wide head under its middle. It climbs by `rise`, so that the pieces meet.
 */
function railway(mesh, s, mid, seed, simple, ground = 0) {
  const [A, B] = sidesOf(s.r), W = Math.hypot(B[0][0] - A[0][0], B[0][1] - A[0][1]) || 1, high = s.z0 > 0.5, top = s.z1, floor = top - 1.1;
  const wall = { kind: KIND.trim, mat: 2, tint: scaled(linear(s.wallHex || '#c9c6bb'), 0.72), seed }, bed = { ...wall, tint: scaled(linear(s.roofHex || '#c6bda6'), 0.5) }, steel = { kind: KIND.steel, tint: [0.2, 0.17, 0.15], seed };
  const at = (i, f, y) => { const e = A[i][0] + (B[i][0] - A[i][0]) * f, n = A[i][1] + (B[i][1] - A[i][1]) * f; return [e, Math.max(FOOT, y + (y <= FOOT ? 0 : (e - mid[0]) * s.rise[0] + (n - mid[1]) * s.rise[1])), -n]; };
  /** The face between two lines along the piece, each [how far across, how high]. Seen with the first one on the right. */
  const strip = ([f0, y0], [f1, y1], w) => {
    for (let i = 1; i < A.length; i++) {
      const p = [at(i - 1, f0, y0), at(i, f0, y0), at(i, f1, y1), at(i - 1, f1, y1)], u = p[1].map((v, k) => v - p[0][k]), v = p[3].map((q, k) => q - p[0][k]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1, long = Math.hypot(u[0], u[2]), tall = Math.hypot(...v);
      mesh.face(p, n.map((k) => k / l), [[0, 1], [long, 1], [long, 1], [0, 1]], { ...w, panel: [0, long, y0, y0 + tall] }, [0, 1, 2, 0, 2, 3]);
    }
  };
  const rim = 0.28 / W, foot = Math.min(0.5, 2.6 / W), low = high ? s.z0 : FOOT, waist = high ? s.z0 + 1.15 : FOOT;
  strip([0, waist], [0, top], wall); strip([0, top], [rim, top], wall); strip([rim, top], [rim, floor], wall);
  strip([rim, floor], [1 - rim, floor], bed);
  strip([1 - rim, floor], [1 - rim, top], wall); strip([1 - rim, top], [1, top], wall); strip([1, top], [1, waist], wall);
  if (high) { strip([1, waist], [1 - foot, low], wall); strip([1 - foot, low], [foot, low], wall); strip([foot, low], [0, waist], wall); }
  const out = Math.max(2.3, W / 2 - 3.1);                                                         // on a wide deck, with a platform or a third track in its middle, the two tracks lie farther apart
  if (!simple) for (const c of [-out, out]) for (const r of [-0.72, 0.72]) {
    const f = 0.5 + (c + r) / W, h = 0.05 / W, y = floor + 0.2;
    strip([f - h, floor], [f - h, y], steel); strip([f - h, y], [f + h, y], steel); strip([f + h, y], [f + h, floor], steel);
  }
  if (!high || /^span\b/.test(s.part || '')) return;
  const foot_ = Math.min(low - 2.6, FOOT + ground);
  mesh.round(mid, foot_, [[1.15, 0], [1.15, low - 2.4 - foot_], [1.5, low - 1.3 - foot_], [2.45, low - foot_ + 0.02]], simple ? 8 : 20, wall);
}
/**
 * A metro station: two platforms beside the bridge and over them a white shell, open at both ends. Its outline is an
 * oval as wide and as long as the shell, and starts on the platforms. The shell has two whole waves and half a one at
 * each end, where its top reaches out farther than its feet. A part called `tube` is a smooth one with small windows.
 */
function station(mesh, s, seed, simple) {
  let far = 0, a = s.r[0], b = s.r[1]; for (const p of s.r) for (const q of s.r) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d > far) { far = d; a = p; b = q; } }
  const d = [(b[0] - a[0]) / far, (b[1] - a[1]) / far], c = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], side = (p) => Math.abs((p[0] - c[0]) * d[1] - (p[1] - c[1]) * d[0]);
  const L = far / 2, W = Math.max(...s.r.map(side)), out = Math.min(0.28 * L, 1.4 * W), H = s.z1 - s.z0, U = simple ? 24 : 72, V = simple ? 8 : 20, tube = /^tube\b/.test(s.part);
  const at = (i, j) => {
    const v = (j / V) * Math.PI, u = (2 * i) / U - 1, x = u * (L - out * (1 - Math.sin(v))), wave = tube ? 1 : Math.abs(Math.sin((1.5 * Math.PI * x) / L)), w = W * (0.92 + 0.08 * wave) * Math.cos(v);
    return [c[0] + d[0] * x + d[1] * w, s.z0 + H * (0.8 + 0.2 * wave) * Math.sin(v), -(c[1] + d[1] * x - d[0] * w)];
  };
  const pts = [], up = [], where = [], over = [], under = [];
  for (let i = 0; i <= U; i++) for (let j = 0; j <= V; j++) {
    const p = at(i, j), g = at(Math.min(U, i + 1), j), h = at(Math.max(0, i - 1), j), k = at(i, Math.min(V, j + 1)), l = at(i, Math.max(0, j - 1)), x = g.map((q, m) => q - h[m]), y = k.map((q, m) => q - l[m]);
    const n = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]], z = Math.hypot(...n) || 1;
    pts.push(p); up.push(n.map((q) => q / z)); where.push([i / U, 1]);
    if (i && j) { const m = i * (V + 1) + j, e = m - V - 1; over.push(e - 1, m - 1, m, e - 1, m, e); under.push(e - 1, m, m - 1, e - 1, e, m); }
  }
  const white = { kind: KIND.trim, mat: 3, tint: scaled(linear(s.roofHex || '#f2f3f0'), 0.92), seed }, stone = { kind: KIND.trim, mat: 1, tint: scaled(linear(s.wallHex || '#b9c4c8'), 0.72), seed };
  mesh.face(pts, up, where, white, over); mesh.face(pts, up.map((n) => n.map((q) => -q)), where, { ...white, tint: scaled(white.tint, 0.8) }, under);
  if (tube && !simple) for (const [j, from] of [[V * 0.32, 4], [V * 0.5, 8], [V * 0.68, 4]]) for (let i = from; i <= U - from; i += j === V * 0.5 ? 8 : 4) {
    const q = [[i - 0.8, j + 0.25], [i + 0.8, j + 0.25], [i + 0.8, j - 0.25], [i - 0.8, j - 0.25]].map(([a_, b_]) => at(a_, b_)), v = (j / V) * Math.PI, n = [d[1] * Math.cos(v), Math.sin(v), d[0] * Math.cos(v)];
    mesh.face(q.map((o) => o.map((g, k) => g + n[k] * 0.08)), n, [[0, 1]], { kind: KIND.steel, tint: [0.02, 0.025, 0.03], seed }, [0, 1, 2, 0, 2, 3]);
  }
  const deck = Math.min(5.3, W * 0.6), half = (W * 0.92 - deck) / 2;
  for (const f of [-1, 1]) mesh.box([c[0] + f * d[1] * (deck + half), c[1] - f * d[0] * (deck + half)], d, L - out, half, s.z0 - 1.4, s.z0, stone, 'frbltu');
}
/** How high a vault is at 0 (its western end) to 1: a smooth line through the parts of its height in `arch.h`. */
function lineOf(s) {
  const h = s.arch.h, H = s.z1 - s.z0;
  return (t) => { const x = t * (h.length - 1), i = Math.min(h.length - 2, Math.floor(x)), f = x - i, a = h[Math.max(0, i - 1)], b = h[i], c = h[i + 1], e = h[Math.min(h.length - 1, i + 2)]; return s.z0 + H * Math.max(0.02, Math.min(1.02, b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - e + f * (3 * (b - c) + e - a))))); };
}
/** The sides N and S of a long outline at the places t along it, from west to east, the line between them, and the way it goes. */
function northSouth(r, t) {
  const last = t.length - 1; let [N, S] = sidesOf(r, t);
  if (N[0][0] + S[0][0] > N[last][0] + S[last][0]) [N, S] = sidesOf(r, t.map((v) => 1 - v).reverse()).map((l) => l.reverse());
  const mid = t.map((_, i) => [(N[i][0] + S[i][0]) / 2, (N[i][1] + S[i][1]) / 2]), L = Math.hypot(mid[last][0] - mid[0][0], mid[last][1] - mid[0][1]) || 1, d = [(mid[last][0] - mid[0][0]) / L, (mid[last][1] - mid[0][1]) / L];
  if ((N[last >> 1][0] - S[last >> 1][0]) * -d[1] + (N[last >> 1][1] - S[last >> 1][1]) * d[0] < 0) [N, S] = [S, N];
  return { N, S, mid, d };
}
/**
 * A vault that is round across as well, `arch.round`: a tent of steel and white cloth over a garden, like the two
 * crescents of the King Abdullah gardens. A rib crosses it every 17.5 m. `arch.slits` is how far from its northern side
 * to its southern one a row of three-cornered windows runs, one between two ribs. It may stand on a roof as well, like
 * those of a mall, and a dark one is of glass, as a dark dome is.
 */
function shell(mesh, s, ground, seed, simple) {
  const foot = s.z0 < 1 ? ground : s.z0;
  const barrel = s.r.length === 4 && s.arch.h.every((h) => h === s.arch.h[0]);          // level and with straight sides: two pieces along it are enough
  const U = barrel ? 2 : simple ? 28 : 84, V = simple ? 6 : 18, t = Array.from({ length: U + 1 }, (_, i) => i / U), high = lineOf(s), { N, S, mid } = northSouth(s.r, t);
  const along = [0]; for (let i = 1; i <= U; i++) along.push(along[i - 1] + Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]));
  const pick = (l, u) => { const x = Math.max(0, Math.min(U, u * U)), i = Math.min(U - 1, Math.floor(x)), f = x - i; return [l[i][0] + (l[i + 1][0] - l[i][0]) * f, l[i][1] + (l[i + 1][1] - l[i][1]) * f]; };
  const at = (u, a) => { const n = pick(N, u), q = pick(S, u), v = (1 - Math.cos(a)) / 2; return [n[0] + (q[0] - n[0]) * v, foot + (high(u) - foot) * Math.sin(a), -(n[1] + (q[1] - n[1]) * v)]; };
  const normal = (u, a) => {
    const e = 0.4 / U, b = 0.02, x = at(Math.min(1, u + e), a), y = at(Math.max(0, u - e), a), p = at(u, Math.min(Math.PI, a + b)), q = at(u, Math.max(0, a - b)), f = x.map((c, k) => c - y[k]), g = p.map((c, k) => c - q[k]);
    let n = [g[1] * f[2] - g[2] * f[1], g[2] * f[0] - g[0] * f[2], g[0] * f[1] - g[1] * f[0]]; const l = Math.hypot(...n) || 1; n = n.map((c) => c / l); const m = at(u, Math.PI / 2), c = at(u, a); // away from the line under its middle
    return n[0] * (c[0] - m[0]) + n[1] * (c[1] - foot + 0.01) + n[2] * (c[2] - m[2]) < 0 ? n.map((k) => -k) : n;
  };
  const wide = Math.max(...t.map((_, i) => Math.hypot(N[i][0] - S[i][0], N[i][1] - S[i][1]))), girth = (wide + 2 * (s.z1 - foot)) * 0.8, pts = [], nor = [], where = [], tris = [];
  for (let i = 0; i <= U; i++) for (let j = 0; j <= V; j++) {
    const a = (j / V) * Math.PI; pts.push(at(t[i], a)); nor.push(normal(t[i], a)); where.push([along[i], 1 + (girth * j) / V]);
    if (i && j) { const m = i * (V + 1) + j, e = m - V - 1; tris.push(e - 1, e, m, e - 1, m, m - 1); }
  }
  // the way round of the first full piece says which side is out
  const [o, p, q] = tris.slice(((U >> 1) * V + (V >> 1)) * 6).map((k) => pts[k]), x = p.map((c, k) => c - o[k]), y = q.map((c, k) => c - o[k]); if (x[2] * y[0] - x[0] * y[2] < 0) for (let k = 0; k < tris.length; k += 3) [tris[k], tris[k + 1]] = [tris[k + 1], tris[k]];
  const roof = linear(s.roofHex || '#eceae2'), glassy = light(roof) < 0.13;
  const skin = glassy ? { kind: KIND.clad, mat: 2, tint: [0.62, 0.62, 0.6], tone: scaled(roof, 0.5), seed } : { kind: KIND.clad, mat: 1, tint: scaled(roof, 0.86), seed };
  mesh.face(pts, nor, where, skin, tris);
  for (const [u, v] of [[0, 0.02], [1, 0.98]]) {                           // both ends are shut
    const edge = Array.from({ length: V + 1 }, (_, k) => at(u, (k / V) * Math.PI)), a = at(u, 1.5), b = at(v, 1.5), l = Math.hypot(a[0] - b[0], a[2] - b[2]) || 1;
    mesh.face(edge, [(a[0] - b[0]) / l, 0, (a[2] - b[2]) / l], [[0, 1]], skin, Array.from({ length: V - 1 }, (_, k) => [0, k + 1, k + 2, 0, k + 2, k + 1]).flat());
  }
  if (simple || !(s.arch.slits > 0)) return;
  const bays = Math.max(1, Math.round(along[U] / 17.5)), from = Math.acos(1 - 2 * s.arch.slits), dark = { kind: KIND.steel, tint: [0.02, 0.026, 0.03], seed }, M = 6;
  for (let k = 0; k < bays; k++) {
    const u0 = (k + 0.04) / bays, u1 = (k + 0.96) / bays, um = (u0 + u1) / 2; if (high(um) < s.z0 + 7) continue;
    const deep = Math.min(0.42, 7 / Math.hypot(pick(N, um)[0] - pick(S, um)[0], pick(N, um)[1] - pick(S, um)[1])) * 2 / Math.sin(from), n = normal(um, from + deep / 3), up = (c, u, a) => { const b = normal(u, a); return c.map((v, i) => v + b[i] * 0.14); };
    for (let m = 0; m < M; m++) {
      const a = m / M, b = (m + 1) / M, d = (f) => from + deep * (1 - Math.abs(2 * f - 1)), u = (f) => u0 + (u1 - u0) * f;
      const c = [[u(a), from], [u(b), from], [u(b), d(b)], [u(a), d(a)]].map(([g, w]) => up(at(g, w), g, w));
      mesh.face(c, n, [[0, 1]], dark, [0, 1, 2, 0, 2, 3]); mesh.face(c, n, [[0, 1]], dark, [2, 1, 0, 3, 2, 0]);
    }
  }
}
/**
 * A long roof that rises from the ground and comes down to it again, like the two over the Western Station of the metro.
 * Its outline is that of its roof. Its height follows `arch.h`, parts of its whole height from the western end to the
 * eastern one, as a smooth line. Below it stand walls with the same panels, and on the side where `arch` names a
 * stretch, a wide opening with a wall of glass that stands back in it.
 */
function vault(mesh, s, foot, seed, simple) {
  if (s.arch.round) { shell(mesh, s, foot, seed, simple); return; }
  const BAND = 2.6, BACK = 2.4, high = lineOf(s);
  const under = (side, t) => { const o = s.arch[side]; if (!o || t <= o[0] || t >= o[1]) return null; const u = Math.abs((2 * (t - o[0])) / (o[1] - o[0]) - 1); return Math.max(0, high(t) - BAND) * (1 - u ** 2.4) ** 0.5; };
  // more steps where an opening begins: its edge stands upright there
  const ts = new Set(Array.from({ length: (simple ? 20 : 64) + 1 }, (_, i) => i / (simple ? 20 : 64)));
  for (const o of [s.arch.north, s.arch.south]) if (o) for (let i = 0, m = simple ? 10 : 28; i <= m; i++) ts.add(o[0] + ((o[1] - o[0]) * (1 - Math.cos((i / m) * Math.PI))) / 2);
  const t = [...ts].sort((a, b) => a - b).filter((v, i, all) => !i || v - all[i - 1] > 1e-5), last = t.length - 1;
  const { N, S, mid, d } = northSouth(s.r, t);
  const along = [0]; for (let i = 1; i <= last; i++) along.push(along[i - 1] + Math.hypot(mid[i][0] - mid[i - 1][0], mid[i][1] - mid[i - 1][1]));
  const y = t.map(high), at3 = (p, z) => [p[0], z, -p[1]], Q = [0, 1, 2, 0, 2, 3];
  const skin = { kind: KIND.clad, tint: scaled(linear(s.roofHex || '#cdb388'), 0.8), seed, panel: [d[0], d[1], 0, 1] }, side = { ...skin, tint: scaled(linear(s.wallHex || '#c9ac7d'), 0.8), panel: [d[0], d[1], 1, 1] };
  const tilt = (i) => { const a = Math.max(0, i - 1), b = Math.min(last, i + 1), m = (y[b] - y[a]) / (along[b] - along[a] || 1), u = [mid[b][0] - mid[a][0], mid[b][1] - mid[a][1]], l = Math.hypot(...u) || 1, k = Math.hypot(1, m); return [(-m * u[0]) / l / k, 1 / k, (m * u[1]) / l / k]; };
  for (let i = 1; i <= last; i++) { const a = tilt(i - 1), b = tilt(i); mesh.face([at3(S[i - 1], y[i - 1]), at3(S[i], y[i]), at3(N[i], y[i]), at3(N[i - 1], y[i - 1])], [a, b, b, a], [[along[i - 1], 1], [along[i], 1], [along[i], 1], [along[i - 1], 1]], skin, Q); }
  const glass = { kind: KIND.glass, mat: 4, tint: [0.05, 0.05, 0.05], seed, panel: [0, along[last], s.z0, s.z1], grid: [Math.max(1, Math.round(along[last] / 3)), 0, 4, 4] };
  for (const [name, P, o] of [['north', N, 1], ['south', S, -1]]) {
    // seen from outside the south side runs east, the north side west
    const out = P.map((_, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(last, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(-o * (b[1] - a[1])) / l, (o * (b[0] - a[0])) / l]; });
    const low = t.map((v) => under(name, v)), back = P.map((p, i) => [p[0] - out[i][0] * BACK, p[1] - out[i][1] * BACK]), face = (l, y0, y1, w, open, i, j) => {
      const [a, b] = o > 0 ? [j, i] : [i, j], n = (k) => [out[k][0], 0, -out[k][1]];
      mesh.face([at3(l[a], y0(a)), at3(l[b], y0(b)), at3(l[b], y1(b)), at3(l[a], y1(a))], [n(a), n(b), n(b), n(a)], [[along[a], open], [along[b], open], [along[b], 1], [along[a], 1]], w, Q);
    };
    for (let i = 1; i <= last; i++) {
      const j = i - 1, hole = low[i] !== null || low[j] !== null, sill = (k) => low[k] ?? 0;
      if (!hole) { face(P, () => foot, (k) => y[k], side, 0.7, j, i); continue; }
      face(P, sill, (k) => y[k], side, 1, j, i);
      face(back, () => foot, sill, glass, 0.8, j, i);
      const [a, b] = o > 0 ? [i, j] : [j, i];                          // the thickness of the roof over the glass, seen from below
      mesh.face([at3(back[a], sill(a)), at3(back[b], sill(b)), at3(P[b], sill(b)), at3(P[a], sill(a))], [0, -1, 0], [[along[a], 0.5], [along[b], 0.5]], { ...side, tint: scaled(side.tint, 0.9) }, Q);
    }
  }
  mesh.wall(N[0], S[0], foot, y[0], side); mesh.wall(S[last], N[last], foot, y[last], side);
}
const boxOf = (r) => { const b = [1e9, 1e9, -1e9, -1e9]; for (const [e, n] of r) { b[0] = Math.min(b[0], e); b[1] = Math.min(b[1], n); b[2] = Math.max(b[2], e); b[3] = Math.max(b[3], n); } return b; };

/**
 * json    a file of solids
 * at      [x, z] of its origin on the stage
 * lines   streets [{pts: [[x, z], ...], width}], to know where the fronts are
 * simple  true for far away boxes: no props, no edges, no thickness
 * lean    true for slow phones: nothing on the roofs, no window boxes, no thick copings
 * land    how high the ground is (land.js), calm the same without its short waves, for railways; null: level
 * there   numbers of houses that stand there already, seen from afar: they do not come down with the others
 * -> { attributes: {name: {data, size, normalized}}, index, trees: [{k, x, z, s, y}], lamps: [{x, y, z}], fronts: [{x, z, h}], floods: [{x, y, z, ring}] }
 */
/**
 * Where a house stands on a slope: {floor, foot}, the height of its floor and of its lowest corner, both on the stage.
 * The floor lies as high as three quarters of the ground round it, or lower: nobody digs a villa in, nobody builds it on stilts.
 * rings: outlines of what stands on the ground, [[x, z], ...] each.
 */
export function standing(rings, land) {
  if (!land) return { floor: 0, foot: 0 };
  const y = [];
  for (const r of rings) for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length], m = Math.max(1, Math.min(40, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4))); for (let k = 0; k < m; k++) y.push(high(land, a[0] + ((b[0] - a[0]) * k) / m, a[1] + ((b[1] - a[1]) * k) / m)); }
  y.sort((a, b) => a - b);
  return { floor: y[Math.floor((y.length - 1) * 0.75)], foot: y[0] };
}
/** Which parts of a house say where it stands: walls on the ground, or whatever there is. */
export const onGround = (parts) => { const a = parts.filter((s) => (s.k === 'house' || s.k === 'annex') && s.z0 < 1); return a.length ? a : parts; };

export function buildHouses(json, { at = [0, 0], lines = [], simple = false, lean = false, land = null, calm = null, there = [] } = {}) {
  const mesh = new Mesh(), trees = [], lamps = [], fronts = [], floods = [];
  const move = ([e, n]) => [e + at[0], n - at[1]];

  // --- read
  const solids = [];
  for (const s of json.solids) {
    const r = tidy(s.r.map(move), true); if (r.length < 3 || (s.k === 'vault' && !(s.arch?.h?.length > 2))) continue;
    const holes = (s.holes || []).map((h) => tidy(h.map(move), false)).filter((h) => h.length > 2);
    const area = signed(r), o = { id: s.id, home: s.id.split('-')[0], part: s.id.slice(s.id.indexOf('-') + 1), k: s.k, r, holes, rings: [r, ...holes], box: boxOf(r), area, z0: s.z[0], z1: s.z[1], par: s.par || 0, roofHex: s.roof, wallHex: s.wall, rise: s.rise || [0, 0], arch: s.arch, i: solids.length };
    o.net = area + holes.reduce((a, h) => a + signed(h), 0);
    o.roof = o.par ? o.z1 - o.par : o.z1 - 0.03;
    let round = 0; for (let i = 0; i < r.length; i++) round += Math.hypot(r[i][0] - r[(i + 1) % r.length][0], r[i][1] - r[(i + 1) % r.length][1]);
    o.thick = (2 * area) / round; o.round = round;
    solids.push(o);
  }
  const hard = solids.filter((s) => s.k === 'house' || s.k === 'annex' || s.k === 'roofroom' || s.k === 'wall'), near = grid(hard);
  const flatThings = grid(solids.filter((s) => s.k === 'patch' || s.k === 'canopy' || s.k === 'pyramid' || s.k === 'dome'));
  /** The dome of a water tank is of steel. A dark one is of glass, except on what is known to be a mosque; any other is painted, and a painted one stands on a mosque. */
  const prayer = new Set(solids.filter((s) => PRAYER.test(s.part)).map((s) => s.home));
  const steel = (s) => s.k === 'dome' && /^tank\b/.test(s.part);
  /** A ball of steel bars with three-cornered plates between them, for birds: the aviary of the King Abdullah gardens. */
  const cage = (s) => s.k === 'dome' && /^cage\b/.test(s.part);
  const painted = (s) => s.k === 'dome' && !steel(s) && !cage(s) && (prayer.has(s.home) || light(linear(s.roofHex || '#d8c8a8')) >= 0.13);
  const topAt = (s, e, n) => (s.par && toEdge(s, [e, n]) > PARAPET ? s.roof : s.z1);

  // --- streets
  const roads = grid(lines.flatMap((l) => l.pts.slice(1).map((q, i) => { const a = [l.pts[i][0], -l.pts[i][1]], b = [q[0], -q[1]], w = (l.width || 6) / 2, x = boxOf([a, b]); return { a, b, w, box: [x[0] - w, x[1] - w, x[2] + w, x[3] + w] }; })), 40);
  const onRoad = (p) => roads(p[0], p[1], p[0], p[1]).some((l) => toSegment(p, l.a, l.b) < l.w);
  /** How far to a street, straight ahead, before another house stands in the way. Infinity if there is none. */
  function street(p, n, self, reach = 26) {
    for (let d = 1; d <= reach; d += 1) {
      const q = [p[0] + n[0] * d, p[1] + n[1] * d];
      if (onRoad(q)) return d;
      if (near(q[0], q[1], q[0], q[1]).some((s) => s !== self && s.z1 > 4 && s.z0 < 1 && s.thick > 0.6 && insideOf(s, q[0], q[1]))) return Infinity;
    }
    return Infinity;
  }
  /** 0..1, how much sky a wall sees at height y */
  const rays = [-1.15, -0.55, 0, 0.55, 1.15].map((a) => [Math.cos(a), Math.sin(a)]);
  function open(p, n, y, up = 0) {
    let sum = 0, all = 0;
    const list = near(p[0] - 13, p[1] - 13, p[0] + 13, p[1] + 13).filter((s) => s.z1 + s.up - up > y + 0.2 && Math.max((s.box[0] - p[0]) * n[0], (s.box[2] - p[0]) * n[0]) + Math.max((s.box[1] - p[1]) * n[1], (s.box[3] - p[1]) * n[1]) > 0.1);
    if (!list.length) return 1;
    for (const [c, q] of rays) {
      const d = [n[0] * c - n[1] * q, n[0] * q + n[1] * c]; let rise = 0;
      for (const s of list) { let t = 1e9; for (const r of s.rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const k = meet(p, d, r[j], r[i]); if (k !== null && k > 0.12 && k < t) t = k; } if (t < 13) { const over = s.z1 + s.up - up - y; rise = Math.max(rise, (over / Math.hypot(t, over)) * (1 - t / 26)); } }
      sum += (1 - rise * 0.92) * c; all += c;
    }
    return sum / all;
  }

  // --- what the buildings are like
  const homes = new Map();
  for (const s of solids) {
    if (!homes.has(s.home)) homes.set(s.home, { parts: [], seed: seedOf(s.home), wait: there.includes(s.home) ? -1 : (seedOf(s.home) % 97) / 96, own: (json.looks || {})[s.home] || {} });      // of its number alone: a file that is renamed or cut differently changes no house
    homes.get(s.home).parts.push(s);
  }
  for (const h of homes.values()) {
    const d = h.dice = dice(h.seed), main = h.parts.filter((s) => s.k === 'house').sort((a, b) => b.net - a.net)[0] || h.parts[0];
    h.main = main; h.num = (h.seed % 997) / 997;
    // What somebody corrected by a photograph (docs/buildings.md) wins over every rule here, and changes nothing else about the house.
    const { own } = h, given = (hex, else_) => (hex ? linear(hex) : else_);
    h.mosque = h.parts.some((s) => painted(s) || PRAYER.test(s.part) || (s.k === 'umbrella' && s.net > 100));                                    // its walls have the colour that was measured, its windows are high arches, lit at night like the walls, and no machines stand on its roofs
    h.stairs = GLAZED.test(main.part); h.hall = h.stairs || CLAD.test(main.part);                                                                                         // a hall for events or goods, a water tank: walls of sheet metal, no floors
    const flats = /^flats\b/.test(main.part);                                                                                                                    // a high block of flats or a hotel, of stone and plaster: never a tower of glass
    h.tall = !h.mosque && !h.hall && main.k === 'house' && main.z1 - Math.max(0, main.z0) > 26;                                          // an office tower, not a villa with many floors
    h.big = own.kind ? own.kind === 'large' : h.mosque || h.tall || h.hall || h.parts.filter((s) => s.k === 'house').reduce((a, s) => a + s.net, 0) > 900;   // a school, an office: not a home
    const roof = Math.max(3, main.roof - Math.max(0, main.z0));
    if (h.big) { const n = own.floors || Math.max(1, Math.round(roof / (h.mosque ? 9 : flats ? 3.5 : 4.1))); h.g = h.f = roof / n; } else {
      let n = Math.max(1, 1 + Math.round((roof - 3.6) / 3.3)); if (n > 1 && roof / (3.6 + (n - 1) * 3.3) < 0.8) n--;
      if (own.floors) n = own.floors;
      const k = roof / (3.6 + (n - 1) * 3.3); h.g = 3.6 * k; h.f = 3.3 * k;
    }
    const seen = linear(main.wallHex || '#e8dcc0'), k = 0.56 / Math.max(0.2, light(seen)), hint = scaled(seen, Math.min(1.1, k));
    const bright = light(seen) > 0.75 ? 1.06 : 0.94, stone = STONES[Math.floor(d() * STONES.length)], plaster = PLASTERS[Math.floor(d() * PLASTERS.length)];
    const part = h.mosque ? 1 : 0.2;
    h.stone = given(own.stone, scaled(mixed(stone, hint, part), bright)); h.plaster = given(own.plaster, scaled(mixed(plaster, hint, part), bright));
    h.tone = given(own.doors, TONES[Math.floor(d() * TONES.length)]); h.metal = given(own.metal, METALS[Math.floor(d() * METALS.length)]); h.frame = given(own.frames, d() < 0.75 ? [0.02, 0.019, 0.018] : [0.07, 0.045, 0.028]);
    // how the front is dressed: 1 stone, 2 stone below and plaster above, 3 a frame round a darker field, 4 plaster with fields of stone
    h.dress = h.mosque ? 7 : h.big ? (flats ? [1, 2, 3, 4, 3][Math.floor(h.num * 5)] : 1) : [1, 2, 3, 4, 1, 3][Math.floor(d() * 6)]; if (own.front) h.dress = 1 + ['stone', 'base', 'frame', 'fields'].indexOf(own.front) || h.dress;
    const { floor, foot } = standing(onGround(h.parts).map((s) => s.r.map(([e, n]) => [e, -n])), land); h.lift = floor; h.foot = Math.min(FOOT, foot - floor + FOOT);
    for (const s of h.parts) { const m = s.r.reduce((a, p) => [a[0] + p[0] / s.r.length, a[1] + p[1] / s.r.length], [0, 0]); s.garden = s.k === 'wall' && s.z0 < 1 && s.z1 < 4.6; s.up = !land ? 0 : s.garden || s.k === 'tree' || (s.k === 'patch' && s.z1 < 1) ? high(land, m[0], -m[1]) : s.k === 'track' || s.k === 'station' ? high(calm || land, m[0], -m[1]) : floor; }
    const top = main.z1 - Math.max(0, main.z0); h.glass = h.stairs ? 2 : h.tall && !own.front && !flats && (h.num < 0.6 || top > 90) ? 1 + Math.floor(h.num * 5) % 3 : 0;                                                                // 1 smooth, 2 light bands, 3 fins; 0: windows in stone
    if (h.glass) { const k = Math.floor(h.num * 997) % (top > 90 ? 4 : 5); h.coat = [[0.5, 0.72, 0.98], [0.55, 0.85, 0.9], [0.8, 0.88, 0.95], [0.42, 0.6, 0.85], [0.9, 0.76, 0.6]][k]; h.skin = [[0.62, 0.62, 0.6], [0.5, 0.5, 0.49], [0.68, 0.64, 0.56]][k % 3]; }
    if (h.stairs) { h.coat = [0.6, 0.8, 0.92]; h.skin = scaled(linear(main.wallHex || '#a9b9bf'), 0.9); }
    h.boxes = d(); h.sides = h.mosque ? 7 : h.big ? 1 : d() < 0.3 ? 1 : 0; h.shape = d();
  }

  // --- the parts of a wall that can be seen ---------------------------------------------------
  function visible(s, p, q, bottom) {
    const x = q[0] - p[0], y = q[1] - p[1], l = Math.hypot(x, y), d = [x / l, y / l], n = [d[1], -d[0]], full = [[0, l, [[bottom, s.z1]]]];
    const others = near(Math.min(p[0], q[0]) - 0.2, Math.min(p[1], q[1]) - 0.2, Math.max(p[0], q[0]) + 0.2, Math.max(p[1], q[1]) + 0.2).filter((o) => o !== s && o.z1 + o.up - s.up > bottom && o.z0 + o.up - s.up < s.z1);
    if (!others.length) return full;
    const cuts = [0, l];
    for (const off of [0.06, -0.08]) { const a = [p[0] + n[0] * off, p[1] + n[1] * off]; for (const o of others) for (const r of o.rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const t = meet(a, d, r[j], r[i]); if (t !== null && t > 0.03 && t < l - 0.03) cuts.push(t); } }
    cuts.sort((a, b) => a - b);
    const out = [];
    for (let i = 1; i < cuts.length; i++) {
      const a = cuts[i - 1], b = cuts[i]; if (b - a < 0.02) continue;
      const m = (a + b) / 2, e = [p[0] + d[0] * m + n[0] * 0.06, p[1] + d[1] * m + n[1] * 0.06], g = [p[0] + d[0] * m - n[0] * 0.08, p[1] + d[1] * m - n[1] * 0.08];
      let free = [[bottom, s.z1]];
      for (const o of others) {
        const by = o.up - s.up, from = o.z0 < 1 ? -99 : o.z0 + by, top = o.z1 + by; let hide = insideOf(o, e[0], e[1]) ? [from, topAt(o, e[0], e[1]) + by] : null;
        // two walls in one plane that look the same way: the taller solid keeps it
        if (!hide && insideOf(o, g[0], g[1]) && toEdge(o, [p[0] + d[0] * m, p[1] + d[1] * m]) < 0.04 && (top > s.z1 + 0.01 || (Math.abs(top - s.z1) <= 0.01 && o.i < s.i))) hide = [from, top];
        if (hide) free = free.flatMap(([u, v]) => [[u, Math.min(v, hide[0])], [Math.max(u, hide[1]), v]].filter(([f, t]) => t - f > 0.02));
      }
      const last = out[out.length - 1];
      if (last && Math.abs(last[1] - a) < 0.021 && last[2].length === free.length && free.every((f, k) => Math.abs(f[0] - last[2][k][0]) < 0.03 && Math.abs(f[1] - last[2][k][1]) < 0.03)) last[1] = b; else out.push([a, b, free]);
    }
    return out;
  }
  /** A box that stands off a wall must not end up in the neighbour's living room. */
  const free = (e, n, y, self) => !near(e, n, e, n).some((s) => s !== self && s.z1 + s.up - self.up > y && s.z0 + s.up - self.up < y && insideOf(s, e, n));

  /** Tall, and about as wide as deep, a few steps across: nobody lives in there. Ali: "the tall, very narrow towers … are actually minarets". */
  const minaret = (s) => (s.k === 'house' || s.k === 'annex') && s.z0 < 1 && s.z1 >= 9 && s.net < 25 && s.z1 > 3.5 * Math.sqrt(s.net) && 2 * s.thick > 0.94 * Math.sqrt(s.net);
  /** A plain shaft without a window or a door, a ledge, a narrower top. Theirs are modern ones, so no more than that. */
  function tower(s, h) {
    const wide = Math.sqrt(s.net), top = Math.min(5.5, Math.max(3.2, s.z1 * 0.2)), low = s.z1 - top, cap = Math.min(1.1, wide * 0.32), slim = inset(s.r, wide * 0.17), mid = s.r.reduce((a, p) => [a[0] + p[0] / s.r.length, a[1] + p[1] / s.r.length], [0, 0]), seed = (seedOf(s.id) % 9973) / 9973;
    const stone = { kind: KIND.trim, mat: 1, tint: h.stone, seed }, edge = { kind: KIND.trim, tint: scaled(h.stone, 1.06), seed };
    const round = (r, y0, y1, w, open) => r.forEach((p, i) => mesh.wall(p, r[(i + 1) % r.length], y0, y1, w, 0, open)), over = (r, y, w, up = true) => mesh.flat(triangles(r, []), y, w, up);
    round(s.r, h.foot, low, stone, [0.7, 0.7, 1, 1]); round(slim, low, s.z1 - cap, stone, [0.8, 0.8, 1, 1]);
    if (simple) { over(s.r, low, edge); over(slim, s.z1 - cap, edge); return; }
    const ledge = inset(s.r, -0.24), lid = inset(slim, -0.1);
    round(ledge, low - 0.32, low + 0.06, edge); over(ledge, low + 0.06, edge); over(ledge, low - 0.32, edge, false);
    round(lid, s.z1 - cap - 0.2, s.z1 - cap, edge); over(lid, s.z1 - cap, edge); over(lid, s.z1 - cap - 0.2, edge, false);
    const R = wide * 0.27; mesh.round(mid, s.z1 - cap, Array.from({ length: 6 }, (_, j) => { const a = (j / 5) * Math.PI / 2; return [Math.max(0.01, R * Math.cos(a)), cap * Math.sin(a)]; }), 14, edge);
    mesh.box(mid, [1, 0], 0.03, 0.03, s.z1 - 0.05, s.z1 + 1.1, { kind: KIND.steel, tint: [0.35, 0.33, 0.28] }, 'frbl');
  }

  // --- walls, one solid after the other
  /** The land as the floor of what follows it. */
  const slope = land && ((x, z) => high(land, x, z));
  for (const s of hard) {
    mesh.up = s.garden && slope ? slope : s.up; mesh.wait = homes.get(s.home).wait; mesh.lit = shining(s);
    if (minaret(s)) { tower(s, homes.get(s.home)); continue; }
    const h = homes.get(s.home), { garden } = s, foot = !garden ? h.foot : land ? -0.9 : FOOT, seen = linear(s.wallHex || '#e8dcc0'), dark = light(seen) < 0.13;
    const glassy = s.k !== 'wall' && (/glass|window/.test(s.part) || (dark && s.thick < 1.2) || h.glass), gate = /gate(?!-arch|-glass)|door/.test(s.part) && s.thick < 0.8, court = !glassy && dark && s.k === 'house' && s.net > 60 && !h.tall;
    const accent = !h.mosque && !glassy && !court && s.k === 'house' && s !== h.main && light(seen) < 0.62 * light(linear(h.main.wallHex || '#e8dcc0'));
    const seed = (seedOf(s.id) % 9973) / 9973, d = dice(seedOf(s.id)), bottom = s.z0 < 0.6 ? foot : s.z0;
    let done = false;                                                    // one set of gates for each garden wall
    s.rings.forEach((ring, ri) => ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length], x = q[0] - p[0], y = q[1] - p[1], l = Math.hypot(x, y); if (l < 0.05) return;
      const dir = [x / l, y / l], n = [dir[1], -dir[0]], along = (u, off = 0) => [p[0] + dir[0] * u + n[0] * off, p[1] + dir[1] * u + n[1] * off];
      const parts = visible(s, p, q, bottom);
      for (const [u0, u1, spans] of parts) for (const [y0, y1] of spans) {
        const W = u1 - u0, mid = along((u0 + u1) / 2), way = W > 0.7 && s.z0 < 5 ? Math.min(...(W > 8 ? [0.15, 0.5, 0.85] : [0.5]).map((k) => street(along(u0 + W * k, 0.1), n, s))) : Infinity;
        const front = way < Infinity && !ri, showy = garden && !front && !simple && W > 2 && [-0.9, 0.9].some((a) => [0.2, 0.8].some((k) => street(along(u0 + W * k, 0.1), [n[0] * Math.cos(a) - n[1] * Math.sin(a), n[0] * Math.sin(a) + n[1] * Math.cos(a)], s, 13) < Infinity)), tight = !front && !free(mid[0] + n[0] * 3.2, mid[1] + n[1] * 3.2, y0 + 2, s), base = { seed, roof: s.roof, tint: h.stone, tone: h.tone };
        const o = simple ? [1, 1, 1, 1] : [[u0 + Math.min(0.4, W / 2), Math.max(y0, 0) + 0.6], [u1 - Math.min(0.4, W / 2), Math.max(y0, 0) + 0.6], [u1 - Math.min(0.4, W / 2), y1 - 0.1], [u0 + Math.min(0.4, W / 2), y1 - 0.1]].map(([u, v]) => open(along(u, 0.02), n, v, s.up));
        const put = (w) => mesh.wall(along(u0), along(u1), y0, y1, { ...base, ...w, panel: [u0, u1, y0, y1] }, u0, o);
        const reaches = y1 > s.z1 - 0.02;

        if (CLOCK.test(s.part)) { put({ kind: W > 6 && y1 - y0 > 6 ? KIND.clock : KIND.trim, mat: 3, tint: GOLD, tone: GOLD }); continue; }
        if (gate) { put({ kind: KIND.metal, tint: h.metal, mat: Math.floor(h.shape * 3) }); continue; }
        if (glassy && h.glass) { put({ kind: KIND.glass, mat: h.stairs ? 5 : h.glass, tint: h.skin, tone: h.coat, grid: [Math.max(1, Math.round(W / 1.5)), 0, h.g, h.f] }); continue; }
        if (glassy) { put({ kind: KIND.glass, tint: h.frame, grid: [Math.max(1, Math.round(W / 1.25)), 0, h.g, h.f] }); continue; }
        if (court) { put({ kind: KIND.screen, tint: h.plaster, tone: [0.06, 0.05, 0.04], grid: [Math.max(1, Math.round(W / 4.6)), 0, h.g, h.f] }); continue; }

        if (/^box/.test(s.part)) { put({ kind: KIND.steel, mat: 1, tint: paint(s.wallHex) }); continue; }          // a freight container: ribbed steel in its own colour
        if (CLAD.test(s.part)) {
          const own = scaled(seen, 0.5 / Math.max(0.2, light(seen))), skin = mixed(own, [0.5, 0.495, 0.48], 0.65);                       // painted sheets: the colour of a wall in the shade, as a picture from above shows it, is too strong
          put({ kind: KIND.trim, tint: skin }); if (simple || s.z0 > 0.6) continue;
          const strip = (a, b, top, off, w) => mesh.wall(along(a, off), along(b, off), y0, top, { ...base, ...w }, a);
          if (y1 - y0 > 4) strip(u0, u1, y0 + 1, 0.03, { kind: KIND.trim, tint: scaled(skin, 0.55) });              // what stands on the ground gets dirty
          if (/^hall/.test(s.part) && y1 - y0 > 6 && W > 14) {                                                            // gates for lorries, and beside the first a door for people
            const m = Math.max(1, Math.floor(W / 40)), top = Math.min(4.8, (y1 - y0) * 0.6), leaf = { kind: KIND.metal, tint: scaled(h.metal, 1.3), mat: 0 };
            for (let k = 0; k < m; k++) { const c = u0 + (W * (k + 0.5)) / m; strip(c - 2.4, c + 2.4, y0 + top, 0.06, leaf); if (!k) strip(c + 3.4, c + 4.4, y0 + 2.2, 0.06, leaf); }
          }
          continue;
        }

        if (garden) {
          const w = { kind: KIND.garden, mat: front || showy ? 1 : 0, tint: front || showy ? h.stone : h.plaster, tone: h.metal, a: [0, 0, 0, 0], b: [0, 0, 0, 0] };
          if (front && !done && !simple && !h.big && W > 2.4 && y1 > 2.2) {
            done = true;
            const top = Math.min(2.65, y1 - 0.24), car = W > 6.5 ? 1.75 + d() * 0.35 : 0, turn = d() < 0.5, edge = 0.7;
            const small = W > 9 || !car ? 0.55 : 0;
            const cc = turn ? u0 + W * (0.22 + 0.1 * d()) + 0.4 : u1 - W * (0.22 + 0.1 * d()) - 0.4;
            if (car) w.a = [Math.max(u0 + car + edge, Math.min(u1 - car - edge, cc)), car, top, DOOR.gate];
            if (small) { const c = car ? (turn ? Math.min(u1 - 1.4, w.a[0] + car + 1.9 + d() * 1.5) : Math.max(u0 + 1.4, w.a[0] - car - 1.9 - d() * 1.5)) : u0 + W * (0.35 + 0.3 * d()); w.b = [c, small, Math.min(2.35, top), DOOR.small]; }
          } else if (front && h.big && W > 14 && !simple && d() < 0.6) w.b = [u0 + W * (0.3 + 0.4 * d()), 0.6, 2.3, DOOR.small];
          put(w);
          if (simple) continue;
          const trim = { kind: KIND.trim, tint: scaled(w.tint, 1.06), seed };
          if (reaches && W > 0.6) mesh.box(along((u0 + u1) / 2, (LIP - s.thick / 2) / 2), dir, W / 2 + (u0 < 0.1 && u1 > l - 0.1 ? LIP : 0), (LIP + s.thick / 2) / 2, y1 - 0.13, y1 + 0.002, trim, 'frltu');
          if (W < 0.7 && l < 0.7 && !ri && y1 > 2 && (front || street(mid, n, s, 13) < Infinity || [-1.1, 1.1].some((a) => street(mid, [n[0] * Math.cos(a) - n[1] * Math.sin(a), n[0] * Math.sin(a) + n[1] * Math.cos(a)], s, 9) < Infinity))) {
            const m = { ...trim, tint: scaled(h.stone, 1.06) };              // the free end of a wall is one thick post
            mesh.box(along(l / 2, -0.17), dir, l / 2 + 0.11, 0.24, foot, y1 + 0.095, { ...m, mat: 1, tint: h.stone }, 'frl'); mesh.box(along(l / 2, -0.17), dir, l / 2 + 0.18, 0.31, y1 + 0.095, y1 + 0.2, m, 'frltu');
          }
          if (!front && !showy) continue;
          // pilasters, at the gates too
          const doors = [w.a, w.b].filter((k) => k[3]), posts = [];
          if (W > 3) { const m = Math.max(1, Math.round(W / 4.6)); for (let k = 0; k <= m; k++) posts.push(Math.max(u0 + 0.21, Math.min(u1 - 0.21, u0 + (W * k) / m))); }
          const clear = posts.filter((u) => doors.every((k) => Math.abs(u - k[0]) > k[1] + 0.85)); for (const k of doors) clear.push(k[0] - k[1] - 0.24, k[0] + k[1] + 0.24);
          for (const u of clear) { if (u < u0 + 0.1 || u > u1 - 0.1) continue; mesh.box(along(u, 0.0), dir, 0.21, 0.09, foot, y1 + 0.09, { kind: KIND.trim, mat: 1, tint: w.tint, seed }, 'frl'); mesh.box(along(u, 0), dir, 0.27, 0.15, y1 + 0.09, y1 + 0.19, trim, 'frltu'); }
          if (w.b[3]) {   // the small door has its own little house
            const [c, hw, top] = w.b; mesh.box(along(c, 0.02), dir, hw + 0.52, 0.2, Math.max(y1 + 0.19, top + 0.35), Math.max(y1 + 0.33, top + 0.5), trim, 'frbltu');
            if (Math.max(y1 + 0.19, top + 0.35) > y1) mesh.box(along(c, -0.02), dir, hw + 0.03, 0.1, y1 - 0.01, Math.max(y1 + 0.19, top + 0.35), { kind: KIND.trim, tint: w.tint, seed }, 'fb');
          }
          for (const k of doors) for (const c of k[3] === DOOR.gate ? [k[0] - k[1] - 0.24, k[0] + k[1] + 0.24] : [k[0]]) {
            const y = k[3] === DOOR.gate ? 2.15 : k[2] + 0.2, g = along(c, k[3] === DOOR.gate ? 0.16 : 0.07); if (c < u0 + 0.1 || c > u1 - 0.1) continue;
            mesh.box(g, dir, 0.07, 0.07, y - 0.12, y + 0.1, { kind: KIND.lamp, tint: h.frame, seed }, 'frltu'); lamps.push({ x: g[0], y: y + (slope ? slope(g[0], -g[1]) : 0), z: -g[1] });
          }
          continue;
        }

        // --- the wall of a house: bays, a column of windows in each
        const plain = s.k === 'wall' || y1 - y0 < 1.6 || W < 1.5, room = s.k === 'roofroom', wide = h.mosque ? 5 : h.big ? 4.2 : 3.6;
        const w = { kind: KIND.facade, tint: front ? h.stone : h.sides ? h.stone : h.plaster, tone: accent ? h.tone : h.tone, mat: accent ? 6 : front ? h.dress : h.sides, a: [0, 0, 0, 0], b: [0, 0, 0, 0] };
        if (accent) w.tint = scaled(mixed(h.stone, h.tone, 0.45), 1);
        if (w.mat === 2 || w.mat === 4) w.tone = h.plaster;               // the second skin; the entrance takes its dark tone from the metal
        let bays = plain ? 0 : Math.max(1, Math.round(W / wide)), cols = 0; const kinds = [];
        if (bays > 60) bays = 60;
        const bw = bays ? W / bays : W, pick = () => {
          const k = d();
          if (h.big) return s.k === 'annex' ? 4 : front || h.mosque || k < 0.8 ? 1 : 0;
          if (room) return k < 0.3 ? 5 : 0;
          if (front) return h.shape < 0.4 ? (k < 0.42 ? 2 : k < 0.62 ? 3 : k < 0.86 ? 1 : 6) : h.shape < 0.7 ? (k < 0.5 ? 1 : k < 0.72 ? 7 : k < 0.88 ? 3 : 6) : k < 0.35 ? 7 : k < 0.6 ? 2 : k < 0.85 ? 1 : 3;
          return tight ? (k < 0.3 ? 5 : k < 0.5 ? 4 : k < 0.6 ? 3 : 0) : k < 0.28 ? 4 : k < 0.45 ? 1 : k < 0.6 ? 2 : k < 0.75 ? 5 : 0;
        };
        for (let k = 0; k < Math.min(8, bays); k++) {
          let t = pick(); if (WINDOW[t] && t < 6 && WINDOW[t][0] * 2 > bw - 0.5) t = bw > 1.9 ? 3 : 5; if (t === 7 && bw < 2.7) t = 3; if (t === 6 && (y1 - y0 < 6 || h.big)) t = 3;
          kinds.push(t); cols += t * 8 ** k;
        }
        const kindAt = (k) => kinds[k % 8], centre = (k) => u0 + bw * (k + 0.5);
        if (y0 < 0.5 && !plain && !simple) {
          if (front && !h.big && !h.entered && s.k === 'house' && W > 3) {
            // the way in, where the front has room for it, and a garage on the far side of it
            h.entered = true; const k = bays < 3 ? Math.floor(d() * bays) : 1 + Math.floor(d() * (bays - 2)), hw = Math.min(0.95, bw / 2 - 0.5);
            w.a = [centre(k), hw, 2.75, DOOR.house]; fronts.push({ x: along(centre(k))[0], z: -along(centre(k))[1], h: (Math.atan2(n[0], n[1]) * 180) / Math.PI });
            const g = along(centre(k), 0.55); mesh.box(g, dir, hw + 0.55, 0.55, 2.98, 3.14, { kind: KIND.trim, tint: scaled(h.tone, 1.3), seed }, 'frltu');
            if (bays >= 3) { const far = k * 2 >= bays - 1 ? 0 : bays - 1; w.b = [centre(far), Math.min(1.6, bw / 2 - 0.3), 2.6, DOOR.garage]; }
          } else if (front && h.big && W > 16 && s.k === 'house') { const k = Math.floor(bays / 2); w.a = [centre(k), ...(h.mosque ? [1.6, 4.8] : [1.3, 2.9]), DOOR.house]; } else if (!front && s.k === 'house' && !h.back && W > 6) { h.back = true; w.a = [u0 + bw * Math.round(bays * 0.6) + (bays < 2 ? bw * 0.5 : 0), 0.48, 2.2, DOOR.service]; if (w.a[0] > u1 - 0.8) w.a[0] = u1 - 0.8; } else if (s.k === 'annex' && !h.annex && W > 2.2) { h.annex = true; if (W > 4.2 && !h.big) w.a = [(u0 + u1) / 2, Math.min(2.2, W / 2 - 0.5), 2.55, DOOR.garage]; else w.a = [(u0 + u1) / 2, 0.48, 2.2, DOOR.service]; }
        }
        if (room && !s.doored && W > 1.8 && !simple && (i === ring.length - 1 || d() < 0.4)) { s.doored = true; const floor = y0; w.a = [(u0 + u1) / 2, 0.46, floor + 2.12, DOOR.service]; }
        put({ ...w, grid: [bays, cols, h.g, h.f] });
        if (simple) continue;
        // boxes round the windows, balconies: real edges that throw real shadows
        if (front && !lean && !h.big && !plain && s.k === 'house') for (let k = 0; k < bays; k++) for (let fl = 0; fl < 5; fl++) {
          const t = kindAt(k), low = fl ? h.g + (fl - 1) * h.f : GROUND, lift = h.f / 3.3, c = centre(k); if ((t !== 1 && t !== 7) || (t === 1 && h.boxes < 0.45) || (t === 7 && !fl)) continue;
          const hw = t === 1 ? (w.mat === 1 && bw > 3.8 ? Math.min(1.55, bw / 2 - 0.5) : 1.2) : 1.05, my = low + (t === 1 ? 1.575 : 1.33) * lift, hh = (t === 1 ? 1.075 : 1.27) * lift;
          if (my - hh < y0 + 0.02 || my + hh > Math.min(y1, s.roof) - 0.22 || c - hw < u0 + 0.35 || c + hw > u1 - 0.35 || [w.a, w.b].some((q) => q[3] && my - hh < q[2] + 0.45 && Math.abs(c - q[0]) < hw + q[1] + 0.3)) continue;
          if (![-1.3, 0, 1.3].every((o) => free(along(c + o, 1.1)[0], along(c + o, 1.1)[1], my, s))) continue;
          const box = (cu, cv, hu, hv, a, b, w2, f) => mesh.box(along(cu, cv), dir, hu, hv, a, b, w2, f);
          if (t === 1) {
            const m = { kind: KIND.trim, tint: h.boxes < 0.7 ? scaled(h.metal, 1.25) : [0.66, 0.63, 0.56], seed }, e = 0.1, o = 0.12;
            box(c, o, hw + e, o, my + hh, my + hh + e, m, 'frltu'); box(c, o, hw + e, o, my - hh - e, my - hh, m, 'frltu');
            for (const v of [-1, 1]) box(c + v * (hw + e / 2), o, e / 2, o, my - hh, my + hh, m, 'frl');
          } else {
            const stony = h.boxes < 0.6, floor = { kind: KIND.trim, tint: scaled(h.plaster, 1.04), seed }, m = stony ? { kind: KIND.trim, mat: 0, tint: h.stone, seed } : { kind: KIND.metal, tint: h.metal, seed }, hu = Math.min(1.5, bw / 2 - 0.1), th = stony ? 0.07 : 0.02;
            box(c, 0.5, hu, 0.5, low - 0.2, low, floor, 'frltu'); box(c, 1 - th, hu, th, low, low + 0.98, m, 'fbrlt'); for (const v of [-1, 1]) box(c + v * (hu - th), 0.5 - th, th, 0.5 - th, low, low + 0.98, m, 'rlt');
          }
        }
        // the coping stone
        if (reaches && s.k !== 'annex' && W > (lean ? 2 : 0.3)) {
          const deep = Math.min(PARAPET + 0.03, s.thick / 2), t = { kind: KIND.trim, mat: h.mosque ? 3 : 0, tint: scaled(s.k === 'house' && (w.mat === 1) ? h.stone : h.plaster, 1.05), seed }, lipA = u0 < 0.05 ? LIP : 0, lipB = u1 > l - 0.05 ? LIP : 0;
          mesh.box(along((u0 + u1) / 2 + (lipB - lipA) / 2, (LIP - deep) / 2), dir, W / 2 + (lipA + lipB) / 2, (LIP + deep) / 2, y1 - 0.15, y1 + 0.004 - s.i % 3 * 0.002, t, 'frlbtu');
        }
        // air conditioners between the windows, not on the front
        if (!front && !lean && !plain && !room && !h.big && s.k === 'house') for (let k = 0; k <= bays; k++) for (let fl = 0; fl < 4; fl++) {
          const fy = fl ? h.g + (fl - 1) * h.f : GROUND, u = Math.max(u0 + 0.75, Math.min(u1 - 0.75, u0 + bw * k)); if (d() > 0.3 || fy < y0 - 0.2 || fy + 2.6 > Math.min(y1, s.roof) || u - u0 < 0.7 || u1 - u < 0.7) continue;
          const y = fy + (fl ? 0.35 : 1.9), g = along(u, 0.24); if ([w.a, w.b].some((q) => q[3] && Math.abs(q[0] - u) < q[1] + 0.7) || !free(g[0] + n[0] * 0.25, g[1] + n[1] * 0.25, y, s)) continue;
          mesh.box(g, dir, 0.43, 0.16, y, y + 0.62, { kind: KIND.ac, tint: [0.62, 0.61, 0.57], seed: d() }, 'frltu');
        }
        for (const q of [w.a]) if (q[3] === DOOR.house) for (const c of [q[0] - q[1] - 0.32, q[0] + q[1] + 0.32]) { const g = along(c, 0.06); mesh.box(g, dir, 0.06, 0.06, 2.0, 2.32, { kind: KIND.lamp, tint: h.frame, seed }, 'frltu'); lamps.push({ x: g[0], y: 2.16 + s.up, z: -g[1] }); }
      }
    }));

    // --- its top
    const flatTop = garden ? s.z1 - 0.02 : s.par ? s.roof : s.k === 'wall' ? s.z1 - 0.02 : s.z1 - 0.03;
    const e = s.r.reduce((m, p, i) => { const q = s.r[(i + 1) % s.r.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]); return L > m[0] ? [L, (q[0] - p[0]) / L, (q[1] - p[1]) / L] : m; }, [0, 1, 0]);
    if (garden && !simple) continue;                                    // the coping covers it
    const seenRoof = roofSeen(s.roofHex || '#e0d8c4'), roofTint = court || light(seenRoof) < 0.1 ? [0.16, 0.14, 0.11] : scaled(roofWorn(s.roofHex), 0.9 + 0.2 * h.num);
    const inner = s.par && !simple && s.thick > 1.2 ? s.rings.map((r) => inset(r, PARAPET)) : s.rings;
    if (/^box/.test(s.part)) { mesh.flat(triangles(s.rings[0], []), flatTop, { kind: KIND.steel, mat: 1, tint: paint(s.roofHex), seed, panel: [e[1], -e[2], 0, 0] }); continue; }
    if (/^hall/.test(s.part)) { shedRoof(mesh, s, inner, e, flatTop - (s.i % 5) * 0.003, roofTint, h.num, simple); if (simple || !s.par || s.thick <= 1.2) continue; }
    else mesh.flat(triangles(inner[0], inner.slice(1)), flatTop - (s.i % 5) * 0.003, { kind: glassy || s.k === 'wall' ? KIND.trim : KIND.roof, mat: h.big ? 2 : h.shape < 0.45 ? 1 : 0, tint: h.stairs ? scaled(seenRoof, 0.7) : glassy ? h.frame : s.k === 'wall' ? h.plaster : roofTint, seed: h.num, panel: [e[1], -e[2], 0, 0] });
    // what hangs over a street or an arch is seen from below too
    if (!simple && s.z0 > 2.5 && !s.r.every((p) => near(p[0], p[1], p[0], p[1]).some((o) => o !== s && o.z0 < s.z0 && o.z1 > s.z0 - 0.05 && insideOf(o, p[0], p[1])))) mesh.flat(triangles(s.rings[0], s.rings.slice(1)), s.z0 + (s.i % 5) * 0.003, { kind: KIND.trim, mat: h.big ? 2 : 0, tint: scaled(h.glass ? h.skin : h.stone, 0.8), seed }, false);
    if (s.par && !simple && s.thick > 1.2) for (const r of inner) r.forEach((p, i) => mesh.wall(r[(i + 1) % r.length], p, s.roof - 0.01, s.z1 - 0.01, { kind: KIND.facade, mat: 5, tint: h.plaster, tone: h.tone, seed, roof: s.roof - 1 }, 0, [0.75, 0.75, 1, 1]));
    if (simple || lean || court || glassy || /^(tank|bare|hall)/.test(s.part)) continue;

    // --- things on the roof
    if ((s.k === 'house' || s.k === 'roofroom') && s.net > 24 && s.thick > 2.2 && !h.mosque) {
      const spots = [], [ , de, dn] = e, away = (p, r) => toEdge(s, p) > r && insideOf(s, p[0], p[1]) && ![[0, 0], [r, 0], [-r, 0], [0, r], [0, -r]].some(([a, b]) => near(p[0] + a, p[1] + b, p[0] + a, p[1] + b).some((o) => o !== s && o.z1 + o.up - s.up > s.roof + 0.3 && o.z0 + o.up - s.up < s.roof + 2 && insideOf(o, p[0] + a, p[1] + b)) || flatThings(p[0] + a, p[1] + b, p[0] + a, p[1] + b).some((o) => o.z1 + o.up - s.up > s.roof - 0.5 && insideOf(o, p[0] + a, p[1] + b)));
      const spot = (r) => { for (let k = 0; k < 24; k++) { const p = [s.box[0] + d() * (s.box[2] - s.box[0]), s.box[1] + d() * (s.box[3] - s.box[1])]; if (away(p, r + 0.3) && spots.every((o) => Math.hypot(o[0] - p[0], o[1] - p[1]) > o[2] + r + 0.3)) { spots.push([p[0], p[1], r]); return p; } } return null; };
      const y = s.roof;
      if (h.big) {
        for (let k = 0; k < Math.min(14, s.net / 70); k++) { const p = spot(1.6); if (p) { mesh.box(p, [de, dn], 1.25, 0.8, y + 0.2, y + 1.55, { kind: KIND.pack, tint: [0.6, 0.6, 0.57], seed: d() }, 'frblt'); mesh.box(p, [de, dn], 1.1, 0.7, y, y + 0.2, { kind: KIND.steel, tint: [0.25, 0.25, 0.25] }, 'frbl'); } }
      } else {
        const tanks = s.k === 'roofroom' ? (s.net > 9 && !h.tanks ? 1 : 0) : h.tanks ? 0 : 1 + (d() < 0.45 ? 1 : 0), blue = d();
        for (let k = 0; k < tanks; k++) {
          const p = spot(1); if (!p) continue; h.tanks = 1;
          const tint = blue < 0.6 ? [0.66, 0.65, 0.6] : blue < 0.8 ? [0.05, 0.13, 0.27] : [0.5, 0.42, 0.3], R = 0.62 + 0.15 * d(), H = 1.25 + 0.4 * d();
          mesh.box(p, [de, dn], R, R, y, y + 0.3, { kind: KIND.trim, tint: [0.33, 0.31, 0.28] }, 'frblt');
          if (blue < 0.88) mesh.round(p, y + 0.3, [[R, 0], [R, H], [R * 0.9, H + 0.12], [R * 0.3, H + 0.3], [R * 0.28, H + 0.38], [0.01, H + 0.38]], 14, { kind: KIND.tank, tint, seed: d(), panel: [0, 1, y + 0.3, y + 0.3 + H] });
          else mesh.box(p, [de, dn], R * 1.25, R * 0.85, y + 0.3, y + 0.3 + H, { kind: KIND.tank, tint, seed: d(), panel: [0, 1, y + 0.3, y + 0.3 + H] }, 'frblt');
        }
        if (s.k === 'house') {
          for (let k = 0, m = Math.floor(1 + d() * 4 * Math.min(1, s.net / 120)); k < m; k++) { const p = spot(0.6); if (p) { mesh.box(p, [de, dn], 0.45, 0.17, y + 0.12, y + 0.82, { kind: KIND.ac, tint: [0.6, 0.59, 0.55], seed: d() }, 'frblt'); mesh.box(p, [de, dn], 0.4, 0.14, y, y + 0.12, { kind: KIND.steel, tint: [0.25, 0.25, 0.25] }, 'frbl'); } }
          if (d() < 0.75) { const p = spot(0.7); if (p) { mesh.disc(p, y + 1.15, 0.55, 2.75 + d() * 0.4, { kind: KIND.dish, tint: [0.55, 0.55, 0.53] }); mesh.box(p, [de, dn], 0.03, 0.03, y, y + 1.05, { kind: KIND.steel, tint: [0.35, 0.35, 0.35] }, 'frbl'); } }
        }
      }
    }
  }

  // --- everything that is no wall ----------------------------------------------------------------
  const below = (e, n, y, up) => Math.max(0, ...near(e, n, e, n).filter((s) => s.roof + s.up - up < y - 0.4 && insideOf(s, e, n)).map((s) => s.roof + s.up - up));
  /** Under and round the roof of a petrol station: a coloured stripe along its edge, kerbed islands with a pillar and two pumps each, and lamps that light the place at night. */
  function fuelStation(s, h, e, mid, y0, tint, seed) {
    const stripe = STRIPES[Math.floor(seed * 997) % STRIPES.length], y1 = s.z1, rim = [y0, y0 + (y1 - y0) * 0.34, y0 + (y1 - y0) * 0.72, y1];
    s.r.forEach((p, i) => { const q = s.r[(i + 1) % s.r.length]; for (let k = 0; k < 3; k++) mesh.wall(p, q, rim[k], rim[k + 1], { kind: KIND.trim, mat: 3, tint: k === 1 ? stripe : tint, seed }); });
    const u = [e[1], e[2]], v = [-e[2], e[1]], span = (d) => { const a = s.r.map((p) => (p[0] - mid[0]) * d[0] + (p[1] - mid[1]) * d[1]); return [Math.min(...a), Math.max(...a)]; }, [a0, a1] = span(u), [b0, b1] = span(v), L = a1 - a0, W = b1 - b0;
    const slim = W < 9, d = slim ? u : v, cols = Math.max(1, Math.round(L / (slim ? 10 : 8.5))), rows = slim ? 1 : Math.max(1, Math.round(W / 13)), half = Math.max(1.1, Math.min(3.4, ((slim ? L / cols : W / rows) - 4.5) / 2));
    const kerb = { kind: KIND.trim, mat: 0, tint: [0.56, 0.54, 0.5], seed }, post = { kind: KIND.trim, mat: 3, tint: [0.66, 0.66, 0.64], seed }, body = { kind: KIND.steel, tint: [0.62, 0.62, 0.6], seed }, head = { kind: KIND.steel, tint: stripe, seed }, dark = { kind: KIND.steel, tint: [0.02, 0.022, 0.026], seed };
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const a = a0 + ((i + 0.5) * L) / cols, b = b0 + ((j + 0.5) * W) / rows, c = [mid[0] + u[0] * a + v[0] * b, mid[1] + u[1] * a + v[1] * b], g = land ? high(land, c[0], -c[1]) - s.up : 0;
      if (!insideOf(s, c[0], c[1])) continue;
      mesh.box(c, d, half, 0.62, h.foot, g + 0.3, kerb); mesh.box(c, d, 0.24, 0.24, h.foot, y0, post, 'frbl');
      for (const k of half > 1.7 ? [-1, 1] : [1]) {
        const p = [c[0] + d[0] * k * (half - 0.75), c[1] + d[1] * k * (half - 0.75)];
        mesh.box(p, d, 0.46, 0.27, g + 0.3, g + 1.5, body, 'frbl'); mesh.box(p, d, 0.5, 0.3, g + 1.5, g + 2.05, head, simple ? 'frblt' : 'frbltu');
        if (!simple) { mesh.box(p, d, 0.3, 0.285, g + 0.95, g + 1.42, dark, 'fb'); mesh.box(p, d, 0.475, 0.12, g + 0.75, g + 1.35, dark, 'rl'); }
      }
      if (simple) continue;
      const n = [d[1], -d[0]];
      for (const k of [-1, 1]) { const p = [c[0] + n[0] * k * 2.2, c[1] + n[1] * k * 2.2]; if (insideOf(s, p[0], p[1])) mesh.box(p, d, Math.min(1.6, half), 0.16, y0 - 0.05, y0, { kind: KIND.lamp, mat: 1, tint: [0.7, 0.7, 0.68], seed }, 'frblu'); }
      lamps.push({ x: c[0], y: s.up + y0, z: -c[1], high: y0 - g, wide: true });
    }
  }
  const lawn = land && new Mesh();                                        // what lies on the ground is cut where the land bends
  for (const s of solids) {
    mesh.up = s.up; mesh.wait = homes.get(s.home).wait; mesh.lit = shining(s);
    const h = homes.get(s.home), seen = linear(s.roofHex || '#d8c8a8'), mid = s.r.reduce((a, p) => [a[0] + p[0] / s.r.length, a[1] + p[1] / s.r.length], [0, 0]), seed = (seedOf(s.id) % 9973) / 9973;
    const e = s.r.reduce((m, p, i) => { const q = s.r[(i + 1) % s.r.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]); return L > m[0] ? [L, (q[0] - p[0]) / L, (q[1] - p[1]) / L] : m; }, [0, 1, 0]);
    if (s.k === 'tree') {
      const m = Math.max(1, Math.round(e[0] / 5)), long = s.area / Math.max(1, e[0]) < 3.4 && e[0] > 7 && s.r.length < 9;
      if (!long) trees.push({ k: 'tree', x: mid[0], z: -mid[1], s: Math.max(0.6, Math.sqrt(s.area / Math.PI) / 2.2), high: s.z1 }); else for (let i = 0; i < m; i++) { const u = (i + 0.5) / m - 0.5; trees.push({ k: 'tree', x: mid[0] + e[1] * e[0] * u, z: -(mid[1] + e[2] * e[0] * u), s: 0.7, high: s.z1 }); }
    } else if (s.k === 'patch' && s.z1 < 1) { if (LIT.test(s.part)) floods.push({ x: mid[0], y: s.up, z: -mid[1], ring: s.r.map(([x, y]) => [x - mid[0], mid[1] - y]) }); if (s.net <= 500) (lawn || mesh).flat(triangles(s.r, s.holes), GROUND + 0.02 + s.z1 * 0.3, { kind: KIND.field, tint: scaled(seen, 0.62), seed, panel: [e[1], -e[2], 0, 0] }); }      // a wider one is a square, and the ground lays its pavement
    else if (s.k === 'patch' && s.z1 - s.z0 < 1) mesh.flat(triangles(s.r, s.holes), s.z1 + 0.02, { kind: KIND.field, mat: seen[0] > seen[2] * 1.6 ? 1 : 0, tint: scaled(seen, 0.62), seed, panel: [e[1], -e[2], 0, 0] });
    else if (s.k === 'canopy' || s.k === 'patch') {
      const heavy = s.z1 - s.z0 > 0.4 && s.z0 > 1 && s.net > 50, thick = heavy ? s.z1 - s.z0 : 0.16, y0 = s.z1 - thick, tint = scaled(seen, light(seen) < 0.12 ? 1.1 : 0.7), w = { kind: heavy ? KIND.trim : KIND.cloth, mat: 1, tint, seed, panel: [e[1], -e[2], 0, 0] }, tris = triangles(s.r, s.holes);
      mesh.flat(tris, s.z1, w); mesh.flat(tris, y0, w, false);
      if (heavy && FUEL.test(s.part)) { fuelStation(s, h, e, mid, y0, tint, seed); continue; }
      s.r.forEach((p, i) => mesh.wall(p, s.r[(i + 1) % s.r.length], y0, s.z1, { kind: heavy ? KIND.trim : KIND.steel, tint: heavy ? tint : [0.3, 0.27, 0.22], seed }));
      const r = inset(s.r, heavy ? 0.6 : 0.25), half = heavy ? 0.28 : 0.055;
      r.forEach((p, i) => { const q = r[(i + 1) % r.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]), m = Math.max(1, Math.round(L / 5.5)); for (let k = 0; k < m; k++) { const c = [p[0] + ((q[0] - p[0]) * k) / m, p[1] + ((q[1] - p[1]) * k) / m], y = below(c[0], c[1], y0, s.up); if (!y && onRoad(c)) continue; mesh.box(c, [e[1], e[2]], half, half, y ? y - 0.05 : h.foot, y0, { kind: heavy ? KIND.trim : KIND.steel, mat: heavy ? 1 : 0, tint: heavy ? h.stone : [0.42, 0.4, 0.36], seed }, 'frbl'); } });
    } else if (s.k === 'track') {
      const flying = s.z0 > 0.5, way = calm || land; if (land) mesh.up = flying ? (x, z) => high(way, x, z) : slope;
      railway(mesh, s, mid, seed, simple, land && flying ? high(land, mid[0], -mid[1]) - high(way, mid[0], -mid[1]) : 0);
    } else if (s.k === 'station') { station(mesh, s, seed, simple);
    } else if (s.k === 'vault') { vault(mesh, s, h.foot, seed, simple);
    } else if (s.k === 'pyramid') {
      const glass = /^glass\b/.test(s.part);                             // the roof of a house of glass, panes between white bars; any other is a tent, and on a mosque it is painted
      const w = glass ? { kind: KIND.clad, mat: 2, tint: [0.62, 0.62, 0.6], tone: scaled(seen, 0.5), seed } : { kind: h.mosque ? KIND.trim : KIND.cloth, mat: h.mosque ? 3 : 0, tint: scaled(seen, 0.85), seed, panel: [e[1], -e[2], 0, 0] };
      s.r.forEach((p, i) => { const q = s.r[(i + 1) % s.r.length], a = [p[0], s.z0, -p[1]], b = [q[0], s.z0, -q[1]], c = [mid[0], s.z1, -mid[1]], u = [b[0] - a[0], 0, b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1; mesh.face([a, b, c], n.map((k) => k / l), [[0, 1], [Math.hypot(u[0], u[2]), 1], glass ? [(u[0] * v[0] + u[2] * v[2]) / (Math.hypot(u[0], u[2]) || 1), 1 + l / (Math.hypot(u[0], u[2]) || 1)] : [Math.hypot(u[0], u[2]) / 2, 1]], w, [0, 1, 2]); });
    } else if (s.k === 'umbrella') {
      // a mast, a cloth that falls from its edge to a ring round the mast, and a small tent over the ring; seen from both sides
      const half = Math.sqrt(s.area) / 2, low = s.z1 - 0.15 * half, m = Math.max(0.12, 0.035 * half), up = { kind: KIND.cloth, tint: scaled(seen, 0.85), seed, panel: [e[1], -e[2], 0, 0] }, down = { ...up, mat: 2 };
      const at3 = (p, k, y) => [mid[0] + k * (p[0] - mid[0]), y, -(mid[1] + k * (p[1] - mid[1]))], edge = s.r.flatMap((p, i) => { const q = s.r[(i + 1) % s.r.length]; return [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]]; });
      const sheet = (...pts) => {
        const [a, b, c] = pts, u = b.map((v, k) => v - a[k]), v = c.map((w, k) => w - a[k]), n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1, t = pts.length > 3 ? [0, 1, 2, 0, 2, 3] : [0, 1, 2];
        mesh.face(pts, n.map((k) => k / l), [[0, 1]], up, t); mesh.face(pts, n.map((k) => -k / l), [[0, 1]], down, [...t].reverse());
      };
      edge.forEach((p, i) => { const q = edge[(i + 1) % edge.length]; sheet(at3(p, 1, s.z1), at3(q, 1, s.z1), at3(q, 0.3, low), at3(p, 0.3, low)); sheet(at3(p, 0.3, low), at3(q, 0.3, low), [mid[0], s.z1, -mid[1]]); });
      const foot = s.z0 < 1 ? h.foot : s.z0, post = { kind: KIND.trim, mat: 3, tint: scaled(linear(s.wallHex || '#cfc8bb'), 0.85), seed }, dir = [e[1], e[2]];
      mesh.box(mid, dir, m, m, foot, low, post, 'frbl'); if (!simple) mesh.box(mid, dir, m * 1.7, m * 1.7, foot, 2.6, post, 'frblt');
    } else if (s.k === 'dome') {
      const R = Math.sqrt(s.area / Math.PI), H = s.z1 - s.z0, glassy = !painted(s), fine = glassy || R > 4, n = simple ? (fine ? 16 : 8) : fine ? 32 : 14, rings = simple ? (fine ? 5 : 3) : fine ? 10 : 5, skin = !glassy ? { kind: KIND.trim, mat: 3, tint: scaled(seen, 0.85) } : steel(s) ? { kind: KIND.steel, tint: scaled(seen, 0.85) } : cage(s) ? { kind: KIND.dome, mat: 1, tint: scaled(seen, 0.85), tone: linear(s.wallHex || '#4a5352') } : { kind: KIND.dome, tint: [0.62, 0.62, 0.6], tone: scaled(linear(s.wallHex || '#41617f'), 0.5) };
      mesh.round(mid, s.z0, Array.from({ length: rings + 1 }, (_, j) => { const a = (j / rings) * Math.PI / 2; return [Math.max(0.01, R * Math.cos(a)), H * Math.sin(a)]; }), n, { ...skin, seed, panel: [0, R, s.z0, s.z1] });
      mesh.round(mid, s.z0 - 0.05, [[R + 0.3, 0], [R + 0.3, 0.45], [R - 0.05, 0.45]], n, { kind: KIND.trim, mat: glassy ? 0 : 3, tint: glassy && !steel(s) && !cage(s) ? h.plaster : skin.tint, seed });
    }
  }
  if (lawn?.n) { const m = lawn.done(), on = drape(land, Object.fromEntries(Object.entries(m.attributes).map(([k, a]) => [k, [a.data, a.size]])), m.index); mesh.wait = 0; mesh.add(on.attributes, on.index); }
  for (const t of trees) t.y = land ? high(land, t.x, t.z) : 0;
  return { ...mesh.done(), trees, lamps, fronts, floods };
}
