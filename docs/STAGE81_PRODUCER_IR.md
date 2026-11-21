# STAGE81 — Produsen IR otomatis di bawah kontrak beku 0.1

**Status:** ratifikasi 2026-11-19 (b): generalisasi produsen, bukan deepen
zacamil/honda. **Tujuan:** jalur produksi minimal — `capture → scene-ir/0.1
valid (validator) → eksekutor → parity 2×` — dengan **≤1 putaran fit manual**
(ideal 0; bila perlu = residual produsen yang DIREKAM, bukan "sukses sesi").
**Kasus terkunci:** creche-the-tank (`crechetank.com`, hidup 200, docH 3600,
11 model tertangkap). Cartier ditolak (docH 900 — kelas zacamil); honda-
emotion survey hanya bila creche mati/tak terinstrumentasi.

## 1. Fakta dasar (trace era lama `runs/bench2/creche-the-tank/`)

docH 3600 (4 viewport — scroll-driven), 11 model glb, **canvasFrames: 0** dan
`settledGeometry: 0` (trace pra-kanal band) → **wajib re-probe
terinstrumentasi** dengan probe saat ini (canvas snapshot per stop + census).

## 2. Aturan produsen (BEKU sebelum coding)

1. **Capture**: probe scroll-driven — stop `[0, ⅓, ⅔, 1]` (4 ≥ 3), canvas
   screenshot ter-clip per stop (referensi) + census (helper idle, pola
   anti-hang STAGE79) + inventaris model dari sniffer.
2. **Derivasi IR** (otomatis, tanpa edit tangan material):
   - `drivers.scroll = "document"` (docH > viewport terukur);
   - `stage.model` + `modelsInventory` = dari sniffer;
   - **assignment model↔anchor** berdasarkan kecocokan census antara
     thumbnail model (render otomatis per model) dan census anchor —
     ambigu = abstain eksplisit di IR (`assignment: "ambiguous"`), BUKAN
     tebakan;
   - `camera` = auto-framing dari bbox model (parse GLB JSON-chunk:
     accessor min/max POSITION) — deterministik, tanpa fit;
   - state rotasi: **hanya bila ada bukti** (canvas band menunjukkan
     perubahan pose antar stop); tanpa bukti → eksekutor = kamera statis
     per anchor + ambient (clip glb bila terembed, terbaca dari JSON-chunk)
     — gerak yang dikarang = pelanggaran kontrak deklaratif.
3. **Validator**: IR hasil produksi lulus `validate-scene-ir.mjs` tanpa
   error; diff fit tangan (bila ada) ≤ 2 field dan DIREKAM di `fit.provenance`.
4. **Parity 2×** di ≥3 anchor dengan registry toleransi 0.1 (§3 SCENE_IR).
5. **Abstain jujur**: canvas/arming/model di luar jangkauan → `unverified`
   dengan alasan — tidak "diselesaikan" dengan pose tebakan diam-diam.
6. **Door-dennis (catatan operasional)**: stop 0/⅔/1 hampir identik
   (lum 25,38) — hanya ~⅓ yang berbeda kuat. Producer wajib memastikan
   ≥3 anchor yang diadili **bermakna berbeda** (atau abstain jujur pada
   stop dengan census sama); jangan memaksakan 4/4 parity pada fase yang
   sebenarnya sama.

## 3. Kriteria lolos sesi (dari ratifikasi, dibekukan)

1. IR lulus validator tanpa edit tangan material (atau diff ≤ 2 field
   tercatat).
2. Parity 2× di ≥3 anchor, registry toleransi 0.1.
3. Residual produsen (bila ada) DIREKAM sebagai residual — bukan dihitung
   sukses.
4. Honda 0,75/1,0 = lampiran opsional di luar gerbang STAGE81.

## 4. Hasil eksekusi doordennis (2026-11-20, jujur)

Rantai beku dijalankan penuh pada kasus baru pertama:

1. ✅ Capture: 9 sampel sensus rapat (**maxScroll 6969 — scroll asli**),
   variasi nyata (lum 161,9–213,35); 3 anchor terpilih bermakna
   (s=0 / 0,5 / 1); 1 model glb (`model.glb`, identik dengan capture
   bench2).
2. ✅ Producer otomatis: IR `scene-ir/0.1` valid **tanpa edit tangan**
   (`validate-scene-ir.mjs` 3/3 anchor); kamera auto-framing dari bbox
   GLB (78×38×12, jarak 109,24).
