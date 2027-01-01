/**
 * Roads with a height of their own: bridges, ramps, roads in a cutting, tunnels.
 *
 * Pure JavaScript without DOM or three.js. Everything else on the ground lies on
 * the land (land.js). A stretch of road whose height differs from the land there
 * is taken out of the flat plan and gets a strip of its own here, with walls down
 * or up to the land, or with pillars under it, or with a roof. Where it differs by
 * less than a step of a stair, it stays a street like all others: the land follows it.
 *
 *   split(lines, decks, land)  which stretches of the streets these are, and which of them the land follows
 *   settle(own, land)       lets them begin and end the way the land lies there
 *   raise(own, flat, land, origin)  what is built of them; bridges with a shape of their own: bridges.js
 *   floors(own, land)       how high a car stands at a place
 */
import { high, onward } from './land.js';
import { hang, handmade } from './bridges.js';

/** What lies between two points of a stretch: a road with walls to the land, a bridge, a tunnel. */
export const RAMP = 0, BRIDGE = 1, TUNNEL = 2;
const HOLD = 0.3, RIM = 0.3, ROOM = 5, OPEN = 2.2, BY = 2.6, STEP = 0.6;            // m: as if the road it is on were so much nearer; thickness of a side wall; height of a tunnel; from here on a bridge is open below; the map draws wide roads so far from their true middle; up to here the land follows a street
const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), smooth = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lengths = (pts) => { const s = [0]; for (let i = 1; i < pts.length; i++) s.push(s[i - 1] + far(pts[i - 1], pts[i])); return s; };
function pointAt(pts, sum, s) {
  let i = 1; while (i < pts.length - 1 && sum[i] < s) i++;
  const a = pts[i - 1], b = pts[i], l = sum[i] - sum[i - 1] || 1, f = clamp((s - sum[i - 1]) / l, 0, 1);
  return { x: a[0] + (b[0] - a[0]) * f, z: a[1] + (b[1] - a[1]) * f, dx: (b[0] - a[0]) / l, dz: (b[1] - a[1]) / l, i };
}
/**
 * How steep the road is at every point of a stretch [[x, z, y], ...]: that of the parabola through the point and its two neighbours. A road between two
 * points a car's length or three apart is a curve; drawn straight it would have a kink at every point, and a car would rock on them.
 * services/maps/ride.py (`slopes`) reckons with the same.
 */
export function slopes(pts) {
  const n = pts.length, l = [], d = []; for (let i = 1; i < n; i++) { l.push(Math.max(far(pts[i - 1], pts[i]), 1e-3)); d.push((pts[i][2] - pts[i - 1][2]) / l[i - 1]); }
  if (n < 3) return pts.map(() => d[0] || 0);
  const m = pts.map((_, i) => (i && i < n - 1 ? (d[i - 1] * l[i] + d[i] * l[i - 1]) / (l[i - 1] + l[i]) : 0));
  m[0] = 2 * d[0] - m[1]; m[n - 1] = 2 * d[n - 2] - m[n - 2]; return m;
}
/** The height between two points l apart, f of the way: y and slope at one, y and slope at the other. */
const bow = (a, m, b, k, l, f) => { const g = 1 - f; return a * g * g * (1 + 2 * f) + b * f * f * (1 + 2 * g) + l * f * g * (m * g - k * f); };
/** Pieces of lines by the squares they run through. */
function net(cell = 24) {
  const m = new Map();
  return {
    add(a, b, what, more = 0) { for (let i = Math.floor((Math.min(a[0], b[0]) - more) / cell); i <= Math.floor((Math.max(a[0], b[0]) + more) / cell); i++) for (let j = Math.floor((Math.min(a[1], b[1]) - more) / cell); j <= Math.floor((Math.max(a[1], b[1]) + more) / cell); j++) { const k = i * 65536 + j; if (!m.has(k)) m.set(k, []); m.get(k).push(what); } },
    at: (x, z) => m.get(Math.floor(x / cell) * 65536 + Math.floor(z / cell)) || [],
  };
}

/**
 * lines  streets [{pts: [[x, z], ...], width, cls, ...}]
 * decks  stretches with their heights: [{cls, pts: [[x, z, y], ...], kind: [between two points: RAMP, BRIDGE or TUNNEL]}]
 * land   where the ground is, or nothing: then no street is one that the land follows
 * -> {flat, own, low}: flat are the lines without those stretches; own the stretches, {...line, pts: [[x, z, y, lean], ...], kind};
 *    low those that the land follows, of the same form. They are in `flat` too. rest: what is left of the streets without own and low.
 */
