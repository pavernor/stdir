# verifier-01 — laporan hasil

Protokol: `PROTOCOL.md` (dibekukan sebelum pelatihan). Run pra-registrasi: Kaggle T4,
`alvinreba/verifier-01`, 3934 s, 1,10 jam GPU. Data mentah: `kaggle/output/out/results.json`,
log `kaggle/output/verifier-01.log`. Replikasi independen: CPU lokal, kode dan benih sama.

## Putusan terhadap ambang yang ditulis sebelum hasil

Model utama = DeepSets hidden 128 (77.569 parameter). Pembanding = regresi logistik pada 13 fitur tingkat halaman.

| Pertanyaan | Lolos bila | Gagal bila | Hasil | Keputusan |
|---|---|---|---|---|
| Model belajar mengenali halaman yang belum dilihat? | AUC ≥ 0,90 | < 0,75 | DeepSets 0,731 ± 0,041 | **Gagal.** Hidden 256: 0,755 (di antara) |
| Cukup dengan metrik tesis? | pembanding dalam 0,03 dari DeepSets | DeepSets unggul ≥ 0,05 | pembanding 0,887 ± 0,039; **unggul 0,156** | Tidak masuk kedua kutub: pembanding jauh lebih baik |
| Generalisasi ke operator yang tidak dilatih? | ≥ 4 dari 6 operator, AUC ≥ 0,75 | < 3 operator | DeepSets 0 dari 6 (0,48–0,51); pembanding 2 dari 6 | **Gagal keduanya** |
| Menolak halaman generik independen? | ≥ 3 dari 4 kontrol < 0,50 | ≤ 1 dari 4 | 4 dari 4 (0,10–0,20) | Lolos **nominal**; ambangnya lemah (lihat bawah) |
| Kapasitas menolong? | hidden 256 ≥ 0,03 di atas 64 | < 0,03 | +0,028 | Tidak (di dalam derau) |
| Pindah ke resep probe lain? | ≥ 0,85 | < 0,75 | DeepSets 0,686 → gagal; pembanding 0,837 → antara | Model belajar gagal; pembanding turun 0,05 |

## Angka

### CV utama — 34 halaman, lipatan menurut domain, halaman uji tak terlihat (5 lipatan × 3 benih)

| hidden | parameter | DeepSets AUC kuat | akurasi | AUC ringan | Pembanding AUC kuat | akurasi | AUC ringan | AUC perpindahan (DeepSets / pembanding) |
|---|---|---|---|---|---|---|---|---|
| 64 | 20.353 | 0,727 ± 0,046 | 0,863 ± 0,075 | 0,652 ± 0,053 | 0,887 ± 0,039 | 0,780 ± 0,050 | 0,828 ± 0,046 | — |
| 128 | 77.569 | 0,731 ± 0,041 | 0,834 ± 0,084 | 0,662 ± 0,057 | 0,887 ± 0,039 | 0,780 ± 0,050 | 0,828 ± 0,046 | 0,686 ± 0,027 / 0,837 ± 0,019 |
| 256 | 302.593 | 0,755 ± 0,044 | 0,825 ± 0,125 | 0,633 ± 0,039 | 0,887 ± 0,039 | 0,780 ± 0,050 | 0,828 ± 0,046 | — |

Akurasi DeepSets yang tinggi (0,83) menyesatkan: kelasnya 1 positif lawan 16 negatif. Skor rata-rata
halaman kurasi uji hanya 0,353 ± 0,093 (negatif 0,192 ± 0,050), jadi ambang 0,50 tidak terkalibrasi.

### Leave-one-operator-out — dilatih tanpa operator k, diuji pada negatif tunggal-k

| operator | DeepSets AUC | Pembanding AUC |
|---|---|---|
| type_flatten | 0,478 ± 0,047 | 0,467 ± 0,080 |
| snap_grid | 0,510 ± 0,018 | 0,879 ± 0,079 |
| even_rows | 0,479 ± 0,035 | 0,538 ± 0,066 |
| center_content | 0,498 ± 0,033 | 0,497 ± 0,052 |
| vertical_rhythm | 0,507 ± 0,027 | 0,951 ± 0,061 |
| uniform_height | 0,491 ± 0,039 | 0,537 ± 0,123 |

