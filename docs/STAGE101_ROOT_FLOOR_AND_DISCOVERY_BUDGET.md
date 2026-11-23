# STAGE101 — Fix Non-Body Root Height Hijack (`build-stdir.ts`) & Bounded Discovery Wall-Clock (`discovery.ts`)

**Status:** CLOSED
**Date:** 2026-11-23
**Baseline HEAD:** `bba9f7b` (post-STAGE100B)
**Implementasi:** Fix A di `src/dsl/build-stdir.ts` (lantai dokumen ke `rootNode.sizing`; anak root hanya diregangkan bila single document-root wrapper / `<body>`; chrome `aside/header/nav/footer` tidak pernah diregangkan) + Fix B di `src/probe/discovery.ts` (`maxDurationMs` default 90s di `prepareDiscovery` & `recordDiscovered`, `consecutiveClickFails >= 3` dan `consecutiveNavFails >= 4` early-exit; `reset()` tetap dijalankan saat break deadline di loop member). Test 49 + 3 guard discovery baru. Proof pasca-fix: `runs/stage101-root-and-discovery/proof.json` — **`runs/stage100b-blind-wave2/proof.json` tidak berubah** (verifikasi `git diff` kosong).

---

## 1. Konteks & Bukti Terukur dari Blind Wave 2 (STAGE100B, `runs/stage100b-blind-wave2/proof.json` — murni, tidak boleh diubah)

STAGE100B mengungkap **2 bug produksi fatal yang 100% umum** di luar `cohort75` dan Wave 1:

1. **Non-Body Root Height Hijack** — `src/dsl/build-stdir.ts` L3495–3504 (terungkap di `stripe.com`):
   - Di `stripe/trace.json`, `<body>` ter-prune sehingga anak langsung `rootNode` adalah beberapa sibling top-level (`elem_0 <aside>` `1440×36 bg:#0d1738`, `elem_5 <header>` `1440×76`, `<main>`, `<footer>`).
   - Loop L3496–3504 saat ini menerapkan `child.sizing.minHeight = neededDocH` (`15521px`) ke **setiap** anak non-fixed `rootNode` yang `wide >= 0.9×vw` atau punya `children.length > 0` — sehingga banner pengumuman `<aside>` setinggi `36px` **diregangkan menjadi `15521px`**, menutup halaman dengan tirai biru gelap `#0d1738` → memicu `occlusion:0.00/0.50` (elem_0 tampil sebagai `1440×15521` di kandidat) + `POLARITY_INVERTED` pada `visual:0.00/0.25/0.50`.
2. **Unbounded `--interaction-discover` wall-clock** — `src/probe/discovery.ts` (terungkap di `raycast.com`, `probe-error` karena timeout 600s / SIGTERM 143):
   - `prepareDiscovery` (L218–323; loop member L250–289 + `options.reset()` L290 yang me-reload penuh tiap cluster) tidak punya batas waktu total dan tidak punya early-exit per cluster saat klik gagal/ter-intercept (`click({ timeout: 5000 })` × banyak member; pada raycast tiap reload ~21 detik).
   - `recordDiscovered` (L367–561) hanya membatasi `maxProbes: 36` per cluster (dipanggil dari `extractor.ts` L2053) tanpa batas waktu total maupun *consecutive navfail early-exit* → pada kontrol mati, bisa membakar `36 × ~12s` per cluster sampai probe habis waktu sebelum fase screenshot.

## 2. Scope & Batasan Keras (TERKUNCI)

1. **Scope terkunci:** HANYA 2 bug di atas — `src/dsl/build-stdir.ts` + `src/probe/discovery.ts` + pass-through opsi di `src/probe/extractor.ts` (L1783–1790 & L2053) bila perlu + unit test (`src/dsl/build-stdir.test.ts`, `src/probe/discovery.test.ts`).
   - **JANGAN** ubah kebijakan `denseRaster` (`clerk`) atau virtual transform-scroll (`dixonbaxi`) — sengaja di luar scope STAGE101.
2. **DILARANG melonggarkan ambang beku:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, `stabilityThreshold = 0.995`, toleransi layout/occlusion/media/offline/export utuh.
3. **DILARANG hardcoding per situs** (tidak ada `if (url.includes('stripe'|'raycast'))`, selector/class khusus situs, dsb.).
4. **DILARANG memodifikasi** `runs/cohort75/*` maupun hasil blind asli `runs/stage100b-blind-wave2/proof.json`. Proof pasca-fix disimpan di **`runs/stage101-root-and-discovery/proof.json`** agar rekor blind STAGE100B tetap murni.
5. **Selalu matikan `vite preview` server PID** (`artifact.json` `serverPid`) di blok `finally` dan bersihkan direktori temporer.

