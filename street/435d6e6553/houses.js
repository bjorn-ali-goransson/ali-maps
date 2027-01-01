/**
 * Houses, step two: one mesh for each file of solids, one material for all of it.
 * houses_build.js makes the triangles; the shader below paints windows with
 * depth, stone, plaster, gates and lit rooms from a few numbers for each wall.
 *
 *   const houses = await create(stage)
 *   const tile = await houses.add(json, {lines, simple})   -> {mesh, trees, lamps, fronts, remove()}
 *   houses.clear()
 *   houses.trees    [{k, x, z, s, high}]             places for the plants
 *   houses.floods   [{x, y, z, ring}]                squares under floodlights at night: ring counts from x, z
 *   houses.lamps    [{x, y, z}]                      lamps by gates and doors; those under the roof of a petrol station have `high` and light the ground
 */
import { buildHouses } from './houses_build.js';
import { crop } from './land.js';

const UNIFORMS = /* glsl */`
uniform vec2 uReach;            // metres where detail begins to go, and where it is gone
uniform vec2 uClock;            // how far the short and the long hand have turned
uniform sampler2D uStoneC, uStoneN, uPlasterN, uScreedC, uScreedN;
// How much of the sun reaches this spot, for shade inside a window or a gate that no shadow map can hold.
float gOpen = 1.;
`;

const SHAPE = /* glsl */`
void shape(inout vec3 p, inout vec3 n) {
  vAt = aAt; vPanel = aPanel * .0125 - 100.; vLook = aLook; vGrid = aGrid; vDoorA = aDoorA * .01; vDoorB = aDoorB * .01; vTint = aTint.rgb; vTone = aTone; vLit = aTint.a;
}`;

