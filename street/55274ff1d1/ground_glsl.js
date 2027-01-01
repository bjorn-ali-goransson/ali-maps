/**
 * What the ground is made of, as plain GLSL ES 3.00: asphalt with its paint,
 * kerb stones, paving, sand and soil. Used by ground.js and by the phone app.
 *
 * Everything is calculated from the place in the world, so that two meshes
 * which touch cannot show a seam. Only paint and wheel tracks need the numbers
 * of the strip of road (aLine, aKind, aEnds).
 *
 * `uGrime` is a tileable picture of irregularity (r soft blotches, g distance
 * to the nearest crack, b finer clumps). Reading it costs far less than noise,
 * and its mip levels fade it out with distance, so nothing shimmers.
 */

/** The means of the pictures, linear, so that a picture becomes "this much lighter or darker". */
export const MEANS = { asphalt: [0.0529, 0.0471, 0.0416], sand: [0.2834, 0.1757, 0.1058], soil: [0.2462, 0.1604, 0.0966], concrete: [0.1492, 0.1347, 0.1071] };
const v3 = (a) => `vec3(${a.map((x) => x.toFixed(4)).join(', ')})`;

export const UNIFORMS = /* glsl */`
uniform sampler2D uGrime, uMap, uFar, uFeet, uGreen;
uniform vec4 uMapRect;          // west edge, north edge, 1 / metres, radius of the plan
uniform vec4 uFarRect;          // west edge, north edge, 1 / metres
uniform vec4 uFeetRect;         // the same for the outlines of far houses, and how clear they are
uniform vec4 uGreenRect;        // west edge, north edge, 1 / metres across, 1 / metres down: trees and lawns (greenery.js)
uniform vec2 uGreenSure;        // how clear they are, and how far from the middle trees stand
uniform highp sampler2D uWet, uWetTable;   // water and pitches (areas.js): which one a cell lies in and how far its bank is; what each of them is
uniform highp vec4 uWetRect;    // west edge, north edge, 1 / metres, cells on a side
uniform float uWetSure;         // how clear they are
uniform vec4 uMiddle;           // x, z of the middle of the plan; cos, sin of the direction of most streets
`;

export const COMMON = /* glsl */`
const mat2 TURN = mat2(.8, .6, -.6, .8);
const vec3 DUST = vec3(.37, .29, .20);

/** How much of a pixel w wide lies between a and b. Sharp close by, soft and quiet far away. */
float band(float x, float a, float b, float w) { return clamp((min(b, x + .5 * w) - max(a, x - .5 * w)) / w, 0., 1.); }
float edge(float d, float w) { return clamp(.5 - d / w, 0., 1.); }            // d < 0 is inside
float lum(vec3 c) { return dot(c, vec3(.3, .5, .2)); }
float bell(float x, float w) { x /= w; return exp(-x * x); }
float box(vec2 p, vec2 half_) { vec2 d = abs(p) - half_; return length(max(d, 0.)) + min(max(d.x, d.y), 0.); }

/** What a picture's normal says about ground that lies flat: the lean in x and z. Its v runs south, its green points up. */
vec2 leanOf(vec3 t) { return vec2(t.x, -t.y) * 2. - vec2(1., -1.); }

/** One picture laid down twice, turned and at another size, mixed in blotches: no eye finds the tile. */
void lay(sampler2D colour, sampler2D shape, vec2 p, float tile, float mix_, vec3 mean, out vec3 c, out vec2 lean, out float rough) {
  vec2 a = p / tile, b = TURN * p / (tile * 1.31) + vec2(.37, .71);
  vec3 na = texture(shape, a).rgb;
#if DETAIL > 0
  vec3 nb = texture(shape, b).rgb;
  c = mix(texture(colour, a).rgb, texture(colour, b).rgb, mix_) / mean;
  lean = mix(leanOf(na), leanOf(nb) * TURN, mix_);
  rough = mix(na.b, nb.b, mix_);
#else
  c = texture(colour, a).rgb / mean; lean = leanOf(na); rough = na.b;
#endif
}

/** The headlights again, for things that throw light back to where it came from: paint with glass beads, studs. */
vec3 thrownBack(vec3 world) {
  if (uHead.w <= 0.) return vec3(0.);
  vec3 d = real(world) - uHead.xyz; float r = length(d); d /= max(r, .01);
  float low = dot(d, uHeadUp), side = smoothstep(.80, .97, dot(normalize(d - uHeadUp * low), uHeadDir));
  return vec3(1., .95, .86) * uHead.w * side * smoothstep(.035, -.03, low) * 90. / (60. + r * r);
}
/** Metres beyond the end of the plan, negative inside. */
float outside(vec2 p) { vec2 a = abs(p - uMiddle.xy); return max(a.x, a.y) - uMapRect.w; }
vec2 fromKerb(vec4 m) { return vec2(m.r * 255. - 128., m.g * 255.) / 16.; }     // metres from the edge of the road (road is negative), metres from a wall
`;

export const ASPHALT = /* glsl */`
uniform sampler2D uAsphalt, uAsphaltN;

struct Road { vec3 color; float rough; vec2 lean; float ao; float stone; };

/**
 * Bare asphalt at p. track: where wheels run, drip: the dark band between them, use: traffic 0..1,
 * d: metres to the kerb, px: width of a pixel here. g1..g3: uGrime at three sizes.
 */
Road asphalt(vec2 p, float track, float drip, float use, float d, float px, vec3 g1, vec3 g2, vec3 g3) {
  Road r; vec3 c; vec2 lean; float rough;
  lay(uAsphalt, uAsphaltN, p, 2., smoothstep(.40, .60, g2.b * .5 + g2.r * .5), ${v3(MEANS.asphalt)}, c, lean, rough);
  float stone = lum(c), old = g1.r;                              // old: large areas, bleached more or less
  r.stone = stone;
  // sun and sand have bleached the binder; the tips of the stones are lighter still
  vec3 tone = mix(vec3(.066, .063, .060), vec3(.084, .080, .075), smoothstep(.1, .9, old * .75 + g2.r * .25));
  tone *= .90 + .20 * g3.b;
  r.color = tone * mix(vec3(1.), c, .95);
  r.color += vec3(.055, .05, .043) * smoothstep(1.5, 2.6, stone) * (1. - .5 * track);
  r.color *= 1. + track * .20 * (.6 + .8 * g2.b);
  r.color *= 1. - drip * (.20 + .10 * g3.r + .10 * g2.b) * (.4 + .6 * use);
  r.rough = .80 + .10 * (rough - .8) - .15 * track - .08 * drip + .06 * (g2.r - .5);
  r.lean = lean * mix(2.6, 1.7, track);
  r.ao = mix(1., clamp(.55 + .5 * stone, 0., 1.), .5);
  // dark stains, large and soft
  r.color *= 1. - .22 * smoothstep(.62, .85, g2.r) * smoothstep(.45, .7, g3.r);
  return r;
}

/** Thin cracks, some of them filled with tar. */
void cracks(inout Road r, vec2 p, float px, vec3 g1, vec3 g2, vec3 g3, float near) {
  float d = g2.g * 9. / 32., w = max(px, .004);                  // metres to the nearest one
  float where = smoothstep(.56, .70, g1.b * .55 + g1.r * .45);
  float thin = where * smoothstep(.35, .6, g3.r);
  float open_ = edge(d - (.002 + .005 * g3.b) * thin, w) * smoothstep(0., .3, thin) * min(1., .010 / w + .08);
  float some = smoothstep(.66, .86, 1. - g1.r + .1 * (g1.b - .5)), wide = (.004 + .013 * g3.b) * some;      // they taper off
  float tar = edge(d - wide, w + .003) * step(.001, some) * min(1., .05 / w) * smoothstep(0., .15, some);
  r.color *= 1. - .72 * open_; r.ao *= 1. - .5 * open_;
  r.color = mix(r.color, vec3(.030, .029, .028), tar * .7);
  r.rough = mix(r.rough, .70, tar); r.lean *= 1. - .75 * tar;
}

/** Sand that wind and wheels leave along the kerb and in the pores. */
void dust(inout Road r, float d, float use, vec3 g1, vec3 g2, vec3 g3) {
  float a = .66 * smoothstep(1.0, .0, d + (g2.r - .45) * 1.8 + (g3.b - .5) * .5);
  a = max(a, .9 * smoothstep(.22, .02, d + (g3.r - .5) * .12));
  a = max(a, .11 * smoothstep(3.0, .3, d) * (.4 + g3.r));
  a += .07 * (1. - use) * smoothstep(.35, .75, g1.b);
  a = clamp(a * (1.25 - .45 * r.stone), 0., .92);
  r.color = mix(r.color, DUST * (.72 + .5 * g3.b) * (.8 + .2 * r.stone), a);
  r.rough = mix(r.rough, .93, a); r.lean *= 1. - .6 * a; r.ao = mix(r.ao, 1., a * .5);
}

/** Black curved marks of tyres that turned here. One pair in some of the cells of a large net. */
float turned(vec2 p, float cell, float seed, float px, vec3 g3) {
  vec2 id = floor(p / cell), h = hash2(id + seed), k = hash2(id * 1.7 + seed + 9.);
  if (h.x > .8) return 0.;
  float R = cell * (.22 + .13 * h.y); vec2 q = p - (id + .5 + (k - .5) * .16) * cell;
  float r = length(q), a = atan(q.y, q.x), a0 = k.x * 6.2832, span = 1.1 + 1.6 * k.y, t = mod(a - a0, 6.2832) / span;
  float m = max(bell(r - R, .13), bell(r - R - 1.5, .11) * .85);
  return m * smoothstep(0., .25, t) * smoothstep(1., .55, t) * (.5 + .5 * k.x) * (.6 + .5 * g3.b);
}
`;

