/**
 * Driving and the camera: the car follows a route like a car, the camera
 * follows the car like a cameraman, a ribbon on the road shows the way, close by with
 * arrows and from there on to the end of it, and the car blinks before it turns.
 *
 *   const drive = createDrive(stage, { car, links });
 *   drive.setRoute([[lon, lat], ...]); drive.play();
 *   stage.onFrame((dt) => drive.update(dt));          // once a frame, before anything reads drive.state
 *   drive.gestures(canvas);
 *
 * Headings outside are degrees clockwise from north. Inside, `h` is in radians.
 */
import { buildPath, lanesOf, linkFinder, pathFrom } from './path.js';
import { onGround, standing } from './houses_build.js';
import { TUNNEL } from './decks.js';
import { high } from './land.js';

const RAD = Math.PI / 180;
const AXLE = 1.3;                                       // the rear axle runs on the path, the middle of the car is this far ahead
const BASE = 2.6;                                       // from axle to axle
const SECTION = 1600, BEHIND = 250, RENEW = 700;        // a long route is worked out in pieces of this many metres, with so much behind the car, and a new one when so little is left:
                                                        // a piece costs some 20 ms a kilometre, and every new stretch of ground asks for it again

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const mix = (a, b, t) => a + (b - a) * t;
const step = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/** Goes to its goal and stops there without swinging over. Right for any dt, so it stays calm when a phone stutters. */
class Follow {
  constructor(x = 0) { this.x = x; this.v = 0; }
  to(goal, w, dt) { const e = Math.exp(-w * dt), d = this.x - goal, t = (this.v + w * d) * dt; this.v = (this.v - w * t) * e; this.x = goal + (d + t) * e; return this.x; }
  set(x) { this.x = x; this.v = 0; return x; }
}

// ---------------------------------------------------------------------------- what the camera must not go through

/** polygons: [[x, z], ...] or {pts, bottom, top} for walls and houses, {x, z, r, top} for trees and posts. */
function obstacleField(list) {
  const CELL = 12, cells = new Map(), key = (i, j) => i * 73856093 + j, things = [];
  for (const o of list || []) {
    let pts = Array.isArray(o) ? o : o.pts;
    if (!pts && o.r) pts = Array.from({ length: 8 }, (_, k) => [o.x + o.r * Math.sin(k * Math.PI / 4), o.z + o.r * Math.cos(k * Math.PI / 4)]);
    if (!pts || pts.length < 3) continue;
    const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
    const t = { pts, bottom: o.bottom ?? 0, top: o.top ?? 1e3, seen: 0, box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)] };
    things.push(t);
    for (let i = Math.floor(t.box[0] / CELL); i <= Math.floor(t.box[2] / CELL); i++) for (let j = Math.floor(t.box[1] / CELL); j <= Math.floor(t.box[3] / CELL); j++) {
      const k = key(i, j); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(t);
    }
  }
  const inside = (t, x, z) => {
    let c = false;
    for (let i = 0, j = t.pts.length - 1; i < t.pts.length; j = i++) { const a = t.pts[i], b = t.pts[j]; if ((a[1] > z) !== (b[1] > z) && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) c = !c; }
    return c;
  };
  let stamp = 0;
  return {
    size: things.length,
    /** How far one can go from (x, z) at height y0 towards (dx, dz), rising by `rise` a metre, before something is in the way. */
    free(x, z, y0, dx, dz, rise, far) {
      let best = far; stamp++;
      for (let s = 0; s <= far + CELL / 3; s += CELL / 3) {
        for (const t of cells.get(key(Math.floor((x + dx * s) / CELL), Math.floor((z + dz * s) / CELL))) || []) {
          if (t.seen === stamp) continue;
          t.seen = stamp;
          if (x > t.box[0] && x < t.box[2] && z > t.box[1] && z < t.box[3] && inside(t, x, z)) continue;    // the car is under it, or the map is wrong
          for (let i = 0, j = t.pts.length - 1; i < t.pts.length; j = i++) {
            const a = t.pts[j], b = t.pts[i], ex = b[0] - a[0], ez = b[1] - a[1], c = dx * ez - dz * ex;
            if (Math.abs(c) < 1e-9) continue;
            const r = ((a[0] - x) * ez - (a[1] - z) * ex) / c, f = ((a[0] - x) * dz - (a[1] - z) * dx) / c;
            if (r < 0 || r >= best || f < 0 || f > 1) continue;
            const y = y0 + rise * r;
            if (y < t.top + 0.35 && y > t.bottom - 0.35) best = r;
          }
        }
      }
      return best;
    },
    inside(x, z, y) { return (cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) || []).some((t) => y < t.top && y > t.bottom && inside(t, x, z)); },
  };
}

/** Footprints for setObstacles() from a file of houses as the brief describes it. */
export function obstaclesFromHouses(stage, houses, land = null, calm = null) {
  const [ox, oz] = stage.local(...houses.origin), homes = new Map(), out = [];
  for (const s of houses.solids) {
    const id = String(s.id).split('-')[0], p = { k: s.k, z0: s.z[0], pts: s.r.map(([e, n]) => [ox + e, oz - n]), bottom: s.z[0], top: s.z[1] };
    if (!homes.has(id)) homes.set(id, []); homes.get(id).push(p);
    if (['house', 'annex', 'wall', 'canopy', 'track', 'station', 'vault'].includes(s.k)) out.push(p);
  }
  if (land) for (const parts of homes.values()) {
    const { floor, foot } = standing(onGround(parts).map((p) => p.pts), land);
    for (const p of parts) {
      const railway = p.k === 'track' || p.k === 'station', garden = p.k === 'wall' && p.z0 < 1 && p.top < 4.6, at = p.pts[0], up = railway ? high(calm || land, ...at) : garden ? high(land, ...at) : floor;
      p.top += up; p.bottom = p.z0 < 1 ? Math.min(foot, up) - 1 : p.bottom + up;
    }
  }
  return out;
}

/**
 * Where two roads of different height run into one, the ground has a step of some centimetres, now and then half a metre. A wheel goes over it as over a ramp some metres long.
 * -> fn(height of the ground, metres since the last time); without a number it forgets where it was.
 */
export function softly() {
  let last = null, off = 0;
  return (y, went = 0) => {
    if (y === undefined) { last = null; off = 0; return 0; }
    if (last !== null) { const step = y - last; off *= Math.exp(-went / 4); if (Math.abs(step) > 0.03 + 0.3 * went && Math.abs(step) < 1.5) off -= step; }
    last = y; return y + off;
  };
}

/** How high a hump lifts what stands s metres along the path. The shape is that of the ground (8 cm, 3.5 m long). */
function lift(path, s) {
  let y = 0;
  for (const m of path.humps) { const d = Math.abs(s - m); if (d < 1.75) y = 0.083 * (1 - step(0.4, 1.75, d)); }
  return y;
}

// ---------------------------------------------------------------------------- the ribbon

const AHEAD = 185, PIECE = 0.6, HALF = 1.5;             // metres of road it covers, length of its pieces, half its width with the glow

