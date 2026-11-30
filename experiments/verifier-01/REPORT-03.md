# verifier-03 — laporan: kelas negatif nyata (halaman generik tertulis pihak lain)

Protokol: `PROTOCOL-03.md` (dibekukan sebelum satu pun halaman generik di-probe atau dinilai).
Data: `pages-generic/` (23 halaman), `pages-control-a30/` (4 kontrol, resep A30). Log rantai probe: `local/generic-chain.log`.
Hasil mentah: `local/generic/` (pra-registrasi) dan `local/generic-sensitivity/` (sensitivitas, pasca-hoc).

## Pelaksanaan probe (A30)

- 102 menit. 27 probe berhasil, 0 gagal. Resep identik dengan himpunan kurasi.
- 3 halaman dilewati karena model Ollama 21 GB milik pengguna lain dimuat dua kali (18:43–19:04, 19:13–19:32);
  penjaga GPU menunggu 40 menit dan tidak menyentuh proses itu: `wp-astra`, `h5u-dimension`, `twui-feature-sections`.
- 10 halaman dilewati karena anggaran 100 menit habis (sesuai urutan yang ditetapkan lebih dulu).
- Empat kontrol di-probe ulang dengan resep A30: jumlah elemen 34/39/62/77 (resep lokal: 33/39/61/77) — resep tidak menggeser geometri.

## Temuan yang tidak diantisipasi: template itu tipis

Dari 23 halaman generik nyata, **hanya 9 yang punya ≥ 100 elemen**. Aturan itu dibekukan di protokol (sama dengan
kurasi) untuk mencegah model menang lewat "lebih sedikit elemen = generik". Akibatnya analisis pra-registrasi
hanya memakai 9 halaman dari 5 sumber. Digugurkan (elemen): twui-cta-sections/footers/headers/heroes (15),
sb-coming-soon (12), bs-cover (15), wp-hello-elementor (29), bs-carousel (58), wp-hestia (68), sb-grayscale (65),
bs-checkout (80), sb-freelancer (79), sb-clean-blog (51).

## Analisis pra-registrasi (≥ 100 elemen; 34 kurasi vs 9 generik dari 5 sumber)

| Pertanyaan | Ambang | Hasil | Keputusan |
|---|---|---|---|
| **P1** — verifier-01 (kurasi + perturbasi buatan) menolak generik nyata tanpa dilatih padanya | ≥ 0,90 / ≥ 0,75 | **AUC 0,533 ± 0,028** | **Gagal** |
| **P2** — regresi logistik dilatih dengan generik nyata, halaman & sumber tak terlihat | ≥ 0,90 / ≥ 0,75 | 0,774 ± 0,156 | Sebagian |
| **P2** — model belajar terhadap regresi logistik | ≤ 0,02 / ≥ 0,05 | A0 +0,041 ± 0,069; A1 −0,076 ± 0,071 (n = 9) | Tak tentu |
| **P3** — `type_range` dominan? | terbesar / tiga besar | +0,14, peringkat 9 dari 13 | **Bukan** |

P1: persentil median halaman generik di antara skor kurasi = 35%; hanya 56% generik di bawah median kurasi.

| halaman generik (≥100 elemen) | elemen | skor P1 | persentil di antara kurasi |
|---|---|---|---|
| sb-agency | 166 | 0,20 | 3% |
| wp-neve | 201 | 0,31 | 6% |
| wp-kadence | 138 | 0,54 | 21% |
| h5u-editorial | 116 | 0,69 | 35% |
| sb-business-frontpage | 106 | 0,70 | 35% |
| shadcn-blocks | 185 | 0,89 | 65% |
| shadcn-blocks-sidebar | 492 | 0,91 | 74% |
| bs-blog | 188 | 0,95 | 91% |
| bs-dashboard | 141 | 0,98 | 97% |

P2 per sumber (regresi logistik; sumber itu tak pernah dilatih): bs 0,843 (2 hlm), h5u 0,815 (1), wp 0,814 (2),
shadcn 0,658 (2), sb 0,598 (2).

