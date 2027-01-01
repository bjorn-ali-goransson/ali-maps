/**
 * Where houses stand that are too far away to be drawn: their outlines, flat on the ground.
 *
 *   const plans = openFootprints({ T, ground, quality, width })
 *   plans.enter(docs, at)            the outlines of a new town: [{key, json}], and how a file's [lon, lat] comes to metres there
 *   await plans.next(here, place)    draws them anew when the car has gone on -> false when there is nothing to do
 *
 * They are one picture from above that the far ground wears like its roads (FAR in ground_glsl.js). So they lie on every
 * slope as the ground does, and a thousand more cost nothing. Under a house nobody sees its outline: it is drawn all the same,
 * and is there the moment the house goes. The files are made by services/maps/houses.py (_footprint).
 */

import { roofWorn } from './houses_build.js';

/** The picture: points on a side, and metres on a side. It ends in the haze, and the streets of the far ground reach as far. */
const SIZE = { low: [1024, 1800], mid: [2048, 2700], high: [2048, 3000] };
/** Metres the car may go from the middle before there is a new one. */
const AGAIN = 350;
/** Milliseconds of drawing between two pictures of the town. */
const BIT = 5;

const ink = (hex) => `rgb(${roofWorn(hex).map((v) => Math.round(255 * Math.min(1, 1.12 * v) ** (1 / 2.2))).join()})`;

/** How far from the car they are wanted, in metres. */
export const feetReach = (quality) => SIZE[quality][1] / 2 + AGAIN;

export function openFootprints({ T, ground, quality, wait = () => new Promise((ok) => { setTimeout(ok); }) }) {
  const [side, metres] = SIZE[quality], { picture, rect } = ground.feet;
  let docs = [], canvas = null, texture = null, place = null, here = null, stale = false, clear = 0, run = 0;
  const put = ([x, z]) => rect.value.set(x - metres / 2, z - metres / 2, 1 / metres, clear);
  return {
    enter(now, at) {
      docs = now.map(({ json }) => ({ json, at: at(json.origin) })); stale = true; run++;
      if (place) put(here = at(place));                        // the same picture, counted from the middle of the world of today
    },
    /** It fades in once. dt: seconds since the last picture. */
    frame(dt) { if (texture && here && clear < 1) { clear = Math.min(1, clear + dt); put(here); } },
    async next(now, lonlat) {
      if (!docs.length && !texture) return false;
      if (!stale && here && Math.hypot(now[0] - here[0], now[1] - here[1]) < AGAIN) return false;
      const mine = ++run;
      if (!canvas) { canvas = document.createElement('canvas'); canvas.width = canvas.height = side; }
      const c = canvas.getContext('2d'), k = side / metres, x0 = now[0] - metres / 2, z0 = now[1] - metres / 2;
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, side, side);
      c.lineWidth = 2.2 * k; c.strokeStyle = 'rgba(62, 48, 34, .6)';       // the shade at the foot of its walls: a roof has the colour of sand
      let began = performance.now();
      for (const { json, at: [ax, az] } of docs) {
        const inks = json.roofs.map(ink);
        for (const [colour, ...d] of json.feet) {
          let x = (ax + d[0] / 10 - x0) * k, y = (az - d[1] / 10 - z0) * k;
          if (x < -80 || y < -80 || x > side + 80 || y > side + 80) continue;
          c.beginPath(); c.moveTo(x, y);
          for (let i = 2; i + 1 < d.length; i += 2) { x += d[i] / 10 * k; y -= d[i + 1] / 10 * k; c.lineTo(x, y); }
          c.closePath(); c.fillStyle = inks[colour]; c.fill(); c.stroke();
          if (performance.now() - began < BIT) continue;
          await wait(); if (mine !== run) return true;          // another town came meanwhile
          began = performance.now();
        }
      }
      if (!texture) {
        texture = new T.CanvasTexture(canvas); texture.flipY = false; texture.premultiplyAlpha = true; texture.anisotropy = 4;
        picture.value = texture;
      }
      texture.needsUpdate = true; here = [...now]; place = lonlat; stale = false; put(here);
      return true;
    },
    /** For the tests: the middle of the picture, how clear it is, and how much of it is covered. */
    get size() {
      if (!texture) return null;
      const d = canvas.getContext('2d').getImageData(0, 0, side, side).data; let n = 0;
      for (let i = 3; i < d.length; i += 4) n += d[i] > 127;
      return { here, clear, metres, covered: n / side / side };
    },
    dispose() { run++; texture?.dispose(); texture = null; docs = []; },
  };
}
