// Buildings: the houses of a town, standing up on the flat map. The 3d view has
// its own (street/houses.js).
//
// **WebGL, on a canvas that is never put on the page.** Sorting walls from back
// to front goes wrong as soon as a long garden wall runs past three houses, and
// a depth buffer cannot go wrong. The picture is then copied into the page's
// own 2D canvas in the same breath, so pins and labels still go on top and a
// house can never lag a frame behind the street it stands on.
//
// **Everything about a house is settled once, when its file arrives**: its
// walls, its parapet, the light on every side. A picture is one matrix and two
// draw calls for each file in view, whether it holds ninety solids or five
// thousand.
//
//   const layer = openBuildings(base, index, { changed });  // null: no WebGL2
//   layer.flat(ctx, view)    // how strongly it drew, 0 to 1
//
// `index` says which squares of the world have houses, `b/index.json`
// (docs/buildings.md). The layer fetches the files round the view by itself and
// calls `changed` when one is there.
//
// It draws over the whole canvas behind `ctx` and leaves `ctx` as it was. A
// third word, 'shade' or 'houses', draws only that part, so that a route can go
// in between: over the shadows, under the roofs. The houses are see-through
// along the line given as `route`, or a route would end at the first roof.
//
// This file is also its own worker: fetched without a page it turns files into
// triangles, and the map goes on moving under the finger meanwhile.

// ------------------------------------------------------------------ the look

/** How far a metre of height moves a point on the flat map: right and up. */
const LIFT = [0.32, 0.62];

/**
 * And a very small field of view, in degrees over the longer side of the window:
 * away from its middle a roof leans a little outwards. Close by one sees that a
 * tower is near, and from further away it is nothing. The eye is never lower
 * than so many times the tallest house, or that would burst.
 */
const FIELD = 24, EYE_OVER = 4;
/** Pixels that a roof may stand wrong while the map slides, and when it rests. */
const OFF_SLIDING = 3, OFF_RESTING = 1;

/**
 * The flat map by its metres a pixel: no houses from the first number on. Below
 * the second they come with parapets, light wells and garden walls, above it as
 * plain boxes, which is all one could see of them.
 */
const GONE_MPP = 3.4, SHAPE_MPP = 0.65;

/**
 * From there on only the ground they stand on is shown, up to the first number,
 * and in full from the second. A house of 10 m is two pixels then.
 */
const FEET_GONE_MPP = 7, FEET_SURE_MPP = 5.5;

/** How much of the route shows through a house. */
const THROUGH = 0.35;

/** The sun of the satellite picture: azimuth 133 degrees, 61 degrees high. */
const SUN = (() => {
  const az = 133 * Math.PI / 180, el = 61 * Math.PI / 180;
  return [Math.sin(az) * Math.cos(el), Math.cos(az) * Math.cos(el),
          Math.sin(el)];
})();

/** Where the shadow of a point one metre up falls, seen from below it. */
const CAST = [-SUN[0] / SUN[2], -SUN[1] / SUN[2]];

/**
 * How the file's own colours are toned down, for each of the page's themes.
 *
 * The streets and the route are the map; a house is what they run between. So
 * `mul` and `add` pull every colour towards the paper, or on the dark sheet
 * down to it. `dim` is a side turned away from the sun, `sunny` one that faces
 * it: sunlight is a little warm and shade a little cool, and a house that is
 * only made darker on one side turns to mud there. `foot` is the darkening of a
 * wall where it meets the ground, `line` the edges, `shade` the colour of a
 * shadow and how strong it is.
 */
const LOOK = {
  light: { mul: 0.70, add: [0.285, 0.273, 0.250],
           dim: [0.725, 0.713, 0.735], sunny: [1.035, 1.018, 1.005],
           foot: 0.12, line: 0.30, shade: [0.22, 0.15, 0.06, 0.22] },
  dark: { mul: 0.23, add: [0.048, 0.0535, 0.0745],
          dim: [0.47, 0.48, 0.53], sunny: [1.22, 1.19, 1.15],
          foot: 0.18, line: 0.40, shade: [0, 0, 0, 0.26] },
};

// ------------------------------------------------------------------- outlines

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1])
  - (b[1] - a[1]) * (c[0] - a[0]);
const unit = (a, b) => {
  const d = sub(b, a), n = Math.hypot(d[0], d[1]) || 1;
  return [d[0] / n, d[1] / n];
};
const at = (r, i) => r[(i + r.length) % r.length];

/** Twice the area: positive when the ring runs counter-clockwise. */
const area2 = (r) => r.reduce((s, p, i) => {
  const q = at(r, i + 1);
  return s + p[0] * q[1] - q[0] * p[1];
}, 0);

/** A ring without repeated points or points on a straight side, turned as asked. */
function tidy(ring, ccw) {
  const r = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = r[r.length - 1], b = at(ring, i + 1);
    if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.03) continue;
    const a = q || at(ring, -1), len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > 0.03 && Math.abs(cross(a, p, b)) < 0.015 * len) continue;
    r.push(p);
  }
  if (r.length < 3 || Math.abs(area2(r)) < 0.02) return null;
  return (area2(r) > 0) === ccw ? r : r.reverse();
}

/** The mean of a ring's corners: inside it, unless it is bent like an L. */
const middle = (r) => [r.reduce((n, p) => n + p[0], 0) / r.length,
                       r.reduce((n, p) => n + p[1], 0) / r.length];

/** Is the point inside the ring? */
function inside(ring, x, y) {
  let is = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) {
      is = !is;
    }
  }
  return is;
}

/** How far the point lies to the left of a to b, and how far along. */
const beside = (a, b, p) => {
  const u = unit(a, b), d = sub(p, a);
  return [u[0] * d[1] - u[1] * d[0], u[0] * d[0] + u[1] * d[1]];
};

/**
 * A light well with at least `gap` metres of building between it and the street,
 * or null when there is no room for that.
 *
 * Wells are read off a picture half a metre sharp, and some come out reaching
 * through the outer wall. There is a wall there, so the well gives way: always a
 * whole side of it, or a slit would become a wedge. Where a corner is in the way
 * of two sides, the one goes that costs less of the well.
 */
function within(well, ring, gap) {
  let w = well;
  for (let round = 0; round < 12; round++) {
    let cut = null;
    w.forEach((a, i) => {
      const b = at(w, i + 1), u = unit(a, b);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      let clear = gap;
      ring.forEach((c, j) => {
        const d = at(ring, j + 1), v = unit(c, d);
        if (u[0] * v[0] + u[1] * v[1] > -0.01) return;    // it faces elsewhere
        // How far off the stretch of that wall is which lies before this side.
        const [d0, t0] = beside(a, b, c), [d1, t1] = beside(a, b, d);
        const from = Math.max(t1, 0.01 - gap), to = Math.min(t0, len + gap - 0.01);
        if (from > to) return;
        for (const t of [from, to]) {
          const off = d0 + (d1 - d0) * (t - t0) / (t1 - t0);
          if (off > -2) clear = Math.min(clear, off);
        }
      });
      const by = gap - clear;
      if (by > 0.01 && (!cut || by * len < cut.cost)) {
        cut = { cost: by * len, a, b, by };
      }
    });
    if (!cut) break;
    const over = (p) => beside(cut.a, cut.b, p)[0] + cut.by;
    w = tidy(w.flatMap((p, i) => {
      const q = at(w, i + 1), d = over(p), e = over(q), t = d / (d - e);
      return [...(d <= 0 ? [p] : []), ...(d * e < 0
        ? [[p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]] : [])];
    }), false);
    if (!w) return null;
  }
  // A crack is not a well.
  const round = w.reduce((n, p, i) => n + Math.hypot(...sub(at(w, i + 1), p)), 0);
  return -area2(w) / round > 0.15 && w.every((p) => inside(ring, p[0], p[1]))
    ? w : null;
}

/** Do the segments a-b and c-d cross, ends touching not counted? */
function meet(a, b, c, d) {
  return cross(a, b, c) * cross(a, b, d) < -1e-9
    && cross(c, d, a) * cross(c, d, b) < -1e-9;
}

/** Do two outlines share any ground? */
const overlap = (r, q) => r.some((p) => inside(q, p[0], p[1]))
  || q.some((p) => inside(r, p[0], p[1]))
  || r.some((p, i) => q.some((c, j) => meet(p, at(r, i + 1), c, at(q, j + 1))))
  || inside(q, ...middle(r));

/** Have two solids that share ground a roof or a wall in one plane, or nearly? */
function flush(a, b) {
  const near = (x, y) => Math.abs(x - y) < 0.05;
  if (near(a.z[1], b.z[1]) || near(a.z[1] - a.par, b.z[1] - b.par)) return true;
  const r = a.rings[0], s = b.rings[0];
  return r.some((p, i) => {
    const q = at(r, i + 1), len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    return s.some((c, j) => {
      // Where they run side by side, and only if they face the same way.
      const [d0, t0] = beside(p, q, c), [d1, t1] = beside(p, q, at(s, j + 1));
      const from = Math.max(t0, 0), to = Math.min(t1, len);
      return to - from > 0.05 && [from, to].every((t) => near(0,
        d0 + (d1 - d0) * (t - t0) / (t1 - t0)));
    });
  });
}

/**
 * The rings moved `t` metres into the building, or null when they do not fit.
 *
 * A corner moves along both its walls, but less than half the way to whatever is
 * opposite. Houses have necks hardly thicker than a wall, say between a shaft and
 * a notch, and one of those must not cost the whole house its parapet.
 *
 * Where a wall is shorter than its corners move, its side turns round and the
 * ring is inside out: nothing sensible can be drawn from that, so the caller
 * tries a thinner parapet or none.
 */
function inset(rings, t) {
  const sidesOf = (all) => all.flatMap((r) => r.map((p, i) => [p, at(r, i + 1)]));
  const walls = sidesOf(rings), out = [];
  for (const r of rings) {
    const q = r.map((p, i) => {
      const u = unit(at(r, i - 1), p), v = unit(p, at(r, i + 1));
      const k = t / Math.max(0.3, 1 + u[0] * v[0] + u[1] * v[1]);
      const x = -(u[1] + v[1]) * k, y = (u[0] + v[0]) * k;
      const to = [p[0] + x, p[1] + y];
      let part = 1;
      for (const [a, b] of walls) {
        if (a === p || b === p || cross(p, to, a) * cross(p, to, b) > 0) continue;
        const here = cross(a, b, p), hit = here / (here - cross(a, b, to));
        if (hit > 0) part = Math.min(part, 0.45 * hit);
      }
      return [p[0] + x * part, p[1] + y * part];
    });
    for (let i = 0; i < r.length; i++) {
      const a = sub(at(r, i + 1), r[i]), b = sub(at(q, i + 1), q[i]);
      if (a[0] * b[0] + a[1] * b[1] <= 0) return null;
    }
    out.push(q);
  }
  const sides = sidesOf(out);
  for (let i = 0; i < sides.length; i++) {
    for (let j = i + 2; j < sides.length; j++) {
      if (meet(...sides[i], ...sides[j])) return null;
    }
  }
  return out;
}

