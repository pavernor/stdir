# STAGE112A — Perbaikan Umum Layout, Teks `<style>`, & Media

**Status:** CLOSED (2026-11-25) — dieksekusi dan diverifikasi pada tree final; hasil dilaporkan apa adanya
**Date:** 2026-11-25
**Baseline HEAD:** `78923a6` (master, STAGE111; CI hijau `45584340738`)
**Result HEAD:** `33ff7d6` (kode STAGE112A; CI hijau `45638317646`) — dokumen ditutup pada commit dokumentasi lanjutan

---

## 1. Bukti & Diagnosis (bukan tebakan — semuanya diukur ulang)

Seluruh angka "before" berasal dari uji RAW zero-touch yang sudah ada di disk
(`runs/raw-polpharmabiologics/verify2.log`, `runs/raw-garonzi1925/verify2.log`).
Direktori itu **hanya dibaca**.

### 1.1 Kebocoran teks `<style>` → `elem_31` (Δh +994,63px)

`<a>` 60×60 berisi `<svg>` yang memuat `<style>.glow-btn {…}</style>`. Pruner
(`src/probe/dom-pruner.ts`, `textOf`) memakai `innerText`, lalu **jatuh ke
`textContent` ketika `innerText` kosong**. `innerText` elemen yang dirender
memang melewati `<style>`, tetapi `textContent` tidak → CSS mentah menjadi label
tombol (`".glow-btn {\ncursor: pointer;…"`).

### 1.2 Pergeseran `+450px` kanvas hero (`elem_36`/`elem_38`)

Diukur langsung pada kandidat baseline (`getBoundingClientRect` + computed style):

| Momen | `elem_35` (pembungkus kanvas) |
| --- | --- |
| load, scroll 0 | `y = 450`, inline `transform` **kosong** |
| scroll 100 | `transform: translate3d(0px, -450px, 0px)` (benar) |
| kembali ke scroll 0 | `y = 0` (benar) |

Rantai penyebabnya:

1. `measuredInset` (arm `pre-transform`, default) mengurangi translasi matriks
   awal elemen sendiri: inset `top-[585px]` (= 135 + 450) untuk `rect.y = 0`.
2. `visual.transform` statis **hanya** diemisikan untuk elemen ber-`paint` atau
   bila matriksnya punya komponen skala/rotasi. Translasi-murni pada kontainer
   tanpa `paint` diserahkan ke track scrub (`tl_elem_35`: `y: −450` konstan).
3. Runtime GSAP: `tl.set(…, 0)` + `tl.progress(0)` **tidak dirender pada
   playhead 0** (diverifikasi terpisah dengan halaman GSAP minimal). Track baru
   dirender setelah scrub bergerak. Kontrak layout + `visual:0.00` difoto tepat
   pada keadaan itu → kanvas melor `+450px`.

### 1.3 Kolaps kolom kelipatan `−248px` (garonzi1925, 40 dari 44 layout fail)

**Akar masalah yang sama.** Kolom arsip `elem_38/62/83/…` berada di `left: 0`
dengan `transform: translateX(n·248px)` dan hanya **satu** state:
`{"s":0,…,"t":"matrix(1, 0, 0, 1, 248.031, 0)"}`. Inset pra-transform
`left-[-0.031px]` + tanpa transform statis + `buildTracks` butuh ≥2 state →
kolom dan seluruh isinya jatuh ke `x=0` (delta tepat `−248.02`, `−496.05`, …).

### 1.4 Koreksi diagnosis `visual:1.00` polpharmabiologics (bukan video)

Tugas menduga pita terang di stop `1.00` berasal dari `<video>` tanpa
`shot`/`frames`. Diukur ulang pada kandidat baseline:

- keempat `<video>` **sudah** membawa poster bingkai-beku
  (`assets/media/video-video-0..3.png`, `videoFreeze` tersinkron);
- `elem_475` (`1425×792` di `y=24413`) berakhir tepat di `scroll 25205` →
  di stop akhir kotaknya `[0, −791.5, 1425, 792]`, **di luar viewport**;
