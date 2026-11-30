# verifier-01 — protokol uji kelayakan (dibekukan sebelum pelatihan)

Ditulis 2026-11-30, sebelum pelatihan pertama. Tidak diubah setelah melihat hasil.
Semua angka ambang di bawah ditetapkan lebih dulu.

## Pertanyaan

Dengan geometri yang sudah dicatat probe (kotak, ukuran tipe, peran, warna teks),
bisakah model kecil membedakan halaman kurasi dari versi yang "diratakan" —
pada halaman yang **tidak pernah dilihat** saat latih? Dan apakah ia mengenali
"diratakan" secara umum, atau hanya jejak operator yang dipakai saat latih?

Ini uji kelayakan, bukan verifier produksi. Jumlah halaman tidak cukup untuk mengklaim rasa.

## Data

- **Positif, himpunan utama:** 35 halaman nyata dengan geometri settle pada viewport 1440×900 (pipeline saat ini) dari trace laptop + Pc-D (terhitung 34, bukan 35: satu halaman bergeometri settle berada di viewport lain). Semuanya situs kurasi (Awwwards / produk kelas atas).
- **Uji perpindahan (tidak pernah dilatih):** 24 halaman kurasi dari probe lama dengan resep lain — 1911×988, satu 960×600, dan empat tanpa geometri settle pada 1440×900. Hanya dinilai model yang dilatih pada himpunan utama.
- *Revisi sebelum pelatihan pertama:* rencana semula mencampur 58 halaman. Pemeriksaan viewport menunjukkan 23 di antaranya di-probe dengan resep lain; mencampurnya mengaburkan pertanyaan "pada halaman yang belum dilihat" dengan pertanyaan "pada resep probe lain". Tidak ada hasil yang dilihat sebelum revisi.
- **Negatif latih:** perturbasi halaman positif (lihat operator). Dibuat ulang tiap epoch.
- **Kontrol (tidak pernah dilatih):** 4 halaman generik tulisan tangan, di-probe dengan pipeline yang sama: `house-ui`, `gradient-cards`, `pricing-tiers`, `testimonial-footer` (33–77 elemen).
- **Jendela:** 4 viewport pertama (3600px), paling banyak 256 elemen (terluas dulu bila lebih).
- **Pembagian:** kelompok menurut domain, 5 lipatan × benih {0, 1, 2}, pada himpunan utama. Semua varian sebuah halaman berada di lipatan yang sama.

## Operator perturbasi (rentang "kuat" untuk latih dan uji utama; "ringan" hanya uji sekunder)

| Kode | Nama | Efek | ringan | kuat |
|---|---|---|---|---|
| O1 | type_flatten | ukuran tipe ditarik ke median: `fs' = med + (fs − med)·α` | α 0.70–0.85 | α 0.30–0.55 |
| O2 | snap_grid | x, y, w, h dibulatkan ke kelipatan g | g = 4 | g ∈ {8, 12, 16} |
| O3 | even_rows | baris ≥3 kartu/medium serupa: lebar sama, jarak sama, disejajarkan tengah | jarak = median jarak asli | jarak 24 atau 32 |
| O4 | center_content | blok teks dilebar-tengah | hanya judul, 2 viewport pertama | semua blok teks, 2 viewport pertama |
| O5 | vertical_rhythm | y dibulatkan ke kelipatan u | u = 24 | u ∈ {48, 64} |
| O6 | uniform_height | tinggi kartu/medium ditarik ke median kelompok | ρ = 0.5 | ρ = 1.0 |

Semua sampel (positif dan negatif) diberi jitter seragam ±0,6 px pada x, y, w, h,
supaya "koordinat bulat" bukan petunjuk kelas.

Negatif campuran: 1–3 operator acak. Negatif tunggal: tepat satu operator.

## Model dan pembanding

- **DeepSets** (φ MLP → mean/max/std pooling → ρ MLP), hidden ∈ {64, 128, 256}. Input 24 fitur per elemen. *(Dikoreksi dari 26 sebelum pelatihan pertama: hitungan awal salah, tidak ada hasil yang dilihat.)* BCE, Adam lr 1e-3, wd 1e-4, batch 8 halaman × (1 positif + 4 negatif), ≤400 epoch, henti awal (kesabaran 60) berdasarkan AUC validasi (15% halaman latih, 16 negatif tetap per halaman). Model utama: hidden 128.

*Revisi anggaran latih sebelum run sungguhan:* batas semula ≤60 epoch. Uji pipeline (1 benih, model terkecil) menunjukkan model belum belajar pada 6 epoch. Kurva **pelatihan/validasi** pada satu lipatan (hidden 128): AUC validasi 0,80 pada epoch 60, masih naik, datar ≈0,91–0,94 setelah epoch 150–250. Batas dinaikkan ke 400 epoch dari kurva itu saja; hasil uji tidak dipakai. Tidak ada ambang, operator, atau fitur yang diubah. *Transparansi:* uji pipeline itu (3 lipatan) ikut mencetak angka pembanding regresi logistik; angka DeepSets-nya ≈0,5 karena belum terlatih.
- **Pembanding terukur (metrik tesis):** 13 fitur tingkat halaman (rentang skala tipe M4, rasio judul, entropi ukuran, kepadatan lipatan pertama, asimetri kiri–kanan M5, massa terpusat, fraksi baris seragam, ritme jarak vertikal, dsb.) → regresi logistik.
- **Lantai:** tebak kelas mayoritas.

## Metrik

- **Utama:** AUC tingkat halaman di halaman uji, kurasi lawan negatif campuran kuat (16 per halaman).
- **Sekunder:** akurasi di ambang 0,5; AUC pada negatif campuran ringan; AUC pada himpunan perpindahan.
- **Generalisasi melewati jejak operator (leave-one-operator-out):** latih tanpa operator k, uji pada negatif tunggal-k. Model utama, hidden 128.
- **Kontrol:** skor "kurasi" rata-rata untuk 4 halaman generik.
- **Kotak putih:** sensitivitas |∂skor/∂fitur| (DeepSets) dan koefisien terstandar (regresi logistik).

## Ambang keputusan (ditetapkan sebelum hasil)

| Pertanyaan | Lolos bila | Gagal bila |
|---|---|---|
| Ada sinyal? | AUC utama ≥ 0,90 | < 0,75 |
| Cukup dengan metrik tesis? | pembanding dalam 0,03 AUC dari DeepSets | DeepSets unggul ≥ 0,05 |
| Generalisasi melewati operator? | ≥ 4 dari 6 operator dengan AUC ≥ 0,75 | < 3 operator |
| Menolak halaman generik independen? | ≥ 3 dari 4 kontrol < 0,50 | ≤ 1 dari 4 |
| Kapasitas menolong? | hidden 256 ≥ 0,03 di atas hidden 64 | selisih < 0,03 |
| Pindah ke resep probe lain? | AUC perpindahan ≥ 0,85 | < 0,75 |

## Keterbatasan yang ditulis di depan

1. Negatif latih hanya perturbasi. Model mungkin belajar jejak operator, bukan "generik".
2. Hanya 4 halaman generik independen, semuanya tulisan tangan, dan lebih kecil (33–77 elemen) daripada halaman kurasi.
3. 34 halaman pada himpunan utama (per lipatan: ≈23 latih, 4 validasi, 7 uji). Sangat sedikit. Tidak ada klaim tentang halaman di luar ini.
4. Satu jalur pelatihan, satu set hiperparameter. Tidak ada penyetelan setelah melihat hasil.
