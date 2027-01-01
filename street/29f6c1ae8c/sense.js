/**
 * Where a car is now, from a phone whose places come late. A place is from some seconds ago, and at 60 km/h five of them
 * are 80 m. What the phone feels, it feels at once: how it is turned, and how it is pushed. How it lies in the car nobody
 * knows, nor how late its places are, but both can be learnt while driving: the turns and the braking that the places tell
 * of were felt before, and there is one way to lie and one delay for which the two agree.
 *
 *   const sense = createSense({ late });                      // seconds that places were late the last time, or null
 *   sense.felt(t, [a, b, c], [x, y, z], [x, y, z]);                 // the turning in degrees a second and the push in m/s², both along the axes of the phone; null where it has none
 *   sense.place(t, { h, v });                                 // a place that is said to be from t: radians from north, m/s, or null
 *   sense.since(t, { v }) -> { m, v, h, east, south } | null  // what the car has done since that place: metres driven and how fast it is now, and once a corner or two were driven which way it looks, radians from north (else null), and the metres it has moved. null: not known yet
 *   sense.late                                                // seconds that a place is older than it says, null: not known yet
 *
 * Times in seconds, by one clock. Pure JavaScript, for the page and for Node.
 */

const RAD = Math.PI / 180;
const STEP = 0.1;                       // what is felt is kept in slices of so many seconds,
const KEPT = 40;                        // for so long
const LAGS = Array.from({ length: 37 }, (_, i) => i * 0.25);       // delays that come into question: up to nine seconds
const SOON = 0.7;                       // seconds that the car is shown ahead of where it is: by so much a picture comes late, and the camera is behind the car
const AHEAD = 5;                        // by so much places are late for all we know before anybody has measured it: somebody drove and counted (Ali, 27 December 2026)
const FADES = 0.996;                    // what was learnt a second ago counts so much less: a quarter of it is left after six minutes

const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/** Least squares, one more observation at a time: y from x[0..n], with old ones fading. */
function learner(n) {
  const A = new Float64Array(n * n), b = new Float64Array(n); let yy = 0, y1 = 0, w = 0;
  return {
    add(x, y, fade) {
      for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) A[i * n + j] = A[i * n + j] * fade + x[i] * x[j]; b[i] = b[i] * fade + x[i] * y; }
      yy = yy * fade + y * y; y1 = y1 * fade + y; w = w * fade + 1;
    },
    /** -> {k: the weights, left: what they do not explain, all: what there was to explain}; ridge: how much a weight must be worth */
    solve(ridge) {
      const M = Array.from({ length: n }, (_, i) => [...A.subarray(i * n, i * n + n), b[i]]); for (let i = 0; i < n; i++) M[i][i] += ridge[i];
      for (let i = 0; i < n; i++) {
        let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r; [M[i], M[p]] = [M[p], M[i]]; if (Math.abs(M[i][i]) < 1e-12) return null;
        for (let r = 0; r < n; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let c = i; c <= n; c++) M[r][c] -= f * M[i][c]; }
      }
      const k = M.map((m, i) => m[n] / m[i]); let left = yy; for (let i = 0; i < n; i++) { left -= 2 * k[i] * b[i]; for (let j = 0; j < n; j++) left += k[i] * k[j] * A[i * n + j]; }
      return { k, left: Math.max(left, 0), all: yy, n: w };
    },
  };
}

