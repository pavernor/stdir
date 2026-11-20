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

## Status (papan): producer band doordennis jalan; STAGE81 masih ditahan di
**residual eksekutor FrameSwapLayer (canvas gelap konstan 6,55 vs referensi
13–25)** — sesi berikutnya = **diagnosa render, urutan ketat**, bukan survey
baru.

### Urutan diagnosa render (BEKU — jalankan berurutan, hentikan saat akar
ketemu):
1. **Buktikan tekstur hidup di GPU**: dump satu `anchor_0x.png` sebagai
   `<img>` biasa / `Texture` plain TANPA ScreenQuad shader — terang = file
   OK (masalah di shader/quad); gelap = path/load salah.
2. **Isolasi ScreenQuad**: bandingkan `meshBasicMaterial.map` fullscreen
   vs shader custom — periksa colorSpace (sRGB), flipY, premultiplied
   alpha.
3. **Timing**: pastikan swap frame terjadi SEBELUM screenshot proof
   (await texture `image.complete` / `onLoad` + 1 rAF).
4. Ulang `stage81-doordennis-band-proof.mjs` — lolos = lum kandidat
   **mengikuti referensi per stop** (bukan 6,55 datar).

Larangan tetap: longgarkan ambang · ganti kasus · bump 0.2 · kembali ke
creche sebelum residual render tertutup atau dinyatakan batas terukur.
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
