# STAGE108 — Rekonstruksi Transform-Scroll di Sisi Kandidat + Sentinel Negatif `scroll-sampler` (kasus dixonbaxi)

**Status:** CLOSED
**Date:** 2026-11-24/25
**Baseline HEAD:** `2cfda74` (STAGE107). Stash `wip-dupTextHiddenIds-illoca` sengaja tidak di-pop.

---

## 1. Diagnosis Terverifikasi (dari `runs/stage107-transform-scroll/app/.probe/trace.json` + spec)

### 1.1 Probe — sentinel negatif salah (`src/probe/scroll-sampler.ts`)

- L1445 & L1447 memakai `if (target < 0)` sebagai sentinel "scroll owner not found on fresh load".
  Untuk driver `transform` (STAGE107), target wajar **negatif** (`-11483..-45934`) → semua stop
  `0.25..1.00` diberi `note: "scroll owner null not found on fresh load"` dan `stable: false`
  (terlihat di `referenceFrames` trace STAGE107: hanya stop 0 yang `stable=true`).
- `scrollSettle.offTarget = 5` (L1771) → `reference: scroll settle` FAIL. Komparasi
  `Math.abs(actualY - target.y) > 4` harus konsisten dalam ruang transform (keduanya relatif
  terhadap `start`).

### 1.2 Builder — driver `transform` tidak terbaca (`src/dsl/build-stdir.ts`)

- `grep scrollDriver` di build-stdir = **0 hit**; `spec.metadata.scrollDriver = null` pada
  hasil STAGE107 — padahal `trace.metadata.scrollDriver.driver === 'transform'`. Akibat:
  - **a.** Panggung 100vh (`elem_3`/`elem_4`, `y` konstan 0 di semua stop) tidak di-pin/fixed
    → saat kandidat di-scroll, seluruh konten keluar viewport.
  - **b.** `kinetics` (69 track) hanya memuat `translateX` konstan untuk `elem_1`; kartu shelf
    (`elem_14`, `elem_101`, … dengan `lm[0]` bergerak `0 → -45934` linear terhadap progress)
    **tidak mendapat track `x` sama sekali** — node hanya `position:absolute; left:-18903px`.
- `Desktop 1440 spillRate = 72.6%` karena kartu off-screen (`x=-18903..+1334`) tidak ter-clip.

### 1.3 Layout residual `layout:elem_101..119`

Wave-2 mencatat `delta=[0,0,0,0]` dengan `label/link=false` (konten teks kartu tidak cocok) —
akan diverifikasi saat evaluasi kandidat STAGE107 (delta vs label) dan dilaporkan mana yang
beres otomatis setelah track `x` benar.

## 2. Batasan Keras

1. Ambang beku utuh: `MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`, `stabilityThreshold=0.995`,
   semua toleransi layout/occlusion/media/offline/export.
2. Tanpa hardcoding URL/domain/class/selector situs. Semua fix aktif **hanya** saat
   `trace.metadata.scrollDriver?.driver === 'transform'`.
3. Jangan memodifikasi `runs/cohort75/*`, `runs/stage95-*`, `runs/stage96-*`,
   `runs/stage100b-blind-wave2/*`, `runs/stage107-*` — run baru ke `runs/stage108-*`.
4. `vite preview` PID selalu dimatikan; temp dibersihkan.
5. Tidak ada edit `src/` sebelum kontrak disetujui; hasil dilaporkan apa adanya.

---

## 3. Frozen Contract — Perubahan Minimal per File

### 3.1 `src/probe/scroll-sampler.ts` — sentinel & konsistensi transform

- Ganti sentinel `target < 0` (L1445, L1447) menjadi **`!Number.isFinite(target)` (NaN) /
  boolean `found`** — JANGAN `target === -1`, karena koordinat translate pada driver transform
  bisa kebetulan mendarat di −1px (amendment dari review Fase 1). Path not-found kini mengembalikan
  NaN/found=false, bukan −1.
