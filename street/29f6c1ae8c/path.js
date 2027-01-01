/**
 * From the middle line of a route to the path of a real car, and how fast it
 * drives there. Pure JavaScript without DOM or three.js: it runs in a worker,
 * in Node and later in the phone app.
 *
 * Space: metres, x east, z SOUTH. Headings here are radians clockwise from
 * north; a right turn makes them larger, so curvature to the right is positive.
 */

const RAD = Math.PI / 180;
const DS = 0.5;                       // metres between two samples of the path
const SHARP = 35 * RAD;               // from here on a bend is a turn at a junction
const BACK = 150 * RAD;               // and from here on a U-turn
const RIGHT = 7.8, LEFT = 13;         // size of a turn by 90 degrees; at its tightest the radius is 0.82 of it
export const LIMITS = { side: 2.5, brake: 2.0, push: 1.9, bend: 1 / 5.4 };

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const step = (x) => { const t = clamp(x, 0, 1); return t * t * (3 - 2 * t); };
const headingOf = (a, b) => Math.atan2(b[0] - a[0], a[1] - b[1]);
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** km/h, from the sign if there is a believable one, else what is usual on such a road */
export function speedLimit(link) {
  if (!link) return 40;
  if (link.speed >= 30) return Math.min(link.speed, 120);
  const usual = [110, 90, 80, 60, 60, 40, 40, 25, 25, 70, 60, 50, 50, 40, 30][link.cls];
  return usual ?? 40;
}

/** Metres to the right of the middle line, for the middle of the rightmost and the leftmost lane one may drive in. */
export function lanesOf(link) {
  const width = link?.width || 7, oneway = !!link?.oneway;
  const all = Math.max(1, Math.round(link?.lanes || width / 3.5)), lane = width / all;
  if (oneway) return { right: width / 2 - lane / 2, left: lane / 2 - width / 2 };
  if (all < 2) return { right: Math.min(width / 4, 1.2), left: Math.min(width / 4, 1.2) };
  return { right: width / 2 - lane / 2, left: all >= 4 ? lane / 2 : width / 2 - lane / 2 };
}

/** Finds the street that a piece of the route belongs to, up to so many metres beside its middle line. */
export function linkFinder(links, reach = 7) {
  const CELL = 40, cells = new Map(), key = (i, j) => i * 73856093 + j;
  (links || []).forEach((l, n) => {
    for (let i = 0; i + 1 < l.pts.length; i++) {
      const a = l.pts[i], b = l.pts[i + 1], len = far(a, b), seg = [n, a[0], a[1], b[0], b[1]], seen = new Set();
      if (len < 0.01) continue;
      for (let s = 0; s <= len + CELL / 4; s += CELL / 4) {
        const t = Math.min(1, s / len), k = key(Math.floor((a[0] + (b[0] - a[0]) * t) / CELL), Math.floor((a[1] + (b[1] - a[1]) * t) / CELL));
        if (seen.has(k)) continue;
        seen.add(k);
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(seg);
      }
    }
  });
  /** h: heading of the route there. -> the number of the link, or -1 */
  return (x, z, h, before = -1) => {
    let best = -1, least = reach + 2;
    const ci = Math.floor(x / CELL), cj = Math.floor(z / CELL), fx = Math.sin(h), fz = -Math.cos(h);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      for (const [n, ax, az, bx, bz] of cells.get(key(i, j)) || []) {
        const dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz), t = clamp(((x - ax) * dx + (z - az) * dz) / (l * l), 0, 1);
        const d = Math.hypot(ax + dx * t - x, az + dz * t - z);
        if (d > reach) continue;
        let along = (dx * fx + dz * fz) / l;
        if (!links[n].oneway) along = Math.abs(along);
        if (along < 0.85) continue;
        const cost = d + (1 - along) * 30 - (n === before ? 0.7 : 0);
        if (cost < least) { least = cost; best = n; }
      }
    }
    return best;
  };
}

