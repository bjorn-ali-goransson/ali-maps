/**
 * The ground: asphalt with its paint, kerbs, paving, sand and soil, speed humps.
 *
 *   const ground = await create(stage)      -> { plan, centre, object, setTown(lines, houses, origin, {land, own}), prepare(centre), level(x, z), onPlan(fn), materials, dispose() }
 *   (await ground.prepare([x, z]))()                 worked out beside the picture, then put on the stage at once
 *
 * plan.js turns the street lines around a place into arrays; ground_build.js lays them on the land;
 * here they become meshes, and one large carpet carries sand and grey roads on to the horizon.
 * What everything is made of stands in ground_glsl.js. How high the land is: land.js; bridges and tunnels: decks.js.
 */
import { direction, FAR_CELLS, FAR_CELL } from './ground_build.js';
import { UNIFORMS, COMMON, ASPHALT, ROAD, SAND, GREEN, LIES, LAND, FAR, KERB, EXTRA, WALL } from './ground_glsl.js';
import { floors } from './decks.js';
import { high } from './land.js';

export async function create(stage) {
  const { T } = stage; let lines = [], houses = null;

  // --- pictures and materials ---------------------------------------------------
  const picture = (name) => Promise.all([stage.texture(`tex/${name}_c.webp`, { srgb: true, aniso: name === 'asphalt' ? 16 : 8 }), stage.texture(`tex/${name}_n.jpg`, { aniso: 8 })]);
  const [grime, asphalt, sand, soil, concrete] = await Promise.all([stage.texture('tex/grime.jpg', { aniso: 8 }), ...['asphalt', 'sand', 'soil', 'concrete'].map(picture)]);
  const own = { uGrime: { value: grime }, uMap: { value: stage.white }, uFar: { value: stage.white }, uFeet: { value: stage.white }, uFeetRect: { value: new T.Vector4() }, uGreen: { value: stage.white }, uGreenRect: { value: new T.Vector4() }, uGreenSure: { value: new T.Vector2() }, uWet: { value: stage.white }, uWetTable: { value: stage.white }, uWetRect: { value: new T.Vector4() }, uWetSure: { value: 0 }, uMapRect: { value: new T.Vector4() }, uFarRect: { value: new T.Vector4() }, uMiddle: { value: new T.Vector4(0, 0, 1, 0) } };
  const pair = (n, [c, d]) => ({ [`u${n}`]: { value: c }, [`u${n}N`]: { value: d } });
  const A = pair('Asphalt', asphalt), S = pair('Sand', sand), E = pair('Soil', soil), C = pair('Concrete', concrete);
  const defines = { DETAIL: stage.quality === 'low' ? 0 : 1 };
  const materials = {
    road: stage.material({ name: 'road', lifted: true, bare: true, defines, attributes: ['vec4 aLine', 'vec4 aKind', 'vec2 aEnds'], varyings: ['vec4 vLine', 'flat vec4 vKind', 'flat vec2 vEnds'], uniforms: UNIFORMS,
      shape: 'void shape(inout vec3 p, inout vec3 n) { vLine = aLine; vKind = aKind; vEnds = aEnds; n = vec3(0., 1., 0.); p.y *= .3; }', surface: COMMON + ASPHALT + ROAD }, { ...own, ...A }),
    land: stage.material({ name: 'land', lifted: true, bare: true, defines, attributes: ['vec2 aLand'], varyings: ['vec2 vLand'], uniforms: UNIFORMS,
      shape: 'void shape(inout vec3 p, inout vec3 n) { vLand = aLand; n = vec3(0., 1., 0.); }', surface: COMMON + SAND + GREEN + LIES + LAND }, { ...own, ...S, ...E, ...C }),
    kerb: stage.material({ name: 'kerb', lifted: true, bare: true, defines, attributes: ['vec3 aKerb'], varyings: ['vec3 vKerb'], uniforms: UNIFORMS,
      shape: 'void shape(inout vec3 p, inout vec3 n) { vKerb = aKerb; }', surface: COMMON + KERB }, { ...own, ...C }),
    extra: stage.material({ name: 'hump', lifted: true, bare: true, defines, lift: 1, attributes: ['vec4 aPart'], varyings: ['vec4 vPart'], uniforms: UNIFORMS,
      shape: 'void shape(inout vec3 p, inout vec3 n) { vPart = aPart; }', surface: COMMON + ASPHALT + EXTRA }, { ...own, ...A, ...C }),
    wall: stage.material({ name: 'wall', lifted: true, bare: true, defines, attributes: ['vec4 aWall'], varyings: ['vec4 vWall'], uniforms: UNIFORMS,
      shape: 'void shape(inout vec3 p, inout vec3 n) { vWall = aWall; }', surface: COMMON + WALL }, { ...own, ...C }),
    far: stage.material({ name: 'far ground', lifted: true, bare: true, defines, uniforms: UNIFORMS, shape: 'void shape(inout vec3 p, inout vec3 n) { n = vec3(0., 1., 0.); }', surface: COMMON + ASPHALT + SAND + GREEN + LIES + FAR }, { ...own, ...A, ...S }),
  };

  // --- meshes: made once, filled again by every rebuild -----------------------------
  const object = new T.Group(); object.name = 'ground';
  const mesh = (name, order) => { const m = new T.Mesh(new T.BufferGeometry(), materials[name]); m.name = name; m.renderOrder = order; m.frustumCulled = false; object.add(m); return m; };
  // near things first: what they hide costs nothing then
  const M = { kerb: mesh('kerb', 1), extra: mesh('extra', 1), road: mesh('road', 2), land: mesh('land', 3), far: mesh('far', 900) };
  M.deck = new T.Mesh(new T.BufferGeometry(), materials.road); M.deck.name = 'deck'; M.wall = new T.Mesh(new T.BufferGeometry(), materials.wall); M.wall.name = 'wall';
  for (const k of ['deck', 'wall']) { M[k].renderOrder = 1; M[k].frustumCulled = false; M[k].visible = false; object.add(M[k]); }
  const plane = new T.PlaneGeometry(9000, 9000, 12, 12).rotateX(-Math.PI / 2); M.far.geometry = plane;
  stage.add(object, false);
  if (stage.casters) { M.kerb.layers.enable(1); stage.casters.push(M.kerb); }      // a kerb throws a small shadow in the evening; the rest lies flat
  if (stage.casters) for (const k of ['deck', 'wall']) { M[k].layers.enable(1); M[k].layers.enable(2); stage.casters.push(M[k]); }

  const fill = (m, arrays, index) => {
    const g = new T.BufferGeometry();
    for (const [name, [data, n]] of Object.entries(arrays)) g.setAttribute(name, new T.BufferAttribute(data, n));
    g.setIndex(new T.BufferAttribute(index, 1)); if (m.geometry !== plane) m.geometry.dispose(); m.geometry = g; m.visible = index.length > 0;
  };
  const imageOf = (data, w, h, format, old) => {
    if (old && old !== stage.white) old.dispose();
    const t = new T.DataTexture(data, w, h, format); t.minFilter = t.magFilter = T.LinearFilter; t.generateMipmaps = false; t.unpackAlignment = 1; t.needsUpdate = true; return t;
  };
  let farAt = null, worker = null, count = 0, shut = false;
  const jobs = new Map();
  const heard = [];
  const self = { plan: null, centre: null, object, materials, prepare, setTown, onPlan: (fn) => { heard.push(fn); if (self.plan) fn(self.plan); }, took: {}, feet: { picture: own.uFeet, rect: own.uFeetRect }, green: { picture: own.uGreen, rect: own.uGreenRect, sure: own.uGreenSure }, wet: { picture: own.uWet, table: own.uWetTable, rect: own.uWetRect, sure: own.uWetSure },
    /**
     * How high a car stands at a place: on the road, on a bridge or in a tunnel. {y, on: the stretch of decks.js or null, kind}
     * was: what was said a moment ago, or only its height, which tells the bridge from the road below it. heading: radians, for a car that has just been put there.
     */
    stand: (x, z, was = null, heading = null) => (shown.floor ? shown.floor(x, z, was, heading) : { y: high(shown.land, x, z), on: null, kind: 0 }),
    /** On top of that, the pavement of a town square. */
    square(x, z) { const m = self.plan?.map; if (!m) return 0; const i = Math.floor((x - m.x) / m.metres * m.size), j = Math.floor((z - m.z) / m.metres * m.size); return i >= 0 && j >= 0 && i < m.size && j < m.size && m.data[4 * (j * m.size + i) + 2] === 255 ? 0.15 : 0; },
    dispose() { shut = true; worker?.terminate(); worker = null; for (const j of jobs.values()) j.no(new Error('closed')); jobs.clear(); } };

  /** The land that is on the stage, and the one of the town that the next prepare() is for. */
  let shown = { land: null, own: [], floor: null, decks: null }, coming = shown, built = null;
  /**
   * Other streets and houses for every prepare() from now on: the car comes to another part of the town. What is on the stage stays.
   * lines are the streets that lie on the land; own those with a height of their own, as split() in decks.js tells them apart.
   */
  function setTown(newLines, newHouses, origin = stage.origin, { land = null, own: decks = [], floor = null } = {}) {
    lines = newLines; houses = newHouses; farAt = null; coming = { land, own: decks, floor: floor || (decks.length ? floors(decks, land) : null), decks: null };
    const o = [...origin]; if (self.from && (self.from[0] !== o[0] || self.from[1] !== o[1])) self.turn = undefined;
    self.from = o;
    worker?.postMessage({ lines, houses, origin: o, land, own: decks });
  }

  /** Puts a finished piece of ground on the stage. */
  function show(centre, { plan: p, road, kerb, land, extra, far, carpet }, radius, town) {
    const t = performance.now(); self.plan = p; self.centre = centre; shown = town;
    for (const [k, m] of Object.entries({ road, kerb, land, extra })) fill(M[k], m.attributes, m.index);
    if (built !== town && town.decks) { built = town; const { road: r, wall: w } = town.decks; fill(M.deck, r.attributes, r.index); fill(M.wall, w.attributes, w.index); }
    if (carpet) fill(M.far, carpet.attributes, carpet.index); else if (M.far.geometry !== plane) { M.far.geometry.dispose(); M.far.geometry = plane; }
    own.uMap.value = imageOf(p.map.data, p.map.size, p.map.size, T.RGBAFormat, own.uMap.value);
    own.uMapRect.value.set(p.map.x, p.map.z, 1 / p.map.metres, radius);
    self.turn ??= direction(lines.length ? lines : p.links);
    own.uMiddle.value.set(centre[0], centre[1], Math.cos(self.turn), Math.sin(self.turn));
    if (far) {
      const w = FAR_CELLS * FAR_CELL; farAt = far.at;
      own.uFar.value = imageOf(far.data, FAR_CELLS, FAR_CELLS, T.RedFormat, own.uFar.value);
      own.uFarRect.value.set(farAt[0] - w / 2, farAt[1] - w / 2, 1 / w, 0);
    }
    if (carpet) M.far.position.set(0, 0, 0); else M.far.position.set(centre[0], -0.06, centre[1]);
    if (stage.still) stage.still();
    self.took.show = Math.round(performance.now() - t);
    for (const fn of heard) fn(p);
    return p;
  }
  /** The ground anew around centre [x, z]. A worker does the sums and the picture goes on meanwhile. -> Promise of a function that puts it on the stage and returns the plan. */
  function prepare(centre, radius = 250) {
    if (shut) return Promise.reject(new Error('closed'));
    if (!worker) {
      worker = new Worker(new URL('./ground_worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => {
        const j = jobs.get(data.id); jobs.delete(data.id); if (data.all?.decks) j.town.decks = data.all.decks;      // comes once for each town, whether or not this piece is ever shown
        if (data.error) j.no(new Error(data.error)); else j.yes(() => { self.took = { plan: data.plan, build: data.build }; return show(j.centre, data.all, j.radius, j.town); });
      };
      worker.onerror = (e) => { e.preventDefault?.(); for (const j of jobs.values()) j.no(new Error(e.message || 'ground_worker.js does not start')); jobs.clear(); worker = null; };
      worker.postMessage({ lines, houses, origin: self.from || [...stage.origin], land: coming.land, own: coming.own });
    }
    return new Promise((yes, no) => { jobs.set(++count, { yes, no, centre, radius, town: coming }); worker.postMessage({ id: count, centre, radius, farAt }); });
  }

  return self;
}

