/**
 * Street furniture: lamps, signals, signs, gantries, cabinets, bollards, bins,
 * concrete barriers, and the picture of the lamps' light (uLampMap).
 *
 *   const f = await create(stage)
 *   f.setPlaces(places)   things to put up, as in the plan
 *   f.setRoute(boards)    [{x, z, h, w, ar, en, arrow, metres}] road signs for the way to go
 *
 * How it draws: every kind of thing is one InstancedMesh, all with the same
 * material ("kit"). Whatever has writing on it is one more mesh of plates that
 * share one atlas picture, and all glows are one mesh of cards. In a model the
 * driver looks to -z, so a sign's face points to +z and a lamp's arm to -z.
 */

const RAD = Math.PI / 180;
const hash = (x, z) => { const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453; return s - Math.floor(s); };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

// ---------------------------------------------------------------- models ----

/** What a vertex is made of; the shader reads it from the alpha of aTint. */
const STEEL = 0, PAINT = 1, DARK = 2, CONCRETE = 3, LED = 4, LENS = 5, BAND = 6;

/**
 * Builds one model. Besides place and normal a vertex knows
 *   aTint  its colour, and what it is made of
 *   aThin  the middle line of the pole it belongs to and the pole's radius, so that far poles can be drawn a pixel wide
 *   aMove  how it moves when the instance is stretched; w: 1 only with the option, 2 only without
 */
class Model {
  constructor() { this.p = []; this.n = []; this.c = []; this.t = []; this.m = []; this.i = []; this.look(STEEL, [0.5, 0.51, 0.52]); this.move = null; this.option = 0; this.at = [0, 0, 0]; this.turn = 0; }
  look(kind, colour) { this.kind = kind; this.colour = colour; return this; }
  vertex(p, n, axis = null, r = 0) {
    const a = this.turn, s = Math.sin(a), k = Math.cos(a), w = (v, o) => [v[0] * k + v[2] * s + o[0], v[1] + o[1], -v[0] * s + v[2] * k + o[2]], O = [0, 0, 0];
    const q = w(p, this.at), x = axis ? w(axis, this.at) : q;
    this.p.push(...q); this.n.push(...w(n, O)); this.t.push(...x, axis ? r : 0);
    this.m.push(...(this.move ? this.move(x[0], x[1], x[2]) : O), this.option);
    this.c.push(...this.colour.map((v) => Math.round(clamp(v, 0, 1) * 255)), this.kind);
    return this.p.length / 3 - 1;
  }
  quad(a, b, c, d) { this.i.push(a, b, c, a, c, d); }
  flat(points) {                                          // a flat face, anticlockwise from outside
    const [a, b, c] = points, u = b.map((v, i) => v - a[i]), v = c.map((w, i) => w - a[i]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1;
    const k = points.map((p) => this.vertex(p, n.map((x) => x / l)));
    for (let i = 2; i < k.length; i++) this.i.push(k[0], k[i - 1], k[i]);
  }
  /** A round bar along a path. Tapered when `radii` differ. */
  tube(path, radii, sides = 10, { thin = true, cap = true } = {}) {
    const R = (i) => (Array.isArray(radii) ? radii[i] : radii);
    let up = null; const rings = [];
    path.forEach((p, i) => {
      const a = path[Math.max(0, i - 1)], b = path[Math.min(path.length - 1, i + 1)], d = b.map((v, k) => v - a[k]), l = Math.hypot(...d); d.forEach((v, k) => { d[k] = v / l; });
      if (!up) up = Math.abs(d[1]) > 0.9 ? [0, 0, 1] : [0, 1, 0];
      const dot = up[0] * d[0] + up[1] * d[1] + up[2] * d[2]; up = up.map((v, k) => v - d[k] * dot); const ul = Math.hypot(...up); up = up.map((v) => v / ul);
      const side = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]], ring = [];
      for (let s = 0; s <= sides; s++) {
        const t = (s / sides) * 2 * Math.PI, n = up.map((v, k) => v * Math.cos(t) + side[k] * Math.sin(t));
        ring.push(this.vertex(p.map((v, k) => v + n[k] * R(i)), n, thin ? p : null, R(i)));
      }
      rings.push(ring);
      if (i) for (let s = 0; s < sides; s++) this.quad(rings[i - 1][s], rings[i - 1][s + 1], ring[s + 1], ring[s]);
      if (cap && (i === path.length - 1 || i === 0)) {
        const n = i ? d : d.map((v) => -v), c = this.vertex(p, n, thin ? p : null, R(i)), e = [];
        for (let s = 0; s < sides; s++) { const t = (s / sides) * 2 * Math.PI, q = up.map((v, k) => v * Math.cos(t) + side[k] * Math.sin(t)); e.push(this.vertex(p.map((v, k) => v + q[k] * R(i)), n, thin ? p : null, R(i))); }
        for (let s = 0; s < sides; s++) if (i) this.i.push(c, e[s], e[(s + 1) % sides]); else this.i.push(c, e[(s + 1) % sides], e[s]);
      }
    });
    return this;
  }
  /** Turned about the upright axis: [[radius, height], ...] from the bottom up. Sharp edges where the outline bends. */
  lathe(line, sides = 12) {
    for (let i = 1; i < line.length; i++) {
      const [r0, y0] = line[i - 1], [r1, y1] = line[i], l = Math.hypot(r1 - r0, y1 - y0) || 1, nr = (y1 - y0) / l, ny = (r0 - r1) / l;
      let last = null;
      for (let s = 0; s <= sides; s++) {
        const t = (s / sides) * 2 * Math.PI, c = Math.cos(t), q = Math.sin(t), n = [c * nr, ny, q * nr];
        const a = this.vertex([c * r0, y0, q * r0], n), b = this.vertex([c * r1, y1, q * r1], n);
        if (last) this.quad(a, last[0], last[1], b);
        last = [a, b];
      }
    }
    return this;
  }
  /** A box with broken edges: they catch the light, which is what makes metal look like metal. */
  box(x, y, z, w, h, d, e = 0.008, skip = '') {
    const X = w / 2, Y = h / 2, Z = d / 2, at = (a, b, c) => [x + a, y + b, z + c];
    if (e <= 0) {
      const f = { r: [[X, -Y, Z], [X, -Y, -Z], [X, Y, -Z], [X, Y, Z]], l: [[-X, -Y, -Z], [-X, -Y, Z], [-X, Y, Z], [-X, Y, -Z]], t: [[-X, Y, Z], [X, Y, Z], [X, Y, -Z], [-X, Y, -Z]], b: [[-X, -Y, -Z], [X, -Y, -Z], [X, -Y, Z], [-X, -Y, Z]], f: [[-X, -Y, Z], [X, -Y, Z], [X, Y, Z], [-X, Y, Z]], k: [[X, -Y, -Z], [-X, -Y, -Z], [-X, Y, -Z], [X, Y, -Z]] };
      for (const [k, q] of Object.entries(f)) if (!skip.includes(k)) this.flat(q.map((v) => at(...v)));
      return this;
    }
    const x1 = X - e, y1 = Y - e, z1 = Z - e, P = (...q) => this.flat(q.map((v) => at(...v)));
    P([X, -y1, z1], [X, -y1, -z1], [X, y1, -z1], [X, y1, z1]); P([-X, -y1, -z1], [-X, -y1, z1], [-X, y1, z1], [-X, y1, -z1]);
    P([-x1, Y, z1], [x1, Y, z1], [x1, Y, -z1], [-x1, Y, -z1]); if (!skip.includes('b')) P([-x1, -Y, -z1], [x1, -Y, -z1], [x1, -Y, z1], [-x1, -Y, z1]);
    P([-x1, -y1, Z], [x1, -y1, Z], [x1, y1, Z], [-x1, y1, Z]); P([x1, -y1, -Z], [-x1, -y1, -Z], [-x1, y1, -Z], [x1, y1, -Z]);
    for (const s of [1, -1]) {                             // the edges, one pair for each direction
      P(...(s > 0 ? [[-x1, y1, Z], [x1, y1, Z], [x1, Y, z1], [-x1, Y, z1]] : [[x1, y1, -Z], [-x1, y1, -Z], [-x1, Y, -z1], [x1, Y, -z1]]));
      P(...(s > 0 ? [[x1, -y1, Z], [-x1, -y1, Z], [-x1, -Y, z1], [x1, -Y, z1]] : [[-x1, -y1, -Z], [x1, -y1, -Z], [x1, -Y, -z1], [-x1, -Y, -z1]]));
      P(...(s > 0 ? [[X, y1, z1], [X, y1, -z1], [x1, Y, -z1], [x1, Y, z1]] : [[-X, y1, -z1], [-X, y1, z1], [-x1, Y, z1], [-x1, Y, -z1]]));
      P(...(s > 0 ? [[x1, -y1, Z], [X, -y1, z1], [X, y1, z1], [x1, y1, Z]] : [[-X, -y1, z1], [-x1, -y1, Z], [-x1, y1, Z], [-X, y1, z1]]));
      P(...(s > 0 ? [[X, -y1, -z1], [x1, -y1, -Z], [x1, y1, -Z], [X, y1, -z1]] : [[-x1, -y1, -Z], [-X, -y1, -z1], [-X, y1, -z1], [-x1, y1, -Z]]));
      P([s * X, y1, z1], ...(s > 0 ? [[x1, Y, z1], [x1, y1, Z]] : [[-x1, y1, Z], [-x1, Y, z1]]));
      P([s * X, y1, -z1], ...(s > 0 ? [[x1, y1, -Z], [x1, Y, -z1]] : [[-x1, Y, -z1], [-x1, y1, -Z]]));
    }
    return this;
  }
  /** The foot every pole here stands on: plate, four bolts, stiffeners. */
  foot(r, size) {
    const h = size / 2, b = h * 0.72;
    this.look(CONCRETE, [0.36, 0.34, 0.31]).box(0, 0.012, 0, size * 1.7, 0.05, size * 1.7, 0.012, 'b');
    this.look(STEEL, [0.46, 0.46, 0.46]).box(0, 0.048, 0, size, 0.024, size, 0.005, 'b');
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      this.look(DARK, [0.2, 0.17, 0.14]); this.at = [x * b, 0.06, z * b]; this.lathe([[0.021, 0], [0.021, 0.02], [0.011, 0.02], [0.011, 0.05], [0, 0.05]], 6); this.at = [0, 0, 0];
    }
    this.look(STEEL, [0.46, 0.46, 0.46]);
    for (let q = 0; q < 4; q++) { this.turn = q * Math.PI / 2; this.flat([[r * 0.8, 0.06, 0.004], [h * 0.86, 0.06, 0.004], [r * 0.95, 0.2, 0.004]]); this.flat([[h * 0.86, 0.06, -0.004], [r * 0.8, 0.06, -0.004], [r * 0.95, 0.2, -0.004]]); }
    this.turn = 0;
    return this;
  }
  geometry(T) {
    const g = new T.BufferGeometry(), f = (a, n) => new T.BufferAttribute(new Float32Array(a), n);
    g.setAttribute('position', f(this.p, 3)); g.setAttribute('normal', f(this.n, 3)); g.setAttribute('aThin', f(this.t, 4)); g.setAttribute('aMove', f(this.m, 4));
    g.setAttribute('aTint', new T.BufferAttribute(new Uint8Array(this.c), 4, true)); g.setIndex(this.i);
    return g;
  }
}