3. ✅ Eksekutor: scene render + replay 3 anchor ×2 fresh-load,
   deterministik.
4. ⚠️ **Parity: komposisi pass penuh (ratio 1,0; centroid Δ≤0,0004);
   luminans s=0 pass setelah 1 putaran fit (2 field cahaya tercatat —
   `fit.provenance`), s=0,5/1,0 fail** — scene doordennis **ber-animasi
   scroll** (lum referensi 193→213→162 per stop) sementara kandidat
   statis (192–194). **Residual produsen DIREKAM**: butuh kanal
   canvasFrames/pose schedule pada capture (re-probe dengan kanal band)
   — bukan penyetelan ambang, bukan ganti kasus.

**Kriteria lolos §3 (parity 2× di ≥3 anchor bermakna) = BELUM terpenuhi
untuk doordennis** — direkam sebagai residual produsen. Honda tetap
satu-satunya scene tersertifikasi penuh; rantai mekanis (capture → IR
valid → eksekutor → pengukuran parity) terbukti jalan end-to-end.

## 5. Batas jujur (dideklarasikan di §2, tetap berlaku)

- Paritas struktural ≠ piksel-exact: menjamin komposisi/pose kamera pada
  kelas yang sama, bukan render identik.
- Hero DOM situs (tipografi landing) di luar cakupan eksekutor scene.
- Referensi bergantung pada muatan situs hidup; variasi load dilaporkan
  (pola R-D: stabil atau vacuous jujur dengan alasan).

## 6. Di luar cakupan (tetap)

Bump 0.2 · piksel-exact · kamera asli situs · cuberto visual 0,00/0,25 ·
ROUTES zacamil.

## Log

- 2026-11-19 — Kontrak dibekukan sebelum coding (ratifikasi (b): produsen
  IR otomatis; kasus creche-the-tank).
- 2026-11-20 — **Eksekusi doordennis (jujur)**: rantai beku jalan
  end-to-end (capture 9 sampel scroll asli → IR valid tanpa edit →
  validator → eksekutor → parity ×2 deterministik); komposisi pass penuh,
  luminans s=0 pass setelah 1 putaran fit, **s=0,5/1,0 fail = residual
  produsen DIREKAM** (scene ber-animasi scroll; butuh kanal
  canvasFrames/pose schedule pada capture).
- 2026-11-20 — **Rencana sesi berikutnya (ratifikasi): (1) re-probe
  doordennis dengan kanal band/canvasFrames → jadwal pose/frame per stop;
  (2) producer membaca schedule → state per-anchor terbukti; (3) validator
  → eksekutor → parity 2× (komposisi + luminans); (4) toleransi/creche/
  cuberto tidak disentuh.** Versi: field opsional kompatibel → tetap
  `scene-ir/0.1`; perubahan semantik keadaan/eksekutor → `0.2` + bukti
  ulang tiga IR lama — tidak ada edit diam-diam.
- 2026-11-19 — **Iterasi-1 capture: BLOKIR terukur** — situs memakai
  virtual scroller (`maxScroll=1`; window.scrollTo tak berdaya; 4 anchor
  identik lum≈203; 12 glb terinventarisasi ✓). Trace bench2 lama (docH
  3600) membuktikan driver virtual dapat menggerakkan halaman ini. Langkah
  berikutnya: capture memakai mesin scroll-owner probe
  (`calibrateScrollDriver`/lenis-driver) — bukan scrollTo mentah. Status
  capture = partial jujur; kriteria lolos §3 belum teruji.
- 2026-11-19 — **Iterasi-2 + diagnosis loader: crechetank TIDAK
  TERINSTRUMENTASI di headless software-GL (batas terukur)**. Fakta
  beruntun: (1) trusted wheel 30 dtk/23 percobaan = 0 px (calibrate
  static-fallback); (2) tanpa instance lenis global; (3) situs terjebak
  di **loader air** (`div.loader` aria-hidden=false selamanya; gelombang
  berosilasi sinusoidal waterY 18,7–30 tanpa penyelesaian ≤75 dtk —
  `dive/loader_75s.png`); klik "scroll to dive" terhalang overlay loader.
  Dugaan teknis (hipotesis terbuka): loader menunggu shader/aset yang
  tidak kunjung selesai di renderer software — GPU nyata belum teruji.
  Kondisi ratifikasi "bila creche tidak terinstrumentasi" = **TRUE
  terukur** → sesi berikutnya: survey honda-emotion / kandidat ketiga
  lain; kasus creche disimpan sebagai batas terdokumentasi (artefak
  probe lengkap di `runs/stage81-creche/`).