- `elem_478` (`<footer>`) berada di `y = +225,09` dengan
  `transform: matrix(1,0,0,1,0,225)` → pita putih 225px = body yang terekspos.

Penyebabnya ada di `applySettledGeometryTracks`: basis drift dihitung dari
**rect pasca-transform** (`rect anak − rect induk`), sementara inset sudah
pra-transform. GSAP **mengganti** (bukan menambah) translasi statis dengan nilai
track (terukur: statis `matrix(1,0,0,1,0,-450)` + track `y` 0→100 → render
`matrix(1,0,0,1,0,50)`), sehingga footer reveal `translateY −225 → 0` menerima
drift `[0 … +225]` — persis translasi yang sudah dibawa inset.

Bukti silang pada trace beku (dibangun ulang, HEAD vs sesudah, diukur di runtime):

| Situs | Elemen | Sebelum (HEAD) | Sesudah |
| --- | --- | --- | --- |
| two26 | `elem_81` (track marquee, stop 0.25) | lokal `+2027.9` (seharusnya `−710.4`) | `−710.5` |
| resend | `elem_422` (marquee `<ul>`, stop 0.25) | lokal `+1522.1` (seharusnya `−25.2`) | `−25.2` |
| lume-land | `elem_30..41` (partikel skala+translasi) | pivot Y meleset `40–329px` | pivot = lokal terukur |

Kesalahan itu tak terlihat di skor two26/resend karena elemennya berada di luar
viewport pada stop yang dinilai.

### 1.5 Media & pruner — gap umum yang ditemukan saat audit

- **Video tanpa visual:** cuberto `elem_246/252/258` (video ke-9+) tanpa poster
  dan tanpa `canvasFrames` — probe hanya menandai 8 video pertama, dan jalur
  dasar melewati video yang tak muat utuh di viewport.
- **SVG yang hilang total:** markup > 8KB → kanal raster, tetapi gerbang
  `rect ≥ 40px` menolak logo/ikon (polpharmabiologics `elem_4` 176×28,
  14islands `elem_5` 113×27, resend 2, linear 1) → placeholder transparan.
- **Varian SVG tersembunyi-CSS:** latar nav polpharmabiologics (`elem_9`)
  memuat dua varian path (`.is-frost` latar gelap, `.is-plain` putih); di dalam
  data-URI stylesheet situs tidak ada → kedua varian tergambar (pill putih
  menelan label putih di hero). Markup statis hanya bisa membawa satu keadaan.
- **Tautan ikon murni:** `<a class="home-hero_arrow">` (Webflow embed: svg +
  `<style>`) sebelumnya **hanya** lolos prune sebagai 'button' karena teks CSS
  yang bocor; menutup kebocoran tanpa aturan baru membuatnya gugur.
- **Garis tipis tercat (hairline):** pemisah daftar `<div class="…_step-line">`
  332×1 berlatar opak jatuh di bawah ambang permukaan 24×24 → hanya masuk trace
  bila kebetulan di-preserve rencana discovery (live-variabel: 22 vs 11/12
  selector interest antar probe). Bukti: stop 0.50 kehilangan 2 garis yang
  terlihat di referensi.

### 1.6 `Source URL` REPORT.md

`export-app.ts`: `source.url = opts.url ?? spec.metadata?.title` → ekspor dari
trace beku mencetak judul halaman pada baris `Source URL`. Rust
(`report.rs`) mencetak apa adanya dari manifest.

---

## 2. Kontrak Perubahan (minimal, umum, tanpa hardcoding situs)

