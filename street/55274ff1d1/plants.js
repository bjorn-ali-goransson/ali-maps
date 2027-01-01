/**
 * The plants: date palms, street trees, bushes, hedges, dry tufts.
 *
 * One mesh for each kind and level, drawn once for all plants of that kind.
 * The mesh holds only numbers ("frond 12, half way along, right edge"); the
 * shader bends it into shape from a small table (uShape) with one row for each
 * variant. So four different palms cost one draw, and wind and shadows follow.
 *
 * Levels fade into each other by dithering over a few metres (uBand). The far
 * level is a picture of the near one from four sides, taken by
 * services/maps/make/far.py. leaves.py beside it draws all leaf pictures.
 */
import { high } from './land.js';

// ---- cells of the pictures ----------------------------------------------------
const LEAF = [[0, 0, 1024, 320], [0, 330, 1024, 320], [0, 660, 1024, 320], [1024, 0, 512, 512], [1536, 0, 512, 512], [1024, 512, 512, 512], [1536, 512, 200, 512], [1744, 512, 304, 304], [1744, 824, 304, 200]];
const FAR = Array.from({ length: 32 }, (_, i) => [(i % 8) * 256, (i >> 3) * 256, 256, 256]);
const PALMS = 4, TREES = 4, BUSHES = 4, TUFTS = 2;      // variants; rows of uShape in this order
const FRONDS = 56, CARDS = 320, TUBES = 12, WIDE = 1024;
/** Metres that one far picture covers, for palms, trees, bushes. The ground is 1/32 above its lower edge. */
const COVER = [9.6, 7.6, 2.6];

/** How far each level goes, in metres. */
const LEVELS = {
  high: { palm: [40, 110], tree: [36, 100], bush: [24, 70], tuft: 58, far: 2 },
  mid: { palm: [28, 80], tree: [24, 75], bush: [16, 55], tuft: 40, far: 1.8 },
  low: { palm: [0, 42], tree: [0, 40], bush: [0, 34], tuft: 24, far: 1.6 },
};

