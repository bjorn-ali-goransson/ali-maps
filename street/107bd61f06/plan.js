/**
 * The plan: from street lines to everything on and beside the road.
 *
 *   plan({ lines, houses, centre: [x, z], radius, origin }) ->
 *     { road, base, kerb, land, map, places, links, nodes, stats }
 *
 * Plain JavaScript, no DOM, no three.js: it runs in a worker, in Node and in
 * the phone app. The same place always comes out the same, wherever the car is.
 *
 * Space: metres. x east, z SOUTH. Headings in degrees clockwise from north.
 *
 * How it works: (1) lines become a network of edges between nodes. (2) Every
 * corner between two arms of a node gets a circle that touches both kerbs.
 * (3) Road edges and corner circles are drawn into a grid of exact distances to
 * the edge of the road. (4) The kerb is the zero line of that grid. On straight
 * and on circular kerbs the line through the grid is exact, so kerbs come out
 * straight and round however the roads lie.
 */
import earcut from './earcut.js';

const CELL = 0.5, MAP = 1024, FAR = 8.4;
const KERB = 0.15, HIGH = 0.15;                       // width and height of the kerb
const RAD = Math.PI / 180;
const { abs, min, max, floor, ceil, round, sqrt, atan2, sin, cos, tan } = Math;
const hypot = (x, z) => sqrt(x * x + z * z);            // Math.hypot is ten times slower
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

// 0 motorway .. 4 tertiary, 5 unclassified, 6 residential, 7 living street, 8 service, 9..13 links of 0..4, 14 other
const isLink = (c) => c >= 9 && c <= 13;
const rank = (c) => (isLink(c) ? c - 9 + 0.5 : c === 14 ? 8 : c);
const big = (c) => c <= 4 || isLink(c);
const WEAR = [255, 245, 230, 210, 185, 135, 105, 80, 70, 215, 205, 190, 175, 155, 70];

