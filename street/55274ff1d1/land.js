/**
 * The land: how high the ground is, and the roads that do not lie on it.
 *
 * Pure JavaScript without DOM or three.js. The workers that build the ground
 * and the houses, the car and the tests all ask the same functions, so a wheel,
 * a kerb and a door step stand on the same surface.
 *
 * The surface is a grid of heights, 10 m from point to point. Between four
 * points lie two flat triangles, cut from the corner in the north-east to the
 * one in the south-west. Every mesh that lies on the land is cut along the
 * edges of these triangles (drape), so meshes that touch each other when the
 * land is flat still touch when it is not.
 *
 * No car could drive fast over such triangles. Where a street lies a little higher or lower than
 * they do, the land follows the street (paths): exactly as wide as that is, and back within FADE metres.
 *
 * A land is a plain object that can be sent to a worker:
 *   {x0, z0, cx, cz, nx, nz, y: Float32Array, wide: the same with points 80 m apart, or null, base, decks, paths: as pave() makes them}
 * Space: metres on the stage. x east, z SOUTH. Heights count from the ground at the origin of the stage.
 * No land (null) is flat land at height 0.
 */

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** The grid alone. */
function bare(land, x, z) {
  let u = (x - land.x0) / land.cx, v = (z - land.z0) / land.cz; const { nx, nz, y } = land;
  if (u < 0 || v < 0 || u > nx - 1 || v > nz - 1) { if (land.wide) return bare(land.wide, x, z); u = clamp(u, 0, nx - 1); v = clamp(v, 0, nz - 1); }
  const i = Math.min(nx - 2, Math.floor(u)), j = Math.min(nz - 2, Math.floor(v)), fx = u - i, fz = v - j, k = j * nx + i, b = y[k + 1], c = y[k + nx];
  if (fx + fz <= 1) { const a = y[k]; return a + (b - a) * fx + (c - a) * fz; }
  const d = y[k + nx + 1]; return d + (c - d) * (1 - fx) + (b - d) * (1 - fz);
}

/** Metres above the ground at the origin of the stage. */
export function high(land, x, z) {
  if (!land) return 0;
  const g = bare(land, x, z), p = land.paths && path(land.paths, x, z, g); return p ? g + (p[1] - g) * p[0] : g;
}

// --- streets that the land follows

/** m: so far beside a street the land still lies as the street does; from there it goes back to its own height; it ends as quickly at the end of a street. */
const BESIDE = 0.5, FADE = 5, OUT = 3, WIDE = 24, PARTS = 13;
/** The land is cut so many times finer there. */
const FINE = 3;
const smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

/** How a line of points [x, z, height] goes on beyond its beginning or its end: metres up for each metre. Over a few metres, because its last piece may be as short as a step. */
export function onward(pts, end) {
  const n = pts.length, at = (i) => pts[end ? n - 1 - i : i]; let l = 0, i = 0; while (i + 1 < n && l < 4) { i++; l += Math.hypot(at(i)[0] - at(i - 1)[0], at(i)[1] - at(i - 1)[1]); }
  return l > 0 ? (at(0)[2] - at(i)[2]) / l : 0;
}
/**
 * streets: [{pts: [[x, z, height, rise for each metre to the right], ...], width}, ...] -> what `paths` of a land holds, or null
 * rest: the other streets, [{pts: [[x, z], ...], width}, ...]. One that runs along beside such a street keeps the ground it has.
 */