/** Leaves out points that a line does not need (Douglas and Peucker). */
function simplify(p, tolerance) {
  const keep = new Uint8Array(p.length), stack = [[0, p.length - 1]];
  keep[0] = keep[p.length - 1] = 1;
  while (stack.length) {
    const [a, b] = stack.pop();
    let most = tolerance, at = -1;
    const dx = p[b][0] - p[a][0], dz = p[b][1] - p[a][1], l2 = dx * dx + dz * dz;
    for (let i = a + 1; i < b; i++) {
      const t = l2 ? clamp(((p[i][0] - p[a][0]) * dx + (p[i][1] - p[a][1]) * dz) / l2, 0, 1) : 0;
      const d = Math.hypot(p[a][0] + dx * t - p[i][0], p[a][1] + dz * t - p[i][1]);
      if (d > most) { most = d; at = i; }
    }
    if (at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
  }
  return p.filter((_, i) => keep[i]);
}

/** Where the line through a along ha meets the line through b along hb, or null when they are nearly parallel. */
function meet(a, ha, b, hb) {
  const ax = Math.sin(ha), az = -Math.cos(ha), bx = Math.sin(hb), bz = -Math.cos(hb), c = ax * bz - az * bx;
  if (Math.abs(c) < 0.08) return null;
  const t = ((b[0] - a[0]) * bz - (b[1] - a[1]) * bx) / c;
  return [a[0] + ax * t, a[1] + az * t];
}

/** Junctions are drawn with little jogs, doubled points and dead spikes. No car drives those. */
function tidy(line) {
  let p = line.filter((q, i) => !i || far(q, line[i - 1]) > 0.05).map((q) => [q[0], q[1]]);
  if (p.length < 2) return p;
  p = simplify(p, 0.15);
  for (let round = 0; round < 60; round++) {
    let changed = false;
    for (let i = 1; i + 1 < p.length; i++) {
      const a = far(p[i - 1], p[i]), b = far(p[i], p[i + 1]), turn = Math.abs(wrap(headingOf(p[i], p[i + 1]) - headingOf(p[i - 1], p[i])));
      if (turn > BACK && Math.min(a, b) < 12) { p.splice(i, 1); changed = true; break; }                 // a spike
      if (i + 2 >= p.length || b > 7) continue;
      const h0 = headingOf(p[i - 1], p[i]), h1 = headingOf(p[i], p[i + 1]), h2 = headingOf(p[i + 1], p[i + 2]);
      const t1 = wrap(h1 - h0), t2 = wrap(h2 - h1);
      if (Math.min(Math.abs(t1), Math.abs(t2)) < 0.3 || Math.abs(t1 + t2) > BACK) continue;
      const x = t1 * t2 > 0 ? meet(p[i], h0, p[i + 1], h2) : null, mid = [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2];
      if (x && far(x, mid) < 12) p.splice(i, 2, x);                                                        // one corner instead of two
      else {                                                                                              // or a slant instead of a jog
        const u = Math.min(12, a * 0.45), w = Math.min(12, far(p[i + 1], p[i + 2]) * 0.45);
        if (u < 4 || w < 4) p.splice(i, 2, mid);
        else p.splice(i, 2, [p[i][0] - Math.sin(h0) * u, p[i][1] + Math.cos(h0) * u], [p[i + 1][0] + Math.sin(h2) * w, p[i + 1][1] - Math.cos(h2) * w]);
      }
      changed = true; break;
    }
    if (!changed) break;
  }
  return p.filter((q, i) => !i || far(q, p[i - 1]) > 0.05);
}

/** Least bend in the change of bend: solves (W + k D'D) x = W q, D the third difference. Seven diagonals. */
function relax(qx, qz, w, k) {
  const n = qx.length, d0 = Float64Array.from(w), d1 = new Float64Array(n), d2 = new Float64Array(n), d3 = new Float64Array(n);
  const c = [-1, 3, -3, 1];
  for (let i = 0; i + 3 < n; i++) for (let a = 0; a < 4; a++) {
    d0[i + a] += k * c[a] * c[a];
    if (a > 0) d1[i + a] += k * c[a] * c[a - 1];
    if (a > 1) d2[i + a] += k * c[a] * c[a - 2];
    if (a > 2) d3[i + a] += k * c[a] * c[a - 3];
  }
  // L D L', in place: d0 the diagonal, d1..d3 the three below it
  for (let i = 0; i < n; i++) {
    if (i > 2) { d3[i] /= d0[i - 3]; }
    if (i > 1) { d2[i] = (d2[i] - (i > 2 ? d3[i] * d1[i - 2] * d0[i - 3] : 0)) / d0[i - 2]; }
    if (i > 0) { d1[i] = (d1[i] - (i > 1 ? d2[i] * d1[i - 1] * d0[i - 2] : 0) - (i > 2 ? d3[i] * d2[i - 1] * d0[i - 3] : 0)) / d0[i - 1]; }
    d0[i] -= (i > 0 ? d1[i] * d1[i] * d0[i - 1] : 0) + (i > 1 ? d2[i] * d2[i] * d0[i - 2] : 0) + (i > 2 ? d3[i] * d3[i] * d0[i - 3] : 0);
  }
  const solve = (q) => {
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = w[i] * q[i] - (i > 0 ? d1[i] * x[i - 1] : 0) - (i > 1 ? d2[i] * x[i - 2] : 0) - (i > 2 ? d3[i] * x[i - 3] : 0);
    for (let i = 0; i < n; i++) x[i] /= d0[i];
    for (let i = n - 1; i >= 0; i--) x[i] -= (i + 1 < n ? d1[i + 1] * x[i + 1] : 0) + (i + 2 < n ? d2[i + 2] * x[i + 2] : 0) + (i + 3 < n ? d3[i + 3] * x[i + 3] : 0);
    return x;
  };
  // the differences of large numbers are small: solve near the first point
  const x0 = qx[0], z0 = qz[0], x = solve(qx.map((v) => v - x0)), z = solve(qz.map((v) => v - z0));
  for (let i = 0; i < n; i++) { x[i] += x0; z[i] += z0; }
  return [x, z];
}

/**
 * line: [[x, z], ...] the middle of the roads. links: as in plan().links, or the lines of roads.json; may be missing.
 * avoid: [[x, z], ...] middles of parked cars, given a wide berth where the road allows it.
 * humps: [[x, z], ...] middles of speed humps: 20 km/h over those. The result has their metres in `humps`.
 * from, to: false when the route goes on there, so the car does not stand still at that end.
 */
export const buildPath = (line, options) => pathFrom(pathData(line, options));

/** The sums: plain arrays, so that a worker can do them (path.worker.js). */
export function pathData(line, { links = null, find = links && linkFinder(links), from = true, to = true, avoid = null, humps = null } = {}) {
  let p = tidy(line);
  if (p.length < 2) { const a = p[0] || line[0] || [0, 0]; p = [a, [a[0], a[1] - 1]]; }
  const n = p.length, at = [0], hs = [];                                    // metres along the middle line, heading of each piece
  for (let i = 1; i < n; i++) { at.push(at[i - 1] + far(p[i - 1], p[i])); hs.push(headingOf(p[i - 1], p[i])); }
  const turn = p.map((_, i) => (i && i < n - 1 ? wrap(hs[i] - hs[i - 1]) : 0)), whole = at[n - 1];

  // 1. which street is it, every few metres
  const spots = [];                                                         // [metres, link number]
  let last = -1;
  for (let i = 0; i + 1 < n; i++) {
    const len = at[i + 1] - at[i], count = Math.max(1, Math.round(len / 8));
    for (let k = 0; k < count; k++) {
      const t = (k + 0.5) / count, x = p[i][0] + (p[i + 1][0] - p[i][0]) * t, z = p[i][1] + (p[i + 1][1] - p[i][1]) * t;
      const l = find ? find(x, z, hs[i], last) : -1;
      if (l >= 0) last = l;
      spots.push([at[i] + len * t, l >= 0 ? l : last]);
    }
  }
  let hint = 0;
  const linkAt = (s) => {
    while (hint > 0 && spots[hint][0] > s) hint--;
    while (hint + 1 < spots.length && spots[hint + 1][0] <= s) hint++;
    const next = spots[hint + 1], k = next && next[0] - s < s - spots[hint][0] ? next[1] : spots[hint][1];
    return k >= 0 ? links[k] : null;
  };

  // 2. where across the road: the right lane, but the left one before and after a left turn on a wide road
  const corners = [0];
  for (let i = 1; i < n - 1; i++) if (Math.abs(turn[i]) > SHARP) corners.push(i);
  corners.push(n - 1);
  const legs = [];
  for (let c = 0; c + 1 < corners.length; c++) {
    const a = at[corners[c]], b = at[corners[c + 1]], len = b - a, count = Math.max(1, Math.ceil(len / 2)), h = len / count;
    const inLeft = c > 0 && turn[corners[c]] < -SHARP, outLeft = c + 2 < corners.length && turn[corners[c + 1]] < -SHARP;
    const fast = speedLimit(linkAt((a + b) / 2)) / 3.6, change = Math.max(25, fast * 3.6);
    const round = (i) => i > 0 && i + 1 < corners.length - 1 && at[corners[i + 1]] - at[corners[i]] < 32 && turn[corners[i]] < -SHARP && turn[corners[i + 1]] < -SHARP;
    const raw = [];                                                         // round(i): back round a central strip, that wants the whole width
    for (let k = 0; k <= count; k++) {
      const s = k * h, { left, right } = lanesOf(linkAt(a + s));
      let l = 0;                                                            // 1: left lane
      if (round(c)) l = 0;
      else if (inLeft && outLeft && len < 220 && !round(c - 1)) l = 1;
      else if (len < 45) l = outLeft ? 1 : 0;
      else {
        if (inLeft && !round(c - 1)) l = Math.max(l, 1 - step((s - 12) / Math.min(change, len / 2 - 12)));
        if (outLeft) l = Math.max(l, 1 - step((len - 22 - s) / Math.min(change, len / 2 - 12)));
      }
      raw.push(right + (left - right) * l);
    }
    // someone has parked: past it in good time, never further left than the middle needs
    if (avoid) for (let i = corners[c]; i < corners[c + 1]; i++) {
      const fx = Math.sin(hs[i]), fz = -Math.cos(hs[i]), l = at[i + 1] - at[i];
      for (const [x, z] of avoid) {
        const u = (x - p[i][0]) * fx + (z - p[i][1]) * fz, v = -(x - p[i][0]) * fz + (z - p[i][1]) * fx;
        if (u < -3 || u > l + 3 || Math.abs(v) > 9) continue;
        const from = Math.max(0, Math.ceil((at[i] - a + u - 17) / h)), till = Math.min(count, Math.floor((at[i] - a + u + 17) / h));
        for (let k = from; k <= till; k++) if (Math.abs(v - raw[k]) < 2.3) raw[k] = v > 0 ? Math.max(v - 2.3, -1) : Math.min(v + 2.3, 1.8);
      }
    }
    const m = Math.round(12 / h), d = raw.map((_, k) => {                   // roads get wider at once, cars do not jump
      let t = 0, w = 0;
      for (let j = -m; j <= m; j++) { const g = 1 - Math.abs(j) / (m + 1); t += g * raw[clamp(k + j, 0, count)]; w += g; }
      return t / w;
    });
    legs.push({ a, h, d, count });
  }
  const across = (leg, s) => { const f = clamp((s - leg.a) / leg.h, 0, leg.count), k = Math.min(Math.floor(f), leg.count - 1); return leg.d[k] + (leg.d[k + 1] - leg.d[k]) * (f - k); };

  // 3. that line, with corners: [x, z, metres on the middle line, U-turn?]
  let q = [], leg = 0;
  const side = (x, z, h, d) => [x + Math.cos(h) * d, z + Math.sin(h) * d];
  for (let i = 0; i < n; i++) {
    const corner = i > 0 && i < n - 1 && Math.abs(turn[i]) > SHARP, din = across(legs[leg], at[i]);
    if (corner) leg++;
    const dout = corner ? across(legs[leg], at[i]) : din;
    if (corner && Math.abs(turn[i]) > BACK) {
      // swing out to the right, round to the left, back in: as tight as the road wants it
      const h = hs[i - 1], gap = Math.max(din + dout, 0.5), wide = (linkAt(at[i] - 1)?.width || 7) / 2, R = clamp(wide, Math.max(gap / 2, 3.4), Math.max(gap / 2, 5.5));
      const lean = Math.acos(clamp((gap + 2 * R) / (4 * R), 0, 1)), mid = (din - dout) / 2, put = (x, y, k) => { const c = side(p[i][0], p[i][1], h, x); q.push([c[0] + Math.sin(h) * y, c[1] - Math.cos(h) * y, at[i] + k * 0.02, true]); };
      const y0 = -R - 2 * R * Math.sin(lean), N = 10;                       // the round part has its top at the end of the road
      if (lean > 0.05) for (let k = 0; k <= 4; k++) { const f = lean * k / 4; put(din + R * (1 - Math.cos(f)), y0 + R * Math.sin(f), k - 30); }
      for (let k = lean > 0.05 ? 1 : 0; k <= N; k++) { const f = -lean + (Math.PI + 2 * lean) * k / N; put(mid + R * Math.cos(f), -R + R * Math.sin(f), k - 20); }
      if (lean > 0.05) for (let k = 3; k >= 0; k--) { const f = lean * k / 4; put(-dout - R * (1 - Math.cos(f)), y0 + R * Math.sin(f), 10 - k); }
    } else if (!i || i === n - 1) {
      const c = side(p[i][0], p[i][1], hs[i ? i - 1 : 0], din); q.push([c[0], c[1], at[i], false]);
    } else {
      const c = corner ? meet(side(p[i][0], p[i][1], hs[i - 1], din), hs[i - 1], side(p[i][0], p[i][1], hs[i], dout), hs[i])
        : side(p[i][0], p[i][1], hs[i - 1] + turn[i] / 2, din / Math.cos(turn[i] / 2));
      q.push([...(c || side(p[i][0], p[i][1], hs[i - 1] + turn[i] / 2, (din + dout) / 2)), at[i], false]);
    }
    if (i < n - 1) {                                                        // where the lane moves across
      const L = legs[leg];
      for (let k = Math.ceil((at[i] - L.a) / L.h) + 1; k < L.count && L.a + k * L.h < at[i + 1] - 1; k += 2) {
        if (Math.abs(L.d[k + 1] - L.d[k]) + Math.abs(L.d[k] - L.d[k - 1]) < 1e-3) continue;
        const s = L.a + k * L.h, t = (s - at[i]) / (at[i + 1] - at[i]);
        const c = side(p[i][0] + (p[i + 1][0] - p[i][0]) * t, p[i][1] + (p[i + 1][1] - p[i][1]) * t, hs[i], L.d[k]);
        q.push([c[0], c[1], s, false]);
      }
    }
  }
  // a short piece between two right turns can come out backwards: then the two are one
  const segment = (s) => { let a = 0, b = n - 2; while (a < b) { const m = (a + b + 1) >> 1; if (at[m] <= s) a = m; else b = m - 1; } return a; };
  for (let i = 0; i + 1 < q.length; i++) {
    if (q[i][3] || q[i + 1][3]) continue;
    const h = hs[segment((q[i][2] + q[i + 1][2]) / 2)], f = (q[i + 1][0] - q[i][0]) * Math.sin(h) - (q[i + 1][1] - q[i][1]) * Math.cos(h);
    if (f > 0.05) continue;
    if (i + 2 >= q.length) q.splice(i, 1);
    else if (!i) q.splice(1, 1);
    else q.splice(i, 2, [(q[i][0] + q[i + 1][0]) / 2, (q[i][1] + q[i + 1][1]) / 2, (q[i][2] + q[i + 1][2]) / 2, false]);
    i = Math.max(-1, i - 2);
  }

  // 4. bends in the corners, as wide as there is room
  const hold = (u) => step(Math.min(u, 1 - u) / 0.34);
  const m = q.length, len = [], bend = new Float64Array(m), want = new Float64Array(m);
  for (let i = 0; i + 1 < m; i++) len.push(far(q[i], q[i + 1]));
  for (let i = 1; i < m - 1; i++) {
    const b = bend[i] = wrap(headingOf(q[i], q[i + 1]) - headingOf(q[i - 1], q[i])), a = Math.abs(b), t = Math.tan(Math.min(a, 2.9) / 2);
    if (a < 1e-5) continue;
    const base = b > 0 ? RIGHT : LEFT, k = 90 * RAD / Math.max(a, 0.02);
    want[i] = q[i][3] ? 2 : a < SHARP ? 12 : base * (k > 1 ? Math.min(k, 2.2) : k ** 0.7) * t * 1.22;
  }
  const path = [];
  const put = (x, z, s, u) => path.push([x, z, s, u]);
  put(q[0][0], q[0][1], q[0][2], false);
  for (let i = 1; i < m - 1; i++) {
    const a = Math.abs(bend[i]);
    const room = (j, o) => len[j] * (want[i] / Math.max(want[i] + want[o], 1e-9)) * 0.98, T = Math.min(want[i], room(i - 1, i - 1), room(i, i + 1));
    if (a < 1e-5 || T < 0.02) { put(...q[i]); continue; }
    // the wheel is turned in, held, turned back: the bend grows and falls over a third of the way each
    const N = Math.max(6, Math.ceil(a / 0.05)), h = headingOf(q[i - 1], q[i]), o = Math.sign(bend[i]), xs = [0], ys = [0];
    let x = 0, y = 0, f = 0, sum = 0;
    for (let k = 0; k < N; k++) sum += hold((k + 0.5) / N);
    for (let k = 0; k < N; k++) { const g = a * hold((k + 0.5) / N) / sum; x += Math.cos(f + g / 2); y += Math.sin(f + g / 2); f += g; xs.push(x); ys.push(y); }
    const size = T / (a > 0.02 ? y / Math.sin(a) : N / 2), x0 = q[i][0] - Math.sin(h) * T, z0 = q[i][1] + Math.cos(h) * T;
    for (let k = 0; k <= N; k++) {
      const u = xs[k] * size, v = o * ys[k] * size;
      put(x0 + Math.sin(h) * u + Math.cos(h) * v, z0 - Math.cos(h) * u + Math.sin(h) * v, q[i][2] + T * (2 * k / N - 1) * 0.9, q[i][3]);
    }
  }
  put(q[m - 1][0], q[m - 1][1], q[m - 1][2], false);

  // 5. even steps, then smooth, so that the wheel turns gradually. Where it is still too tight, let go of the line
  let total = 0;
  for (let i = 1; i < path.length; i++) total += far(path[i - 1], path[i]);
  const N = Math.max(8, Math.round(total / DS) + 1), ds = total / (N - 1);
  const qx = new Float64Array(N), qz = new Float64Array(N), mid = new Float64Array(N), tight = new Uint8Array(N), w = new Float64Array(N).fill(1);
  for (let i = 0, j = 0, s = 0; i < N; i++) {
    const t = Math.min(i * ds, total);
    let l = far(path[j], path[j + 1]);
    while (j + 2 < path.length && s + l < t) { s += l; j++; l = far(path[j], path[j + 1]); }
    const f = l ? clamp((t - s) / l, 0, 1) : 0, a = path[j], b = path[j + 1];
    qx[i] = a[0] + (b[0] - a[0]) * f; qz[i] = a[1] + (b[1] - a[1]) * f; mid[i] = a[2] + (b[2] - a[2]) * f; tight[i] = a[3] || b[3] ? 1 : 0;
  }
  for (let i = 1; i < N; i++) mid[i] = Math.max(mid[i], mid[i - 1] + 1e-6);
  const wave = (8 / (2 * Math.PI * ds)) ** 6, reach = Math.round(8 / ds);
  w[0] = w[N - 1] = 50;
  const near = (i) => tight[i] || tight[Math.min(N - 1, i + 10)] || tight[Math.max(0, i - 10)];
  let X, Z, H, K, S;
  let again = [[0, N - 1]];                                                // what must be solved (again), whole at first, then only pieces
  for (let round = 0; round < 9; round++) {
    for (const [a, b] of again) {
      const [x, z] = relax(qx.subarray(a, b + 1), qz.subarray(a, b + 1), w.subarray(a, b + 1), wave);
      if (!round) { X = x; Z = z; continue; }
      const i = a ? 60 : 0, j = b < N - 1 ? 60 : 0;                         // the ends of a piece are not right by themselves
      X.set(x.subarray(i, x.length - j), a + i); Z.set(z.subarray(i, z.length - j), a + i);
    }
    H = new Float64Array(N); K = new Float64Array(N); S = new Float64Array(N);
    let h = Math.atan2(X[1] - X[0], Z[0] - Z[1]);
    H[0] = h;
    for (let i = 1; i < N; i++) {
      const l = Math.hypot(X[i] - X[i - 1], Z[i] - Z[i - 1]);
      S[i] = S[i - 1] + l;
      if (i === N - 1) { H[i] = h; break; }
      const g = h + wrap(Math.atan2(X[i + 1] - X[i], Z[i] - Z[i + 1]) - h);
      K[i] = (g - h) / ((l + Math.hypot(X[i + 1] - X[i], Z[i + 1] - Z[i])) / 2);
      H[i] = (g + h) / 2; h = g;
    }
    let bad = false;
    const loose = new Uint8Array(N);
    for (let i = 1; i < N - 1; i++) {
      if (Math.abs(K[i]) <= LIMITS.bend || near(i)) continue;            // a U-turn let go would fold up
      bad = true;
      for (let j = Math.max(1, i - reach); j <= Math.min(N - 2, i + reach); j++) loose[j] = 1;
    }
    if (!bad) break;
    again = [];
    for (let i = 1; i < N - 1; i++) {
      if (!loose[i] || near(i)) continue;
      w[i] *= 0.2;
      const a = Math.max(0, i - 130), b = Math.min(N - 1, i + 130), before = again[again.length - 1];     // 30 m on, nothing is felt any more
      if (before && a <= before[1]) before[1] = b; else again.push([a, b]);
    }
  }

  // 6. how fast. First what road and bend allow, then what brakes and engine can do
  const U = new Float64Array(N), limit = new Float32Array(N), sure = new Uint8Array(N), length = S[N - 1];
  for (let i = 0; i < N; i++) {
    const l = linkAt(mid[i]);
    limit[i] = speedLimit(l) / 3.6; sure[i] = l?.speed >= 30 && l.speed % 10 === 0 ? 1 : 0;      // somebody has entered 36: no sign says that
    U[i] = Math.min(limit[i] ** 2, LIMITS.side / Math.max(Math.abs(K[i]), 1e-6));
  }
  const over = [];
  for (const [x, z] of humps || []) {
    let best = -1, least = 3.5;
    for (let i = 0; i <= N; i++) {
      const d = i < N ? Math.hypot(X[i] - x, Z[i] - z) : 9;
      if (d < least) { least = d; best = i; } else if (d > 6 && best >= 0) { over.push(S[best]); best = -1; least = 3.5; }        // a route may cross one twice
    }
  }
  over.sort((a, b) => a - b);
  for (const m of over) for (let i = Math.max(0, Math.floor((m - 3) / 0.7)); i < N && S[i] < m + 2; i++) if (S[i] > m - 3) U[i] = Math.min(U[i], (20 / 3.6) ** 2);
  const pull = (u) => LIMITS.push * Math.max(0.25, 1 - Math.sqrt(u) / 42);
  const passes = () => {
    for (let i = N - 2; i >= 0; i--) U[i] = Math.min(U[i], U[i + 1] + 2 * LIMITS.brake * (S[i + 1] - S[i]));
    for (let i = 1; i < N; i++) U[i] = Math.min(U[i], U[i - 1] + 2 * pull(U[i - 1]) * (S[i] - S[i - 1]));
  };
  passes();
  // round off where braking begins and ends, never faster than allowed: lowest value around, then the mean of it
  const E = 10, low = new Float64Array(N);
  for (let i = 0; i < N; i++) { let v = U[i]; for (let j = Math.max(0, i - E); j <= Math.min(N - 1, i + E); j++) v = Math.min(v, U[j]); low[i] = v; }
  for (let i = 0; i < N; i++) { let t = 0, g = 0; for (let j = -E; j <= E; j++) { const f = 1 + Math.cos(Math.PI * j / (E + 1)); t += f * low[clamp(i + j, 0, N - 1)]; g += f; } U[i] = t / g; }
  const softer = (a, b) => { const k = Math.min(1.6, a / 2, b / 2), h = Math.max(k - Math.abs(a - b), 0); return Math.min(a, b) - (k > 0 ? h * h / (4 * k) : 0); };
  const V = new Float64Array(N), time = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let v = Math.sqrt(U[i]);
    if (to) { const b = LIMITS.brake * 0.9, k = b * 0.45; v = softer(v, Math.sqrt(k * k + 2 * b * (length - S[i])) - k); }   // rolls out softly
    if (from) { const s = S[i], e = Math.min(s, 5); v = softer(v, Math.sqrt(2 * LIMITS.push * (0.3 * s + 0.7 * (e * e / 10 + s - e)))); }
    V[i] = v;
  }
  for (let i = 1; i < N; i++) time[i] = time[i - 1] + 2 * (S[i] - S[i - 1]) / Math.max(V[i] + V[i - 1], 0.02);

  const turns = [];
  for (let c = 1; c + 1 < corners.length; c++) {
    let a = 0, b = N - 1; const s = at[corners[c]];
    while (b - a > 1) { const k = (a + b) >> 1; if (mid[k] < s) a = k; else b = k; }
    turns.push({ s: S[a], angle: turn[corners[c]] });
  }

  return { X, Z, H, K, S, V, time, mid, limit, sure, tight, turns, humps: over, length, whole };
}

