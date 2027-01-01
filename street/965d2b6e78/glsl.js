/**
 * The light of the street, as plain GLSL ES 3.00.
 *
 * The website and the phone app compile the same text, so a wall looks the
 * same in both. Nothing in here may lean on three.js.
 *
 * Space: metres. x east, y up, z SOUTH, about an origin near the car.
 * Colours are linear. A white wall that faces the midday sun comes out near 1.
 */

/** Known to every shader. `core.js` sets them once a frame. */
export const FRAME = /* glsl */`
uniform mat4 viewMatrix, projectionMatrix;
uniform vec3 cameraPosition;
uniform float uTime;            // seconds
uniform float uNight;           // 0 by day, 1 at night. Lamps, windows and lights follow it
uniform vec3 uSunDir;           // towards the sun, or the moon at night
uniform vec3 uSunColor;         // its light on a surface that faces it
uniform vec3 uSky[9];           // light of sky and ground from all sides, spherical harmonics, already divided by PI
uniform sampler2D uEnv;         // sky and ground around, equirectangular, blurred more on each level
uniform float uEnvLevels;       // number of levels - 1; roughness 1 is the last
uniform vec3 uHaze;             // thickness for each metre at the ground, thinning for each metre up, strength of the narrow glow by the sun
uniform vec3 uAir, uAirGlow;    // colour of thick haze, and what comes on top towards uGlowDir
uniform vec3 uGlowDir;          // towards the sun; at night towards the lights of the city
uniform float uExposure;
uniform vec3 uTint;             // white balance
uniform vec3 uLook;             // contrast, saturation, lift of the darkest parts
uniform highp sampler2DShadow uShadowNear, uShadowFar;
uniform mat4 uShadowNearM, uShadowFarM;
uniform vec4 uShadowSize;       // metres a texel near, far; softness in texels near, far
uniform sampler2D uLampMap;     // street lamps around: r light on the ground, gb direction to the lamps, a their height
uniform vec4 uLampRect;         // west edge x, north edge z, 1 / width, 1 / depth
uniform vec3 uLampColor;
uniform vec4 uHead;             // the car's headlights: place, and how bright
uniform vec3 uHeadDir;          // where they point
uniform vec3 uHeadUp;           // up for the car: a road that climbs tilts its beams
uniform float uGround;          // height of the ground under the car; haze lies on it
uniform float uNow;             // seconds by the clock on the wall, for what is just coming in
uniform vec4 uCame;             // where the car stood when the town around it began to come: x, z; how far from there the ground shows, and how softly it ends (0: it lies everywhere)
`;

export const NOISE = /* glsl */`
float hash1(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec2 hash2(vec2 p) { vec3 q = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); q += dot(q, q.yzx + 33.33); return fract((q.xx + q.yz) * q.zy); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash1(i), hash1(i + vec2(1, 0)), f.x), mix(hash1(i + vec2(0, 1)), hash1(i + vec2(1, 1)), f.x), f.y);
}
float fbm(vec2 p) { float s = 0., a = .5; for (int i = 0; i < 4; i++) { s += a * noise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p; a *= .5; } return s; }
`;