export function pave(streets, rest = []) {
  const parts = [];
  streets.forEach(({ pts, width }, n) => { for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], b = pts[i]; if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-3) parts.push([a[0], a[1], a[2], a[3] || 0, b[0], b[1], b[2], b[3] || 0, width / 2, n, (i === 1 ? 1 : 0) + (i === pts.length - 1 ? 2 : 0), i === 1 ? onward(pts, 0) : 0, i === pts.length - 1 ? onward(pts, 1) : 0]); } });
  const P = shelve(parts); if (!P || !rest.length) return P;
  /** Does one of the streets run along here, beside this one and not on it? */
  const beside = (x, z, ux, uz, half) => {
    const c = cellOf(P, x, z); if (c < 0) return false;
    for (let m = P.from[c]; m < P.from[c + 1]; m++) {
      const p = parts[P.list[m]], vx = p[4] - p[0], vz = p[5] - p[1], l = Math.hypot(vx, vz); if (Math.abs(ux * vx + uz * vz) < 0.9 * l) continue;
      const f = clamp(((x - p[0]) * vx + (z - p[1]) * vz) / (l * l), 0, 1), d = Math.hypot(p[0] + vx * f - x, p[1] + vz * f - z), off = Math.abs((z - p[1]) * vx - (x - p[0]) * vz) / l; if (off > 1.5 && d < p[8] + half + BESIDE + FADE) return true;
    }
    return false;
  };
  let id = streets.length;
  for (const { pts, width = 6 } of rest) {
    let run = [];
    const end = () => { run.forEach((r, i) => parts.push([r[0], r[1], 0, 0, r[2], r[3], 0, 0, width / 2, id, 4 + (i ? 0 : 1) + (i === run.length - 1 ? 2 : 0), 0, 0])); if (run.length) id++; run = []; };
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], dx = pts[i][0] - ax, dz = pts[i][1] - az, l = Math.hypot(dx, dz), n = Math.ceil(l / 8);
      for (let k = 0; k < n; k++) { if (beside(ax + (dx * (k + 0.5)) / n, az + (dz * (k + 0.5)) / n, dx / l, dz / l, width / 2)) run.push([ax + (dx * k) / n, az + (dz * k) / n, ax + (dx * (k + 1)) / n, az + (dz * (k + 1)) / n]); else end(); }
    }
    end();
  }
  return shelve(parts);
}
function shelve(parts) {
  if (!parts.length) return null;
  const box = parts.map((p) => { const r = p[8] + BESIDE + FADE; return [Math.min(p[0], p[4]) - r, Math.min(p[1], p[5]) - r, Math.max(p[0], p[4]) + r, Math.max(p[1], p[5]) + r]; });
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity; for (const b of box) { x0 = Math.min(x0, b[0]); z0 = Math.min(z0, b[1]); x1 = Math.max(x1, b[2]); z1 = Math.max(z1, b[3]); }
  const nx = Math.floor((x1 - x0) / WIDE) + 1, nz = Math.floor((z1 - z0) / WIDE) + 1, cells = Array.from({ length: nx * nz }, () => []);
  box.forEach((b, n) => { for (let j = Math.floor((b[1] - z0) / WIDE); j <= Math.floor((b[3] - z0) / WIDE); j++) for (let i = Math.floor((b[0] - x0) / WIDE); i <= Math.floor((b[2] - x0) / WIDE); i++) cells[j * nx + i].push(n); });
  const from = new Int32Array(nx * nz + 1); cells.forEach((c, k) => { from[k + 1] = from[k] + c.length; });
  return { x0, z0, nx, nz, from, list: Int32Array.from(cells.flat()), parts: Float32Array.from(parts.flat()) };
}
const cellOf = (P, x, z) => { const i = Math.floor((x - P.x0) / WIDE), j = Math.floor((z - P.z0) / WIDE); return i < 0 || j < 0 || i >= P.nx || j >= P.nz ? -1 : j * P.nx + i; };
/**
 * How much the land follows the streets at a place, 0 to 1, and to which height; null: not at all.
 * Where streets meet, the nearer one counts more, and in its own middle each has its own height: a car that goes along one of them does not feel the others.
 */
