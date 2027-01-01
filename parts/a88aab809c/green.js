// Greenery on the flat map: groves, gardens and lawns, under the streets.
//
//   const layer = openGreen(base, index, { changed });
//   layer.draw(ctx, view)    // true where something green was to be seen
//
// `index` is `b/green/index.json` and docs/greenery.md says what the files hold:
// squares of 512 by 512 cells with how much of each is trees and how much is
// grass. There are fine ones and, for a whole city, coarse ones. A square is made
// into a small picture once, and the browser's own smoothing does the rest.
//
// `ctx` stands as the streets have it: turned with the map. `view` holds the
// page's own numbers, `{ dpr, scale, kx, ox, oy, heading, theme, box }`, box being
// the part of the world in view, [west, south, east, north] in degrees.

export const FORMAT = 'ali.maps.greenery/1';

/** Cells on a side of every square. */
const SIDE = 512;
/** Metres a pixel: coarse squares from the first number on, nothing at all from the last, and in full up to the one before. */
const WIDE_MPP = 9, SURE_MPP = 70, GONE_MPP = 110;
/** Squares that are kept as pictures, a megabyte each. */
const MOST = 72;
/** And squares read in one picture of the map, or it would stand still. */
const AT_ONCE = 2;

/** Trees and grass for each of the page's themes, and how strong they are when they cover all of a cell. */
const INK = {
  light: { trees: [126, 158, 92], grass: [176, 201, 132], full: 0.78 },
  dark: { trees: [38, 62, 40], grass: [46, 74, 44], full: 0.85 },
};
const SHARE = [0, 0.42, 0.74, 1];

/** The cells of a file, or null where it is none. */
export function cellsOf(file) {
  const out = new Uint8Array(SIDE * SIDE), runs = file && file.cells;
  if (!Array.isArray(runs)) return null;
  let at = 0;
  for (let i = 0; i + 1 < runs.length; i += 2) {
    const end = at + runs[i + 1];
    if (!(runs[i] >= 0 && runs[i] < 16 && end > at && end <= out.length)) return null;
    if (runs[i]) out.fill(runs[i], at, end);
    at = end;
  }
  return at === out.length ? out : null;
}

/** The colour of each of the sixteen numbers, as the bytes of a pixel. */
function inks(theme) {
  const { trees, grass, full } = INK[theme] || INK.dark;
  return Array.from({ length: 16 }, (_, code) => {
    const t = SHARE[code & 3], g = SHARE[code >> 2] * (1 - t), a = t + g;
    const mix = (i) => (a ? (trees[i] * t + grass[i] * g) / a : trees[i]);
    return [mix(0), mix(1), mix(2), 255 * a * full].map(Math.round);
  });
}

/** Pixels the kept picture reaches beyond the view, how long it may be stretched while somebody zooms, and by how much. */
const BEYOND = 160, STRETCH_MS = 160, STRETCH = 1.3;

/**
 * Keeps what `paint(ctx, view)` painted, and shows that until it will not do.
 *
 * The map draws itself anew for every row the pointer crosses and every step of
 * the finger. Painting hundreds of ponds and groves each time stood in the way of
 * everything else (up to 300 ms on a slow computer, 2027-01-01), and the time does not
 * show where it is spent: the browser paints after the page's own work is done.
 *
 *   const kept = keep(paint, { again });  // again(): draw the map once more
 *   kept.draw(ctx, view); kept.stale();   // stale(): paint() has something new
 */
export function keep(paint, { again = () => {}, now = () => performance.now() } = {}) {
  let canvas = null, have = null, timer = 0, paints = 0;
  /** Where the kept picture lies in this view, or null where it is of no use. */
  const place = (v, [x0, y0, x1, y1]) => {
    if (!have || have.theme !== v.theme || have.dpr !== v.dpr) return null;
    const k = v.scale / have.scale;
    const snap = v.heading || k !== 1 ? (q) => q : (q) => Math.round(q * v.dpr) / v.dpr;
    const x = snap(v.ox + (have.x - have.ox) * k), y = snap(v.oy + (have.y - have.oy) * k);
    const w = have.w * k, h = have.h * k;
    if (x > x0 || y > y0 || x + w < x1 || y + h < y1) return null;
    return { x, y, w, h, k };
  };
  const anew = (v, [x0, y0, x1, y1]) => {
    const x = Math.floor(x0) - BEYOND, y = Math.floor(y0) - BEYOND;
    const w = Math.ceil(x1) + BEYOND - x, h = Math.ceil(y1) + BEYOND - y;
    const W = Math.ceil(w * v.dpr), H = Math.ceil(h * v.dpr);
    canvas ||= document.createElement('canvas');
    // A new size empties it as well.
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    const g = canvas.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    g.setTransform(v.dpr, 0, 0, v.dpr, 0, 0);
    have = { x, y, w: W / v.dpr, h: H / v.dpr, ox: v.ox, oy: v.oy, scale: v.scale,
      theme: v.theme, dpr: v.dpr, at: now(), old: false, any: false };
    paints++;
    // paint() may call stale() while it paints, and that has to count.
    const mine = have, box = [(x - v.ox) / (v.kx * v.scale), (v.oy - y - h) / v.scale,
      (x + w - v.ox) / (v.kx * v.scale), (v.oy - y) / v.scale];
    mine.any = paint(g, { ...v, ox: v.ox - x, oy: v.oy - y, box });
  };
  return {
    draw(ctx, v) {
      const [w, s, e, n] = v.box, kx = v.kx * v.scale;
      const seen = [v.ox + w * kx, v.oy - n * v.scale, v.ox + e * kx, v.oy - s * v.scale];
      let p = place(v, seen);
      if (p && (have.old || p.k !== 1)) {
        const left = STRETCH_MS - (now() - have.at);
        if (left > 0 && p.k < STRETCH && p.k > 1 / STRETCH) {
          timer ||= setTimeout(() => { timer = 0; again(); }, left);
        } else p = null;
      }
      if (!p) { anew(v, seen); p = { ...have, k: 1 }; }
      if (have.any) {
        ctx.save();
        ctx.globalAlpha = 1;
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(canvas, p.x, p.y, p.w, p.h);
        ctx.restore();
      }
      return have.any;
    },
    stale() { if (have) have.old = true; },
    /** For the tests. */
    get paints() { return paints; },
  };
}

