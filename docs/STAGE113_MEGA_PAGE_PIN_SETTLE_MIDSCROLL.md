# STAGE113 — Konsistensi Pin Native-Fixed, Settle Ambient WebGL, & Fidelitas Mid-Scroll Halaman Mega-Editorial

**Status:** CLOSED (2026-11-26) — dieksekusi dan diverifikasi pada tree final; hasil dilaporkan apa adanya
**Date:** 2026-11-26
**Baseline HEAD:** `a073af9` (master, STAGE112B; CI hijau `45726886434`)
**Result HEAD:** `e851af9` (kode STAGE113; CI run `45797476055` success — lihat §5.6) — dokumen + proof ditutup pada commit dokumentasi lanjutan

---

## 1. Bukti & Diagnosis (bukan tebakan — semuanya diukur ulang)

Target: `https://www.shopify.com/editions/winter2026` (54.129 px, 4.161 node, 2 WebGL
`<canvas>`). Angka "before" berasal dari uji RAW zero-touch di disk
(`runs/raw-shopify-winter2026/`, **hanya dibaca**): **FAIL `16/4/1/0`** (export offline
PASS 100% det ×2; `visual:0.00` PASS 0,9551, `visual:1.00` PASS 0,7748; 0 layout fail;
`pin` FAIL `elem_26`; `reference: scroll settle` UNVERIFIED 127/204; probe 2190 dtk).

### 1.1 Pin: `elem_26` mismatch palsu (native `position: fixed` di dalam kartu fixed)

`elem_26` = `<svg pos:"fixed" pe:"none">` rect `[550,218,340,464]` di dalam
`elem_25 div pos:fixed` rect sama — keduanya `p:1` di 80 state dengan
`pin: [[0,13300],[13307,53229]]`. Kontrak lama (demo-run) hanya menerima elemen yang
**sendiri** ber-`position: fixed|sticky` pada `metrics.fixed`; svg absolut di dalam
induk fixed → `mismatched=elem_26`.

Pengukuran lebih lanjut: pada halaman ini SEMUA node terlacak (nav, `li`, `button`,
bahkan `h2 pos:relative`) punya fase pin yang sama — halaman memakai scroll-jack
(konten tidak bergerak mengikuti `window.scrollTo` seperti flow normal).

### 1.2 Akar terbesar mid-scroll: leluhur ber-transform mengubah `fixed` jadi relatif

Diukur langsung pada kandidat (`getBoundingClientRect` + computed): `elem_0` (body)
membawa track `backgroundColor` → builder memberinya kelas `transform-gpu
will-change-transform` → body menjadi *containing block* seluruh turunan `fixed`
(CSS: transform pada leluhur) → nav (`elem_1`), kanvas WebGL fullscreen (`elem_23/24`),
kartu hero (`elem_25/26`), dan daftar samping (`elem_27`) **ikut tergulir**
(`y = −scrollY`, terukur di scroll 13307/26615) dan hilang dari viewport di
0.25/0.50/0.75. A/B: tanpa kelas itu semua kembali terkunci viewport (`y=0`) dan
`visual:0.25` naik 0,5267 → 0,9023 (PASS). Dampak serupa di 14 trace kohort: **nol**
node non-transform dengan turunan fixed kecuali trace target ini.

### 1.3 `reference: scroll settle` UNVERIFIED (77/204 sampel, residual 0px)

Diukur live: halaman ini RAF **3–4 tick/dtk** (WebGL software-rendering di headless);
tiap round-trip `evaluate` ±0,35–1,8 dtk dan `setTimeout 60ms` in-page → 1,06 dtk
(kelaparan timer oleh loop rAF). Batas settle 1,5 dtk therefore hanya cukup untuk
**satu poll** → halaman yang sudah diam (residual 0, off-target 0) tercatat
"tidak konvergen" karena belum ada poll kedua. Rentang 0,043–0,280 (≈2,3k–14,9k px).

### 1.4 Frame kanvas WebGL per-stop identik (scene awal)

Keenam frame `canvas-canvas-0*.png` berukuran byte **identik** (1.821.425 B) = scene
hero; referensi menunjukkan scene berbeda per stop (tirai merah → lanskap → …).
Diukur live dua akar: (a) `freeze()` membuang callback rAF/timer yang diminta saat
beku → rantai `requestAnimationFrame(loop)` situs **mati permanen** setelah freeze
pertama (heartbeat independen: beat berhenti total setelah satu siklus freeze);
(b) scene lazily-loaded baru muncul +5 dtk setelah lompatan (0,6 dtk masih polos/hitam).