/** 0..1 from whole numbers, the same on every machine. */
function hash(a, b, c = 0) {
  let h = Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b) ^ Math.imul((c | 0) + 0x165667b1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
const textHash = (s) => { let h = 7; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; };
const headingOf = (dx, dz) => (atan2(dx, -dz) / RAD + 360) % 360;
const turnOf = (a, b) => { const d = ((b - a) % 360 + 360) % 360; return d > 180 ? d - 360 : d; };   // right is positive

// --- lines that know their length ---------------------------------------------
function measure(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return cum;
}
/** Point and direction at t metres along; also a little before and after the ends. */
function at(l, t) {
  const { pts, cum } = l; let i = 1;
  while (i < cum.length - 1 && cum[i] < t) i++;
  const d = cum[i] - cum[i - 1] || 1, dx = (pts[i][0] - pts[i - 1][0]) / d, dz = (pts[i][1] - pts[i - 1][1]) / d, u = t - cum[i - 1];
  return { x: pts[i - 1][0] + dx * u, z: pts[i - 1][1] + dz * u, dx, dz };
}
/** Nearest point of a line: metres along, metres across (right positive), distance. */
function project(l, x, z) {
  const { pts, cum } = l; let best = 1e9, t = 0, across = 0;
  for (let i = 1; i < pts.length; i++) {
    const ax = pts[i - 1][0], az = pts[i - 1][1], d = cum[i] - cum[i - 1]; if (!d) continue;
    const dx = (pts[i][0] - ax) / d, dz = (pts[i][1] - az) / d, u = clamp((x - ax) * dx + (z - az) * dz, 0, d);
    const ex = x - ax - dx * u, ez = z - az - dz * u, r = hypot(ex, ez);
    if (r < best) { best = r; t = cum[i - 1] + u; across = ex * -dz + ez * dx >= 0 ? r : -r; }
  }
  return { d: best, t, across };
}
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop(); let far = tol, at = -1;
    const ax = pts[a][0], az = pts[a][1], dx = pts[b][0] - ax, dz = pts[b][1] - az, l = hypot(dx, dz);
    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0] - ax, pz = pts[i][1] - az, u = l ? clamp((px * dx + pz * dz) / (l * l), 0, 1) : 0, d = hypot(px - dx * u, pz - dz * u);
      if (d > far) { far = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
/** Small bends become arcs that stay within `off` metres of the corner. Real corners stay. */
function rounded(pts, hw, off = 0.4) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [ax, az] = pts[i - 1], [x, z] = pts[i], [bx, bz] = pts[i + 1], la = hypot(x - ax, z - az), lb = hypot(bx - x, bz - z);
    const ux = (x - ax) / la, uz = (z - az) / la, vx = (bx - x) / lb, vz = (bz - z) / lb, phi = abs(atan2(ux * vz - uz * vx, ux * vx + uz * vz));
    const t = min(off / tan(phi / 4 + 1e-9), 0.46 * la, 0.46 * lb), r = t / tan(phi / 2 + 1e-9);
    if (phi < 0.012 || phi > 1 || r < hw * 1.2) { out.push(pts[i]); continue; }
    const n = max(2, ceil(phi / 0.07)), side = ux * vz - uz * vx > 0 ? 1 : -1, sx = x - ux * t, sz = z - uz * t;
    for (let k = 0; k <= n; k++) {                      // along the circle that touches both pieces
      const w = phi * k / n;
      out.push([sx + ux * r * sin(w) - side * uz * r * (1 - cos(w)), sz + uz * r * sin(w) + side * ux * r * (1 - cos(w))]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// === 1. the network ============================================================
function network(lines, seed) {
  const key = (p) => `${round(p[0] * 20)},${round(p[1] * 20)}`;
  const L = [];
  for (const l of lines) {
    const p = []; for (const q of l.pts) if (Number.isFinite(q[0] + q[1]) && (!p.length || hypot(q[0] - p[p.length - 1][0], q[1] - p[p.length - 1][1]) > 0.06)) p.push([q[0], q[1]]);
    if (p.length > 1) L.push({ ...l, pts: p });
  }
  // lines that end on another one, or cross it, without a common point
  const uses = new Map(), use = (p) => uses.set(key(p), (uses.get(key(p)) || 0) + 1);
  for (const l of L) l.pts.forEach(use);
  const B = 80, cells = new Map(), segs = [];
  L.forEach((l, li) => { for (let i = 1; i < l.pts.length; i++) {
    const a = l.pts[i - 1], b = l.pts[i], s = { li, i, a, b, add: null }; segs.push(s);
    for (let cx = floor((min(a[0], b[0]) - 1) / B); cx <= floor((max(a[0], b[0]) + 1) / B); cx++) for (let cz = floor((min(a[1], b[1]) - 1) / B); cz <= floor((max(a[1], b[1]) + 1) / B); cz++) {
      const k = cx * 100003 + cz; let c = cells.get(k); if (!c) cells.set(k, c = []); c.push(s);
    }
  } });
  const insert = (s, p) => { (s.add ||= []).push(p); use(p); }, over = new Set();
  for (const l of L) for (const e of [0, l.pts.length - 1]) {
    const p = l.pts[e]; if (uses.get(key(p)) > 1) continue;
    let best = 0.7, to = null, foot;
    for (const s of cells.get(floor(p[0] / B) * 100003 + floor(p[1] / B)) || []) {
      if (L[s.li] === l) continue;
      const dx = s.b[0] - s.a[0], dz = s.b[1] - s.a[1], u = clamp(((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dz) / (dx * dx + dz * dz), 0, 1), q = [s.a[0] + dx * u, s.a[1] + dz * u], d = hypot(q[0] - p[0], q[1] - p[1]);
      if (d < best) { best = d; to = s; foot = q; }
    }
    if (to) { l.pts[e][0] = foot[0]; l.pts[e][1] = foot[1]; use(foot); insert(to, foot); }
  }
  for (const c of cells.values()) for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) {
    const s = c[i], r = c[j]; if (s.li === r.li || L[s.li].bridge || L[r.li].bridge || L[s.li].tunnel || L[r.li].tunnel) continue;
    const ax = s.b[0] - s.a[0], az = s.b[1] - s.a[1], bx = r.b[0] - r.a[0], bz = r.b[1] - r.a[1], d = ax * bz - az * bx; if (abs(d) < 1e-9) continue;
    const u = ((r.a[0] - s.a[0]) * bz - (r.a[1] - s.a[1]) * bx) / d, v = ((r.a[0] - s.a[0]) * az - (r.a[1] - s.a[1]) * ax) / d, m = 0.3 / hypot(ax, az), n = 0.3 / hypot(bx, bz);
    if (u < m || u > 1 - m || v < n || v > 1 - n) continue;
    const p = [s.a[0] + ax * u, s.a[1] + az * u];
    if (!(s.add || []).some((q) => hypot(q[0] - p[0], q[1] - p[1]) < 0.3)) { insert(s, p); insert(r, p); over.add(key(p)); }      // no common point in the map: one of them is a bridge
  }
  for (const s of segs) if (s.add) { const { a } = s; s.add.sort((p, q) => hypot(p[0] - a[0], p[1] - a[1]) - hypot(q[0] - a[0], q[1] - a[1])); }
  const byLine = L.map(() => []); for (const s of segs) if (s.add) byLine[s.li].push(s);
  byLine.forEach((list, li) => { for (const s of list.sort((a, b) => b.i - a.i)) L[li].pts.splice(s.i, 0, ...s.add); });

  // pieces between nodes
  const nodes = [], nodeAt = new Map(), edges = [], known = new Set();
  const nodeFor = (p) => { const k = key(p); let n = nodeAt.get(k); if (!n) { n = { x: p[0], z: p[1], arms: [], over: over.has(k) }; nodeAt.set(k, n); nodes.push(n); } return n; };
  const addEdge = (l, pts) => {
    const a = nodeFor(pts[0]), b = nodeFor(pts[pts.length - 1]), cum = measure(pts), len = cum[cum.length - 1];
    if (len < 0.3 || (a === b && len < 25)) return;
    const mid = at({ pts, cum }, len / 2), k = `${round(mid.x)},${round(mid.z)},${round(len)}`;
    if (known.has(k)) return; known.add(k);             // the same piece twice, from two tiles
    const width = clamp(+l.width || 7, 3, 40), lanes = l.lanes || max(1, round(width / 3.5)) ;
    const e = { a, b, pts, cls: l.cls, oneway: !!l.oneway, hw: width / 2, lanes: l.oneway ? lanes : max(2, lanes), high: !!l.high, name: l.name || '', nameEn: l.nameEn || '', speed: l.speed || 0, dead: false };
    edges.push(e); a.arms.push({ e, end: 0, n: a }); b.arms.push({ e, end: 1, n: b });
  };
  for (const l of L) {
    let from = 0;
    for (let i = 1; i < l.pts.length; i++) {
      if (i < l.pts.length - 1 && uses.get(key(l.pts[i])) < 2) continue;
      // a real corner inside a line is a node too
      const p = simplify(l.pts.slice(from, i + 1), 0.2); let f = 0;
      for (let k = 1; k < p.length - 1; k++) {
        const t = turnOf(headingOf(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]), headingOf(p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]));
        if (abs(t) > 52) { addEdge(l, p.slice(f, k + 1)); f = k; }
      }
      addEdge(l, p.slice(f)); from = i;
    }
  }
  // stubs that only stick out of a junction
  for (const e of edges) if (e.cls >= 5 && (e.a.arms.length === 1) !== (e.b.arms.length === 1)) {
    const n = e.a.arms.length === 1 ? e.b : e.a; if (n.arms.length < 3 || measure(e.pts).pop() > 10) continue;
    e.dead = true; n.arms = n.arms.filter((a) => a.e !== e); (n === e.a ? e.b : e.a).arms = [];
  }
  // join what simply goes on
  const out = (a) => { const p = a.end ? a.e.pts[a.e.pts.length - 2] : a.e.pts[1]; return headingOf(p[0] - a.n.x, p[1] - a.n.z); };
  const flip = (e) => { e.pts.reverse(); [e.a, e.b] = [e.b, e.a]; for (const n of new Set([e.a, e.b])) for (const x of n.arms) if (x.e === e) x.end = 1 - x.end; };
  for (const n of nodes) {
    if (n.arms.length !== 2) continue;
    const [p, q] = n.arms, e = p.e, f = q.e;
    if (e.dead || f.dead || e === f || e.high !== f.high || e.cls !== f.cls || e.oneway !== f.oneway || e.hw !== f.hw || (e.name && f.name && e.name !== f.name) || (e.oneway && p.end === q.end)) continue;
    if (abs(turnOf(out(p), out(q))) < 128) continue;
    if (p.end === q.end) flip(f);
    const [first, second] = p.end === 1 ? [e, f] : [f, e];
    first.pts = first.pts.concat(second.pts.slice(1)); first.b = second.b; first.name ||= second.name; first.nameEn ||= second.nameEn; first.speed ||= second.speed;
    second.dead = true; n.arms = [];
    for (const a of second.b.arms) if (a.e === second && a.end === 1) a.e = first;
  }
  const E = edges.filter((e) => !e.dead), N = nodes.filter((n) => n.arms.length);
  for (const e of E) {
    // which way a two-way street runs in the data is chance: always the same way here
    if (!e.oneway && (e.a.x - e.b.x || e.a.z - e.b.z) > 0) flip(e);
    e.pts = rounded(simplify(e.pts, 0.25), e.hw); e.cum = measure(e.pts); e.len = e.cum[e.cum.length - 1];
    const m = at(e, e.len / 2); e.seed = hash(...seed(m.x, m.z), 1);
  }
  N.forEach((n, i) => { n.i = i; n.seed = hash(...seed(n.x, n.z), 2); });
  E.forEach((e, i) => { e.i = i; });
  return { nodes: N, edges: E };
}

// === 2. corners ================================================================
/** The arm's middle line from the node outwards, past further nodes where the street goes straight on. */
function outward(arm, reach = 90) {
  if (arm.line) return arm.line;
  const pts = []; let l = 0, a = arm; const seen = new Set();
  while (a && !seen.has(a.e) && l < reach) {
    seen.add(a.e); const q = a.end ? [...a.e.pts].reverse() : a.e.pts; for (const p of pts.length ? q.slice(1) : q) pts.push(p); l += a.e.len;
    const n = a.end ? a.e.a : a.e.b, me = n.arms.find((x) => x.e === a.e && x.end !== a.end); let best = 150, next = me.pass;
    if (!next) for (const x of n.arms) { const t = abs(turnOf(me.h, x.h)); if (x !== me && t > best) { best = t; next = x; } }
    a = next;
  }
  return arm.line = { pts, cum: measure(pts) };
}
/** The same, `off` metres to its right (side 1) or left (-1). */
function beside(arm, side, off) {
  const p = outward(arm).pts, o = [];
  for (let i = 0; i < p.length; i++) {
    const a = p[max(0, i - 1)], b = p[i], c = p[min(p.length - 1, i + 1)];
    let ux = b[0] - a[0], uz = b[1] - a[1], vx = c[0] - b[0], vz = c[1] - b[1]; const lu = hypot(ux, uz), lv = hypot(vx, vz);
    if (lu) { ux /= lu; uz /= lu; } if (lv) { vx /= lv; vz /= lv; } if (!lu) { ux = vx; uz = vz; } if (!lv) { vx = ux; vz = uz; }
    const k = side * off / max(0.35, (1 + ux * vx + uz * vz) / 1);
    o.push([b[0] - (uz + vz) * k, b[1] + (ux + vx) * k]);
  }
  // a little further back too: blunt corners of roads of different width meet behind the node
  const d = hypot(o[1][0] - o[0][0], o[1][1] - o[0][1]) || 1; o[0] = [o[0][0] - (o[1][0] - o[0][0]) / d * 12, o[0][1] - (o[1][1] - o[0][1]) / d * 12];
  return o;
}
function meet(P, Q) {
  for (let i = 1; i < P.length; i++) {
    let best = 2, hit = null; const ax = P[i][0] - P[i - 1][0], az = P[i][1] - P[i - 1][1];
    for (let j = 1; j < Q.length; j++) {
      const bx = Q[j][0] - Q[j - 1][0], bz = Q[j][1] - Q[j - 1][1], d = ax * bz - az * bx; if (abs(d) < 1e-9) continue;
      const ex = Q[j - 1][0] - P[i - 1][0], ez = Q[j - 1][1] - P[i - 1][1], u = (ex * bz - ez * bx) / d, v = (ex * az - ez * ax) / d;
      if (u >= -1e-9 && u <= 1 + 1e-9 && v >= -1e-9 && v <= 1 + 1e-9 && u < best) { best = u; hit = [P[i - 1][0] + ax * u, P[i - 1][1] + az * u]; }
    }
    if (hit) return hit;
  }
  return null;
}

/** The arms of every node in order, and which road goes straight on. */
function arms(net) {
  for (const n of net.nodes) {
    for (const a of n.arms) { const p = at(a.e, a.end ? max(0, a.e.len - 6) : min(6, a.e.len)); a.h = headingOf(p.x - n.x, p.z - n.z); a.cut = 0; }
    n.arms.sort((a, b) => a.h - b.h);
    n.arms.forEach((a, i) => { a.at = i; });
    // the road that goes straight on past smaller side streets keeps its lines
    if (n.arms.length > 1) for (const a of n.arms) for (const b of n.arms) {
      if (a === b || a.pass || b.pass || a.e === b.e || abs(turnOf(a.h, b.h)) < (n.arms.length === 2 ? 128 : 160)) continue;
      const e = a.e, f = b.e; if (e.cls !== f.cls || e.hw !== f.hw || e.high !== f.high || e.oneway !== f.oneway || (e.oneway && a.end === b.end)) continue;
      if (n.arms.length > 2) {
        // small streets and slip roads may join from both sides, a bigger street from one side only
        const others = n.arms.filter((c) => c !== a && c !== b); if (e.cls > 4 || !others.every((c) => rank(c.e.cls) > e.cls)) continue;
        const main = others.filter((c) => c.e.cls <= 4).map((c) => turnOf(a.h, c.h) > 0); if (main.includes(true) && main.includes(false)) continue;
      }
      a.pass = b; b.pass = a;
    }
    const m = n.arms.length; if (m < 2) continue;
    // where a wide road ends on a narrower one the second widest tells how far the node itself reaches
    n.r = n.arms.map((a) => a.e.hw).sort((p, q) => q - p)[1];
    // where a road goes on narrower, the narrow piece widens towards it
    const facing = (a, b) => a !== b && abs(turnOf(a.h, b.h)) > (m === 2 ? 128 : 150);
    for (const q of n.arms) if (!n.arms.some((b) => facing(q, b) && b.e.hw >= q.e.hw)) for (const p of n.arms) if (facing(q, p) && p.e.len > 16) p.grow = q.e.hw;
  }
}
function corners(nodes) {
  const fillets = [];
  const gapBeside = (n, i, side) => { const m = n.arms.length, a = n.arms[i], b = n.arms[(i + side + m) % m]; return m < 2 ? 360 : ((side * (b.h - a.h)) % 360 + 360) % 360 || 360; };
  for (const n of nodes) {
    const m = n.arms.length; if (m < 2) { n.arms[0].cut = 1.3; continue; }
    for (let i = 0; i < m; i++) {
      const a = n.arms[i], b = n.arms[(i + 1) % m], gap = gapBeside(n, i, 1);
      if (gap >= 173 || a.e.high || b.e.high) continue;
      // how far along each arm this corner may reach: half way when the next node has a corner on the same side
      const room = (arm, side) => {
        let l = 0; const seen = new Set();
        for (let q = arm; ;) {
          const e = q.e, far = q.end ? e.a : e.b, k = far.arms.findIndex((x) => x.e === e && x.end !== q.end); l += e.len; seen.add(e);
          if (far.arms.length > 1 && gapBeside(far, k, -side) < 165) return l * 0.5;
          q = far.arms[k].pass; if (!q || seen.has(q.e) || l > 90) return l - 0.4;
        }
      };
      const ra = room(a, 1), rb = room(b, -1), top = min(rank(a.e.cls), rank(b.e.cls)), low = max(rank(a.e.cls), rank(b.e.cls));
      let r = top >= 5 ? 6 : low <= 3.5 ? 12 : 10, best = null;
      // nobody turns round the nose between two one-way roads, so it may be slim
      const turns = (!b.e.oneway || b.end === 1) && (!a.e.oneway || a.end === 0);
      if (gap < 42) r = 1; else if (!turns && a.e.oneway && b.e.oneway) r = gap < 75 ? 1.5 : 3; else if (gap < 62) r *= 0.6;
      for (; ; r *= 0.8) {
        r = max(r, 0.8);
        const c = meet(beside(a, 1, a.e.hw + r), beside(b, -1, b.e.hw + r));
        if (c) {
          const ta = project(outward(a), c[0], c[1]).t, tb = project(outward(b), c[0], c[1]).t;
          best = { n, a, b, c, r, gap, ta, tb }; if (ta <= ra && tb <= rb) break;
        }
        if (r <= 0.8) break;
      }
      if (!best) {
        // the two never come apart within reach: cut each where it leaves the other
        for (const [p, q] of [[a, b], [b, a]]) { let t = 0; for (; t < p.e.len; t += 1) { const o = at(p.e, p.end ? p.e.len - t : t); if (project(q.e, o.x, o.z).d > p.e.hw + q.e.hw) break; } p.cut = max(p.cut, t); }
        continue;
      }
      // it touches the kerb of each arm here
      const foot = (arm, t) => { const o = at(outward(arm), t); return [o.x, o.z]; };
      best.ma = foot(a, best.ta); best.mb = foot(b, best.tb); best.i = fillets.length; fillets.push(best);
      a.right = best; b.left = best;                      // seen from the node outwards
      a.cut = max(a.cut, best.ta); b.cut = max(b.cut, best.tb);
    }
  }
  return fillets;
}
const halfAt = (e, t) => {                               // half the width, which grows towards a wider road that goes on
  let w = e.hw;
  if (e.grow0) w = max(w, e.grow0 + (e.hw - e.grow0) * clamp(t / 14, 0, 1));
  if (e.grow1) w = max(w, e.grow1 + (e.hw - e.grow1) * clamp((e.len - t) / 14, 0, 1));
  return w;
};

/** Runs: edges one behind the other without a cut between them. */
function chain(net) {
  const runs = [], done = new Set();
  for (const e of net.edges) { const [p, q] = [e.a.arms.find((x) => x.e === e && !x.end), e.b.arms.find((x) => x.e === e && x.end)]; e.A = p; e.B = q; e.grow0 = p.grow; e.grow1 = q.grow; }
  for (const e of net.edges) {
    if (done.has(e)) continue;
    let s = { e, rev: false }; const seen = new Set([e]);
    for (;;) { const p = (s.rev ? s.e.B : s.e.A).pass; if (!p || seen.has(p.e)) break; seen.add(p.e); s = { e: p.e, rev: p.end === 0 }; }
    const list = []; let c = s;
    for (;;) { done.add(c.e); list.push(c); const p = (c.rev ? c.e.A : c.e.B).pass; if (!p || done.has(p.e)) break; c = { e: p.e, rev: p.end === 1 }; }
    const pts = [], at0 = []; let l = 0;
    for (const { e: f, rev } of list) { at0.push(l); const q = rev ? [...f.pts].reverse() : f.pts; for (const p of pts.length ? q.slice(1) : q) pts.push(p); l += f.len; }
    const A = list[0].rev ? list[0].e.B : list[0].e.A, z = list[list.length - 1], Z = z.rev ? z.e.A : z.e.B;
    const run = { list, at0, pts, cum: measure(pts), A, Z, cls: e.cls, oneway: e.oneway, hw: e.hw, lanes: max(...list.map((x) => x.e.lanes)), seed: list[0].e.seed };
    run.len = run.cum[run.cum.length - 1];
    run.i = runs.length; runs.push(run);
    list.forEach((x, i) => { x.e.run = run; x.e.off = at0[i]; x.e.rev = x.rev; });
  }
  return runs;
}
/** No strip reaches into another one: cut its ends back until it is free. */
function free(runs, near) {
  for (const r of runs) for (const end of [0, 1]) {
    for (let k = 0; k < 60 && r.ok; k++) {
      const t = end ? r.t1 : r.t0, o = at(r, t); let hit = false;
      for (const c of [-1, -0.5, 0, 0.5, 1]) for (const q of near(o.x - o.dz * c * r.hw, o.z + o.dx * c * r.hw)) {
        if (q === r || !q.ok || rank(q.cls) > rank(r.cls)) continue;
        const p = project(q, o.x - o.dz * c * r.hw, o.z + o.dx * c * r.hw); if (p.d < q.hw - 0.05 && p.t > q.t0 && p.t < q.t1) hit = true;
      }
      if (!hit) break;
      if (end) r.t1 -= 1; else r.t0 += 1;
      r.ok = r.t1 - r.t0 > 4;
    }
  }
  for (const r of runs) r.list.forEach(({ e, rev }, i) => {
    const a = r.t0 - r.at0[i], b = r.t1 - r.at0[i];
    [e.c0, e.c1] = !r.ok ? [1, 0] : rev ? [e.len - b, e.len - a] : [a, b];
  });
}

// === 3. the grid ===============================================================
/** The grids are large, so they are kept for the next plan. */
const shelf = new Map();
function grid(name, Kind, size, value) {
  let a = shelf.get(name); if (!a || a.length !== size) shelf.set(name, a = new Kind(size)); return a.fill(value);
}
// The loops over many cells are functions of their own without inner functions: that way the machine translates them once and keeps them.
/** One straight piece of road, row by row. */
function bar(s, own, deep, wear, n, x0, z0, e, k, ax, az, bx, bz, len, R, w, ex, ez, open0, open1, end0, end1) {
  const dx = (bx - ax) / len, dz = (bz - az) / len, r = min(2, e.hw - 0.4), from = e.cum[k - 1], grows = !!(e.grow0 || e.grow1), c0 = e.c0, c1 = e.c1, id = e.i;
  // beyond a joint inside the line only the wedge between the two pieces is ours
  const back = open0 ? (end0 ? R : 0.6) : 0.6, ahead = open1 ? (end1 ? R : 0.6) : 0.6 + R * min(1, abs(dx * ez - dz * ex) / (hypot(ex, ez) || 1) * 1.3);
  const j0 = max(0, ceil((min(az, bz) - R - z0) / CELL - 0.5)), j1 = min(n - 1, floor((max(az, bz) + R - z0) / CELL - 0.5));
  let hw = e.hw;
  for (let j = j0; j <= j1; j++) {
    const pz = z0 + (j + 0.5) * CELL - az; let lo = min(ax, bx) - R, hi = max(ax, bx) + R;
    if (abs(dz) > 1e-4) { const m = ax + pz * dx / dz, q = R / abs(dz); lo = max(lo, m - q); hi = min(hi, m + q); }
    if (abs(dx) > 1e-4) { const m = ax - pz * dz / dx, p = (len + ahead) / dx, q = -back / dx; lo = max(lo, m + min(p, q)); hi = min(hi, m + max(p, q)); }
    const i0 = max(0, ceil((lo - x0) / CELL - 0.5)), i1 = min(n - 1, floor((hi - x0) / CELL - 0.5)), end = j * n + i1; let px = x0 + (i0 + 0.5) * CELL - ax;
    for (let c = j * n + i0; c <= end; c++, px += CELL) {
      const u = px * dx + pz * dz, v = abs(pz * dx - px * dz); let d = v;
      if (u < 0) { if (!open0) d = sqrt(u * u + v * v); else if (!end0 && u < -0.01) continue; }
      else if (u > len) { if (!open1) d = sqrt((u - len) * (u - len) + v * v); else if (!end1 && u > len + 0.01) continue; }
      const t = from + (u < 0 ? 0 : u > len ? len : u); if (grows) hw = halfAt(e, t);
      let q = d - hw;
      // a dead end is cut straight, with small round corners
      if (end0 && u < 12) { const a = v - hw + r, b = -u - 1 + r; q = hypot(max(a, 0), max(b, 0)) + min(max(a, b), 0) - r; }
      if (end1 && u > len - 12) { const a = v - hw + r, b = u - len - 1 + r; q = max(end0 ? q : -99, hypot(max(a, 0), max(b, 0)) + min(max(a, b), 0) - r); }
      if (q < s[c]) { s[c] = q; own[c] = id; }
      if (q < 0.03) {
        // beside a bend the wedge outside of both pieces belongs to the strip as well
        if (d <= hw + 0.02 && t >= c0 && t <= c1 && u > -0.01 && (u < len + 0.01 || (px + ax - bx) * ex + (pz + az - bz) * ez <= 0.01)) { const y = min(hw - d, min(t - c0, c1 - t)); if (y > deep[c]) deep[c] = y; }
        const a = w * (0.55 + 0.45 * (q > 0 ? 0 : q < -1.2 ? 1 : -q / 1.2)); if (a > wear[c]) wear[c] = a;
      }
    }
  }
}
/** Near one wall of a house: the distance, and the nearest point of the wall. */
function besideWall(h, fx, fz, n, x0, z0, bx0, bz0, fw, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, ll = dx * dx + dz * dz || 1e-9, i0 = max(0, ceil((min(ax, bx) - 1.2 - x0) / CELL - 0.5)), i1 = min(n - 1, floor((max(ax, bx) + 1.2 - x0) / CELL - 0.5)), j1 = min(n - 1, floor((max(az, bz) + 1.2 - z0) / CELL - 0.5));
  for (let j = max(0, ceil((min(az, bz) - 1.2 - z0) / CELL - 0.5)); j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const x = x0 + (i + 0.5) * CELL, z = z0 + (j + 0.5) * CELL, u = clamp(((x - ax) * dx + (z - az) * dz) / ll, 0, 1), qx = ax + dx * u, qz = az + dz * u, d = sqrt((x - qx) * (x - qx) + (z - qz) * (z - qz)), c = j * n + i;
    if (d < 1.2 && d < h[c]) { const f = (j - bz0) * fw + i - bx0; h[c] = d; fx[f] = qx; fz[f] = qz; }
  }
}
/** Hands the nearest point of a wall on from row to row; each cell asks the neighbours that are done already. */
function sweep(h, fx, fz, n, x0, z0, bx0, bz0, fw, j0, j1, dj, i0, i1, di) {
  for (let j = j0; j !== j1 + dj; j += dj) {
    const z = z0 + (j + 0.5) * CELL;
    for (let way = 0; way < 2; way++) {
      const a = way ? i1 : i0, b = way ? i0 : i1, d = way ? -di : di, asks = way ? 1 : 4;
      for (let i = a; i !== b + d; i += d) {
        const c = j * n + i, f = (j - bz0) * fw + i - bx0, x = x0 + (i + 0.5) * CELL; let v = h[c]; if (v === 0) continue;
        for (let k = 0; k < asks; k++) {
          const o = k === 0 ? 0 : -dj, m = k === 0 || k === 2 ? -d : k === 1 ? 0 : d, p = c + o * n + m; if (h[p] >= 16.5) continue;
          const g = f + o * fw + m, ex = x - fx[g], ez = z - fz[g], q = sqrt(ex * ex + ez * ez); if (q < v) { v = q; h[c] = q; fx[f] = fx[g]; fz[f] = fz[g]; }
        }
      }
    }
  }
}
function raster(net, edges, fillets, solids, G) {
  const { n, x0, z0 } = G, N = n * n;
  const s = G.s = grid('s', Float32Array, N, 99), own = G.own = grid('own', Int32Array, N, -1), deep = G.deep = grid('deep', Float32Array, N, -1), wear = G.wear = grid('wear', Uint8Array, N, 0);
  const col = (x) => (x - x0) / CELL - 0.5, X = (i) => x0 + (i + 0.5) * CELL, Z = (j) => z0 + (j + 0.5) * CELL;
  const x1 = x0 + n * CELL, z1 = z0 + n * CELL;
  for (const e of edges) {
    const wide = max(e.hw, e.grow0 || 0, e.grow1 || 0), R = wide + FAR, dead0 = e.a.arms.length === 1, dead1 = e.b.arms.length === 1, w = WEAR[e.cls] ?? 80, last = e.pts.length - 1;
    for (let k = 1; k <= last; k++) {
      const [ax, az] = e.pts[k - 1], [bx, bz] = e.pts[k], len = e.cum[k] - e.cum[k - 1]; if (len < 1e-6) continue;
      if (max(ax, bx) + R < x0 || min(ax, bx) - R > x1 || max(az, bz) + R < z0 || min(az, bz) - R > z1) continue;
      const open0 = k === 1, open1 = k === last;
      bar(s, own, deep, wear, n, x0, z0, e, k, ax, az, bx, bz, len, R, w, open1 ? 0 : e.pts[k + 1][0] - bx, open1 ? 0 : e.pts[k + 1][1] - bz, open0, open1, open0 && dead0, open1 && dead1);
    }
  }
  const disc = (x, z, r, id, w) => {
    const R = r + FAR; for (let j = max(0, ceil((z - R - z0) / CELL - 0.5)); j <= min(n - 1, floor((z + R - z0) / CELL - 0.5)); j++) for (let i = max(0, ceil(col(x - R))); i <= min(n - 1, floor(col(x + R))); i++) {
      const c = j * n + i, d = hypot(X(i) - x, Z(j) - z) - r; if (d < s[c]) { s[c] = d; own[c] = id; } if (d < 0 && w > wear[c]) wear[c] = w;
    }
  };
  for (const q of net.nodes) if (q.arms.length > 1 && !q.arms.some((a) => a.e.high)) disc(q.x, q.z, q.r, q.arms.reduce((p, a) => (rank(a.e.cls) < rank(p.e.cls) ? a : p)).e.i, max(...q.arms.map((a) => WEAR[a.e.cls] ?? 80)));
  // corners: inside the four-sided piece between the circle's middle, its feet on both roads and the node
  for (const f of fillets) {
    const quad = [f.c, f.ma, [f.n.x, f.n.z], f.mb]; let area = 0; for (let k = 0; k < 4; k++) { const p = quad[k], q = quad[(k + 1) & 3]; area += p[0] * q[1] - q[0] * p[1]; }
    const sg = area > 0 ? 1 : -1, w = 0.5 * min(WEAR[f.a.e.cls] ?? 80, WEAR[f.b.e.cls] ?? 80);
    const zs = quad.map((p) => p[1]), xs = quad.map((p) => p[0]);
    for (let j = max(0, ceil((min(...zs) - z0) / CELL - 0.5)); j <= min(n - 1, floor((max(...zs) - z0) / CELL - 0.5)); j++) for (let i = max(0, ceil(col(min(...xs)))); i <= min(n - 1, floor(col(max(...xs)))); i++) {
      const x = X(i), z = Z(j); let inside = true;
      for (let k = 0; k < 4 && inside; k++) { const p = quad[k], q = quad[(k + 1) & 3]; if (((q[0] - p[0]) * (z - p[1]) - (q[1] - p[1]) * (x - p[0])) * sg < -1e-6) inside = false; }
      if (!inside) continue;
      const c = j * n + i, d = f.r - hypot(x - f.c[0], z - f.c[1]);
      if (d < s[c]) { s[c] = d; own[c] = -2 - f.i; }
      if (d < 0 && w > wear[c]) wear[c] = w;
    }
  }
  // metres to the nearest house or garden wall: exact beside the walls, then handed on from cell to cell
  const h = G.h = grid('h', Float32Array, N, 99);
  if (!solids.length) return;
  let bx0 = n, bx1 = -1, bz0 = n, bz1 = -1;
  for (const r of solids) for (const [x, z] of r) { bx0 = min(bx0, floor(col(x)) - 37); bx1 = max(bx1, ceil(col(x)) + 37); bz0 = min(bz0, floor((z - z0) / CELL) - 37); bz1 = max(bz1, ceil((z - z0) / CELL) + 37); }
  bx0 = clamp(bx0, 0, n - 1); bx1 = clamp(bx1, 0, n - 1); bz0 = clamp(bz0, 0, n - 1); bz1 = clamp(bz1, 0, n - 1);
  const fw = bx1 - bx0 + 1, fx = new Float32Array(fw * (bz1 - bz0 + 1)), fz = new Float32Array(fx.length), F = (i, j) => (j - bz0) * fw + i - bx0;
  for (const r of solids) {
    const m = r.length; let zlo = 1e9, zhi = -1e9;
    for (let k = 0; k < m; k++) {
      const a = r[k], b = r[(k + 1) % m]; zlo = min(zlo, a[1]); zhi = max(zhi, a[1]);
      besideWall(h, fx, fz, n, x0, z0, bx0, bz0, fw, a[0], a[1], b[0], b[1]);
    }
    for (let j = max(0, ceil((zlo - z0) / CELL - 0.5)); j <= min(n - 1, floor((zhi - z0) / CELL - 0.5)); j++) {
      const z = Z(j), xs = []; for (let k = 0; k < m; k++) { const a = r[k], b = r[(k + 1) % m]; if ((a[1] > z) !== (b[1] > z)) xs.push(a[0] + (z - a[1]) * (b[0] - a[0]) / (b[1] - a[1])); }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let i = max(0, ceil(col(xs[k]))); i <= min(n - 1, floor(col(xs[k + 1]))); i++) { const c = j * n + i; h[c] = 0; fx[F(i, j)] = X(i); fz[F(i, j)] = Z(j); }
    }
  }
  if (bx1 - bx0 > 3 && bz1 - bz0 > 3) { const go = (...a) => sweep(h, fx, fz, n, x0, z0, bx0, bz0, fw, ...a); go(bz0 + 1, bz1 - 1, 1, bx0 + 1, bx1 - 1, 1); go(bz1 - 1, bz0 + 1, -1, bx1 - 1, bx0 + 1, -1); }
}