function createRibbon(stage, colour, stand) {
  const { T, frame } = stage, n = Math.ceil((AHEAD + 45) / PIECE) + 1;
  const position = new Float32Array(n * 6), normal = new Float32Array(n * 6), way = new Float32Array(n * 4), index = [];
  for (let i = 0; i < n; i++) { normal[i * 6 + 1] = normal[i * 6 + 4] = 1; if (i) index.push(i * 2 - 2, i * 2, i * 2 - 1, i * 2 - 1, i * 2, i * 2 + 1); }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.BufferAttribute(position, 3).setUsage(T.DynamicDrawUsage));
  g.setAttribute('normal', new T.BufferAttribute(normal, 3));
  g.setAttribute('aWay', new T.BufferAttribute(way, 2).setUsage(T.DynamicDrawUsage));
  g.setIndex(index);
  const own = { uWay: { value: new T.Vector4() }, uInk: { value: new T.Vector3(...colour) }, uBright: { value: 1 } };
  const material = stage.material({
    name: 'route ribbon', blend: true, lift: 2, side: T.DoubleSide, attributes: ['vec2 aWay'], varyings: ['vec2 vWay'],
    uniforms: `uniform vec4 uWay;      // where the car is, where the route ends, how far the arrows have run, how much of it shows
uniform vec3 uInk; uniform float uBright;`,
    shape: 'void shape(inout vec3 p, inout vec3 n) { vWay = aWay; }',
    surface: `
void surface(inout Surface s) {
  float a = vWay.x - uWay.x, x = abs(vWay.y), left = uWay.y - vWay.x;
  float d = length(vec2(x, max(max(4.1 - a, .8 - left), 0.)));                     // round at both ends
  float f = max(fwidth(vWay.y), .004), body = 1. - smoothstep(.80 - f, .80 + f, d);
  float rim = smoothstep(.62 - f, .72 + f, d) * body, glow = exp(-max(d - .78, 0.) * 5.) * (1. - smoothstep(1.2, 1.48, d));
  // arrowheads that run ahead, thinned out where they would only flicker
  float k = 11., q = mod(vWay.x + x * 1.25 - uWay.z, k) - .5 * k, e = max(fwidth(vWay.x + x * 1.25), .01);
  float arrow = (1. - smoothstep(.62 - e, .62 + e, abs(q))) * (1. - smoothstep(.50 - f, .54 + f, x)) * (1. - smoothstep(45., 85., a)) * body;
  float tail = smoothstep(-.6 * k, 0., q) * (1. - step(0., q)) * .22 * body * (1. - smoothstep(45., 85., a));      // a soft pulse behind each
  float fade = (1. - smoothstep(70., 150., a)) * smoothstep(3.2, 5.5, a) * uWay.w;
  vec3 ink = mix(uInk * (1. + tail), vec3(1.), arrow * .92);
  ink = mix(ink, uInk * 1.35 + .05, rim * .7);
  s.color = ink * .35; s.rough = .55;
  s.glow = ink * uBright / uExposure;
  s.alpha = clamp(max(body * mix(.66, .86, max(rim, tail)), arrow * .95) + (1. - body) * glow * .34, 0., 1.) * fade;
}`,
  }, own);
  const mesh = new T.Mesh(g, material);
  mesh.name = 'route ribbon'; mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 5;
  stage.add(mesh, false);
  let from = 0, till = -1, path = null, off = 0, show = 0;
  const c = {};
  return {
    mesh, material, uniforms: own,
    forget(now) { till = -1; if (now) show = 1; },
    update(dt, p, s, on, y0 = 0) {
      show += clamp((on ? 1 : 0) - show, -dt * 2.5, dt * 1.5);
      mesh.visible = show > 0.01 && !!p;
      if (!mesh.visible) return;
      if (p !== path || till < 0 || s < from + 2 || s > from + 42) {
        path = p; from = Math.max(0, s - 4); till = from + (n - 1) * PIECE; off = Math.floor(from / 11) * 11;      // small numbers, or the arrows shake
        // up and down with the road: from the car on, one piece after the other, so that it stays on the bridge that the car is on, or below it
        const start = Math.min(n - 1, Math.round((s - from) / PIECE)), lay = (i, was) => {
          const l = Math.min(from + i * PIECE, p.length), a = p.at(l, c), rx = Math.cos(a.h) * HALF, rz = Math.sin(a.h) * HALF, up = 0.03 + lift(p, l), on = stand(a.x, a.z, was, a.h);
          position.set([a.x - rx, stand(a.x - rx, a.z - rz, on, a.h).y + up, a.z - rz, a.x + rx, stand(a.x + rx, a.z + rz, on, a.h).y + up, a.z + rz], i * 6);
          way.set([l - off, -HALF, l - off, HALF], i * 4);
          return on;
        };
        let y = y0; for (let i = start; i < n; i++) y = lay(i, y);
        y = y0; for (let i = start - 1; i >= 0; i--) y = lay(i, y);
        g.attributes.position.needsUpdate = g.attributes.aWay.needsUpdate = true;
      }
      own.uWay.value.set(s + AXLE - off, p.length - off, (frame.uTime.value * 3.2) % 11, show);
      own.uBright.value = mix(0.62, 0.36, frame.uNight.value);
    },
  };
}

/**
 * The rest of the way, as far as one can see: over the hills and to the horizon, and through the houses faintly, so that it is
 * clear where it goes from any height. Its width is one on the screen more than one on the road. At its end stands a pin.
 * It is laid some places a picture, beside the one that is shown, and shown when it is whole.
 */
const FARTHEST = 5000, LAID = 45, MOST = 900;           // metres; places a picture, and in all

function createFar(stage, colour, stand) {
  const { T, frame } = stage, index = [], normal = new Float32Array(MOST * 6).fill(1);
  for (let i = 1; i < MOST; i++) index.push(i * 2 - 2, i * 2, i * 2 - 1, i * 2 - 1, i * 2, i * 2 + 1);
  const g = new T.BufferGeometry(), made = () => ({ place: new Float32Array(MOST * 6), way: new Float32Array(MOST * 8) }); let back = made();
  g.setAttribute('position', new T.BufferAttribute(new Float32Array(MOST * 6), 3).setUsage(T.DynamicDrawUsage));
  g.setAttribute('normal', new T.BufferAttribute(normal, 3));
  g.setAttribute('aWay', new T.BufferAttribute(new Float32Array(MOST * 8), 4).setUsage(T.DynamicDrawUsage));
  g.setIndex(index); g.setDrawRange(0, 0);
  const own = { uWay: { value: new T.Vector4() }, uInk: { value: new T.Vector3(...colour) }, uBright: { value: 1 }, uWide: { value: 0.003 }, uSeen: { value: 1 } }, through = { ...own, uSeen: { value: 0.34 } };
  const def = {
    name: 'route ahead', blend: true, haze: false, lift: 4, side: T.DoubleSide, attributes: ['vec4 aWay'], varyings: ['vec2 vWay'],
    uniforms: `uniform vec4 uWay;      // where the car is, where the route ends, from how far ahead it shows, how much of it shows
uniform vec3 uInk; uniform float uBright, uWide, uSeen;`,
    shape: `void shape(inout vec3 p, inout vec3 n) {
  float d = distance(p, cameraPosition), w = max(.8, d * uWide) * 1.2;             // the ground far off is drawn coarsely: the way lies the higher over it the further off
  vWay = vec2(aWay.x, aWay.y * 1.2); p += vec3(aWay.z * w, .05 + d * .004, aWay.w * w); n = vec3(0., 1., 0.);
}`,
    surface: `
void surface(inout Surface s) {
  float a = vWay.x - uWay.x, x = abs(vWay.y), f = max(fwidth(vWay.y), .02), body = 1. - smoothstep(1. - f, 1. + f, x), rim = smoothstep(.62 - f, .70 + f, x);
  vec3 ink = mix(uInk, uInk * .55 + vec3(.42), rim);
  s.color = ink * .35; s.rough = .6; s.glow = ink * uBright / uExposure;
  s.alpha = body * .88 * uSeen * uWay.w * smoothstep(uWay.z, uWay.z * 1.7 + 2., a) * step(vWay.x, uWay.y) * (1. - smoothstep(${(FARTHEST * 0.9).toFixed(1)}, ${FARTHEST.toFixed(1)}, a));
}`,
  };
  const pin = new T.Mesh(new T.PlaneGeometry(2, 2), stage.material({
    name: 'where the way ends', blend: true, haze: false, depthTest: false, side: T.DoubleSide, varyings: ['vec2 vAt'], uniforms: 'uniform float uSeen;',
    // stands on its point and always as large on the screen, but close by no larger than a house
    shape: `void shape(inout vec3 p, inout vec3 n) {
  vec3 foot = modelMatrix[3].xyz, eye = cameraPosition - foot, w = normalize(eye), r = normalize(cross(vec3(0., 1., 0.), w)), u = cross(w, r); float high = clamp(length(eye) * .055, 2.6, 260.);
  vAt = vec2(p.x, p.y * .5 + .5); p = (r * p.x * .5 + u * (p.y * .5 + .5)) * high;
}`,
    surface: `void surface(inout Surface s) {
  vec2 q = vec2(vAt.x * .5, vAt.y - .66); float f = max(fwidth(vAt.y), .003), head = length(q) - .30;
  float cone = max(abs(q.x) * .905 - (vAt.y - .02) * .425, vAt.y - .54), d = min(head, cone), dot_ = length(q) - .115;
  vec3 ink = mix(vec3(.80, .035, .03), vec3(1.), max(smoothstep(-.035 - f, -.035 + f, d), 1. - smoothstep(-f, f, dot_)));
  s.color = ink * .3; s.rough = .6; s.glow = ink * mix(.75, .55, uNight) / uExposure; s.alpha = (1. - smoothstep(-f, f, d)) * uSeen;
}`,
  }, { uSeen: { value: 1 } }));
  const mesh = new T.Mesh(g, stage.material(def, own)), ghost = new T.Mesh(g, stage.material({ ...def, name: 'route behind houses', depthTest: false }, through));
  mesh.name = 'route ahead'; ghost.name = 'route behind houses'; pin.name = 'where the way ends';
  [ghost, mesh, pin].forEach((m, i) => { m.frustumCulled = false; m.visible = false; m.renderOrder = [3, 4, 6][i]; stage.add(m, false); });

  let from = 0, off = 0, show = 0, job = null, there = false, stale = true, goal = false;
  /** Goes along places() -> [x, z, metres, heading, how much wider here], some a picture, and shows them when all are there. */
  function* lay(places, y0, begin, whole) {
    let y = y0, n = 0, last = null; const o = Math.floor(begin / 100) * 100;                            // small numbers, or the edges shake
    for (const q of places) {
      if (n >= MOST) break;
      const [x, z, m, h, k = 1] = q; y = stand(x, z, y, h); const rx = Math.cos(h) * k, rz = Math.sin(h) * k;
      back.place.set([x, y.y, z, x, y.y, z], n * 6); back.way.set([m - o, -1, -rx, -rz, m - o, 1, rx, rz], n * 8); n++; last = [x, y.y, z, m];
      if (n % LAID === 0) yield;
    }
    const p = g.attributes.position, w = g.attributes.aWay, old = { place: p.array, way: w.array };
    p.array = back.place; w.array = back.way; back = old; p.needsUpdate = w.needsUpdate = true; g.setDrawRange(0, Math.max(0, n - 1) * 6);
    from = begin; off = o; there = n > 1; goal = whole && !!last; if (goal) pin.position.set(last[0], last[1], last[2]);
  }
  return {
    mesh, pin, get from() { return from; },
    /** gone: what is there lies in the wrong place now. Else it stays until the new one is laid. */
    forget(gone = false) { stale = true; if (gone) { there = false; job = null; g.setDrawRange(0, 0); } },
    /** m: metres of the route the car has behind it, total: all of them. high: metres from the camera to the car. places(from): see lay(). */
    update(dt, { m, total, on, high, places, y0, aim }) {
      show += clamp((on ? 1 : 0) - show, -dt * 2.5, dt * 1.5);
      if (on && !job && (stale || m > from + 140 || m < from)) { const begin = Math.max(0, m - 25); stale = false; job = lay(places(begin), y0, begin, aim); }
      if (job?.next().done) job = null;
      mesh.visible = ghost.visible = there && show > 0.01; pin.visible = mesh.visible && goal && total - m < FARTHEST;
      if (!mesh.visible) return;
      const k = step(25, 90, high);
      own.uWay.value.set(m - off, total - off, mix(62, 2.4, k), show); own.uWide.value = mix(0.003, 0.0085, k); own.uBright.value = mix(0.66, 0.42, frame.uNight.value);
      through.uSeen.value = mix(0.26, 0.5, k); pin.material.uniforms.uSeen.value = show;
    },
  };
}