/** An arc for tube(): from angle a to b about (x, y), in the plane through the upright axis and `dir`. */
const arc = (y, out, r, a, b, n, dir) => Array.from({ length: n + 1 }, (_, i) => { const t = (a + (b - a) * i / n) * RAD, d = out + r * Math.cos(t); return [dir[0] * d, y + r * Math.sin(t), dir[1] * d]; });

const LAMP_OUT = 1.75;                                    // from the pole to the middle of the head
/** Street lamp, 9 m, arm to -z. Stretch: metres higher. Option: a second arm to +z. */
function lampModel(fine) {
  const m = new Model(), up = (x, y) => [0, y > 1.2 ? 1 : 0, 0], sides = fine ? 12 : 5;
  if (fine) m.foot(0.095, 0.4);
  m.look(STEEL, [0.5, 0.505, 0.51]); m.move = up;
  m.tube(fine ? [[0, 0.03, 0], [0, 1.2, 0], [0, 1.21, 0], [0, 5, 0], [0, 8.72, 0]] : [[0, 0, 0], [0, 1.2, 0], [0, 8.8, 0]], fine ? [0.092, 0.088, 0.088, 0.066, 0.046] : [0.092, 0.088, 0.046], sides);
  if (fine) {
    m.lathe([[0.056, 8.5], [0.056, 8.76], [0.046, 8.8], [0, 8.81]], 12);
    m.move = null;                                        // the little door, turned away from the traffic
    m.look(DARK, [0.05, 0.05, 0.05]).box(0, 0.86, 0.084, 0.104, 0.40, 0.012, 0);
    m.look(STEEL, [0.47, 0.475, 0.48]).box(0, 0.86, 0.088, 0.094, 0.385, 0.012, 0.004);
    m.look(DARK, [0.12, 0.11, 0.1]).box(0, 0.98, 0.096, 0.02, 0.02, 0.008, 0);
    m.move = up;
  }
  for (const s of [0, 1]) {
    m.option = s; m.turn = s * Math.PI;
    const arm = fine ? [[0, 8.62, 0], [0, 8.66, -0.12], [0, 8.72, -0.4], [0, 8.8, -0.9], [0, 8.85, -1.42]] : [[0, 8.66, 0], [0, 8.85, -1.42]];
    m.look(STEEL, [0.5, 0.505, 0.51]).tube(arm, fine ? 0.027 : 0.032, fine ? 8 : 4, { cap: false });
    if (fine) {
      m.look(PAINT, [0.2, 0.21, 0.22]).box(0, 8.855, -1.44, 0.085, 0.085, 0.16, 0.012);
      m.box(0, 8.87, -LAMP_OUT, 0.29, 0.05, 0.62, 0.014);
      for (const x of [-0.09, -0.045, 0, 0.045, 0.09]) m.box(x, 8.905, -LAMP_OUT + 0.06, 0.012, 0.03, 0.34, 0);
      m.look(LED, [0.9, 0.9, 0.9]).box(0, 8.842, -LAMP_OUT - 0.03, 0.23, 0.012, 0.47, 0, 't');
    } else {
      m.look(PAINT, [0.2, 0.21, 0.22]).box(0, 8.875, -LAMP_OUT + 0.04, 0.29, 0.055, 0.7, 0, 'b');
      m.look(LED, [0.9, 0.9, 0.9]).flat([[-0.12, 8.845, -LAMP_OUT - 0.27], [0.12, 8.845, -LAMP_OUT - 0.27], [0.12, 8.845, -LAMP_OUT + 0.33], [-0.12, 8.845, -LAMP_OUT + 0.33]]);
    }
  }
  return m;
}

const HEAD_MAST = [-5.75, 5.75, 0.2], HEAD_POLE = [0.02, 3.05, 0.34], LAMP_GAP = 0.31;
/** Three lamps in a black housing, facing +z. `r` is the radius of a lamp. */
function signalHead(m, [x, y, z], r = 0.1, gap = LAMP_GAP) {
  const W = gap * 1.12, H = gap * 3.1;
  m.look(DARK, [0.012, 0.012, 0.013]);
  m.box(x, y, z - 0.012, W + 0.16, H + 0.16, 0.012, 0.004);                                      // the board behind
  for (const k of [1, 0, -1]) m.box(x, y + k * gap, z + 0.0, W, gap * 0.985, 0.19, 0.022);
  for (const k of [1, 0, -1]) {
    const cy = y + k * gap, n = 12, front = z + 0.096;
    m.look(LENS, k === 1 ? [1, 0.04, 0.02] : k === 0 ? [1, 0.45, 0.02] : [0.05, 1, 0.5]);
    const c = m.vertex([x, cy, front + 0.022], [0, 0, 1]), ring = [];
    for (let i = 0; i < n; i++) { const t = (i / n) * 2 * Math.PI; ring.push(m.vertex([x + r * Math.cos(t), cy + r * Math.sin(t), front + 0.004], [0.35 * Math.cos(t), 0.35 * Math.sin(t), 0.94])); }
    for (let i = 0; i < n; i++) m.i.push(c, ring[i], ring[(i + 1) % n]);
    m.look(DARK, [0.012, 0.012, 0.013]);                   // the visor: a tube cut open below, seen from in and out
    const R = r * 1.13, a0 = -28, a1 = 208, s = 10, far = 0.2;
    for (let i = 0; i < s; i++) {
      const p = (t, d, q) => [x + q * Math.cos(t), cy + q * Math.sin(t), front + d], A = (a0 + (a1 - a0) * i / s) * RAD, B = (a0 + (a1 - a0) * (i + 1) / s) * RAD, L = (t) => far * (0.55 + 0.45 * Math.max(0, Math.sin(t)));
      m.flat([p(A, 0, R), p(A, L(A), R), p(B, L(B), R), p(B, 0, R)]); m.flat([p(B, 0, R - 0.004), p(B, L(B), R - 0.004), p(A, L(A), R - 0.004), p(A, 0, R - 0.004)]);
    }
  }
}
/** Signal: drivers look to -z, the road is to the left (-x). Option: the mast arm over the road, 6 m; stretch: metres longer. */
function signalModel() {
  const m = new Model(), out = (x) => [x < -0.6 ? -Math.min(1, (-x - 0.6) / 4.5) : 0, 0, 0];
  m.option = 1;
  m.foot(0.11, 0.46);
  m.look(STEEL, [0.5, 0.505, 0.51]).tube([[0, 0.03, 0], [0, 3, 0], [0, 5.62, 0]], [0.108, 0.098, 0.088], 12);
  m.lathe([[0.112, 5.2], [0.112, 5.5]], 12).lathe([[0.1, 5.6], [0.1, 5.63], [0, 5.66]], 12);
  m.move = out;
  const line = [[-0.02, 5.35, 0], [-0.35, 5.47, 0], [-1, 5.75, 0], [-1.8, 6.02, 0], [-2.7, 6.2, 0], [-3.7, 6.3, 0], [-4.7, 6.3, 0], [-5.95, 6.22, 0]];
  m.tube(line, [0.075, 0.072, 0.066, 0.06, 0.055, 0.05, 0.045, 0.04], 10);
  m.move = () => [-1, 0, 0];
  signalHead(m, HEAD_MAST, 0.13, 0.35);
  m.look(STEEL, [0.44, 0.44, 0.44]).box(HEAD_MAST[0], 6.2, 0.06, 0.09, 0.12, 0.14, 0.01).box(HEAD_MAST[0], 5.75, 0.07, 0.05, 0.9, 0.03, 0);
  m.move = null;
  m.option = 2;                                           // without the arm: a slimmer, shorter pole
  m.foot(0.07, 0.34);
  m.look(STEEL, [0.5, 0.505, 0.51]).tube([[0, 0.03, 0], [0, 3.62, 0]], [0.062, 0.056], 12).lathe([[0.066, 3.6], [0.066, 3.64], [0, 3.67]], 12);
  m.option = 0;
  signalHead(m, HEAD_POLE);
  m.look(DARK, [0.03, 0.03, 0.03]);
  for (const y of [2.72, 3.38]) m.box(0.01, y, 0.16, 0.05, 0.05, 0.22, 0.006).lathe([[0.115, y - 0.03], [0.115, y + 0.03]], 12);
  m.look(PAINT, [0.55, 0.42, 0.05]).box(0, 1.12, -0.1, 0.11, 0.17, 0.09, 0.012);                  // the button for people on foot
  m.look(DARK, [0.02, 0.02, 0.02]).box(0, 1.1, -0.148, 0.05, 0.05, 0.012, 0.004);
  return m;
}

/** Post of a sign, 3 m. Stretch: metres higher. */
function postModel() {
  const m = new Model(), up = (x, y) => [0, y > 1 ? 1 : 0, 0];
  m.look(CONCRETE, [0.36, 0.34, 0.31]).lathe([[0.15, 0], [0.14, 0.035], [0.05, 0.05]], 10);
  m.move = up;
  m.look(STEEL, [0.5, 0.505, 0.51]).tube([[0, 0.02, 0], [0, 0.9, 0], [0, 3, 0]], 0.031, 9);
  m.look(DARK, [0.05, 0.05, 0.05]).lathe([[0.034, 2.98], [0.034, 3.005], [0, 3.015]], 9);
  return m;
}

