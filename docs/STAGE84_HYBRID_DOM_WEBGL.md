# STAGE84 — Halaman Hybrid DOM + WebGL Nyata dari Compiler Utama ST-DIR

**Status:** **TUTUP (§2 TERPENUHI, 2026-11-21)** — halaman React hybrid DOM + WebGL nyata (`GeneratedPage.tsx` + `SceneStage.tsx` vanilla `three` + `GLTFLoader`, nol R3F/drei, build Vite `2,58 dtk`) **PASS ×2 fresh-load deterministik**: 40 simpul DOM + teks nyata terkomposit di atas kanvas (`elementFromPoint` → `<h3>` `DEVELOPMENT`, `zIndex 1 > 0`) sekaligus kanvas WebGL 3D hidup (`3.220` segitiga, `IoU = 0,7744–0,8219`, `Δrot = 0,0000`, 4 kanal §3 PASS ×2) + `npm test` **24/24 suite PASS**.
**Tesis:** Compiler utama ST-DIR (`src/compiler/`) mampu menerbitkan **satu halaman React hybrid utuh** yang merender **secara bersamaan**:
1. Pohon DOM terukur + tipografi + kinetika GSAP ScrollTrigger dari `stdir.json`, **dan**
2. Kanvas WebGL 3D hidup (`<canvas data-scene-canvas="true">`, Three.js + `GLTFLoader`) yang memuat aset `.glb` lokal dari `assets/scene/` dan menggerakkan pose 3D secara deklaratif berdasarkan `scene-ir/0.1` — **digulir bersama oleh satu scroll dokumen yang sama**, tanpa ketergantungan `@react-three/fiber` maupun `@react-three/drei`, dan **nol delta** untuk semua halaman v1 DOM tanpa `spec.scene`.

## 1. Arsitektur Komponen Hybrid

- `src/compiler/scene-builder.ts`:
  - `buildSceneStageModule(scene)`: menurunkan import `./SceneStage` + fragment `<><SceneStage /><div ref={scopeRef} ...>…</></>` **hanya** bila `spec.scene` hadir (`scopeRef` dibuat `relative z-[1]` dengan latar transparan agar kanvas WebGL `fixed inset-0 z-0` tidak tertutup `transform: scale(s)` maupun ground opak).
  - `emitSceneStageComponent(scene, assetPrefix)`: menerbitkan `SceneStage.tsx` self-contained:
    - Mode `3d-mesh`: vanilla `three` + `GLTFLoader` (identik dengan kalibrasi STAGE82: `Box3` `<Center>` centering, `scale = 2,1`, `fov`, `SRGBColorSpace`, `ACESFilmicToneMapping`, `preserveDrawingBuffer: true`, lampu dari `ir.lights`, interpolasi `sampleSceneState(s)` pada `rotationX/Y/Z` + `posY` + background nearest-anchor).
    - Mode `band`: hard-swap `<img>` tanpa import `three`.
- `src/compiler/run.ts`: saat `--scene-ir` diberikan, selain menyalin bundel `assets/scene/`, turut menulis `SceneStage.tsx` di samping `GeneratedPage.tsx` (dan menyalin `assets/scene/` ke `public/assets/scene/` bila `--public <dir>` diberikan untuk kompatibilitas `vite build`).
- **Aturan nol-regresi v1 (BEKU):** bila `spec.scene` absen, `SceneStage.tsx` tidak ditulis dan `GeneratedPage.tsx` identik byte-per-byte dengan keluaran pra-STAGE84.

## 2. Kriteria Lolos STAGE84 (BEKU sebelum eksekusi)

