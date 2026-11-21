# STAGE83 — Producer Generik `scene-ir/0.1` + Integrasi ke Pipeline Utama (`src/scene/` & `src/compiler/`)

**Status:** **TUTUP (§3 TERPENUHI, 2026-11-21)** — modul produksi generik `src/scene/` + integrasi compiler utama `src/compiler/` (`--scene-ir`, self-contained `assets/scene/`, nol-delta v1 DOM) selesai; `npm run typecheck` bersih, `npm test` **24/24 suite PASS**, dan E2E CLI (`scene:produce` mode `auto`→`3d-mesh` & `band` + `src/compiler/run.ts`) terverifikasi penuh.
**Tujuan:** memindahkan keberhasilan skrip kasus-tunggal STAGE81/82 (`stage81-producer-doordennis2.mjs`, `stage82-pose-producer.mjs`) menjadi **modul produksi generik** di bawah `src/scene/` dan menyambungkannya secara aditif ke compiler utama `src/compiler/` — **nol hardcoding nama situs**, **nol delta pada seluruh spesifikasi v1 DOM yang sudah ada**, dan **bukti e2e + unit test terintegrasi ke `npm test`**.

## 1. Arsitektur Modul (`src/scene/` + `src/compiler/`)

| Komponen | Lokasi | Tanggung Jawab |
|---|---|---|
| Skema & Tipe IR | `src/scene/types.ts` | Definisi TypeScript kanonik `SceneIR` (`scene-ir/0.1`, sesuai `docs/SCENE_IR_SCHEMA.md`). |
| Validator IR | `src/scene/validate.ts` | `validateSceneIR(ir, baseDir?)` — satu sumber kebenaran validasi (3D mesh + kanal band + `rotationZ` + eksistensi aset di disk). |
| Selektor Fase & Producer Generik | `src/scene/producer.ts` | `selectDistinctAnchors(...)` (greedy farthest-point berbasis jarak census §2.6, abstain jujur `<3`) + `produceSceneIR(options)` dengan mode `band \| 3d \| auto` (di `auto`, mencoba ekstraksi pose 3D multi-view bila `.glb` + ≥3 frame ada; bila `minIoU < 0,60`, fallback jujur ke `band` dengan alasan tercatat). |
| Ekstraktor Pose 3D Multi-View | `src/scene/pose-extractor.ts` | Generalisasi `stage82-pose-producer.mjs`: offline Three.js lokal `0.180.0`, multi-view canonical orientation discovery, bbox-invariant distance, silhouette+bbox IoU refinement, phase-unwrapping, kalibrasi cahaya 1D otomatis (0 fit manual). |
| CLI Produksi | `src/scene/run.ts` | `npm run scene:produce -- --trace <trace.json> [--model <glb>] --out <dir> [--mode auto\|3d\|band]` |
| Integrasi Compiler Utama | `src/dsl/types.ts`, `src/dsl/validate.ts`, `src/compiler/react-generator.ts`, `src/compiler/run.ts` | Field opsional `STDIRSpec.scene?: SceneIR`; flag `--scene-ir <path>` pada `src/compiler/run.ts` menyalin `scene-ir.json`, `.glb`, dan `frames/*.png` ke `<out>/assets/scene/` (self-contained offline), mencatat sha256 di `artifact.json`, serta menurunkan panggung deklaratif `[data-scene-stage="true"]` (mode `band` / `3d-mesh` dengan `sampleSceneState` tersinkron scroll + `window.__SCENE_IR__`). |
| Pengujian | `src/scene/scene.test.ts` | Terdaftar di `npm test`: validator (termasuk 5/5 IR tersertifikasi), seleksi census-distinct + kasus degenerat abstain, integrasi compiler (nol delta untuk v1 DOM tanpa `spec.scene` + lowering valid untuk mode `band` & `3d-mesh`). |

## 2. Aturan Nol-Regresi v1 (BEKU)

1. Setiap `STDIRSpec` tanpa field opsional `scene` WAJIB menghasilkan `GeneratedPage.tsx` dan `kinetics.json` **identik byte-per-byte** (nol perubahan pada v1 DOM).
2. Seluruh test suite `npm test` + `npm run typecheck` WAJIB lolos 100%.
3. Seluruh 5 IR tersertifikasi (`octopus`, `zacamil`, `honda`, `doordennis-band`, `doordennis-3d`) WAJIB lolos validator bersama (`src/scene/validate.ts` & `scripts/validate-scene-ir.mjs`).

