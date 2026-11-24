# STAGE103 — Prefix/Suffix Child Text Ordering, Sticky Containing-Block Top Invariant, & Low-Z/Scroll-Locked Preloader Guard

**Status:** CLOSED
**Date:** 2026-11-24
**Baseline HEAD:** `589a184` (branch `master`)

---

## 1. Objective, Scope & Hard Constraints

### 1.1 Tiga bug umum (non-site-specific) dari uji `https://ottoobjects.com/` (`runs/apps/ottoobjects/`)

1. **Urutan teks induk vs anak terbalik bila anak adalah prefix dari teks induk**
   (`src/dsl/build-stdir.ts` L3109–3230, esp. `ownText` + `synthesizedSegments` L3187):
   `elem_12` (`<a>`, `text: "CHAIR U\n, COMING SOON"`) dengan anak `elem_13`
   (`<span>`, `text: "CHAIR U"`) → `ownText` menyimpan `content: ", COMING SOON"` tanpa
   `contentSegments` (karena `synthesizedSegments` hanya jalan bila ada emoji ikon-font).
   `react-generator.ts` merender `{node.content}` sebelum `{children}` → teks DOM menjadi
   `", COMING SOONCHAIR U"` (terbalik) → 8 cek `layout:elem_12/15/18/21/25/28/31/34` gagal
   `label/link=false` meski geometri `delta=[0,0,0,0]` (tercatat di `runs/apps/ottoobjects/REPORT.md`).
2. **Detektor Fase G `position: sticky` mempromosikan anak yang pada `s=0` berada di atas
   `top` induknya** (`src/dsl/build-stdir.ts` L1738–1790, `stickyInfo`): `<section id="elem_50">`
   dimulai di `rect[1] = 1089px`, tetapi anak-anaknya (`elem_76`, `elem_93..97`) pada `s=0`
   punya `rect[1] = 121..381px` (< 1089px) tetap dipromosikan menjadi sticky di dalam
   `elem_50`. Menurut spesifikasi CSS, kotak sticky di dalam containing block `elem_50`
   tidak bisa berada di atas tepi atas containing block-nya pada `s=0` → ke-6 elemen
   terdorong turun persis `+1088.5px`.
3. **`waitForSplashPreloader` melewatkan preloader ber-z-index rendah / yang mengunci
   `scrollHeight = 100vh`** (`src/probe/scroll-sampler.ts` L949–1009): `ottoobjects.com`
   memakai skala `z-index` kecil (`2..10`). Karena L~998 mensyaratkan `zi >= 50` dan L~963
   keluar cepat bila `scrollH <= vh * 1.2` (body masih terkunci 100vh), `step_0.25.png` &
   `step_0.75.png` membeku di preloader hitam `#1e1b1a` (`POLARITY_INVERTED`), sementara
   `step_0.00.png` & `step_0.50.png` masuk ke halaman terang `#f2f2f2`.

### 1.2 Batasan keras (wajib dipatuhi)