function path(P, x, z, g) {
  const c = cellOf(P, x, z); if (c < 0) return null;
  const S = P.parts; let most = 0, sum = 0, all = 0, id = -1, least = Infinity, w = 0, y = 0, q = 0;
  const count = () => { if (w > 0) { const k = 1 / (q * q + 0.01) ** 1.5; sum += k * w * y; all += k * w; most = Math.max(most, w); } };
  for (let m = P.from[c]; m < P.from[c + 1]; m++) {
    const k = P.list[m] * PARTS, ax = S[k], az = S[k + 1], ux = S[k + 4] - ax, uz = S[k + 5] - az, l2 = ux * ux + uz * uz, l = Math.sqrt(l2), t = ((x - ax) * ux + (z - az) * uz) / l2, f = clamp(t, 0, 1), d = Math.hypot(ax + ux * f - x, az + uz * f - z);
    if (S[k + 9] !== id) { count(); id = S[k + 9]; least = Infinity; w = 0; }
    if (d >= least) continue; least = d;
    const half = S[k + 8], over = t < 0 && S[k + 10] & 1 ? -t * l : t > 1 && S[k + 10] & 2 ? (t - 1) * l : 0, right = ((z - az) * ux - (x - ax) * uz) / l;
    w = (1 - smooth((d - half - BESIDE) / FADE)) * (1 - smooth(over / OUT)); q = d / half; y = S[k + 10] & 4 ? g : S[k + 2] + (S[k + 6] - S[k + 2]) * f + over * S[k + (t < 0 ? 11 : 12)] + right * (S[k + 3] + (S[k + 7] - S[k + 3]) * f);
  }
  count(); return all > 0 ? [most, sum / all] : null;
}
/** Does the land follow a street anywhere within r metres of a place? */
function paved(P, x, z, r) {
  const S = P.parts; for (let j = Math.max(0, Math.floor((z - r - P.z0) / WIDE)); j <= Math.min(P.nz - 1, Math.floor((z + r - P.z0) / WIDE)); j++) for (let i = Math.max(0, Math.floor((x - r - P.x0) / WIDE)); i <= Math.min(P.nx - 1, Math.floor((x + r - P.x0) / WIDE)); i++) for (let m = P.from[j * P.nx + i]; m < P.from[j * P.nx + i + 1]; m++) {
    const k = P.list[m] * PARTS, ux = S[k + 4] - S[k], uz = S[k + 5] - S[k + 1], f = clamp(((x - S[k]) * ux + (z - S[k + 1]) * uz) / (ux * ux + uz * uz), 0, 1); if (Math.hypot(S[k] + ux * f - x, S[k + 1] + uz * f - z) < r + S[k + 8] + BESIDE + FADE) return true;
  }
  return false;
}

/** How the ground rises, [to the east, to the south], in metres a metre. Without the edges between the triangles: for light and for the way a car leans. */
export function tilt(land, x, z) {
  if (!land) return [0, 0];
  const g = lean(land, x, z), P = land.paths, y = P && bare(land, x, z), p = P && path(P, x, z, y); if (!p) return g;
  const at = (dx, dz) => (path(P, x + dx, z + dz, y + g[0] * dx + g[1] * dz) || p)[1], rise = (dx, dz) => (at(dx, dz) - at(-dx, -dz)) / 2; return [g[0] + (rise(1, 0) - g[0]) * p[0], g[1] + (rise(0, 1) - g[1]) * p[0]];
}
function lean(land, x, z) {
  let u = (x - land.x0) / land.cx, v = (z - land.z0) / land.cz; const { nx, nz, y } = land;
  if (u < 0 || v < 0 || u > nx - 1 || v > nz - 1) { if (land.wide) return lean(land.wide, x, z); u = clamp(u, 0, nx - 1); v = clamp(v, 0, nz - 1); }
  const i = Math.min(nx - 2, Math.floor(u)), j = Math.min(nz - 2, Math.floor(v)), fx = u - i, fz = v - j; let gx = 0, gz = 0;
  for (let q = 0; q < 4; q++) {
    const a = i + (q & 1), b = j + (q >> 1), w = (q & 1 ? fx : 1 - fx) * (q >> 1 ? fz : 1 - fz), l = Math.max(0, a - 1), r = Math.min(nx - 1, a + 1), n = Math.max(0, b - 1), s = Math.min(nz - 1, b + 1);
    gx += (w * (y[b * nx + r] - y[b * nx + l])) / ((r - l) * land.cx); gz += (w * (y[s * nx + a] - y[n * nx + a])) / ((s - n) * land.cz);
  }
  return [gx, gz];
}

/** The same land without its short waves: what runs above it on pillars rises and falls with this. */
export function calmLand(land, reach = 120) {
  if (!land) return null;
  const { nx, nz } = land, r = Math.max(1, Math.round(reach / land.cx)), pass = (a, step, n, lines, jump) => {
    const out = new Float32Array(a.length);
    for (let l = 0; l < lines; l++) {
      const o = l * jump; let sum = 0;
      for (let i = -r; i <= r; i++) sum += a[o + clamp(i, 0, n - 1) * step];
      for (let i = 0; i < n; i++) { out[o + i * step] = sum / (2 * r + 1); sum += a[o + clamp(i + r + 1, 0, n - 1) * step] - a[o + clamp(i - r, 0, n - 1) * step]; }
    }
    return out;
  };
  let y = land.y; for (let k = 0; k < 2; k++) y = pass(pass(y, 1, nx, nz, nx), nx, nz, nx, 1);
  return { ...land, y, decks: null, paths: null };
}