/**
 * Triangles over a ring with holes, as numbers into `rings.flat()`.
 *
 * Ears are cut off one by one until nothing is left. A hole is first joined to
 * the outside by the shortest straight cut that crosses nothing, which makes one
 * ring of the two. A corner with two cuts is then in the ring more than once, and
 * the next cut has to leave from the copy that looks its way.
 */
function triangles(rings) {
  const P = rings.flat();
  const looks = (r, i, p) => {
    const a = P[at(r, i - 1)], b = P[r[i]], c = P[at(r, i + 1)];
    const one = cross(a, b, p) > 0, two = cross(b, c, p) > 0;
    return cross(a, b, c) >= 0 ? one && two : one || two;
  };
  let from = 0;
  const numbered = rings.map((r) => r.map(() => from++));
  let loop = numbered[0];
  const holes = numbered.slice(1);
  while (holes.length) {
    const sides = [loop, ...holes]
      .flatMap((r) => r.map((p, i) => [p, at(r, i + 1)]));
    let best = null;
    holes.forEach((h, k) => h.forEach((b, j) => loop.forEach((a, i) => {
      const d = Math.hypot(P[a][0] - P[b][0], P[a][1] - P[b][1]);
      if (best && d >= best.d) return;
      if (!looks(loop, i, P[b]) || !looks(h, j, P[a])) return;
      if (sides.some(([c, e]) => meet(P[a], P[b], P[c], P[e]))) return;
      best = { d, i, j, k };
    })));
    if (!best) break;                       // a hole outside its house: leave it
    const h = holes.splice(best.k, 1)[0];
    loop = [...loop.slice(0, best.i + 1), ...h.slice(best.j),
            ...h.slice(0, best.j + 1), ...loop.slice(best.i)];
  }
  const out = [];
  while (loop.length > 3) {
    let cut = -1, short = Infinity;
    for (let i = 0; i < loop.length; i++) {
      const a = P[at(loop, i - 1)], b = P[loop[i]], c = P[at(loop, i + 1)];
      const d = Math.hypot(a[0] - c[0], a[1] - c[1]);
      if (d >= short || cross(a, b, c) <= 1e-7) continue;
      const blocked = loop.some((k, j) => {
        const p = P[k];
        if (meet(a, c, p, P[at(loop, j + 1)])) return true;
        for (const q of [a, b, c]) {
          if (p[0] === q[0] && p[1] === q[1]) return false;
        }
        return cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9
          && cross(c, a, p) >= -1e-9;
      });
      if (!blocked) { cut = i; short = d; }
    }
    if (cut < 0) {
      // Only straight or folded corners are left. The flattest one covers
      // nothing worth drawing.
      let flat = Infinity;
      for (let i = 0; i < loop.length; i++) {
        const c = cross(P[at(loop, i - 1)], P[loop[i]], P[at(loop, i + 1)]);
        if (Math.abs(c) < flat) { flat = Math.abs(c); cut = i; }
      }
    } else {
      out.push(at(loop, cut - 1), loop[cut], at(loop, cut + 1));
    }
    loop = loop.filter((_, i) => i !== cut);
  }
  if (cross(P[loop[0]], P[loop[1]], P[loop[2]]) > 1e-7) out.push(...loop);
  return out;
}

// ---------------------------------------------------------------------- light

/** How much sun a side gets, 0 to 1, from the way it faces. */
const lit = (x, y, z) => 0.5 + 0.5 * (x * SUN[0] + y * SUN[1] + z * SUN[2]);

/**
 * ...and a wall. Upright sides all get much the same share of a high sun, so the
 * differences between them are drawn a little larger than they are.
 */
const litWall = (x, y) => 0.5 + 0.62 * (x * SUN[0] + y * SUN[1]);

/** ...and a round thing, which only looks round when the light falls off faster. */
const litRound = (x, y, z) => 0.22 + 0.78 * Math.max(0, x * SUN[0] + y * SUN[1]
  + z * SUN[2]) ** 1.4 + 0.12 * (x * SUN[0] + y * SUN[1]);

/** Two walls that meet differ by at least this, or the corner disappears. */
const APART = 0.12;

/** Corners that turn less than this belong to a curve, and get no line. */
const SOFT = Math.cos(20 * Math.PI / 180);

/** Which corners of a ring are sharp. */
const sharp = (r) => r.map((p, i) => {
  const u = unit(at(r, i - 1), p), v = unit(p, at(r, i + 1));
  return u[0] * v[0] + u[1] * v[1] < SOFT;
});

/**
 * The light on every wall of a ring, wall i running from point i to i + 1.
 *
 * The angle to the sun decides, and that alone gives two walls the same tone
 * whenever the sun stands exactly between them. So neighbours are pushed apart
 * until a corner shows, wherever the sun is.
 */
function wallLight(r, corner) {
  const l = r.map((p, i) => {
    const u = unit(p, at(r, i + 1));
    return litWall(u[1], -u[0]);
  });
  for (let round = 0; round < 8; round++) {
    let calm = true;
    for (let i = 0; i < r.length; i++) {
      const j = (i + 1) % r.length;
      const d = l[j] - l[i];
      if (!corner[j] || Math.abs(d) >= APART - 1e-6) continue;
      const push = (APART - Math.abs(d)) / 2 * (d < 0 ? -1 : 1);
      l[i] -= push;
      l[j] += push;
      calm = false;
    }
    if (calm) break;
  }
  return l;
}

// ----------------------------------------------------------------------- mesh
//
// One corner of a triangle is 28 bytes: where it is (three floats), how far it
// lies from up to four edges of its face in centimetres, its colour with the
// light on it, how firmly it wins against a face in the same place, and two
// bytes that are free.

const STRIDE = 28;
const NONE = 65535;
const cm = (m) => Math.min(NONE - 1, Math.round(m * 100));

class Mesh {
  constructor() {
    this.n = 0;
    this.m = 0;
    this.index = new Uint32Array(1 << 14);
    this.room(new ArrayBuffer(STRIDE << 13));
  }

  room(buffer) {
    this.bytes = new Uint8Array(buffer);
    this.floats = new Float32Array(buffer);
    this.shorts = new Uint16Array(buffer);
  }

  /** How firmly the next faces win against others in the same place. */
  rank(over) { this.over = over; }

  /** Whether the next faces throw a shadow. */
  shadow(on) { this.over = (this.over & ~64) | (on ? 0 : 64); }

  colour(rgb) { this.rgb = rgb; }

  point(x, y, z, light, e0 = NONE, e1 = NONE, e2 = NONE, e3 = NONE) {
    if ((this.n + 1) * STRIDE > this.bytes.length) {
      const bigger = new Uint8Array(this.bytes.length * 2);
      bigger.set(this.bytes);
      this.room(bigger.buffer);
    }
    const f = this.n * 7, h = this.n * 14, b = this.n * STRIDE;
    this.floats[f] = x; this.floats[f + 1] = y; this.floats[f + 2] = z;
    this.shorts[h + 6] = e0; this.shorts[h + 7] = e1;
    this.shorts[h + 8] = e2; this.shorts[h + 9] = e3;
    this.bytes[b + 20] = this.rgb[0]; this.bytes[b + 21] = this.rgb[1];
    this.bytes[b + 22] = this.rgb[2];
    this.bytes[b + 23] = Math.round(Math.max(0, Math.min(1, light)) * 255);
    this.shorts[h + 12] = this.over;
    return this.n++;
  }

  tri(a, b, c) {
    if (this.m + 3 > this.index.length) {
      const bigger = new Uint32Array(this.index.length * 2);
      bigger.set(this.index);
      this.index = bigger;
    }
    this.index[this.m++] = a;
    this.index[this.m++] = b;
    this.index[this.m++] = c;
  }

  /**
   * An upright wall from a to b, seen from its right-hand side. It gets darker
   * towards `foot`, which is not always where it begins.
   */
  wall(a, b, z0, z1, light, lineA, lineB, lineTop, foot = z0) {
    const len = cm(Math.hypot(b[0] - a[0], b[1] - a[1])), high = cm(z1 - z0);
    const low = cm(Math.max(0, z0 - foot)), top = cm(z1 - foot);
    const p = this.point(a[0], a[1], z0, light,
      lineA ? 0 : NONE, lineB ? len : NONE, lineTop ? high : NONE, low);
    this.point(b[0], b[1], z0, light,
      lineA ? len : NONE, lineB ? 0 : NONE, lineTop ? high : NONE, low);
    this.point(b[0], b[1], z1, light,
      lineA ? len : NONE, lineB ? 0 : NONE, lineTop ? 0 : NONE, top);
    this.point(a[0], a[1], z1, light,
      lineA ? 0 : NONE, lineB ? len : NONE, lineTop ? 0 : NONE, top);
    this.tri(p, p + 1, p + 2);
    this.tri(p, p + 2, p + 3);
  }

  /** All walls of a ring. */
  walls(r, z0, z1, { lines = true, light = null, foot = () => z0 } = {}) {
    const corner = sharp(r), l = light || wallLight(r, corner);
    for (let i = 0; i < r.length; i++) {
      const j = (i + 1) % r.length;
      this.wall(r[i], r[j], z0, z1, l[i], lines && corner[i],
        lines && corner[j], lines, foot(r[i], r[j]));
    }
  }

  /** One triangle, with the distances its corners have from up to three lines. */
  facet(corners, light, lines) {
    const p = corners.map((c, i) => this.point(...c, light,
      ...[0, 1, 2].map((k) => (lines[k] ? cm(Math.max(0, lines[k][i])) : NONE))));
    this.tri(p[0], p[1], p[2]);
  }

  /** A level surface. With `lines`, the outline is drawn along its edge. */
  level(rings, z, light, lines) {
    const P = rings.flat(), t = triangles(rings);
    if (!lines) {
      const first = this.n;
      for (const p of P) this.point(p[0], p[1], z, light);
      for (let i = 0; i < t.length; i += 3) {
        this.tri(first + t[i], first + t[i + 1], first + t[i + 2]);
      }
      return;
    }
    const sides = rings.flatMap((r) => r.map((p, i) => [p, at(r, i + 1)]));
    const faces = [];
    let all = true;
    for (let i = 0; i < t.length; i += 3) {
      const c = [P[t[i]], P[t[i + 1]], P[t[i + 2]]], near = linesNear(c, sides);
      faces.push([c, near.lines]);
      all = all && near.all;
    }
    // Beside a small notch one triangle has two lines and can draw neither right.
    // Then the lines get a strip of their own along the edge, where there is room.
    const strip = !all && [LINE_M, 0.25, 0.12].find((m) => inset(rings, m));
    if (strip) {
      const inner = inset(rings, strip);
      rings.forEach((r, k) => this.rim(r, inner[k], z, light, cm(strip), NONE));
      this.level(inner, z, light, false);
      return;
    }
    for (const [c, near] of faces) {
      this.facet(c.map((p) => [p[0], p[1], z]), light, near);
    }
  }

  /**
   * The level strip between a ring and the same ring moved in by `wide`, with a
   * line along its edge, and one along the inner edge too where `far` is 0.
   */
  rim(r, q, z, light, wide, far) {
    const first = this.n;
    for (let i = 0; i < r.length; i++) {
      this.point(...r[i], z, light, 0, far === NONE ? NONE : wide);
      this.point(...q[i], z, light, wide, far);
    }
    for (let i = 0; i < r.length; i++) {
      const j = (i + 1) % r.length;
      this.tri(first + 2 * i, first + 2 * j, first + 2 * j + 1);
      this.tri(first + 2 * i, first + 2 * j + 1, first + 2 * i + 1);
    }
  }
}