1. **DILARANG melonggarkan ambang beku:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`,
   `stabilityThreshold = 0.995`, toleransi layout/occlusion/media/offline utuh.
2. **DILARANG hardcoding per situs** (`ottoobjects`, dsb.) — semua aturan berbasis sinyal
   DOM/CSS/geometri umum.
3. **DILARANG memodifikasi** `runs/cohort75/*` atau proof stage sebelumnya
   (`runs/stage95-*` .. `runs/stage102-*`, `runs/apps/*` yang sudah ada kecuali untuk
   re-export/re-probe baru ke direktori baru bila diperlukan).
4. Setiap run wajib **mematikan `vite preview` server PID** (`artifact.json` `serverPid`)
   dan membersihkan direktori temporer.

---

## 2. Frozen Contract

### 2.1 Fix 1 — Sintesis `contentSegments` untuk urutan teks campuran induk + anak (`src/dsl/build-stdir.ts`, sekitar L3187–3245)

Ketika sebuah elemen memiliki `element.text` DAN `childElements` ber-teks, dengan
`!composedByChildren && contentSegments.length === 0`:

- Jika teks seluruh anak ber-teks muncul sebagai substring **berurutan, exact,
  non-overlapping, sesuai urutan anak** di dalam `element.text` (setelah normalisasi
  whitespace), DAN masih ada sisa teks milik host (prefix/infix/suffix, mis.
  `", COMING SOON"`), maka:
  - sintetiskan `contentSegments` berurutan: segmen `{ childId }` untuk tiap anak
    ber-teks (pada posisi kemunculannya) dan segmen `{ text }` untuk sisa teks host
    di antara/sekitar anak;
  - kosongkan `node.content` (jangan render teks host mentah sebelum children).
- Maka urutan teks DOM yang dirender (`"CHAIR U, COMING SOON"`) selalu identik dengan
  `element.text` — memperbaiki cek `label/link` tanpa mengubah geometri.
- **Guard tetap:** jangan jalankan bila `composedByChildren`, bila ada anak tanpa teks
  di antara anak ber-teks (ikon murni tetap absolut), pada teks terformat `pre`/`code`,
  atau bila urutan kemunculan anak tidak cocok dengan urutan geometri (`rect[0]`/`rect[1]`
  anak harus monoton non-menurun dalam urutan segmen — sama seperti aturan
  `synthesizedSegments` yang sudah ada).

### 2.2 Fix 2 — Invarian CSS Containing-Block Top pada detektor Fase G `stickyInfo` (`src/dsl/build-stdir.ts` L1755–1760)

Sebuah elemen kandidat `el` **tidak boleh** dideteksi sebagai CSS `position: sticky`
dalam `parentEl` jika pada `s = 0` posisi dokumen `el.rect[1] < parentEl.rect[1] - 4`.
Alasan: kotak CSS sticky tidak pernah bisa memiliki posisi flow awal di atas tepi atas
containing block-nya sendiri; mempromosikan anak seperti itu membuat browser
menekan elemen turun sebesar `parentEl.rect[1]` (kasus `elem_76/93..97`: `+1088.5px`).

### 2.3 Fix 3 — Perluasan aman `waitForSplashPreloader` (`src/probe/scroll-sampler.ts` L949–1009)

- Tambah parameter opsional `expectedScrollRange?: number`:
  `waitForSplashPreloader(page, maxWaitMs, expectedScrollRange)`.
- Jangan keluar lebih awal pada `scrollH <= vh * 1.2` apabila
  `(expectedScrollRange ?? 0) > vh * 0.2` — artinya halaman diketahui scrollable dari
  main sweep, namun saat ini masih dikunci `100vh` oleh preloader.
- Turunkan syarat `zi >= 50` menjadi `zi >= 5`, dengan pengecualian yang tetap:
  background layer `zi <= 1`, tag `HTML/BODY/VIDEO/CANVAS/MAIN/HEADER/NAV/FOOTER`, dan
  elemen dengan `>= 3` kontrol interaktif.
- Semua pemanggil existing (`waitForSplashPreloader(page, 6000)` / `(page, 4000)`) tetap
  berlaku tanpa argumen baru (backward-compatible); bila perlu, `captureSettledFrames`
  meneruskan `options.expect?.scrollRange` sebagai `expectedScrollRange`.

### 2.4 Kriteria lulus (Acceptance Criteria)

1. **Unit test baru di `src/dsl/build-stdir.test.ts` (Test 50):**
   - Prefix child `"CHAIR U"` + host suffix `", COMING SOON"` → node merender urutan
     `"CHAIR U, COMING SOON"` (contentSegments dengan childId di posisi benar, `content`
     host kosong/sisa yang benar).
   - Anak dengan `rect[1] = 267 < parent.rect[1] = 1089 - 4` → **tidak** dipromosikan
     menjadi `position: sticky` (dan sebaliknya: anak dengan `rect[1] >= parent.rect[1]`
     yang memenuhi syarat lain tetap boleh terdeteksi sticky — uji positif/negatif).
2. `npm run typecheck && npm test` → semua suite PASS (24/24+), plus
   `cargo test --manifest-path crates/stdir-cli/Cargo.toml` 16/16 PASS.
3. **Uji ulang `runs/apps/ottoobjects`:**
   - Pertama re-export dari trace yang ada (`stdir export --trace runs/apps/ottoobjects/.probe/trace.json ... --verify-visual`)
     untuk memverifikasi 8 fail `elem_12..34` dan 6 fail `+1088.5px` (`elem_76, 93..97`)
     langsung hilang (14 layout fail → 0).
   - Lalu full re-probe `stdir export --url https://ottoobjects.com/ --out <dir-baru> ... --verify-offline --verify-visual --portable`
     untuk memverifikasi `step_0.25.png` & `step_0.75.png` tidak lagi terjebak di preloader
     hitam; laporkan hasil akhir `REPORT.md` secara jujur apa adanya.
4. **Zero-regression Wave 1:** `STAGE96_REUSE_PROBE=1 node scripts/stage96-awwwards-heldout.mjs`
   (4/4 + export 4/4 + det ×2 tetap), danila perlu juga `stage95-cohort-fullpass.mjs`.
5. Proof di `runs/stage103-*/proof.json`; dokumen ditutup `Status: CLOSED`; commit file
   eksplisit (`git add <file eksplisit>`, JANGAN `git add -A`).

---

## 3. Rencana Eksekusi Fase 2 (hanya setelah kontrak disetujui)

1. Implementasi minimal pada `src/dsl/build-stdir.ts` (Fix 1 + Fix 2),
   `src/probe/scroll-sampler.ts` (Fix 3 + teruskan `expect.scrollRange` di
   `captureSettledFrames` bila aman), dan test `src/dsl/build-stdir.test.ts` (Test 50).
2. `npm run typecheck && npm test` + `cargo test --manifest-path crates/stdir-cli/Cargo.toml`.
3. Re-export dari trace ottoobjects → verifikasi 14 layout fail → 0; lalu full re-probe
   ottoobjects ke direktori baru → verifikasi preloader tidak lagi membekukan stop tengah.
4. Zero-regression Wave 1 (stage96 reuse ×2; stage95 bila relevan).
5. Tutup dokumen, simpan proof, commit eksplisit, pastikan tidak ada `vite preview` tersisa.

---

## 4. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-24)

Proof: `runs/stage103-text-order-sticky-preloader/proof.json`.

### 4.1 Tiga fix terbukti pada `runs/apps/ottoobjects`

| Metrik | Sebelum | Sesudah (re-export trace lama) | Sesudah (full re-probe live, dir baru) |
|---|---|---|---|
| pass/fail | 58/18 | **72/4** | **83/3** (vacuous 1) |
| `layout:elem_12..34` (teks terbalik) | 8 fail | **0** | 0 |
| `layout:elem_76,93..97` (sticky +1088.5px) | 6 fail | **0** | 0 |
| preloader hitam terjebak | step 0.25/0.75 = preloader `#1e1b1a` | (trace lama) | **step_0.25 mean RGB 239.5, step_0.75 251.3** — halaman terang, Fix 3 aktif |

