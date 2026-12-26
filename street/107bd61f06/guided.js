/**
 * The phone app's guide, for somebody who follows a journey in the browser: guide.js,
 * which is made of maps_app/web/guide.dart, in a worker of its own. The places go in,
 * and what to show and what to say comes out (maps_app/lib/web_guide.dart says how).
 * **They go nowhere else**: the worker asks for the map's own files, as the page does.
 *
 *   const guide = startGuide({ areas, from, to, begins }, { heard, gone });
 *   guide.at(position)      from navigator.geolocation
 *
 *   heard(message)   what the guide says
 *   gone(why)        it did not load, or does not answer any more; told once
 *
 * The file is fetched here for the first time, so nobody pays for it who only looks.
 */

/** So many places without a word in return, and nobody is there. A search across a country takes a slow phone a dozen. */
const SILENT = 40;

export function startGuide(trip, { heard, gone }) {
  let worker = null, open = 0, last = null, over = false;
  const end = () => { over = true; worker?.terminate(); worker = null; };
  const lost = (why) => { if (over) return; end(); gone(why); };
  const tell = (what) => worker?.postMessage(JSON.stringify(what));
  let spoke = false;
  try {
    worker = new Worker(new URL('./guide.js', import.meta.url));
    // After a fault it goes on with the next place. But one that has said nothing before has not even begun.
    const fault = (why) => { if (spoke) console.warn('guide:', why); else lost(why); };
    worker.onmessage = ({ data }) => {
      if (over) return;
      const m = JSON.parse(data); if (m.is === 'fault') { fault(m.what); return; }
      open = 0; spoke = true; heard(m);
    };
    worker.onerror = (e) => { e.preventDefault?.(); fault(e.message || 'not loaded'); };
    tell({ do: 'start', ...trip });
  } catch (e) { setTimeout(() => lost(String(e))); }
  return {
    at({ coords: c, timestamp }) {
      if (over || (last && last[0] === timestamp && last[1] === c.longitude && last[2] === c.latitude)) return;   // the same one again
      last = [timestamp, c.longitude, c.latitude];
      const known = (x) => (Number.isFinite(x) ? x : null), now = Date.now();
      tell({ do: 'at', lon: c.longitude, lat: c.latitude, accuracy: known(c.accuracy), speed: known(c.speed), heading: known(c.heading), age: known(now - timestamp), sent: now });
      if (++open > SILENT) lost('no answer');
    },
    /** Arrived: from now on it has nothing to say to a place. */
    rest() { open = -Infinity; },
    close: end,
  };
}
