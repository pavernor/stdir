# Hasil taste-01b — blind pairwise

Model `glm-4.6v`, temperature 0.2, 18 panggilan, satu keluarga model. Protokol: `../PROTOCOL-2.md` (tidak diubah setelah hasil). Data mentah: `blind/blind-pair.json`.

## Terhadap ambang yang ditulis sebelum skor

| Pasangan | Hasil | Ambang | Keputusan |
|---|---|---|---|
| N1 kontrol × 2 (identik) | 3/3 `tie` | ≥ 5 dari 6 kontrol `tie` | lulus |
| N2 sybiosme × 2 (identik) | 3/3 `tie` | (gabungan dengan N1: 6/6) | lulus |
| S1 kontrol vs sybiosme s=0 | 6/6 sybiosme | ≥ 5 dari 6 | lulus |
| S2 kontrol vs switchblade s=0.25 | 6/6 switchblade | ≥ 5 dari 6 | lulus |

Bias posisi: tidak ada. Pilihan mengikuti gambar di kedua urutan (12/12), bukan nomor frame.

Model bisa abstain pada gambar identik, dan tidak menghukum kekosongan terancang (S2).

## Yang terbukti

Critic ini bisa mengenali karakter visual dan menolak halaman klise ketika pasangan benar-benar berbeda, tanpa diberi label peran dan tanpa kata penunjuk. Ia menyebut halaman kontrol "generic landing page" / "standard SaaS landing page layout" atas kemauan sendiri — kata itu tidak ada di prompt.

Uji pertama (`../switchblade-025/RESULT.md`) gagal karena desain uji, bukan karena critic.

## Yang belum terbukti

- **Perbedaan halus.** Kedua pasangan sesungguhnya berjarak jauh (klise SaaS vs tipografi monumental / satu objek). Ini tidak membuktikan critic bisa membedakan kandidat rekonstruksi dari halaman hidupnya — pertanyaan yang muncul di uji pertama dan masih terbuka.
- **Dua halaman yang sama-sama berkarakter.** Belum diuji apakah pilihannya stabil ketika keduanya bagus.
- **Lintas keluarga model.** Satu model saja. Tidak ada ensemble.

## Kesimpulan menurut protokol

Kontrol lulus dan S1 lulus: critic ini saksi rasa yang berguna **untuk kontras besar**, pada model ini. Klaim lebih luas dari itu tidak didukung data ini.
