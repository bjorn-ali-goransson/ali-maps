/**
 * From a plan to what the ground's meshes need. Plain JavaScript without DOM
 * or three.js, so that it can run in the worker, right after plan().
 */
import { carpet, drape, high, pierce, tilt } from './land.js';

export const FAR_CELLS = 1024, FAR_CELL = 2;             // the coarse picture of all roads around: 2 km wide

/**
 * -> {plan, road, kerb, land, extra: {attributes, index} each, far: {at, data} or null, carpet: the sand to the horizon, or null on flat land}
 * farAt: the middle of the far picture that is there already. land, own, decks: the slopes, and the streets with a height of their own (land.js, decks.js).
 */
export function build({ plan, lines, centre, farAt, land = null, own = [], decks = null }) {
  const { road, base } = plan, n = road.position.length / 3, b = base.position.length / 3;
  // strips and the areas between them become one mesh; an area has zeros for its numbers
  const join = (a, more) => { const r = new Float32Array(a.length + (more.length ?? more)); r.set(a); if (more.length) r.set(more, a.length); return r; };
  const index = new Uint32Array(road.index.length + base.index.length); index.set(road.index);
  for (let i = 0; i < base.index.length; i++) index[road.index.length + i] = base.index[i] + n;
  const at = centre.map((x) => Math.round(x / FAR_CELL) * FAR_CELL), stay = farAt && Math.hypot(farAt[0] - at[0], farAt[1] - at[1]) < 400;
  const holes = decks?.holes || [], more = extras(plan), { kerb, land: open } = plan;
  /** Cut where a road goes down into the ground or up from it, and laid on the slopes. */
  const lay = (attributes, i) => { const m = pierce(attributes, i, holes); return drape(land, m.attributes, m.index); };
  const sand = carpet(land, centre);
  const all = {
    plan, far: stay ? null : { at, data: farRoads(lines, at) },
    road: lay({ position: [join(road.position, base.position), 3], aLine: [join(road.aLine, b * 4), 4], aKind: [join(road.aKind, b * 4), 4], aEnds: [join(road.aEnds, b * 2), 2] }, index),
    kerb: lay({ position: [kerb.position, 3], normal: [kerb.normal, 3], aKerb: [kerb.aKerb, 3] }, kerb.index),
    land: lay({ position: [open.position, 3], aLand: [open.aLand, 2] }, open.index),
    extra: lay({ position: [more.position, 3], normal: [more.normal, 3], aPart: [more.aPart, 4] }, more.index),
    carpet: sand && pierce(sand.attributes, sand.index, holes),
  };
  delete plan.road; delete plan.base; delete plan.kerb; delete plan.land;                          // they went into the meshes
  if (land || own.length) plan.places = settle(plan.places, land, own).concat((decks?.places || []).filter((p) => Math.hypot(p.x - centre[0], p.z - centre[1]) < 420));
  return all;
}

/** Everything that stands by the road gets the height of the ground there. What a street with a height of its own runs over or through goes. */
function settle(places, land, own) {
  const cell = 16, near = new Map();
  for (const o of own) for (let i = 1; i < o.pts.length; i++) {
    const a = o.pts[i - 1], b = o.pts[i], r = o.width / 2 + 2;
    for (let u = Math.floor((Math.min(a[0], b[0]) - r) / cell); u <= Math.floor((Math.max(a[0], b[0]) + r) / cell); u++) for (let v = Math.floor((Math.min(a[1], b[1]) - r) / cell); v <= Math.floor((Math.max(a[1], b[1]) + r) / cell); v++) { const k = `${u},${v}`; if (!near.has(k)) near.set(k, []); near.get(k).push([a, b, o.width / 2, o.kind[i - 1]]); }
  }
  const TALL = { lamp: 10, gantry: 9, signal: 7, palm: 13, tree: 8, sign: 4 };
  const out = [];
  for (const p of places) {
    const g = high(land, p.x, p.z); let free = true;
    for (const [a, b, w, kind] of near.get(`${Math.floor(p.x / cell)},${Math.floor(p.z / cell)}`) || []) {
      const ux = b[0] - a[0], uz = b[1] - a[1], t = Math.max(0, Math.min(1, ((p.x - a[0]) * ux + (p.z - a[1]) * uz) / (ux * ux + uz * uz || 1))), d = Math.hypot(a[0] + ux * t - p.x, a[1] + uz * t - p.z), up = a[2] + (b[2] - a[2]) * t - g;
      if (d < w + 0.9 && kind !== 2 && up < (TALL[p.k] || 2.4) + 1.5) { free = false; break; }
    }
    if (!free) continue;
    const q = { ...p, y: g + (p.y ?? (p.k === 'car' || p.k === 'gantry' || p.k === 'barrier' || p.k === 'hump' ? 0 : 0.15)) }; if (p.k === 'car' || p.k === 'hedge' || p.k === 'barrier') q.tilt = tilt(land, p.x, p.z);
    out.push(q);
  }
  return out;
}

