/**
 * The stage: canvas, camera, sun with its two shadow maps, materials, and the
 * library of textures and models that everything on the street shares.
 *
 * Space: metres about `origin`. x east, y up, z SOUTH (so north is -z).
 */
import * as T from './three.js';
import { shaders } from './glsl.js';
import names from './names.js';
import { get } from './get.js';

/** What each quality costs. `ratio` caps the canvas pixels for one CSS pixel. */
const QUALITY = {
  low: { ratio: 1, near: 1024, far: 512, taps: 4, nearM: 34, farM: 130, size: 512, props: 160 },
  mid: { ratio: 1.5, near: 1536, far: 1024, taps: 6, nearM: 34, farM: 170, size: 1024, props: 260 },
  high: { ratio: 2, near: 2048, far: 2048, taps: 10, nearM: 36, farM: 210, size: 1024, props: 420 },
};

const KIND = { b: Int8Array, B: Uint8Array, h: Int16Array, H: Uint16Array, I: Uint32Array, f: Float32Array };
const GLTYPE = { 5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f' };
const NOTHING = new T.BufferGeometry();
const COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

export async function openStage({ canvas, files = 'lib/', quality = 'high', mode = 'day', origin = [46.6289, 24.8877], keep = false }) {
  const q = QUALITY[quality];
  // three.js opens a canvas with an alpha of its own whatever it is told, and then the page shines through the soft edges of leaves
  const wants = { alpha: false, antialias: true, depth: true, stencil: false, powerPreference: 'high-performance', preserveDrawingBuffer: keep };
  const context = canvas.getContext('webgl2', wants); if (!context) throw new Error('no WebGL2');
  const renderer = new T.WebGLRenderer({ canvas, context, ...wants });
  renderer.toneMapping = T.NoToneMapping;               // our shaders end in what the screen shows
  renderer.outputColorSpace = T.LinearSRGBColorSpace;
  renderer.shadowMap.enabled = false;                   // the sun has its own two maps, below
  renderer.autoClear = false;
  renderer.info.autoReset = false;
  const scene = new T.Scene();
  scene.matrixWorldAutoUpdate = true;
  const camera = new T.PerspectiveCamera(55, 1, 0.3, 6500);

  // --- what every shader knows ------------------------------------------------
  const white = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const black = new T.DataTexture(new Uint8Array([0, 128, 128, 128]), 1, 1);
  white.needsUpdate = black.needsUpdate = true;
  const u = (value) => ({ value });
  const frame = {
    uTime: u(0), uNight: u(0), uSunDir: u(new T.Vector3(0.5, 0.7, 0.4).normalize()), uSunColor: u(new T.Vector3(3, 2.8, 2.5)),
    uSky: u(Array.from({ length: 9 }, () => new T.Vector3())), uEnv: u(white), uEnvLevels: u(5), uHaze: u(new T.Vector3(0.0012, 0.02, 0.1)),
    uAir: u(new T.Vector3(0.9, 0.85, 0.8)), uAirGlow: u(new T.Vector3()), uGlowDir: u(new T.Vector3(0, 0, -1)),
    uExposure: u(1), uTint: u(new T.Vector3(1, 1, 1)), uLook: u(new T.Vector3(1.1, 1.1, 0)), uShadowNear: u(null), uShadowFar: u(null), uShadowNearM: u(new T.Matrix4()), uShadowFarM: u(new T.Matrix4()),
    uShadowSize: u(new T.Vector4(0.04, 0.2, 2, 1.2)), uLampMap: u(black), uLampRect: u(new T.Vector4(-1e6, -1e6, 1e-7, 1e-7)),
    uLampColor: u(new T.Vector3(1, 0.78, 0.5)), uHead: u(new T.Vector4(0, 0, 0, 0)), uHeadDir: u(new T.Vector3(0, 0, -1)), uHeadUp: u(new T.Vector3(0, 1, 0)), uGround: u(0), uNow: u(0), uCame: u(new T.Vector4()),
  };

  // --- materials --------------------------------------------------------------
  const made = [], fresh = { materials: [], pictures: [] };      // fresh: what the graphics card has not got yet
  /** A material from the description that `shaders()` in glsl.js explains. `values` are its own uniforms. */
  function material(def, values = {}) {
    const text = shaders(def, q.taps);
    const uniforms = { ...frame };
    for (const [k, v] of Object.entries(values)) uniforms[k] = v && typeof v === 'object' && 'value' in v ? v : u(v);
    const common = { uniforms, glslVersion: T.GLSL3, side: def.side ?? T.FrontSide };
    const m = new T.RawShaderMaterial({ ...common, name: def.name, vertexShader: text.vertex, fragmentShader: text.fragment, transparent: !!def.blend,
      depthWrite: def.depthWrite ?? !def.blend, depthTest: def.depthTest ?? true, blending: def.add ? T.AdditiveBlending : T.NormalBlending,
      polygonOffset: !!def.lift, polygonOffsetFactor: -(def.lift || 0), polygonOffsetUnits: -(def.lift || 0) * 4 });
    m.userData.depth = new T.RawShaderMaterial({ ...common, name: `${def.name} shadow`, vertexShader: text.vertex, fragmentShader: text.depth,
      side: def.shadowSide ?? (def.side === T.DoubleSide || def.cut ? T.DoubleSide : T.BackSide), colorWrite: false });
    // the same for things that are on their way in, as long as they are
    if (def.comes === 'soft') m.userData.plain = material({ ...def, comes: false }, values);
    made.push(m); fresh.materials.push(m);
    return m;
  }

  // --- the sun's two maps: sharp close by, coarse further out ---------------------
  const SEE = 0, NEAR = 1, FAR = 2;                     // layers
  const shadowMap = (n) => {
    const t = new T.WebGLRenderTarget(n, n, { format: T.RedFormat, type: T.UnsignedByteType, minFilter: T.NearestFilter, magFilter: T.NearestFilter });
    t.depthTexture = new T.DepthTexture(n, n, T.UnsignedIntType);
    t.depthTexture.format = T.DepthFormat;
    t.depthTexture.compareFunction = T.LessEqualCompare;
    t.depthTexture.minFilter = t.depthTexture.magFilter = T.LinearFilter;
    return t;
  };
  const sun = { near: shadowMap(q.near), far: shadowMap(q.far), cam: new T.OrthographicCamera(), farAt: null, farDirty: true };
  frame.uShadowNear.value = sun.near.depthTexture;
  frame.uShadowFar.value = sun.far.depthTexture;
  const HALF = new T.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
  /** Metres towards the sun from which something still throws its shadow here: by day that is a tower of 600 m, in the evening one of 180. */
  const BACK = 1000;
  const casters = [];
  const focus = new T.Vector3();                        // where the car is
  const look = new T.Vector3(0, 0, -1);                 // where it goes

  function drawShadow(target, half, layer, matrix, centre) {
    const cam = sun.cam, dir = frame.uSunDir.value, texel = (2 * half) / target.width;
    cam.left = cam.bottom = -half; cam.right = cam.top = half; cam.near = 1; cam.far = 450 + BACK;
    cam.position.copy(centre).addScaledVector(dir, BACK);
    cam.up.set(0, Math.abs(dir.y) > 0.99 ? 0 : 1, Math.abs(dir.y) > 0.99 ? -1 : 0);
    cam.lookAt(centre);
    cam.updateMatrixWorld(true);
    // moves in whole texels, or the edges of shadows crawl while the car drives
    const p = new T.Vector3().applyMatrix4(cam.matrixWorldInverse), snap = (x) => Math.round(x / texel) * texel - x;
    const e = cam.matrixWorld.elements, dx = -snap(p.x), dy = -snap(p.y);
    cam.position.set(cam.position.x + e[0] * dx + e[4] * dy, cam.position.y + e[1] * dx + e[5] * dy, cam.position.z + e[2] * dx + e[6] * dy);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    matrix.copy(HALF).multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);
    cam.layers.set(layer);
    for (const m of casters) { m.userData.look = m.material; m.material = m.material.userData.depth; }
    renderer.setRenderTarget(target);
    renderer.clear(true, true, false);
    renderer.render(scene, cam);
    for (const m of casters) m.material = m.userData.look;
    renderer.setRenderTarget(null);
  }

  // --- the library ------------------------------------------------------------
  const cache = new Map();
  /** What failed is forgotten, or one bad moment on the road would last until the page is loaded again. */
  const once = (key, make) => { if (!cache.has(key)) cache.set(key, make().catch((why) => { cache.delete(key); throw why; })); return cache.get(key); };
  /** Where a file of the library is. When the page is built every file gets a fingerprint in its name, and names.js knows it. */
  const url = (path) => files + (names?.[path] ?? path);
  const read = async (path, how) => { const r = await get(url(path), how); if (r === null) throw new Error(`the library has no ${path}`); return r; };
  /** A picture from the library. The top row of the picture is v = 0. srgb for colours, not for normals and roughness. */
  const texture = (path, { srgb = false, repeat = true, aniso = 8, mips = true } = {}) => once(`${path}|${srgb}`, async () => {
    const bitmap = await createImageBitmap(await read(path, 'blob'), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const t = new T.Texture(bitmap);
    t.flipY = false;
    t.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace;
    t.wrapS = t.wrapT = repeat ? T.RepeatWrapping : T.ClampToEdgeWrapping;
    t.anisotropy = Math.min(aniso, renderer.capabilities.getMaxAnisotropy());
    t.generateMipmaps = mips;
    if (!mips) t.minFilter = T.LinearFilter;
    t.needsUpdate = true; fresh.pictures.push(t);
    return t;
  });
  const json = (path) => once(path, () => read(path, 'json'));
  const binary = (path) => once(path, () => read(path, 'arrayBuffer'));
  /**
   * A model (.glb, plain or with small number types, no compression).
   * -> [{name, geometry, matrix, material: the glTF material, parent}], pictures through `picture(index, srgb)`.
   */
  const model = (path) => once(path, async () => {
    const buf = await binary(path), v = new DataView(buf);
    if (v.getUint32(0, true) !== 0x46546c67) throw new Error(`${path} is not a .glb`);
    const jl = v.getUint32(12, true), g = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl))), at0 = 28 + jl;
    const accessor = (i) => {
      const a = g.accessors[i], b = g.bufferViews[a.bufferView], K = KIND[GLTYPE[a.componentType]], n = COUNT[a.type];
      const at = at0 + (b.byteOffset || 0) + (a.byteOffset || 0), size = K.BYTES_PER_ELEMENT;
      if (b.byteStride && b.byteStride !== n * size) {
        const inter = new T.InterleavedBuffer(new K(buf.slice(at0 + (b.byteOffset || 0), at0 + (b.byteOffset || 0) + b.byteLength)), b.byteStride / size);
        return new T.InterleavedBufferAttribute(inter, n, (a.byteOffset || 0) / size, !!a.normalized);
      }
      return new T.BufferAttribute(new K(buf.slice(at, at + a.count * n * size)), n, !!a.normalized);
    };
    const NAMES = { POSITION: 'position', NORMAL: 'normal', TEXCOORD_0: 'uv', TEXCOORD_1: 'uv1', COLOR_0: 'color' };
    const parts = [];
    const walk = (i, up, parent) => {
      const n = g.nodes[i], m = new T.Matrix4();
      if (n.matrix) m.fromArray(n.matrix);
      else m.compose(new T.Vector3(...(n.translation || [0, 0, 0])), new T.Quaternion(...(n.rotation || [0, 0, 0, 1])), new T.Vector3(...(n.scale || [1, 1, 1])));
      const matrix = up.clone().multiply(m);
      if (n.mesh !== undefined) {
        for (const p of g.meshes[n.mesh].primitives) {
          const geometry = new T.BufferGeometry();
          for (const [k, a] of Object.entries(p.attributes)) if (NAMES[k]) geometry.setAttribute(NAMES[k], accessor(a));
          if (p.indices !== undefined) geometry.setIndex(accessor(p.indices));
          parts.push({ name: n.name || g.meshes[n.mesh].name || '', parent, geometry, matrix, material: g.materials ? g.materials[p.material] || {} : {} });
        }
      }
      for (const c of n.children || []) walk(c, matrix, n.name || parent);
    };
    for (const i of g.scenes[g.scene || 0].nodes) walk(i, new T.Matrix4(), '');
    parts.picture = (i, srgb) => once(`${path}#${i}|${srgb}`, async () => {
      const im = g.images[g.textures[i].source ?? g.textures[i].extensions.EXT_texture_webp.source], b = g.bufferViews[im.bufferView];
      const t = new T.Texture(await createImageBitmap(new Blob([buf.slice(at0 + (b.byteOffset || 0), at0 + (b.byteOffset || 0) + b.byteLength)], { type: im.mimeType }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }));
      t.flipY = false; t.wrapS = t.wrapT = T.RepeatWrapping; t.colorSpace = srgb ? T.SRGBColorSpace : T.NoColorSpace; t.anisotropy = 8; t.needsUpdate = true; fresh.pictures.push(t);
      return t;
    });
    return parts;
  });

  // --- places ------------------------------------------------------------------
  const north = 111132; let east = 111320 * Math.cos(origin[1] * Math.PI / 180);
  const each = [], modes = []; let busy = Promise.resolve(), gone = false;
  const stage = {
    T, renderer, scene, camera, frame, quality, q, mode, origin, focus, look, casters, white, material, texture, model, json, binary, url,
    /** longitude, latitude -> [x, z] */
    local: (lon, lat) => [(lon - origin[0]) * east, -(lat - origin[1]) * north],
    lonlat: (x, z) => [origin[0] + x / east, origin[1] - z / north],
    /** A new middle of the world, for a journey that has gone so far that the numbers get coarse. Everything placed before has to be placed again. */
    setOrigin(lon, lat) { origin[0] = lon; origin[1] = lat; east = 111320 * Math.cos(lat * Math.PI / 180); sun.farAt = null; sun.farDirty = true; },
    /** Put something on the stage. shadow: 'both' | 'near' (small or moving things) | 'far' | false. */
    add(object, shadow = 'both') {
      object.traverse((m) => {
        if (!m.isMesh) return;
        if (shadow) {
          if (shadow !== 'far') m.layers.enable(NEAR);
          if (shadow !== 'near') m.layers.enable(FAR);
          casters.push(m);
        }
      });
      scene.add(object);
      sun.farDirty = true;
      return object;
    },
    /** Call after moving or changing something that casts a far shadow. */
    still() { sun.farDirty = true; },
    /** fn(seconds since the last frame) */
    onFrame(fn) { each.push(fn); },
    /** fn('day' | 'evening' | 'night'), called at once and on every change */
    onMode(fn) { modes.push(fn); fn(stage.mode); },
    setMode(m) { stage.mode = m; for (const fn of modes) fn(m); sun.farDirty = true; },
    /** What is seen in the middle of the picture moves to the middle of what `inset` leaves free of it, in pixels of the page. */
    resize(w, h, ratio = Math.min(globalThis.devicePixelRatio || 1, q.ratio), { left = 0, bottom = 0 } = {}) {
      renderer.setPixelRatio(ratio);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      if (left || bottom) camera.setViewOffset(w, h, -left / 2, bottom / 2, w, h); else camera.clearViewOffset();
      camera.updateProjectionMatrix();
    },
    /** dt: seconds as the car counts them. gap: as the clock on the wall does; what comes in goes by that one, or it would crawl where the pictures come slowly. */
    render(dt = 0, gap = dt) {
      frame.uTime.value += dt; frame.uNow.value += gap;
      for (const fn of each) fn(dt);
      renderer.info.reset();
      const c = frame.uSunColor.value;
      if (c.x + c.y + c.z > 0) {
        const near = new T.Vector3().copy(focus).addScaledVector(look, q.nearM * 0.45);
        const far = new T.Vector3().copy(focus).addScaledVector(look, q.farM * 0.45);
        frame.uShadowSize.value.x = (2 * q.nearM) / q.near;
        frame.uShadowSize.value.y = (2 * q.farM) / q.far;
        drawShadow(sun.near, q.nearM, NEAR, frame.uShadowNearM.value, near);
        if (sun.farDirty || !sun.farAt || sun.farAt.distanceTo(far) > q.farM * 0.12) {
          drawShadow(sun.far, q.farM, FAR, frame.uShadowFarM.value, far);
          sun.farAt = far; sun.farDirty = false;
        }
      }
      camera.layers.set(SEE);
      renderer.setRenderTarget(null);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);
    },
    /** Seconds since the curtain went up, and until when something is still on its way in. */
    get now() { return frame.uNow.value; }, until: 0,
    /** Something comes in from this moment on, for so many seconds. -> when it began, for the bottom row of its matrix (COMES in glsl.js) */
    comes(seconds) { stage.until = Math.max(stage.until, stage.now + seconds); return stage.now + 1e-3; },
    /** Everything that is still on its way is there at once. For tests and pictures. */
    land() { frame.uNow.value = Math.max(frame.uNow.value, stage.until) + 0.1; },
    /**
     * What was made since the last time is handed to the graphics card, beside the picture: programs in the background, pictures one
     * by one with a breath between them. Whoever waits for it before showing a thing does not make the picture stand still.
     */
    ready() {
      const materials = fresh.materials.splice(0), pictures = fresh.pictures.splice(0), before = busy;
      return busy = (async () => {
        const all = new T.Scene(); for (const m of materials) for (const one of [m, m.userData.depth]) all.add(new T.Mesh(NOTHING, one));
        await Promise.all([before, materials.length && renderer.compileAsync(all, camera)]);                 // what somebody else has begun may be what this one needs
        for (const t of pictures) { if (gone) return; renderer.initTexture(t); await new Promise((ok) => { setTimeout(ok); }); }
      })();
    },
    dispose() { gone = true; for (const m of made) { m.userData.depth.dispose(); m.dispose(); } sun.near.dispose(); sun.far.dispose(); renderer.dispose(); renderer.forceContextLoss(); },
  };
  return stage;
}