/** The road: strips and the areas between them. A vertex without numbers (half width 0) belongs to an area. */
export const ROAD = /* glsl */`
void paint(inout Road r, inout float bead, vec3 c, float a) {
  r.color = mix(r.color, c, a); r.rough = mix(r.rough, .62, a); r.lean *= 1. - .55 * a; bead = max(bead, a);
}
/** An arrow on the road. a: metres from its tail, x: metres to the right. turn: -1 left, 0 straight on, 1 right */
float arrow(float a, float x, float turn, float w) {
  float m;
  if (turn == 0.) {
    m = band(x, -.08, .08, w) * band(a, 0., 3.4, w);
    m = max(m, edge(max(abs(x) - (5. - a) * .27, 3.2 - a) * .96, w));
  } else {
    x *= turn;
    m = band(x, -.08, .08, w) * band(a, 0., 3.5, w);
    m = max(m, band(a, 3.1, 3.5, w) * band(x, -.08, .55, w));
    m = max(m, edge(max(abs(a - 3.3) - (1.15 - x) * 1.45, .45 - x) * .7, w));
  }
  return m;
}

void surface(inout Surface s) {
  vec2 p = vWorld.xz; vec2 fx = dFdx(p), fy = dFdy(p);
  float px = max(sqrt(length(fx) * length(fy)), .0008), far = max(length(fx), length(fy)), view = length(cameraPosition - vWorld);
  vec3 g1 = texture(uGrime, p / 61. + .13).rgb, g2 = texture(uGrime, TURN * p / 9.).rgb, g3 = texture(uGrime, p / 1.7).rgb;
  vec4 map = texture(uMap, (p - uMapRect.xy) * uMapRect.z);
  bool deck = vEnds.x < 0.;                                      // a strip with a height of its own (decks.js): the map does not know it
  float gone = deck ? 1. : smoothstep(-6., -2., outside(p)), d = deck ? vLine.z - abs(vLine.y) : mix(max(-fromKerb(map).x, 0.), 4., gone), use = mix(map.a, .5, gone);     // the map ends with the plan, some strips run on

  float L = vLine.w, along = vLine.x, across = vLine.y, W = vLine.z, lanes = max(vKind.x, 1.), one = vKind.y, cls = floor(vKind.z + .5), rnd = vKind.w;
  bool strip = W > .5, big = cls < 5.5 || cls > 8.5 && cls < 13.5;
  float ws = max(length(vec2(dFdx(vLine.x), dFdy(vLine.x))), .003), wt = max(length(vec2(dFdx(vLine.y), dFdy(vLine.y))), .003);
  vec3 wave = textureLod(uGrime, vec2(along / 160. + rnd * 7., rnd), 4.5).rgb;       // slow: drivers wander, but gently

  // where wheels run
  float track = .30 * use, drip = 0., ends = 1., half_ = W - (big ? .45 : 0.), wide = 2. * half_ / lanes, lane = 0., off = 0.;
  if (strip) {
    ends = smoothstep(0., 9., along) * smoothstep(0., 9., L - along);
    float x = (across + (wave.r - .5) * .9 + half_) / wide; lane = clamp(floor(x), 0., lanes - 1.); off = (x - lane - .5) * wide;
    float w = big ? .34 : .42;
    track = mix(track, bell(abs(off) - .80, w), ends); drip = bell(off, .42) * ends;
  }
  Road r = asphalt(p, track, drip, use, d, px, g1, g2, g3);

  bool ahead = one > .5 || across > 0.;                          // which way the traffic of this half goes
  float toStop = 1e3, skid = 0., bead = 0., side = 0., metal = 0.;                 // side: is a stop line ahead at its start (-1) or end (1)
  if (strip) {
    // old patches and trenches, with tar along the cut
    float cut = 1e3, fresh = 0.;
    vec2 pc = vec2(floor(along / 19.), lane + rnd * 91.), ph = hash2(pc), pk = hash2(pc + 41.);
    vec2 pm = vec2((pc.x + .5 + (ph.y - .5) * .3) * 19., (lane + .5) * wide - half_ + (pk.x - .5) * .8), ps = vec2(.7 + 5.5 * pk.y * pk.y, .45 + .30 * wide * ph.x * 3.);
    if (ph.x < .26) { cut = box(vec2(along, across) - pm, ps) + (g3.r - .5) * .05; fresh = pk.x * 2. - 1.; }
    float tc = floor(along / 47.), th = hash1(vec2(tc, rnd * 173.)), tm = (tc + .2 + .6 * fract(th * 37.)) * 47.;
    if (th < .34) { float t = abs(along - tm - across * .06 * (fract(th * 91.) - .5)) - .28 - .3 * fract(th * 17.) + (g3.r - .5) * .04; if (t < cut) { cut = t; fresh = fract(th * 53.) * 2. - 1.; } }
    if (along < 9. || L - along < 9.) cut = 1e3;
    if (cut < .3) {
      float in_ = edge(cut, px + .006);
      r.color *= mix(1., fresh > 0. ? .66 + .1 * g2.r : 1.16, in_); r.rough += in_ * (fresh > 0. ? .05 : -.02); r.lean *= 1. + .3 * in_;
      float tar = edge(abs(cut) - .018 - .014 * g3.b, px + .004) * smoothstep(.3, .45, g2.b);
      r.color = mix(r.color, vec3(.024, .023, .022), tar * .85); r.rough = mix(r.rough, .70, tar); r.lean *= 1. - .7 * tar;
    }
    // where two lanes of asphalt were rolled side by side
    float seam = abs(across - (lanes > 2.5 ? half_ - wide : .12) + (g2.b - .5) * .05);
    r.color *= 1. - .35 * edge(seam - .005, max(wt, .012)) * min(1., .02 / wt) * smoothstep(.35, .6, g2.r + .1);
  }
  cracks(r, p, px, g1, g2, g3, view);

  if (strip) {
    // how far it is to the stop line
    float z = ahead ? vEnds.y : vEnds.x, e = ahead ? L - along : along; side = ahead ? 1. : -1.;
    if (z > .5 && !(one > .5 && !ahead)) toStop = e - (z > 1.5 ? 5.4 : 1.2);
    // drops of oil where cars wait
    if (toStop < 26. && toStop > -1.) {
      vec2 oc = floor(vec2(along, across) / .55), oh = hash2(oc + rnd * 57.), oq = vec2(along, across) - (oc + .25 + .5 * hash2(oc + 7.)) * .55;
      float drop = edge(length(oq) - .015 - .10 * oh.y * oh.y * oh.y, px + .03) * step(oh.x, .55 * bell(off, .5) * smoothstep(26., 4., toStop));
      r.color *= 1. - .55 * drop; r.rough = mix(r.rough, .5, drop * .7);
      r.color *= 1. - .30 * bell(off, .55) * smoothstep(22., 2., toStop) * (.4 + g2.b);
      // and black marks where they braked late
      vec2 bh = hash2(vec2(lane + 3.1, rnd * 231. + side));
      if (bh.x < .6) skid = max(skid, bell(abs(off - (bh.y - .5) * .5) - .78, .10) * smoothstep(8. + 16. * bh.y, 2. + 8. * bh.y, toStop) * smoothstep(-1., 2., toStop) * .75);
    }
    // long marks that wander over the lanes
    for (float i = 0.; i < 2.; i++) {
      float cell = 67. + 46. * i, sc = floor(along / cell), sh = hash1(vec2(sc + 17. * i, rnd * 311.));
      if (sh > .62 || lanes < 1.5) continue;
      float t = along / cell - sc, from = (floor(fract(sh * 77.) * lanes) + .5) * wide - half_, bow = fract(sh * 131.);
      float to = across - from - wide * (bow < .5 ? -.8 : .8) * smoothstep(.1, .9, t) - .5 * sin(t * 6.28) * (bow - .5);
      skid = max(skid, max(bell(to - .76, .13), bell(to + .76, .13) * .85) * smoothstep(.02, .25, t) * smoothstep(.98, .5, t) * (.6 + .4 * fract(sh * 53.)));
    }
  }
  float turn = strip ? max(smoothstep(24., 0., along) * step(.5, vEnds.x), smoothstep(24., 0., L - along) * step(.5, vEnds.y)) : 1.;
#if DETAIL > 0
  if (turn > .01 && view < 160.) skid = max(skid, turn * max(turned(p, 26., 3., px, g3), turned(TURN * p, 17., 71., px, g3)) * smoothstep(.6, 2., d));
#endif
  skid *= smoothstep(.05, .55, g2.r * .4 + g3.b * .6);
  r.color *= 1. - .74 * min(skid, 1.); r.rough -= .16 * skid;

  // paint
  float keep = 1. - .9 * smoothstep(.56, .74, g3.b * .42 + g2.r * .34 + g1.b * .24 + (r.stone < .75 ? .05 : 0.) + .05 * track);
  vec3 white = vec3(.70, .69, .65) * (.80 + .3 * g3.b), yellow = vec3(.60, .355, .055) * (.80 + .3 * g3.b);
  vec3 dull = mix(vec3(1.), min(r.color / .1, vec3(1.2)), .22); white *= dull; yellow *= dull;
  float solid = 0., gold = 0.;
  if (strip) {
    float a0 = vEnds.x > 1.5 ? 6. : vEnds.x > .5 ? 1.6 : 0., a1 = vEnds.y > 1.5 ? 6. : vEnds.y > .5 ? 1.6 : 0.;       // lines end where the crossing begins
    if (one > .5) a0 = min(a0, 5.);
    float open_ = band(along, a0, L - a1, ws), q = mod(along, 9.);
    float dash = ws > 6. ? 1. / 3. : max(band(q, 0., 3., ws), max(band(q - 9., 0., 3., ws), 0.));
    if (big) {
      for (float i = 1.; i < 7.; i++) {
        if (i > lanes - .5) break;
        float x = across - (i * wide - half_); bool middle = one < .5 && abs(i - lanes * .5) < .1;
        if (middle) gold = max(gold, lanes > 3.5 ? max(band(x, -.25, -.10, wt), band(x, .10, .25, wt)) : band(x, -.075, .075, wt) * (toStop < 24. ? 1. : dash));
        else solid = max(solid, band(x, -.075, .075, wt) * (toStop < 24. && toStop > 0. ? 1. : dash));
      }
      gold = max(gold, max(band(across, -W + .30, -W + .45, wt), band(across, W - .45, W - .30, wt)) * (deck ? 1. : smoothstep(112., 118., texture(uMap, (vWorld.xz - uMapRect.xy) * uMapRect.z).r * 255.)));
      if (cls < 4.5 && L > 60. && toStop > 10. && toStop < 40.) {
        // arrows, twice before the stop line
        float mine = one > .5 ? lanes : max(1., floor(lanes * .5)), nth = one > .5 ? lane : ahead ? lane - (lanes - mine) : mine - 1. - lane;
        float a = 17. - toStop; if (a < -1.) a = 39. - toStop;
        float x = ((ahead ? across : -across) - (one > .5 ? (nth + .5) * wide - half_ : (nth + .5) * wide));
        if (mine > 1.5) solid = max(solid, arrow(a, x, nth < .5 ? -1. : nth > mine - 1.5 && mine > 2.5 ? 1. : 0., max(ws, wt)));
      }
    } else if (lanes > 1.5 && one < .5 && cls < 6.5 && fract(rnd * 7.31) < .6) {
      solid = band(across, -.06, .06, wt) * dash * smoothstep(.36, .56, g2.r + .25 * g1.b) * .8;                         // what is left of an old middle line
    }
    solid *= open_; gold *= open_;
    // stop lines and crossings
    if (toStop < 1e2) solid = max(solid, band(toStop, -.4, .0, ws) * band(across, one > .5 ? -W + .45 : ahead ? .12 : -W + .3, one > .5 ? W - .45 : ahead ? W - .3 : -.12, wt));
    float bars = wt > .8 ? .5 : band(mod(across + 50.25, 1.), 0., .5, wt) + band(mod(across + 50.25, 1.) - 1., 0., .5, wt);
    bars *= band(across, -W + .35, W - .35, wt);
    float zebra = max(vEnds.x > 1.5 ? band(along, .6, 4.6, ws) : 0., vEnds.y > 1.5 ? band(L - along, .6, 4.6, ws) : 0.);
    float worn = 1. - .55 * smoothstep(.40, .62, g2.b * .6 + track * .35 * ends + .1 * g1.r);
    solid = max(solid, bars * zebra * worn);
  } else {
    gold = band(d, .30, .45, max(px, .02)) * smoothstep(.55, .62, use);        // the yellow line runs on round the corner
  }
  keep *= 1. - .5 * skid;
  paint(r, bead, white, solid * keep); paint(r, bead, yellow, gold * keep);

  // ceramic studs between the dashes, that shine back at night
  if (strip && big && lanes > 1.5 && view < 90.) {
    vec2 q = vec2(mod(along - 6., 9.), 0.); float i = floor((across + half_) / wide + .5); q.y = across - (i * wide - half_);
    if (i > .5 && i < lanes - .5 && toStop > 24.) { float m = edge(length(q) - .055, px * 1.3); r.color = mix(r.color, vec3(.62, .60, .55), m); r.rough = mix(r.rough, .3, m); bead = max(bead, 3. * m); r.lean += m * vec2(.0); }
  }
  // manhole covers
  if (strip && view < 120.) {
    float mc = floor(along / 43.), mh = hash1(vec2(mc, rnd * 77.)), mk = fract(mh * 57.);
    vec2 q = vec2(along - (mc + .3 + .4 * mk) * 43., across - (floor(mk * lanes) + .5) * wide + half_ - (fract(mk * 9.) - .5) * .9);
    if (mh < .5 && abs(q.x) < 1.2 && along > 10. && L - along > 10.) {
      float rr = length(q), frame = edge(box(q, vec2(.52)) + (g3.r - .5) * .03, px + .01), lid = edge(rr - .33, px), gap = edge(abs(rr - .345) - .012, px + .004);
      r.color = mix(r.color, vec3(.17, .16, .145) * (.7 + .6 * g3.b), frame * .75); r.rough = mix(r.rough, .85, frame);
      vec2 t = abs(fract(q * 14.) - .5); float knob = smoothstep(.36, .22, max(t.x, t.y)) * smoothstep(.02, .006, px);
      r.color = mix(r.color, vec3(.085, .078, .070) * (.7 + .5 * knob) * (.8 + .4 * g3.r), lid); r.rough = mix(r.rough, .52 - .1 * knob, lid); metal = lid * .55;
      r.lean = mix(r.lean, vec2(0.), lid); r.color *= 1. - .8 * gap; r.ao *= 1. - .6 * gap;
    }
  }
  dust(r, d, use, g1, g2, g3);

  s.color = r.color; s.rough = clamp(r.rough + min(far * .02, .05), .3, 1.); s.metal = metal;
  s.normal = normalize(vec3(r.lean.x, 1., r.lean.y));
  // the kerb takes some of the sky away
  s.ao = r.ao * mix(.62, 1., smoothstep(0., .35, d));
  s.glow = r.color * thrownBack(vWorld) * bead * .5;
}
`;