// --- meshes ----------------------------------------------------------------------------------------

/**
 * A mesh that grows: {position: [numbers, 3], more: [numbers, size], ...} and an index.
 * A point between two others gets everything in between.
 */
export class Soup {
  constructor(attributes, index) {
    this.names = Object.keys(attributes); this.size = this.names.map((k) => attributes[k][1]); this.data = this.names.map((k) => attributes[k][0]);
    this.n = this.data[0].length / this.size[0]; this.room = this.n; this.index = index; this.p = this.names.indexOf('position');
  }
  between(a, b, t) {
    if (this.n === this.room) { this.room = Math.ceil(this.room * 1.5) + 64; this.data = this.data.map((d, q) => { const c = new d.constructor(this.room * this.size[q]); c.set(d); return c; }); }
    const v = this.n++;
    for (let q = 0; q < this.data.length; q++) { const d = this.data[q], s = this.size[q]; for (let k = 0; k < s; k++) d[v * s + k] = d[a * s + k] + (d[b * s + k] - d[a * s + k]) * t; }
    return v;
  }
  x(v) { return this.data[this.p][v * 3]; }
  z(v) { return this.data[this.p][v * 3 + 2]; }
  done(more = {}) { const attributes = {}; this.names.forEach((k, q) => { attributes[k] = [this.data[q].slice(0, this.n * this.size[q]), this.size[q]]; }); return { attributes: { ...attributes, ...more }, index: this.index instanceof Uint32Array ? this.index : new Uint32Array(this.index) }; }
}

/**
 * Lays a flat mesh on the land. It is cut along the edges of the land's triangles and gets `aUp`:
 * metres up, and how the ground leans there. The heights in `position` stay heights above the ground.
 * up(x, z) -> [metres, lean east, lean south] in place of the land, for things that follow something calmer.
 */
export function drape(land, attributes, index, up = null) {
  const m = new Soup(attributes, index);
  if (land && !up) {
    const { x0, z0, cx, cz, paths } = land, lines = [(v) => (m.x(v) - x0) / cx, (v) => (m.z(v) - z0) / cz, (v) => (m.x(v) - x0) / cx + (m.z(v) - z0) / cz];
    /** Finer only where the land follows a street: everywhere else a triangle is as flat as it is large. */
    const coarse = (a, b, c) => { const x = (m.x(a) + m.x(b) + m.x(c)) / 3, z = (m.z(a) + m.z(b) + m.z(c)) / 3; return !paved(paths, x, z, Math.max(...[a, b, c].map((v) => Math.hypot(m.x(v) - x, m.z(v) - z)))); };
    for (const [line, fine] of [...lines.map((l) => [l, false]), ...(paths ? lines.map((l) => [(v) => l(v) * FINE, true]) : [])]) {
      let val = new Float64Array(m.n + 1024); const near = (q) => { const r = Math.round(q); return Math.abs(q - r) < 2e-4 ? r : q; };
      for (let v = 0; v < m.n; v++) val[v] = near(line(v));
      const out = [], made = new Map(), I = m.index;
      const cut = (a, b, k) => {
        const lo = Math.min(a, b), hi = Math.max(a, b), key = lo * 67108864 + hi; let v = made.get(key);
        if (v === undefined) { v = m.between(lo, hi, (k - val[lo]) / (val[hi] - val[lo])); if (v >= val.length) { const w = new Float64Array(v * 2); w.set(val); val = w; } val[v] = k; made.set(key, v); }
        return v;
      };
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t], b = I[t + 1], c = I[t + 2], from = Math.floor(Math.min(val[a], val[b], val[c])) + 1, to = Math.ceil(Math.max(val[a], val[b], val[c])) - 1;
        if (from > to || (fine && coarse(a, b, c))) { out.push(a, b, c); continue; }
        let poly = [a, b, c];
        for (let k = from; k <= to && poly.length > 2; k++) {
          const low = [], rest = [];
          for (let i = 0; i < poly.length; i++) {
            const p = poly[i], q = poly[(i + 1) % poly.length], vp = val[p], vq = val[q];
            if (vp <= k) low.push(p); if (vp >= k) rest.push(p);
            if ((vp < k && vq > k) || (vp > k && vq < k)) { const v = cut(p, q, k); low.push(v); rest.push(v); }
          }
          for (let i = 2; i < low.length; i++) out.push(low[0], low[i - 1], low[i]);
          poly = rest;
        }
        for (let i = 2; i < poly.length; i++) out.push(poly[0], poly[i - 1], poly[i]);
      }
      m.index = new Uint32Array(out);
    }
  }
  const aUp = new Float32Array(m.n * 3);
  if (land || up) for (let v = 0; v < m.n; v++) { const x = m.x(v), z = m.z(v); if (up) aUp.set(up(x, z), v * 3); else { const g = tilt(land, x, z); aUp[v * 3] = high(land, x, z); aUp[v * 3 + 1] = g[0]; aUp[v * 3 + 2] = g[1]; } }
  return m.done({ aUp: [aUp, 3] });
}

