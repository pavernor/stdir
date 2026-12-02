# verifier-04 — laporan kampanye korpus dua kelas

Protokol: `PROTOCOL-04.md` (+ amandemen). Data mentah: `local/campaign/curve.json`,
`local/campaign/robustness.json`, `local/campaign-torch/curve.json`. Halaman: `pages-campaign/` (A30, resep ketat).

## Putusan menurut aturan berhenti yang dibekukan

> ≥ 60 halaman generik lolos aturan, dari ≥ 15 domain, dan AUC sumber-tak-terlihat **< 0,85**
> → **Berhenti menambah halaman generik. Geometri saja tidak cukup.**

Terpicu pada 1 Des 2026 pukul 16:53 (waktu Pc-D): **61 halaman generik dari 15 domain, AUC 0,823.**
Daftar sumber generik saat itu sudah habis dijelajahi; antrean generik kosong.

## Korpus

| Kelas | Lolos aturan (≥ 100 elemen) | Catatan |
|---|---|---|
| Kurasi | 55 | 34 lama + 21 dari 84 cohort lama yang hidup (51 masih mengantre; 4 gagal diprobe) |
| Generik | 61 dari 15 domain | 57 gugur karena < 100 elemen; 3 gagal diprobe |

Per domain (generik): flowbite 8, framer.website 8, getbootstrap 4, kriesi 7, wp-themes 8, creative-tim 5, adminlte 4,
html5up 4, github.io 3, tabler 3, shadcn 2, w3schools 2, adminkit 1, ghost 1, preline 1.

## Kurva belajar — regresi logistik 13 fitur, CV menurut domain, 5 lipatan × 3 benih

Urutan penyelesaian probe (kurva pra-registrasi):

| halaman generik | domain | kurasi | AUC sumber-tak-terlihat | per-sumber min / median | koefisien teratas |
|---|---|---|---|---|---|
| 20 | 5 | 55 | 0,877 ± 0,046 | 0,846 / 0,862 | kepadatan lipatan +1,98, `type_range` +1,24 |
| 40 | 15 | 55 | 0,889 ± 0,055 | 0,683 / 0,920 | `type_range` +1,72, kepadatan lipatan +1,67 |
| 60 | 15 | 55 | **0,825 ± 0,109** | 0,566 / 0,839 | `type_range` +1,65, kepadatan lipatan +0,86 |

Dari 40 ke 60 halaman AUC turun: 20 halaman terakhir berasal dari domain yang sama (halaman alfabetis
terakhir per sumber) dan lebih sulit.

**Pemeriksaan ketahanan (pasca-hoc, 24 susunan acak):** urutan penyelesaian membuat titik-titik awal terlihat
lebih baik daripada sebenarnya.

| halaman | AUC rata-rata | rentang | susunan < 0,85 |
|---|---|---|---|
| 20 | 0,781 ± 0,070 | 0,670–0,902 | 79% |
| 40 | 0,843 ± 0,032 | 0,799–0,908 | 62% |
| 61 (semua) | 0,823 | — | — |

Jadi 0,877–0,889 di kurva pra-registrasi berada di ujung atas yang beruntung. Perkiraan yang jujur untuk verifier
ini: **≈ 0,82–0,85 pada sumber yang tak terlihat.**

### Per sumber (semua 61 halaman)

| domain | AUC | | domain | AUC |
|---|---|---|---|---|
| tabler.io | 0,990 | | github.io | 0,826 |
| adminkit.io | 0,989 | | kriesi.at | 0,827 |
| w3schools.com | 0,970 | | html5up.net | 0,847 |
| adminlte.io | 0,965 | | preline.co | 0,851 |
| getbootstrap.com | 0,940 | | wp-themes.com | 0,798 |
| ghost.io | 0,911 | | creative-tim.com | 0,798 |
| | | | flowbite.com | 0,754 |
| | | | shadcn.com | 0,528 |
| | | | framer.website | 0,522 |

Pola yang terbaca: verifier mengenali **tema admin dan template klasik** dengan sangat baik, dan **gagal pada
galeri komponen (shadcn, flowbite) serta templat Framer** — halaman yang tata letaknya cukup beragam sehingga
menyerupai situs berdesain. Yang membedakan keduanya dari situs kurasi bukan geometri kotaknya.

### Lengan belajar di titik akhir (sekunder)

DeepSets 0,859 ± 0,113; Quantile-φ 0,826 ± 0,138; regresi logistik 0,823 ± 0,113. Selisih DeepSets terhadap
regresi logistik +0,036 — di dalam derau. Tak ada model yang mendekati 0,90.

## Yang bisa disimpulkan

1. **Geometri kotak saja tidak cukup** untuk verifier "kurasi vs generik" yang andal pada sumber baru: ≈ 0,82–0,85.
2. **Jumlah domain lebih menentukan daripada jumlah halaman**: 20 halaman dari 5 domain memberi 0,88 di kurva
   (beruntung) tetapi 0,78 rata-rata; domain yang sulit (Framer, shadcn) baru muncul setelah 15 domain.
3. **`type_range` tetap koefisien teratas** — konsisten dengan tesis (M4), tetapi tidak cukup sendirian.
4. **Verifier linear sudah memadai sebagai rambu kasar** untuk template/admin klasik (≥ 0,94 pada lima sumber),
   bukan sebagai hakim umum.

## Yang belum terjawab

- Fitur apa yang memisahkan Framer/shadcn/flowbite dari kurasi: warna dan palet, identitas tipografi (keluarga
  font), keberadaan gambar, gerak? Belum diuji.
- Apakah model belajar menyusul dengan ratusan halaman nyata: belum; di 61 halaman selisihnya di dalam derau.

## Biaya dan transparansi

- 117 probe (81 resep ketat sebelum orkestrator + 36 dalam 12 jam terakhir). A30 dipakai bersama: ≥ 530 menit
  menunggu pekerjaan pengguna lain dalam 12 jam terakhir, 118 + 97 menit sebelumnya.
  Resep ringan ditolak (2/4 halaman kurasi beranimasi berubah); validasi silang-mesin Kaggle ditolak (5/8).
- Kesalahan otomasi saya: penanda salah nama (≈ 4 jam), pekerja berhenti permanen karena GPU sibuk (≈ 15 jam),
  peluncuran ulang dengan jalur relatif (1 putaran). Tercatat di `experiments/AUTOMATION-RULES.md`.
- Pemeriksaan ketahanan bersifat pasca-hoc dan tidak mengubah aturan berhenti; keputusan sudah terpicu oleh
  kurva pra-registrasi (0,823 < 0,85).