export const SAND = /* glsl */`
uniform sampler2D uSand, uSandN;

struct Earth { vec3 color; float rough; vec2 lean; float ao; };

/** Open ground: sand pressed hard, small stones, tracks of cars, a few dry tufts. e: metres from the road, w: from a wall */
Earth sand(vec2 p, float e, float w, float px, vec3 g1, vec3 g2, vec3 g3) {
  Earth r; vec3 c; vec2 lean; float rough;
  lay(uSand, uSandN, p, 2.53, smoothstep(.40, .60, g2.b * .5 + g2.r * .5), ${v3(MEANS.sand)}, c, lean, rough);
  vec3 tone = mix(vec3(.310, .250, .180), vec3(.420, .350, .262), g1.r * .6 + g2.r * .4) * (.90 + .2 * g3.b);
  tone = mix(tone, vec3(.36, .31, .25), .5 * smoothstep(.55, .75, g1.b));                           // paler, stonier areas
  r.color = tone * mix(vec3(1.), c, .85); r.rough = .92; r.lean = lean * 1.15; r.ao = clamp(.5 + .5 * lum(c), .4, 1.);
#if DETAIL > 0
  // tracks: two ruts side by side that wander
  vec2 q = TURN * p; float n = floor(q.x / 31.), h = hash1(vec2(n, 5.));
  float x = q.x - (n + .5) * 31. + 5. * sin(q.y / 23. + h * 40.) + 2.4 * sin(q.y / 9.7 + h * 17.), rut = bell(abs(x) - .8, .17) * step(h, .75) * smoothstep(.35, .55, texture(uGrime, vec2(q.y / 160., h)).r);
  rut *= smoothstep(.3, .1, px); float ribs = .5 + .5 * sin(q.y * 38.);
  r.color *= 1. - .17 * rut * (.6 + .4 * ribs * smoothstep(.05, .015, px)); r.lean += TURN * vec2(0.) + vec2(.10, 0.) * rut * sign(abs(x) - .8);
  // loose stones
  vec2 id = floor(p / .37), k = hash2(id + 3.), o = p - (id + .3 + .4 * hash2(id + 11.)) * .37; float size = .008 + .035 * k.y * k.y * k.y;
  o.x *= .75 + .5 * k.y; float st = edge(length(o) - size, px) * step(k.x, .30 + .4 * smoothstep(.5, .7, g1.b)) * smoothstep(.02, .006, px);
  r.color = mix(r.color, vec3(.44, .39, .32) * (.55 + .7 * k.y), st); r.lean += st * o / size * .8;
  r.color *= 1. - .35 * edge(length(o + vec2(.004)) - size * 1.35, px + .006) * (1. - st) * step(k.x, .30) * smoothstep(.02, .006, px);
  // dry tufts
  vec2 ti = floor(p / 2.3), th = hash2(ti + 61.);
  if (th.x < .10 + .22 * smoothstep(.45, .7, g1.r) && e > 1.) {
    vec2 tq = p - (ti + .25 + .5 * hash2(ti + 5.)) * 2.3; float tr = length(tq), ta = atan(tq.y, tq.x), R = .10 + .26 * th.y;
    float blade = .5 + .5 * sin(ta * 23. + 7. * sin(ta * 5. + th.y * 40.) + tr * 9.), m = smoothstep(R, R * .25, tr + .14 * R * blade) * (.35 + .65 * blade);
    r.color = mix(r.color, mix(vec3(.17, .15, .07), vec3(.36, .30, .15), blade), m * .85); r.ao *= 1. - .3 * smoothstep(R * 1.3, 0., tr);
  }
#endif
  r.color *= mix(.72, 1., smoothstep(0., 1.6, w + (g2.r - .5))); r.ao *= mix(.55, 1., smoothstep(0., .9, w));                    // dirt and shade at the foot of walls
  return r;
}
`;

