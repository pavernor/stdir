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

## 6. Deret frame-jangkar (temuan kontrol, 2026-09-30)

Fixture kontrol `fixtures/vai/d-anchor-controls{,-broken}.html` menemukan
konflasi definisional di kanal anchor-flow: `referenceViewportSeries` semula
mengukur posisi **visual** (termasuk translasi-sendiri), sehingga elemen fixed
dengan entrance-slide 90 px terbaca "tidak stabil viewport" → tidak relevan.
Prinsip §1 (anchoring ≠ animasi-visual) kini diterapkan di KEDUA sisi:

- referensi: deret jangkar = visual − translasi-sendiri (fixed top:96 +
  slide-in → span jangkar 0, span visual 90);
- kandidat: rekonstruksi flow divalidasi pada frame jangkar (kandidat rusak
  yang animasinya tetap berjalan tidak lagi "tak terukur").

**Kalibrasi-delta (disyaratkan validator #3): identik penuh** — 6 arm fixture
+ pasangan d-c-flow + 4 pasangan situs (mux/wits × sticky/sensor): verdict,
hits, relevansi, dan tier BUKTI-KURANG tidak berubah satu pun. Kontrol slide
menjadi relevan+terukur+hit tanpa efek samping pada keputusan beku.

## 7. Kriteria kontrol "terukur dan benar" (validator #2) — hasil 13/13

| Kontrol | Hasil |
|---|---|
| fixed + fade (rusak) | RELEVAN + TERUKUR + HIT ✓ |
| fixed + slide (rusak) | RELEVAN + TERUKUR + HIT ✓ (butuh §6) |
| fixed dalam leluhur ber-transform | TIDAK-RELEVAN DITENTUKAN ✓; `cb=q0.1.2` TEREKAM sensor P5 di rantai rekaman nyata ✓; tidak dipromosi viewport-fixed di default & arm ✓ |
| parallax non-fixed | TIDAK-RELEVAN DITENTUKAN ✓; tidak fixed di default & arm ✓ |
| spec default | fade fixed ✓; slide TIDAK fixed (celah guard strict, terdokumentasi) |
| arm sensor-anchored | fade DAN slide fixed ✓; parallax/parentT tetap tidak ✓ |

Celah yang masih terbuka (ditemukan fixture-d, empat-tingkat): kandidat yang
**benar-benar pinned** menghasilkan encoding sparse (<4 state) → kanal tidak
bisa mengonfirmasi kebenaran (arm rootonly-pretx fixture: relevan 8, terukur
0, BK 8). Marker `p:1` probe adalah kandidat bukti yang belum dikonsumsi —
**keputusan kontrak wajib sebelum pembekuan**: apakah `p:1` dihitung sebagai
bukti terukur-anchored (dengan validasi FP/FN-nya), atau cakupan kanal
dideklarasikan terbatas pada deteksi pelanggaran.

## 8. Rekonsiliasi sensor-sticky (validator #4) — tuntas, tanpa FN

Artefak: `runs/stage73/sticky-reconcile.json` (R1–R4: pruning, akar-terluar,
fase-kunci-teramati, pengecualian detektor):

- wits 3 (sensor) vs 2 (spec): q0.1.4.0/q0.1.4.1 RECONCILED-detected;
  q0.1.4.5 RECONCILED-inert (run-stabil terpanjang 0,238 < 0,3 — properti
  sticky ada, tak pernah mengunci dalam rentang; detektor benar).
- mux 1 vs 0: q0.1.5.1 OPEN-equivalence — mengunci sepanjang rentang
  (run=1,0), spec meng-emisi `fixed` → identik dalam observasi; berbeda
  hanya di luar rentang. Bukan FN dalam domain klaim.

Kesimpulan: selisih TIDAK menghasilkan false-negative; keputusan tidak
mengonsumsi sensor-sticky sebagai default tetap sahih (kini dengan bukti).

## 9. Validasi marker `p:1` dan pemisahan klaim/bukti `pv` (2026-09-30)

Keputusan pembekuan §8.4 menunggu bukti FP/FN marker. Rancangan: ground
truth by construction — pasangan-diri fixture (`d-pval.html` = d.html
terinstrumentasi; `d-anchor-controls.html`) + kandidat rusak (anchor
dilepas) + situs nyata. Artefak:
`runs/stage73/p-marker-validation.json`.

**Temuan instrumen:** `p:1` menyatukan tiga detektor (CSS `position:fixed`;
sticky menempel di offset; stabil-viewport melintasi lompatan scroll ≥ 40px).
Kelas FP-nya pasti: elemen `fixed`-CSS di dalam leluhur ber-transform
menempel LEluhur (ikut dokumen) tetapi `p:1` menyala — marker mengklaim
fixedness CSS, bukan anchoredness viewport.

**Pemisahan (implementasi):** `state.pv = 1` = verifikasi PERILAKU
(stabil-viewport lintas lompatan / sticky menempel); `p` tetap klaim.
Probe: `scroll-sampler.ts` (sticky-stuck → pv) + `extractor.ts` (traj → pv).

| Ground truth (fixture) | p | pv | hasil |
|---|---|---|---|
| 8 anchored (fixed polos, +transform konstan, +fade, +slide, anak transitif) | 8/8 | **8/8** | TP, FN 0 |
| 10 not-anchored (3 pasang anchor dilepas, parallax, flow) | 0/10 | 0/10 | TN, FP perilaku 0 |
| 2 fixed-CSS-dalam-leluhur-ber-transform | 2/2 | **0/2** | FP-klaim; pv bersih |

**Rekomendasi (SUPERSEDED oleh §10–§11 — dibaca sebagai historikal)**: saat
§9 ditulis, rekomendasinya konsumsi `pv` langsung. Putusan validator
mempersempitnya: kelas FP tidak lagi muncul **pada fixture yang diuji** (bukan
jaminan atas variasi kelas), dan bukti lokal ≠ benar sepanjang rentang.
Konsumsi final diatur §11 (konsumen + drift kumulatif + cakupan gabungan).

Angka dampak (situs nyata, jejak LAMA tanpa pv — perlu reprobe): 64/66
(mux/sticky), 322/342 (wits/sticky), 303/342 (wits/sensor) simpul relevan
**ber-klaim p**; 222 di antaranya berada dalam akar geometri tergeser.
Interpretasi yang sahih (dikoreksi §10): mereka ber-KLAIM dalam akar dengan
pelanggaran geometri — bukan "terverifikasi anchored tapi salah posisi" —
status definitif menunggu reprobe pv; dan bukti anchoring tidak pernah
menghapus temuan geometri (dua kanal, dua properti).

## 10. Semantik temporal bukti anchoring — `pvc`/`pfc` (putusan validator 2026-09-30)

Putusan: pemisahan p/pv **disetujui untuk kalibrasi pra-beku**; pembekuan
final dan klaim "konfirmasi-kebenaran tuntas" **belum**. Frasa yang sahih:
"kelas FP tersebut tidak lagi muncul pada fixture yang diuji".

Prinsip yang dikunci: **bukti anchoring lokal ≠ kesimpulan benar sepanjang
rentang evaluasi.** Implementasi:

1. `pv` per-state = verifikasi perilaku pada pengamatan tertentu (frame
   jangkar stabil ≤ 2 px melintasi lompatan scroll ≥ 40 px). Bukti TITIK.
2. `pvc` = interval terverifikasi (digabung; dihitung dari seri MENTAH
   pra-decimation). `pfc` = interval bukti bertentangan (posisi jangkar
   bergeser ≥ max(8 px, 0,5×Δscroll) — konsisten ikut dokumen).
3. **Aturan clean (mengikat konsumsi, langkah 3)**: simpul relevan menjadi
   terukur-benar hanya bila (a) cakupan `pvc` ≥ ambang proporsional jendela
   klaim referensi, DAN (b) `pfc` kosong pada jendela itu. `pfc` hadir →
   bukan clean — satu `pv` tidak boleh menutup kehilangan anchor di bagian
   lain. Aturan ambang dibekukan bersama protokol.
4. Jalur sticky sesaat: sampler hanya menghasilkan KLAIM (`p`); verifikasi
   EKSKLUSIF dari interval lintas lompatan (extractor).
5. Verifikasi memakai FRAME JANGKAR (viewportY − translasi-sendiri) —
   konsisten dengan deret jangkar kanal; animasi entrance pada fixed tidak
   memutus verifikasi (pembeda 3).
6. Batas observabilitas (terdokumentasi dari pembeda): bukti bertentangan
   hanya teramati selama elemen terlihat; pelepasan yang melempar elemen keluar
   viewport menghasilkan BUKTI-KURANG, bukan clean.

**Kasus pembeda** (`fixtures/vai/d-pv-discriminators.html`,
`runs/stage73/p-marker-validation.json` → `discriminators`), 4/4 lulus:

| Pembeda | Hasil | Makna |
|---|---|---|
| pinned-lalu-jatuh (fixed → ikut dokumen dari posisinya, tengah rentang) | pvc 0,333 + **pfc 0,134** | bukti lokal TIDAK clean-kan seluruh rentang; kontradiksi tercatat |
| sticky berimpit sesaat | klaim p menyala, pvc 0,066 | kebetulan sesaat = klaim; bukti interval proporsional stick nyata, tak pernah penuh |
| fixed + entrance slide | pvc 1,000 termasuk fase animasi | frame jangkar = konsisten dengan kanal |
| flow copy | pvc 0, pfc 0,25 (batas jendela terlihat) | negatif bersih + batas observabilitas tercatat |

Interpretasi 222 simpul wits (dikoreksi validator): mereka **ber-klaim p**
dalam akar dengan pelanggaran geometri — BUKAN "terverifikasi anchored tapi
salah posisi" sampai reprobe pv; dan bukti anchoring tidak pernah boleh
menghapus temuan geometri (dua kanal, dua properti).

## 11. Konsumen bukti — drift kumulatif, cakupan gabungan, kalibrasi transisi (2026-09-30)

Konsekuensi matematis (validator): merger interval menghapus hitungan
lompatan — 60 lompatan × 40 px dengan pergeseran jangkar 2 px/lompatan
menghasilkan pvc penuh + pfc kosong, padahal drift total 120 px. Kestabilan
per-langkah ≠ kestabilan jendela. Penanganan:

1. **Format bukti**: `pvc` = `[a, b, driftNetPx]` — drift neto per span
   tergabung, dihitung dari seri mentah pra-decimation.
2. **Konsumen** `confirmAnchorEvidence(window, candidate)` — urutan keputusan
   mengikat: (i) pfc ∩ jendela → `contradicted` (bukti bertentangan sah tidak
   boleh ditimpa clean); (ii) cakupan = |jendela ∩ ∪pvc| / |jendela|
   (**gabungan interval**, bukan jumlah sampel / titik-awal-ke-akhir;
   kandidat yang menghilang tidak memperpendek denominator — jendela klaim
   dari referensi); (iii) drift kumulatif = Σ drift-neto proporsional ∩
   jendela ≤ 8 px; (iv) `confirmed` ⇔ tanpa kontradiksi ∧ cakupan ≥ 0,95 ∧
   drift ≤ 8. Ambang (<1 ⇒ klaim menyebut batas cakupannya) dibekukan
   bersama protokol. Ketiadaan pfc ≠ bukti; bagian tanpa bukti tetap
   ketidakpastian; konfirmasi TIDAK menambah violation (verdict invariant
   by construction).
3. **Integrasi kanal**: konfirmasi hanya dipanggil saat deret kandidat tak
   terukur (BUKTI-KURANG) — jalur terukur/hit tidak tersentuh.

### Kalibrasi transisi (langkah 3 — TRACE REPROBE YANG SAMA; fixture + situs)

`runs/stage73/anchor-confirm-calibration.json`; konsumen lama
(`confirm:false`) vs baru (`confirm:true`) pada trace hasil reprobe penuh
(7 arm fixture + d-c-flow + controls-broken + 4 pasangan situs mux/wits ×
sticky/sensor, extractor ber-drift):

| Pasangan | relevan | terukur lama→baru | confirmed | BK lama→baru | kontradiksi | hit lama→baru |
|---|---|---|---|---|---|---|
| fixture ×7 (benar) | 8 | 0→8 | 8 | 8→0 | 0 | 0→0 |
| d-c-flow (rusak) | 8 | 8→8 | 0 | 0→0 | 0 | **8→8** |
| controls-broken | 8 | 3→3 | 0 | 5→5 | 0 | **3→3** |
| mux/sticky | 66 | 0→64 | 64 | 66→2 | 0 | 0 |
| mux/sensor | 66 | 0→17 | 17 | 66→49 | **44** | 0 |
| wits/sticky | 342 | 1→318 | 317 | 341→24 | 4 | **1→1** (q0.1.14 tetap) |
| wits/sensor | 342 | 0→302 | 302 | 342→40 | 0 | 0 |

Transisi agregat: **756 insufficient→confirmed-clean (dengan bukti pvc:
cakupan gabungan + drift tercatat)**, **48 insufficient→contradicted**
(bukti bertentangan tercatat — tidak menjadi clean), **0** untuk
BK→hit / clean→BK / hit→clean (by design DAN terverifikasi: tidak ada hit
yang tertutup aturan baru; q0.1.14 tetap hit di arm sticky).

Temuan audit (langkah 4 — bahan, bukan kesimpulan): 44 kontradiksi di
mux/sensor terkonsentrasi pada subtree akar-yang-bertukar (q0.1.5.1) —
elemen relevan-referensi dengan bukti flow pada kandidat arm-sensor, PADA
SAAT geometri identik (32/1455). Dua hipotesis yang harus dipisahkan
adjudikasi buta: anchor-benar-benar jatuh tanpa perpindahan kotak, atau
salah akar pohon. Konsumen tidak menutupinya — semuanya tercatat
`contradicted`, bukan clean.

## 12. Tiga celah validitas + penutupannya (putusan validator 2026-09-30)

Validator menolak status "langkah-3 tuntas" atas tiga celah konkret. Angka
756 confirmed-clean diperlakukan sebagai **hasil instrumen sementara** sampai
ketiganya ditutup. Penutupan (implementasi + bukti):

### Celah 1 — drift neto menyembunyikan gerak pergi–kembali

Bukti lama menyimpan |akhir − awal| per span: gerak 100→220→100 (tiap langkah
≤2px) menghasilkan neto 0; dua span datar di level berbeda masing-masing
neto 0 — jumlahnya tanpa acuan bersama. **Perbaikan**: `pvc` kini
`[y0, y1, anchorMin, anchorMax]` — RENTANG posisi jangkar (min–maks) per span
terhadap acuan bersama; konsumen menghitung rentang GLOBAL lintas span
beririsan (maks maks − min min). Pembagian drift proporsional DIHAPUS: setiap
span beririsan dikenai rentang penuhnya — konservatif by construction
(pergeseran bisa terkonsentrasi di bagian irisan). Bukti rantai penuh
produsen→konsumen: pembeda `#go-return` (simpangan 9px, neto ≈0) dan
`#level-jump` (dua level datar, rentang global 120px) — produsen
mempertahankan rentang, konsumen menolak (Test 7 i–vii; fixture 6/6).

### Celah 2 — normalisasi scroll referensi vs kandidat berbeda

Bridge referensi menulis s = y/docHeight; probe kandidat menulis s =
y/maxScroll — ujung scroll 5000px/viewport 900 → 0,82 vs 1,00. Membandingkan
langsung dapat mengeluarkan ekor kandidat dari jendela klaim. **Perbaikan**:
KOORDINAT KANONIK = piksel scroll aktual (actualY) — jendela klaim referensi
dari state.y px; bukti interval kandidat dalam actualY px. Paritas P0
lingkungan tidak menyamakan normalisasi; px menyamakannya secara definisi.
Kalibrasi ulang: transisi identik pada kohort ini (bukti kohort menutup
jendela penuh atau gagal awal — mismatch hanya menggigit pada bukti parsial
di ujung; pembeda + Test 7 membuktikan semantik px benar).

### Celah 3 — prioritas kontradiksi belum universal

Jalur deret terkompresi (≥4 state) bisa menghasilkan clean tanpa memeriksa
pfc — kontrak "kontradiksi sah tidak tertimpa clean" hanya berlaku di
konsumen konfirmasi. **Perbaikan**: guard pada SEMUA keputusan clean kanal —
saat deret mengatakan clean DAN bukti interval ada: pfc ∩ jendela →
`contradicted`; rentang global > 8px → clean dicabut
(`candidateEvidenceDeviation`). Delegated (domain cabang-1, di mana posisi
jangkar memang mengikuti dokumen) dan hit tidak disentuh. Trace tanpa bukti
(lama): keputusan deret berlaku apa adanya. **Test 8**: deret tampak-anchored
+ rentang bukti 24px → clean dicabut; bukti konsisten → clean tetap; pfc →
clean diblokir.

### Kalibrasi ulang (13 pasang konsumer; inventaris direkonsiliasi)

Transisi identik dengan pra-perbaikan pada kohort: 756 BUKTI-KURANG→
confirmed-clean, 48 → contradicted, 0 hit→clean / BK→hit; **0 clean→BK** —
karena pada kohort ini tidak ada clean-terukur jalur-deret di antara simpul
relevan (semua clean berasal dari konfirmasi bukti; guard diuji Test 8).
Perbaikan koordinat px tidak mengubah angka kohort ini (bukti menutup jendela
penuh atau gagal jauh dari ambang) — namun makna 0,95 kini SAH di kedua sisi.

Inventaris (direkonsiliasi sesuai validator): **kalibrasi konsumen = 13
pasang** (7 arm fixture + 2 pasangan rusak + 4 situs) — BERBEDA dari
**kalibrasi gate v16 = 30 pasang** (Fase E). Keduanya tercatat eksplisit di
`runs/stage73/anchor-confirm-calibration.json` → `inventory`.

## 13. Audit independen langkah-4 (2026-09-30; snapshot ac1a4cf)

Rancangan (`scripts/stage73-audit.ts`, empat fase terpisah + commit antar-fase):
freeze (snapshot + aturan label praregistrasi) → sample (stratifikasi-seed
20260930, ditetapkan sebelum penilaian: A=44 klaster, B=32 confirmed, C=4 BK)
→ **adjudicate buta** (browser + jalur ukur mandiri — TIDAK mengimpor
src/probe|src/eval; label tanpa field instrumen; label dikunci via commit)
→ reveal (gabung keluaran instrumen).

**Dua amandemen protokol pra/pasca-reveal (terdokumentasi di
adjudication.json)**: (1) keterukuran tanpa syarat irisan viewport — elemen
yang mengalir keluar viewport tetap terukur; tanpa ini sinyal "ikut dokumen"
justru berabstensi. (2) **SETTLE** (2×rAF + 80ms) sebelum mengukur — pinning
JS/rAF belum bereaksi pada frame scrollTo yang sama; terbukti dari pinT
fixture (ground-truth-by-construction, geometri [0,0]): tanpa settle,
pengamat sendiri menghasilkan 7 "konfirmasi palsu" artefak. Kedua amandemen
beralasan mekanis independen dari keluaran instrumen.

### Hasil (80 kasus; label L1=36, L2=44, L3=0)

| Kesesuaian | Jumlah | Makna |
|---|---|---|
| SESUAI — deteksi berhasil | **44** | klaster-44 mux/sensor: blind L2 semua → **ANCHORING-JATUH terkonfirmasi**; bukti pfc instrumen tervalidasi |
| SESUAI — konfirmasi | **32** | confirmed-clean → blind L1 semua (termasuk pinT/pinP fixture pasca-settle) |
| KONFIRMASI-PALSU | **0** (pra-amandemen-2: 7, semuanya artefak settle) | — |
| BUKTI-MENYALAH | **4 baris = 2 elemen** (sampling duplikat tercatat) | q0.1.6 & q0.1.6.1.0 wits/sticky: blind L1 (rentang 1,4px), instrumen contradicted |

### Analisis akar 2 elemen bukti-menyalah

Bukti: `pfc=[[0,121]]` + pvc menutup [121..7125] rentang ~1px. Kontradiksi
HANYA di kepala jendela (~2% rentang) → **transien inisialisasi**: GSAP
menerapkan pin saat refresh-scroll pertama; sampel probe pada scroll-0
terbaca pra-pin. Pengamat yang settle sejak scroll-0 melihat keadaan tunak.
(Buktinya geometri terpisah [0,86] — elemen memang bergeser 86px, domain
kanal geometri, sesuai prinsip dua-properti.) **Perbaikan pra-beku**:
probe melakukan init-nudge (dispatch scroll + settle sebelum sampel pertama)
→ reprobe pasangan terdampak → re-audit 2 elemen. Bukan penyetelan ambang.

### Putusan klaster-44

**ANCHORING-JATUH**: mayoritas klaster (44/44) tidak-sesuai secara independen
→ instrumen didukung; **sensor arm menunjukkan regresi nyata; promosi
ditahan** (status arm opt-in tetap; klaim batas generator dicatat).

### Hasil v2 (104 kasus; label DIKOMIT sebelum reveal; kontrol positif 4/4 SAH)

| Kesesuaian | Jumlah | Makna |
|---|---|---|
| SESUAI — deteksi berhasil | 47 | termasuk klaster-44 (ANCHORING-JATUH terkonfirmasi ulang) |
| SESUAI — konfirmasi | 31 | confirmed-clean → blind L1 |
| SESUAI — ketidakpastian beralasan | 10 | L4 korespondensi (subtree terprune; instrumen juga abstain) |
| **KONTROL-POSITIF SAH** | **4** | d-c-flow rusak TETAP terdeteksi di bawah protokol kesiapan — kesiapan tidak membutakan deteksi |
| KONFIRMASI-PALSU | **1** | wits/sticky q0.1.12.0 — reproduksibel 3× fresh-load (rentang 12,7px; drift 635→623) |
| BIAYA-ABSTENSI blind-L2 | **3** | keturunan dalam akar-bertukar mux/sensor, rentang 46.552px — kerusakan NYATA tak teramati instrumen (bukti absen) — biaya abstensi terdokumentasi |
| BIAYA-ABSTENSI blind-L1 | 8 | abstensi jinak |

### Akar terpadu kedua ketidaksesuaian (reproduksibel)

- q0.1.12.0: pvc probe = [121..7125] rentang 622–623 (sesuai nilai akhir
  audit); drift 12,7px terjadi SEMUANYA di **kepala [0,121]** — celah 3,4%
  di bawah toleransi cakupan 5% → drift bersembunyi di bagian tanpa bukti.
- q0.1.6 (dev-run): pfc = [0,121] — **kepala yang sama**.
- Kesimpulan: segmen kepala [0,~121px] direkam probe PRA-SIAP (transien
  inisialisasi). Solusi produsen = init-nudge probe (dispatch scroll + settle
  sebelum sampel pertama) — didukung DUA temuan audit independen yang
  reproduksibel. Fase kesiapan kini terdefinisi (snapshot-v2): klaim yang
  diukur = keadaan siap; referensi/probe/pengamat harus sepadan.

### Sisa pra-beku (satu klaster pekerjaan)

1. init-nudge probe → reprobe pasangan terdampak (minimal wits/sticky;
   idealmente seluruh 13 pasang) → kalibrasi-delta;
2. re-audit q0.1.6 (diharapkan bukan-contradicted) + q0.1.12.0 (bukti kepala
   kini terekam) dari fresh-load sepadan;
3. 3 biaya-abstensi = kerusakan generator (konsisten putusan klaster-44,
   arm sensor); evaluator abstain jujur — dicatat sebagai batas observabilitas,
   bukan kesalahan klasifikasi.

### Penutupan §13 (putusan validator audit-v2) — SELESAI 2026-09-30

1. **Eksperimen kesiapan praregistrasi** (`readiness-experiment.json`): drift
   kepala q0.1.12.0 (12,6px) & q0.1.6 (86,2px) IDENTIK dengan/tanpa kesiapan
   pada fresh-load, 2 run — aturan R1: pergeseran = **perilaku nyata halaman**;
   penjelasan "pra-siap" DITOLAK; init-nudge produsen tidak diperlukan.
   (q0.1.6 dev-run-L1 1,4px terbukti artefak halaman-hangat.)
2. **Celah dead-zone ditutup** (kontrak §13): produsen mengemit `pvo` — SEMUA
   interval terukur dengan rentang jangkar (pergeseran 2–60px pada lompatan
   121px kini terekam); konsumen menghitung deviasi dari SELURUH sampel
   terukur (deviasi dicek SEBELUM coverage — pergeseran terukur tak bisa
   dihapus toleransi); bagian tak teramati tetap ketidakpastian. Test 9 =
   regresi q0.1.12.0 melalui produsen→konsumen.
3. **Reprobe penuh + kalibrasi ulang 13 pasang** (produsen berubah): 756→746
   confirmed; **10–13 konfirmasi dicabut** di wits/sticky (semua berprofil
   sama: pvo-deviation 13px atau 86px di kepala, pvc-coverage 0,975);
   q0.1.6 tetap contradicted; kontrol rusak & hit & fixture utuh.
4. **Re-audit v3 tertarget** (11 kasus; label DIKOMIT pra-reveal 80a8b22):
   **5 pencabutan teradjudikasi independen** (q0.1.12.0/.1/.3/.4/.5 — semua
   blind-L2 rentang ~13px), 2 contradicted tervalidasi (q0.1.6, q0.1.6.1.0),
   2 kanari confirmed (L1), kontrol positif 2/2 SAH. Rekonsiliasi eksplisit
   (reveal-v3.json): 13 profil = 3 sudah-contradicted (diblokir pfc, BUKAN
   pencabutan) + 10 dicabut-neto; teradjudikasi = 5. Test 9 = REGRESI
   KONSUMEN (pvo literal); bukti rantai produksi = reprobe terpisah.
5. **Guard pvo-saja** (putusan validator final): pemicu pemeriksaan bukti
   jalur clean kini mencakup pvo — dead-zone (pvc & pfc kosong, pvo
   deviation >8px) tidak lagi memperoleh clean lewat aturan gerak
   sub-ambang. Verifikasi LEVEL KANAL (Test 10, diagnoseAnchorFlow): clean
   dicabut; bukti konsisten → clean tetap; trace lama → fallback §12.
   Kalibrasi ulang trace-reprobe-sama: transisi IDENTIK (746/48) — nol
   instance tambahan pada kohort (perbaikan preventif, terverifikasi unit).

### Syarat kohor konfirmatori (mengikat pembekuan)

Kohor 7 situs WAJIB memakai produsen bukti **pvo**; trace lama (fallback §12,
tanpa pvo) TIDAK diberi cakupan klaim §13 — confirmed pada trace tanpa pvo
dilaporkan tanpa jaminan deviasi-terukur.

Status pembekuan: seluruh kriteria validator terpenuhi — ketidaksesuaian
dijelaskan DAN ditutup (regresi + re-audit), ketidakpastian dipertahankan,
label/versi terkunci berurutan, arm-sensor tetap tidak dipromosikan.
Menunggu putusan pembekuan validator → STAGE73 lock → kohor 7 situs.

## 14. Pin-progress (2026-11-12) — kanal aditif, bukan klasifikasi baru

`pvc` sudah interval tempel terverifikasi. Yang belum ada adalah progress
lokal di dalam interval itu, dan pin GSAP yang panjangnya mengikuti rentang
pivot, bukan interval tempel.

| Field | Semantik | Bukan |
|---|---|---|
| `element.pin` | Fase tempel `pvc` yang panjangnya ≥ 80px (`2 × PIN_SCROLL_DELTA`). Tuple `[y0, y1, s0, s1]`: px scroll aktual + fraksi `maxScroll` | Pengganti `pvc`. Blip satu lompatan tetap hanya di `pvc` |
| `state.pp` | Progress lokal 0–1 pada keyframe yang jatuh di dalam fase. Dihilangkan di luar fase | Klaim anchoring. `p` / `pv` tidak ditulis ulang |
| `timeline.pinRange` | Jendela yang sama, dalam satuan progress pivot, hanya bila pin GSAP memang sudah diemit dan setiap pivot sudah berada di dalam fase | Izin untuk memendekkan pin atau menelan gerak di luar tempel |

Aturan konsumsi: jejak tanpa `pin` identik dengan sebelumnya. Sticky/fixed
native tidak mendapat pin GSAP kedua. Pivot di luar fase membuat `pinRange`
tidak dipasang — memotong gerak itu ke dalam pin akan memutarnya pada waktu
yang salah. Sampler adaptif tidak diubah: progress tidak masuk fingerprint,
karena sampel kasar sudah membawa `actualY`.

## Log

- 2026-11-12 — Pin-progress (§14): `pin` / `pp` / `pinRange` aditif. Konsumsi hanya
  memperpanjang pin GSAP yang sudah diemit bila setiap pivot berada di dalam
  fase. `p` / `pv` / `pvc` tidak berubah. Sampler adaptif tidak diubah.
- 2026-09-30 — Tahap A diimplementasikan (bridge `pos`/`ps`/`cb`/`sc`, sensor
  `cb`/`sc` untuk rekaman berikutnya, tipe kompak). Determinisme aditif
  terbukti; mode bayangan kohort penuh dijalankan; hasil di §3.
- 2026-09-30 — Arm `sensor-anchored` (§5) pada 2 situs regresi: q0.1.14
  teratasi di generator, inversi q0.1.3 terkoreksi, paritas mux. Tidak
  dipromosikan.
- 2026-09-30 — Akuntansi empat-tingkat (relevansi dari referensi saja):
  denominator relevan sebenarnya = 66/1500 (mux) dan 342/989 (wits) — angka
  "terukur" 843/76 sebelumnya terkontaminasi simpul tak-relevan. Kandidat
  yang benar-benar pinned → sparse → BUKTI-KURANG sistematis (lihat §7).
  Kalibrasi-delta identik penuh (validator #3).
- 2026-09-30 — Fixture kontrol 13/13 (§7); deret frame-jangkar (§6) dengan
  delta kalibrasi nol; rekonsiliasi sensor-sticky tuntas tanpa FN (§8);
  `cb` sensor P5 terbukti terekam di rantai rekaman nyata (parentT → q0.1.2).