## 3. Kriteria Lolos STAGE83 (BEKU sebelum implementasi)

1. `npm run typecheck` dan `npm test` (termasuk `src/scene/scene.test.ts`) PASS penuh.
2. CLI generik `npm run scene:produce` menghasilkan IR **valid tanpa hardcoding** pada `runs/stage81-doordennis/probe-band-dense/trace.json` dalam kedua mode:
   - `--mode auto` → otomatis naik ke mode **3D murni** (`minIoU ≥ 0,70`, `fit.rounds = 0`) + bukti replay ×2 deterministik di eksekutor R3F;
   - `--mode band` → menghasilkan IR **kanal band** (`4 anchor census-distinct`, `fit.rounds = 0`).
3. Compiler utama `tsx src/compiler/run.ts --spec ... --scene-ir ... --out ...` menghasilkan artefak **self-contained offline** (`GeneratedPage.tsx`, `kinetics.json`, `artifact.json`, `assets/scene/scene-ir.json`, `assets/scene/models/*.glb`) dan tervalidasi zero-regression pada spec tanpa `--scene-ir`.

## Log

- 2026-11-21 — Kontrak STAGE83 dibekukan sebelum implementasi.
- 2026-11-21 — **STAGE83 TUTUP (§3 TERPENUHI)**:
  1. ✅ **Modul generik `src/scene/`** (`types.ts`, `validate.ts`, `pose-extractor.ts`, `producer.ts`, `run.ts`, `scene.test.ts`): nol hardcoding nama situs, bebas ketergantungan jaringan (Three.js lokal `0.180.0`), dan kebal injeksi `__name` `tsx`/`esbuild` di dalam `page.evaluate`.
  2. ✅ **Integrasi compiler utama** (`src/dsl/types.ts`, `src/dsl/validate.ts`, `src/compiler/scene-builder.ts`, `src/compiler/react-generator.ts`, `src/compiler/run.ts`): field opsional `STDIRSpec.scene?: SceneIR` dan flag `--scene-ir <path>` memvalidasi IR, menyalin `scene-ir.json` + `.glb` + `frames/*.png` ke `<out>/assets/scene/`, mencatat `sceneMode` + `sceneIrSha256` di `artifact.json`, dan menurunkan panggung deklaratif `[data-scene-stage="true"]` tanpa menyentuh output halaman v1 DOM tanpa `spec.scene`.
  3. ✅ **Verifikasi E2E CLI generik (`npm run scene:produce`)** pada `runs/stage81-doordennis/probe-band-dense/trace.json`:
     - `--mode auto` → otomatis naik ke **`3d-mesh`** (`4 distinct / 17 stops`, `abstain=13`, `minPairwiseNormDist=0,526`, `orient=Z-up(+pi/2X)`, `minIoU=0,7891`, `minBboxIoU=0,9188`, `distExec=285,89`, `rounds=0`) → `validate-scene-ir.mjs` ✓.
     - `--mode band` → **`band`** (`4 distinct / 17 stops`, `rounds=0`) → `validate-scene-ir.mjs` ✓.
  4. ✅ **Verifikasi compiler utama (`src/compiler/run.ts`)** pada `runs/bench2/door-dennis/stdir.json`:
     - Tanpa `--scene-ir` (`compiled-v1`): nol kode scene, `kineticsSha256 = c270fb97…`.
     - Dengan `--scene-ir` 3D (`compiled-3d`): `sceneMode="3d-mesh"`, 1 aset `.glb` + `scene-ir.json` tersalin ke `assets/scene/`, `validate-scene-ir.mjs` ✓, `kineticsSha256` identik bit-per-bit.
     - Dengan `--scene-ir` band (`compiled-band`): `sceneMode="band"`, 5 aset (`model.glb` + 4 PNG) tersalin ke `assets/scene/`, `validate-scene-ir.mjs` ✓.
  5. ✅ **`npm run typecheck` bersih & `npm test` 24/24 suite PASS** (termasuk `src/scene/scene.test.ts` yang menguji 5/5 IR tersertifikasi, kasus negatif validator, seleksi §2.6 + kasus datar abstain, serta regresi nol-delta v1).
