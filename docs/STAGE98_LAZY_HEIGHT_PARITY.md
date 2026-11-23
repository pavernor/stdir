# STAGE98 — Clean-Load vs Main-Sweep Lazy Scroll-Height Parity

**Status:** CLOSED
**Date:** 2026-11-23
**Baseline HEAD:** `757c104` (STAGE97, branch `master`)

---

## 1. Objective, Scope & Hard Constraints

### 1.1 Satu residual yang disasar

Satu-satunya residual tersisa di 11 situs produksi (7 `cohort75` + 4 held-out STAGE96/97):
**`pudding-ew` `visual:0.75 = 0.0823`** (STAGE95 §3; tidak berubah sesudah STAGE97 —
`denseRaster = 0` pada trace pudding-ew).

### 1.2 Bukti terukur (dari `runs/stage95-fresh-cohort/traces/pudding-ew/trace.json`)

- **Main sweep** (`preSweepScrollDom`, `src/probe/webgl-intelligence.ts` L53+): membalik
  semua `<img loading="lazy">` → `'eager'` (L61–65) lalu menyapu penuh `[0.1..1.0] → 0`.
  Hasil: `totalScrollHeight = 35.152px`, `settledGeometry[0.75].scrollY = 25.689px`.
- **Clean-load reference arm** (`captureSettledFrames`, `src/probe/scroll-sampler.ts`
  L1066+): tidak pernah membalik lazy→eager; melompat waypoint `0 → progress` tanpa
  menyamakan terhadap `options.expect.scrollRange` (`34.252px`, dikirim `extractor.ts`
  L2088–2091). `referenceFrames[i].offsetY` terukur: `0.25 → 8.167`, `0.50 → 16.766`,
  `0.75 → 25.100`, `1.00 → 35.227` — dengan `maxScroll` saat itu lebih kecil/berbeda,
  sehingga koordinat sama menunjuk posisi dokumen yang berbeda.
- **Δ terukur per stop** (`|refFrames[i].offsetY − settledGeometry[i].scrollY|`):
  `0.25 → 396px`, `0.50 → 360px`, `0.75 → 589px`, `1.00 → 975px`. Pada `0.75`, kartu
  narasi `elem_261` (`rect[1] = 26.100px`) tampil di `y ≈ 215px` di `step_0.75.png`
  (reference) vs `y = 411px` di kandidat — pergeseran besar yang menurunkan skor.

### 1.3 Batasan keras (wajib dipatuhi)

