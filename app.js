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
const angleReadout = document.getElementById("angleReadout");
const elevReadout = document.getElementById("elevReadout");
const viewLabel = document.getElementById("viewLabel");
const scrollHint = document.getElementById("scrollHint");
const loaderStatus = document.getElementById("loaderStatus");
const progressFill = document.getElementById("progressFill");

// ---------------------------------------------------------------------------
// Renderer + AgX Tone Mapping (matches Blender 4.5 Cycles look natively)
// ---------------------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false, // MSAA + SMAA handled cleanly in EffectComposer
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
renderer.shadowMap.enabled = false; // Static shadows & AO baked directly from Cycles
const maxAniso = Math.min(renderer.capabilities.getMaxAnisotropy(), 8);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x070807);
scene.fog = new THREE.FogExp2(0x090a08, 0.017);

// Exact Cam_02_r32_hero_front34 converted from Blender Z-up -> Three.js Y-up
const ORBIT_TARGET = new THREE.Vector3(0.0, 0.64, 0.0);
const START_X = 4.9;
const START_Z = -6.2;
const ORBIT_RADIUS = Math.hypot(START_X, START_Z); // 7.903 m (clear of bollards & pillars)
const START_AZIMUTH = Math.atan2(START_Z, START_X);
const BASE_CAM_Y = 0.56;
const MIN_CAM_Y = 0.22;  // ultra-low ground-skimming angle
const MAX_CAM_Y = 3.18;  // high overhead angle safely below ceiling beams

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
// Post-Processing: 4× MSAA HalfFloat -> Half-Res Bloom -> AgX Output -> SMAA -> Micro-Grain
// Fixes jagged diagonal car creases, wing struts, bay lines & specular shimmer!
// ---------------------------------------------------------------------------
const composerTarget = new THREE.WebGLRenderTarget(
  Math.round(window.innerWidth * dpr),
  Math.round(window.innerHeight * dpr),
  { type: THREE.HalfFloatType, samples: 4 }
);
const composer = new EffectComposer(renderer, composerTarget);
const renderPass = new RenderPass(scene, camera);

// Half-resolution bloom = 4× faster GPU cost + smoother cinematic halation
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(Math.max(1, window.innerWidth >> 1), Math.max(1, window.innerHeight >> 1)),
  0.14,
  0.34,
  1.42
);
const outputPass = new OutputPass();
const smaaPass = new SMAAPass(
  Math.round(window.innerWidth * dpr),
  Math.round(window.innerHeight * dpr)
);

