// How much of each city has its houses.
//
// Where they have been read, the flat map carries a patch, and beside it every
// city has a label that says how many there are and which share of the city that
// is. A tap on a label, or on a patch too small to aim at, leads there. Close by
// the houses speak for themselves, and the marks are gone.
//
//   const marks = openCovered(template, go);   // go([lon, lat]), for a key
//   marks.paint(ctx, view);  // the patches, in the turn of the map
//   marks.place(view);       // the labels, upright on the glass
//   marks.at(x, y)           // where a tap there leads: [lon, lat], or null
//   marks.point(x, y)        // the pointer is there: would a tap lead anywhere?
//   marks.hide();
//
// A `view` is { mpp, w, h, x(lon), y(lat), turn(x, y), colour, ground, taken },
// and `taken()` gives the boxes [left, top, right, bottom] that are not free.

/** Written by the build, from `data/buildings/cities` (docs/buildings.md). */
import cities from './cities.js?v=5b1c9e6394';

/**
 * The flat map by its metres a pixel: below the first number the mark fades,
 * and at the second, where the houses begin to show, it is gone.
 */
const FADE_MPP = 6, HOUSES_MPP = 2.8;
/** The label is for whoever is not there yet: from here on they are. */
const LABEL_MPP = 5;

/** Pixels: a city whose patches are smaller than this all together is one dot,
 * and how wide that is. What a finger hits, and the air under a label. */
const SMALL = 18, DOT = 9, FINGER = 22, AIR = 11;
/** Around everything that the label may not touch, and for the scale below. */
const SIDE = 8, SCALE = 40;

/** The box round some boxes [left, top, right, bottom], and its longer side. */
const around = (boxes) => [0, 1, 2, 3].map((i) => (
  Math[i < 2 ? 'min' : 'max'](...boxes.map((b) => b[i]))));
const size = ([x0, y0, x1, y1]) => Math.max(x1 - x0, y1 - y0);
const middle = ([x0, y0, x1, y1]) => [(x0 + x1) / 2, (y0 + y1) / 2];
/** The box of a ring. */
const boxOf = (ring) => {
  const xs = ring.map((p) => p[0]), ys = ring.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

const percent = (share) => (share < 0.0005 ? 'under 0.1%'
  : `${share < 0.0995 ? Number((share * 100).toFixed(1))
    : Math.round(share * 100)}%`);

/**
 * Where a label of w by h finds room beside a patch: over it, or under it, a
 * little to the side if need be, or else as near as it can be.
 * -> { x, y, side }, or undefined
 */
function room(patch, w, h, v, boxes) {
  const taken = boxes.map(([x0, y0, x1, y1]) => [
    x0 - SIDE - w, y0 - SIDE - h, x1 + SIDE, y1 + SIDE]);
  const right = v.w - SIDE - w, low = v.h - SCALE - h;
  const over = patch.top - AIR - h, under = patch.foot + AIR;
  const mid = Math.max(SIDE, Math.min(right, patch.x - w / 2));
  let best;
  for (const y of [over, under, SIDE, low, ...taken.flatMap((t) => [t[1], t[3]])]) {
    for (const x of [mid, ...taken.flatMap((t) => [t[0], t[2]])]) {
      if (x < SIDE || x > right || y < SIDE || y > low || taken.some((t) => (
        x > t[0] && x < t[2] && y > t[1] && y < t[3]))) continue;
      const side = patch.x < x || patch.x > x + w ? 'in'
        : y === over ? 'over' : y === under ? 'under' : 'in';
      // Over it is better than under it, and either better than anywhere else.
      const cost = Math.abs(x - mid) + (side === 'over' ? 0 : side === 'under'
        ? 30 : 60 + Math.min(Math.abs(y - over), Math.abs(y - under)));
      if (!best || cost < best.cost) best = { x, y, side, cost };
    }
  }
  return best;
}

/** Whether a place lies in a ring. */
const within = (ring, lon, lat) => ring.reduce((yes, [xa, ya], i) => {
  const [xb, yb] = ring[(i + 1) % ring.length];
  return (ya > lat) !== (yb > lat)
    && lon < xa + (xb - xa) * (lat - ya) / (yb - ya) ? !yes : yes;
}, false);

/**
 * Whether the houses that one sees from here have been read: on this land, or
 * across the road, which is where one district ends and the next one begins.
 */
const ACROSS = 0.0008;                                  // about 80 to 90 m
export const hasHouses = (lon, lat) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]
  .some(([x, y]) => cities.some(({ areas }) => areas.some(({ ring }) => (
    within(ring, lon + x * ACROSS, lat + y * ACROSS)))));

/**
 * Do houses come on the next metres of a way, [[lon, lat], ...]? Between two
 * districts runs a wide road without any, and that is not where they end.
 */
export function housesSoon(line, metres, ahead) {
  for (let i = 1, gone = 0; i < line.length && gone < metres + ahead; i += 1) {
    const [x, y] = line[i - 1], [lon, lat] = line[i];
    const long = 111132 * Math.hypot(lat - y,
      (lon - x) * Math.cos(lat * Math.PI / 180));
    for (let m = Math.max(0, metres - gone);
      m < long && gone + m < metres + ahead; m += 50) {
      if (hasHouses(x + (lon - x) * m / long, y + (lat - y) * m / long)) return true;
    }
    gone += long;
  }
  return false;
}

/**
 * The city that a map shows with this place in its middle: the nearest one, if
 * it is on the glass, which reaches so many metres, or no further away than a
 * city is wide. Else the first, which has the most houses.
 */
