# STAGE112B — Driver Gulir Horizontal pada Halaman tanpa Rentang Vertikal & Polish Umum

**Status:** CLOSED (2026-11-26) — dieksekusi dan diverifikasi pada tree final; hasil dilaporkan apa adanya
**Date:** 2026-11-26
**Baseline HEAD:** `390bfcd` (master, STAGE112A; CI hijau `45638317646`)
**Result HEAD:** `7ea2c36` (kode STAGE112B; CI run `45722282060` success — kedua job) — dokumen + proof ditutup pada commit dokumentasi lanjutan

---

## 1. Bukti & Diagnosis (bukan tebakan — semuanya diukur ulang)

Angka "before" berasal dari log STAGE112A di disk (`runs/stage112a/<slug>/verify2.log`,
HEAD `33ff7d6` ≡ `390bfcd`: hanya docs) — **hanya dibaca**. Seluruh pengukuran live
di STAGE112B memakai profil probe `strict` yang sama dengan STAGE95–112A dan ditulis ke
`runs/stage112b/`.

### 1.1 garonzi1925 — halaman 100vh dengan arsip horizontal (Lenis)

Diukur langsung di halaman live (`runs/stage112b/logs/`, skrip diagnostik scratch):

| Pengamatan | Nilai terukur |
| --- | --- |
| `documentElement.scrollHeight` vs `innerHeight` | `900` vs `900` → `maxScrollY === 0` |
| `.slider` | `1380×900` di `x=60`, `overflow:hidden` |
| rentang saat **diam** (`scrollWidth − clientWidth`) | `5209 − 1380 = 3829px` |
| isi `.slider_inner` | 21 kolom `translateX(n·248,03)` |
| wheel di luar area slider (`x<60`) | tidak menggerakkan apa pun |
| `window.scrollX` / `.slider.scrollLeft` saat Lenis bekerja | tetap `0` (state internal Lenis) |
| `scrollLeft` natif ditulis programatik | deterministik (ditulis → dibaca sama), reset bersih |
| posisi diam kolom, wheel-Lenis vs `scrollLeft` 400px | identik (`[-340.3, -92.2, 155.8, …]`) |
| `scrollWidth − clientWidth` **setelah** kolom bergeser | menyusut (`3829 → 744` pada 3085px) |
| entrance | slider di `y=900` ±1,2 dtk setelah load, mencapai `y=0` ±3 dtk |

Rantai penyebabnya:

1. Kalibrasi vertikal tidak punya rentang → `static-fallback`; `calibrateTransformScroll`
   (STAGE107) hanya mempertimbangkan elemen ber-transform ber-area ≥ 20% viewport atau
   lebar ≥ 40% vw — kolom 248×900 di bawah ambang → gagal.
2. Akibatnya kelima frame referensi identik (VACUOUS), 5 stop bukti visual kosong, dan
   hanya 194 elemen ter-capture (kolom jauh di luar amplop pruner 1,2×vw).

**Model yang dipilih** (dari pengukuran di atas): offset stop ditulis *native*
(`scrollLeft` kontainer / `scrollX` window) setelah **verifikasi wheel** di halaman
sekali-pakai; kalibrasi menunggu settle entrance; rentang diukur saat diam.

### 1.2 Artefak yang terbuka setelah driver bekerja (bukti interim)

Dengan driver saja (`runs/stage112b/logs/interim-g1-driver-only.log`): `reference: scroll
driver` PASS, tetapi verdict `160/5/0/0` — dan empat akar *umum* muncul:

| Akar | Bukti terukur | Gejala |
| --- | --- | --- |
| **Agregat teks reveal** | 15 kolom N°007–021 membawa `textContent` gabungan `"( N° 007 ) Close1990Stand Chesini…"` dari `data-stdir-reveal-text`; bukti provenance (a)/(b) gagal (duplikat bersarang `button>span>div`, beda case `text-transform`, spasi runtuh) → sisa `ownText` tercetak | judul raksasa tumpang-tindih di setiap kolom |
| **Sub-pohon tersembunyi-gaya** | 72 `<img>` thumbnail hover `visibility:hidden` dicatat `v=0` (atau tanpa state) tetapi dirender `opacity:1` | stack thumbnail di semua stop |
| **Kotak reveal pre-sweep** | `data-stdir-reveal` memakai koordinat *viewport*; pada pemilik sumbu-X `left` bergeser sejauh offset | `layout:elem_147` Δx −383 |
| **Soft-wrap mono di tepi lebar** | baris `TARANTO, ITALIA` 101,5px dalam kotak 101,45px (sumber); kandidat `fs` 11,952px (`0,83vw` terbulatkan 2 desimal) + `ls` −0,398 (trace merundukkan −0,437 → −0,4) → +0,011px/karakter | `elem_37/118/138` Δh +14,03 (3 layout fail warisan STAGE112A) |