// ---------------------------------------------------------------------------- the drive

/**
 * car: what car.js made, {object, set({x, z, heading, speed, steer, brake, roll, pitch}), body}, or any object of three.js.
 * links: streets with their widths, as plan().links or the lines of roads.json: {pts: [[x, z], ...], width, oneway, lanes, cls, speed}.
 * parked: [[x, z], ...] cars that stand at the kerb; the path keeps away from them.
 * humps: [[x, z], ...] speed humps: slower there, and up and down.
 * colour: the ribbon's, linear.
 * lanes: a car that is followed without a journey is drawn in a lane, and not where the phone says.
 * stand: what the ground does at a place, (x, z, height a moment ago or null, heading) -> {y, kind}; square: how much higher a pavement there is to drive on.
 * planner: somebody who works out paths beside the picture, {street(links), cut(pts, options) -> Promise of pathData()}; without one it is done here.
 */
export function createDrive(stage, { car = null, links = null, parked = null, humps = null, planner = null, lanes = true, clock = null, stand = LEVEL, square = () => 0, colour = [0.02, 0.27, 0.95], ribbon = true, frame: framing = {} } = {}) {
  let find = null, field = obstacleField([]);
  if (links) planner?.street(links);
  const camera = stage.camera, band = ribbon && stage.material ? createRibbon(stage, colour, stand) : null, far = ribbon && stage.material ? createFar(stage, colour, stand) : null;

  const state = {
    x: 0, z: 0, heading: 0,          // the middle of the car, degrees clockwise from north
    y: 0, slope: 0, bank: 0,         // what the road does under it: metres up, degrees nose up (hills, speed humps), degrees right side up
    kind: 0,                         // what it is on: a road, a bridge, a tunnel (decks.js)
    speed: 0, accel: 0,              // m/s, m/s2
    said: 0,                         // m/s of the real one: the one on the screen may be catching up with it
    steer: 0,                        // degrees of the front wheels, to the right positive
    brake: 0,                        // 0 to 1, for the brake lights
    blink: 0,                        // -1 left, 1 right: the lamps that say so before a turn
    roll: 0, pitch: 0,               // degrees the body leans: right side down positive, nose up positive
    metres: 0, total: 0,             // along the line given to setRoute()
    limit: 0, sure: false,           // km/h allowed here, and whether the map says so. Else it is what is usual on such a road
    next: null,                      // {metres, angle}: the next turn at a junction, angle in degrees, right positive
    mode: 'still',                   // still | play | gps
    playing: false, arrived: false, onRoute: false, lost: 0,      // lost: seconds since the last fix
    touched: false,                  // someone has turned the camera: show a button that calls recentre()
  };

  // --- the route, worked out in sections ---------------------------------------
  let line = null, sum = [0], section = null;          // section: {path, m0: metres before it, k: metres of the line for one of the tidied line}
  function piece(m) {                                   // which part of the line: the section around m metres
    const whole = sum[sum.length - 1], a = m < BEHIND * 2 ? 0 : m - BEHIND, b = whole - a < SECTION * 1.5 ? whole : a + SECTION, pts = [];
    const point = (s) => { let i = 0, j = sum.length - 1; while (j - i > 1) { const k = (i + j) >> 1; if (sum[k] <= s) i = k; else j = k; } const f = clamp((s - sum[i]) / Math.max(sum[j] - sum[i], 1e-9), 0, 1); return [mix(line[i][0], line[j][0], f), mix(line[i][1], line[j][1], f)]; };
    pts.push(point(a));
    for (let i = 0; i < line.length; i++) if (sum[i] > a && sum[i] < b) pts.push(line[i]);
    pts.push(point(b));
    return { pts, m0: a, m1: b, last: b === whole };
  }
  const made = (q, path) => ({ path, m0: q.m0, m1: q.m1, last: q.last, k: (q.m1 - q.m0) / path.whole });
  const cut = (m) => { const q = piece(m); if (links) find ??= linkFinder(links); return made(q, buildPath(q.pts, { links, find, avoid: parked, humps, from: q.m0 === 0, to: q.last })); };
  /** Another section around the car, or the same one along streets that are known better now. With a planner the car drives on until it is there. */
  let asked = 0, waiting = false;
  function renew() {
    const here = () => { rebase(() => swap(cut(metresAt(s)))); band?.forget(); far?.forget(); };
    if (!planner) { here(); return; }
    const mine = ++asked, of = line, q = piece(metresAt(s)); waiting = true;
    planner.cut(q.pts, { avoid: parked, humps, from: q.m0 === 0, to: q.last }).then(
      (data) => { if (mine !== asked) return; waiting = false; if (section && of === line) { rebase(() => swap(made(q, pathFrom(data)))); band?.forget(); far?.forget(); } },
      () => { if (mine === asked) { waiting = false; planner = null; if (section && of === line) here(); } });
  }
  const metresAt = (s) => section.m0 + section.path.at(s, spot).mid * section.k;
  const inSection = (m) => section.path.from((m - section.m0) / section.k);
  /** The way from m metres on for the far ribbon: along the path as long as that is known, then along the line itself. */
  function* onward(m) {
    const { path, m0, m1, last, k } = section, end = Math.min(m + FARTHEST, sum[sum.length - 1]), q = {};
    for (let l = path.from((m - m0) / k), begin = l; l < path.length; l += l - begin < 250 ? 5 : 10) { path.at(l, q); yield [q.x, q.z, m0 + q.mid * k, q.h]; }
    if (last) { path.at(path.length, q); yield [q.x, q.z, m1, q.h]; return; }
    let i = 1; while (i < sum.length - 1 && sum[i] <= Math.max(m1, m)) i++;
    const way = (j) => Math.atan2(line[j][0] - line[j - 1][0], line[j - 1][1] - line[j][1]);
    for (let at = Math.max(m1, m); i < line.length && at < end; i++) {
      const long = sum[i] - sum[i - 1], n = Math.max(1, Math.ceil((sum[i] - at) / 25)), first = at; if (long < 0.01) continue;
      for (let j = 1; j <= n; j++) {
        const s = first + (sum[i] - first) * j / n, f = (s - sum[i - 1]) / long, h = way(i), to = j === n && i + 1 < line.length ? wrap(way(i + 1) - h) : 0;
        at = s; yield [mix(line[i - 1][0], line[i][0], f), mix(line[i - 1][1], line[i][1], f), s, h + to / 2, Math.min(1 / Math.max(Math.cos(to / 2), 0.1), 1.6)];
      }
    }
  }

  // --- where the car is ----------------------------------------------------------
  const spot = {}, further = {}, base = { x: 0, z: 0, h: 0, k: 0, v: 0 }, slip = { x: new Follow(), z: new Follow(), h: new Follow() };
  let s = 0, t = 0, rate = 0, placed = false, jumped = true, before = 0, soft = 0;
  const seen = { x: 0, z: 0, h: 0, vx: 0, vz: 0, vh: 0 };                                       // the car as shown, and how fast it moves there
  const roll = { x: 0, v: 0 }, pitch = { x: 0, v: 0 };

  /** The car goes on from where it is seen, and slides over to the new line within a second or two. */
  function rebase(change) {
    const was = { x: base.x + slip.x.x, z: base.z + slip.z.x, h: base.h + slip.h.x }, had = placed;
    change();
    place(); placed = true;
    if (!had) { slip.x.set(0); slip.z.set(0); slip.h.set(0); jumped = true; return; }
    const dx = was.x - base.x, dz = was.z - base.z;
    if (Math.hypot(dx, dz) > 80) { slip.x.set(0); slip.z.set(0); slip.h.set(0); jumped = true; return; }
    slip.x.x = dx; slip.z.x = dz; slip.h.x = wrap(was.h - base.h);
    // and with the speed it had, or it would jerk
    const onPath = section && (state.mode !== 'gps' || state.onRoute), v = state.mode === 'gps' ? shown.v : state.speed;
    const sn = Math.sin(base.h), cs = Math.cos(base.h), side = base.k * AXLE;                        // in a bend the middle of the car swings sideways as well
    slip.x.v = seen.vx - (onPath ? (sn + cs * side) * v : free.x.v); slip.z.v = seen.vz - (onPath ? (sn * side - cs) * v : free.z.v); slip.h.v = seen.vh - (onPath ? base.k * v : free.h.v);
  }
  /** The next place is taken at once, however near it is: nobody slides sideways into a street. */
  const jump = () => { placed = false; };
  /**
   * The driver has turned off, and the car learns of it a second later, some metres past the corner: it is steered over to
   * the other way like a car, only harder. {x, z, h, k, t}: the middle of its rear axle, how far the wheel is turned, for how long.
   */
  let over = null;
  function steer(dt) {
    const p = section.path, v = shown.v, q = p.nearest(over.x, over.z, shown.s - 15, shown.s + 25), want = p.at(Math.min(q.s + clamp(v * 0.6, 3, 16), p.length), further);
    const away = wrap(Math.atan2(want.x - over.x, over.z - want.z) - over.h), long = Math.max(Math.hypot(want.x - over.x, want.z - over.z), 1), most = Math.min(1 / 3, 18 / Math.max(v * v, 1));
    const k = clamp(Math.abs(away) > 1 ? Math.sign(away) : 2.2 * Math.sin(away) / Math.min(long, 3 + v), -most, most); over.k += clamp(k - over.k, -dt * 2.5, dt * 2.5);
    over.h += over.k * v * dt; over.x += Math.sin(over.h) * v * dt; over.z -= Math.cos(over.h) * v * dt; over.t += dt; s = shown.s = q.s;
    if ((q.d < 0.3 && Math.abs(wrap(over.h - p.at(q.s, further).h)) < 0.06) || over.t > 12 || q.d > 60) rebase(() => { over = null; });
  }
  function place() {
    if (section && (state.mode !== 'gps' || state.onRoute)) {
      const p = section.path.at(s, spot);
      const c = over || p; base.x = c.x + Math.sin(c.h) * AXLE; base.z = c.z - Math.cos(c.h) * AXLE; base.h = c.h; base.k = c.k;
    } else if (state.mode === 'gps') { base.x = free.x.x + Math.cos(free.h.x) * aside; base.z = free.z.x + Math.sin(free.h.x) * aside; base.h = free.h.x; base.k = 0; }
  }

  /** aim: somebody wants to get to the end of it, it is not just the way to go for now. keep: go on from where the car stands, if that is on the new way. from: metres along it to begin with, or near which the car stands. */
  function setRoute(points, { keep = true, from = 0, aim = true } = {}) {
    asked++; waiting = guessed = guessing = false; over = null; aimed = aim; blinks = null; told_ = null; far?.forget(true);
    const next = (points || []).map((p) => stage.local(p[0], p[1])).filter((p, i, a) => !i || Math.hypot(p[0] - a[i - 1][0], p[1] - a[i - 1][1]) > 0.01);
    if (next.length < 2) { line = null; section = null; band?.forget(); state.onRoute = state.playing = state.arrived = false; state.total = state.metres = 0; state.next = null; return drive; }
    rebase(() => {
      const here = placed ? { x: state.x, z: state.z } : null;
      line = next; sum = [0];
      for (let i = 1; i < line.length; i++) sum.push(sum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
      section = cut(from); s = from ? inSection(from) : 0;
      if (here && keep) {                                                                              // a new way from where we are
        const n = section.path.nearest(here.x, here.z, from ? s - 60 : 0, from ? s + 60 : 400); let q = n.d < 30 ? n : section.path.match(here.x, here.z, state.heading * RAD);
        if (!q) { const m = along(here.x, here.z); if (m.d < 30) { section = cut(m.m); q = { s: inSection(m.m) }; } }          // only the first part of a long way is worked out
        if (q) s = q.s;
      }
      state.onRoute = true; state.arrived = false; state.total = sum[sum.length - 1];
      est.s = s; est.v = state.mode === 'gps' ? est.v : 0; shown.s = s;
      if (state.mode === 'still') state.mode = 'play';
      t = section.path.after(s);
      band?.forget();
    });
    return drive;
  }
  // --- the lamps that say where it turns ---------------------------------------------
  let blinks = null, told_ = null, aimed = true;                    // blinks: the one that is on now; told_: what signal() was given
  /** Where the way turns: [{metres, side: -1 left | 1 right, after: metres it still blinks behind that place}], in order. Without it every sharp corner at a junction is one. */
  const signal = (list) => { told_ = list; blinks = null; return drive; };
  function blinker(v) {
    if (!section || !state.onRoute || state.arrived || (state.mode !== 'gps' && !state.playing)) { blinks = null; return 0; }
    const m = state.metres, lead = clamp(v * 4.5, 28, 150), list = told_ || section.path.turns.filter((c) => Math.abs(c.angle) > 0.6).map((c) => ({ metres: m + (c.s - s) * section.k, side: Math.sign(c.angle), after: 10 }));
    if (blinks && (m > blinks.metres + blinks.after || m < blinks.metres - 250)) blinks = null;                     // the car brakes before it turns: once on it stays on
    const next = list.find((c) => c.metres > m);
    if (next && next.metres - m < (blinks ? 28 : lead) && next !== blinks && (!blinks || m > blinks.metres)) blinks = next;
    if (blinks) return blinks.side;
    if (aimed && state.total - m < 45) return 1;                                                                    // to the kerb where the way ends
    return state.mode === 'play' && m < 10 && !(next && next.metres - m < 60) ? -1 : 0;                             // and away from it where it begins
  }

  const play = () => { if (section) { if (state.mode === 'gps') { t = section.path.after(s); rate = clamp(state.speed / Math.max(section.path.at(s, spot).v, 1), 0, 1); } state.mode = 'play'; state.playing = true; if (state.arrived) seek(0); } return drive; };
  const pause = () => { state.playing = false; return drive; };
  function seek(metres) {
    if (!section) return drive;
    const m = clamp(metres, 0, state.total); asked++; waiting = false;
    if (m < section.m0 || m > section.m1 || (section.m0 && m < section.m0 + 60)) section = cut(m);
    s = est.s = shown.s = inSection(m); t = section.path.after(s); state.arrived = false; if (state.playing) rate = 1;
    slip.x.set(0); slip.z.set(0); slip.h.set(0); jumped = placed = true; band?.forget(true);
    place(); before = state.playing ? section.path.at(s, spot).v : 0;
    return drive;
  }

  /**
   * The way that somebody drives along who has not said where to (follow.js): nothing shows it, and it is taken back when they turn off.
   * at: the place on it where the phone's last one belongs, age: how many seconds ago that was, or 0 when it is there now. It is worked out beside the picture, unless it has to be there at once. null: there is none, and the car is where the phone says.
   */
  let guessed = false, guessing = false;                                 // guessing: another one is being worked out
  function guess(points, { at = null, age = 0, atOnce = false } = {}) {
    const mine = ++asked; waiting = guessing = false;
    if (!points) {
      if (!section) return drive;
      rebase(() => {
        const h = state.heading * RAD, v = state.speed; line = null; section = null; guessed = false; over = null; state.onRoute = false; state.total = state.metres = 0; state.next = null; est.n = 0; est.off = est.wrong = est.on = 0;
        lane.set(0); aside = 0; street = -1; est.x = state.x; est.z = state.z; est.px = est.pz = 0; est.h = h; est.v = v; free.x.set(state.x); free.z.set(state.z); free.h.set(h); free.to.set(h); free.v.set(v); free.x.v = Math.sin(h) * v; free.z.v = -Math.cos(h) * v;
      });
      return drive;
    }
    const next = points.map((p) => stage.local(p[0], p[1])), whole = [0], begun = est.clock, how = { avoid: parked, humps, from: false, to: false };
    for (let i = 1; i < next.length; i++) whole.push(whole[i - 1] + Math.hypot(next[i][0] - next[i - 1][0], next[i][1] - next[i - 1][1]));
    const put = (path) => rebase(() => {
      const was = guessed && section && state.onRoute ? section.path.at(est.s, {}) : null;
      line = next; sum = whole; section = made({ m0: 0, m1: whole[whole.length - 1], last: true }, path); aimed = false; told_ = []; blinks = null; far?.forget(true); band?.forget();
      const come = (age ? est.been : 0) + est.v * (est.clock - begun), q = was && path.nearest(was.x, was.z), p = at && path.nearest(...stage.local(...at));
      // the same street, only more of it: nothing changes. Another one: where the phone says, and what was driven since
      const g = q && q.d < 2 && (!p || Math.abs(p.s + come - q.s) < 60) ? q.s : p ? Math.min(p.s + come, path.length) : path.nearest(state.x, state.z).s;
      const lead = was && q.d < 2 && g === q.s ? est.s - shown.s : 0;
      const h = seen.h, x = seen.x - Math.sin(h) * AXLE, z = seen.z + Math.cos(h) * AXLE, on = path.nearest(x, z, g - 60, g + 40), same = placed && on.d < 1.5 && Math.cos(path.at(on.s, {}).h - h) > 0.95;      // seen where the new way runs as well: it has only to drive on
      est.s = g; s = shown.s = same ? on.s : clamp(g - lead, 0, path.length); shown.v = est.n ? state.speed : est.v; est.n = Math.max(est.n, 3); est.off = est.wrong = est.on = 0; t = path.after(s);
      state.onRoute = guessed = true; state.arrived = false; state.total = whole[whole.length - 1];
      const c = path.at(s, {}), d = Math.hypot(c.x - x, c.z - z);
      over = placed && !jumped && shown.v > 1.5 && d < 45 && (d > 1 || Math.abs(wrap(c.h - h)) > 0.1) ? { x, z, h, k: over?.k || 0, t: 0 } : null;
    });
    if (!planner || atOnce) { if (links) find ??= linkFinder(links); put(buildPath(next, { links, find, ...how })); return drive; }
    guessing = true;
    planner.cut(next, how).then((data) => { if (mine === asked && state.mode === 'gps') { guessing = false; put(pathFrom(data)); } }, () => { if (mine === asked && state.mode === 'gps') guess(points, { at, age: age + est.clock - begun, atOnce: true }); });
    return drive;
  }

  /** The car stays where it is: its place counts, not its metres. */
  function swap(next) {
    const m = metresAt(s), lead = est.s - s, here = section.path.at(s, {});
    section = next;
    const g = inSection(m), n = section.path.nearest(here.x, here.z, g - 30, g + 30);
    s = shown.s = n.d < 4 ? n.s : g; est.s = s + lead; t = section.path.after(s);
    if (state.playing) rate = clamp(state.speed / Math.max(section.path.at(s, spot).v, 1), 0, 1);
  }

  // --- a real phone on the road: one fix a second ----------------------------------
  const est = { s: 0, v: 0, go: 0, x: 0, z: 0, h: 0, n: 0, wrong: 0, off: 0, on: 0, a: 0, said: 0, been: 0, clock: 0, at: -1e9, lx: 0, lz: 0, way: null, px: 0, pz: 0 };       // what we believe
  const shown = { s: 0, v: 0, a: 0 }, free = { x: new Follow(), z: new Follow(), h: new Follow(), to: new Follow(), v: new Follow() };          // what is seen
  /**
   * Where a car is `age` seconds after it drove v and changed that by a: it brakes until it stands, and speeds up to what
   * one drives there. On the way the bends ahead count as well. -> {m: metres, v}
   */
  function since(v, a, age, from = null) {
    const n = Math.ceil(age / 0.25), d = age / Math.max(n, 1), p = from === null ? null : section.path, q = {}; let m = 0;
    a = Math.abs(a) < 0.4 ? 0 : clamp(a, -4, 2);
    for (let i = 0; i < n; i++) {
      let top = Math.max(v, 14); if (p) { p.at(Math.min(from + m, p.length), q); top = guessed ? Math.max(v, q.limit || 14) : Math.max(q.v * 1.1, 3); if (!guessed && v > top) v = Math.max(top, v - 2.5 * d); }
      v = clamp(v + a * (i * d < 3 || a < 0 ? 1 : 0.4) * d, 0, Math.max(top, 0)); m += v * d;
    }
    return { m, v };
  }
  /**
   * age: seconds since the car was there. gone: {m, v}, how far it has come since then and how fast it is now, for whoever has felt that
   * (sense.js); else the road has to tell. guessed(): somebody has said that it is on the way of guess(), so this is not asked here.
   */
  function setPosition(lon, lat, heading = null, speed = null, age = 0, gone = null) {
    catchUp();
    let [x, z] = stage.local(lon, lat); const first = state.mode !== 'gps', gap = clamp(est.clock - est.at, 0.2, 10);
    const known = Number.isFinite(speed) && speed >= 0, v = known ? speed : null;
    let h = Number.isFinite(heading) && (!known || speed > 1) ? heading * RAD : null;
    // no compass: the way from where we were some 20 m ago, less is only noise
    if (first || Math.hypot(x - est.lx, z - est.lz) > (est.way === null ? 12 : 20)) { if (!first) est.way = Math.atan2(x - est.lx, est.lz - z); est.lx = x; est.lz = z; }
    if (first) est.way = null;
    const compass = h !== null;
    if (!compass && !(known && speed <= 1)) h = est.way;
    // meanwhile it has driven on, and perhaps it was braking or setting off
    const faster = first || !known ? 0 : (v - est.said) / gap; est.a = mix(est.a, faster, faster < -1.2 || !faster ? 1 : 0.7); est.said = v ?? est.v;
    est.at = est.clock; state.lost = 0; const pace = v ?? est.v, been = pace * age;
    // on the route? Look close to where we are first, then all along it
    let hit = null, moved = false;
    if (section) {
      const p = section.path, reach = 80 + est.v * gap * 2, back = est.s - been, right = (q) => h === null || (v ?? est.v) < 2 || Math.cos(h - section.path.at(q.s, spot).h) > 0;
      hit = first ? p.match(x, z, h) : p.nearest(x, z, back - reach, back + reach);
      if (!guessed && !first) { est.wrong = right(hit) ? 0 : est.wrong + 1; est.off = hit.d > (state.onRoute ? 25 : 18) ? est.off + 1 : 0; }
      if (!hit || est.off > 1 || est.wrong > (compass ? 2 : 9) || (!state.onRoute && (est.off || est.wrong))) {
        hit = p.match(x, z, h, state.onRoute || first ? 25 : 18); moved = !!hit;
        const m = hit ? null : along(x, z);
        if (m && m.d < 18 && (m.m < section.m0 || m.m > section.m1)) { section = cut(m.m); hit = section.path.match(x, z, h); moved = !!hit; }
        if (hit && !right(hit)) { hit = null; moved = false; }
        if (hit && !state.onRoute && !first && ++est.on < 2) { hit = null; moved = false; }               // passing near it once is not driving on it
        if (hit) est.off = est.wrong = 0;
      } else if (est.off || est.wrong) hit = { s: est.s, d: hit.d, unsure: true };
    }
    // from there on along the way, or straight on where there is none: not far, for nobody knows where it turns
    const then = gone || (age ? since(pace, est.a, hit ? age : Math.min(age, 3), hit ? hit.s : null) : { m: 0, v: pace });
    est.been = then.m;
    if (hit && !hit.unsure) hit.s = Math.min(hit.s + then.m, section.path.length); else if (!hit && h !== null) { x += Math.sin(h) * then.m; z -= Math.cos(h) * then.m; }
    if (known) est.a = then.v < 0.3 && v < 0.7 ? 0 : est.a;
    const was = state.onRoute;
    if (first || was !== !!hit || (moved && Math.abs(hit.s - est.s) > 40)) {
      const vNow = state.speed;
      rebase(() => {
        state.mode = 'gps'; state.playing = false; state.onRoute = !!hit; est.n = 0; est.v = v === null ? vNow : then.v; est.off = est.wrong = est.on = 0;
        if (hit) { s = est.s = shown.s = hit.s; shown.v = first && !vNow ? est.v : vNow; } else {
          const face = h ?? (placed ? state.heading * RAD : 0);
          est.x = x; est.z = z; est.px = est.pz = 0; est.h = free.h.x + wrap(face - free.h.x);
          lane.set(0); aside = 0; street = -1; free.x.set(x); free.z.set(z); free.h.set(est.h); free.to.set(est.h); free.v.set(est.v); free.x.v = Math.sin(est.h) * est.v; free.z.v = -Math.cos(est.h) * est.v;
        }
      });
      return drive;
    }
    est.n++;
    // how far to believe one fix: a lot at first, then little. Without a speed it has to come from the places
    const n = est.n + 1, still = known && v < 0.7, gain = Math.max(known ? 0.14 : 0.26, known ? 1 / (n + 0.5) : 2 * (2 * n - 1) / (n * (n + 1))), learn = Math.max(0.05, 6 / (n * (n + 1)));
    if (hit) {
      const e = hit.unsure ? 0 : hit.s - est.s;
      if (Math.abs(e) > 70 + been / 2) { rebase(() => { s = est.s = shown.s = hit.s; }); est.v = known ? then.v : est.v; return drive; }
      if (still && Math.abs(e) < 15) { est.v = est.a = 0; return drive; }                                       // a parked car's fixes wander, the car does not
      est.s += e * (Math.abs(e) > 20 ? 0.4 : Math.min(gain, 1));
      est.v = clamp(known ? est.v + (then.v < est.v - 3 ? 0.9 : 0.6) * (then.v - est.v) + 0.03 * e : est.v + Math.min(learn, 0.7) * e / gap, 0, 70);
    } else {
      if (still && Math.hypot(x - est.x, z - est.z) < 15) { est.v = est.a = 0; return drive; }
      const ex = x - est.x, ez = z - est.z, e = ex * Math.sin(est.h) - ez * Math.cos(est.h), k = clamp(gain, 0.24, 1);
      est.px = ex * k; est.pz = ez * k;                                                                    // put right bit by bit until the next fix
      est.v = clamp(known ? est.v + 0.6 * (then.v - est.v) : est.v + Math.min(learn * 1.5, 0.7) * e / gap, 0, 70);
      if (h !== null) est.h += 0.55 * wrap(h - est.h);
    }
    return drive;
  }
  function along(x, z) {                                // the nearest place on the whole line, however long
    let best = null;
    for (let i = 0; i + 1 < line.length; i++) {
      const a = line[i], b = line[i + 1], dx = b[0] - a[0], dz = b[1] - a[1], f = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz), 0, 1), d = Math.hypot(a[0] + dx * f - x, a[1] + dz * f - z);
      if (!best || d < best.d) best = { d, m: sum[i] + (sum[i + 1] - sum[i]) * f };
    }
    return best;
  }
  /**
   * Without a journey the car is where the phone says, and that is some metres off: among the parked cars, or on the sand.
   * So it is drawn `aside` metres to the right of there, in a lane, if a street runs the way it drives.
   */
  const lane = new Follow(); let aside = 0, wide = null, street = -1;     // lane: metres to the right of the middle of the street
  function keepLane(x, z, h, v, dt) {
    wide ??= linkFinder(links, 14);
    const before = street; street = wide(x, z, h, street);
    const { side, goal } = street < 0 ? { side: 0, goal: 0 } : laneOf(links[street], x, z, h, v);
    if (street !== before) lane.x = side + aside;                         // from where it is, whatever the middle is now
    lane.to(goal, 1.1, dt); aside += clamp(lane.x - side - aside, -dt, dt);
  }
  function laneOf(l, x, z, h, v) {
    const sn = Math.sin(h), cs = Math.cos(h); let near = null;
    for (let i = 0; i + 1 < l.pts.length; i++) {
      const [ax, az] = l.pts[i], dx = l.pts[i + 1][0] - ax, dz = l.pts[i + 1][1] - az, f = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1), ox = x - ax - dx * f, oz = z - az - dz * f, d = Math.hypot(ox, oz);
      if (!near || d < near.d) near = { d, side: ox * cs + oz * sn };
    }
    const { left, right } = lanesOf(l); let goal = clamp(near.side, left, right);
    for (const [px, pz] of parked || []) {
      const ahead = (px - x) * sn - (pz - z) * cs; if (ahead < -7 || ahead > 8 + 2.5 * v) continue;
      const there = near.side + (px - x) * cs + (pz - z) * sn; if (Math.abs(there - goal) < 2.2) goal = there > 0 ? there - 2.2 : there + 2.2;
    }
    return { side: near.side, goal };
  }
  /** What we believe goes by the clock and not by the pictures: a page that is busy building a town must not leave the car behind. */
  let timed = null, yet = 0;                                              // yet: seconds that what is seen has still to go in this picture, when what we believe is there already
  function catchUp() { if (!clock) return; const now = clock(), gone = timed === null ? 0 : clamp(now - timed, 0, 30); timed = now; if (state.mode === 'gps' && gone) believe(gone); }
  function believe(dt) {
    est.clock += dt; state.lost = est.clock - est.at;
    if (est.a < -0.4 && state.lost < 1.5) est.v = Math.max(0, est.v + est.a * dt);                       // whoever brakes goes on braking until the next fix
    // without news the car rolls on, longer when we know the road (a tunnel), then slows down
    const known = state.onRoute && (!guessed || est.v > 8), fade = 1 - step(known ? 25 : 4, known ? 45 : 9, state.lost); est.seen = fade;
    if (state.onRoute) {
      const p = section.path, soon = p.at(clamp(shown.s + shown.v * 0.8, 0, p.length), spot), bend = guessed ? Math.sqrt(4.5 / Math.max(Math.abs(soon.k), 1e-6)) : soon.v, rest = section.last ? Math.sqrt(2.6 * Math.max(p.length - shown.s, 0)) : 99;
      est.go = Math.min(est.v, bend * 1.25 + 1.2, rest) * fade; est.s = Math.min(est.s + est.go * dt, p.length); return;
    }
    est.go = est.v * fade; const f = 1 - Math.exp(-dt / 0.4), cx = est.px * f, cz = est.pz * f;
    est.px -= cx; est.pz -= cz;
    est.x += Math.sin(est.h) * est.go * dt + cx; est.z += -Math.cos(est.h) * est.go * dt + cz;
  }
  function followFixes(dt) {
    if (clock) catchUp(); else believe(dt);
    const v = est.go;
    if (state.onRoute) {
      const p = section.path;
      for (let left = dt; left > 1e-6; left -= 0.01) {
        const d = Math.min(left, 0.01), need = section.last ? shown.v ** 2 / (2 * Math.max(p.length - shown.s, 0.25)) : 0;
        let want = clamp(0.5 * (est.s - v * (yet + left) - shown.s) + 1.5 * (v - shown.v), -5, 3.5);
        if (need > 0.7) want = Math.min(want, -1.15 * need);                                           // the end of the way comes without news as well
        shown.a += (want - shown.a) * (1 - Math.exp(-d / 0.22));                                       // a foot on a pedal, not a switch
        if (shown.v + shown.a * d < 0.02 && want < 0.3) { shown.v = 0; shown.a = 0; } else shown.v += shown.a * d;
        shown.s = Math.min(shown.s + shown.v * d, p.length);
      }
      if (over) steer(dt);
      s = shown.s;
      return shown.v;
    }
    // goes ahead of the follower by its own delay, so the car is not always behind
    free.h.to(est.h, 1.6, dt); free.to.to(est.h, 2.4, dt); free.v.to(v, 2.4, dt);
    free.x.to(est.x - Math.sin(est.h) * v * yet + Math.sin(free.to.x) * free.v.x * 2 / 1.5, 1.5, dt); free.z.to(est.z + Math.cos(est.h) * v * yet - Math.cos(free.to.x) * free.v.x * 2 / 1.5, 1.5, dt);
    if (lanes && !line && links && est.v > 1) keepLane(free.x.x, free.z.x, free.h.x, est.v, dt);
    return Math.max(0, free.x.v * Math.sin(free.h.x) - free.z.v * Math.cos(free.h.x));
  }

  // --- the camera -----------------------------------------------------------------
  const cam = { yaw: new Follow(), dist: new Follow(6.7), fov: new Follow(47), room: new Follow(60), brake: new Follow(), roomNow: 60, y: new Follow(), rise: new Follow(), bank: new Follow() };
  const user = { yaw: 0, pitch: 0, zoom: 0, vy: 0, vp: 0, vz: 0, idle: 1e9, down: 0, home: false, sy: new Follow(), sp: new Follow(), sz: new Follow() };
  const lookedAside = () => Math.abs(wrap(user.yaw)) > 0.02 || Math.abs(user.pitch) > 0.02, turnedAway = () => lookedAside() || Math.abs(user.zoom) > 0.03;

  function film(dt) {
    const tall = clamp((1.2 - camera.aspect) / 0.6, 0, 1), fast = step(6, 30, state.speed), f = { ...FRAMING[0], ...framing }, g = { ...FRAMING[1], ...framing.tall }, F = {};
    for (const k in FRAMING[0]) F[k] = mix(f[k], g[k], tall);
    const h = base.h + slip.h.x;
    let ahead = 0;
    if (state.onRoute && section) ahead = clamp(wrap(section.path.at(s + clamp(state.speed * 1.7, 5, 30), further).h - base.h), -1.1, 1.1) * 0.6 * step(0.5, 3, state.speed);
    const over = step(30, 160, apart);                                                                     // from high up it looks where the way goes, not where the bonnet points
    if (over && state.onRoute && section) { const q = section.path.at(Math.min(s + clamp(apart * 1.8, 60, 1500), section.path.length), further); if (Math.hypot(q.x - state.x, q.z - state.z) > 25) ahead = mix(ahead, wrap(Math.atan2(q.x - state.x, state.z - q.z) - h), over); }
    if (jumped) cam.yaw.set(h + ahead);
    cam.yaw.x += 2 * Math.PI * Math.round((h - cam.yaw.x) / (2 * Math.PI));
    cam.yaw.to(h + ahead, mix(2.7, 0.9, over), dt);
    const brake = cam.brake.to(clamp(-state.accel / 2.5, 0, 1), 2.2, dt);

    // what fingers have added, run out softly, and gone again after a while of driving
    if (!user.down) {
      user.yaw += user.vy * dt; user.pitch += user.vp * dt; user.zoom += user.vz * dt;
      const e = Math.exp(-dt / 0.28); user.vy *= e; user.vp *= e; user.vz *= e;
      user.idle += dt;
      if (!user.home && user.idle > 4.5 && state.speed > 1.5 && lookedAside()) user.home = 'look';                  // it looks ahead again by itself; how far away it stays was somebody's wish
      if (user.home) {
        const k = Math.exp(-dt * 1.7), all = user.home !== 'look'; user.yaw = wrap(user.yaw) * k; user.pitch *= k; if (all) user.zoom *= k;
        if (!(all ? turnedAway() : lookedAside())) { user.yaw = user.pitch = 0; if (all) user.zoom = 0; user.home = false; }
      }
    }
    const reach = F.dist * (1 + 0.24 * fast - 0.13 * brake), low = 3 * RAD, high = 75 * RAD, own = F.pitch * RAD * (1 - 0.12 * fast) + 36 * RAD * step(0.25, 1.9, user.zoom);       // from far away one looks down, over the houses
    user.pitch = clamp(user.pitch, low - own, high - own); user.zoom = clamp(user.zoom, Math.log(3 / reach), Math.log(FURTHEST / reach));
    const away = turnedAway(); state.touched = away && user.home !== true;
    if (jumped) { user.sy.set(user.yaw); user.sp.set(user.pitch); user.sz.set(user.zoom); cam.dist.set(reach); cam.fov.set(F.fov + F.fast * fast); }
    user.sy.x += 2 * Math.PI * Math.round((user.yaw - user.sy.x) / (2 * Math.PI));
    const yaw = cam.yaw.x + user.sy.to(user.yaw, 22, dt);
    let p = clamp(own + user.sp.to(user.pitch, 22, dt), low, high), dist = clamp(cam.dist.to(reach, 2.4, dt) * Math.exp(user.sz.to(user.zoom, 22, dt)), 3, FURTHEST), high_ = step(25, 60, dist);      // high_: over the houses, where none is in the way
    apart = dist;

    // walls: feel ahead to both sides, so that it comes closer in time and not with a jump
    // uphill it looks up the hill, and the edges between the pieces of the land are not to be felt
    const climb = Math.tan(state.slope * RAD), cross = Math.tan(state.bank * RAD);
    if (jumped) { cam.y.set(state.y); cam.rise.set(climb); cam.bank.set(cross); }
    cam.rise.to(climb, 2.2, dt); cam.bank.to(cross, 2.2, dt);
    const turn = yaw - h, uphill = cam.rise.x * Math.cos(turn) + cam.bank.x * Math.sin(turn), up = cam.y.to(state.y + (2 * cam.rise.x * state.speed) / 7, 7, dt);
    const px = state.x, pz = state.z, py = up + 0.95, ux = Math.sin(yaw), uz = -Math.cos(yaw), rise = Math.tan(p) - uphill, want = dist * Math.cos(p);
    let room = 60;
    if (field.size && high_ < 1) {
      for (const [o, slack] of FEEL) {
        const c = Math.cos(o), n = Math.sin(o), dx = -(ux * c - uz * n), dz = -(uz * c + ux * n);
        const r = field.free(px, pz, py, dx, dz, rise, want + 6);
        if (r < want + 6) room = Math.min(room, r * 0.95 - 0.45 + slack);
      }
      room = Math.max(room, 1.2);
    }
    if (jumped || room > cam.room.x + 40) cam.room.set(room);
    const sure = room < cam.room.x ? 9 : 1.6;
    cam.room.to(room, sure, dt);
    let flat = Math.min(want, cam.room.x);
    if (field.size && high_ < 1) { const now = field.free(px, pz, py, -ux, -uz, rise, want + 1); if (now < want + 1) flat = Math.min(flat, Math.max(now - 0.35, 1)); }   // never through it, whatever the follower says
    flat = mix(flat, want, high_);
    if (flat < 3.6 && flat < want) { p = Math.min(high, p + (3.6 - flat) * 0.28); }                 // no room behind: look down instead of into the boot
    const along = F.ahead * Math.cos(p) ** 1.5 * clamp(dist / F.dist, 0.5, 2.5) * (1 + 0.3 * fast) + Math.max(0, dist - 20) * 0.42;      // the further away, the more of the way ahead
    const out = F.side * clamp((flat - 3) / 2, 0, 1);                                           // to the left, over the middle of the road: the way ahead is free, and the car shows its side
    const cx = px - ux * flat + uz * out, cz = pz - uz * flat - ux * out, floor = stand(cx, cz, state.y, h); let y = Math.max(floor.y + 0.45, py + flat * (Math.tan(p) - uphill));
    if (state.kind === TUNNEL || floor.kind === TUNNEL) y = Math.min(y, Math.max(floor.kind === TUNNEL ? floor.y : -1e9, state.y - flat * uphill) + 4.3);      // below its ceiling
    camera.position.set(cx, y, cz);
    camera.lookAt(px + ux * along + uz * out * .35, up + F.look + along * uphill, pz + uz * along - ux * out * .35);
    const fov = cam.fov.to(F.fov + F.fast * fast, 1.6, dt);
    if (Math.abs(camera.fov - fov) > 0.005) { camera.fov = fov; camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld?.();
    if (stage.frame?.uGround) stage.frame.uGround.value = up;
    stage.focus.set(px, state.y, pz); stage.look.set(ux, 0, uz);                                          // the sharp shadows go with it
    jumped = false;
  }

  // --- fingers and mouse -------------------------------------------------------------
  function gestures(el) {
    const down = new Map(), scale = () => Math.PI / Math.max(320, Math.min(el.clientWidth || 800, 900));
    let ref = null, moved = 0, tap = null, begun = 0, when = 0;
    const now = () => performance.now() / 1000;
    const measure = () => { const p = [...down.values()], c = [0, 0]; for (const q of p) { c[0] += q[0] / p.length; c[1] += q[1] / p.length; } return { c, gap: p.length > 1 ? Math.max(20, Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1])) : 0 }; };
    const press = (e) => {
      if (e.pointerType === 'mouse' && e.button > 0) return;
      el.setPointerCapture?.(e.pointerId);
      if (!down.size) { moved = 0; begun = now(); }
      down.set(e.pointerId, [e.clientX, e.clientY]); ref = measure(); when = now();                  // a finger more: measure from anew, nothing jumps
      user.down = down.size; user.idle = 0; user.home = false; user.vy = user.vp = user.vz = 0;
    };
    const move = (e) => {
      if (!down.has(e.pointerId)) return;
      down.set(e.pointerId, [e.clientX, e.clientY]);
      const m = measure(), k = scale(), dx = m.c[0] - ref.c[0], dy = m.c[1] - ref.c[1], z = ref.gap && m.gap ? Math.log(ref.gap / m.gap) : 0, dt = Math.max(0.004, now() - when);
      moved += Math.abs(dx) + Math.abs(dy) + Math.abs(z) * 100;
      if (moved > 7) { user.yaw += dx * k; user.pitch += dy * k * 0.7; user.zoom += z; }
      const f = 1 - Math.exp(-dt / 0.05), cap = (v, most) => clamp(v, -most, most);                 // a flick, not a spinning top
      user.vy += (cap(dx * k / dt, 5) - user.vy) * f; user.vp += (cap(dy * k * 0.7 / dt, 3) - user.vp) * f; user.vz += (cap(z / dt, 4) - user.vz) * f;
      ref = m; when = now(); user.idle = 0;
    };
    const release = (e) => {
      if (!down.delete(e.pointerId)) return;
      user.down = down.size; user.idle = 0;
      if (down.size) { ref = measure(); user.vy = user.vp = user.vz = 0; return; }
      if (now() - when > 0.09 || moved <= 7) user.vy = user.vp = user.vz = 0;                       // held still before it let go
      if (moved <= 7 && now() - begun < 0.35 && e.type === 'pointerup') {
        if (tap && now() - tap.t < 0.38 && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 36) { recentre(); tap = null; } else tap = { t: now(), x: e.clientX, y: e.clientY };
      }
    };
    const wheel = (e) => { e.preventDefault(); const px = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY; user.zoom += clamp(px, -160, 160) * (e.ctrlKey ? 0.009 : 0.0016); user.idle = 0; user.home = false; };
    const touch = el.style.touchAction; el.style.touchAction = 'none';
    const on = [['pointerdown', press], ['pointermove', move], ['pointerup', release], ['pointercancel', release], ['lostpointercapture', release], ['wheel', wheel]];
    for (const [n, f] of on) el.addEventListener(n, f, { passive: false });
    return () => { for (const [n, f] of on) el.removeEventListener(n, f); el.style.touchAction = touch; user.down = 0; };
  }
  const recentre = () => { user.home = true; user.yaw = wrap(user.yaw); user.vy = user.vp = user.vz = 0; return drive; };

  const told = { x: 0, y: 0, z: 0, heading: 0, speed: 0, steer: 0, brake: 0, blink: 0, roll: 0, pitch: 0 };
  let apart = 7;                                                          // metres from the camera to the car
  let trod = [0, 0]; const wheels = [0, 1, 2, 3].map(softly);
  let stood = null;                                                       // what it stood on a moment ago and how high, if it has not jumped since

  // --- once a frame -------------------------------------------------------------------
  function update(dt) {
    dt = clamp(dt || 0, 0, 5); if (state.mode === 'gps') while (dt > 0.25) { dt -= 0.25; yet = clock ? dt : 0; move(0.25); }             // a real car does not wait for slow pictures
    yet = 0; move(Math.min(dt, 0.25));
  }
  function move(dt) {
    let v = 0;
    if (section && state.mode === 'play') {
      const p = section.path, top = p.at(s, spot).v;
      rate = clamp(rate + (state.playing ? 1.9 / Math.max(top, 2) : -2.4 / Math.max(top, 2)) * dt, 0, 1);
      t = Math.min(t + dt * rate, p.duration); s = p.when(t); v = p.at(s, spot).v * rate;
      if (section.last && t >= p.duration) { state.arrived = true; state.playing = false; rate = 0; v = 0; }
    } else if (state.mode === 'gps') v = followFixes(dt);
    if (section && !section.last && !waiting && s > section.path.length - RENEW) {                     // soon at its end: work out the next one
      place();                                                                                         // where it is now, not one picture ago, or it would stand still for a moment
      renew(); jumped = false;
    }
    place();
    if (state.mode === 'gps' && state.onRoute && !guessed && section.last && s > section.path.length - 3 && v < 0.5) state.arrived = true;
    // while it goes over to another line it looks where it is going, or it would slide along sideways
    const go = state.mode === 'gps' && dt > 0 ? step(0.5, 2.5, v) * wrap(Math.atan2(Math.sin(base.h) * v + slip.x.v, Math.cos(base.h) * v - slip.z.v) - base.h) : 0;
    slip.x.to(0, 1.4, dt); slip.z.to(0, 1.4, dt); if (go) slip.h.to(go, 10, dt); else slip.h.to(0, 1.4, dt);
    const h = base.h + slip.h.x;
    state.x = base.x + slip.x.x; state.z = base.z + slip.z.x; state.heading = ((h / RAD) % 360 + 360) % 360;
    if (dt > 0) {
      if (jumped) Object.assign(seen, { vx: 0, vz: 0, vh: 0 });
      else { seen.vx = (state.x - seen.x) / dt; seen.vz = (state.z - seen.z) / dt; seen.vh = wrap(h - seen.h) / dt; }
      seen.x = state.x; seen.z = state.z; seen.h = h;
      soft += (clamp((v - before) / dt, -9, 9) - soft) * (1 - Math.exp(-dt * 9)); before = v;
      // springs of the body
      const lean = -v * v * base.k * 0.85, dive = soft * 0.55;
      for (let left = dt; left > 1e-6; left -= 0.01) {
        const d = Math.min(left, 0.01);
        roll.v += ((lean - roll.x) * 60 - roll.v * 8.5) * d; roll.x += roll.v * d;
        pitch.v += ((dive - pitch.x) * 70 - pitch.v * 8) * d; pitch.x += pitch.v * d;
      }
    }
    state.speed = v; state.said = state.mode === 'gps' ? est.v * (est.seen ?? 1) : v; state.accel = soft; state.steer = Math.atan(BASE * base.k) / RAD;
    state.brake = Math.max(clamp((-soft - 0.35) / 1.2, 0, 1), v < 0.05 && state.mode !== 'still' ? 0.6 : 0);
    state.roll = roll.x; state.pitch = pitch.x;
    if (section && state.onRoute) {
      state.metres = clamp(metresAt(s), 0, state.total); state.limit = Math.round(spot.limit * 3.6); state.sure = !!spot.sure;
      const n = section.path.turns.find((c) => c.s > s + 1);
      state.next = n ? { metres: n.s - s, angle: n.angle / RAD } : null;
    } else { state.next = null; state.sure = false; }
    state.blink = blinker(v);
    // the road under both axles and both sides
    const sn = Math.sin(h), cs = Math.cos(h), under = stand(state.x, state.z, jumped ? null : stood, h), side = (a, r, over) => over(stand(state.x + sn * a + cs * r, state.z - cs * a + sn * r, under, h).y, went); if (jumped) wheels.forEach((w) => w()); const went = Math.hypot(state.x - trod[0], state.z - trod[1]); trod = [state.x, state.z];
    let back = side(-AXLE, 0, wheels[0]), front = side(AXLE, 0, wheels[1]); stood = under; state.kind = under.kind;
    if (section && state.onRoute && section.path.humps.length) { back += lift(section.path, s); front += lift(section.path, s + BASE); }
    state.y = (back + front) / 2 + (under.on ? 0 : square(state.x, state.z)); state.slope = Math.atan((front - back) / BASE) / RAD; state.bank = Math.atan((side(0, 0.8, wheels[2]) - side(0, -0.8, wheels[3])) / 1.6) / RAD;
    if (car) {
      // a car that has springs of its own leans by itself; roll and pitch are for the plain ones
      const own = !!car.body; for (const k in told) told[k] = own && (k === 'roll' || k === 'pitch') ? 0 : state[k];
      told.pitch += state.slope; told.roll -= state.bank;
      car.set?.(told);
      const o = car.object || car;                      // at once, not when the car's turn comes: one picture late it would tremble before the camera
      if (o.isObject3D) { o.rotation.order = 'YXZ'; o.position.set(state.x, state.y, state.z); o.rotation.set(told.pitch * RAD, -h, -told.roll * RAD); }
    }
    film(dt);
    band?.update(dt, section?.path, s, state.onRoute && !state.arrived && !guessed, stood ?? 0);
    far?.update(dt, { m: state.metres, total: state.total, on: !!section && state.onRoute && !state.arrived && !guessed, high: apart, places: onward, y0: stood, aim: aimed && state.metres + FARTHEST > state.total });
  }

  const drive = {
    setRoute, guess, play, pause, seek, jump, setPosition, update, state, gestures, recentre,
    /** The streets around have come, or more of them: {links, parked, humps} as in createDrive(). The car stays where it is. renew: false when a new way follows at once. */
    setStreet(street, again = true) {
      const before = links; ({ links, parked, humps } = { links, parked, humps, ...street });
      if (links !== before) { find = wide = null; street = -1; planner?.street(links); }
      if (section && again && !guessing) renew();
      return drive;
    },
    /** What the camera may not go through: [[x, z], ...], {pts, bottom, top} or {x, z, r, top}, in metres. */
    setObstacles(list) { field = obstacleField(list); return drive; },
    setCar(c) { car = c; return drive; },
    /** Nobody says any more where it is: it stands still. */
    stop() { est.v = 0; return drive; },
    get guessed() { return guessed; },
    signal, routeRibbon: band, routeAhead: far,
    /** Where the car will be in so many metres: along its route, or straight on. -> [x, z] */
    ahead(metres) {
      if (section && state.onRoute) { const q = section.path.at(Math.min(s + metres, section.path.length), further); return [q.x, q.z]; }
      return [state.x + Math.sin(state.heading * RAD) * metres, state.z - Math.cos(state.heading * RAD) * metres];
    },
    camera: { object: camera, recentre, user, cam, cut() { jumped = true; }, blocked: () => field.inside(camera.position.x, camera.position.z, camera.position.y) },
    get path() { return section?.path || null; },
  };
  return drive;
}

const LEVEL = () => ({ y: 0, on: null, kind: 0 });
/** Which way the camera feels for walls (radians off its own way), and how much further a wall may be there. */
const FEEL = [[0, 0], [0.12, 0.8], [-0.12, 0.8], [0.3, 2.6], [-0.3, 2.6]];
/** Landscape and portrait: metres behind, degrees above, how far ahead and how high it looks, lens, how much wider at speed. */
/** Metres from the car, for whoever wants to see where the way goes. */
const FURTHEST = 600;
const FRAMING = [
  { dist: 6.7, pitch: 10, ahead: 8.5, look: 1.3, fov: 47, fast: 9, side: 1.45 },
  { dist: 10.5, pitch: 21, ahead: 9, look: 0.6, fov: 60, fast: 7, side: .8 },
];