### 4.2 Catatan implementasi (dari diagnosis nyata)

- **Fix 1** memakai pendekatan `contentAfterChildren` (bukan `contentSegments` untuk anak
  bersarang): anak `elem_13` (div absolute `top:-14px` berisi span `elem_14`) tetap
  menjadi child absolut — geometri `delta=[0,0,0,0]` 100% utuh; yang berubah hanya urutan
  render teks (`children` dulu, baru `content`) di `react-generator.ts`. Kondisi suffix
  memakai teks anak pertama (`carriedDomOrder` bisa berisi duplikat teks wrapper bersarang
  `elem_13`/`elem_14` = sama-sama `"CHAIR U"`, sehingga cek prefix dari kemunculan pertama,
  bukan konkatenasi penuh yang akan gagal pada duplikat).
- **Fix 2** guard `el.rect[1] < parentEl.rect[1] - 4` dipasang di KEDUA loop detektor
  sticky (detektor utama + pola nav-hide).
- **Fix 3** `zi >= 50 → 5`, early-exit `scrollH <= vh*1.2` dilewati bila
  `expectedScrollRange > vh*0.2` (diteruskan dari `captureSettledFrames` via
  `options.expect.scrollRange`), pengecualian tag diperluas dengan HEADER/NAV/FOOTER.

### 4.3 Test & zero-regression

- Test 50a/50b di `build-stdir.test.ts` lolos; `npm run typecheck && npm test` exit 0
  (semua suite); `cargo test --manifest-path crates/stdir-cli/Cargo.toml` **16/16**.
- Wave 1 (REUSE_PROBE=1, ×2 det): stage96 held-out **4/4 + export 4/4 + det**; stage95
  cohort **6/7, 0 vacuous, 7/7 det ×2** (lume-land = drift live yang sudah dibuktikan
  identik pada A/B kode lama).

### 4.4 Residual jujur ottoobjects (di luar 3 bug yang disasar)

Re-probe live masih fail 3: `occlusion:1.00`, `visual:0.25` (lift −3.2841),
`visual:0.75` (lift −3.1851), plus `visual:0.50` vacuous (referensi tidak stabil pada run
tersebut). Lift sangat negatif menandakan kandidat pada stop itu lebih mirip stop referensi
lain — dilaporkan apa adanya di `runs/apps/ottoobjects-stage103-live/REPORT.md`.