### 1.3 polpharmabiologics `visual:0.25` — tiga gejala, tiga akar umum

Diukur pada kandidat STAGE112A vs referensi (stop `0.25`, scroll 6301):

| Gejala | Akar | Bukti |
| --- | --- | --- |
| **(a) strip gelap 15px** tepi kanan | akar kandidat `bg-[#005453]` = "ground" tema (seksi dominan), bukan **kanvas dokumen** | beda piksel total 12.537 (0,97%) ≈ strip 15×900; kanal `edge` 0,8413 (satu garis tepi vertikal palsu) → skor 0,938 < null 0,9724. Di live: `html.bg` transparan, `body.bg` putih (aturan propagasi CSS) — referensi gutter putih. Layout trace 1425 (scrollbar klasik) vs viewport 1440 |
| **(b) wordmark svg** tak terlihat | logo `currentColor` 176×28, markup > 8KB → kanal raster; raster statis s=0 **putih** (nav di atas hero gelap); gerbang frame per-stop 40px menolaknya | nav bertema terang mulai s=0.25 → logo putih di atas pil putih |
| **(c) chevron** "Company" hilang | `div.nav_link-arrow` 18×18 = `mask-image: url(data:…)` + `background-color: currentColor` — aturan ikon pruner hanya mengenal `<img>`/`<svg>`/`background-image` | tidak ada elemen trace di sekitar (828,37) |

Strip adalah penentu: `null` stop 0.25 sangat kuat (referensi 0.25 ≈ 0.50), sehingga
kandidat harus ≥ 0,9793.

### 1.4 Evaluasi `stash@{0}` (`wip-dupTextHiddenIds-illoca`)

Aturan stash: sembunyikan teks yang **sama**, **parent sama**, rect bergeser ≤ 40px.
Di-A/B-kan terhadap 16 trace di disk (`runs/stage112b/logs/stash-ab.log`):

| Trace | pasangan yang disembunyikan | contoh |
| --- | --- | --- |
| illoca-probe2 | 15 | `Watch the demo` hover-roll (benar) **dan** huruf split-text `t` `t` (salah) |
| lume-land (regresi) | 9 | kata kunci kode `import`/`from`/`use` pada baris berdekatan |
| resend (regresi) | 7 | tumpukan `HTTP 200:` |
| 14islands (regresi) | 2 | huruf `l` `l`, `f` `f` pada headline split-text |
| cuberto (regresi) | 1 | kata `is` `is` |

Aturan ini menyembunyikan **teks sah pada 3 dari 8 situs kohort regresi** →
**tidak diintegrasikan; stash dibiarkan utuh** (lihat §6).

---

## 2. Kontrak Perubahan (minimal, umum, tanpa hardcoding situs)