export function openGreen(base, index, { changed = () => {} } = {}) {
  const files = new Map();                     // name -> { state, cells, picture, theme, used }
  let clock = 0, busy = 0;

  const ask = (name) => {
    const f = { state: 'asked', used: clock };
    files.set(name, f);
    busy++;
    fetch(base + name).then((r) => {
      if (!r.ok) throw new Error(`${r.status} for ${name}`);
      return r.json();
    }).then((file) => {
      f.cells = cellsOf(file);
      if (!f.cells) throw new Error(`${name} holds no greenery`);
      f.state = 'here';
      changed();
    }).catch((e) => {
      console.warn('greenery:', e);
      f.state = 'lost';
      // Asked for again by a later picture, but not at once.
      setTimeout(() => { if (files.get(name) === f) files.delete(name); }, 15000);
    }).finally(() => { busy--; });
  };

  const paint = (f, theme) => {
    const canvas = f.picture || document.createElement('canvas');
    canvas.width = canvas.height = SIDE;
    const g = canvas.getContext('2d'), image = g.createImageData(SIDE, SIDE);
    const table = inks(theme), d = image.data;
    for (let i = 0, k = 0; i < f.cells.length; i++, k += 4) {
      // Empty cells have the colour too: smoothing would mix in black.
      const c = table[f.cells[i]] || table[0];
      d[k] = c[0]; d[k + 1] = c[1]; d[k + 2] = c[2]; d[k + 3] = c[3];
    }
    g.putImageData(image, 0, 0);
    f.picture = canvas;
    f.theme = theme;
  };

  /** Draws one kind of square. Returns whether all of them were there, and whether there are any. */
  const lay = (ctx, v, kind, fetched = true) => {
    const { zoom, tiles } = index[kind], all = 2 ** zoom, rad = Math.PI / 180;
    const X = (lon) => (lon + 180) / 360 * all;
    const Y = (lat) => (1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2 * all;
    const west = (x) => x / all * 360 - 180;
    const north = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / all))) / rad;
    const [w, s, e, n] = v.box;
    let whole = true, any = false, left = AT_ONCE;
    // On whole pixels, so that no line shows where two squares meet.
    const snap = v.heading ? (q) => q : (q) => Math.round(q * v.dpr) / v.dpr;
    for (let x = Math.floor(X(w)); x <= X(e); x++) {
      for (let y = Math.floor(Y(n)); y <= Y(s); y++) {
        const name = tiles[`${x}/${y}`];
        if (!name) continue;
        any = true;
        const f = files.get(name);
        if (!f) { if (fetched) ask(name); whole = false; continue; }
        f.used = clock;
        if (f.state !== 'here') { whole = false; continue; }
        if (f.theme !== v.theme) {
          if (!left) { whole = false; changed(); continue; }
          left--;
          paint(f, v.theme);
        }
        const x0 = snap(v.ox + west(x) * v.kx * v.scale);
        const x1 = snap(v.ox + west(x + 1) * v.kx * v.scale);
        const y0 = snap(v.oy - north(y) * v.scale);
        const y1 = snap(v.oy - north(y + 1) * v.scale);
        ctx.drawImage(f.picture, x0, y0, x1 - x0, y1 - y0);
      }
    }
    return { whole, any };
  };

  return {
    draw(ctx, v) {
      const mpp = 111132 / v.scale;
      const alpha = Math.min(1, (GONE_MPP - mpp) / (GONE_MPP - SURE_MPP));
      if (!(alpha > 0)) return false;
      clock++;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'medium';
      const fine = mpp < WIDE_MPP;
      let got;
      if (fine) {
        // Until all the fine ones are here the coarse ones stand in, if they came before.
        const there = ready(v);
        got = lay(ctx, v, there ? 'near' : 'wide', there);
        if (!there) want(v);
      } else got = lay(ctx, v, 'wide');
      ctx.restore();
      if (files.size > MOST) {
        for (const [name, f] of [...files].sort((a, b) => a[1].used - b[1].used)) {
          if (files.size <= MOST || f.used >= clock - 8) break;
          files.delete(name);
        }
      }
      return got.any;
    },
    get idle() { return !busy; },
    /** For the tests. */
    get size() {
      const all = [...files.values()];
      return { files: all.length, here: all.filter((f) => f.state === 'here').length };
    },
  };

  /** The names of the fine squares in view. */
  function inView(v) {
    const { zoom, tiles } = index.near, all = 2 ** zoom, rad = Math.PI / 180, out = [];
    const X = (lon) => Math.floor((lon + 180) / 360 * all);
    const Y = (lat) => Math.floor((1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2 * all);
    const [w, s, e, n] = v.box;
    for (let x = X(w); x <= X(e); x++) {
      for (let y = Y(n); y <= Y(s); y++) if (tiles[`${x}/${y}`]) out.push(tiles[`${x}/${y}`]);
    }
    return out;
  }
  function ready(v) { return inView(v).every((name) => ['here', 'lost'].includes(files.get(name)?.state)); }
  function want(v) { for (const name of inView(v)) { const f = files.get(name); if (f) f.used = clock; else ask(name); } }
}
