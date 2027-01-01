/**
 * Bridges that have a shape of their own, built by hand on top of what decks.js does with every bridge.
 *
 * Pure JavaScript without DOM or three.js.
 *
 * The Wadi Laban bridge carries the Western Ring Road over the valley on 248 cables. Known: main span 405 m, 763 m long, 35.8 m wide
 * (Structurae, Wikipedia), 248 cables (VSL). Measured in the satellite picture of 12 September 2025, from the lean of the towers and
 * from their shadows, which agree to about 2 m: where the towers stand, how high they are over the road, that they stand in the middle
 * between the carriageways with all cables, that they are slim across and about 15 m long at the road and narrower above. Nobody wrote
 * down what cannot be seen from above, so this is a guess: the piers below the road, the depth of the girder, where each cable is fixed.
 */
import { high } from './land.js';

const DEG = Math.PI / 180;
export const BY_HAND = [{
  name: 'Wadi Laban', cls: 0, across: 16,                                       // m: a carriageway's middle is at most so far from the towers
  towers: [{ at: [46.583320, 24.614843], high: 82 }, { at: [46.581761, 24.618147], high: 74 }],
  cables: 31, reach: 176,                                                       // so many pairs on each side of a tower; m: the farthest on the outer sides
  girder: { wing: 0.8, deep: 4.4, top: 10.5, foot: 5.5 },                       // m below the road, half widths
}];

/** Which stretches carry a bridge of the list: [{bridge, pair: [stretch, stretch], towers: [[x, z], [x, z]]}]. They get no pillars and a thin slab. */
export function handmade(all, origin) {
  if (!origin) return [];
  const kx = 111320 * Math.cos(origin[1] * DEG), found = [];
  for (const bridge of BY_HAND) {
    const towers = bridge.towers.map(({ at }) => [(at[0] - origin[0]) * kx, -(at[1] - origin[1]) * 111132]); if (Math.hypot(...towers[0]) > 9000) continue;
    const pair = all.filter((o) => o.cls === bridge.cls && towers.every((t) => { const n = nearest(o, t[0], t[1]); return n.off < bridge.across && !n.end; }));
    if (pair.length === 2) { for (const o of pair) { o.hung = true; o.slab = bridge.girder.wing; } found.push({ bridge, pair, towers }); }
  }
  return found;
}
/** The place on a stretch next to (x, z). */
function nearest(o, x, z) {
  let best = { off: Infinity };
  for (let i = 1; i < o.st.length; i++) {
    const a = o.st[i - 1], b = o.st[i], ux = b.x - a.x, uz = b.z - a.z, l2 = ux * ux + uz * uz || 1, f = Math.min(1, Math.max(0, ((x - a.x) * ux + (z - a.z) * uz) / l2)), px = a.x + ux * f, pz = a.z + uz * f, off = Math.hypot(px - x, pz - z);
    if (off < best.off) best = { off, x: px, z: pz, y: a.y + (b.y - a.y) * f, s: a.s + (b.s - a.s) * f, end: (i === 1 && f === 0) || (i === o.st.length - 1 && f === 1) };
  }
  return best;
}

