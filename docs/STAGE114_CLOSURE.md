# STAGE114 — Penutupan Akhir (Floema & Sondaven: Builder, Worker-Canvas, Kanvas Tinggi, Proteksi S5/Timeout, & Delayed Consent)

**Status:** CLOSED (2026-11-28) — seluruh gelombang dieksekusi, diverifikasi deterministik ×2, zero-regression kohort lulus, dan CI hijau pada kedua job
**Date:** 2026-11-28
**Baseline HEAD:** `02225c2` (master, STAGE113)
**Code HEAD:** `8eac75b` (CI run `46148966957` **success** — `Typecheck & Test Suite (24 suites)` ✓ 11m27s, `Rust CLI (stdir-cli)` ✓ 1m14s)
**Bukti:** `runs/stage114/wave1/proof.json`, `runs/stage114/wave2/proof.json`, `runs/stage114/wave3/proof.json`, `runs/stage114/wave4c/proof.json`, `runs/stage114/wave5/proof.json`, `runs/stage114/logs/*`

---

## 1. Ringkasan Commit & CI per Gelombang (semua hijau di `master`)

| Wave | Commit | CI Run | Status | Ringkasan Perubahan Generik |
| --- | --- | --- | --- | --- |
| Wave 1 | `5f3bedf` | `45896453037` | ✓ success | A1 (coalescing STAGE104 sadar-state, crossfade STAGE113 tetap), B1 (sticky natif + `pinType: transform`), B3 (`familiesMatch` kualifikasi generik), rekonsiliasi track nav S2 |
| Wave 2 | `31eebd0` | `45906827964` | ✓ success | A3 (`worker-canvas` fallback jujur untuk WebGL `OffscreenCanvas` Web Worker), A2 (paritas shot basis pump+freeze, tanpa duplikat stop-0), A4 (opacity lengan bersih otoritatif), persistensi `stabilitySeries` |
| Wave 3 | `017c96d` | `45948290684` | ✓ success | B2 (stop visual digabung menaik sejak awal + `plateauBoundaryIndexes`), B4 (pre-check viewport + kanvas tinggi terpotong presisi `shotCrop`/`crop` + sticky `scrollIntoView`), B5 (`phaseBreakdownMs`, anggaran per-target, deadline per-poll, `sampleMs`) |
| Wave 4 | `1ad7ceb` | `46139903899` | ✓ success | S5 deadline-starvation (`t0` setelah `prev` + ekstensi berbatas `2× deadlineMs` khusus `streak > 0 && streak < 3`, ambang `0,995` & `streak >= 3` utuh), proteksi `timeout: 45–60s` + `try/catch` di seluruh `page.screenshot()` probe (mengatasi `context.setDefaultTimeout(15000)`), clamp retry `rebound` + promosi shot dasar transparan ke frame stop tercat + propagasi `crop` ke `canvasFrames`, `hideConsentResidue` untuk dialog consent `<a>` eksplisit |
| Wave 5 | `8eac75b` | `46148966957` | ✓ success | Hook `beforeFreeze` di `captureSettledFrames` + pembersihan ulang `hideConsentResidue` sebelum `prune()` & sebelum `freezePage` untuk menangkap dialog consent yang baru disuntik/tampil terlambat pasca-load/preloader |

Ambang evaluasi beku (`MIN_LIFT 0,25`, `VACUOUS_BASELINE 0,985`, `stabilityThreshold 0,995`, `streak >= 3`, `spillMax 5%`, `frameByteGate 512 B`, toleransi layout `2 px`, toleransi pin `3 px`) **tidak diubah sama sekali** dan **tidak ada hardcode domain/selector**.

---

## 2. Hasil Akhir Target — RAW Baseline (`02225c2`) → Final (`8eac75b`)

### 2.1 Sondaven (`https://sondaven.com/en` — `runs/stage114/wave5/sondaven/`)
Verdict: **RAW `FAIL 22/8/1/0`** → **`FULL PASS 26/0/0/0`** (`0 fail, 0 unverified, 0 vacuous`, deterministik ×2, `TRACE-CONSISTENT PASS · REFERENCE-FAITHFUL ESTABLISHED`).