/** A line is never wider than this, in metres, where it can be told from none. */
const LINE_M = 0.5;

/**
 * The sides of the outline that show on one of its triangles: the nearest three,
 * each as the distances of the triangle's corners, and whether that is all.
 *
 * Not only the triangle's own sides. Beside a light well the triangles are
 * slivers thinner than the line, and the next one along has to carry it on. But a
 * side counts as an endless line here, so one that would run on past its end
 * across the roof is left out.
 */
function linesNear(c, sides) {
  const found = [];
  let all = true;
  for (const [a, b] of sides) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const d = c.map((p) => beside(a, b, p));
    const near = Math.min(d[0][0], d[1][0], d[2][0]);
    if (near > LINE_M || near < -0.02) continue;
    let ok = true;
    for (let i = 0; i < 3 && ok; i++) {
      const p = d[i], q = d[(i + 1) % 3];
      // Where this side of the triangle lies within reach of the line, it must
      // lie between the line's ends.
      for (const e of [p, q]) {
        const k = e[0] <= LINE_M ? 0 : (LINE_M - p[0]) / (q[0] - p[0] || 1);
        const along = e[0] <= LINE_M ? e[1]
          : k > 0 && k < 1 ? p[1] + (q[1] - p[1]) * k : null;
        if (along !== null && (along < -0.05 || along > len + 0.05)) ok = false;
      }
    }
    if (!ok) { all = false; continue; }
    found.push({ near: d[0][0] + d[1][0] + d[2][0], d: d.map((x) => x[0]) });
  }
  found.sort((x, y) => x.near - y.near);
  // One too many is no loss where the triangle has only a corner on it.
  const lost = found.slice(3).some((x) => x.d.filter((d) => d < 0.01).length > 1);
  return { lines: found.slice(0, 3).map((x) => x.d), all: all && !lost };
}

// --------------------------------------------------------------------- solids

const UP = lit(0, 0, 1);

const rgbOf = (hex, other) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '') || /^#(.*)$/.exec(other);
  const v = parseInt(m[1], 16);
  return [v >> 16, (v >> 8) & 255, v & 255];
};
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/**
 * Where the wall from a to b of this solid meets something to stand on: the roof
 * in front of it, or else the ground.
 *
 * A high parapet or a second storey often comes as a solid of its own, flush with
 * the wall below. The two are one wall to look at, and a second dark foot halfway
 * up would be a band across the house.
 */
function footOf(s, a, b) {
  const u = unit(a, b);
  const x = (a[0] + b[0]) / 2 + u[1] * 0.2, y = (a[1] + b[1]) / 2 - u[0] * 0.2;
  while (s.host && !inside(s.host.rings[0], x, y)) s = s.host;
  return s.host ? s.z[0] : 0;
}

/**
 * A house: walls all the way up, and the roof a parapet's height below the top.
 *
 * The parapet is what tells a flat roof from a box lid, so it is built: its top
 * is a rim as thick as the wall, and on the far side one looks at its inside. A
 * light well gets one round it too, as they do.
 */
function house(g, s) {
  const [z0, z1] = s.z;
  g.colour(s.wall);
  for (const r of s.rings) {
    g.walls(r, z0, z1, { foot: (a, b) => footOf(s, a, b) });
  }
  const low = s.par > 0.05 && s.par < z1 - z0;
  const rim = low && (inset(s.rings, 0.25) || inset(s.rings, 0.12)
    || inset(s.rings, 0.05));
  if (!rim) {
    g.colour(s.roof);
    g.level(s.rings, z1, UP, true);
    return;
  }
  const z = z1 - s.par;
  s.rings.forEach((r, k) => {
    const q = rim[k];
    g.colour(s.roof);
    g.rim(r, q, z1, UP, cm(0.25), 0);
    // The inside of the parapet, which faces the other way.
    g.colour(s.wall);
    const back = [...q].reverse(), corner = sharp(back);
    g.walls(back, z, z1, { light: wallLight(back, corner) });
  });
  g.colour(s.roof);
  g.level(rim, z, UP, false);
}

/** A slab on thin posts: one can look under it, and does in the driver's view. */
function canopy(g, s) {
  const [z0, z1] = s.z, r = s.rings[0];
  g.colour(s.wall);
  g.walls(r, z0, z1);
  // The underside is the top turned over, and hardly any light reaches it.
  const P = s.rings.flat(), t = triangles(s.rings), first = g.n;
  for (const p of P) g.point(p[0], p[1], z0, 0.12);
  for (let i = 0; i < t.length; i += 3) {
    g.tri(first + t[i], first + t[i + 2], first + t[i + 1]);
  }
  const line = (inset([r], 0.35) || [r])[0];
  // The slab's shadow tells enough. A row of posts with one each is a scribble.
  g.shadow(false);
  for (let i = 0; i < line.length; i++) {
    const a = line[i], b = at(line, i + 1);
    const steps = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 7));
    for (let k = 0; k < steps; k++) {
      const x = a[0] + (b[0] - a[0]) * k / steps;
      const y = a[1] + (b[1] - a[1]) * k / steps, w = 0.11;
      g.walls([[x - w, y - w], [x + w, y - w], [x + w, y + w], [x - w, y + w]],
        s.stands, z0, { lines: false });
    }
  }
  g.shadow(true);
  g.colour(s.roof);
  g.level(s.rings, z1, UP, true);
}

/** Half an ellipsoid over the outline. */
function dome(g, s) {
  const r = s.rings[0], [z0, z1] = s.z, [cx, cy] = s.mid;
  const RINGS = 6, h = z1 - z0;
  g.colour(s.roof);
  const first = g.n;
  for (let k = 0; k < RINGS; k++) {
    const a = k / RINGS * Math.PI / 2;
    for (const p of r) {
      const dx = p[0] - cx, dy = p[1] - cy, R = Math.hypot(dx, dy) || 1;
      const out = Math.cos(a) * h, up = Math.sin(a) * R;
      const n = Math.hypot(out, up);
      g.point(cx + dx * Math.cos(a), cy + dy * Math.cos(a), z0 + h * Math.sin(a),
        litRound(dx / R * out / n, dy / R * out / n, up / n), cm(a * (R + h) / 2));
    }
  }
  const tip = g.point(cx, cy, z1, litRound(0, 0, 1), cm(Math.PI / 4
    * (Math.hypot(r[0][0] - cx, r[0][1] - cy) + h)));
  for (let k = 0; k < RINGS; k++) {
    for (let i = 0; i < r.length; i++) {
      const j = (i + 1) % r.length, a = first + k * r.length;
      if (k === RINGS - 1) { g.tri(a + i, a + j, tip); continue; }
      g.tri(a + i, a + j, a + r.length + j);
      g.tri(a + i, a + r.length + j, a + r.length + i);
    }
  }
}

/**
 * A tent: the outline below, one tip over the middle. Its folds show by their
 * light alone; with a line along each, a row of them is a net.
 */
function pyramid(g, s) {
  const r = s.rings[0], [z0, z1] = s.z, tip = [...s.mid, z1];
  g.colour(s.roof);
  for (let i = 0; i < r.length; i++) {
    const a = [...r[i], z0], b = [...at(r, i + 1), z0];
    const u = unit(a, b), away = beside(a, b, tip)[0];
    const n = Math.hypot(z1 - z0, away) || 1;
    g.facet([a, b, tip], litRound(u[1] * (z1 - z0) / n, -u[0] * (z1 - z0) / n,
      away / n), [[0, 0, n]]);
  }
}

/**
 * A large sunshade: a mast in the middle, and round it a cloth on eight arms.
 *
 * The outline is the edge of the cloth. From there it falls towards a ring round
 * the mast, so that the rain runs off, and a small tent closes the ring. One
 * walks under it, so it has an underside.
 */
function umbrella(g, s) {
  const r = s.rings[0], [z0, z1] = s.z, [cx, cy] = s.mid;
  const half = Math.sqrt(area2(r) / 2) / 2, low = z1 - 0.15 * half;
  const edge = r.flatMap((p, i) => {
    const q = at(r, i + 1);
    return [[...p, z1], [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, z1]];
  });
  const ring = edge.map((p) => [cx + 0.3 * (p[0] - cx), cy + 0.3 * (p[1] - cy), low]);
  const tip = [cx, cy, z1], w = 0.03 * half;
  // The shadow of the cloth tells enough. That of the mast is a scratch.
  g.shadow(false);
  g.colour(s.wall);
  g.walls([[cx - w, cy - w], [cx + w, cy - w], [cx + w, cy + w], [cx - w, cy + w]],
    z0, low, { lines: false });
  g.shadow(true);
  g.colour(s.roof);
  /** One triangle, seen from both sides, with a line along the sides from the nth corner to the next. */
  const face = (p, lines) => {
    const by = (a, b) => [0, 1, 2].map((k) => b[k] - a[k]);
    const u = by(p[0], p[1]), v = by(p[0], p[2]);
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2],
               u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1;
    g.facet(p, litRound(n[0] / l, n[1] / l, n[2] / l), lines.map((k) =>
      [0, 1, 2].map((i) => (i === (k + 2) % 3
        ? l / (Math.hypot(...by(p[k], p[(k + 1) % 3])) || 1) : 0))));
    g.facet([...p].reverse(), 0.3, []);
  };
  for (let i = 0; i < edge.length; i++) {
    const j = (i + 1) % edge.length;
    face([edge[i], edge[j], ring[j]], [0, 1]);
    face([ring[j], ring[i], edge[i]], [1]);
    face([ring[i], ring[j], tip], [0]);
  }
}

/**
 * A tree: a trunk, and a crown made of a handful of clumps of leaves.
 *
 * A ball on a stick is what one gets for nothing, and it looks it. Here the
 * crown's outline is that of several balls grown into one. Where they sit comes
 * out of the tree's own place on the map, so it looks the same on every visit and
 * no two in a row are twins.
 */
const CLUMPS = [[0, 0, 0, 0.74], [0.42, 0, -0.10, 0.54], [0.42, 72, 0.06, 0.52],
  [0.42, 144, -0.14, 0.56], [0.42, 216, 0.10, 0.50], [0.42, 288, -0.05, 0.55],
  [0.12, 40, 0.44, 0.52]];