const signed = (r) => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += r[j][0] * r[i][1] - r[i][0] * r[j][1]; return a / 2; };
/** Areas without a dent, sorted into squares: near(x0, z0, x1, z1) -> those that could touch. */
export function shelf(areas, cell = 20) {
  const m = new Map(), all = areas.map((r) => (signed(r) < 0 ? r.slice().reverse() : r)).filter((r) => signed(r) > 1e-4);
  const box = all.map((r) => [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))]);
  box.forEach((b, n) => { for (let i = Math.floor(b[0] / cell); i <= Math.floor(b[2] / cell); i++) for (let j = Math.floor(b[1] / cell); j <= Math.floor(b[3] / cell); j++) { const k = i * 65536 + j; if (!m.has(k)) m.set(k, []); m.get(k).push(n); } });
  return (x0, z0, x1, z1) => {
    const out = new Set();
    for (let i = Math.floor(x0 / cell); i <= Math.floor(x1 / cell); i++) for (let j = Math.floor(z0 / cell); j <= Math.floor(z1 / cell); j++) for (const n of m.get(i * 65536 + j) || []) if (box[n][0] < x1 && box[n][2] > x0 && box[n][1] < z1 && box[n][3] > z0) out.add(n);
    return [...out].sort((a, b) => a - b).map((n) => all[n]);
  };
}
/** Takes holes out of a mesh, seen from above. holes: areas without a dent, [[x, z], ...] each. Before the mesh is laid on the land. */
export function pierce(attributes, index, holes) {
  if (!holes.length) return { attributes, index };
  const m = new Soup(attributes, index), near = shelf(holes), out = [], I = index;
  for (let t = 0; t < I.length; t += 3) {
    const tri = [I[t], I[t + 1], I[t + 2]], x = tri.map((v) => m.x(v)), z = tri.map((v) => m.z(v)), found = near(Math.min(...x) - 1e-3, Math.min(...z) - 1e-3, Math.max(...x) + 1e-3, Math.max(...z) + 1e-3);
    if (!found.length) { out.push(...tri); continue; }
    let parts = [tri];
    for (const r of found) {
      const next = [];
      for (const part of parts) {
        let rest = part; const shed = [];
        for (let i = 0; i < r.length && rest.length > 1; i++) {
          const a = r[i], b = r[(i + 1) % r.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, side = (v) => ((b[0] - a[0]) * (m.z(v) - a[1]) - (b[1] - a[1]) * (m.x(v) - a[0])) / l, d = rest.map(side);
          if (d.every((q) => q >= -1e-3)) continue;
          if (d.every((q) => q <= 1e-3)) { rest = []; break; }
          const inn = [], off = [];
          for (let k = 0; k < rest.length; k++) {
            const q = (k + 1) % rest.length; if (d[k] >= 0) inn.push(rest[k]); if (d[k] <= 0) off.push(rest[k]);
            if ((d[k] > 0 && d[q] < 0) || (d[k] < 0 && d[q] > 0)) { const v = m.between(rest[k], rest[q], d[k] / (d[k] - d[q])); inn.push(v); off.push(v); }
          }
          if (off.length > 2) shed.push(off); rest = inn;
        }
        if (rest.length > 2) next.push(...shed); else next.push(part);
      }
      parts = next;
    }
    for (const p of parts) for (let i = 2; i < p.length; i++) out.push(p[0], p[i - 1], p[i]);
  }
  m.index = new Uint32Array(out); return m.done();
}

/** Sand to the horizon: fine near the middle, coarse far away, without a gap where the size changes. -> {position, index}, y is the height above the land */
export function carpet(land, [cx, cz], y = -0.06) {
  if (!land) return null;
  const position = [], index = [], W = land.wide || land, k = land.wide ? Math.round(W.cx / land.cx) : 1;
  /** One ring of squares of `s` points of a grid, `half` squares to each side, without what the ring inside covers. */
  const ring = (g, s, half, inner, coarser) => {
    const i0 = Math.round((cx - g.x0) / g.cx / (s * coarser)) * s * coarser, j0 = Math.round((cz - g.z0) / g.cz / (s * coarser)) * s * coarser, n = 2 * half + 1, at = position.length / 3, id = new Int32Array(n * n).fill(-1);
    const point = (a, b) => {
      const q = b * n + a; if (id[q] >= 0) return id[q];
      let i = i0 + (a - half) * s, j = j0 + (b - half) * s, h; const x = g.x0 + i * g.cx, z = g.z0 + j * g.cz, on = coarser > 1 && (a === 0 || b === 0 || a === n - 1 || b === n - 1);
      if (on && (a % coarser || b % coarser)) {                                                     // on the seam only the points of the coarser ring count
        const along = a % coarser ? 0 : 1, r = (along ? b : a) % coarser, p = [x - (along ? 0 : r * s * g.cx), z - (along ? r * s * g.cz : 0)], e = [p[0] + (along ? 0 : coarser * s * g.cx), p[1] + (along ? coarser * s * g.cz : 0)];
        h = high(land, ...p) + (high(land, ...e) - high(land, ...p)) * (r / coarser);
      } else h = high(land, x, z);
      position.push(x, h, z); id[q] = position.length / 3 - 1; return id[q];
    };
    for (let b = 0; b < n - 1; b++) for (let a = 0; a < n - 1; a++) {
      const mx = g.x0 + (i0 + (a - half + 0.5) * s) * g.cx, mz = g.z0 + (j0 + (b - half + 0.5) * s) * g.cz;
      if (inner && mx > inner[0] && mx < inner[2] && mz > inner[1] && mz < inner[3]) continue;
      const p = point(a, b), q = point(a + 1, b), r = point(a, b + 1), t = point(a + 1, b + 1); index.push(p, r, q, q, r, t);
    }
    return at >= 0 && [g.x0 + (i0 - half * s) * g.cx, g.z0 + (j0 - half * s) * g.cz, g.x0 + (i0 + half * s) * g.cx, g.z0 + (j0 + half * s) * g.cz];
  };
  const a = ring(land, 1, 32, null, 2), b = ring(land, 2, 80, a, land.wide ? k / 2 : 1); if (land.wide) ring(W, 1, 56, b, 1);
  const n = position.length / 3, aUp = new Float32Array(n * 3), flat = new Float32Array(position);
  for (let v = 0; v < n; v++) { const g = tilt(land, flat[v * 3], flat[v * 3 + 2]); aUp[v * 3] = flat[v * 3 + 1]; aUp[v * 3 + 1] = g[0]; aUp[v * 3 + 2] = g[1]; flat[v * 3 + 1] = y; }
  // where the land follows a street, the sand stays below that, between its points too
  if (land.paths) for (let t = 0; t < index.length; t += 3) {
    const v = [index[t], index[t + 1], index[t + 2]], X = v.map((k) => flat[k * 3]), Z = v.map((k) => flat[k * 3 + 2]), r = Math.max(X[0], X[1], X[2]) - Math.min(X[0], X[1], X[2]); if (r > 2.5 * land.cx || !paved(land.paths, (X[0] + X[1] + X[2]) / 3, (Z[0] + Z[1] + Z[2]) / 3, r)) continue;
    let over = 0; for (let i = 0; i <= 6; i++) for (let j = 0; i + j <= 6; j++) { const w = [i / 6, j / 6, (6 - i - j) / 6], at = (a) => w[0] * a[0] + w[1] * a[1] + w[2] * a[2]; over = Math.max(over, at(v.map((k) => aUp[k * 3])) - high(land, at(X), at(Z))); }
    for (const k of v) flat[k * 3 + 1] = Math.min(flat[k * 3 + 1], y - over);
  }
  return { attributes: { position: [flat, 3], aUp: [aUp, 3] }, index: new Uint32Array(index) };
}

// --- the files -------------------------------------------------------------------------------------

const DEG = Math.PI / 180, MAGIC = 0x3148504c;             // LPH1

/** A tile as services/maps/heights.py writes it. -> {n, y: metres above the datum, rows from the north, decks: [[number, class, kinds, [x, y, height, ...]], ...]} */
export function unpack(buffer) {
  const v = new DataView(buffer); if (v.getUint32(0, true) !== MAGIC) throw new Error('not a tile of heights');
  const n = v.getUint16(4, true), unit = v.getUint16(6, true) / 1000, many = v.getUint32(8, true), text = v.getUint32(12, true), wide = new Int16Array(buffer, 16, many), at = 16 + many * 2, d = new Int8Array(buffer, at, n * n), q = new Int32Array(n * n), y = new Float32Array(n * n);
  for (let j = 0, k = 0, w = 0; j < n; j++) for (let i = 0; i < n; i++, k++) {                // each point as the difference from the plane through the three before it
    const guess = i && j ? q[k - 1] + q[k - n] - q[k - n - 1] : i ? q[k - 1] : j ? q[k - n] : 0;
    q[k] = guess + (d[k] === -128 ? wide[w++] : d[k]); y[k] = q[k] * unit;
  }
  return { n, y, decks: text ? JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, at + n * n, text))) : [] };
}

