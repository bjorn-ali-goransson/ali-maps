/**
 * A voice for the guide: the browser's own, and only one that speaks on the device
 * itself. **Some browsers offer voices that are made on a server.** Those would send
 * every turn and every street's name there, and so where somebody drives. They are
 * left out, and where there is no other, nothing is said.
 *
 *   const voice = createVoice({ can });
 *   voice.unlock()                    in a press: a phone lets no page speak before one
 *   voice.say(words, name, urgent)    words in English, and a street's name in its own letters
 *   voice.hush()                      silent at once
 *   voice.muted = true
 *
 *   can(yes)   told when it is known whether this device can speak
 */

/** "In 200 metres" is wrong ten seconds later. */
const STALE = 8000;
/** Milliseconds from breaking off to the next word. In some browsers what comes at once is swallowed. */
const BREATH = 90;

const kind = (voice, language) => new RegExp(`^(${language})([-_]|$)`, 'i').test(voice.lang);

/** The best voice of this device for a language, 'en|eng' or 'ar|ara', or null. */
export function pickVoice(voices, language) {
  let best = null, most = -Infinity;
  for (const v of voices) {
    if (!v.localService || !kind(v, language)) continue;
    // the one somebody has chosen, then English as most maps speak it; and not the singing bells that Apple has among its voices
    const how = (v.default ? 4 : 0) + (/[-_](US|GB|USA|GBR)/i.test(v.lang) ? 2 : 0) - (/speech\.synthesis\.voice|eloquence/.test(v.voiceURI) && !v.default ? 5 : 0);
    if (how > most) { most = how; best = v; }
  }
  return best;
}

/** What is said with which voice, as in the phone app: a name whose letters nobody here can read is left out, and the "onto" before it. */
export function partsOf(words, name, english, arabic) {
  const clean = (t) => (t || '').replace(/[\u2066-\u2069]/g, '').trim();                                  // the marks round a name are for the eye
  const text = clean(words), street = clean(name), letters = street.replace(/\P{L}/gu, ''), alone = text.replace(/ onto$/, '');
  if (!street) return [[text, english]];
  if (/\p{Script=Arabic}/u.test(letters)) return arabic ? [[text, english], [street, arabic]] : [[alone, english]];
  return /^\p{Script=Latin}*$/u.test(letters) ? [[`${text} ${street}`, english]] : [[alone, english]];
}

export function createVoice({ synth = globalThis.speechSynthesis, can = () => {} } = {}) {
  let waiting = [], rest = [], saying = null, timer = 0, watchdog = 0, quiet = 0, able = null, muted = false, spoken = false;
  const now = () => performance.now();
  const tell = (yes) => { if (yes !== able) { able = yes; can(yes); } };
  const voices = () => { try { return synth?.getVoices() || []; } catch { return []; } };

  function utter([text, voice]) {
    const u = saying = new SpeechSynthesisUtterance(text); u.voice = voice; u.lang = voice.lang.replace('_', '-');
    const over = () => { if (saying !== u) return; clearTimeout(watchdog); saying = null; next(); };
    u.onstart = () => { spoken = true; }; u.onend = over; u.onerror = over;
    // Some never say that they have ended, and some stop in the middle: then the next sentence must not wait for ever.
    watchdog = setTimeout(() => { if (saying === u) { stop(); next(); } }, 3000 + 130 * text.length);
    synth.speak(u);
  }
  function next() {
    clearTimeout(timer);
    if (saying) return;
    const wait = quiet - now(); if (wait > 0) { timer = setTimeout(next, wait); return; }
    if (rest.length) { utter(rest.shift()); return; }
    const all = voices(), english = pickVoice(all, 'en|eng');
    // The list of voices is empty at first in some browsers, and comes a moment later.
    if (waiting.length && !english && (all.length || now() - waiting[0].at >= STALE)) tell(false);
    waiting = waiting.filter((s) => now() - s.at < STALE);
    if (!waiting.length) return;
    if (!english) { timer = setTimeout(next, 400); return; }
    tell(true);
    const s = waiting.shift(); rest = partsOf(s.words, s.name, english, pickVoice(all, 'ar|ara'));
    next();
  }
  function stop() {
    clearTimeout(timer); clearTimeout(watchdog); rest = [];
    if (saying) { saying = null; synth.cancel(); quiet = now() + BREATH; }
  }
  function hush() { waiting = []; stop(); }

  const awake = () => { if (!document.hidden) { synth?.resume(); next(); } };                              // some browsers stop in the middle of a word when something else is on the screen
  document.addEventListener('visibilitychange', awake);
  addEventListener('pagehide', hush);                                                                      // the voice is the browser's and not the page's: it would go on without it
  synth?.addEventListener?.('voiceschanged', next);

  return {
    unlock() {
      if (!synth || typeof SpeechSynthesisUtterance === 'undefined') { tell(false); return; }
      voices();                                                                                              // some begin to look for them when they are asked
      if (spoken || saying) return;
      const u = new SpeechSynthesisUtterance(' '); u.volume = 0; u.onstart = () => { spoken = true; };
      try { synth.speak(u); } catch { tell(false); }
    },
    say(words, name = null, urgent = false) {
      if (muted || !synth || typeof SpeechSynthesisUtterance === 'undefined') return;
      if (urgent) hush();
      waiting.push({ words, name, at: now() }); next();
    },
    hush,
    /** false when this device cannot speak, null as long as nobody has tried */
    get able() { return able; },
    get muted() { return muted; }, set muted(yes) { muted = yes; if (yes) hush(); },
    close() { hush(); document.removeEventListener('visibilitychange', awake); removeEventListener('pagehide', hush); synth?.removeEventListener?.('voiceschanged', next); },
  };
}
