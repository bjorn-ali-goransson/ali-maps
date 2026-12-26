/**
 * Which street somebody drives in who has not said where to: from the places of a phone, which are some metres off, and
 * in the same direction for half a minute. So no single one decides. Every street the car could be in is kept in mind,
 * with how badly it suits what the phone has said lately: how far it is from there, which way it runs, and whether one
 * gets to it at all from where the car was, in the metres that were driven since.
 *
 *   const follow = createFollow(lines);                    // {pts: [[x, z], ...], oneway, cls, name}, cut at every junction
 *   follow.fix(x, z, { h, v, dt, anew }) -> { at: [x, z], way: [[x, z], ...] | null } | null
 *
 *   h    the way it drives, radians from north, or null. v: m/s, or null. dt: seconds since the last one
 *   at   the place in the street that the phone's place belongs to
 *   way  the street from a little behind the car on, and along it as long as it goes on by itself: a guess, until the car
 *        turns off. null: the last one is still right. anew: it is wanted all the same
 *   null in the place of all that: it is in no street, but in a yard or a field. Then it is where the phone says
 *
 * Metres, x east, z SOUTH. Pure JavaScript, for the page and for Node.
 */

const RAD = Math.PI / 180;
const KEEP = 0.85;                    // what was unsuitable a second ago counts so much of what is unsuitable now
const NEAR = 28, LEAVE = 20;          // streets up to so many metres from a place come into question, and in none is who is so far from the best one on average
const NEW = 6, LONG = 0.98;           // so much speaks against a street that one could not have driven into, and for long: a phone may be beside the right one for half a minute
const TURN = 15;
const BEHIND = 90;                    // metres of the way behind the car