/** What grows there: r crowns of trees, g grass, as the satellite picture has it. */
export const GREEN = /* glsl */`
vec2 green(vec2 p, vec3 g2, vec3 g3) {
  if (uGreenSure.x <= 0.) return vec2(0.);
  vec2 k = (p - uGreenRect.xy) * uGreenRect.zw; if (min(k.x, k.y) < 0. || max(k.x, k.y) > 1.) return vec2(0.);
  return clamp(texture(uGreen, k).rg + .22 * (g2.r + g3.b - 1.) * step(.02, texture(uGreen, k).rg), 0., 1.) * uGreenSure.x;
}
/** Grass that is watered every night, mown in no hurry. */
Earth lawn(Earth r, float much, vec2 p, float px, vec3 g1, vec3 g2, vec3 g3) {
  float m = smoothstep(.22, .5, much); if (m <= 0.) return r;
  vec3 b = texture(uGrime, TURN * p / .43).rgb; float blade = mix(.5, b.b * .6 + g3.g * .4, smoothstep(.06, .01, px));
  vec3 c = mix(vec3(.050, .082, .020), vec3(.115, .150, .045), g2.r * .45 + g1.b * .25 + blade * .3) * (.72 + .56 * blade);
  c = mix(c, vec3(.20, .17, .085), .55 * smoothstep(.62, .82, g2.b * .6 + g1.r * .4));                    // dry places
  r.color = mix(r.color, c, m); r.rough = mix(r.rough, .96, m); r.lean = mix(r.lean, (b.rg - .5) * .5, m); r.ao = mix(r.ao, .55 + .45 * blade, m); return r;
}
/** Under trees: dark soil with fallen leaves. Beyond the last tree that stands there, the crowns themselves. */
Earth grove(Earth r, float much, vec2 p, float px, vec3 g1, vec3 g2, vec3 g3) {
  float m = smoothstep(.12, .6, much); if (m <= 0.) return r;
  float crowns = smoothstep(.78, 1., length(p - uMiddle.xy) / uGreenSure.y), tuft = g3.b * .5 + g2.g * .5;
  vec3 soil = mix(vec3(.125, .088, .055), vec3(.215, .160, .100), g2.r * .5 + g3.r * .5); soil = mix(soil, vec3(.085, .092, .034), .55 * smoothstep(.48, .68, g3.b * .5 + g2.b * .5));
  vec3 top = mix(vec3(.030, .046, .016), vec3(.082, .102, .040), tuft) * (.75 + .5 * g2.r);
  r.color = mix(r.color, mix(soil, top, crowns), m * mix(.8, .94, crowns)); r.ao *= mix(1., mix(.8, .6 + .4 * tuft, crowns), m); return r;
}
`;