/** The direction most streets run in, modulo a quarter turn, in radians: the paving follows it. */
export function direction(lines) {
  let c = 0, s = 0;
  for (const l of lines) for (let i = 1; i < l.pts.length; i++) { const x = l.pts[i][0] - l.pts[i - 1][0], z = l.pts[i][1] - l.pts[i - 1][1], a = 4 * Math.atan2(z, x), w = Math.hypot(x, z); c += w * Math.cos(a); s += w * Math.sin(a); }
  return Math.atan2(s, c) / 4 || 1e-6;
}

/** Distance to the edge of the nearest road, 128 at the edge, 8 steps a metre, less on the road. */
function farRoads(lines, [cx, cz]) {
  const N = FAR_CELLS, best = new Float32Array(N * N).fill(16), x0 = cx - (N * FAR_CELL) / 2, z0 = cz - (N * FAR_CELL) / 2;
  for (const l of lines) for (let i = 1; i < l.pts.length; i++) {
    const h = (l.width || 7) / 2, [ax, az] = l.pts[i - 1], [bx, bz] = l.pts[i], ux = bx - ax, uz = bz - az, q = ux * ux + uz * uz || 1, r = h + 6;
    const j0 = Math.max(0, Math.floor((Math.min(az, bz) - r - z0) / FAR_CELL)), j1 = Math.min(N - 1, Math.ceil((Math.max(az, bz) + r - z0) / FAR_CELL));
    for (let j = j0; j <= j1; j++) {
      // only the cells near the line: a long slanted street has a huge box
      const z = z0 + (j + 0.5) * FAR_CELL; let lo = Math.min(ax, bx), hi = Math.max(ax, bx);
      if (Math.abs(uz) > 1e-3) { const e = r * Math.sqrt(q) / Math.abs(uz), m = ax + ((z - az) / uz) * ux; lo = Math.max(lo, m - e); hi = Math.min(hi, m + e); }
      const i0 = Math.max(0, Math.floor((lo - r - x0) / FAR_CELL)), i1 = Math.min(N - 1, Math.ceil((hi + r - x0) / FAR_CELL));
      for (let k = i0; k <= i1; k++) {
        const x = x0 + (k + 0.5) * FAR_CELL, t = Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / q)), d = Math.hypot(x - ax - t * ux, z - az - t * uz) - h;
        if (d < best[j * N + k]) best[j * N + k] = d;
      }
    }
  }
  const out = new Uint8Array(N * N); for (let i = 0; i < out.length; i++) out[i] = Math.max(0, Math.min(255, 128 + best[i] * 8));
  return out;
}

