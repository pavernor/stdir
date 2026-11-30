# Hasil taste-01c — perbedaan halus

Model `glm-4.6v`, temperature 0.2, 27 panggilan, satu keluarga model. Protokol: `../PROTOCOL-3.md` (tidak diubah setelah hasil). Data mentah: `subtle/results.json`. Bukti crop: `../forensic/`.

Setiap klaim model diverifikasi terhadap piksel, bukan dipercaya.

## Bagian A — deteksi perbedaan

### Switchblade 0.25 (acuan SW1–SW3)

| Acuan | Ditemukan |
|---|---|
| SW1 ujung bintang hijau vs batu | 6/6 |
| SW2 label (isi & posisi) | 6/6 |
| SW3 permukaan bintang (fase render) | 0/6 |

Recall tiap panggilan 2/3 (median 2). Klaim tidak terverifikasi: 0. **Lulus** (ambang median ≥ 2, palsu ≤ 1).

### Sybiosme s=0 (acuan SY1–SY3)

| Acuan | Ditemukan |
|---|---|
| SY1 logo: glyph "S" vs kotak titik | 0/6 |
| SY2 panah tombol "Explore our plans" hilang | 6/6 |
| SY3 pemenggalan baris heading | 3/6 — hanya saat kandidat = Frame 1 |

Recall per panggilan: 1, 2, 1, 2, 1, 2 → median 1.5. **Gagal** (ambang median ≥ 2).

Klaim tidak terverifikasi (2 dari 6 panggilan): panah tombol "Book a call" disebut "orange vs white" (piksel: putih vs hitam — arahnya salah); "no text below the button" (piksel: teks `20min – No commitment` ada di kedua gambar).

**Temuan di luar acuan yang benar:** model melaporkan `/month` hilang pada harga di 6/6 panggilan. Piksel mengonfirmasi (`forensic/sy-price.png`): referensi `$119 /month`, kandidat `$119`. Item ini tidak ada di daftar acuan yang saya bekukan — acuan peneliti tidak lengkap, critic lebih teliti di sini. Angka ini **tidak** dipakai menaikkan recall, karena acuan dibekukan sebelum skor.

## Bagian B — blind pairwise "lebih selesai"

| Pasangan | Hasil | Ambang | Keputusan |
|---|---|---|---|
| B-sybiosme | referensi 3, kandidat 1, kosong 2 | ≥ 5/6 referensi | **gagal** |
| B-switchblade (diagnostik) | kandidat 3, referensi 1, kosong 2 | prediksi: tanpa konsensus | sesuai prediksi |
| Kontrol identik | 3/3 `tie` | ≥ 2/3 `tie` | lulus |

Bukti yang dipakai memilih referensi sybiosme: `/month` — terverifikasi. Bukti yang dipakai memilih kandidat: "white text instead of gray text" — tidak terverifikasi.

Pada switchblade, ketika memilih kandidat alasannya "lebih lengkap" (label tambahan + ujung hijau). Dari 4 jawaban terparse, 3 memilih Frame 1.

## Yang terbukti

- Critic konsisten menemukan perbedaan menonjol: perubahan warna besar, jumlah & posisi label, teks yang hilang pada ukuran besar.
- Critic bisa menemukan perbedaan nyata yang terlewat oleh peneliti.
- Critic bisa abstain pada gambar identik.

## Batasan yang terukur

1. **Detail kecil tidak terlihat.** Logo ~40px: 0/6.
2. **Atensi dipengaruhi urutan.** Pemenggalan baris ditemukan 3/3 pada satu urutan, 0/3 pada urutan terbalik.
3. **Tanpa jangkar, pilihan condong ke yang lebih ramai.** Kandidat switchblade dipilih karena "lebih lengkap" — arah yang ingin dicegah.
4. **Klaim warna/teks tidak bisa dipercaya tanpa forensik.** 3 dari sekitar 40 klaim salah detailnya.
5. **Keandalan format.** 4 dari 27 jawaban kosong/tidak terparse. Tidak diulang.
6. Satu keluarga model.

## Kesimpulan menurut protokol

Syarat "critic bisa dipakai sebagai saksi perbedaan halus di fase konvergen" **tidak terpenuhi**: A gagal pada sybiosme dan B-sybiosme gagal.

Critic ini sah untuk kontras besar (`RESULT-2.md`) dan untuk perbedaan menonjol dengan jangkar. Selisih halus harus diadili verifier terukur.
