# STAGE114 — Gelombang 1: Tumpukan Reveal, Sticky Natif + PinType Transform, Pencocokan Font, Rekonsiliasi Track Settle

**Status:** WAVE 1 CLOSED (2026-11-27) — dieksekusi dan diverifikasi; Wave 2 (probe: freeze Worker, A2/A4, B2/B4/B5) belum dimulai
**Date:** 2026-11-27
**Baseline HEAD:** `02225c2` (master, STAGE113 tertutup; CI run `45797476055` success)
**Result:** tree kerja ini (belum di-commit) — 7 berkas: `src/dsl/build-stdir.ts`, `src/dsl/build-stdir.test.ts`, `src/dsl/font-family.ts`, `src/dsl/types.ts`, `src/dsl/schema.json`, `src/compiler/gsap-builder.ts`, `src/probe/pin-progress.test.ts`, + runner baru `scripts/stage114-wave1-builder-pins-fonts.mjs` dan audit `scripts/stage114-freeze-audit.ts`

---

## 1. Ruang lingkup & aturan keras

Gelombang 1 = **sisi builder/generator saja, tanpa re-probe**: semua perbaikan dibuktikan
`stdir export` ×2 dari trace BEKU yang sudah ada. `runs/raw-*`, `runs/cohort75/*`,
`runs/stage95-*`, `runs/stage96-*`, `runs/stage112a/b/*`, `runs/stage113/*` hanya dibaca
(runner `assertWritableOut` menolak menulis ke sana; semua keluaran ke `runs/stage114/`).
Ambang beku tidak disentuh: `MIN_LIFT 0.25`, `VACUOUS_BASELINE 0.985`, stability `0.995`,
gerbang byte frame `512`, toleransi layout `2px`, paritas pin `3px`, spill `< 5%`.
Tidak ada hardcode domain/selector/situs.

## 2. Perubahan (4 perbaikan generik)

| Berkas | Perubahan |
| --- | --- |
| `src/dsl/build-stdir.ts` | **A1**: coalescing STAGE104 hanya bila media ekuivalen per sampel (`mediaDivergesPerSample` — signature paint `v\|o\|clip` pada progres sama). **B1**: `nativeStickyEvidence` — klaim CSS `position: sticky` + fase kunci terverifikasi (`pin`, ≥80 px) + ruang induk ≈ rentang kunci (tol. satu langkah coarse) → dipromosikan; akar ber-scale (`nativeScaledStickyRoots`) menandai subtree-nya `unreliableLmIds` (residual `lm` = artefak skala dibuang dari track wrapper). **B1b**: `applyTransformPinType` — pin di dalam lapisan transform (wrapper `__wrap` sendiri / leluhur ber-track atau ber-transform statis; leluhur fixed/sticky dikecualikan) mendapat `pinType: 'transform'`. **S2**: `reconcileLockedTrackAtStops` — track `translateY` elemen terkunci-viewport (fixed/hide) diselaraskan dengan kotak `settledGeometry` pada stop referensi: pivot tepat disesuaikan bila tetangga sepakat, pivot stop disisipkan bila plateau runtuh, stop tak teramati (kedua pose di luar viewport) dan transisi ambigu tidak disentuh. |
| `src/dsl/font-family.ts` | **B3**: `familiesMatch` hanya untuk kualifikasi gaya/bobot/format generik (`GENERIC_QUALIFIERS`: variable/var/vf/webfont, regular/normal/book/italic/oblique/…, bobot thin..black, wght/wdth/slnt/opsz); pembeda sub-keluarga (mono, tight, blueline, roman, dark, website↔latin) membatalkan kecocokan. `resolveCapturedFamily`: identik ternormalisasi selalu menang atas kecocokan longgar. |
| `src/dsl/build-stdir.ts` (theme) | `canonicalize`/`canonicalFamily` memakai `resolveCapturedFamily` (bukan `familiesMatch` mentah). |
| `src/compiler/gsap-builder.ts` | `pinType` diteruskan spec → kinetics.json → ScrollTrigger vars. |
| `src/dsl/types.ts`, `src/dsl/schema.json` | field baru `pinType?: 'fixed' \| 'transform'` pada `STDIRScrollTimeline`. |

## 3. Bukti & diagnosis terukur (dari audit read-only baseline `02225c2`)