/** Bridge for signs over a road 10 m wide. Stretch: metres wider. The boards hang on its +z side. */
const GANTRY = 10;
function gantryModel() {
  const m = new Model(), wide = (x) => [Math.sign(Math.abs(x) < 0.01 ? 0 : x) * 0.5, 0, 0], X = GANTRY / 2 + 0.95, TOP = 7.35, LOW = 6.05, r = 0.165;
  m.move = wide;
  for (const s of [-1, 1]) {
    m.at = [s * X, 0, 0]; m.move = () => [s * 0.5, 0, 0];
    m.look(CONCRETE, [0.36, 0.34, 0.31]).box(0, 0.12, 0, 0.95, 0.5, 0.95, 0.04, 'b');
    m.look(STEEL, [0.46, 0.46, 0.46]).box(0, 0.385, 0, 0.64, 0.03, 0.64, 0.006, 'b');
    for (let k = 0; k < 8; k++) { const t = (k / 8) * 2 * Math.PI; m.look(DARK, [0.2, 0.17, 0.14]); m.at = [s * X + 0.25 * Math.cos(t), 0.4, 0.25 * Math.sin(t)]; m.lathe([[0.026, 0], [0.026, 0.035], [0.014, 0.035], [0.014, 0.08], [0, 0.08]], 6); }
    m.at = [0, 0, 0];
  }
  m.move = wide; m.look(STEEL, [0.5, 0.505, 0.51]);
  const bend = 1.5, left = arc(TOP - bend, X - bend, bend, 0, 90, 7, [-1, 0]), right = arc(TOP - bend, X - bend, bend, 90, 0, 7, [1, 0]);
  m.tube([[-X, 0.38, 0], [-X, 3, 0], ...left, ...right, [X, 3, 0], [X, 0.38, 0]], r, 14, { cap: false });
  m.tube([[-X, LOW, 0], [X, LOW, 0]], 0.1, 10, { cap: false });
  for (const s of [-1, 1]) for (const [a, b] of [[4.1, 4.1], [2.05, 4.1], [2.05, 0], [0, 0]]) { if (a || b || s > 0) m.tube([[s * a, LOW, 0], [s * b, TOP, 0]], 0.045, 6, { cap: false }); }
  return m;
}

const LID = [0.6, 0.6, 0.58];
function cabinetOnPost() {
  const m = new Model(), c = [0.56, 0.565, 0.55];
  m.foot(0.07, 0.36);
  m.look(STEEL, [0.5, 0.505, 0.51]).tube([[0, 0.03, 0], [0, 2.12, 0]], 0.066, 12);
  m.look(STEEL, [0.46, 0.46, 0.46]).box(0, 2.1, 0, 0.3, 0.03, 0.3, 0.004);
  m.look(PAINT, c).box(0, 2.56, 0, 0.62, 0.88, 0.4, 0.01);
  m.box(0, 2.55, -0.205, 0.55, 0.79, 0.02, 0.006);                                                 // the door
  m.look(PAINT, LID).box(0, 3.015, 0, 0.7, 0.035, 0.48, 0.008);
  m.look(DARK, [0.04, 0.04, 0.04]).box(0.22, 2.55, -0.222, 0.025, 0.12, 0.02, 0.005);
  for (const y of [2.26, 2.84]) m.look(STEEL, [0.4, 0.4, 0.4]).box(-0.27, y, -0.216, 0.03, 0.07, 0.02, 0.004);
  m.look(DARK, [0.05, 0.05, 0.05]).tube([[0.12, 2.12, 0.1], [0.12, 1.98, 0.1], [0.06, 1.8, 0.06], [0.055, 0.4, 0.055]], 0.014, 5, { cap: false });   // cable
  return m;
}
function cabinetOnGround() {
  const m = new Model(), c = [0.55, 0.55, 0.52];
  m.look(CONCRETE, [0.36, 0.34, 0.31]).box(0, 0.08, 0, 1.28, 0.2, 0.56, 0.015, 'b');
  m.look(PAINT, c).box(0, 0.78, 0, 1.15, 1.2, 0.42, 0.012);
  for (const s of [-1, 1]) {
    m.look(PAINT, c).box(s * 0.278, 0.77, -0.216, 0.535, 1.1, 0.022, 0.006);
    for (let k = 0; k < 5; k++) m.look(DARK, [0.1, 0.1, 0.1]).box(s * 0.278, 1.12 + k * 0.035, -0.229, 0.3, 0.012, 0.008, 0);
    for (const y of [0.35, 1.2]) m.look(STEEL, [0.4, 0.4, 0.4]).box(s * 0.53, y, -0.23, 0.03, 0.08, 0.02, 0);
  }
  m.look(DARK, [0.04, 0.04, 0.04]).box(0.05, 0.8, -0.235, 0.028, 0.14, 0.022, 0.006);
  m.look(PAINT, LID).box(0, 1.4, 0, 1.24, 0.045, 0.52, 0.01);
  return m;
}
function bollardModel() {
  const m = new Model(), c = [0.045, 0.047, 0.05], n = 14;
  m.look(PAINT, c).lathe([[0.115, 0], [0.115, 0.018], [0.075, 0.03], [0.07, 0.62]], n);
  m.look(BAND, [0.72, 0.7, 0.62]).lathe([[0.0715, 0.62], [0.0715, 0.74]], n);
  m.look(PAINT, c).lathe([[0.07, 0.74], [0.07, 0.84], [0.076, 0.845], [0.076, 0.885], [0.055, 0.91], [0, 0.918]], n);
  return m;
}
function binModel() {
  const m = new Model(), c = [0.1, 0.16, 0.12], n = 14;
  m.look(CONCRETE, [0.36, 0.34, 0.31]).lathe([[0.25, 0], [0.25, 0.03], [0, 0.03]], n);
  m.look(PAINT, c).lathe([[0.2, 0.03], [0.24, 0.07], [0.25, 0.72], [0.262, 0.725], [0.262, 0.755], [0.24, 0.76]], n);
  m.look(DARK, [0.012, 0.012, 0.012]).lathe([[0.215, 0.7], [0.215, 0.92]], n);
  for (let k = 0; k < 4; k++) { const t = (k + 0.5) * Math.PI / 2; m.look(STEEL, [0.45, 0.45, 0.45]).box(0.232 * Math.cos(t), 0.84, 0.232 * Math.sin(t), 0.03, 0.18, 0.03, 0.005); }
  m.look(PAINT, c).lathe([[0.245, 0.92], [0.268, 0.925], [0.268, 0.95], [0.2, 1.02], [0.1, 1.05], [0, 1.058]], n);
  for (const y of [0.24, 0.52]) m.look(PAINT, c.map((v) => v * 0.8)).lathe([[0.246, y], [0.257, y + 0.01], [0.257, y + 0.03], [0.248, y + 0.04]], n);
  return m;
}
/** One New Jersey barrier, 3 m long, along z. */
const BARRIER = 3;
function barrierModel() {
  const m = new Model(), L = BARRIER / 2 - 0.008, half = [[0.3, 0], [0.3, 0.075], [0.175, 0.33], [0.1, 0.77], [0.08, 0.81]];
  m.look(CONCRETE, [0.4, 0.385, 0.355]);
  const e = 0.02, ends = (s) => half.map(([x, y]) => [x - e * 0.8, y, s * L]);
  for (const s of [1, -1]) for (let i = 1; i < half.length; i++) {
    const [x0, y0] = half[i - 1], [x1, y1] = half[i], q = [[s * x0, y0, s * (L - e)], [s * x0, y0, -s * (L - e)], [s * x1, y1, -s * (L - e)], [s * x1, y1, s * (L - e)]];
    m.flat(q);
    for (const w of [1, -1]) {                             // the broken edge at both ends
      const a = [s * x0, y0, w * (L - e)], b = [s * x1, y1, w * (L - e)], c = [s * (x1 - e * 0.8), y1, w * L], d = [s * (x0 - e * 0.8), y0, w * L];
      m.flat(s * w > 0 ? [d, a, b, c] : [a, d, c, b]);
    }
  }
  m.flat([[-0.08, 0.81, L], [0.08, 0.81, L], [0.08, 0.81, -L], [-0.08, 0.81, -L]]);
  for (const w of [1, -1]) { const r = ends(w); for (let i = 1; i < r.length; i++) { const q = [[-r[i - 1][0], r[i - 1][1], w * L], [r[i - 1][0], r[i - 1][1], w * L], [r[i][0], r[i][1], w * L], [-r[i][0], r[i][1], w * L]]; m.flat(w > 0 ? q : q.reverse()); } }
  return m;
}

// --------------------------------------------------------------- shaders ----

/** Which lamp of a signal burns: 0 red, 1 amber, 2 green. One round takes 48 s, each of the four ways has its turn. */
const TURN = 48;
const PHASE = `float burning(float phase) { float t = fract(uTime / ${TURN}. + phase); return t < .20 ? 2. : t < .245 ? 1. : 0.; }`;
export const burning = (time, phase) => { const t = (time / TURN + phase) % 1; return t < 0.2 ? 2 : t < 0.245 ? 1 : 0; };

/** Sheeting on signs throws the headlights back to where they come from. */
const RETRO = `
vec3 retro(vec3 c) {
  if (uHead.w <= 0.) return vec3(0.);
  vec3 d = vWorld - uHead.xyz; float r = length(d); d /= max(r, .1);
  float side = smoothstep(.72, .96, dot(normalize(d - uHeadUp * dot(d, uHeadUp)), uHeadDir)), face = clamp(dot(normalize(vNormal), -d) * 1.6, 0., 1.);
  return c * min(uHead.w, 1.) * side * face * .42 / (1. + r * r / 900.);
}`;

