import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { SMAAPass } from "three/addons/postprocessing/SMAAPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

const stage = document.getElementById("stage");
const canvas = document.getElementById("sceneCanvas");
const heroPoster = document.getElementById("heroPoster");
const lightsToggle = document.getElementById("lightsToggle");
const lightsState = document.getElementById("lightsState");
const menuToggle = document.getElementById("menuToggle");
const controlsDrawer = document.getElementById("controlsDrawer");
const angleReadout = document.getElementById("angleReadout");
const elevReadout = document.getElementById("elevReadout");
const viewLabel = document.getElementById("viewLabel");
const scrollHint = document.getElementById("scrollHint");
const loadScrim = document.getElementById("loadScrim");
const loadingBar = document.getElementById("loadingBar");
const loadingLabel = document.getElementById("loadingLabel");
const loadingStats = document.getElementById("loadingStats");
const loadingFill = document.getElementById("loadingFill");
const progressFill = document.getElementById("progressFill");

// ---------------------------------------------------------------------------
// Renderer + AgX Tone Mapping
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false, // 4× MSAA + SMAA in EffectComposer
  powerPreference: "high-performance",
  alpha: false,
  stencil: false,
});
const getDpr = () => Math.min(window.devicePixelRatio || 1, 2);
let dpr = getDpr();
renderer.setPixelRatio(dpr);
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = 0.98;
renderer.shadowMap.enabled = false;
const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x070807);
scene.fog = new THREE.FogExp2(0x090a08, 0.017);

// Exact Cam_02_r32_hero_front34 converted Blender Z-up -> Three.js Y-up
const ORBIT_TARGET = new THREE.Vector3(0.0, 0.64, 0.0);
const START_X = 4.9;
const START_Z = -6.2;
const BASE_RADIUS = Math.hypot(START_X, START_Z); // 7.903 m
const MIN_RADIUS = 3.2;  // tight close-up zoom (Z)
const MAX_RADIUS = 9.8;  // wide garage zoom out (C)
const START_AZIMUTH = Math.atan2(START_Z, START_X);
const BASE_CAM_Y = 0.56;
const MIN_CAM_Y = 0.22;
const MAX_CAM_Y = 3.18;

const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 110);
function computeFovForAspect(aspect) {
  const hFovRad = 2 * Math.atan(18 / 35);
  const vFov = (2 * Math.atan(Math.tan(hFovRad / 2) / Math.max(aspect, 0.85))) * (180 / Math.PI);
  return THREE.MathUtils.clamp(vFov, 36, 62);
}
camera.fov = computeFovForAspect(window.innerWidth / window.innerHeight);
camera.position.set(START_X, BASE_CAM_Y, START_Z);
camera.lookAt(ORBIT_TARGET);
camera.updateProjectionMatrix();

// ---------------------------------------------------------------------------
// Post-Processing: 4× MSAA -> Half-Res Bloom -> AgX Output -> SMAA -> Micro-Grain
// Real geometry bloom replaces clipping lens billboards completely!
// ---------------------------------------------------------------------------
const composerTarget = new THREE.WebGLRenderTarget(
  Math.round(window.innerWidth * dpr),
  Math.round(window.innerHeight * dpr),
  { type: THREE.HalfFloatType, samples: 4 }
);
const composer = new EffectComposer(renderer, composerTarget);
const renderPass = new RenderPass(scene, camera);

const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(Math.max(1, window.innerWidth >> 1), Math.max(1, window.innerHeight >> 1)),
  0.22, // silky real optical halo on exact headlight & taillight mesh edges
  0.40,
  1.05
);
const outputPass = new OutputPass();
const smaaPass = new SMAAPass(
  Math.round(window.innerWidth * dpr),
  Math.round(window.innerHeight * dpr)
);

const FilmFinishShader = {
  uniforms: {
    tDiffuse: { value: null },
    uStrength: { value: 0.016 },
    uSeed: { value: 1.0 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uStrength;
    uniform float uSeed;
    varying vec2 vUv;
    float hash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec3 col = c.rgb;
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col + vec3(0.004, 0.006, 0.002), col, smoothstep(0.0, 0.35, luma));
      float g = (hash(gl_FragCoord.xy + uSeed) - 0.5) * uStrength * (1.15 - 0.65 * luma);
      col = clamp(col + g, 0.0, 1.0);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};
const filmPass = new ShaderPass(FilmFinishShader);

composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(outputPass);
composer.addPass(smaaPass);
composer.addPass(filmPass);

// ---------------------------------------------------------------------------
// Procedural Soft Textures (guaranteed 0-alpha falloff on ALL 4 borders!)
// ---------------------------------------------------------------------------
function makeMicroFlakeNormal(size = 256) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  let s = 1337;
  const rnd = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i]     = 128 + (rnd() - 0.5) * 18;
    img.data[i + 1] = 128 + (rnd() - 0.5) * 18;
    img.data[i + 2] = 255;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(18, 18);
  tex.anisotropy = maxAniso;
  return tex;
}