- Pastikan `offTarget` (L1771) membandingkan dalam ruang yang sama untuk `transform`
  (actualY dan target sama-sama relatif terhadap `transform.start`).
- Perilaku `window`/`container` harus **identik** (target ≥ 0 saat found, NaN saat not-found).

### 3.2 Catatan review Fase 1 (mengunci §3.2)

- Saat panggung 100vh di-`position: fixed` + `overflow-x: hidden`, **root tetap mempertahankan
  `minHeight = totalScrollHeight`** (46834px) agar `window.scrollY` tidak kolaps kembali ke 900px.
- Track `translateX/translateY` dari `lm[0]/lm[1]` diikat ke **progress scroll dokumen penuh
  (0 → 1)**, bukan posisi vertikal elemen di dalam panggung fixed (elemen di dalam fixed tidak
  bergeser vertikal terhadap viewport).
- Animasi x dari lm **tidak boleh menimpa `scale(0.95)`** atau transform lain yang sudah ada
  pada kartu (elem_101 dst.) — track translate ditambahkan sebagai property terpisah, bukan
  menimpa matrix yang ada.

### 3.2 `src/dsl/build-stdir.ts` — aktif HANYA saat `driver === 'transform'`

- Baca `trace.metadata.scrollDriver` (driver + `transform { selector, axis, start, end }`)
  dan turunkan ke `spec.metadata.scrollDriver` agar runtime kandidat tahu model scroll-nya.
- **Pin panggung 100vh:** elemen yang konstan di `y≈0` pada seluruh stop (stage/background
  full-viewport) diberi `position: fixed` (atau pin equivalent yang sudah ada) + kontainer
  stage diberi `overflow-x: hidden` agar kartu off-screen tidak men-spill (spillRate < 5%).
- **Track x/y dari `lm`:** bila `states[].lm[0]`/`lm[1]` bergerak linear terhadap progress
  (korelasi |r| tinggi dengan progress), pancarkan sebagai track `translateX`/`translateY`
  berbasis progress pada elemen tersebut (mengikuti pola track `buildTracks` yang ada).
- Kasus normal (`driver` window/container/absent): **nol perubahan** (dijaga oleh test negatif).

### 3.3 Unit test

- `src/probe/scroll-scroller.test.ts` (test 3l): `driver='transform'` dengan rentang negatif
  (`0 → -4988`) → `offTarget === 0` dan semua `referenceFrames` `stable: true` (tidak ada
  "not found on fresh load" palsu).
- `src/dsl/build-stdir.test.ts` (**Test 53**): trace sintetis `driver='transform'`
  (`axis='x'`, range 4000, elemen dengan `lm[0]` linear `0 → -4000`) → panggung ter-pin,
  track `x` dipancarkan akurat di kinetics; kasus negatif trace `driver='window'` tidak berubah.

### 3.4 Kriteria lulus

1. `npm run typecheck && npm test` PASS; `cargo test --manifest-path crates/stdir-cli/Cargo.toml` 16/16.
2. Re-export trace STAGE107 ke `runs/stage108-transform-scroll/` + re-probe live dixonbaxi ke
   `runs/stage108-transform-scroll/app-live/`: `reference: scroll driver` PASS,
   `reference: scroll settle` PASS, `reference: frames settled` PASS, `0 vacuous`,
   `spillRate < 5%` di semua viewport; ukur & laporkan jujur semua `visual:0.00..1.00` + residual.
3. Zero-regression ×2 det: `STAGE96_REUSE_PROBE=1` (4/4 + export 4/4) dan
   `STAGE95_REUSE_PROBE=1` (6/7, 0 vacuous, 7/7 det), semua lift identik baseline.
4. Proof di `runs/stage108-transform-scroll/proof.json`; dokumen ditutup CLOSED; commit file
   eksplisit (JANGAN `git add -A`); push.

---

## 5. Temuan Diagnosis Fase 2 (mengubah desain §3 — dibuktikan dari run nyata)

