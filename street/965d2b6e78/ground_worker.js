// Works out the ground around a place while the picture goes on. {lines, houses, origin, land, own}: the town from now on. {id, centre, radius, farAt}: the ground there.
import { plan } from './plan.js';
import { build } from './ground_build.js';
import { grounds, raise } from './decks.js';

let town = null;
onmessage = ({ data }) => {
  if (data.lines) { town = { ...data, decks: null, told: false }; return; }
  try {
    const t0 = performance.now();
    town.decks ??= raise(town.own || [], town.lines, town.land, town.origin); town.flat ??= town.own?.length ? grounds(town.lines, town.own, town.land) : town.lines;
    const p = plan({ lines: town.flat, houses: town.houses, origin: town.origin, centre: data.centre, radius: data.radius }), t1 = performance.now();
    const all = build({ plan: p, lines: town.lines, centre: data.centre, farAt: data.farAt, land: town.land, own: town.own, decks: town.decks }), give = new Set();
    if (!town.told) { all.decks = { road: town.decks.road, wall: town.decks.wall }; town.told = true; town.decks = { holes: town.decks.holes, places: town.decks.places }; }      // once for each town
    const look = (o) => { if (ArrayBuffer.isView(o)) give.add(o.buffer); else if (o && typeof o === 'object' && !Array.isArray(o)) Object.values(o).forEach(look); };
    look(all);
    postMessage({ id: data.id, all, plan: Math.round(t1 - t0), build: Math.round(performance.now() - t1) }, [...give]);
  } catch (e) { postMessage({ id: data.id, error: String(e.stack || e) }); }
};