function makeSoftBeamTex(size = 256) {
  // Smooth forward headlight cone fading cleanly to 0 on all 4 edges (zero hard cutoff!)
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const v = y / (size - 1); // 0 (car nose) -> 1 (far forward)
    const fwd = Math.min(1, v / 0.16) * Math.exp(-v * 2.4) * Math.pow(1 - v, 1.3);
    const halfW = 0.09 + 0.72 * Math.pow(v, 0.85);
    for (let x = 0; x < size; x++) {
      const u = (x / (size - 1) - 0.5) * 2.0;
      const lat = Math.exp(-Math.pow(u / halfW, 2) * 2.8) * Math.pow(Math.max(0, 1 - Math.abs(u)), 0.7);
      const val = Math.max(0, Math.min(1, fwd * lat * 1.45));
      const idx = (y * size + x) * 4;
      img.data[idx]     = Math.round(val * 218);
      img.data[idx + 1] = Math.round(val * 236);
      img.data[idx + 2] = Math.round(val * 255);
      img.data[idx + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // y=0 (origin) sits at +Z edge under nose -> fades toward -Z
  t.anisotropy = maxAniso;
  return t;
}

function makeSoftRedSpillTex(size = 256) {
  // Pure linear-safe crimson ellipse fading smoothly to EXACT 0 on ALL 4 borders!
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    const v = y / (size - 1); // 0 (bumper) -> 1 (far back)
    const envY = Math.sin(Math.PI * Math.pow(v, 0.58)); // exact 0 at v=0 and v=1!
    for (let x = 0; x < size; x++) {
      const u = (x / (size - 1) - 0.5) * 2.0;
      const edgeX = Math.max(0, 1 - u * u);
      const d = u * u * 1.6 + Math.pow((v - 0.28) * 1.45, 2);
      const val = Math.max(0, Math.min(1, Math.exp(-d * 3.0) * envY * edgeX * 1.35));
      const idx = (y * size + x) * 4;
      img.data[idx]     = Math.round(val * 235);
      img.data[idx + 1] = 0; // pure crimson red (zero orange/salmon tint!)
      img.data[idx + 2] = 0;
      img.data[idx + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = true; // v=1 (y=0 bumper side) sits at -Z under rear bumper -> fades toward +Z
  return t;
}

// ---------------------------------------------------------------------------
// Garage Ambient Lights (calm, moody Cycles balance)
// ---------------------------------------------------------------------------
scene.add(new THREE.HemisphereLight(0x888d80, 0x121410, 0.12));

const tubeColor = 0xffeed0;
[
  [2.1, 3.05, -1.8, 10],
  [2.1, 3.05,  0.8,  8],
  [2.1, 3.05, -7.0,  5],
  [2.1, 3.05,  5.5,  5],
].forEach(([x, y, z, intensity]) => {
  const pl = new THREE.PointLight(tubeColor, intensity, 16, 2.0);
  pl.position.set(x, y, z);
  pl.matrixAutoUpdate = false;
  pl.updateMatrix();
  scene.add(pl);
});

const fillRear = new THREE.PointLight(0xf6f2e2, 3.6, 11, 2.0);
fillRear.position.set(-3.2, 0.85, 5.4);
fillRear.matrixAutoUpdate = false;
fillRear.updateMatrix();
scene.add(fillRear);

const fillP4 = new THREE.PointLight(0xfff0d4, 7.5, 14, 1.9);
fillP4.position.set(5.2, 2.3, -4.2);
fillP4.matrixAutoUpdate = false;
fillP4.updateMatrix();
scene.add(fillP4);

const fillWheel = new THREE.PointLight(0xf4efe0, 2.0, 7.5, 2.0);
fillWheel.position.set(4.1, 0.6, -1.5);
fillWheel.matrixAutoUpdate = false;
fillWheel.updateMatrix();
scene.add(fillWheel);

// ---------------------------------------------------------------------------
// Live Dynamic Car Lights (zero clipping sprites; clean mesh bloom + smooth pools)
// ---------------------------------------------------------------------------
const carLightMats = { drl: [], taillight: [] };

const hlLeft = new THREE.SpotLight(0xeef6ff, 44, 24, 0.44, 0.78, 1.85);
hlLeft.position.set(-0.68, 0.56, -2.14);
hlLeft.target.position.set(-1.12, 0.0, -11.5);
hlLeft.matrixAutoUpdate = false; hlLeft.updateMatrix();
hlLeft.target.matrixAutoUpdate = false; hlLeft.target.updateMatrix();
scene.add(hlLeft, hlLeft.target);

const hlRight = new THREE.SpotLight(0xeef6ff, 44, 24, 0.44, 0.78, 1.85);
hlRight.position.set(0.68, 0.56, -2.14);
hlRight.target.position.set(1.12, 0.0, -11.5);
hlRight.matrixAutoUpdate = false; hlRight.updateMatrix();
hlRight.target.matrixAutoUpdate = false; hlRight.target.updateMatrix();
scene.add(hlRight, hlRight.target);

// Tight pure-red rear diffuser bounce (zero bleed into cockpit)
const tailPt = new THREE.PointLight(0xff0000, 0.72, 2.5, 2.2);
tailPt.position.set(0.0, 0.34, 2.95);
tailPt.matrixAutoUpdate = false;
tailPt.updateMatrix();
scene.add(tailPt);

const beamMatList = [];
const beamTex = makeSoftBeamTex(256);
for (const side of [-1, 1]) {
  const mat = new THREE.MeshBasicMaterial({
    map: beamTex,
    transparent: true,
    opacity: 0.40,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: true,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(5.0, 11.4), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(side * 0.68, 0.008, -7.55);
  mesh.renderOrder = 3;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  scene.add(mesh);
  beamMatList.push({ mat, baseOpacity: 0.40 });
}

const tailTex = makeSoftRedSpillTex(256);
for (const side of [-1, 1]) {
  const tailSpillMat = new THREE.MeshBasicMaterial({
    map: tailTex,
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: false, // keeps exact pure crimson red on the concrete floor!
  });
  const tailSpillMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), tailSpillMat);
  tailSpillMesh.rotation.x = -Math.PI / 2;
  tailSpillMesh.position.set(side * 0.68, 0.007, 2.86);
  tailSpillMesh.renderOrder = 3;
  tailSpillMesh.matrixAutoUpdate = false;
  tailSpillMesh.updateMatrix();
  scene.add(tailSpillMesh);
  beamMatList.push({ mat: tailSpillMat, baseOpacity: 0.42 });
}

// ---------------------------------------------------------------------------
// Dirty-flag render helper + real byte-accurate asset & render progress
// ---------------------------------------------------------------------------
let dirtyFrames = 8;
let sceneReady = false;
const markDirty = (count = 3) => { if (count > dirtyFrames) dirtyFrames = count; };

const rgbeLoader = new RGBELoader();
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath("./vendor/three/jsm/libs/draco/gltf/");
const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);
const texLoader = new THREE.TextureLoader();
const fileLoader = new THREE.FileLoader();
fileLoader.setResponseType("blob");

const pmrem = new THREE.PMREMGenerator(renderer);
pmrem.compileEquirectangularShader();

// Exact byte sizes of all 8 downloaded 3D assets (fallback when server omits Content-Length)
const ASSET_BYTES = {
  garage_env:   1669330,
  floor_lm:      897524,
  floor_albedo:  378111,
  floor_normal:  406979,
  floor_rough:   212873,
  contact_ao:     22985,
  garage_glb:   2608620,
  jesko_glb:    5606276,
};
const TOTAL_BYTES = Object.values(ASSET_BYTES).reduce((a, b) => a + b, 0);
const loadedMap = Object.fromEntries(Object.keys(ASSET_BYTES).map((k) => [k, 0]));
const doneSet = new Set();
let displayPct = 0;
let targetPct = 0;
let loadLabelText = "DOWNLOADING";

function reportProgress(key, ev) {
  const exp = ASSET_BYTES[key];
  if (ev && ev.lengthComputable && ev.total > 0) {
    loadedMap[key] = Math.min(exp, (ev.loaded / ev.total) * exp);
  } else if (ev && typeof ev.loaded === "number") {
    loadedMap[key] = Math.min(exp * 0.98, ev.loaded);
  }
  syncTargetPct();
}

function syncTargetPct() {
  const sum = Object.values(loadedMap).reduce((a, b) => a + b, 0);
  // Reserve 92%..100% strictly for shader compilation & clean warm-up render
  targetPct = Math.min(92, (sum / TOTAL_BYTES) * 92);
}

function paintLoadingBar() {
  if (sceneReady && displayPct >= 100) return;
  const pctInt = Math.round(displayPct);
  loadingFill.style.transform = `scaleX(${(displayPct / 100).toFixed(4)})`;
  loadingBar.setAttribute("aria-valuenow", String(pctInt));
  loadingLabel.textContent = loadLabelText;
  if (loadLabelText === "DOWNLOADING") {
    const mb = (Object.values(loadedMap).reduce((a, b) => a + b, 0) / (1024 * 1024)).toFixed(1);
    const totalMb = (TOTAL_BYTES / (1024 * 1024)).toFixed(1);
    loadingStats.textContent = `${pctInt}% · ${mb} / ${totalMb} MB`;
  } else {
    loadingStats.textContent = `${pctInt}%`;
  }
}

async function finishSceneReveal() {
  // Compile shaders & warm up 2 full post-processed frames before revealing canvas
  loadLabelText = "PREPARING SCENE";
  targetPct = 96;
  await new Promise((r) => requestAnimationFrame(r));

  applyLights(lightsAlpha);
  renderer.compile(scene, camera);
  composer.render();
  targetPct = 100;
  await new Promise((r) => requestAnimationFrame(r));

  composer.render();
  displayPct = 100;
  loadLabelText = "READY";
  paintLoadingBar();
  sceneReady = true;
  markDirty(6);

  setTimeout(() => {
    loadingBar.classList.add("is-hidden");
    loadScrim.classList.add("is-hidden");
    heroPoster.classList.add("is-hidden");
    if (!hasInteracted) {
      scrollHint.classList.remove("is-hidden");
    }
  }, 160);
}

function markLoaded(key) {
  loadedMap[key] = ASSET_BYTES[key];
  doneSet.add(key);
  syncTargetPct();
  markDirty(4);
  if (doneSet.size >= Object.keys(ASSET_BYTES).length) {
    finishSceneReveal();
  }
}

function loadTextureWithProgress(key, url, onReady) {
  fileLoader.load(
    url,
    (blob) => {
      const objUrl = URL.createObjectURL(blob);
      texLoader.load(
        objUrl,
        (tex) => {
          URL.revokeObjectURL(objUrl);
          onReady(tex);
          markLoaded(key);
        },
        undefined,
        () => {
          URL.revokeObjectURL(objUrl);
          markLoaded(key);
        }
      );
    },
    (ev) => reportProgress(key, ev),
    () => markLoaded(key)
  );
}

// 1. Cycles Equirectangular Reflection Probe
rgbeLoader.load(
  "assets/env/garage_env.hdr",
  (hdrTex) => {
    hdrTex.mapping = THREE.EquirectangularReflectionMapping;
    const envRT = pmrem.fromEquirectangular(hdrTex);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.56;
    hdrTex.dispose();
    markLoaded("garage_env");
  },
  (ev) => reportProgress("garage_env", ev),
  () => markLoaded("garage_env")
);

// 2. Cycles Baked Floor Lightmap + Tiled Cracked PBR Floor
const floorMat = new THREE.MeshStandardMaterial({
  normalScale: new THREE.Vector2(1.3, 1.3),
  roughness: 1.0,
  metalness: 0.0,
  envMapIntensity: 0.20,
});

const floorGeo = new THREE.PlaneGeometry(56, 48);
floorGeo.setAttribute("uv1", floorGeo.attributes.uv);
const floorMesh = new THREE.Mesh(floorGeo, floorMat);
floorMesh.rotation.x = -Math.PI / 2;
floorMesh.position.set(0, 0, -2.0);
floorMesh.matrixAutoUpdate = false;
floorMesh.updateMatrix();
scene.add(floorMesh);

const configureFloorTile = (t) => {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(16, 14);
  t.anisotropy = maxAniso;
};
loadTextureWithProgress("floor_albedo", "assets/env/floor_albedo.jpg", (t) => {
  t.colorSpace = THREE.SRGBColorSpace;
  configureFloorTile(t);
  floorMat.map = t;
  floorMat.needsUpdate = true;
});
loadTextureWithProgress("floor_normal", "assets/env/floor_normal.jpg", (t) => {
  configureFloorTile(t);
  floorMat.normalMap = t;
  floorMat.needsUpdate = true;
});
loadTextureWithProgress("floor_rough", "assets/env/floor_rough.jpg", (t) => {
  configureFloorTile(t);
  floorMat.roughnessMap = t;
  floorMat.needsUpdate = true;
});

rgbeLoader.load(
  "assets/env/floor_lightmap.hdr",
  (lmTex) => {
    lmTex.flipY = true;
    lmTex.channel = 1;
    lmTex.minFilter = THREE.LinearFilter;
    lmTex.magFilter = THREE.LinearFilter;
    floorMat.lightMap = lmTex;
    floorMat.lightMapIntensity = 1.08;
    floorMat.needsUpdate = true;
    markLoaded("floor_lm");
  },
  (ev) => reportProgress("floor_lm", ev),
  () => markLoaded("floor_lm")
);

// 3. Soft Cycles Underbody Contact AO Plane
loadTextureWithProgress("contact_ao", "assets/env/car_contact_ao.png", (aoTex) => {
  aoTex.colorSpace = THREE.SRGBColorSpace;
  const aoMat = new THREE.MeshBasicMaterial({
    map: aoTex,
    transparent: true,
    blending: THREE.MultiplyBlending,
    depthWrite: false,
    premultipliedAlpha: true,
    opacity: 1.0,
  });
  const aoMesh = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 7.2), aoMat);
  aoMesh.rotation.x = -Math.PI / 2;
  aoMesh.position.set(0, 0.002, 0);
  aoMesh.renderOrder = 1;
  aoMesh.matrixAutoUpdate = false;
  aoMesh.updateMatrix();
  scene.add(aoMesh);
});

// 4. Merged Optimized Garage GLB (10 draw calls, 1K wall textures)
gltfLoader.load(
  "assets/models/garage_opt.glb",
  (gltf) => {
    gltf.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach((m) => {
        if (m.name === "Garage_Fluorescent_Tube") {
          m.color.setHex(0xfff0cc);
          m.emissive.setHex(0xffeed0);
          m.emissiveIntensity = 3.2;
        } else if (m.name === "Garage_Exit") {
          m.emissiveIntensity = 2.2;
        } else if (m.name === "Garage_TunnelRed") {
          m.color.setRGB(1.0, 0.0, 0.0);
          m.emissive.setRGB(1.0, 0.0, 0.0);
          m.emissiveIntensity = 2.4;
          m.toneMapped = false;
        } else if (m.name === "Garage_Ceiling_Deck") {
          m.color.setRGB(0.010, 0.011, 0.010);
          m.roughness = 0.98;
          m.metalness = 0.0;
          m.envMapIntensity = 0.04;
        } else if (m.name === "Garage_ConcreteWall") {
          m.color.setRGB(0.36, 0.37, 0.34);
          m.roughness = 0.94;
          m.envMapIntensity = 0.14;
        } else if (m.name === "Garage_LineWhite") {
          m.color.setRGB(0.60, 0.60, 0.57);
          m.roughness = 0.90;
          m.envMapIntensity = 0.12;
          obj.renderOrder = 2;
        } else if (m.name === "Garage_SafetyYellow") {
          m.color.setRGB(0.54, 0.41, 0.065);
          m.roughness = 0.78;
          m.metalness = 0.0;
          m.envMapIntensity = 0.16;
        } else if (m.name === "Garage_Shutter") {
          m.roughness = 0.68;
          m.metalness = 0.25;
          m.envMapIntensity = 0.30;
        }
        if (m.name && m.name.includes("Fence")) m.side = THREE.DoubleSide;
        if (m.map) m.map.anisotropy = maxAniso;
        if (m.normalMap) m.normalMap.anisotropy = maxAniso;
        m.needsUpdate = true;
      });
    });
    scene.add(gltf.scene);
    markLoaded("garage_glb");
  },
  (ev) => reportProgress("garage_glb", ev),
  (e) => {
    console.error("Garage load failed", e);
    markLoaded("garage_glb");
  }
);