/** Water and pitches. Comes after SAND. */
export const LIES = /* glsl */`
/** A line w wide at distance d from its middle. Far away it grows faint and not ragged. */
float stripe(float d, float w, float px) { return edge(abs(d) - .5 * w, max(px, .01)) * min(1., w / max(px, .01) + .05); }
/** The line round a box. */
float frame(vec2 q, vec2 h, float w, float px) { return stripe(box(q, h), w, px); }

/** The lines of a game. q: metres from the middle, along and across; h: half of its length and width. */
float lines(float game, vec2 q, vec2 h, float px) {
  vec2 a = abs(q); float l = 0.;
  if (game < 1.5) {                                                      // football: on a small pitch everything is smaller
    vec2 g = h - min(1.4, h.y * .06); float w = .12, k = min(1., g.y / 30.), r = length(q);
    l = max(frame(q, g, w, px), stripe(q.x, w, px) * step(a.y, g.y)); l = max(l, stripe(r - 9.15 * k, w, px)); l = max(l, edge(r - .16, max(px, .01)) * min(1., .3 / px));
    l = max(l, max(frame(vec2(a.x - g.x, q.y), vec2(16.5 * k, 20.15 * k), w, px), frame(vec2(a.x - g.x, q.y), vec2(5.5 * k, 9.16 * k), w, px)) * step(a.x, g.x));
    l = max(l, stripe(length(vec2(a.x - g.x + 11. * k, q.y)) - 9.15 * k, w, px) * step(a.x, g.x - 16.5 * k));
  } else if (game < 2.5) {                                               // tennis
    vec2 g = h * min(1., min(11.9 / h.x, 5.5 / h.y)); float s = g.y * .75, b = g.x * .539;
    l = max(frame(q, g, .07, px), stripe(a.y - s, .06, px) * step(a.x, g.x)); l = max(l, stripe(a.x - b, .06, px) * step(a.y, s)); l = max(l, stripe(q.y, .06, px) * step(a.x, b));
  } else if (game < 3.5) {                                               // basketball
    vec2 g = h - min(.8, h.y * .08); float k = min(1., g.y / 7.5), e = g.x - a.x;
    l = max(frame(q, g, .06, px), stripe(q.x, .06, px) * step(a.y, g.y)); l = max(l, stripe(length(q) - 1.8 * k, .06, px));
    l = max(l, frame(vec2(e, q.y), vec2(5.8, 2.45) * k, .06, px) * step(0., e)); l = max(l, stripe(length(vec2(e - 5.8 * k, q.y)) - 1.8 * k, .06, px) * step(5.8 * k, e));
    l = max(l, stripe(length(vec2(e - 1.6 * k, q.y)) - 6.75 * k, .06, px) * step(1.6 * k, e));
  } else {                                                               // volleyball, padel, handball
    vec2 g = h - .12 * h.y; l = max(frame(q, g, .06, px), stripe(q.x, .06, px) * step(a.y, g.y));
    if (game < 4.5) l = max(l, stripe(a.x - g.x / 3., .06, px) * step(a.y, g.y));
    else if (game > 5.5) l = max(l, stripe(length(vec2(g.x - a.x, q.y)) - min(6., g.y * .6), .06, px) * step(a.x, g.x));
  }
  return l;
}

/** What lies on the ground at p. wet: how much of it is water. */
Earth lies(Earth r, vec2 p, float px, vec3 g1, vec3 g2, vec3 g3, out float wet) {
  wet = 0.; if (uWetSure <= 0.) return r;
  vec2 k = (p - uWetRect.xy) * uWetRect.z; if (min(k.x, k.y) <= 0. || max(k.x, k.y) >= 1.) return r;
  vec4 c = texelFetch(uWet, ivec2(k * uWetRect.w), 0); int id = int(c.r * 255. + .5) + 256 * int(c.g * 255. + .5); if (id == 0) return r;
  highp vec4 a = texelFetch(uWetTable, ivec2(id, 0), 0), b = texelFetch(uWetTable, ivec2(id, 1), 0);
  float kind = mod(b.z, 8.), game = floor(b.z / 8.); vec3 own = vec3(mod(b.w, 256.), mod(floor(b.w / 256.), 256.), floor(b.w / 65536.)) / 255.;
  vec2 q = p - a.xy; q = vec2(q.x * a.z + q.y * a.w, q.y * a.z - q.x * a.w);
  if (kind < 1.5 || b.x <= 0.) {
    float d = b.x > 0. ? box(q, b.xy) : (texture(uWet, k).b * 255. - 128.) / 127. * 8.;      // a pool has true corners
    if (kind > .5 && kind < 1.5) {                                       // a bed where no water runs: pale gravel and dried mud
      float m = edge(d + 1.5 * (g2.r - .5), max(px, 1.5)) * uWetSure; vec3 t = mix(vec3(.30, .235, .165), vec3(.42, .36, .28), g2.r * .5 + g3.b * .5) * (.8 + .4 * g1.b);
      r.color = mix(r.color, t, m * .8); return r;
    }
    if (kind > 1.5) { float m = edge(d, max(px, .05)) * uWetSure; r.color = mix(r.color, own * .8, m); return r; }
    // a rim of concrete, and the water a hand below it
    float rim = edge(abs(d) - .22, max(px, .02)) * min(1., .5 / px) * uWetSure, in_ = edge(d + .2, max(px, .02)) * uWetSure, pool = smoothstep(.02, .12, own.b - own.r);
    vec3 deep = mix(vec3(.012, .022, .020) + own * .25, own * vec3(.55, .8, .9) + vec3(0., .02, .03), pool);
    deep *= mix(.72, 1., smoothstep(-.2, -1.6, d)) * (.94 + .12 * g1.r);
    r.color = mix(r.color, vec3(.36, .33, .29) * (.85 + .3 * g3.b), rim); r.color = mix(r.color, deep, in_ * (1. - rim));
    wet = in_ * (1. - rim);
    vec2 w = (texture(uGrime, p / 3.1 + vec2(.021, .013) * uTime).rb + texture(uGrime, TURN * p / 2.3 - vec2(.017, .024) * uTime).rb - 1.) * .035 * smoothstep(.6, .05, px);
    r.lean = mix(r.lean, w, wet); r.rough = mix(r.rough, mix(.05, .16, smoothstep(.02, .5, px)), wet); r.ao = mix(r.ao, 1., wet); return r;
  }
  float m = edge(box(q, b.xy), max(px, .03)) * uWetSure; if (m <= 0.) return r;
  vec3 t; float rough = .9; vec2 lean = vec2(0.); float ao = 1.;
  if (kind < 2.5) {                                                      // turf, rolled in lanes that the light shows
    vec3 f = texture(uGrime, TURN * p / .37).rgb; float blade = mix(.5, f.b * .7 + g3.b * .3, smoothstep(.05, .01, px)), n = max(4., floor(b.x / 3.)), lane = smoothstep(-.08, .08, sin((q.x / b.x + 1.) * n * 3.14159));
    t = mix(vec3(.030, .072, .018), vec3(.048, .100, .028), lane) * (.74 + .52 * blade) * (.88 + .24 * g1.r); t = mix(t, vec3(.13, .115, .06), .35 * smoothstep(.68, .86, g2.b * .5 + g1.b * .5));
    lean = (f.rb - .5) * .35; ao = .7 + .3 * blade; rough = .92;
  } else if (kind < 3.5) {                                               // paint on concrete
    float mean_ = dot(own, vec3(.333)); t = max(mix(vec3(mean_), own, .96), 0.) * .58 * (.90 + .20 * g2.r) * (.95 + .10 * g3.b); t = mix(t, DUST * .7, .25 * smoothstep(.55, .8, g1.r * .5 + g2.b * .5)); rough = .72; lean = (g3.rg - .5) * .02;
  } else { t = own * .52 * (.82 + .36 * g2.r) * (.9 + .2 * g3.b); rough = .95; lean = r.lean * .6; }
  float on = game > .5 ? lines(game, q, b.xy, px) * (kind > 3.5 ? .35 : .85) * (.8 + .2 * g3.r) : 0.;
  t = mix(t, vec3(.62, .62, .58), on);
  r.color = mix(r.color, t, m); r.rough = mix(r.rough, rough, m); r.lean = mix(r.lean, lean, m); r.ao = mix(r.ao, ao, m); return r;
}
`;