| Berkas | Perubahan |
| --- | --- |
| `src/probe/dom-pruner.ts` | **Teks:** `textOf` fallback `textContent` → `textWithoutNonVisual` (subtree `style/script/noscript/template` dibuang, `<br>` → newline, `text-transform` diterapkan); jalur utama `innerText` disaring bila teks non-visual sungguh terbawa (CSS menampilkannya; deteksi case-insensitive). **Tautan ikon murni:** `<a>` tanpa teks yang media keturunannya semua berukuran ikon (8–96px) tetap `button`. **Hairline:** elemen 1–2px × ≥40px berlatar opak tetap ditelusuri. **SVG:** elemen grafis ber-computed `display:none` di luar wadah definisi tidak diserialisasi; svg ber-varian ditandai `svgThemed`. |
| `src/probe/extractor.ts` | `snapshotDynamicMedia`: penandaan video 8 → 24 (pita multi-fase tetap 8); frame per-stop diekstrak ke `captureVideoStopFrames` (dipakai multi-fase dan fallback); video tanpa poster mendapat poster fallback per stop (irisan viewport, terisolasi); raster SVG boleh ≥16px per sisi; svg `svgThemed` direkam per stop — gate byte 512 **tidak diubah**, ditambah bukti semantik (hitungan `display:none` simpul grafis berganti antar stop). |
| `src/probe/types.ts` | `BrowserPrunedElement.svgThemed`. |
| `src/dsl/build-stdir.ts` | Transform statis untuk translasi-murni matriks awal yang dikurangkan dari inset (kontainer tanpa `paint`, hanya bila inset tidak ter-clamp; root sticky tidak disentuh); `staticTranslateOfTransform`; basis drift settle dikurangi translasi statis (`applySettledGeometryTracks`), konsisten dengan kompensasi `applySettledPose` STAGE111 dan blok induk berotasi. |
| `src/compiler/source-url.ts` (baru), `export-app.ts` | `resolveSourceIdentity`: `--url` > `spec.metadata.url` > `trace.metadata.url`; judul di kolom `source.title`. |
| `crates/stdir-cli/src/report.rs` | Baris `Title` terpisah bila manifest membawanya; `Source URL` selalu URL. |
| `scripts/stage95-cohort-fullpass.mjs`, `stage96-awwwards-heldout.mjs` | Override env `STAGE9x_OUT_DIR` / `STAGE9x_TRACE_DIR` (default = perilaku lama) agar regresi tidak menulis ke dir beku. |
| `scripts/stage112a-layout-style-media.mjs` (baru) | Runner bukti: probe live + ekspor ×2 (jalur RAW: `stdir export … --portable`), angka before dari log RAW, bukti pendukung (A/B, noise, test-di-baseline) → `proof.json`, penolakan tulis ke dir beku. |

### 2.1 Model render yang dipakai (terukur, lihat §1)

- Tanpa track translate: `pose(s=0) = inset + translasi statis = rect trace`.
- Dengan track drift: GSAP mengganti translasi statis → `track(t) = lokal(t) − pose statis inset`.
- Elemen tanpa translasi awal sendiri: **nol perubahan** (Test 56e, dan diff spec
  pada 14 trace: 14islands, howvideo, locomotive, brittanychiang, overreacted,
  197historiasilustradas → 0 perubahan node/track).

Radius ledak builder (diff spec HEAD vs sesudah pada trace beku): two26 3
simpul + 1 track, linear 3 (posisi akhir identik), resend 1 + 1 track, lume-land
12 track, pudding-ew 14 simpul (offset 8px), cuberto 1 (posisi akhir identik).
Perubahan pruner/extractor hanya berlaku pada probe baru — trace beku tidak berubah.

---

## 3. Kriteria lulus

1. Unit test regresi baru untuk setiap perbaikan umum — dan **terbukti gagal pada
   kode baseline**.
2. `npm run typecheck` exit 0; `npm test` exit 0 (24/24 + test baru);
   `cargo test` lulus.
3. polpharmabiologics (re-probe + re-export live): `layout:elem_31/36/38`
   hilang; `visual:0.00` & `visual:1.00` membaik terukur; export PASS det ×2.
4. garonzi1925 (re-export trace beku): layout fail kelipatan `−248px` → 0;
   export PASS det ×2.
5. Zero-regression ×2 det: stage96 4/4 PASS + export 4/4; stage95 6/7 PASS,
   0 vacuous, 7/7 det; tanpa penurunan lift terhadap **baseline HEAD yang
   diukur ulang** (bukan proof beku dari kode yang lebih lama).
6. Proof `runs/stage112a/proof.json`; dokumen CLOSED; commit eksplisit; push;
   CI hijau untuk kedua job.

---

## 4. Batasan keras