const WIDE = 40000;
export function cityShown(lon, lat, reach) {
  const far = ({ see: [x, y] }) => Math.hypot(y - lat,
    (x - lon) * Math.cos(lat * Math.PI / 180)) * 111132;
  const near = cities.reduce((a, b) => (far(b) < far(a) ? b : a), cities[0]);
  return near && far(near) < Math.max(reach, WIDE) ? near : cities[0];
}

export function openCovered(template, go) {
  const labels = cities.map((city) => {
    const label = template.content.firstElementChild.cloneNode(true);
    const [head, line] = [label.querySelector('b'), label.querySelector('small')];
    head.textContent = `${city.n.toLocaleString('en')} houses in 3D`;
    line.textContent = `${percent(city.share)} of ${city.name} so far`;
    label.setAttribute('aria-label',
      `${head.textContent}, ${line.textContent}. Show them`);
    label.onclick = () => go(city.see);
    template.before(label);
    return label;
  });
  /** The cities on the glass, each with its label and the box of that. */
  let shown = [];

  /** An area as the glass has it: its box, whether any of that is to be seen,
   * and where its visible part begins and ends, above and below its middle. */
  function onGlass(v, area) {
    const ring = area.ring.map(([lon, lat]) => v.turn(v.x(lon), v.y(lat)));
    const box = boxOf(ring), [x0, y0, x1, y1] = box;
    const x = (Math.max(x0, 0) + Math.min(x1, v.w)) / 2;
    // Where the ring crosses the upright line there, and not where its box
    // ends: a district is no rectangle.
    const cut = [];
    ring.forEach(([xa, ya], i) => {
      const [xb, yb] = ring[(i + 1) % ring.length];
      if ((xa > x) !== (xb > x)) cut.push(ya + (yb - ya) * (x - xa) / (xb - xa));
    });
    return { edges: box, seen: x1 >= 0 && y1 >= 0 && x0 <= v.w && y0 <= v.h, x,
      top: cut.length ? Math.min(...cut) : y0,
      foot: cut.length ? Math.max(...cut) : y1 };
  }

  /** What a tap there is meant for: a label, or else the nearest small patch. */
  function hit(x, y) {
    const off = ({ edges }) => {
      const [mx, my] = middle(edges);
      return Math.hypot(x - mx, y - my);
    };
    return shown.find(({ box: b }) => b && x >= b[0] && x <= b[2] && y >= b[1]
      && y <= b[3]) || shown.filter((m) => size(m.edges) < 2 * FINGER
        && off(m) < FINGER)
      .sort((a, b) => off(a) - off(b))[0];
  }

  return {
    /** Whether any city has houses. */
    any: cities.length > 0,

    paint(ctx, v) {
      const strong = Math.min(1, (v.mpp - HOUSES_MPP) / (FADE_MPP - HOUSES_MPP));
      if (strong <= 0) return;
      const path = new Path2D(), dots = new Path2D();
      for (const { areas } of cities) {
        const rings = areas.map(({ ring }) => (
          ring.map(([lon, lat]) => [v.x(lon), v.y(lat)])));
        const whole = around(rings.map(boxOf));
        if (size(whole) < SMALL) {
          const [x, y] = middle(whole);
          dots.moveTo(x + DOT / 2, y);
          dots.arc(x, y, DOT / 2, 0, 7);
          continue;
        }
        for (const ring of rings) {
          ring.forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)));
          path.closePath();
        }
      }
      ctx.save();
      ctx.fillStyle = ctx.strokeStyle = v.colour;
      ctx.lineJoin = 'round';
      ctx.globalAlpha = 0.24 * strong;
      ctx.fill(path);
      ctx.globalAlpha = strong;
      ctx.lineWidth = 1.75;
      ctx.stroke(path);
      ctx.fill(dots);
      ctx.strokeStyle = v.ground;
      ctx.stroke(dots);
      ctx.restore();
    },

    place(v) {
      shown = [];
      (v.mpp < LABEL_MPP ? [] : cities).forEach(({ areas, see }, i) => {
        const all = areas.map((a) => onGlass(v, a)), seen = all.filter((a) => a.seen);
        if (!seen.length) return;
        const whole = around(all.map((a) => a.edges)), [x, y] = middle(whole);
        // The label stands at the dot, or else at the largest of the patches.
        shown.push({ see, label: labels[i], whole, ...(size(whole) < SMALL
          ? { edges: whole, x, top: y - DOT / 2, foot: y + DOT / 2 }
          : seen.reduce((a, b) => (size(b.edges) > size(a.edges) ? b : a))) });
      });
      const taken = shown.length ? v.taken() : [];
      for (const mark of shown) {
        const { label } = mark;
        label.hidden = false;                       // or it has no size
        const [w, h] = [label.offsetWidth, label.offsetHeight];
        // Neither on the label of another city nor on its patch.
        const spot = room(mark, w, h, v, [...taken,
          ...shown.filter((m) => m !== mark).map((m) => m.whole)]);
        if (!spot) continue;
        const { x, y } = spot;
        label.dataset.side = spot.side;
        label.style.setProperty('--stem', `${Math.round(
          Math.max(14, Math.min(w - 14, mark.x - x)))}px`);
        label.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
        taken.push(mark.box = [x, y, x + w, y + h]);
      }
      for (const label of labels) {
        label.hidden = !shown.some((m) => m.box && m.label === label);
      }
    },

    at(x, y) { return hit(x, y)?.see || null; },

    point(x, y) {
      const on = hit(x, y);
      for (const label of labels) label.classList.toggle('on', label === on?.label);
      return !!on;
    },

    hide() {
      shown = [];
      for (const label of labels) label.hidden = true;
    },
  };
}