const KIT = {
  name: 'furniture', instanced: true, comes: true,
  attributes: ['vec4 aTint', 'vec4 aThin', 'vec4 aMove', 'vec4 iLook'],       // iLook: seed or phase, stretch, option, how far it is shown
  varyings: ['vec3 vO', 'vec4 vTint', 'vec4 vMore'],
  uniforms: 'uniform vec4 uEye; uniform float uSunTexels; uniform sampler2D uConcrete, uConcreteN;',   // uEye: the camera, and the size of a pixel at 1 m
  shape: `${PHASE}
void shape(inout vec3 p, inout vec3 n) {
  float kind = floor(aTint.a * 255. + .5);
  vec3 axis = aThin.xyz + aMove.xyz * iLook.y;
  p += aMove.xyz * iLook.y;
  if (aMove.w > .5 && (aMove.w < 1.5) != (iLook.z > .5)) p = axis = vec3(0., -3., 0.);          // this part is not there
  vec3 at = (instanceMatrix * vec4(axis, 1.)).xyz;
  float away = distance(at, uEye.xyz);
  if (aThin.w > 0.) {                                      // never thinner than a pixel, on the screen or in the sun's map
    bool sun = projectionMatrix[3][3] > .5;
    float least = sun ? .75 * 2. / (projectionMatrix[1][1] * uSunTexels) : .55 * uEye.w * away;
    p = axis + (p - axis) * max(1., least / aThin.w);
  }
  float shown = iLook.w * mix(.5, 1., smoothstep(0., .35, uNight)); p.y *= 1. - smoothstep(shown * .80, shown * .98, distance((instanceMatrix * vec4(0., 0., 0., 1.)).xyz, uEye.xyz));   // grows out of the ground far away
  vO = p; vTint = vec4(aTint.rgb, kind);
  vMore = vec4(iLook.x, 0., away, (instanceMatrix * vec4(0., 0., 0., 1.)).y);
  if (kind == 5.) { float on = burning(iLook.x); vMore.y = (on == 0. ? aTint.g < .1 : on == 1. ? aTint.r > .5 && aTint.g > .1 : aTint.r < .5) ? 1. : 0.; }
}`,
  surface: `${RETRO}
void surface(inout Surface s) {
  float kind = floor(vTint.a + .5), near = 1. - smoothstep(25., 60., vMore.z), h = vWorld.y - vMore.w;
  vec2 cell = vO.xz * 3.1 + vMore.x * 40.;
  // round things have no corner to unwrap them from, so patterns lie in height and direction
  float turn = atan(vNormal.x, vNormal.z), along = kind == 3. ? vO.z : vO.x, patch_ = noise(vec2(turn * 2. + vMore.x * 91., vWorld.y * 1.7)), streak = noise(vec2(turn * 7. + vMore.x * 17. + along * 23., vWorld.y * .5));
  float dust = clamp((1. - smoothstep(0., .55, h + patch_ * .25)) * .55 + max(vNormal.y, 0.) * .55 + smoothstep(.62, .95, streak) * .16, 0., .85);
  vec3 sand = vec3(.40, .315, .215);
  s.color = vTint.rgb;
  if (kind == 0.) {                                        // hot dip zinc, gone dull
    float bloom = noise(vec2(turn * 9., vWorld.y * 23.) + cell * .2), fleck = mix(.5, hash1(floor(vec2(turn * 14., vWorld.y * 60.) + noise(vWorld.xy * 40.) * 2.)), near);
    s.color *= .80 + .16 * bloom + .14 * patch_ + .10 * fleck; s.metal = .55; s.rough = .46 + .16 * bloom - .08 * fleck;
  } else if (kind == 1.) {                                 // paint, chalky from the sun
    s.color = mix(s.color * (.86 + .2 * patch_), vec3(dot(s.color, vec3(.33))) * 1.15, .22 * noise(cell + vWorld.y)); s.rough = .5 + .2 * streak;
    s.color *= 1. - .22 * smoothstep(.55, .9, noise(vec2((vO.x + vO.z) * 26. + vMore.x * 9., vWorld.y * .9)));
  } else if (kind == 2.) { s.rough = .48; dust *= .28; }
  else if (kind == 3.) {
    vec3 a = abs(vNormal); vec2 uv = (a.y > .8 ? vO.xz : a.x > a.z ? vO.zy : vO.xy) / 2. + vec2(vMore.x * 7., 0.);
    vec3 t = texture(uConcrete, uv).rgb, m = texture(uConcreteN, uv).rgb * 2. - 1.;
    s.color *= t / .53; s.color *= .82 + .3 * patch_;
    s.normal = bumped(s.normal, vWorld, uv, vec3(m.xy * 1.3, 1.)); s.rough = .9;
    float run = smoothstep(.45, .85, noise(vec2(uv.x * 22., uv.y * 1.3))) * smoothstep(.1, .8, h);
    s.color *= 1. - .28 * run;
    s.color = mix(s.color, vec3(.045), .55 * smoothstep(.5, .75, fbm(vec2(vO.z * .55 + vMore.x * 31., h * 5.))) * (1. - smoothstep(.18, .5, h)) * step(.5, a.x + a.z));   // rubber from tyres
  } else if (kind == 4.) {                                 // light emitting diodes under glass
    vec2 g = fract(vO.xz * vec2(26., 22.)) - .5; float dot_ = mix(.55, smoothstep(.4, .15, length(g)) * 1.6 + .15, near);
    s.color = mix(vec3(.55), vec3(.75, .7, .4), dot_ * .5); s.rough = .15; dust = 0.;
    s.glow = uLampColor / max(max(uLampColor.r, uLampColor.g), .01) * dot_ * uNight * 16.;
  } else if (kind == 5.) {
    vec3 c = vTint.rgb; vec2 g = fract(vO.xy * 62.) - .5; float led = mix(.75, smoothstep(.46, .2, length(g)) * 1.25 + .2, near);
    s.color = c * .05 + .006; s.rough = .12; dust *= .4;
    s.glow = c * vMore.y * led * mix(9., 3.2, uNight);
  } else if (kind == 6.) { s.rough = .45; s.color *= .9 + .1 * patch_; s.glow = retro(s.color); }
  s.color = mix(s.color, sand * (.8 + .3 * patch_), dust * .62); s.metal *= 1. - dust; s.rough = mix(s.rough, .95, dust * .8);
  s.ao = mix(.62, 1., smoothstep(0., .3, h)) * (vNormal.y < -.5 ? .75 : 1.);
}`,
};

/** Plates of all shapes: the outline is calculated from the numbers of the instance. */
const PLATES = {
  name: 'signs', instanced: true, comes: true, foot: 'm[3].y - 2.8',
  attributes: ['vec4 iForm', 'vec4 iFace', 'vec4 iBack', 'vec4 iMore'],       // half width, half height, corner, shape | atlas west north east south | iMore: half thickness, glow, seed, how far
  varyings: ['vec2 vUv', 'vec2 vP', 'vec4 vMore', 'float vSide'],
  uniforms: 'uniform vec4 uEye; uniform float uSunTexels; uniform sampler2D uAtlas;',
  shape: `
vec2 dir(float a) { return vec2(cos(a), sin(a)); }
vec2 outline(float i) {
  vec2 h = iForm.xy; float r = iForm.z, k = iForm.w;
  if (k < 1.5) {                                           // 0 round corners, 1 cut corners
    float c = floor(i / 6.), f = mod(i, 6.) / 5., a = c * 1.5707963;
    vec2 to = vec2(c < .5 || c > 2.5 ? 1. : -1., c < 1.5 ? 1. : -1.);
    return to * (h - r) + r * (k < .5 ? dir(a + f * 1.5707963) : mix(dir(a), dir(a + 1.5707963), f));
  }
  float c = floor(i / 8.), f = mod(i, 8.) / 7., a = 1.5707963 + c * 2.0943951;                  // 2 triangle, 3 triangle on its tip
  vec2 p = dir(a) * (h.x * 1.1547 - r * 2.) + r * dir(a + (f - .5) * 2.0943951); p.y -= h.x * 1.1547 - h.y;
  return k > 2.5 ? -p : p;
}
void shape(inout vec3 p, inout vec3 n) {
  vec2 o = outline(position.x); vSide = position.y; vP = o;
  p = vec3(o, position.z * iMore.x);
  if (vSide == 0.) { vec2 e = outline(mod(position.x + 1., 24.)) - outline(mod(position.x + 23., 24.)); n = vec3(normalize(vec2(e.y, -e.x) + 1e-5), 0.); } else n = vec3(0., 0., vSide);
  vec2 q = vec2(o.x / iForm.x * vSide, -o.y / iForm.y) * .5 + .5; vec4 f = vSide < 0. ? iBack : iFace;
  vUv = mix(f.xy, f.zw, q);
  vec3 at = (instanceMatrix * vec4(0., 0., 0., 1.)).xyz;
  if (distance(at, uEye.xyz) > iMore.w) p = vec3(0.);
  vMore = vec4(iMore.yz, distance(at, uEye.xyz), at.y);
}`,
  surface: `${RETRO}
void surface(inout Surface s) {
  if (vSide == 0.) { s.color = vec3(.5); s.metal = .7; s.rough = .45; return; }
  vec3 c = texture(uAtlas, vUv).rgb;
  float worn = noise(vP * 3.1 + vMore.y * 60.), run = noise(vec2(vP.x * 17. + vMore.y * 31., vP.y * 1.1));
  c = mix(c, vec3(dot(c, vec3(.3, .5, .2))) * .9 + .05, .04 + .08 * worn);                       // bleached a little
  c = mix(c, vec3(.36, .29, .2), .055 * smoothstep(.5, .9, run) + .04 * worn);                    // and dusty
  s.color = c; s.rough = .55 + .15 * worn; s.ao = .72;
  vec2 bend = vec2(noise(vP * 1.7 + vMore.y * 9.), noise(vP * 1.7 + 40. + vMore.y * 9.)) - .5;    // sheet metal is never quite flat
  s.normal = normalize(s.normal + vec3(bend.x * .035, bend.y * .035, 0.));
  s.glow = retro(c) + c * vMore.x * uNight;
}`,
};

/** Glows and the light in the air: flat cards that turn to the camera and are added to the picture. */
const CARDS = {
  name: 'glows', add: true, blend: true,
  attributes: ['vec4 iPos', 'vec4 iCol'],                                     // place, size | type 0: colour; 1 cone; 2 signal: phase, where it looks x and z
  varyings: ['vec2 vP', 'flat vec4 vCol', 'flat vec2 vKind'],
  uniforms: 'uniform vec4 uEye;',
  shape: `${PHASE}
void shape(inout vec3 p, inout vec3 n) {
  vec3 at = iPos.xyz, back = uEye.xyz - at; float away = length(back); back /= max(away, .01);
  vKind = vec2(iCol.w, away); vCol = vec4(iCol.rgb, 1.);
  float air = exp(-uHaze.x * away * .7);
  if (iCol.w == 1.) {                                      // a cone of light, turned about its own axis
    vec3 side = normalize(vec3(back.z, 0., -back.x)); float down = .5 - position.y, half_ = mix(.3, iPos.w * .62, down);
    vP = vec2(position.x * 2. * half_, down * iPos.w); p = at + side * vP.x - vec3(0., vP.y, 0.);
    vCol.a = uNight * air * smoothstep(5., 16., away) * (1. - smoothstep(70., 130., away)) * smoothstep(.75, .3, abs(back.y));
  } else {
    float size = iPos.w;
    if (iCol.w == 2.) {
      float on = burning(iCol.x); at.y += (1. - on) * iPos.w * .5; size = .62;
      vCol = vec4(on == 0. ? vec3(1., .06, .03) : on == 1. ? vec3(1., .5, .04) : vec3(.08, 1., .55), mix(.16, .55, uNight) * smoothstep(.1, .6, dot(back, vec3(iCol.y, 0., iCol.z))));
    } else vCol.a = uNight * mix(.55, 1., smoothstep(-.1, -.5, back.y));
    vCol.a *= air * mix(1., .3, smoothstep(50., 260., away)); size = max(size, away * (iCol.w == 2. ? .010 : .009));
    vec3 side = normalize(vec3(back.z, 0., -back.x)), up = cross(back, side);
    vP = position.xy * 2.; p = at + (side * vP.x + up * vP.y) * size + back * .35;
  }
  if (vCol.a < .004) p = vec3(0., -99., 0.);
}`,
  raw: `
vec3 raw() {
  if (vKind.x > .5 && vKind.x < 1.5) {
    float w = .22 + vP.y * .52, a = abs(vP.x) / w; float f = pow(max(1. - a, 0.), 1.6) / (1. + vP.y * vP.y * .16) * smoothstep(.0, .3, vP.y);
    return vCol.rgb * vCol.a * f * .036;
  }
  float r = length(vP), f = max(1. - r, 0.); f *= f;
  float core = exp(-r * r * 70.) * 1.6, wide = f * f * .16 + f * f * f * f * .5;
  return vCol.rgb * vCol.a * (core + wide);
}`,
};