### 1.5 Distribusi kuota: sampel dense & elemen per band

- `planAdaptiveDenseYs` memakai langkah coarse tetap 100px tanpa sadar-anggaran:
  `maxDenseSamples=200` habis di 19.409 px pertama dari 53.229 px (36%) — 64% sisanya
  tanpa sampel dense (tercatat di trace: state hanya sampai s=0,3645).
- Pruner: 1.516 kandidat tanpa anggaran; dengan 600 hanya **16/392** kandidat
  tipografi bertahan (heading 221 semuanya direservasi aturan h1–h3; display-reserve 8
  terbesar habis untuk heading 193px) → naratif tiap seksi 43,8px ("Validate store
  changes…", "Grow your sales…") hilang dari kandidat.

### 1.6 Artefak sekunder terukur

- Klip `overflow-hidden` pada elemen fixed terkunci-atas memotong kartu hero aside
  288px (kartu di x=550 terukur di luar kotak → sumber tidak mengklip; A/B: 3 trace
  lain dengan anak di luar kotak: shopify elem_27, howvideo elem_50, two26 body).
- Pasangan crossfade rect-identik (elem_438/439 dst., masing-masing opacity 0 di
  sebagian stop) dirender berpasangan → tumpang tindih (STAGE104 coalescing hanya
  menggabungkan media rect-identik **tanpa** state).
- Transisi opacity 0↔1 berkedip pada elemen yang mayoritas terlihat (elem_338/341/
  537/566; 8 timeline scrub) = artefak sampling sweep cepat, bukan fase scroll.

---

## 2. Kontrak Perubahan (minimal, umum, tanpa hardcoding situs)

| Berkas | Perubahan |
| --- | --- |
| `src/compiler/react-generator.ts` | STAGE113: node dengan turunan `fixed`/`sticky` tidak lagi diberi `transform-gpu will-change-transform` (leluhur tetap containing block native) |
| `src/dsl/build-stdir.ts` | STAGE113: klip `overflow-hidden` pada elemen fixed terkunci-atas dilepas bila ada turunan terukur di luar kotak secara horizontal; pasangan crossfade rect-identik disembunyikan (kanonik = kemunculan pertama) |
| `src/eval/demo-contract.ts` | `evaluatePinContract`: terkunci (sendiri/lewat leluhur fixed-sticky) + tinggi terukur + **paritas posisi viewport antar stop** (tol 3px, sama dengan kontrak layout ketat) |
| `scripts/demo-run.ts` | `pinNodes` (leluhur terkunci per node) + `pinStops` (kotak viewport tiap stop); kontrak settle melaporkan alasan (`moving`/`settling`/`signature-length`/`poll-starved`) |
| `src/probe/scroll-sampler.ts` | `settleConvergenceProbe` (loop in-page via rAF, nol round-trip per poll); keputusan settle wajib ≥ `SETTLE_MIN_POLLS` poll (tutup keras 4×); alasan kegagalan dibedakan (gerak merosot = `settling` ≠ loop); `planAdaptiveDenseYs` sadar-anggaran (`maxSamples`) |
| `src/probe/extractor.ts` | `opacityFlicker` diabaikan saat merekam keyframe; `waitForCanvasSettle`/`pngStatsInPage`/`isCanvasSceneChange` (settle scene kanvas sebelum beku); frame transparan ditolak (`directBytesIfPainted`) |
| `src/probe/determinism.ts` | freeze **menunda** rAF/timer (id sintetis ≥ 2^31), unfreeze menghidupkan kembali; `cancelAnimationFrame`/clear saat beku tetap batal |
| `src/probe/dom-pruner.ts` | kuota editorial **per band** (12 viewport) pada dokumen > 36 viewport: 3 naratif display + 4 paragraf isi per band |
| `src/probe/types.ts` | `ScrollSettleSummary.unconvergedReasons`, `pollsMin/Max` |
| fixture | `scroll-settle-ambient.html` (+ kontrol `?lerp=slow`), `canvas-raf-scroll-scene.html` |

---

## 3. Kriteria lulus

- [x] `npm run typecheck` 0 — `runs/stage113/logs/typecheck.log`
- [x] `npm test` 0 (24 suite + test baru) — `runs/stage113/logs/npm-test.log`
- [x] `cargo test` 17/17 — `runs/stage113/logs/cargo-test.log`
- [x] Unit test baru gagal di baseline `a073af9` pada level asersi (kecuali kontrol) — §5.2
- [x] `pin: identity and measured height` = **PASS** (`elem_26` lewat leluhur; paritas 25 kotak/5 stop, drift 0px)
- [x] `reference: scroll settle` = **PASS** (203/203 konvergen, residual 0, off-target 0, polls 2–3)
- [x] `visual:0.25` → PASS; `0.50`/`0.75` membaik nyata (tabel §5.3); `0.00`/`1.00` tetap PASS; export multi-viewport PASS det ×2
- [x] Zero-regression ×2 (stage96 4/4 + export 4/4; stage95 6/7, 0 vacuous; spot-check garonzi 164/0/0/0 & polpha 34/0/0/0) — §5.5
- [x] `runs/stage113/proof.json`, dokumen ini (CLOSED), commit eksplisit, push `origin/master`, CI hijau kedua job — §5.6
- [x] Ambang beku tidak diubah (termasuk gate byte 512 frame dan pita video 8)

---

## 4. Batasan keras

`runs/raw-*`, `runs/cohort75/*`, `runs/stage95-*`, `runs/stage96-*`, `runs/stage112a/*`,
`runs/stage112b/*` tidak pernah ditulis (runner menolak path di dalamnya). Semua
keluaran ke `runs/stage113/`. Tidak ada hardcoding situs: ambang baru (36 viewport
untuk kuota band, toleransi rect 4px untuk crossfade, tol paritas 3px = kontrak layout
yang sudah ada, ambang luma scene 1,5/255) bersifat umum dan diuji pada fixture.

---

## 5. Hasil Aktual (tree final)

### 5.1 Suite lokal

| Pemeriksaan | Hasil |
| --- | --- |
| `npx tsc --noEmit` | 0 galat |
| `npm test` | exit 0 — 24 berkas, 294 tanda ✓ |
| `cargo test` | 17 passed, 0 failed |

### 5.2 Unit test regresi — gagal di baseline, lolos sesudah

Dijalankan dengan runner `runs/stage113/logs/unit-on-baseline-RUNNER.py` pada worktree
terpisah HEAD `a073af9` (hanya blok yang diuji yang hidup; blok lain dinetralkan via
no-op assert tekstual + gerbang sintaks esbuild per varian). Log per blok:
`runs/stage113/logs/unit-on-baseline-*.log`.

| Berkas | Blok | Gagal di baseline `a073af9` pada |
| --- | --- | --- |
| `scroll-scroller.test.ts` | `scroller-dense-budget` (3p) | `grid coarse ≤ anggaran (got 534)` |
| | `scroller-settle` (3q) | detektor settle: ambien/poll/lerp |
| | `scroller-freeze-revive` (3r) | freeze membuang rAF/timer (loop mati) |
| `pruner-instrumented.test.ts` | `pruner-canvas-raf` (Test 15) | `pngStatsInPage` belum ada; frame per-stop = scene sama |
| | `pruner-band-quota` (Test 16) | kuota band: naratif hilang di dokumen panjang |
| `build-stdir.test.ts` | `60a` / `60b` | leluhur fixed diberi `transform-gpu`; klip memotong kartu hero |
| | `60a-control` | **LOLOS di baseline** (kontrol: tanpa turunan fixed, perilaku lama) |
| `demo-contract.test.ts` | `demo-contract-pin` | `evaluatePinContract` belum ada; pin via leluhur dianggap mismatch |
| `*-direct` (berkas apa adanya) | — | kegagalan impor/asersi pertama sama dengan varian |

Semua blok positif gagal di baseline pada level asersi/tipe (kecuali kontrol), dan
lolos pada tree final (`npm test` exit 0).


### 5.3 shopify-winter2026 (re-probe live + export ×2, `runs/stage113/shopify-winter2026/`)

Probe baru: 2541 dtk (RAW 2190 dtk — naik karena settle/canvas yang lebih jujur;
perubahan durasi dilaporkan jujur di §6). settle **203/203** konvergen; coarseStep 268px
menjangkau seluruh dokumen (max state progress 1,0); 6 frame kanvas **berbeda**;
600 elemen (tipografi 16 → 50).

| Kontrak | BEFORE (RAW) | AFTER (STAGE113) |
| --- | --- | --- |
| verdict | FAIL 16/4/1/0 | FAIL 21/2/0/0 (det ×2; unverified hilang, pin & settle PASS) |
| `pin: identity and measured height` | FAIL (`mismatched=elem_26`) | **PASS** (expected=5; via-leluhur=1; paritas 25 kotak/5 stop, drift 0px) |
| `reference: scroll settle` | UNVERIFIED (127/204) | **PASS** (203/203; residual 0; off-target 0) |
| `visual:0.00` | PASS 0,9551 | PASS 0,9552 (lift 0,8058) |
| `visual:0.25` | FAIL 0,5267 | **PASS 0,8859** (lift 0,4872) |
| `visual:0.50` | FAIL 0,6291 (lift −0,797) | FAIL 0,7398 (lift −0,2456) — membaik nyata, belum tembus 0,25 |
| `visual:0.75` | FAIL 0,7396 (lift −0,307) | FAIL 0,7923 (lift −0,0421) — membaik nyata, belum tembus 0,25 |
| `visual:1.00` | PASS 0,7748 (lift 0,2971) | PASS 0,7888 (lift 0,3248) |
| stage:elem_24:phase-parity | PASS 6/6 | PASS 6/6 |
| offline / media / runtime | PASS | PASS det ×2 (spill 0% di 768/1024/390) |

### 5.4 Performa probe (butir #4, jujur)

RAW 2190 dtk → STAGE113 2541 dtk (+351 dtk, +16%). Penyebab: (a) settle kini benar-benar
menunggu ≥2 poll stabil (lebih lambat tapi jujur — sebelumnya salah "konvergen" cepat
atau habis batas); (b) `waitForCanvasSettle` per stop kanvas (deadline 6 dtk, hanya
saat kanvas fullscreen); (c) grid coarse lebih lebar (268px) → jumlah sampel serupa
(203 vs 204) tetapi tersebar ke seluruh dokumen. Tidak ada bottleneck retry yang
dihapus; penurunan durasi tidak diklaim.

### 5.5 Zero-regression ×2 deterministik (vs baseline HEAD `a073af9`)

Dijalankan dengan trace beku yang sama (`STAGE9x_REUSE_PROBE=1`, `STAGE9x_OUT_DIR=runs/stage113/stage9x`,
`STAGE9x_TRACE_DIR=runs/stage9x-*/traces`), ×2 run per situs. Baseline = bukti regresi
STAGE112B pada trace yang sama (`runs/stage112b/stage{95,96}/proof.json`, HEAD `7ea2c36` ≡ `a073af9`: hanya docs/proof).

**Ringkasan:** stage96 `visualFullPass=4/4`, `visualZeroFail=4/4`, `exportPass=4/4`, deterministik;
stage95 `fullPass=6/7` (lume-land, seperti baseline), `zeroFail=6/7`, 0 vacuous, deterministik.
Tidak ada turun status di stop mana pun (`statusDowngrade=[]`, `liftDropsBeyondNoise=[]`).

Lift per stop (baseline → sesudah, run 1; run 2 identik kecuali noise two26 1.00):

| Suite | Situs | Verdict | 0.00 | 0.25 | 0.50 | 0.75 | 1.00 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| stage96 | two26 | pass → pass 30/0 | 0,6936 → 0,6936 | 0,633 → 0,633 | 0,6111 → 0,6111 | 0,5013 → 0,5013 | 0,6126 → 0,6129 |
| stage96 | linear | pass → pass 54/0 | 0,7147 → 0,7147 | 0,3718 → 0,3718 | 0,5073 → 0,5073 | 0,8424 → 0,8424 | 0,7652 → 0,7652 |
| stage96 | resend | pass → pass 32/0 | 0,6015 → 0,6015 | 0,6708 → 0,6708 | 0,7957 → 0,7957 | 0,5847 → 0,5847 | 0,6765 → 0,6765 |
| stage96 | 14islands | pass → pass 26/0 | 0,8404 → 0,8404 | 0,7207 → 0,7207 | 0,7641 → 0,7641 | 0,3134 → 0,3134 | 0,4204 → 0,4204 |
| stage95 | lume-land | fail → fail 42/2 | 0,7223 → 0,7223 | 0,2446 → 0,2446 | 0,1135 → 0,1135 | 0,8363 → 0,8363 | 0,8794 → 0,8794 |
| stage95 | howvideo | pass → pass 26/0 | 0,8626 → 0,8626 | 0,7148 → 0,7148 | 0,8793 → 0,8793 | 0,4941 → 0,4941 | 0,9691 → 0,9691 |
| stage95 | locomotive | pass → pass 25/0 | 0,9243 → 0,9243 | 0,7157 → 0,7157 | 0,949 → 0,949 | 0,6109 → 0,6109 | 0,5953 → 0,5953 |
| stage95 | pudding-ew | pass → pass 69/0 | 0,84 → 0,84 | 0,4666 → 0,4666 | 0,5862 → 0,5862 | 0,6737 → 0,6737 | 0,7511 → 0,7511 |
| stage95 | brittanychiang | pass → pass 63/0 | 0,815 → 0,815 | 0,792 → 0,792 | 0,8231 → 0,8231 | 0,8102 → 0,8102 | 0,6774 → 0,6774 |
| stage95 | overreacted | pass → pass 36/0 | 0,9284 → 0,9284 | 0,9138 → 0,9138 | 0,8792 → 0,8792 | 0,8897 → 0,8897 | 0,8847 → 0,8847 |
| stage95 | cuberto | pass → pass 84/0 | 0,6692 → 0,6692 | 0,8068 → 0,8068 | 0,6093 → 0,6201 | 0,7997 → 0,7997 | 0,7364 → 0,7364 |

**Spot-check** (trace beku STAGE112B di-export ×2 dengan kode STAGE113): garonzi1925
`pass 164/0/0/0 | pass 164/0/0/0` det=true; polpharmabiologics `pass 34/0/0/0 | pass 34/0/0/0` det=true.


### 5.6 Git & CI

- Kode: commit `00a20d5` (16 berkas, +1653/−50) + `6dfc257` (crossfade/flicker + dokumen) + `e851af9` (Test 61),
  push `origin/master` (`a073af9..e851af9`).
- CI: run `45775022267` (push `00a20d5`) **success** — `Typecheck & Test Suite (24 suites)` 10m8s ✓
  dan `Rust CLI (stdir-cli)` ✓; run `45794509019` (push `6dfc257`) success dan run `45797476055` (push `e851af9`) **success** — kedua job ✓.
- `runs/stage113/proof.json` + runner/ringkasan bukti baseline terlacak (seperti pola STAGE112A/B); HEAD akhir `e851af9`.
- Worktree baseline `/tmp/opencode/s113/baseline-wt` dihapus setelah bukti; tidak ada
  server/browser probe tersisa; direktori beku (`runs/raw-*`, `cohort75`, `stage95-*`,
  `stage96-*`, `stage112a/*`, `stage112b/*`) 0 perubahan terlacak.


Struktur `runs/stage113/`: `shopify-winter2026/` (probe live + `app/` + `verify2/`),
`spot-check/`, `stage95/`, `stage96/`, `logs/`, `proof.json`.

---

## 6. Residual jujur

1. **`visual:0.50` / `0.75` masih FAIL** (lift −0,14 / −0,03) meski naik besar dari
   −0,80/−0,31. Sisa beda terbesar di 0.50: billboard `elem_338` (1152×647) yang di
   sumber muncul dengan opacity berkedip (artefak sampling, kini tidak direkam sebagai
   fase) — kandidat menampilkannya statis; di 0.75: pasangan crossfade kartu
   (sebagian kini disembunyikan) dan urutan z teks kecil. Perlu probe dengan sampling
   lebih rapat di band 0,25–0,55 untuk membedakan fase asli vs artefak.
2. **Canvas settle "changing"** pada beberapa stop (deadline habis saat scene masih
   berubah halus — ambien partikel): frame tetap direkam (bukan polos), catatan ada
   di log probe; tidak menghalangi `phase-parity` (6/6 anchor).
3. **Scroll-jack halaman ini**: semua node terlacak punya fase pin penuh — model
   panggung-fixed + track yang dipakai sudah benar, tetapi stop visual bergantung
   penuh pada frame kanvas per-stop; bila scene WebGL tidak terrekam (konteks WebGL
   hilang total), stop itu akan jatuh ke static-layer.
4. **Stash `wip-dupTextHiddenIds-illoca`** (objek `b06db30`, unreachable — reflog stash
   kosong setelah STAGE112B) tidak dipulihkan: aturan duplikat teksnya terbukti
   berisiko (lihat docs STAGE112B §1.4).