## 3. Fix A — Document Height Floor Tanpa Root-Hijack (`src/dsl/build-stdir.ts` L3491–3505)

Aturan umum yang dikunci:

- Lantai tinggi dokumen (`neededDocH = trace.metadata.totalScrollHeight`) dipasang pada **`rootNode.sizing`** (`minHeight: ${Math.round(neededDocH)}px`, bila `neededDocH > 0`) — **BUKAN** dipaksakan ke semua sibling `<aside>`/`<header>`/`<nav>`/`<footer>`/`<section>` di `rootNode.children`.
- Perpanjangan `minHeight` ke sebuah `child` di `rootNode.children` HANYA boleh jika `child` benar-benar **single document-root wrapper**, yaitu:
  - `el?.tag === 'body'`, ATAU
  - `inFlowChildren.length === 1` dengan `el?.tag` bukan `aside`/`header`/`nav`/`footer` **dan** tinggi terukurnya sudah `>= Math.min(viewportHeight, neededDocH * 0.5)`.
- Sibling banner/chrome (`aside`, `header`, `nav`, `footer`, atau sibling dengan `h < neededDocH * 0.5` saat ada `>= 2` in-flow root children) **TIDAK BOLEH** diregangkan ke `neededDocH` — pertahankan `minHeight` terukur aslinya (mis. `36px` pada `<aside>`).
- Semua test lama (termasuk **Test 42** `neededDocH fixed/viewport guard` dan perilaku `rootNode.sizing` di `react-generator.ts`) harus tetap **100% kompatibel**.

## 4. Fix B — Bounded Wall-Clock & Consecutive-Fail Early-Exit pada Discovery (`src/probe/discovery.ts`)

### 4.1 `prepareDiscovery` (`DiscoveryOptions`/`PrepareOptions`, L19–27, L208–323)

- Tambah `maxDurationMs?: number` (default `90_000` ms = 90 detik). Cek di awal tiap cluster **dan** di dalam `for (const member of cluster.members)`: bila `Date.now() - startedAt >= maxDurationMs`, catat jujur di `skipped` (`"discovery phase time budget reached (...ms); remaining N cluster(s) skipped"`) dan `break` bersih — mengembalikan semua cluster valid yang sudah ditemukan.
- Tambah *consecutive click-failure early-exit* per cluster: bila `consecutiveClickFails >= 3` (timeout/intercept berturut-turut pada `click({timeout: 5000})`), catat di `skipped` (`"${cluster.label}: aborted after 3 consecutive click timeouts/intercepts"`) dan hentikan sisa member cluster tersebut; **reset counter saat 1 klik berhasil**.

### 4.2 `recordDiscovered` (`RecordDiscoveryOptions`, L361–365, L367–561)

- Tambah `maxDurationMs?: number` (default `90_000` ms). Cek deadline di awal tiap cluster dan di dalam `while (queue.length > 0 && probes < options.maxProbes)` (L478) — bila habis, catat jujur di `plan.skipped` dan hentikan bersih **tanpa membuang `recordings` yang sudah terekam**.
- Tambah *consecutive `navfail` early-exit* per cluster: bila `consecutiveNavFails >= 4` dalam satu cluster, hentikan loop `while` cluster tersebut (catat di `plan.skipped` bila `edges.length === 0`, L554–556) agar tidak membakar `36 × 12s` pada kontrol mati.

### 4.3 Nol regresi determinisme

Pada situs normal (`discovery.test.ts`, `cohort75`, Wave 1), discovery selesai jauh di bawah 90s dengan `0–1` navfail → hasil **identik 100%** (tidak ada perubahan output pada kasus di bawah budget).

### 4.4 Pass-through (bila perlu)

`src/probe/extractor.ts` L1783–1790 (`prepareDiscovery`) dan L2053 (`recordDiscovered`) boleh menambah opsi `maxDurationMs` default 90_000 agar bisa di-override via CLI bila diperlukan; default tetap 90s.

## 5. Kriteria Lulus (Acceptance Criteria)

1. **Unit test baru:**
   - `src/dsl/build-stdir.test.ts` — **Test 49**: trace tanpa `<body>` dengan `elem_0` = `<aside>` (`1440×36`, `bg: #0d1738`) + sibling `<main>` (`1440×1200`) pada `totalScrollHeight = 15000` → verifikasi `elem_0` mempertahankan tinggi `36px` (TIDAK diregangkan ke `15000px`), sementara `spec.root.sizing.minHeight` tetap `15000px`; plus kasus normal dengan `<body>` tunggal tetap bekerja seperti sebelumnya.
   - `src/probe/discovery.test.ts` — test batas `maxDurationMs` (budget kecil memotong bersih + mencatat di `skipped` tanpa crash) dan test `consecutiveClickFails >= 3` / `consecutiveNavFails >= 4` early-exit.