// 5. Optimized Koenigsegg Jesko GLB
const flakeNormal = makeMicroFlakeNormal(256);
gltfLoader.load(
  "assets/models/jesko_opt.glb",
  (gltf) => {
    gltf.scene.traverse((obj) => {
      if (!obj.isMesh || !obj.material) return;
      obj.matrixAutoUpdate = false;
      obj.updateMatrix();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const upgraded = mats.map((m) => {
        if (m.name === "L1Mtl") {
          return new THREE.MeshPhysicalMaterial({
            name: "L1Mtl",
            color: new THREE.Color(0.42, 0.43, 0.43),
            metalness: 0.48,
            roughness: 0.34,
            clearcoat: 0.56,
            clearcoatRoughness: 0.13,
            normalMap: flakeNormal,
            normalScale: new THREE.Vector2(0.025, 0.025),
            envMapIntensity: 0.72,
          });
        }
        if (m.name === "L3Mtl" || m.name === "Meshpart11Mtl") {
          const baseEm = m.name === "L3Mtl" ? 3.2 : 2.2;
          m.color.setRGB(0.92, 0.96, 1.0);
          m.emissive.setRGB(0.90, 0.96, 1.0);
          m.emissiveIntensity = baseEm;
          m.toneMapped = false;
          carLightMats.drl.push({ mat: m, onColor: m.color.clone(), offColor: new THREE.Color(0.04, 0.045, 0.05), onEm: baseEm });
        } else if (m.name === "Rg1Mtl" || m.name === "L6Mtl" || m.name === "L5Mtl" || m.name === "L7Mtl") {
          const isInner = m.name === "L5Mtl" || m.name === "L7Mtl";
          const baseEm = isInner ? 1.55 : 0.98;
          m.color.setRGB(0.18, 0.0, 0.0);
          m.emissive.setRGB(1.0, 0.0, 0.0);
          m.emissiveIntensity = baseEm;
          m.toneMapped = false;
          carLightMats.taillight.push({ mat: m, onColor: m.color.clone(), offColor: new THREE.Color(0.06, 0.0, 0.0), onEm: baseEm });
        } else if (m.name === "Fg1Mtl") {
          m.color.setRGB(0.08, 0.09, 0.10);
          m.transparent = true;
          m.opacity = 0.14;
          m.roughness = 0.04;
          m.envMapIntensity = 0.70;
        } else if (m.name === "G1Mtl") {
          m.color.setRGB(0.025, 0.030, 0.030);
          m.transparent = true;
          m.opacity = 0.64;
          m.roughness = 0.05;
          m.envMapIntensity = 0.90;
        } else if (m.name === "Meshpart14Mtl") {
          m.color.setRGB(0.015, 0.016, 0.016);
          m.roughness = 0.92;
          m.metalness = 0.0;
          m.envMapIntensity = 0.06;
        } else if (m.name === "Meshpart2Mtl") {
          m.color.setRGB(0.045, 0.048, 0.046);
          m.metalness = 0.45;
          m.roughness = 0.36;
        } else if (m.name === "Meshpart4Mtl") {
          m.color.setRGB(0.58, 0.60, 0.62);
          m.metalness = 0.95;
          m.roughness = 0.16;
          m.envMapIntensity = 0.85;
        } else if (
          m.name === "Meshpart20Mtl" ||
          m.name === "Meshpart42Mtl" ||
          m.name === "Meshpart45Mtl" ||
          m.name === "Meshpart24Mtl"
        ) {
          m.color.multiplyScalar(0.28);
          m.roughness = 0.88;
          m.envMapIntensity = 0.18;
        } else if (m.name === "Jesko_CarbonWeave") {
          m.color.setRGB(0.12, 0.125, 0.13);
          m.roughness = 0.30;
          m.metalness = 0.24;
          m.envMapIntensity = 0.92;
        } else if (m.name === "Meshpart1Mtl.001") {
          m.roughness = 0.72;
          m.metalness = 0.0;
          m.envMapIntensity = 0.32;
        } else {
          m.envMapIntensity = Math.min(m.envMapIntensity || 1.0, 1.05);
        }
        if (m.map) m.map.anisotropy = maxAniso;
        return m;
      });
      obj.material = Array.isArray(obj.material) ? upgraded : upgraded[0];
    });
    scene.add(gltf.scene);
    markLoaded("jesko_glb");
  },
  (ev) => reportProgress("jesko_glb", ev),
  (e) => {
    console.error("Jesko load failed", e);
    markLoaded("jesko_glb");
  }
);

