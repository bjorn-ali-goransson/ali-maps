/**
 * A file, asked for again when the answer is only "not now".
 *
 * The bucket says 429 when many come at once, and a phone in a car is without a network for a moment. Both pass.
 * "Not there" (404) does not pass: that is an answer, and it comes back as null. How the file is read (`json`,
 * `arrayBuffer`, `blob`) belongs to the try, because a connection can break off in the middle of it.
 */
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

export async function get(url, how = 'json', tries = 5) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url);
      if (r.status === 404) return null;
      if (r.ok) return await r[how]();
      const passes = r.status === 408 || r.status === 429 || r.status >= 500;
      throw Object.assign(new Error(`${r.status} ${url}`), { final: !passes });
    } catch (why) {
      if (why.final || i >= tries) throw why;
      await pause(300 * 2 ** i * (0.7 + 0.6 * Math.random()));      // 0.6, 1.2, 2.4, 4.8 s, and not all of them at the same moment
    }
  }
}
