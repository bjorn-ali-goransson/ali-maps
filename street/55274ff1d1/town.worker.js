// The streets round a place, from the map's own tiles, away from the page.
//
//   in   {areas, heights}, once
//        heights: {base, regions} of h/index.json, or null: level land
//        {id, origin: [lon, lat], centre: [lon, lat], radius}
//   out  {id, lines: [{cls, oneway, width, name, speed, pts: [[x, z], ...]}], holes, land, calm, flat, own}
//        land: how high the ground is there, or null (land.js); calm: the same without short waves
//        flat: the lines that lie on it; own: stretches with a height of their own, on bridges, on ramps and in tunnels (decks.js)
//
// Shape, class and width come from the drawing tiles, which is what the flat
// map shows. Names and speed limits are in the routing tiles, so each line
// takes them from the piece of road that lies under its middle.
//
// `areas` is what the page knows about each area, finest map first:
//   {base, zoom, suffix, tiles: [[x, y], ...], route: index of the routing tiles}

import { get } from './get.js';
import { calmLand, landAround, pave } from './land.js';
import { split } from './decks.js';

const E7 = 1e-7, DEG = Math.PI / 180;

/** Raw files by address, the newest last. A long drive must not fill the memory. */
const files = new Map();
async function file(url, how) {
  if (!files.has(url)) {
    files.set(url, get(url, how));
    if (files.size > 90) files.delete(files.keys().next().value);
  }
  try { return await files.get(url); } catch (e) { files.delete(url); throw e; }
}

const tileOf = (lon, lat, z) => {
  const n = 2 ** z, r = lat * DEG;
  return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)];
};

/** LPM3: the drawing tiles. */
function drawn(buffer) {
  const v = new DataView(buffer), out = [];
  if (v.getUint32(0, true) !== 0x334d504c) throw new Error('not an LPM3 tile');
  const n = v.getUint32(4, true);
  for (let i = 0, o = 8; i < n; i++) {
    const k = v.getUint16(o + 4, true), l = { cls: v.getUint8(o), oneway: v.getUint8(o + 1) !== 0, width: v.getUint16(o + 2, true) / 10, pts: [] };
    o += 6;
    for (let p = 0; p < k; p++, o += 8) l.pts.push([v.getInt32(o, true) * E7, v.getInt32(o + 4, true) * E7]);
    if (k > 1) out.push(l);
  }
  return out;
}

/** LPR1: the routing tiles. Only what a line needs to know about its road. */
function routed(buffer) {
  const v = new DataView(buffer), out = [];
  if (v.getUint32(0, true) !== 0x3152504c) throw new Error('not an LPR1 tile');
  let o = 4, n = v.getUint16(o, true); o += 2;
  for (; n > 0; n--) o += 2 + v.getUint16(o, true);
  const nodes = new Map();
  n = v.getUint32(o, true); o += 4;
  for (; n > 0; n--, o += 12) nodes.set(v.getUint32(o, true), [v.getInt32(o + 4, true) * E7, v.getInt32(o + 8, true) * E7]);
  n = v.getUint32(o, true); o += 4;
  for (; n > 0; n--) {
    const e = { cls: v.getUint8(o + 8), limit: v.getUint16(o + 10, true), pace: v.getUint16(o + 12, true) / 10, name: v.getUint16(o + 18, true), pts: [] }, k = v.getUint16(o + 20, true);
    const a = nodes.get(v.getUint32(o, true)), b = nodes.get(v.getUint32(o + 4, true));      // its ends are nodes, the shape is only what lies between
    o += 22;
    if (a) e.pts.push(a);
    for (let p = 0; p < k; p++, o += 8) e.pts.push([v.getInt32(o, true) * E7, v.getInt32(o + 4, true) * E7]);
    if (b) e.pts.push(b);
    out.push(e);
  }
  return out;
}

let areas = [], heights = null;

/** Tiles of heights are packed: a browser that cannot open them sees level land. */
async function height(path) {
  const b = await file(`${heights.base}/${path}`, 'arrayBuffer'); if (new Uint8Array(b, 0, 2).join() !== '31,139') return b;
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
}
/** The land under a town, and which of its streets lie on it. */
async function lie(job, found) {
  let land = null; const near = ([lon, lat], [w, s, e, n]) => lon > w - 0.12 && lon < e + 0.12 && lat > s - 0.1 && lat < n + 0.1, city = heights?.regions.find((r) => near(job.centre, r.box) || near(job.origin, r.box));
  if (city && typeof DecompressionStream !== 'undefined') try { land = await landAround(city, height, job.origin, job.centre); } catch { found.holes++; }
  const { flat, own, low, rest } = split(found.lines, land?.decks, land), calm = calmLand(land); if (land) { land.decks = null; land.paths = pave(low, rest); }
  return { ...found, land, calm, flat, own };
}

