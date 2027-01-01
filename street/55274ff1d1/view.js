/**
 * The realistic street view as one thing, for the page.
 *
 *   const view = await openStreet({ canvas, files, areas, houses, quality, mode, at, heading, on })
 *
 *   canvas    an empty <canvas>. view.resize(w, h, {left, bottom}) says how large it is on the page, and what of it is covered
 *   files     address of the library, 'lib/'
 *   areas     the map's own data, finest first: [{base, zoom, suffix, tiles, route}], see town.worker.js. Or a Promise of it
 *   heights   how high the ground is: {base: address, path, origin, fine, wide}, see land.js. Without it all land is level. Or a Promise of it
 *   houses    async ([west, south, east, north]) -> [{key, json}]: files of measured houses there. May be left out
 *             houses.tall: the same for the towers among them, which are seen from further away (skyline.js)
 *             houses.feet: the outlines on the ground of all of them, for where no house is drawn any more (footprints.js)
 *   quality   'low' | 'mid' | 'high'
 *   mode      'day' | 'evening' | 'night' | 'auto' (what the sun over that place does now)
 *   at        [lon, lat] to begin with; heading in degrees, or null for the way the street runs
 *   lanes     false: a car without a journey stands exactly where setPosition() says, and not in a lane of the street there
 *   on        fn({type, ...}): 'seen' with the first picture, 'drive' some times a second, 'busy', 'empty', 'holes', 'slow', 'lost', 'error'
 *
 * openStreet() is done as soon as there is a sky: the page shows that at once.
 * Then comes the car, on plain sand and with the way it is to go, and round it
 * the town: first the ground, which runs out from under the car, and what
 * stands on it comes down from above, the nearest first. Whoever drives on
 * finds the rest of the town coming in like that ahead.
 *
 * It brings the town to the car: the streets within 1.7 km, the ground within
 * 250 m, houses in full close by and as plain boxes further out, and towers for
 * kilometres. Everything is
 * worked out by workers beside the picture and put on the stage when it is
 * ready. It draws only while something moves.
 */
import { openStage } from './core.js';
import { createSky } from './sky.js';
import { create as createGround } from './ground.js';
import { create as createHouses } from './houses.js';
import { create as createPlants } from './plants.js';
import { create as createFurniture } from './furniture.js';
import { createCoupe, createParked } from './car.js';
import { createDrive, obstaclesFromHouses } from './drive.js';
import { createFollow } from './follow.js';
import { router, standing } from './path.js';
import { floors } from './decks.js';
import { high } from './land.js';
import { FARTHEST, openSkyline } from './skyline.js';
import { feetReach, openFootprints } from './footprints.js';
import { openAreas } from './areas.js';
import { greenReach, openGreenery } from './greenery.js';

const RAD = Math.PI / 180;
/** Metres: how much town is loaded and how far from its middle the next one is asked for; the same for the ground. */
const TOWN = 1700, TOWN_AGAIN = 600, GROUND = 250, GROUND_AGAIN = 70, LEAD = 85;
/** Beyond this from the middle of our world the numbers of a graphics card get too coarse, and the world gets a new middle. */
const WORLD = 6000;
/** Houses are built in squares of this size. In full up to the first distance, as boxes up to the second. Further out only their outlines lie on the ground. */
const CELL = 160, HOUSES = { low: [90, 450], mid: [130, 680], high: [190, 920] };
/** Seconds of drawing after the last change when the car stands. */
const AWAKE = 12;
/** Seconds: the ground runs out from under the car, and so long everything counts as the beginning. The camera begins this much further away (as gestures count it) and comes up behind the car. */
const RUNS_OUT = 1.7, BEGINS = 14, FROM_AFAR = 0.75;
/** Before there is any ground. */
const FLAT = { y: 0, on: null, kind: 0 };
/** Fewer pixels when the device cannot keep up, as a part of what the quality allows. */
const RATIOS = [1, 0.84, 0.7, 0.58];

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const away = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const turned = (a, b) => ((b - a + 540) % 360) - 180;
const calm = () => new Promise((ok) => { setTimeout(ok); });
/**
 * A worker that answers questions: ask(job) -> Promise of its answer, tell(news).
 * One that broke, or that could not be fetched, is replaced at the next question and told the same news.
 * After close() every open question fails: who waits for an answer must hear that none will come.
 */
function office(name) {
  const asked = new Map(), news = {}; let w = null, count = 0, shut = false;
  const fail = (why) => { for (const j of asked.values()) j.no(new Error(why)); asked.clear(); };
  function start() {
    w = new Worker(new URL(`./${name}`, import.meta.url), { type: 'module' });
    w.onmessage = ({ data }) => { const j = asked.get(data.id); asked.delete(data.id); if (data.error) j?.no(new Error(data.error)); else j?.yes(data); };
    w.onerror = (e) => { e.preventDefault?.(); w.terminate(); w = null; fail(e.message || `${name} does not start`); };
    if (Object.keys(news).length) w.postMessage(news);
  }
  return {
    ask: (job) => new Promise((yes, no) => { if (shut) { no(new Error('closed')); return; } if (!w) start(); asked.set(++count, { yes, no }); w.postMessage({ id: count, ...job }); }),
    tell(more) { Object.assign(news, more); if (shut) return; if (w) w.postMessage(more); else start(); },
    close() { shut = true; w?.terminate(); w = null; fail('closed'); },
  };
}