/**
 * The land around a place.
 *   index   a city as services/maps/heights.py lists it: {path, box, origin, kx, ky, fine: {kind, cell, size, x, y, w, h, has}, wide: the same}. `has`: a bit for each file, west to east, south to north, in base64
 *   read    async (path) -> ArrayBuffer of a tile
 *   origin  [lon, lat] of the stage, centre of what is wanted
 * -> a land as described at the top, with `decks` for split(); null where nothing is known. The world outside is level at the datum.
 */
export async function landAround(index, read, origin, centre, { reach = 1900, far = 4700 } = {}) {
  const east = 111320 * Math.cos(origin[1] * DEG), north = 111132, inGrid = ([lon, lat]) => [(lon - index.origin[0]) * index.kx, (lat - index.origin[1]) * index.ky], c = inGrid(centre), o = inGrid(origin);
  const sheet = (g) => {
    const bits = g.bits ??= Uint8Array.from(atob(g.has), (ch) => ch.charCodeAt(0)), has = (x, y) => { const i = x - g.x, j = y - g.y, k = j * g.w + i; return i >= 0 && j >= 0 && i < g.w && j < g.h && !!(bits[k >> 3] & (1 << (k & 7))); };
    return { g, has, tile: (x, y) => (has(x, y) ? read(index.path.replace('{kind}', g.kind).replace('{x}', x).replace('{y}', y)).then(unpack) : null) };
  };
  const fine = sheet(index.fine), wide = sheet(index.wide);
  /** All points of a grid within `r` metres of (cx, cy) as one sheet, rows from the north. `step`: begins at a whole multiple of so many points. */
  async function patch({ g, tile }, [cx, cy], r, step, under) {
    const i0 = Math.floor((cx - r) / g.cell / step) * step, i1 = Math.ceil((cx + r) / g.cell / step) * step, j0 = Math.floor((cy - r) / g.cell / step) * step, j1 = Math.ceil((cy + r) / g.cell / step) * step, nx = i1 - i0 + 1, nz = j1 - j0 + 1, y = new Float32Array(nx * nz).fill(NaN), jobs = [], decks = new Map(); let any = false;
    for (let ty = Math.floor(j0 / g.size); ty <= Math.floor(j1 / g.size); ty++) for (let tx = Math.floor(i0 / g.size); tx <= Math.floor(i1 / g.size); tx++) {
      const t = tile(tx, ty); if (!t) continue; any = true;
      jobs.push(t.then((m) => {
        for (const [id, cls, kind, p] of m.decks) decks.set(id, { cls, kind: [...kind].map(Number), pts: Array.from({ length: p.length / 3 }, (_, k) => [tx * g.size * g.cell + p[k * 3] / 10, ty * g.size * g.cell + p[k * 3 + 1] / 10, p[k * 3 + 2] / 100]) });
        for (let j = Math.max(j0, ty * g.size); j <= Math.min(j1, (ty + 1) * g.size); j++) for (let i = Math.max(i0, tx * g.size); i <= Math.min(i1, (tx + 1) * g.size); i++) y[(j1 - j) * nx + i - i0] = m.y[((ty + 1) * g.size - j) * m.n + i - tx * g.size];
      }));
    }
    await Promise.all(jobs);
    const cxs = (g.cell * east) / index.kx, czs = (g.cell * north) / index.ky, x0 = (index.origin[0] + (i0 * g.cell) / index.kx - origin[0]) * east, z0 = -(index.origin[1] + (j1 * g.cell) / index.ky - origin[1]) * north;
    for (let k = 0; k < y.length; k++) if (Number.isNaN(y[k])) y[k] = under ? high(under, x0 + (k % nx) * cxs, z0 + Math.floor(k / nx) * czs) : 0;
    return { any, land: { x0, z0, cx: cxs, cz: czs, nx, nz, y }, decks: [...decks.values()] };
  }
  const [w, base] = await Promise.all([patch(wide, c, far, 1, null), patch(wide, o, index.wide.cell * 1.5, 1, null).then((b) => patch(fine, o, index.fine.cell * 1.5, 1, b.land))]);
  if (!w.any && !base.any) return null;
  const f = await patch(fine, c, reach, Math.round(index.wide.cell / index.fine.cell), w.land), zero = high(base.land, 0, 0);
  for (const y of [f.land.y, w.land.y]) for (let k = 0; k < y.length; k++) y[k] -= zero;
  const place = ([gx, gy, y]) => [(index.origin[0] + gx / index.kx - origin[0]) * east, -(index.origin[1] + gy / index.ky - origin[1]) * north, y - zero];
  return { ...f.land, wide: w.land, base: zero, decks: f.decks.map((d) => ({ cls: d.cls, kind: d.kind, pts: d.pts.map(place) })) };
}