Pembanding hanya lolos pada dua operator yang meninggalkan jejak kisi — dan ia punya fitur eksplisit untuk itu (`y_on_grid8`).

### Kotak putih (model utama)

Koefisien terstandar pembanding: `type_range` **+1,14**, `y_on_grid8` −0,79, `card_height_cv` +0,68,
`log_density_fold` +0,64, `log_median_gap` −0,62, `log_font_variety` −0,35; sisanya di bawah 0,21.
Sensitivitas DeepSets tersebar rata (0,028–0,073 dari 24 fitur) — tidak ada fitur dominan.

### Replikasi lintas perangkat (CV utama)

| hidden | DeepSets lokal (CPU) | DeepSets Kaggle (T4) | Pembanding lokal / Kaggle |
|---|---|---|---|
| 64 | 0,725 ± 0,053 | 0,727 ± 0,046 | 0,893 / 0,887 |
| 128 | 0,745 ± 0,059 | 0,731 ± 0,041 | 0,893 / 0,887 |
| 256 | 0,741 ± 0,051 | 0,755 ± 0,044 | 0,893 / 0,887 |

AUC perpindahan DeepSets: lokal 0,690, Kaggle 0,686. LOOO DeepSets lokal 0,475–0,511 (Kaggle 0,478–0,510);
LOOO pembanding lokal: `snap_grid` 0,862, `vertical_rhythm` 0,948, sisanya 0,457–0,543 (Kaggle: 0,879, 0,951,
0,467–0,538). Skor kontrol lokal 0,11–0,18 (Kaggle 0,10–0,20). AUC ringan lokal: DeepSets 0,652, pembanding 0,832
(Kaggle 0,662 / 0,828). Selisih terbesar 0,017: hasilnya bukan artefak perangkat. Durasi: Kaggle 3934 s, lokal 5034 s
(CPU dipakai bersama pekerjaan lain).

## EKSPLORATIF (pasca-hoc, bukan pra-registrasi)

Ambang kontrol di atas lemah, jadi saya mengukur ulang dengan pembanding linear yang dilatih pada
**semua** 34 halaman utama (tanpa halaman uji) dan mencari posisi kontrol di dalam distribusi:

| halaman generik | skor | persentil di antara 34 halaman kurasi | persentil di antara negatif |
|---|---|---|---|
| house-ui | 0,00 | 0% | 14% |
| gradient-cards | 0,04 | 0% | 50% |
| pricing-tiers | 0,20 | 0% | 65% |
| testimonial-footer | 0,24 | 0% | 68% |

Keempat kontrol berada di bawah **setiap** halaman kurasi (terendah 0,41; median 0,81), dan di antara
halaman yang diratakan (median 0,04). 24 halaman resep lama: median 0,80 — pembanding pindah dengan baik.

Ini bukan bukti pra-registrasi: n = 4, halaman kontrol ditulis oleh orang yang sama dengan perancang
operator (titik buta bisa sama), dan kurasi di sini adalah sampel latih.

## Yang bisa disimpulkan

1. **Sinyalnya ada dan terukur.** Dari geometri saja, 13 fitur tingkat halaman memisahkan kurasi dari
   versi rata pada halaman yang belum dilihat (AUC 0,887), dan bertahan di resep probe lain (0,837).
2. **Model belajar gagal pada 34 halaman.** AUC latih ≈ 0,95, AUC uji 0,73: ia menghafal halaman latih
   (≈23 per lipatan). Parameter 15× lipat tidak menambah apa pun. "Model kecil dari nol" yang berhasil
   di ukuran data ini adalah 14 koefisien linear, bukan jaringan.
3. **Tidak ada yang menggeneralisasi ke jenis perusakan yang tidak dilatih.** Termasuk model belajar:
   peluang acak pada keenam operator. Jangan mengklaim verifier ini "memahami generik".