1. `npm run typecheck` bersih & `npm test` (termasuk uji `SceneStage.tsx` di `src/scene/scene.test.ts`) PASS penuh.
2. Halaman hybrid `doordennis` (DOM dari `runs/bench2/door-dennis/stdir.json` + Scene IR 3D otomatis dari `npm run scene:produce --mode auto`) berhasil di-build dengan Vite (`vite build`) dan diuji **×2 fresh-load deterministik** di Playwright (`scripts/stage84-hybrid-proof.mjs`):
   - **Layer DOM aktif di atas kanvas**: `domNodeCount ≥ 30` (`[data-node]` terukur), teks nyata (`MAATWERK WEBSITES`, dll.) terrender dan terlihat di atas kanvas (`zIndex(scope) > zIndex(canvas)`);
   - **Layer WebGL 3D aktif di halaman yang sama**: `<canvas data-scene-canvas="true">` live, `triangles = 3220`, `!frameDriven`, `window.__SCENE_IR__` termuat;
   - **Paritas 4 anchor census-distinct (`s = 0 / 0,3125 / 0,375 / 0,5`)**: seluruh 4 kanal struktural §3 (`ratio ±0,05`, `luminance ±8`, `centroidX ±0,08`, `centroidY ±0,08`), paritas rotasi (`±0,05 rad`, 4 sudut unik), dan **silhouette IoU ≥ 0,70** semuanya **PASS ×2 deterministik** langsung pada `<canvas>` di dalam halaman hybrid yang juga memuat DOM + GSAP ScrollTrigger!

## Log

- 2026-11-21 — Kontrak STAGE84 dibekukan sebelum implementasi.
- 2026-11-21 — **STAGE84 TUTUP (§2 TERPENUHI)**:
  1. ✅ **Komponen live WebGL `SceneStage.tsx`** (`src/compiler/scene-builder.ts` + `react-generator.ts` + `run.ts`): vanilla `three` + `GLTFLoader` tanpa ketergantungan R3F/drei; dipasang sebagai sibling `<><SceneStage /><div ref={scopeRef} .../></>` di luar `transform: scale(s)` agar tetap viewport-fixed penuh, sementara `scopeRef` memakai `bg-transparent z-[1]` saat `spec.scene` hadir (nol-delta byte-per-byte saat absen).
  2. ✅ **Bug centering terdeteksi & tertutup**: pemanggilan `Box3().setFromObject(inner, true)` dipindah sebelum `rootGroup.add(outer)` agar titik pusat model selalu dihitung dalam ruang lokal tak-terotasi (menaikkan IoU dari `0,45–0,70` ke `0,7744–0,8219`).
  3. ✅ **Bukti hybrid nyata (`scripts/stage84-hybrid-proof.mjs` → `runs/stage84-hybrid/proof.json`)**:
     - Rantai penuh: `src/scene/run.ts --mode auto` (0 fit) → `src/compiler/run.ts --spec runs/bench2/door-dennis/stdir.json --scene-ir ...` → `vite build` (`2,58 dtk`, `950 kB`, nol R3F/drei).
     - **DOM di atas WebGL**: `40` simpul `[data-node]` (`zIndex 1 > 0`), komposit nyata terverifikasi (`elementFromPoint` mengenai `<h3>` `elem_31` `"DEVELOPMENT"` di atas kanvas — `runs/stage84-hybrid/hybrid_dom_overlay_run1.png`).
     - **Kanvas WebGL 3D hidup** (`960×600`, `3.220` segitiga, `!frameDriven`, `deterministic = true`, `allPass = true`, `distinctAngles = 4`, `0` pageErrors):
       - `s = 0`: `IoU = 0,8097`, `Δratio = 0,0000`, `Δlum = 0,00`, `Δrot = 0,0000`
       - `s = 0,3125`: `IoU = 0,8219`, `Δratio = 0,0115`, `Δlum = 4,40`, `Δrot = 0,0000`
       - `s = 0,375`: `IoU = 0,8093`, `Δratio = 0,0162`, `Δlum = 0,35`, `Δrot = 0,0000`
       - `s = 0,5`: `IoU = 0,7744`, `Δratio = 0,0074`, `Δlum = 2,01`, `Δrot = 0,0000`
  4. ✅ **`npm run typecheck` bersih & `npm test` 24/24 suite PASS**.
