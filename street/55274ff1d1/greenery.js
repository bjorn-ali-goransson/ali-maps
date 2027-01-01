/**
 * What grows beyond the street: groves of palms, gardens, lawns, where the satellite picture shows them.
 *
 *   const green = openGreenery({ T, ground, quality })
 *   green.enter(files, at, middle, lat)        another town: [{key, json}], how [lon, lat] comes to metres there, the car's place
 *   green.trees({ here, plan, land, born })    -> places for plants.js: the trees round the car. born: when new ones begin to come in
 *   green.lawn(x, z)                          how much grass is there, 0 to 3
 *   green.frame(dt)                            it fades in once
 *
 * The files hold, for cells of 4.3 m, how much of each is crowns and how much is grass (services/maps/greenery.py). That becomes
 * one picture from above: the ground wears it (GREEN in ground_glsl.js), as lawn, as the soil of a grove, and beyond the last
 * tree that stands there as the green of their crowns. Where exactly a tree stands nobody has read: each is set by dice that fall
 * the same way every time, as close together as the crowns say.
 */

import { high } from './land.js';

const SIDE = 512, ZOOM = 14;
/** Cells on a side of the picture, and how far from the car trees stand, in metres; and how many at the most. */
const SIZE = { low: [512, 170, 1500], mid: [1024, 300, 4200], high: [1024, 430, 8000] };
/** From tree to tree in a grove, in cells: 6.5 m, as palms are planted. */
const STEP = 1.5;
/** How likely one stands where the crowns cover so much. */
const LUCK = [0, 0.34, 0.68, 0.97];
/** North of it, in Riyadh and Medina, groves are palms. In Mecca they are leafy trees. */
const PALMS = 23;