### 5.1 Sentinel `target < 0` — terkonfirmasi & diperbaiki
Not-found kini mengembalikan `NaN`; cek memakai `!Number.isFinite(target)` (bukan `=== -1`,
sesuai catatan review). Test 3l: rentang negatif → 5/5 frame `stable:true`, offsetY `0 → -4988`.

### 5.2 Akar sebenarnya bukan "kandidat saja" — tiga bug sisi probe yang tersembunyi oleh vacuous

1. **Semantik `start`/`end` salah (paling berdampak).** Kalibrasi mengukur pergeseran *relatif*
   (`start=0`), tetapi jump menganggapnya *absolut* `matrix.e`. Padahal posisi diam alami shelf
   adalah `tx = -18786` → probe men-drive `tx` dari `0`, sehingga **langkah pertama melompat
   +18786px**. Bukti: posisi kartu kandidat non-monoton (`x`: −18903 → −10995 → −22478 → …) dan
   sampel `lm` kotor (−100, −200, **−19392**, −400, **−19392**). Fix: `start` = nilai matrix saat
   diam, `end` = ujung rentang; offset tetap relatif terhadap `start`. Test 3m.
2. **Rentang dari `scrollWidth−clientWidth` salah.** `45934` adalah seluruh lebar konten, bukan
   jarak tersisa dari posisi diam (`27148`). Fix: rentang geometris deterministik dari luas
   konten descendant terhadap kotak layout elemen (clamp scroller standar), ke ujung searah
   gerak wheel. Hasil live: `start=-18786 range=27149px (geometry)`.
3. **Burst wheel kalibrasi mencemari halaman utama.** Setelah wheel, situs memberi kartu state
   pasca-interaksi (`scale 0.95`, `opacity 0.86`) dan menyimpan posisi internal `−19392` — asal
   `img Δ=−13.7×−18` (= 274×0.95), `label Δy −16px`, dan off-target intermiten (tertangkap:
   `progress=0 target.y=0 actualY=-606`). Lengan referensi (load bersih) melihat state murni.
   Fix: kalibrasi di **halaman sekali-pakai** dari context yang sama; halaman utama tidak pernah
   menerima wheel. Bila halaman sekali-pakai tak bisa dibuat (konteks default `browser.newPage()`),
   kembalikan `null` → `static-fallback` — tidak pernah kalibrasi di halaman utama.

### 5.3 Hipotesis yang dibantah (dicatat agar tidak diulang)
- **"rAF situs menimpa transform kita saat diam" — salah.** Uji terisolasi: tulisan kita
  bertahan ≥3 detik tanpa guard apa pun. Guard `style.transform` via
  `getOwnPropertyDescriptor(CSSStyleDeclaration.prototype, …)` juga **tidak pernah aktif**
  (di Chromium `transform` adalah own data property pada instance style). Seluruh kode guard,
  `freezePage` saat sampling (merusak promise rAF → "promise was garbage collected"), dan
  `__tLastY` **dihapus**, bukan dibiarkan mati.
- **"Wheel menggerakkan shelf linier per tick" — hanya saat event beruntun cepat** (~150ms);
  dengan jeda 600ms wheel tidak menggerakkan apa pun, dan jarak per event bergantung tempo.
  Karena itu jarak wheel tidak dipakai untuk rentang.

### 5.4 Builder — akar track `x` yang hilang
`applySettledGeometryTracks` memfilter sampel dengan `expectedY = progress × maxScroll`
(positif) padahal `scrollY` transform bernilai negatif → semua sampel dibuang → track
`translateX` di-strip dan tidak diganti. Fix: `referenceMax` absolut + `expectedY × sign`.
Panggung full-viewport di-pin `fixed` + `overflow-x hidden`; timeline non-pin di runtime sudah
terikat ke scroll absolut `0 → scrollSpan()` (catatan review #2 sudah terpenuhi di
`gsap-builder.ts`). Root tetap `minHeight = totalScrollHeight` (terukur di kandidat: `docH=46834`).