// ----------------------------------------------------------------- atlas ----

const BLUE = '#063b8c', GREEN = '#005530', RED = '#b00c14', WHITE = '#f3f3ee', INK = '#141414', AMBER = '#ffc61a';

/** One picture for all writing and symbols. Things are drawn once and keep their place until it is full. */
class Atlas {
  constructor(T, size, aniso) {
    this.size = size;
    this.canvas = document.createElement('canvas'); this.canvas.width = this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d', { alpha: false });
    this.texture = new T.CanvasTexture(this.canvas); this.texture.flipY = false; this.texture.colorSpace = T.SRGBColorSpace; this.texture.anisotropy = aniso;
    this.texture.wrapS = this.texture.wrapT = T.ClampToEdgeWrapping;
    this.clear();
  }
  clear() { this.at = new Map(); this.shelves = []; this.top = 0; this.ctx.fillStyle = '#777'; this.ctx.fillRect(0, 0, this.size, this.size); }
  room(w, h) {
    const shelf = this.shelves.filter((s) => s.h >= h && s.h < h * 1.35 && s.x + w <= this.size).sort((a, b) => a.h - b.h)[0];
    if (shelf) { shelf.x += w; return [shelf.x - w, shelf.y]; }
    if (this.top + h > this.size) return null;
    this.shelves.push({ y: this.top, h, x: w }); this.top += h;
    return [0, this.top - h];
  }
  /** want: Map key -> {w, h in pixels, draw(ctx, w, h)}. Draws what is new; when there is no room, everything again, smaller if need be. */
  fill(want) {
    const scale0 = this.size / 2048;
    const add = (key, it, scale) => {
      const w = Math.ceil(it.w * scale), h = Math.ceil(it.h * scale), G = 4, p = this.room(w + 2 * G, h + 2 * G); if (!p) return false;
      const c = this.ctx, x = p[0] + G, y = p[1] + G;
      c.save(); c.beginPath(); c.rect(p[0], p[1], w + 2 * G, h + 2 * G); c.clip(); c.translate(x, y); c.scale(w / it.w, h / it.h); it.draw(c, it.w, it.h); c.restore();
      this.at.set(key, [x / this.size, y / this.size, (x + w) / this.size, (y + h) / this.size]);
      return true;
    };
    const fresh = [...want].filter(([k]) => !this.at.has(k)).sort((a, b) => b[1].h - a[1].h); if (!fresh.length) return;
    this.scale ||= scale0;
    if (!fresh.every(([k, it]) => add(k, it, this.scale))) {
      const all = [...want].sort((a, b) => b[1].h - a[1].h);
      for (let s = scale0; s > 0.15; s *= 0.85) { this.clear(); this.scale = s; if (all.every(([k, it]) => add(k, it, s))) break; }
    }
    this.texture.needsUpdate = true;
  }
}

const AR = '"Street Ar", "Street En", sans-serif', EN = '"Street En", "Street Ar", sans-serif';
/** One line of text, as large as `size` lets it be but never wider than `wide`. */
function line(c, text, x, y, size, wide, arabic, align = 'center') {
  c.direction = arabic ? 'rtl' : 'ltr'; c.textAlign = align; c.textBaseline = 'alphabetic';
  const font = (s) => { c.font = `700 ${s}px ${arabic ? AR : EN}`; };
  font(size); const w = c.measureText(text).width; if (w > wide) font(size * wide / w);
  c.fillText(text, x, y);
}
const measure = (c, text, size, arabic) => { c.font = `700 ${size}px ${arabic ? AR : EN}`; return c.measureText(text).width; };
function ground(c, w, h, colour) { c.fillStyle = colour; c.fillRect(-9, -9, w + 18, h + 18); }
function frame(c, w, h, inset, r, thick, colour = WHITE) { c.strokeStyle = colour; c.lineWidth = thick; c.beginPath(); c.roundRect(inset, inset, w - 2 * inset, h - 2 * inset, r); c.stroke(); }

/** A road sign's arrow in a square of 100 about (0, 0), pointing up, then turned. */
function arrow(c, x, y, size, way, colour) {
  c.save(); c.translate(x, y); c.scale(size / 100, size / 100); c.strokeStyle = c.fillStyle = colour; c.lineWidth = 17; c.lineJoin = 'miter'; c.lineCap = 'butt';
  const left = /left/.test(way); if (left) c.scale(-1, 1);
  const tip = (px, py, a) => { c.save(); c.translate(px, py); c.rotate(a); c.beginPath(); c.moveTo(0, -30); c.lineTo(30, 6); c.lineTo(13, 6); c.lineTo(0, -6); c.lineTo(-13, 6); c.lineTo(-30, 6); c.closePath(); c.fill(); c.restore(); };
  c.beginPath();
  if (way === 'left' || way === 'right') { c.moveTo(-20, 48); c.lineTo(-20, 8); c.quadraticCurveTo(-20, -14, 2, -14); c.lineTo(22, -14); c.stroke(); tip(18, -14, Math.PI / 2); }
  else if (/bear/.test(way)) { c.moveTo(-22, 50); c.lineTo(-22, 22); c.quadraticCurveTo(-22, 11, -14, 3); c.lineTo(12, -23); c.stroke(); tip(15, -26, Math.PI / 4); }
  else if (/u-?turn|back/.test(way)) { c.moveTo(26, 48); c.lineTo(26, -6); c.arc(2, -6, 24, 0, Math.PI, true); c.lineTo(-22, 14); c.stroke(); tip(-22, 12, Math.PI); }
  else { c.moveTo(0, 48); c.lineTo(0, -14); c.stroke(); tip(0, -14, 0); }
  c.restore();
}
const arabicDigits = (s) => String(s).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[d]);
export const howFar = (m) => { const km = m >= 950, v = km ? (Math.round(m / 100) / 10) : Math.max(10, Math.round(m / (m > 250 ? 50 : 10)) * (m > 250 ? 50 : 10)); return { ar: `${arabicDigits(String(v).replace('.', '٫'))} ${km ? 'كم' : 'م'}`, en: `${v} ${km ? 'km' : 'm'}` }; };

const PX = 250;                                           // pixels a metre on street name plates
function namePlate(probe, n) {
  const ar = n.ar || '', en = n.en || '', both = ar && en, h = both ? 0.36 : 0.26;
  const wide = Math.max(ar ? measure(probe, ar, 0.15 * PX, true) : 0, en ? measure(probe, en, 0.088 * PX, false) : 0) / PX;
  const w = Math.round(clamp(wide + 0.16, 0.8, 1.75) * 20) / 20;
  const colour = n.colour === 'green' || n.cls <= 3 || (n.cls === undefined && (/^طريق /.test(ar) || / road$/i.test(en))) ? GREEN : BLUE;
  return { key: `n|${colour}|${ar}|${en}`, w, h, corner: 0.045, draw: { w: w * PX, h: h * PX, draw(c, W, H) {
    ground(c, W, H, colour); frame(c, W, H, 4, 9, 2.6); c.fillStyle = WHITE;
    if (ar) line(c, ar, W / 2, H * (both ? 0.50 : 0.68), 0.15 * PX, W - 26, true);
    if (en) line(c, en, W / 2, H * (both ? 0.845 : 0.64), (both ? 0.088 : 0.11) * PX, W - 26, false);
  } } };
}

const BIG = 135;                                          // pixels a metre on boards over the road
function bigBoard(probe, b, route) {
  const ar = b.ar || '', en = b.en || '', colour = b.colour === 'green' ? GREEN : BLUE, far = b.metres !== undefined && b.metres !== null ? howFar(b.metres) : null;
  const text = Math.max(measure(probe, ar, 0.8 * BIG, true), measure(probe, en, 0.46 * BIG, false)) / BIG, side = b.arrow ? (route ? 1.45 : 1.0) : 0;
  const h = far ? 2.5 : 2.4, w = Math.round(clamp(text + side + 0.6, 2.6, b.most || 5.2) * 10) / 10, left = /left|u-?turn|back/.test(b.arrow || '');
  return { key: `b|${route ? 'r' : ''}${colour}|${ar}|${en}|${b.arrow}|${far ? far.en : ''}|${w}`, w, h, corner: 0.12, draw: { w: w * BIG, h: h * BIG, draw(c, W, H) {
    ground(c, W, H, colour); frame(c, W, H, 9, 13, 4.5);
    const S = side * BIG, x0 = left ? S + 6 : 26, x1 = left ? W - 26 : W - (S || 26) - 6, mid = (x0 + x1) / 2, room = x1 - x0;
    if (b.arrow) {
      const ax = left ? S / 2 + 12 : W - S / 2 - 12;
      if (route) { c.fillStyle = '#0b0f14'; c.beginPath(); c.roundRect(ax - S * 0.42, H * 0.5 - S * 0.62, S * 0.84, S * 1.24, 14); c.fill(); c.strokeStyle = AMBER; c.lineWidth = 4; c.stroke(); }
      arrow(c, ax, H / 2 + (route ? -2 : 0), S * (route ? 0.86 : 0.8), b.arrow, route ? AMBER : WHITE);
    }
    c.fillStyle = WHITE;
    if (far) {
      line(c, ar, mid, H * 0.36, 0.8 * BIG, room, true); line(c, en, mid, H * 0.585, 0.46 * BIG, room, false);
      c.strokeStyle = 'rgba(243,243,238,.55)'; c.lineWidth = 2.5; c.beginPath(); c.moveTo(x0 + 6, H * 0.66); c.lineTo(x1 - 6, H * 0.66); c.stroke();
      c.fillStyle = route ? AMBER : WHITE; line(c, far.ar, mid + room * 0.25, H * 0.875, 0.42 * BIG, room * 0.46, true); line(c, far.en, mid - room * 0.25, H * 0.875, 0.42 * BIG, room * 0.46, false);
    } else { line(c, ar, mid, H * (en ? 0.49 : 0.62), 0.8 * BIG, room, true); if (en) line(c, en, mid, H * 0.785, 0.46 * BIG, room, false); }
  } } };
}

