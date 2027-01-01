// Water and pitches on the flat map: ponds, basins, pools, sports pitches in
// the colour they have from above, and the beds of wadis as thin broken lines.
//
//   const layer = openAreas(file);
//   layer.draw(ctx, view)    // true where any of it was to be seen
//
// `file` is what b/green/index.json calls `areas`; services/maps/areas.py says
// what it holds. `view` is the one of green.js.

export const FORMAT = 'ali.maps.areas/1';

const WATER = 0, DRY = 1, TURF = 2, COURT = 3;
/** Metres a pixel: in full up to the first number, gone at the second. Small things go sooner, by how many pixels they measure. */
const SURE_MPP = 30, GONE_MPP = 70, LEAST_PX = 2.5;
/** Lines on a pitch from so close on. */
const LINES_MPP = 0.55;

/** For each theme. A court has the colour of its own paint, as much of it as `own` says, over `base`. */
const INK = {
  light: { water: '#a9cfe0', dry: '#e6dcc6', turf: '#a5c486', base: [232, 228, 220], own: 0.5, line: 'rgba(255,255,255,.85)', bed: '#9fbccb' },
  dark: { water: '#234a63', dry: '#25231f', turf: '#2c4a2e', base: [22, 26, 33], own: 0.3, line: 'rgba(233,240,246,.32)', bed: '#2b4354' },
};

/** The points of a ring or a line, in degrees. */
function points(flat) {
  const out = new Float64Array(flat.length);
  let x = 0, y = 0;
  for (let i = 0; i + 1 < flat.length; i += 2) {
    x += flat[i]; y += flat[i + 1];
    out[i] = x / 1e6; out[i + 1] = y / 1e6;
  }
  return out;
}

const boxOf = (p) => {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 2) {
    b[0] = Math.min(b[0], p[i]); b[1] = Math.min(b[1], p[i + 1]);
    b[2] = Math.max(b[2], p[i]); b[3] = Math.max(b[3], p[i + 1]);
  }
  return b;
};

function paintOf(theme, kind, colour) {
  const ink = INK[theme] || INK.dark;
  if (kind === WATER) return ink.water;
  if (kind === DRY) return ink.dry;
  if (kind === TURF) return ink.turf;
  const own = ink.own * (kind === COURT ? 1 : 0.6);
  return `rgb(${[0, 2, 4].map((i, k) => Math.round(
    parseInt(colour.slice(i, i + 2), 16) * own + ink.base[k] * (1 - own))).join()})`;
}

export function openAreas(file) {
  if (!file || file.format !== FORMAT) return null;
  const areas = file.areas.map(([kind, sport, colour, ...rings]) => {
    const ways = rings.map(points);
    return { kind, sport, colour, ways, box: boxOf(ways[0]), inks: {} };
  });
  const beds = file.beds.map(([river, line]) => {
    const way = points(line);
    return { river, way, box: boxOf(way) };
  });

  return {
    draw(ctx, v) {
      const mpp = 111132 / v.scale;
      const alpha = Math.min(1, (GONE_MPP - mpp) / (GONE_MPP - SURE_MPP));
      if (!(alpha > 0)) return false;
      const ink = INK[v.theme] || INK.dark, [w, s, e, n] = v.box;
      const seen = (b) => b[2] >= w && b[0] <= e && b[3] >= s && b[1] <= n;
      const kx = v.kx * v.scale, ky = v.scale;
      const trace = (way) => {
        for (let i = 0; i < way.length; i += 2) {
          const x = v.ox + way[i] * kx, y = v.oy - way[i + 1] * ky;
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        }
      };
      let any = false;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineJoin = ctx.lineCap = 'round';
      // Beds first: what lies on them lies on them.
      ctx.strokeStyle = ink.bed;
      for (const river of [0, 1]) {
        const wide = Math.max(river ? 1 : 0.7, Math.min(river ? 2.6 : 1.6, (river ? 7 : 4) / mpp));
        ctx.beginPath();
        let some = false;
        for (const b of beds) if (b.river === river && seen(b.box)) { trace(b.way); some = any = true; }
        if (!some) continue;
        ctx.lineWidth = wide;
        ctx.setLineDash([wide * 5, wide * 3]);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const a of areas) {
        const b = a.box;
        if (!seen(b) || Math.max((b[2] - b[0]) * kx, (b[3] - b[1]) * ky) < LEAST_PX) continue;
        any = true;
        ctx.beginPath();
        for (const way of a.ways) { trace(way); ctx.closePath(); }
        ctx.fillStyle = a.inks[v.theme] ||= paintOf(v.theme, a.kind, a.colour);
        ctx.fill('evenodd');
        if (a.kind >= TURF && mpp < LINES_MPP && a.ways[0].length === 8) marks(ctx, v, a, ink, mpp);
      }
      ctx.restore();
      return any;
    },
    /** For the tests. */
    get size() { return { areas: areas.length, beds: beds.length }; },
  };
}

/** The line round a pitch and the one across its middle. */
function marks(ctx, v, a, ink, mpp) {
  const p = a.ways[0], q = [];
  for (let i = 0; i < 8; i += 2) q.push([v.ox + p[i] * v.kx * v.scale, v.oy - p[i + 1] * v.scale]);
  const mid = (i, j) => [(q[i][0] + q[j][0]) / 2, (q[i][1] + q[j][1]) / 2];
  const long = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) > Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1]);
  const [c, d] = long ? [mid(0, 1), mid(2, 3)] : [mid(1, 2), mid(3, 0)];
  const m = mid(0, 2), inset = (r) => { const l = Math.hypot(r[0] - m[0], r[1] - m[1]), k = 1 - 1 / mpp / l; return [m[0] + (r[0] - m[0]) * k, m[1] + (r[1] - m[1]) * k]; };
  ctx.strokeStyle = ink.line;
  ctx.lineWidth = Math.max(0.6, Math.min(1.5, 0.14 / mpp));
  ctx.beginPath();
  q.map(inset).forEach((r, i) => (i ? ctx.lineTo(...r) : ctx.moveTo(...r)));
  ctx.closePath();
  const [c1, d1] = [inset(c), inset(d)];
  ctx.moveTo(...c1);
  ctx.lineTo(...d1);
  if (a.sport === 's') {
    const r = Math.hypot(c[0] - d[0], c[1] - d[1]) * 0.13;
    ctx.moveTo(m[0] + r, m[1]);
    ctx.arc(m[0], m[1], r, 0, 2 * Math.PI);
  }
  ctx.stroke();
}