### 3.1 A1 — tumpukan reveal floema (elem_29/49/59/69/80)
Kelima slide `img` rect `[0,810,1440,1089]` satu induk `elem_28`. STAGE104 lama (kesamaan
rect ±4 px + jumlah frame) menyembunyikan 4/5 (`opacity: 0` di `build-stdir.ts` lama L3168)
karena tidak memeriksa state. Signature paint per sampel berbeda (clip `inset(0%)` vs
`inset(100%)` vs `inset(59.8291%)` pada s yang sama) → bukan duplikat hover-swap.
Pemindaian 24 trace: aturan baru hanya mengubah floema (5 pasangan stack + 1 crossfade
`elem_79/85` tetap crossfade STAGE113) dan shopify `elem_427/428` (crossfade); 95 pasangan
shopify, 9 clerk, 6 polpha, 4 raycast, 1 ottoobjects, 1 howvideo TIDAK berubah (hover-swap
sah). Kontrol: ottoobjects `elem_79/80` (tanpa state) tetap digabung.

### 3.2 B1 — panggung sticky ber-scale sondaven (elem_30)
`position: sticky` 1408×900 di induk 3600 px, `pin=[[0,1467,…],[2445,2608,…]]`, scale
1→0.3 sambil menempel. Detektor trajektori menolak (transform sendiri, <50 state) →
keturunan `elem_31/39/45/48/50` di-pin GSAP masing-masing di dalam wrapper ber-transform;
origin containing-block dihitung dua kali per tingkat (terukur: layout elem_46 +112/+610,
elem_49 +1400/+1856, elem_51/52/34 +16). `nativeStickyEvidence` mempromosikannya
(`{top:0, stickStart:0, stickEnd:2608, room:2700}`); kontrol: induk body 33.203 px dengan
fase kunci 2.608 px (shopify elem_288/291/293) ditolak (ruang ≠ rentang), `stickySupport:'off'`
perilaku lama, sticky tanpa fase kunci tidak dipromosikan. Residual `lm` subtree (elem_50
`lm=(-704,-450)` = −origin panggung) dibuang.
Eksperimen GSAP 3.15 (induk (16,600), pin 'top top' +1000 px, wrapper translateZ(0)):
`fixed` bawaan → x 16 menjadi 32 (origin ganda) DAN pin tidak tertahan (scroll 500 →
y −500); `pinType:'transform'` → x 16, y 0 (benar). Pemindaian kohort: 5 pin, SEMUANYA
hanya di sondaven; 0 pin di 14 trace lain.

### 3.3 B3 — kolisi keluarga font sondaven
`familiesMatch("KTF Metro Blueline","KTF Metro Roman")` = true (token "metro") →
`bodyFamily` salah; 566/600 elemen (tanpa `ff`) dirender dengan metrik glyph salah
("PRIVACY POLICY" 102,90 px vs referensi 118,5 px; layout:elem_591 delta `[−102,2,0,−16,23,1]`).
Aturan baru: 25 kasus unit (Roboto⊄Roboto Mono, Inter⊄Inter Tight, KTF Blueline≠Roman,
Inter Variable≡Inter, InterBold≡Inter, NeueMontreal-Bold≡Regular, dst.) semua benar.
Pemindaian 24 trace: 5 perubahan resolver — sondaven (Blueline benar), garonzi
`NeueMontreal-Regular` (identik menang atas peringkat byte), resend `Commit Mono Website`,
two26 `Mdnichrometest Dark`; 19 trace lain tidak berubah.

### 3.4 S2 — state hantu + plateau runtuh pada nav fixed sondaven (elem_2)
Stop visual 0.25/0.5/0.75 di luar grid coarse 163 px direkam setelah halaman menyentuh
dasar → lompatan ke atas memunculkan nav show-on-scroll-up: `{s:0.25, y:0, v:1}`; dekimasi
80 keyframe meruntuhkan plateau −76 (s 0,39–0,99). Lengan settle mencatat −76 pada ketiga
stop → drift 75,9 px. Pemindaian 24 trace: 3 ketidaksepakatan track-vs-settle, SEMUANYA
sondaven elem_2; 0 di 23 trace lain. Stop tak teramati tidak disentuh (header floema
elem_19: −900 vs −2470 sama-sama di luar viewport).

## 4. Hasil aktual (export ×2 dari trace beku, `runs/stage114/wave1/`)

### 4.1 Target

| Situs | BEFORE (RAW `02225c2`) | AFTER wave1 | det ×2 |
| --- | --- | --- | --- |
| floema | FAIL 62/2/1/1 | **INCOMPLETE 64/0/1/1** | true |
| sondaven | FAIL 22/8/1/0 | **FAIL 30/1/1/0** | true |