const part = (P, [x0, z0, x1, z1]) => {
  const out = []; for (let k = 0; k < P.parts.length; k += PARTS) { const p = P.parts.subarray(k, k + PARTS), r = p[8] + BESIDE + FADE + 2; if (Math.min(p[0], p[4]) - r < x1 && Math.max(p[0], p[4]) + r > x0 && Math.min(p[1], p[5]) - r < z1 && Math.max(p[1], p[5]) + r > z0) out.push([...p]); }
  return shelve(out);
};
/** A piece of a land, for somebody who only needs [x0, z0, x1, z1] of it. Of the wide one where the fine one does not reach. */
export function crop(land, [x0, z0, x1, z1]) {
  if (!land) return null;
  if (land.wide && (x0 < land.x0 || z0 < land.z0 || x1 > land.x0 + (land.nx - 1) * land.cx || z1 > land.z0 + (land.nz - 1) * land.cz)) return crop({ ...land.wide, base: land.base }, [x0, z0, x1, z1]);
  const i0 = clamp(Math.floor((x0 - land.x0) / land.cx) - 1, 0, land.nx - 2), i1 = clamp(Math.ceil((x1 - land.x0) / land.cx) + 1, i0 + 1, land.nx - 1), j0 = clamp(Math.floor((z0 - land.z0) / land.cz) - 1, 0, land.nz - 2), j1 = clamp(Math.ceil((z1 - land.z0) / land.cz) + 1, j0 + 1, land.nz - 1), nx = i1 - i0 + 1, nz = j1 - j0 + 1, y = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) y.set(land.y.subarray((j0 + j) * land.nx + i0, (j0 + j) * land.nx + i0 + nx), j * nx);
  return { x0: land.x0 + i0 * land.cx, z0: land.z0 + j0 * land.cz, cx: land.cx, cz: land.cz, nx, nz, y, wide: null, base: land.base, decks: null, paths: land.paths ? part(land.paths, [x0, z0, x1, z1]) : null };
}