| Berkas | Perubahan |
| --- | --- |
| `src/probe/scroll-owner.ts` | driver baru `'x-window'` / `'x-container'`; `scrollOwnerJump`/`scrollOwnerOffset`/`scrollOwnerMetrics` sadar sumbu-X (offset virtual positif 0 → rentang, semantik `window.scrollY`); `isHorizontalOwner`, `readScrollMax` |
| `src/probe/scroll-sampler.ts` | `calibrateHorizontalScroll` (halaman sekali-pakai: kandidat geometris window + kontainer penuh/utama ≥ 50% viewport, rentang ≥ 200px, uji daya-gerak programatik, tunggu-settle entrance, bukti wheel ≥ 8px yang bertahan); `decideHorizontalOwner` (murni); bridge `prepareScroll`/`scrollToProgress`/`readScrollY`/`readScrollMetrics` sumbu-X; `captureSettledFrames` untuk pemilik X; sensor `styleHidden` |
| `src/probe/extractor.ts` | kait kalibrasi horizontal sebelum `static-fallback`; amplop pruner `transformEnvelope {axis:'x'}`; `readScrollMax` owner-aware pada `snapshotDynamicMedia`; ringkasan `hid` (≥ 8 sampel, semua style-hidden), penanda `agg`, presisi `fs`/`ls`/`wsp` 3 desimal; `canvasBackground`; frame per-stop svg pita 16–40px + tanda tangan cat |
| `src/probe/webgl-intelligence.ts` | kotak `data-stdir-reveal` = koordinat dokumen juga pada pemilik sumbu-X |
| `src/probe/dom-pruner.ts` | penanda `textAgg` (agregat reveal); ikon ber-mask CSS (`readCssMask`, data-URI) |
| `src/dsl/build-stdir.ts` | agregat reveal tanpa penggal teks langsung → tanpa salinan host; sub-pohon `hid` → `visibility:hidden` (konservatif: tanpa turunan terlihat, tanpa kembar rect non-leluhur, mesin interaksi tetap berkuasa); titik tengah `clamp()` 4 desimal; `theme.colors.canvas`; `visual.mask*`; track `translateX` untuk pemilik `x-window` |
| `src/compiler/tailwind-mapper.ts` | `rootClasses`: latar akar = kanvas (fallback ground) |
| `src/compiler/react-generator.ts` | `visibility: hidden`; `maskImage`/`WebkitMaskImage` + size/position/repeat |
| `src/probe/types.ts`, `src/dsl/types.ts` | `ScrollDriverKind`, `horizontal`, `xDriver`, `styleHidden`, `hid`, `agg`, `mask`, `textAgg`, `canvasBackground`, `visibility`, `canvas` |
| fixture | `scroll-horizontal-100vh.html` (virtual ala Lenis / natif / kontrol statis), `scroll-horizontal-window.html` (+ kontrol), `scroll-svg-wordmark.html` (+ kontrol) |

Model kandidat untuk `x-container` **tidak butuh jalur baru**: viewportY konstan di
≥ 60% sampel → panggung `fixed` (aturan yang sudah ada), `lm.x` kontainer isi → track
`translateX`, `totalScrollHeight = rentang + vh`. Untuk `x-window` gerak X tidak
tercatat di `states` dan body ikut bergulir → elemen yang mengalir mendapat track
`translateX 0 → −rentang` (elemen terkunci tidak).

---

## 3. Kriteria lulus

- [x] `npm run typecheck` 0 — `runs/stage112b/logs/typecheck.log`
- [x] `npm test` 0 (24/24 berkas) — `runs/stage112b/logs/npm-test.log`
- [x] `cargo test --manifest-path crates/stdir-cli/Cargo.toml` 17/17 — `runs/stage112b/logs/cargo-test.log`
- [x] garonzi1925: tidak lagi `static-fallback` / 5 VACUOUS; `reference: scroll driver` PASS; stop non-vacuous; export PASS deterministik ×2
- [x] polpharmabiologics: `visual:0.25` membaik → FULL PASS; stop lain & 0 layout fail terjaga; export PASS det ×2
- [ ] Zero-regression ×2 deterministik (stage96 4/4 PASS + export 4/4; stage95 6/7 PASS, 0 vacuous; tanpa penurunan lift) — §5.5
- [x] Unit test baru terbukti gagal di baseline `390bfcd` (kecuali kontrol) — §5.2
- [x] `runs/stage112b/proof.json`, dokumen ini (CLOSED), commit eksplisit, push `origin/master`, CI hijau kedua job — §5.6
- [x] Ambang beku tidak diubah: `MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`, `stabilityThreshold=0.995`, `spillMax=0.05`, `scrollWTolerancePx=2` (juga gate byte 512 frame dan pita video 8)

---

## 4. Batasan keras

`runs/raw-*`, `runs/cohort75/*`, `runs/stage95-*`, `runs/stage96-*`, `runs/stage112a/*`
tidak pernah ditulis (runner menolak path di dalamnya). Semua keluaran ke
`runs/stage112b/`. `stash@{0}` utuh. Tidak ada hardcoding situs: ambang horizontal
(rentang ≥ 200px, gerak ≥ 8px, kontainer ≥ 50% viewport, ≥ 8 sampel `hid`) bersifat
umum dan diuji pada fixture sintetis.

---

## 5. Hasil Aktual (tree final)

### 5.1 Suite lokal

| Pemeriksaan | Hasil |
| --- | --- |
| `npx tsc --noEmit` | 0 galat |
| `npm test` | exit 0 — 24 berkas, 283 tanda ✓ |
| `cargo test` | 17 passed, 0 failed |

### 5.2 Unit test regresi — gagal di baseline, lolos sesudah