/** Fragment side: what a surface is, and how light falls on it. */
export const LIGHT = /* glsl */`
const float PI = 3.14159265;
vec3 gFlat;                     // the place with its height counted from the ground there, on a slope as on level land

struct Surface {
  vec3 color;       // its own colour, linear
  float rough;      // 0 mirror, 1 chalk
  float metal;
  vec3 normal;      // in the world, length 1
  float ao;         // 1 open, 0 closed in
  vec3 glow;        // light it gives off itself
  float alpha;
  float clear;      // a coat of lacquer over it, 0 to 1
  float thin;       // light that comes through from behind, for leaves and cloth
  float sun;        // 1 open to the sun, 0 in a shade that no shadow map knows, like the one of a window's own reveal
};

vec2 around(vec3 d) { return vec2(atan(d.x, -d.z) / (2. * PI) + .5, acos(clamp(d.y, -1., 1.)) / PI); }   // north in the middle, up at the top

vec3 skyLight(vec3 n) {
  return max(uSky[0] + uSky[1] * n.y + uSky[2] * n.z + uSky[3] * n.x + uSky[4] * (n.x * n.y) + uSky[5] * (n.y * n.z)
    + uSky[6] * (3. * n.z * n.z - 1.) + uSky[7] * (n.x * n.z) + uSky[8] * (n.x * n.x - n.y * n.y), vec3(0.));
}
vec3 mirrored(vec3 d, float rough) { return textureLod(uEnv, around(d), rough * uEnvLevels).rgb; }

/** What shiny things see at eye level: a low dark row of houses and trees before the sky, and the road below. */
vec3 street(vec3 d, float rough) {
  float a = atan(d.x, -d.z) * 7., i = floor(a), f = fract(a), top = mix(.05 + .11 * hash1(vec2(i, 3.)), .05 + .11 * hash1(vec2(i + 1., 3.)), smoothstep(.45, .55, f)), w = .012 + fwidth(d.y);
  vec3 up = skyLight(vec3(0., 1., 0.));
  return mix(mix(up * .10, up * vec3(.34, .29, .23), smoothstep(-w, w, d.y)), mirrored(d, rough), smoothstep(-w, w, d.y - top));
}

float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }

float disc(highp sampler2DShadow map, vec3 p, float r) {
  float a = ign(gl_FragCoord.xy) * 2. * PI, s = 0.;
  for (int i = 0; i < SHADOW_TAPS; i++) {
    float k = sqrt((float(i) + .5) / float(SHADOW_TAPS)), t = a + float(i) * 2.3999632;
    s += texture(map, vec3(p.xy + r * k * vec2(cos(t), sin(t)), p.z));
  }
  return s / float(SHADOW_TAPS);
}

/** 1 in the sun, 0 in the shade. n is the flat normal of the face, not the bumpy one. */
float sunShade(vec3 world, vec3 n) {
  float lean = 1. - clamp(dot(n, uSunDir), 0., 1.);
  vec3 p = (uShadowNearM * vec4(world + n * uShadowSize.x * (1. + 2. * lean), 1.)).xyz;
  vec3 f = (uShadowFarM * vec4(world + n * uShadowSize.y * (1. + 2. * lean), 1.)).xyz;
  vec2 e = abs(p.xy - .5), g = abs(f.xy - .5);
  float inNear = 1. - smoothstep(.42, .48, max(e.x, e.y)), inFar = 1. - smoothstep(.44, .49, max(g.x, g.y)), s = 1.;
  if (inNear < 1. && inFar > 0.) s = mix(1., disc(uShadowFar, f, uShadowSize.w / float(textureSize(uShadowFar, 0).x)), inFar);
  if (inNear > 0.) s = mix(s, disc(uShadowNear, p, uShadowSize.z / float(textureSize(uShadowNear, 0).x)), inNear);
  return s;
}

float ggx(float nh, float a) { float k = a / max(1. - nh * nh + nh * nh * a * a, 1e-5); return k * k / PI; }
float smith(float nv, float nl, float a) { return .5 / max(mix(2. * nl * nv, nl + nv, a), 1e-4); }
vec3 fresnel(vec3 f0, float vh) { return f0 + (clamp(50. * f0.g, 0., 1.) - f0) * pow(1. - vh, 5.); }

/** One lamp of light: l towards it, c its light on a surface that faces it. */
vec3 lit(Surface s, vec3 v, vec3 l, vec3 c) {
  float nl = clamp(dot(s.normal, l), 0., 1.), nv = max(dot(s.normal, v), 1e-3), a = max(s.rough * s.rough, .002);
  vec3 h = normalize(l + v), f0 = mix(vec3(.04), s.color, s.metal), base = s.color * (1. - s.metal);
  float nh = clamp(dot(s.normal, h), 0., 1.), vh = clamp(dot(v, h), 0., 1.);
  vec3 f = fresnel(f0, vh), r = (base * (1. - f) + f * min(ggx(nh, a) * smith(nv, nl, a) * PI, 60.)) * nl;
  if (s.clear > 0.) { float k = s.clear * fresnel(vec3(.04), vh).r; r = r * (1. - k) + k * min(ggx(nh, .003) * smith(nv, nl, .05) * PI, 400.) * nl; }
  if (s.thin > 0.) r += base * s.thin * clamp(dot(-s.normal, l) * .7 + .3 * pow(clamp(dot(-v, l), 0., 1.), 4.), 0., 1.);
  return r * c;
}

/** Light of the street lamps, read from the map of lamps around. */
vec3 lampLight(Surface s, vec3 world, vec3 v) {
  vec2 q = (world.xz - uLampRect.xy) * uLampRect.zw;
  if (uNight <= 0. || any(lessThan(q, vec2(0.))) || any(greaterThan(q, vec2(1.)))) return vec3(0.);
  vec4 m = texture(uLampMap, q);
  float high = m.a * 16., up = clamp((high - gFlat.y) / max(high, 1.), 0., 1.);
  vec3 l = normalize(vec3((m.g - .5) * 48., max(high - gFlat.y, .4), (m.b - .5) * 48.));
  return lit(s, v, l, uLampColor * m.r * smoothstep(0., .25, up) * (1. + 1.2 * (1. - up)) * uNight / max(l.y, .25));
}

/** The car's own headlights, with the level cut-off that dipped beams have. */
vec3 headLight(Surface s, vec3 world, vec3 v) {
  if (uHead.w <= 0.) return vec3(0.);
  vec3 d = world - uHead.xyz; float r = length(d); d /= max(r, .01);
  float low = dot(d, uHeadUp), ahead = dot(normalize(d - uHeadUp * low), uHeadDir), side = smoothstep(.74, .97, ahead) * smoothstep(-.44, -.13, low), beam = smoothstep(.035, -.03, low);
  vec3 l = normalize(-d + vec3(0., .20 * max(s.normal.y, 0.), 0.));                 // a road is hit so flat that nothing would come back
  return lit(s, v, l, vec3(1., .95, .86) * uHead.w * side * (beam + .035) * 190. / (12. + r * r));
}

vec3 shade(Surface s, vec3 world, vec3 flatNormal) {
  vec3 v = normalize(cameraPosition - world), n = s.normal;
  float nv = clamp(dot(n, v), 1e-3, 1.);
  vec3 f0 = mix(vec3(.04), s.color, s.metal), base = s.color * (1. - s.metal);
  // light from the whole sky and from the ground
  vec4 k = s.rough * vec4(-1., -.0275, -.572, .022) + vec4(1., .0425, 1.04, -.04);
  float a = min(k.x * k.x, exp2(-9.28 * nv)) * k.x + k.y;
  vec2 ab = vec2(-1.04, 1.04) * a + k.zw;
  float so = clamp(pow(nv + s.ao, exp2(-16. * s.rough - 1.)) - 1. + s.ao, 0., 1.);
  vec3 c = base * skyLight(n) * s.ao + mirrored(reflect(-v, n), s.rough) * (f0 * ab.x + ab.y) * so;
  if (s.thin > 0.) c += base * s.thin * skyLight(-n) * s.ao * .6;
  if (s.clear > 0.) { float f = s.clear * (.04 + .96 * pow(1. - nv, 5.)); c = c * (1. - f) + street(reflect(-v, n), .02) * f * so; }
  // the sun, or the moon
  if (dot(uSunColor, uSunColor) > 0.) c += lit(s, v, uSunDir, uSunColor * s.sun * sunShade(world, flatNormal));
  c += lampLight(s, world, v) * mix(1., s.ao, .5);
  c += headLight(s, world, v);
  return c + s.glow;
}

/** The colour of endless haze in a direction. The sky ends in exactly this at the horizon. */
vec3 air(vec3 d) {
  float g = clamp(.5 + .5 * dot(d, uGlowDir), 0., 1.), w = g * g, n = w * w; n *= n; n *= n; n *= n; n *= n;     // g^4 and g^64
  return uAir + uAirGlow * (w * w + uHaze.z * n);
}

/** Air between here and there takes on the colour of the horizon behind it. */
vec3 haze(vec3 c, vec3 world) {
  vec3 d = world - cameraPosition; float r = length(d); d /= max(r, 1e-3);
  float up = uHaze.y * d.y, way = abs(up) < 1e-5 ? r : (1. - exp(-up * r)) / up;
  float over = max(cameraPosition.y - uGround, 0.);            // who has gone up to see further is to see further
  float thick = 1. - exp(-uHaze.x * mix(1., .4, smoothstep(40., 260., over)) * exp(-uHaze.y * over) * way);
  return mix(c, air(vec3(d.x, max(d.y, 0.), d.z)), thick);
}

/**
 * From light to what a screen can show: exposure, white balance, then the AgX curve (Troy Sobotka). Its shoulder is long and soft,
 * and very bright colours go pale instead of turning into flat yellow or cyan. The short form of the curve, the two matrices and the
 * polynomial, is by Benjamin Wrensch: MIT License, Copyright (c) 2024 Missing Deadlines (Benjamin Wrensch),
 * https://iolite-engine.com/blog_posts/minimal_agx_implementation. The text of that licence stands at the top of three.js.
 */
vec3 film(vec3 c) {
  c = max(c * uExposure * uTint, vec3(0.));
  c = mat3(.842479062, .042328242, .042375655, .078433600, .878468636, .078433600, .079223745, .079166127, .879142974) * c;
  c = clamp((log2(max(c, vec3(1e-7))) + 12.47393) / 16.5, 0., 1.);
  vec3 x2 = c * c, x4 = x2 * x2;
  c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + .4298 * x2 + .1191 * c - .00232;
  c = pow(max(c, vec3(0.)), vec3(uLook.x)) * (1. - uLook.z) + uLook.z; c *= mix(1.15, 1., uNight);
  c = mix(vec3(dot(c, vec3(.2126, .7152, .0722))), c, uLook.y);
  c = mat3(1.196879005, -.052896852, -.052971636, -.098020881, 1.151903130, -.098043450, -.099029744, -.098961177, 1.151073673) * c;
  return clamp(c, 0., 1.) + (ign(gl_FragCoord.xy + 17.) - .5) / 255.;
}

/** A normal from a picture, without tangents in the mesh. t is the picture's value, -1 to 1, green up. */
vec3 bumped(vec3 n, vec3 world, vec2 uv, vec3 t) {
  vec3 dx = dFdx(world), dy = dFdy(world); vec2 ux = dFdx(uv), uy = dFdy(uv);
  vec3 px = cross(dy, n), py = cross(n, dx), T = px * ux.x + py * uy.x, B = px * ux.y + py * uy.y;
  float k = inversesqrt(max(max(dot(T, T), dot(B, B)), 1e-20));
  return normalize(mat3(T * k, B * k, n) * vec3(t.x, -t.y, t.z));
}
`;