2. `npm run typecheck && npm test` → **semua suite PASS** (24/24+ hijau, nol regresi).
3. **Verifikasi langsung pada `stripe` & `raycast`** ke direktori baru `runs/stage101-root-and-discovery/` (agar `runs/stage100b-blind-wave2/proof.json` tetap murni):
   - `stripe`: re-eval kode baru `build-stdir` pada trace `stripe` (fresh probe bila perlu ke `runs/stage101-root-and-discovery/traces/stripe`) + cek apakah `occlusion:0.00/0.50` dan `POLARITY_INVERTED` pada `visual:0.00/0.25/0.50` hilang; inspeksi visual `scroll_0.00.png` vs `step_0.00.png`; catat semua metrik & residual jujur (termasuk apakah `layout:elem_2` atau canvas hero `elem_50` masih residual).
   - `raycast`: probe + Gate A ×2 + Gate B ×2 ke `runs/stage101-root-and-discovery/traces/raycast` dengan parameter identik STAGE100B (timeout 600s) → verifikasi probe **tidak lagi timeout 600s**, selesai bersih, dan laporkan verdict Gate A ×2 & Gate B ×2 apa adanya.
4. **Zero-regression penuh ×2:**
   - Wave 1 held-out: `STAGE96_REUSE_PROBE=1 node scripts/stage96-awwwards-heldout.mjs` — harus tetap `4/4` (catatan: `linear` punya 1 residual visual:0.75 yang sudah terekam; yang penting tidak ada regresi baru) + `4/4` export PASS + det ×2; `git checkout -- runs/stage96-awwwards-heldout/proof.json` bila hanya tersentuh timestamp.
   - `cohort75`: `STAGE95_REUSE_PROBE=1 node scripts/stage95-cohort-fullpass.mjs` — zero regression pada anchor + `howvideo` + `locomotive` + `pudding-ew`, `0` vacuous, `7/7` det ×2; `git checkout -- runs/stage95-fresh-cohort/proof.json` bila tersentuh.
5. Simpan proof di `runs/stage101-root-and-discovery/proof.json`, tutup dokumen ini (`Status: CLOSED`) dengan tabel before/after jujur, pastikan `runs/stage100b-blind-wave2/proof.json` tidak berubah (verifikasi via git), commit file eksplisit, dan push ke `origin/master`.

## 6. Fase 2 (HANYA SETELAH KONTRAK DISETUJUI)

1. Implementasi minimal hanya pada `src/dsl/build-stdir.ts`, `src/probe/discovery.ts` (+ `src/probe/extractor.ts` pass-through bila perlu), `src/dsl/build-stdir.test.ts`, `src/probe/discovery.test.ts`.
2. `npm run typecheck && npm test` (semua hijau).
3. Verifikasi `stripe` (eval + visual check) dan `raycast` (probe penuh + Gate A ×2 + Gate B ×2) ke `runs/stage101-root-and-discovery/`.
4. Zero-regression penuh ×2 (Wave 1 + `cohort75` reuse), kembalikan file proof stage lama bila tersentuh timestamp.
5. Tutup dokumen (`Status: CLOSED`), simpan `runs/stage101-root-and-discovery/proof.json`, pastikan tidak ada proses `vite preview` tersisa, commit file eksplisit, push ke `origin/master`.

---

## 7. HASIL EKSEKUSI (Status: CLOSED)

### 7.1 Unit test & suite

- **Test 49 baru** (`build-stdir.test.ts`): trace tanpa `<body>` (`elem_0 <aside>` 1440×36 + `elem_1 <main>` 1440×1200, `totalScrollHeight=15000`) → `elem_0.sizing.minHeight` tetap `'36px'`, `spec.root.sizing.minHeight === '15000px'`, `main` tidak diregangkan (`'1200px'`); kasus `<body>` tunggal tetap diregangkan ke `'15000px'`. **Test 42 lama tetap hijau tanpa diubah** (ekspektasi tidak disentuh).
- **3 guard baru** `discovery.test.ts`: `maxDurationMs: 1` memotong pass-1 & pass-2 bersih + tercatat di `skipped` tanpa crash; `consecutiveClickFails >= 3` abort (dengan overlay pemblokir, reset tetap jalan bersih); `consecutiveNavFails >= 4` abort di `recordDiscovered` dengan recordings lama tetap utuh.
- `npm run typecheck` bersih; `npm test` **semua 24 suite PASS** (termasuk e2e discovery lama: graf 3-state/6-edge & accordion 4-state/8-edge **identik** — nol regresi determinisme pada default options).

