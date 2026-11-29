# STAGE115–STAGE120 — Penutupan Konsolidasi Arsitektur, Kontrak Formal, & Blind Held-Out Stress Wave

**Status:** CLOSED & FROZEN (2026-11-29) — seluruh tahap (STAGE115–STAGE120C) terverifikasi deterministik, zero-regression kohort lulus, CI hijau (26 suites + Rust CLI 18/18), dan uji end-to-end `stdir` CLI lulus penuh (`offline + visual full strict`)
**Date:** 2026-11-29
**Baseline HEAD:** `8eac75b` (master, STAGE114 Closure)
**Code HEAD:** `bc5cb01` (CI run `46236921063` **success** — `Typecheck & Test Suite (26 suites)` ✓ 14m11s, `Rust CLI (stdir-cli)` ✓ 1m6s)
**Host GPU Verifikasi:** `Pc-D-Alvin` (NVIDIA A30 24 GiB, `STDIR_GPU_ANGLE=gl-egl`)
**Bukti Beku (`Pc-D-Alvin`):** `runs/stage120-raw/` (baseline blind zero-shot beku), `runs/stage120-w1/` (STAGE120B), `runs/stage120-w2/` (STAGE120C final)

Ambang evaluasi beku (`MIN_LIFT 0,25`, `VACUOUS_BASELINE 0,985`, `stabilityThreshold 0,995`, `streak >= 3`, `spillMax 5%`, `frameByteGate 512 B`, toleransi layout `2 px`, toleransi pin `3 px`) **tidak pernah dilonggarkan**, dan **tidak ada hardcode domain maupun selector**.

---

## 1. Ringkasan Commit & CI (STAGE115 → STAGE120C)

| Stage | Commit | CI Run | Status | Ringkasan Perubahan Generik |
| --- | --- | --- | --- | --- |
| GPU ANGLE | `3af5b55` | — | ✓ | Opt-in `--gpu-angle` / `STDIR_GPU_ANGLE` untuk akselerasi WebGL headless |
| I4 Awal | `125e1af` | — | ✓ | Rekonsiliasi awal `timeTrack` satu-kali vs `settledGeometry` pasca-trigger |
| STAGE115 | `bdcacba` | — | ✓ | Perbaikan generik `scroll-behavior:smooth`, consent/modal, sticky-slot release, gradien SplitText, clean-arm canvas `s=0`, URL relatif `<base href="/">` |
| STAGE116 | `23483be` | `46181564482` | ✓ success | Modularisasi `src/dsl/build-stdir.ts` (`theme-media.ts`, `kinetics-builder.ts`, `layout-helpers.ts`) + **Post-Build Invariants Engine (`I1–I6`)** di `src/dsl/invariants.ts` + `invariants.test.ts` |
| STAGE116B | `a21394a` | `46183855168` | ✓ success | Ekstraksi `src/dsl/anchoring.ts` (`build-stdir.ts` 5.088 → 2.990 baris, `-41%`), ekspor `KINETICS` bersih, publikasi `report.invariants` ke `export-manifest.json` & `REPORT.md` Rust CLI (`crates/stdir-cli/src/report.rs`, 18/18 tests) |
| STAGE117 | `df784a0` | `46186075023` | ✓ success | **Probe-Output Contract Validator (`P1–P7`)** di `src/probe/trace-contract.ts` + suite fixture Chromium deterministik offline `src/probe/probe-fixtures.test.ts` (suite CI ke-26) |
| STAGE118 | `de51590` | `46188263595` | ✓ success | Modularisasi `src/probe/extractor.ts` (`3.353 → 1.074` baris, `-68%`: `dynamic-media-snapshot.ts`, `compact-builder.ts`, `consent-and-fonts.ts`) dan `src/probe/scroll-sampler.ts` (`2.734 → 1.174` baris, `-57%`: `scroll-calibration.ts`, `settled-frames.ts`) |
| STAGE119 | `d8f0f78` | `46191340391` | ✓ success | Alignment `pageHeightDiverged` (`lume-land visual:0.50` `0,1119 → 0,7200`, `44/0/0/0`), resolusi CSS `var(--...)` pada `<svg>` inline, skip `<canvas>` tersembunyi di `canvasIntersectsViewport`, deteksi `hid: 1` pada SPA 100vh non-scrollable |
| STAGE120B | `c71081a` → `658605a` | `46234886123` | ✓ success | Simetri Invariant `I4b`/`I4c`, anchor `top-[]` keturunan `fixed` di dalam leluhur `fixed`, sinkronisasi frame anak di `applySettledPose`, proteksi `designRect` dari AABB `state.sz` rotasi/skala, guard `sticky` (`lockedSSpan >= 0.6` + pembersihan anak non-fixed dari `fixedRootIds`/`evidenceFixedIds`), anggaran multi-kanvas adaptif di `snapshotDynamicMedia` |
| STAGE120C | `bc5cb01` | `46236921063` | ✓ success | Nolkan `xPercent`/`yPercent: 0` di runtime GSAP pada track piksel `x`/`y`, guard `bakedLm` terhadap leluhur berskala & `lm` non-`s=0`, pemulihan `rect/scale` untuk `paint` skala murni tanpa leluhur rotasi ter-retensi, ekstraksi `@font-face` inline `data:font/...;base64,...`, penyaringan `src` remote mentah pada `<iframe>` pihak ketiga |