// ---------------------------------------------------------------------------
// Orbit, Height, Zoom (Z/C), Lights (L), Reset Everything (X), Hamburger Menu
// ---------------------------------------------------------------------------
let targetProgress = 0;
let currentProgress = 0;
let targetCamY = BASE_CAM_Y;
let currentCamY = BASE_CAM_Y;
let targetRadius = BASE_RADIUS;
let currentRadius = BASE_RADIUS;
let dragOffset = 0;
let lightsOn = true;
let lightsTarget = 1;
let lightsAlpha = 1;
let hasInteracted = false;

const VIEW_ZONES = [
  { max: 30,  label: "FRONT 3/4" },
  { max: 78,  label: "RIGHT PROFILE" },
  { max: 124, label: "REAR 3/4" },
  { max: 160, label: "REAR" },
  { max: 206, label: "REAR LEFT 3/4" },
  { max: 258, label: "LEFT PROFILE · P4" },
  { max: 304, label: "FRONT LEFT 3/4" },
  { max: 340, label: "NOSE" },
  { max: 361, label: "FRONT 3/4" },
];
function labelForDeg(deg) {
  for (const z of VIEW_ZONES) if (deg < z.max) return z.label;
  return "FRONT 3/4";
}

function hideHint() {
  if (!hasInteracted) {
    hasInteracted = true;
    scrollHint.classList.add("is-hidden");
  }
}

