/**
 * The realistic street view in the page: its canvas, its buttons, the line with
 * the next turn, the driver's own position.
 *
 *   import { mount } from './street/page.js'
 *   const street = mount({ box, data, areas, mode, on })
 *   await street.open({ route, steps, seconds, trip })     or  street.open({ place, heading })
 *   or  street.open({ place, heading, speed, live: true }): somebody is there, and the car goes where they go
 *
 *   box     the element it fills
 *   data    address of the bucket: lib/ with textures and models, b/ with houses
 *   areas   () -> [{base, zoom, suffix, tiles, route}], finest map first
 *   houses  false leaves out the measured houses
 *   quality 'low' | 'mid' | 'high', kept whatever happens. Left out: what suits the device, and less when it cannot keep up
 *   rate    true shows how fast the pictures come, for whoever tries it on a device of their own
 *   led     true: the phone app guides and has the buttons and the words; lead() says where the car is
 *   inset   () -> {left, bottom}: pixels of the box that something else covers; the car stands in the middle of the rest
 *   trip    {areas: [{base, bounds}], turns, from, to}: where the journey goes. With it, whoever follows their position along the
 *           journey is guided as by the phone app: guided.js has the guide, voice.js speaks. Left out: only followed, without a word
 *   on      { leave(), seen(), failed(why), say(text | null), reroute(lon, lat), way(way), named(steps), step(step), mode(name), touched(yes) }
 *           seen() is called with the first picture: the sky and the car, while the town still comes in round it.
 *           way() is told of another way that the guide has found, and has to open() it; named() of the names of its streets
 *
 * This file is small. view.js, which brings three.js and all the rest, is
 * fetched when open() is called for the first time, and lets go of the graphics
 * card a while after hide().
 */

import { get } from './get.js';
import { startGuide } from './guided.js';
import { createSense, present } from './sense.js';
import { createVoice } from './voice.js';

const ARABIC = /[\u0600-\u06ff]/;
const WORDS = { left: ['يسار', 'Left'], right: ['يمين', 'Right'], bearleft: ['يسار', 'Bear left'], bearright: ['يمين', 'Bear right'], uturn: ['دوران للخلف', 'U-turn'] };
const MODES = { auto: 'Light as it is now', day: 'Day', evening: 'Evening', night: 'Night' };
/** Milliseconds the graphics card is kept after the view was left, so that a second look is there at once. */
const KEEP = 60000;

