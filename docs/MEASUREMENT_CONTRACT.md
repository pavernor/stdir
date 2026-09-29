# Kontrak Pengukuran — sensor → bridge → representasi → compiler

Status: **Tahap A terimplementasi (observabilitas murni)**; klasifikasi
builder BELUM berubah. Terkait: `docs/STAGE73_CONFIRMATORY_PROTOCOL.md` §8,
`paper/technical_report.tex` (construction rule + syarat kebenaran),
`stdir-v3/pipeline/legacy_bridge.py`, `stdir-v3/extension/content/01-sensor.js`.

## 0. Masalah yang dibuktikan

Informasi mekanisme hilang atau berubah makna antar-tahap. Rantai kehilangan
yang terverifikasi pada 2026-09-30:

| Tahap | Fakta | Lokasi |
|---|---|---|
| Sensor | Computed `position` direkam per-frame (`'static'` difilter noise) | `01-sensor.js` `STYLE_KEYS` |
| Bridge | **Tidak pernah membaca `s.position`** — fakta dibuang | `legacy_bridge.py` loop frame |
| Trace kompak | `CompactStyle` tanpa field position; `p?: 1` biner tanpa distingsi fixed/sticky & tanpa containing block | `src/probe/types.ts` |
| Builder | Menebak ulang mekanisme dari trajektori + guard; guard strict menolak transform transien | `build-stdir.ts` `isFixedElement` |

Akibat terdokumentasi: tombol wits `q0.1.14` — sensor: `position: fixed`
konstan; builder: guard menolak (ada transform transien) → di-emisi `absolute`
→ tersisa sebagai TP kanal anchorFlow. Ini instans dari pola umum: **anchoring
dan animasi-visual tidak dipisahkan**.

## 1. Prinsip

Koordinat/perilaku hanya bermakna dengan empat hal melekat:

1. **nilai** (angka/enum),
2. **frame acuan** eksplisit (viewport / dokumen / containing block / pra-transform),
3. **pemilik** (containing block efektif + scrollport — parent semantik hasil
   pruning belum tentu pemilik koordinat),
4. **tahap transform** (layout pra-transform vs visual pasca-transform; asal
   transform: milik sendiri / warisan / animasi).

Ini perwujudan operasional dari invarian I1–I3 (frame eksplisit; komposisi
tunggal; warisan containing-block) di technical report. Pelanggar M1/M2 adalah
kasus di mana informasi (3) dan (4) hilang dari rantai.

## 2. Kontrak Tahap A — terimplementasi

| Field | Lokasi | Semantik | Produsen |
|---|---|---|---|
| `style.pos` | elemen | Computed `position` non-static pertama teramati (`'static'` tak direkam sensor) | bridge ← sensor |
| `state.ps` | per-state, sparse | Perubahan computed `position` SETELAH frame observasi pertama; `'static'` eksplisit = nilai non-static hilang (reklasifikasi JS) | bridge ← sensor |
| `element.cb` | elemen | Id leluhur containing-block efektif (fixed: leluhur ber-transform; absolute/relative: leluhur ber-position/ber-transform). Id = lolos pruner; q-path mentah = leluhur terprune (konsumen wajib cek keberadaan). Absent = viewport/ICB atau tak direkam | bridge ← sensor P5 |
| `element.sc` | elemen | Leluhur scrollport terdekat (konteks sticky & absolute-dalam-scroller) | bridge ← sensor P5 |
| `node.cb`, `node.sc` | jsonl mentah | q-path leluhur; hanya untuk simpul non-static (payload kecil) | sensor (walk bawa tumpukan leluhur) |

Catatan semantik sticky: computed `position` sticky TIDAK berubah saat elemen
menempel/lepas — perubahan itu ada di rect. `sc` (scrollport) adalah leluhur
operatif untuk sticky; `cb` untuk fixed/absolute.

Verifikasi kewajiban (sudah dijalankan 2026-09-30):

1. **Aditif murni**: `buildSTDIR(trace-lama) ≡ buildSTDIR(trace-baru)` —
   sha256 `root`+`kinetics` identik bit-per-bit (mux-home).
2. `legacy_bridge.py --selftest` lulus; `npm test` hijau (termasuk
   sensor-atomic integrasi Chromium).
3. Skrip bayangan `scripts/position-shadow.ts` — perbandingan fakta sensor vs
   klasifikasi builder TANPA mengubah builder.

Temuan implementasi (pembelajaran kontrak): sensor memancarkan **U+2028/U+2029
mentah di string teks** (valid JSON; mux-home "Staff Software Engineer + ␨…").
`readline` Node memecah baris di U+2028 — konsumen jsonl harus split manual
di `\n` (seperti bridge Python). Terdokumentasi di `position-shadow.ts`.

## 3. Hasil mode bayangan (kohort dev/regresi, 2026-09-30)

Artefak: `runs/stage73/position-shadow.json`. Klasifikasi builder dibangun
ulang dengan default saat ini; fakta sensor dibaca dari jsonl mentah.

| Situs | non-static (sensor) | akar disagree¹ | spec fixed/sticky tanpa dukungan sensor² | switch `ps` |
|---|---|---|---|---|
| mux-home | 492 | 1 | 0 | 0 |
| written-in-the-stars | 714 | 6 | 27 | 9 |
| moremedia-r | 81 | 8 | 7 | 0 |
| wearecollins | 74 | 1 | 1 | 0 |
| foodnia | 235 | 12 | 10 | 0 |
| **total** | **1.596** | **28** | **45** | **9** |