async function town({ origin, centre, radius }) {
  const kx = 111320 * Math.cos(origin[1] * DEG), ky = 111132;
  const flat = ([lon, lat]) => [(lon - origin[0]) * kx, -(lat - origin[1]) * ky];
  const [cx, cz] = flat(centre), dLon = radius / kx, dLat = radius / ky;
  const near = (tiles, z) => {
    const [x0, y0] = tileOf(centre[0] - dLon, centre[1] + dLat, z), [x1, y1] = tileOf(centre[0] + dLon, centre[1] - dLat, z);
    return tiles.filter(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1);
  };
  const area = areas.find((a) => near(a.tiles, a.zoom).length);
  if (!area) return { lines: [], holes: 0 };
  let holes = 0;
  const lost = () => { holes++; return null; };

  // --- the shapes ---------------------------------------------------------------
  const sheets = await Promise.all(near(area.tiles, area.zoom).map(([x, y]) => file(`${area.base}/${x}_${y}${area.suffix}.alimap`, 'arrayBuffer').catch(lost)));
  const lines = [], seen = new Set();
  for (const s of sheets) {
    if (!s) continue;
    for (const l of drawn(s)) {
      // a road that crosses the edge of a tile is in both
      const key = `${l.cls}|${l.pts.length}|${l.pts[0]}|${l.pts[l.pts.length - 1]}`;
      if (seen.has(key)) continue;
      const pts = l.pts.map(flat);
      let d = Infinity;
      for (let i = 0; i + 1 < pts.length && d > radius; i++) d = Math.min(d, away(cx, cz, pts[i], pts[i + 1]));
      if (d > radius) continue;
      seen.add(key);
      lines.push({ cls: l.cls, oneway: l.oneway, width: l.width, name: null, nameEn: null, speed: null, lanes: null, pts });
    }
  }

  // --- their names and limits ------------------------------------------------------
  const r = area.route, fine = r && r.levels && r.levels.fine;
  if (fine && lines.length) {
    const keys = near(fine.tiles, fine.zoom), at = (path, [x, y]) => `${area.base}/route/${path.replace('{x}', x).replace('{y}', y)}`;
    const [roads, lists] = await Promise.all([
      Promise.all(keys.map((k) => file(at(fine.path, k), 'arrayBuffer').catch(lost))),
      r.names ? Promise.all(keys.map((k) => file(at(r.names, k), 'json').catch(lost))) : [],
    ]);
    const names = Object.assign({}, ...lists.filter(Boolean)), CELL = 60, grid = new Map();
    for (const buffer of roads) {
      if (!buffer) continue;
      for (const e of routed(buffer)) {
        if (e.cls > 14) continue;                                             // a turn, not a road
        const pts = e.pts.map(flat);
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i], b = pts[i + 1], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / CELL)), was = new Set();
          for (let k = 0; k <= n; k++) {
            const c = `${Math.floor((a[0] + (b[0] - a[0]) * k / n) / CELL)},${Math.floor((a[1] + (b[1] - a[1]) * k / n) / CELL)}`;
            if (was.has(c)) continue;
            was.add(c);
            if (!grid.has(c)) grid.set(c, []);
            grid.get(c).push([a, b, e]);
          }
        }
      }
    }
    for (const l of lines) {
      const i = l.pts.length >> 1, a = l.pts[i - 1], b = l.pts[i], x = (a[0] + b[0]) / 2, z = (a[1] + b[1]) / 2;
      let best = null, least = 2.5;
      for (let gx = -1; gx <= 1; gx++) {
        for (let gz = -1; gz <= 1; gz++) {
          for (const [p, q, e] of grid.get(`${Math.floor(x / CELL) + gx},${Math.floor(z / CELL) + gz}`) || []) {
            const d = away(x, z, p, q) + (e.cls === l.cls ? 0 : 1);
            if (d < least) { least = d; best = e; }
          }
        }
      }
      if (!best) continue;
      const name = names[best.name];
      if (name) { if (/[\u0600-\u06ff]/.test(name)) l.name = name; else l.nameEn = name; }
      l.speed = best.limit || null;
    }
  }
  return { lines, holes };
}

function away(x, z, [ax, az], [bx, bz]) {
  const ux = bx - ax, uz = bz - az, n = ux * ux + uz * uz;
  const t = n < 1e-9 ? 0 : Math.max(0, Math.min(1, ((x - ax) * ux + (z - az) * uz) / n));
  return Math.hypot(ax + ux * t - x, az + uz * t - z);
}

onmessage = async ({ data }) => {
  if (data.areas) { areas = data.areas; heights = data.heights || null; return; }
  try { postMessage({ id: data.id, ...await lie(data, await town(data)) }); } catch (e) { postMessage({ id: data.id, error: String(e.stack || e) }); }
};
