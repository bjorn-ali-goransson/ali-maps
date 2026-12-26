/**
 * The car we follow, a white coupe of our own, and the cars parked along the streets.
 *
 * Models: lib/model/coupe.glb (coupe_low.glb on `low`) and parked.glb, made by coupe.py and fleet.py
 * in services/maps/make.
 * Each vertex carries COLOR_0 = (what it is made of, openness to the sky, ..). One shader knows
 * every material by that number, so a whole car is one draw. Space of a car: x right, y up, z BACK.
 */

/** Shapes of lamps and glass, in the car's own metres. The same numbers as in services/maps/make/coupe.py. */
const SHAPES = /* glsl */`
float inPoly(vec2 p, vec2 q[6]) {                         // signed distance, negative inside
  float d = 1e3, s = 1.; vec2 a = q[5];
  for (int i = 0; i < 6; i++) {
    vec2 b = q[i], e = a - b, w = p - b, r = w - e * clamp(dot(w, e) / dot(e, e), 0., 1.);
    d = min(d, dot(r, r));
    bvec3 c = bvec3(p.y >= b.y, p.y < a.y, e.x * w.y > e.y * w.x);
    if (all(c) || all(not(c))) s = -s;
    a = b;
  }
  return s * sqrt(d);
}
float box(vec2 p, vec2 c, vec2 h, float r) { vec2 q = abs(p - c) - h + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
`;

/** What one sees through the dark glass: seats, the shelf behind them, and light through the windows on the far side. */
const CABIN = /* glsl */`
vec3 cabin(vec3 p, vec3 d, vec3 out_) {
  vec3 far = (mix(vec3(-.67, .5, -.95), vec3(.67, 1.30, 1.55), step(0., d)) - p) / (d + vec3(1e-5) * (step(0., d) * 2. - 1.));
  float t = min(far.x, min(far.y, far.z)), front = (.30 - p.z) / d.z, back = (.86 - p.z) / d.z, best = t;
  vec3 up = skyLight(vec3(0, 1, 0)), e = p + d * t, c = vec3(0.);
  if (e.y > .955 && e.y < 1.20 && t < far.y) c = out_ * .5; else c = up * .012 * (e.y < .6 ? .5 : 1.);
  if (front > 0. && front < best) {
    vec2 q = (p + d * front).xy; q.x = abs(q.x) - .355;
    float s = min(box(q, vec2(0., .73), vec2(.225, .26), .10), box(q, vec2(0., 1.055), vec2(.125, .070), .05));
    if (s < 0.) { c = up * (.022 + .05 * smoothstep(.8, 1.12, q.y)) * (1. - .5 * smoothstep(-.03, 0., s)); best = front; }
  }
  if (back > 0. && back < best) {
    vec2 q = (p + d * back).xy; q.x = abs(q.x) - .29;
    float s = box(q, vec2(0., .70), vec2(.26, .25), .07);
    if (s < 0.) { c = up * (.018 + .035 * smoothstep(.75, .95, q.y)); best = back; }
  }
  if (d.y < 0. && p.z > .9) { float shelf = (.935 - p.y) / d.y; vec3 q = p + d * shelf; if (shelf < best && q.z > .92) c = up * vec3(.020, .019, .018); }
  return c;
}
`;