¹ Akar anchoring sensor-fixed/sticky yang di-emisi bukan fixed/sticky.
² Kelas risiko FP: builder mengklaim anchoring tanpa bukti `position`.

Temuan kunci:

1. **q0.1.14 (wits) terkonfirmasi mekanis**: sensor `fixed` konstan (0
   switch), spec `absolute` — guard strict menolak transform transien.
   Kandidat aturan pertama: *anchoring dipisahkan dari animasi-visual*
   (elemen fixed boleh ber-animasi transform; komposisi tepat sekali).
   Validasi wajib sebelum promosi: fixed+fade, fixed+slide, parent
   ber-transform, kontrol parallax non-fixed (jangan buka FP lama).
2. **Inversi akar q0.1.3 (wits)**: sensor: `q0.1.3` fixed; spec: `q0.1.3`
   absolute dan anak-anak `q0.1.3.0–12` justru fixed/sticky tanpa dukungan
   sensor (27 unsupported ada di subtree ini; overlap area M2 q0.1.3.9/.12).
   Hipotesis: guard menolak akar (ber-transform) → klasifikasi turun ke anak.
   `cb` (tahap A) akan memutus ambigu ini secara prinsip: fixed di bawah
   leluhur ber-transform menempel pada leluhur itu, bukan viewport.
3. **Foodnia threshold-pin BUKAN reklasifikasi `position`**: 0 switch pada
   235 simpul non-static. Sumber fase-fase = transform/trigger JS → butuh
   kontrak tahap B/C (transform provenance) untuk dibedakan dari sticky.
4. **9 aktivasi tervalidasi (wits)**: static→`relative` pada fid 58–121 —
   perilaku berubah di tengah scroll; konsisten dengan kebutuhan representasi
   multi-fase (ps menyimpan titik aktivasi terukur).
5. moremedia-r: 8 akar disagree pada 81 non-static — proporsi tertinggi;
   daftar lengkap di artefak JSON siap adjudikasi buta (STAGE73 §4).

## 4. Tahap B/C (rencana, belum diimplementasi)

- **B — semantik frame koordinat**: tandai setiap seri y/x dengan frame
  (dokumen-absolut vs viewportY) eksplisit di metadata per-arm; hari ini
  referensi dan kandidat memakai semantik berbeda dan setiap konsumen wajib
  tahu interpretasinya masing-masing.
- **C — pra/pasca transform + provenance**: pertahankan kotak layout
  pra-transform terpisah dari batas visual pasca-transform; catat asal tiap
  transform (sendiri / warisan / animasi). Kotak pembatas pasca-rotasi tidak
  cukup memulihkan geometri pra-rotasi — informasi harus bertahan sejak
  sensor. Prasyarat untuk menuntaskan shelf (scale/rotate/origin) yang tidak
  diselesaikan `measuredInset` (yang hanya menangani translasi).

## 5. Aturan keputusan untuk perubahan klasifikasi

Tidak ada perubahan perilaku klasifikasi sampai:

1. kandidat aturan (mis. anchoring-vs-animasi §3.1) dibandingkan pada data
   dev berlabel — adjudikasi buta STAGE73 §4, termasuk kontrol parallax;
2. kalibrasi 30 pasang v16 menunjukkan verdict identik untuk perubahan yang
   diklaim netral, atau diff terukur + masuk akal untuk perubahan yang
   diklaim memperbaiki;
3. pembekuan STAGE73 §8 dilakukan SETELAH keputusan ini, agar kohor baru
   menguji aturan final, bukan aturan yang masih bergerak.

## Log

- 2026-09-30 — Tahap A diimplementasikan (bridge `pos`/`ps`/`cb`/`sc`, sensor
  `cb`/`sc` untuk rekaman berikutnya, tipe kompak). Determinisme aditif
  terbukti; mode bayangan kohort penuh dijalankan; hasil di §3.
- 2026-09-30 — **Arm `sensor-anchored` (anchoring-vs-animasi) dijalankan pada
  2 situs regresi** (`vai-heldout --arms sensor`, artefak
  `runs/vai-track/heldout-vai-hold.json`):
  - *mux-home*: paritas EKSAK dengan baseline lock-v14 (geometri 32/1455,
    netNew 17, fidelity 0,960, EPR 0,972, anchorFlow 0) meski akar fixed
    bertukar ke simpul sensor-fixed sejati (q0.1.5.1 → q0.1.5.1.0.0.2) —
    tukar akar netral-geometri, nol FP baru.
  - *wits*: **q0.1.14 teratasi di generator** (absolute→fixed; residual
    anchorFlow 1→0 — kanal tak lagi punya tangkapan = lokasi perbaikan yang
    benar); inversi q0.1.3 terkoreksi (akar fixed, 15 anak absolute);
    geometri 249→233, fidelity 0,988→0,989, EPR 0,977→0,989; sticky Fase G
    tak tersentuh (q0.1.4.0 tetap sticky).
  - Akuntansi coverage baru menyingkap denominator yang selama ini tak
    terlihat: kanal flow hanya mengukur 843/1500 simpul (mux) dan 76/989
    (wits) — mayoritas BUKTI-KURANG (encoding sparse / state kurang). Klaim
    "0 FP" kanal selama ini berlaku pada subpopulasi terukur saja; kini
    terukur eksplisit.
  - BELUM dipromosikan: perlu fixture kontrol eksplisit (fixed+fade,
    fixed+slide, parent-ber-transform, parallax non-fixed) + kalibrasi 30
    pasang, sesuai §5. Sensor-sticky (mux 1, wits 3) belum dikonsumsi.