export const LAND = /* glsl */`
uniform sampler2D uSoil, uSoilN, uConcrete, uConcreteN;

/** Blocks of 20 x 10 cm in herringbone. -> distance to the joint in metres, and a number for the block */
vec3 herring(vec2 p) {
  vec2 q = p / .1, i = floor(q), f = q - i; float k = mod(i.x - i.y, 4.);
  vec2 a = i, b = vec2(1.);                                                     // corner and size of the block
  if (k < .5) b.x = 2.; else if (k < 1.5) { a.x -= 1.; b.x = 2.; } else if (k < 2.5) { a.y -= 1.; b.y = 2.; } else b.y = 2.;
  vec2 c = q - a, m = min(c, b - c); return vec3(min(m.x, m.y) * .1, a);
}
vec3 bond(vec2 p, vec2 size) { vec2 q = p / size; q.x += .5 * mod(floor(q.y), 2.); vec2 i = floor(q), m = min(q - i, 1. - q + i) * size; return vec3(min(m.x, m.y), i); }

void surface(inout Surface s) {
  vec2 p = vWorld.xz; vec2 fx = dFdx(p), fy = dFdy(p);
  float px = max(sqrt(length(fx) * length(fy)), .0008), far = max(length(fx), length(fy)), kind = floor(vLand.x + .5);
  vec3 g1 = texture(uGrime, p / 61. + .13).rgb, g2 = texture(uGrime, TURN * p / 9.).rgb, g3 = texture(uGrime, p / 1.7).rgb;
  vec4 map = texture(uMap, (p - uMapRect.xy) * uMapRect.z); vec2 k = fromKerb(map); float e = max(k.x, 0.), w = k.y;
  vec2 sb = p / 2.48 + .3; vec3 cc = texture(uConcrete, p / 1.2).rgb / ${v3(MEANS.concrete)}, cn = texture(uConcreteN, p / 1.2).rgb;
  vec3 sc = texture(uSoil, sb).rgb / ${v3(MEANS.soil)}, sn = texture(uSoilN, sb).rgb;
  Earth r = sand(p, e, w, px, g1, g2, g3); vec2 grown = green(p, g2, g3); r = grove(r, grown.r, p, px, g1, g2, g3); r = lawn(r, grown.g, p, px, g1, g2, g3);

  if (kind > 1.5 && kind < 2.5) {
    // planted: brown soil that is watered in lines
    Earth open_ = r;
    vec3 tone = mix(vec3(.115, .076, .047), vec3(.21, .145, .092), g2.r * .6 + g3.r * .4), c = tone * mix(vec3(1.), sc, 1.1);
    float line = abs(e - 1.1 + .12 * (g2.b - .5)), wet = bell(line, .35) * (.5 + .5 * g2.b);
    c *= 1. - .38 * wet;
    c = mix(c, vec3(.40, .35, .28) * (.6 + .8 * g3.b), smoothstep(1.5, 1.9, lum(sc)) * .8);           // gravel
    float hose = edge(line - .009, px + .003) * min(1., .02 / px); c = mix(c, vec3(.03, .028, .026), hose);
    float over = smoothstep(.5, .1, e + (g2.r - .5) * .5) * .5; c = mix(c, DUST * .9, over);
    r.color = c; r.lean = leanOf(sn) * 2.8; r.rough = mix(.95, .7, wet * .5); r.ao = clamp(.35 + .6 * lum(sc), .3, 1.) * mix(.6, 1., smoothstep(0., .3, e));
    r = lawn(r, grown.g, p, px, g1, g2, g3);
    float end = smoothstep(-3., 3., outside(p) + 14. + 12. * (g2.r - .5)); r.color = mix(r.color, open_.color, end); r.lean = mix(r.lean, open_.lean, end);
  } else {
    vec2 q = mat2(uMiddle.z, -uMiddle.w, uMiddle.w, uMiddle.z) * p;
    vec3 b = kind > 2.5 ? bond(q, vec2(.2, .1)) : herring(q);
    float h1 = hash1(b.yz + 13.), h2 = hash1(b.yz * 1.3 + 71.), gone = smoothstep(.018, .045, far);     // gone: the single block is smaller than a pixel
    h1 = mix(h1, .5, gone); h2 = mix(h2, .5, gone);
    // batches of blocks came out of the works in slightly different colours
    vec3 tone = mix(vec3(.225, .182, .146), vec3(.300, .252, .206), g1.r * .6 + g2.b * .4) * (.72 + .52 * h1) * (1. - .08 * gone); tone = mix(tone, tone * vec3(1.06, .95, .86), h2 * .8);
    tone *= .86 + .28 * g2.r;
    vec3 c = tone * mix(vec3(1.), cc, 1.0);
    float joint = min(1., .008 / px) * edge(b.x - .0028, max(px, .003)), round_ = smoothstep(.0, .009, b.x);
    float open_ = smoothstep(.35, .65, g2.b * .5 + g3.r * .5);                                       // joints full of sand, or washed out
    c = mix(c, mix(vec3(.12, .10, .08), DUST * .85, open_ * .8), joint * .9);
    vec2 lean = leanOf(cn) * 1.3 + (vec2(h1, h2) - .5) * .035;
    c *= mix(1., .80 + .2 * round_, 1. - smoothstep(.002, .012, px));
    c *= 1. - .35 * smoothstep(.72, .80, h2) * smoothstep(.55, .75, g2.r) * (1. - gone);              // stained ones
    float ao = clamp(1. - .45 * joint, 0., 1.);
    // sunk places hold dirt
    float low = smoothstep(.62, .80, g1.b * .5 + g2.r * .5); c = mix(c, c * vec3(.72, .69, .65), low);
    c *= 1. - .30 * smoothstep(.66, .80, g2.b) * smoothstep(.4, .7, g3.r);
    // sand blown over it: along the walls, along the kerb and in flat fans
    float over = max(.85 * smoothstep(.6, 0., w + (g2.r - .35) * 1.4), .7 * smoothstep(.70, .90, g1.r * .45 + g2.r * .55 + .10 * (g3.b - .5)));
    // away from kerbs and walls the paving ends, and at the end of the plan sand takes over. The rule of plan.js, with a ragged edge
    if (kind < 1.5) over = max(over, smoothstep(-.7, .7, min(min(e - 3., e + w - 7.), w - 1.5) + 2.6 * (g2.r - .5) + 1.2 * (g3.b - .5)));
    over = max(over, smoothstep(-3., 3., outside(p) + 14. + 12. * (g2.r - .5)));
    over = max(over, 1.4 * smoothstep(1.2, 2.2, e) * max(smoothstep(.3, .55, grown.g), smoothstep(.35, .7, grown.r)));          // where something grows nobody laid stones
    over = clamp(over * (.7 + .3 * open_ * (1. - round_) + .5 * (g3.b - .5)), 0., 1.);
    r.color = mix(c * mix(.75, 1., smoothstep(0., .9, w)), r.color, over); r.lean = mix(lean, r.lean, over); r.rough = mix(.84, .93, over);
    r.ao = mix(ao, r.ao, over) * mix(.6, 1., smoothstep(0., .7, w));
    // a town square: pale slabs in fields with darker bands between them, swept every day
    float laid = smoothstep(.90, .97, map.b), court = smoothstep(.79, .85, map.b) * (1. - laid);
    if (court > 0.) {                                                                              // the asphalt of a petrol station, with oil where the cars stand
      float oil = smoothstep(.60, .80, g3.r * .55 + g2.b * .45), blown = clamp(.10 + .30 * smoothstep(.60, .85, g2.r * .6 + g1.b * .4) + .5 * smoothstep(.8, 0., w + (g3.b - .5)), 0., 1.);
      vec3 c = mix(vec3(.072, .068, .064), vec3(.098, .092, .085), g1.r * .7 + g2.r * .3) * mix(vec3(1.), sc, .55) * (.90 + .20 * g3.b) * (1. - .45 * oil);
      r.color = mix(r.color, mix(c, DUST * .75, blown), court); r.rough = mix(r.rough, mix(.88, .55, oil * .7), court); r.lean = mix(r.lean, leanOf(sn) * 1.1, court); r.ao = mix(r.ao, mix(.7, 1., smoothstep(0., .7, w)), court);
    }
    if (laid > 0.) {
      vec2 t = abs(fract(p / 6.) - .5) * 6.; float band_ = 1. - edge(max(t.x, t.y) - 2.7, px); vec3 a = bond(p, vec2(1.2, .6)); float n1 = mix(hash1(a.yz + 5.), .5, smoothstep(.1, .4, far));
      vec3 stone = mix(vec3(.50, .475, .43), vec3(.30, .265, .225), band_ * (1. - smoothstep(1.5, 6., px))) * (.90 + .14 * n1 + .10 * (g1.r - .5) + .08 * (g2.b - .5)) * mix(vec3(1.), cc, .25);
      stone *= 1. - .35 * edge(a.x - .003, max(px, .003)) * min(1., .010 / px);
      r.color = mix(r.color, stone * mix(.8, 1., smoothstep(0., .7, w)), laid); r.rough = mix(r.rough, .55, laid); r.lean = mix(r.lean, vec2(0.), laid); r.ao = mix(r.ao, mix(.7, 1., smoothstep(0., .7, w)), laid);
      s.glow = r.color * vec3(1., .86, .68) * .13 * laid * uNight;                                    // lamps on the masts
    }
  }
  // a pond or a pitch lies on all of that, but never on the kerb
  float wet; Earth on = lies(r, p, px, g1, g2, g3, wet); float off = smoothstep(.35, .5, e);
  r.color = mix(r.color, on.color, off); r.lean = mix(r.lean, on.lean, off); r.rough = mix(r.rough, on.rough, off); r.ao = mix(r.ao, on.ao, off);
  // earth and sand at the back of the kerb
  s.color = r.color; s.rough = r.rough; s.ao = r.ao; s.normal = normalize(vec3(r.lean.x, 1., r.lean.y));
}
`;