// Subtle display-space filmic split + micro-grain to eliminate 8-bit dark concrete banding
const FilmFinishShader = {
  uniforms: {
    tDiffuse: { value: null },
    uStrength: { value: 0.018 },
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
      // Whisper-light warm-olive analog toe matching GT3 RS garage reference
      col = mix(col + vec3(0.004, 0.006, 0.002), col, smoothstep(0.0, 0.35, luma));
      // Anti-banding luminance-weighted micro-grain (stronger in deep shadows)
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
// Subtle Procedural Metallic Flake Normal Map (anti-aliased gentle strength)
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

// ---------------------------------------------------------------------------
// Garage Ambient Lights (tuned to moody Cycles 02_r32_hero_front34_raw)
// ---------------------------------------------------------------------------
scene.add(new THREE.HemisphereLight(0x8c9284, 0x131511, 0.14));

const tubeColor = 0xffeed0;
[
  [2.1, 3.05, -1.8, 18],
  [2.1, 3.05,  0.8, 15],
  [2.1, 3.05, -7.0, 11],
  [2.1, 3.05,  5.5, 11],
].forEach(([x, y, z, intensity]) => {
  const pl = new THREE.PointLight(tubeColor, intensity, 18, 2.0);
  pl.position.set(x, y, z);
  pl.matrixAutoUpdate = false;
  pl.updateMatrix();
  scene.add(pl);
});

const fillRear = new THREE.PointLight(0xf6f2e2, 6.2, 12, 2.0);
fillRear.position.set(-3.2, 0.85, 5.4);
fillRear.matrixAutoUpdate = false;
fillRear.updateMatrix();
scene.add(fillRear);

const fillP4 = new THREE.PointLight(0xfff0d4, 10.5, 15, 1.9);
fillP4.position.set(5.2, 2.3, -4.2);
fillP4.matrixAutoUpdate = false;
fillP4.updateMatrix();
scene.add(fillP4);

const fillWheel = new THREE.PointLight(0xf4efe0, 3.0, 8, 2.0);
fillWheel.position.set(4.1, 0.6, -1.5);
fillWheel.matrixAutoUpdate = false;
fillWheel.updateMatrix();
scene.add(fillWheel);

// ---------------------------------------------------------------------------
// Live Dynamic Car Lights (toggled smoothly with LIGHTS ON/OFF)
// ---------------------------------------------------------------------------
const carLightMats = { drl: [], taillight: [] };

const hlLeft = new THREE.SpotLight(0xeef6ff, 36, 22, 0.48, 0.78, 1.85);
hlLeft.position.set(-0.68, 0.56, -2.18);
hlLeft.target.position.set(-1.25, 0.0, -10.5);
hlLeft.matrixAutoUpdate = false; hlLeft.updateMatrix();
hlLeft.target.matrixAutoUpdate = false; hlLeft.target.updateMatrix();
scene.add(hlLeft, hlLeft.target);

const hlRight = new THREE.SpotLight(0xeef6ff, 36, 22, 0.48, 0.78, 1.85);
hlRight.position.set(0.68, 0.56, -2.18);
hlRight.target.position.set(1.25, 0.0, -10.5);
hlRight.matrixAutoUpdate = false; hlRight.updateMatrix();
hlRight.target.matrixAutoUpdate = false; hlRight.target.updateMatrix();
scene.add(hlRight, hlRight.target);

// Tight low rear crimson fill behind diffuser -> zero bleed inside cockpit
const tailPt = new THREE.PointLight(0xff1206, 0.85, 2.5, 2.2);
tailPt.position.set(0.0, 0.30, 3.08);
tailPt.matrixAutoUpdate = false;
tailPt.updateMatrix();
scene.add(tailPt);

const beamMatList = [];
const texLoader = new THREE.TextureLoader();

const beamTex = texLoader.load("assets/env/beam_headlight.png");
beamTex.colorSpace = THREE.SRGBColorSpace;
beamTex.flipY = false;
beamTex.anisotropy = maxAniso;
for (const side of [-1, 1]) {
  const mat = new THREE.MeshBasicMaterial({
    map: beamTex,
    transparent: true,
    opacity: 0.34,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    toneMapped: true,
    color: 0xcfe4ff,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(6.2, 10.6), mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(side * 0.72, 0.008, -7.05);
  mesh.renderOrder = 3;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  scene.add(mesh);
  beamMatList.push({ mat, baseOpacity: 0.34 });
}

const tailTex = texLoader.load("assets/env/spill_taillight.png");
tailTex.colorSpace = THREE.SRGBColorSpace;
const tailSpillMat = new THREE.MeshBasicMaterial({
  map: tailTex,
  transparent: true,
  opacity: 0.44,
  blending: THREE.AdditiveBlending,
  depthWrite: false,
  toneMapped: true,
});
const tailSpillMesh = new THREE.Mesh(new THREE.PlaneGeometry(4.2, 3.0), tailSpillMat);
tailSpillMesh.rotation.x = -Math.PI / 2;
tailSpillMesh.position.set(0.0, 0.007, 3.15);
tailSpillMesh.renderOrder = 3;
tailSpillMesh.matrixAutoUpdate = false;
tailSpillMesh.updateMatrix();
scene.add(tailSpillMesh);
beamMatList.push({ mat: tailSpillMat, baseOpacity: 0.44 });

// ---------------------------------------------------------------------------
// Dirty-flag render helper (0% GPU idle, locked 60fps while moving!)
// ---------------------------------------------------------------------------
let dirtyFrames = 8;
const markDirty = (count = 3) => { if (count > dirtyFrames) dirtyFrames = count; };

// ---------------------------------------------------------------------------
// Load Assets: Cycles HDR Env, Lightmapped Cracked Floor, Merged Garage, Jesko
// ---------------------------------------------------------------------------
const rgbeLoader = new RGBELoader();
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath("./vendor/three/jsm/libs/draco/gltf/");
const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);

const pmrem = new THREE.PMREMGenerator(renderer);
pmrem.compileEquirectangularShader();

let pending = 5;
let done = 0;
function markLoaded() {
  done++;
  const pct = Math.round((done / pending) * 100);
  loaderStatus.textContent = done < pending ? `LOADING 3D… ${pct}%` : "";
  markDirty(6);
  if (done >= pending) {
    loaderStatus.style.opacity = "0";
    requestAnimationFrame(() => {
      heroPoster.classList.add("is-hidden");
    });
  }
}

// 1. Cycles Equirectangular Reflection Probe
rgbeLoader.load("assets/env/garage_env.hdr", (hdrTex) => {
  hdrTex.mapping = THREE.EquirectangularReflectionMapping;
  const envRT = pmrem.fromEquirectangular(hdrTex);
  scene.environment = envRT.texture;
  scene.environmentIntensity = 1.08;
  hdrTex.dispose();
  markLoaded();
}, undefined, () => markLoaded());

// 2. Cycles Baked Floor Lightmap + Tiled Cracked PBR Floor
const floorAlbedo = texLoader.load("assets/env/floor_albedo.jpg");
const floorNormal = texLoader.load("assets/env/floor_normal.jpg");
const floorRough  = texLoader.load("assets/env/floor_rough.jpg");
floorAlbedo.colorSpace = THREE.SRGBColorSpace;
for (const t of [floorAlbedo, floorNormal, floorRough]) {
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(16, 14);
  t.anisotropy = maxAniso;
}

const floorMat = new THREE.MeshStandardMaterial({
  map: floorAlbedo,
  normalMap: floorNormal,
  normalScale: new THREE.Vector2(1.3, 1.3),
  roughnessMap: floorRough,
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

rgbeLoader.load("assets/env/floor_lightmap.hdr", (lmTex) => {
  lmTex.flipY = true;
  lmTex.channel = 1;
  lmTex.minFilter = THREE.LinearFilter;
  lmTex.magFilter = THREE.LinearFilter;
  floorMat.lightMap = lmTex;
  floorMat.lightMapIntensity = 1.08;
  floorMat.needsUpdate = true;
  markLoaded();
}, undefined, () => markLoaded());

// 3. Soft Cycles Underbody Contact AO Plane
texLoader.load("assets/env/car_contact_ao.png", (aoTex) => {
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
  markLoaded();
}, undefined, () => markLoaded());

// 4. Merged Optimized Garage GLB (~11 draw calls instead of 141!)
gltfLoader.load("assets/models/garage_opt.glb", (gltf) => {
  gltf.scene.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    mats.forEach((m) => {
      if (m.name === "Garage_Fluorescent_Tube") {
        m.color.setHex(0xfff0cc);
        m.emissive.setHex(0xffeed0);
        m.emissiveIntensity = 3.5;
      } else if (m.name === "Garage_Exit") {
        m.emissiveIntensity = 2.4;
      } else if (m.name === "Garage_TunnelRed") {
        m.color.setHex(0xff200c);
        m.emissive.setHex(0xff1406);
        m.emissiveIntensity = 4.2;
      } else if (m.name === "Garage_Ceiling_Deck") {
        m.color.setRGB(0.010, 0.011, 0.010);
        m.roughness = 0.98;
        m.metalness = 0.0;
        m.envMapIntensity = 0.04;
      } else if (m.name === "Garage_ConcreteWall") {
        m.color.setRGB(0.36, 0.37, 0.34);
        m.roughness = 0.94;
        m.envMapIntensity = 0.14;
        if (m.map) m.map.anisotropy = maxAniso;
        if (m.normalMap) m.normalMap.anisotropy = maxAniso;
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
      if (m.name && m.name.includes("Fence")) {
        m.side = THREE.DoubleSide;
      }
      if (m.map) m.map.anisotropy = maxAniso;
      m.needsUpdate = true;
    });
  });
  scene.add(gltf.scene);
  markLoaded();
}, undefined, (e) => {
  console.error("Garage load failed", e);
  markLoaded();
});

// 5. Optimized Koenigsegg Jesko GLB + refined clearcoat, dark vents & ruby taillights
const flakeNormal = makeMicroFlakeNormal(256);
gltfLoader.load("assets/models/jesko_opt.glb", (gltf) => {
  gltf.scene.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    obj.matrixAutoUpdate = false;
    obj.updateMatrix();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const upgraded = mats.map((m) => {
      if (m.name === "L1Mtl") {
        return new THREE.MeshPhysicalMaterial({
          name: "L1Mtl",
          color: new THREE.Color(0.50, 0.51, 0.50),
          metalness: 0.60,
          roughness: 0.28,
          clearcoat: 0.88,
          clearcoatRoughness: 0.095, // prevents micro-jagged specular sparkle on arches
          normalMap: flakeNormal,
          normalScale: new THREE.Vector2(0.035, 0.035),
          envMapIntensity: 1.50,
        });
      }
      if (m.name === "L3Mtl" || m.name === "Meshpart11Mtl") {
        const baseEm = m.name === "L3Mtl" ? 4.4 : 2.6;
        m.color.setRGB(0.88, 0.94, 1.0);
        m.emissive.setRGB(0.92, 0.97, 1.0);
        m.emissiveIntensity = baseEm;
        carLightMats.drl.push({ mat: m, onColor: m.color.clone(), offColor: new THREE.Color(0.03, 0.035, 0.04), onEm: baseEm });
      } else if (m.name === "Rg1Mtl" || m.name === "L6Mtl") {
        // Pure deep ruby crimson blade (zero orange/salmon tint)
        const baseEm = 3.6;
        m.color.setRGB(0.14, 0.002, 0.001);
        m.emissive.setRGB(1.0, 0.008, 0.002);
        m.emissiveIntensity = baseEm;
        carLightMats.taillight.push({ mat: m, onColor: m.color.clone(), offColor: new THREE.Color(0.05, 0.003, 0.002), onEm: baseEm });
      } else if (m.name === "Fg1Mtl") {
        m.color.setRGB(0.045, 0.052, 0.052);
        m.transparent = true;
        m.opacity = 0.58;
        m.roughness = 0.06;
        m.envMapIntensity = 1.35;
      } else if (m.name === "Meshpart2Mtl") {
        m.color.setRGB(0.045, 0.048, 0.046);
        m.metalness = 0.45;
        m.roughness = 0.36;
      } else if (m.name === "Meshpart4Mtl") {
        // Dark satin liquid chrome (fixes blown-out pale rear exhaust/bumper trim)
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
        // Darken lower rear bumper vent/diffuser cutout meshes so they stop glowing pale grey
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
  markLoaded();
}, undefined, (e) => {
  console.error("Jesko load failed", e);
  markLoaded();
});

// ---------------------------------------------------------------------------
// Full Free Orbit: Horizontal 360° + Vertical Elevation (0.22m .. 3.18m)
// ---------------------------------------------------------------------------
let targetProgress = 0;
let currentProgress = 0;
let targetCamY = BASE_CAM_Y;
let currentCamY = BASE_CAM_Y;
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
  if (Math.abs(targetProgress) > 0.003 || Math.abs(targetCamY - BASE_CAM_Y) > 0.01) hideHint();
}

function resetView() {
  dragOffset = 0;
  targetCamY = BASE_CAM_Y;
  window.scrollTo({ top: 0, behavior: "smooth" });
  targetProgress = 0;
  markDirty(6);
}

let isDragging = false;
let dragStartX = 0;
let dragStartY = 0;
let dragStartOffset = 0;
let dragStartCamY = BASE_CAM_Y;

stage.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button")) return;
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
  // OrbitControls-style vertical drag: pull scene down to look from above, push up to skim low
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

// Shift + Wheel also moves camera vertically smoothly
window.addEventListener("wheel", (e) => {
  if (e.shiftKey) {
    e.preventDefault();
    targetCamY = THREE.MathUtils.clamp(targetCamY + e.deltaY * 0.0024, MIN_CAM_Y, MAX_CAM_Y);
    hideHint();
    markDirty(4);
  }
}, { passive: false });

function setLights(nextOn) {
  lightsOn = nextOn;
  lightsTarget = nextOn ? 1 : 0;
  lightsToggle.setAttribute("aria-pressed", String(nextOn));
  lightsState.textContent = nextOn ? "ON" : "OFF";
  document.body.classList.toggle("lights-off", !nextOn);
  markDirty(6);
}

lightsToggle.addEventListener("click", () => setLights(!lightsOn));

const keysHeld = new Set();
window.addEventListener("keydown", (e) => {
  if (e.key === "l" || e.key === "L") {
    setLights(!lightsOn);
    return;
  }
  if (e.key === "r" || e.key === "R") {
    resetView();
    return;
  }
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "w", "W", "s", "S", "a", "A", "d", "D"].includes(e.key)) {
    if (e.key.startsWith("Arrow")) e.preventDefault();
    keysHeld.add(e.key.toLowerCase());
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
// Render Loop (60fps when active, 0% GPU when completely idle)
// ---------------------------------------------------------------------------
let lastTs = performance.now();
function applyLights(a) {
  hlLeft.intensity = 36 * a;
  hlRight.intensity = 36 * a;
  tailPt.intensity = 0.85 * a;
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

  // Continuous smooth keyboard glide
  let kbMoved = false;
  if (keysHeld.has("arrowright") || keysHeld.has("d")) { dragOffset += 0.24 * dt; kbMoved = true; }
  if (keysHeld.has("arrowleft")  || keysHeld.has("a")) { dragOffset -= 0.24 * dt; kbMoved = true; }
  if (keysHeld.has("arrowup")    || keysHeld.has("w")) { targetCamY = THREE.MathUtils.clamp(targetCamY + 1.55 * dt, MIN_CAM_Y, MAX_CAM_Y); kbMoved = true; }
  if (keysHeld.has("arrowdown")  || keysHeld.has("s")) { targetCamY = THREE.MathUtils.clamp(targetCamY - 1.55 * dt, MIN_CAM_Y, MAX_CAM_Y); kbMoved = true; }
  if (kbMoved) {
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    targetProgress = THREE.MathUtils.clamp(window.scrollY / maxScroll, 0, 1) + dragOffset;
  }

  const ease = 1 - Math.exp(-8.5 * dt);
  const dProg = targetProgress - currentProgress;
  const dY = targetCamY - currentCamY;
  const dL = lightsTarget - lightsAlpha;

  const moving =
    kbMoved ||
    Math.abs(dProg) > 0.00008 ||
    Math.abs(dY) > 0.0008 ||
    Math.abs(dL) > 0.0015;

  if (!moving && dirtyFrames <= 0) return;

  currentProgress += dProg * ease;
  currentCamY += dY * ease;
  lightsAlpha += dL * (1 - Math.exp(-10 * dt));
  if (Math.abs(targetProgress - currentProgress) <= 0.00008) currentProgress = targetProgress;
  if (Math.abs(targetCamY - currentCamY) <= 0.0008) currentCamY = targetCamY;
  if (Math.abs(lightsTarget - lightsAlpha) <= 0.0015) lightsAlpha = lightsTarget;

  const wrapped = ((currentProgress % 1) + 1) % 1;
  const ang = START_AZIMUTH + wrapped * Math.PI * 2;
  camera.position.set(
    ORBIT_RADIUS * Math.cos(ang),
    currentCamY,
    ORBIT_RADIUS * Math.sin(ang)
  );
  // Look slightly higher when low near floor, slightly lower into cockpit when overhead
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