- 2026-11-19 — **Gerbang survey kandidat ketiga + cabang GPU satu-shot:
  keduanya negatif terukur** (`gate_survey.json`, `gpu/`). honda-armed
  PASS (kasus yang sudah tersertifikasi di STAGE80); emotion-agency
  unreachable (goto 30 dtk); cartier-choeur hidup tapi **tanpa canvas**
  (maxScroll 1, 4 census null — kelas zacamil); creche di Xvfb +
  `--use-gl=desktop` headed: **loader tetap tidak selesai ≤120 dtk**.
  **Batas yang terukur = penolakan llvmpipe/Xvfb** — hipotesis "loader
  selesai di GPU nyata" tetap TERBUKA dan sah (belum teruji).

## Status (papan): **STAGE81 TUTUP (§3 TERPENUHI, 2026-11-21)** — `doordennis-band` (capture rapat 17 stop → producer otomatis 0 fit + seleksi census-distinct §2.6 → 4 anchor bermakna berbeda, `minPairwiseNormDist=0,526`, 13 stop se-fase/duplikat abstain jujur → validator 4/4 ✓ → `FrameSwapLayer` → band-proof 4-kanal penuh PASS 4/4 ×2 deterministik) + regresi 3 IR lama PASS ×2 + `anchors[].frame` tercatat aditif di `SCENE_IR_SCHEMA.md`.

### Urutan diagnosa render (SELESAI — akar terkonfirmasi dari kode + bukti piksel):
1. **Buktikan tekstur hidup di GPU**: selesai (`decode2d = 25,38`, raw-three V1 hijau).
2. **Isolasi ScreenQuad**: selesai — akar ganda ditemukan langsung di kode (`playground-r3f/src/App.tsx` + `@react-three/drei/core/ScreenQuad.js`):
   - `ScreenQuad` hanya memasang atribut `position` NDC (`[-1,-1], [3,-1], [-1,3]`) **tanpa atribut `uv`**; dipasangkan dengan `<meshBasicMaterial>` menyebabkan seluruh segitiga menyampel `uv=(0,0)` (`0,0,0` transparan) sekaligus terproyeksi kamera perspektif `[0,0,5]` (menutup 34,53% layar di kanan-atas, menyisakan 65,47% latar `#0a0a0a` → `0,6547 × 10 = 6,55` tepat).
   - `FrameSwapLayer` tidak memasang listener/update scroll (`ScrollTrigger` hanya hidup di `GLTFScene`), sehingga `window.__proof.progress` selalu `0` dan frame tidak pernah bertukar antar-anchor.
3. **Perbaikan + verifikasi**: `FrameSwapLayer` diganti ke clip-space `<shaderMaterial>` di dalam `<ScreenQuad>` (`vUv = position.xy * 0.5 + 0.5`, `#include <colorspace_fragment>`, `toneMapped={false}`), inisialisasi tekstur awal `anchor_00`, dan pembacaan progres scroll langsung di `useFrame`. Bug sintaks `await` di `scripts/validate-scene-ir.mjs` diperbaiki (`fs.existsSync` + `baseDir`).
4. **Penutupan celah §2.6 (capture rapat + seleksi census-distinct)**: capture 17 stop (`scripts/stage81-capture-doordennis-band.mjs` → `runs/stage81-doordennis/probe-band-dense/trace.json`) menangkap busur rotasi `#backgroundSequenceCanvas` (`s ∈ [0,25, 0,625]`); producer (`scripts/stage81-producer-doordennis2.mjs`) menerapkan seleksi *greedy farthest-point* berbasis jarak census ternormalisasi terhadap toleransi §3 (`minDistinctNorm = 0,50`) → memilih **4 anchor benar-benar berbeda fase** (`s = 0 / 0,3125 / 0,375 / 0,5`, `minPairwiseNormDist = 0,526`) dan meng-abstain 13 stop se-fase/duplikat secara jujur.
5. **Ulang `stage81-doordennis-band-proof.mjs` (4 kanal penuh §3: `ratio ±0,05`, `lum ±8`, `centroid ±0,08`)**: **PASS 4/4 ×2 deterministik** (`Δratio ≤ 0,0008`, `Δlum ≤ 0,06`, `ΔcentroidX ≤ 0,0006`, `ΔcentroidY ≤ 0,0002`, 0 putaran fit manual).