Floema per stop: 0.25 FAIL 0,7426 (lift −0,0325) → **PASS 0,8965 (lift +0,5848)**; 0.50 FAIL
0,7077 (lift 0,1306) → **PASS 0,8608 (lift +0,5860)**; 0.75/1.00 identik (0,9598 / 0,9693);
0.00 tetap VACUOUS (0,8469 — menunggu Wave 2). Sondaven: semua 6 layout FAIL → PASS
(`elem_34, elem_46, elem_49, elem_51, elem_52, elem_591`; elem_591 delta tersisa
`[0,2, 0, −0,62, 0]` — sub-piksel), `pin: identity and measured height` FAIL → **PASS**
(drift 0 px, 30 kotak/5 stop); visual 0.00 0,8662 → 0,9390; 1.00 0,9403 → 0,9588; 0.75 tetap
FAIL 0,7161 (lift −0,0011) — menunggu B4 (Wave 3). Spill desktop sondaven 4,7% → **2,9%**
(sisa = trek galeri di dalam kontainer terklip); floema 0,0%. Offline det ×2 PASS semua
viewpor; media 59/59 & 61/61. Durasi export: floema app 65 dtk / verify2 54 dtk; sondaven
68/55 dtk.

### 4.2 Spot-check anchor (trace beku STAGE112B, kode baru)
- garonzi1925: `pass 164/0/0/0 | pass 164/0/0/0` (expect 164/0/0/0), det=true.
- polpharmabiologics: `pass 34/0/0/0 | pass 34/0/0/0` (expect 34/0/0/0), det=true.

### 4.3 Zero-regression ×2 (trace beku yang sama, baseline = `runs/stage113/stage{95,96}/proof.json` ≡ HEAD `02225c2`)

- **stage96**: `visualFullPass 4/4, visualZeroFail 4/4, exportPass 4/4, allDeterministic`;
  `statusDowngrade=[]`, `liftDropsBeyondNoise=[]`. Peningkatan: two26 0,25 0,633→0,7589,
  0,75 0,5013→0,7581; resend 0,25 0,6708→0,6922; linear & 14islands identik.
- **stage95**: `fullPass 6/7, zeroFail 6/7, allDeterministic` (lume-land fail seperti
  baseline); `statusDowngrade=[]`, `liftDropsBeyondNoise=[]`; semua lift identik kecuali
  cuberto 0,50 0,6201→0,6093 (dalam derau).

### 4.4 Suite lokal

- `npx tsc --noEmit` — 0 galat (`runs/stage114/logs/typecheck.log`).
- `npm test` — exit 0 (24 suite; Test 62–66 baru + blok pin-progress baru) —
  `runs/stage114/logs/npm-test.log`.
- `cargo test --release -p stdir-cli` — exit 0 (tidak ada perubahan Rust) —
  `runs/stage114/logs/cargo-test.log`.

### 4.5 Unit test baru gagal di baseline `02225c2` pada level asersi
Runner: `runs/stage114/logs/unit-on-baseline-RUNNER.py` (worktree `/tmp/opencode/s114/baseline-wt`,
blok per blok dinetralkan via no-op assert + shim impor ber-penjaga). Log per blok:
`runs/stage114/logs/unit-on-baseline-*.log`, ringkasan `unit-on-baseline-SUMMARY.txt`.

| Blok | Gagal di baseline pada |
| --- | --- |
| `build-stdir-62-reveal-stack` | `slide berikutnya TIDAK disembunyikan sebagai duplikat` |
| `build-stdir-63-native-sticky` | `sticky natif: position sticky dari bukti CSS + fase kunci` |
| `build-stdir-64-families-match` | `Roboto ≠ Roboto Mono (pembeda sub-keluarga…)` |
| `build-stdir-65-locked-settle` | `track nav pada stop referensi = kotak settle` |
| `build-stdir-66-pin-type` | `applyTransformPinType harus diekspor build-stdir` |
| `pin-progress-pin-type` | `pinType transform diteruskan ke kinetics.json runtime` |
| `build-stdir-62-control`, `build-stdir-63-control` | **LOLOS di baseline** (kontrol) |
| `build-stdir-direct`, `pin-progress-direct` | kegagalan impor/asersi pertama sama dengan varian |

## 5. Audit `freeze()` Floema (inspeksi singkat — bukan probe; `runs/stage114/freeze-audit/`)

Script: `scripts/stage114-freeze-audit.ts` (satu muat, init-script probe identik +
penghitung driver; 8 fase × 2 dtk; dua tangkapan viewport penuh 1 dtk berselang).