const dice = (i, j, k) => { let h = Math.imul(i, 374761393) ^ Math.imul(j, 668265263) ^ Math.imul(k, 2147483647 ^ 0x5bd1e995); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/** How far from the car the files are wanted, in metres. */
export const greenReach = (quality) => SIZE[quality][0] * 4.5 / 2;

/** The cells of a file, or null. */
export function cellsOf(json) {
  const out = new Uint8Array(SIDE * SIDE), runs = json?.cells; let at = 0;
  if (!Array.isArray(runs)) return null;
  for (let i = 0; i + 1 < runs.length; i += 2) { const end = at + runs[i + 1]; if (!(runs[i] >= 0 && runs[i] < 16 && end > at && end <= out.length)) return null; if (runs[i]) out.fill(runs[i], at, end); at = end; }
  return at === out.length ? out : null;
}

export function openGreenery({ T, ground, quality }) {
  const [size, reach, most] = SIZE[quality], { picture, rect, sure } = ground.green, all = 2 ** ZOOM * SIDE;
  const read = new WeakMap();
  /** The window of cells: its corner among all cells of the world, and metres of the corner and of a cell. */
  let win = null, standing = new Map(), texture = null, clear = 0, palms = true;
  const lonOf = (i) => i / all * 360 - 180, latOf = (j) => Math.atan(Math.sinh(Math.PI * (1 - 2 * j / all))) * 180 / Math.PI;

  return {
    enter(files, at, [lon, lat]) {
      const i0 = Math.round((lon + 180) / 360 * all - size / 2), j0 = Math.round((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * all - size / 2);
      const cells = new Uint8Array(size * size); let any = false;
      for (const { json } of files) {
        if (!read.has(json)) read.set(json, cellsOf(json));
        const c = read.get(json); if (!c) continue;
        const di = json.x * SIDE - i0, dj = json.y * SIDE - j0;
        const a = Math.max(0, di), b = Math.min(size, di + SIDE);
        for (let j = Math.max(0, dj); j < Math.min(size, dj + SIDE) && a < b; j++) { cells.set(c.subarray((j - dj) * SIDE + a - di, (j - dj) * SIDE + b - di), j * size + a); any = true; }
      }
      const [x0, z0] = at([lonOf(i0), latOf(j0)]), [x1, z1] = at([lonOf(i0 + size), latOf(j0 + size)]);
      win = { i0, j0, x0, z0, mx: (x1 - x0) / size, mz: (z1 - z0) / size, cells, any }; palms = lat > PALMS;
      const data = new Uint8Array(size * size * 2);
      for (let i = 0; i < cells.length; i++) if (cells[i]) { data[2 * i] = (cells[i] & 3) * 85; data[2 * i + 1] = (cells[i] >> 2) * 85; }
      texture?.dispose(); texture = null;
      if (any) {
        texture = new T.DataTexture(data, size, size, T.RGFormat); texture.magFilter = T.LinearFilter; texture.minFilter = T.LinearMipmapLinearFilter; texture.generateMipmaps = true; texture.unpackAlignment = 1; texture.needsUpdate = true;
        picture.value = texture; rect.value.set(x0, z0, 1 / (x1 - x0), 1 / (z1 - z0));
      }
      sure.value.set(any ? clear : 0, reach);
    },
    frame(dt) { if (texture && clear < 1) { clear = Math.min(1, clear + dt); sure.value.set(clear, reach); } },
    /** plan: the piece of ground with its own plants, which stay; they are 3 m and more from these. taken(x, z): a pond or a pitch lies there. */
    trees({ here, plan = null, land = null, born = 0, taken: lies = null }) {
      if (!win?.any) return [];
      const { cells, i0, j0, x0, z0, mx, mz } = win, out = [], taken = new Map(), m = plan?.map, key = (x, z) => Math.floor(x / 4) * 65536 + Math.floor(z / 4);
      for (const p of plan?.places || []) if (p.k === 'palm' || p.k === 'tree' || p.k === 'lamp' || p.k === 'mast') { const k = key(p.x, p.z); if (!taken.has(k)) taken.set(k, []); taken.get(k).push(p); }
      const near = (x, z) => { for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (const p of taken.get(key(x + 4 * a, z + 4 * b)) || []) if (Math.hypot(p.x - x, p.z - z) < 3.2) return true; return false; };
      /** Metres from the kerb and from a wall, where the plan knows them. */
      const free = (x, z) => {
        if (!m) return true;
        const u = Math.floor((x - m.x) / m.metres * m.size), v = Math.floor((z - m.z) / m.metres * m.size); if (u < 0 || v < 0 || u >= m.size || v >= m.size) return true;
        const o = (v * m.size + u) * 4; return (m.data[o] - 128) / 16 > 1.3 && m.data[o + 1] / 16 > 1.2 && m.data[o + 2] < 190;
      };
      const ci = (here[0] - x0) / mx + i0, cj = (here[1] - z0) / mz + j0, ri = reach / mx, rj = reach / mz;
      for (let b = Math.floor((cj - rj) / STEP); b <= (cj + rj) / STEP; b++) for (let a = Math.floor((ci - ri) / STEP); a <= (ci + ri) / STEP; a++) {
        const i = (a + 0.5 + 0.55 * (dice(a, b, 1) - 0.5)) * STEP - i0, j = (b + 0.5 + 0.55 * (dice(a, b, 2) - 0.5)) * STEP - j0, u = Math.floor(i), v = Math.floor(j);
        if (u < 2 || v < 2 || u >= size - 2 || v >= size - 2) continue;
        const t = cells[v * size + u] & 3; if (!t || dice(a, b, 3) > LUCK[t]) continue;
        const x = x0 + i * mx, z = z0 + j * mz, far = Math.hypot(x - here[0], z - here[1]); if (far > reach || lies?.(x, z) || !free(x, z) || near(x, z)) continue;
        let dense = 0; for (let q = -2; q < 3; q++) for (let p = -2; p < 3; p++) dense += cells[(v + q) * size + u + p] & 3;
        const grove = dense > 26, palm = palms ? dice(a, b, 4) < (grove ? 0.94 : 0.55) : dice(a, b, 4) < 0.12;
        out.push({ k: palm ? 'palm' : 'tree', x, z, s: (grove ? 0.72 : 0.8) + 0.3 * dice(a, b, 5), y: high(land, x, z) + 0.1, far, id: `${a} ${b}` });
      }
      if (out.length > most) { out.sort((p, q) => p.far - q.far); out.length = most; }
      // who stood there before is not planted again
      const was = standing; standing = new Map(out.map((p) => [p.id, p.born = was.get(p.id) ?? born]));
      return out;
    },
    /** How much grass there is, 0 to 3. */
    lawn(x, z) {
      if (!win?.any) return 0;
      const u = Math.floor((x - win.x0) / win.mx), v = Math.floor((z - win.z0) / win.mz); return u < 0 || v < 0 || u >= size || v >= size ? 0 : win.cells[v * size + u] >> 2;
    },
    /** For the tests. */
    get size() { return win && { any: win.any, clear, cells: win.cells.reduce((n, c) => n + (c > 0), 0), reach }; },
    dispose() { texture?.dispose(); texture = null; win = null; },
  };
}
