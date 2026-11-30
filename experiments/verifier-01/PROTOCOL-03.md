# verifier-03 — kelas negatif nyata: halaman generik tertulis orang lain

Ditulis 2026-11-30, sebelum satu pun halaman generik di-probe atau dinilai. Tidak diubah setelah melihat hasil.
Ambang di bawah ditetapkan lebih dulu.

## Mengapa

Semua uji sejauh ini memakai negatif buatan: halaman kurasi yang saya "ratakan" sendiri, dan empat halaman
generik yang saya tulis sendiri. Itu tidak bisa membuktikan verifier menolak halaman generik **nyata**.

## Pertanyaan

- **P1 (tanpa latih generik):** verifier linear dari verifier-01 (dilatih hanya pada kurasi + perturbasi buatan),
  apakah ia menempatkan halaman generik nyata di bawah halaman kurasi?
- **P2 (dilatih dengan generik nyata):** dengan halaman generik nyata sebagai negatif, apakah ia memisahkan
  kedua kelas pada halaman yang belum dilihat — termasuk dari sumber yang belum pernah dilihat?
- **P3:** fitur mana yang membedakan ketika negatifnya nyata? Apakah `type_range` tetap dominan?

## Data

**Positif:** 34 halaman utama dari verifier-01, tidak berubah.

**Negatif nyata** — halaman contoh/template publik, ditulis pihak lain. Aturan seleksi ditetapkan sekarang:

| Sumber | Alamat | Batas |
|---|---|---|
| Contoh resmi Bootstrap 5.3 | `getbootstrap.com/docs/5.3/examples/<nama>/` | 12 |
| Pratinjau hidup Start Bootstrap | `startbootstrap.github.io/startbootstrap-<nama>/` | 10 |
| Pratinjau publik Tailwind UI | `tailwindui.com/components/marketing/sections/<nama>` | 5 |
| Tema WordPress (pratinjau resmi) | `wp-themes.com/<nama>/` | 5 |
| Demo HTML5 UP | `html5up.net/uploads/demos/<nama>/` | 2 |
| Blok shadcn/ui | `ui.shadcn.com/blocks…` | 2 |

- Di dalam tiap sumber: urutan **alfabetis**, diambil sampai batas. Hanya syarat HTTP 200 (diperiksa sekali,
  30 Nov 2026; `tooltips-popovers` 404 → gugur).
- Antar-sumber: putar-putar (satu per sumber per putaran), urutan sumber tetap. Total 36 + 4 kontrol = 40.
- **Anggaran 100 menit** di A30. Bila waktu habis, sisanya dilewati sesuai urutan — tidak dipilih ulang.
- Resep probe **identik** dengan himpunan kurasi: 1440×900, `--max-elements 600 --max-text-length 0 --dense-step 25
  --time-window 6000 --time-runs 2 --interaction-discover --channel chrome --gpu-angle gl-egl`.
- Gugur bila probe gagal atau menghasilkan < 100 elemen (aturan yang sama dengan kurasi).
- **Tidak ada seleksi berdasarkan tampilan, reputasi, atau skor model.**

**Kontrol:** 4 halaman generik tulisan tangan, di-probe ulang dengan resep yang sama (sebelumnya resep lokal ringan).

Peringatan di depan: sumber negatif terkonsentrasi di beberapa domain. Pembagian CV menurut domain berarti
model harus mengenali "generik" pada **sumber yang belum pernah dilihat**. Jumlah elemen halaman template bisa
lebih sedikit daripada halaman kurasi; dicatat per halaman.

## Metode

- **P1:** pembanding (13 fitur, regresi logistik) dilatih seperti verifier-01 pada lipatan latih; skor tiap
  halaman diambil dari model yang **tidak** melatihnya. Utama: **AUC antara halaman kurasi dan halaman generik
  nyata**, dengan jitter saja. Juga: persentil median halaman generik di antara skor halaman kurasi.
- **P2:** gabungan (34 kurasi + N generik), 5 lipatan × 3 benih menurut domain. Negatif latih = halaman generik
  nyata, **tanpa perturbasi**. Primer: regresi logistik. Sekunder: DeepSets A0 dan Quantile-φ A1 dari
  verifier-02, konfigurasi sama.
- **P3:** koefisien terstandar pembanding P2, dirata-ratakan pada lipatan.
- Kontrol 4 halaman dilaporkan apa adanya.

## Ambang keputusan (ditetapkan sebelum hasil)

| Pertanyaan | Lolos | Sebagian | Gagal |
|---|---|---|---|
| P1 — menolak generik nyata tanpa dilatih padanya | AUC ≥ 0,90 | 0,75–0,90 | < 0,75 |
| P2 — memisahkan kedua kelas pada halaman/sumber tak terlihat (regresi logistik) | AUC ≥ 0,90 | 0,75–0,90 | < 0,75 |
| P2 — model belajar menyusul regresi logistik | selisih ≤ 0,02 | tertinggal 0,02–0,05 | ≥ 0,05 |
| P3 — `type_range` tetap dominan? | koefisien terbesar | di tiga besar | bukan |

## Keterbatasan yang ditulis di depan

1. N negatif kecil (≤ 36) dan dari enam sumber. "Generik" di sini berarti contoh resmi dan template populer —
   bukan semua halaman generik di dunia.
2. Halaman kurasi semuanya situs berpenghargaan/produk kelas atas. Kelasnya "kurasi vs template", bukan
   "berbakat vs tidak".
3. Perbedaan resep render antar-mesin dihilangkan (semua di A30, resep sama), tetapi perbedaan jenis konten
   (dokumentasi contoh vs situs nyata) tetap ada.
4. Kontrol tulisan tangan tetap ditulis oleh perancang operator.

## Catatan pelaksanaan (ditambahkan sebelum data nyata tiba, 30 Nov 2026)

Uji jalur kode dengan data palsu menunjukkan model belajar (lengan sekunder) harus dilompati pada lipatan yang
kelas validasinya tidak lengkap. Aturan tetap: **validasi wajib memuat kedua kelas**; bila satu kelas kosong di
validasi, satu domain kelas itu (yang terakhir menurut abjad) dipindahkan dari latih ke validasi. Berlaku untuk
kedua lengan belajar; regresi logistik tidak memakai validasi.

## Penjaga pelaksanaan

Probe berhenti menunggu bila VRAM terpakai > 6000 MiB (model orang lain dimuat), dan melewati halaman itu bila
tetap sibuk 10 menit. Proses GPU pengguna lain tidak disentuh.