- Halaman: Nuxt/Vue + GSAP + Lenis + **Three.js (`__THREE__`)**, 3 `<canvas>`; ketiganya
  dari **3 Web Worker via `transferControlToOffscreen()`** (offscreen=3). Di main thread:
  0 konteks WebGL, 0 draw call pada SEMUA fase; rAF lookup-saat-panggil 103,5/dtk,
  1 Web Animation berjalan.
- `__det.freeze()` (P1) membekukan main thread penuh (rAF 103,5→0/dtk, animasi 1→0),
  TETAPI kanvas tetap berubah: **7,20% piksel viewport per detik** (sim a↔b 0,959; recall
  edge 0,82) — sama dengan `lastStability 0,8858` di lengan referensi. `unfreeze` (P2)
  menghidupkan kembali (rAF 105/dtk).
- Satu-satunya langkah yang menghentikan perubahan: **`Worker.terminate()`** (P5) →
  0,00% berubah, similarity 1,0. P4 (idle/rVFC no-op) tidak cukup; P6–P8 setelah P5 tetap 0.
- Piksel berubah hanya ±7% viewport, tetapi bbox menutupi 94–100% viewport → **masker bbox
  kanvas tidak mungkin dipakai** (mengkonfirmasi koreksi A3 Anda).

**Kesimpulan mekanisme pasti:** driver `elem_21` = **render loop Three.js di dalam Web
Worker (OffscreenCanvas)**, di luar jangkauan scheduler sintetis `__det` (rAF/timer/WAAPI
main thread). Ia tidak bisa di-freeze dari main thread; satu-satunya cara bersih =
menghentikan worker (atau mencegah peluncurannya via init-script sebelum modul halaman).

## 6. Rekomendasi Wave 2 (A3) — untuk persetujuan

Karena driver terbukti **unfreezable dari main thread** (Worker + OffscreenCanvas), perluasan
kontrak masker TIDAK dipakai. Pilihan yang diusulkan (keduanya di sisi probe, generik):

1. **Deteksi + abstain terukur**: bila halaman mendeteksi `OffscreenCanvas` /
   `transferControlToOffscreen` yang dipakai konteks WebGL (init-script probe sudah
   merekamnya), lengan referensi menandai stop itu `settleClass: 'worker-canvas'` dengan
   bukti penghitung; `summarizeSettledFrames` memperlakukannya seperti `ambient` yang sudah
   ada (vacuous jujur, BUKAN unverified ambigu) — perluasan kecil pada kontrak klasifikasi,
   bukan masker piksel. Ambang 0,995 tidak disentuh.
2. **Opsi penghentian worker saat freeze** (lebih kuat, tetap generik): `__det.freeze()`
   juga men-`terminate()` worker yang tercatat saat freeze dan men-spawn ulang saat unfreeze
   tidak dimungkinkan → oleh karena itu worker hanya di-terminate pada lengan referensi
   SETELAH frame diambil (bukan pada halaman utama probe), sehingga determinisme probe
   utama tidak terganggu. Ini yang akan membuat `visual:0.00` benar-benar settled ≥ 0,995.

Rekomendasi saya: **(2) pada lengan referensi saja** (frame diambil, lalu worker dihentikan
sebelum loop stabilitas), dengan (1) sebagai fallback audit bila worker tidak bisa
dihentikan (mis. SharedWorker). Detail implementasi menunggu persetujuan Anda.

## 7. Residual jujur (menuju Wave 2/3)

1. Floema `visual:0.00` masih VACUOUS + `frames settled` UNVERIFIED (0,8858) — terselesaikan
   oleh rekomendasi §6; Wave 2 juga memuat A2 (shot basis = protokol frame stop, tanpa
   duplikat stop-0) dan A4 (opasitas per stop dari lengan bersih).
2. Sondaven `visual:0.75` masih FAIL (lift −0,0011) — akar B4 (11/13 kanvas tanpa raster;
   `elem_379` 960 px > viewport dilewati) + B6 ditunda (label statistik, dampak ±1,3% luma)
   → Wave 3.
3. Sondaven `frames settled` UNVERIFIED di 0.25 (last=1, streak patah; region video
   dikecualikan) — Wave 2: persistensi deret `seen` + investigasi sumber gerak (main thread
   terhenti 4,6 dtk setelah lompatan).
4. Probe sondaven 3498 dtk — Wave 3: B5 (timestamp fase, pre-check geometri sebelum
   `waitForCanvasSettle`, deadline per-poll, anggaran per-target `snapshotDynamicMedia`);
   ±80% waktu settle kanvas terbuang pada target di luar layar.
5. `elem_30__slot` (3508 px) muncul di spec sondaven (perpanjangan masa pin native) —
   perilaku disengaja (slot pin), dipantau pada regresi.