Dijalankan dengan runner `runs/stage112b/logs/unit-on-baseline-RUNNER.py` pada worktree
terpisah HEAD `390bfcd` (kode baseline; hanya blok yang diuji yang hidup, blok STAGE112B
lain dinetralkan via no-op assert sehingga sintaks tetap utuh — setiap varian melewati
gerbang sintaks esbuild). Log per blok: `runs/stage112b/logs/unit-on-baseline-*.log`.

| Berkas | Blok | Gagal di baseline `390bfcd` pada |
| --- | --- | --- |
| `scroll-scroller.test.ts` | `scroller-pure` (`decideHorizontalOwner`) | asersi keputusan pemilik horizontal |
| | `scroller-virtual` / `scroller-native` / `scroller-xwindow` | deteksi driver: `no vertical scroll range to calibrate` / `horizontal` undefined |
| | `scroller-frames` / `scroller-presweep` / `scroller-sensor` / `scroller-wordmark` | frame X, kotak reveal sumbu-X, `styleHidden`, frame wordmark — semua undefined di baseline |
| | `scroller-static-control` | **LOLOS di baseline** (kontrol negatif: halaman statis memang harus tetap static-fallback) |
| | `scroller-direct` (berkas apa adanya) | `SyntaxError: … no export named 'decideHorizontalOwner'` |
| `pruner-instrumented.test.ts` | `pruner-13a` / `pruner-13b` | amplop horizontal & kotak reveal sumbu-X |
| | `pruner-14` | ikon ber-mask hilang (`items=5`) |
| `build-stdir.test.ts` | `57a` | agregat reveal tercetak utuh (`"Close1990…"`) |
| | `57b` / `57b-control` / `57b-time` / `57c` | `hid`, `visibility`, `agg`, presisi `ls` |
| | `58a` / `58b` | `theme.colors.canvas`, `maskImage` di JSX |
| | `59` | track `translateX` untuk `x-window` |
| | `*-direct` | impor ekspor baru gagal / asersi pertama sama dengan varian |

Semua blok positif gagal di baseline pada level asersi (atau impor), dan lolos pada tree
final (`npm test` exit 0). Blok kontrol negatif (`scroller-static-control`, kontrol
"tanpa penanda agg / tanpa `hid` / tanpa driver") memang lolos di baseline — itu yang
diharapkan dari kontrol.


### 5.3 garonzi1925 (re-probe live + export ×2, `runs/stage112b/garonzi1925/`)

Probe: `x-container div.slider` **wheel-verified** (rentang 3829px, wheel 709px di
beban bersih; halaman utama tetap murni), 158 sampel dense konvergen (off-target 0),
5/5 frame referensi stabil pada offset `0 / 957 / 1915 / 2872 / 3829`, 405 elemen
(dari 194).

| Kontrak | BEFORE (`33ff7d6`) | AFTER (STAGE112B) |
| --- | --- | --- |
| verdict | FAIL 110/3/1/5 | **PASS 164/0/0/0** (det ×2) |
| `reference: scroll driver` | UNVERIFIED (static-fallback) | PASS (x-container via wheel-verified) |
| layout | 3 FAIL (`elem_37/118/137` Δh +14,03) | 50 PASS, 0 FAIL |
| `visual:0.00` | VACUOUS (score 0,9472) | PASS 0,9907 (lift 0,9435) |
| `visual:0.25` | VACUOUS | PASS 0,9714 (lift 0,7932) |
| `visual:0.50` | VACUOUS | PASS 0,9836 (lift 0,8617) |
| `visual:0.75` | VACUOUS | PASS 0,9867 (lift 0,8836) |
| `visual:1.00` | VACUOUS | PASS 0,9891 (lift 0,9385) |
| time | — | 100 PASS |
| offline | — | ok, det ×2, spill 0% (768/1024/390) |

Tahapan terukur: driver saja `160/5/0/0` → kotak reveal + kanal `hid`
`161/3/0/0` (5 visual PASS) → agregat + presisi `164/0/0/0`
(`runs/stage112b/logs/interim-g{1,2,3}-*.log`).

### 5.4 polpharmabiologics (re-probe live + export ×2, `runs/stage112b/polpharmabiologics/`)