/** The signs with a symbol. half width, shape, and how to draw it in a square of 200. */
const tri = (c, colour) => {                              // a triangle with round corners, inside the square
  c.beginPath(); c.moveTo(100, 14 + 17); c.arcTo(100 + 88, 14 + 17 + 152, 12, 183, 9); c.lineTo(183, 178); c.arcTo(183, 183, 100, 183, 8); c.lineTo(20, 183); c.arcTo(12, 183, 100, 31, 9); c.closePath(); c.fillStyle = colour; c.fill();
};
const person = (c, x, y, s, step = 1) => {                // someone walking to the left
  c.save(); c.translate(x, y); c.scale(s, s); c.fillStyle = c.strokeStyle = INK; c.lineCap = c.lineJoin = 'round';
  c.beginPath(); c.arc(0, -46, 7.5, 0, 7); c.fill();
  c.lineWidth = 13; c.beginPath(); c.moveTo(0, -30); c.lineTo(1, -8); c.stroke();
  c.lineWidth = 7.5; c.beginPath(); c.moveTo(1, -6); c.lineTo(-9 * step, 10); c.lineTo(-13 * step, 27); c.moveTo(1, -6); c.lineTo(8 * step, 11); c.lineTo(17 * step, 24); c.stroke();
  c.lineWidth = 5.5; c.beginPath(); c.moveTo(0, -31); c.lineTo(-12 * step, -18); c.lineTo(-19 * step, -21); c.moveTo(0, -31); c.lineTo(11 * step, -20); c.lineTo(12 * step, -8); c.stroke();
  c.restore();
};
const warn = (inside) => ({ half: 0.42, tall: 0.364, shape: 2, corner: 0.05, h: 173, draw(c) {
  c.save(); ground(c, 200, 173, RED);                     // the outline of the plate is the red edge
  const k = 0.70; c.translate(100, 115.5); c.scale(k, k); c.beginPath(); c.moveTo(0, -115.5); c.lineTo(100, 57.7); c.lineTo(-100, 57.7); c.closePath(); c.fillStyle = WHITE; c.strokeStyle = WHITE; c.lineJoin = 'round'; c.lineWidth = 14; c.fill(); c.stroke();
  c.restore(); inside(c);
} });
const SYMBOLS = {
  stop: { half: 0.4, shape: 1, draw(c) {
    ground(c, 200, 200, RED); c.strokeStyle = WHITE; c.lineWidth = 6.5; c.beginPath(); const a = 9, b = 200 * 0.2929 + 2.5; c.moveTo(b, a); c.lineTo(200 - b, a); c.lineTo(200 - a, b); c.lineTo(200 - a, 200 - b); c.lineTo(200 - b, 200 - a); c.lineTo(b, 200 - a); c.lineTo(a, 200 - b); c.lineTo(a, b); c.closePath(); c.stroke();
    c.fillStyle = WHITE; line(c, 'قف', 100, 106, 84, 150, true); line(c, 'STOP', 100, 162, 52, 150, false);
  } },
  yield: { half: 0.45, tall: 0.39, shape: 3, corner: 0.055, h: 173, draw(c) { ground(c, 200, 173, RED); c.fillStyle = c.strokeStyle = WHITE; c.lineJoin = 'round'; c.lineWidth = 14; c.beginPath(); c.moveTo(38, 23); c.lineTo(162, 23); c.lineTo(100, 129); c.closePath(); c.fill(); c.stroke(); } },
  noentry: { half: 0.33, shape: 0, draw(c) { ground(c, 200, 200, WHITE); c.fillStyle = RED; c.beginPath(); c.arc(100, 100, 95, 0, 7); c.fill(); c.fillStyle = WHITE; c.fillRect(30, 80, 140, 40); } },
  keepright: { half: 0.33, shape: 0, draw(c) { ground(c, 200, 200, BLUE); c.strokeStyle = WHITE; c.lineWidth = 5; c.beginPath(); c.arc(100, 100, 93, 0, 7); c.stroke(); c.save(); c.translate(98, 98); c.rotate(Math.PI * 0.75); arrow(c, 0, 0, 128, 'up', WHITE); c.restore(); } },
  hump: warn((c) => { c.fillStyle = INK; c.beginPath(); c.moveTo(48, 140); c.lineTo(48, 131); c.lineTo(58, 131); c.bezierCurveTo(72, 131, 76, 104, 100, 104); c.bezierCurveTo(124, 104, 128, 131, 142, 131); c.lineTo(152, 131); c.lineTo(152, 140); c.closePath(); c.fill(); }),
  school: warn((c) => { person(c, 84, 116, 0.92); person(c, 116, 120, 0.76); }),
  crossing: warn((c) => { person(c, 100, 104, 0.92); c.fillStyle = INK; for (let i = 0; i < 6; i++) { c.beginPath(); const x = 47 + i * 19; c.moveTo(x + 3, 134); c.lineTo(x + 13, 134); c.lineTo(x + 11, 145); c.lineTo(x - 1, 145); c.closePath(); c.fill(); } }),
  power: { half: 0.09, tall: 0.078, shape: 2, corner: 0.012, h: 173, draw(c) { ground(c, 200, 173, INK); c.fillStyle = c.strokeStyle = '#f2c200'; c.lineJoin = 'round'; c.lineWidth = 8; c.beginPath(); c.moveTo(100, 30); c.lineTo(174, 158); c.lineTo(26, 158); c.closePath(); c.fill(); c.stroke(); c.fillStyle = INK; c.beginPath(); c.moveTo(108, 56); c.lineTo(82, 108); c.lineTo(100, 108); c.lineTo(90, 148); c.lineTo(120, 94); c.lineTo(102, 94); c.closePath(); c.fill(); } },
};
const limitSign = (v) => ({ half: 0.33, shape: 0, draw(c) {
  ground(c, 200, 200, RED); c.fillStyle = WHITE; c.beginPath(); c.arc(100, 100, 75, 0, 7); c.fill(); c.fillStyle = INK;
  line(c, arabicDigits(v), 100, 80, 50, 100, true); line(c, String(v), 100, 146, String(v).length > 2 ? 66 : 78, 126, false);
} });
const BACK = { w: 128, h: 128, draw(c, W, H) {             // the back of a board: bare aluminium with ribs
  ground(c, W, H, '#8d8f8f'); for (const y of [0.22, 0.78]) { c.fillStyle = '#a2a4a3'; c.fillRect(-9, H * y - 7, W + 18, 14); c.fillStyle = '#5c5d5c'; c.fillRect(-9, H * y + 7, W + 18, 3); }
} };

// ----------------------------------------------------------- the part itself ----