function updateScrollTarget() {
  const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  const p = THREE.MathUtils.clamp(window.scrollY / maxScroll, 0, 1);
  targetProgress = p + dragOffset;
  markDirty(4);
  if (Math.abs(targetProgress) > 0.003 || Math.abs(targetCamY - BASE_CAM_Y) > 0.01 || Math.abs(targetRadius - BASE_RADIUS) > 0.02) {
    hideHint();
  }
}

function setLights(nextOn) {
  lightsOn = nextOn;
  lightsTarget = nextOn ? 1 : 0;
  lightsToggle.setAttribute("aria-pressed", String(nextOn));
  lightsState.textContent = nextOn ? "ON" : "OFF";
  document.body.classList.toggle("lights-off", !nextOn);
  markDirty(6);
}

function resetEverything() {
  dragOffset = 0;
  targetCamY = BASE_CAM_Y;
  targetRadius = BASE_RADIUS;
  window.scrollTo({ top: 0, behavior: "smooth" });
  targetProgress = 0;
  setLights(true);
  markDirty(8);
}

function setMenuOpen(open) {
  menuToggle.setAttribute("aria-expanded", String(open));
  controlsDrawer.hidden = !open;
}

menuToggle.addEventListener("click", (e) => {
  e.stopPropagation();
  setMenuOpen(controlsDrawer.hidden);
});
document.addEventListener("click", (e) => {
  if (!controlsDrawer.hidden && !e.target.closest("#controlsDrawer") && !e.target.closest("#menuToggle")) {
    setMenuOpen(false);
  }
});