- Tanpa hardcoding situs (tidak ada nama situs/URL/id elemen di kode pipeline;
  id hanya muncul di komentar bukti dan unit test sintetis).
- Ambang beku utuh: `MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`,
  `stabilityThreshold=0.995`, `spillMax=0.05`, `scrollWTolerancePx=2` (juga gate
  multi-fase 512 byte tidak diubah).
- `runs/raw-*`, `runs/cohort75/*`, `runs/stage95-*`, `runs/stage96-*` tidak
  dimodifikasi (run baru seluruhnya ke `runs/stage112a/`); `stash@{0}` tidak
  disentuh; semua server lokal dimatikan.

---

## 5. Hasil Aktual (tree final)

### 5.1 Suite lokal

| Pemeriksaan | Hasil |
| --- | --- |
| `npm run typecheck` | **exit 0** |
| `npm test` | **exit 0 — 24/24 suite** + test baru (pruner 8a/8b/8c/9/10/11/12; build-stdir 56p/56a–56e; react-generator 28; Rust +1) |
| `cargo test --manifest-path crates/stdir-cli/Cargo.toml` | **17 passed, 0 failed** (16 + 1 baru) |
| `cargo build --release` | exit 0 (binary CLI untuk jalur ekspor RAW) |

Log: `runs/stage112a/logs/{typecheck,npm-test,cargo-test,cargo-build}.log`.

### 5.2 Unit test regresi — gagal di baseline, lolos sesudah

Berkas test final dijalankan terhadap kode baseline `78923a6` (worktree
terpisah), satu blok test pada satu waktu (blok sebelumnya dinetralkan)
— `runs/stage112a/logs/unit-on-baseline-*.log`, ringkas di
`unit-on-baseline-SUMMARY.txt`:

| Test | Kegagalan pertama di baseline |
| --- | --- |
| pruner 8a | anchor ikon membawa CSS mentah (`.glow-btn {\ncursor: pointer;…`) |
| pruner 8b | `icon: teks non-visual "cursor: pointer" bocor ke trace` |
| pruner 8c | `label tetap kosong — tanpa CSS bocor` |
| pruner 9 | `varian display:none (path & <g>) dibuang` |
| pruner 10 | `setiap <video> wajib punya ≥1 poster fallback (tanpa poster: elem_8,elem_9,elem_10)` |
| pruner 11 | `varian tersembunyi → svgThemed` |
| pruner 12 | `keempat hairline 332×1 tercat harus ada (got 0)` |
| build-stdir 56a | `kontainer translasi-murni tanpa paint membawa transform statis` |
| build-stdir 56b | `elem_12: transform statis = translasi kolom` |
| build-stdir 56c | `statis −225 menyertai inset pra-transform` |
| build-stdir 56d | `stop 0: AABB.y = lokal terukur \| 219.737 ≠ 179.4 (±0.25)` |
| build-stdir 56e | *(kontrol — lolos di baseline, sesuai harapan)* |
| react-generator 28 | modul `source-url.js` tidak ada di baseline (modul baru) |
| Rust `report_source_url_prints_manifest_url_and_title_separately` | `baris Title harus ada bila manifest membawanya` |

### 5.3 polpharmabiologics (re-probe live + re-export ×2, `runs/stage112a/polpharmabiologics/`)

**Verdict FAIL `25/6/1/0` → FAIL `32/1/0/0`** (det ×2 = true). Layout fail **3 → 0**.

| Stop | Sebelum (RAW) | Sesudah | Δlift |
| --- | --- | --- | --- |
| `visual:0.00` | FAIL score 0.6973, lift **0.1943** | **PASS** score **0.9662**, lift **0.91** | **+0.7157** |
| `visual:0.25` | FAIL score 0.938, lift −1.2383 | FAIL score 0.938, lift −1.2464 | −0.0081 |
| `visual:0.50` | PASS score 0.9694, lift 0.7132 | **PASS** score **0.9752**, lift **0.7676** | **+0.0544** |
| `visual:0.75` | PASS score 0.9544, lift 0.7419 | PASS score 0.9548, lift 0.7454 | +0.0035 |
| `visual:1.00` | FAIL score 0.6947, lift **0.1214** | **PASS** score **0.9146**, lift **0.7542** | **+0.6328** |