const SURFACE = /* glsl */`
vec3 T, U, N, gRay, gSun;      // along the wall, up, out of the wall; the view and the sun seen from the wall (x along, y up, z in / out)
vec2 gPx, gDx, gDy;            // metres one pixel covers, and how the wall's metres change from pixel to pixel
float gNear;                   // 1 close by, 0 where detail would be lost anyway

struct Skin { vec3 c; vec2 n; float r; };

/** How much of a pixel w wide is covered by a line lw wide whose middle is d away, and which comes back every p metres. */
float seam(float d, float lw, float w, float p) {
  w = max(w, 1e-4);
  float c = max(min(d + .5 * w, .5 * lw) - max(d - .5 * w, -.5 * lw), 0.) / w;
  return mix(c, lw / p, smoothstep(.4 * p, 1.1 * p, w));
}
float fromSeam(float x, float p) { return abs(fract(x / p - .5) - .5) * p; }           // metres to the nearest multiple of p
float over(float x, float w) { return clamp(x / max(w, 1e-4) + .5, 0., 1.); }          // a soft step at 0
float inBox(vec2 p, vec2 h, vec2 w) { vec2 q = (h - abs(p)) / max(w, vec2(1e-4)) + .5; return clamp(q.x, 0., 1.) * clamp(q.y, 0., 1.); }
int columnAt(float cols, float i) { return (int(cols + .5) >> (3 * (int(i) % 8))) & 7; }

/** Blocks of stone, b metres each. Every block shows another piece of the picture, so nothing repeats. */
Skin stone(vec2 p, vec2 b, vec3 tint, float seed, float joint) {
  float row = floor(p.y / b.y);
  vec2 q = vec2(p.x / b.x + .5 * mod(row, 2.), p.y / b.y), id = floor(q), f = q - id, h = hash2(id + seed * 57.);
  float k = hash1(id * 1.7 + seed * 91.);
  Skin s;
  s.c = tint * (1. + (h.x - .5) * .13) * (1. + vec3(.025, 0., -.045) * (h.y - .5) * 2.);
  s.n = vec2(0.); s.r = .72;
  if (gNear > 0.) {
    vec2 uv = (floor(h * 6.) + vec2(k < .5 ? f.x : 1. - f.x, .5 * floor(fract(k * 8.) * 2.) + .5 * (1. - f.y)) * .9 + .05) / 6., g = vec2(.9, .45) / 6. / b;
    vec3 c = textureGrad(uStoneC, uv, gDx * g, gDy * g).rgb / vec3(.4387, .3514, .2673);
    vec3 n = textureGrad(uStoneN, uv, gDx * g, gDy * g).rgb;
    s.c *= mix(vec3(1.), mix(vec3(dot(c, vec3(.333))), c, .7), gNear * .55);
    s.n = (n.xy * 2. - 1.) * vec2(k < .5 ? 1. : -1., 1.) * .7 * gNear;
    s.r = mix(.72, .45 + .5 * n.b, gNear);
    vec2 e = (f - .5) * b, m = .5 * b - abs(e);                                       // edges a little rounded, blocks not quite in line
    s.n += sign(e) * exp(-m * 260.) * .55 * clamp(.012 / max(gPx.x, gPx.y), 0., 1.) * gNear;
    s.n += (h - .5) * .025;
  }
  vec2 d = vec2(fromSeam(q.x, 1.) * b.x, fromSeam(q.y, 1.) * b.y);
  s.c *= 1. - .62 * joint * max(seam(d.x, .007, gPx.x, b.x), seam(d.y, .007, gPx.y, b.y));
  return s;
}

Skin plaster(vec2 p, vec3 tint, float seed) {
  Skin s; s.c = tint; s.n = vec2(0.); s.r = .86;
  s.c *= .93 + .14 * noise(p * vec2(.35, .22) + seed * 71.);
  if (gNear > 0.) {
    vec2 a = p * .5, b = p.yx * .19 + seed;
    vec3 n = textureGrad(uPlasterN, a, gDx * .5, gDy * .5).rgb, m = textureGrad(uPlasterN, b, gDx.yx * .19, gDy.yx * .19).rgb;
    s.n = ((n.xy * 2. - 1.) * .32 + (m.yx * 2. - 1.) * .2) * gNear;
    float d = textureGrad(uScreedC, p * .17 + seed, gDx * .17, gDy * .17).r / .482;
    s.c *= mix(1., .55 + .45 * d, .5 * gNear);
  }
  return s;
}

Skin metal(vec2 p, vec3 tint, float seed) {
  Skin s; s.c = tint * (.9 + .2 * noise(p * vec2(1.3, .8) + seed * 31.)); s.n = vec2(0.); s.r = .42 + .12 * noise(p * 6.);
  return s;
}

/** Dust from the ground, rain that ran down from the top. y above the ground. */
void weather(inout Skin k, vec2 p, float top, float seed) {
  float y = p.y - .15, b = noise(vec2(p.x * 1.3 + seed * 40., p.y * 2.));
  k.c = mix(k.c, vec3(.34, .26, .175), .42 * smoothstep(.75, 0., y - b * .35));
  float run = noise(vec2(p.x * 5. + seed * 17., p.y * .35)) * noise(vec2(p.x * 17., p.y * .8 + seed * 5.));
  k.c *= 1. - .34 * run * smoothstep(1.5 * b + .5, 0., top - p.y) - .05 * run;
}

vec3 lampGlow(vec2 d) {                                                                // a small lamp on the wall lights the wall below and above it
  float r2 = dot(d, d) + .02, cone = .35 + .65 * smoothstep(.15, .85, abs(d.y) / sqrt(r2));
  return vec3(1., .7, .4) * uNight * cone * (d.y < 0. ? 1. : .55) * .2 / (.05 + r2 * 1.7) * smoothstep(3.2, .4, sqrt(r2));
}

/** What a pane shows from outside: the sky, or the lit row of houses across the street, over what is behind it. */
void glass(inout Surface s, vec2 tilt) {
  vec3 n = normalize(N + T * tilt.x + U * tilt.y), v = normalize(cameraPosition - vWorld), r = reflect(-v, n);
  float a = atan(r.x, r.z) * 7., line = .08 + .15 * hash1(vec2(floor(a), 3.)) + .04 * step(.6, fract(a)), w = .012 + fwidth(r.y);
  vec3 far = vec3(.4, .32, .23) * (skyLight(-N) * .8 + uSunColor * max(-gSun.z, 0.) * .7) * (.75 + .35 * hash1(vec2(floor(a), 9.)) - .3 * step(.62, fract(a * 3.)) * step(.35, fract(r.y * 22.)));
  far = mix(far * .6, mirrored(normalize(vec3(r.x, max(r.y, .02), r.z)), .02), smoothstep(line - w, line + w, r.y));
  float f = .11 + .89 * pow(1. - clamp(dot(n, v), 0., 1.), 5.);
  s.glow += far * f * mix(.55, 1., s.ao) + s.color * skyLight(N) * s.ao * (1. - f);
  s.normal = n; s.rough = .05; s.metal = 0.; s.clear = 0.; s.ao = 0.;
}

/** The daylight that a room gives back, or its lamps at night. q metres from the middle of the pane, h half its size. */
void room(inout Surface s, vec2 q, vec2 h, vec2 id, float lots, float back) {
  float a = hash1(id * 3.1 + 7.), b = hash1(id * 5.7 + 1.3), c = hash1(id * 2.3 + 11.7);
  vec2 far = q + gRay.xy / gRay.z * back;
  float gap = a < .42 ? 0. : a < .78 ? .42 + .3 * b : 1., x = abs(far.x) / h.x, cloth = over(x - gap, gPx.x * 2. / h.x + .01);
  float fold = .5 + .5 * sin(far.x * 46. + 2.5 * sin(far.x * 9. + b * 9.));
  fold = mix(.5, fold, clamp(.05 / gPx.x, 0., 1.));
  vec3 drape = mix(vec3(.62, .58, .5), vec3(.4, .33, .25), step(.6, b)) * (.62 + .38 * fold);
  float deep = clamp((far.y + h.y) / (2. * h.y), 0., 1.);
  s.color = mix(vec3(.02, .018, .016) * (.5 + deep), drape * .3, cloth);
  if (uNight > 0. && c < lots * smoothstep(0., .5, uNight)) {
    vec3 warm = b < .72 ? vec3(1., .62, .3) : b < .86 ? vec3(1., .8, .56) : vec3(.62, .82, 1.);
    float inside = (.3 + .9 * deep * deep) * (.8 + .2 * step(.5, fract(far.x * .7 + a * 5.)));
    s.glow = warm * (.35 + .75 * hash1(id + 4.4)) * mix(inside, .62 * (.55 + .45 * fold) * (.7 + .3 * deep), cloth) * min(uNight * 1.3, 1.);
  }
}

/** The side of a hole in the wall, d deep, h half its size, looked at through p. Returns false where the back is seen instead (at q). */
bool reveal(inout Surface s, vec2 p, vec2 h, float d, vec3 tint, out vec2 q) {
  q = p + gRay.xy / gRay.z * d;
  vec2 over = abs(q) - h; vec3 at;
  bool side = max(over.x, over.y) > 0.;
  if (side) {
    vec2 g = mix(vec2(1e-5), gRay.xy, step(vec2(1e-5), abs(gRay.xy))), t = (sign(g) * h - p) / g;
    if (t.x < t.y) { s.normal = -sign(g.x) * T; at = vec3(p + gRay.xy * t.x, gRay.z * t.x); } else { s.normal = -sign(g.y) * U; at = vec3(p + gRay.xy * t.y, gRay.z * t.y); }
    s.color = tint; s.rough = .85; s.ao *= mix(.85, .5, at.z / d);
  } else at = vec3(q, d);
  if (gSun.z > .02) { vec2 e = at.xy + gSun.xy / gSun.z * at.z; gOpen = inBox(e, h, gPx + .012 + at.z * .03); } else gOpen = side ? 1. : 0.;
  return side;
}

/** A window of the given sort. p from its middle, h half its size. */
void window(inout Surface s, vec2 p, vec2 h, int sort, vec2 id, vec3 wall, float lots) {
  float deep = .22 * gNear + .001, z = hash1(id * 1.9 + 23.), y = hash1(id * 4.1 + 3.); vec2 q;
  vec3 frame = vTone.x > .2 || y < 2. ? vec3(.024, .022, .021) : vTone;
  bool louvre = sort == 3 && fract(vLook.z * 7.3) < .45, bars = sort == 7;
  // a metal screen in front of it, flush with the wall
  if (louvre) {
    float w = .045, step1 = .125, d = fromSeam(p.x, step1), c = seam(d, w, gPx.x, step1);
    float side = gRay.x / gRay.z * .05; c = max(c, .8 * seam(fromSeam(p.x + side, step1), w, gPx.x, step1));
    c = max(c, max(over(abs(p.x) - h.x + .04, gPx.x), over(abs(p.y) - h.y + .04, gPx.y)));
    if (c > .5 || gPx.x > .06) { s.color = mix(vec3(.02), vTone.x > .2 ? vec3(.1, .062, .038) : vTone * 1.2, clamp(c + .15, 0., 1.)); s.rough = .45; s.metal = .5; s.normal = normalize(N + T * (fract(p.x / step1) - .5) * .5 * step(gPx.x, .03)); if (c > .5) return; }
  }
  if (bars && p.y < -h.y + 1.) {
    float r = max(seam(abs(p.y + h.y - .98), .05, gPx.y, 9.), max(seam(fromSeam(p.x, .11), .016, gPx.x, .11), seam(abs(p.y + h.y - .1), .03, gPx.y, 9.)));
    if (r > .5) { s.color = vec3(.03, .028, .026); s.rough = .4; s.metal = .6; return; }
  }
  if (reveal(s, p, h, deep, wall * .96, q)) return;
  // outside roller shutter, drawn down some way
  float down = z < .16 ? 1. : z < .34 ? .25 + .4 * y : 0.; if (sort == 5 || sort == 6 || louvre || lots < .3 || lots > .8) down = 0.;   // no shutters at a school or a mosque
  vec2 r = p + gRay.xy / gRay.z * deep * .5;
  if (down > 0. && r.y > h.y - 2. * h.y * down) {
    float k = fract(r.y / .055), f = smoothstep(.5, .15, gPx.y / .055);
    s.color = mix(vec3(.5, .46, .39), vec3(.2, .17, .14), step(.72, fract(vLook.z * 5.7))) * mix(.8, .55 + .5 * smoothstep(0., .3, k), f); s.rough = .5;
    s.normal = normalize(N + U * (k - .45) * .5 * f); s.ao *= .8; return;
  }
  // frame, posts between the panes, a rail
  float n = sort == 1 ? 3. : sort == 2 || sort == 7 ? 2. : 1., pane = 2. * h.x / n, fr = .055;
  float ex = min(h.x - abs(q.x), n > 1.5 ? fromSeam(q.x + h.x, pane) + .012 : 9.), ey = h.y - abs(q.y);
  float rail = h.y > .95 && sort != 6 ? abs(q.y - h.y + .58) + .025 : sort == 6 ? fromSeam(q.y + h.y, vGrid.w * .5) + .02 : 9.;
  float f = clamp((max(over(fr - ex, gPx.x), max(over(fr - ey, gPx.y), over(fr - rail, gPx.y)))), 0., 1.);
  if (f > .5) { s.color = frame; s.rough = .38; s.metal = .3; s.ao *= .85; s.normal = normalize(N + T * clamp((ex - fr * .5) * 10., -.3, .3) * gNear); return; }
  vec2 pid = vec2(floor((q.x + h.x) / pane), sort == 6 ? floor((q.y + h.y) / vGrid.w) : 0.);
  room(s, q, h, id + (sort == 6 ? pid.yy : vec2(0.)), lots, .14);
  glass(s, (hash2(id * 7. + pid) - .5) * .022);
  s.color = mix(s.color, frame, f); s.glow *= 1. - f; s.ao = f * .6;
}

/** Leaves of a metal gate. q from the middle of the gate. */
void leaves(inout Surface s, vec2 q, vec2 h, vec3 tint, float seed, bool two) {
  Skin k = metal(q, tint, seed); s.color = k.c; s.rough = k.r; s.metal = .55; s.normal = N;
  float x = two ? h.x - abs(abs(q.x) - 0.) : h.x - abs(q.x), y = h.y - abs(q.y), way = fract(seed * 13.7), lw = two ? h.x : 2. * h.x;
  float inner = two ? min(abs(q.x), h.x - abs(q.x)) : h.x - abs(q.x), border = min(inner, y);
  float edge = seam(abs(border - .09), .012, max(gPx.x, gPx.y), 9.), gap = two ? seam(abs(q.x), .016, gPx.x, 9.) : 0.;
  float field = over(border - .095, max(gPx.x, gPx.y)), dark = 0.; vec2 nn = vec2(0.);
  if (way < .3) { float d = fract(q.x / .1); dark = seam(fromSeam(q.x, .1), .014, gPx.x, .1); nn.x = (smoothstep(.0, .2, d) - smoothstep(.8, 1., d) - .5) * 0.; }
  else if (way < .55) dark = seam(fromSeam(q.y, .14), .016, gPx.y, .14);
  else if (way < .8) {                                                                  // panels with a cut pattern in the upper part
    vec2 g = vec2(inner - .09, q.y + h.y - .09) / vec2(lw - .18, 2. * h.y - .18); float up = over(q.y - h.y * .15, gPx.y);
    vec2 c = abs(fract(vec2(q.x, q.y) / .3) - .5); float star = min(min(abs(c.x + c.y - .5) * .707, abs(max(c.x, c.y) - .3)), min(max(c.x, c.y) + .02, .5 - max(c.x, c.y))) - .035;
    dark = mix(seam(abs(q.y + h.y * .1), .03, gPx.y, 9.) + seam(abs(q.y + h.y * .55), .014, gPx.y, 9.), mix(over(star * .3, gPx.x), .55, smoothstep(.04, .13, gPx.x)), up);
  } else { vec2 c = vec2(fromSeam(inner, lw * .5), fromSeam(q.y + h.y, h.y * .667)); dark = max(seam(c.x, .02, gPx.x, 9.), seam(c.y, .02, gPx.y, 9.)); }
  s.color *= 1. - .8 * clamp(max(dark * field, max(edge, gap)), 0., 1.);
  s.color = mix(s.color, vec3(.3, .23, .16), .3 * smoothstep(.6, 0., q.y + h.y));
  float grip = inBox(vec2(two ? abs(q.x) - .1 : q.x - h.x + .16, q.y + h.y - 1.05), vec2(.014, two ? .28 : .1), gPx);
  s.color = mix(s.color, vec3(.6, .58, .54), grip); s.metal = mix(s.metal, 1., grip); s.rough = mix(s.rough, .25, grip);
}

/** An opening on the ground floor. Returns true if this spot belongs to it. */
bool door(inout Surface s, vec4 d, vec2 p, vec3 wall, float seed) {
  int sort = int(d.w + .5); if (sort == 0) return false;
  float low = vPanel.z > 1. ? vPanel.z : .12, high = d.z; vec2 h = vec2(d.y, .5 * (high - low)), c = vec2(d.x, .5 * (high + low)), a = p - c;
  if (abs(a.x) > h.x || abs(a.y) > h.y) return false;
  float deep = (sort == 1 ? .4 : sort == 2 ? .22 : .13) * gNear + .001; vec2 q;
  if (reveal(s, a, h, deep, wall * .94, q)) return true;
  vec3 tint = vTone.x > .2 ? vec3(.055, .038, .027) : vTone;
  if (sort == 1) {
    float glassy = max(over(abs(q.x) - .52, gPx.x) * step(.7, h.x), over(q.y - h.y + .42, gPx.y)), f = min(min(h.x - abs(q.x), h.y - abs(q.y)), min(abs(abs(q.x) - .52) + (h.x < .7 ? 9. : 0.), abs(q.y - h.y + .42)));
    if (f < .035) { s.color = vec3(.03); s.rough = .4; s.metal = .4; return true; }
    if (glassy > .5) { room(s, q, h, vec2(seed * 91., 2.), 1.2, .3); glass(s, vec2(.004)); return true; }
    vec3 wood = mix(vec3(.13, .066, .032), tint * 1.4, step(.5, fract(seed * 9.1)));
    s.color = wood * (.8 + .35 * noise(vec2(q.x * 42., q.y * 1.7))) * (1. - .7 * seam(fromSeam(q.x, .17), .006, gPx.x, .17)); s.rough = .42; s.clear = .25; s.normal = N;
    float grip = inBox(vec2(q.x - .4, q.y + .1), vec2(.016, .65), gPx); s.color = mix(s.color, vec3(.6), grip); s.metal = grip; s.rough = mix(s.rough, .22, grip);
  } else if (sort == 2) {
    Skin k = metal(q, fract(seed * 17.) < .5 ? tint * 1.3 : vec3(.4, .36, .3), seed); float v = fract((q.y + h.y) / .5), f = clamp(.03 / gPx.y, 0., 1.);
    s.color = k.c * (1. - .7 * seam(fromSeam(q.y + h.y, .5), .014, gPx.y, .5)) * (1. - .25 * seam(fromSeam(q.x, .5), .01, gPx.x, .5)); s.rough = k.r; s.metal = .3;
    s.normal = normalize(N + U * (smoothstep(.06, 0., v) - smoothstep(.94, 1., v)) * .5 * f);
    s.color = mix(s.color, vec3(.3, .23, .16), .3 * smoothstep(.6, 0., q.y + h.y));
  } else if (sort == 5) {
    s.color = mix(vec3(.3, .28, .25), tint * 1.6, step(.4, fract(seed * 23.))) * (.9 + .2 * noise(q * 9.)); s.rough = .5; s.metal = .2; s.normal = N;
    float e = min(h.x - abs(q.x), h.y - abs(q.y)); s.color *= 1. - .6 * seam(abs(e - .06), .012, gPx.x, 9.) - .5 * inBox(q - vec2(0., -h.y + .35), vec2(.25, .14), gPx) * seam(fromSeam(q.y, .04), .02, gPx.y, .04);
  } else leaves(s, q, h, tint, seed, sort == 3);
  return true;
}

/** What stands in the light of floodlights at night: a mosque, and the umbrellas on its square. */
vec3 flood(vec3 c) { return c * vec3(1., .86, .68) * .22 * uNight; }

void put(inout Surface s, Skin k) { s.color = k.c; s.rough = k.r; s.normal = normalize(N + T * k.n.x + U * k.n.y); }

void facade(inout Surface s, vec2 p) {
  float seed = vLook.z, roof = vLook.w, u0 = vPanel.x, u1 = vPanel.y, y0 = vPanel.z, y1 = vPanel.w, W = u1 - u0, n = vGrid.x, g = vGrid.z, f = vGrid.w;
  int dress = int(vLook.y + .5); bool mosque = dress == 7; if (mosque) dress = 1; bool second = dress == 2 || dress == 4;
  float k = p.y < g ? 0. : 1. + floor((p.y - g) / f), low = k < .5 ? .15 : g + (k - 1.) * f, high = k < .5 ? g : low + f, bw = W / max(n, 1.), i = clamp(floor((p.x - u0) / bw), 0., max(n - 1., 0.)), mid = u0 + (i + .5) * bw;
  int sort = n < .5 ? 0 : columnAt(vGrid.y, i);
  vec3 dark = second ? vec3(.105, .075, .052) : vTone;
  // --- which skin
  int skin = dress == 0 || dress == 5 ? 0 : 1; vec3 tint = vTint; vec2 block = vec2(1., .5);
  float sunk = 0.;
  if (dress == 2 && p.y > g) { skin = 0; tint = vTone; }
  if (dress == 4) { bool field = i < .5 || sort == 6 || (vDoorA.w > .5 && abs(p.x - vDoorA.x) < bw * .5); if (!field) { skin = 0; tint = vTone; } }
  if (dress == 3 && W > 4.) {                                                            // a frame round a field that lies deeper
    float edge = min(min(p.x - u0, u1 - p.x) - .55, min(roof - .1 - p.y, p.y - g * .0 - .15 + 9.)), lie = over(edge, max(gPx.x, gPx.y));
    if (lie > .5) {
      sunk = 1.; skin = 1; block = vec2(1.2, .6); tint = mix(vTint, dark, .32 + .25 * step(.5, fract(seed * 3.3)));
      if (gSun.z > .02) { vec2 e = p + gSun.xy / gSun.z * .3; gOpen = over(min(min(e.x - u0, u1 - e.x) - .55, roof - .1 - e.y), .02 + gPx.x); }
    } else { skin = 0; tint = mix(vTint, vec3(.68, .64, .56), .55); }
  }
  bool way = !mosque && vDoorA.w > .5 && vDoorA.w < 1.5 && abs(p.x - vDoorA.x) < min(bw * .5, 2.) - .02 && p.y < (fract(seed * 5.1) < .5 ? g : roof - .1);
  if (way) { skin = 1; block = vec2(1.4, .35); tint = dark * 1.5; }
  if (dress == 6) { block = vec2(1.2, .4); skin = 1; }
  Skin m; if (skin == 1) m = stone(p, block, tint, seed + float(way), 1.); else m = plaster(p, tint, seed);
  // --- lines at the floors, edges between two skins
  float w = max(gPx.x, gPx.y), line = 0.;
  if (dress != 5 && n > .5 && !way) line = seam(abs(p.y - g), .03, gPx.y, 9.) + (roof - g > 1.5 && skin == 0 ? seam(abs(p.y - g - f), .02, gPx.y, 9.) : 0.);
  if (y1 > roof - .05 && dress != 5) line += seam(abs(p.y - roof), .02, gPx.y, 9.) * .6;
  if (dress == 2 && p.y > g && p.y < g + .16) m.c = mix(m.c, vTint * 1.1, .9);
  if (way) line = max(line, seam(abs(abs(p.x - vDoorA.x) - min(bw * .5, 2.) + .03), .03, gPx.x, 9.));
  m.c *= 1. - .6 * clamp(line, 0., 1.);
  weather(m, p, y1 - .15, seed);
  put(s, m);
  vec3 wall = m.c;
  if (mosque) s.glow += flood(wall) * (1.25 - .75 * smoothstep(0., 18., p.y - y0));
  // --- light by the door
  if (uNight > 0. && vDoorA.w > .5 && vDoorA.w < 1.5) { vec2 c = vec2(vDoorA.x, 2.16), o = vec2(vDoorA.y + .32, 0.); s.glow += wall * (lampGlow(p - c - o) + lampGlow(p - c + o)); }
  if (door(s, vDoorA, p, wall, seed) || door(s, vDoorB, p, wall, seed + .31)) { s.glow *= step(0., 1.); return; }
  // --- windows
  if (sort == 0) return;
  vec4 r;                                                                                // middle, half size
  float lift = f / 3.3, top = min(y1, roof) - .22;
  if (sort == 1) r = vec4(mid, 1.575, 1.2, 1.075); else if (sort == 2) r = vec4(mid + sign(p.x - mid) * .62, 1.5, .4, 1.2); else if (sort == 3) r = vec4(mid, 1.5, .42, 1.2);
  else if (sort == 4) r = vec4(mid, 1.675, .7, .725); else if (sort == 5) r = vec4(mid, 2., .32, .3); else if (sort == 7) r = vec4(mid, 1.33, 1.05, 1.27); else r = vec4(mid, 0., .55, 1.);
  if (dress == 1 && n > .5 && bw > 3.8 && sort == 1) r.z = min(1.55, bw * .5 - .5);
  if (sort == 6) { float a = max(y0, g) + .35, b = top - .25; if (b - a < 2.) return; r.y = .5 * (a + b); r.w = .5 * (b - a); k = 1.; }
  else { r.y = low + r.y * lift; r.w *= lift; }
  if (r.y - r.w < y0 + .02 && sort != 6 || r.y + r.w > top) return;
  if (r.x - r.z < u0 + .15 || r.x + r.z > u1 - .15) return;
  for (int j = 0; j < 2; j++) { vec4 d = j == 0 ? vDoorA : vDoorB; if (d.w > .5 && r.y - r.w < d.z + .45 && abs(r.x - d.x) < r.z + d.y + .3) return; }
  vec2 a = p - r.xy; float in1 = inBox(a, r.zw, gPx);
  if (mosque) in1 *= over(r.z - length(vec2(a.x, max(a.y - r.w + r.z, 0.))), w);        // a round arch
  vec2 id = vec2(floor(r.x * 3.7) + seed * 311., k + seed * 77.);
  // the sill, what the rain washed off it, a frame of smooth stone round it
  float sill = inBox(a + vec2(0., r.w + .035), vec2(r.z + .07, .035), gPx), under = -a.y - r.w - .07;
  if (under > 0. && under < 1.3 && abs(a.x) < r.z + .1) { float wash = noise(vec2(p.x * 15. + seed * 9., p.y * .7)) * smoothstep(1.3, 0., under) * smoothstep(r.z + .1, r.z - .1, abs(a.x)) * (.5 + .8 * smoothstep(r.z * .5, r.z, abs(a.x))); s.color *= 1. - .3 * wash; s.color *= 1. - .45 * smoothstep(.05, 0., under); }
  s.color = mix(s.color, vTint * 1.12, sill);
  if (skin == 0 && sort != 5) { float trim = inBox(a, r.zw + .1, gPx) - in1; s.color = mix(s.color, mix(vTint, vec3(.66, .62, .55), .4), clamp(trim, 0., 1.)); s.normal = normalize(mix(s.normal, N, clamp(trim, 0., 1.))); }
  if (in1 > 0.) {
    Surface v = s; float keep = gOpen;
    window(v, clamp(a, -r.zw + 1e-3, r.zw - 1e-3), r.zw, sort, id, wall, mosque ? .9 : bw > 3.8 && dress == 1 ? .26 : .5);
    if (sunk > .5) gOpen *= keep;
    if (mosque) v.glow = vec3(1., .70, .40) * dot(v.glow, vec3(.3, .5, .2)) * 1.2;
    if (in1 > .98) s = v; else { s.color = mix(s.color, v.color, in1); s.rough = mix(s.rough, v.rough, in1); s.normal = normalize(mix(s.normal, v.normal, in1)); s.ao = mix(s.ao, v.ao, in1); s.glow = mix(s.glow, v.glow, in1); s.clear = v.clear * in1; s.metal = v.metal * in1; gOpen = mix(keep, gOpen, in1); }
  }
}

void garden(inout Surface s, vec2 p) {
  float seed = vLook.z, y1 = vPanel.w; bool front = vLook.y > .5;
  Skin k; float foot = .62;
  if (front) {
    if (p.y < foot) { k = stone(p, vec2(1.2, .6), vTint * .86, seed + 3., 1.); }
    else k = stone(p - vec2(0., foot), vec2(.92, .46), vTint, seed, 1.);
    float line = seam(abs(p.y - foot), .025, gPx.y, 9.), frieze = y1 - .42;
    if (p.y > foot && p.y < foot + .05) k.c *= 1.07;
    if (p.y > frieze) { k.c = mix(k.c, vTint * 1.05, .5); line = max(line, seam(abs(p.y - frieze - .012), .025, gPx.y, 9.)); }
    k.c *= 1. - .5 * line;
  } else k = plaster(p, vTint, seed);
  weather(k, p, y1 - .13, seed); put(s, k);
  s.ao *= .6 + .4 * smoothstep(0., .22, y1 - .13 - p.y);                                 // under the coping
  vec3 wall = k.c;
  if (uNight > 0.) {
    if (vDoorA.w > .5) { vec2 o = vec2(vDoorA.y + .24, 0.), c = vec2(vDoorA.x, 2.15); s.glow += wall * (lampGlow(p - c - o) + lampGlow(p - c + o)); }
    if (vDoorB.w > .5) s.glow += wall * lampGlow(p - vec2(vDoorB.x, vDoorB.z + .2));
  }
  if (!door(s, vDoorA, p, wall, seed)) door(s, vDoorB, p, wall, seed);
}

/** Behind the glass is one great hall: no curtains, and one light for all of it. */
void oneHall(inout Surface s, vec2 id, float up) { s.color = vec3(.03, .034, .036) * (.7 + .6 * hash1(id)); s.glow = vec3(1., .72, .42) * .24 * uNight * (.75 + .25 * hash1(id + 3.)) * smoothstep(40., 0., up); }

/** A wall of glass. */
void curtainWall(inout Surface s, vec2 p) {
  float W = vPanel.y - vPanel.x, bw = W / max(vGrid.x, 1.), x = p.x - vPanel.x, g = vGrid.z, f = vGrid.w, h = f * .5;
  float y = p.y < g ? p.y / g * 2. : 2. + (p.y - g) / h; vec2 id = vec2(floor(x / bw), floor(y)) + floor(vLook.z * 900.);
  float d = min(fromSeam(x, bw), fract(min(y, 1e3)) < .5 ? fract(y) * h : (1. - fract(y)) * h), e = min(d, min(p.y - vPanel.z, vPanel.w - p.y));
  float fr = over(.035 - e, max(gPx.x, gPx.y)); vec2 q = vec2((fract(x / bw) - .5) * bw, (fract(y) - .5) * h);
  room(s, q, vec2(bw, h) * .5, floor(vec2(x / bw / 3., y * .5)) + floor(vLook.z * 900.), .4, .3); s.color = mix(s.color, vec3(.02, .024, .026), .6);
  if (vLook.y > 3.5) oneHall(s, id, p.y - vPanel.z);
  glass(s, (hash2(id) - .5) * .02);
  if (fr > 0.) { s.color = mix(s.color, vTint * 1.3, fr); s.glow *= 1. - fr; s.rough = mix(s.rough, .4, fr); s.metal = .3 * fr; s.ao = mix(s.ao, .9, fr); }
}

/** The skin of a tower: coated glass that mirrors the sky, or the land where one looks down on it. */
void towerGlass(inout Surface s, vec2 tilt, vec3 coat) {
  vec3 n = normalize(N + T * tilt.x + U * tilt.y), v = normalize(cameraPosition - vWorld), r = reflect(-v, n);
  vec3 land = vec3(.42, .34, .24) * (skyLight(vec3(0., 1., 0.)) * .55 + uSunColor * max(uSunDir.y, 0.) * .5), sky = mirrored(normalize(vec3(r.x, max(r.y, .015), r.z)), .03), far = mix(mix(land, sky, .5), sky, smoothstep(-.03, .05, r.y));
  float f = .36 + .64 * pow(1. - clamp(dot(n, v), 0., 1.), 5.);
  s.glow += far * mix(coat, vec3(1.), (f - .36) * 1.2) * f * mix(.5, 1., s.ao) + s.color * skyLight(N) * s.ao * (1. - f);
  s.normal = n; s.rough = .06; s.metal = 0.; s.clear = 0.; s.ao = 0.;
}

/** A tower of glass, floor by floor. vLook.y: 1 smooth, 2 with light bands between the floors, 3 with fins from the ground to the roof, 5 the bands and one great hall behind them. */
void towerWall(inout Surface s, vec2 p) {
  float W = vPanel.y - vPanel.x, bw = W / max(vGrid.x, 1.), x = p.x - vPanel.x, f = vGrid.w, y = p.y / f, seed = vLook.z; int style = int(vLook.y + .5); bool hall = style == 5; if (hall) style = 2;
  float up = fract(y) * f, sill = style == 2 ? 1.25 : .85, band = over(sill - up, gPx.y) * over(up, gPx.y); band = mix(band, sill / f, smoothstep(f * .3, f, gPx.y));
  vec2 pane = floor(vec2(x / bw, y)) + floor(seed * 900.); float calm = smoothstep(bw * .5, bw * 2., max(gPx.x, gPx.y));
  room(s, vec2((fract(x / bw) - .5) * bw, up - (f + sill) * .5), vec2(bw, f - sill) * .5, floor(vec2(x / bw / 3., y)) + floor(seed * 900.), .4, .3);
  if (hall) oneHall(s, pane, 0.);
  s.color = mix(s.color * .35, vTone * .05, .7); vec3 lit = s.glow; s.glow = vec3(0.);
  if (p.y < f && style != 2) band = 0.;
  s.color = mix(s.color, vTone * .16, band);
  towerGlass(s, (hash2(pane) - .5) * .012 * (1. - calm), vTone * mix(1., .8, band)); s.glow += lit * (1. - band);
  float line = max(seam(fromSeam(x, bw), .035, gPx.x, bw), max(seam(up, .05, gPx.y, f), seam(abs(up - sill), .04, gPx.y, f))), solid = style == 2 ? band : 0., cap = over(p.y - vPanel.w + .9, gPx.y);
  float fin = style == 3 ? seam(fromSeam(x, bw * 3.), .16, gPx.x, bw * 3.) : 0.; solid = max(max(solid, cap), fin);
  if (line > 0. && solid < 1.) { s.glow *= 1. - .75 * line; s.color = mix(s.color, vec3(.05), line); s.ao = mix(s.ao, .8, line); }
  if (solid > 0.) { s.color = mix(s.color, vTint * (1. - .12 * seam(fromSeam(x, bw * 2.), .02, gPx.x, bw * 2.)), solid); s.glow *= 1. - solid; s.rough = mix(s.rough, .5, solid); s.metal = .15 * solid; s.ao = mix(s.ao, .95, solid); s.normal = normalize(mix(s.normal, N, solid)); }
}

/** The open side of a shaded court: posts, and metal slats with the dark behind them. */
void screen(inout Surface s, vec2 p) {
  float W = vPanel.y - vPanel.x, bw = W / max(vGrid.x, 1.), x = p.x - vPanel.x, post = bw * .5 - abs(fract(x / bw) * bw - bw * .5), top = vPanel.w - p.y;
  float frame = max(over(.17 - post, gPx.x), max(over(.45 - top, gPx.y), over(.05 - abs(p.y - 3.4), gPx.y)));
  if (frame > .5) { Skin k = plaster(p, vTint, vLook.z); if (top > .45) k = metal(p, vec3(.42, .38, .31), vLook.z); weather(k, p, vPanel.w, vLook.z); put(s, k); return; }
  float g = .16, lw = .05, c = seam(fromSeam(x, g), lw, gPx.x, g), c2 = seam(fromSeam(x + gRay.x / gRay.z * .1, g), lw, gPx.x, g);
  vec2 q = vec2(x, p.y) + gRay.xy / gRay.z * 3.;
  vec3 back = mix(vec3(.05, .042, .033), vec3(.16, .125, .085), smoothstep(3., 0., q.y)) * (.7 + .6 * noise(q * .5));
  s.color = mix(back, vTone * 1.6, max(c, c2 * .6)); s.rough = .5; s.metal = .3 * c; s.ao *= mix(.5, 1., c); gOpen = max(c, .15);
}

/** A freight container: ribs, a frame, a gap between two that stand on each other. Its roof has the ribs across. */
void container(inout Surface s, vec2 p, bool level) {
  const float RIB = .28, HIGH = 2.6; vec2 q = level ? mat2(vPanel.x, -vPanel.y, vPanel.y, vPanel.x) * vWorld.xz : p;
  float w = level ? max(length(vec2(dFdx(q.x), dFdy(q.x))), .001) : gPx.x, near = clamp(1.5 - w / .05, 0., 1.), y = p.y - vPanel.z, f = fract(q.x / RIB), frame = 0., gap = 0.;
  if (!level) {
    float low = mod(y, HIGH), wide = vPanel.y - vPanel.x, x = p.x - vPanel.x;
    frame = max(over(.13 - min(x, wide - x), gPx.x), max(over(.15 - low, gPx.y), over(low - HIGH + .12, gPx.y))); gap = seam(min(low, HIGH - low), .02, gPx.y, HIGH);
  }
  float e = clamp(w / RIB, .02, .2), side = smoothstep(0., .25, f) - smoothstep(.5, .75, f);                                            // slopes and flats of 7 cm each
  float slope = (smoothstep(-e, e, f) - smoothstep(.25 - e, .25 + e, f) - smoothstep(.5 - e, .5 + e, f) + smoothstep(.75 - e, .75 + e, f)) * near * (1. - frame);
  vec3 c = vTint * (.86 + .24 * noise(q * vec2(.7, .5) + vLook.z * 60.)) * (1. - .12 * near * (1. - side) * (1. - frame)); float rust = smoothstep(.62, .82, fbm(q * vec2(2.2, .9) + vLook.z * 90.));
  c = mix(c, vec3(.11, .05, .028), rust * (level ? .35 : .22)); c *= 1. - .75 * gap; if (level) c = mix(c, vec3(.34, .27, .19), .16 + .2 * noise(q * .5 + 7.));
  s.color = c; s.rough = .55; s.metal = 0.; if (!level) s.normal = normalize(N + T * slope * .7);
}

/** The roof of a shed. vAt.x: metres from the middle across it, vAt.y - 1: metres along it; vPanel: the long side, half the width, the width of one gable. */
void shedTop(inout Surface s) {
  vec2 q = vec2(vAt.x + vPanel.z, vAt.y - 1.), w = vec2(length(vec2(dFdx(vAt.x), dFdy(vAt.x))), length(vec2(dFdx(vAt.y), dFdy(vAt.y)))); float S = max(vPanel.w, 1.), u = mod(q.x, S) - .5 * S, d = abs(u), seed = vLook.z, eave = .5 * S - d;
  vec2 id = vec2(floor(q.y), floor(d / 7.) + 20. * floor(q.x / S) + (u < 0. ? 7. : 0.)); float near = clamp(1.4 - w.y / .5, 0., 1.);
  vec3 c = vTint * (.88 + .2 * fbm(q * vec2(.1, .35) + seed * 50.)) * (1. + (hash1(id + seed * 9.) - .5) * .09 * near);
  c *= 1. - .32 * seam(fromSeam(q.y, .5), .06, w.y, .5) - .2 * seam(fromSeam(d, 7.), .03, w.x, 7.);
  c = mix(c, vec3(.36, .28, .19), .4 * smoothstep(.45, .8, fbm(q * vec2(.5, .8) + seed * 7.)) + .25 * smoothstep(1.6, 0., eave));       // dust, most of it in the gutter
  c *= 1. - .5 * over(.12 - eave, w.x); c = mix(c, vTint * 1.12, over(.3 - d, w.x));                                                   // the gutter, the cap on the ridge
  float strip = seed * 7.3 - floor(seed * 7.3) < .6 && S > 8. ? over(min(1.7, S * .14) - abs(d - S * .25), w.x) * over(.5 - abs(mod(q.y + 4., 8.) - 4.), w.y) : 0.;
  c = mix(c, vec3(.5, .52, .48), strip * .85);
  s.color = c; s.rough = .5; s.glow = vec3(1., .86, .62) * .22 * uNight * strip * step(.5, hash1(vec2(seed * 91., 3.)));
  s.normal = normalize(vec3(0., 1., 0.) + vec3(vPanel.y, 0., -vPanel.x) * (u < 0. ? -.09 : .09) * smoothstep(0., .4, d));
}

void roofTop(inout Surface s) {
  if (vLook.y > 2.5) { shedTop(s); return; }
  vec2 p = mat2(vPanel.x, -vPanel.y, vPanel.y, vPanel.x) * vWorld.xz, gx = dFdx(p), gy = dFdy(p); float seed = vLook.z, w = max(length(vec2(gx.x, gy.x)), length(vec2(gx.y, gy.y)));
  vec3 c = vTint; vec2 n = vec2(0.); float rough = .9;
  c *= .82 + .3 * fbm(p * .23 + seed * 50.);
  if (gNear > 0.) {
    vec3 t = textureGrad(uScreedN, p * .4, gx * .4, gy * .4).rgb; n = (t.xy * 2. - 1.) * .6 * gNear;
    c *= mix(1., textureGrad(uScreedC, p * .4, gx * .4, gy * .4).r / .482, .7 * gNear);
  }
  if (vLook.y > .5 && vLook.y < 1.5) { vec2 id = floor(p / .4); c *= .93 + .14 * hash1(id + seed * 9.); c *= 1. - .4 * max(seam(fromSeam(p.x, .4), .01, w, .4), seam(fromSeam(p.y, .4), .01, w, .4)); }
  else c *= 1. - .3 * max(seam(fromSeam(p.x, 3.2), .025, w, 3.2), seam(fromSeam(p.y, 3.2), .025, w, 3.2));
  c = mix(c, vec3(.36, .28, .19), .35 * smoothstep(.45, .75, fbm(p * .6 + seed * 7.)));   // dust that the wind left
  s.color = c; s.rough = rough; s.normal = normalize(vec3(n.x, 1., -n.y));
}

/** A dial of a tower clock: a round white face with a stroke for every hour, the hands at the time in Mecca, and round it the frame. At night the face shines green, and strokes and hands white. */
void clockFace(inout Surface s, vec2 p) {
  vec2 h = .5 * vec2(vPanel.y - vPanel.x, vPanel.w - vPanel.z), q = p - vec2(vPanel.x, vPanel.z) - h; float R = min(h.x, h.y) * .955, r = length(q) / R, w = max(gPx.x, gPx.y);
  float a = atan(q.x, q.y), n = floor(a / .5235988 + .5), o = abs(a - n * .5235988) * r, main_ = step(abs(mod(n + .5, 3.) - .5), .1), e = w / R;
  float ink = over(.026 - abs(o - .034 * main_), e) * over(r - (main_ > .5 ? .56 : .64), e) * over(.9 - r, e);                       // the strokes, two for 12, 3, 6 and 9
  ink = max(ink, over(.011 - abs(r - .945), e)); ink = max(ink, over(.006 - abs(r - .5), e));
  for (int i = 0; i < 2; i++) { float t = i < 1 ? uClock.x : uClock.y, len = i < 1 ? .56 : .84; vec2 d = vec2(sin(t), cos(t)), g = q / R; float u = dot(g, d); ink = max(ink, over((i < 1 ? .042 : .032) * (1. - .55 * max(u, 0.) / len) - abs(g.x * d.y - g.y * d.x), e) * over(u + .16, e) * over(len - u, e)); }
  ink = max(ink, over(.07 - r, e)); float face = over(1. - r, e);
  vec3 white = vec3(.74, .77, .79) * (.96 + .06 * noise(p * .9)), dark = vec3(.035, .05, .055);
  Skin k = metal(p, vTone, vLook.z); s.color = mix(k.c, mix(white, dark, ink), face); s.rough = mix(k.r, .35, face); s.metal = .4 * (1. - face);
  s.glow = mix(flood(k.c), mix(vec3(.03, .62, .2), vec3(.9, 1., .92), ink) * uNight, face);
}

void surface(inout Surface s) {
  N = s.normal; bool level = abs(N.y) > .9;
  U = vec3(0., 1., 0.); T = level ? vec3(1., 0., 0.) : normalize(cross(U, N)); if (level) U = vec3(0., 0., -1.);
  vec3 sight = vWorld - cameraPosition; float dist = length(sight); sight /= max(dist, .01);
  gNear = 1. - smoothstep(uReach.x, uReach.y, dist);
  gRay = vec3(dot(sight, T), dot(sight, U), max(-dot(sight, N), .05)); gSun = vec3(dot(uSunDir, T), dot(uSunDir, U), dot(uSunDir, N));
  vec2 p = level ? vec2(vWorld.x, -vWorld.z) : vec2(vAt.x, vWorld.y);
  gDx = dFdx(p); gDy = dFdy(p); gPx = vec2(length(vec2(gDx.x, gDy.x)), length(vec2(gDx.y, gDy.y)));
  s.ao = mix(.22, 1., clamp(vAt.y, 0., 1.)) * (level ? 1. : mix(.72, 1., smoothstep(0., 1.4, vWorld.y)));
  int kind = int(vLook.x + .5); float seed = vLook.z;
  if (kind == 1) facade(s, p);
  else if (kind == 2) garden(s, p);
  else if (kind == 3) roofTop(s);
  else if (kind == 4) { float foot = max(vPanel.z, .1); vec2 h = .5 * vec2(vPanel.y - vPanel.x, vPanel.w - foot), q = p - vec2(vPanel.x + h.x, h.y + foot); if (level) { s.color = vTint; s.rough = .45; s.metal = .5; } else leaves(s, q, h, vTint, seed, h.x > 1.2 && vPanel.z < 1.); }
  else if (kind == 5) { if (vLook.y > .5 && abs(vLook.y - 4.) > .5) towerWall(s, p); else curtainWall(s, p); }
  else if (kind == 6) { s.color = vTint * (.93 + .1 * noise(p * 1.7)); s.rough = .8; vec2 r = mat2(vPanel.x, -vPanel.y, vPanel.y, vPanel.x) * vWorld.xz; if (vLook.y > .5 && vLook.y < 1.5) { s.color *= 1. - .22 * seam(fromSeam(r.x, .2), .05, length(vec2(dFdx(r.x), dFdy(r.x))), .2); s.rough = .5; } else s.color *= 1. - .15 * seam(fromSeam(r.y, 1.5), .03, length(vec2(dFdx(r.y), dFdy(r.y))), 1.5);
    if (vLook.y > 1.5) s.glow = s.color * uSunColor * max(-gSun.z, 0.) * .3 + flood(s.color) * .6; }          // the sun shines through a white cloth
  else if (kind == 7 && vLook.y > .5) {                                                  // the cage of an aviary: three-cornered plates between bars, some of the corners open
    float up = asin(clamp((vWorld.y - vPanel.z) / (vPanel.w - vPanel.z), 0., 1.)) / 1.5708, y = up * 13., row = floor(y), x = vAt.x * 44. + .5 * mod(row, 2.), wy = max(fwidth(y), 1e-4);
    vec2 f = vec2(fract(x), y - row), id = vec2(floor(x), row); float d = 1. - f.y - abs(2. * f.x - 1.), gap = d > 0. ? step(.8, hash1(id + seed * 7.)) : step(.3, hash1(id + 3.7));
    float bar = 1. - smoothstep(.05, .05 + wy, min(abs(d) * .45, min(f.y, 1. - f.y))), near = clamp(1.4 - 2. * wy, 0., 1.); vec3 c = mix(vTint, vTone * .22, gap); c = mix(c, vTone, bar * .8);
    s.color = mix(mix(vTint, vTone * .3, .45), c, near); s.rough = .5; s.glow = vec3(1., .78, .5) * .1 * uNight * gap * near;
  }
  else if (kind == 7) {
    vec2 a = vec2(fract(vAt.x) * 16., clamp((vWorld.y - vPanel.z) / (vPanel.w - vPanel.z), 0., 1.)); a.y = asin(a.y) / 1.5708 * 6.;
    float wx = max(fwidth(a.x), 1e-4); if (wx > 4.) wx = .05; float r = max(over(.05 - abs(fract(a.x - .5) - .5) * cos(a.y / 6. * 1.45), wx), over(.045 - abs(fract(a.y - .5) - .5), fwidth(a.y)));
    vec3 n = N; s.color = vTone * .35; s.rough = .06; s.clear = 1.; s.normal = normalize(n + (hash2(floor(a)).xyx - .5) * .035); s.glow = vec3(1., .72, .42) * .16 * uNight * (1.4 - a.y / 6.);
    s.color = mix(s.color, vTint, r); s.rough = mix(s.rough, .5, r); s.clear *= 1. - r; s.normal = normalize(mix(s.normal, n, r)); s.glow *= 1. - r;
  }
  else if (kind == 8) { Skin k; bool lit_ = vLook.y > 2.5; if (vLook.y > .5 && vLook.y < 1.5 && !level) k = stone(p, vec2(.92, .46), vTint, seed, .8); else k = plaster(level ? p : p + N.xz * 3., vTint, seed); if (!level && vLook.y < .5) k.c *= 1. - .45 * seam(fromSeam(p.x, 1.2), .008, gPx.x, 1.2); if (vLook.y > 1.5 && !lit_) k.c *= 1. - .3 * seam(fromSeam(p.x, 4.), .012, gPx.x, 4.); weather(k, vec2(p.x, vWorld.y), 1e3, seed); put(s, k); if (N.y > .9) s.color *= .88 + .1 * noise(vWorld.xz * 2.); if (lit_) s.glow = flood(s.color); }
  else if (kind == 9) { s.color = vTint; s.rough = .45; s.metal = .5; if (vLook.y > .5) container(s, p, level); }
  else if (kind == 10) {
    vec2 q = mat2(vPanel.x, -vPanel.y, vPanel.y, vPanel.x) * vWorld.xz; float b = vLook.y > .5 ? .3 : .4, w = max(length(vec2(dFdx(q.x), dFdy(q.x))), length(vec2(dFdx(q.y), dFdy(q.y))));
    s.color = vTint * (.86 + .22 * hash1(floor(q / b))) * (.9 + .2 * noise(q * .7)); s.color *= 1. - .45 * max(seam(fromSeam(q.x, b), .01, w, b), seam(fromSeam(q.y, b), .01, w, b)); s.rough = .75;
  }
  else if (kind == 11) screen(s, p);
  else if (kind == 12 || kind == 16) {                                                   // air conditioners
    vec2 h = .5 * vec2(vPanel.y - vPanel.x, vPanel.w - vPanel.z), q = vec2(p.x - vPanel.x, vWorld.y - vPanel.z) - h; bool face = !level && h.x > (kind == 12 ? .3 : .9); float w = max(gPx.x, gPx.y);
    s.color = vTint * (.9 + .15 * noise(p * 3. + seed * 9.)); s.rough = .5;
    if (face) {
      vec2 c = kind == 12 ? q + vec2(.1, 0.) : vec2(abs(q.x) - h.x * .5, q.y); float r = length(c), R = h.y * .8, in1 = over(R - r, w);
      float ring = mix(.35, seam(fromSeam(r, .035), .014, w, .035), clamp(.03 / w, 0., 1.)), hub = over(.07 - r, w);
      s.color = mix(s.color, mix(vec3(.025), vTint * .8, max(ring, hub)), in1); s.color *= 1. - .5 * seam(abs(r - R), .02, w, 9.);
      s.color *= 1. - .35 * seam(abs(q.x - h.x * .55), .01, gPx.x, 9.) * float(kind == 12);
    } else if (!level) s.color *= 1. - .5 * seam(fromSeam(q.y, .06), .02, gPx.y, .06) * step(abs(q.y), h.y * .75);
    s.color = mix(s.color, vec3(.32, .25, .17), .18 * noise(p * 5.));
  }
  else if (kind == 13) { float y = vWorld.y - vPanel.z; s.color = vTint * (.85 + .2 * noise(vec2(vAt.x * 20., y * 1.4) + seed * 9.)); s.rough = .45; s.color *= 1. - .25 * seam(fromSeam(y, .3), .03, fwidth(y), .3); s.color = mix(s.color, vec3(.33, .26, .18), .3 * smoothstep(0., 1., N.y)); }
  else if (kind == 18) clockFace(s, p);
  else if (kind == 14) { s.color = mix(vTint, vec3(.7, .65, .55), level ? 0. : .5); s.rough = .4; s.glow = vLook.y > .5 ? vec3(1., .95, .86) * 4. * uNight : level ? vec3(0.) : vec3(1., .72, .42) * 3.2 * uNight; }
  else if (kind == 17 && vLook.y > 1.5) {                                                // a round roof of glass: panes of 3 by 1.9 m between white bars
    vec2 q = vec2(vAt.x / 3., (vAt.y - 1.) / 1.9), w = max(fwidth(q), vec2(1e-4)); float r = max(over(.025 - abs(fract(q.x - .5) - .5), w.x), over(.035 - abs(fract(q.y - .5) - .5), w.y));
    r = mix(r, .11, clamp(2. * max(w.x, w.y) - 1., 0., 1.)); s.color = mix(vTone, vTint, r); s.rough = mix(.06, .5, r); s.clear = 1. - r; s.normal = normalize(N + (hash2(floor(q)).xyx - .5) * .03 * (1. - r)); s.glow = vec3(1., .72, .42) * .12 * uNight * (1. - r);
  }
  else if (kind == 17 && vLook.y > .5) {                                                 // cloth over steel: a rib every 17.5 m, seams along it
    vec2 q = vec2(vAt.x, vAt.y - 1.), w = max(fwidth(q), vec2(1e-4)); vec3 c = vTint * (.93 + .1 * noise(q * vec2(.05, .4) + seed * 9.));
    c *= 1. - .16 * seam(fromSeam(q.y, 1.9), .05, w.y, 1.9); c *= 1. - .3 * seam(fromSeam(q.x, 17.5), .22, w.x, 17.5); s.color = c; s.rough = .5; s.glow = flood(c) * .5 * exp(-max(vWorld.y, 0.) * .03);
  }
  else if (kind == 17) {                                                                 // stone panels, three-cornered, 2.2 m a side
    vec2 q = vec2(vAt.x, vPanel.z > .5 ? vWorld.y : dot(vWorld.xz, vPanel.yx)) / 2.2, w3 = max(fwidth(q), vec2(1e-4)); float w = max(w3.x, w3.y); vec3 c = vec3(q.y / .866, q.x + .5 * q.y / .866, q.x - .5 * q.y / .866), i = floor(c);
    Skin k = plaster(q * 2.2, vTint, seed); float one = hash1(i.xy + i.z * 7.3 + seed * 31.), d = min(min(fromSeam(c.x, 1.), fromSeam(c.y, 1.)), fromSeam(c.z, 1.)) * .866;
    k.c *= mix(1., .9 + .2 * one, clamp(.35 / w, 0., 1.)); k.c *= 1. - .5 * seam(d, .02, w, .5); k.r = .7; if (N.y < .5) weather(k, vec2(vAt.x, vWorld.y), 1e3, seed); put(s, k); s.glow = flood(k.c) * (N.y > .5 ? .25 : 1.) * exp(-max(vWorld.y, 0.) * .06);
  }
  else { s.color = vTint; s.rough = .5; }
  if (vLit > .5) s.glow = max(s.glow, flood(s.color) * (N.y > .5 ? .8 : N.y < -.5 ? 1.5 : 1.5 + .4 * N.x + .2 * N.z) * (.4 + .6 * s.ao));   // under floodlights: they stand below, and not the same on every side
  s.sun = gOpen;
}`;