/** Town squares: the pavement goes on however far the road is, as it does beside a wall. So does the asphalt of petrol stations (2). */
function squares(rings, courts, G) {
  const { n, x0, z0, h } = G, laid = G.laid = grid('laid', Uint8Array, n * n, 0), first = (v, a) => max(0, ceil((v - a) / CELL - 0.5)), last = (v, a) => min(n - 1, floor((v - a) / CELL - 0.5));
  for (const [r, kind] of [...courts.map((r) => [r, 2]), ...rings.map((r) => [r, 1])]) {
    const zs = r.map((p) => p[1]);
    for (let j = first(min(...zs), z0); j <= last(max(...zs), z0); j++) {
      const z = z0 + (j + 0.5) * CELL, xs = []; r.forEach((a, k) => { const b = r[(k + 1) % r.length]; if ((a[1] > z) !== (b[1] > z)) xs.push(a[0] + (z - a[1]) * (b[0] - a[0]) / (b[1] - a[1])); });
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let i = first(xs[k], x0); i <= last(xs[k + 1], x0); i++) { const c = j * n + i; laid[c] = kind; h[c] = min(h[c], 1.5); }
    }
  }
}

/** Round the roof of a petrol station there is asphalt, about 8 m wide. */
function forecourt(r) {
  const m = r.reduce((a, p) => [a[0] + p[0] / r.length, a[1] + p[1] / r.length], [0, 0]);
  return r.map(([x, z]) => { const l = hypot(x - m[0], z - m[1]) || 1; return [x + (x - m[0]) / l * 11, z + (z - m[1]) / l * 11]; });
}
/** What a square leaves of a line: a path across it is part of its pavement, and the lanes of a garage lie under it. */
function outside(l, rings) {
  const holds = ([x, z]) => rings.some((r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > z) !== (r[j][1] > z) && x < (r[j][0] - r[i][0]) * (z - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; });
  const out = []; let run = [], was = holds(l.pts[0]);
  l.pts.forEach((p, i) => {
    const q = l.pts[i - 1] || p, n = ceil(hypot(p[0] - q[0], p[1] - q[1]) / 4), on = (t) => [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t];
    for (let k = 1; k <= n; k++) {
      const now = holds(on(k / n)); if (now === was) continue;
      let a = (k - 1) / n, b = k / n; for (let j = 0; j < 10; j++) { const m = (a + b) / 2; if (holds(on(m)) === was) a = m; else b = m; }
      run.push(on(a)); if (now) { out.push(run); run = []; } was = now;
    }
    if (!was) run.push(p);
  });
  return [...out, run].filter((pts) => pts.length > 1).map((pts) => ({ ...l, pts }));
}