function tree(g, s) {
  const r = s.rings[0], [z0, z1] = s.z, [cx, cy] = s.mid, h = z1 - z0;
  const R = r.reduce((n, p) => n + Math.hypot(p[0] - cx, p[1] - cy), 0) / r.length;
  const TAU = Math.PI * 2, SIDES = 14, RINGS = 8;
  const odd = (n) => {
    const v = Math.sin(cx * 12.9898 + cy * 78.233 + n * 37.719) * 43758.5453;
    return v - Math.floor(v);
  };
  const low = z0 + h * 0.27, half = (z1 - low) / 2, mid = low + half;
  g.colour([112, 98, 78]);
  const w = Math.max(0.07, R * 0.075);
  g.walls([0, 1, 2, 3, 4, 5].map((i) => [cx + w * Math.cos(i * TAU / 6),
    cy + w * Math.sin(i * TAU / 6)]), z0, low + half * 0.6, { lines: false });
  const turn = odd(0) * TAU;
  const clumps = CLUMPS.map(([d, a, up, size], i) => {
    const b = turn + a * Math.PI / 180 + (odd(i) - 0.5) * 0.7;
    return [d * Math.cos(b), d * Math.sin(b), up + (odd(i + 9) - 0.5) * 0.16,
            size * (0.94 + 0.12 * odd(i + 18))];
  });
  /** One point of the crown, looking out from its middle. */
  const leaf = (x, y, z) => {
    let best = null, far = 0;
    for (const c of clumps) {
      const along = x * c[0] + y * c[1] + z * c[2];
      const in2 = c[3] ** 2 - (c[0] ** 2 + c[1] ** 2 + c[2] ** 2) + along ** 2;
      const d = in2 > 0 ? along + Math.sqrt(in2) : 0;
      if (d > far) { far = d; best = c; }
    }
    const p = [x * far, y * far, z * far * (z < 0 ? 0.8 : 1)];
    const n = [(p[0] - best[0]) / R, (p[1] - best[1]) / R, (p[2] - best[2]) / half];
    const l = Math.hypot(...n) || 1;
    const up = Math.max(0, Math.min(1, p[2] * 0.5 + 0.55));
    g.colour(mix(s.wall, s.roof, up));
    return g.point(cx + p[0] * R, cy + p[1] * R, Math.min(z1, mid + p[2] * half),
      litRound(n[0] / l, n[1] / l, n[2] / l) * (0.7 + 0.3 * up) + 0.22);
  };
  const under = leaf(0, 0, -1), first = g.n;
  for (let k = 1; k < RINGS; k++) {
    const b = (k / RINGS - 0.5) * Math.PI;
    for (let i = 0; i < SIDES; i++) {
      const a = turn + (i + (k % 2) / 2) / SIDES * TAU;
      leaf(Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b));
    }
  }
  const top = leaf(0, 0, 1);
  for (let i = 0; i < SIDES; i++) {
    const j = (i + 1) % SIDES;
    g.tri(under, first + j, first + i);
    for (let k = 1; k < RINGS - 1; k++) {
      // Every other ring is turned half a step, so the triangles lean with it.
      const a = first + (k - 1) * SIDES, b = a + SIDES;
      if (k % 2) {
        g.tri(a + i, b + j, b + i);
        g.tri(a + i, a + j, b + j);
      } else {
        g.tri(a + i, a + j, b + i);
        g.tri(a + j, b + j, b + i);
      }
    }
    const a = first + (RINGS - 2) * SIDES;
    g.tri(a + i, a + j, top);
  }
}

/** Tiles on a roof: only the colour of a surface that is already there. */
function patch(g, s) {
  g.colour(s.roof);
  g.level(s.rings, s.z[1], UP, false);
}

/**
 * The two long sides of a piece of railway, from the same end to the other, with
 * the same number of points on both. Its ends are the two edges that lie most
 * across it. parts: where along it, 0 to 1, instead of as many points as it has.
 */
function sidesOf(r, parts = null) {
  let far = 0, way = [1, 0];
  for (const a of r) for (const b of r) {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d > far) { far = d; way = [(b[0] - a[0]) / d, (b[1] - a[1]) / d]; }
  }
  const across = r.map((p, i) => {
    const u = unit(p, at(r, i + 1));
    return [Math.abs(u[0] * way[0] + u[1] * way[1]), i];
  }).sort((a, b) => a[0] - b[0]).slice(0, 2).map((x) => x[1]).sort((a, b) => a - b);
  const [i, j] = across, one = r.slice(i + 1, j + 1);
  const two = [...r.slice(j + 1), ...r.slice(0, i + 1)].reverse();
  const even = (side) => {
    const to = [0];
    for (let k = 1; k < side.length; k++) {
      to.push(to[k - 1] + Math.hypot(side[k][0] - side[k - 1][0], side[k][1] - side[k - 1][1]));
    }
    const m = parts ? parts.length : Math.max(one.length, two.length, 2);
    return Array.from({ length: m }, (_, q) => {
      const s = to[to.length - 1] * (parts ? parts[q] : q / (m - 1));
      let k = 1;
      while (k < side.length - 1 && to[k] < s) k++;
      const f = (s - to[k - 1]) / ((to[k] - to[k - 1]) || 1), a = side[k - 1], b = side[k] || a;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    });
  };
  return [even(one), even(two)];
}

/**
 * A piece of railway on a bridge: the slab with a low wall on both sides, two
 * beds with rails, and one pillar under its middle. Where it begins at the
 * ground there is no pillar. It climbs by `rise`, so that the pieces meet.
 */
function track(g, s) {
  const [z0, z1] = s.z, [A, B] = sidesOf(s.rings[0]), high = z0 > 0.05;
  const lane = (f) => A.map((p, i) => [p[0] + (B[i][0] - p[0]) * f, p[1] + (B[i][1] - p[1]) * f]);
  const floor = z1 - 0.9, first = g.n;
  const flat = (f, t, z, light) => {
    const a = lane(f), b = lane(t);
    for (let i = 1; i < a.length; i++) {
      const p = [a[i - 1], a[i], b[i], b[i - 1]].map((q) => g.point(q[0], q[1], z, light));
      g.tri(p[0], p[1], p[2]);
      g.tri(p[0], p[2], p[3]);
    }
  };
  const side = (line, from, to) => {
    for (let i = 1; i < line.length; i++) {
      const u = unit(line[i - 1], line[i]);
      g.wall(line[i - 1], line[i], from, to, litWall(u[1], -u[0]), false, false, true);
    }
  };
  g.colour(s.wall);
  side(lane(0), z0, z1);
  side(lane(1).reverse(), z0, z1);
  side(lane(0.03).reverse(), floor, z1);
  side(lane(0.97), floor, z1);
  if (high) flat(1, 0, z0, 0.12);
  g.colour(s.roof);
  flat(0, 0.03, z1, UP);
  flat(0.97, 1, z1, UP);
  flat(0.03, 0.97, floor, UP);
  g.colour(s.roof.map((c) => Math.round(c * 0.7)));
  flat(0.16, 0.42, floor + 0.03, UP);
  flat(0.58, 0.84, floor + 0.03, UP);
  const [cx, cy] = s.mid, [e, n] = s.rise;
  for (let i = first; i < g.n; i++) {
    const f = i * 7;
    g.floats[f + 2] = Math.max(0, g.floats[f + 2] + (g.floats[f] - cx) * e + (g.floats[f + 1] - cy) * n);
  }
  if (!high) return;
  g.colour(s.wall);
  g.walls(Array.from({ length: 8 }, (_, i) => {
    const a = i * Math.PI / 4;
    return [cx + 1.1 * Math.cos(a), cy + 1.1 * Math.sin(a)];
  }), 0, z0, { lines: false });
}

/**
 * The white shell over a metro station, open at both ends, and the two platforms
 * under it. Its outline is an oval. The shell has two whole waves and half a one
 * at each end, where its top reaches out farther than its feet. A part called
 * `tube` has no waves.
 */
function station(g, s) {
  const r = s.rings[0], [z0, z1] = s.z, STEPS = 36, ARC = 10;
  let far = 0, a = r[0], b = r[1];
  for (const p of r) for (const q of r) {
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d > far) { far = d; a = p; b = q; }
  }
  const [dx, dy] = unit(a, b), cx = (a[0] + b[0]) / 2, cy = (a[1] + b[1]) / 2;
  const L = far / 2;
  const W = Math.max(...r.map((p) => Math.abs((p[0] - cx) * dy - (p[1] - cy) * dx)));
  const out = Math.min(0.28 * L, 1.4 * W), place = (x, w) => [cx + dx * x + dy * w,
    cy + dy * x - dx * w];
  const on = (i, j) => {
    const v = j / ARC * Math.PI;
    const x = (2 * i / STEPS - 1) * (L - out * (1 - Math.sin(v)));
    const wave = s.tube ? 1 : Math.abs(Math.sin(1.5 * Math.PI * x / L));
    return [...place(x, W * (0.92 + 0.08 * wave) * Math.cos(v)),
            z0 + (z1 - z0) * (0.8 + 0.2 * wave) * Math.sin(v)];
  };
  // The platforms, left and right of the bridge.
  const deck = Math.min(5.3, W * 0.6), edge = W * 0.92, long = L - out;
  g.colour(s.wall);
  for (const [n, f] of [[-edge, -deck], [deck, edge]]) {
    const ring = [place(-long, f), place(long, f), place(long, n), place(-long, n)];
    const round = area2(ring) > 0 ? ring : ring.reverse();
    g.walls(round, z0 - 1.4, z0, { lines: false });
    g.level([round], z0, UP, false);
  }
  g.colour(s.roof);
  for (const face of [1, -1]) {
    const first = g.n;
    for (let i = 0; i <= STEPS; i++) for (let j = 0; j <= ARC; j++) {
      const p = on(i, j), by = (c, d) => c.map((v, k) => v - d[k]);
      const u = by(on(Math.min(STEPS, i + 1), j), on(Math.max(0, i - 1), j));
      const v = by(on(i, Math.min(ARC, j + 1)), on(i, Math.max(0, j - 1)));
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2],
                 u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1;
      g.point(...p, face > 0 ? litRound(n[0] / l, n[1] / l, n[2] / l) : 0.3);
      if (!i || !j) continue;
      const m = first + i * (ARC + 1) + j, e = m - ARC - 1;
      const q = face > 0 ? [e - 1, m - 1, m, e] : [e - 1, e, m, m - 1];
      g.tri(q[0], q[1], q[2]);
      g.tri(q[0], q[2], q[3]);
    }
  }
}

/** What a wall of glass looks like from the air. */
const GLASS = [58, 66, 74];

/**
 * A long roof that rises from the ground and comes down to it again. `arch.h` are
 * its heights from the western end to the eastern one, parts of the whole, and
 * they are joined by a smooth line. On the north or the south side a stretch may
 * be open, with glass in it. With `arch.round` it is round across as well.
 */