const MATERIALS = /* glsl */`
void surface(inout Surface s) {
  int m = int(vMat + .5); vec3 p = vObj, v = normalize(vWorld - cameraPosition); float ax = abs(p.x); s.ao = vAo;
  if (m == 0) {                                                                                  // white paint under lacquer
    float dust = smoothstep(.62, .16, p.y) * (.25 + .5 * noise(p.zy * vec2(5., 9.) + ax * 4.));
    s.color = mix(vec3(.68, .68, .67), vec3(.46, .38, .28), dust * .30); s.rough = .42; s.clear = 1. - dust * .7;
    s.color *= mix(.74, 1., smoothstep(.30, .95, vAo)) * mix(.50, 1., smoothstep(-.7, .5, s.normal.y));                                          // hollows look a little deeper than the sums say: white forgives nothing
    if (p.x > .7) { float flap = abs(length((p.zy - vec2(1.33, .805)) * vec2(1., 1.12)) - .072), fw = fwidth(p.z) + fwidth(p.y); s.color *= mix(1., smoothstep(.0008, .0022 + fw, flap), min(1., .005 / fw)); }   // the flap over the tank
  } else if (m == 1 || m == 18 || m == 19) {                                                     // glass
    s.color = vec3(.004); s.rough = .02; s.clear = 1.; vec3 d = normalize(-vEye);
    float seen = .75, rim = 0.;
    if (m == 18) {                                                                               // behind: black edge, wires that keep it warm, brake light
      float u = p.z + .15 * p.x * p.x, side = mix(.625, .520, clamp((u - .8) / .750, 0., 1.)) - ax, e = min(side, min(u - .80, 1.550 - u));
      rim = smoothstep(.052, .040, e);
      float w = abs(fract((u - .9) / .034) - .5) * .034, fw = fwidth(u);
      seen *= 1. - .35 * smoothstep(.0012 + fw, .0004, w) * smoothstep(.07, .09, e) * clamp(.004 / max(fw, 1e-4), 0., 1.);
      float lamp = box(vec2(p.x, u), vec2(0., .868), vec2(.13, .012), .008);
      if (lamp < 0.) { s.color = vec3(.12, .002, .003); s.glow = vec3(1., .014, .008) / uExposure * uLights.z * 1.7 * (.75 + .25 * sin(p.x * 420.)); }
    } else if (m == 19) { rim = smoothstep(.93, .89, p.y); seen = .7; }
    s.glow += cabin(p, d, mirrored(v, .12)) * seen * vec3(.62, .70, .68) * (1. - rim);
  } else if (m == 2) { s.color = vec3(.006); s.rough = .12; s.clear = 1.; }                      // black and shiny
  else if (m == 3) { s.color = vec3(.016) * (.8 + .4 * noise(p.xy * 220. + p.z * 170.)); s.rough = .55; }   // black plastic
  else if (m == 4) {                                                                             // tail lights: a bent bar of light behind dark red glass
    vec2 q[6] = vec2[6](vec2(.375, .868), vec2(.98, .907), vec2(.98, .735), vec2(.745, .745), vec2(.655, .800), vec2(.395, .828));
    float d = -inPoly(vec2(ax, p.y), q), bar = smoothstep(.0045, .0015, abs(d - .017) - .0045), in_ = smoothstep(.022, .030, d);
    float ribs = .6 + .4 * sin((ax * 1.0 - p.z * .8) * 330.), fw = fwidth(ax - p.z); ribs = mix(ribs, .6, clamp(fw * 120., 0., 1.));
    s.color = mix(vec3(.07, .001, .002), vec3(.34, .006, .008), bar); s.color = mix(s.color, vec3(.13, .002, .003) * (.4 + ribs), in_);
    s.rough = .25; s.clear = 1.;
    // a lamp is as bright as the film allows and no brighter: from about 1.5 on red turns pink
    s.glow = vec3(1., .014, .008) / uExposure * (uLights.x * (bar * 1.1 + in_ * .11 * ribs + .03) + uLights.z * (bar * 1.3 + in_ * .85 * ribs + .10)) + s.color * skyLight(s.normal) * bar * .5;
    // the outer end of it blinks
    float turn = (p.x > 0. ? uBlink.y : uBlink.x) * smoothstep(.735, .755, ax); s.color = mix(s.color, vec3(.30, .09, .004), turn); s.glow = mix(s.glow, AMBER / uExposure * (bar * 1.5 + in_ * (.75 + .5 * ribs) + .12), turn);
  } else if (m == 5) {                                                                           // headlights: two lenses in a dark house, a line of light above
    vec2 a = vec2(ax, p.y); a.y -= (ax - .7) * .24; float eye = 1.;
    for (int i = 0; i < 3; i++) eye = min(eye, box(a, vec2(.665 + float(i) * .062, .604), vec2(.023, .016), .007));
    float line_ = abs(p.y - (.628 + (ax - .52) * .23) + .004) - .004;
    s.color = mix(vec3(.018), vec3(.10), smoothstep(.003, .0, abs(eye) - .001)); s.color += vec3(.10, .11, .13) * smoothstep(.0, -.012, eye) * smoothstep(.585, .62, a.y); s.rough = .2; s.clear = 1.;
    float on = smoothstep(.002, -.004, eye), bar = smoothstep(.002, -.001, line_);
    s.color = mix(s.color, vec3(.6), bar);
    s.glow = vec3(1., .96, .88) * (uLights.y * (on * 14. + .25) + (uLights.y * 3. + .55) * bar);
    float turn = (p.x > 0. ? uBlink.y : uBlink.x) * bar; s.color = mix(s.color, vec3(.30, .09, .004), turn); s.glow = mix(s.glow, AMBER / uExposure * 1.6, turn);      // the line of light turns amber
  } else if (m == 6) { s.color = vec3(.62, .60, .58); s.metal = 1.; s.rough = .16; }             // polished steel
  else if (m == 7) {                                                                             // tyre: grooves round it, blocks across, letters none
    float r = length(p.yz), a = atan(p.y, p.z), x = p.x, tread = smoothstep(.318, .324, r), fw = fwidth(x) + fwidth(r);
    float ring = min(min(abs(abs(x) - .025), abs(abs(x) - .066)), 1.) - .0045, cut_ = abs(fract(a * 11.14 + abs(x) * 5.) - .5) / 11.14 * .33 - .0022;
    float g = max(smoothstep(.002, -.002, ring), smoothstep(.001, -.001, cut_) * step(.07, abs(x)));
    s.color = vec3(.030) * (1. - .75 * g * tread * clamp(.01 / max(fw, 1e-4), 0., 1.)) + vec3(.030, .025, .018) * tread * .35;
    s.color += vec3(.007) * step(.285, r) * step(r, .288) * (1. - tread); s.rough = .78;
  } else if (m == 8) { s.color = vec3(.42, .42, .43); s.metal = .65; s.rough = .26; s.clear = .6; } // rims
  else if (m == 9) { float r = length(p.yz); s.color = vec3(.36) * (.85 + .15 * sin(r * 1500.) * clamp(.0006 / fwidth(r), 0., 1.)); s.metal = 1.; s.rough = .34; }
  else if (m == 10) { float fw = fwidth(p.x) + fwidth(p.y) + fwidth(p.z), k = clamp(.0055 / max(fw, 1e-4), .22, 1.); s.color = mix(vec3(.50, .49, .47), vec3(.010), k); s.rough = .9; s.ao *= mix(1., .35, k); }                         // gaps between panels
  else if (m == 11) { s.color = vec3(.66, .66, .64); s.rough = .45; s.clear = .4; }              // plate, empty on purpose
  else if (m == 12) { s.color = vec3(.010); s.rough = .9; }                                      // underneath
  else if (m == 13) { s.color = vec3(.30, .004, .006); s.rough = .2; s.clear = 1.; s.glow = vec3(.35, .004, .003) * uLights.x * .4; }
  else if (m == 14) { s.color = vec3(.75); s.metal = 1.; s.rough = .03; }                        // mirrors
  else if (m == 15) { s.color = vec3(.10); s.metal = .3; s.rough = .4; }                         // brakes
}`;