/**
 * What is just coming in. The clock says since when: `born`, the seconds of uNow at that moment, stands in the bottom row of
 * the thing's own matrix, which is 0 0 0 for everything that has been there all along. Nothing else reads that row.
 * One thing after the other, from the car outwards. -> how far it is on its way, 0 to 1; below 0 it is not to be seen yet.
 * With a minus before `born` the thing leaves from that moment on, the same way back.
 */
const COMES = /* glsl */`
float coming(float born, float wait) { return born > 0. ? min((uNow - born - wait) / .85, 1.) : born < 0. ? 1. - (uNow + born) / .85 : 1.; }
float above(float k) { float q = 1. - clamp(k, 0., 1.); return q * q * q; }                     // quick at first, and it lands softly
`;

const list = (a, how) => (a || []).map((v) => {
  const flat = v.startsWith('flat ');
  return `${flat ? 'flat ' : ''}${how} ${flat ? v.slice(5) : v};`;
}).join('\n');

/**
 * Whole shaders from a short description. Used by the website and, through
 * tools/shaders.mjs, by the phone app.
 *
 *   name        for error messages
 *   attributes  ['vec2 uv', 'vec4 aSeed']   besides position and normal
 *   varyings    ['vec2 vUv', 'flat int vKind']
 *   uniforms    declarations of its own uniforms, as text
 *   shape       GLSL: void shape(inout vec3 p, inout vec3 n)      in the object's own space; set the varyings here
 *   place       GLSL: void place(inout vec3 p, inout vec3 n)      in the world, for wind
 *   surface     GLSL: void surface(inout Surface s)               vWorld and vNormal are known
 *   cut         GLSL: bool cut()                                  true where there is a hole, for leaves and fences
 *   raw         GLSL: vec3 raw()                                  light as it is, without the sun: sky, glows
 *   instanced, haze (default true), defines {}
 *   foot        GLSL: how high the ground is under a mesh that is not lifted; without it, where its matrix puts it
 *   comes       it may be a thing that is just coming in, from above (COMES). An instanced one grows out of its foot meanwhile.
 *               'soft': one mesh with many things in it, each with its own `wait` in the fourth byte of the normal, below 0 for what
 *               stands there already; it is dissolved at first. Costs the card more than a plain one: only for as long as something in it is on its way
 *   bare        ground: it begins at the car and runs outwards over plain sand when a town comes in (uCame)
 *   lifted      the mesh lies on the land: `position` counts from the ground, and aUp says how high the ground is
 *               there and how it leans (land.js). vWorld stays the place above level ground, so that no surface has
 *               to know about slopes; real(p) is where it is on the stage
 */