export function split(lines, decks, land = null) {
  if (!decks?.length) return { flat: lines, own: [], low: [], rest: lines };
  const near = net(), found = [], own = [], low = [], cuts = new Map(), lows = new Map(), rise = new Map(decks.map((d) => [d, slopes(d.pts)]));
  for (const d of decks) for (let i = 1; i < d.pts.length; i++) near.add(d.pts[i - 1], d.pts[i], [d, i], 3);
  /** The stretch that runs here along the line. */
  const match = (p, with_) => {
    let best = null, least = BY;
    for (const [d, i] of near.at(p.x, p.z)) {
      if (!with_.has(d)) continue;
      const a = d.pts[i - 1], b = d.pts[i], ux = b[0] - a[0], uz = b[1] - a[1], l = Math.hypot(ux, uz); if (l < 1e-3 || Math.abs((ux * p.dx + uz * p.dz) / l) < 0.9) continue;
      const t = ((p.x - a[0]) * ux + (p.z - a[1]) * uz) / (l * l), over = t < 0 ? -t * l : t > 1 ? (t - 1) * l : 0; if (over > (t < 0 ? (i > 1 ? 1.5 : 0.02) : i < d.pts.length - 1 ? 1.5 : 0.02)) continue;
      const f = clamp(t, 0, 1), off = Math.hypot(a[0] + ux * f - p.x, a[1] + uz * f - p.z); if (off < least) { least = off; const m = rise.get(d); best = { y: bow(a[2], m[i - 1], b[2], m[i], l, f), kind: d.kind[i - 1] }; }
    }
    return best;
  };
  /** Where along the line, and how far from it. */
  const beside = (pts, sum, p) => {
    let off = Infinity, s = 0;
    for (let i = 1; i < pts.length; i++) { const a = pts[i - 1], ux = pts[i][0] - a[0], uz = pts[i][1] - a[1], f = clamp(((p[0] - a[0]) * ux + (p[1] - a[1]) * uz) / (ux * ux + uz * uz || 1), 0, 1), d = Math.hypot(a[0] + ux * f - p[0], a[1] + uz * f - p[1]); if (d < off) { off = d; s = sum[i - 1] + f * (sum[i] - sum[i - 1]); } }
    return [off, s];
  };
  /** A stretch belongs to the line if it stays with it as long as the line goes on. One that only begins on the same junction turns away. */
  const stays = (d, pts, sum, L) => {
    const q = d.pts.map((p) => beside(pts, sum, p)), k = q.findIndex(([off, s]) => off < BY && s > 0.5 && s < L - 0.5); if (k < 0) return q.some(([off]) => off < BY);
    for (const step of [1, -1]) for (let i = k; i >= 0 && i < q.length && q[i][1] > 0.5 && q[i][1] < L - 0.5; i += step) if (q[i][0] > BY + 0.4) return false;
    return true;
  };
  for (const line of lines) {
    const { pts } = line, sum = lengths(pts), L = sum[sum.length - 1], seen = new Set();
    for (let i = 1; i < pts.length; i++) { const m = Math.ceil(far(pts[i - 1], pts[i]) / 12); for (let k = 0; k <= m; k++) for (const [d] of near.at(pts[i - 1][0] + ((pts[i][0] - pts[i - 1][0]) * k) / m, pts[i - 1][1] + ((pts[i][1] - pts[i - 1][1]) * k) / m)) seen.add(d); }
    const with_ = new Set([...seen].filter((d) => (d.cls === undefined || d.cls === line.cls) && stays(d, pts, sum, L))), at = (s) => match(pointAt(pts, sum, s), with_);
    if (!with_.size) continue;
    const n = Math.max(1, Math.ceil(L / 2)), hit = Array.from({ length: n + 1 }, (_, k) => !!at((L * k) / n)), runs = [];
    for (let k = 0; k <= n; k++) if (hit[k]) { const last = runs[runs.length - 1]; if (last && k - last[1] <= 2) last[1] = k; else runs.push([k, k]); }
    const edge = (inn, out) => { for (let q = 0; q < 6; q++) { const m = (inn + out) / 2; if (at(m)) inn = m; else out = m; } return inn; };
    const spans = runs.map(([a, b]) => [a ? edge((L * a) / n, (L * (a - 1)) / n) : 0, b < n ? edge((L * b) / n, (L * (b + 1)) / n) : L]).filter(([a, b]) => b - a > Math.min(4, L * 0.6));
    if (!spans.length) continue;
    cuts.set(line, []); lows.set(line, []);
    for (const [a, b] of spans) {
      const stops = [a, ...sum.filter((s) => s > a + 0.05 && s < b - 0.05), b], ss = [];
      // a point every 6 m, and closer where the road curves up or down: a millimetre or two is what the straight line between two of them may miss
      const up = (s) => at(clamp(s, a + 0.03, b - 0.03))?.y, cut = (from, to, m, put) => { for (let k = 1; k <= m; k++) put(from + ((to - from) * (k - 1)) / m, from + ((to - from) * k) / m); };
      stops.forEach((s, i) => {
        if (!i) ss.push(s);
        else cut(stops[i - 1], s, Math.ceil((s - stops[i - 1]) / 6), (c, d) => { const sag = Math.abs((up(c) + up(d)) / 2 - up((c + d) / 2)) || 0; cut(c, d, Math.max(1, Math.ceil(Math.min((d - c) / 1.5, Math.sqrt(sag / 0.0015)))), (_, e) => ss.push(e)); });
      });
      let y = null; const p3 = ss.map((s) => { const p = pointAt(pts, sum, s), h = at(clamp(s, a + 0.03, b - 0.03)); if (h) y = h.y; return [p.x, p.z, h ? h.y : y]; });
      for (let i = p3.length - 1; i >= 0; i--) if (p3[i][2] === null) p3[i][2] = p3[i + 1]?.[2] ?? 0;
      const kind = ss.slice(1).map((s, i) => at((s + ss[i]) / 2)?.kind ?? RAMP);
      found.push({ line, ss, o: { ...line, pts: p3, kind } });
    }
  }
  const all = land ? settle(found.map((f) => f.o), land) : found.map((f) => f.o);
  found.forEach(({ line, ss }, n) => { for (const [a, b, up] of land ? steps(all[n], land) : [[0, ss.length - 1, true]]) { (up ? own : low).push({ ...all[n], pts: all[n].pts.slice(a, b + 1), kind: all[n].kind.slice(a, b) }); (up ? cuts : lows).get(line).push([ss[a], ss[b]]); } });
  const without = (line, cut, out) => {
    if (!cut?.length) { out.push(line); return; }
    const { pts } = line, sum = lengths(pts), L = sum[sum.length - 1], piece = (a, b) => { const p = pointAt(pts, sum, a), q = pointAt(pts, sum, b), mid = pts.filter((_, i) => sum[i] > a + 0.05 && sum[i] < b - 0.05).map((c) => [c[0], c[1]]); return [[p.x, p.z], ...mid, [q.x, q.z]]; };
    let from = 0;
    for (const [a, b] of [...cut, [L, L]]) { if (a - from > 0.5) out.push({ ...line, pts: piece(from, a) }); from = b; }
  };
  const flat = [], rest = []; for (const line of lines) { without(line, cuts.get(line), flat); without(line, cuts.has(line) && [...cuts.get(line), ...lows.get(line)].sort((a, b) => a[0] - b[0]), rest); }
  return { flat, own, low, rest };
}
/** A stretch in pieces, [first point, last point, has it a surface of its own?]: bridges, tunnels and whatever is higher or lower than a step, until it comes down to half of one. */
function steps(o, land) {
  const n = o.pts.length, h = o.width / 2, off = o.pts.map((p, i) => { const a = o.pts[Math.max(0, i - 1)], b = o.pts[Math.min(n - 1, i + 1)], l = far(a, b) || 1, nx = -(b[1] - a[1]) / l, nz = (b[0] - a[0]) / l; return Math.max(...[-h, 0, h].map((w) => Math.abs(p[2] + w * (p[3] || 0) - high(land, p[0] + nx * w, p[1] + nz * w)))); });
  const up = o.kind.map((k, i) => k !== RAMP || Math.max(off[i], off[i + 1]) > STEP);
  for (const [from, to, d] of [[1, n - 1, 1], [n - 3, -1, -1]]) for (let i = from; i !== to; i += d) if (!up[i] && up[i - d] && Math.max(off[i], off[i + 1]) > STEP / 2) up[i] = true;
  const out = []; up.forEach((u, i) => { const last = out[out.length - 1]; if (last && last[2] === u) last[1] = i + 1; else out.push([i, i + 1, u]); });
  // a few metres between two of them are not worth coming down for
  const joined = []; out.forEach(([a, b, u], i) => { const last = joined[joined.length - 1], short = !u && i > 0 && i < out.length - 1 && o.pts.slice(a + 1, b + 1).reduce((s, p, k) => s + far(p, o.pts[a + k]), 0) < 15; if (last && (short || last[2] === u)) last[1] = b; else joined.push([a, b, u]); });
  return joined;
}