let isDragging = false;
let dragStartX = 0;
let dragStartY = 0;
let dragStartOffset = 0;
let dragStartCamY = BASE_CAM_Y;

stage.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button") || e.target.closest("#controlsDrawer") || e.target.closest("a")) return;
  isDragging = true;
  dragStartX = e.clientX;
  dragStartY = e.clientY;
  dragStartOffset = dragOffset;
  dragStartCamY = targetCamY;
  stage.classList.add("is-dragging");
  stage.setPointerCapture(e.pointerId);
});

stage.addEventListener("pointermove", (e) => {
  if (!isDragging) return;
  const dx = e.clientX - dragStartX;
  const dy = e.clientY - dragStartY;
  dragOffset = dragStartOffset + dx / (window.innerWidth * 0.90);
  targetCamY = THREE.MathUtils.clamp(dragStartCamY + dy * 0.0052, MIN_CAM_Y, MAX_CAM_Y);
  updateScrollTarget();
  if (Math.hypot(dx, dy) > 6) hideHint();
});

function endDrag() {
  if (!isDragging) return;
  isDragging = false;
  stage.classList.remove("is-dragging");
}
stage.addEventListener("pointerup", endDrag);
stage.addEventListener("pointercancel", endDrag);

window.addEventListener("wheel", (e) => {
  if (e.shiftKey) {
    e.preventDefault();
    targetCamY = THREE.MathUtils.clamp(targetCamY + e.deltaY * 0.0024, MIN_CAM_Y, MAX_CAM_Y);
    hideHint();
    markDirty(4);
  }
}, { passive: false });