export async function create(stage) {
  const { T, frame: uniforms, q } = stage, group = new T.Group(); group.name = 'furniture';
  const low = stage.quality === 'low', NEAR = low ? 46 : 62, SEEN = q.props, SMALL = Math.min(150, q.props * 0.5);

  // fonts first: a canvas that draws before they are there falls back without a word
  const fonts = [['Street Ar', 'font/kufi-arabic-700.woff2'], ['Street En', 'font/overpass-latin-700.woff2']].map(async ([name, path]) => {
    const f = new FontFace(name, await stage.binary(path), { weight: '700' }); await f.load(); document.fonts.add(f);
  });
  const [concrete, concreteN] = await Promise.all([stage.texture('tex/furn_concrete_c.webp', { srgb: true }), stage.texture('tex/furn_concrete_n.jpg'), ...fonts]);

  const uEye = { value: new T.Vector4(0, 2, 0, 0.002) }, uSunTexels = { value: q.near };
  const atlas = new Atlas(T, low ? 1024 : 2048, Math.min(8, stage.renderer.capabilities.getMaxAnisotropy()));
  const kit = stage.material(KIT, { uEye, uSunTexels, uConcrete: concrete, uConcreteN: concreteN });
  const paper = stage.material(PLATES, { uEye, uSunTexels, uAtlas: atlas.texture });

  // --- one InstancedMesh for each model, filled again when the camera has moved on
  const sets = {};
  const dummy = new T.InstancedBufferAttribute(new Float32Array(4), 4);
  const set = (name, geometry, material, attributes, shadow, grow = 32) => {
    for (const a of attributes) geometry.setAttribute(a, dummy);
    const mesh = new T.InstancedMesh(geometry, material, 0); mesh.name = `furniture ${name}`; mesh.frustumCulled = false; mesh.visible = false;
    const s = sets[name] = { mesh, attributes, room: 0, n: 0, triangles: geometry.index.count / 3,
      start() { s.n = 0; },
      add(matrix, ...values) {
        if (s.n === s.room) {
          const room = s.room ? s.room * 2 : grow, keep = (old, size) => { const a = new Float32Array(room * size); if (s.room) a.set(old); return a; };
          s.matrices = keep(s.matrices, 16); s.values = attributes.map((_, i) => keep(s.values?.[i], 4)); s.room = room; s.fresh = true;
        }
        s.matrices.set(matrix.elements, s.n * 16); values.forEach((v, i) => s.values[i].set(v, s.n * 4)); s.n++;
      },
      done() {
        if (s.fresh) {                                    // buffers cannot grow, so there are new ones
          geometry.dispose(); mesh.dispose();
          mesh.instanceMatrix = new T.InstancedBufferAttribute(s.matrices, 16); attributes.forEach((a, i) => geometry.setAttribute(a, new T.InstancedBufferAttribute(s.values[i], 4))); s.fresh = false;
        }
        mesh.count = s.n; mesh.visible = s.n > 0; if (!s.n) return;
        for (const [a, size] of [[mesh.instanceMatrix, 16], ...attributes.map((k) => [geometry.getAttribute(k), 4])]) { a.clearUpdateRanges(); a.addUpdateRange(0, s.n * size); a.needsUpdate = true; }
      } };
    stage.add(mesh, shadow); group.add(mesh);
    return s;
  };
  const model = (name, m, shadow) => set(name, m.geometry(T), kit, ['iLook'], shadow);
  model('lamp', lampModel(true), 'both'); model('lampFar', lampModel(false), 'far'); model('signal', signalModel(), 'both'); model('post', postModel(), 'both'); model('gantry', gantryModel(), 'both');
  model('cabinetHigh', cabinetOnPost(), 'both'); model('cabinet', cabinetOnGround(), 'both'); model('bollard', bollardModel(), 'near'); model('bin', binModel(), 'near'); model('barrier', barrierModel(), 'both');
  {
    const g = new T.BufferGeometry(), p = [], ix = [], ring = (side, z) => { const at = p.length / 3; for (let i = 0; i < 24; i++) p.push(i, side, z); return at; };
    const f = ring(1, 1), b = ring(-1, -1), r0 = ring(0, 1), r1 = ring(0, -1);
    for (let i = 1; i < 23; i++) { ix.push(f, f + i, f + i + 1, b, b + i + 1, b + i); }
    for (let i = 0; i < 24; i++) { const j = (i + 1) % 24; ix.push(r0 + i, r1 + i, r1 + j, r0 + i, r1 + j, r0 + j); }
    g.setAttribute('position', new T.BufferAttribute(new Float32Array(p), 3)); g.setAttribute('normal', new T.BufferAttribute(new Float32Array(p.length), 3)); g.setIndex(ix);
    set('plate', g, paper, ['iForm', 'iFace', 'iBack', 'iMore'], 'both', 64);
  }
  const cards = (() => {
    const g = new T.InstancedBufferGeometry(); g.setAttribute('position', new T.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3)); g.setAttribute('normal', new T.BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3)); g.setIndex([0, 1, 2, 0, 2, 3]);
    const mesh = new T.Mesh(g, stage.material({ ...CARDS, side: T.DoubleSide }, { uEye })); mesh.name = 'furniture glows'; mesh.frustumCulled = false; mesh.renderOrder = 2000; mesh.visible = false;
    stage.add(mesh, false); group.add(mesh);
    return { mesh, show(list) {
      mesh.visible = list.length > 0; if (!list.length) return;
      if (!g.attributes.iPos || g.attributes.iPos.count < list.length) { const n = Math.ceil(list.length * 1.5) + 16; g.dispose(); for (const k of ['iPos', 'iCol']) g.setAttribute(k, new T.InstancedBufferAttribute(new Float32Array(n * 4), 4)); }
      list.forEach(([pos, col], i) => { g.attributes.iPos.array.set(pos, i * 4); g.attributes.iCol.array.set(col, i * 4); });
      g.attributes.iPos.needsUpdate = g.attributes.iCol.needsUpdate = true; g.instanceCount = list.length;
    } };
  })();
  stage.scene.add(group);

  // --- from places to things: {set, near?, matrix, look, x, z, far} and plates
  let things = [], plates = [], glows = [], lamps = [], roofs = [], floods = [], route = { things: [], plates: [] };
  const probe = document.createElement('canvas').getContext('2d');
  const M = (x, y, z, h, sx = 1, sy = 1, sz = 1) => new T.Matrix4().compose(new T.Vector3(x, y, z), new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), -h * RAD), new T.Vector3(sx, sy, sz));
  /** From a model's own space (right, up, ahead is -z) to the world. */
  const out = (o, right, ahead) => { const a = o.h * RAD, s = Math.sin(a), c = Math.cos(a); return [o.x + right * c + ahead * s, o.z + right * s - ahead * c]; };
  const thing = (list, name, o, y, h, look, far, extra) => list.push({ set: name, x: o.x, z: o.z, far, matrix: M(o.x, y, o.z, h, 1, 1, extra?.long || 1), look: [...look, far], ...extra });
  const plate = (list, it) => list.push(it);
  const symbol = (name, v) => { const s = name === 'limit' ? limitSign(v) : SYMBOLS[name]; return { key: `s|${name}|${v ?? ''}`, w: s.half * 2, h: (s.tall || s.half) * 2, corner: s.corner ?? (s.shape === 1 ? s.half * 0.5858 : s.half), shape: s.shape, draw: { w: 200, h: s.h || 200, draw: s.draw } }; };

  const b_most = (boards) => (boards.length > 1 ? 5.4 : 7);
  function gantry(list, o, boards, glow) {
    const w = Math.max(o.w || GANTRY, 5), seed = hash(o.x, o.z), y = o.y ?? 0;
    thing(list.things, 'gantry', o, y, o.h, [seed, w - GANTRY, 0], Math.max(SEEN, 300));
    const made = boards.map((b) => bigBoard(probe, { ...b, most: Math.min(b_most(boards), (w + 1) / boards.length - 0.15) }, b.metres !== undefined)), all = made.reduce((s, b) => s + b.w + 0.15, -0.15);
    let x = -all / 2;
    for (const b of made) { const [px, pz] = out(o, x + b.w / 2, -0.24); x += b.w + 0.15; plate(list.plates, { ...b, shape: 0, x: px, z: pz, matrix: M(px, y + 6.72, pz, o.h), thick: 0.03, glow, seed: hash(px, pz), far: Math.max(SEEN, 300), back: 'back' }); }
  }
  function sign(list, o, t, v, y) {
    const it = symbol(t, v), mid = t === 'keepright' ? 1.05 : 2.42; const [px, pz] = out(o, 0, -0.045);
    thing(list.things, 'post', o, y, o.h, [hash(o.x, o.z), mid + it.h / 2 - 3 + (it.shape === 2 ? -0.12 : -0.03), 0], SEEN * 0.62);
    plate(list.plates, { ...it, x: px, z: pz, matrix: M(px, y + mid, pz, o.h), thick: 0.004, glow: 0, seed: hash(o.z, o.x), far: SEEN * 0.62, back: 'back' });
  }

  /** born: place -> when it began to come in (stage.comes), 0 for what is there already */
  function setPlaces(places, born = () => 0) {
    things = []; plates = []; glows = []; lamps = [];
    const list = { things, plates }, junctions = [];
    for (const o of places || []) {
      const seed = hash(o.x, o.z), y = o.y ?? 0.15, h = o.h || 0;
      if (o.k === 'lamp') {
        const high = o.high || 9, two = o.arms === 2;
        thing(things, 'lampFar', { ...o, h }, y, h, [seed, high - 9, two ? 1 : 0], SEEN * 1.15, { near: 'lamp' });
        for (const s of two ? [1, -1] : [1]) {
          const [x, z] = out({ ...o, h }, 0, s * LAMP_OUT), top = y + high - 0.16; lamps.push({ x, z, h: h + (s < 0 ? 180 : 0), high: high - 0.01 });      // above the ground there
          glows.push({ x, z, far: 900, pos: [x, top - 0.03, z, 0.62], col: [1, 0.86, 0.66, 0], lamp: true }, { x, z, far: 135, pos: [x, top, z, high - 0.4], col: [1, 0.78, 0.52, 1], lamp: true });
        }
      } else if (o.k === 'signal') {
        // the four ways of a junction have their turn one after the other
        let j = junctions.find((k) => Math.hypot(k.x - o.x, k.z - o.z) < 60); if (!j) junctions.push(j = { x: o.x, z: o.z, h, start: seed });
        const quarter = Math.round((((h - j.h) % 360) + 360) % 360 / 90) % 4, phase = (j.start + quarter / 4) % 1, more = Math.max(0, (o.arm || 0) - 6);
        o.phase = phase; thing(things, 'signal', o, y, h, [phase, more, o.arm ? 1 : 0], SEEN);
        const face = [-Math.sin(h * RAD), Math.cos(h * RAD)], head = ([hx, hy, hz], gap) => { const [x, z] = out(o, hx, -hz - 0.16); glows.push({ x, z, far: 420, pos: [x, y + hy, z, gap * 2], col: [phase, ...face, 2] }); };
        head(HEAD_POLE, LAMP_GAP); if (o.arm) head([HEAD_MAST[0] - more, HEAD_MAST[1], HEAD_MAST[2]], 0.35);
      } else if (o.k === 'sign' && o.t === 'name') {
        const boards = (o.names || []).filter((n) => n.ar || n.en).map((n) => ({ n, b: namePlate(probe, n) })); if (!boards.length) continue;
        let top = 2.5;
        for (const { n, b } of boards) {
          plate(plates, { ...b, shape: 0, x: o.x, z: o.z, matrix: M(o.x, y + top + b.h / 2, o.z, (n.h ?? h) + 90), thick: 0.036, glow: 0.05, seed: hash(o.x + top, o.z), far: SEEN * 0.62 }); top += b.h + 0.03;
        }
        thing(things, 'post', o, y, h, [seed, top - 3, 0], SEEN * 0.62);
      } else if (o.k === 'sign' && (SYMBOLS[o.t] || o.t === 'limit')) sign(list, o, o.t, o.v, y);
      else if (o.k === 'gantry') gantry(list, o, o.boards || [], 0.06);
      else if (o.k === 'cabinet') {
        const high = seed > 0.5; thing(things, high ? 'cabinetHigh' : 'cabinet', o, y, h, [seed, 0, 0], SMALL * 1.3);
        const [px, pz] = out({ ...o, h }, high ? 0 : -0.28, high ? 0.223 : 0.236); plate(plates, { ...symbol('power'), x: px, z: pz, matrix: M(px, y + (high ? 2.72 : 0.85), pz, h + 180), thick: 0.001, glow: 0, seed, far: 45, back: 'back' });
      } else if (o.k === 'bollard' || o.k === 'bin') thing(things, o.k, o, y, h, [seed, 0, 0], SMALL);
      else if (o.k === 'barrier') {
        const n = Math.max(1, Math.round((o.l || BARRIER) / BARRIER)), long = (o.l || BARRIER) / n / BARRIER, rise = o.tilt ? o.tilt[0] * Math.sin(h * RAD) - o.tilt[1] * Math.cos(h * RAD) : 0;
        for (let i = 0; i < n; i++) { const d = (i + 0.5) * BARRIER * long - (o.l || BARRIER) / 2, [x, z] = out({ ...o, h }, 0, d); thing(things, 'barrier', { x, z }, (o.y ?? 0) + rise * d, h, [hash(x, z), 0, 0], SEEN, { long }); }
      }
    }
    for (const l of [things, plates]) for (const o of l) o.matrix.elements[3] = born(o);
    glowing = 0; for (const o of glows) { o.born = born(o); if (o.born) glowing = o.born + 1.6; }      // no light where the lamp is not yet
    dirty = true; mapAt = null;
  }
  let glowing = 0;

  /** Boards of the route. They come in like everything else, but not those that stood there before. */
  function setRoute(boards) {
    const old = new Set(route.plates.map((o) => o.key + Math.round(o.x) + '|' + Math.round(o.z)));
    route = { things: [], plates: [] };
    for (const b of boards || []) {
      const o = { ...b, h: b.h || 0 };
      if ((o.w || 0) >= 7) gantry(route, o, [b], 0.22);
      else {                                              // two posts beside the road
        const it = bigBoard(probe, { ...b, most: 4.6 }, true), y = o.y ?? 0.15, k = b.k || 0.76, [px, pz] = out(o, 0, -0.06);
        for (const s of [-1, 1]) { const [x, z] = out(o, s * it.w * k * 0.32, 0); thing(route.things, 'post', { x, z }, y, o.h, [hash(x, z), 2.1 + it.h * k - 3.05, 0], SEEN); }
        plate(route.plates, { ...it, w: it.w * k, h: it.h * k, corner: 0.09, shape: 0, x: px, z: pz, matrix: M(px, y + 2.1 + it.h * k / 2, pz, o.h), thick: 0.012, glow: 0.22, seed: hash(px, pz), far: SEEN, back: 'back' });
      }
    }
    dirty = true;
  }

  // --- what is near enough, again whenever the camera has moved 8 m or turned
  let dirty = true, wordsAt = null; const last = { x: 1e9, z: 1e9, dx: 0, dz: 0 }, dir = new T.Vector3(), size = new T.Vector2();
  function choose(e) {
    const gone = (o, slack) => { const x = o.x - e.x, z = o.z - e.z, d = Math.hypot(x, z); return d > o.far + 10 || (d > slack && x * dir.x + z * dir.z < -0.15 * d) ? -1 : d; };
    for (const s of Object.values(sets)) s.start();
    for (const l of [things, route.things]) for (const o of l) { const d = gone(o, 55); if (d >= 0) sets[o.near && d < NEAR ? o.near : o.set].add(o.matrix, o.look); }
    const all = plates.concat(route.plates);
    if (!wordsAt || dirty || Math.hypot(e.x - wordsAt.x, e.z - wordsAt.z) > 60) {
      wordsAt = { x: e.x, z: e.z }; const want = new Map([['back', BACK]]);
      for (const p of all) if (Math.hypot(p.x - e.x, p.z - e.z) < p.far + 90) want.set(p.key, p.draw);
      atlas.fill(want);
    }
    for (const p of all) {
      if (gone(p, 40) < 0) continue; const face = atlas.at.get(p.key); if (!face) continue;
      sets.plate.add(p.matrix, [p.w / 2, p.h / 2, p.corner, p.shape], face, p.back ? atlas.at.get(p.back) : face, [p.thick, p.glow, p.seed, p.far]);
    }
    for (const s of Object.values(sets)) s.done();
    cards.show(glows.filter((o) => !(o.born && stage.now < glowing) && gone(o, 20) >= 0).map((o) => [o.pos, o.col]));
  }

  // --- the picture of the lamps' light on the ground: 512 x 512 m, a metre a cell
  const N = 512, HALF = N / 2, map = { bytes: new Uint8Array(N * N * 4) }; let mapAt = null, job = null, lit = false;
  const REACH = 25, FULL = 235, FLOOD = 0.8, FROM = 14, RISE = 13;     // light of one lamp on the brightest spot, in steps of the byte; a floodlit square beside it, how far to the side its light comes from, and how high it reaches, metres: not onto the umbrellas
  map.texture = new T.DataTexture(map.bytes, N, N); map.texture.minFilter = map.texture.magFilter = T.LinearFilter; map.texture.generateMipmaps = false;
  /** Squares under floodlights: as bright everywhere, with a soft rim. The light comes from outside, so that the walls of what stands in the middle are lit too. */
  function* flood(sum, west, north) {
    const all = new Float32Array(N * N * 3), line = new Float32Array(N), SOFT = 2; let some = false;
    for (const { x: fx, z: fz, ring } of floods) {
      const X = fx - west, Z = fz - north, zs = ring.map((p) => p[1]), z0 = Math.max(0, Math.ceil(Z + Math.min(...zs) - 0.5)), z1 = Math.min(N - 1, Math.floor(Z + Math.max(...zs) - 0.5));
      for (let y = z0; y <= z1; y++) {
        const z = y + 0.5 - Z, xs = []; ring.forEach((a, k) => { const c = ring[(k + 1) % ring.length]; if ((a[1] > z) !== (c[1] > z)) xs.push(a[0] + (z - a[1]) * (c[0] - a[0]) / (c[1] - a[1])); });
        xs.sort((a, c) => a - c);
        for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.max(0, Math.ceil(X + xs[k] - 0.5)); x < Math.min(N, X + xs[k + 1] - 0.5); x++) {
          const dx = x + 0.5 - X, l = FLOOD * FROM / Math.max(FROM, Math.hypot(dx, z)), i = (y * N + x) * 3; some = true;
          all[i] = FLOOD; all[i + 1] = l * dx; all[i + 2] = l * z;
        }
      }
    }
    if (!some) return;
    yield;
    // the middle of five cells, along and across
    for (let c = 0; c < 3; c++) for (const [step, next] of [[3, 3 * N], [3 * N, 3]]) {
      for (let r = 0; r < N; r++) {
        let run = 0; const o = r * next + c; for (let k = 0; k < N; k++) line[k] = all[o + k * step];
        for (let k = -SOFT; k < N; k++) { run += line[k + SOFT] || 0; if (k >= 0) { all[o + k * step] = run / (2 * SOFT + 1); run -= line[k - SOFT] || 0; } }
      }
      yield;
    }
    for (let i = 0, k = 0; k < all.length; i += 4, k += 3) if (all[k] > 1e-3) { sum[i] += all[k]; sum[i + 1] += all[k + 1]; sum[i + 2] += all[k + 2]; sum[i + 3] += all[k] * RISE; }
  }
  /** Adds up all lamps in the window about (cx, cz). A generator, so that it can be spread over several pictures. */
  function* light(cx, cz) {
    const west = Math.round(cx) - HALF, north = Math.round(cz) - HALF, sum = new Float32Array(N * N * 4); let done = 0;
    for (const l of [...lamps, ...roofs]) {
      const lx = l.x - west, lz = l.z - north; if (lx < -REACH || lz < -REACH || lx > N + REACH || lz > N + REACH) continue;
      const s = Math.sin(l.h * RAD), c = Math.cos(l.h * RAD), k = l.wide ? 1.15 : l.high / 9, mid = l.wide ? 0 : 2.6 * k, strength = l.wide ? 0.85 : 1 / (0.6 + 0.4 * k);
      const mx = lx + s * mid, mz = lz - c * mid;
      for (let y = Math.max(0, Math.floor(mz - REACH)); y < Math.min(N, mz + REACH); y++) for (let x = Math.max(0, Math.floor(mx - REACH)); x < Math.min(N, mx + REACH); x++) {
        const dx = x + 0.5 - mx, dz = y + 0.5 - mz, ahead = dx * s - dz * c, side = dx * c + dz * s;
        // street lamps throw their light along the road, less across it, and least behind the pole
        const a = side / (8.6 * k), b = ahead / ((ahead > 0 ? 6.4 : 5.0) * k), r2 = a * a + b * b, edge = 1 - Math.hypot(dx, dz) / REACH; if (edge <= 0) continue;
        const e = strength / ((1 + r2) * (1 + r2)) * Math.min(1, edge * 2.2) ** 1.5, i = (y * N + x) * 4;
        sum[i] += e; sum[i + 1] += e * (lx - x - 0.5); sum[i + 2] += e * (lz - y - 0.5); sum[i + 3] += e * l.high;
      }
      if (++done % 6 === 0) yield;
    }
    if (floods.length) yield* flood(sum, west, north);
    const b = map.bytes; yield;
    for (let i = 0; i < sum.length; i += 4) {
      if (i % (N * 4 * 100) === 0 && i) yield;
      const e = sum[i]; if (e <= 0) { b[i] = 0; b[i + 1] = b[i + 2] = 128; b[i + 3] = 140; continue; }
      const p = i / 4, x = p % N, y = (p / N) | 0, rim = Math.min(1, Math.min(x, y, N - 1 - x, N - 1 - y) / 24);
      b[i] = Math.min(255, e * FULL * 0.62 * rim); b[i + 1] = clamp((sum[i + 1] / e / 48 + 0.5) * 255, 0, 255); b[i + 2] = clamp((sum[i + 2] / e / 48 + 0.5) * 255, 0, 255); b[i + 3] = clamp(sum[i + 3] / e / 16 * 255, 0, 255);
    }
    map.texture.needsUpdate = true; uniforms.uLampMap.value = map.texture; uniforms.uLampRect.value.set(west, north, 1 / N, 1 / N);
  }
  uniforms.uLampColor.value.set(1, 0.80, 0.56).multiplyScalar(3);          // about 3500 K beside the night's blue

  function follow() {
    const cam = stage.camera, e = cam.position; cam.getWorldDirection(dir); dir.y = 0; dir.normalize();
    stage.renderer.getDrawingBufferSize(size); if (glowing && stage.now >= glowing) { glowing = 0; dirty = true; }
    uEye.value.set(e.x, e.y, e.z, 2 * Math.tan(cam.fov * RAD / 2) / Math.max(1, size.y));
    if (dirty || Math.hypot(e.x - last.x, e.z - last.z) > 8 || dir.x * last.dx + dir.z * last.dz < 0.94) { choose(e); if (dirty) stage.still(); dirty = false; Object.assign(last, { x: e.x, z: e.z, dx: dir.x, dz: dir.z }); }
    const x = e.x + dir.x * 70, z = e.z + dir.z * 70;       // more light ahead than behind
    if (!mapAt || Math.hypot(x - mapAt.x, z - mapAt.z) > 100) { mapAt = { x, z }; job = light(x, z); if (!lit) while (!job.next().done); lit = true; }   // at once the first time, later a little in each frame
    if (job && job.next().done) job = null;
  }
  stage.onFrame(follow);

  return {
    object: group, setPlaces, setRoute,
    /** Lamps under the roofs of petrol stations: they shine on the ground like those on masts. squares: those under floodlights, [{x, z, ring}] */
    setRoofs(list, squares = []) { const next = list.filter((l) => l.high).map((l) => ({ ...l, h: 0 })).sort((a, b) => a.x - b.x || a.z - b.z); const same = (a, b) => a.length === b.length && a.every((l, i) => l.x === b[i].x && l.z === b[i].z); if (same(next, roofs) && same(squares, floods)) return; roofs = next; floods = [...squares]; mapAt = null; stage.still(); }, atlas: atlas.canvas, lamps: () => lamps,
    /** The picture of the lamps' light is done at once and not piece by piece. For tests and pictures. */
    land() { follow(); while (job && !job.next().done); job = null; },
    /** 'red' | 'amber' | 'green' for a signal of the places given to setPlaces */
    signal: (place) => ['red', 'amber', 'green'][burning(uniforms.uTime.value, place.phase || 0)],
    counts: () => Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, [s.n, s.n * s.triangles]])),
  };
}