/** Where stretches run on from one to the next, and which way they point there. */
function joints(own) {
  const ends = new Map(), key = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)}`;
  own.forEach((o, n) => { for (const e of [0, 1]) { const p = e ? o.pts[o.pts.length - 1] : o.pts[0], q = e ? o.pts[o.pts.length - 2] : o.pts[1], l = far(p, q) || 1, k = key(p); if (!ends.has(k)) ends.set(k, []); ends.get(k).push({ n, e, out: [(p[0] - q[0]) / l, (p[1] - q[1]) / l], y: p[2] }); } });
  return (n, e) => {
    const o = own[n], p = e ? o.pts[o.pts.length - 1] : o.pts[0], all = ends.get(key(p)) || [], me = all.find((q) => q.n === n && q.e === e); let best = null, least = -0.8;
    for (const q of all) { if (q.n === n || Math.abs(q.y - me.y) > 0.6) continue; const d = q.out[0] * me.out[0] + q.out[1] * me.out[1]; if (d < least) { least = d; best = q; } }
    return best && { ...best, way: [me.out[0] - best.out[0], me.out[1] - best.out[1]] };
  };
}

/**
 * A stretch that begins or ends on the land lies there exactly as the land does, also when that leans to one side, and straightens within LEAN metres.
 * Without that a wheel in the lane finds a step of some centimetres where the middle has none. Every point gets a fourth number: how much the road rises for
 * each metre to its right. services/pipeline/spikes/road_heights/ride.py reckons with the same.
 */
const LEAN = 40;
export function settle(own, land) {
  const next = joints(own), near = net(); for (const o of own) for (let i = 1; i < o.pts.length; i++) near.add(o.pts[i - 1], o.pts[i], [o, i], o.width / 2);
  /** How high it is there without the stretch `me`: on another one if that lies there, else on the land. */
  const under = (me, x, z, y) => {
    let best = null, least = 1; for (const [o, i] of near.at(x, z)) { if (o === me) continue; const a = o.pts[i - 1], b = o.pts[i], ux = b[0] - a[0], uz = b[1] - a[1], t = clamp(((x - a[0]) * ux + (z - a[1]) * uz) / (ux * ux + uz * uz || 1), 0, 1), d = Math.hypot(a[0] + ux * t - x, a[1] + uz * t - z) / (o.width / 2), h = a[2] + (b[2] - a[2]) * t; if (d < least && Math.abs(h - y) < 0.3) { least = d; best = h; } }
    return best ?? high(land, x, z);
  };
  const out = own.map((o, n) => {
    const { pts } = o, sum = lengths(pts), last = pts.length - 1, L = sum[last], add = pts.map(() => [0, 0]);
    for (const e of [0, 1]) {
      const i = e ? last : 0, p = pts[i], a = pts[e ? last - 1 : 0], b = pts[e ? last : 1], l = far(a, b), w = o.width / 4, on = next(n, e), back = on && next(on.n, on.e); if (!(l > 0)) continue;
      // two that run on into each other meet halfway; a third one that begins there ends on them like any other street
      if (back && back.n === n && back.e === e) { const mid = (on.y - p[2]) / 2, reach = Math.min(LEAN, L); if (Math.abs(mid) > 0.002) add.forEach((q, j) => { q[0] += mid * smooth(1 - (e ? L - sum[j] : sum[j]) / reach); }); continue; }
      if ( Math.abs(p[2] - under(o, p[0], p[1], p[2])) > 0.3) continue;
      const nx = (-(b[1] - a[1]) / l) * w, nz = ((b[0] - a[0]) / l) * w, left = under(o, p[0] - nx, p[1] - nz, p[2]), right = under(o, p[0] + nx, p[1] + nz, p[2]), mid = (left + right) / 2 - p[2], tilt = (right - left) / (2 * w), reach = Math.min(LEAN, L);
      add.forEach((q, j) => { const f = smooth(1 - (e ? L - sum[j] : sum[j]) / reach); q[0] += f * mid; q[1] += f * tilt; });
    }
    return { ...o, pts: pts.map((p, j) => [p[0], p[1], p[2] + add[j][0], add[j][1]]) };
  });
  return out;
}

/** Points of a stretch with what lies beside them: along, half the width, to the right, the land below. */
function stations(o, next, land) {
  const sum = lengths(o.pts), n = o.pts.length, h = o.width / 2, st = [];
  for (let i = 0; i < n; i++) {
    const p = o.pts[i], a = o.pts[Math.max(0, i - 1)], b = o.pts[Math.min(n - 1, i + 1)], u = [p[0] - a[0], p[1] - a[1]], v = [b[0] - p[0], b[1] - p[1]], lu = Math.hypot(...u), lv = Math.hypot(...v);
    let d = [(lu ? u[0] / lu : 0) + (lv ? v[0] / lv : 0), (lu ? u[1] / lu : 0) + (lv ? v[1] / lv : 0)]; const j = i === 0 ? next[0] : i === n - 1 ? next[1] : null; if (j) d = i ? j.way : [-j.way[0], -j.way[1]];
    const l = Math.hypot(...d) || 1; d = [d[0] / l, d[1] / l]; const one = lu ? [u[0] / lu, u[1] / lu] : [v[0] / lv, v[1] / lv], wide = Math.min(1.6, 1 / Math.max(0.4, d[0] * one[0] + d[1] * one[1]));
    const rise = (b[2] - a[2]) / (far(a, b) || 1), nx = -d[1] * wide, nz = d[0] * wide;
    st.push({ s: sum[i], x: p[0], z: p[1], y: p[2], tilt: p[3] || 0, dx: d[0], dz: d[1], nx, nz, rise, g: high(land, p[0], p[1]), side: [-1, 1].map((k) => high(land, p[0] + k * nx * (h + RIM), p[1] + k * nz * (h + RIM))) });
  }
  return st;
}
const beside = (q, w) => [q.x + q.nx * w, q.z + q.nz * w];

/** What a wall is made of, for the shader in ground_glsl.js. */
export const STUFF = { wall: 0, below: 1, pillar: 2, inside: 3, light: 4, white: 5, cable: 6 };

/**
 * -> {road: {attributes, index} for the material of the road, wall: {attributes, index} for concrete,
 *     holes: areas that the flat ground must leave open, places: lamps on bridges}
 */
export function raise(own, flat, land, origin = null) {
  const R = { position: [], aLine: [], aKind: [], aEnds: [], aUp: [] }, RI = [], W = { position: [], normal: [], aWall: [], aUp: [] }, WI = [], holes = [], places = [];
  const next = joints(own), all = own.map((o, n) => ({ ...o, n, h: o.width / 2, next: [next(n, 0), next(n, 1)] }));
  for (const o of all) o.st = stations(o, o.next, land);
  // stretches that run on from each other are one bridge: the same depth of girder, the same distance between pillars
  const root = all.map((_, i) => i), find = (i) => (root[i] === i ? i : (root[i] = find(root[i])));
  for (const o of all) for (const j of o.next) if (j) root[find(o.n)] = find(j.n);
  const tall = new Map(); for (const o of all) for (const q of o.st) { const r = find(o.n); tall.set(r, Math.max(tall.get(r) || 0, q.y - q.g)); }
  for (const o of all) { const c = tall.get(find(o.n)); o.slab = c < 14 ? 1.2 : c < 28 ? 1.9 : 3.2; o.span = c < 14 ? 28 : c < 28 ? 40 : 66; }
  const special = handmade(all, origin);
  const streets = net(), upper = net();
  for (const l of flat) for (let i = 1; i < l.pts.length; i++) streets.add(l.pts[i - 1], l.pts[i], [l.pts[i - 1], l.pts[i], (l.width || 6) / 2], (l.width || 6) / 2 + 3);
  for (const o of all) for (let i = 1; i < o.pts.length; i++) upper.add(o.pts[i - 1], o.pts[i], [o, i], o.h + 3);
  const off = (x, z, a, b) => { const ux = b[0] - a[0], uz = b[1] - a[1], n = ux * ux + uz * uz || 1, t = clamp(((x - a[0]) * ux + (z - a[1]) * uz) / n, 0, 1); return [Math.hypot(a[0] + ux * t - x, a[1] + uz * t - z), t]; };
  /** Is another stretch of about the same height here? */
  const shared = (o, x, z, y) => upper.at(x, z).some(([q, i]) => { if (q === o) return false; const [d, t] = off(x, z, q.pts[i - 1], q.pts[i]); return d < q.h - 0.05 && Math.abs(q.pts[i - 1][2] + (q.pts[i][2] - q.pts[i - 1][2]) * t - y) < 1; });
  const street = (x, z, more = 0) => streets.at(x, z).some(([a, b, w]) => off(x, z, a, b)[0] < w + more);

  /** Four corners in order, seen from outside; y counts from the road there. */
  const face = (c, normal, stuff, uv, seed) => {
    const k = W.position.length / 3; c.forEach(([x, y, z, up], i) => { W.position.push(x, y, z); W.normal.push(...normal); W.aWall.push(uv[i][0], uv[i][1], stuff, seed); W.aUp.push(up, 0, 0); });
    const [a, b, d] = [c[0], c[1], c[2]], u = [b[0] - a[0], b[1] + b[3] - a[1] - a[3], b[2] - a[2]], v = [d[0] - a[0], d[1] + d[3] - a[1] - a[3], d[2] - a[2]];
    const turn = (u[1] * v[2] - u[2] * v[1]) * normal[0] + (u[2] * v[0] - u[0] * v[2]) * normal[1] + (u[0] * v[1] - u[1] * v[0]) * normal[2];
    if (turn >= 0) WI.push(k, k + 1, k + 2, k, k + 2, k + 3); else WI.push(k, k + 2, k + 1, k, k + 3, k + 2);
  };
  /** An upright box, narrower at the top by `taper`. d: its long side */
  const post = (x, z, d, hu, hv, y0, y1, up, seed, stuff = STUFF.pillar, taper = 1, lid = false) => {
    const n = [-d[1], d[0]], at = (u, v, y, k) => [x + d[0] * hu * u * k + n[0] * hv * v * k, y, z + d[1] * hu * u * k + n[1] * hv * v * k, up], ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    ring.forEach((a, i) => { const b = ring[(i + 1) % 4], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], w = Math.abs(a[0] - b[0]) * hu + Math.abs(a[1] - b[1]) * hv; face([at(...a, y0, 1), at(...b, y0, 1), at(...b, y1, taper), at(...a, y1, taper)], [d[0] * m[0] + n[0] * m[1], 0, d[1] * m[0] + n[1] * m[1]], stuff, [[0, y0], [w, y0], [w, y1], [0, y1]], seed); });
    if (lid) face(ring.map((a) => at(...a, y1, taper)), [0, 1, 0], stuff, ring.map((a) => [a[0] * hu, a[1] * hv]), seed);
  };
  const column = (x, z, r, y0, y1, up, seed) => {
    const N = 14; for (let i = 0; i < N; i++) { const a = (i / N) * 2 * Math.PI, b = ((i + 1) / N) * 2 * Math.PI, k = W.position.length / 3; for (const [t, y] of [[a, y0], [b, y0], [b, y1], [a, y1]]) { W.position.push(x + Math.cos(t) * r, y, z + Math.sin(t) * r); W.normal.push(Math.cos(t), 0, Math.sin(t)); W.aWall.push(t * r, y, STUFF.pillar, seed); W.aUp.push(up, 0, 0); } WI.push(k, k + 2, k + 1, k, k + 3, k + 2); }
  };

  for (const o of all) {
    const { st, h, slab } = o, L = st[st.length - 1].s, seed = Math.abs(Math.sin(st[0].x * 12.9898 + st[0].z * 78.233) * 43758.5453) % 1, first = R.position.length / 3;
    // --- the road itself
    for (const q of st) for (const k of [-1, 1]) { const [x, z] = beside(q, k * h); R.position.push(x, 0, z); R.aLine.push(q.s, k * h, h, L); R.aKind.push(Math.max(1, Math.round(o.lanes || o.width / 3.5)), o.oneway ? 1 : 0, o.cls, seed); R.aEnds.push(-1, 0); R.aUp.push(q.y + k * h * q.tilt, q.dx * q.rise, q.dz * q.rise); }
    for (let i = 1; i < st.length; i++) { const k = first + i * 2 - 2; RI.push(k, k + 1, k + 2, k + 2, k + 1, k + 3); }
    // --- its sides, edge by edge
    const open = o.kind.map((k, i) => k === BRIDGE && Math.min(st[i].y - st[i].g, st[i + 1].y - st[i + 1].g) > OPEN);
    let since = o.span / 2;
    for (let i = 0; i + 1 < st.length; i++) {
      const p = st[i], q = st[i + 1], kind = o.kind[i], mx = (p.x + q.x) / 2, mz = (p.z + q.z) / 2, my = (p.y + q.y) / 2, nx = (p.nx + q.nx) / 2, nz = (p.nz + q.nz) / 2;
      if (kind !== TUNNEL && Math.min(p.y - p.g, q.y - q.g, ...p.side.map((g) => p.y - g), ...q.side.map((g) => q.y - g)) < 0.5) holes.push([beside(p, -h - RIM), beside(p, h + RIM), beside(q, h + RIM), beside(q, -h - RIM)]);
      for (const k of [-1, 1]) {
        const py = p.y + k * h * p.tilt, qy = q.y + k * h * q.tilt, inn = [-nx * k, 0, -nz * k], out = [nx * k, 0, nz * k], s = k < 0 ? 0 : 1, A = beside(p, k * h), B = beside(q, k * h), C = beside(p, k * (h + RIM)), D = beside(q, k * (h + RIM)), uv = (a, b, c, d) => [[p.s, a], [q.s, b], [q.s, c], [p.s, d]];
        if (kind === TUNNEL) { face([[A[0], -0.02, A[1], py], [B[0], -0.02, B[1], qy], [B[0], ROOM, B[1], qy], [A[0], ROOM, A[1], py]], inn, STUFF.inside, uv(0, 0, ROOM, ROOM), seed); continue; }
        const x = mx + nx * k * (h + RIM / 2), z = mz + nz * k * (h + RIM / 2), gm = (p.side[s] + q.side[s]) / 2;
        if (shared(o, x, z, my) || (Math.abs(my - gm) < 0.35 && street(x, z))) continue;
        const rail = (y, g) => { const u = y - g, over = kind === BRIDGE && u > 1 ? 0.95 : 0.15 + 0.8 * smooth((Math.abs(u) - 0.3) / 0.5); return Math.max(y, g) + over - y; };
        const tp = rail(py, p.side[s]), tq = rail(qy, q.side[s]), low = (y, g) => (open[i] ? -slab : Math.min(0, g - y) - 0.5), bp = low(py, p.side[s]), bq = low(qy, q.side[s]);
        face([[A[0], -0.02, A[1], py], [B[0], -0.02, B[1], qy], [B[0], tq, B[1], qy], [A[0], tp, A[1], py]], inn, STUFF.wall, uv(0, 0, tq, tp), seed);
        face([[A[0], tp, A[1], py], [B[0], tq, B[1], qy], [D[0], tq, D[1], qy], [C[0], tp, C[1], py]], [0, 1, 0], STUFF.wall, uv(tp, tq, tq + RIM, tp + RIM), seed);
        face([[C[0], bp, C[1], py], [D[0], bq, D[1], qy], [D[0], tq, D[1], qy], [C[0], tp, C[1], py]], out, STUFF.wall, uv(bp - tp, bq - tq, 0, 0), seed + 1);
      }
      const across = (a, w0, w1, y0, y1, normal, stuff) => { const [e, f] = [beside(a, w0), beside(a, w1)]; face([[e[0], y0, e[1], a.y], [f[0], y0, f[1], a.y], [f[0], y1, f[1], a.y], [e[0], y1, e[1], a.y]], normal, stuff, [[w0, y0], [w1, y0], [w1, y1], [w0, y1]], seed); };
      if (open[i]) {
        const [a, b, c, d] = [beside(p, -h - RIM), beside(p, h + RIM), beside(q, h + RIM), beside(q, -h - RIM)];
        face([[a[0], -slab, a[1], p.y], [b[0], -slab, b[1], p.y], [c[0], -slab, c[1], q.y], [d[0], -slab, d[1], q.y]], [0, -1, 0], STUFF.below, [[p.s, -h], [p.s, h], [q.s, h], [q.s, -h]], seed);
        // where the bridge leaves its bank: a wall below the deck
        const bank = (e, m) => across(e, -h - RIM, h + RIM, Math.min(e.g, ...e.side) - e.y - 1, -slab, [e.dx * m, 0, e.dz * m], STUFF.wall);
        if (i === 0 ? !o.next[0] || p.y - p.g < OPEN + 0.5 : !open[i - 1]) bank(p, 1);
        if (i + 2 === st.length ? !o.next[1] || q.y - q.g < OPEN + 0.5 : !open[i + 1]) bank(q, -1);
        // pillars
        since += q.s - p.s;
        if (since > o.span && !o.hung) { if (support(o, p, q, seed)) since = 0; else if (since > o.span * 1.7) since = o.span * 0.9; }
      }
      if (kind === TUNNEL) {
        const [a, b, c, d] = [beside(p, -h), beside(p, h), beside(q, h), beside(q, -h)];
        face([[a[0], ROOM, a[1], p.y], [b[0], ROOM, b[1], p.y], [c[0], ROOM, c[1], q.y], [d[0], ROOM, d[1], q.y]], [0, -1, 0], STUFF.inside, [[p.s, 9], [p.s, 9], [q.s, 9], [q.s, 9]], seed);
        for (const w of h > 5 ? [-h * 0.55, h * 0.55] : [0]) { const e = [beside(p, w - 0.12), beside(p, w + 0.12), beside(q, w + 0.12), beside(q, w - 0.12)]; face(e.map((v, m) => [v[0], ROOM - 0.06, v[1], m < 2 ? p.y : q.y]), [0, -1, 0], STUFF.light, [[p.s, 0], [p.s, 0], [q.s, 0], [q.s, 0]], seed); }
        // the wall over its mouth
        const mouth = (e, m) => across(e, -h - RIM, h + RIM, ROOM, Math.max(ROOM + 0.4, Math.max(e.g, ...e.side) - e.y + 0.95), [e.dx * m, 0, e.dz * m], STUFF.wall);
        if (i === 0 ? !o.next[0] || kindBeyond(o.next[0]) !== TUNNEL : o.kind[i - 1] !== TUNNEL) mouth(p, -1);
        if (i + 2 === st.length ? !o.next[1] || kindBeyond(o.next[1]) !== TUNNEL : o.kind[i + 1] !== TUNNEL) mouth(q, 1);
      }
    }
    // --- lamps on a long bridge, on the right side
    if (o.cls <= 5 || o.cls === 9 || o.cls === 10) for (let i = 1, s = 12; i < st.length; i++) while (st[i].s >= s) {
      const a = st[i - 1], b = st[i], f = (s - a.s) / (b.s - a.s || 1), y = a.y + (b.y - a.y) * f, g = a.g + (b.g - a.g) * f; s += 34;
      if (o.kind[i - 1] === TUNNEL || y - g < OPEN) continue;
      const x = a.x + (b.x - a.x) * f + a.nx * (h + RIM / 2), z = a.z + (b.z - a.z) * f + a.nz * (h + RIM / 2); if (shared(o, x, z, y)) continue;
      places.push({ k: 'lamp', x, z, y, h: (Math.atan2(a.dx, -a.dz) * 180) / Math.PI, arms: 1, high: 9.5, deck: true });
    }
  }
  function kindBeyond(j) { const o = all[j.n]; return j.e ? o.kind[o.kind.length - 1] : o.kind[0]; }
  /** Pillars under the middle of an edge, if they stand in nobody's way. */
  function support(o, p, q, seed) {
    const x = (p.x + q.x) / 2, z = (p.z + q.z) / 2, y = (p.y + q.y) / 2, n = [p.nx, p.nz], d = [p.dx, p.dz], { h, slab } = o, g = high(land, x, z), c = y - slab - g; if (c < 1.2) return true;
    const free = (a, b, m) => !street(a, b, m) && !upper.at(a, b).some(([r, i]) => { if (r === o) return false; const [e, t] = off(a, b, r.pts[i - 1], r.pts[i]); return e < r.h + m && r.pts[i - 1][2] + (r.pts[i][2] - r.pts[i - 1][2]) * t < y - 2; });
    const down = (a, b) => high(land, a, b) - y - 0.6;
    if (c > 22) { const w = Math.min(h * 0.62, 4.5), t = 1.3 + c / 45; if (!free(x, z, w)) return false; post(x, z, n, w, t, down(x, z), -slab, y, seed, STUFF.pillar, 0.86); return true; }
    const feet = h > 4.6 ? [-h * 0.55, h * 0.55] : [0], r = clamp(0.55 + h * 0.035 + c * 0.01, 0.6, 1.1); if (feet.some((w) => !free(x + n[0] * w, z + n[1] * w, r + 0.5))) return false;
    for (const w of feet) column(x + n[0] * w, z + n[1] * w, r, down(x + n[0] * w, z + n[1] * w), -slab - 1, y, seed);
    post(x, z, n, h * 0.92, r * 1.1, -slab - 1.1, -slab + 0.02, y, seed, STUFF.pillar, 1);
    const u = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x + n[0] * h * 0.92 * a + d[0] * r * 1.1 * b, -slab - 1.1, z + n[1] * h * 0.92 * a + d[1] * r * 1.1 * b, y]); face(u, [0, -1, 0], STUFF.below, u.map((v) => [v[0], v[2]]), seed);
    return true;
  }
  for (const b of special) hang(b, land, { face, post }, STUFF);
  const F = (a, n) => [new Float32Array(a), n];
  return {
    road: { attributes: { position: F(R.position, 3), aLine: F(R.aLine, 4), aKind: F(R.aKind, 4), aEnds: F(R.aEnds, 2), aUp: F(R.aUp, 3) }, index: new Uint32Array(RI) },
    wall: { attributes: { position: F(W.position, 3), normal: F(W.normal, 3), aWall: F(W.aWall, 4), aUp: F(W.aUp, 3) }, index: new Uint32Array(WI) }, holes, places,
  };
}

/**
 * The streets for the flat plan. All of them are in it, so that kerbs, corners and the ground between two carriageways are found as if the land were level.
 * raise() cuts away what lies in the way of a stretch. `high`: only there so that lanes run on, the ground below knows nothing of it.
 */
export function grounds(flat, own, land) {
  const out = flat.slice();
  for (const { kind, pts, ...o } of own) {
    const up = pts.map((p) => p[2] - high(land, p[0], p[1])), free = kind.map((k, i) => k === TUNNEL || (k === BRIDGE && Math.min(up[i], up[i + 1]) > OPEN));
    for (let i = 0, j; i < free.length; i = j) { j = i; while (j < free.length && free[j] === free[i]) j++; out.push({ ...o, bridge: true, high: free[i], pts: pts.slice(i, j + 1).map((p) => [p[0], p[1]]) }); }
  }
  return out;
}

/** m: where the road that a car is on goes on and one of another class begins at the same place, the car keeps to its own, as if the other were so much further away. */
const OTHER = 0.3;
/**
 * What a car can stand on. -> fn(x, z, was, heading): height and slope along the heading (radians, clockwise from north). was: what it stood on a moment ago, or only its height, or null
 * flat: the streets on the land. Where a ramp rises beside a street, the map lets one lie over the other, and the car keeps to the one whose middle is nearer,
 * and a little to the one it is on (HOLD).
 */
export function floors(own, land, flat = []) {
  const near = net(), below = net();
  for (const o of own) for (let i = 1; i < o.pts.length; i++) near.add(o.pts[i - 1], o.pts[i], [o, i], o.width / 2 + 1);
  // where a raised road bends, or goes on in the next piece, there is a wedge on the outside that lies beside both pieces: it belongs to the road too
  const place = (p) => `${Math.round(p[0] * 2)},${Math.round(p[1] * 2)},${Math.round(p[2])}`, ends = new Map(); for (const o of own) for (const p of [o.pts[0], o.pts.at(-1)]) ends.set(place(p), (ends.get(place(p)) || 0) + 1);
  const goes = (o, k) => (k > 0 && k < o.pts.length - 1) || ends.get(place(o.pts[k])) > 1;
  if (own.length) for (const l of flat) for (let i = 1; i < l.pts.length; i++) below.add(l.pts[i - 1], l.pts[i], [l.pts[i - 1], l.pts[i], (l.width || 6) / 2, i === 1, i === l.pts.length - 1], (l.width || 6) / 2);
  /** How far from the middle of a street on the land that runs this way, in halves of its width. */
  const aside = (x, z, heading) => {
    let least = Infinity; const hx = Math.sin(heading), hz = -Math.cos(heading);
    for (const [a, b, h, first, last] of below.at(x, z)) { const ux = b[0] - a[0], uz = b[1] - a[1], l = Math.hypot(ux, uz) || 1, s = ((x - a[0]) * ux + (z - a[1]) * uz) / l; if (Math.abs(hx * ux + hz * uz) < 0.8 * l || (first && s < -0.1) || (last && s > l + 0.1)) continue; const t = clamp(s / l, 0, 1); least = Math.min(least, Math.hypot(a[0] + ux * t - x, a[1] + uz * t - z) / h); }
    return least;
  };
  return (x, z, was = null, heading = null) => {
    const g = high(land, x, z), all = [], piece = new Map(); let covered = false;
    for (const [o, i] of near.at(x, z)) {
      const a = o.pts[i - 1], b = o.pts[i], ux = b[0] - a[0], uz = b[1] - a[1], l = Math.hypot(ux, uz) || 1, t = ((x - a[0]) * ux + (z - a[1]) * uz) / (l * l), beyond = Math.max(0, -t, t - 1) * l;
      const right = ((z - a[1]) * ux - (x - a[0]) * uz) / l; if (Math.abs(right) > o.width / 2 + 0.4 || (beyond > 0.6 && (Math.hypot(beyond, right) > o.width / 2 + 0.4 || !goes(o, t < 0 ? i - 1 : i)))) continue;
      const over = Math.min(beyond, 0.6);
      // one piece of each stretch, the one that lies here: where two meet, the end of the last one must not count for half a metre more
      const last = piece.get(o); if (!last || over < last.over) piece.set(o, { i, a, b, ux, uz, l, t, over, right });
    }
    for (const [o, { i, a, b, ux, uz, l, t, over, right }] of piece) {
      const tilt = (a[3] || 0) + ((b[3] || 0) - (a[3] || 0)) * clamp(t, 0, 1), y = a[2] + (b[2] - a[2]) * clamp(t, 0, 1) + (over && ((t < 0 && i === 1) || (t > 1 && i === o.pts.length - 1)) ? over * onward(o.pts, t > 1) : 0) + right * tilt, kind = o.kind[i - 1], turn = heading === null ? 0 : Math.abs((Math.sin(heading) * ux - Math.cos(heading) * uz) / l);
      if (kind !== TUNNEL && y - g < 0.5) covered = true;
      all.push({ y, on: o, kind, along: turn, off: (heading !== null && turn < 0.8 ? 1.5 : Math.abs(right) / (o.width / 2)) + over, over });
    }
    if (all.length) { const off = heading === null ? Infinity : aside(x, z, heading); if (!covered || off < 1) all.push({ y: g, on: null, kind: RAMP, along: 0.8, off: Math.min(1.2, off) }); } else all.push({ y: g, on: null, kind: RAMP });
    let best = all[0], least = Infinity;
    for (const c of all) { const cost = all.length < 2 ? 0 : was !== null ? Math.abs(c.y - (was.y ?? was)) + 0.6 * c.off - (was.on === c.on && !c.over && (c.on || c.off < 1) ? HOLD : 0) + (was.on && c.on && was.on.cls !== c.on.cls ? OTHER : 0) : heading === null ? (c.on ? 1 : 0) : c.off - c.along; if (cost < least) { least = cost; best = c; } }
    return best;
  };
}