| Kontrak / Stop | RAW (`02225c2`) | Final Wave 5 (`8eac75b`) |
| --- | --- | --- |
| `reference: scroll driver` | PASS | **PASS** (`window`, wheel-verified, 836 ms) |
| `reference: frames settled` | UNVERIFIED (`0.25`) | **PASS 5/5** (`0.25`: `stable=true`, `waitedMs=18670`, `series=[1,1,1]`) |
| `pin: identity and measured height` | FAIL (drift 75,9 px) | **PASS** (drift 0 px, 25 kotak / 5 stop) |
| `layout` fails | 6 (`elem_34/46/49/51/52/591`) | **0** |
| `visual:0.00` | PASS `0,8662` (lift `0,5933`) | **PASS `0,9356`** (lift `0,8109`) |
| `visual:0.25` | PASS `0,9695` (lift `0,8627`) | **PASS `0,9798`** (lift `0,9070`) |
| `visual:0.50` | PASS `0,7901` (lift `0,2692`) | **PASS `0,9001`** (lift `0,6754`) |
| `visual:0.75` | FAIL `0,7142` (lift `−0,0078`) | **PASS `0,8073`** (lift `+0,3598`) |
| `visual:1.00` | PASS `0,9403` (lift `0,5558`) | **PASS `0,9912`** (lift `0,9530`) |
| Offline multi-viewport | PASS (`det=true`, media 59/59) | **PASS** (`ok=true, det=true`, media `67/67`, tablet/mobile spill `0,0%`) |
| Durasi probe | 3498 dtk | 4494 dtk (kini menangkap kanvas tinggi/sticky yang sebelumnya dilewati + telemetri penuh) |

### 2.2 Floema (`https://floema.com/en` — `runs/stage114/wave2/floema/`, spot-check di `runs/stage114/wave5/floema/`)
Verdict: **RAW `FAIL 62/2/1/1`** → **`INCOMPLETE 80/0/0/2`** (`0 fail, 0 unverified`, deterministik ×2, offline `ok=true det=true`, media `61/61`, spill `0,0%`).
- `visual:0.25` & `0.50`: FAIL (`0,7426 / −0,0325` dan `0,7077 / 0,1306`) → **PASS** (`lift 0,5815` dan `0,5695`).
- `visual:0.75` & `1.00`: **PASS** (`lift 0,7406` dan `0,5418`).
- `visual:0.00` & `reference: frames settled`: **VACUOUS jujur (`worker-canvas`)** — 3 module Web Worker Three.js (`OffscreenCanvas`, rAF 120/dtk) terbukti eksperimental tidak deterministik lintas-lengan (`pixDelta 2,2–8,4%`), sehingga tidak di-hack dengan `Worker.terminate()` sepihak maupun masker 84% viewport; skor `@0.00` sendiri naik `0,8469 (lift 0,0286)` → `0,8826 (lift 0,2731)`.

---

## 3. Verifikasi Suite, Fail-on-Baseline, & Zero-Regression Kohort

- **Unit & CLI**: `npx tsc --noEmit` (0 galat), `npm test` (**24/24 suite**), `cargo test --release` (**17/17**). Seluruh unit test baru (Wave 1 Test 62–66, Wave 2 Test 67 + 2g + 3g, Wave 3 Test 17–19 + 3p-b + B5, Wave 4 S5 + Test 20–22, Wave 5 `beforeFreeze` delayed-consent) terverifikasi gagal pada baseline sebelumnya di level asersi (`runs/stage114/logs/unit-on-baseline-*`).
- **Zero-regression ×2 (`runs/stage114/wave5/proof.json`)**:
  - `stage96` (4 situs): **4/4 full PASS**, `det=true` (`two26 30/0/0`, `linear 54/0/0`, `resend 32/0/0`, `14islands 26/0/0`).
  - `stage95` (7 situs): **6/7 full PASS**, `det=true` (`lume-land 42/2/0` identik baseline; `howvideo 26/0/0`, `locomotive 25/0/0`, `pudding-ew 69/0/0`, `brittanychiang 63/0/0`, `overreacted 36/0/0`, `cuberto 84/0/0`).
- **Kebersihan**: `runs/raw-*` beku tidak pernah disentuh; tidak ada proses Chromium/vite/stdir tersisa.