const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${d}</svg>`;
const ICON = {
  play: svg('<path class="f" d="M8 5.2v13.6L19 12z"/>'), pause: svg('<path class="f" d="M7.5 5.5h3.2v13H7.5zM13.3 5.5h3.2v13h-3.2z"/>'),
  auto: svg('<circle cx="12" cy="12" r="7.5"/><path class="f" d="M12 4.5a7.5 7.5 0 0 1 0 15z"/>'),
  day: svg('<circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M5.5 18.5l1.8-1.8M16.7 7.3l1.8-1.8"/>'),
  evening: svg('<path d="M3 17.5h18M6.5 21h11M7.4 14a4.7 4.7 0 0 1 9.2 0M12 4v3M4.6 8.4l2 1.6M19.4 8.4l-2 1.6"/>'),
  night: svg('<path d="M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7z"/>'),
  follow: svg('<path d="M12 3.2 5.2 20 12 16.4 18.8 20z"/>'), centre: svg('<circle cx="12" cy="12" r="3"/><path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9M15 4h3.5A1.5 1.5 0 0 1 20 5.5V9M20 15v3.5a1.5 1.5 0 0 1-1.5 1.5H15M9 20H5.5A1.5 1.5 0 0 1 4 18.5V15"/>'),
  voice: svg('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500zM15.500 9a4.200 4.200 0 0 1 0 6M18 6.500a7.800 7.800 0 0 1 0 11"/>'), mute: svg('<path d="M4 9.500v5h3.500L12 18.500v-13L7.500 9.500zM16 9.500l5 5M21 9.500l-5 5"/>'),
  out: svg('<path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6zM9 4v14M15 6v14"/>'),
};

const TURN = {
  ahead: svg('<path d="M12 20V5M6.2 10.8 12 5l5.8 5.8"/>'), end: svg('<path d="M6 21V4h12l-3 4.2 3 4.2H6"/>'),
  right: svg('<path d="M6.5 20v-6.5a3.5 3.5 0 0 1 3.5-3.5h8.5M13.7 5.2l4.8 4.8-4.8 4.8"/>'), left: svg('<path d="M17.5 20v-6.5A3.5 3.5 0 0 0 14 10H5.500M10.300 5.200 5.500 10l4.800 4.800"/>'),
  sharpright: svg('<path d="M6.500 20V7.500a3 3 0 0 1 5.300-1.900L18 14.500M18.700 8.700 18 14.500l-5.800-.7"/>'), sharpleft: svg('<path d="M17.500 20V7.500a3 3 0 0 0-5.300-1.900L6 14.500M5.300 8.700 6 14.500l5.800-.7"/>'),
  bearright: svg('<path d="M7.500 20v-5L17 5.500M10 5.500h7v7"/>'), bearleft: svg('<path d="M16.500 20v-5L7 5.500M14 5.500H7v7"/>'), uturn: svg('<path d="M17.500 20V9.500a4.750 4.750 0 0 0-9.500 0V15M4.200 11.300 8 15.100l3.800-3.800"/>'),
};

/** The guide's arrows, and what the line says while there is no turn to show: the words of the phone app. */
const ARROW = { '→': 'right', '←': 'left', '↱': 'bearright', '↰': 'bearleft', '⇒': 'sharpright', '⇐': 'sharpleft', U: 'uturn', arrive: 'end' };
const TROUBLE = {
  lost: ['No GPS signal', 'Waiting for the next one.'], seeking: ['Finding a new route…', 'Drive on. It takes a moment.'],
  offline: ['No connection', 'The new route comes as soon as there is one.'], noWay: ['No route from here yet', 'Drive on. It keeps looking.'],
};
/** The same way, but for the last places behind the point: the guide writes six. */
const sameLine = (a, b) => a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 2e-6 && Math.abs(p[1] - b[i][1]) < 2e-6);

/** What the steps of a journey are to a road sign. The walks at both ends are not driven. */
export const turnsOf = (steps) => (steps || []).filter((s) => s.kind !== 'walk' && s.pts?.length).map((s, i) => {
  const t = s.text.toLowerCase(), side = /left/.test(t) ? 'left' : /right/.test(t) ? 'right' : null;
  const turn = s.kind === 'uturn' ? 'uturn' : i && side ? (/bear/.test(t) ? 'bear' : '') + side : null, [ar, en] = WORDS[turn] || ['', ''];
  return { at: s.pts[0], turn, ar: s.name ? (ARABIC.test(s.name) ? s.name : '') : ar, en: s.name ? (ARABIC.test(s.name) ? '' : s.name) : en, step: s };
});

/** By the sun over a place, for the colour behind the picture before there is one. As coarse as that: the sky itself knows better. */
function hourAt(lon) { const h = (Date.now() / 3600000 + lon / 15) % 24; return h > 7.2 && h < 16.8 ? 'day' : h > 5.6 && h < 18.4 ? 'evening' : 'night'; }

/** Files of houses for a part of the map, each fetched once and the last ones kept. `say(credit)` tells whose pictures they were read from, '' where there are none. */
export function houseStore(base, say = () => {}) {
  const files = new Map(), tall = new Map(), feet = new Map(), green = new Map(); let index = null, greens = null, wet = null;
  const credits = ['', ''], tell = () => say(credits.filter(Boolean).join('. '));
  const at = (lon, lat, z) => { const n = 2 ** z, r = lat * Math.PI / 180; return [Math.floor((lon + 180) / 360 * n), Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n)]; };
  const store = async ([w, s, e, n]) => {
    index ??= get(`${base}index.json`).catch((why) => { index = null; throw why; });
    const ix = await index; if (!ix) return [];
    const [x0, y0] = at(w, n, ix.zoom), [x1, y1] = at(e, s, ix.zoom), out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const key = `${x}/${y}`, t = ix.tiles[key]; if (!t) continue;
      if (!files.has(key)) files.set(key, get(`${base}${t.full}`).catch((why) => { files.delete(key); throw why; }));
      out.push(files.get(key).then((json) => json && { key, json }));
      if (files.size > 48) files.delete(files.keys().next().value);
    }
    const there = (await Promise.all(out)).filter(Boolean); credits[0] = there.length ? ix.credit || '' : ''; tell();
    return there;
  };
  /** Files of what rises high over the roofs there, for whoever is still far away: [{key, json}, ...] */
  store.tall = (box) => wider('tall', tall, box);
  /** The outlines on the ground of all houses there (footprints.js). */
  store.feet = (box) => wider('feet', feet, box);
  /** Trees and lawns there (greenery.js). Their list is one of its own. It names the file of all water and pitches too (areas.js). */
  store.green = async ([w, s, e, n]) => {
    const ix = await (greens ??= get(`${base}green/index.json`).catch((why) => { greens = null; throw why; })), near = ix?.near; if (!near) return null;
    const [x0, y0] = at(w, n, near.zoom), [x1, y1] = at(e, s, near.zoom), out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const key = `${x}/${y}`, name = near.tiles[key]; if (!name) continue;
      if (!green.has(key)) green.set(key, get(`${base}green/${name}`).catch((why) => { green.delete(key); throw why; }));
      out.push(green.get(key).then((json) => json && { key, json }));
    }
    while (green.size > 24) green.delete(green.keys().next().value);
    wet ??= ix.areas ? get(`${base}green/${ix.areas}`).catch(() => { wet = null; return null; }) : Promise.resolve(null);
    const there = (await Promise.all(out)).filter(Boolean); credits[1] = there.length ? ix.credit || '' : ''; tell();
    return { files: there, areas: await wet };
  };
  async function wider(what, kept, [w, s, e, n]) {
    const ix = await (index ??= get(`${base}index.json`).catch((why) => { index = null; throw why; })), far = ix?.[what]; if (!far) return [];
    const [x0, y0] = at(w, n, far.zoom), [x1, y1] = at(e, s, far.zoom), out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const key = `${what} ${x}/${y}`, name = far.tiles[`${x}/${y}`]; if (!name) continue;
      if (!kept.has(key)) kept.set(key, get(`${base}${name}`).catch((why) => { kept.delete(key); throw why; }));
      out.push(kept.get(key).then((json) => json && { key, json }));
    }
    if (what === 'feet') while (kept.size > 24) kept.delete(kept.keys().next().value);
    return (await Promise.all(out)).filter(Boolean);
  }
  return store;
}

/** The list of cities whose heights are known. Without it all land is level, and that is no reason not to open. */
async function heightsOf(base) { try { const ix = await get(`${base}index.json`, 'json', 2); return ix?.regions?.length ? { base: base.replace(/\/$/, ''), regions: ix.regions } : null; } catch { return null; } }

/** What this device is given to begin with. What it could not keep up with is remembered. */
function firstQuality() {
  const known = remember('quality'); if (known) return known;
  const phone = matchMedia('(pointer: coarse)').matches, cores = navigator.hardwareConcurrency || 4, memory = navigator.deviceMemory || 4;
  return phone ? (cores >= 6 && memory >= 4 ? 'mid' : 'low') : cores >= 6 ? 'high' : 'mid';
}
function remember(key, value) {
  try { if (value === undefined) return localStorage.getItem(`alimap.street.${key}`); if (value === null) localStorage.removeItem(`alimap.street.${key}`); else localStorage.setItem(`alimap.street.${key}`, value); } catch { /* private window */ }
  return null;
}

/** The place on a line that is nearest to [lon, lat]: which piece, and how far on it from 0 to 1. */
export function spotOn(line, [lon, lat]) {
  const wide = Math.cos(lat * Math.PI / 180), best = { i: 0, f: 0 }; let least = Infinity;
  for (let i = 0; i + 1 < line.length; i++) {
    const ax = (line[i][0] - lon) * wide, ay = line[i][1] - lat, dx = (line[i + 1][0] - line[i][0]) * wide, dy = line[i + 1][1] - line[i][1];
    const f = Math.min(1, Math.max(0, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1))), d = Math.hypot(ax + dx * f, ay + dy * f);
    if (d < least - 1e-9) { least = d; best.i = i; best.f = f; }
  }
  return best;
}

const metres = (m) => (m >= 9950 ? `${Math.round(m / 1000)} km` : m >= 950 ? `${(m / 1000).toFixed(1)} km` : `${m > 250 ? Math.round(m / 50) * 50 : Math.max(0, Math.round(m / 10) * 10)} m`);
const minutes = (s) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };

export function mount({ box, data, areas, houses = true, inset = null, quality = null, mode = null, rate = false, led = false, on = {} }) {
  const root = document.createElement('div');
  root.className = led ? 'ride led' : 'ride'; root.hidden = true;
  root.innerHTML = `<div class="ride-pic"></div>
    <div class="ride-turn" hidden><b class="ride-arrow" aria-hidden="true"></b><span><b class="ride-far"></b><span class="ride-what" aria-live="polite"></span><span class="ride-then" hidden></span></span></div>
    <div class="ride-wait" role="status"><i></i><span>Getting the street ready…</span></div>
    <div class="ride-side">
      <button type="button" class="ride-b" data-do="out" title="Back to the map" aria-label="Back to the map">${ICON.out}</button>
      <button type="button" class="ride-b" data-do="mode"></button>
      <button type="button" class="ride-b" data-do="follow" title="Follow my position" aria-label="Follow my position" aria-pressed="false">${ICON.follow}</button>
      <button type="button" class="ride-b" data-do="voice" hidden></button>
      <button type="button" class="ride-b" data-do="centre" title="Back behind the car" aria-label="Back behind the car" hidden>${ICON.centre}</button>
    </div>
    <div class="ride-foot"><div class="ride-speed"><b>0</b><small>km/h</small><i hidden></i></div><div class="ride-here" dir="auto" hidden></div>
      <div class="ride-drive"><button type="button" class="ride-b" data-do="play"></button><input type="range" min="0" max="1000" value="0" step="1" aria-label="Along the journey" hidden><span class="ride-left" hidden></span></div></div>`;
  box.appendChild(root);
  const $ = (s) => root.querySelector(s), button = (name) => $(`[data-do="${name}"]`);
  const ui = { pic: $('.ride-pic'), turn: $('.ride-turn'), arrow: $('.ride-arrow'), far: $('.ride-far'), what: $('.ride-what'), then: $('.ride-then'), speed: $('.ride-speed b'), limit: $('.ride-speed i'), here: $('.ride-here'), way: $('input'), left: $('.ride-left') };
  const text = (el, t) => { if (el.textContent !== t) el.textContent = t; };

  let view = null, opening = null, journey = null, order = 0, leaving = 0, born = null, pending = null, fix = null, resume = null, lostAt = -1e9, light = mode || remember('mode') || 'auto', grade = quality || firstQuality(), last = null, dragging = false, watch = led ? 0 : null, touched = false, lock = null, asking = false, askAgain = 0, off = 0, asked = 0, whose = '', crawls = false, deaf = false;
  // whoever is followed along a journey: the guide and since when, what it said last, the line of its way, and whether that is another than the page's; the last place of the device
  let sense = null, motion = null, heardOf = null;                                                                // what the phone feels: its places come late
  let guide = null, since = 0, told = null, line = null, own = false, raw = null, heardAt = 0, carAt = 0, looking = 0;
  const shown = () => !root.hidden;

  // --- what the view says ---------------------------------------------------------------
  function heard(e) {
    if (e.type === 'drive') { const was = last?.playing; last = e; if (e.playing !== was || (e.playing && !lock && performance.now() > askAgain)) stayLit(); show(e); on.drive?.(e); return; }
    if (e.type === 'seen') { root.classList.add('seen'); if (shown()) on.seen?.(); return; }
    if (e.type === 'busy') { root.classList.toggle('busy', e.busy); return; }
    if (e.type === 'empty') { say('This map has no streets here.'); return; }                       // whoever drives there is followed all the same
    if (e.type === 'holes') { say('Some streets did not load. Trying again…'); return; }
    if (e.type === 'slow') { if (!quality) slower(e.ms); return; }                                       // asked for by name: then it is wanted, however slow
    if (e.type === 'lost') { lost(); return; }
    if (e.type === 'error') console.warn('street view:', e.what, e.error);
  }
  /** A word on the screen, and gone again. */
  function say(words) { if (shown()) on.say?.(words, 5000); }
  /**
   * The graphics card was taken away. Phones do that while something else is on the screen: the view comes back by itself,
   * at the same place and still following. Twice within a minute is too much for this device: then back to the map.
   */
  function lost() {
    if (!view) return;                                                                                   // while it was opened: open() hears it by itself
    const again = here(), often = performance.now() - lostAt < 60000; lostAt = performance.now();
    view = null; bare();
    if (!shown()) return;
    if (often) { order++; resume = again; on.failed?.('lost'); return; }
    comeBack(again);
  }
  /** As soon as somebody looks at it. */
  function comeBack(how) {
    const mine = order, back = () => { if (document.hidden) return; document.removeEventListener('visibilitychange', back); if (shown() && !view && mine === order) open(how); };
    if (document.hidden) document.addEventListener('visibilitychange', back); else back();
  }
  /** What open() needs to go on from here. */
  const here = () => (pending ? { ...pending, ...journey } : journey ? { ...journey, from: view?.spot || 0, playing: !!(view ? view.state : last)?.playing } : { place: last ? [last.lon, last.lat] : born, heading: last ? last.heading : null });
  function show(e) {
    text(ui.speed, String(Math.round(e.speed * 3.6))); ui.limit.hidden = !(e.sure && e.limit >= 20); text(ui.limit, String(e.limit || ''));
    const name = e.street?.ar || e.street?.en || ''; ui.here.hidden = !name; text(ui.here, name);
    button('centre').hidden = !e.touched; if (touched !== !!e.touched) { touched = !!e.touched; on.touched?.(touched); }
    const playing = e.playing; if (button('play').dataset.on !== String(playing)) { button('play').dataset.on = String(playing); button('play').innerHTML = playing ? ICON.pause : ICON.play; button('play').setAttribute('aria-label', playing ? 'Stop' : 'Drive'); button('play').title = playing ? 'Stop' : 'Drive'; }
    ui.turn.hidden = !journey; ui.way.hidden = ui.left.hidden = !journey; if (!journey || !view) return;
    if (!dragging) { ui.way.value = String(Math.round(1000 * e.metres / Math.max(e.total, 1))); ui.way.setAttribute('aria-valuetext', `${metres(told ? told.left : Math.max(0, e.total - e.metres))} left`); }
    if (told) return;                                                                                      // the guide says what is on the line
    ui.then.hidden = true; ui.arrow.hidden = false;
    const next = view.turns.find((t, i) => i && t.metres > e.metres - 1), rest = Math.max(0, e.total - e.metres);
    point(ui.arrow, e.arrived || !next ? 'end' : next.turn || 'ahead');
    text(ui.far, e.arrived ? 'Arrived' : metres(next ? next.metres - e.metres : rest));
    text(ui.what, e.arrived ? '' : next ? `${next.step.text.replace(/ to arrive$/, '')}${next.step.name ? ` onto ${next.step.name}` : ''}` : 'to your destination');
    text(ui.left, `${metres(rest)} · ${minutes(journey.seconds * rest / Math.max(e.total, 1))}`);
    // somebody drives another way than the route, and there is no guide that sees it, or it has not found its feet for long
    if (e.mode === 'gps' && !led && !e.onRoute && e.speed > 2 && !(guide && performance.now() - since < 25000)) { off ||= performance.now(); if (performance.now() - off > 6000 && performance.now() - asked > 15000) { asked = performance.now(); off = 0; on.reroute?.(e.lon, e.lat); } } else off = 0;
  }
  function point(el, way) { if (el.dataset.way !== way) { el.dataset.way = way; el.innerHTML = TURN[way]; } }

  // --- the guide of the phone app, for whoever is followed along a journey ------------------------------
  const silent = () => say('This device has no English voice for this page. The turns are only shown.');
  const voice = led ? null : createVoice({ can: (yes) => { paintVoice(); if (!yes && told) silent(); } });
  if (voice) voice.muted = remember('voice') === 'off';
  function paintVoice() {
    const b = button('voice'), on = !voice?.muted; b.hidden = !guide || voice?.able === false;
    if (b.dataset.on !== String(on)) { b.dataset.on = String(on); b.innerHTML = on ? ICON.voice : ICON.mute; b.title = on ? 'Voice off' : 'Voice on'; b.setAttribute('aria-label', b.title); }
  }
  /** Begin, or begin again because it is another journey, or stop. */
  function guideMe() {
    unguided();
    if (!led && watch !== null && journey?.trip) {
      since = performance.now(); line = journey.route; own = false;
      guide = startGuide({ ...journey.trip, begins: line[0] }, { heard: guided, gone: (why) => { console.warn('no guide:', why); unguided(); } });
      if (heardOf) guide.at(heardOf);
    }
    paintVoice();
  }
  /** From here on as without a guide: the line shows the next turn of the list, and nothing is said. */
  function unguided() { guide?.close(); guide = told = line = null; voice?.hush(); if (voice) paintVoice(); }
  /** Some devices say nothing while they lie still, and the guide would take a red light for a tunnel. */
  function ask() {
    const quiet = performance.now() - heardAt;
    if (raw && !guide && !deaf && quiet > 9000 && raw.coords.speed > 2) { deaf = true; on.say?.('No GPS signal. Waiting for the next one.'); }        // the guide has words of its own for it
    if (raw && !document.hidden && quiet > 4000) navigator.geolocation.getCurrentPosition?.(placed, () => {}, { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 });
  }
  function guided(m) {
    if (m.is === 'way') {
      if (!sameLine(m.line, line)) { own = true; line = m.line; on.way?.(m); } else if (own) on.named?.(m.steps);       // the names on its first way the page has by itself
    } else if (m.is === 'now') {
      const first = !told; told = m; if (m.arrived) guide.rest();
      if (first && voice.able === false) silent();
      // as often as the phone app says it; in a tunnel the guide drives on, and in between the page does the same
      if (m.trouble !== 'lost' && (first || m.fresh || performance.now() - carAt > 900)) { carAt = performance.now(); car(...m.at); }
      showGuided();
    } else if (m.is === 'say') {
      // a page that was asleep hears it late, and one behind another gets no places: then nobody knows whether it is still true
      if (Date.now() - m.sent < 6000 && !(document.hidden && performance.now() - heardAt > 5000)) voice.say(m.words, m.name, m.urgent);
    } else if (m.is === 'hush') voice.hush(); else if (m.is === 'over') follow(false);
  }
  /** The line with the next turn, in the guide's words. */
  function showGuided() {
    const { arrived, trouble, then } = told, odd = arrived ? null : TROUBLE[trouble]; ui.turn.hidden = !journey;
    ui.arrow.hidden = !!odd; point(ui.arrow, arrived ? 'end' : ARROW[told.sign] || 'ahead');
    text(ui.far, arrived ? 'You have arrived' : odd ? odd[0] : told.far);
    text(ui.what, arrived ? (told.walk > 0 ? `${metres(told.walk)} more on foot` : '') : odd ? odd[1] : `${told.words}${told.onto ? ` onto ${told.onto}` : ''}`);
    ui.then.hidden = arrived || !!odd || !then;
    if (then) { const key = `${then.sign} ${then.words}`; if (ui.then.dataset.key !== key) { ui.then.dataset.key = key; ui.then.innerHTML = `then ${TURN[ARROW[then.sign] || 'ahead']} <span dir="auto"></span>`; ui.then.lastElementChild.textContent = then.words; } }
    text(ui.left, `${metres(told.left)} · ${minutes(told.seconds)}`);
  }
  /** Where the car stands, from whoever guides. */
  function car(...at) { fix = at; if (!pending) view?.setPosition(...fix); }

  /** Less on the stage when even few pixels come too slowly. With the least there is it stays as slow as it is, and says so once. */
  function slower(ms) {
    const next = { high: ms > 120 ? 'low' : 'mid', mid: 'low' }[grade];
    if (!next) { if (!crawls) { crawls = true; say('The 3D view runs slowly on this device.'); } return; }
    grade = next; remember('quality', next);
    const again = here();
    drop(); open(again);
  }

  // --- opening and closing -----------------------------------------------------------------
  async function ready(at) {
    if (view) return view;
    if (!opening) born = at;
    return opening ??= (async () => {
      const program = () => import('./view.js'), list = areas(), ground = heightsOf(`${data}h/`);                     // the view waits for them, but not with its first picture
      const { openStreet } = await program().catch(() => new Promise((ok) => { setTimeout(ok, 1500); }).then(program));
      const canvas = document.createElement('canvas'); root.classList.remove('seen'); ui.pic.replaceChildren(canvas);      // a canvas whose card was let go cannot be used again
      const v = await openStreet({ canvas, files: `${data}lib/`, areas: list, heights: ground, houses: houses && houseStore(`${data}b/`, (credit) => { whose = credit; if (shown()) on.houses?.(whose, !!view?.town?.land); }), quality: grade, mode: light, at, lanes: !led, on: heard });
      view = v; fit(); return v;
    })().finally(() => { opening = null; });
  }
  /** -> true when it is on screen, false when something newer came in between or it cannot be shown */
  async function open(how) {
    let { route = null, steps = [], seconds = 0, trip = null, place = null, heading = null, from = 0, playing = false } = how;
    if (how.live && watch === null) follow(true, [...place, heading, how.speed ?? null]);
    if ((led || told) && route && fix) from = spotOn(route, fix);                                                    // the car may be in the middle of its way: the streets there come first
    let came = true;
    const mine = ++order; pending = how;
    clearTimeout(leaving); root.hidden = false; root.classList.toggle('wait', !view?.town); root.dataset.sky = light === 'auto' ? hourAt((place || route[0])[0]) : light; view?.rest(false); fit();
    if (view && root.classList.contains('seen')) on.seen?.();
    journey = route && { route, steps, seconds, trip }; ui.turn.hidden = true; paintLive();
    if (watch !== null && route !== line) guideMe();                                                       // another journey, and not the way that the guide itself has found
    try {
      const v = await ready(!route ? (watch !== null && fix ? [fix[0], fix[1]] : place) : led && fix ? [fix[0], fix[1]] : route[0]);
      if (mine !== order) { if (!shown()) idle(); return false; }                                         // left before it was there
      const old = resume; resume = null;
      if (route && !from && old?.route === route) ({ from, playing } = old);
      pending = { ...how, from, playing };
      if (route) {
        ({ steps } = journey);                                                                                 // the streets' names may have come meanwhile
        came = await v.setRoute(route, turnsOf(steps), { from, play: playing, stay: watch !== null });
        if (mine === order && journey.steps !== steps) v.renameTurns(turnsOf(journey.steps));
        if (mine === order && watch !== null && fix) v.setPosition(...fix);                                    // a new view does not know where the driver is
      }
      else if (watch !== null && fix) came = await v.follow(...fix);
      else came = await v.look(place[0], place[1], heading);
      if (mine !== order) return false;
      if (!came && view !== v) return false;                                                                // its graphics card went meanwhile: lost() has seen to it
      if (!came && !v.town) throw new Error('nothing of the map could be loaded');
      pending = null; root.classList.remove('wait'); on.houses?.(whose, !!v.town?.land); v.wake(12);
      return true;
    } catch (e) {
      console.warn('street view:', e);
      if (mine !== order) return false;
      if (/graphics card/.test(e?.message) && performance.now() - lostAt > 60000) { lostAt = performance.now(); drop(); comeBack({ ...how, ...journey, from, playing }); return false; }
      drop(); root.hidden = true; on.failed?.('error', e); return false;
    }
  }
  function hide() {
    if (shown()) on.say?.(null);
    if (view && journey && !pending) resume = view.state.arrived ? null : here();                                   // who comes back goes on from there, and as it was
    order++; pending = null; root.hidden = true; root.classList.remove('wait'); follow(false); idle();
  }
  function idle() { view?.pause(); view?.rest(true); stayLit(); clearTimeout(leaving); leaving = setTimeout(drop, KEEP); }
  function drop() { view?.close(); view = null; bare(); }
  function bare() { ui.pic.innerHTML = ''; root.classList.remove('seen'); }
  const fit = () => { if (view && shown()) view.resize(ui.pic.clientWidth || 300, ui.pic.clientHeight || 150, inset?.()); };
  const size = new ResizeObserver(fit); size.observe(ui.pic);
  const meter = rate && root.appendChild(Object.assign(document.createElement('div'), { className: 'ride-rate' }));
  const measuring = meter && setInterval(() => {
    if (!view || !shown()) return;
    const r = view.rate(), n = (x) => Math.round(x).toLocaleString('en');
    if (r.count < 5) return;
    text(meter, `${n(1000 / Math.max(r.middle, 1))} pictures a second (${n(r.middle)} ms, slowest ${n(r.slowest)})\n${r.quality}, ${n(r.width)} x ${n(r.height)} dots (${n(r.ratio * 100)} %)\n${n(r.triangles)} triangles in ${n(r.calls)} pieces\n${r.card}\n${navigator.hardwareConcurrency || '?'} cores, ${navigator.deviceMemory || '?'} GB${sense ? `\nplaces ${sense.late === null ? '? s' : `${sense.late.toFixed(1)} s`} later than they say${sense.found?.sure ? ', felt' : ''}` : ''}`);
  }, 500);

  // --- buttons ----------------------------------------------------------------------------------
  function paintMode() { const b = button('mode'); b.innerHTML = ICON[light]; b.title = `${MODES[light]}. Press to change`; b.setAttribute('aria-label', b.title); }
  paintMode(); button('play').innerHTML = ICON.play; button('play').title = 'Drive'; button('play').setAttribute('aria-label', 'Drive');
  const act = {
    out: () => on.leave?.(), centre: () => view?.recentre(), follow: () => follow(watch === null),
    mode: () => { const all = Object.keys(MODES); light = all[(all.indexOf(light) + 1) % all.length]; remember('mode', light); view?.setMode(light); paintMode(); on.mode?.(light); },
    voice: () => { voice.muted = !voice.muted; remember('voice', voice.muted ? 'off' : null); paintVoice(); },
    play: () => { if (!view) return; if (last?.playing) view.pause(); else { if (watch !== null) follow(false); if (!view.play()) say('There is no street to drive on here.'); } },
  };
  root.addEventListener('click', (e) => { if (guide) voice.unlock(); const b = e.target.closest('[data-do]'); if (b) act[b.dataset.do](); });      // the first press may not have been enough
  ui.way.addEventListener('pointerdown', () => { dragging = true; });
  for (const name of ['pointerup', 'pointercancel']) ui.way.addEventListener(name, () => { setTimeout(() => { dragging = false; }); });      // let go where it was: no change
  ui.way.addEventListener('input', () => { dragging = true; if (view) text(ui.left, metres(view.turns.total * (1 - ui.way.value / 1000))); });
  ui.way.addEventListener('change', () => { dragging = false; if (watch !== null) follow(false); view?.seek(view.turns.total * ui.way.value / 1000); });
  const key = (e) => {
    if (!shown() || e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
    if (e.key === 'Escape') on.leave?.(); else if (e.key === ' ' && e.target?.tagName !== 'BUTTON') { e.preventDefault(); act.play(); }
  };
  addEventListener('keydown', key);

  // --- where the driver really is -------------------------------------------------------------------
  /** Without a journey there is nothing to play and no way to slide along: the car goes where its driver goes. */
  const paintLive = () => { const yes = !led && watch !== null; button('follow').setAttribute('aria-pressed', String(yes)); button('follow').title = yes ? 'Stop following my position' : 'Follow my position'; root.classList.toggle('live', yes && !journey); };
  /** at: where they are, when that is known already: [lon, lat, heading, speed] */
  function follow(yes, at = null) {
    if (led) return;                                                                                        // from the first moment to the last
    if (!yes) {
      if (watch !== null) { navigator.geolocation.clearWatch(watch); view?.stay(); }
      watch = raw = heardOf = null; clearInterval(looking); feel(false); if (deaf) on.say?.(null); deaf = false; unguided(); paintLive(); stayLit(); return;
    }
    if (!navigator.geolocation) { on.say?.('This browser has no location.'); return; }
    if (journey?.trip) voice.unlock();                                                                      // here and not later: a phone lets a page speak only out of a press
    if (!at) on.say?.('Finding you…');
    let first = !at; fix = at; raw = heardOf = null; deaf = false; feel(true); clearInterval(looking); looking = setInterval(ask, 2000);
    watch = navigator.geolocation.watchPosition((p) => {
      if (first) { first = false; on.say?.(null); }
      placed(p);
    }, (e) => {                                                                                             // a tunnel or a garage is no reason to stop: the next fix comes by itself
      if (e.code === 1) { follow(false); on.say?.('This page may not see your location.'); } else if (first) on.say?.('Still looking for you…');
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    guideMe(); paintLive(); stayLit();
  }
  /** The phone's places come seconds late, but what it feels it says at once (sense.js). None of it leaves this page. */
  function feel(yes) {
    if (motion) removeEventListener('devicemotion', motion); motion = null; if (!yes) { sense = null; return; }
    const late = parseFloat(remember('late')), xyz = (a, p, q, r) => (a && Number.isFinite(a[p]) && Number.isFinite(a[q]) && Number.isFinite(a[r]) ? [a[p], a[q], a[r]] : null);
    sense = createSense({ late: late >= 0 && late < 9 ? late : null });
    motion = (e) => { const weight = xyz(e.accelerationIncludingGravity, 'x', 'y', 'z'), push = xyz(e.acceleration, 'x', 'y', 'z') || weight; if (push) sense?.felt(performance.now() / 1000, xyz(e.rotationRate, 'alpha', 'beta', 'gamma'), push, weight); };
    addEventListener('devicemotion', motion);
  }
  function placed(p) {
    if (watch === null) return;
    const { coords: c } = p, known = (x) => (Number.isFinite(x) ? x : null), late = (Date.now() - p.timestamp) / 1000, old = late > 0 && late < 10 ? late : 0;      // some phones have a clock of their own
    raw = p; heardAt = performance.now();
    const at = present(sense, { t: heardAt / 1000 - old, lon: c.longitude, lat: c.latitude, h: known(c.heading), v: known(c.speed) }, old);
    // what the guide says has to come in time as well. One that would take it back in time it does not get, and beyond five seconds it no longer sees itself arrive
    const when = Date.now() - Math.min(at[4], 4.5) * 1000; if (!(when <= heardOf?.timestamp)) { heardOf = { timestamp: when, coords: { longitude: at[0], latitude: at[1], heading: at[2], speed: at[3], accuracy: c.accuracy } }; guide?.at(heardOf); }
    if (sense.late !== null) remember('late', sense.late.toFixed(1));
    if (deaf) { deaf = false; on.say?.(null); }
    if (told) return;                                                                                       // the guide knows better where on the road that is
    fix = at;
    if (!pending || !journey) view?.setPosition(...fix);
  }
  /**
   * The screen stays on while something drives here: the demo, a journey, or the phone in its holder in the car. Not while the
   * car stands. The browser takes this back whenever something else is on the screen, so it is asked for again after that.
   */
  function stayLit() {
    const wanted = () => shown() && !document.hidden && (watch !== null || !!view?.state.playing);
    if (!wanted()) { lock?.release?.().catch(() => {}); lock = null; return; }
    if (lock || asking || !navigator.wakeLock) return;
    asking = true; askAgain = performance.now() + 30000;
    navigator.wakeLock.request('screen').then((l) => { lock = l; l.addEventListener?.('release', () => { if (lock === l) lock = null; }); }, () => { /* a phone that saves its battery may refuse */ }).then(() => { asking = false; if (lock && !wanted()) stayLit(); });
  }
  document.addEventListener('visibilitychange', stayLit);

  return {
    open, hide, fit, follow,
    /** Where the car is, from whoever guides: degrees from north and metres a second, or null. */
    lead(lon, lat, heading = null, speed = null) { car(lon, lat, heading, speed); },
    /** To a step of the journey: some way before its turn, to see what is meant. */
    step(s) { if (!view || !journey) return; const t = view.turns.find((q) => q.step === s); if (t) view.seek(Math.max(0, t.metres - (t.turn ? 45 : 0))); },
    /** The same route, but its streets have got their names. */
    steps(steps) { if (journey) { journey.steps = steps; view?.renameTurns(turnsOf(steps)); } },
    close() { order++; size.disconnect(); clearTimeout(say.timer); clearTimeout(leaving); clearInterval(measuring); removeEventListener('keydown', key); document.removeEventListener('visibilitychange', stayLit); follow(false); voice?.close(); drop(); stayLit(); root.remove(); },
    /** On screen, and with its streets. The car and the sky are there earlier: on.seen(). */
    get ready() { return shown() && !!view && !root.classList.contains('wait'); },
    get on() { return shown(); }, get view() { return view; }, get quality() { return grade; },
  };
}