function vault(g, s) {
  const { h } = s.arch, [z0, z1] = s.z, STEPS = 48;
  const high = (t) => {
    const x = t * (h.length - 1), i = Math.min(h.length - 2, Math.floor(x));
    const f = x - i, b = h[i], c = h[i + 1];
    const a = h[Math.max(0, i - 1)], e = h[Math.min(h.length - 1, i + 2)];
    const y = b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - e
      + f * (3 * (b - c) + e - a)));
    return z0 + (z1 - z0) * Math.max(0.02, Math.min(1.02, y));
  };
  const under = (o, t) => {
    if (!o || t <= o[0] || t >= o[1]) return z0;
    const u = Math.abs(2 * (t - o[0]) / (o[1] - o[0]) - 1);
    return Math.max(z0, (high(t) - 2.6) * Math.sqrt(1 - u ** 2.4));
  };
  const at = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);
  let [N, S] = sidesOf(s.rings[0], at);
  if (N[0][0] + S[0][0] > N[STEPS][0] + S[STEPS][0]) {
    N.reverse();
    S.reverse();
  }
  const half = STEPS / 2, way = unit(N[0], N[STEPS]);
  if ((N[half][1] - S[half][1]) * way[0] < (N[half][0] - S[half][0]) * way[1]) {
    [N, S] = [S, N];
  }
  if (s.arch.round) {
    shell(g, s, at.map(high), N, S);
    return;
  }
  const quad = (p, light) => {
    const q = p.map((c, i) => g.point(...c, light[i] ?? light[0]));
    g.tri(q[0], q[1], q[2]);
    g.tri(q[0], q[2], q[3]);
  };
  const y = at.map(high);
  const top = y.map((_, i) => {
    const a = Math.max(0, i - 1), b = Math.min(STEPS, i + 1), u = unit(S[a], S[b]);
    const m = (y[b] - y[a]) / (Math.hypot(S[b][0] - S[a][0], S[b][1] - S[a][1]) || 1);
    const l = Math.hypot(1, m);
    return litRound(-m * u[0] / l, -m * u[1] / l, 1 / l);
  });
  g.colour(s.roof);
  for (let i = 1; i <= STEPS; i++) {
    quad([[...S[i - 1], y[i - 1]], [...S[i], y[i]], [...N[i], y[i]],
          [...N[i - 1], y[i - 1]]], [top[i - 1], top[i], top[i], top[i - 1]]);
  }
  for (const [line, open, back] of [[N, s.arch.north, true], [S, s.arch.south]]) {
    for (let i = 1; i <= STEPS; i++) {
      const [a, b] = back ? [i, i - 1] : [i - 1, i], u = unit(line[a], line[b]);
      const light = [litWall(u[1], -u[0])], low = [a, b].map((k) => under(open, at[k]));
      g.colour(s.wall);
      quad([[...line[a], low[0]], [...line[b], low[1]], [...line[b], y[b]],
            [...line[a], y[a]]], light);
      if (low[0] + low[1] <= 2 * z0) continue;
      g.colour(GLASS);
      quad([[...line[a], z0], [...line[b], z0], [...line[b], low[1]],
            [...line[a], low[0]]], light);
    }
  }
  g.colour(s.wall);
  for (const [a, b, z] of [[N[0], S[0], y[0]], [S[STEPS], N[STEPS], y[STEPS]]]) {
    const u = unit(a, b);
    g.wall(a, b, z0, z, litWall(u[1], -u[0]), false, false, true);
  }
}

/** A vault that is round across too: `y` is its height along N and S, its sides. */
function shell(g, s, y, N, S) {
  const last = y.length - 1, ARC = 14, z0 = s.z[0];
  const on = (i, j) => {
    const a = j / ARC * Math.PI, v = (1 - Math.cos(a)) / 2, [n, q] = [N[i], S[i]];
    return [n[0] + (q[0] - n[0]) * v, n[1] + (q[1] - n[1]) * v,
            z0 + (y[i] - z0) * Math.sin(a)];
  };
  const by = (c, d) => c.map((v, k) => v - d[k]);
  const first = g.n;
  g.colour(s.roof);
  for (let i = 0; i <= last; i++) for (let j = 0; j <= ARC; j++) {
    const u = by(on(Math.min(last, i + 1), j), on(Math.max(0, i - 1), j));
    const v = by(on(i, Math.max(0, j - 1)), on(i, Math.min(ARC, j + 1)));
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2],
               u[0] * v[1] - u[1] * v[0]], l = Math.hypot(...n) || 1;
    g.point(...on(i, j), litRound(n[0] / l, n[1] / l, n[2] / l));
    if (!i || !j) continue;
    const m = first + i * (ARC + 1) + j, e = m - ARC - 1;
    g.tri(e - 1, m - 1, m);
    g.tri(e - 1, m, e);
    g.tri(e - 1, m, m - 1);
    g.tri(e - 1, e, m);
  }
}

const KINDS = {
  canopy, dome, tree, pyramid, umbrella, patch, track, station, vault,
};

/**
 * Pavement as wide as a town square, m². The street view lays it. Here it would
 * hide the shadows and the route, which lie on the map's own ground.
 */
const SQUARE = 500;

// ------------------------------------------------------------------- the file

/** Solids are kept together by squares this big, so a view draws only its own. */
const CELL_M = 128;

/** ...and looked up by squares this big. */
const LOOK_M = 32;

const lookKey = (x, y) => Math.floor(x / LOOK_M) * 65536 + Math.floor(y / LOOK_M);

/** In the page's own worker nobody waits for this thread. */
const ALONE = typeof document === 'undefined';

/**
 * Where no worker starts, a file is built on the page itself, and the map has to
 * go on moving under the finger. So: `if (tired()) await rest()`, every few
 * solids.
 */
let since = ALONE ? Infinity : 0;
const tired = () => performance.now() - since > 8;
const rest = () => new Promise((ok) => setTimeout(() => {
  since = performance.now();
  ok();
}));

/** The file's solids, cleaned up, with what each one stands on. */
async function readSolids(file) {
  const out = [];
  // One bad outline in a district must not cost the other twenty thousand.
  const sound = (r) => Array.isArray(r) && r.every((p) => p
    && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  for (const o of file.solids || []) {
    if (tired()) await rest();
    const ring = o && sound(o.r) && tidy(o.r, true);
    if (o?.k === 'vault' && !(o.arch?.h?.length > 2)) continue;
    if (!ring || !(o.z && o.z[1] >= o.z[0])) continue;
    if (o.k === 'patch' && o.z[1] < 1 && area2(ring) > 2 * SQUARE) continue;
    const holes = (o.holes || []).filter(sound).map((h) => tidy(h, false))
      .map((h) => h && within(h, ring, o.par > 0.05 ? 0.52 : 0.1))
      .filter(Boolean);
    const mid = middle(ring);
    out.push({
      kind: o.k, rings: [ring, ...holes], z: [o.z[0], o.z[1]],
      from: o.z[o.k === 'patch' ? 1 : 0],
      par: +o.par || 0, mid, host: null, stands: 0, rank: 0,
      rise: sound([o.rise]) ? o.rise : [0, 0], tube: /-tube\b/.test(o.id),
      arch: o.arch,
      roof: rgbOf(o.roof, '#f3ecd2'), wall: rgbOf(o.wall, '#cdbf9b'),
    });
  }
  // Who stands on whom. A file is rounded to centimetres and read by eye, and a
  // roof room that hovers a hand's breadth over its roof shows daylight.
  const grid = new Map();
  const loose = (s) => ['tree', 'pyramid', 'umbrella', 'track', 'station',
                         'vault'].includes(s.kind);
  for (const s of [...out].sort((a, b) => a.z[1] - b.z[1])) {
    if (tired()) await rest();
    const xs = s.rings[0].map((p) => p[0]), ys = s.rings[0].map((p) => p[1]);
    const [x0, y0, x1, y1] = s.box = [Math.min(...xs), Math.min(...ys),
                                      Math.max(...xs), Math.max(...ys)];
    const taken = new Set();
    for (let x = Math.floor(x0 / LOOK_M); x * LOOK_M <= x1; x++) {
      for (let y = Math.floor(y0 / LOOK_M); y * LOOK_M <= y1; y++) {
        const k = lookKey(x * LOOK_M, y * LOOK_M);
        if (!grid.has(k)) grid.set(k, []);
        for (const b of loose(s) ? [] : grid.get(k)) {
          if (b.box[0] < x1 && b.box[2] > x0 && b.box[1] < y1 && b.box[3] > y0
              && !loose(b) && (b.rank > 3) === (s.kind === 'patch')
              && !taken.has(b.rank) && overlap(b.rings[0], s.rings[0])
              && flush(b, s)) taken.add(b.rank);
        }
        grid.get(k).push(s);
      }
    }
    // Two walls or roofs in the very same place would flicker through each
    // other. So solids that have some get a rank each, the taller the higher, and
    // the higher one shows. Tiles on a roof are above them all.
    const first = s.kind === 'patch' ? 4 : 0;
    const next = Math.max(first - 1, ...taken) + 1;
    s.rank = next < first + 4 ? next
      : [0, 1, 2].map((n) => n + first).find((n) => !taken.has(n)) ?? first + 3;
  }
  const top = (s) => s.z[1] - s.par;
  // The highest roof below z under the middle of a solid. It has to begin lower
  // than the solid itself, or two thin slabs would stand on each other.
  const under = (s, z) => {
    const [x, y] = s.mid;
    let best = null;
    for (const b of grid.get(lookKey(x, y)) || []) {
      if (b.kind === 'patch' || loose(b) || top(b) > z || b.from >= s.from) continue;
      if (best && top(b) <= top(best)) continue;
      if (b.rings.every((r, i) => inside(r, x, y) === !i)) best = b;
    }
    return best;
  };
  for (const s of out) {
    if (tired()) await rest();
    if (s.kind === 'patch') {
      const b = under(s, s.z[1] + 0.5);
      s.host = b;
      if (b && s.z[1] - top(b) < 0.5) s.z[1] = Math.max(s.z[1], top(b) + 0.03);
    } else if (s.kind === 'canopy') {
      s.host = under(s, s.z[0] - 0.5);
      s.stands = s.host ? top(s.host) - 0.05 : 0;
    } else if (s.z[0] > 0.05 && !['track', 'station'].includes(s.kind)) {
      s.host = under(s, s.z[0] + 0.5);
      if (s.host && s.z[0] - top(s.host) < 0.8) {
        s.z[0] = Math.min(s.z[0], top(s.host)) - 0.05;
      }
    }
  }
  // A high parapet stands flush on its house, but only as well as files are read
  // and rounded, and where it comes out a centimetre behind, the edge of the house
  // shows through it. So the one that is to be seen stands out by a little.
  for (const s of out) {
    if (tired()) await rest();
    if (s.rank && !KINDS[s.kind]) {
      s.rings = inset(s.rings, -0.025 * s.rank) || s.rings;
    }
  }
  return out;
}

/** Ground plans are kept together by squares this big: one sees many at a time. */
const PLAN_M = 550;
/** How light a ground plan is: between a roof in the sun and its walls. */
const PLAN_LIT = 0.55;

/**
 * A file of outlines: [the colour's place in `roofs`, the first corner, then the
 * steps to the next ones], in decimetres. They lie flat and throw no shadow.
 */
async function plansOf(file) {
  const plans = [];
  for (const [colour, ...d] of file.feet) {
    if (tired()) await rest();
    const ring = [];
    for (let i = 0, x = 0, y = 0; i + 1 < d.length; i += 2) {
      x += d[i];
      y += d[i + 1];
      ring.push([x / 10, y / 10]);
    }
    const r = ring.length > 2 && ring.flat().every(Number.isFinite)
      && tidy(ring, true);
    if (!r) continue;
    const [x, y] = middle(r);
    plans.push({ r, colour, cell: [Math.floor(x / PLAN_M), Math.floor(y / PLAN_M)] });
  }
  plans.sort((a, b) => a.cell[1] - b.cell[1] || a.cell[0] - b.cell[0]);
  const g = new Mesh(), cells = [];
  const colours = file.roofs.map((c) => rgbOf(c, '#f3ecd2'));
  g.rank(64);
  let last = null;
  for (const { r, colour, cell } of plans) {
    if (tired()) await rest();
    if (!last || last.at[0] !== cell[0] || last.at[1] !== cell[1]) {
      last = { at: cell, first: g.m, count: 0,
               box: [Infinity, Infinity, -Infinity, -Infinity, 0] };
      cells.push(last);
    }
    g.colour(colours[colour] || colours[0]);
    g.level([r], 0, PLAN_LIT, false);
    last.count = g.m - last.first;
    const b = last.box;
    for (const [x, y] of r) {
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y);
      b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    }
  }
  return {
    vertices: g.bytes.slice(0, g.n * STRIDE), index: g.index.slice(0, g.m),
    cells, tall: 1, solids: plans.length, points: g.n,
  };
}

