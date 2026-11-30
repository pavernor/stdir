# verifier-02 — laporan: uji arsitektur (pooling sadar-distribusi)

Protokol: `PROTOCOL-02.md` (dibekukan sebelum pelatihan). Data mentah: `local/arch/results.json`,
`local/arch/rows.json`; log run penuh pertama: `local/arch/run1-full.log`. CPU lokal, 23 menit (run ulang lengan utama).

## Putusan terhadap ambang yang ditulis sebelum hasil

| Pertanyaan | Ambang | Hasil | Keputusan |
|---|---|---|---|
| **Uji utama:** arsitektur adalah kendala? (A1 − A0, AUC uji) | ≥ +0,05 dan CI 95% tak memuat 0 = ya; < +0,02 = bukan | **−0,015 ± 0,016**, CI95 [−0,048, +0,019], naik 7/15 | **Arsitektur bukan kendala utama → data** |
| A1 terhadap pembanding linear | ≤ 0,02 menyusul; ≥ 0,05 tertinggal | −0,164 ± 0,015 (0/15 menang) | Masih tertinggal |
| A2 (kuantil mentah, tanpa φ) | dilaporkan | 0,647; −0,096 terhadap A0 | Lebih buruk |
| Perpindahan A1 (24 halaman resep lama) | ≥ 0,85 lolos; < 0,75 gagal | 0,683 ± 0,030 | Gagal |
| Leave-one-operator-out A1 | ≥ 4 dari 6 operator ≥ 0,75 | 0 dari 6 (0,478–0,513) | Tidak generalisasi |
| Kontrol generik: keempat di bawah persentil ke-10 skor per-halaman kurasi uji | semua model | A0 p24–29; A1 p13–17; A2 p22–41; **pembanding p0–6** | A0/A1/A2 gagal; pembanding lolos |

## Angka

### CV utama — 34 halaman, lipatan menurut domain, 5 lipatan × 3 benih

| lengan | parameter | AUC uji (kuat) | akurasi | AUC ringan | AUC perpindahan |
|---|---|---|---|---|---|
| A0 DeepSets (mean/max/std) | 77.569 | 0,743 ± 0,053 | 0,832 ± 0,116 | 0,668 ± 0,050 | 0,689 ± 0,023 |
| A1 Quantile-φ | 143.105 | 0,728 ± 0,051 | 0,874 ± 0,092 | 0,657 ± 0,060 | 0,683 ± 0,030 |
| A2 Quantile-raw | 29.953 | 0,647 ± 0,049 | 0,842 ± 0,161 | 0,574 ± 0,034 | 0,593 ± 0,031 |
| Pembanding (13 fitur) | 14 | 0,893 ± 0,039 | 0,789 ± 0,052 | 0,832 ± 0,049 | 0,836 ± 0,019 |

### Selisih berpasangan pada AUC uji (n = 15)

| perbandingan | Δ | SE | interval 95% | naik |
|---|---|---|---|---|
| A1 − A0 | −0,015 | 0,016 | [−0,048, +0,019] | 7/15 |
| A2 − A0 | −0,096 | 0,018 | [−0,135, −0,057] | 3/15 |
| A1 − pembanding | −0,164 | 0,015 | [−0,196, −0,133] | 0/15 |
| A0 − pembanding | −0,150 | 0,013 | [−0,178, −0,122] | 0/15 |

### Kontrol generik: persentil di antara skor per-halaman kurasi uji

| model | gradient-cards | house-ui | pricing-tiers | testimonial-footer |
|---|---|---|---|---|
| A0 DeepSets | p29 | p24 | p26 | p24 |
| A1 Quantile-φ | p17 | p13 | p17 | p16 |
| A2 Quantile-raw | p22 | p34 | p23 | p41 |
| Pembanding | p3 | p0 | p6 | p6 |

## Yang bisa disimpulkan

1. **Hipotesis saya terbantahkan.** Pooling kuantil — yang bisa menyatakan rentang dan sebaran langsung — tidak
   menaikkan AUC uji. Jarak 0,15 antara model belajar dan 14 koefisien linear bukan karena pooling tidak bisa
   menghitung statistik distribusi.
2. **Apa yang sudah pasti sekarang.** Dengan ≈23 halaman latih: model belajar (dua pooling, 30 ribu–300 ribu
   parameter) 0,65–0,76; regresi logistik 13 fitur 0,89. Kurva belajar (`REPORT.md`) memperlihatkan keduanya naik
   dengan laju sama, pembanding kenyang pada ≈18 halaman.
3. **Kriteria kontrol yang lebih tajam mengubah gambaran verifier-01.** Ambang "< 0,50" di verifier-01 terlalu
   longgar. Dengan persentil per halaman: keempat halaman generik tulisan tangan berada di ekor bawah untuk model
   belajar (persentil 13–41) tetapi **di bawah hampir semua halaman kurasi** untuk pembanding (persentil 0–6).
   Yang sebelumnya saya sebut "lolos nominal" bagi DeepSets ternyata bukan bukti.
4. **Tetap tidak ada yang menggeneralisasi ke operator yang tidak dilatih** — termasuk A1.

## Yang belum terjawab

- Apakah model belajar menyusul pada ratusan halaman. Empat titik kurva belajar tidak cukup.
- Apakah penyebabnya murni jumlah halaman, atau juga rezim optimasi (≈4 langkah per epoch, satu set
  hiperparameter tanpa penyetelan). Keduanya konsisten dengan data ini.
- Apakah verifier linear menolak halaman generik **nyata** — buatan orang lain. Itu pertanyaan verifier-03.

## Transparansi

- Run penuh pertama menyelesaikan seluruh 135 pelatihan, lalu naskah jatuh di langkah agregasi (kunci kamus
  pasangan salah), sehingga `results.json` tidak tertulis. Log lengkap disimpan sebagai `run1-full.log`.
- Naskah diperbaiki (hasil kini disimpan sebelum agregasi) dan **hanya 45 lengan utama dijalankan ulang**; 90
  LOOO diambil dari log run pertama tanpa dilatih ulang.
- Run ulang mereproduksi run pertama: semua AUC lengan identik sampai tiga desimal, kontras utama identik
  (−0,015, SE 0,016, 7/15). Ini juga uji determinisme.
- `--smoke` tidak berfungsi pada run pertama (`sys.argv` ditimpa sebelum argumen dibaca), sehingga run penuh
  terjadi tanpa uji pipeline lebih dulu. Saya melihat keluaran sebagian saat mendiagnosis itu; tidak ada
  protokol, kode, atau ambang yang diubah setelahnya.
- Hasil run sebelumnya untuk A0 sudah terlihat sebelum protokol ini (0,731 Kaggle, 0,745 lokal); A1 dan A2 belum.