/** Connected pieces of land, and what each of them is. */
const OUT = 0, ROAD = 1, SIDE = 2, OPEN = 3, STRIP = 4, STRIP2 = 5, ISLE = 6, ISLE2 = 7;
const KINDS = [0, 0, 1, 0, 2, 2, 3, 3];
const root = (up, a) => { while (up[a] !== a) { up[a] = up[up[a]]; a = up[a]; } return a; };
/** Numbers for connected land, row by row; `up` says which numbers belong together. */
function number(s, comp, n, win, up) {
  for (let j = win.j0; j <= win.j1; j++) for (let i = win.i0, c = j * n + i; i <= win.i1; i++, c++) {
    if (s[c] <= 0) continue;
    const l = i > win.i0 ? comp[c - 1] : 0, t = j > win.j0 ? comp[c - n] : 0;
    if (l && (l === t || !t)) comp[c] = l; else if (l) { const a = root(up, l), b = root(up, t), m = min(a, b); comp[c] = m; up[max(a, b)] = m; } else if (t) comp[c] = t; else { up.push(up.length); comp[c] = up.length - 1; }
  }
}
function count(s, h, comp, n, win, up, info) {
  for (let j = win.j0; j <= win.j1; j++) for (let c = j * n + win.i0, end = j * n + win.i1; c <= end; c++) {
    if (!comp[c]) continue; const from = c, r = root(up, comp[c]), q = info[r] ||= { cells: 0, wide: 0, house: 99, edge: false, yes: 0, no: 0, kind: 1, i0: n, i1: 0, j0: j, j1: j };
    let wide = q.wide, house = q.house; for (; c <= end && comp[c]; c++) { comp[c] = r; if (s[c] > wide) wide = s[c]; if (h[c] < house) house = h[c]; }
    q.wide = wide; q.house = house; q.cells += c - from; q.i0 = min(q.i0, from - j * n); q.i1 = max(q.i1, c - 1 - j * n); q.j1 = j; if (from === j * n + win.i0 || c > end || j === win.j0 || j === win.j1) q.edge = true;
  }
}
const SQUARE = 40, squareOf = (x, z) => (floor(x / SQUARE) + 2048) * 4096 + floor(z / SQUARE) + 2048;
function mark(s, h, comp, lab, wear, n, win, kinds, here = null) {
  for (let j = win.j0; j <= win.j1; j++) for (let i = win.i0, c = j * n + i, last = 0, till = -1, kept = 0; i <= win.i1; i++, c++) {
    if (!comp[c]) { lab[c] = ROAD; continue; }
    if (comp[c] !== last || i > till) { last = comp[c]; const x = here ? here.x(i) : 0; till = here ? i + max(0, ceil(((floor(x / SQUARE) + 1) * SQUARE - x) / CELL) - 1) : n; kept = here ? here.kind(last, x, here.z(j), kinds[last]) : kinds[last]; }
    const k = kept, d = s[c];
    if (k === 1) lab[c] = d > 3 && h[c] > 1.5 && d + h[c] > 10 ? OPEN : SIDE;
    else if (k < 0) { lab[c] = ROAD; if (d > -0.05) s[c] = -0.05; wear[c] = 170; } else if (k === 2) lab[c] = d > 1.2 ? STRIP2 : STRIP; else lab[c] = d > 1.2 ? ISLE2 : ISLE;
  }
}
function pieces(net, edges, G) {
  const { n, s, h, own, wear } = G, comp = G.comp = grid('comp', Int32Array, n * n, 0), up = [0], win = G.win;
  number(s, comp, n, win, up);
  const info = up.map(() => null); count(s, h, comp, n, win, up, info);
  // a strip between two carriageways; `same`: they run the same way, a main road and the road beside it
  G.across = (run, t, side) => {
    const o = at(run, t), nx = -o.dz * side, nz = o.dx * side; let first = 0, piece = 0;
    for (let q = run.hw + 0.4; q < 36; q += 0.5) {
      const x = o.x + nx * q, z = o.z + nz * q, c = G.cell(x, z); if (c < 0) return null;
      if (s[c] > 0) { if (!first) { first = q; piece = comp[c]; } continue; }
      if (!first) { if (q > run.hw + 1.5) return null; continue; }
      if (own[c] < 0) return null;
      const f = net.edges[own[c]], p = project(f, x, z), g = at(f, p.t);
      if (!f.oneway || !(f.cls <= 4)) return null;
      const dot = g.dx * o.dx + g.dz * o.dz; if (abs(dot) < 0.85) return null;
      const w = q + s[c] - run.hw;                      // from kerb to kerb
      return { w, piece, x: o.x + nx * (run.hw + w / 2), z: o.z + nz * (run.hw + w / 2), nx, nz, f, same: dot > 0 };
    }
    return null;
  };
  const votes = info.map(() => null);
  for (const e of edges) {
    const r = e.run; if (!r.ok) continue;
    for (let t = max(r.t0, e.off) + 1.5; t < min(r.t1, e.off + e.len); t += 5) for (const side of [-1, 1]) {
      const o = at(r, t), c = G.cell(o.x - o.dz * side * (r.hw + 0.6), o.z + o.dx * side * (r.hw + 0.6)); if (c < 0 || !comp[c]) continue;
      const q = info[comp[c]], m = r.oneway && r.cls <= 4 && G.across(r, t, side); const yes = m && m.w >= 1.5; if (yes) q.yes++; else q.no++;
      const v = votes[comp[c]] ||= new Map(), key = squareOf(o.x - o.dz * side * (r.hw + 0.6), o.z + o.dx * side * (r.hw + 0.6)); v.set(key, (v.get(key) || 0) + (yes ? 1 : -1));
    }
  }
  for (const q of info) {
    if (!q) continue; const m2 = q.cells * CELL * CELL;
    if (m2 < 2 || q.wide < 0.35) q.kind = -1;            // too small to be anything: asphalt
    else if (q.yes > q.no && q.house > 1) q.kind = 2;
    else if (!q.edge && q.house > 3 && (m2 < 700 || q.wide < 3.2)) q.kind = 3;
  }
  const later = [];
  // islands in the middle of a junction with signals would only be in the way
  for (const e of edges) if (e.a.group === e.b.group && e.a.group.signal) for (const side of [-1, 1]) for (const k of [0.3, 0.5, 0.7]) {
    const o = at(e, e.len * k), c = G.cell(o.x - o.dz * side * (e.hw + 2), o.z + o.dx * side * (e.hw + 2)), q = c >= 0 && info[comp[c]]; if (q && !q.edge && q.cells * CELL * CELL < 260) q.kind = -1;
  }
  // where land became asphalt the edge of the road is further away now
  for (const q of info) if (q && q.kind < 0) {
    const M = 36, i0 = max(1, q.i0 - M), i1 = min(n - 2, q.i1 + M), j0 = max(1, q.j0 - M), j1 = min(n - 2, q.j1 + M), w = i1 - i0 + 1, d = new Float32Array(w * (j1 - j0 + 1)).fill(99);
    const step = (i, j, a, b) => { const k = (j - j0) * w + i - i0; let v = d[k]; for (const [x, y, l] of [[a, 0, 0.5], [0, b, 0.5], [a, b, 0.707], [-a, b, 0.707]]) { const p = i + x, r = j + y; if (p >= i0 && p <= i1 && r >= j0 && r <= j1) v = min(v, d[(r - j0) * w + p - i0] + l); } d[k] = v; };
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const c = j * n + i; if (s[c] > 0 && !(comp[c] && info[comp[c]].kind < 0)) d[(j - j0) * w + i - i0] = 0; else step(i, j, -1, -1); }
    for (let j = j1; j >= j0; j--) for (let i = i1; i >= i0; i--) step(i, j, 1, 1);
    for (let j = max(j0, q.j0 - 18); j <= min(j1, q.j1 + 18); j++) for (let i = max(i0, q.i0 - 18); i <= min(i1, q.i1 + 18); i++) { const c = j * n + i, v = -min(d[(j - j0) * w + i - i0] - 0.5, FAR); if (v < -0.4 && (s[c] <= 0 || (comp[c] && info[comp[c]].kind < 0)) && v < s[c]) later.push(c, v); }
  }
  for (let k = 0; k < later.length; k += 2) if (later[k + 1] < s[later[k]]) { s[later[k]] = later[k + 1]; wear[later[k]] = max(wear[later[k]], 170); }
  G.info = info;
  const here = { x: (i) => G.x0 + (i + 0.5) * CELL, z: (j) => G.z0 + (j + 0.5) * CELL, kind: (p, x, z, k) => { if (k !== 1 && k !== 2) return k; const v = votes[p]?.get(squareOf(x, z)); return v > 0 && info[p].house > 1 ? 2 : 1; } };
  mark(s, h, comp, G.lab = grid('lab', Uint8Array, n * n, OUT), wear, n, win, Int32Array.from(info, (q) => (q ? q.kind : 0)), here);
  if (G.houses) pockets(G);
}

/** Small patches of open ground between houses and pavement are paved as well. */
function pockets(G) {
  const { n, h, lab, win } = G, seen = grid('seen', Uint8Array, n * n, 0), most = 1600, stack = new Int32Array(8 * most);
  for (let j = win.j0; j <= win.j1; j++) for (let i = win.i0, c = j * n + i; i <= win.i1; i++, c++) {
    if (h[c] > 12 || lab[c] !== OPEN || seen[c]) continue;
    const id = seen[c] = 1; let top = 0, open = false; const all = [c]; stack[top++] = c;
    while (top && !open) {
      const p = stack[--top];
      for (const d of [1, -1, n, -n]) { const q = p + d; if (lab[q] === OUT || seen[q] === 2) { open = true; break; } if (lab[q] === OPEN && !seen[q]) { seen[q] = id; all.push(q); stack[top++] = q; } }
      if (all.length > most) open = true;
    }
    if (open) for (const q of all) seen[q] = 2; else for (const q of all) lab[q] = SIDE;
  }
}

// === 4. outlines ===============================================================
/** Squares of four cells that are not all alike. */
function borders(lab, n, win, rows) {
  let out = new Int32Array(1 << 15), m = 0;
  for (let j = win.j0 - 1; j <= win.j1; j++) {
    if (rows && !rows[j] && !rows[j + 1]) continue;
    let a = 0, d = 0, b = lab[j * n + win.i0 - 1], e = lab[(j + 1) * n + win.i0 - 1];
    for (let c = j * n + win.i0 - 1, end = j * n + win.i1; c <= end; c++) {
      a = b; d = e; b = lab[c + 1]; e = lab[c + n + 1]; if (a === b && a === d && a === e) continue;
      if (m === out.length) { const more = new Int32Array(2 * m); more.set(out); out = more; } out[m++] = c;
    }
  }
  return out.subarray(0, m);
}
/** Lines between areas of different label. cut(c, d) says where between two cells, 0..1. Every point belongs to both sides. */
function outlines(G, lab, cut, rows) {
  const { n, x0, z0, win } = G, px = [0], pz = [0], la = [0], lb = [0], next = [0, 0], via = [0, 0], l0 = [0], l1 = [0], forks = new Map();
  const add = (x, z, a, b) => { px.push(x); pz.push(z); la.push(a); lb.push(b); next.push(0, 0); via.push(0, 0); l0.push(0); l1.push(0); return px.length - 1; };
  const link = (p, q) => { if (l0[p]) l1[p] = q; else l0[p] = q; };
  // the points on the grid lines of the row above, and on the one to the left
  let top = new Int32Array(n), low = new Int32Array(n), left = 0;
  const edge = (c, d, x, z, dx, dz) => { const t = clamp(cut(c, d), 0.002, 0.998); return add(x + dx * t, z + dz * t, lab[c], lab[d]); };
  const E = [0, 0, 0, 0], K = [0, 0, 0, 0];
  const go = (l, p, q, m) => { const sp = la[p] === l ? 0 : 1, sq = la[q] === l ? 0 : 1; next[2 * p + sp] = 2 * q + sq; via[2 * p + sp] = m; };
  let row = -1;
  for (const c of borders(lab, n, win, rows)) {
    const j = floor(c / n), i = c - j * n, a = lab[c], b = lab[c + 1], d = lab[c + n], e = lab[c + n + 1];
    if (j !== row) { [top, low] = [low, top]; row = j; }
    const x = x0 + (i + 0.5) * CELL, z = z0 + (j + 0.5) * CELL; let m = 0;
    K[0] = a; K[1] = b; K[2] = e; K[3] = d; E[0] = E[1] = E[2] = E[3] = 0;
    if (a !== b) { m++; E[0] = top[i]; }
    if (a !== d) { m++; E[3] = left; }
    if (b !== e) { m++; E[1] = left = edge(c + 1, c + n + 1, x + CELL, z, 0, CELL); }
    if (d !== e) { m++; E[2] = low[i] = edge(c + n, c + n + 1, x, z + CELL, CELL, 0); }
    if (m === 2) {
      let p = 0; while (!E[p]) p++; let q = 3; while (!E[q]) q--;
      link(E[p], E[q]); link(E[q], E[p]); go(K[p], E[p], E[q], 0); go(K[(p + 1) & 3], E[q], E[p], 0);
    } else if (m === 4 && a === e && b === d) {          // two areas touch across: the one with the lower number stays whole
      for (let k = a < b ? 0 : 1; k < 4; k += 2) { const p = E[(k + 3) & 3], q = E[k]; link(p, q); link(q, p); go(K[k], q, p, 0); go(K[(k + 1) & 3], p, q, 0); }
    } else {
      let u = 0, v = 0; for (const p of E) if (p) { u += px[p]; v += pz[p]; }
      const o = add(u / m, v / m, -1, -1); forks.set(o, E.filter((p) => p));
      for (let k = 0; k < 4; k++) if (E[k]) { link(E[k], o); let q = (k + 3) & 3; while (!E[q]) q = (q + 3) & 3; go(K[k], E[k], E[q], o); }
    }
  }
  return { px, pz, la, lb, next, via, l0, l1, forks, keep: new Uint8Array(px.length), n: px.length };
}
/** Lines from fork to fork, or closed ones. */
function strands(O) {
  const { l0, l1, forks } = O, seen = new Uint8Array(O.n), out = [];
  const walk = (a, b) => { const l = [a]; let p = a, q = b; for (;;) { l.push(q); seen[q] = 1; if (q === a || forks.has(q)) break; const r = l0[q] === p ? l1[q] : l0[q]; if (!r) break; p = q; q = r; } return l; };
  for (const [p, to] of forks) for (const q of to) if (!seen[q]) out.push(walk(p, q));
  for (let p = 1; p < O.n; p++) if (!seen[p] && l0[p] && !forks.has(p)) { seen[p] = 1; out.push(walk(p, l0[p])); }
  return out;
}
/** Marks the points of a strand that are needed to stay within tol. `fixed` ones always are. */
function thin(O, l, tol, fixed) {
  const { px, pz, keep } = O, m = l.length - 1, marks = [0];
  if (fixed) for (const i of fixed) if (i > 0 && i < m) marks.push(i);
  if (l[0] === l[m] && marks.length < 3) {                // a closed line needs three to begin with
    let far = 0, a = 0; for (let i = 1; i < m; i++) { const d = hypot(px[l[i]] - px[l[0]], pz[l[i]] - pz[l[0]]); if (d > far) { far = d; a = i; } } if (a) marks.push(a);
  }
  marks.push(m); marks.sort((a, b) => a - b);
  for (const i of marks) keep[l[i]] = 1;
  const stack = []; for (let k = 1; k < marks.length; k++) stack.push(marks[k - 1], marks[k]);
  while (stack.length) {
    const b = stack.pop(), a = stack.pop(); if (b - a < 2) continue;
    const ax = px[l[a]], az = pz[l[a]], dx = px[l[b]] - ax, dz = pz[l[b]] - az, w = hypot(dx, dz) || 1e-9; let far = tol, to = 0;
    for (let i = a + 1; i < b; i++) { const d = abs((px[l[i]] - ax) * dz - (pz[l[i]] - az) * dx) / w; if (d > far) { far = d; to = i; } }
    if (to) { keep[l[to]] = 1; stack.push(a, to, to, b); }
  }
}
/** Closed outlines of one label, as lists of kept points. */
function loops(O, wanted) {
  const seen = new Uint8Array(2 * O.n), out = [];
  for (let k = 2; k < 2 * O.n; k++) {
    if (seen[k] || !O.next[k]) continue; const label = k & 1 ? O.lb[k >> 1] : O.la[k >> 1]; if (!wanted(label)) continue;
    const l = []; let q = k; while (!seen[q]) { seen[q] = 1; if (O.keep[q >> 1]) l.push(q >> 1); if (O.via[q]) l.push(O.via[q]); q = O.next[q]; if (!q) break; }
    if (l.length > 2) out.push({ label, l });
  }
  return out;
}
/** Triangles for outlines: which are holes in which, then ears. Points are [x, z] pairs in order. */
function fill(rings, emit) {
  const outer = [], holes = [];
  for (const r of rings) {
    let a = 0; r.x0 = r.z0 = 1e9; r.x1 = r.z1 = -1e9; const p = r.p, m = p.length;
    for (let i = 0, j = m - 2; i < m; j = i, i += 2) { a += p[j] * p[i + 1] - p[i] * p[j + 1]; r.x0 = min(r.x0, p[i]); r.x1 = max(r.x1, p[i]); r.z0 = min(r.z0, p[i + 1]); r.z1 = max(r.z1, p[i + 1]); }
    r.area = a / 2; if (abs(a) < 0.02) continue; (r.area * r.sign > 0 ? outer : holes).push(r); r.holes = [];
  }
  outer.sort((a, b) => abs(a.area) - abs(b.area));
  const inside = (r, x, z) => { let c = false; const p = r.p; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if ((p[i + 1] > z) !== (p[j + 1] > z) && x < (p[j] - p[i]) * (z - p[i + 1]) / (p[j + 1] - p[i + 1]) + p[i]) c = !c; return c; };
  for (const h of holes) for (const o of outer) if (o.label === h.label && h.x0 >= o.x0 && h.x1 <= o.x1 && h.z0 >= o.z0 && h.z1 <= o.z1 && inside(o, h.p[0], h.p[1])) { o.holes.push(h); break; }
  for (const o of outer) {
    const flat = o.p.slice(), at = []; const all = [o]; for (const h of o.holes) { at.push(flat.length / 2); for (const v of h.p) flat.push(v); all.push(h); }
    emit(o, all, flat, earcut(flat, at, 2));
  }
}