const CAR = {
  attributes: ['vec4 color'], varyings: ['vec3 vObj', 'vec3 vEye', 'flat float vMat', 'float vAo'], uniforms: `uniform vec3 uLights;     // tail lights, headlights, brakes: 0 to 1
uniform vec2 uBlink;      // the lamps that blink, left and right
const vec3 AMBER = vec3(1., .27, .010);`,
  shape: /* glsl */`void shape(inout vec3 p, inout vec3 n) {
#ifdef INSTANCED
  mat4 m = modelMatrix * instanceMatrix;
#else
  mat4 m = modelMatrix;
#endif
  vObj = p; vMat = color.r * 255.; vAo = color.g; vEye = transpose(mat3(m)) * (cameraPosition - m[3].xyz) - p;
}`,
  surface: SHAPES + CABIN + MATERIALS,
};

/** The library's small numbers -> metres in the car's own space, which the shader draws its details in. */
function metres(T, part) {
  const g = part.geometry, a = g.getAttribute('position'), out = new Float32Array(a.count * 3), v = new T.Vector3();
  for (let i = 0; i < a.count; i++) { v.fromBufferAttribute(a, i).applyMatrix4(part.matrix); out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z; }
  const r = new T.BufferGeometry();
  r.setAttribute('position', new T.BufferAttribute(out, 3)); r.setAttribute('normal', g.getAttribute('normal')); r.setAttribute('color', g.getAttribute('color')); r.setIndex(g.index);
  return r;
}