P3, koefisien terstandar: `log_density_fold` +1,50; `log_median_gap` +1,26; `card_height_cv` −0,40;
`centered_mass` +0,29; `type_range` +0,14; `y_on_grid8` +0,01.

Kontrol tulisan tangan, menurut model P2: regresi logistik 0,52 ± 0,34; A0 0,41; A1 0,46. Tidak informatif.

## Analisis sensitivitas (PASCA-HOC: ke-23 halaman, termasuk yang tipis)

Bukan pra-registrasi. Di sini halaman tipis hampir semuanya generik, sehingga model boleh memakai
kekayaan konten sebagai petunjuk — tepat yang ingin dicegah aturan ≥ 100.

| Pertanyaan | Hasil | Terhadap ambang |
|---|---|---|
| P1 | AUC 0,726 ± 0,008; persentil median generik 9%; 78% di bawah median kurasi | Gagal (di bawah 0,75) |
| P2 regresi logistik | 0,896 ± 0,090 | Sebagian (dekat 0,90) |
| P2 A0 DeepSets / A1 Quantile-φ | 0,886 ± 0,089 / 0,838 ± 0,116 | A0 − regresi: −0,010 ± 0,032 (n = 13) → menyusul |
| P3 `type_range` | +0,72, peringkat 3 (`log_density_fold` +2,87 dominan) | di tiga besar |

P2 per sumber (regresi logistik): twui 0,991, wp 0,961, h5u 0,921, sb 0,903, bs 0,849, shadcn 0,667.

## Yang bisa disimpulkan

1. **Verifier yang dilatih pada perturbasi buatan tidak berpindah ke halaman generik nyata.** Ini hasil utama
   dan negatifnya jelas: AUC 0,533 pada himpunan yang layak dibandingkan. Angka 0,887 di verifier-01 mengukur
   sensitivitas terhadap operator saya sendiri, bukan "generik". Empat halaman kontrol tulisan tangan menipu:
   saya menulis kontrolnya dan operatornya, jadi keduanya berbagi titik buta yang sama — risiko yang sudah
   tertulis di protokol, kini terbukti.
2. **Dengan negatif nyata, verifier linear memisahkan sumber yang belum dilihat hanya sebagian** — 0,774
   (pra-registrasi, n = 9, SD 0,16) atau 0,896 (sensitivitas, n = 23). Sembilan halaman terlalu sedikit untuk
   kesimpulan pasti ke arah mana pun.
3. **Yang membedakan generik nyata dari kurasi bukan rentang skala tipe.** Kepadatan di atas lipatan dan jarak
   vertikal mendominasi; `type_range` turun ke peringkat 9. Fitur jejak dari verifier-01 (`y_on_grid8`,
   `card_height_cv`) lenyap ketika negatifnya nyata.
4. **Model belajar vs regresi logistik dengan negatif nyata: tak tentu.** n terlalu kecil.

## Yang belum terjawab

- Berapa halaman generik nyata yang kaya (≥ 100 elemen) yang dibutuhkan untuk P2 ≥ 0,90. Sembilan tidak cukup.
- Apakah P1 bisa diselamatkan dengan perturbasi yang meniru generik nyata (mis. menceruti kepadatan), atau
  pendekatan perturbasi memang harus ditinggalkan.

## Keterbatasan

- Negatif: 9 (pra-registrasi) atau 23 (sensitivitas) halaman dari 5–6 sumber; "generik" = contoh resmi dan
  template populer.
- Sumber tidak terwakili merata karena tiga dilewati (GPU) dan sepuluh karena anggaran.
- Satu set hiperparameter. Model belajar dilatih dengan ≤ 7 halaman negatif per lipatan.

## Transparansi

- Analisis sensitivitas diputuskan setelah melihat bahwa 14 dari 23 halaman gugur oleh aturan elemen, tetapi
  **sebelum** menjalankan analisis pra-registrasinya; keduanya dijalankan bersamaan dan dilaporkan keduanya.
- Aturan validasi dua kelas ditambahkan ke protokol sebelum data nyata tiba (lihat catatan pelaksanaan).
