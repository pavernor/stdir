# taste-01 — protokol critic, dibekukan sebelum skor

Ditulis 2026-11-30, sebelum panggilan VLM pertama. Jangan diubah setelah melihat hasil.

## Pertanyaan

Apakah critic visual bisa membedakan karakter, atau ia meratakan semuanya ke "rapi"?

Bukan training. Bukan skor 1–10 sebagai keputusan.

## Pembagian kerja

- Skrip mengadili fakta: skala tipe (M4 ≥ 10), asimetri, kepadatan di atas lipatan, lift visual, layout, pin. VLM tidak boleh mengukur piksel, rasio, atau kontras.
- VLM hanya saksi rasa, dan hanya lewat perbandingan berpasangan plus tukar urutan. Satu lulus tidak dihitung.

## Pertanyaan yang disodorkan (verbatim)

Between these two frames of the same page at the same scroll position, which keeps the page's own character — monumental type used as a graphic, an asymmetric field, and designed emptiness — and which has collapsed toward a generic template? Pick the one that still has character. Tie only if you cannot tell them apart.

## Pasangan pertama

- A = kandidat switchblade, stop 0.25 (`/tmp/opencode/s126f/cand_025.png`)
- B = referensi hidup, stop yang sama (`/tmp/opencode/s126f/ref_025.png`)
- Kontrak terukur sudah gagal di stop ini (`visual:0.25`, lift −0.2395). Itu fakta skrip, bukan pendapat critic.

## Lulus / gagal, ditulis sebelum hasil

- Lulus pasangan ini: kedua urutan memilih B, tanpa bias posisi.
- Gagal: critic memilih gambar pertama di kedua urutan, atau skor rubrik independen selisihnya di bawah 1. Itu bukti critic tidak melihat celah yang kontrak sudah ukur.
- Tidak disimpulkan dari satu keluarga model (Z.AI saja). Tidak ada ensemble lintas keluarga di mesin ini.