const WHEELS = [[.780, -1.31], [-.780, -1.31], [.796, 1.31], [-.796, 1.31]], HIGH = .328, RAD = Math.PI / 180;

export async function createCoupe(stage) {
  const { T, frame } = stage, object = new T.Group(), body = new T.Group(), lights = { value: new T.Vector3() }, blinks = { value: new T.Vector2() };
  const load = async (path) => Object.fromEntries((await stage.model(path)).map((p) => [p.name, metres(T, p)]));
  const simple = await load('model/coupe_low.glb'), parts = stage.quality === 'low' ? simple : await load('model/coupe.glb');
  object.rotation.order = body.rotation.order = 'YXZ';
  body.add(new T.Mesh(parts.body, stage.material({ name: 'coupe', ...CAR }, { uLights: lights, uBlink: blinks })));
  const wheels = new T.InstancedMesh(parts.wheel, stage.material({ name: 'coupe wheels', instanced: true, ...CAR }, { uLights: lights, uBlink: blinks }), 4);

  // the sun sees the simple one: the same outline to 6 mm for a sixth of the triangles
  const caster = new T.Mesh(simple.body, body.children[0].material), casterWheels = new T.InstancedMesh(simple.wheel, wheels.material, 4);
  casterWheels.instanceMatrix = wheels.instanceMatrix; body.add(caster);

  // spokes at speed are a grey disc to the eye; without it they seem to turn backwards
  const spin = { value: 0 }, blur = new T.InstancedMesh(new T.RingGeometry(.03, .232, 40, 1).rotateY(Math.PI / 2).translate(.066, 0, 0), stage.material({
    name: 'spinning rims', instanced: true, blend: true, varyings: ['vec3 vObj'], uniforms: 'uniform float uSpin;', shape: 'void shape(inout vec3 p, inout vec3 n) { vObj = p; }',
    surface: 'void surface(inout Surface s) { float r = length(vObj.yz); s.color = vec3(mix(.20, .07, smoothstep(.05, .20, r)) + .10 * smoothstep(.212, .224, r)); s.metal = .8; s.rough = .35; s.alpha = uSpin * .88; }',
  }, { uSpin: spin }), 4);
  blur.visible = false;

  // the dark under the car, where little of the sky can reach
  const under = new T.Mesh(new T.PlaneGeometry(4.2, 6.6).rotateX(-Math.PI / 2), stage.material({
    name: 'dark under the car', blend: true, lift: 3, varyings: ['vec2 vAt'], shape: 'void shape(inout vec3 p, inout vec3 n) { vAt = p.xz; }',
    surface: `void surface(inout Surface s) {
      vec2 q = abs(vAt) - vec2(.50, 1.75); float d = length(max(q, 0.)) - .42 + min(max(q.x, q.y), 0.) * .5;
      vec2 w = abs(vec2(abs(vAt.x) - .775, abs(vAt.y) - 1.31)) - vec2(.09, .06); float tyre = length(max(w, 0.));
      s.color = vec3(0.); s.metal = 1.; s.ao = 0.; s.rough = 1.; s.alpha = clamp(.84 * smoothstep(.38, -.30, d) * smoothstep(.38, -.05, d) + .55 * exp(-tyre * tyre * 90.), 0., .94);
    }`,
  }));
  under.position.y = .012;

  // light that spills: a glow round the lamps, red on the road behind, amber where it blinks. The last number says which: 0 tail, 1 head, 2 road, 3 to 5 the same for the blinkers
  const glow = new T.BufferGeometry(), at = [], corner = [], index = [];
  const card = (x, y, z, size, kind) => { const b = at.length / 3; for (const [i, j] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { at.push(x, y, z); corner.push(i, j, size, kind); } index.push(b, b + 1, b + 2, b, b + 2, b + 3); };
  for (const side of [-1, 1]) { card(side * .70, .825, 2.12, .46, 0); card(side * .73, .615, -2.02, .60, 1); card(side * .86, .82, 2.08, .62, 3); card(side * .80, .63, -2.0, .60, 4); card(side * 1.0, .013, 2.55, 1.25, 5); }
  card(0, .012, 2.75, 1.7, 2);
  glow.setAttribute('position', new T.Float32BufferAttribute(at, 3)); glow.setAttribute('normal', new T.Float32BufferAttribute(at.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  glow.setAttribute('aCorner', new T.Float32BufferAttribute(corner, 4)); glow.setIndex(index);
  const spill = new T.Mesh(glow, stage.material({
    name: 'spilled light', blend: true, add: true, haze: false, side: T.DoubleSide, attributes: ['vec4 aCorner'], varyings: ['vec3 vC', 'float vPower'], uniforms: 'uniform vec3 uLights; uniform vec2 uBlink;',
    shape: `void shape(inout vec3 p, inout vec3 n) {
      int kind = int(aCorner.w + .5); vC = vec3(aCorner.xy, aCorner.w); vPower = kind > 2 ? (p.x > 0. ? uBlink.y : uBlink.x) : 1.;
      if (kind == 2 || kind == 5) { p += vec3(aCorner.x * aCorner.z, 0., aCorner.y * aCorner.z * .75); return; }
      vec3 eye = transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz) - p, w = normalize(eye), r = normalize(cross(vec3(0, 1, 0), w)), u = cross(w, r);
      vPower *= smoothstep(.05, .7, kind == 0 || kind == 3 ? w.z : -w.z); p += w * .22 + (r * aCorner.x + u * aCorner.y) * aCorner.z;
    }`,
    surface: `void surface(inout Surface s) {
      float r = length(vC.xy), k = max(1. - r, 0.); s.color = vec3(0.); s.metal = 1.; s.ao = 0.; s.rough = 1.; s.alpha = smoothstep(0., .4, k);
      int kind = int(vC.z + .5); vec3 amber = vec3(1., .27, .010);
      if (kind == 5) s.glow = amber * vPower * (.004 + .13 * smoothstep(.25, 1., uNight)) * k * k * (.75 + .5 * noise(vWorld.xz * 60.));
      else if (kind > 2) s.glow = amber * vPower / uExposure * mix(.2, .5, smoothstep(.25, 1., uNight)) * (.75 * k * k * k * k + .10 * k * k);
      else if (vC.z > 1.5) s.glow = vec3(.10, .0025, .0015) * (uLights.x * .16 + uLights.z * .42) * smoothstep(.25, 1., uNight) * k * k * (.75 + .5 * noise(vWorld.xz * 60.));
      else if (vC.z > .5) s.glow = vec3(1., .93, .8) * uLights.y * vPower * smoothstep(.1, .9, uNight) * (.30 * k * k * k * k + .03 * k * k);
      else s.glow = vec3(1., .03, .015) * vPower * ((uLights.x * smoothstep(.25, 1., uNight) + uLights.z * (.15 + .55 * uNight)) * (.055 * k * k * k * k + .006 * k * k));
    }`,
  }, { uLights: lights, uBlink: blinks }));
  spill.frustumCulled = false; spill.renderOrder = 5;

  object.add(body, wheels, casterWheels, blur, under, spill);
  for (const m of [body.children[0], caster, wheels, casterWheels, blur, under]) m.frustumCulled = false;
  stage.add(object, 'near');
  caster.layers.disable(0); casterWheels.layers.disable(0);
  for (const m of [body.children[0], wheels, blur, under, spill]) { m.layers.disable(1); stage.casters.splice(stage.casters.indexOf(m), 1); }

  const now = { x: 0, z: 0, y: 0, heading: 0, speed: 0, steer: 0, brake: 0, blink: 0, roll: 0, pitch: 0, head: null };
  let side = 0, since = 0, turned = 0, was = 0, lean = 0, dive = 0, rise = 0;
  const m4 = new T.Matrix4(), q1 = new T.Quaternion(), q2 = new T.Quaternion(), Y = new T.Vector3(0, 1, 0), X = new T.Vector3(1, 0, 0), one = new T.Vector3(1, 1, 1), place = new T.Vector3();
  function pose(dt) {
    turned = (turned + now.speed * dt / HIGH) % (Math.PI * 2);
    // springs: the body leans out of a bend, dips when braking, sits back when pulling away
    if (dt > 0) {
      const pull = Math.max(-9, Math.min(5, (now.speed - was) / dt)), out = Math.max(-7, Math.min(7, now.speed ** 2 * Math.tan(now.steer * RAD) / 2.62)), k = 1 - Math.exp(-dt * 5);
      was = now.speed; dive += (pull * .22 * RAD - dive) * k; lean += (out * .42 * RAD - lean) * k;
      rise = Math.sin(frame.uTime.value * 7.3) * Math.min(1, now.speed / 20) * .0025;
    }
    body.rotation.set(dive, 0, lean); body.position.y = rise;
    WHEELS.forEach(([x, z], i) => {
      const left = x < 0; q1.setFromAxisAngle(Y, (z < 0 ? -now.steer * RAD : 0) + (left ? Math.PI : 0)); q2.setFromAxisAngle(X, left ? turned : -turned);
      m4.compose(place.set(x, HIGH, z), q1.multiply(q2), one); wheels.setMatrixAt(i, m4); blur.setMatrixAt(i, m4);
    });
    wheels.instanceMatrix.needsUpdate = blur.instanceMatrix.needsUpdate = true;
    spin.value = Math.max(0, Math.min(1, (Math.abs(now.speed) - 4) / 9)); blur.visible = spin.value > 0;
    // lights follow the dark, unless `head` says otherwise
    const dark = frame.uNight.value, on = now.head ?? Math.max(0, Math.min(1, (dark - .1) / .25));
    lights.value.set(on, on, now.brake > 0 ? Math.min(1, .5 + now.brake * .5) : 0);
    // on for a little longer than off, one and a half times a second, and the lamps glow up and out
    if (now.blink !== side) { side = now.blink; since = 0; } since += dt;
    const lit = side && since % .68 < .37 ? side : 0, soft = dt > 0 ? 1 - Math.exp(-dt / .035) : 1, b = blinks.value;
    b.x += ((lit < 0 ? 1 : 0) - b.x) * soft; b.y += ((lit > 0 ? 1 : 0) - b.y) * soft; if (!side && b.x + b.y < .01) b.set(0, 0);
    spill.visible = on > 0 || now.brake > 0 || b.x + b.y > 0;
    beams();
  }
  /** At once, not with the next frame, or the car would tremble before a camera that follows it. */
  function beams() {
    object.position.set(now.x, now.y, now.z);
    object.rotation.set(now.pitch * RAD, -now.heading * RAD, -now.roll * RAD);
    const h = now.heading * RAD, dx = Math.sin(h), dz = -Math.cos(h);
    frame.uHead.value.set(now.x + dx * 2.3, now.y + .64, now.z + dz * 2.3, lights.value.y); 
    const p = now.pitch * RAD, up = Math.sin(p), on = Math.cos(p); frame.uHead.value.y += up * 2.3; frame.uHeadDir.value.set(dx * on, up, dz * on); frame.uHeadUp.value.set(-dx * up, on, -dz * up);
  }
  /**
   * Where the car is and what it does: metres, degrees, metres a second. steer: the front wheels, right is positive.
   * brake 0..1. pitch (nose up) and roll (right side down) are the ROAD's slope; the body leans on its springs by itself.
   * blink: -1 left, 1 right, 0 none.
   * head: null follows the time of day, 0..1 sets the lights.
   */
  const set = (v) => { for (const k in now) if (v[k] !== undefined) now[k] = v[k]; beams(); };
  set({ x: stage.focus.x, z: stage.focus.z, y: stage.focus.y, heading: Math.atan2(stage.look.x, -stage.look.z) / RAD });
  pose(0); stage.onFrame(pose);
  return { object, body, wheels, set, state: now, lights: lights.value, blinks: blinks.value };
}


// --- parked cars --------------------------------------------------------------------------------------------------

/** What Riyadh drives: colour (linear) and how often. */
const COLOURS = [[[.70, .70, .69], 46], [[.34, .35, .36], 15], [[.075, .078, .082], 12], [[.010, .010, .011], 10], [[.36, .29, .20], 8], [[.055, .003, .005], 5], [[.014, .024, .058], 4]];
const SHAPE = [['saloon', 45], ['suv', 32], ['pickup', 13], ['van', 10]], FAR = { saloon: [1, 1, 1], suv: [1.06, 1.25, 1.04], pickup: [1.03, 1.2, 1.12], van: [1, 1.32, 1.01] };
const LENGTH = { saloon: [.90, 2.30], suv: [.95, 2.38], pickup: [.94, 2.60], van: [.90, 2.32] };
const pick = (list, r) => { let s = r * list.reduce((a, e) => a + e[1], 0); for (const [v, n] of list) if ((s -= n) < 0) return v; return list[0][0]; };
const hash = (x, z, k) => { const s = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453; return s - Math.floor(s); };

const PARKED = {
  attributes: ['vec4 color', 'vec4 aTint'], varyings: ['vec3 vObj', 'vec4 vPart', 'flat vec4 vTint', 'flat vec3 vUp'], instanced: true, comes: true,
  shape: 'void shape(inout vec3 p, inout vec3 n) { vObj = p; vPart = vec4(color.r * 255., color.gba); vTint = aTint; vUp = vec3(0.); }',
  surface: /* glsl */`
void surface(inout Surface s) {
  int m = int(vPart.x + .5); vec3 p = vObj, v = normalize(vWorld - cameraPosition), back = vWorld - uHead.xyz; float seed = vTint.a; s.ao = vPart.y;
  // reflectors send the headlights back to where they come from, and the driver sits right there
  float shine = uHead.w * smoothstep(.80, .96, dot(normalize(vec3(back.x, 0., back.z)), uHeadDir)) * smoothstep(.0, .35, dot(s.normal, -v)) * 60. / (30. + dot(back, back));
  if (m == 0) {
    float dust = (.22 + .55 * seed * seed) * (.35 + .65 * max(s.normal.y, smoothstep(.9, .25, p.y))) * (.55 + .9 * noise(p.xz * 3. + p.y * 5. + seed * 90.));
    s.color = mix(vTint.rgb, vec3(.40, .33, .24), clamp(dust * .17, 0., .3)); s.rough = .35 + dust * .4; s.clear = clamp(1. - dust * 1.3, 0., 1.);
  } else if (m == 1) { float dust = .10 + .25 * seed * noise(p.xz * 4. + seed * 31.) * max(s.normal.y, .3); s.color = mix(vec3(.006, .008, .009), vec3(.36, .30, .22), dust * .22); s.rough = .05 + dust * .3; }
  else if (m == 2) { s.color = vec3(.010); s.rough = .2; }
  else if (m == 3) { s.color = vec3(.026, .025, .024); s.rough = .6; }
  else if (m == 4) { float line_ = .6 + .4 * sin(p.y * 260.); s.color = mix(vec3(.16, .003, .005), vec3(.24, .10, .07), smoothstep(.02, .0, abs(fract(p.y * 5.) - .5) - .07) * .4) * line_; s.rough = .2; s.clear = 1.; s.glow = vec3(1., .03, .02) * shine * .9 * line_; }
  else if (m == 5) { vec2 q = vec2(fract(abs(p.x) * 8.) - .5, 0.); s.color = mix(vec3(.05), vec3(.30), smoothstep(.42, .30, abs(q.x)) * (.6 + .4 * s.normal.y)); s.rough = .15; s.clear = 1.; s.glow = vec3(.9, .95, 1.) * shine * .12; }
  else if (m == 7) { s.color = vec3(.030, .029, .027); s.rough = .85; }
  else if (m == 8) {                                                                             // five spokes, painted between dark holes
    float a = vPart.z * 5., r = vPart.w, f = abs(fract(a) - .5), fw = fwidth(p.y) + fwidth(p.z), hole = smoothstep(-.03, .03, f - .22 + r * .06) * smoothstep(.16, .22, r) * smoothstep(.62, .56, r);
    s.color = mix(vec3(.34), vec3(.012), hole); s.metal = .8 * (1. - hole); s.rough = .32; s.ao *= 1. - .6 * hole;
  }
  else if (m == 10) { s.color = vec3(.010); s.rough = .9; s.ao *= .4; }
  else if (m == 11) { s.color = vec3(.55); s.rough = .5; s.glow = vec3(.8) * shine * .25; }
  else { s.color = vec3(.012); s.rough = .9; }
}`,
};

export async function createParked(stage) {
  const { T } = stage, parts = Object.fromEntries((await stage.model('model/parked.glb')).map((p) => [p.name, metres(T, p)]));
  const NEAR = { low: 4, mid: 7, high: 10 }[stage.quality], WITHIN = 48, MOST = { low: 24, mid: 36, high: 50 }[stage.quality], mat = stage.material({ name: 'parked cars', ...PARKED }), sets = {}, group = new T.Group();
  const batch = (name, n) => {
    const m = new T.InstancedMesh(parts[name], mat, n), tint = new T.InstancedBufferAttribute(new Float32Array(n * 4), 4);
    parts[name].setAttribute('aTint', tint); m.frustumCulled = false; m.count = 0; m.visible = false; sets[name] = { m, tint, n: 0 }; group.add(m); return m;
  };
  for (const [name] of SHAPE) batch(name, NEAR);
  batch('far', MOST);
  // one soft dark patch under each
  const under = new T.InstancedMesh(new T.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), stage.material({
    name: 'dark under parked cars', instanced: true, comes: true, blend: true, lift: 3, varyings: ['vec2 vAt', 'flat vec2 vHalf'],
    shape: 'void shape(inout vec3 p, inout vec3 n) { vHalf = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[2].xyz)); vAt = p.xz * vHalf; }',
    surface: 'void surface(inout Surface s) { vec2 q = abs(vAt) - vHalf + .95; float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.); s.color = vec3(0.); s.metal = 1.; s.ao = 0.; s.rough = 1.; s.alpha = .88 * smoothstep(.88, .10, d) * smoothstep(.95, .3, d); }',
  }), MOST + NEAR * 4);
  under.frustumCulled = false; under.count = 0;
  stage.add(group, 'both'); stage.add(under, false); sets.far.m.layers.disable(1);
  let cars = [], at = null;
  const m4 = new T.Matrix4(), q = new T.Quaternion(), lean = new T.Quaternion(), up = new T.Vector3(), Y = new T.Vector3(0, 1, 0), pos = new T.Vector3(), size = new T.Vector3();
  /** places: [{k: 'car', x, z, h, y?, seed}], anything else in the list is passed over. born: place -> when it began to come in (stage.comes), 0 for what is there already */
  function setPlaces(places, born = () => 0) {
    cars = places.filter((p) => p.k === 'car').map((p) => ({ ...p, y: p.y || 0, born: born(p), shape: p.shape || pick(SHAPE, hash(p.x, p.z, 1)), colour: p.colour || pick(COLOURS, hash(p.x, p.z, 2)), dirt: hash(p.x, p.z, 3) }));
    at = null;
  }
  function sort() {
    const f = stage.focus, reach = Math.min(stage.q.props, 260);
    if (at && at.distanceTo(f) < 4) return;
    at = f.clone();
    for (const s of Object.values(sets)) s.n = 0;
    const near = cars.map((c) => ({ c, d: Math.hypot(c.x - f.x, c.z - f.z) })).filter((e) => e.d < reach).sort((a, b) => a.d - b.d).slice(0, MOST);
    let full = 0;
    near.forEach(({ c, d }, i) => {
      const close = full < NEAR && d < WITHIN, s = sets[close ? c.shape : 'far'], n = s.n++, [w, l] = LENGTH[c.shape]; if (close) full++;
      q.setFromAxisAngle(Y, -c.h * RAD); if (c.tilt) q.premultiply(lean.setFromUnitVectors(Y, up.set(-c.tilt[0], 1, -c.tilt[1]).normalize())); pos.set(c.x, c.y, c.z);
      m4.compose(pos, q, close ? size.set(1, 1, 1) : size.set(...FAR[c.shape])).elements[3] = c.born; s.m.setMatrixAt(n, m4); s.tint.setXYZW(n, ...c.colour, c.dirt);
      pos.y += .013; m4.compose(pos, q, size.set(w + .42, 1, l + .42)).elements[3] = c.born; under.setMatrixAt(i, m4);
    });
    for (const s of Object.values(sets)) { s.m.count = s.n; s.m.visible = s.n > 0; s.m.instanceMatrix.needsUpdate = s.tint.needsUpdate = true; }
    under.count = near.length; under.visible = near.length > 0; under.instanceMatrix.needsUpdate = true;
    stage.still();
  }
  stage.onFrame(sort);
  return { object: group, setPlaces };
}

/**
 * -> { object, body, wheels, set(state), state, lights, parked: { object, setPlaces(places) } }
 */
export async function create(stage) {
  const own = await createCoupe(stage); own.parked = await createParked(stage);
  return own;
}