export const HOUSE_SHADER = {
  name: 'houses', lifted: true, comes: 'soft',
  attributes: ['vec2 aAt', 'vec4 aPanel', 'vec4 aLook', 'vec4 aGrid', 'vec4 aDoorA', 'vec4 aDoorB', 'vec4 aTint', 'vec3 aTone'],
  varyings: ['vec2 vAt', 'flat vec4 vPanel', 'flat vec4 vLook', 'flat vec4 vGrid', 'flat vec4 vDoorA', 'flat vec4 vDoorB', 'flat vec3 vTint', 'flat vec3 vTone', 'flat float vLit'],
  uniforms: UNIFORMS, shape: SHAPE, surface: SURFACE,
};

/** The work of a big block takes some tenths of a second, so a worker does it. Without one, here. */
let worker = null, asked = 0; const waiting = new Map();
function build(json, options) {
  if (worker === null) {
    try {
      worker = new Worker(new URL('./houses.worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); if (data.failed) w.no(new Error(data.failed)); else w.yes(data.made); };
      worker.onerror = (e) => { e.preventDefault(); worker = false; for (const w of waiting.values()) w.yes(buildHouses(w.json, w.options)); waiting.clear(); };
    } catch { worker = false; }
  }
  if (!worker) return Promise.resolve(buildHouses(json, options));
  return new Promise((yes, no) => { waiting.set(++asked, { yes, no, json, options }); worker.postMessage({ id: asked, json, options }); });
}

/** The piece of land that a file of houses stands on: [x0, z0, x1, z1]. */
function around(json, [x, z]) {
  const b = [1e9, 1e9, -1e9, -1e9]; for (const s of json.solids) for (const [e, n] of s.r) { b[0] = Math.min(b[0], e); b[1] = Math.min(b[1], -n); b[2] = Math.max(b[2], e); b[3] = Math.max(b[3], -n); }
  return [b[0] + x - 20, b[1] + z - 20, b[2] + x + 20, b[3] + z + 20];
}

export async function create(stage) {
  const { T } = stage, object = new T.Group(); object.name = 'houses';
  const [uStoneC, uStoneN, uPlasterN, uScreedC, uScreedN] = await Promise.all([
    stage.texture('tex/limestone_c.webp', { srgb: true }), stage.texture('tex/limestone_n.jpg'), stage.texture('tex/plaster_n.jpg'),
    stage.texture('tex/furn_concrete_c.webp', { srgb: true }), stage.texture('tex/furn_concrete_n.jpg')]);
  const uClock = new T.Vector2(), minutes = () => (Date.now() / 60000 + 180) % 720;                       // since midnight or noon, three hours before London
  const soft = stage.material(HOUSE_SHADER, { uClock, uStoneC, uStoneN, uPlasterN, uScreedC, uScreedN, uReach: new T.Vector2(...{ low: [35, 55], mid: [80, 110] }[stage.quality] || [110, 150]) });
  const material = soft.userData.plain;                 // a house that stands; `soft` is for those that are coming down
  stage.add(object, false);

  const tiles = new Set(), api = { object, material, trees: [], lamps: [], fronts: [], floods: [] };
  const relist = () => { for (const k of ['trees', 'lamps', 'fronts', 'floods']) { api[k].length = 0; for (const t of tiles) api[k].push(...t[k]); } stage.still(); };
  /** One file of solids. lines: the streets round it, so that gates and doors look at them. simple: plain boxes for far away. */
  api.add = async (json, options) => (await api.make(json, options))();
  /**
   * The same out of sight: a Promise of the function that puts it on the stage. at: where the file's origin is, in metres.
   * That function may be told from how high the houses are to come down, in metres; without a word they are there at once.
   */
  api.make = async (json, { lines = api.lines || [], simple = false, at = stage.local(...json.origin), land = null, calm = null, there = [] } = {}) => {
    const box = land && around(json, at), made = await build(json, { at, lines, simple, there, lean: stage.quality === 'low', land: land && crop(land, box), calm: calm && crop(calm, box) });
    return (high = 0) => put(json, made, simple, high);
  };
  const put = (json, made, simple, high) => {
    const geometry = new T.BufferGeometry();
    for (const [name, { data, size, normalized }] of Object.entries(made.attributes)) geometry.setAttribute(name, new T.BufferAttribute(data, size, normalized));
    geometry.setIndex(new T.BufferAttribute(made.index, 1)); geometry.computeBoundingSphere();
    const mesh = new T.Mesh(geometry, material); mesh.name = `houses ${json.name || ''}`; mesh.matrixAutoUpdate = false;
    stage.add(mesh, simple ? 'far' : 'both'); object.add(mesh);
    const row = (born, from) => { const e = mesh.matrix.elements; e[3] = born; e[7] = from; mesh.matrixWorldNeedsUpdate = true; };      // the row that glsl.js reads it from
    const tile = { mesh, trees: made.trees, lamps: made.lamps, fronts: made.fronts, floods: made.floods, until: 0, land() { if (tile.gone) { tile.remove(); return; } tile.until = 0; mesh.material = material; mesh.frustumCulled = true; row(0, 0); },
    /** The middle of the world is somewhere else now, and heights count from the ground there: the houses stand where they stood. */
    move(dx, dz, dy = 0) {
      if (dy) { const { aUp } = geometry.attributes, n = aUp.itemSize; for (let i = 0; i < aUp.array.length; i += n) aUp.array[i] += dy; aUp.needsUpdate = true; for (const list of [made.trees, made.lamps]) for (const o of list) if ('y' in o) o.y += dy; }
      const e = mesh.matrix.elements; e[12] += dx; e[14] += dz; mesh.matrixWorldNeedsUpdate = true; for (const list of [made.trees, made.lamps, made.fronts, made.floods]) for (const o of list) { o.x += dx; o.z += dz; } },
    /** It goes up again and fades, as it once came down. */
    leave(high) {
      if (!high || !mesh.visible || tile.until) { tile.remove(); return; }
      const now = stage.comes(1); tile.gone = true; tile.until = now + 0.9; mesh.material = soft; mesh.frustumCulled = false; row(-now, high);
    },
    remove() {
      if (!tiles.delete(tile)) return;
      object.remove(mesh); const i = stage.casters.indexOf(mesh); if (i >= 0) stage.casters.splice(i, 1);
      geometry.dispose(); relist();
    } };
    if (high) {
      const born = stage.comes(1.5); tile.until = born + 1.5; mesh.material = soft; mesh.frustumCulled = false; row(born, high);      // its middle says nothing while that row is in use
      for (const t of made.trees) t.born = born;
    }
    tiles.add(tile); relist();
    return tile;
  };
  stage.onFrame(() => { const m = minutes(); uClock.set(m * Math.PI / 360, m % 60 * Math.PI / 30); for (const t of tiles) if (t.until && stage.now > t.until) t.land(); });
  api.clear = () => { for (const t of [...tiles]) t.remove(); };
  /** Nothing hangs in the air any more. -> whether something did */
  api.land = () => { let some = false; for (const t of tiles) if (t.until) { t.land(); some = true; } return some; };

  api.lines = [];
  return api;
}