export function shaders(def, taps = 8) {
  const seen = (text) => (def.lifted ? (text || '').replace(/\bcameraPosition\b/g, 'eye()') : text || '');      // who looks at a slope stands lower or higher above it
  const soft = def.comes === 'soft';
  const defines = Object.entries({ SHADOW_TAPS: taps, ...(def.instanced ? { INSTANCED: 1 } : {}), ...(def.defines || {}) })
    .map(([k, v]) => `#define ${k} ${v}`).join('\n');
  const vertex = `precision highp float;
${defines}
${FRAME.replace(/uniform (highp )?sampler2D.*\n/g, '')}
uniform mat4 modelMatrix;
in vec3 position;
in ${soft ? 'vec4' : 'vec3'} normal;
${soft ? 'flat out float vCome;' : ''}
#ifdef INSTANCED
in mat4 instanceMatrix;
#endif
${list(def.attributes, 'in')}
${def.lifted ? 'in vec3 aUp;\nout vec3 vUpon;' : 'flat out float vFoot;'}
out vec3 vWorld;
out vec3 vNormal;
${list(def.varyings, 'out')}
${def.uniforms || ''}
${NOISE}
${def.comes ? COMES : ''}
${def.shape || 'void shape(inout vec3 p, inout vec3 n) {}'}
${def.place || 'void place(inout vec3 p, inout vec3 n) {}'}
void main() {
  vec3 p = position, n = normal.xyz;
  shape(p, n);
#ifdef INSTANCED
  mat4 m = modelMatrix * instanceMatrix;
#else
  mat4 m = modelMatrix;
#endif
  p = (m * vec4(p, 1.)).xyz;
  n = normalize(mat3(m) * n);
  place(p, n);
  vWorld = p;
  vNormal = n;
  ${def.lifted ? 'vUpon = aUp; p.y += aUp.x;' : `vFoot = ${def.foot || 'm[3].y'};`}
${!def.comes ? '' : soft ? `  float k = normal.w < 0. ? 1. : coming(m[0][3], normal.w * .6); vCome = k; p.y += m[1][3] * above(k);` : `  float k = coming(m[0][3], distance(m[3].xz, uCame.xy) * .003); vec3 foot = vec3(m[3].x, ${def.foot || 'm[3].y'}, m[3].z);
  if (k < 1.) p = foot + (p - foot) * smoothstep(0., .55, k) + vec3(0., 7. * above(k), 0.);`}
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
${def.comes ? '  if (k <= 0.) gl_Position = vec4(2., 2., 2., 1.);' : ''}
}
`;
  const head = `precision highp float;
precision highp int;
${defines}
${FRAME}
in vec3 vWorld;
in vec3 vNormal;
${def.lifted ? `in vec3 vUpon;
vec3 real(vec3 p) { return p + vec3(0., vUpon.x, 0.); }
vec3 eye() { return cameraPosition - vec3(0., vUpon.x, 0.); }
vec3 leant(vec3 n) { return normalize(n - vec3(vUpon.y, 0., vUpon.z) * n.y); }` : `flat in float vFoot;
vec3 real(vec3 p) { return p; }`}
${list(def.varyings, 'in')}
${def.uniforms || ''}
${NOISE}
${LIGHT}
${seen(def.cut)}
${soft ? `flat in float vCome;
bool dissolved() { return ign(gl_FragCoord.xy) > smoothstep(0., .5, vCome); }` : ''}
out vec4 outColor;
`;
  const gone = `${soft ? '  if (dissolved()) discard;\n' : ''}${def.cut ? '  if (cut()) discard;' : ''}`;
  const fragment = def.raw ? `${head}
${def.raw}
void main() {
${gone}
  outColor = vec4(film(raw()), 1.);
}
` : `${head}
${seen(def.surface)}
void main() {
${gone}
  gFlat = ${def.lifted ? 'vWorld' : 'vWorld - vec3(0., vFoot, 0.)'};
  Surface s;
  vec3 n = normalize(gl_FrontFacing ? vNormal : -vNormal);
  s.color = vec3(.5); s.rough = .8; s.metal = 0.; s.normal = n; s.ao = 1.; s.glow = vec3(0.); s.alpha = 1.; s.clear = 0.; s.thin = 0.; s.sun = 1.;
  surface(s);
${def.lifted ? '  s.normal = leant(s.normal); n = leant(n);\n' : ''}  vec3 c = shade(s, real(vWorld), n);
${def.bare ? `  if (uCame.w > 0.) {                                            // the same sand as below the horizon of the sky
    vec3 sand = vec3(.34, .275, .20) * (uSunColor * max(uSunDir.y, 0.) + skyLight(vec3(0., 1., 0.)));
    c = mix(c, sand, smoothstep(uCame.z - uCame.w, uCame.z, distance(vWorld.xz, uCame.xy)));
  }
` : ''}  outColor = vec4(film(${def.haze === false ? 'c' : 'haze(c, real(vWorld))'}), s.alpha);
}
`;
  // what the sun sees: only the outline counts
  const depth = `${head}
void main() {
${gone}
  outColor = vec4(1.);
}
`;
  return { vertex, fragment, depth: def.cut || soft ? depth : 'precision mediump float;\nout vec4 outColor;\nvoid main() { outColor = vec4(1.); }\n' };
}