lightsToggle.addEventListener("click", () => setLights(!lightsOn));

const keysHeld = new Set();
window.addEventListener("keydown", (e) => {
  const k = e.key.toLowerCase();
  if (k === "escape" && !controlsDrawer.hidden) {
    setMenuOpen(false);
    return;
  }
  if (k === "l") {
    setLights(!lightsOn);
    return;
  }
  if (k === "x") {
    resetEverything();
    return;
  }
  if (["arrowup", "arrowdown", "arrowleft", "arrowright", "w", "s", "a", "d", "z", "c"].includes(k)) {
    if (k.startsWith("arrow")) e.preventDefault();
    keysHeld.add(k);
    hideHint();
    markDirty(4);
  }
});
window.addEventListener("keyup", (e) => keysHeld.delete(e.key.toLowerCase()));
window.addEventListener("blur", () => keysHeld.clear());

window.addEventListener("scroll", updateScrollTarget, { passive: true });
window.addEventListener("resize", () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  dpr = getDpr();
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  composer.setPixelRatio(dpr);
  composer.setSize(w, h);
  bloomPass.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
  smaaPass.setSize(Math.round(w * dpr), Math.round(h * dpr));
  camera.aspect = w / h;
  camera.fov = computeFovForAspect(camera.aspect);
  camera.updateProjectionMatrix();
  markDirty(6);
});

// ---------------------------------------------------------------------------
// Render Loop (60fps when active, 0% GPU idle)
// ---------------------------------------------------------------------------
let lastTs = performance.now();
function applyLights(a) {
  hlLeft.intensity = 44 * a;
  hlRight.intensity = 44 * a;
  tailPt.intensity = 0.72 * a;
  for (const item of beamMatList) {
    item.mat.opacity = item.baseOpacity * a;
  }
  for (const item of carLightMats.drl) {
    item.mat.emissiveIntensity = item.onEm * a;
    item.mat.color.copy(item.offColor).lerp(item.onColor, a);
  }
  for (const item of carLightMats.taillight) {
    item.mat.emissiveIntensity = item.onEm * a;
    item.mat.color.copy(item.offColor).lerp(item.onColor, a);
  }
}

