/**
 * Sky, sun and air: day, evening and night.
 *
 * The files in lib/sky/ come from services/maps/make/sky.py: NAME.json (sun, light from all sides, air, exposure), NAME.bin (the
 * surroundings for reflections, blurred for each roughness) and NAME.webp (the clouds, as a factor on level 0 of the .bin). All numbers
 * live in the table MODES of that program. A change of mode blends everything over 1.5 seconds.
 *
 *   stage.setMode('day' | 'evening' | 'night' | 'auto')      auto = the hour it is at the stage's origin; everyone else hears only the first three
 *   returned object: { mesh, ready, moving, modes, real(lon, lat, date), sunAt(lon, lat, date) }
 */
const SECONDS = 1.5;
const VEC = ['sunColor', 'air', 'airGlow', 'haze', 'tint', 'look'];
const INTO = { sunColor: 'uSunColor', air: 'uAir', airGlow: 'uAirGlow', haze: 'uHaze', tint: 'uTint', look: 'uLook' };

/** Where the sun stands over a place: azimuth and height in degrees. Good to a few tenths of a degree. */
export function sunAt(lon, lat, date = new Date()) {
  const r = Math.PI / 180, n = date.getTime() / 86400000 - 10957.5, g = (357.528 + 0.9856003 * n) * r;
  const l = (280.46 + 0.9856474 * n + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r, e = 23.439 * r;
  const dec = Math.asin(Math.sin(e) * Math.sin(l)), ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l));
  const t = (280.46062 + 360.98564737 * n + lon) * r - ra, p = lat * r;
  const height = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(t));
  return { azimuth: (Math.atan2(-Math.sin(t), Math.tan(dec) * Math.cos(p) - Math.sin(p) * Math.cos(t)) / r + 360) % 360, height: height / r };
}
/** Which of the three modes fits the hour there. */
export function real(lon, lat, date) { const h = sunAt(lon, lat, date).height; return h > 17 ? 'day' : h > -3 ? 'evening' : 'night'; }

