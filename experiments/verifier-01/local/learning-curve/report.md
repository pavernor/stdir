# Kurva belajar — AUC uji terhadap jumlah halaman latih

Model, hiperparameter, lipatan, dan sampel uji sama dengan run utama (hidden 128, 5 lipatan × 3 benih, n = 15).
Hanya jumlah halaman latih yang diubah. SE = SD/√15.

| halaman latih | DeepSets AUC uji | Pembanding AUC uji | selisih |
|---|---|---|---|
| 6 | 0.679 ± 0.010 | 0.821 ± 0.015 | +0.141 |
| 12 | 0.702 ± 0.013 | 0.855 ± 0.010 | +0.153 |
| 18 | 0.721 ± 0.011 | 0.881 ± 0.009 | +0.160 |
| 23–24 | 0.748 ± 0.012 | 0.886 ± 0.011 | +0.138 |

**DeepSets**: kenaikan berpasangan 6 → semua halaman +0.069 ± 0.012 (naik pada 15 dari 15 pasangan); perubahan 18 → semua +0.028 ± 0.010.

**Pembanding**: kenaikan berpasangan 6 → semua halaman +0.066 ± 0.016 (naik pada 14 dari 15 pasangan); perubahan 18 → semua +0.006 ± 0.006.

Durasi: 26 menit di CPU lokal.

Catatan: tabel pertama yang dicetak naskah salah — baris terakhir dikelompokkan menurut angka halaman persis (24), padahal 23 atau 24 bergantung lipatan, sehingga hanya sebagian lipatan yang terhitung. Tabel di atas dihitung ulang dari data yang sama; naskahnya sudah diperbaiki. Tidak ada pelatihan yang diulang.