const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const headingOf = (a, b) => Math.atan2(b[0] - a[0], a[1] - b[1]);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function createFollow(lines) {
  // --- streets with a direction: a two-way one is two of them ---------------------
  const ways = [], out = new Map(), CELL = 50, cells = new Map(), key = (i, j) => i * 73856093 + j, name = (p) => `${p[0]},${p[1]}`;
  const add = (line, pts) => {
    const sum = [0]; for (let i = 1; i < pts.length; i++) sum.push(sum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    const w = { n: ways.length, line, pts, sum, length: sum[sum.length - 1], to: name(pts[pts.length - 1]), back: -1, h0: headingOf(pts[0], pts[1]), h1: headingOf(pts[pts.length - 2], pts[pts.length - 1]) }, from = name(pts[0]);
    ways.push(w); if (!out.has(from)) out.set(from, []); out.get(from).push(w); return w;
  };
  for (const l of lines) {
    const pts = l.pts.filter((p, i, a) => !i || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0.01); if (pts.length < 2) continue;
    const there = add(l, pts); if (!l.oneway) { const back = add(l, pts.slice().reverse()); back.back = there.n; there.back = back.n; }
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i];
      for (let x = Math.floor(Math.min(ax, bx) / CELL); x <= Math.floor(Math.max(ax, bx) / CELL); x++) for (let z = Math.floor(Math.min(az, bz) / CELL); z <= Math.floor(Math.max(az, bz) / CELL); z++) {
        const k = key(x, z); if (!cells.has(k)) cells.set(k, new Set()); cells.get(k).add(there.n);
      }
    }
  }
  /** Where on a street between a and b metres is it nearest to a place? -> {s, d, h, x, z, side: metres that the place is to the right} */
  function on(w, x, z, a = 0, b = w.length) {
    let best = null;
    for (let i = 1; i < w.pts.length; i++) {
      const s0 = w.sum[i - 1], l = w.sum[i] - s0; if (w.sum[i] < a && i < w.pts.length - 1) continue; if (s0 > b) break;
      const [ax, az] = w.pts[i - 1], ux = (w.pts[i][0] - ax) / l, uz = (w.pts[i][1] - az) / l, f = clamp((x - ax) * ux + (z - az) * uz, clamp(a - s0, 0, l), clamp(b - s0, 0, l)), px = ax + ux * f, pz = az + uz * f, d = Math.hypot(px - x, pz - z);
      if (!best || d < best.d) best = { s: s0 + f, d, h: Math.atan2(ux, -uz), x: px, z: pz, side: -(x - px) * uz + (z - pz) * ux };
    }
    return best;
  }
  const around = (x, z) => { const i = Math.floor(x / CELL), j = Math.floor(z / CELL), found = new Set(); for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) for (const n of cells.get(key(a, b)) || []) found.add(n); return found; };

  // --- what is kept in mind ---------------------------------------------------------
  let all = [];                       // {w, s, cost, debt: what is left of NEW, off: metres from the phone's places on average, trail: the streets before it}
  const total = (t) => t.cost + t.debt;
  let now = null, course = [];        // the way that the car is on, as streets
  /** How badly a place on a street suits what the phone says. */
  function unsuitable(p, h, v, from = null) {
    let c = 0.25 * (Math.min(p.d, 40) / 7) ** 2;
    if (h === null || v <= 1.5) return c;
    let off = wrap(h - p.h); if (from !== null) { const turn = wrap(p.h - from), done = wrap(h - from); if (done * turn > 0 && Math.abs(done) < Math.abs(turn)) off = 0; }           // it is still turning in there: any way between the two is right
    return c + Math.min(9, (off / (28 * RAD)) ** 2 * clamp(v / 5, 0.3, 1));
  }
  /** Drives on from one of them, into every street that can be reached. */
  function drive(t, m, x, z, h, v, put) {
    const most = m * 1.35 + 14, least = Math.max(0, m * 0.6 - 12), wide = 5 + 0.2 * m, open = [{ w: t.w, before: -t.s, trail: t.trail, more: 0 }];
    if (t.w.back >= 0 && v < 7) open.push({ w: ways[t.w.back], before: -(t.w.length - t.s), trail: [], more: 5 });                // it has turned round
    for (let n = 0; open.length && n < 60; n++) {
      const { w, before, trail, more } = open.pop(), a = Math.max(0, least - before), b = Math.min(w.length, most - before);
      if (a <= w.length && b >= 0) {
        const p = on(w, x, z, a, Math.max(a, b)), driven = before + p.s;
        put({ w, s: p.s, p, off: t.off * 0.7 + p.d * 0.3, trail, debt: t.debt * LONG, cost: t.cost * KEEP + more + unsuitable(p, h, v, trail.length && p.s < TURN ? trail[trail.length - 1].h1 : null) + 0.5 * ((driven - m) / wide) ** 2 });
      }
      if (before + w.length >= most) continue;
      for (const o of out.get(w.to) || []) {
        if (o.n === w.back) continue;
        const bend = Math.abs(wrap(o.h0 - w.h1)); open.push({ w: o, before: before + w.length, trail: [...trail, w].slice(-10), more: more + 0.3 * bend + (bend > 2.3 ? 4 : 0) });
      }
    }
  }

  let past = [];                      // the last places, for a phone that says neither how fast nor which way
  function fix(x, z, { h = null, v = null, dt = 1, anew = false } = {}) {
    for (const q of past) q.ago += dt;
    past = past.filter((q) => q.ago < 7); const old = past.find((q) => q.ago <= 5.5), far = old ? Math.hypot(x - old.x, z - old.z) : 0; past.push({ x, z, ago: 0 });
    if (v === null) v = old && far > 4 ? far / old.ago : 0; if (h === null && old && far > 14) h = Math.atan2(x - old.x, old.z - z);
    const speed = v, best = new Map();
    const put = (t) => { const old = best.get(t.w.n); if (!old || total(t) < total(old)) best.set(t.w.n, t); };
    if (all.length && v < 0.7) {                                                           // it stands: that says nothing new about where
      if (now) return { at: [now.p.x, now.p.z], way: anew ? guess(now, v) : null };
      return null;
    }
    const m = clamp(speed * dt, 0, 400);
    for (const t of all) drive(t, m, x, z, h, speed, put);
    const least = Math.min(...[...best.values()].map((t) => t.cost), 0), first = !all.length;
    for (const n of around(x, z)) for (const w of [ways[n], ways[ways[n].back]]) {
      if (!w) continue;
      const p = on(w, x, z); if (p.d > NEAR) continue;
      // nobody knows yet which way it looks: then it stands on the side of the street where one drives like that
      put({ w, s: p.s, p, off: p.d, trail: [], debt: first ? 0 : NEW, cost: (first ? 0 : least) + unsuitable(p, h, speed) + (h === null && !w.line.oneway && p.side < 0 ? 0.5 : 0) });
    }
    all = [...best.values()].sort((a, b) => total(a) - total(b)); if (!all.length) { now = null; course = []; return null; }
    const low = total(all[0]); all = all.filter((t, i) => i < 40 && total(t) < low + 24); for (const t of all) t.cost -= low;
    // the way it is on is left only for one that suits clearly better
    const still = all.find((t) => course.includes(t.w)), t = still && total(still) < 0.2 ? still : all[0]; t.cost += t.debt; t.debt = 0;
    if (t.off > LEAVE) { now = null; course = []; return null; }
    if (!now && !first && (t.off > 12 || (h !== null && speed > 1.5 && Math.abs(wrap(h - t.p.h)) > 40 * RAD))) return null;
    now = t;
    return { at: [t.p.x, t.p.z], way: known(t, speed) && !anew ? null : guess(t, speed) };
  }
  const further = (v) => clamp(v * 28, 450, 1100);
  /** Is it on the way that was said last, with enough of that still ahead? */
  function known(t, v) {
    const i = course.indexOf(t.w); if (i < 0) return false;
    let rest = -t.s; for (let k = i; k < course.length; k++) rest += course[k].length;
    return course.ends || rest > further(v) * 0.5;
  }
  /** The street it is in, some of what it came along, and where that goes on by itself. */
  function guess(t, v) {
    const old = course.indexOf(t.w), before = old > 0 ? course.slice(0, old) : t.trail; let long = t.s;
    course = [t.w]; for (let i = before.length - 1; i >= 0 && long < BEHIND && before[i].to === name(course[0].pts[0]) && !course.includes(before[i]); i--) { course.unshift(before[i]); long += before[i].length; }
    let rest = t.w.length - t.s; course.ends = false;
    while (rest < further(v)) {
      const next = onward(course[course.length - 1]); if (!next || course.includes(next)) { course.ends = true; break; }
      course.push(next); rest += next.length;
    }
    const pts = []; for (const w of course) for (const p of pts.length ? w.pts.slice(1) : w.pts) pts.push(p);
    return pts;
  }
  /** Where a street goes on: straight ahead, and rather as the same street than into a smaller one. */
  function onward(w) {
    const all = (out.get(w.to) || []).filter((o) => o.n !== w.back); let best = null, least = Infinity;
    for (const o of all) {
      const bend = Math.abs(wrap(o.h0 - w.h1)) / RAD, same = (o.line.name && o.line.name === w.line.name) || (o.line.nameEn && o.line.nameEn === w.line.nameEn);
      if (all.length > 1 && bend > 60) continue;
      const cost = bend + (same ? 0 : 12) + Math.min(24, 6 * Math.abs(o.line.cls - w.line.cls)); if (cost < least) { least = cost; best = o; }
    }
    return best;
  }
  return { fix, forget() { all = []; now = null; course = []; }, get course() { return course; }, get now() { return now; } };
}