/** The path as the car reads it, from what pathData() worked out. */
export function pathFrom({ X, Z, H, K, S, V, time, mid, limit, sure, tight, turns, humps, length, whole }) {
  const N = S.length, search = (A, v) => { let a = 0, b = N - 1; while (b - a > 1) { const k = (a + b) >> 1; if (A[k] <= v) a = k; else b = k; } return a; };
  return {
    X, Z, H, K, S, V, time, mid, limit, sure, tight, turns, humps, length, whole, duration: time[N - 1], count: N,
    /** The path at s metres: place, heading in radians (not wrapped), bend, speed, limit, and whether the map knows the limit */
    at(s, out = {}) {
      s = clamp(s, 0, length);
      const i = search(S, s), l = S[i + 1] - S[i], t = clamp((s - S[i]) / l, 0, 1), t2 = t * t, t3 = t2 * t;
      const a = t3 - 2 * t2 + t, b = t3 - t2, c = 3 * t2 - 2 * t3;
      out.x = X[i] + (X[i + 1] - X[i]) * c + (a * Math.sin(H[i]) + b * Math.sin(H[i + 1])) * l;
      out.z = Z[i] + (Z[i + 1] - Z[i]) * c - (a * Math.cos(H[i]) + b * Math.cos(H[i + 1])) * l;
      out.h = H[i] + (H[i + 1] - H[i]) * c + (a * K[i] + b * K[i + 1]) * l; out.k = K[i] + (K[i + 1] - K[i]) * t;
      out.v = Math.sqrt(V[i] ** 2 + (V[i + 1] ** 2 - V[i] ** 2) * t); out.limit = limit[i]; out.sure = sure[i] === 1; out.mid = mid[i] + (mid[i + 1] - mid[i]) * t;
      return out;
    },
    /** metres after t seconds */
    when(t) {
      if (t <= 0) return 0;
      if (t >= time[N - 1]) return length;
      const i = search(time, t), T = time[i + 1] - time[i], f = t - time[i], acc = (V[i + 1] - V[i]) / T;
      return Math.min(S[i] + V[i] * f + acc * f * f / 2, S[i + 1]);
    },
    /** seconds after s metres */
    after(s) {
      s = clamp(s, 0, length);
      const i = search(S, s), l = S[i + 1] - S[i], v = Math.sqrt(V[i] ** 2 + (V[i + 1] ** 2 - V[i] ** 2) * clamp((s - S[i]) / l, 0, 1));
      return time[i] + (v + V[i] > 1e-6 ? Math.min(2 * (s - S[i]) / (v + V[i]), time[i + 1] - time[i]) : 0);
    },
    /** metres on this path for metres on the middle line, as the router counts them */
    from(m) { const i = search(mid, m), l = mid[i + 1] - mid[i]; return S[i] + (S[i + 1] - S[i]) * clamp((m - mid[i]) / l, 0, 1); },
    /**
     * Where on the path is a car that drives with heading h (or null)? A route may pass the same place twice, there and
     * back: then the one with the right heading counts, and of two equals the earlier one. -> {s, d} or null
     */
    match(x, z, h = null, within = 25) {
      let best = null, least = Infinity, before = Infinity, down = false;
      for (let i = 0; i < N + 6; i += 6) {
        const k = Math.min(i, N - 1), d = Math.hypot(X[k] - x, Z[k] - z);
        if ((d >= before || i >= N - 1) && down && Math.min(d, before) < within + 3) {                 // it was nearest just now
          const hit = this.nearest(x, z, S[Math.max(0, k - 12)], S[k]), cost = hit.d + S[k] * 0.002 + (h !== null && Math.cos(h - H[Math.max(0, k - 6)]) < 0.2 ? 40 : 0);
          if (hit.d < within && cost < least) { least = cost; best = hit; }
        }
        down = d < before; before = d;
      }
      return best;
    },
    /** The nearest place on the path between a and b metres -> {s, d: metres away} */
    nearest(x, z, a = 0, b = length) {
      const i0 = search(S, clamp(a, 0, length)), i1 = Math.min(N - 1, search(S, clamp(b, 0, length)) + 1);
      let best = i0, least = Infinity;
      for (let i = i0; i <= i1; i += 4) { const d = (X[i] - x) ** 2 + (Z[i] - z) ** 2; if (d < least) { least = d; best = i; } }
      for (let i = Math.max(i0, best - 4); i <= Math.min(i1, best + 4); i++) { const d = (X[i] - x) ** 2 + (Z[i] - z) ** 2; if (d < least) { least = d; best = i; } }
      const f = (x - X[best]) * Math.sin(H[best]) - (z - Z[best]) * Math.cos(H[best]), s = clamp(S[best] + f, S[i0], S[i1]);
      const c = this.at(s);
      return { s, d: Math.hypot(c.x - x, c.z - z) };
    },
  };
}