/** Beyond the plan: sand to the horizon, with the roads as grey bands in it, and the outlines of houses too far away to be drawn (footprints.js). */
export const FAR = /* glsl */`
void surface(inout Surface s) {
  vec2 p = vWorld.xz; vec2 fx = dFdx(p), fy = dFdy(p); float px = max(sqrt(length(fx) * length(fy)), .0008);
  vec3 g1 = texture(uGrime, p / 61. + .13).rgb, g2 = texture(uGrime, TURN * p / 9.).rgb, g3 = texture(uGrime, p / 1.7).rgb, g0 = texture(uGrime, TURN * p / 730.).rgb;
  vec2 q = (p - uFarRect.xy) * uFarRect.z; float in_ = step(max(abs(q.x - .5), abs(q.y - .5)), .498), d = mix(16., (texture(uFar, q).r * 255. - 128.) / 8., in_);
  Earth r = sand(p, 9., 9., px, g1, g2, g3); vec2 grown = green(p, g2, g3);
  r.color *= mix(1., .82 + .36 * g0.r, smoothstep(120., 400., length(p - uMiddle.xy)));
  r = grove(r, grown.r, p, px, g1, g2, g3); r = lawn(r, grown.g, p, px, g1, g2, g3); float wet; r = lies(r, p, px, g1, g2, g3, wet);
  vec2 k = (p - uFeetRect.xy) * uFeetRect.z; vec4 f = texture(uFeet, k);
  r.color = mix(r.color, pow(f.rgb / max(f.a, .01), vec3(2.2)), .9 * f.a * uFeetRect.w * (1. - smoothstep(.38, .5, length(k - .5))));
  Road a = asphalt(p, .3, 0., .5, 4., px, g1, g2, g3); dust(a, max(-d, 0.) + .4, .5, g1, g2, g3);
  float w = max(px, .05), on = edge(d, w), rim = band(d, 0., .3, w);
  s.color = mix(mix(r.color, vec3(.33, .30, .26), rim), a.color, on); s.rough = mix(r.rough, a.rough, on); s.ao = mix(r.ao, a.ao, on);
  vec2 lean = mix(r.lean, a.lean, on); s.normal = normalize(vec3(lean.x, 1., lean.y));
}
`;

export const KERB = /* glsl */`
uniform sampler2D uConcrete, uConcreteN;
void surface(inout Surface s) {
  float along = vKerb.x, h = vKerb.z; float top = smoothstep(.4, .9, s.normal.y); vec2 uv = (s.normal.y > .7 ? vWorld.xz : vec2(along, h * .15)) / 1.1;
  vec3 c = texture(uConcrete, uv).rgb / ${v3(MEANS.concrete)}, n = texture(uConcreteN, uv).rgb;
  float ws = max(length(vec2(dFdx(along), dFdy(along))), .002), id = floor(along), f = along - id;
  vec3 g = texture(uGrime, uv * .6).rgb, g2 = texture(uGrime, vWorld.xz / 9.).rgb;
  float r = hash1(vec2(id, 3.)), gap = max(edge(min(f, 1. - f) - .005, ws) * min(1., .015 / ws), 0.);
  vec3 bare = mix(vec3(.31, .285, .245), vec3(.41, .385, .335), r * .5 + g2.r * .5) * mix(vec3(1.), c, 1.1), col = bare;
  float rough = .86;
  if (vKerb.y > .5) {
    // a metre yellow, a metre black, by hand and long ago
    float w2 = ws + .012, m = mod(along + .02 * (g.r - .5), 2.), y = clamp(band(m, 0., 1., w2) + band(m - 2., 0., 1., w2), 0., 1.); if (ws > 1.5) y = .5;
    vec3 coat = mix(vec3(.030, .029, .028), vec3(.66, .40, .045), y) * (.82 + .36 * g.b);
    float keep = 1. - smoothstep(.54, .66, g.b * .45 + g.r * .25 + g2.b * .2 + .10 * (1. - abs(2. * h - 1.2)) + .02 * lum(c));
    col = mix(bare * .9, coat, keep * .94); rough = mix(.86, .60, keep);
  }
  // scuffs of tyres on the face, dirt at the foot, chipped corners
  float scuff = (1. - top) * smoothstep(.52, .72, texture(uGrime, vec2(along / 5.3, h * .06 + .7)).b) * smoothstep(.95, .5, h) * smoothstep(.1, .3, h);
  col = mix(col, vec3(.04, .038, .036), scuff * .55);
  float dirt = (1. - top) * smoothstep(.55, .0, h + (g.r - .5) * .5); col = mix(col, DUST * .55, dirt * .75);
  col = mix(col, DUST * .9, top * .35 * smoothstep(.45, .75, g2.r));
  float chip = smoothstep(.70, .76, g.b) * smoothstep(.15, .5, s.normal.y) * smoothstep(.98, .7, s.normal.y); col = mix(col, vec3(.40, .37, .31), chip * .8);
  col *= 1. - .75 * gap;
  s.color = col; s.rough = rough; s.ao = (1. - .6 * gap) * mix(.55, 1., mix(smoothstep(0., .6, h), 1., top));
  s.normal = bumped(s.normal, vWorld, uv, vec3((n.rg * 2. - 1.) * 1.6, 1.));
}
`;