| Layout | Sebelum | Sesudah |
| --- | --- | --- |
| `layout:elem_31` | FAIL Δ=[0,0,0,994.63] | **PASS Δ=[0,0,0,0]** |
| `layout:elem_36` | FAIL Δ=[0,450,0,0] | **PASS Δ=[0,0,0,0]** |
| `layout:elem_38` | FAIL Δ=[0,450,0,0] | **PASS Δ=[0,0,0,0]** |

- Export multi-viewport: **ok=true · deterministic=true ×2** (desktop broken
  0 / badHTTP 0 / err 0; tablet768 0.0% / 768; tablet1024 0.0% / 1024; mobile390
  0.0% / 390); media 21/21 (19 + 2 raster SVG kecil: logo 176×28, marka 104×20).
- `reference: scroll settle` UNVERIFIED (191/204) → PASS (204/204) pada probe baru.
- REPORT.md: `Source URL: https://www.polpharmabiologics.com/` · `Title:
  Polpharma Biologics \| Global Biosimilar Developer & Manufacturer`.
- **Atribusi A/B** (trace RAW beku + kode baru — hanya builder yang berubah;
  `logs/ab-rawtrace-newcode.log`): `29/2/1`, `visual:0.00` 0.6973 → **0.9556
  (lift 0.8818)**, `visual:1.00` 0.6947 → **0.9146 (0.7542)**, sedangkan
  `0.25 / 0.50 / 0.75` **identik sampai 4 desimal** → perbaikan 0.00 & 1.00
  murni efek builder; kenaikan tambahan 0.00 (→0.9662) dan 0.50 (→0.9752) berasal
  dari perbaikan sisi probe (teks, nav tema, logo, hairline).

### 5.4 garonzi1925 (re-export trace beku ×2, `runs/stage112a/garonzi1925/`)

**Verdict FAIL `69/44/1/5` → FAIL `110/3/1/5`** (det ×2 = true).

- Layout fail **41 → 3**; **kolaps kolom `|dx| ≥ 100px`: 40 → 0.**
- `occlusion:0.00/0.50/1.00`: 3 FAIL → 3 PASS (kolom yang kolaps sebelumnya
  menutupi label tahun).
- 55 pemeriksaan `time:*` tetap PASS; export multi-viewport **ok=true · det ×2**
  (spill 0.0% di 768/1024/390).
- REPORT.md: `Source URL: https://archivio.garonzi1925.com/` · `Title: Archivio Garonzi`.

### 5.5 Zero-regression ×2 deterministik (vs baseline HEAD `78923a6` **diukur ulang**)

Baseline diukur ulang pada kode `78923a6` (worktree terpisah) pada hari yang
sama — bukan proof beku dari kode lebih lama. `runs/stage112a/{baseline,stage96,stage95}/`:

| Gate | Baseline | Sesudah |
| --- | --- | --- |
| stage96 visual PASS | 4/4 (two26 30/0, linear 54/0, resend 32/0, 14islands 26/0) | **4/4** (sama) |
| stage96 export | 4/4 PASS det | **4/4 PASS det** |
| stage96 det ×2 (r1=r2 lift) | true | **true** |
| stage95 full PASS | 6/7 (lume-land FAIL 42/2) | **6/7** (lume-land FAIL 42/2, sama) |
| stage95 vacuous | 0 | **0** |
| stage95 det ×2 (r1=r2 lift) | 7/7 | **7/7** |
| lift identik (4 desimal) vs baseline | — | **stage95 35/35 · stage96 19/20** |

Satu-satunya lift yang tidak identik: two26 stop `1.00` (0.6149 → 0.6120 di r1;
0.6149 di r2) — stop dengan latar swirl **beranimasi-waktu**. Variansinya
diukur langsung (`runs/stage112a/variance-two26/`, 8 repetisi per lengan):