/** Everything the graphics card needs, square by square. */
async function build(file) {
  const solids = await readSolids(file);
  let tall = 1;
  for (const s of solids) {
    tall = Math.max(tall, s.z[1]);
    s.cell = [Math.floor(s.mid[0] / CELL_M), Math.floor(s.mid[1] / CELL_M)];
  }
  // Row by row, so that what a view shows lies in few long stretches.
  solids.sort((a, b) => a.cell[1] - b.cell[1] || a.cell[0] - b.cell[0]);
  const g = new Mesh();
  const cells = [];
  let last = null;
  for (const s of solids) {
    if (tired()) await rest();
    g.rank(s.rank);
    if (!last || last.at[0] !== s.cell[0] || last.at[1] !== s.cell[1]) {
      last = { at: s.cell, first: g.m, count: 0,
               box: [Infinity, Infinity, -Infinity, -Infinity, 0] };
      cells.push(last);
    }
    (KINDS[s.kind] || house)(g, s);
    last.count = g.m - last.first;
    const b = last.box;
    for (const [x, y] of s.rings[0]) {
      b[0] = Math.min(b[0], x, x + CAST[0] * s.z[1]);
      b[1] = Math.min(b[1], y, y + CAST[1] * s.z[1]);
      b[2] = Math.max(b[2], x, x + CAST[0] * s.z[1]);
      b[3] = Math.max(b[3], y, y + CAST[1] * s.z[1]);
    }
    b[4] = Math.max(b[4], s.z[1]);
  }
  return {
    vertices: g.bytes.slice(0, g.n * STRIDE), index: g.index.slice(0, g.m),
    cells, tall, solids: solids.length, points: g.n,
  };
}

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** A file, fetched and turned into triangles. Null when there is none. */
async function load(url) {
  for (let i = 0; ; i++) {
    let file = null;
    try {
      const r = await fetch(url);
      if (r.status === 404) return null;
      if (r.ok) file = await r.json();
    } catch (e) { /* the line dropped: ask again */ }
    if (file && Array.isArray(file.origin)) {
      const mesh = await (Array.isArray(file.feet) ? plansOf : build)(file);
      return { ...mesh, lon: file.origin[0], lat: file.origin[1] };
    }
    if (i === 3) throw new Error(`${url} did not come`);
    await wait(700 * 2 ** i);
  }
}

if (ALONE) {
  globalThis.onmessage = async ({ data: { id, url } }) => {
    try {
      const mesh = await load(url);
      postMessage({ id, mesh },
        mesh ? [mesh.vertices.buffer, mesh.index.buffer] : []);
    } catch (e) { postMessage({ id, error: String(e) }); }
  };
}

/** The same, from the worker, or from here where none starts. */
const loader = () => {
  const asked = new Map();
  let worker = null, count = 0;
  const here = () => {
    for (const { url, yes, no } of asked.values()) load(url).then(yes, no);
    asked.clear();
  };
  try {
    worker = new Worker(import.meta.url, { type: 'module' });
    worker.onmessage = ({ data: { id, mesh, error } }) => {
      const j = asked.get(id);
      asked.delete(id);
      if (!j) return;
      if (error) j.no(new Error(error)); else j.yes(mesh);
    };
    worker.onerror = (e) => {
      if (e.preventDefault) e.preventDefault();
      worker.terminate();
      worker = null;
      here();
    };
  } catch (e) { worker = null; }
  return (url) => new Promise((yes, no) => {
    if (!worker) { load(url).then(yes, no); return; }
    asked.set(++count, { url, yes, no });
    worker.postMessage({ id: count, url });
  });
};

// ------------------------------------------------------------- the two shaders

const VERTEX = `#version 300 es
layout(location = 0) in vec3 aAt;
layout(location = 1) in vec4 aEdge;
layout(location = 2) in vec4 aColour;
layout(location = 3) in uint aRank;
uniform mat4 uSee;
uniform vec2 uFrom, uCast;
uniform float uOver;
uniform bool uShadow;
out vec4 vEdge;
out vec4 vColour;
void main() {
  vec3 p = uShadow ? vec3(aAt.xy + uCast * aAt.z, 0.0) : aAt;
  vEdge = aEdge * 0.01;
  vColour = aColour;
  gl_Position = uSee * vec4(p.xy - uFrom, p.z, 1.0);
  gl_Position.z -= uOver * float(aRank & 63u);
  if (uShadow && aRank > 63u) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec4 vEdge;
in vec4 vColour;
uniform bool uShadow;
uniform float uMul, uFoot, uLine, uPixel;
uniform vec3 uAdd, uDim, uSunny;
uniform vec4 uShade;
out vec4 colour;
void main() {
  if (uShadow) {
    colour = vec4(uShade.rgb * uShade.a, uShade.a);
    return;
  }
  vec3 c = vColour.rgb * uMul + uAdd;
  c *= mix(uDim, uSunny, vColour.a);
  c *= 1.0 - uFoot * exp2(-max(vEdge.w, 0.0) * 0.45);
  // Pixels to the nearest edge of this face. Both faces at an edge draw their
  // half of the line, so it stays on the edge and needs no geometry of its own.
  vec3 dx = dFdx(vEdge.xyz), dy = dFdy(vEdge.xyz);
  vec3 px = max(vEdge.xyz, 0.0) / (sqrt(dx * dx + dy * dy) + 1e-6);
  float near = min(px.x, min(px.y, px.z)) / uPixel;
  c *= 1.0 - uLine * (1.0 - smoothstep(0.15, 0.95, near));
  // Dark walls have few tones to fade through, and the steps show as stripes.
  // Less than one step of noise, fixed to the screen, hides them.
  float noise = dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715));
  c += (fract(52.9829189 * fract(noise)) - 0.5) / 255.0;
  colour = vec4(c, 1.0);
}`;

// The route, one instance for each straight piece of it. It has no colour of its
// own: it takes away part of what is drawn there, and what lies under the picture
// comes through, whatever the page has painted.
const PIECE = `#version 300 es
layout(location = 0) in vec4 aPiece;
layout(location = 1) in vec4 aBeside;
uniform mat4 uSee;
uniform vec2 uFrom;
uniform float uHalf;
out float vAcross;
bool there(vec2 p) { return p.x < 1e8; }
void main() {
  vec2 a = aPiece.xy, b = aPiece.zw;
  vec2 on = normalize(b - a) * uHalf, side = vec2(-on.y, on.x);
  // Where another piece goes on, both overlap, and that fills the corner.
  vec2 p = (gl_VertexID & 1) == 0 ? a - on * float(there(aBeside.xy))
    : b + on * float(there(aBeside.zw));
  vAcross = (gl_VertexID & 2) == 0 ? 1.0 : -1.0;
  p += side * vAcross;
  gl_Position = uSee * vec4(p - uFrom, 0.0, 1.0);
}`;

// Thinner than its own edge lines the route would be a scratch on the houses. So
// it has to be a few pixels thick there.
const KEEP = `#version 300 es
precision highp float;
uniform float uKeep, uPixel;
in float vAcross;
out vec4 colour;
void main() {
  float thick = 2.0 / (fwidth(vAcross) * uPixel);
  colour = vec4(mix(1.0, uKeep, smoothstep(1.0, 3.0, thick)));
}`;

// ------------------------------------------------------------------ the layer

/** The most pixels one picture may have; a bigger window is drawn coarser. */
const MOST_PX = 9e6;

/** The most bytes of houses on the graphics card. The longest unseen ones go. */
const MOST_BYTES = 64e6;

/** Files under way at a time. */
const AT_ONCE = 3;

/** A house stands in the square its middle is in, and may reach out of it. */
const REACH_M = 120;

/**
 * Whether the houses come along while the flat map moves.
 *
 * A map that follows the finger is worth more than houses that come along. While
 * it moves, the time from a picture to the browser's next one is measured. Where
 * it is too long, the houses stay away for a few pictures. If the map then runs
 * clearly faster, they were the reason; where it does not, something else is
 * slow. What was found twice in a row is settled: `resting`, they are drawn only
 * when the map rests, or `always`.
 *
 * Twice, because a page that is still loading is slow for a moment anywhere. And
 * a good round settles nothing: from an empty quarter one can drag the map into
 * the densest of the city.
 */
export class Pace {
  constructor() {
    this.state = 'watch';
    this.yes = true;
    this.view = '';
    this.gaps = [];
    this.found = { resting: 0, always: 0 };
    this.slow = 0;             // milliseconds a picture took with the houses
    this.ended = -Infinity;    // when the browser was done with the last one
    this.timing = false;
  }

  /**
   * A picture of `view` is begun at `now`: do the houses belong on it?
   * `next(then)` has to call `then(time)` when the browser is ready for another.
   *
   * `slides`: the houses are there already and only slide along. That costs
   * nothing, so it is no measure, but the movement goes on.
   */
  due(view, now, next, slides = false) {
    const moves = view !== this.view;
    this.view = view;
    if (moves && !this.timing) {
      // The first picture after a rest is no measure for the ones that follow.
      // Counted from the END of the one before: on the slowest devices of all a
      // single picture takes longer than any pause of the finger.
      const goesOn = now - this.ended < 250;
      this.timing = true;
      next((time) => {
        this.timing = false;
        this.ended = time;
        if (goesOn && !slides) this.note(time - now);
      });
    }
    this.yes = !moves || slides || this.state === 'watch'
      || this.state === 'always';
    return this.yes;
  }

  note(ms) {
    if (ms > 5000) return;                         // the page was out of sight
    if (this.state !== 'watch' && this.state !== 'without') return;
    this.gaps.push(ms);
    const n = this.gaps.length, sum = this.gaps.reduce((a, b) => a + b, 0);
    // Twenty pictures, or a second's worth of slow ones: nobody drags a map
    // that stands still for twenty.
    if (n < 20 && (n < 4 || sum < 1200)) return;
    const middle = this.gaps.sort((a, b) => a - b)[n >> 1];
    this.gaps = [];
    if (this.state === 'without') {
      const is = middle < 0.7 * this.slow ? 'resting' : 'always';
      this.found = { resting: 0, always: 0, [is]: this.found[is] + 1 };
      this.state = this.found[is] === 2 ? is : 'watch';
    } else if (middle > 45) {
      this.slow = middle;
      this.state = 'without';
    } else this.found = { resting: 0, always: 0 };
  }
}

/** The index this page can read. Any other is for a newer page. */
export const FORMAT = 'ali.maps.houses/1';

/**
 * Get ready to draw the houses that `index` knows of.
 *
 * Null when there is no WebGL2, and then the map simply has no houses. `changed`
 * is called when the pictures on screen are out of date for a reason only this
 * side knows: a file has come, or the graphics card was taken away and is back.
 */
