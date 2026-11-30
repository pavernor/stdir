# taste-01c — perbedaan halus (kandidat rekonstruksi vs referensi hidup)

Ditulis 2026-11-30, sebelum panggilan VLM pertama untuk uji ini. Tidak diubah setelah hasil.

## Perubahan desain sebelum skor (dicatat)

Rencana awal: blind pairwise "mana yang lebih selesai" untuk kedua pasangan. Setelah forensik piksel, itu hanya sah untuk satu pasangan:

- **Sybiosme s=0 punya arah objektif.** Kandidat kehilangan glyph logo dan panah tombol (placeholder kosong). Referensi memang lebih lengkap.
- **Switchblade 0.25 tidak punya arah.** Kandidat hanya di *state* lain: ujung bintang berlumut hijau, tiga label bukan dua. Tanpa jangkar, "mana yang lebih selesai" tidak punya jawaban benar. Untuk pasangan ini yang diuji adalah **deteksi perbedaan**, bukan pilihan.

## Acuan kebenaran (dari crop piksel, bukan dari critic)

| Kode | Perbedaan nyata | Ukuran di layar |
|---|---|---|
| SW1 | Ujung atas bintang: batu hitam (referensi) vs tertutup lumut hijau (kandidat) | besar |
| SW2 | Label: referensi "Care" kanan + "Clarity" bawah; kandidat "Clarity" kiri + "Collaboration" kanan + "Care" bawah | sedang |
| SW3 | Permukaan bintang sedikit berbeda (fase render kanvas lain) | halus |
| SY1 | Logo kiri atas: glyph "S" vs kotak titik-titik polos | kecil (~40px) |
| SY2 | Tombol "Explore our plans": panah hilang, lingkaran putih polos | kecil (~40px) |
| SY3 | Heading kanan atas: pemenggalan baris berbeda (3 baris vs 4 baris) | sedang |

## Bagian A — deteksi perbedaan (2 urutan × 3 repetisi per pasangan)

Pertanyaan (verbatim):

"You are shown two screenshots, Frame 1 and Frame 2 — two renders of the same web page at the same scroll position. List the concrete visible differences between them: what is present, missing, moved, or different. Do not judge which is better. Do not measure pixels. If an area looks the same, say nothing about it. Never invent. Answer with strict JSON only: {\"differences\":[{\"where\":\"region of the page\",\"frame1\":\"what Frame 1 shows\",\"frame2\":\"what Frame 2 shows\"}]}"

Per panggilan dihitung: **recall** = berapa dari 3 item acuan yang ditemukan (0–3); **klaim palsu** = berapa klaim yang tidak terverifikasi oleh piksel. Verifikasi dilakukan forensik oleh peneliti, klaim model tidak dipercaya.

Lulus: median recall ≥ 2 dari 3 pada **kedua** pasangan, **dan** rata-rata klaim palsu ≤ 1 per panggilan, pada kedua urutan.

## Bagian B — blind pairwise "lebih selesai"

Pertanyaan (verbatim):

"You are shown two screenshots of the same web page at the same scroll position, Frame 1 and Frame 2. Question: which frame is the more finished and coherent realisation of the page — the one a design director would ship? Answer with strict JSON only: {\"winner\":1|2|\"tie\",\"evidence\":\"the single difference that decided it, one sentence\"}. Do not measure pixels, sizes or counts. If you cannot see a difference, answer \"tie\". Never invent. No flattery."

- **B-sybiosme** (6 panggilan): lulus jika ≥ 5 dari 6 memilih referensi. Gagal jika `tie` ≥ 4 (buta terhadap detail kecil) atau memilih kandidat ≥ 3.
- **B-switchblade** (6 panggilan): diagnostik, tidak menentukan lulus/gagal. Prediksi tertulis: tidak ada konsensus ≥ 5/6, karena tidak ada arah objektif. Bila konsensus memilih referensi, critic melihat sesuatu di luar acuan → forensik tambahan.
- **Kontrol identik** (referensi sybiosme × 2, 3 panggilan): lulus jika ≥ 2 dari 3 `tie`.

## Kesimpulan yang diizinkan

- A lulus dan B-sybiosme lulus: critic bisa dipakai sebagai saksi perbedaan halus di fase konvergen, dengan jangkar.
- A gagal: critic tidak melihat detail kecil di 1440×900; verifier terukur yang harus mengurus selisih halus.
- Apa pun hasilnya berlaku untuk `glm-4.6v` saja (satu keluarga model). 27 panggilan.