### 7.2 Before/after jujur pada situs pemicu (proof: `runs/stage101-root-and-discovery/proof.json`)

**`stripe`** (reuse trace blind STAGE100B, parameter identik; Gate A ×2 + Gate B ×2, det ×2):

| Metrik | STAGE100B (blind, pre-fix) | STAGE101 (post-fix) |
| --- | --- | --- |
| Gate A verdict | FAIL 36/6/0/0 | FAIL **39/3/0/0** |
| `occlusion:0.00 / 0.50` | **FAIL** (elem_0 aside 1440×15521 meng-oklusi) | **HILANG (PASS)** ✓ |
| `visual:0.25` | ✗ POLARITY_INVERTED | **✓ lift 0.592** |
| `visual:0.00` | ✗ POLARITY_INVERTED (luma 0.85→0.12) | ✗ lift 0.2045 (luma 0.85→0.78, **tanpa polarity inversion**) |
| `visual:0.50` | ✗ POLARITY_INVERTED | ✗ lift −0.7273 (residual) |
| `visual:0.75 / 1.00` | ✓0.6248 / ✓0.5582 | ✓0.7865 / ✓0.5582 (**0.75 naik**) |
| `layout:elem_2` | ✗ Δx=4.14, Δw=−10.92 | ✗ sama (residual pre-existing, di luar scope) |
| Gate B export ×2 | PASS | **PASS** (43/43 media, det) |
| Bukti visual | `runs/stage100b-blind-wave2/shots/stripe/scroll_0.00.png` = tirai `#0d1738` penuh | `runs/stage101-root-and-discovery/shots/stripe/scroll_0.00.png` ≈ referensi `step_0.0.png` (banner 36px, hero tampak) |

Residual stripe yang tersisa adalah kanal **canvas hero WebGL `elem_50` (hanya 2 frame @progress 0, di bawah ambang ≥3 replay)** — sengaja di luar scope STAGE101, menjadi input stage berikutnya.

**`raycast`** (fresh probe, parameter identik STAGE100B, timeout 600s; Gate A ×2 + Gate B ×2):

| Metrik | STAGE100B (blind, pre-fix) | STAGE101 (post-fix) |
| --- | --- | --- |
| Probe | **timeout 600s (SIGTERM 143)** saat `--interaction-discover` → `probe-error` | **selesai bersih 352.9s** ✓ (Fix B: bounded 90s per fase + early-exit) |
| Gate A ×2 | tidak terukur | FAIL 15/12/1/5, det ×2 — 12 `layout:*` (nav item Δx=721px), 5 `visual:*` vacuous (reference unstable: "scroll range differs 15141px vs probed 1204px") |
| Gate B ×2 | tidak terukur | **PASS** (det, media 1/1) |

Raycast kini **terukur** (bukan lagi probe-error); residual-nya (nav Δx=721 + scroll-range parity 15141 vs 1204) adalah bahan jujur untuk stage berikutnya, di luar scope STAGE101.

### 7.3 Zero-regression ×2 (reuse probe, proof lama dikembalikan via `git checkout`)

- **Wave 1** `STAGE96_REUSE_PROBE=1`: **`4/4` visual full strict PASS** (`two26` 30/0/0/0, `linear` **54/0/0/0** — sesuai koreksi: sejak STAGE97 linear PASS penuh, `resend` 32/0/0/0, `14islands` 26/0/0/0), **`4/4` export PASS**, det ×2 — **identik dengan HEAD**.
- **cohort75** `STAGE95_REUSE_PROBE=1`: `howvideo` 26/0, `locomotive` 25/0, `pudding-ew` 69/0, `brittanychiang` 63/0, `overreacted` 36/0, `cuberto` 84/0 — semua PASS, 0 vacuous, det ×2. `lume-land` FAIL 42/2/0/0 (visual:0.25/0.50) — **A/B test membuktikan ini pre-existing di HEAD `bba9f7b` tanpa perubahan STAGE101** (tanpa fix pun: FAIL 42/2 dengan lift identik 0.7201/0.2384/0.1193/0.8106/0.8778; dengan fix: sama persis; proof committed memang dihasilkan kode era-STAGE95). **Bukan regresi STAGE101.** Proof stage95/stage96 dikembalikan ke HEAD (`git checkout --`).

### 7.4 Kebersihan

- `runs/stage100b-blind-wave2/` **tidak berubah** (`git diff` kosong — rekor blind murni).
- Semua `serverPid` `vite preview` mati; tidak ada proses tersisa; direktori temporer dibersihkan runner.
- Tidak ada hardcoding per situs; ambang beku (`MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`, `stabilityThreshold=0.995`, toleransi layout/occlusion/media/offline/export) **utuh**.