export function openBuildings(base, index, { changed = () => {} } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  // Asking for a stencil is also what gets a depth buffer of 24 bits everywhere,
  // and with 16 a wall a street away flickers.
  // And it is copied from again in later pictures: see `kept`.
  const gl = canvas.getContext('webgl2', {
    alpha: true, antialias: true, depth: true, stencil: true,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;

  /** A program and the places of its uniforms, or null. */
  const compiled = (vertex, fragment) => {
    const program = gl.createProgram(), uniform = {};
    for (const [type, text] of [[gl.VERTEX_SHADER, vertex],
                                [gl.FRAGMENT_SHADER, fragment]]) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, text);
      gl.compileShader(sh);
      gl.attachShader(program, sh);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      if (!gl.isContextLost()) {
        console.warn('buildings:', gl.getProgramInfoLog(program),
          ...gl.getAttachedShaders(program).map((s) => gl.getShaderInfoLog(s)));
      }
      return null;
    }
    const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const { name } = gl.getActiveUniform(program, i);
      uniform[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniform };
  };

  let ready = false, many = null;
  let body = null, uniform = null;           // the houses
  let line = null, laid = null, pieces = 0;  // the route
  const setUp = () => {
    body = compiled(VERTEX, FRAGMENT);
    line = compiled(PIECE, KEEP);
    if (!body || !line) return;
    uniform = body.uniform;
    line.array = gl.createVertexArray();
    line.buffer = gl.createBuffer();
    laid = null;
    gl.bindVertexArray(line.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, line.buffer);
    for (const i of [0, 1]) {
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 32, 16 * i);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.enable(gl.SCISSOR_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.clearColor(0, 0, 0, 0);
    // For the route: take away a share, and at one spot only once.
    gl.blendFunc(gl.ZERO, gl.SRC_ALPHA);
    gl.stencilFunc(gl.EQUAL, 0, 255);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);
    many = gl.getExtension('WEBGL_multi_draw');
    ready = true;
  };
  setUp();
  if (!ready) return null;

  // ---- the files

  const fetched = loader();
  /** '20628/14043/full' -> what is known of it: under way, there, or missing. */
  const files = new Map();
  let wanted = [], busy = 0, clock = 0, bytes = 0, pictures = 0;

  /** Put a file on the graphics card. */
  const upload = (f, mesh) => {
    f.array = gl.createVertexArray();
    f.buffers = [gl.createBuffer(), gl.createBuffer()];
    gl.bindVertexArray(f.array);
    gl.bindBuffer(gl.ARRAY_BUFFER, f.buffers[0]);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, f.buffers[1]);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.index, gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, STRIDE, 0);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_SHORT, false, STRIDE, 12);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, STRIDE, 20);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_SHORT, STRIDE, 24);
    for (let i = 0; i < 4; i++) gl.enableVertexAttribArray(i);
    gl.bindVertexArray(null);
    Object.assign(f, {
      lon: mesh.lon, lat: mesh.lat, tall: mesh.tall, cells: mesh.cells,
      solids: mesh.solids, triangles: mesh.index.length / 3,
      bytes: mesh.vertices.length + mesh.index.length * 4,
      starts: new Int32Array(mesh.cells.length),
      counts: new Int32Array(mesh.cells.length),
    });
    f.ready = true;
    bytes += f.bytes;
  };

  const letGo = (key, f) => {
    gl.deleteVertexArray(f.array);
    for (const b of f.buffers) gl.deleteBuffer(b);
    bytes -= f.bytes;
    files.delete(key);
  };

  /** Fetch what the last picture wanted, the middle of it first. */
  const pump = () => {
    while (busy < AT_ONCE && wanted.length && ready) {
      const { key, name } = wanted.shift();
      if (files.has(key)) continue;
      const f = { ready: false, used: clock };
      files.set(key, f);
      busy++;
      fetched(base + name).then((mesh) => {
        // The card may have been taken away meanwhile, and `files` emptied.
        if (!mesh || !mesh.index.length || files.get(key) !== f) return;
        upload(f, mesh);
        // What the last pictures have shown stays: each asks up to twice.
        for (const [k, o] of [...files].sort((a, b) => a[1].used - b[1].used)) {
          if (bytes <= MOST_BYTES) break;
          if (o.ready && o.used < clock - 8) letGo(k, o);
        }
        changed();
      }).catch((e) => {
        console.warn('buildings:', e);
        // Asked for again by a later picture, but not at once.
        setTimeout(() => { if (files.get(key) === f) files.delete(key); }, 15000);
      }).finally(() => { busy--; pump(); });
    }
  };

  /**
   * The files that show what lies between these degrees. Where the wanted kind
   * is still on its way, the other one stands in for it if it is here.
   */
  const pick = (w, s, e, n, kind) => {
    const flat = kind === 'feet', from = flat ? index.feet : index;
    const all = 2 ** from.zoom, rad = Math.PI / 180;
    const X = (lon) => (lon + 180) / 360 * all;
    const Y = (lat) => (1 - Math.log(Math.tan(lat * rad)
      + 1 / Math.cos(lat * rad)) / Math.PI) / 2 * all;
    const up = REACH_M / 111132, side = up / Math.cos((s + n) / 2 * rad);
    const x0 = X(w - side), x1 = X(e + side), y0 = Y(n + up), y1 = Y(s - up);
    const out = [], ask = [];
    let bare = false;
    clock++;
    for (let x = Math.floor(x0); x <= x1; x++) {
      for (let y = Math.floor(y0); y <= y1; y++) {
        const tile = flat ? from.tiles[`${x}/${y}`] && { feet: from.tiles[`${x}/${y}`] }
          : from.tiles[`${x}/${y}`];
        if (!tile) continue;
        const [first, other] = [kind, kind === 'full' ? 'boxes' : 'full']
          .map((k) => files.get(`${x}/${y}/${k}`));
        const f = first && first.ready ? first : other && other.ready && other;
        if (f) { f.used = clock; out.push(f); } else bare = true;
        if (!first && tile[kind]) {
          ask.push({ key: `${x}/${y}/${kind}`, name: tile[kind],
            far: Math.hypot(x + 0.5 - (x0 + x1) / 2, y + 0.5 - (y0 + y1) / 2) });
        }
      }
    }
    wanted = ask.sort((a, b) => a.far - b.far);
    pump();
    // Coming closer one sees the ground plans until the houses are here.
    if (bare && !flat) {
      for (const [k, f] of files) {
        if (k.endsWith('/feet') && f.ready) { f.used = clock; out.push(f); }
      }
    }
    return out;
  };

  // A phone takes the graphics card back whenever it likes. Without this the
  // houses would be gone until a reload. The files are still in the browser.
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    ready = false;
    kept = null;
    files.clear();
    bytes = 0;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    setUp();
    changed();
  });

  // ---- a picture

  /**
   * Which squares of a file the matrix shows, as stretches of its index buffer.
   * `box` grows to the part of the picture they cover.
   */
  const inView = (f, see, from, box) => {
    let n = 0, end = -1;
    for (const c of f.cells) {
      const b = c.box;
      let out = 63, x0 = 1, y0 = 1, x1 = -1, y1 = -1;
      for (let i = 0; i < 8; i++) {
        const x = b[i & 1 ? 2 : 0] - from[0], y = b[i & 2 ? 3 : 1] - from[1];
        const z = i & 4 ? b[4] : 0;
        const q = (r) => see[r] * x + see[4 + r] * y + see[8 + r] * z + see[12 + r];
        const W = q(3), X = q(0) / W, Y = q(1) / W, Z = q(2) / W;
        out &= (X < -1) | (X > 1) << 1 | (Y < -1) << 2 | (Y > 1) << 3
          | (Z < -1) << 4 | (Z > 1) << 5;
        x0 = Math.min(x0, X); x1 = Math.max(x1, X);
        y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
      }
      if (out) continue;
      box[0] = Math.min(box[0], x0); box[1] = Math.min(box[1], y0);
      box[2] = Math.max(box[2], x1); box[3] = Math.max(box[3], y1);
      if (end === c.first) f.counts[n - 1] += c.count;
      else { f.starts[n] = c.first * 4; f.counts[n++] = c.count; }
      end = c.first + c.count;
    }
    return n;
  };

  /** Hand over the pieces of a route, in metres from its first point. */
  const lay = (route) => {
    laid = route;
    const [lon0, lat0] = route[0];
    const kx0 = 111320 * Math.cos(lat0 * Math.PI / 180), nowhere = [1e9, 1e9];
    const pts = route
      .map(([lon, lat]) => [(lon - lon0) * kx0, (lat - lat0) * 111132])
      .filter((p, i, all) => !i || Math.hypot(...sub(p, all[i - 1])) > 0.01);
    const out = new Float32Array(8 * Math.max(0, pts.length - 1));
    // With the points before and after each piece: whether it goes on there.
    for (let i = 1; i < pts.length; i++) {
      out.set([...pts[i - 1], ...pts[i], ...(pts[i - 2] || nowhere),
               ...(pts[i + 1] || nowhere)], 8 * (i - 1));
    }
    pieces = out.length / 8;
    gl.bindBuffer(gl.ARRAY_BUFFER, line.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, out, gl.STATIC_DRAW);
  };

  /** Make the houses just drawn see-through along the route. */
  const seeThrough = (lens, o) => {
    if (o.route !== laid) lay(o.route);
    if (!pieces) return;
    const { see, from } = lens(...o.route[0]);
    gl.useProgram(line.program);
    gl.bindVertexArray(line.array);
    gl.uniformMatrix4fv(line.uniform.uSee, false, see);
    gl.uniform2f(line.uniform.uFrom, from[0], from[1]);
    gl.uniform1f(line.uniform.uHalf, o.wide / 2);
    gl.uniform1f(line.uniform.uKeep, 1 - o.through);
    gl.uniform1f(line.uniform.uPixel, o.dpr);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.enable(gl.STENCIL_TEST);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, pieces);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
  };

  /**
   * One picture of some files, copied to the canvas behind ctx.
   *
   * `lens(lon, lat)` is the camera for metres counted from that place: where it
   * stands, `from`, and its matrix, `see`. Each file counts from its own middle,
   * because the numbers of a graphics card are exact only near nought.
   *
   * It is `o.size` pixels big and its corner lies on pixel `o.at` of ctx.
   *
   * -> what copies the same picture again, some pixels further along, or false
   * when there was none.
   */
  const picture = (ctx, list, lens, o) => {
    kept = null;
    const box = [1, 1, -1, -1], seen = [];
    for (const f of list) {
      const { see, from } = lens(f.lon, f.lat);
      const n = inView(f, see, from, box);
      if (n) seen.push({ f, n, from, see });
    }
    if (!seen.length) return false;
    const [W, H] = o.size;
    const k = Math.min(1, Math.sqrt(MOST_PX / (W * H)));
    const w = Math.ceil(W * k), h = Math.ceil(H * k);
    // Only ever bigger: a canvas that changes its size is built anew.
    if (canvas.width < w) canvas.width = w;
    if (canvas.height < h) canvas.height = h;
    const L = Math.max(0, Math.floor((box[0] + 1) / 2 * w) - 2);
    const R = Math.min(w, Math.ceil((box[2] + 1) / 2 * w) + 2);
    const T = Math.max(0, Math.floor((1 - box[3]) / 2 * h) - 2);
    const B = Math.min(h, Math.ceil((1 - box[1]) / 2 * h) + 2);
    if (R <= L || B <= T) return false;
    // The picture sits in the canvas's top left corner, where 2D counts from.
    gl.viewport(0, canvas.height - h, w, h);
    gl.scissor(L, canvas.height - B, R - L, B - T);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.useProgram(body.program);
    const look = LOOK[o.theme] || LOOK.dark;
    gl.uniform2f(uniform.uCast, CAST[0], CAST[1]);
    gl.uniform1f(uniform.uOver, o.over);
    gl.uniform1f(uniform.uMul, look.mul);
    gl.uniform3fv(uniform.uAdd, look.add);
    gl.uniform3fv(uniform.uDim, look.dim);
    gl.uniform3fv(uniform.uSunny, look.sunny);
    gl.uniform1f(uniform.uFoot, look.foot);
    gl.uniform1f(uniform.uLine, look.line * o.line);
    gl.uniform4fv(uniform.uShade, look.shade);
    gl.uniform1f(uniform.uPixel, o.dpr * k);
    const all = () => {
      for (const { f, n, from, see } of seen) {
        gl.bindVertexArray(f.array);
        gl.uniformMatrix4fv(uniform.uSee, false, see);
        gl.uniform2f(uniform.uFrom, from[0], from[1]);
        if (many && n > 1) {
          many.multiDrawElementsWEBGL(gl.TRIANGLES, f.counts, 0,
            gl.UNSIGNED_INT, f.starts, 0, n);
          continue;
        }
        for (let i = 0; i < n; i++) {
          gl.drawElements(gl.TRIANGLES, f.counts[i], gl.UNSIGNED_INT,
            f.starts[i]);
        }
      }
    };
    // The shadows: every face laid flat on the ground along the sun. They are
    // written and not blended, so a spot under three walls is as dark as one
    // under a single wall, and the houses then simply cover them.
    if (o.part !== 'houses' && o.part !== 'feet') {
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.CULL_FACE);
      gl.uniform1i(uniform.uShadow, 1);
      all();
    }
    if (o.part !== 'shade') {
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      gl.uniform1i(uniform.uShadow, 0);
      all();
      if (o.route && o.route.length > 1 && o.part !== 'feet') seeThrough(lens, o);
    }
    gl.bindVertexArray(null);
    pictures++;
    const copy = (to, x = 0, y = 0) => {
      to.save();
      // On whole pixels, or every line in it would be smeared over two.
      to.setTransform(W / w, 0, 0, H / h,
        Math.round(o.at[0] + x), Math.round(o.at[1] + y));
      to.globalAlpha = o.alpha;
      to.drawImage(canvas, L, T, R - L, B - T, L, T, R - L, B - T);
      to.restore();
    };
    copy(ctx);
    return copy;
  };

  const pace = new Pace();
  let later = 0, drew = 0;
  const keepsUp = (v, part, slides) => {
    if (part === 'houses') return pace.yes;        // the same picture goes on
    const view = [v.ox, v.oy, v.scale, v.heading].join();
    pace.due(view, performance.now(), (then) => requestAnimationFrame(
      () => then(performance.now())), slides);
    clearTimeout(later);
    if (!pace.yes) later = setTimeout(changed, 260);
    return pace.yes;
  };

  /**
   * The last picture of the flat map, for as long as it lies on the canvas.
   *
   * The page paints again for much that is no business of the houses: a tile
   * fades in, a label goes. In a dense quarter they are most of the work of a
   * picture, so on a map that lies still they are drawn once and then copied.
   *
   * And a map that only slides takes them along as they are: seen from so far
   * above, a house looks nearly the same wherever on the screen it stands, and
   * how far a slide may go is reckoned from the tallest (`lean`). For that the
   * picture is drawn bigger than the window on the side the map comes from, by
   * what about twelve more pictures will need.
   */
  let kept = null, was = null;
  /** How far a roof of the last picture leans out, as a part of its way from the middle. */
  let drawn = 0;
  const same = (a, b) => a.length === b.length && a.every((f, i) => f === b[i]);

  /** How many pixels more to draw on a side where `d` a picture come in. */
  const ahead = (d, most) => Math.min(most, 16 + 12 * Math.max(0, d));

  return {
    /**
     * On the flat map: `{ dpr, scale, kx, ox, oy, heading, theme, route, wide }`,
     * the page's own numbers, the route as [lon, lat] pairs and its width in
     * pixels. The streets stay where they are; a point z metres up moves LIFT
     * times that far across the SCREEN, whichever way the map is turned, and
     * away from the middle of the window as FIELD has it.
     *
     * With 'feet' it lays down the ground plans, which belong under the streets:
     * from so far away the streets are wider than they are. Either these are to
     * be seen or the houses, never both.
     */
    flat(ctx, v, part) {
      const mpp = 111132 / v.scale;
      const plans = part === 'feet';
      const alpha = plans
        ? Math.min(1, (FEET_GONE_MPP - mpp) / (FEET_GONE_MPP - FEET_SURE_MPP)) : 1;
      if (!(alpha > 0) || !ready || plans !== mpp >= GONE_MPP) return 0;
      if (plans && !index.feet) return 0;
      const { width, height } = ctx.canvas;
      const W = width / v.dpr, H = height / v.dpr;
      const c = Math.cos(v.heading), s = Math.sin(v.heading);
      const route = v.route || null;
      const key = [part, v.dpr, v.scale, v.kx, v.heading, v.theme, v.wide,
        width, height].join();
      const shown = (at) => pick(at.lon - at.e, at.lat - at.n,
        at.lon + at.e, at.lat + at.n, plans ? 'feet'
          : mpp < SHAPE_MPP ? 'full' : 'boxes');
      /** How far the map has slid on the screen since `then`. */
      const slid = (then) => {
        const x = v.ox - then.ox, y = v.oy - then.oy;
        return [c * x + s * y, c * y - s * x];
      };
      const now = performance.now();
      const goesOn = was && was.key === key;
      const step = goesOn ? slid(was) : [0, 0], still = !step[0] && !step[1];
      // Between two moves of a finger the map is often painted where it was.
      const last = !still ? { step, time: now } : goesOn && was.last;
      const [dx, dy] = last && now - last.time < 300 ? last.step : [0, 0];
      was = { key, ox: v.ox, oy: v.oy, last };
      if (kept && kept.key === key && kept.route === route) {
        const [x, y] = slid(kept), [left, top, right, bottom] = kept.room;
        const off = Math.hypot(x, y) * kept.lean, slides = dx || dy;
        if (x <= left && -x <= right && y <= top && -y <= bottom
          && off <= (slides ? OFF_SLIDING : OFF_RESTING)
          && (still || pace.state !== 'without')) {
          // Files come one by one while the map is dragged into a new quarter,
          // and each would be a picture. Four a second are enough for that.
          const wait = dx || dy ? kept.time + 250 - now : 0;
          const whole = same(shown(kept.at), kept.list);
          if (whole || wait > 0) {
            keepsUp(v, part, true);
            // Once it rests, the roofs lean as they should from there.
            if (!whole) later = setTimeout(changed, wait);
            else if (off > OFF_RESTING) later = setTimeout(changed, 320);
            kept.copy(ctx, x * v.dpr, y * v.dpr);
            return drew;
          }
        }
      }
      // Room on the sides, in pixels of the page. None while the map rests, and
      // none for a window that is drawn coarser already.
      const spare = part && !plans ? 0
        : Math.max(0, Math.min(1, (MOST_PX / (width * height) - 1) / 0.6));
      // A fine screen has four times the pixels to keep, so less of them.
      const most = width * height < 1.4e6 ? 1 / 2 : 1 / 4;
      // And no more than the houses of the last picture may slide.
      const far = drawn ? OFF_SLIDING / drawn : Infinity;
      const room = [[dx, W], [dy, H], [-dx, W], [-dy, H]].map(([d, side]) => (
        dx || dy ? Math.ceil(Math.min(far, ahead(d, side * most)) * spare
          * v.dpr) / v.dpr : 0));
      const [left, top, right, bottom] = room;
      const wide = W + left + right, tall = H + top + bottom;
      const x = (right - left) / 2, y = (bottom - top) / 2;
      const at = {
        lon: (W / 2 + c * x - s * y - v.ox) / (v.kx * v.scale),
        lat: (v.oy - H / 2 - s * x - c * y) / v.scale,
        e: (Math.abs(c) * wide + Math.abs(s) * tall) / 2 / (v.kx * v.scale),
        n: (Math.abs(s) * wide + Math.abs(c) * tall) / 2 / v.scale,
      };
      const list = shown(at);
      if (!list.length) return 0;
      if (!keepsUp(v, part)) return drew;
      const tallest = Math.max(...list.map((f) => f.tall));
      const eye = Math.max(EYE_OVER * tallest,
        Math.max(W, H) * mpp / 2 / Math.tan(FIELD * Math.PI / 360));
      // Along a line of sight every step nearer is a step higher, so height
      // itself is the depth, and it is exact. The field of view keeps that order
      // and stretches it: the tallest roof stays in it.
      const deep = (2 - tallest / eye) / (tallest + 2);
      const lean = drawn = tallest / (eye - tallest);
      // The middle of the window, in a picture that is bigger on some sides.
      const mid = [-2 * x / wide, 2 * y / tall];
      const lens = (lon0, lat0) => {
        const kx0 = 111320 * Math.cos(lat0 * Math.PI / 180);
        const east = v.kx * v.scale / kx0, north = v.scale / 111132;
        return {
          from: [(at.lon - lon0) * kx0, (at.lat - lat0) * 111132],
          see: [2 / wide * east * c, 2 / tall * east * s, 0, 0,
                -2 / wide * north * s, 2 / tall * north * c, 0, 0,
                2 / wide * LIFT[0] / mpp - mid[0] / eye,
                2 / tall * LIFT[1] / mpp - mid[1] / eye, -deep, -1 / eye,
                0, 0, 1 - deep, 1],
        };
      };
      const copy = picture(ctx, list, lens, { part, theme: v.theme,
        dpr: v.dpr, alpha,
        size: [Math.round(wide * v.dpr), Math.round(tall * v.dpr)],
        at: [-left * v.dpr, -top * v.dpr],
        line: 1 - 0.45 * Math.min(1, Math.max(0, (mpp - 0.3) / 0.7)),
        over: 0.15 * mpp * deep, route: v.route, wide: v.wide * mpp,
        through: THROUGH });
      kept = copy && { key, route, list, copy, at, room, lean, time: now,
        ox: v.ox, oy: v.oy };
      drew = copy ? alpha : 0;
      return drew;
    },

    /** Nothing under way: what is there to be seen is on the graphics card. */
    get idle() { return !busy && !wanted.length; },

    /** For the diagnostics and the tests: what there is to draw. */
    get size() {
      const there = [...files.values()].filter((f) => f.ready);
      const sum = (k) => there.reduce((n, f) => n + f[k], 0);
      return { files: there.length, kinds: [...files.keys()], bytes,
               solids: sum('solids'), triangles: sum('triangles'),
               pace: pace.state, pictures };
    },
    canvas,
  };
}
