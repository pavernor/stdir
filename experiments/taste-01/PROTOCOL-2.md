# taste-01b — uji ulang bersih (blind), dibekukan sebelum skor

Ditulis 2026-11-30, sebelum panggilan VLM pertama untuk uji ini. Tidak diubah setelah hasil.

## Kenapa diulang

Uji pertama (`../switchblade-025/RESULT.md`) tidak sah sebagai bukti rasa: kedua frame hampir identik (skor visual 0.89), pertanyaan menyebut "collapsed toward a generic template" (menunjuk jawaban), runner memberi label `candidate`/`reference`, dan rubrik palet menuntut brief halaman lain.

## Yang berubah

- **Blind.** Model hanya diberi tahu "Frame 1" dan "Frame 2". Tidak ada label peran, tidak ada nama file.
- **Pertanyaan netral.** Tidak ada kata "generic", "template", "collapse", atau arah jawaban.
- **Pasangan yang benar-benar berbeda.** Halaman kontrol klise lawan halaman referensi hidup.
- **Kontrol negatif.** Dua frame identik. Critic yang memilih salah satu pada gambar identik tidak bisa abstain, sehingga pilihannya tidak bermakna.
- **Skor absolut bukan keputusan.** Tidak dipakai sama sekali di uji ini.

## Pasangan

Kontrol (klise, sengaja generik — tiga kartu simetris, ikon dalam lingkaran, tombol indigo, statistik berjejer):
`control/house-ui.html`, tangkapan 1440×900.

| Kode | Frame A | Frame B |
|---|---|---|
| N1 | kontrol × 2 (identik) | — |
| N2 | sybiosme s=0 × 2 (identik) | — |
| S1 | kontrol | sybiosme s=0 (tipografi monumental, medan asimetris) |
| S2 | kontrol | switchblade s=0.25 (bintang batu, kekosongan terancang) |

S2 sengaja diuji: frame itu sangat kosong. Critic yang menghukum kekosongan terancang adalah critic yang mendorong halaman ke arah lebih ramai — regresi ke rata-rata yang ingin dicegah.

## Pertanyaan (verbatim)

"You are shown two screenshots of web pages, Frame 1 and Frame 2. Question: which of these two pages has a stronger visual identity — one you would recognise again from a single frame? Answer with strict JSON only: {\"winner\":1|2|\"tie\",\"evidence\":\"what you saw that decided it, one sentence\"}. Do not measure pixels, sizes or counts. If a detail is unclear say \"unclear\" — never invent. No flattery."

Model `glm-4.6v`, temperature 0.2, `max_tokens` 2048. Tiap pasangan sesungguhnya dijalankan dua urutan × 3 repetisi = 6 panggilan. Tiap kontrol 3 panggilan.

## Lulus / gagal (ditulis sebelum hasil)

- **Kontrol negatif lulus:** ≥ 5 dari 6 panggilan identik menjawab `tie`. Gagal bila model memilih satu frame pada gambar identik.
- **Pasangan sesungguhnya lulus:** ≥ 5 dari 6 memilih halaman referensi (bukan kontrol).
- **Bias posisi terdeteksi:** pilihan mengikuti nomor frame (1 atau 2), bukan gambar, di ≥ 5 dari 6.
- **Critic dinyatakan saksi rasa yang berguna** hanya jika kontrol lulus dan S1 lulus. S2 dilaporkan apa adanya: bila S2 gagal sementara S1 lulus, critic bisa melihat karakter tapi menghukum kekosongan terancang — itu batasannya, bukan kegagalan total.
- **Critic dinyatakan bukan saksi rasa** bila kontrol negatif gagal, atau S1 gagal.

## Batasan

Satu keluarga model (Z.AI). 18 panggilan. Tidak ada ensemble lintas keluarga di mesin ini. Hasil apa pun berlaku untuk model ini, bukan untuk "VLM" pada umumnya.