/** Builds one of them. put: {face, post} of raise() in decks.js; STUFF: what things are made of. */
export function hang({ bridge, pair: [one, two], towers: [t0, t1] }, land, { face, post }, STUFF) {
  const span = Math.hypot(t1[0] - t0[0], t1[1] - t0[1]), d = [(t1[0] - t0[0]) / span, (t1[1] - t0[1]) / span], n = [-d[1], d[0]], { wing, deep, top, foot } = bridge.girder, seed = 0.37;
  // --- the middle line between the two carriageways: metres from the first tower, height, half the gap between them
  const line = [];
  for (const q of one.st) {
    const p = nearest(two, q.x, q.z); if (p.end || p.off > 60) continue;
    const x = (q.x + p.x) / 2, z = (q.z + p.z) / 2; line.push({ s: (x - t0[0]) * d[0] + (z - t0[1]) * d[1], x, z, y: Math.min(q.y, p.y), gap: Math.max(0.4, (p.off - one.width / 2 - two.width / 2) / 2) });
  }
  line.sort((a, b) => a.s - b.s); if (line.length < 4) return;
  const on = (s) => { let i = 1; while (i < line.length - 1 && line[i].s < s) i++; const a = line[i - 1], b = line[i], f = Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s || 1))), m = (k) => a[k] + (b[k] - a[k]) * f; return { s, x: m('x'), z: m('z'), y: m('y'), gap: m('gap') }; };
  const at = (q, w, y) => [q.x + n[0] * w, y, q.z + n[1] * w, q.y], first = line[0].s, last = line[line.length - 1].s;
  // --- between the carriageways a closed strip, under them one girder for both
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1], q = line[i], a = Math.hypot(top - foot, deep - wing), side = (k) => [(n[0] * k * (deep - wing)) / a, -(top - foot) / a, (n[1] * k * (deep - wing)) / a];
    face([at(p, -p.gap, 0.3), at(p, p.gap, 0.3), at(q, q.gap, 0.3), at(q, -q.gap, 0.3)], [0, 1, 0], STUFF.pillar, [[p.s, 2], [p.s, 3], [q.s, 3], [q.s, 2]], seed);
    face([at(p, -foot, -deep), at(p, foot, -deep), at(q, foot, -deep), at(q, -foot, -deep)], [0, -1, 0], STUFF.below, [[p.s, -foot], [p.s, foot], [q.s, foot], [q.s, -foot]], seed);
    for (const k of [-1, 1]) face([at(p, k * top, -wing), at(q, k * top, -wing), at(q, k * foot, -deep), at(p, k * foot, -deep)], side(k), STUFF.below, [[p.s, 0], [q.s, 0], [q.s, 5], [p.s, 5]], seed);
  }
  // --- the towers, and the cables from each to both sides
  bridge.towers.forEach(({ high: h }, t) => {
    const m = on(t ? span : 0), out = t ? 1 : -1, g = high(land, m.x, m.z) - m.y, slim = 1.8, x = m.x, z = m.z;
    post(x, z, d, 8.5, 6, g - 2, g + 7, m.y, seed, STUFF.pillar, 0.86, true); post(x, z, d, 6.2, 4.6, g + 6, -deep + 0.02, m.y, seed, STUFF.white, 0.8);
    const steps = [[0, 7.6], [h * 0.3, 5], [h * 0.62, 3.5], [h, 2.7]];
    for (let i = 1; i < steps.length; i++) { const [y0, l0] = steps[i - 1], [y1, l1] = steps[i]; shaft(x, z, y0, l0, y1, l1, slim, m.y); }
    face([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x + d[0] * 2.7 * a + n[0] * slim * b, h, z + d[1] * 2.7 * a + n[1] * slim * b, m.y]), [0, 1, 0], STUFF.white, [[0, h], [1, h], [1, h], [0, h]], seed);
    for (const way of [-1, 1]) {
      const inside = way !== out, room = inside ? span / 2 - 3 : Math.min(bridge.reach, (out > 0 ? last - span : -first) - 6), from = 9;
      for (let c = 1; c <= bridge.cables; c++) for (const k of [-1, 1]) {
        const f = c / bridge.cables, e = on((t ? span : 0) + way * (from + (room - from) * f)), up = h - 3 - (1 - f) * h * 0.42;
        cable([x + n[0] * 0.85 * k, up + m.y, z + n[1] * 0.85 * k], [e.x + n[0] * 0.85 * k, e.y + 0.3, e.z + n[1] * 0.85 * k]);
      }
    }
  });
  /** A piece of a tower, shorter at its upper end; its narrow sides lean. */
  function shaft(x, z, y0, l0, y1, l1, w, up) {
    const c = (a, b, y, l) => [x + d[0] * l * a + n[0] * w * b, y, z + d[1] * l * a + n[1] * w * b, up], q = Math.hypot(y1 - y0, l0 - l1);
    for (const k of [-1, 1]) {
      face([c(-1, k, y0, l0), c(1, k, y0, l0), c(1, k, y1, l1), c(-1, k, y1, l1)], [n[0] * k, 0, n[1] * k], STUFF.white, [[0, y0], [2 * l0, y0], [l0 + l1, y1], [l0 - l1, y1]], seed);
      face([c(k, -1, y0, l0), c(k, 1, y0, l0), c(k, 1, y1, l1), c(k, -1, y1, l1)], [(d[0] * k * (y1 - y0)) / q, (l0 - l1) / q, (d[1] * k * (y1 - y0)) / q], STUFF.white, [[0, y0], [2 * w, y0], [2 * w, y1], [0, y1]], seed);
    }
  }
  /** Three sides are enough for something as thick as an arm. */
  function cable(a, b, r = 0.14) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...u), v = [(-u[1] * d[0]) / l, (u[0] * d[0] + u[2] * d[1]) / l, (-u[1] * d[1]) / l], ring = [90, 210, 330].map((q) => { const s = Math.sin(q * DEG), k = Math.cos(q * DEG); return [v[0] * s + n[0] * k, v[1] * s, v[2] * s + n[1] * k]; });
    ring.forEach((p, i) => { const q = ring[(i + 1) % 3], m = [p[0] + q[0], p[1] + q[1], p[2] + q[2]], w = Math.hypot(...m), c = (e, o) => [e[0] + o[0] * r, o[1] * r, e[2] + o[2] * r, e[1]]; face([c(a, p), c(b, p), c(b, q), c(a, q)], m.map((k) => k / w), STUFF.cable, [[0, 0], [l, 0], [l, 1], [0, 1]], seed); });
  }
}