const dice = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
/** The same place always gets the same number. */
const at = (x, z, k = 0) => { let h = Math.imul(Math.round(x * 10), 374761393) ^ Math.imul(Math.round(z * 10), 668265263) ^ Math.imul(k + 1, 1274126177); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const mix = (a, b, t) => a + (b - a) * t;
const step = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---- the shaders ----------------------------------------------------------------
/** Shared by all levels: fading between them, wind, and holes that keep their share of the picture. */
const COMMON = /* glsl */`
uniform highp sampler2D uShape;
uniform sampler2D uLeaf, uLeafN;
uniform vec3 uEye;              // the real camera, also while the sun's maps are drawn
uniform vec4 uBand;             // metres: comes in from x to y, goes out from z to w
`;
const WIND = /* glsl */`
vec3 origin() { return (modelMatrix * instanceMatrix[3]).xyz; }
vec2 breeze(float high, float seed) {   // how far the wind pushes something so high above the ground
  float a = uTime * .75 + seed * 40., b = uTime * 1.9 + seed * 70.;
  return vec2(.8, .6) * high * high * .0011 * (.45 + .55 * sin(a) + .22 * sin(b)) + vec2(-.6, .8) * high * high * .0004 * sin(a * 1.3 + 1.);
}
vec3 greens(float seed) {               // no two plants have quite the same green
  float a = fract(seed * 17.3), b = fract(seed * 41.7);
  return mix(vec3(.90, .98, .90), vec3(1.14, 1.03, .88), a) * mix(.84, 1.14, b);
}
`;
const HOLES = /* glsl */`
float gA;                       // alpha with an edge one pixel wide
bool away() { float d = ign(gl_FragCoord.xy); return d <= smoothstep(uBand.z, uBand.w, vFade) || d > smoothstep(uBand.x, uBand.y, vFade); }
float there() { return smoothstep(uBand.x, mix(uBand.x, uBand.y, .5), vFade) * (1. - smoothstep(mix(uBand.z, uBand.w, .5), uBand.w, vFade)); }
bool hole(sampler2D map, vec2 uv, float solid) {
  float a = texture(map, uv).a;
  gA = max(clamp((a - .5) / max(fwidth(a), .02) + .5, 0., 1.), solid);
  if (projectionMatrix[3][3] > .5) return away() || gA < .15;                    // the sun's maps have no samples to share out
  gA = clamp(gA * there() + (ign(gl_FragCoord.xy) - .5) * .22 * step(there(), .999), 0., 1.);
  return gA < .12;
}
`;

const cells = (list, w, h) => `vec4[](${list.map((c) => `vec4(${[c[0] / w, c[1] / h, c[2] / w, c[3] / h].map((x) => x.toFixed(6)).join(',')})`).join(',')})`;

/** Date palm. aPart: x 0 frond, 1 trunk, 2 fruit; y spare. */
const palm = (T) => ({
  name: 'palm', instanced: true, comes: true, side: T.DoubleSide,
  attributes: ['float aPart', 'vec4 aTree'],
  varyings: ['vec2 vUv', 'vec3 vOut', 'vec2 vLight', 'flat vec4 vTone', 'flat float vPart', 'flat float vFade'],
  uniforms: `${COMMON}uniform sampler2D uBark, uBarkN; uniform vec2 uGrow;`,
  shape: `${WIND}
const vec4 CELL[9] = ${cells(LEAF, 2048, 1024)};
vec4 table(int i) { return texelFetch(uShape, ivec2(i, int(aTree.x)), 0); }
vec3 gLeaf;                             // how the wind moves this bit of leaf
/** Middle of the trunk h metres up. */
vec2 bent(vec4 b, float h) { float k = clamp(h / b.x, 0., 1.05); return b.yz * k * k; }
void shape(inout vec3 p, inout vec3 n) {
  vec4 body = table(0);                 // height of the trunk, how far the top is off (x, z), radius
  float seed = aTree.y;
  vec3 heart = vec3(bent(body, body.x), body.x).xzy, c = vec3(.0);
  vPart = aPart; gLeaf = vec3(0.); vTone = vec4(greens(seed), 0.); vLight = vec2(1.);
  if (aPart < .5) {                     // a frond: x across -1..1, y along 0..1, z which one
    int i = int(p.z + .5); float s = p.x, t = p.y;
    vec4 a = table(8 + 2 * i), b = table(9 + 2 * i);      // a: way, rise, droop, length; b: sideways bend, cell, twist, dryness
    float way = a.x + aTree.z, up = a.y;
    vec3 u = vec3(0., 1., 0.);
    vec3 d0 = vec3(cos(way), 0., sin(way)), d1 = vec3(cos(way + b.x * .5), 0., sin(way + b.x * .5)), d2 = vec3(cos(way + b.x), 0., sin(way + b.x));
    vec3 e0 = d0 * cos(up) + u * sin(up), e1 = d1 * cos(up - a.z * .42) + u * sin(up - a.z * .42), e2 = d2 * cos(up - a.z) + u * sin(up - a.z);
    vec3 q0 = heart + d0 * .13 * cos(up) - u * mix(.42, -.02, clamp(up * .7 + .3, 0., 1.)), q1 = q0 + e0 * a.w * .34, q2 = q1 + e1 * a.w * .34, q3 = q2 + e2 * a.w * .34;
    float r = 1. - t;
    vec3 mid = r * r * r * q0 + 3. * r * r * t * q1 + 3. * r * t * t * q2 + t * t * t * q3;
    vec3 along = normalize(r * r * (q1 - q0) + 2. * r * t * (q2 - q1) + t * t * (q3 - q2));
    vec3 side = normalize(cross(along, u) + d0.zyx * vec3(-1., 0., 1.) * .15), top = cross(side, along);
    float roll = b.z * (.3 + t); vec3 sd = side * cos(roll) + top * sin(roll); top = top * cos(roll) - side * sin(roll); side = sd;
    float open = mix(.62, .30, smoothstep(.1, .9, t)) - .25 * b.w, wide = .50 * uGrow.x * (a.w / 3.3);      // the leaflets stand up in a V
    p = mid + (side * s * cos(open) + top * abs(s) * sin(open)) * wide;
    n = normalize(top * cos(open) - side * sign(s) * sin(open) * abs(s));
    vec4 cell = CELL[int(b.y)];
    vUv = cell.xy + vec2(t * .998 + .001, .5 + s * .5 * (fract(a.x * 7.) > .5 ? 1. : -1.)) * cell.zw;
    vOut = normalize(mid - heart + vec3(0., .5, 0.));
    float low = smoothstep(.9, -.5, up);
    vLight = vec2(mix(.30, 1., smoothstep(.02, .55, t)) * mix(1., .74, low), smoothstep(.10, .3, t));
    float h = fract(a.x * 13.7 + seed * 3.);
    vTone.rgb *= mix(vec3(.88, .97, .88), vec3(1.16, 1.05, .9), h) * mix(1.06, .92, low); vTone.a = b.w;
    gLeaf = u * t * t * .055 * sin(uTime * 1.7 + a.x * 5. + seed * 30.) + side * t * t * .035 * sin(uTime * 1.2 + a.x * 3.)
      + top * abs(s) * .012 * sin(uTime * 8. + t * 25. + a.x * 9. + s);
  } else if (aPart < 1.5) {             // the trunk: x angle, y metres below the heart, z out from the bark
    float h = body.x - p.y, k = clamp(h / body.x, 0., 1.), far = body.w * (1. + .42 * exp(-max(h, 0.) / .30) + .10 * k) * (1. - .55 * smoothstep(.25, -.25, p.y));
    float boots = smoothstep(1.0, .05, p.y);                      // near the crown the cut stems are longer and fresher
    vec3 d = vec3(cos(p.x), 0., sin(p.x)), e = vec3(-d.z, 0., d.x);
    vec2 m = bent(body, h);
    vUv = vec2(-p.x / 6.2831853, p.y / 1.38);
    p = vec3(m.x, h, m.y) + d * (far + p.z * (1. + 2.2 * boots) + .02 * boots);
    n = normalize(e * n.x + vec3(0., 1., 0.) * n.y + d * n.z);
    vOut = d; vTone = vec4(mix(vec3(1.), vec3(1.30, 1.16, .92), boots * .8) * mix(.9, 1.1, fract(seed * 9.)), boots);
    vLight = vec2(0.); vLight.x = mix(1., .42, smoothstep(1.1, .0, body.x - h)) * mix(.65, 1., smoothstep(-.1, .5, h));
  } else {                              // fruit: x, y corner of the card, z which bunch, 0.5 for the crossed one
    int i = int(p.z); vec4 a = table(8 + 2 * ${FRONDS} + i);       // way, out, length, is it there
    float way = a.x + aTree.z + (fract(p.z) > .2 ? 1.5708 : 0.), on = a.w * step(aTree.w, .35);
    vec3 d = vec3(cos(a.x + aTree.z), 0., sin(a.x + aTree.z)), e = vec3(-sin(way), 0., cos(way));
    vec4 cell = CELL[6];
    vUv = cell.xy + vec2(p.x * .5 + .5, p.y) * cell.zw;
    vec3 c = heart + d * (.16 + (a.y - .16) * smoothstep(0., .35, p.y)) + vec3(0., .05 - p.y * a.z, 0.);
    p = (c + e * p.x * a.z * .17) * on + heart * (1. - on); n = d;
    vOut = d; vLight = vec2(.55, 0.); vTone.rgb = vec3(1.);
  }
  vFade = distance(origin().xz, uEye.xz);
}`,
  place: `void place(inout vec3 p, inout vec3 n) { p += gLeaf; p.xz += breeze(max(p.y - origin().y, 0.), aTree.y); }`,
  cut: `${HOLES}bool cut() { return hole(uLeaf, vUv, vPart > .5 && vPart < 1.5 ? 1. : 0.); }`,
  surface: `
void surface(inout Surface s) {
  bool trunk = vPart > .5 && vPart < 1.5;
  vec3 leaf = texture(uLeaf, vUv).rgb, bark = texture(uBark, vUv).rgb, ln = texture(uLeafN, vUv).xyz * 2. - 1., bn = texture(uBarkN, vUv).xyz;
  if (trunk) {
    s.color = bark * vTone.rgb * (.82 + .36 * noise(vWorld.xz * 3. + vWorld.y * 1.7));
    s.normal = bumped(s.normal, vWorld, vUv, vec3(bn.xy * 2. - 1., .75));
    s.rough = .9; s.ao = vLight.x;
  } else {
    float dry = vPart > 1.5 ? 0. : vTone.a, g = dot(leaf, vec3(.3, .6, .1));
    s.color = mix(leaf * vTone.rgb, g * vec3(2.05, 1.42, .74), dry);
    s.normal = normalize(bumped(s.normal, vWorld, vUv, vec3(ln.xy, max(ln.z, .35))) + vOut * .35);
    s.rough = vPart > 1.5 ? .55 : .62; s.ao = vLight.x; s.thin = vPart > 1.5 ? .15 : .6 * vLight.y;
  }
  s.alpha = gA;
}`,
});

/** Trees, bushes, hedges, tufts: cards with leaves round a dark core. aPart: 0 card, 1 branch, 2 core. */
const leafy = (T) => ({
  name: 'leafy', instanced: true, comes: true, side: T.DoubleSide,
  attributes: ['float aPart', 'vec4 aTree'],
  varyings: ['vec2 vUv', 'vec3 vOut', 'vec2 vLight', 'flat vec4 vTone', 'flat vec4 vCell', 'flat float vPart', 'flat float vFade'],
  uniforms: `${COMMON}uniform vec2 uGrow;`,
  shape: `${WIND}
const vec4 CELL[9] = ${cells(LEAF, 2048, 1024)};
vec4 table(int i) { return texelFetch(uShape, ivec2(i, int(aTree.x)), 0); }
float gLoose;
void shape(inout vec3 p, inout vec3 n) {
  vec4 kind = table(0), size = table(1), at0 = table(2);      // kind: cell, dryness, looseness, bark; size: half axes of the core, how much of a box it is; at0: its middle
  float seed = aTree.y;
  vPart = aPart; vTone = vec4(greens(seed) * (kind.x > 6.5 ? .78 : 1.), kind.y); gLoose = 0.;
  vec4 cell = CELL[int(kind.x)]; vCell = cell;
  if (aPart < .5) {                     // a card with a cluster of leaves: x, y corner, z which one
    int i = 32 + 3 * int(p.z + .5); vec4 a = table(i), b = table(i + 1), c = table(i + 2);   // middle, half size; its normal, turn; which way it is lit, openness
    vec3 e = normalize(abs(b.y) > .95 ? cross(b.xyz, vec3(1., 0., 0.)) : cross(vec3(0., 1., 0.), b.xyz)), f = cross(b.xyz, e);
    vec2 q = mat2(cos(b.w), sin(b.w), -sin(b.w), cos(b.w)) * p.xy * a.w * uGrow.x * vec2(cell.z / cell.w * 2., 1.);
    if (kind.x > 6.5) q.y += a.w * uGrow.x;       // grass stands on its root
    vec3 o = e * q.x + f * q.y;
    vUv = cell.xy + vec2(p.x * .5 + .5, .5 - p.y * .5) * cell.zw;
    p = a.xyz + o - b.xyz * dot(p.xy, p.xy) * .12 * a.w;       // slightly hollow, so that it is never a flat card
    n = b.xyz; vOut = normalize(c.xyz + o / max(a.w, .01) * .30); vLight = vec2(c.w, 1.);
    vTone.rgb *= mix(vec3(.86, .95, .9), vec3(1.14, 1.05, .95), fract(p.z * 7.31 + b.w));
    gLoose = kind.z;
  } else if (aPart < 1.5) {             // a branch: x angle, y along, z which one
    int i = 8 + 2 * int(p.z + .5); vec4 a = table(i), b = table(i + 1);
    float t = p.y, ang = p.x; vec3 d = b.xyz - a.xyz, w = normalize(d + 1e-4), e = normalize(cross(w, vec3(.31, .1, .94))), f = cross(w, e), o = e * cos(ang) + f * sin(ang);
    p = a.xyz + d * t + e * sin(t * 3.14) * .06 * length(d) * sin(a.x * 9. + b.z * 7.) + o * mix(a.w, b.w, t);
    n = o; vOut = o; vUv = vec2(ang * .16, t * length(d)); vLight = vec2(kind.w, 0.);
  } else {                              // the core: what one sees between the leaves
    vec3 ball = normalize(p), q = mix(ball, p, size.w), side = abs(mix(ball, n, size.w));
    p = q * size.xyz; vUv = (side.y > .7 ? p.xz : side.x > side.z ? p.zy : p.xy) * 4.7;      // metres; surface() folds it into the cell
    p += at0.xyz; n = normalize(mix(ball / max(size.xyz, .01), n, size.w)); vOut = n;
    vLight = vec2(mix(.40, .62, size.w), 0.);
  }
  vFade = distance(origin().xz, uEye.xz);
}`,
  place: `void place(inout vec3 p, inout vec3 n) {
  float h = max(p.y - origin().y, 0.);
  p.xz += breeze(min(h, 6.), aTree.y) * (aPart < .5 ? 1.3 : 1.);
  p += gLoose * vec3(sin(uTime * 1.6 + p.x * 2. + p.y), .5 * sin(uTime * 2.1 + p.z * 3.), sin(uTime * 1.3 + p.z * 2.)) * .035;
}`,
  cut: `${HOLES}bool cut() { return hole(uLeaf, vUv, vPart > .5 ? 1. : 0.); }`,
  surface: `
void surface(inout Surface s) {
  vec2 uv = vPart > 1.5 ? vCell.xy + (.23 + .54 * abs(fract(vUv * .5) * 2. - 1.)) * vCell.zw : vUv;
  vec4 leaf = texture(uLeaf, uv); vec3 ln = texture(uLeafN, uv).xyz * 2. - 1.;
  if (vPart > .5 && vPart < 1.5) {
    float v = noise(vUv * vec2(40., 7.)) * .6 + noise(vUv * vec2(90., 30.)) * .4;
    s.color = vec3(.155, .118, .082) * (.55 + .8 * v) * mix(1., 1.5, vTone.a); s.rough = .92; s.ao = vLight.x;
  } else {
    float g = dot(leaf.rgb, vec3(.3, .6, .1));
    s.color = mix(leaf.rgb * vTone.rgb, g * vec3(1.95, 1.50, .92), vTone.a);
    // a crown is lit like a round thing with leaves on it, not like a pile of cards
    vec3 crown = normalize(vOut), bump = bumped(s.normal, vWorld, uv, vec3(ln.xy, max(ln.z, .3))) - s.normal;
    s.normal = normalize(crown + bump * .75 + s.normal * .25);
    s.rough = .7; s.ao = vLight.x; s.thin = .4 * vLight.y;
    if (vPart > 1.5) { s.color *= mix(.45, .9, vLight.x); s.rough = .9; }
  }
  s.alpha = gA;
}`,
});

/**
 * Far plants: a picture that turns to whoever looks, also to the sun. aTree: first cell, seed, metres, number of sides;
 * aIn: where it comes in, as uBand.xy, because palms, trees and bushes share this level and bushes get here first.
 */
const card = (T) => ({
  name: 'far plant', instanced: true, comes: true, side: T.DoubleSide,
  attributes: ['vec4 aTree', 'vec2 aIn'], varyings: ['vec2 vUv', 'flat vec2 vIn', 'flat vec4 vRight', 'flat vec4 vTone', 'flat float vFade'],
  uniforms: `${COMMON}`,
  shape: `${WIND}void shape(inout vec3 p, inout vec3 n) { vIn = aIn; }`,
  place: `void place(inout vec3 p, inout vec3 n) {
  vec3 o = origin(), to = cameraPosition - o; to.y = 0.; to = normalize(to + 1e-4);
  vec3 ax = normalize((modelMatrix * vec4(instanceMatrix[0].xyz, 0.)).xyz);
  float high = length(instanceMatrix[1].xyz), wide = length(instanceMatrix[0].xyz);
  // seen from which side, in the plant's own space
  float a = atan(to.x, to.z) - atan(-ax.z, ax.x), n1 = aTree.w, k = floor(mod(a / 3.14159265 * n1 + .5, 2. * n1)), back = step(n1 - .5, k), i = aTree.x + mod(k, n1);
  vec3 right = vec3(to.z, 0., -to.x);
  vec2 q = position.xy;                 // x -1..1, y 0..1
  p = o + right * q.x * .5 * aTree.z * wide + vec3(0., (q.y - 1. / 32.) * aTree.z * high, 0.);
  p.xz += breeze(max(p.y - o.y, 0.), aTree.y);
  vUv = (vec2(mod(i, 8.), floor(i / 8.)) + .5 + vec2(q.x * .5 * (1. - 2. * back), .5 - q.y) * .992) / vec2(8., 4.);
  n = to; vRight = vec4(right, 1. - 2. * back); vTone = vec4(greens(aTree.y), 0.);
  vFade = distance(o.xz, uEye.xz);
}`,
  cut: `${HOLES.replaceAll('uBand.x, uBand.y', 'vIn.x, vIn.y').replace('smoothstep(uBand.x, mix(vIn.x, vIn.y, .5), vFade)', 'smoothstep(vIn.x, mix(vIn.x, vIn.y, .5), vFade)')}bool cut() { return hole(uLeaf, vUv, 0.); }`,
  surface: `
void surface(inout Surface s) {
  vec3 t = texture(uLeafN, vUv).xyz * 2. - 1., to = cross(vRight.xyz, vec3(0., 1., 0.));
  s.color = texture(uLeaf, vUv).rgb * vTone.rgb;
  s.normal = normalize(vRight.xyz * t.x * vRight.w + vec3(0., t.y, 0.) + to * max(t.z, .15));
  s.color *= .88;                       // the shade that leaves throw on each other
  s.rough = .65; s.thin = .35; s.ao = .85; s.alpha = gA;
}`,
});

// ---- the shapes: rows of numbers ---------------------------------------------------
function shapes() {
  const rows = PALMS + TREES + BUSHES + TUFTS, d = new Float32Array(WIDE * rows * 4);
  const put = (row, i, ...v) => d.set(v, (row * WIDE + i) * 4);
  const GOLD = Math.PI * (3 - Math.sqrt(5));
  // [trunk, off x, off z, radius, length of fronds, lowest rise, dry ones, fruit bunches]
  [[4.7, 0.30, 0.10, 0.235, 3.25, -0.42, 3, 6], [3.8, -0.10, 0.22, 0.25, 3.35, -0.30, 2, 5], [5.6, -0.45, 0.25, 0.22, 3.05, -0.55, 5, 7], [4.9, 0.12, -0.42, 0.24, 3.30, -0.15, 2, 0]].forEach((v, row) => {
    const r = dice(11 + row), [high, ox, oz, rad, len, low, dry, fruit] = v;
    put(row, 0, high, ox, oz, rad);
    for (let i = 0; i < FRONDS; i++) {
      const k = i / (FRONDS - 1);                       // 0 the youngest, in the middle, 1 the oldest, at the bottom
      const rise = mix(1.50, low, k ** 0.92) + (r() - 0.5) * 0.16;
      const droop = mix(0.42, 0.98, step(0, 0.75, k)) * mix(0.8, 1.2, r()) * (k > 0.85 ? 0.85 : 1);
      const long = len * mix(0.74, 1, step(0, 0.35, k)) * mix(1, 0.92, step(0.75, 1, k)) * mix(0.92, 1.07, r());
      const old = i >= FRONDS - dry ? 0.75 + 0.25 * r() : k > 0.7 ? r() * 0.45 * (k - 0.5) * 2 : 0;
      put(row, 8 + 2 * i, (i * GOLD + (r() - 0.5) * 0.35) % (2 * Math.PI), rise - (old > 0.7 ? 0.35 : 0), droop, long);
      put(row, 9 + 2 * i, (r() - 0.5) * 0.5, old > 0.5 ? 2 : k > 0.55 ? 1 + (r() < 0.4 ? 1 : 0) : r() < 0.6 ? 0 : 1, (r() - 0.5) * 0.9, old);
    }
    for (let i = 0; i < 8; i++) put(row, 8 + 2 * FRONDS + i, i * 2.4 + r(), 0.42 + 0.22 * r(), 0.75 + 0.35 * r(), i < fruit ? 1 : 0);
  });

  /** A leafy thing from round blobs [x, y, z, rx, ry, rz]; cards sit on the outside of them all. */
  const leaves = (row, { cell, dry = 0, loose = 1, size, blobs, tubes = [], core, box = 0, lift = 0.35, seed, tilt = 0.55 }) => {
    const r = dice(seed), all = blobs.reduce((s, b) => s + (b[3] * b[4] + b[4] * b[5] + b[3] * b[5]), 0);
    const mid = [0, 1, 2].map((k) => blobs.reduce((s, b) => s + b[k], 0) / blobs.length);
    const top = Math.max(...blobs.map((b) => b[1] + b[4])), foot = Math.min(...blobs.map((b) => b[1] - b[4]));
    put(row, 0, cell, dry, loose, tubes.length ? 0.75 : 1);
    put(row, 1, core[3], core[4], core[5], box); put(row, 2, core[0], core[1], core[2], 0);
    for (let i = 0; i < TUBES; i++) { const t = tubes[i] || [0, -1, 0, 0, 0, -1, 0, 0]; put(row, 8 + 2 * i, ...t.slice(0, 4)); put(row, 9 + 2 * i, ...t.slice(4)); }
    const list = [];
    for (let tries = 0; list.length < CARDS && tries < 60000; tries++) {
      let pick = r() * all, b = blobs[0];
      for (const c of blobs) { b = c; pick -= c[3] * c[4] + c[4] * c[5] + c[3] * c[5]; if (pick <= 0) break; }
      let n, p;
      if (box) {
        const w = [b[4] * b[5], b[3] * b[5], b[3] * b[4]], s = w[0] + w[1] + w[2]; let f = r() * s, ax = 0;
        while (ax < 2 && f > w[ax]) f -= w[ax++];
        const q = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]; q[ax] = q[ax] < 0 ? -1 : 1; n = [0, 0, 0]; n[ax] = q[ax];
        if (ax === 1 && q[1] < 0) continue;
        p = [0, 1, 2].map((k) => b[k] + q[k] * b[3 + k]);
      } else {
        const y = r() * 2 - 1, a = r() * 2 * Math.PI, s = Math.sqrt(1 - y * y); n = [s * Math.cos(a), y, s * Math.sin(a)];
        if (n[1] < -0.55 && r() < 0.7) continue;
        const deep = 1 - 0.3 * r() ** 2.5; p = [0, 1, 2].map((k) => b[k] + n[k] * b[3 + k] * deep);
      }
      if (blobs.some((c) => c !== b && ((p[0] - c[0]) / c[3]) ** 2 + ((p[1] - c[1]) / c[4]) ** 2 + ((p[2] - c[2]) / c[5]) ** 2 < 0.62)) continue;
      const out = [0, 1, 2].map((k) => n[k] * 0.65 + (box ? 0 : (p[k] - mid[k]) / (top - foot) * 1.3)); out[1] += box ? 0.1 : 0.12;
      const l = Math.hypot(...out) || 1, face = n.map((c, k) => c + (r() - 0.5) * 2 * tilt), m = Math.hypot(...face) || 1;
      const s = size * mix(0.75, 1.2, r()), open = mix(0.42, 1, step(foot, mix(foot, top, 0.75), p[1])) * mix(0.8, 1, r());
      list.push([p[0], p[1], p[2], s, face[0] / m, face[1] / m, face[2] / m, r() * 6.283, out[0] / l, out[1] / l, out[2] / l, open]);
    }
    list.forEach((c, i) => { put(row, 32 + 3 * i, ...c.slice(0, 4)); put(row, 33 + 3 * i, ...c.slice(4, 8)); put(row, 34 + 3 * i, ...c.slice(8)); });
  };
  const heap = (seed, n, x, y, z, spread, size) => { const r = dice(seed), b = [[x, y, z, size * 1.25, size * 1.05, size * 1.25]]; for (let i = 0; i < n; i++) { const a = i * 2.4 + r(), q = 0.55 + 0.45 * r(); b.push([x + Math.cos(a) * spread[0] * q, y + (r() - 0.45) * 2 * spread[1], z + Math.sin(a) * spread[0] * q, size * mix(0.7, 1.05, r()), size * mix(0.6, 0.9, r()), size * mix(0.7, 1.05, r())]); } return b; };
  const boughs = (high, fork, blobs, thick) => [[0, -0.2, 0, thick, 0.05, fork, 0.04, thick * 0.72], ...blobs.slice(1, TUBES).map((b) => [0.05, fork - 0.08, 0.04, thick * 0.5, b[0] * 0.85, b[1], b[2] * 0.85, thick * 0.12])];
  let b = heap(3, 9, 0, 3.5, 0, [1.15, 0.75], 1.0);
  leaves(4, { cell: 3, size: 0.44, blobs: b, tubes: boughs(4, 1.9, b, 0.13), core: [0, 3.65, 0, 1.1, 0.8, 1.1], seed: 21 });
  b = heap(4, 7, 0, 3.0, 0, [0.72, 0.5], 0.85);
  leaves(5, { cell: 3, size: 0.38, blobs: b, tubes: boughs(4, 1.95, b, 0.09), core: [0, 3.1, 0, 0.8, 0.68, 0.8], seed: 22, tilt: 0.4 });
  b = heap(5, 10, 0, 4.0, 0, [1.75, 0.8], 0.95);
  leaves(6, { cell: 4, size: 0.62, loose: 1.6, blobs: b, tubes: boughs(4, 1.5, b, 0.15), core: [0, 4.0, 0, 0.7, 0.5, 0.7], seed: 23, tilt: 0.9 });
  b = heap(8, 11, 0, 2.3, 0, [1.0, 0.95], 0.6);          // a shrub grown into a tree, many stems, one sees through it
  leaves(7, { cell: 5, size: 0.40, loose: 1.6, blobs: b, tubes: b.slice(0, 10).map((c, i) => [Math.cos(i * 2.4) * 0.10, -0.1, Math.sin(i * 2.4) * 0.10, 0.032, c[0] * 0.95, c[1] + 0.2, c[2] * 0.95, 0.008]), core: [0, 2.3, 0, 0.02, 0.02, 0.02], seed: 24, tilt: 1 });
  b = heap(6, 7, 0, 0.55, 0, [0.42, 0.14], 0.42);
  leaves(8, { cell: 5, size: 0.22, blobs: b, core: [0, 0.5, 0, 0.58, 0.44, 0.58], seed: 31, tilt: 0.6 });
  b = heap(7, 8, 0, 0.62, 0, [0.42, 0.26], 0.34);
  leaves(9, { cell: 4, size: 0.30, loose: 1.5, blobs: b, core: [0, 0.45, 0, 0.36, 0.34, 0.36], seed: 32, tilt: 1 });
  b = heap(9, 8, 0, 0.42, 0, [0.42, 0.16], 0.30);
  leaves(10, { cell: 4, dry: 0.8, size: 0.27, loose: 1.2, blobs: b, core: [0, 0.3, 0, 0.22, 0.2, 0.22], seed: 33, tilt: 1 });
  leaves(11, { cell: 5, size: 0.155, loose: 0.25, box: 1, blobs: [[0, 0.47, 0, 0.55, 0.43, 0.36]], core: [0, 0.44, 0, 0.55, 0.405, 0.335], seed: 34, tilt: 0.42 });
  [7, 8].forEach((cell, i) => {                         // grass: two crossed cards, and four that lean outwards round them
    put(12 + i, 0, cell, 0, 0.7, 1);
    const big = cell === 7 ? 0.24 : 0.17, r = dice(50 + i);
    for (let j = 0; j < 6; j++) {
      const a = (j < 2 ? j * 0.5 : 0.1 + j * 0.25) * 2 * Math.PI * (j < 2 ? 0.5 : 1) + r() * 0.5, out = j < 2 ? 0 : 0.10 + 0.05 * r(), up = j < 2 ? 0 : -0.45 - 0.3 * r(), l = Math.hypot(1, up);
      put(12 + i, 32 + 3 * j, Math.cos(a) * out, -0.02, Math.sin(a) * out, big * (j < 2 ? 1.1 : mix(0.65, 1, r())), Math.cos(a) / l, up / l, Math.sin(a) / l, 0);
      put(12 + i, 34 + 3 * j, Math.cos(a) * 0.3 * (j > 1), 1, Math.sin(a) * 0.3 * (j > 1), j < 2 ? 0.7 : 0.9);
    }
  });
  return d;
}

