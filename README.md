# JESKO — B4 Underground (Real-Time 3D WebGL Showcase)

Real-time Three.js `0.170.0` WebGL2 scene featuring a Draco-optimized Koenigsegg Jesko inside an underground concrete parking garage with Cycles-baked reflections, floor lightmap, and local contact AO.

## Highlights
- **Optimized 3D Assets:**
  - `assets/models/jesko_opt.glb` (`5.35 MB`, Draco level 6) — clearcoat GT Silver Metallic paint with procedural micro-flake normal map, dark liquid chrome trim, smoked glass, ruby crimson taillights.
  - `assets/models/garage_opt.glb` (`2.49 MB`, merged into **10 meshes / draw calls** from 141, 1K wall textures) — concrete walls/pillars/beams with meter-scale box UVs, flat matte ceiling, `P4` signage, `EXIT` signs, shutters, red tunnel signals, fluorescent tubes, bollards.
- **Anti-Aliasing & Film Finish:** `4× MSAA` `HalfFloatType` render target → half-res `UnrealBloomPass` → `AgXToneMapping` → `SMAAPass` → subtle luminance-weighted anti-banding micro-grain `ShaderPass`.
- **Efficiency:** Half-resolution bloom, static world matrices (`matrixAutoUpdate = false`), capped anisotropy (`<= 8`), and dirty-flag rendering (`0%` GPU idle, smooth 60fps when moving).
- **Offline Ready:** Self-hosted Three.js modules and Draco WASM decoder under `vendor/three/`.

## Controls
- **Scroll** or **click-and-drag left/right** or **`←`/`→` / `A`/`D`**: 360° orbit around the Jesko.
- **Click-and-drag up/down**, **`↑`/`↓` / `W`/`S`**, or **`Shift + Scroll`**: Move camera freely vertically (`0.22 m` ground-skimming to `3.18 m` overhead).
- **Top-right `LIGHTS ON / OFF`** or **`L`**: Toggle live headlights, DRLs, floor light cones, ruby taillights, and rear bounce.
- **`R`**: Smoothly reset to the initial `000°` hero front 3/4 view.

## Note on Doors, Hood & Trunk
The downloaded CC-BY-4.0 Jesko mesh merges body panels by material into monolithic chassis-length meshes (`Object_11/12/20/21/24/31`) rather than separate articulated door, hood, and trunk parts with interiors/jambs, so openable panel controls were intentionally omitted.

## Run Locally
```powershell
python -m http.server 8080 --directory .
```
Or double-click `serve.ps1`, then open `http://localhost:8080`.

## Credits
- **Koenigsegg Jesko 3D model:** CC-BY-4.0 by 𝙎𝙍𝙏 𝙋𝙚𝙧𝙛𝙤𝙢𝙖𝙣𝙘𝙚™ (`assets/car_license.txt`).
- **Textures & props:** CC0 from Poly Haven and ambientCG.