let lastDeg = -1;
let lastElev = "";
let lastLabel = "";
let lastWidth = "";

function animate(ts) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;

  // Smoothly animate the minimal download/prepare bar while loading
  if (!sceneReady) {
    displayPct += (targetPct - displayPct) * (1 - Math.exp(-10 * dt));
    if (Math.abs(targetPct - displayPct) < 0.15) displayPct = targetPct;
    paintLoadingBar();
    return;
  }

  let kbMoved = false;
  if (keysHeld.has("arrowright") || keysHeld.has("d")) { dragOffset += 0.24 * dt; kbMoved = true; }
  if (keysHeld.has("arrowleft")  || keysHeld.has("a")) { dragOffset -= 0.24 * dt; kbMoved = true; }
  if (keysHeld.has("arrowup")    || keysHeld.has("w")) { targetCamY = THREE.MathUtils.clamp(targetCamY + 1.55 * dt, MIN_CAM_Y, MAX_CAM_Y); kbMoved = true; }
  if (keysHeld.has("arrowdown")  || keysHeld.has("s")) { targetCamY = THREE.MathUtils.clamp(targetCamY - 1.55 * dt, MIN_CAM_Y, MAX_CAM_Y); kbMoved = true; }
  if (keysHeld.has("z")) { targetRadius = THREE.MathUtils.clamp(targetRadius - 4.2 * dt, MIN_RADIUS, MAX_RADIUS); kbMoved = true; }
  if (keysHeld.has("c")) { targetRadius = THREE.MathUtils.clamp(targetRadius + 4.2 * dt, MIN_RADIUS, MAX_RADIUS); kbMoved = true; }

  if (kbMoved) {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    targetProgress = THREE.MathUtils.clamp(window.scrollY / maxScroll, 0, 1) + dragOffset;
  }

  const ease = 1 - Math.exp(-8.5 * dt);
  const dProg = targetProgress - currentProgress;
  const dY = targetCamY - currentCamY;
  const dR = targetRadius - currentRadius;
  const dL = lightsTarget - lightsAlpha;

  const moving =
    kbMoved ||
    Math.abs(dProg) > 0.00008 ||
    Math.abs(dY) > 0.0008 ||
    Math.abs(dR) > 0.002 ||
    Math.abs(dL) > 0.0015;

  if (!moving && dirtyFrames <= 0) return;

  currentProgress += dProg * ease;
  currentCamY += dY * ease;
  currentRadius += dR * ease;
  lightsAlpha += dL * (1 - Math.exp(-10 * dt));
  if (Math.abs(targetProgress - currentProgress) <= 0.00008) currentProgress = targetProgress;
  if (Math.abs(targetCamY - currentCamY) <= 0.0008) currentCamY = targetCamY;
  if (Math.abs(targetRadius - currentRadius) <= 0.002) currentRadius = targetRadius;
  if (Math.abs(lightsTarget - lightsAlpha) <= 0.0015) lightsAlpha = lightsTarget;

  const wrapped = ((currentProgress % 1) + 1) % 1;
  const ang = START_AZIMUTH + wrapped * Math.PI * 2;
  camera.position.set(
    currentRadius * Math.cos(ang),
    currentCamY,
    currentRadius * Math.sin(ang)
  );
  const lookY = THREE.MathUtils.lerp(0.64, 0.56, (currentCamY - BASE_CAM_Y) / (MAX_CAM_Y - BASE_CAM_Y));
  ORBIT_TARGET.set(0.0, THREE.MathUtils.clamp(lookY, 0.48, 0.72), 0.0);
  camera.lookAt(ORBIT_TARGET);

  applyLights(lightsAlpha);
  filmPass.uniforms.uSeed.value = (ts * 0.001) % 100.0;
  composer.render();
  if (dirtyFrames > 0) dirtyFrames--;

  const deg = Math.round(wrapped * 360) % 360;
  if (deg !== lastDeg) {
    lastDeg = deg;
    angleReadout.textContent = `${String(deg).padStart(3, "0")}°`;
    const lbl = labelForDeg(deg);
    if (lbl !== lastLabel) {
      lastLabel = lbl;
      viewLabel.textContent = lbl;
    }
  }
  const eStr = `${currentCamY.toFixed(1)}M`;
  if (eStr !== lastElev) {
    lastElev = eStr;
    elevReadout.textContent = eStr;
  }
  const wStr = `${(wrapped * 100).toFixed(2)}%`;
  if (wStr !== lastWidth) {
    lastWidth = wStr;
    progressFill.style.width = wStr;
  }
}

updateScrollTarget();
requestAnimationFrame(animate);