/** Speed humps and the yellow blocks with knobs before crossings. */
export const EXTRA = /* glsl */`
uniform sampler2D uConcrete, uConcreteN;
void surface(inout Surface s) {
  vec2 p = vWorld.xz; vec2 fx = dFdx(p), fy = dFdy(p); float px = max(sqrt(length(fx) * length(fy)), .0008);
  vec3 g1 = texture(uGrime, p / 61. + .13).rgb, g2 = texture(uGrime, TURN * p / 9.).rgb, g3 = texture(uGrime, p / 1.7).rgb, cc = texture(uConcrete, p / 1.2).rgb / ${v3(MEANS.concrete)};
  vec2 cl = leanOf(texture(uConcreteN, p / 1.2).rgb); float a = vPart.x, x = vPart.y, half_ = vPart.w;
  float wa = max(length(vec2(dFdx(a), dFdy(a))), .003), wx = max(length(vec2(dFdx(x), dFdy(x))), .003);
  if (vPart.z < .5) {
    float track = bell(abs(abs(x) - half_ * .5) - .8, .4);
    Road r = asphalt(p, track, 0., .5, 4., px, g1, g2, g3);
    // slanted bars: white, bare, yellow, bare
    float q = mod(x + a * .42 + 60., 2.4), w = wx + .42 * wa, in_ = band(a, -1.5, 1.5, wa) * edge(abs(x) - half_ + .25, wx);
    float white = band(q, 0., .75, w), gold = band(q, 1.2, 1.95, w), keep = 1. - .85 * smoothstep(.50, .70, g3.b * .4 + g2.r * .3 + track * .22 + (r.stone < .75 ? .05 : 0.));
    if (w > 1.2) white = gold = .31;
    vec3 c = r.color; c = mix(c, vec3(.70, .69, .65) * (.8 + .3 * g3.b), white * in_ * keep); c = mix(c, vec3(.60, .355, .055) * (.8 + .3 * g3.b), gold * in_ * keep);
    float on = (white + gold) * in_ * keep; r.color = c; r.lean *= 1. - .5 * on; r.rough = mix(r.rough, .62, on);
    dust(r, half_ - abs(x) + .25, .5, g1, g2, g3);
    float foot = smoothstep(.0, .12, 1.75 - abs(a)); r.color *= mix(.7, 1., foot);
    s.color = r.color; s.rough = r.rough; s.ao = r.ao; s.normal = normalize(s.normal + vec3(r.lean.x, 0., r.lean.y)); s.glow = c * thrownBack(vWorld) * on * .5;
  } else {
    // 30 cm blocks with 5 x 5 knobs
    vec2 q = vec2(a, x) / .3, f = fract(q), id = floor(q), k = fract(f * 5.) - .5; float near = smoothstep(.012, .004, px), r = length(k);
    float joint = edge(min(min(f.x, 1. - f.x), min(f.y, 1. - f.y)) * .3 - .003, px + .002) * min(1., .01 / px), knob = smoothstep(.36, .24, r) * near;
    vec3 c = vec3(.58, .40, .13) * (.8 + .35 * hash1(id + 5.)) * mix(vec3(1.), cc, .9); c = mix(c, DUST, .35 * smoothstep(.35, .7, g2.r) + .25 * (1. - knob) * near * g3.b);
    c *= 1. - .6 * joint; s.color = c; s.rough = .8; s.ao = 1. - .25 * near * (1. - knob) - .3 * joint;
    s.normal = normalize(s.normal + vec3(cl.x, 0., cl.y));
  }
}
`;

/** Concrete with a height of its own: walls beside a ramp, bridges and their pillars, tunnels. aWall: along, up, what it is (STUFF in decks.js), a number */
export const WALL = /* glsl */`
uniform sampler2D uConcrete, uConcreteN;
void surface(inout Surface s) {
  float along = vWall.x, up = vWall.y, kind = floor(vWall.z + .5), rnd = vWall.w; vec2 uv = kind < 2.5 && abs(s.normal.y) < .5 ? vec2(along, up) : vWorld.xz;
  float ws = max(length(vec2(dFdx(along), dFdy(along))), .003), wt = max(length(vec2(dFdx(up), dFdy(up))), .003);
  vec3 c = texture(uConcrete, uv / 2.3).rgb / ${v3(MEANS.concrete)}, n = texture(uConcreteN, uv / 2.3).rgb, g = texture(uGrime, uv / 7.).rgb, g2 = texture(uGrime, uv / 31. + rnd).rgb;
  vec3 col = mix(vec3(.33, .305, .262), vec3(.43, .405, .352), g2.r * .6 + fract(rnd * 7.) * .4) * mix(vec3(1.), c, .8); float rough = .88, ao = 1.;
  float streak = smoothstep(.50, .80, texture(uGrime, vec2(along / 2.1, up / 37. + rnd)).b);
  if (kind < .5) {                                                  // walls: cast in lengths of 5 m, darker where water ran down
    float f = abs(fract(along / 5.) - .5) * 5., gap = edge(2.5 - f - .012, ws) * min(1., .024 / ws);
    col *= 1. - .30 * streak * smoothstep(.0, .5, abs(up)); col = mix(col, DUST * .8, .55 * smoothstep(.35, .0, up + (g.r - .5) * .3) * step(0., up)); col *= 1. - .6 * gap;
    ao = mix(.7, 1., smoothstep(-.0, .4, abs(up)));
  } else if (kind < 1.5) {                                          // the underside of a bridge
    float f = abs(fract(along / 12.) - .5) * 12., gap = edge(6. - f - .02, ws) * min(1., .04 / ws); col *= (.80 + .2 * g.r) * (1. - .5 * gap); ao = .55;
  } else if (kind < 2.5) { col *= 1. - .25 * streak; ao = .85; }
  else if (kind < 3.5) {                                            // the inside of a tunnel: pale panels, black near the road
    vec2 t = abs(fract(vec2(along / 1.5, up / 1.2)) - .5); float gap = max(edge(.75 - t.x * 1.5 - .006, ws), edge(.6 - t.y * 1.2 - .006, wt)) * min(1., .012 / max(ws, wt));
    col = up > 8. ? col * .55 : mix(vec3(.62, .60, .54) * (.85 + .2 * g.r), vec3(.10), .7 * smoothstep(1.2, .1, up + g.b * .5)); col *= 1. - .5 * gap; rough = .5; ao = .5;
    s.glow = col * vec3(1., .90, .74) * mix(.55, .22, uNight);      // lit day and night
  } else if (kind < 4.5) { float lamp = band(mod(along, 9.), 0., 2.4, ws); col = vec3(.3); s.glow = vec3(1., .88, .70) * lamp * mix(5., 2.2, uNight); }
  else if (kind < 5.5) { col = vec3(.60, .585, .55) * (.9 + .15 * g.r) * (1. - .12 * streak); rough = .7; s.glow = col * vec3(1., .86, .66) * mix(.75, .28, smoothstep(0., 85., up)) * step(0., up) * uNight; }      // a tower in floodlight
  else { col = vec3(.62, .61, .58); rough = .45; s.glow = col * vec3(1., .88, .70) * .10 * uNight; }
  s.color = col; s.rough = rough; s.ao = ao;
  if (kind < 2.5) s.normal = bumped(s.normal, vWorld, uv / 2.3, vec3((n.rg * 2. - 1.) * .9, 1.));
}
`;