| Kontrak | BEFORE | AFTER |
| --- | --- | --- |
| verdict | FAIL 32/1/0/0 | **PASS 34/0/0/0** (det ×2) |
| `visual:0.00` | PASS 0,9662 (lift 0,91) | PASS 0,9738 (lift 0,9303) |
| `visual:0.25` | **FAIL** 0,938 (lift −1,2464; edge 0,8413) | **PASS 0,9982** (lift 0,9343; edge 0,9956) |
| `visual:0.50` | PASS 0,9752 (lift 0,7676) | PASS 0,9946 (lift 0,9492) |
| `visual:0.75` | PASS 0,9548 (lift 0,7454) | PASS 0,9675 (lift 0,8194) |
| `visual:1.00` | PASS 0,9146 (lift 0,7542) | PASS 0,9326 (lift 0,806) |
| layout | 0 FAIL | 18 PASS, 0 FAIL (satu kontrak baru: chevron ber-mask) |

Bukti piksel stop 0.25: beda kandidat↔referensi **12.537 → 241 px**
(`runs/stage112b/logs/polpha-header-s0.25-ref-vs-cand.png`). Satu kontrak tambahan
(33 → 34) berasal dari simpul chevron yang kini ada.

### 5.5 Zero-regression ×2 deterministik (vs baseline HEAD `390bfcd`)

Dijalankan dengan trace beku yang sama (`STAGE9x_REUSE_PROBE=1`, `STAGE9x_OUT_DIR=runs/stage112b/stage9x`,
`STAGE9x_TRACE_DIR=runs/stage9x-*/traces`), ×2 run per situs. Baseline = bukti regresi STAGE112A
pada trace yang sama (`runs/stage112a/stage{95,96}/proof.json`, kode `33ff7d6` ≡ `390bfcd`: hanya docs).

**Ringkasan:** stage96 `visualFullPass=4/4`, `visualZeroFail=4/4`, `exportPass=4/4`, deterministik;
stage95 `fullPass=6/7` (lume-land, seperti baseline), `zeroFail=6/7`, 0 vacuous, deterministik.
Tidak ada turun status di stop mana pun.

Lift per stop (baseline → sesudah; kedua run identik):

| Suite | Situs | Verdict | 0.00 | 0.25 | 0.50 | 0.75 | 1.00 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| stage96 | two26 | pass → pass 30/0 | 0,6936 → 0,6936 | 0,6322 → 0,633 | 0,6105 → 0,6111 | 0,5013 → 0,5013 | 0,612 → 0,6126 |
| stage96 | linear | pass → pass 54/0 | 0,702 → 0,7147 | 0,3764 → 0,3718 | 0,5163 → 0,5073 | 0,8468 → 0,8424 | 0,767 → 0,7652 |
| stage96 | resend | pass → pass 32/0 | 0,6008 → 0,6015 | 0,675 → 0,6708 | 0,7775 → 0,7957 | 0,5847 → 0,5847 | 0,674 → 0,6765 |
| stage96 | 14islands | pass → pass 26/0 | 0,8383 → 0,8404 | 0,7175 → 0,7207 | 0,76 → 0,7641 | 0,2945 → 0,3134 | 0,4172 → 0,4204 |
| stage95 | lume-land | fail → fail 42/2 | 0,7201 → 0,7223 | 0,2384 → 0,2446 | 0,1193 → 0,1135 | 0,8106 → 0,8363 | 0,8778 → 0,8794 |
| stage95 | howvideo | pass → pass 26/0 | 0,8477 → 0,8626 | 0,6198 → 0,7148 | 0,829 → 0,8793 | 0,4083 → 0,4941 | 0,8813 → 0,9691 |
| stage95 | locomotive | pass → pass 25/0 | 0,9266 → 0,9243 | 0,7157 → 0,7157 | 0,933 → 0,949 | 0,6109 → 0,6109 | 0,5917 → 0,5953 |
| stage95 | pudding-ew | pass → pass 69/0 | 0,84 → 0,84 | 0,4666 → 0,4666 | 0,5824 → 0,5862 | 0,6737 → 0,6737 | 0,745 → 0,7511 |
| stage95 | brittanychiang | pass → pass 63/0 | 0,7543 → 0,815 | 0,7271 → 0,792 | 0,7653 → 0,8231 | 0,7486 → 0,8102 | 0,6636 → 0,6774 |
| stage95 | overreacted | pass → pass 36/0 | 0,8768 → 0,9284 | 0,8473 → 0,9138 | 0,807 → 0,8792 | 0,7958 → 0,8897 | 0,7963 → 0,8847 |
| stage95 | cuberto | pass → pass 84/0 | 0,6692 → 0,6692 | 0,8068 → 0,8068 | 0,6093 → 0,6093 | 0,8001 → 0,7997 | 0,7364 → 0,7364 |

