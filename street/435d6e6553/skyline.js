/**
 * What rises high over the roofs is seen for kilometres: towers, long before the houses round them are drawn.
 *
 *   const skyline = openSkyline({ make, over })
 *     make(json, options)   -> Promise of put(high) -> a tile of houses.js, for one building
 *     over(metres)          how high things that far away are when they begin to come down
 *   skyline.enter(docs, at, up)      the towers of a new town: [{key, json}], where a file's origin is, in metres, and how much higher all heights are now
 *   await skyline.next(here, near, land)   one tower comes or goes -> false when there is nothing to do
 *   skyline.show(near)               near: the buildings that the houses close by hold already. None is drawn twice
 *
 * The files are made by services/maps/houses.py (_for_miles). A tower here has the very bodies, windows and colours that
 * it has among the houses as plain boxes, so that nobody sees how one takes the place of the other.
 */

/** Metres: what is 90 m high is lost in the haze after two and a half kilometres, the highest towers after five. There the ground ends too. */
export const FARTHEST = 4500;
export const reachOf = (top) => Math.min(FARTHEST, 1600 + 10 * top);
/** What has come stays this much longer, or a car that turns round at that distance would see it come and go. */
const STAYS = 1.08;
/** Nearer than this the land is known in full. A tower that was built further off is built once more, or it would stand a little too high or too low. */
const FINE = 1200;
export const homeOf = (id) => String(id).split('-')[0];

/** The buildings of a file, each as a file of its own: Map of number -> {json, x, z: its middle from the file's origin, top} */
export function towersOf(json) {
  const out = new Map();
  for (const s of json.solids) {
    const b = homeOf(s.id); let t = out.get(b);
    if (!t) out.set(b, t = { json: { v: json.v, name: b, origin: json.origin, solids: [], looks: json.looks?.[b] && { [b]: json.looks[b] } }, box: [1e9, 1e9, -1e9, -1e9], top: 0 });
    t.json.solids.push(s); t.top = Math.max(t.top, s.z[1]);
    for (const [e, n] of s.r) t.box = [Math.min(t.box[0], e), Math.min(t.box[1], n), Math.max(t.box[2], e), Math.max(t.box[3], n)];
  }
  for (const t of out.values()) { t.x = (t.box[0] + t.box[2]) / 2; t.z = -(t.box[1] + t.box[3]) / 2; delete t.box; }
  return out;
}

export function openSkyline({ make, over = () => 0 }) {
  let towers = new Map();                                 // number -> {json, x, z, top, at, tile}
  const away = (t, [x, z]) => Math.hypot(t.at[0] + t.x - x, t.at[1] + t.z - z);
  return {
    get towers() { return towers; },
    /** A tower that stays keeps what is built of it, also when the metres are counted from somewhere else now. */
    enter(docs, at, up = 0) {
      const old = towers; towers = new Map();
      for (const { json } of docs) {
        const o = at(json.origin);
        for (const [b, t] of towersOf(json)) {
          const was = old.get(b); towers.set(b, t); t.at = o; t.tile = null; t.coarse = was?.coarse;
          if (was?.tile) { t.tile = was.tile; was.tile = null; const dx = o[0] - was.at[0], dz = o[1] - was.at[1]; if (dx || dz || up) t.tile.move(dx, dz, up); }
        }
      }
      for (const t of old.values()) t.tile?.remove();
    },
    show(near) { for (const [b, t] of towers) if (t.tile) t.tile.mesh.visible = !near.has(b); },
    /** Those that stand there for whoever looks: the houses close by put theirs in the same place, and it does not come down once more. */
    standing: () => [...towers].filter(([, t]) => t.tile?.mesh.visible).map(([b]) => b),
    async next(here, near, options) {
      let best = null, least = Infinity;
      for (const [b, t] of towers) {
        const d = away(t, here), far = reachOf(t.top);
        if (t.tile && d > far * STAYS) { t.tile.leave(over(d)); t.tile = null; return true; }
        if ((!t.tile || (t.coarse && d < FINE)) && d < far && d < least) { least = d; best = [b, t]; }
      }
      if (!best) return false;
      const [b, t] = best, all = towers, was = t.tile, put = await make(t.json, { ...options, at: t.at, simple: true });
      if (all !== towers) return true;          // another town came meanwhile
      t.tile = put(was || near().has(b) ? 0 : over(least)); was?.remove(); t.coarse = !!options.land && least > FINE; t.tile.mesh.visible = !near().has(b);
      return true;
    },
  };
}