export async function openStreet({ canvas, files = 'lib/', areas, heights = null, houses = null, quality = 'high', mode = 'auto', at, heading = null, lanes = true, on = () => {}, keep = false }) {
  const stage = await openStage({ canvas, files, quality, mode, origin: [...at], keep });
  let drive = null, closed = false, pace = 1, sky = null, ground = null, built = null, skyline = null, plans = null, green = null, wet = null, plants = null, furniture = null, parked = null;
  /** Somebody asked their device for less movement: everything is just there. */
  const calmly = !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  stage.onFrame((dt) => { drive?.update(dt * pace); plans?.frame(dt); green?.frame(dt); wet?.frame(dt); });                                      // the car first, everything else goes by it
  const tell = (type, more = {}) => { if (!closed) on({ type, ...more }); };

  // --- the parts --------------------------------------------------------------------
  const PARTS = {                                                                       // each empty: they are given what they show
    car: [createCoupe, (c) => { drive.setCar(c); }], ground: [createGround, (g) => { ground = g; plans = openFootprints({ T: stage.T, ground, quality }); green = openGreenery({ T: stage.T, ground, quality }); wet = openAreas({ stage, ground }); if (town) { plans.enter(town.feet, (o) => metres(town.origin, ...o)); grows(town); } }], houses: [createHouses, (h) => { built = h; skyline = openSkyline({ make: h.make, over: highOver }); if (town) skyline.enter(town.tall, (o) => metres(town.origin, ...o)); }],
    plants: [createPlants, (p) => { plants = p; dress('plants'); }], furniture: [createFurniture, (f) => { furniture = f; dress('furniture'); roofs(); signs(); }], parked: [createParked, (p) => { parked = p; dress('parked'); }],
  };
  const parts = {}, making = new Map();
  /** A part, made when it is first asked for. It is seen only when the graphics card has all of it, so that no picture has to wait. What failed is made anew the next time. */
  function need(name) {
    if (!making.has(name)) {
      const [create, there] = PARTS[name], made = create(stage).then((p) => { p.object.visible = false; return p; });
      making.set(name, made.then(async (p) => {
        await stage.ready(); if (closed) { p.dispose?.(); throw new Error('closed'); }
        p.object.visible = true; stage.still(); parts[name] = p; there(p); wake(1); return p;
      }).catch((why) => { making.delete(name); throw why; }));
    }
    return making.get(name);
  }
  const bring = (name) => need(name).catch((e) => { if (closed) return; tell('error', { what: name, error: e }); setTimeout(() => { if (!closed) bring(name); }, 4000); });
  const paths = office('path.worker.js'), clerk = office('town.worker.js');
  drive = createDrive(stage, { lanes, clock: () => performance.now() / 1000, stand: (...at) => (ground ? ground.stand(...at) : FLAT), square: (x, z) => (ground ? ground.square(x, z) : 0), planner: { street: (links) => paths.tell({ links }), cut: async (pts, options) => { try { return (await paths.ask({ pts, ...options })).data; } catch (e) { if (closed) return new Promise(() => {}); throw e; } } } });      // nobody works it out here for a view that is gone
  const letGo = drive.gestures(canvas);
  for (const name of ['pointerdown', 'pointermove', 'wheel']) canvas.addEventListener(name, touch, { passive: true });
  function touch() { wake(AWAKE); }

  // --- the town: streets and files of houses, from a worker ----------------------------
  const known = Promise.all([areas, heights]).then(([a, h]) => { clerk.tell({ areas: a, heights: h }); }); known.catch(() => {});
  const metres = (origin, lon, lat) => [(lon - origin[0]) * 111320 * Math.cos(origin[1] * RAD), -(lat - origin[1]) * 111132];
  /** What there is around [lon, lat]. Nothing on the stage changes yet. */
  async function loadTown(place, origin = [...stage.origin]) {
    await known;
    const box = (reach) => { const dy = reach / 111132, dx = dy / Math.cos(place[1] * RAD); return [place[0] - dx, place[1] - dy, place[0] + dx, place[1] + dy]; };
    const [{ lines, holes, land, calm: gentle, flat, own }, docs, tall, feet, greens] = await Promise.all([
      clerk.ask({ origin, centre: place, radius: TOWN }),
      houses ? houses(box(HOUSES[quality][1] + TOWN_AGAIN)).catch((e) => { tell('error', { what: 'houses', error: e }); return []; }) : [],
      houses?.tall ? houses.tall(box(FARTHEST + TOWN_AGAIN)).catch(() => []) : [],      // without them there is only less to see
      houses?.feet ? houses.feet(box(feetReach(quality) + TOWN_AGAIN)).catch(() => []) : [],
      houses?.green ? houses.green(box(greenReach(quality))).catch(() => null) : null,
    ]);
    return { at: metres(origin, ...place), place, origin, lines, holes, docs, tall, feet, greens, cells: cellsOf(docs, origin), land, gentle, flat, own, stand: floors(own, land, flat) };
  }

  /** Houses sorted into squares. A building stays whole. */
  function cellsOf(docs, origin) {
    const out = new Map();
    for (const { key, json } of docs) {
      const o = metres(origin, ...json.origin), square = new Map();
      for (const s of json.solids) {
        const b = String(s.id).split('-')[0];
        if (!square.has(b)) square.set(b, `${key}|${Math.floor(s.r[0][0] / CELL)},${Math.floor(s.r[0][1] / CELL)}`);      // in the file's own metres: the same square, wherever the middle of the world is
        const k = square.get(b);
        let c = out.get(k);
        if (!c) out.set(k, c = { key: k, at: o, json: { v: json.v, name: json.name, origin: json.origin, solids: [], looks: json.looks }, box: [1e9, 1e9, -1e9, -1e9], level: 0, tile: null, homes: new Set() });
        c.json.solids.push(s); c.homes.add(b);
        for (const [e, n] of s.r) { const x = o[0] + e, z = o[1] - n; c.box = [Math.min(c.box[0], x), Math.min(c.box[1], z), Math.max(c.box[2], x), Math.max(c.box[3], z)]; }
      }
    }
    return out;
  }
  const toCell = (c, [x, z]) => Math.hypot(Math.max(c.box[0] - x, 0, x - c.box[2]), Math.max(c.box[1] - z, 0, z - c.box[3]));
  /** The streets round a square of houses, so that gates and doors look at them. */
  const roundCell = (c, lines) => lines.filter((l) => l.pts.some(([x, z]) => x > c.box[0] - 60 && x < c.box[2] + 60 && z > c.box[1] - 60 && z < c.box[3] + 60) || l.pts.some((p, i) => i && crosses(l.pts[i - 1], p, c.box, 40)))
    .map(({ cls, width, pts }) => ({ cls, width, pts }));
  function crosses(a, b, box, m) { const n = Math.ceil(away(a, b) / 40); for (let i = 1; i < n; i++) { const x = a[0] + (b[0] - a[0]) * i / n, z = a[1] + (b[1] - a[1]) * i / n; if (x > box[0] - m && x < box[2] + m && z > box[1] - m && z < box[3] + m) return true; } return false; }

  /** The first one is fetched before anybody has asked for it. */
  let first = null;
  function townAt(place, origin) {
    const f = first; first = null;
    return f && f.origin === origin.join() && away(metres(origin, ...place), metres(origin, ...f.place)) < 30 ? f.town : loadTown(place, origin);
  }

  let town = null, groundTown = null;
  const groundFor = (t, p) => {
    if (groundTown !== t) { ground.setTown(t.flat, t.docs.length ? t.docs.map((d) => d.json) : null, t.origin, { land: t.land, own: t.own, floor: t.stand }); groundTown = t; }
    return ground.prepare(p, GROUND);
  };

  // --- what a new piece of ground brings with it, one thing a picture ----------------------
  let later = [], walls = null, dressed = null, began = -1e9, since = () => 0;               // dressed: the middle of the piece that has its things; since: place -> when a thing there began to come in
  const JOBS = {
    plants: () => { plants?.setPlaces(ground.plan.places.concat(built?.trees || [], green?.trees({ here: ground.centre, plan: ground.plan, land: town.land, born: since({ x: 1e9, z: 0 }), taken: (x, z) => wet.at(x, z) >= 0 }) || []), since); plants?.setMap(ground.plan.map, town.land, since({ x: 1e9, z: 0 }), (x, z) => (wet?.at(x, z) >= 0 ? 3 : green?.lawn(x, z) || 0)); },
    furniture: () => furniture?.setPlaces(ground.plan.places, since),
    parked: () => parked?.setPlaces(ground.plan.places, since),
    street: () => roads(true),
  };
  /** The things on the ground anew: all of them, or those named. how: 'new' for a place where nothing stood before, 'still' for one where everything stands already. */
  function dress(names = null, how = '') {
    if (!ground?.plan || !town) return;
    const jobs = names ? [names] : Object.keys(JOBS);
    if (!names) {
      const old = how === 'new' ? null : dressed, born = calmly || how === 'still' ? 0 : stage.comes(2.3), all = GROUND - 1; dressed = ground.centre;
      since = (q) => (old && Math.max(Math.abs(q.x - old[0]), Math.abs(q.z - old[1])) < all ? 0 : born);
      if (stage.frame.uCame.value.w === 0) [stage.frame.uCame.value.x, stage.frame.uCame.value.y] = where();
    }
    if (how === 'still') { later = []; for (const j of jobs) JOBS[j](); } else later = [...later.filter((j) => !jobs.includes(j)), ...jobs];
  }
  /** A new place: nothing of the old one may stand about in it, not even for one picture. */
  function empty() { later = []; for (const p of [plants, furniture, parked]) p?.setPlaces([]); }
  const roofs = () => { if (built) furniture?.setRoofs(built.lamps, built.floods); };
  /** The streets for the car. renew: its path along them is worked out anew. */
  function roads(renew) {
    const places = ground?.plan?.places || [], of = (k) => places.filter((q) => q.k === k).map((q) => [q.x, q.z]);
    drive.setStreet({ links: town.lines, parked: of('car'), humps: of('hump') }, renew);
  }
  /** What the camera must not go through: the houses in full, all others are too far off. */
  function setWalls() {
    const near = [...town.cells.values()].filter((c) => c.level === 2), key = near.map((c) => c.key).join(' ');
    if (key === walls) return;
    walls = key; drive.setObstacles(near.flatMap((c) => obstaclesFromHouses(stage, c.json, town.land, town.gentle)));
  }

  /** Its groves and lawns. */
  function grows(t) { const at = (o) => metres(t.origin, ...o); green?.enter(t.greens?.files || [], at, t.place); wet?.enter(t.greens?.areas, at, t.place, t.land); }
  /** Takes over a town: squares that stay keep what is built of them, also when the metres are counted from somewhere else now. */
  function enter(t) {
    const old = town, up = (old?.land?.base || 0) - (t.land?.base || 0);
    if (old) for (const [k, c] of t.cells) { const was = old.cells.get(k); if (was) { c.level = was.level; c.tile = was.tile; was.tile = null; if (up || c.at[0] !== was.at[0] || c.at[1] !== was.at[1]) c.tile?.move(c.at[0] - was.at[0], c.at[1] - was.at[1], up); } }
    if (old) for (const c of old.cells.values()) c.tile?.remove();
    town = t; walls = null; skyline?.enter(t.tall, (o) => metres(t.origin, ...o), up); skyline?.show(held()); plans?.enter(t.feet, (o) => metres(t.origin, ...o)); grows(t);
    if (t.holes) { tell('holes', { holes: t.holes }); t.until = performance.now() + 15000; }
  }

  const levelFor = (c, here) => { const [full, boxes] = HOUSES[quality], d = toCell(c, here), k = (l) => (c.level >= l ? 1.25 : 1); return d < full * k(2) ? 2 : d < boxes * k(1) ? 1 : 0; };
  /** From how high houses come down: the further off the higher, to be seen; and higher at the beginning than later, ahead of somebody who drives. */
  const highOver = (d) => (calmly ? 0 : stage.now - began < BEGINS ? 24 + 0.12 * d : 12 + 0.04 * d);
  /** The buildings of all squares that stand there, or are on their way. */
  const held = () => { const all = new Set(); for (const c of town.cells.values()) if (c.tile) for (const b of c.homes) all.add(b); return all; };
  /** Builds the square that is needed most. -> false when there is nothing to do */
  async function nextHouses() {
    if (!built) return false;
    const t = town, here = where();
    let best = null, least = Infinity, gone = false;
    for (const c of t.cells.values()) {
      const l = levelFor(c, here), d = toCell(c, here);
      if (l === c.level || (l && c.tile?.until)) continue;                              // what is still in the air comes down first
      if (l === 0) { c.tile?.remove(); c.tile = null; c.level = 0; gone = true; continue; }
      const need = d + (l > c.level ? 0 : 400);                                        // from full to boxes can wait
      if (need < least) { least = need; best = [c, l]; }
    }
    if (gone) { roofs(); skyline.show(held()); wake(1); }
    if (!best) { setWalls(); if (await plans?.next(here, stage.lonlat(...here))) { wake(2); return true; } const more = await skyline.next(here, held, { land: t.land, calm: t.gentle }); if (more) wake(1); return more; }
    const [c, l] = best, put = await built.make(c.json, { at: c.at, lines: roundCell(c, t.lines), simple: l === 1, land: t.land, calm: t.gentle, there: c.level ? [] : skyline.standing() });
    if (closed || t !== town) return true;
    const trees = built.trees.length, tile = put(c.level ? 0 : highOver(least));
    c.tile?.remove(); c.tile = tile; c.level = l; skyline.show(held()); roofs();
    if (built.trees.length !== trees) dress('plants');
    setWalls(); wake(1);
    return true;
  }

  // --- keeping up with the car ----------------------------------------------------------------
  let serving = false, trip = 0, going = false, failedAt = 0, once = 0;
  const where = () => [drive.state.x, drive.state.z];
  async function serve() {
    if (serving || going || closed || resting || !town || performance.now() < failedAt + 4000) return;
    serving = true;
    try {
      for (;;) {
        const mine = trip, v = drive.state.speed * pace, p = drive.ahead(LEAD + clamp(v * 2, 0, 60)), here = where();
        const stop = () => closed || going || mine !== trip;
        if (away(here, [0, 0]) > WORLD) { if (!(await newMiddle())) { failedAt = performance.now(); return; } break; }
        if (away(p, town.at) > TOWN_AGAIN || (town.until && performance.now() > town.until)) {
          const t = await loadTown(stage.lonlat(...drive.ahead(LEAD * 3))); if (stop()) break;
          if (town.holes) ground.centre = null;                                              // it was drawn without the streets that came now
          enter(t); dress(null, dressed ? '' : 'new'); signs(); continue;
        }
        if (!ground?.centre || away(p, ground.centre) > GROUND_AGAIN) { await need('ground'); const show = await groundFor(town, p); if (stop()) break; show(); dress(null, dressed ? '' : 'new'); wake(1); continue; }
        if (!(await nextHouses()) || stop()) break;
      }
      failedAt = 0;
    } catch (e) { failedAt = performance.now(); tell('error', { what: 'town', error: e }); } finally { serving = false; }
  }
  const keeper = setInterval(serve, 300);

  /**
   * To another place. Its ground is made ready first, then the car is there and
   * the town comes in round it. The last call wins. act(moved, was) puts the car there; moved:
   * the world has got another middle, all metres are counted from there now;
   * was: where the car stood a moment ago, whatever the middle.
   * same: it is the place where the car is, only counted from another middle: nothing comes in, the old picture fades into the new one.
   * anew: even when everything around is there already. anyway: also where the
   * map has no streets, because somebody drives there. What fails is tried again.
   */
  async function go(place, act, how = {}) {
    const { same = false, anew = false, anyway = false, tries = 5 } = how;
    const mine = ++trip, p = metres(stage.origin, ...place);
    clearTimeout(once);
    const again = () => { if (tries && mine === trip && !closed) once = setTimeout(() => { if (mine === trip && !closed) go(place, act, { ...how, tries: tries - 1 }); }, 4000); };
    if (!anew && town && !town.holes && ground?.centre && away(p, ground.centre) < 120 && away(p, where()) < 400) {
      if (going) { going = false; tell('busy', { busy: false }); }                        // the journey before this one ends here
      act(false); drive.camera.cut(); wake(AWAKE); return true;
    }
    going = true; tell('busy', { busy: true });
    try {
      const origin = away(p, [0, 0]) > WORLD / 2 ? [...place] : [...stage.origin], q = metres(origin, ...place), moved = origin.join() !== stage.origin.join();
      const t = !town || town.holes || moved || away(q, town.at) > TOWN_AGAIN ? await townAt(place, origin) : town;
      if (closed || mine !== trip) return false;
      if (!t.lines.length) {                                                              // files that did not come are not the same as no streets
        if (!t.holes && (!anyway || town?.lines.length !== 0)) tell('empty', { place });
        if (!anyway) { if (!town) enter(t); else if (t.holes) tell('holes', { holes: t.holes }); if (t.holes) again(); return false; }
      }
      await need('ground'); if (closed || mine !== trip) return false;
      // squares that stand there as boxes, close to the car: it would be seen how they change
      const near = t === town && built ? [...t.cells.values()].filter((c) => c.level === 1 && !c.tile?.until && toCell(c, q) < 45).sort((a, b) => toCell(a, q) - toCell(b, q)).slice(0, 4) : [];
      const [show, ...puts] = await Promise.all([groundFor(t, q), ...near.map((c) => built.make(c.json, { at: c.at, lines: roundCell(c, t.lines), land: t.land, calm: t.gentle }))]);
      if (closed || mine !== trip) return false;
      const begins = !town?.lines.length, far = begins || moved || !dressed || away(q, dressed) > 2 * GROUND;
      if (!begins || unsure) freeze();
      const s = drive.state, was = { place: stage.lonlat(s.x, s.z), heading: s.heading, speed: s.speed, at: route && drive.path && hold(s.metres) };      // the car has driven on meanwhile
      if (moved) { stage.setOrigin(...origin); if (route) measure(turns); }
      if (t !== town) enter(t);
      near.forEach((c, i) => { c.tile?.remove(); c.tile = puts[i](); c.level = 2; }); skyline?.show(held());
      if (far && !same) empty();
      show(); if (moved) roads(false);                                                   // the path is cut from the new streets, not from the old ones
      act(moved, was); if (!same) roads(true);
      if (far && !same) runOut();
      dress(null, same ? 'still' : far ? 'new' : ''); setWalls(); signs(); drive.camera.cut(); if (begins) comeUp();
      wake(AWAKE); return true;
    } catch (e) { if (mine === trip) { tell('error', { what: 'place', error: e }); again(); } return false; } finally { if (mine === trip) { going = false; tell('busy', { busy: false }); } }
  }
  /** The world gets a new middle under the car. The old picture stays a moment and fades. */
  function newMiddle() {
    const s = drive.state;
    return go(stage.lonlat(s.x, s.z), (moved, was) => {
      if (!moved) return;
      const m = was.at?.() || 0, playing = s.playing, gps = s.mode === 'gps';
      if (route) { onTheWay({ keep: false, from: m }); drive.seek(m); if (playing) drive.play(); }
      if (gps || !route) { if (!route) drive.setRoute(null); fresh(); drive.setPosition(...was.place, was.heading, was.speed); if (gps) inStreet({ begin: true, place: was.place }); }
    }, { same: true, anew: true, anyway: true, tries: 0 });
  }
  /** The ground runs out from under the car; what stands on it comes down, and from now on that counts as the beginning. */
  function runOut() { began = stage.now; if (calmly) return; stage.comes(RUNS_OUT); stage.frame.uCame.value.set(...where(), 0.01, 50); }
  /** The car stands alone on the sand until its town is there, seen from a little further off; then the camera comes up behind it, unless somebody has turned it meanwhile. unsure: nobody has said yet which way it looks. */
  let unsure = false, intro = false;
  function alone(set) { if (town) return; set(); if (!calmly && !intro) { intro = true; drive.camera.user.zoom = FROM_AFAR; drive.camera.user.pitch = -9 * RAD; } drive.camera.cut(); wake(2); }
  function comeUp() { if (intro && drive.camera.user.zoom === FROM_AFAR) drive.recentre(); intro = unsure = false; }
  function freeze() {
    if (!canvas.parentNode || keep) return;
    stage.render(0);                                                                      // the browser forgets the picture after showing it
    const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
    c.getContext('2d').drawImage(canvas, 0, 0);
    c.setAttribute('aria-hidden', 'true');
    c.style.cssText = `position:absolute;left:${canvas.offsetLeft}px;top:${canvas.offsetTop}px;width:${canvas.offsetWidth}px;height:${canvas.offsetHeight}px;pointer-events:none;transition:opacity .45s`;
    canvas.after(c);
    requestAnimationFrame(() => requestAnimationFrame(() => { c.style.opacity = 0; }));
    setTimeout(() => c.remove(), 700);
  }

  // --- the way to go ------------------------------------------------------------------------------
  let route = null, turns = [];
  /**
   * points: [[lon, lat], ...]. steps: [{at: [lon, lat], turn: 'left' | 'right' | 'bearleft' | 'bearright' | 'uturn' | null, ar, en}], in order.
   * from: metres along the way to begin with, or what `spot` said. stay: the car stays where it is and goes on from there.
   */
  /** How long the car blinks after a turn: until it is round the corner, or over in the other lane. */
  const AFTER = { left: 10, right: 10, bearleft: 22, bearright: 22, uturn: 22 };
  /** The route for the car, with the places where it has to blink. Without an aim these are the corners at junctions. */
  function onTheWay(how = {}) {
    drive.setRoute(route, { ...how, aim: !cruising });
    if (!cruising) drive.signal(turns.filter((t) => AFTER[t.turn]).map((t) => ({ metres: t.metres, side: /right/.test(t.turn) ? 1 : -1, after: AFTER[t.turn] })));
  }
  /** What a journey still waits for while its place loads. A slider moved meanwhile must not lose that it was to drive, or which journey it is. */
  let due = null;
  function setOff(m, moved) {
    const now = due, playing = now ? now.play : drive.state.playing; due = null;
    if (now || moved || !drive.path) onTheWay({ keep: false, from: m });
    drive.seek(m); if (playing) drive.play();
    if (now) signs();
  }
  async function setRoute(points, steps = [], { from = 0, play = false, stay = false } = {}) {
    cruising = false; due = null;
    if (!points || points.length < 2) { route = null; turns = []; drive.setRoute(null); furniture?.setRoute([]); wake(1); return true; }
    route = points; measure(steps);
    const at = typeof from === 'number' ? hold(clamp(from, 0, turns.total)) : () => metresOf(from);
    if (stay && town) { onTheWay(); if (play) drive.play(); signs(); wake(AWAKE); return true; }
    alone(() => { unsure = false; onTheWay({ keep: false, from: at() }); drive.seek(at()); });      // the way lies there before the streets do
    due = { play };
    return go(pointAt(at()).place, (moved) => setOff(at(), moved), { anyway: true });
  }
  /** A place on the route, as a piece of it and a part of that piece: its metres change with the middle of the world. */
  const metresOf = ({ i, f }) => { const { sum } = turns, k = clamp(i, 0, sum.length - 2); return sum[k] + f * (sum[k + 1] - sum[k]); };
  const hold = (m) => { const q = pointAt(m); return () => metresOf(q); };
  /** Lengths along the route, and where on it each step begins. In metres from today's middle of the world, as the drive counts. */
  function measure(steps) {
    const points = route;
    const o = stage.origin, line = points.map((p) => metres(o, ...p)), sum = [0];
    for (let i = 1; i < line.length; i++) sum.push(sum[i - 1] + away(line[i - 1], line[i]));
    let k = 0;
    turns = steps.map((s) => {                                                            // where along the way each turn is
      const p = metres(o, ...s.at); let best = k, least = Infinity;
      for (let i = k; i < line.length; i++) { const d = away(line[i], p); if (d < least) { least = d; best = i; } if (d > least + 400 && least < 1) break; }
      k = best; return { ...s, metres: sum[best] };
    });
    turns.total = sum[sum.length - 1]; turns.sum = sum;
  }

  /** No aim, just a drive through the streets around. It goes on until somebody stops it or gives it a route. */
  let cruising = false, lookAgain = 0;
  function cruise() {
    if (!town?.lines.length) return false;
    const s = drive.state;
    let head = [], to = s.heading, begin;
    if (cruising) { begin = stage.local(...route[route.length - 1]); to = headingAtEnd(); } else {
      const l = streetAt(where(), to, 60); if (!l) return false;                            // from where the car stands to the end of its street
      const on = l.line.oneway || Math.abs(turned(l.h, to)) <= 90, rest = on ? l.line.pts.slice(l.i) : l.line.pts.slice(0, l.i).reverse();
      head = [[l.x, l.z], ...rest]; begin = head[head.length - 1];
      const a = head[head.length - 2]; to = Math.atan2(begin[0] - a[0], a[1] - begin[1]) / RAD;
    }
    // real streets if there are any here, else lanes and tracks as well
    town.nets ??= [router(town.lines.filter((l) => l.cls <= 7)), router(town.lines)];
    const dir = (a, b) => Math.atan2(b[0] - a[0], a[1] - b[1]) / RAD;
    for (const net of town.nets) {
      const start = net.near(...begin); if (net.nodes.length < 2 || away(net.nodes[start], begin) > 25) continue;
      const far = net.nodes.map((q, n) => ({ n, d: away(q, begin), off: Math.abs(turned(to, dir(begin, q))) })).filter(({ n }) => away(net.nodes[n], town.at) < TOWN - 250);
      // a long way straight ahead is best, then any way without a U-turn, and out of a dead end a U-turn too
      for (const [least, most, wide, first] of [[450, 1300, 100, 100], [150, 1700, 180, 100], [60, 1700, 180, 181]]) {
        const ends = far.filter((e) => e.d > least && e.d < most && e.off < wide);
        for (let i = 0; i < 6 && ends.length; i++) {
          const [{ n }] = ends.splice(Math.floor(Math.random() * ends.length), 1), w = net.way(start, n);
          if (!w || w.length < 2 || Math.abs(turned(to, dir(w[0], w[1]))) > first) continue;
          const from = cruising ? s.metres : 0;
          route = (cruising ? route : head.map((p) => stage.lonlat(...p))).concat(w.slice(1).map((p) => stage.lonlat(...p))); measure([]); cruising = true;
          const playing = s.playing || !s.speed; onTheWay({ from }); if (playing) drive.play(); furniture?.setRoute([]); wake(AWAKE);
          return true;
        }
      }
    }
    return false;
  }
  const headingAtEnd = () => { const a = route[route.length - 2], b = route[route.length - 1]; return Math.atan2((b[0] - a[0]) * Math.cos(a[1] * RAD), b[1] - a[1]) / RAD; };

  /** Metres along the way -> {place: [lon, lat], heading, i: which piece, f: how far on it, 0 to 1} */
  function pointAt(m) {
    const { sum } = turns; let i = 0, j = sum.length - 1;
    while (j - i > 1) { const k = (i + j) >> 1; if (sum[k] <= m) i = k; else j = k; }
    const f = clamp((m - sum[i]) / Math.max(sum[j] - sum[i], 1e-9), 0, 1), a = route[i], b = route[j];
    return { place: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], heading: Math.atan2((b[0] - a[0]) * Math.cos(a[1] * RAD), b[1] - a[1]) / RAD, i, f };
  }
  /** Road signs some way before each turn that lies in the town that is loaded: over a wide road, beside a small one. */
  function signs() {
    if (!furniture) return;
    if (!route || !town) { furniture.setRoute([]); return; }
    const boards = [];
    let before = 0;
    for (const t of turns) {
      const free = t.metres - before; before = t.metres;
      if (free < 45 || !t.turn) continue;
      const lead = clamp(free * 0.5, 30, 110), q = pointAt(t.metres - lead), p = metres(stage.origin, ...q.place);
      if (away(p, town.at) > TOWN - 100) continue;
      const l = streetAt(p, q.heading), w = l ? l.width : 7, wide = w >= 10, h = q.heading * RAD, side = wide ? 0 : w / 2 + 1.5;
      const x = p[0] + Math.cos(h) * side, z = p[1] + Math.sin(h) * side, floor = town.stand(p[0], p[1], null, h);
      boards.push({ x, z, y: wide || floor.on ? floor.y : high(town.land, x, z) + 0.15, h: q.heading, w: wide ? w + 1.4 : 0, k: wide ? 1 : l && l.cls <= 4 ? 0.76 : 0.5, ar: t.ar || '', en: t.en || '', arrow: t.turn, metres: lead });
    }
    furniture.setRoute(boards);
  }
  /** The street under a place -> {line, i: the piece ends at this point of it, width, cls, oneway, x, z, h: its direction there, d: metres away} */
  function streetAt(p, want = null, reach = 9) {
    let best = null, least = reach;
    for (const l of town?.lines || []) {
      for (let i = 1; i < l.pts.length; i++) {
        const a = l.pts[i - 1], b = l.pts[i], ux = b[0] - a[0], uz = b[1] - a[1], n = ux * ux + uz * uz; if (n < 1e-6) continue;
        const f = clamp(((p[0] - a[0]) * ux + (p[1] - a[1]) * uz) / n, 0, 1), x = a[0] + ux * f, z = a[1] + uz * f; let d = Math.hypot(x - p[0], z - p[1]), h = Math.atan2(ux, -uz) / RAD;
        if (want !== null) { const off = Math.abs(turned(h, want)); d += (l.oneway ? off : Math.min(off, 180 - off)) * 0.06; }
        if (d < least) { least = d; best = { line: l, i, cls: l.cls, width: l.width, oneway: l.oneway, x, z, h, d }; }
      }
    }
    return best;
  }
  /** No journey: stands in the street nearest to a place, on the right side of it and clear of parked cars. */
  function look(lon, lat, to = null) {
    route = null; turns = []; cruising = false; drive.setRoute(null);
    alone(() => { unsure = to === null; fresh(); drive.jump(); drive.setPosition(lon, lat, to ?? 0); });
    return go([lon, lat], () => {
      const p = stage.local(lon, lat), l = streetAt(p, to, 160);
      let h = to ?? 0, x = p[0], z = p[1];
      if (l) {
        const parked = (ground?.plan?.places || []).filter((q) => q.k === 'car').map((q) => [q.x, q.z]);
        ({ x, z, h } = standing(l.line.pts, l.i, [l.x, l.z], { back: to !== null && !l.oneway && Math.abs(turned(l.h, to)) > 90, side: l.oneway ? 0 : l.width / 4, parked })); h /= RAD;
      }
      drive.pause(); fresh(); drive.jump(); drive.setPosition(...stage.lonlat(x, z), (h + 720) % 360); signs();        // without a speed: at 0 km/h a compass is not believed
    });
  }
  /**
   * Somebody drives and has not said where to: the car is on the street that suits what the phone has said lately (follow.js),
   * or, where there is none, where the phone says. heard: that, for streets that load later. They are told all of it.
   */
  let follower = null, streets = null, heard = [];
  function hear(lon, lat, to, speed, age, gone) {
    const at = performance.now() / 1000 - age, before = heard[heard.length - 1]; if (before && at - before.at > 90) heard = [];
    heard.push({ lon, lat, to, speed, at, gone }); if (heard.length > 25) heard.shift();
  }
  /** begin: the car stands in none of these streets yet. place: where it is seen, when that is to stay so. */
  function inStreet({ begin = false, place = null } = {}) {
    if (route || !lanes || !heard.length) return;
    if (!town?.lines.length) { drive.guess(null); return; }
    const anew = streets !== town.lines, all = anew ? heard : heard.slice(-1); let r = null;
    if (anew) { streets = town.lines; follower = createFollow(streets); }
    all.forEach((q, i) => {
      const before = heard[heard.length - all.length + i - 1];
      r = follower.fix(...stage.local(q.lon, q.lat), { h: q.to === null ? null : q.to * RAD, v: q.speed, dt: before ? clamp(q.at - before.at, 0.2, 90) : 1, anew: (anew || begin) && i === all.length - 1 });
    });
    if (!r) { drive.guess(null); return; }
    if (!r.way) return;
    if (begin && !place) drive.jump();
    drive.guess(r.way.map((p) => stage.lonlat(...p)), { at: place || stage.lonlat(...r.at), age: place ? 0 : clamp(performance.now() / 1000 - heard[heard.length - 1].at, 0, 3), atOnce: begin });
  }
  const fresh = () => { drive.state.mode = 'still'; };                                    // the next position is a new beginning, not a move
  /** Where the car really is. speed in m/s; heading and speed may be null. age: how many seconds ago that was; gone: {m, v}, what it has done since, or null. */
  function setPosition(lon, lat, to = null, speed = null, age = 0, gone = null) {
    if (cruising) unroute();                                                              // that way was only made up
    hear(lon, lat, to, speed, age, gone);
    const off = away(stage.local(lon, lat), where()), far = off > 300 || !town;
    if (going) return Promise.resolve(false);
    if (far) alone(() => { unsure = to === null; fresh(); drive.setPosition(lon, lat, to, speed, age, gone); });
    if (far) return go([lon, lat], (moved) => {
      const q = heard[heard.length - 1] || { lon, lat, to, speed };                        // it has driven on while its place was loading
      if (route) { if (moved) onTheWay({ keep: false }); } else { drive.setRoute(null); drive.jump(); }
      fresh(); drive.setPosition(q.lon, q.lat, q.to, q.speed, q.at ? clamp(performance.now() / 1000 - q.at, 0, 12) : 0, q.gone); inStreet({ begin: true });
    }, { anyway: true });
    const begin = drive.state.mode !== 'gps'; if (begin && !route && off > 5) drive.jump();
    drive.setPosition(lon, lat, to, speed, age, gone); inStreet({ begin }); wake(AWAKE);
    return Promise.resolve(true);
  }
  function unroute() { route = null; turns = []; cruising = false; drive.setRoute(null); signs(); }
  /** The same without a journey, whatever there was before. */
  function follow(...at) { if (route) unroute(); return setPosition(...at); }
  /** Nobody says any more where the car is. */
  function stay() { heard = []; streets = null; if (drive.state.mode === 'gps') drive.stop(); wake(1); }
  function seek(m) {
    if (!route) return Promise.resolve(false);
    const at = hold(clamp(m, 0, turns.total));
    return go(pointAt(at()).place, (moved) => setOff(at(), moved), { anyway: true });
  }

  // --- pictures -------------------------------------------------------------------------------------
  let raf = 0, resting = false, silent = false, last = 0, awake = 0, told = 0, named = 0, street = null, size = [300, 150], inset, step = 0, times = [], gaps = [], card = null, failed = -1, good = 0, seen = false, stilled = 0;
  const wake = (seconds = 1) => { awake = Math.max(awake, performance.now() + seconds * 1000); if (!raf && !closed && !resting && !silent && sky) { last = performance.now(); times = []; raf = requestAnimationFrame(frame); } };
  function frame(now) {
    raf = 0; if (closed || resting) return;
    const gap = Math.max(0, now - last) / 1000, dt = clamp(gap, 0, drive.state.mode === 'gps' ? 5 : 0.1); last = now;       // a played journey may wait for a slow picture, a real car does not
    const building = later.length; if (building) JOBS[later.shift()]();
    const c = stage.frame.uCame.value, k = (stage.now - began) / RUNS_OUT; if (c.w > 0) { if (k >= 1) c.w = 0; else { c.w = 50 + 250 * k; c.z = c.w + 1700 * k * k * k; } }
    const coming = stage.now < stage.until || c.w > 0; if (coming ? now - stilled > 120 : stilled) { stage.still(); stilled = coming ? now : 0; }      // their shadows come down with them
    stage.render(dt, Math.min(gap, 0.4));
    if (!seen) { seen = true; tell('seen'); }
    const s = drive.state;
    if (cruising && s.playing && s.total - s.metres < 250 && now > lookAgain && !cruise()) lookAgain = now + 1500;      // the search takes longer than a picture
    if (now - named > 900) { named = now; const l = town && streetAt(where(), s.heading, 8); street = l && (l.line.name || l.line.nameEn) ? { ar: l.line.name, en: l.line.nameEn } : null; }
    if (now - told > 180) { told = now; const [lon, lat] = stage.lonlat(s.x, s.z); tell('drive', { lon, lat, street, heading: s.heading, speed: s.said, limit: s.limit, sure: s.sure, metres: s.metres, total: s.total, next: s.next, mode: s.mode, playing: s.playing, arrived: s.arrived, onRoute: s.onRoute, touched: s.touched && !!town }); }
    if (building || coming || going || !built) times = []; else keepUp(Math.min(gap, 2));      // what is being built says nothing about how fast the pictures come
    if (gap > 0 && gap < 10) { gaps.push(gap * 1000); if (gaps.length > 180) gaps.shift(); }        // longer: somebody was looking at something else
    if (s.playing || s.speed > 0.05 || s.blink || later.length || coming || stage.now < stage.until || sky?.moving || now < awake) raf = requestAnimationFrame(frame);
  }
  /** Fewer pixels when the pictures come too slowly; more again when there is time. Where they take ages it is found out by the clock, and the way down is one step. */
  function keepUp(gap) {
    times.push(gap); if (times.length < 50 && (times.length < 6 || times.reduce((a, b) => a + b, 0) < 3)) return;
    const middle = times.sort((a, b) => a - b)[times.length >> 1] * 1000, least = RATIOS.length - 1; times = [];
    if (middle > 36) {
      good = 0;
      if (step < least) { failed = step; step = middle > 80 ? least : step + 1; fit(); } else tell('slow', { ms: Math.round(middle), quality });
    } else if (middle < 19 && step > 0 && step - 1 !== failed && ++good > 8) { good = 0; step--; fit(); }
  }
  function fit() { stage.resize(size[0], size[1], Math.min(globalThis.devicePixelRatio || 1, stage.q.ratio) * RATIOS[step], inset); wake(1); }
  function resize(w, h, free) { size = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))]; inset = free; fit(); }

  const lost = (e) => { e.preventDefault(); if (!closed) { tell('lost'); close(); } };
  canvas.addEventListener('webglcontextlost', lost);
  function close() {
    if (closed) return; closed = true;
    cancelAnimationFrame(raf); clearInterval(keeper); clearTimeout(once); clerk.close(); paths.close(); ground?.dispose(); plans?.dispose(); green?.dispose(); wet?.dispose(); sky?.dispose(); letGo();
    for (const name of ['pointerdown', 'pointermove', 'wheel']) canvas.removeEventListener(name, touch);
    canvas.removeEventListener('webglcontextlost', lost);
    stage.dispose();
  }

  const view = {
    stage, drive, parts, state: drive.state, quality, get sky() { return sky; },
    setRoute, seek, look, setPosition, follow, stay, cruise, resize, close, wake,
    /** The same route, its steps with names that came later. */
    renameTurns(steps) { if (route && steps.length === turns.length) { turns.forEach((t, i) => Object.assign(t, steps[i], { metres: t.metres })); signs(); wake(1); } },
    /** The steps given with the route, each with `metres` along it. */
    get turns() { return turns; }, get cruising() { return cruising; }, get route() { return route; },
    /** Where on its route the car is, for setRoute() in another view of the same route: metres would not be the same there. */
    get spot() { if (!route || !drive.path) return null; const { i, f } = pointAt(drive.state.metres); return { i, f }; },
    /** Goes along the route, or for a drive when there is none. -> false where there is no street to drive on */
    play() { let ok = true; if (due) due.play = true; else if (route) drive.play(); else ok = cruise(); wake(AWAKE); return ok; }, pause() { if (due) due.play = false; drive.pause(); wake(AWAKE); },
    /** How many times faster than real a journey is played. */
    setPace(k) { pace = k; },
    recentre() { drive.recentre(); wake(3); },
    /** Nobody looks at it: no pictures and nothing fetched until rest(false). A canvas that is not on the page is not held back by the screen, it would paint as fast as it can. */
    rest(yes) { if (yes === resting) return; resting = yes; if (yes) { cancelAnimationFrame(raf); raf = 0; } else wake(3); },
    setMode(m) { stage.setMode(m); wake(3); },
    /** How the last pictures came, in thousandths of a second, and what is in one of them. */
    rate() {
      const all = [...gaps].sort((a, b) => a - b), at = (f) => all[Math.floor((all.length - 1) * f)] || 0, { triangles, calls } = stage.renderer.info.render, el = stage.renderer.domElement;
      if (card === null) { const gl = stage.renderer.getContext(), named = gl.getExtension('WEBGL_debug_renderer_info'); card = named ? gl.getParameter(named.UNMASKED_RENDERER_WEBGL) : ''; }      // once: the answer waits for the picture that is being painted
      return { count: all.length, middle: at(0.5), slowest: at(0.95), triangles, calls, quality, width: el.width, height: el.height, ratio: RATIOS[step], card };
    },
    get town() { return town; }, get busy() { return going; }, get ratio() { return RATIOS[step]; }, get idle() { return !raf; },
    /** Resolves when everything around the car is there. For tests and pictures. Nothing is painted meanwhile: without a graphics card one picture takes seconds, and the town comes in forty of them. */
    async settled() {
      for (const name of Object.keys(PARTS)) while (!closed && !parts[name]) await need(name).catch(() => new Promise((ok) => { setTimeout(ok, 500); }));
      await sky.ready;
      silent = true; cancelAnimationFrame(raf); raf = 0;
      try {
        while (!closed) {
          await calm(); if (later.length) { JOBS[later.shift()](); continue; }
          if (going || serving) { await new Promise((ok) => { setTimeout(ok, 50); }); continue; }
          await serve();
          if (!built.land() && !going && !serving && !later.length) break;                   // nothing hangs in the air any more, and what waited for that goes on
        }
      } finally { silent = false; }
      stage.land(); furniture.land(); stage.frame.uCame.value.w = 0; const u = drive.camera.user; if (u.home) { u.yaw = u.pitch = u.zoom = 0; u.home = false; drive.camera.cut(); } stage.still(); wake(1);
    },
  };
  // the sky before anything else, the car with it if it is as quick, and the first town at the same time: that takes the longest
  first = { place: [...at], origin: stage.origin.join(), town: loadTown([...at]) }; first.town.catch(() => {});
  bring('car');
  try { sky = await createSky(stage); await stage.ready(); } catch (e) { close(); throw e; }
  if (closed || stage.renderer.getContext().isContextLost()) { close(); throw new Error('the graphics card was taken away'); }
  (async () => { for (const pair of [['car', 'ground'], ['houses', 'furniture'], ['plants', 'parked']]) await Promise.all(pair.map(bring)); })();
  return view;
}