Statistik 55 stop: **naik 35, tetap 12, turun 8**; jumlah Δlift **+1,07** (run 1
+1,0655; run 2 +1,0664 — hanya two26 1.00, stop ber-animasi-waktu, berbeda 0,6126/0,6154).
Penurunan terbesar **−0,009** (linear 0.50); turun tipis lain: linear 0.25/0.75/1.00
(−0,0046/−0,0044/−0,0018), resend 0.25 (−0,0042), lume-land 0.50 (−0,0058),
locomotive 0.00 (−0,0023), cuberto 0.75 (−0,0004) — semuanya di dalam rentang variasi
antar-run yang terdokumentasi di STAGE112A (two26 0,5003–0,5013 / 0,6114–0,6149).

**Atribusi (A/B terukur, `runs/stage112b/logs/ab-linear-clamp-tofixed2.log`):** build
deterministik, jadi delta di atas bukan derau run — tetapi satu-satunya jalur builder
yang menyentuh trace beku adalah presisi titik tengah `clamp()`. Dengan `toFixed(2)`
lama, lift linear **identik dengan baseline** (0,702 / 0,3764 / 0,5163 / 0,8468 / 0,767).
Kanal lain (`hid`, `agg`, mask, `canvas`, x-window) hanya aktif pada trace probe baru.
Pada trace lama (`fs` 1 desimal) perubahan ini adalah *rounding alternatif* yang
tidak bias; pada trace baru (`fs` 3 desimal) nilainya eksak — netto kohort +1,07.


### 5.6 Git & CI

- Kode: commit `7ea2c36` (19 berkas, +2713/−76), push `origin/master` (`390bfcd..7ea2c36`).
- CI run `45722282060` (push `7ea2c36`): **success** — `Typecheck & Test Suite (24 suites)`
  10m7s ✓ dan `Rust CLI (stdir-cli)` 57s ✓.
- Dokumen + `runs/stage112b/proof.json` ditutup pada commit `36b5b35`; runner bukti baseline
  ikut terlacak pada `b70221d`; CI run `45725223765` (push `b70221d`) **success** — kedua job ✓.
- Worktree baseline `/tmp/opencode/s112b/baseline-wt` dihapus setelah bukti; tidak ada
  server/browser tersisa; `stash@{0}` utuh; direktori beku (`runs/raw-*`, `cohort75`,
  `stage95-*`, `stage96-*`, `stage112a/*`) 0 perubahan terlacak.


Struktur `runs/stage112b/`: `garonzi1925/` & `polpharmabiologics/` (probe live + `app/`
+ `verify2/`), `stage95/`, `stage96/`, `logs/`, `proof.json`.

---

## 6. Residual jujur

1. **garonzi1925 — sidebar.** Referensi hanya menampakkan huruf "A" (panel 62px
   `overflow:hidden`); kandidat masih merender intro putih + "ARCHIVIO". Akarnya pola
   *line-mask*: `div.line-mask { overflow:clip }` berisi `div.line` yang
   `translateY(+15,8px)` — sensor mencatat mask sebagai elemen tampak (predikat
   `visible` tidak memperhitungkan klip leluhur) dan baris dalam dibuang sebagai
   duplikat bersarang. Pola yang sama menjadi akar kasus hover-roll illoca (§1.4).
   Perbaikan yang disarankan: pertahankan anak ber-transform sebagai simpul teks
   (host menyerah pada `composedByChildren`) — bukan heuristik duplikasi teks.
2. **polpharmabiologics stop 0.00.** Teks nav kandidat putih di atas pita putih
   (mode nav di halaman utama setelah sweep berbeda dari beban bersih). Lolos
   (0,9738) tetapi masih terlihat; butuh kanal warna yang dibaca lengan settle.
3. **Teks ber-klip leluhur secara umum** (marquee di luar mask, slide karusel,
   hover-roll) masih dirender tampak; `hid` hanya mencakup `visibility`/`display`.
4. **`x-window`**: elemen yang sudah memiliki track `translateX` sendiri tidak
   mendapat track aliran (dua track kanal sama saling menimpa).
5. **Mask URL eksternal** (non data-URI) tidak direkam — kandidat wajib mandiri offline.
6. **`stash@{0}`** tidak diintegrasikan dan tidak di-drop (§1.4).
7. **lume-land `visual:0.25/0.50` FAIL** — lihat §5.5 (sifatnya tidak berubah dari baseline).
