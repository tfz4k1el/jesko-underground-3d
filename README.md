# JESKO — Real-Time 3D WebGL Showcase

Real-time Three.js `0.170.0` WebGL2 scene featuring a Draco-optimized Koenigsegg Jesko inside a concrete underground parking garage with Cycles-baked reflections, floor lightmap, and local contact AO.

## Controls
- **Scroll**, **drag left/right**, or **`←` / `→` / `A` / `D`**: Orbit 360° around the Jesko.
- **Drag up/down**, **`↑` / `↓` / `W` / `S`**, or **`Shift + Scroll`**: Move camera vertically (`0.22 m` – `3.18 m`).
- **`Z` / `C`**: Zoom in / zoom out (`3.2 m` – `9.8 m`).
- **Top-right `LIGHTS ON / OFF`** or **`L`**: Toggle headlights, DRLs, floor light cones, and crimson taillights.
- **`X`**: Reset camera, zoom, height, scroll, and lights.
- **Bottom-right menu (`≡`)**: Controls list and direct link to the source 3D model.

## Run Locally
```powershell
python -m http.server 8080 --directory .
```
Or double-click `serve.ps1`, then open `http://localhost:8080`.

## Model Credit
This work is based on [2020 Konigsegg Jesko](https://sketchfab.com/3d-models/2020-konigsegg-jesko-646cd7fc40244e9ba9a62823556a4ad5) by [𝙎𝙍𝙏 𝙋𝙚𝙧𝙛𝙤𝙢𝙖𝙣𝙘𝙚™](https://sketchfab.com/TheRealSRT), licensed under CC-BY-4.0 (see `assets/car_license.txt`). Environment textures & props are CC0 from Poly Haven and ambientCG.