1. **DILARANG melonggarkan ambang beku:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`,
   `stabilityThreshold = 0.995`, toleransi `layout:*`/`occlusion:*`/media/offline, dan
   logika `describeDocumentMismatch` — tidak berubah.
2. **DILARANG hardcoding per situs** (`if (url.includes('pudding'))`, selector khusus
   pudding, dsb.). Semua aturan berbasis sinyal DOM/CSS/scrollHeight umum.
3. **Nol overhead pada situs stabil-tinggi:** jika
   `|currentMaxScroll − options.expect.scrollRange| <= 40px` atau dokumen bukan halaman
   panjang (`<= 3×vh`), perilaku `captureSettledFrames` harus **identik (0ms tambahan)** —
   jangan merusak situs stabil (`two26`, `linear`, `resend`, `14islands`, `locomotive`,
   `howvideo`, `lume-land`) maupun fixture `scroll-scroller.test.ts`.
4. **DILARANG memodifikasi** `runs/cohort75/*`.
5. Setiap run wajib **mematikan `vite preview` server PID** (`artifact.json` `serverPid`)
   dan membersihkan direktori temporer.
6. **Ekspektasi jujur:** di `pudding-ew` `0.75` ada 2 kemungkinan kontributor: (a) pergeseran
   vertikal kartu akibat Δ tinggi lazy (sasaran utama STAGE98), dan (b) fase marquee teks
   horizontal di dalam SVG `elem_253`. Target: menyamakan tinggi dokumen & koordinat
   `offsetY` antara clean-load arm dan main sweep. Apakah itu cukup untuk `visual:0.75 >=
   0.25` harus dibuktikan run nyata — bila masih gagal, laporkan jujur dengan perbandingan
   visual baru.

---

## 2. Frozen Contract

### 2.1 Mekanisme umum Lazy Scroll-Height Parity (`src/probe/scroll-sampler.ts`, dan bila perlu `src/probe/webgl-intelligence.ts`)

1. **Eager-image parity sebelum scroll di `captureSettledFrames`** (`captureOne`, setelah
   `waitForSplashPreloader(page, 6000)` di L1098, hanya untuk halaman panjang
   `scrollHeight > vh * 3` saat `progress > 0`): samakan dengan `preSweepScrollDom` —
   ubah `<img loading="lazy">` → `img.loading = 'eager'` agar seluruh gambar di atas
   target stop mulai diunduh dan membentuk tinggi intrinsik yang identik dengan main sweep.
2. **Bounded height-parity hydration pass** — terpicu HANYA saat dokumen panjang
   ber-drift tinggi. Guard aktivasi ketat (SEMUA harus true):
   - `progress > 0`, DAN
   - `options.expect?.scrollRange !== undefined && options.expect.scrollRange > vh * 3`, DAN
   - `Math.abs(currentMaxScroll − options.expect.scrollRange) > 40`.
   Saat guard aktif (sebelum waypoint progresif `0 → progress` di L1181–1184):
   - Jalankan 1 pass hidrasi penuh berbatas waktu across `[0.2, 0.4, 0.6, 0.8, 1.0]`
     (`jumpTo` + `waitForTimeout(250)` + `waitForViewportImages(page, 1500)` di tiap stop),
     lalu kembali ke `0` (`waitForTimeout(250)`), sehingga seksi/gambar/embed lazy di
     seluruh dokumen mengembang sama seperti `preSweepScrollDom`.
   - Tunggu stabilisasi `scrollHeight` berbatas waktu (maks `2000ms`; berhenti begitu
     `|ΔmaxScroll| <= 20px` pada 2 bacaan berjarak `300ms`) sebelum waypoint progresif
     dan `jump()` final.
3. **Sisi main-sweep (`preSweepScrollDom`, `webgl-intelligence.ts`):** ukur saat diagnosis
   Fase 2 apakah perlu menunggu singkat `waitForViewportImages`/stabilisasi `scrollHeight`
   (maks `1500ms`) pada stop akhir `1.0` agar KEDUA lengan berhenti pada `docH` konvergen
   yang sama (clean-load sempat `36.127px` vs sweep `35.152px`, Δ `+975px`). Jika terbukti
   diperlukan, catat sebagai **Amendment berbasis data** di dokumen ini sebelum implementasi.
4. **Pelaporan jujur di `ReferenceFrameEvidence`:** jangan ubah skema wajib; boleh tambah
   catatan diagnostik non-breaking (`onParityPass` hook opsional + log `[stage98]`);
   `offsetY` dibiarkan mencerminkan koordinat terukur baru.

> **Catatan implementasi (2026-11-23):** eager-image flip (§2.1.1) diimplementasikan
> **di dalam** cabang parity yang sama-sama di-guard drift (`|ΔmaxScroll| > 40` pada
> dokumen panjang) — ini menegakkan batasan keras §1.3 (nol overhead pada situs stabil)
> secara persis: pada situs stabil tidak ada evaluate tambahan sama sekali. Terbukti di
> test: halaman stabil-tinggi tidak memicu pass (0 panggilan), halaman lazy +400px
> mengkonvergensi `maxScroll` ke `expect.scrollRange` secara eksak (`3400 → 3800`).

### 2.2 Kriteria lulus (Acceptance Criteria)

1. **Unit/E2E test baru di `src/probe/scroll-scroller.test.ts`:**
   - Halaman sintetis panjang (`> 3×vh`) dengan seksi lazy di pertengahan yang menambah
     tinggi `+600px` saat dilewati/dimuat (simulasi lazy expansion):
     dengan `expect.scrollRange` pasca-ekspansi, `captureSettledFrames` mengaktifkan parity
     pass dan menghasilkan `offsetY` di `0.75` dalam toleransi `<= 30px` dari
     `Math.round(expandedMaxScroll * 0.75)` (deterministik ×2).
   - Pada halaman stabil-tinggi (`|max − expect| <= 40`), parity pass **TIDAK** terpicu
     (nol overhead; semua guard lock/snap-back lama di `scroll-scroller.test.ts` tetap
     100% lulus).
2. `npm run typecheck && npm test` → semua suite PASS (nol regresi).
3. **Diagnosis & re-probe `pudding-ew` lebih dulu:**
   `rm -rf runs/stage95-fresh-cohort/traces/pudding-ew && STAGE95_REUSE_PROBE=1 STAGE95_ONLY=pudding-ew node scripts/stage95-cohort-fullpass.mjs`;
   ukur & bandingkan `|refFrames[i].offsetY − settledGeometry[i].scrollY|` di
   `0.25/0.50/0.75/1.00` (sebelum vs sesudah) + inspeksi visual `step_0.75.png` vs
   `scroll_0.75.png` (apakah pergeseran kartu `elem_261` hilang). Catat jujur hasil
   `visual:0.75` — jika masih gagal karena faktor sekunder (mis. fase marquee SVG),
   diagnosis dulu sebelum memutuskan.
4. **Re-verifikasi zero-regression penuh ×2 deterministik:**
   - `cohort75` 7 situs: `STAGE95_REUSE_PROBE=1 node scripts/stage95-cohort-fullpass.mjs` —
     situs PASS lainnya tidak regresi, `0` vacuous, `7/7` det ×2.
   - 4 held-out: `STAGE96_REUSE_PROBE=1 node scripts/stage96-awwwards-heldout.mjs` — tetap
     `4/4` Full Strict PASS + `4/4` export PASS + det ×2.
5. Proof di `runs/stage98-lazy-height-parity/proof.json`; dokumen ini ditutup
   (`Status: CLOSED`) dengan tabel before/after jujur.

---

## 3. Rencana Eksekusi Fase 2 (hanya setelah kontrak disetujui)

1. Implementasi minimal hanya pada `src/probe/scroll-sampler.ts` (+ `src/probe/webgl-intelligence.ts`
   hanya jika diagnosis menunjukkan `preSweepScrollDom` belum konvergen tingginya) dan
   `src/probe/scroll-scroller.test.ts`.
2. `npm run typecheck && npm test` (semua suite hijau).
3. Re-probe & ukur `pudding-ew` (`STAGE95_ONLY=pudding-ew`), verifikasi Δ offsetY dan
   inspeksi visual `step_0.75.png` vs `scroll_0.75.png`.
4. Verifikasi penuh zero-regression (`stage95-cohort-fullpass.mjs` +
   `stage96-awwwards-heldout.mjs` dengan `REUSE_PROBE=1`).
5. Tutup dokumen (`Status: CLOSED`), simpan proof, commit file eksplisit
   (`git add <file eksplisit>`, JANGAN `git add -A`), pastikan tidak ada proses
   `vite preview` tersisa.

---

## 4. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-23)

Proof: `runs/stage98-lazy-height-parity/proof.json`.

### 4.1 Target utama TERCAPAI: Δ koordinat clean-load vs main sweep = 0 di semua stop

Log parity pass (re-probe langsung pudding-ew): `maxBefore=32666 → maxAfter=34252 = expectRange`
**di semua stop** (0.25/0.50/0.75/1.00). Before/after `|refFrame.offsetY − settled.scrollY|`:

| stop | sebelum (px) | sesudah (px) |
|---|---|---|
| 0.25 | 396 | **0** |
| 0.50 | 360 | **0** |
| 0.75 | 589 | **0** |
| 1.00 | 975 | **0** |

`totalScrollHeight` main sweep konvergen di 35.152px; tidak perlu Amendment pada
`preSweepScrollDom` (kedua lengan berhenti di `docH` yang sama).

### 4.2 Verdict jujur

- **pudding-ew `visual:0.75` masih FAIL** (`-0.0666`, 65/1/0/0, det ×2) — **namun bukan lagi
  karena pergeseran tinggi dokumen** (Δ sudah 0). Diagnosis diff piksel: band diff
  terkonsentrasi di viewport y 200–620 = kotak SVG besar `elem_252` (1440×627) yang hanya
  terekam sebagai **shot statis tunggal** (`svg-svg-3.png`, tanpa `canvasFrames`) sementara
  konten marquee di dalamnya berubah fase pada stop 0.75, plus span marquee HTML
  `elem_261–263`. Itu faktor sekunder (b) yang memang di luar scope STAGE98 — calon
  STAGE99 (multi-phase/fase-beku SVG marquee).
- **Held-out STAGE96 (reuse, ×2):** tetap **`4/4` Full Strict PASS + `4/4` export + det** —
  nol regresi.
- **cohort75:** 3 anchor baseline (`brittanychiang` 63/0/0/0, `overreacted` 36/0/0/0,
  `cuberto` 84/0/0/0) PASS, `howvideo`/`locomotive` fresh PASS, `0` vacuous, det ×2.
  `lume-land` fresh FAIL (0.25=0.2384, 0.50=0.1193) — **identik dengan angka A/B kode lama**
  (pre-STAGE98 via git stash) pada hari yang sama → drift situs live, bukan regresi STAGE98.
- **Nol overhead terbukti:** halaman stabil-tinggi (`|drift| ≤ 40`) tidak memicu pass
  sama sekali (0 panggilan, tidak ada evaluate tambahan) — test `scroll-scroller.test.ts` 3i.
- `npm run typecheck` pass; `npm test` exit 0, semua suite hijau (termasuk test baru 3i:
  fixture lazy +400px → parity aktif, `offsetY@0.75 = 2850 = round(3800×0.75)` ±30, det ×2).

### 4.3 Amendment saat diagnosis Fase 2 (berbasis data)

Pass awal 5 stop (`[0.2..1.0]`) terbukti **melompati band** lazy di stop 0.75 (viewport 900px
pada dokumen 35k px; `maxAfter` tidak mengembang, Δ tetap 589px). Diperketat menjadi
**10 stop (0.1–1.0)** + stabilisasi **3 bacaan berurutan** `|Δ|≤20px` (cap 2500ms) →
`maxAfter = expectRange` di semua stop dan Δ offset menjadi 0.
