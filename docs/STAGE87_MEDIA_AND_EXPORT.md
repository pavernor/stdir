# STAGE87 — Media Penuh ke DOM & Ekspor Aplikasi Produksi 1-Perintah

**Status:** **TUTUP — 3/3 APLIKASI PRODUKSI 1-PERINTAH PASS ×2 OFFLINE** (2026-11-22, lanjutan STAGE86 `0688456`; bukti: `runs/stage87-export/proof.json`).

## 0. Celah Produksi yang Ditutup
1. **Kebocoran bundler media di [src/compiler/run.ts](file:///home/alvn/Documents/Riset/OpenCode/src/compiler/run.ts):** sebelumnya hanya menyalin `/assets/media/...` dari `visual.src` dan `visual.poster`, melewatkan `visual.canvasFrames[*].src`, `<image href="/assets/media/...">` pada `visual.svgInline`, dan `url('/assets/media/...')` pada `visual.backgroundImage`, serta tidak memirror media ke `--public-dir`.
2. **Lokalisasi `backgroundImage` parsial di [src/dsl/build-stdir.ts](file:///home/alvn/Documents/Riset/OpenCode/src/dsl/build-stdir.ts):** `backgroundImage` sebelumnya mencocokkan URL mentah ke `capturedMedia` tanpa resolusi origin (`localizeMediaUrl`), sehingga `url('/images/...')` relatif tidak terlokalisasi.
3. **Alur produksi terpecah & `demo-run` belum mengenal `SceneStage`:** pengguna harus menjalankan 4–5 perintah manual; `scripts/demo-run.ts` belum menyalin `SceneStage.tsx` / `assets/scene/`.

## 1. Kontrak STAGE87 (BEKU)
1. **Kolektor & bundler media 5-kanal (`src/compiler/media-bundle.ts`):**
   - Menangkap seluruh referensi `/assets/media/...` dari 5 kanal: `visual.src`, `visual.poster`, `visual.canvasFrames[*].src`, `visual.svgInline`, dan `visual.backgroundImage`.
   - Menyalin ke `outDir/assets/media/` dan memirror ke `publicDir/assets/media/` bila `--public-dir` diberikan; mencatat `mediaAudit { referenced, copied, missing }` di `artifact.json` (hilang tidak pernah diam).
2. **`src/dsl/build-stdir.ts`:** `visual.backgroundImage` memakai `localizeMediaUrl` yang sama dengan `src`/`poster` (nol regresi pada trace lama).
3. **`scripts/demo-run.ts`:** otomatis menyalin `SceneStage.tsx` + `assets/scene/` + alias `three` bila artefak generated membawa scene hybrid.
4. **CLI 1-perintah `npm run export:app` (`src/compiler/export-app.ts`):**
   - Masukan: `--trace <trace.json>` atau `--spec <stdir.json>` (plus opsional `--scene-ir`, `--auto-scene`, `--no-responsive`, `--build`, `--verify-offline`).
   - Menghasilkan proyek Vite + React 19 + Tailwind v4 + GSAP (+ Three.js bila ada `SceneStage`) standalone yang lengkap dengan `fonts.css`, seluruh media 5-kanal, responsive reflow `< 768px`, dan `export-manifest.json`.
5. **Kriteria bukti ×2 (`scripts/stage87-export-proof.mjs`):**
   - Ekspor 3 kasus nyata yang mewakili semua kanal media & arsitektur:
     1. **`howvideo`** (37+ gambar + `canvasFrames` 5-fase + font tertangkap)
     2. **`locomotive`** (trace kohor mentah + `--auto-scene` fallback jujur `band` + 200 DOM node + 8 media + 1 timeline GSAP)
     3. **`door-dennis`** (hybrid DOM + 3D WebGL `SceneStage` live + responsive 390px)
   - Seluruh 3 aplikasi: `vite build` PASS, `missingMedia === 0`, verifikasi `--verify-offline` (semua request eksternal diblokir) menghasilkan **0 broken images, 0 HTTP ≥400/SPA-fallback, 0 runtime errors**, dan mobile `390px` `spill < 5%` — deterministik ×2!

## 2. Hasil Ekspor 1-Perintah Terverifikasi (`runs/stage87-export/proof.json`)

| Aplikasi | Perintah | Media 5-Kanal | Font | Scene | Offline ×2 (Desktop) | Mobile `390px` |
|---|---|---|---|---|---|---|
| `howvideo_fullMedia` | `export:app --spec runs/cohort75/howvideo/stdir.json --build --verify-offline` | **42/42** (`missing=0`, termasuk 5 `canvasFrames`) | 2 captured | — | **0 broken, 0 badHttp, 0 err** | **`spill=0,2%`, `scrollW=390`** |
| `locomotive_autoScene` | `export:app --trace runs/cohort75/locomotive/trace.json --auto-scene --build --verify-offline` | **13/13** (`missing=0`, naik dari 8 karena 5 `canvasFrames` ikut tersalin) | 2 captured | `band` (fallback jujur `maxRatio=0,9758`, 8 aset) | **0 broken, 0 badHttp, 0 err** | **`spill=0,0%`, `scrollW=390`** |
| `doordennis_hybrid3D` | `export:app --spec runs/bench2/door-dennis/stdir.json --scene-ir ... --build --verify-offline` | 0/0 (`missing=0`) | 4 captured | `3d-mesh` live WebGL | **0 broken, 0 badHttp, 0 err** | **`spill=0,0%`, `scrollW=390`** |

## Log
- 2026-11-22 — Kontrak STAGE87 dibekukan sebelum implementasi.
- 2026-11-22 — Implementasi `src/compiler/media-bundle.ts` (5-kanal), perbaikan `localizeMediaUrl` untuk `backgroundImage` di `src/dsl/build-stdir.ts`, integrasi `SceneStage` di `scripts/demo-run.ts`, CLI 1-perintah `src/compiler/export-app.ts` (`npm run export:app`), Test 24 di `react-generator.test.ts`, dan bukti `scripts/stage87-export-proof.mjs`: **allPass=true** (3/3 ×2 deterministik). **STAGE87 TUTUP.**