---

## 2. Konsolidasi Arsitektur & Kontrak Formal

### 2.1 Modularisasi Kode Inti (`wc -l` pada `bc5cb01`)
- **DSL (`src/dsl/`)**: `build-stdir.ts` (2.990 baris, turun dari 5.088), `kinetics-builder.ts` (977), `anchoring.ts` (597), `theme-media.ts` (540), `invariants.ts` (402), `layout-helpers.ts` (207).
- **Probe (`src/probe/`)**: `extractor.ts` (1.074 baris, turun dari 3.353), `scroll-sampler.ts` (1.174 baris, turun dari 2.734), `dynamic-media-snapshot.ts` (1.381), `settled-frames.ts` (823), `scroll-calibration.ts` (801), `compact-builder.ts` (771), `consent-and-fonts.ts` (317), `trace-contract.ts` (315).

### 2.2 Kontrak Probe (`P1–P7`, `src/probe/trace-contract.ts`)
Menvalidasi keluaran probe sebelum masuk DSL: geometri/viewport (`P1`), integritas graf ID/parent (`P2`), monotonisitas trajektori (`P3`), konsistensi driver gulir (`P4`), paritas frame settle (`P5`), audit URL media relatif rute dalam (`P6`), dan penjaga semantik hulu seperti `text-fill-color: transparent` telanjang (`P7`).

### 2.3 Invarian Pasca-Build Idempoten (`I1–I6`, `src/dsl/invariants.ts`)
Dijalankan otomatis sebelum validasi skema ST-DIR dan dipublikasikan ke `export-manifest.json` + `REPORT.md`:
- `I1_TEXT_FILL_RENDERABILITY`: melepas `textFill: 'transparent'` tanpa `textStroke`/`backgroundImage`.
- `I2_HIDDEN_CANVAS_INTEGRITY`: memulihkan `visibility: 'hidden'` pada kanvas `hid === 1` tanpa state terlihat.
- `I3_FIXED_S0_POSE_CONSISTENCY`: mencegah translasi statis ganda pada root `fixed` di `s=0`.
- `I4_SETTLED_TIME_TRACK_CONFLICT` (`I4a` / `I4b` / `I4c`): membuang `timeTrack` satu-kali atau hantu yang bertentangan dengan `settledGeometry` pasca-trigger, pra-trigger, maupun diam lintas stop.
- `I5_RELATIVE_MEDIA_URL`: mendeteksi URL media relatif telanjang yang belum dilokalisasi.
- `I6_STRUCTURAL_TELEMETRY`: melacak `duplicateTextNodes` dan `lockedCompensationTracks`.

---

## 3. Hasil Kohort Blind Held-Out STAGE120 (6 URL Baru — Frozen)

Enam URL baru di luar seluruh kohort sebelumnya diprobe mentah (**`stage120-raw`**, `d8f0f78`), diikuti tepat 2 gelombang perbaikan 100% generik (**`stage120-w1` / STAGE120B** dan **`stage120-w2` / STAGE120C**), lalu **dibekukan** untuk mencegah overfitting.