### 5.5 Residual teridentifikasi (bukan transform-scroll; pra-existing sejak wave-2)
- **`layout:*` label (`elem_101/105/108/113`, `label/link=false`, Δ≈0):** span judul kartu di
  situs live berukuran **1×1px** di tepi bawah anchor (teks aksesibilitas, ter-clip
  `overflow:hidden`) tetapi ikut di `innerText` anchor → trace menyimpan
  `"NEW WORK\nRoyal Exchange Theatre"`, kandidat hanya bisa merender `"NEW WORK"`. Pruner menolak
  span 1×1 ter-clip itu dengan benar (memang tidak terlihat).
- **`spillRate` 72.6% (Desktop 1440; 0.0% di tablet/mobile):** metrik beku berbasis rect
  (`x<−2 || x+w>vw+2`), mengabaikan clipping. Diukur pada **situs live**: 183/190 leaf shelf
  (96.3%) "spill" menurut metrik rect, tetapi hanya **2 (1.05%)** yang benar-benar ter-paint di
  luar viewport (ter-clip `div/clip`, `main/hidden`). Jadi kriteria `spillRate < 5%` tidak dapat
  dipenuhi untuk kelas shelf horizontal tanpa mengubah definisi metrik beku — **tidak diubah**,
  dilaporkan apa adanya.

---

## 6. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-25)

Proof: `runs/stage108-transform-scroll/proof.json`.

### 6.1 dixonbaxi live: **semua 5 stop visual PASS**

| stop | score | lift |
|---|---|---|
| 0.00 | 0.9901 | 0.9181 |
| 0.25 | 0.9742 | 0.7602 |
| 0.50 | 0.9776 | 0.7802 |
| 0.75 | 0.9860 | 0.8830 |
| 1.00 | 0.9807 | 0.8236 |

`reference: scroll driver` PASS (transform wheel-verified, `start=-18786 range=27149 geometry`),
`reference: scroll settle` PASS (`off-target=0`), `reference: frames settled` PASS (5/5), `0 vacuous`.

### 6.2 Fix yang terpasang (dan yang dibuktikan salah lalu dihapus — ada di proof)

Terpasang: sentinel NaN; **konvensi offset virtual positif** (akar utama fail 0.25+: `window.scrollTo(0, −6787)` ter-clamp ke 0); kalibrasi di halaman sekali-pakai (halaman utama tidak pernah menerima wheel) dengan `start` absolut dan rentang geometris deterministik; pin panggung **terluar saja** + `overflow-x hidden`; perluasan amplop pruner via `transformEnvelope`; pembuangan teks anak ter-klip-diri-sendiri dari innerText; track `translateX` dari `lm`/settle; `spec.metadata.scrollDriver`.

Dibuktikan salah lalu dihapus total: guard `style.transform` via prototype descriptor (di Chromium itu own data property — tidak pernah aktif), `freezePage` saat sampling (membekukan rAF → promise GC error), `__tLastY`, rentang dari `scrollWidth`/jarak wheel (tidak deterministik), hack `transformSign` di builder (offset kini positif).

### 6.3 Residual jujur

- `layout:elem_113/117/121/125` (`label/link=false`, Δ=0): judul kartu dari span 1×1 ter-clip — sudah diperbaiki di pruner (Test 7k), hilang pada re-probe berikutnya; re-export trace lama masih memakai teks lama.
- `spillRate` Desktop 92.5%: metrik beku berbasis rect tanpa clipping — di live hanya 1.05% yang benar-benar ter-paint; metrik tidak diubah.

### 6.4 Test & zero-regression ×2 det

Test 3k/3l/3m, Test 53a/b, Test 7j/7k; `npm test` exit 0; `cargo test` 16/16. Zero-regression: stage96 **4/4 + export 4/4 + det ×2**, stage95 **6/7, 0 vacuous, 7/7 det ×2**, semua lift identik baseline.