/**
 * Where a car can stand in a street: at a place of it, or at the nearest one along it where nobody has parked, neither there
 * nor where one looks at it from. Is there none, then in the middle of the road.
 * pts: the street. [x, z] lies on the piece that ends at its point i. back: the car looks against the line. side: metres to its right.
 * -> { x, z, h }, h in radians
 */
export function standing(pts, i, [x, z], { back = false, side = 0, parked = [], reach = 70 } = {}) {
  const sum = [0]; for (let k = 1; k < pts.length; k++) sum.push(sum[k - 1] + far(pts[k - 1], pts[k]));
  const here = sum[i - 1] + far(pts[i - 1], [x, z]);
  const at = (m, d) => {
    let k = 1; while (k < pts.length - 1 && sum[k] < m) k++;
    const a = pts[k - 1], b = pts[k], f = (m - sum[k - 1]) / Math.max(sum[k] - sum[k - 1], 1e-6), h = headingOf(a, b) + (back ? Math.PI : 0);
    return { x: a[0] + (b[0] - a[0]) * f + Math.cos(h) * d, z: a[1] + (b[1] - a[1]) * f + Math.sin(h) * d, h };
  };
  const free = (q) => parked.every(([px, pz]) => {
    const dx = px - q.x, dz = pz - q.z, u = dx * Math.sin(q.h) - dz * Math.cos(q.h), v = dx * Math.cos(q.h) + dz * Math.sin(q.h);
    return u < -13 || u > 9 || Math.abs(v) > 2.3;
  });
  for (const d of [side, 0]) for (let m = 0; m <= reach; m += 2) for (const to of [here + m, here - m]) {
    if (to < 0 || to > sum[sum.length - 1]) continue;
    const q = at(to, d); if (free(q)) return q;
  }
  return at(here, side);
}

