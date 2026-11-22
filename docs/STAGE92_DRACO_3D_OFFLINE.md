# STAGE92 — Native 3D WebGL Draco Offline Decoding (`KHR_draco_mesh_compression`)

**Status:** CLOSED (`allPass = true`, `allDeterministic = true` ×2 offline, 0 external requests, 2/2 real Draco GLBs `minIoU >= 0.93`)
**Date:** 2026-11-22
**Baseline HEAD:** `d900055`

---

## 1. Problem & Root Cause

Real production WebGL sites compress `.glb` geometry with `KHR_draco_mesh_compression` (e.g., `cohort75/locomotive`: `33b115d8b7f5_ring.compressed.glb` [711 KB, 27,734 triangles, metallic gold + diamonds] and `976d3c3b0c80_xavier-rigged.compressed.glb` [649 KB, 19,846 triangles, 6 animations]).

Previously, the 3D pipeline failed on Draco-compressed GLBs in three places:
1. `src/scene/pose-extractor.ts`: `GLTFLoader` had no `DRACOLoader` attached, the local asset server lacked `application/wasm` MIME mapping, and metallic PBR materials (`metalness >= 0.4`) had no procedural offline `RoomEnvironment` IBL so metallic surfaces rendered pure black.
2. `src/compiler/scene-builder.ts`: `SceneStage.tsx` only imported `GLTFLoader` with no `DRACOLoader` wiring or metallic `RoomEnvironment`.
3. `src/scene/producer.ts`, `src/compiler/run.ts`, and `src/compiler/export-app.ts`: never detected `KHR_draco_mesh_compression` in `.glb` headers nor bundled local offline decoder binaries (`draco_decoder.wasm`, `draco_wasm_wrapper.js`, `draco_decoder.js`) into `assets/scene/draco/`.

---

## 2. Shipped General Solution (Zero CDN, Zero Delta on Non-Draco)

1. **Pure-Node GLB Draco detector & offline decoder bundler (`src/scene/draco.ts`):**
   - `glbUsesDraco(pathOrBuf)` parses the binary GLB header (`glTF` magic + `JSON` chunk 0) to detect `KHR_draco_mesh_compression` in `extensionsUsed`/`extensionsRequired`.
   - `resolveLocalThreeDir`, `resolveLocalDracoDecoderDir`, and `copyLocalDracoDecoders` bundle `draco_decoder.wasm`, `draco_wasm_wrapper.js`, and `draco_decoder.js` directly from local `three` packages into `assets/scene/draco/` strictly when Draco is used (zero extra files or imports on uncompressed GLBs).
2. **Offline pose extractor (`src/scene/pose-extractor.ts`):**
   - Added `application/wasm` MIME type; wired `DRACOLoader` to local `/three/examples/jsm/libs/draco/gltf/` with clean `dispose()`.
   - Attached zero-asset procedural `RoomEnvironment` PMREM when the loaded GLB contains metallic PBR materials (`metalness >= 0.4`) and scaled camera near plane (`Math.max(0.01, Math.min(0.1, maxDim * 0.01))`) so small-scale GLBs never clip.
3. **Scene IR & Compiler (`src/scene/types.ts`, `validate.ts`, `producer.ts`, `src/compiler/scene-builder.ts`, `run.ts`, `export-app.ts`):**
   - Added backward-compatible optional `stage.draco?: boolean` on `scene-ir/0.1`, auto-detected from `.glb` binary headers.
   - `SceneStage.tsx` attaches `DRACOLoader` pointing to `new URL("./assets/scene/draco/", window.location.href).href` when `stage.draco === true`, emits `data-scene-draco="true"`, disposes `dracoLoader` on unmount, reports honest `onError` state to `window.__proof`, and attaches procedural `RoomEnvironment` for metallic PBR meshes (`metalness >= 0.4`).

---

## 3. Verification Results (`runs/stage92-draco/proof.json`)

- **Unit & typecheck:** `npm run typecheck && npm test` → **24/24 suites PASS** (including Test 5 in `src/scene/scene.test.ts` verifying Draco header detection, local decoder resolution, zero-delta non-Draco lowering, and offline `DRACOLoader` lowering).
- **Live Playwright + Three.js + `export:app --build --verify-offline` ×2 proof (`scripts/stage92-draco-proof.mjs`):**

| Model (Real `locomotive` Draco GLB) | `resolvedMode` | `minIoU` (Gate ≥ 0.90) | `minBboxIoU` | `minContainment` | Decoded Triangles | Offline App (`draco`, ext=0, err=0) | Det ×2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `33b115d8b7f5_ring.compressed.glb` | **`3d-mesh`** | **`0.9455`** | `0.9680` | `0.9965` | **`27,734`** | `ok=true`, `draco=true`, `ext=0`, `err=0` | **`true`** |
| `976d3c3b0c80_xavier-rigged.compressed.glb` | **`3d-mesh`** | **`0.9318`** | `0.9695` | `0.9669` | **`19,846`** | `ok=true`, `draco=true`, `ext=0`, `err=0` | **`true`** |

- **Honest-abstain guardrail preserved:** Running `produceSceneIR(..., { mode: 'auto' })` on `runs/cohort75/locomotive/trace.json` detects `stage.draco = true` while still honestly abstaining to `band` (`maxRatio=0.9758 >= 0.85` on opaque red fullscreen video frames).