// ---- the meshes: only numbers for the shader ----------------------------------------
function mesh(T, pos, part, idx, nor) {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new T.Float32BufferAttribute(nor || new Array(pos.length).fill(0).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  if (part) g.setAttribute('aPart', new T.Float32BufferAttribute(part, 1));
  g.setIndex(idx);
  return g;
}

function palmMesh(T, { fronds, bits, relief, fruit }) {
  const pos = [], nor = [], part = [], idx = [];
  const v = (p, n, k) => { pos.push(...p); nor.push(...n); part.push(k); return part.length - 1; };
  for (const i of fronds) {
    let last = null;
    for (let j = 0; j <= bits; j++) {
      const t = (j / bits) ** 0.9, now = [-1, 0, 1].map((s) => v([s, t, i], [0, 1, 0], 0));
      if (last) for (const k of [0, 1]) idx.push(last[k], last[k + 1], now[k + 1], last[k], now[k + 1], now[k]);
      last = now;
    }
  }
  const ROUND = 8, PITCH = 0.115, ROWS = 53;           // eight cut stems round, the same lattice as in the picture of the bark
  const sides = relief ? 10 : 8, down = relief ? [-0.15, 0.1, 1.2, 2.4, 3.6, 4.6, 5.2, 5.6, 5.9] : [-0.1, 0.35, 1.0, 2.2, 3.4, 4.6, 5.9];
  down.forEach((y, j) => { for (let a = 0; a <= sides; a++) { const at = v([a / sides * 2 * Math.PI, y, relief ? -0.012 : 0.012], [0, 0, 1], 1); if (j && a) idx.push(at - sides - 2, at, at - 1, at - sides - 2, at - sides - 1, at); } });
  if (relief) {
    for (let m = 0; m < ROWS; m++) for (let c = 0; c < ROUND; c++) {
      // u = -angle / 2 PI in the picture, so the stems lie at minus their place there
      const mid = -(c + 0.5 + 0.5 * (m % 2)) / ROUND * 2 * Math.PI, half = Math.PI / ROUND, y = (w) => (m - w) * PITCH;
      const o = 0.040 + 0.022 * at(m, c, 5), B = [mid, y(0.35), -0.004], L = [mid + half * 0.97, y(1.0), 0.010], R = [mid - half * 0.97, y(1.0), 0.010], P = [mid, y(1.6), o], K = [mid, y(1.6), -0.02];
      const f = [B, L, P, R].map((p, i) => v(p, [[0, -0.25, 1], [0.55, -0.1, 0.85], [0, 0.05, 1], [-0.55, -0.1, 0.85]][i], 1));
      idx.push(f[0], f[2], f[1], f[0], f[3], f[2]);
      const l = [L, P, K].map((p) => v(p, [0.5, 0.85, 0.2], 1)), r = [R, P, K].map((p) => v(p, [-0.5, 0.85, 0.2], 1));
      idx.push(l[0], l[1], l[2], r[0], r[2], r[1]);
    }
  }
  for (let i = 0; i < fruit; i++) for (const x of [0, 0.5]) { const q = [[-1, 0], [1, 0], [1, 1], [-1, 1]].map(([a, b]) => v([a, b, i + x], [0, 0, 1], 2)); idx.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
  return mesh(T, pos, part, idx, nor);
}

function leafyMesh(T, { cards, tubes, sides = 5, core = 0 }) {
  const pos = [], nor = [], part = [], idx = [];
  const v = (p, n, k) => { pos.push(...p); nor.push(...n); part.push(k); return part.length - 1; };
  for (let i = 0; i < cards; i++) { const q = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map((c) => v([...c, i], [0, 0, 1], 0)); idx.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
  for (let i = 0; i < tubes; i++) for (let j = 0; j < 4; j++) for (let a = 0; a <= sides; a++) { const at = v([a / sides * 2 * Math.PI, j / 3, i], [0, 0, 1], 1); if (j && a) idx.push(at - sides - 2, at, at - 1, at - sides - 2, at - sides - 1, at); }
  if (core) for (let ax = 0; ax < 3; ax++) for (const s of [-1, 1]) {
    const first = part.length;
    for (let a = 0; a <= core; a++) for (let b = 0; b <= core; b++) { const p = [0, 0, 0], n = [0, 0, 0]; p[ax] = n[ax] = s; p[(ax + 1) % 3] = a / core * 2 - 1; p[(ax + 2) % 3] = b / core * 2 - 1; v(p, n, 2); }
    for (let a = 0; a < core; a++) for (let b = 0; b < core; b++) { const i = first + a * (core + 1) + b, q = [i, i + core + 1, i + core + 2, i + 1]; if (s < 0) q.reverse(); idx.push(q[0], q[1], q[2], q[0], q[2], q[3]); }
  }
  return mesh(T, pos, part, idx, nor);
}

// ---- pictures with holes: every smaller level keeps the same share of leaf -----------------
/** Colour and alpha come as two files (a browser would spoil colours under alpha 0). -> texture with its levels made here. */
async function leafPicture(stage, name, list, skip, least = 0) {
  const { T } = stage;
  const [c, a] = await Promise.all([stage.texture(`tex/${name}_c.webp`, { srgb: true }), stage.texture(`tex/${name}_a.webp`)]);
  const read = (im) => { const k = new OffscreenCanvas(im.width, im.height).getContext('2d', { willReadFrequently: true }); k.drawImage(im, 0, 0); return k.getImageData(0, 0, im.width, im.height).data; };
  const rgb = read(c.image), al = read(a.image); let w = c.image.width, h = c.image.height, data = new Uint8Array(w * h * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = rgb[i]; data[i + 1] = rgb[i + 1]; data[i + 2] = rgb[i + 2]; data[i + 3] = al[i]; }
  const share = (d, W, box, limit) => { let n = 0, all = 0; for (let y = box[1]; y < box[1] + box[3]; y++) for (let x = box[0]; x < box[0] + box[2]; x++) { all++; if (d[(y * W + x) * 4 + 3] >= limit) n++; } return n / all; };
  const want = list.map((b) => share(data, w, b, 128)), levels = [];
  for (let l = 0; ; l++) {
    // the picture itself stays true from level to level; only what is handed out is lifted
    if (l >= skip) {
      const out = data.slice();
      if (l) list.forEach((b, i) => {
        const f = 1 / (1 << l), q = [Math.floor(b[0] * f), Math.floor(b[1] * f), Math.max(1, Math.round(b[2] * f)), Math.max(1, Math.round(b[3] * f))];
        const count = new Uint32Array(256); let all = 0;
        for (let y = q[1]; y < Math.min(h, q[1] + q[3]); y++) for (let x = q[0]; x < Math.min(w, q[0] + q[2]); x++) { count[data[(y * w + x) * 4 + 3]]++; all++; }
        let n = 0, limit = 255; const goal = Math.max(want[i], least) * all; while (limit > 8 && (n += count[limit]) < goal) limit--;
        const k = 128 / limit;
        for (let y = q[1]; y < Math.min(h, q[1] + q[3]); y++) for (let x = q[0]; x < Math.min(w, q[0] + q[2]); x++) { const j = (y * w + x) * 4 + 3; out[j] = Math.min(255, data[j] * k); }
      });
      levels.push({ data: out, width: w, height: h });
    }
    if (w === 1 && h === 1) break;
    const W = Math.max(1, w >> 1), H = Math.max(1, h >> 1), next = new Uint8Array(W * H * 4), sx = w > 1 ? 1 : 0, sy = h > 1 ? 1 : 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = ((y << sy) * w + (x << sx)) * 4, j = i + sx * 4, m = i + sy * w * 4, o = m + sx * 4, t = (y * W + x) * 4;
      const p = data[i + 3] + 1, q = data[j + 3] + 1, r = data[m + 3] + 1, s = data[o + 3] + 1, z = p + q + r + s;
      for (let k = 0; k < 3; k++) next[t + k] = (data[i + k] * p + data[j + k] * q + data[m + k] * r + data[o + k] * s) / z;
      next[t + 3] = (z - 4) / 4;
    }
    data = next; w = W; h = H;
  }
  const t = new T.DataTexture(levels[0].data, levels[0].width, levels[0].height, T.RGBAFormat, T.UnsignedByteType);
  t.mipmaps = levels; t.generateMipmaps = false; t.colorSpace = T.SRGBColorSpace; t.minFilter = T.LinearMipmapLinearFilter; t.magFilter = T.LinearFilter;
  t.anisotropy = Math.min(4, stage.renderer.capabilities.getMaxAnisotropy()); t.needsUpdate = true;
  return t;
}

// ---- everything together ----------------------------------------------------------------
const STANDS = () => 0;
export async function create(stage, { bake = false } = {}) {
  const { T, q, quality } = stage, L = LEVELS[quality], low = quality === 'low', skip = q.size < 1024 ? 1 : 0;
  const [leaf, leafN, bark, barkN, far, farN] = await Promise.all([
    leafPicture(stage, 'plant_leaf', LEAF, skip), stage.texture('tex/plant_leaf_n.jpg', { repeat: false }),
    stage.texture('tex/palm_bark_c.webp', { srgb: true }), stage.texture('tex/palm_bark_n.jpg'),
    bake ? stage.white : leafPicture(stage, 'plant_far', FAR, skip), bake ? stage.white : stage.texture('tex/plant_far_n.jpg', { repeat: false }),
  ]);
  const table = new T.DataTexture(shapes(), WIDE, PALMS + TREES + BUSHES + TUFTS, T.RGBAFormat, T.FloatType);
  table.minFilter = table.magFilter = T.NearestFilter; table.needsUpdate = true;
  const eye = { value: new T.Vector3() }, defs = { palm: palm(T), leafy: leafy(T), card: card(T) };
  const material = (def, band, grow = 1, more = {}) => {
    const m = stage.material(defs[def], { uShape: table, uLeaf: leaf, uLeafN: leafN, uEye: eye, uBand: new T.Vector4(...band), ...(def === 'card' ? {} : { uGrow: new T.Vector2(grow, 0) }), ...(def === 'palm' ? { uBark: bark, uBarkN: barkN } : {}), ...more });
    m.alphaToCoverage = true;                           // soft leaf edges for nothing where the canvas has several samples a pixel
    return m;
  };
  const group = new T.Group(), sets = [];
  group.name = 'plants';
  /** One level of one kind: it holds those plants of `from()` that stand within its band. */
  const level = (name, geometry, mat, band, from, shadow, entry) => { const s = { name, geometry, mat, band, from, shadow, entry, mesh: null, room: 0 }; sets.push(s); return s; };
  const NONE = [-2, -1], out = q.props * L.far, W = low ? 3 : 5, all = Array.from({ length: FRONDS }, (_, i) => i), fewer = (n) => all.filter((i) => Math.floor(i * n / FRONDS) !== Math.floor((i - 1) * n / FRONDS));
  const kinds = { palm: [], tree: [], bush: [], tuft: [] };
  const bands = (n, m) => [[...NONE, n - W, n], [...(n ? [n - W, n] : NONE), m - W * 2, m], [m - W * 2, m, out * 0.9, out]];
  const own = (p) => [p.v, p.seed, 0, p.fruit], first = { palm: 0, tree: 16, bush: 24 }, many = { palm: 4, tree: 2, bush: 2 };
  const pb = bands(...L.palm), tb = bands(...L.tree), bb = bands(...L.bush);
  if (!low) level('palm near', palmMesh(T, { fronds: all, bits: quality === 'high' ? 9 : 6, relief: true, fruit: 7 }), material('palm', pb[0]), pb[0], () => kinds.palm, 'both', own);
  level('palm middle', palmMesh(T, { fronds: fewer(low ? 32 : 38), bits: low ? 3 : 4, relief: false, fruit: low ? 0 : 4 }), material('palm', pb[1], 1.16), pb[1], () => kinds.palm, 'both', own);
  if (!low) level('tree near', leafyMesh(T, { cards: CARDS, tubes: TUBES, core: 3 }), material('leafy', tb[0]), tb[0], () => kinds.tree, 'both', own);
  level('tree middle', leafyMesh(T, { cards: low ? 70 : 110, tubes: 5, sides: 4, core: 2 }), material('leafy', tb[1], low ? 1.75 : 1.5), tb[1], () => kinds.tree, 'both', own);
  if (!low) level('bush near', leafyMesh(T, { cards: 170, tubes: 0, core: 3 }), material('leafy', bb[0], 1.15), bb[0], () => kinds.bush, 'both', own);
  level('bush middle', leafyMesh(T, { cards: low ? 34 : 56, tubes: 0, core: 1 }), material('leafy', bb[1], low ? 2.0 : 1.7), bb[1], () => kinds.bush, 'both', own);
  const tf = [...NONE, L.tuft * 0.75, L.tuft];
  level('tuft', leafyMesh(T, { cards: 6, tubes: 0 }), material('leafy', tf), tf, () => kinds.tuft, 'near', own);
  if (!bake) {
    const g = mesh(T, [-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], null, [0, 1, 2, 0, 2, 3]);
    level('far', g, material('card', [0, 0, out * 0.9, out], 1, { uLeaf: far, uLeafN: farN }), null, () => kinds.palm.concat(kinds.tree, kinds.bush), 'far',
      (p) => [first[p.k] + (p.v - { palm: 0, tree: 4, bush: 8 }[p.k]) * many[p.k], p.seed, COVER[{ palm: 0, tree: 1, bush: 2 }[p.k]], many[p.k]]);
  }

  const M = new T.Matrix4(), Q = new T.Quaternion(), UP = new T.Vector3(0, 1, 0), P = new T.Vector3(), Z = new T.Vector3();
  const comeIn = { palm: pb[2], tree: tb[2], bush: bb[2] };
  const last = new T.Vector3(1e9, 0, 0), lastTuft = new T.Vector3(1e9, 0, 0);
  const STEP = 1.5;                                     // the lists are made anew when the camera has moved so far
  const ahead = new T.Vector3(), sunWas = new T.Vector3(), now = new T.Vector3();
  /** Can its shadow fall into the sharp map round the car? */
  function shades(p) {
    const s = stage.frame.uSunDir.value, flat = Math.hypot(s.x, s.z) || 1e-6, long = Math.min(120, p.tall * flat / Math.max(s.y, 0.05)), R = q.nearM * 1.25 + 4;
    const x = p.x - stage.focus.x - stage.look.x * q.nearM * 0.45, z = p.z - stage.focus.z - stage.look.z * q.nearM * 0.45, dx = -s.x / flat * long, dz = -s.z / flat * long;
    const t = Math.min(1, Math.max(0, -(x * dx + z * dz) / (dx * dx + dz * dz + 1e-6)));
    return Math.hypot(x + dx * t, z + dz * t) < R;
  }
  function sort() {
    const e = eye.value;
    for (const s of sets) {
      const list = s.from().filter((p) => { const b = s.band || comeIn[p.k], d = Math.hypot(p.x - e.x, p.z - e.z); return d > b[0] - STEP && d < b[3] + STEP; });
      // first those that the sharp shadow map needs, then what the camera sees, last what is behind it
      const rank = (p) => { if (shades(p)) return 0; const x = p.x - e.x, z = p.z - e.z; return x * ahead.x + z * ahead.z > 0.2 * Math.hypot(x, z) - 12 ? 1 : 2; };
      const by = [[], [], []]; for (const p of list) by[rank(p)].push(p);
      const row = by[0].concat(by[1], by[2]);
      if (!s.mesh || list.length > s.room) {
        const room = Math.max(8, Math.ceil(list.length * 1.4)), g = s.geometry.clone();
        g.setAttribute('aTree', new T.InstancedBufferAttribute(new Float32Array(room * 4), 4));
        if (!s.band) g.setAttribute('aIn', new T.InstancedBufferAttribute(new Float32Array(room * 2), 2));
        if (s.mesh) { group.remove(s.mesh); const i = stage.casters.indexOf(s.mesh); if (i >= 0) stage.casters.splice(i, 1); s.mesh.geometry.dispose(); s.mesh.dispose(); }
        const m = s.mesh = new T.InstancedMesh(g, s.mat, room); s.room = room;
        m.name = s.name; m.frustumCulled = false;       // the numbers in the mesh say nothing about where it is
        m.instanceMatrix.setUsage(T.DynamicDrawUsage); g.attributes.aTree.setUsage(T.DynamicDrawUsage);
        if (s.shadow !== 'far' && s.shadow) m.layers.enable(1);
        if (s.shadow !== 'near' && s.shadow) m.layers.enable(2);
        if (s.shadow) stage.casters.push(m);
        // each pass draws only the front of the list that it needs
        m.onBeforeRender = (renderer, scene, camera, geometry, material) => { m.count = m.userData.first[!camera.isOrthographicCamera ? 1 : camera.right <= q.nearM + 0.01 ? 0 : 2]; };
        group.add(m);
      }
      const m = s.mesh, a = m.geometry.attributes;
      row.forEach((p, i) => {
        M.compose(P.set(p.x, p.y, p.z), Q.setFromAxisAngle(UP, p.turn), Z.set(p.sx, p.sy, p.sz)); M.elements[3] = p.born; m.setMatrixAt(i, M);
        a.aTree.setXYZW(i, ...s.entry(p));
        if (!s.band) a.aIn.setXY(i, ...comeIn[p.k]);
      });
      m.userData.first = [by[0].length, by[0].length + by[1].length, row.length];
      m.count = row.length; m.visible = row.length > 0;
      m.instanceMatrix.needsUpdate = true; a.aTree.needsUpdate = true; if (a.aIn) a.aIn.needsUpdate = true;
    }
  }

  const GROUND = 0.15;
  const plant = (k, v, x, z, s, turn, more) => { const n = { palm: 0, tree: 4, bush: 8, tuft: 12 }[k]; kinds[k].push({ k, v: n + v, x, y: more?.y ?? GROUND, z, seed: at(x, z, 1), fruit: at(x, z, 2), turn, born: 0, tall: { palm: 9, tree: 5.5, bush: 1.2, tuft: 0.5 }[k] * s, sx: s, sy: s, sz: s, ...more }); };
  /** places as in the plan: palm, tree, bush, hedge. Everything else is left alone. born: place -> when it began to come in (stage.comes), 0 for what is there already. */
  function setPlaces(places, born = STANDS) {
    for (const k of ['palm', 'tree', 'bush']) kinds[k].length = 0;
    for (const p of places || []) {
      const { x, z } = p, s = p.s || 1, r = at(x, z), turn = at(x, z, 3) * 2 * Math.PI, foot = p.k === 'tree' && p.high !== undefined ? (p.y ?? 0) + GROUND : p.y ?? GROUND, on = { y: foot, born: p.born ?? born(p) };      // a tree of a measured garden says how high the land is, one of the plan where it stands
      if (p.k === 'palm') plant('palm', Math.floor(r * PALMS), x, z, s * mix(0.92, 1.18, at(x, z, 4)), turn, on);
      else if (p.k === 'tree') plant('tree', p.v ?? (r < 0.4 ? 0 : r < 0.62 ? 1 : r < 0.84 ? 2 : 3), x, z, s * mix(0.85, 1.15, at(x, z, 4)), turn, on);
      else if (p.k === 'bush') plant('bush', p.v ?? (r < 0.5 ? 0 : r < 0.8 ? 1 : 2), x, z, s * mix(0.8, 1.25, at(x, z, 4)), turn, on);
      else if (p.k === 'hedge') {
        const l = p.l || 4, n = Math.max(1, Math.round(l / 1.1)), h = (p.h || 0) * Math.PI / 180, dx = Math.sin(h), dz = -Math.cos(h), rise = p.tilt ? p.tilt[0] * dx + p.tilt[1] * dz : 0;
        // clipped once, so all of one hedge is equally high and has one green
        for (let i = 0; i < n; i++) { const d = (i + 0.5) * l / n - l / 2; plant('bush', 3, x + dx * d, z + dz * d, 1, Math.PI / 2 - h + (i % 2) * Math.PI, { sx: l / n / 1.1, sy: s * mix(0.9, 1.15, r), sz: s, seed: r, y: foot + rise * d, born: on.born }); }
      }
    }
    last.x = 1e9; stage.still();
  }

  /** Dry tufts stand where nobody drives, walks or lives: read from the plan's picture of the ground. */
  let map = null, land = null, sown = 0;
  /** lawn(x, z): how much grass there is, 0 to 3 (greenery.js): no weeds stand in it. */
  let lawn = () => 0;
  function setMap(m, l = null, born = 0, grown = null) { if (grown) lawn = grown; map = m; land = l; sown ||= born; lastTuft.x = 1e9; }
  function strew() {
    const e = eye.value, R = L.tuft + 6, C = 1.25; kinds.tuft.length = 0;
    if (!map) return;
    for (let i = Math.floor((e.x - R) / C); i < (e.x + R) / C; i++) for (let j = Math.floor((e.z - R) / C); j < (e.z + R) / C; j++) {
      const x = (i + at(i, j, 6)) * C, z = (j + at(i, j, 7)) * C;
      if (Math.hypot(x - e.x, z - e.z) > R) continue;
      const u = Math.floor((x - map.x) / map.metres * map.size), v = Math.floor((z - map.z) / map.metres * map.size);
      if (u < 0 || v < 0 || u >= map.size || v >= map.size) continue;
      const o = (v * map.size + u) * 4, kerb = (map.data[o] - 128) / 16, wall = map.data[o + 1] / 16, kind = Math.round(map.data[o + 2] / 64);
      // they grow in groups
      const thick = at(Math.floor(x / 7), Math.floor(z / 7), 8) * 0.6 + at(Math.floor(x / 2.6), Math.floor(z / 2.6), 9) * 0.4, luck = at(i, j, 10);
      const much = kind === 0 ? step(0.42, 0.85, thick) * 0.55 : kind === 2 ? 0.16 : 0;
      if (kerb < 0.7 || wall < 0.4 || luck > much || lawn(x, z)) continue;
      // green clumps where somebody waters, low dry weeds on open ground
      const grass = at(i, j, 11) < (kind === 2 ? 0.7 : 0.18);
      plant('tuft', grass ? 0 : 1, x, z, mix(0.55, 1.3, at(i, j, 12)) * (kind === 2 ? 1.5 : 1), at(i, j, 13) * 6.283, { y: high(land, x, z) + GROUND, born: sown });
    }
  }

  stage.onFrame(() => {
    const c = stage.camera.position; eye.value.copy(c);
    if (lastTuft.distanceTo(c) > 5) { strew(); lastTuft.copy(c); last.x = 1e9; }
    stage.camera.getWorldDirection(now).setY(0).normalize();
    if (last.distanceTo(c) > STEP || now.dot(ahead) < 0.97 || sunWas.distanceTo(stage.frame.uSunDir.value) > 0.02) { ahead.copy(now); sunWas.copy(stage.frame.uSunDir.value); sort(); last.copy(c); }
  });
  stage.scene.add(group);

  return { object: group, setPlaces, setMap, ...(bake ? { kinds, sets, sort(p) { eye.value.copy(p); sort(); } } : {}) };
}