// === all together ==============================================================
export function plan({ lines, houses = null, centre = [0, 0], radius = 256, origin = [46.6289, 24.8877] }) {
  const clock = globalThis.performance ? () => performance.now() : () => Date.now(), T0 = clock(), times = {}; let last = T0;
  const lap = (k) => { const t = clock(); times[k] = +(t - last).toFixed(1); last = t; };
  const east = 111320 * cos(origin[1] * RAD), north = 111132;
  // whole metres on the globe, so that chance does not depend on where the plan begins
  const ox = round(origin[0] * east), oz = round(-origin[1] * north), seed = (x, z) => [round(x) + ox, round(z) + oz];

  const solids = [], school = [], paved = [], courts = [], vast = (r) => abs(r.reduce((a, p, i) => { const q = r[(i + 1) % r.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) > 1000;
  for (const doc of houses ? (Array.isArray(houses) ? houses : [houses]) : []) {
    const hx = (doc.origin[0] - origin[0]) * east, hz = -(doc.origin[1] - origin[1]) * north;
    for (const o of doc.solids) {
      const square = o.k === 'patch' && o.z[1] < 1 && vast(o.r);
      if (o.k !== 'house' && o.k !== 'annex' && o.k !== 'wall' && o.k !== 'canopy' && o.k !== 'track' && o.k !== 'vault' && !(o.k === 'station' && o.z[0] < 6) && !square) continue;
      const r = o.r.map(([x, y]) => [hx + x, hz - y]); if (square) { paved.push(r); continue; } if (abs(r[0][0] - centre[0]) > radius + 90 || abs(r[0][1] - centre[1]) > radius + 90) continue;
      if (o.k !== 'canopy') solids.push(r); else if (/-fuel\b/.test(o.id)) courts.push(forecourt(r)); if (o.k === 'house' && String(o.id).startsWith('H-')) school.push(r);
    }
  }

  const net = network(paved.length ? lines.flatMap((l) => (l.cls === 8 || l.cls === 14 ? outside(l, paved) : l)) : lines, seed); lap('network');
  arms(net);
  // corners only where a street that comes near has one: its ends count, however far away they are
  const all = chain(net), wide = max(radius, MAP * CELL / 2) + 60, here = new Set();
  for (const r of all) { r.near = r.pts.some((p, i) => i && crosses(r.pts[i - 1], p, centre[0], centre[1], wide)); if (r.near) for (const { e } of r.list) here.add(e.a).add(e.b); }
  for (const n of here) for (const a of n.arms) a.e.run.near = true;
  const runs = all.filter((r) => r.near && !r.list[0].e.high), edges = net.edges.filter((e) => e.run.near && !e.high), fillets = corners([...here].sort((a, b) => a.i - b.i));
  for (const r of runs) { r.t0 = r.A.cut; r.t1 = r.len - r.Z.cut; r.ok = r.t1 - r.t0 > 4; }
  // runs near a place
  const cells = new Map(), B = 40;
  for (const r of runs) { let k0 = null; for (let t = 0; t <= r.len + 10; t += 10) { const o = at(r, min(t, r.len)), k = floor(o.x / B) * 100003 + floor(o.z / B); if (k === k0) continue; k0 = k; let c = cells.get(k); if (!c) cells.set(k, c = new Set()); c.add(r); } }
  const near = (x, z) => { const s = new Set(); for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (const r of cells.get((floor(x / B) + a) * 100003 + floor(z / B) + b) || []) s.add(r); return s; };
  const groups = junctions(net);
  for (const r of runs) if (r.list.every(({ e }) => e.a.group === e.b.group && e.a.group.signal)) r.ok = false;   // inside a big junction there are no lanes
  free(runs, near); lap('corners');

  const cx = round(centre[0] / CELL) * CELL, cz = round(centre[1] / CELL) * CELL, half = max(MAP / 2, ceil(radius / CELL) + 3), n = 2 * half;
  const G = { n, x0: cx - half * CELL, z0: cz - half * CELL }, reach = ceil(radius / CELL);
  G.win = { i0: half - reach, i1: half + reach - 1, j0: half - reach, j1: half + reach - 1 };
  G.cell = (x, z) => { const i = floor((x - G.x0) / CELL), j = floor((z - G.z0) / CELL); return i < G.win.i0 || j < G.win.j0 || i > G.win.i1 || j > G.win.j1 ? -1 : j * n + i; };
  G.houses = solids.length > 0;
  G.sample = (a, x, z) => {
    const u = (x - G.x0) / CELL - 0.5, v = (z - G.z0) / CELL - 0.5, i = clamp(floor(u), 0, n - 2), j = clamp(floor(v), 0, n - 2), p = clamp(u - i, 0, 1), q = clamp(v - j, 0, 1), c = j * n + i;
    return (a[c] * (1 - p) + a[c + 1] * p) * (1 - q) + (a[c + n] * (1 - p) + a[c + n + 1] * p) * q;
  };
  raster(net, edges, fillets, solids, G); squares(paved, courts, G); lap('grid');
  pieces(net, edges, G); lap('pieces');
  const { kerb, land } = kerbsAndLand(G, net, fillets); lap('kerbs');
  const base = baseOf(G); lap('base');
  const { places, cuts } = furnish(net, fillets, runs, groups, G, seed, school, near); lap('places');
  const road = strips(runs, cuts, G); lap('road');
  const map = picture(G); lap('map');

  const N = new Map(), nodes = [], links = [], see = radius + 120;
  const nodeOf = (q) => { if (!N.has(q)) { N.set(q, nodes.length); nodes.push({ x: q.x, z: q.z, links: [], signal: !!q.signal }); } return N.get(q); };
  for (const e of net.edges) {
    if (!e.pts.some((p, i) => abs(p[0] - cx) < see && abs(p[1] - cz) < see || (i && crosses(e.pts[i - 1], p, cx, cz, see)))) continue;
    const a = nodeOf(e.a), b = nodeOf(e.b); nodes[a].links.push(links.length); if (b !== a) nodes[b].links.push(links.length);
    links.push({ pts: e.pts, width: e.hw * 2, oneway: e.oneway, lanes: e.lanes, cls: e.cls, speed: e.speed || null, name: e.name || null, nameEn: e.nameEn || null, a, b, len: e.len });
  }
  lap('links');
  times.all = +(clock() - T0).toFixed(1);
  return { road, base, kerb, land, map, places, links, nodes, stats: { times, strips: road.count, corners: fillets.length } };
}
function crosses(a, b, cx, cz, r) {                       // does the piece pass through the square?
  let u = 0, v = 1; for (const [p, d, c] of [[a[0], b[0] - a[0], cx], [a[1], b[1] - a[1], cz]]) { if (abs(d) < 1e-9) { if (abs(p - c) > r) return false; continue; } const s = (c - r - p) / d, t = (c + r - p) / d; u = max(u, min(s, t)); v = min(v, max(s, t)); }
  return u < v;
}

// --- kerbs and land ---------------------------------------------------------------
function kerbsAndLand(G, net, fillets) {
  const { s, h, lab, own, comp, info } = G, open = (c) => min(s[c] - 3, s[c] + h[c] - 10, h[c] - 1.5);
  const O = outlines(G, lab, (c, d) => {
    const a = lab[c], b = lab[d]; let u, v;
    if (a === OUT || b === OUT) return 0.5;
    if (a === ROAD || b === ROAD) { u = s[c]; v = s[d]; } else if (a + b === SIDE + OPEN) { u = open(c); v = open(d); } else if (a >= STRIP && b >= STRIP) { u = s[c] - 1.2; v = s[d] - 1.2; } else return 0.5;
    return u === v || (u > 0) === (v > 0) ? 0.5 : u / (u - v);
  });
  const { px, pz, la, lb } = O, offX = new Float64Array(O.n), offZ = new Float64Array(O.n), offN = new Uint8Array(O.n);
  const K = { p: [], n: [], a: [], i: [] };
  const painted = (p) => {                               // yellow and black here?
    const c = G.cell(px[p], pz[p]); if (c < 0) return 0;
    let land = c, road = c; if (s[c] <= 0) { for (const d of [1, -1, G.n, -G.n]) if (s[c + d] > 0) land = c + d; } else for (const d of [1, -1, G.n, -G.n]) if (s[c + d] <= 0) road = c + d;
    if (comp[land] && KINDS[G.lab[land]] === 2) return 1;
    const o = own[road]; if (o < 0) return o < -1 && fillets[-2 - o].n.paint ? 1 : 0;
    const e = net.edges[o]; if (big(e.cls)) return 1;
    const t = project(e, px[p], pz[p]).t; return (e.a.paint && t < e.A.cut + 8) || (e.b.paint && e.len - t < e.B.cut + 8) ? 1 : 0;
  };
  for (let l of strands(O)) {
    const q = l[l.length > 2 ? 1 : 0], q2 = O.forks.has(q) ? l[l.length - 1] : q, a = la[q2], b = lb[q2];
    if (a !== ROAD && b !== ROAD || a === OUT || b === OUT) { thin(O, l, a === OUT || b === OUT ? 0.4 : 0.1); continue; }
    // paint first, on the dense line, so that the change of colour is a point of its own
    const m = l.length, closed = l[0] === l[m - 1]; let paint = Uint8Array.from(l, painted);
    const turn = closed ? paint.findIndex((v, i) => i && v !== paint[i - 1]) : -1; if (turn > 0) { l = [...l.slice(turn, -1), ...l.slice(0, turn + 1)]; paint = Uint8Array.from(l, painted); }
    const length = [0]; for (let i = 1; i < m; i++) length.push(length[i - 1] + hypot(px[l[i]] - px[l[i - 1]], pz[l[i]] - pz[l[i - 1]]));
    for (let i = 0, j; i < m; i = j) { j = i; while (j < m && paint[j] === paint[i]) j++; if (i > 0 && j < m && length[j - 1] - length[i] < 3) paint.fill(paint[i - 1], i, j); }
    const fixed = []; for (let i = 1; i < m - 1; i++) if (paint[i] !== paint[i - 1]) fixed.push(i);
    thin(O, l, 0.012, fixed);
    const k = []; for (let i = 0; i < m; i++) if (O.keep[l[i]]) k.push(i);
    // steps shorter than the kerb is wide would fold its back edge
    const change = (i) => i > 0 && i < m - 1 && (paint[i] !== paint[i - 1] || paint[i] !== paint[i + 1]);
    for (let i = 1; i < k.length && k.length > 4;) {
      const p = l[k[i - 1]], q = l[k[i]]; if (hypot(px[p] - px[q], pz[p] - pz[q]) >= 0.16) { i++; continue; }
      const out = i < k.length - 1 && !change(k[i]) ? i : i > 1 && !change(k[i - 1]) ? i - 1 : -1; if (out < 0) { i++; continue; }
      O.keep[l[k[out]]] = 0; k.splice(out, 1); i = max(1, out - 1);
    }
    if (k.length < 2) continue;
    // which side is land?
    let left = 0; for (const i of k.slice(0, 5)) { if (i + 1 >= m) break; const c = G.cell((px[l[i]] + px[l[i + 1]]) / 2 + (pz[l[i + 1]] - pz[l[i]]) * 0.8, (pz[l[i]] + pz[l[i + 1]]) / 2 - (px[l[i + 1]] - px[l[i]]) * 0.8); if (c >= 0) left += s[c] > 0 ? 1 : -1; }
    if (left < 0) { l.reverse(); paint.reverse(); k.reverse(); for (let i = 0; i < k.length; i++) k[i] = m - 1 - k[i]; }
    // now land lies to the left of the way we go; (dz, -dx) points there
    let N, nrm;
    for (let round = 0; round < 6; round++) {
      N = []; for (let i = 1; i < k.length; i++) { const p = l[k[i - 1]], r = l[k[i]], dx = px[r] - px[p], dz = pz[r] - pz[p], w = hypot(dx, dz) || 1e-9; N.push([dz / w, -dx / w, w]); }
      nrm = k.map((_, i) => {
        let p = N[i - 1], r = N[i]; if (closed && !p) p = N[N.length - 1]; if (closed && !r) r = N[0]; p ||= r; r ||= p;
        const x = p[0] + r[0], z = p[1] + r[1], q = max(0.6, x * x + z * z) / 2;           // to the point where both back edges meet
        return [x / q, z / q, x / (hypot(x, z) || 1), z / (hypot(x, z) || 1)];
      });
      // a back edge that still runs backwards: leave out one of its two corners
      const bad = N.findIndex((x, i) => x[2] - KERB * ((nrm[i + 1][0] - nrm[i][0]) * x[1] - (nrm[i + 1][1] - nrm[i][1]) * x[0]) < 0.01); if (bad < 0 || k.length < 6) break;
      const out = bad + 1 < k.length - 1 && !change(k[bad + 1]) ? bad + 1 : bad > 0 && !change(k[bad]) ? bad : -1; if (out < 0) break;
      O.keep[l[k[out]]] = 0; k.splice(out, 1);
    }
    k.forEach((i, j) => { const p = l[i]; if (closed && j === k.length - 1) return; offX[p] += nrm[j][0]; offZ[p] += nrm[j][1]; offN[p]++; });
    // stripes come out whole on closed kerbs
    let total = 0; for (const x of N) total += x[2]; const scale = closed && total > 4 ? round(total / 2) * 2 / total : 1;
    let along = 0; const point = (i, col, m = along * scale) => {
      const p = l[k[i]], [ox, oz, ux, uz] = nrm[i], f = K.p.length / 3;
      // foot (a little under the road), upper edge, rounded shoulder, back
      for (const [o, y, nx, ny, v] of [[0, -0.03, -1, 0, 0], [0.004, HIGH - 0.03, -0.96, 0.28, 0.8], [0.03, HIGH, -0.28, 0.96, 1], [KERB, HIGH, 0, 1, 1]]) { K.p.push(px[p] + ox * o, y, pz[p] + oz * o); K.n.push(ux * nx, ny, uz * nx); K.a.push(m, col, v); }
      return f;
    };
    // The metres come from the road beside the kerb, not from the end of this line: that lies at the edge of the window and moves with it, and the stripes would jump
    const metres = (i) => {
      const p = l[k[i]], q = l[k[i + 1]], [nx, nz, w] = N[i], c = G.cell((px[p] + px[q]) / 2 - nx * 0.7, (pz[p] + pz[q]) / 2 - nz * 0.7), o = c < 0 ? -1 : own[c]; if (closed || o < 0) return null;
      const e = net.edges[o], a = project(e, px[p], pz[p]).t, b = project(e, px[q], pz[q]).t; return abs(abs(b - a) - w) < 0.12 * w + 0.03 ? [a, b] : null;
    };
    let f = -1, was = -1, end = 0;
    for (let i = 0; i + 1 < k.length; i++) {
      const col = paint[k[i] + 1], r = metres(i) || [end, end + N[i][2] * scale]; if (col !== was || abs(r[0] - end) > 0.02) f = point(i, col, r[0]); was = col; along += N[i][2]; end = r[1]; const g = point(i + 1, col, end);
      for (let v = 0; v < 3; v++) K.i.push(f + v, g + v, f + v + 1, g + v, g + v + 1, f + v + 1);
      f = g;
    }
  }
  const kerb = { position: new Float32Array(K.p), normal: new Float32Array(K.n), aKerb: new Float32Array(K.a), index: new Uint32Array(K.i) };

  // land begins at the back of the kerb
  const rings = loops(O, (l) => l > ROAD), LP = [], LA = [], LI = [];
  const X = (p) => px[p] + (offN[p] ? offX[p] / offN[p] * KERB : 0), Z = (p) => pz[p] + (offN[p] ? offZ[p] / offN[p] * KERB : 0);
  for (const r of rings) {
    const xs = r.l.map(X), zs = r.l.map(Z), m = xs.length, p = [], id = [];
    for (let i = 0; i < m; i++) {                         // points that only change the paint are not needed here
      const a = id.length ? id[id.length - 1] : (i + m - 1) % m, b = (i + 1) % m, dx = xs[b] - xs[a], dz = zs[b] - zs[a];
      if (offN[r.l[i]] === 1 && abs((xs[i] - xs[a]) * dz - (zs[i] - zs[a]) * dx) < 1e-4 * hypot(dx, dz)) continue;
      id.push(i); p.push(xs[i], zs[i]);
    }
    r.p = p; r.d = id.map((i) => (offN[r.l[i]] ? KERB : G.sample(s, xs[i], zs[i]))); r.sign = 1;
  }
  const biggest = rings.reduce((a, r) => { let v = 0; const p = r.p; for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) v += p[j] * p[i + 1] - p[i] * p[j + 1]; return abs(v) > abs(a) ? v : a; }, 0);
  for (const r of rings) r.sign = biggest > 0 ? 1 : -1;
  fill(rings, (o, all, flat, tri) => {
    const f = LP.length / 3, d = all.flatMap((r) => r.d), kind = KINDS[o.label];
    for (let i = 0; i < d.length; i++) { LP.push(flat[2 * i], HIGH, flat[2 * i + 1]); LA.push(kind, min(d[i], 8)); }
    push(LI, tri, f, flat);
  });
  return { kerb, land: { position: new Float32Array(LP), aLand: new Float32Array(LA), index: new Uint32Array(LI) } };
}
/** Triangles with their faces up; hair-thin ones are left out. */
function push(I, tri, f, flat) {
  for (let k = 0; k < tri.length; k += 3) {
    let a = tri[k], b = tri[k + 1], c = tri[k + 2]; const ax = flat[2 * a], az = flat[2 * a + 1], v = (flat[2 * b + 1] - az) * (flat[2 * c] - ax) - (flat[2 * b] - ax) * (flat[2 * c + 1] - az);
    if (abs(v) < 2e-5) continue; if (v < 0) [b, c] = [c, b]; I.push(f + a, f + b, f + c);
  }
}
function bare(s, deep, lab, rows, n, win) {
  for (let j = win.j0 + 2; j <= win.j1 - 2; j++) for (let i = win.i0 + 2, c = j * n + i; i <= win.i1 - 2; i++, c++) {
    if (s[c] >= 0 || deep[c] >= 0.36 || (deep[c] >= -0.02 && deep[c] >= -s[c] - 0.06)) continue;
    for (let k = -2; k <= 2; k++) { const p = c + k * n; rows[j + k] = 1; lab[p] = lab[p + 1] = lab[p - 1] = 1; if (k > -2 && k < 2) lab[p + 2] = lab[p - 2] = 1; }
  }
}
/** Asphalt wherever no strip lies, reaching a little under strips and kerbs. */
function baseOf(G) {
  // Where a strip's edge lies inside the road the asphalt below begins a little earlier, or slim gaps would stay open.
  const { n, win, s, deep } = G, lab = grid('base', Uint8Array, n * n, 0), rows = new Uint8Array(n);
  bare(s, deep, lab, rows, n, win);
  const O = outlines(G, lab, () => 0.5, rows); for (const l of strands(O)) thin(O, l, 0.4);
  const rings = loops(O, (l) => l === 1), P = [], I = [];
  for (const r of rings) r.p = r.l.flatMap((p) => [O.px[p], O.pz[p]]);
  let v = 0; for (const r of rings) { let a = 0; for (let i = 0, j = r.p.length - 2; i < r.p.length; j = i, i += 2) a += r.p[j] * r.p[i + 1] - r.p[i] * r.p[j + 1]; if (abs(a) > abs(v)) v = a; }
  for (const r of rings) r.sign = v > 0 ? 1 : -1;
  fill(rings, (o, all, flat, tri) => { const f = P.length / 3; for (let i = 0; i < flat.length; i += 2) P.push(flat[i], -0.01, flat[i + 1]); push(I, tri, f, flat); });
  return { position: new Float32Array(P), index: new Uint32Array(I) };
}

// --- strips -------------------------------------------------------------------------
function strips(runs, cuts, G) {
  const P = [], L = [], K = [], E = [], I = []; let count = 0;
  const lo = G.x0 + G.win.i0 * CELL, hi = G.x0 + (G.win.i1 + 1) * CELL, lz = G.z0 + G.win.j0 * CELL, hz = G.z0 + (G.win.j1 + 1) * CELL;
  for (const r of runs) {
    if (!r.ok) continue; const list = cuts.get(r) || []; let from = r.t0, e0 = r.A.kind || 0;
    for (const stop of [...list, r.t1]) {
      const to = stop, e1 = stop === r.t1 ? r.Z.kind || 0 : 2; count += lay(r, from, to, e0, e1, count) ? 1 : 0; from = to; e0 = 0;
    }
  }
  function lay(r, t0, t1, e0, e1, number) {
    const ts = [t0]; for (const t of r.cum) if (t > t0 + 0.05 && t < t1 - 0.05) ts.push(t);
    r.list.forEach(({ e, rev }, i) => { for (const t of [e.grow0 && 14, e.grow1 && e.len - 14]) { const u = r.at0[i] + (rev ? e.len - t : t); if (t && u > t0 + 0.05 && u < t1 - 0.05) ts.push(u); } });
    ts.push(t1); ts.sort((a, b) => a - b);
    let st = ts.map((t) => {
      const a = at(r, max(t - 1e-4, t === t0 ? t + 1e-4 : -1)), b = at(r, t === t1 ? t - 1e-4 : t + 1e-4), o = at(r, t), k = max(0.35, (1 + a.dx * b.dx + a.dz * b.dz)); let hw = r.hw;
      for (let i = 0; i < r.list.length; i++) { const { e, rev } = r.list[i], u = t - r.at0[i]; if ((e.grow0 || e.grow1) && u >= -0.01 && u <= e.len + 0.01) hw = max(hw, halfAt(e, rev ? e.len - u : u)); }
      const nx = -(a.dz + b.dz) / k, nz = (a.dx + b.dx) / k; return { t, hw, dx: b.dx, dz: b.dz, ax: a.dx, az: a.dz, x0: o.x - nx * hw, z0: o.z - nz * hw, x1: o.x + nx * hw, z1: o.z + nz * hw };
    });
    // where the inside of a tight bend would fold back, leave a station out
    for (let i = 1; i < st.length;) {
      const a = st[i - 1], b = st[i], ok = (b.x0 - a.x0) * a.dx + (b.z0 - a.z0) * a.dz > 0.02 && (b.x1 - a.x1) * a.dx + (b.z1 - a.z1) * a.dz > 0.02;
      if (ok) i++; else if (st.length <= 2) return false; else { st.splice(i === st.length - 1 ? i - 1 : i, 1); i = max(1, i - 1); }
    }
    // the outside of a sharper bend is round, like the kerb
    st = st.flatMap((q, i) => {
      const a = i && i < st.length - 1 ? atan2(q.ax * q.dz - q.az * q.dx, q.ax * q.dx + q.az * q.dz) : 0; if (abs(a) < 0.2) return [q];
      const m = ceil(abs(a) / 0.15), out = [], o = [(q.x0 + q.x1) / 2, (q.z0 + q.z1) / 2];
      for (let k = 0; k <= m; k++) { const w = a * k / m, x = q.ax * cos(w) - q.az * sin(w), z = q.ax * sin(w) + q.az * cos(w); out.push(a > 0 ? { ...q, x0: o[0] + z * q.hw, z0: o[1] - x * q.hw } : { ...q, x1: o[0] - z * q.hw, z1: o[1] + x * q.hw }); }
      return out;
    });
    const len = t1 - t0, seed = hash(floor(r.seed * 1e9), number === undefined ? 0 : round(t0)), two = (v) => (v < 0 ? 0 : 1); let f = -1;
    for (let i = 0; i < st.length; i++) {
      const q = st[i];
      if (i) { const p = st[i - 1]; if (max(p.x0, p.x1, q.x0, q.x1) < lo || min(p.x0, p.x1, q.x0, q.x1) > hi || max(p.z0, p.z1, q.z0, q.z1) < lz || min(p.z0, p.z1, q.z0, q.z1) > hz) { f = -1; continue; } }
      else continue;
      if (f < 0) { put(st[i - 1]); f = P.length / 3 - 2; } put(q); const g = f + 2; tri(f, f + 1, g); tri(g, f + 1, g + 1); f = g;
    }
    function tri(a, b, c) { if (abs((P[3 * b] - P[3 * a]) * (P[3 * c + 2] - P[3 * a + 2]) - (P[3 * b + 2] - P[3 * a + 2]) * (P[3 * c] - P[3 * a])) > 1e-4) I.push(a, b, c); }
    function put(q) { for (const sd of [-1, 1]) { P.push(two(sd) ? q.x1 : q.x0, 0, two(sd) ? q.z1 : q.z0); L.push(q.t - t0, sd * q.hw, q.hw, len); K.push(r.lanes, r.oneway ? 1 : 0, r.cls, seed); E.push(e0, e1); } }
    return true;
  }
  // faces up
  for (let k = 0; k < I.length; k += 3) { const [a, b, c] = [I[k], I[k + 1], I[k + 2]]; if ((P[3 * b + 2] - P[3 * a + 2]) * (P[3 * c] - P[3 * a]) - (P[3 * b] - P[3 * a]) * (P[3 * c + 2] - P[3 * a + 2]) < 0) { I[k + 1] = c; I[k + 2] = b; } }
  return { position: new Float32Array(P), aLine: new Float32Array(L), aKind: new Float32Array(K), aEnds: new Float32Array(E), index: new Uint32Array(I), count };
}

// --- the picture of the ground ----------------------------------------------------------
const byte = (v) => (v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0);
function picture(G) {
  const { n, s, h, comp, info, lab, wear, win, laid } = G, data = new Uint8Array(MAP * MAP * 4), o = n / 2 - MAP / 2;
  const all = new Uint32Array(data.buffer);
  const next = [-1, 1, -n, n, -2, 2, -2 * n, 2 * n];
  for (let j = 0, k = 0; j < MAP; j++) for (let i = 0, c = (j + o) * n + o; i < MAP; i++, c++, k++) {
    const d = s[c];
    let l = lab[c]; if (l === ROAD && d > -1.2) for (let q = 0; q < 8; q++) if (lab[c + next[q]] > ROAD) { l = lab[c + next[q]]; break; }   // so that filtering does not bleed
    all[k] = (byte(128 + 16 * d) | (byte(h[c] * 16) << 8) | ((l === OUT ? (d > 3 ? 0 : 64) : laid[c] && l !== ROAD ? (laid[c] === 2 ? 224 : 255) : KINDS[l] * 64) << 16) | (wear[c] << 24)) >>> 0;   // r, g, b, a in one go
  }
  return { size: MAP, metres: MAP * CELL, x: G.x0 + o * CELL, z: G.z0 + o * CELL, data };
}

// === 5. junctions ===========================================================================
/** Nodes that are one junction for a driver, who gives way to whom, and which kerbs are painted. */
function junctions(net) {
  const up = net.nodes.map((_, i) => i), root = (a) => { while (up[a] !== a) a = up[a] = up[up[a]]; return a; };
  for (const e of net.edges) {
    if (e.len > 48 || e.a === e.b) continue;            // a short piece across the strip between two carriageways
    const p = e.a.arms.filter((x) => x.e !== e && x.e.oneway && x.e.cls <= 4), q = e.b.arms.filter((x) => x.e !== e && x.e.oneway && x.e.cls <= 4), way = (x) => (x.end ? x.h + 180 : x.h);
    if (p.some((x) => q.some((y) => { const t = abs(turnOf(way(x), way(y))); return t > 150 || (t < 30 && e.oneway && e.cls <= 4 && e.len < 40); }))) up[max(root(e.a.i), root(e.b.i))] = min(root(e.a.i), root(e.b.i));
  }
  const groups = new Map();
  for (const n of net.nodes) { const r = root(n.i); let g = groups.get(r); if (!g) groups.set(r, g = { nodes: [], arms: [] }); g.nodes.push(n); n.group = g; }
  for (const g of groups.values()) {
    for (const n of g.nodes) for (const a of n.arms) { a.inner = a.e.a.group === a.e.b.group && a.e.a !== a.e.b; a.into = !a.e.oneway || a.end === 1; a.from = !a.e.oneway || a.end === 0; if (!a.inner) g.arms.push(a); }
    const main = g.arms.filter((a) => a.e.cls >= 2 && a.e.cls <= 4), has = (h) => main.some((a) => abs(turnOf(a.h, h)) < 35);
    g.over = g.nodes.some((n) => n.over);               // a bridge, drawn flat: nobody stops there
    g.signal = !g.over && main.some((a) => has(a.h + 180) && has(a.h + 90) && has(a.h - 90));
    for (const n of g.nodes) {
      n.signal = g.signal; const top = min(...n.arms.map((a) => rank(a.e.cls)));
      n.paint = n.arms.length > 1 && !n.over && (top < 5 || n.seed < 0.5);
      for (const a of n.arms) {
        a.kind = 0; if (a.pass || n.over || n.arms.length < 2) continue;
        if (g.signal) { if (!a.inner) a.kind = 2; continue; }
        const stem = a.e.cls >= 5 && a.e.cls <= 7 && n.arms.length === 3 && !n.arms.some((b) => b !== a && abs(turnOf(a.h + 180, b.h)) < 35);      // the leg of a T between small streets gives way
        if (!a.into || !(stem || n.arms.some((b) => b !== a && b.e.cls <= 4 && rank(b.e.cls) < rank(a.e.cls)))) continue;
        a.rule = isLink(a.e.cls) || (stem && !n.arms.some((b) => b !== a && b.e.cls <= 4)) || (a.e.oneway && n.arms.some((b) => b !== a && abs(turnOf(a.h, b.h)) < 40)) ? 'yield' : 'stop'; if (a.rule === 'stop') a.kind = 1;
      }
    }
  }
  return [...groups.values()];
}

// === 6. things beside the road ================================================================
function furnish(net, fillets, runs, groups, G, seed, school, near) {
  const lamps = [], places = [], cuts = new Map(), S = (x, z) => G.sample(G.s, x, z), H = (x, z) => G.sample(G.h, x, z), r2 = (v) => round(v * 100) / 100;
  const chance = (x, z, k) => hash(...seed(x, z), k), taken = new Map(), kindAt = (x, z) => { const c = G.cell(x, z); return c < 0 ? 0 : KINDS[G.lab[c]]; };
  const inWin = (r) => r.ok && r.pts.length > 1;
  /** Puts something up if there is room: clear of the road by `s`, of walls by `h`, of other things by the sum of both radii. A town square stays free. */
  const put = (o, r, { s = 0.35, h = 0.72, only = 0 } = {}) => {
    if (G.cell(o.x, o.z) < 0 || G.laid[G.cell(o.x, o.z)] || (only && kindAt(o.x, o.z) !== only) || S(o.x, o.z) < s || H(o.x, o.z) < h) return null;
    if (o.k === 'lamp') { if (lamps.some((q) => hypot(q.x - o.x, q.z - o.z) < 15 && abs(turnOf(q.h, o.h)) < 60)) return null; }
    const a = floor(o.x / 8), b = floor(o.z / 8);
    for (let i = a - 1; i <= a + 1; i++) for (let j = b - 1; j <= b + 1; j++) for (const q of taken.get(i * 100003 + j) || []) if (hypot(q.x - o.x, q.z - o.z) < q.r + r) return null;
    const k = a * 100003 + b; let c = taken.get(k); if (!c) taken.set(k, c = []); c.push({ x: o.x, z: o.z, r });
    o.x = r2(o.x); o.z = r2(o.z); if (o.h !== undefined) o.h = r2((o.h % 360 + 360) % 360); places.push(o); if (o.k === 'lamp') lamps.push(o); return o;
  };
  /** Beside a run: t metres along, `off` metres behind the road's edge on side 1 (right) or -1. */
  const beside = (r, t, side, off) => { const o = at(r, t), q = r.hw + off; return { x: o.x - o.dz * side * q, z: o.z + o.dx * side * q, h: headingOf(o.dx, o.dz), dx: o.dx, dz: o.dz }; };
  const tryAlong = (r, t, side, off, make, rad, opt, steps = [0, 1.5, -1.5, 3, -3, 5, -5]) => { for (const d of steps) { if (t + d < r.t0 || t + d > r.t1) continue; const p = beside(r, t + d, side, off), o = put(make(p), rad, opt); if (o) return o; } return null; };
  const edgeAt = (r, t) => { let i = 0; while (i + 1 < r.at0.length && r.at0[i + 1] <= t) i++; return r.list[i].e; };
  const seen = runs.filter((r) => inWin(r) && r.pts.some((p, i) => G.cell(p[0], p[1]) >= 0 || (i && crosses(r.pts[i - 1], p, G.x0 + G.n * CELL / 2, G.z0 + G.n * CELL / 2, (G.win.i1 - G.win.i0) * CELL / 2))));
  // where a junction's arm meets the run: metres along, and which way drivers go towards the junction
  const mouth = (a) => { const r = a.e.run, first = r.A === a; return { r, t: first ? r.t0 : r.t1, dir: first ? -1 : 1 }; };

  // --- signals and signs at junctions
  const named = [];
  for (const g of groups) {
    if (!g.nodes.some((n) => G.cell(n.x, n.z) >= 0)) continue;
    for (const n of g.nodes) for (const a of n.arms) {
      if (a.pass || a.inner || !a.e.run.ok || !a.into) continue; const { r, t, dir } = mouth(a), h = dir > 0 ? 0 : 180, back = t - dir * 1.2;
      if (g.signal) {
        const wide = (r.oneway ? r.lanes : r.lanes / 2) >= 2;
        tryAlong(r, back, dir, 0.75, (p) => ({ k: 'signal', x: p.x, z: p.z, h: p.h + h, arm: wide ? 6 : 0 }), 0.6, {}, [0, -dir, -2 * dir, -3 * dir]);
        if (r.oneway) tryAlong(r, back, -dir, 0.75, (p) => ({ k: 'signal', x: p.x, z: p.z, h: p.h + h, arm: 0 }), 0.6, {}, [0, -dir, -2 * dir, -3 * dir]);
      } else if (a.rule) tryAlong(r, back, dir, 0.75, (p) => ({ k: 'sign', t: a.rule, x: p.x, z: p.z, h: p.h + h, v: null }), 0.5, {}, [0, -dir, -2 * dir, -3 * dir, -5 * dir]);
    }
    // the nose of the strip between the carriageways: keep right
    for (const n of g.nodes) for (const a of n.arms) {
      const r = a.e.run; if (!r.ok || !r.oneway || r.cls > 4 || r.A !== a || r.t1 - r.t0 < 40 || n.arms.length < 3) continue;
      for (const d of [-10, -8.5, -7, -5.5, -4, -2.5, -1, 1, 3, 5]) { const m = r.t0 + d > 0 && G.across(r, r.t0 + d, -1); if (m && !m.same && m.w >= 1.5 && put({ k: 'sign', t: 'keepright', x: m.x, z: m.z, h: headingOf(at(r, r.t0 + d).dx, at(r, r.t0 + d).dz), v: null }, 0.5, { s: 0.8 })) break; }
    }
    // light for the middle of a big junction
    if (g.signal) for (const f of fillets) if (f.n.group === g && f.r > 5 && f.gap > 42 && f.gap < 140) {
      const d = hypot(f.n.x - f.c[0], f.n.z - f.c[1]) || 1, ux = (f.n.x - f.c[0]) / d, uz = (f.n.z - f.c[1]) / d, w = f.r - 1.6;
      put({ k: 'lamp', x: f.c[0] + ux * w, z: f.c[1] + uz * w, h: headingOf(ux, uz), arms: 1, high: 9 }, 1.2);
    }
    // the names of the streets that meet here
    const names = []; let any = 0; for (const a of [...g.arms].sort((p, q) => rank(p.e.cls) - rank(q.e.cls))) {
      any++; const { name, nameEn } = a.e; if (!name && !nameEn || names.some((x) => x.ar === (name || null) && x.en === (nameEn || null))) continue;
      names.push({ ar: name || null, en: nameEn || null, h: r2(a.h % 180) });
    }
    const real = g.nodes.length > 1 || g.nodes[0].arms.length > 2 || (g.nodes[0].arms.length === 2 && abs(turnOf(g.nodes[0].arms[0].h, g.nodes[0].arms[1].h)) < 128 && names.length > 1);
    if (!real || !names.length || g.nodes.every((n) => n.over)) continue;
    const all = names.map((x) => `${x.ar}|${x.en}`).sort().join(), same = named.filter((q) => q.all === all);
    const spots = [];
    for (const f of fillets) if (f.n.group === g) {
      const d = hypot(f.n.x - f.c[0], f.n.z - f.c[1]) || 1, ux = (f.n.x - f.c[0]) / d, uz = (f.n.z - f.c[1]) / d, list = [];
      for (const b of [0.9, 0.75, 1.3, 1.8]) if (f.r > b) list.push([f.c[0] + ux * (f.r - b), f.c[1] + uz * (f.r - b)]);
      for (const q of [1, 2.5, 4, 6, 9]) for (const [arm, t, side] of [[f.a, f.ta, 1], [f.b, f.tb, -1]]) {   // or a little further along either kerb
        if (t + q > arm.e.len) continue; const o = at(arm.e, arm.end ? arm.e.len - t - q : t + q), s = (arm.end ? -1 : 1) * side, w = arm.e.hw + 0.85; list.push([o.x - o.dz * s * w, o.z + o.dx * s * w]);
      }
      spots.push({ list, f, rate: chance(f.c[0], f.c[1], 5) + (list.length && kindAt(...list[0]) === 1 ? 0 : 2) + (f.gap > 42 && f.gap < 140 ? 0 : 3) });
    }
    spots.sort((p, q) => p.rate - q.rate); let left = g.signal || g.nodes.length > 2 ? 2 : 1, first = null;
    for (const s of spots) {
      if (!left) break; if (first && hypot(s.f.c[0] - first.x, s.f.c[1] - first.z) < 22) continue;
      if (same.some((q) => hypot(s.f.c[0] - q.x, s.f.c[1] - q.z) < 26)) { left--; continue; }     // two halves of one junction need one post
      for (const [x, z] of s.list) { const o = put({ k: 'sign', t: 'name', x, z, h: names[0].h, names: names.slice(0, 4) }, 0.5); if (o) { first ||= o; left--; named.push({ x, z, all }); break; } }
    }
  }

  // --- the school: a crossing with signs, on the street that passes closest
  if (school.length) {
    let best = null;
    for (const r of seen) { if (r.cls < 5 || r.cls > 8 || r.t1 - r.t0 < 60 || project(r, school[0][0][0], school[0][0][1]).d > 150) continue;
      for (let t = r.t0 + 25; t < r.t1 - 25; t += 6) { const o = at(r, t); let d = 0; for (const p of school) { let m = 1e9; for (const [x, z] of p) m = min(m, hypot(x - o.x, z - o.z)); d = d ? min(d, m) : m; } if (!best || d < best.d) best = { d, r, t }; } }
    if (best && best.d < 45) {
      let x = 0, z = 0, m = 0; for (const p of school) for (const q of p) { x += q[0]; z += q[1]; m++; }
      const { r } = best, t = clamp(project(r, x / m, z / m).t, r.t0 + 25, r.t1 - 25); cuts.set(r, [t]); r.zebra = t;
      for (const dir of [1, -1]) {
        const h = dir > 0 ? 0 : 180;
        tryAlong(r, t - dir * 6.5, dir, 0.75, (p) => ({ k: 'sign', t: 'crossing', x: p.x, z: p.z, h: p.h + h, v: null }), 0.5);
        tryAlong(r, clamp(t - dir * 45, r.t0 + 6, r.t1 - 6), dir, 0.75, (p) => ({ k: 'sign', t: 'school', x: p.x, z: p.z, h: p.h + h, v: null }), 0.5);
        for (const d of [-5.4, 0.8]) for (const s of [0, 1]) tryAlong(r, t + d + (s ? 0 : 0), dir, 0.55 + s * 1.3, (p) => ({ k: 'bollard', x: p.x, z: p.z, h: p.h }), 0.2, {}, [0]);
      }
    }
  }

  for (const r of seen) {
    const len = r.t1 - r.t0, quiet = r.cls >= 5 && r.cls <= 8;
    // --- gantries before big junctions
    if (r.oneway && r.cls <= 3) {
      const stops = r.list.map(({ e, rev }, i) => ({ n: rev ? e.a : e.b, t: r.at0[i] + e.len }));
      for (const { n, t } of stops) {
        const h0 = headingOf(at(r, t - 5).dx, at(r, t - 5).dz), others = n.group.arms.filter((a) => a.from && a.e.cls <= 3 && abs(turnOf(h0, a.h)) > 40 && abs(turnOf(h0, a.h)) < 140); if (!others.length) continue;
        const own = edgeAt(r, max(0, t - 100)), boards = []; if (own.name || own.nameEn) boards.push({ ar: own.name || null, en: own.nameEn || null, arrow: 'up', colour: 'blue' });
        for (const a of others) { const { name, nameEn } = a.e, arrow = turnOf(h0, a.h) > 0 ? 'right' : 'left'; if ((name || nameEn) && !boards.some((b) => b.arrow === arrow)) boards.push({ ar: name || null, en: nameEn || null, arrow, colour: 'green' }); }
        if (boards.length < 2) continue; const q = t - (n.group.nodes.length > 1 ? 110 : 90); if (q < r.t0 + 15) continue;
        const o = at(r, q); if (G.cell(o.x, o.z) < 0) continue; const order = { left: 0, up: 1, right: 2 }; boards.sort((a, b) => order[a.arrow] - order[b.arrow]);
        const feet = [-1, 1].map((s) => beside(r, q, s, 0.9)); if (feet.some((p) => S(p.x, p.z) < 0.35 || H(p.x, p.z) < 0.8)) continue;
        for (const p of feet) { const k = floor(p.x / 8) * 100003 + floor(p.z / 8); if (!taken.get(k)) taken.set(k, []); taken.get(k).push({ x: p.x, z: p.z, r: 0.8 }); }
        places.push({ k: 'gantry', x: r2(o.x), z: r2(o.z), h: r2(headingOf(o.dx, o.dz)), w: r2(2 * r.hw), boards });
      }
    }
    // --- speed limits where a longer stretch begins
    if (len >= 150) for (const dir of r.oneway ? [1] : [1, -1]) {
      const t = dir > 0 ? r.t0 + 16 : r.t1 - 16, v = edgeAt(r, t).speed; if (!(v >= 30)) continue;
      tryAlong(r, t, dir, 0.75, (p) => ({ k: 'sign', t: 'limit', x: p.x, z: p.z, h: p.h + (dir > 0 ? 0 : 180), v: round(v / 10) * 10 }), 0.5);
    }
    // --- humps
    r.humps = [];
    if (quiet && !r.oneway && len >= 110) {
      const m = max(1, round(len / 175)), step = len / m;
      for (let i = 0; i < m; i++) {
        let t = r.t0 + step * (i + 0.5); if (r.zebra && abs(t - r.zebra) < 30) t = r.zebra + (t >= r.zebra ? 34 : -34); if (t < r.t0 + 22 || t > r.t1 - 22) continue;
        const o = at(r, t); if (G.cell(o.x, o.z) < 0) continue; r.humps.push(t); places.push({ k: 'hump', x: r2(o.x), z: r2(o.z), h: r2(headingOf(o.dx, o.dz)), w: r2(2 * r.hw) });
        for (const dir of [1, -1]) tryAlong(r, t - dir * 18, dir, 0.75, (p) => ({ k: 'sign', t: 'hump', x: p.x, z: p.z, h: p.h + (dir > 0 ? 0 : 180), v: null }), 0.5);
      }
    }
  }

  for (const r of seen) {
    const len = r.t1 - r.t0, quiet = r.cls >= 5, mid = at(r, r.len / 2), h = headingOf(mid.dx, mid.dz);
    // --- the strip between two carriageways: seen from the one that runs east of north
    if (r.oneway && r.cls <= 4) for (const side of [-1, 1]) {   // on the left the other direction, on the right perhaps the road beside
      let i = 0;
      for (let t = r.t0 + 7; t < r.t1 - 5; t += 9, i++) {
        const m = G.across(r, t, side);
        if (!m && side < 0) {                             // a slip road lies between: one row along our own kerb
          const p = beside(r, t, side, 2.7); if (kindAt(p.x, p.z) !== 2) continue; const c = chance(p.x, p.z, 71);
          if (i % 4 === 0) { const q = beside(r, t, side, 0.85); put({ k: 'lamp', x: q.x, z: q.z, h: q.h + 90, arms: 1, high: 9 }, 0.8, { s: 0.6 }); }
          if (c < 0.75) put({ k: 'palm', x: p.x, z: p.z, s: r2(0.85 + 0.35 * chance(p.x, p.z, 72)) }, 1.6, { s: 1 }); else put({ k: 'bush', x: p.x, z: p.z, s: 1 }, 0.9, { s: 1 });
          if (c > 0.4) { const q = beside(r, t + 4.5, side, 2.7); if (kindAt(q.x, q.z) === 2) put({ k: 'hedge', x: q.x, z: q.z, h: q.h, l: r2(4 + 1.5 * c) }, 2, { s: 1.2 }); }
          continue;
        }
        if (!m || m.w < 1.5) continue; if (side > 0 ? !m.same : m.same || h >= 180) continue;
        const u = at(r, t), hd = headingOf(u.dx, u.dz), row = (off, q = 0) => ({ x: m.x + m.nx * off + u.dx * q, z: m.z + m.nz * off + u.dz * q }), c = (k) => chance(m.x, m.z, k);
        if (m.w <= 9) {
          if (i % 4 === 0) { put({ k: 'lamp', ...row(0), h: headingOf(m.nx, m.nz) + 180, arms: 2, high: 9 }, 0.8, { s: 0.6 }); }
          else if (m.w >= 2) put({ k: 'palm', ...row(0), s: r2(0.85 + 0.3 * c(11)) }, 1.5, { s: 0.75 });
          if (m.w >= 2.6 && c(12) < 0.5) put({ k: 'hedge', ...row(0, 4.5), h: hd, l: r2(4 + 1.6 * c(13)) }, 2, { s: 1 });
          else if (c(12) < 0.86) for (const q of [3, 4.6, 6.1]) put({ k: 'bush', ...row((c(q * 10) - 0.5) * max(0, m.w - 2), q), s: r2(0.7 + 0.5 * c(q * 10 + 1)) }, 0.55, { s: 0.6 });
        } else {
          // a wide one: lamps along both kerbs, a row of palms behind each, loose planting between
          for (const sd of [-1, 1]) {
            const e = sd * (m.w / 2 - 2.6);
            if (i % 4 === (sd > 0 ? 2 : 0)) put({ k: 'lamp', ...row(sd * (m.w / 2 - 0.85)), h: headingOf(m.nx * sd, m.nz * sd), arms: 1, high: 9 }, 0.8, { s: 0.6 });
            put({ k: 'palm', ...row(e, sd * 1.5), s: r2(0.85 + 0.35 * c(14 + sd)) }, 1.6, { s: 1 });
            if (c(17 + sd) < 0.55) put({ k: 'hedge', ...row(e, sd * 1.5 + 4.5), h: hd, l: r2(4 + 1.5 * c(20 + sd)) }, 2, { s: 1.2 });
          }
          for (let q = 0; q < 3; q++) if (c(30 + q) < 0.6) put({ k: q === 0 && c(40) < 0.35 ? 'tree' : 'bush', ...row((c(50 + q) - 0.5) * (m.w - 8), q * 3), s: r2(0.7 + 0.6 * c(60 + q)) }, 0.9, { s: 2 });
        }
      }
    }
    // --- lamps along the kerb: always the same side of a street
    const lampSide = quiet ? ((h + 22) % 360 < 180 ? 1 : -1) * (textHash(edgeAt(r, r.len / 2).name || `${round(h % 180)}`) & 1 ? 1 : -1) : 1;
    if (len > 22) {
      const m = max(1, round(len / 35)), step = len / m;
      for (let i = 0; i < m; i++) for (const sd of [lampSide]) {
        const t = r.t0 + step * (i + 0.5), make = (p) => ({ k: 'lamp', x: p.x, z: p.z, h: p.h + (sd > 0 ? -90 : 90), arms: 1, high: 9 }), nb = r.humps?.some((q) => abs(q - t) < 2) || abs((r.zebra ?? 1e9) - t) < 4 ? 4 : 0;
        if (r.cls === 4 && r.lanes < 3 && (G.across(r, t, -1)?.w ?? 0) >= 1.5) continue;     // the lamps in the middle are enough
        if (quiet && kindAt(beside(r, t, sd, 0.85).x, beside(r, t, sd, 0.85).z) > 1) continue;     // slip roads across the green strip borrow its light
        tryAlong(r, t + nb, sd, 0.85, make, 2) || tryAlong(r, t + nb, sd, 0.6, make, 2);
      }
    }
    // --- palms and trees here and there where the pavement is wide
    if (r.cls <= 4 || isLink(r.cls)) for (let t = r.t0 + 9; t < r.t1 - 6; t += 9) { const p = beside(r, t, 1, 1.9); if (chance(p.x, p.z, 21) < 0.42 && kindAt(p.x, p.z) === 1) put({ k: 'palm', x: p.x, z: p.z, s: r2(0.8 + 0.35 * chance(p.x, p.z, 22)) }, 1.5, { s: 1.2, h: 1.6 }); }
    else for (let t = r.t0 + 8; t < r.t1 - 6; t += 8) for (const sd of [-1, 1]) { const p = beside(r, t, sd, 1.75), c = chance(p.x, p.z, 23); if (c < 0.13 && kindAt(p.x, p.z) === 1) put({ k: c < 0.05 ? 'palm' : 'tree', x: p.x, z: p.z, s: r2(0.6 + 0.35 * chance(p.x, p.z, 24)) }, 1.3, { s: 1, h: 0.9 }); }
    // --- cabinets and bins
    if (quiet && len > 40) {
      const c = chance(mid.x, mid.z, 31);
      if (c < 0.6) tryAlong(r, r.t0 + 9 + 6 * c, -lampSide, 2.35, (p) => ({ k: 'cabinet', x: p.x, z: p.z, h: p.h + (lampSide > 0 ? 90 : -90) }), 0.9, { s: 0.9, h: 0.8, only: 1 });
      for (let t = r.t0 + 26; t < r.t1 - 12; t += 47) { const p = beside(r, t, -lampSide, 1.1); if (chance(p.x, p.z, 32) < 0.5) put({ k: 'bin', x: p.x, z: p.z, h: p.h + (lampSide > 0 ? 90 : -90) }, 0.7, { s: 0.9, only: 1 }); }
    }
    // --- parked cars
    if (quiet && r.cls <= 7 && !r.oneway && r.hw >= 3 && len > 24) {
      const step = 6.4, m = floor((len - 18 - 5) / step), off = (len - m * step) / 2;
      for (let i = 0; i < m; i++) {
        const t = r.t0 + off + step * (i + 0.5); if (r.humps?.some((q) => abs(q - t) < 6) || abs((r.zebra ?? 1e9) - 2 - t) < 11) continue;
        const o = at(r, t), one = chance(o.x, o.z, 41), sd = one < 0.25 ? 1 : one > 0.75 ? -1 : 0; if (!sd) continue;   // never on both sides at once: someone has to get through
        const w = r.hw - 0.25 - 0.93, x = o.x - o.dz * sd * w, z = o.z + o.dx * sd * w; if (G.cell(x, z) < 0 || S(x, z) > -1.1) continue;
        places.push({ k: 'car', x: r2(x), z: r2(z), h: r2((headingOf(o.dx, o.dz) + (sd > 0 ? 0 : 180) + (chance(o.x, o.z, 42) - 0.5) * 2 + 360) % 360), seed: r2(chance(o.x, o.z, 43)) });
      }
    }
  }
  return { places, cuts };
}

/** All buffers of a plan, to hand it over without copying. */
export function buffers(p) {
  const out = [p.map.data.buffer]; for (const k of ['road', 'base', 'kerb', 'land']) for (const v of Object.values(p[k])) if (ArrayBuffer.isView(v)) out.push(v.buffer); return out;
}