/** Shortest ways through street lines: for a drive without a destination, and for tests. -> {nodes, way(a, b) -> [[x, z], ...] | null, near(x, z)} */
export function router(lines) {
  const ids = new Map(), nodes = [], edges = [];
  const node = (p) => { const k = `${p[0]},${p[1]}`; if (!ids.has(k)) { ids.set(k, nodes.length); nodes.push(p); edges.push([]); } return ids.get(k); };
  for (const l of lines) {
    const a = node(l.pts[0]), b = node(l.pts[l.pts.length - 1]);
    let len = 0;
    for (let i = 1; i < l.pts.length; i++) len += far(l.pts[i - 1], l.pts[i]);
    edges[a].push([b, len, l.pts]);
    if (!l.oneway) edges[b].push([a, len, l.pts.slice().reverse()]);
  }
  return {
    nodes, edges,
    near(x, z) { let best = 0, least = Infinity; nodes.forEach((p, i) => { const d = Math.hypot(p[0] - x, p[1] - z); if (d < least) { least = d; best = i; } }); return best; },
    way(a, b) {
      const cost = new Map([[a, 0]]), from = new Map(), open = [[0, a]], done = new Set();
      while (open.length) {
        let k = 0; for (let i = 1; i < open.length; i++) if (open[i][0] < open[k][0]) k = i;
        const [c, u] = open.splice(k, 1)[0];
        if (u === b) break;
        if (done.has(u)) continue;
        done.add(u);
        for (const [v, l, pts] of edges[u]) if (c + l < (cost.get(v) ?? Infinity)) { cost.set(v, c + l); from.set(v, [u, pts]); open.push([c + l, v]); }
      }
      if (a !== b && !from.has(b)) return null;
      const parts = [];
      for (let u = b; u !== a;) { const [v, pts] = from.get(u); parts.unshift(pts); u = v; }
      return parts.reduce((all, pts) => all.concat(all.length ? pts.slice(1) : pts), []);
    },
  };
}