export async function createSky(stage) {
  const { T, frame } = stage, modes = {};
  const blank = new T.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); blank.needsUpdate = true;

  // --- files ------------------------------------------------------------------
  const cache = new Map();
  const load = (name) => {
    if (!cache.has(name)) cache.set(name, (async () => {                 // what failed is forgotten, as in core.js
      const [m, bin] = await Promise.all([stage.json(`sky/${name}.json`), stage.binary(`sky/${name}.bin`)]);
      const packed = new Uint32Array(bin), light = new Float32Array(packed.length * 3);
      for (let i = 0; i < packed.length; i++) {
        const p = packed[i], s = 2 ** ((p >>> 27) - 24);
        light[i * 3] = (p & 511) * s; light[i * 3 + 1] = ((p >>> 9) & 511) * s; light[i * 3 + 2] = ((p >>> 18) & 511) * s;
      }
      return modes[name] = { ...m, light };
    })().catch((why) => { cache.delete(name); throw why; }));
    return cache.get(name);
  };
  // a cloud picture is 16 MB on the graphics card: only those on show are kept
  const clouds = (name) => stage.texture(`sky/${name}.webp`, { mips: false, aniso: 1 }).then((t) => { t.wrapT = T.ClampToEdgeWrapping; return t; });

  // --- the surroundings: one texture, mixed here while the mode changes -----------
  const hour = () => real(...stage.origin);
  const first = stage.mode === 'auto' ? hour() : stage.mode;
  const start = await load(first), [W, H] = start.size;
  const mipmaps = [];
  for (let l = 0; l < start.levels; l++) mipmaps.push({ data: new Uint16Array((W >> l) * (H >> l) * 4).fill(15360), width: W >> l, height: H >> l });
  const env = new T.DataTexture(mipmaps[0].data, W, H, T.RGBAFormat, T.HalfFloatType);
  env.mipmaps = mipmaps; env.generateMipmaps = false; env.wrapS = T.RepeatWrapping; env.minFilter = T.LinearMipmapLinearFilter; env.magFilter = T.LinearFilter;
  frame.uEnv.value = env; frame.uEnvLevels.value = start.levels - 1;
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  const toHalf = (v) => {                               // light is never negative and never above 65000
    if (v < 6.1e-5) return Math.round(v * 16777216);
    f32[0] = v; return ((u32[0] + 4096) >>> 13) - 114688;
  };
  function fillEnv(a, b, k) {
    let i = 0;
    for (const { data } of mipmaps) for (let j = 0; j < data.length; j += 4) for (let c = 0; c < 3; c++, i++) data[j + c] = toHalf(a[i] + (b[i] - a[i]) * k);
    env.needsUpdate = true;
  }

  // --- everything that is a number ----------------------------------------------
  const own = { uCloudA: { value: blank }, uCloudB: { value: blank }, uMix: { value: 0 }, uDisc: { value: new T.Vector4() } };
  const A = new T.Vector3(), B = new T.Vector3();
  const slerp = (out, a, b, k) => {
    A.set(...a); B.set(...b); const w = Math.acos(Math.max(-1, Math.min(1, A.dot(B)))), s = Math.sin(w);
    return s < 1e-3 ? out.copy(B) : out.set(0, 0, 0).addScaledVector(A, Math.sin((1 - k) * w) / s).addScaledVector(B, Math.sin(k * w) / s).normalize();
  };
  function numbers(a, b, k) {
    for (const n of VEC) frame[INTO[n]].value.set(...a[n].map((x, i) => x + (b[n][i] - x) * k));
    for (let n = 0; n < 9; n++) frame.uSky.value[n].set(...a.sky[n].map((x, i) => x + (b.sky[n][i] - x) * k));
    frame.uExposure.value = a.exposure * (b.exposure / a.exposure) ** k;
    frame.uNight.value = a.night + (b.night - a.night) * k;
    slerp(frame.uGlowDir.value, a.glowDir, b.glowDir, k);
    const disc = own.uDisc.value, moon = k < 0.5 ? a.night === 1 : b.night === 1;
    if ((a.night === 1) !== (b.night === 1)) {          // the sun goes, the moon comes: never one light that flies across the sky
      const fade = Math.abs(1 - 2 * k), from = k < 0.5 ? a : b;
      frame.uSunDir.value.set(...from.sunDir); frame.uSunColor.value.set(...from.sunColor).multiplyScalar(fade); disc.set(moon ? 0 : fade, moon ? fade : 0, k < 0.5 ? 1 - k : k, 0);
    } else { slerp(frame.uSunDir.value, a.sunDir, b.sunDir, k); disc.set(moon ? 0 : 1, moon ? 1 : 0, 1, 0); }
  }

  // --- the dome -----------------------------------------------------------------
  const dome = new T.Mesh(new T.SphereGeometry(3000, 32, 16), stage.material({
    name: 'sky', depthWrite: false, side: T.BackSide,
    uniforms: `uniform sampler2D uCloudA, uCloudB;   // clouds of the old and the new mode
uniform float uMix;
uniform vec4 uDisc;                      // how much of the sun, of the moon`,
    raw: /* glsl */`
vec3 stars(vec3 d) {
  float px = max(length(fwidth(d)), 5e-4), high = smoothstep(.06, .55, d.y);
  if (high <= 0.) return vec3(0.);
  vec3 a = abs(d), q = a.y > a.x && a.y > a.z ? vec3(d.xz / a.y, 0.) : a.x > a.z ? vec3(d.yz / a.x, 3.) : vec3(d.xy / a.z, 6.);   // one face of a cube
  vec3 s = vec3(0.);
  for (int i = 0; i < 2; i++) {
    float n = i == 0 ? 26. : 60.; vec2 c = floor(q.xy * n), r = hash2(c + q.z * 57. + float(i) * 311.), m = hash2(c + 91.7 + q.z * 31. + float(i) * 77.);
    vec2 to = (q.xy * n - c - .2 - .6 * r) / n;           // stars keep away from the edge of their cell, so one cell is enough
    float size = max(px * .7, .0007), power = pow(m.x, i == 0 ? 12. : 6.) * (i == 0 ? 2.2 : .30);
    s += mix(vec3(1., .80, .62), vec3(.72, .84, 1.), m.y) * power * exp(-dot(to, to) / (size * size)) * min(1., 1.6e-6 / (size * size));
  }
  return s * high;
}
vec3 moon(vec3 d) {
  float c = dot(d, uSunDir), t = acos(clamp(c, -1., 1.));
  vec3 halo = vec3(.55, .62, .80) * (.085 * exp(-t * 26.) + .022 * exp(-t * 7.));
  const float R = .0125;
  if (t > R * 1.3) return halo;
  vec3 x = normalize(cross(vec3(0., 1., 0.), uSunDir)), y = cross(uSunDir, x); vec2 p = vec2(dot(d, x), dot(d, y)) / R;
  float edge = 1. - smoothstep(1. - fwidth(t) / R, 1. + fwidth(t) / R, t / R), seas = smoothstep(.38, .62, fbm(p * 1.7 + 3.7)) * .42 + .16 * fbm(p * 7.);
  return halo + vec3(1., .97, .90) * edge * (1.05 - seas) * (1. - .25 * dot(p, p)) * .95;
}
vec3 raw() {
  vec3 d = normalize(vWorld - cameraPosition), side = air(vec3(d.x, max(d.y, 0.), d.z));
  if (d.y < 0.) {                                                // where the drawn ground ends, more ground: sand in the same light and haze
    vec3 sand = vec3(.34, .275, .20) * (uSunColor * max(uSunDir.y, 0.) + skyLight(vec3(0., 1., 0.)));
    return mix(side, sand, exp(-uHaze.x * max(cameraPosition.y - uGround, .5) / -d.y));
  }
  if (d.y <= .008) return side;
  float lift = mix(1., 2.1, smoothstep(.35, .55, uSunDir.y) * (1. - uNight));   // by day the blue begins lower: a driver sees only the lowest 20 degrees, and there all is white
  vec2 q = around(normalize(vec3(d.x, d.y * lift, d.z))), k = vec2(q.x, q.y * 2.);
  vec3 cloud = textureLod(uCloudA, k, 0.).rgb;
  if (uMix > 0.) cloud = mix(cloud, textureLod(uCloudB, k, 0.).rgb, uMix);
  vec3 c = textureLod(uEnv, q, 0.).rgb * exp2((cloud - .50196) * 4.);
  float dust = exp(-uHaze.x / (uHaze.y * max(d.y, .004)));       // what the air lets through from outside
  if (uDisc.x > 0.) {
    float s = dot(d, uSunDir), t = acos(clamp(s, -1., 1.));
    c += uSunColor * uDisc.x * dust * (60. * (1. - smoothstep(.0046, .0062, t)) + 3.2 * exp(-t * 55.) + .55 * exp(-t * 14.));
  }
  if (uDisc.y > 0.) c += (moon(d) + stars(d) * .5) * uDisc.y * dust;
  return mix(side, c, smoothstep(.008, .035, d.y));               // and the last bit is air, exactly the colour of haze() far away
}`,
  }, own));
  dome.frustumCulled = false; dome.renderOrder = 1000;
  stage.onFrame(() => dome.position.copy(stage.camera.position));
  stage.add(dome, false);

  // --- modes ------------------------------------------------------------------
  let now = start, name = first, run = null, order = 0, auto = stage.mode === 'auto', beat = 0;
  stage.mode = first;
  own.uCloudA.value = await clouds(first); fillEnv(start.light, start.light, 0); numbers(start, start, 1);
  const set = stage.setMode;
  stage.setMode = (m) => { auto = m === 'auto'; set.call(stage, auto ? hour() : m); };
  const sky = { dispose() { order++; }, mesh: dome, modes, real, sunAt, moving: false, ready: Promise.resolve(), get auto() { return auto; } };
  stage.onMode((m) => {
    const mine = ++order;
    sky.ready = (async () => {
      let next, picture;
      for (;;) {                                        // the line may be away for a moment: until somebody asks for another light
        try { [next, picture] = await Promise.all([load(m), clouds(m)]); break; } catch { await new Promise((ok) => { setTimeout(ok, 3000); }); if (mine !== order) return; }
      }
      while (run && mine === order && run.name !== m) { run.speed = 5; await run.done; }      // a change in the middle of a change: end the first one quickly
      if (mine !== order || m === (run ? run.name : name)) return;
      let end; const done = new Promise((ok) => { end = ok; });
      own.uCloudB.value = picture; run = { a: now, b: next, picture, t: 0, name: m, speed: 1, done, end }; sky.moving = true;
    })();
  });
  function settle() {
    const { b, picture, end } = run, old = own.uCloudA.value;
    fillEnv(b.light, b.light, 0); numbers(b, b, 1);
    own.uCloudA.value = picture; own.uCloudB.value = blank; own.uMix.value = 0;
    if (old !== picture) old.dispose();                 // three.js brings it back by itself if it is needed again
    now = b; name = run.name; run = null; sky.moving = false; stage.still(); end();
  }
  stage.onFrame((dt) => {
    if (auto && (beat += dt) > 30) { beat = 0; const m = hour(); if (m !== stage.mode) set.call(stage, m); }
    if (!run) return;
    run.t += (Math.min(dt, 0.1) / SECONDS) * run.speed;
    if (run.t >= 1) { settle(); return; }
    const k = run.t * run.t * (3 - 2 * run.t);
    numbers(run.a, run.b, k); own.uMix.value = k; fillEnv(run.a.light, run.b.light, k); stage.still();
  });
  return sky;
}
