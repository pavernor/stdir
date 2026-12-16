# Font yang tertanam di binary `stdir`

Dua berkas WOFF2 di folder ini di-`include_bytes!` oleh `src/theme.rs` dan
disematkan (base64) ke setiap `REPORT.html`, sehingga laporan tampil dengan
Geist Sans / Geist Mono tanpa request jaringan.

| Berkas | Keluarga | Asal (URL yang dilayani vercel.com) | Byte | SHA-256 |
|---|---|---|---|---|
| `Geist-Variable.woff2` | Geist Sans, variabel 100–900 | `https://vercel.com/vc-ap-b3331f/_next/static/immutable/media/Geist_Variable-s.p.2wz-lhd5-5z0-.woff2` | 69.576 | `5c5588027e59e74e205b9d6c7fd877b261091cee367f6bb3a8d505da14cae512` |
| `GeistMono-Variable-latin.woff2` | Geist Mono, variabel 100–900, subset latin | `https://vercel.com/vc-ap-b3331f/_next/static/immutable/media/07a39a8a4660cc7c.p.1v5bejj26fx9h.woff2` | 23.108 | `5f3d6ad60f29d6cb708414ec6887163d63bf197377ef5417d2483ff31ace6c3b` |

Keduanya adalah salinan byte-identik dari aset yang tertangkap probe ST-DIR dari
`https://vercel.com/geist/colors` pada 2026-12-08 (Pc-D, Chrome for Testing
153.0.8010.12). Bukti: `.design/mobbin-stdir/2026-12-08-stdir-vercel/`.

## Lisensi

Geist dilisensikan di bawah **SIL Open Font License 1.1** — pernyataan resmi di
https://vercel.com/font, teks lisensi di `OFL.txt` (sumber:
https://github.com/vercel/geist-font/blob/main/LICENSE.txt, diambil 2026-12-08).

OFL membolehkan penyematan dan redistribusi bersama perangkat lunak dengan syarat
setiap salinan membawa pemberitahuan hak cipta dan lisensi (OFL §2). Karena itu:

- `OFL.txt` ikut di folder ini, dan
- `REPORT.html` memuat lisensi yang sama di `<details>` footer.

`stdir` hanya memakai tipografinya. Logo, wordmark, dan nama Vercel tidak dipakai;
`stdir` bukan produk atau artek Vercel.
