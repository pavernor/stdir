# STAGE73 — Rencana Analisis Konfirmatori (PRAREGISTRASI)

Status: **TERKUNCI SEBELUM hasil kohor dibuka** (commit terpisah setelah
dokumen ini; hasil kohor tujuh situs dianalisis HANYA dengan aturan di
sini). Perubahan pasca-kohor = protokol baru + kohor baru (aturan rotasi).

## 1. Kohor: matriks situs × mekanisme

Tujuh situs WAJIB mengisi matriks (kolom = kelas mekanisme yang harus
terwakili; ≥1 situs per baris mekanisme, situs boleh mengisi >1 kolom —
dicatat dari trace, bukan asumsi):

| Mekanisme (wajib terwakili) | Cara memastikan |
|---|---|
| fixed + animasi sendiri (fade/slide/entrance) | `style.pos='fixed'` + `pvo`-deviasi kecil pada jalur animasi |
| sticky mengunci lalu melepas | `style.pos='sticky'` + `ps`/span kunci–lepas pada pvo |
| containing block ber-transform (fixed menempel leluhur) | `cb` sensor P5 non-null + pvo mengikuti dokumen |
| parallax + natural flow | pvo rentang besar tanpa klaim fixed/sticky |
| rekaman sparse / elemen menghilang / halaman panjang (>20k px) | BUKTI-KURANG & cakupan observasi terlapor apa adanya |

Kriteria situs: belum pernah direkam di `runs/`; replikat stabil (Δrep ≤
0,04523); sensor P5 (produsen `pvo` — SYARAT: trace tanpa pvo TIDAK diberi
cakupan klaim §13). ≥2 situs diperkirakan bersih (kontrol spesifisitas).
Hasil dilaporkan PER SITUS dan PER AKAR; klaster keturunan dilaporkan
sebagai 1 klaster, bukan N eksperimen.

## 2. Ablasi terkontrol (dijalankan pada artefak & trace mentah sama)

Tiga varian evaluator, konsumen-murni (tanpa perubahan generator/perekaman):
`none` (pra-konfirmasi-interval) / `pvc-pfc` (selektif §12) / `pvo` (§13).
Pertanyaan: (i) apa yang sebelumnya tak terkonfirmasi; (ii) apakah pemilihan
interval menyembunyikan deviasi; (iii) apakah konfirmasi palsu berkurang
dengan coverage tetap berguna. Hasil dev (sampel ter-audit, artefak saat ini)
sebagai baseline: pvc-pfc risiko 0,031/cov 0,32 → pvo risiko 0/cov 0,31,
deteksi kerusakan tetap 47/51. KOHOR mengulang tabel ini pada tujuh situs.

## 3. Risiko–coverage & biaya abstensi (definisi final)

Pada sampel ter-adjudikasi-butа (label dikunci pra-reveal):
- **risikoKonfirmasi** = confirmed-yang-salah-butа / confirmed;
- **coverageKonfirmasi** = confirmed-teraudit / relevan-teraudit;
- **kerusakanTerdeteksi** / **kerusakanAbstain** (L2-butа → hit/contradicted
  vs abstain); **benarAbstain** (L1-butа → abstain).
Target ilmiah: risiko menurun SEMENTARA coverage tetap berguna — bukan
sekadar confirmed bertambah. Abstensi pada kerusakan nyata dilaporkan
sebagai batas observabilitas.

## 4. Kestabilan pengukuran (jadwal ditetapkan sekarang)

- Setiap situs kohor: probe kandidat **3× fresh-load** (jadwal tetap: t0,
  t0+60s, t0+120s) — laporkan perubahan label/coverage/rentang antar-run.
- Pertanyaan pemisah: keputusan berubah karena halaman berubah (drift lintas
  kunjungi — kanal P0 lingkungan membandingkan) vs instrumen tak stabil
  (trace sama, keputusan beda).
- Sensitivitas sampling direncanakan DI MUKA (denseStepPx ∈ {250, 500} pada
  2 situs sampel) — TANPA memilih konfigurasi terbaik setelah melihat hasil.
- Reproduksi independen eksternal (manusia/lingkungan lain) diundang pada
  artefak yang dipublikasikan.

## 5. Kontribusi sebagai prinsip (rumusan untuk paper)

**Prinsip**: pemadatan trace HARUS mempertahankan bukti yang MEMPERSANGKALAH
klaim (deviasi terukur), bukan hanya interval yang mendukungnya; dan
ketidakcukupan pengamatan wajib dibedakan dari kesesuaian.

- Properti terverifikasi (formal): `AnchorStable(W, ε) ⇔ |max A(t) − min
  A(t)| ≤ ε untuk seluruh t terukur dalam W, dengan A = posisi frame-jangkar
  terhadap acuan bersama; bagian W tak terukur = KETIDAKPASTIAN eksplisit`.
- Kondisi berlaku: koordinat kanonik px; fase kesiapan siap; jendela klaim
  dari referensi; transisi-sendiri dihapus; korespondensi id valid.
- Rantai counterexample informasi-dibuang (bukti kebutuhan tiap lapis):
  `p` (klaim CSS ≠ anchoredness — FP leluhur-ber-transform) → `pv` (titik ≠
  rentang — pinned-lalu-jatuh) → `pvc/pfc` (interval terpilih menyembunyikan
  dead-zone — q0.1.12.0: 12,7px di celah 3,4%) → `pvo` (seluruh sampel
  terukur; deviasi pra-coverage).
- Posisi literatur: TODO paper — dipetakan terhadap runtime-verification
  (property monitoring), record-replay determinism, dan oracles observability
  dalam visual-regression testing. Novelty DIBUKTIKAN terhadap literatur,
  bukan oleh jumlah komponen.

## 6. Urutan eksekusi (terkunci — DIPERBAIKI per putusan validator)

1. **Finalisasi + lock metode SEBELUM perekaman**: kohor disetujui →
   `runs/stage73/protocol-lock.json` (commit hash + sha256 seluruh
   produsen bukti §8.5 + konfigurasi sampling + dokumen protokol ini +
   dokumen kandidat) **DIKOMIT** — perekaman konfirmatori pertama TIDAK
   boleh dimulai tanpa lock ini.
2. **Rekam** 7 situs (sensor P5; probe 3× fresh-load: t0/+60s/+120s) +
   matriks mekanisme diisi dari trace.
3. **Manifest artefak** hasil perekaman dikomit TERPISAH (commit kedua).
4. Evaluasi kohor + adjudikasi buta (label DIKOMIT pra-reveal) + ablasi +
   risiko–coverage SESUAI dokumen ini.
5. Laporan per situs/akar + ketidakpastian + hasil negatif.

Sensitivitas sampling (DITETAPKAN SEKARANG): denseStepPx ∈ {250, 500} pada
**S1 (locomotive.ca)** dan **S3 (pudding essential-words)** — dua profil
implementasi yang paling dipengaruhi resolusi sampling.