| Stop | Baseline (n=8) | Sesudah (n=8) |
| --- | --- | --- |
| 0.75 | 0.5003 … 0.5013, rata-rata 0.50055 | 0.5003 … 0.5013, rata-rata **0.50055** |
| 1.00 | 0.6114 … 0.6149, rata-rata 0.61334 | 0.6120 … 0.6149, rata-rata 0.61309 |

Rata-rata identik (0.75) / berbeda 0.00025 (1.00, ≈7% dari sebaran baseline
sendiri), dan **minimum sesudah ≥ minimum baseline** di kedua stop → tidak ada
penurunan lift di luar noise pengukuran yang juga dimiliki baseline.

### 5.6 Git & CI

| Butir | Hasil |
| --- | --- |
| Commit eksplisit | `33ff7d6` — 15 berkas (11 modifikasi + `docs/`, `scripts/stage112a-*`, `src/compiler/source-url.ts`, `runs/stage112a/proof.json`); tanpa berkas tak-terlacak prasejarah yang ikut ter-commit |
| Push | `78923a6..33ff7d6 master -> origin` |
| GitHub Actions `.github/workflows/ci.yml` | run [`45638317646`](https://github.com/pavernor/stdir/actions/runs/45638317646) pada `33ff7d6` — **`completed / success`** |
| Job `Typecheck & Test Suite (24 suites)` | **success** (8m9s) — typecheck, Playwright Chromium, `npm test` |
| Job `Rust CLI (stdir-cli)` | **success** (1m10s) — `cargo test` |
| Batasan | `runs/raw-*`, `runs/cohort75/*`, `runs/stage95-*`, `runs/stage96-*`: 0 perubahan terlacak; `stash@{0}` utuh; 0 proses `vite preview`/server lokal/browser headless tersisa |

Bukti mentah: `runs/stage112a/logs/ci-run-45638317646.txt`, `ci-watch.log`.
Struktur `runs/stage112a/`: `polpharmabiologics/` (probe live + `app/` +
`verify2/`), `garonzi1925/` (salinan trace beku + `app/` + `verify2/`),
`stage95/`, `stage96/`, `baseline/head-78923a6/`, `variance-two26/`, `logs/`,
`proof.json`.

---

## 6. Residual jujur

1. **polpharmabiologics `visual:0.25` masih FAIL** (score 0.938 — identik dengan
   RAW; lift −1.2464 vs −1.2383 karena frame referensi ber-`null` 0.9723 →
   0.9725 pada probe baru). Verdict situs tetap FAIL `32/1/0/0`. Sisa bedanya
   (diukur pada kandidat final vs referensi): (a) **strip gelap 15px di tepi
   kanan** (13.500 px = 72% piksel yang berubah) — lebar layout trace 1425
   (scrollbar klasik) vs viewport 1440, akar halaman memakai warna "ground"
   tema `#005453`; (b) **logo tema terang** tidak tertangkap (raster hanya s=0
   berwarna putih; logo 176×28 di bawah gerbang multi-fase 40px); (c) chevron
   dropdown "Company". Semuanya sudah ada di RAW dan di luar 5 butir tugas —
   didiagnosis, tidak ditambal.
2. **garonzi1925**: 3 layout fail `elem_37/118/137` Δh +14.03 — soft-wrap
   "TARANTO, ITALIA" di kotak mono 101px (Δw +0.44); kelas yang sudah ada
   (5 sebelumnya). 5 `visual:*` VACUOUS (halaman tanpa scroll vertikal → kelima
   frame referensi identik; skor 0.7286 → 0.9472 hanya informasi) dan 1
   UNVERIFIED `reference: scroll driver` (static-fallback) — sifat halaman.
3. **lume-land `visual:0.25/0.50` FAIL** tidak berubah (lift identik dengan
   baseline): koreksi basis drift membetulkan track partikel hero, tetapi
   partikel itu tidak terlihat pada stop yang gagal.
4. **Rencana discovery live-variabel** (selector interest 22 → 11–12 antar probe)
   mengubah elemen pembungkus yang ter-preserve → jumlah elemen trace
   polpharmabiologics 513 → 516. Aturan hairline menghilangkan ketergantungan
   ini untuk garis tipis; pembungkus lain masih bergantung pada discovery.