export function createSense({ late = null } = {}) {
  // sums of what was felt until then: a stretch of time is the difference of two
  let times = [], sums = [], one = null, lies = null, lay = null;
  let turns, pushes, before = null, found = null, faces = null;            // faces: which way it stood at the last place, from the places and the turning together
  function forget() { turns = LAGS.map(() => learner(3)); pushes = LAGS.map(() => learner(4)); before = found = null; }
  forget();

  /** weight: the push with the weight of the phone in it, for whoever has it: it tells when the phone was turned over. */
  function felt(t, spin, push, weight = null) {
    const n = times.length, d = n ? t - times[n - 1] : 0; if (n && d <= 0) return;
    if (d > 2.5) { times = []; sums = []; before = null; }                   // it was asleep, and what the car did meanwhile nobody knows
    const last = sums[sums.length - 1], v = [...(spin || [0, 0, 0]), ...(push || [0, 0, 0])], w = (last && one) || v; one = v;
    times.push(t); sums.push(last ? last.map((x, i) => x + (v[i] + w[i]) / 2 * d) : [0, 0, 0, 0, 0, 0]);
    if (times.length > 6000 || (times.length > 1500 && !(times.length % 500))) { const old = times.findIndex((x) => x > t - KEPT); if (old > 0) { times.splice(0, old); sums.splice(0, old); } }
    if (!weight || !d) return;
    // it was taken out of its holder: it lies another way now, and that is learnt anew
    const to = (a, s) => (a ? a.map((x, i) => x + (weight[i] - x) * (1 - Math.exp(-d / s))) : [...weight]); lies = to(lies, 1.5); lay = to(lay, 40);
    const long = (a) => Math.hypot(...a), same = (lies[0] * lay[0] + lies[1] * lay[1] + lies[2] * lay[2]) / (long(lies) * long(lay) || 1); if (same < 0.9) { lay = [...lies]; forget(); }
  }
  function at(t) {
    let i = 0, j = times.length - 1; if (j < 1 || t < times[0] || t > times[j]) return null;
    while (j - i > 1) { const k = (i + j) >> 1; if (times[k] <= t) i = k; else j = k; }
    const f = (t - times[i]) / (times[j] - times[i]), a = sums[i], b = sums[j]; return a.map((x, k) => x + (b[k] - x) * f);
  }
  const between = (a, b) => { const p = at(a), q = at(b); return p && q ? q.map((x, i) => x - p[i]) : null; };

  function place(t, { h = null, v = null }) {
    face(t, h, v);
    const old = before; before = { t, h, v }; if (!old || t - old.t < 0.4 || t - old.t > 4) return;
    const d = t - old.t, fade = FADES ** d;
    const turned = h !== null && old.h !== null && v > 2.5 && old.v > 2.5 ? wrap(h - old.h) / RAD : null, faster = v !== null && old.v !== null ? v - old.v : null;
    LAGS.forEach((lag, i) => {
      const f = between(old.t - lag, t - lag); if (!f) return;
      if (turned !== null) turns[i].add(f.slice(0, 3), turned, fade);
      if (faster !== null) pushes[i].add([f[3], f[4], f[5], d], faster, fade);
    });
    find();
  }

  /** A compass out of places is some degrees off, and there is none while the car creeps: what was felt fills that in. */
  function face(t, h, v) {
    const spun = faces && found?.turns && v > 0.3 ? between(faces.t - found.lag, t - found.lag) : null, k = found?.turn;
    if (!faces || (faces.v > 0.3 && !spun && v > 0.3)) { faces = h === null ? null : { t, h, v }; return; }
    faces = { t, v, h: spun ? faces.h + (k[0] * spun[0] + k[1] * spun[1] + k[2] * spun[2]) * RAD : faces.h };
    if (h !== null && v > 2.5) { const off = wrap(h - faces.h); faces.h = Math.abs(off) > 50 * RAD || !spun ? h : faces.h + 0.35 * off; }
  }

  /** The delay for which what was felt says best what the places told. */
  function find() {
    let best = null; const all = LAGS.map((lag, i) => {
      const a = turns[i].solve([30, 30, 30]), b = pushes[i].solve([0.5, 0.5, 0.5, 0.02]); if (!a || !b) return null;
      return { lag, a, b, cost: a.left / 9 + b.left / 0.12, turned: a.all - a.left, pushed: b.all - b.left };
    });
    all.forEach((q, i) => { if (q && (!best || q.cost < all[best].cost)) best = i; }); if (best === null) { found = null; return; }
    const q = all[best]; let lag = q.lag; const l = all[best - 1], r = all[best + 1];
    if (l && r) { const c = l.cost + r.cost - 2 * q.cost; if (c > 0) lag += 0.25 * (l.cost - r.cost) / (2 * c); }
    // sure enough: enough was turned and braked to tell one delay from another, and it is explained
    const far = all.filter((o) => o && Math.abs(o.lag - lag) > 1.2).reduce((m, o) => Math.min(m, o.cost), Infinity);
    found = { lag, turn: q.a.k, push: q.b.k, turns: q.turned > 2500 && q.a.left < 100 * q.a.n && q.turned > q.a.left * 0.4, pushes: q.pushed > 12 && q.pushed > q.b.left * 1.5, sure: far - q.cost > 60 };
  }

  function since(t, { v = null }) {
    const until = times[times.length - 1]; if (!found?.sure || !found.pushes || !until || v === null) return null;
    const from = t - found.lag, n = Math.ceil((until - from) / STEP), d = (until - from) / n; if (!(n > 0) || n > 150) return null;
    const { turn: k, push: g } = found, seen = found.turns && !!faces; let old = at(from), east = 0, south = 0, way = seen ? faces.h : 0, pace = v, m = 0; if (!old) return null;
    for (let i = 1; i <= n; i++) {
      const f = at(Math.min(from + i * d, until)), q = f.map((x, j) => x - old[j]), was = pace; old = f;
      pace = Math.max(0, pace + g[0] * q[3] + g[1] * q[4] + g[2] * q[5] + g[3] * d);
      if (seen && was + pace > 0.6) way += (k[0] * q[0] + k[1] * q[1] + k[2] * q[2]) * RAD;
      const s = (was + pace) / 2 * d; m += s; east += Math.sin(way) * s; south -= Math.cos(way) * s;
    }
    if (v < 0.7 && pace < 1.5 && m < 4) east = south = m = pace = 0;           // a slope or a slammed door is no journey
    return { m, v: pace, ...(seen ? { h: wrap(way), east, south } : { h: null }) };
  }

  /** How fast it goes by the places alone, for a phone that does not say. */
  let trail = [];
  function pace(t, x, y) {
    trail = trail.filter((q) => t - q.t < 6 && t > q.t); const old = trail.findLast((q) => t - q.t > 1.8); trail.push({ t, x, y });
    if (!old) return null; const m = Math.hypot(x - old.x, y - old.y); return m < 3 ? 0 : m / (t - old.t);
  }

  return { felt, place, since, pace, forget, get late() { return found?.sure ? found.lag : late; }, get found() { return found; } };
}

/**
 * A place of the phone, for somebody who wants to see where the car is and not where it was.
 *
 *   at    { t, lon, lat, h, v }: when that was as far as the phone says, degrees from north and m/s, or null
 *   told  seconds that it is old, as far as the phone says
 *   -> [lon, lat, h, v, age, gone], for the setPosition() of the view. age: seconds since the car was there.
 *      gone: { m, v }, how far it has come in that time and how fast it is now, or null: then the road has to tell
 */
export function present(sense, { t, lon, lat, h = null, v = null }, told = 0) {
  const paced = sense.pace(t, lon * 111320 * Math.cos(lat * RAD), lat * 111132); v ??= paced;
  sense.place(t, { h: h === null ? null : h * RAD, v });
  const done = sense.since(t, { v }), age = (sense.late === null ? Math.min(told, 2.5) + AHEAD : told + sense.late) + SOON;
  if (!done) return [lon, lat, h, v, age, null];
  if (done.h === null) return [lon, lat, h, v, age, { m: done.m + done.v * SOON, v: done.v }];
  return [lon + done.east / (111320 * Math.cos(lat * RAD)), lat - done.south / 111132, done.v > 1 ? (done.h / RAD + 360) % 360 : null, done.v, SOON, null];
}
