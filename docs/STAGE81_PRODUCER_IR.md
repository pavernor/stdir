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

## 4. Di luar cakupan (tetap)

Bump 0.2 · piksel-exact · kamera asli situs · cuberto visual 0,00/0,25 ·
ROUTES zacamil.

## Log

- 2026-11-19 — Kontrak dibekukan sebelum coding (ratifikasi (b): produsen
  IR otomatis; kasus creche-the-tank).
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

## Status (papan): STAGE81 ditahan di batas capture; dibuka lagi hanya
dengan GPU nyata untuk creche, atau kandidat baru yang lolos gerbang
headless (`stage81-gate-survey.mjs` + 3–5 URL scroll-driven tambahan).
Urutan sesi berikutnya: (1) mesin ber-GPU nyata → creche; (2) tanpa GPU →
perluas kandidat via gerbang; (3) honda-armed = lampiran, BUKAN penutup
STAGE81. Jangan: longgarkan scene-ir/0.1 · buka cuberto visual · hitung
honda-armed sebagai "STAGE81 PASS".
- 2026-11-19 — **Iterasi-1 capture: BLOKIR terukur** — situs memakai
  virtual scroller (`maxScroll=1`; window.scrollTo tak berdaya; 4 anchor
  identik lum≈203; 12 glb terinventarisasi ✓). Trace bench2 lama (docH
  3600) membuktikan driver virtual dapat menggerakkan halaman ini. Langkah
  berikutnya: capture memakai mesin scroll-owner probe
  (`calibrateScrollDriver`/lenis-driver) — bukan scrollTo mentah. Status
  capture = partial jujur; kriteria lolos §3 belum teruji.