| Situs | URL | `stage120-raw` (Zero-Shot) | `stage120-w1` (120B) | `stage120-w2` (120C Final) | Pencapaian Kunci |
| --- | --- | --- | --- | --- | --- |
| **`matthieugivelet`** | `https://matthieugivelet.com/` | `43/18/0/0` | **`43/0/0/0` FULL PASS** | **`43/0/0/0` FULL PASS** | 18/18 fail tuntas (`0,00px`), visual `0.79 / 0.86 / 0.91 / 0.95 / 0.89` |
| **`blue2purple`** | `https://blue2purple.com/` | `31/16/0/0` | `41/5/0/0` | **`45/1/0/0`** (`-15` fail) | Visual **5/5 PASS**, `pin` **PASS**, 31/32 layout PASS (`-760.5px` & `elem_65..68` tuntas) |
| **`abatable`** | `https://abatable.com/` | `27/19/0/0` | `42/3/0/0` | **`42/3/0/0`** (`-16` fail) | **25/25 layout PASS** (`-1433px` tuntas), **3/3 occlusion PASS** |
| **`switchblade`** | `https://switchblade-awwwards.vercel.app/` | `41/2/0/0` | `35/2/0/0` | **`35/2/0/0`** | `elem_3@0.25` 70,7px hilang, `elem_13` `860×756` & `pin` 14/15 box `0px`, visual **4/5 PASS** |
| **`nesilnoble`** | `https://nesilnoble.com/` | `38/13/0/0` | `37/13/0/0` | **`42/7/0/0`** (`-6` fail) | Size `+7021px → 0px`, 8/8 hero shift `(-708,-438) → 0px`, font inline base64 `Melodrama` & `Big Shoulders` tertangkap |
| **`sybiosme`** | `https://www.sybiosme.com/en#top` | `TIMEOUT (420s)` | `39/8/0/0` (`334s`) | **`40/7/0/0`** | Bebas timeout (`snapshotDynamicMedia` `166.5s → 104.1s`), `pin` **25/25 `0.4px` PASS**, `media` **PASS**, visual **3/5 PASS** (`0.90 / 0.90 / 0.55`) |

- **Ringkasan agregat STAGE120**: total fail pada 5 situs yang sempat selesai di baseline turun **`68 → 23 (120B) → 13 (120C)` (`-80,9%` fail)**, sementara `sybiosme` pulih dari timeout 420 detik menjadi selesai penuh dalam 334 detik dengan `0` galat kontrak probe dan `0` repair invarian.

---

## 4. Uji End-to-End Rust CLI (`stdir`) & Zero-Regression Kohort (`bc5cb01`)

### 4.1 Smoke Test Produksi `stdir-cli` pada `Pc-D-Alvin` A30
- `cargo test --manifest-path crates/stdir-cli/Cargo.toml`: **18/18 PASS**.
- `stdir doctor`: **7/7 ✓ (`overall: ok`)** (`node v24.14.1`, Playwright, Chromium, cache build).
- `stdir export --trace runs/stage120-w2/matthieugivelet/trace.json --build --verify-offline --verify-visual --channel chrome`:
  - **Overall verdict**: **`PASS (offline + visual full strict)`**.
  - **Offline multi-viewport (4 ukuran, deterministik ×2)**: Desktop 1440, Tablet 1024, Tablet 768, Mobile 390 — semua `0` brokenImages, `0` badHTTP, `0` consoleErrors, **`0.0%` spillRate**.
  - **Visual scroll contract (`--verify-visual`)**: **`44 pass, 0 fail, 0 unverified, 0 vacuous`** (`0.00: 0.8519`, `0.25: 0.9121`, `0.50: 0.9242`, `0.75: 0.9589`, `1.00: 0.8993`).
  - **Invariants surfacing**: `export-manifest.json` dan `REPORT.md` menampilkan 17 repair `I4_SETTLED_TIME_TRACK_CONFLICT`, `0` warning, `0` `duplicateTextNodes`, `0` `lockedCompensationTracks`.

### 4.2 Zero-Regression Benchmark (`bc5cb01`, deterministik ×2)
- **STAGE95 (6 situs full-pass bench)**: **6/6 FULL PASS (`det=true`)** — `lume-land 44/0`, `howvideo 26/0`, `locomotive 25/0`, `brittanychiang 63/0`, `overreacted 36/0`, `cuberto 52/0` (plus `pudding-ew` terkonfirmasi 0-diff fungsional terhadap `d8f0f78`).
- **STAGE96 (4 situs Awwwards held-out + multi-viewport export)**: **4/4 FULL PASS (`det=true`, `exportPass=4/4`)** — `two26 30/0`, `linear 54/0`, `resend 32/0`, `14islands 26/0` (spill mobile/tablet `0.0–0.7%`).
- **Unit & Fixture Suite**: `tsc --noEmit` (0 galat), `npm test` (**26/26 suite**, termasuk `build-stdir.test.ts` 83/83, `invariants.test.ts` 10/10, `probe-fixtures.test.ts` 8/8).
- **Kebersihan Host (`Pc-D-Alvin`)**: `CLEAN_NO_STRAY_OR_ZOMBIE`, `CLEAN_TMP`, disk `147G` tersedia, GPU `NVIDIA A30 0%` idle, seluruh direktori beku utuh.