4. **`type_range` (M4 ≥ 10×) adalah pembeda terkuat**, sejalan dengan tesis. Empat koefisien terbesar
   berikutnya sebagian adalah fitur jejak (`y_on_grid8`, `card_height_cv`) — arsitekturnya sendiri yang
   mendeteksi operator sendiri.

## Kurva belajar (pasca-hoc, dijalankan setelah run utama)

Pertanyaan yang tidak bisa dijawab run utama: apakah kegagalan model belajar karena *datanya kurang* atau
*caranya salah*. Model, hiperparameter, lipatan, dan sampel uji sama dengan run utama; hanya jumlah halaman
latih yang diubah. CPU lokal, 26 menit. Data: `local/learning-curve/`.

| halaman latih | DeepSets AUC uji | Pembanding AUC uji | selisih |
|---|---|---|---|
| 6 | 0,679 ± 0,010 | 0,821 ± 0,015 | +0,141 |
| 12 | 0,702 ± 0,013 | 0,855 ± 0,010 | +0,153 |
| 18 | 0,721 ± 0,011 | 0,881 ± 0,009 | +0,160 |
| 23–24 | 0,748 ± 0,012 | 0,886 ± 0,011 | +0,138 |

(SE = SD/√15 pasangan benih × lipatan.)

- **DeepSets naik dengan data, dan belum datar.** Kenaikan berpasangan 6 → semua: +0,069 ± 0,012, naik pada
  15 dari 15 pasangan; dari 18 → semua masih +0,028 ± 0,010. Jadi ia memang dibatasi data, bukan rusak.
- **Pembanding sudah kenyang.** Naik +0,066 dari 6 → semua, tetapi dari 18 → semua hanya +0,006 ± 0,006.
  Verifier linear 14 koefisien tercukupi pada ≈18 halaman.
- **Jaraknya tidak menyempit.** Selisih ≈ 0,14–0,16 di setiap tingkat. Sampai 23 halaman, menambah data
  menolong keduanya dengan laju yang sama.
- **Tidak diekstrapolasi.** Empat titik tidak cukup untuk mengatakan pada berapa halaman DeepSets menyusul,
  atau apakah pernah. Sebaliknya, kurva ini juga tidak membuktikan arsitektur yang lebih cocok (mis. pooling
  yang sadar-distribusi) akan tetap tertinggal.

## Keterbatasan

- 34 halaman utama. Tidak ada klaim di luar itu.
- Negatif latih hanya perturbasi buatan. Tidak ada satu pun halaman generik nyata di latih atau uji.
- Satu set hiperparameter, tidak disetel. DeepSets yang disetel mungkin lebih baik; pada 23 halaman
  latih saya ragu, tetapi itu belum teruji.
- Satu keluarga operator (6), satu ukuran viewport untuk latih.

## Transparansi: revisi sebelum run sungguhan

Semua dibuat sebelum hasil CV utama, dan dicatat di `PROTOCOL.md`:

1. Hitungan fitur 26 → 24 (salah hitung).
2. Pembulatan kisi membuat kotak 0px; lebar/tinggi dikunci ≥ 1px setelah jitter.
3. 58 halaman bercampur → 34 utama + 24 uji perpindahan (23 halaman ternyata di-probe dengan viewport lain).
4. Anggaran latih 60 → 400 epoch, dari kurva **latih/validasi** satu lipatan.

Dua uji pipeline (1 benih, model terkecil) berjalan sebelum run sungguhan dan mencetak angka pembanding
pada 3 lipatan debug, serta DeepSets ≈ 0,5 (6 epoch) dan ≈ 0,70 (40 epoch). Tidak ada ambang, operator,
fitur, atau himpunan data yang diubah melihat angka uji itu.

## Sumber daya

Kaggle: 1,10 jam GPU dari kuota 30 jam/minggu. Dataset `alvinreba/stdir-verifier-01-pages` dan kernel
`alvinreba/verifier-01` keduanya privat. Empat halaman kontrol di-probe lokal dengan pipeline ST-DIR.