/** Speed humps, and blocks with knobs on the pavement where a crossing ends. aPart: metres along, across, 0 hump or 1 knobs, half the width */
function extras(plan) {
  const position = [], normal = [], aPart = [], index = [];
  const grid = (cx, cz, h, w, l, nx, na, what, high) => {
    const a = h * Math.PI / 180, F = [Math.sin(a), -Math.cos(a)], R = [Math.cos(a), Math.sin(a)], k = position.length / 3;
    const y = (u, v) => high(u, v), e = 0.02;
    for (let i = 0; i <= na; i++) for (let j = 0; j <= nx; j++) {
      const u = l * (i / na - 0.5), v = what ? w * (j / nx - 0.5) : side(j / nx, w), du = (y(u + e, v) - y(u - e, v)) / (2 * e), dv = (y(u, v + e) - y(u, v - e)) / (2 * e), q = Math.hypot(du, dv, 1);
      position.push(cx + F[0] * u + R[0] * v, y(u, v), cz + F[1] * u + R[1] * v);
      normal.push(-(F[0] * du + R[0] * dv) / q, 1 / q, -(F[1] * du + R[1] * dv) / q); aPart.push(u, v, what, w / 2);
      if (i < na && j < nx) { const m = k + i * (nx + 1) + j; index.push(m, m + 1, m + nx + 1, m + 1, m + nx + 2, m + nx + 1); }
    }
  };
  const side = (t, w) => { const s = 2 * t - 1; return (Math.sign(s) * (1 - (1 - Math.abs(s)) ** 1.6) * w) / 2; };       // more rows of points where it slopes down to the kerb
  for (const p of plan.places) if (p.k === 'hump') {
    const w = Math.max(2, p.w - 0.5), smooth = (t) => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
    grid(p.x, p.z, p.h, w, 3.5, 12, 14, 0, (u, v) => 0.003 + 0.08 * smooth((1.75 - Math.abs(u)) / 1.35) * smooth((w / 2 - Math.abs(v)) / 0.45));
  }
  // where a crossing ends: the left and right rim of the strip, 2.6 m from its end
  const { position: P, aLine, aEnds, index: I } = plan.road, seen = new Set(), map = plan.map;
  const landAt = (x, z) => { const i = Math.floor(((x - map.x) / map.metres) * map.size), j = Math.floor(((z - map.z) / map.metres) * map.size), k = 4 * (j * map.size + i); return i < 0 || j < 0 || i >= map.size || j >= map.size ? null : [(map.data[k] - 128) / 16, Math.round(map.data[k + 2] / 64), map.data[k + 1] / 16]; };
  for (let t = 0; t < I.length; t += 3) for (let e = 0; e < 3; e++) {
    const a = I[t + e], b = I[t + ((e + 1) % 3)], L = aLine[4 * a + 3], half = aLine[4 * a + 2], sa = aLine[4 * a], sb = aLine[4 * b], ta = aLine[4 * a + 1], tb = aLine[4 * b + 1];
    if (Math.abs(Math.abs(ta) - half) > 0.01 || Math.abs(ta - tb) > 0.01 || Math.abs(sa - sb) < 0.01) continue;             // an edge along the rim
    for (const [end, s] of [[0, 2.6], [1, L - 2.6]]) {
      if (aEnds[2 * a + end] < 1.5 || (s - sa) * (s - sb) > 0) continue;
      const f = (s - sa) / (sb - sa), g = sb > sa ? 1 : -1, dx = (P[3 * b] - P[3 * a]) * g, dz = (P[3 * b + 2] - P[3 * a + 2]) * g, d = Math.hypot(dx, dz), sign = Math.sign(ta), out = 0.62;
      const x = P[3 * a] + (P[3 * b] - P[3 * a]) * f - (dz / d) * sign * out, z = P[3 * a + 2] + (P[3 * b + 2] - P[3 * a + 2]) * f + (dx / d) * sign * out, key = `${Math.round(x * 2)},${Math.round(z * 2)}`, land = landAt(x, z);
      if (seen.has(key) || !land || land[0] < 0.2 || (land[1] !== 1 && land[1] !== 3)) continue;
      seen.add(key); grid(x, z, Math.atan2(dx, -dz) * 180 / Math.PI, 0.6, 3.9, 1, 1, 1, () => 0.153);
    }
  }
  return { position: new Float32Array(position), normal: new Float32Array(normal), aPart: new Float32Array(aPart), index: new Uint32Array(index) };
}