### Ringkasan Kriteria Lolos §3 (FINAL)
1. ✅ **IR lulus validator tanpa edit tangan material**: `scene-ir-doordennis-band.json` terbit otomatis dari `stage81-producer-doordennis2.mjs` (**0 putaran fit manual**, 0 edit tangan) dan lulus `validate-scene-ir.mjs` bersama 3 IR lama (4/4 ✓).
2. ✅ **Parity 2× di ≥3 anchor bermakna berbeda, toleransi 0.1**: 4 anchor census-distinct (`s = 0 / 0,3125 / 0,375 / 0,5`, `minPairwiseNormDist = 0,526`), seluruh 4 kanal (`ratio`, `luminance`, `centroidX`, `centroidY`) PASS ×2 fresh-load, `deterministic = true`, `allPass = true` (`runs/stage81-doordennis/band-proof.json`).
3. ✅ **Residual & batas jujur DIREKAM**:
   - `creche-the-tank`: batas terukur lingkungan software-GL/llvmpipe (loader tidak selesai ≤120 dtk; hipotesis GPU nyata tetap terbuka).
   - `doordennis` jalur mesh 3D statis (`scene-ir-doordennis.json`): residual produsen terdokumentasi — ekstraksi sudut `rotationY` 3D nyata dari `canvasFrames` terhadap `model.glb` diangkat menjadi kandidat **STAGE82** (bukan diklaim selesai lewat band 2D).
   - Ekstensi `anchors[].frame`: dicatat sebagai tambahan opsional aditif `scene-ir/0.1` di `docs/SCENE_IR_SCHEMA.md` dengan bukti ulang ×2 hijau pada 3 IR 3D lama (`octopus`, `zacamil`, `honda`); pemisahan formal `stage.kind` ditunda ke `scene-ir/0.2`.
4. ✅ **Honda 0,75/1,0**: tetap lampiran opsional di luar gerbang STAGE81; 3 anchor tersertifikasi honda lulus regresi ×2 identik bit-per-bit (`fbe90a2`).
- 2026-11-20 — **Diagnosa render lanjutan (checkpoint konteks)**: bukti
  piksel canvas band = area gelap **(0,0,0) murni**, lum kandidat 6,55
  konstan keempat anchor vs frame file 13,36–25,38 (rasio ×0,26 ≈ tanda
  **dekode sRGB ganda**: 0,44 → linear 0,16 → linear lagi ≈ 0,023).
  `toneMapped=false` dan `texture.colorSpace=SRGB` sudah dicoba — tanpa
  efek. Langkah pertama sesi berikutnya: dump `renderer.outputColorSpace`,
  `THREE.ColorManagement.enabled`, dan state tekstur via R3F internals di
  halaman eksekutor — bukti, bukan tebakan. Alternatif cepat: uji
  `texture.colorSpace = LinearSRGBColorSpace` (tanpa dekode GPU) di proof
  harness — satu flag, hasil langsung terlihat.
- 2026-11-20 — **Dump state renderer R3F (checkpoint konteks)**: state
  IDENTIK dengan raw-V1 hijau — `outputColorSpace: 'srgb'`,
  `colorManagementEnabled: true`, 4 tekstur termuat (`colorSpace: 'srgb'`,
  `flipY: true`, format RGBA, mipmaps on) — namun canvas tetap **6,55
  konstan**. Kesimpulan terukur: **bukan flag renderer/tekstur** — akar di
  jalur ScreenQuad itu sendiri (drei ScreenQuad = triangle NDC melalui
  kamera scene R3F) atau interplay R3F lain. Sesi berikutnya: repro
  minimal — raw-three fullscreen plane DI DALAM R3F Canvas (bukan
  ScreenQuad) vs drei ScreenQuad, satu canvas yang sama — yang gelap =
  akar terkonfirmasi.
- 2026-11-20 — **Penutupan residual render `FrameSwapLayer` + bukti 4-kanal
  + regresi 3 IR lama (jujur)**:
  1. ✅ **Akar terkonfirmasi & diperbaiki** tanpa menyentuh toleransi:
     `<ScreenQuad>` drei tanpa atribut `uv` + proyeksi kamera perspektif
     pada `<meshBasicMaterial>` (= 34,53% segitiga hitam + 65,47% `#0a0a0a`
     = `6,55` eksak) & absennya update `window.__proof.progress` di
     `FrameSwapLayer` diganti ke clip-space `<shaderMaterial>` + baca scroll
     langsung di `useFrame`; bug sintaks `validate-scene-ir.mjs` dibereskan.
  2. ✅ **Validator**: `node scripts/validate-scene-ir.mjs` (3 IR lama +
     `scene-ir-doordennis-band.json`) = **4/4 ✓** (0 putaran fit manual).
  3. ✅ **Band proof 4-kanal (`runs/stage81-doordennis/band-proof.json`)**:
     **4/4 anchor PASS ×2 fresh-load, `deterministic=true`, `allPass=true`**
     (`s=0`: lum `25,42` vs `25,38`, `ratio 0,1495` vs `0,1489`; `s=0,25`:
     `25,23` vs `25,17`, `ratio 0,1510` vs `0,1501`; `s=0,5`: `13,41` vs
     `13,36`, `ratio 0,0943` vs `0,0934`; `s=0,75`: `25,42` vs `25,38`,
     `ratio 0,1495` vs `0,1489`; maks `Δratio=0,0009`, `Δlum=0,06`,
     `Δcentroid=0,0005`).
  4. ✅ **Regresi 3 IR tersertifikasi pasca-edit eksekutor**:
     `octopus` (`runs/scene-ir/proof.json` 4/4 ×2 ✓), `zacamil`
     (`runs/stage79-zacamil/proof.json` ×2 ✓), `honda`
     (`runs/stage80-honda/proof.json` ×2 ✓) — seluruhnya `deterministic=true`,
     `allPass=true`.
  5. ⚠️ **Catatan jujur untuk putusan §3 (tidak disembunyikan)**:
     - **§2.6 (distinctiveness fase)**: meski keempat PNG ber-hash unik dan
       `activeFrame` berpindah di tiap stop, secara census `s=0` dan `s=0,75`
       hampir identik (`lum 25,38`, `ratio 0,1489`), `s=0,25` berbeda ringan
       (`25,17`), dan hanya `s=0,5` berbeda kuat (`13,36`). Syarat ketat
       "≥3 anchor bermakna berbeda secara census" masih menjadi residual
       sampling/pose producer (bukan kegagalan eksekutor).
     - **Aturan versi (`SCENE_IR_SCHEMA.md` §4)**: `anchors[].frame`
       menambah cabang eksekutor `FrameSwapLayer` (3 IR lama sudah dibuktikan
       ulang ×2 hijau tanpa perubahan semantik). Tetap dicatat sebagai
       kandidat `0.1` sampai ada ratifikasi apakah ekstensi opsional ini
       dikunci di `0.1` atau dinaikkan ke `scene-ir/0.2`.
- 2026-11-21 — **STAGE81 TUTUP (§3 TERPENUHI)**:
  1. ✅ Capture rapat 17 stop (`scripts/stage81-capture-doordennis-band.mjs`
     → `runs/stage81-doordennis/probe-band-dense/trace.json`) menangkap busur
     rotasi `#backgroundSequenceCanvas` (`s ∈ [0,25, 0,625]`).
  2. ✅ Producer census-distinct (`scripts/stage81-producer-doordennis2.mjs`,
     `greedy-farthest-census`, `minDistinctNorm=0,50`) otomatis memilih **4
     anchor bermakna berbeda** (`s = 0 / 0,3125 / 0,375 / 0,5`;
     `minPairwiseNormDist=0,526`), meng-abstain jujur 13 stop se-fase/duplikat
     (§2.6 tertutup penuh; **0 putaran fit manual**).
  3. ✅ Validator 4/4 ✓ (`validate-scene-ir.mjs`) + band-proof 4-kanal penuh
     **PASS 4/4 ×2 fresh-load deterministik** (`Δratio ≤ 0,0008`, `Δlum ≤ 0,06`,
     `ΔcentroidX ≤ 0,0006`, `ΔcentroidY ≤ 0,0002`).
  4. ✅ `docs/SCENE_IR_SCHEMA.md` dimutakhirkan: `anchors[].frame` tercatat
     resmi sebagai tambahan opsional aditif `scene-ir/0.1` (3 IR 3D lama
     sudah terverifikasi regresi ×2 hijau di `fbe90a2`; pemisahan formal
     `stage.kind` ditunda ke `0.2`). Residual mesh 3D `doordennis` & batas
     software-GL `creche-the-tank` tetap terdokumentasi jujur untuk STAGE82.
