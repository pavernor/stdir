# verifier-04 — kampanye korpus dua kelas (dibekukan sebelum probe pertama)

Ditulis 2026-11-30. Tidak diubah setelah melihat hasil kurva belajar kampanye ini.

## Pertanyaan

Dengan berapa halaman verifier linear "kurasi vs generik **nyata**" mencapai AUC ≥ 0,90 pada sumber yang tak
terlihat — dan apakah ia mencapainya sama sekali dari geometri saja?

Alasan: verifier-03 hanya punya 9 halaman generik yang layak (≥ 100 elemen) dan 34 kurasi. Terlalu sedikit untuk
kesimpulan ke arah mana pun.

## Kelas dan sumber

**Kurasi (positif).** 34 halaman yang sudah ada + 92 URL cohort lama (`runs/bench3`, dinilai Awwwards saat itu).
Aturan: semua yang hidup (HTTP 200, diperiksa 30 Nov 2026: 84 hidup, 8 tidak) dan menghasilkan ≥ 100 elemen.
Tidak ada seleksi lain.

**Generik (negatif).** Halaman contoh/template publik, tertulis pihak lain. Sumber (domain), aturan di dalam
sumber: urutan alfabetis atau urutan daftar milik sumber, diambil yang pertama sampai batas 8 halaman lolos:

| # | Domain | Isi |
|---|---|---|
| 1 | `getbootstrap.com` | contoh resmi Bootstrap 5.3 |
| 2 | `startbootstrap.github.io` | pratinjau Start Bootstrap |
| 3 | `wp-themes.com` | pratinjau tema WordPress |
| 4 | `html5up.net` | demo HTML5 UP |
| 5 | `ui.shadcn.com` | blok shadcn/ui |
| 6 | `tailwindui.com` | contoh halaman Tailwind UI |
| 7 | `websitedemos.net` | demo situs Astra/Brainstorm |
| 8 | `bootstrapmade.com` | demo template |
| 9 | `styleshout.com` | demo template |
| 10 | `www.w3schools.com` | templat W3.CSS |
| 11 | `kriesi.at` | demo Enfold |
| 12 | `avada.theme-fusion.com` | demo Avada |
| 13 | `qodeinteractive.com` | demo Bridge |
| 14 | `www.elegantthemes.com` | pratinjau layout Divi |
| 15 | `cruip.com` (termasuk subdomain) | demo templat Tailwind |
| 16 | `*.wordpress.com` | demo tema resmi WordPress.com |
| 17 | `*.ghost.io` | demo tema Ghost |
| 18 | `*.webflow.io` | templat Webflow |
| 19 | `*.framer.website` | templat Framer |
| 20 | `colorlib.com` | templat Colorlib |

- Daftar URL tiap sumber dilampirkan (`campaign-generic-urls.json`) **sebelum** sumber itu diprobe.
- Syarat masuk: HTTP 200 dan ≥ 100 elemen setelah probe. Gugur bila probe gagal. Tidak ada seleksi berdasarkan
  tampilan, reputasi, atau skor model.
- Domain di luar daftar ini tidak diprobe. Sumber yang membatasi bot (403/404) dicatat dan digugurkan.

## Resep dan pelaksanaan

- Resep identik dengan himpunan kurasi: 1440×900, `--max-elements 600 --max-text-length 0 --dense-step 25
  --time-window 6000 --time-runs 2 --interaction-discover --channel chrome --gpu-angle gl-egl`, di A30.
- Antrean satu berkas (`queue.tsv`), kurasi dan generik diselang-selikan, dieksekusi berurutan dan **dapat
  dilanjutkan**: halaman yang sudah ada trace-nya tidak diulang; yang gagal ditandai dan tidak diulang.
- Sesi 110 menit. Standar saya: paling banyak 6 jam GPU per hari (bisa diubah).
- Penjaga GPU: bila VRAM terpakai > 6000 MiB, tunggu maksimal 10 menit lalu lewati halaman itu. Proses GPU
  pengguna lain tidak disentuh.

## Pengukuran (ritme tetap)

Setiap **20 halaman generik baru** yang lolos aturan elemen: regresi logistik 13 fitur (fitur verifier-01),
latih pada kurasi + generik nyata, CV menurut domain, 5 lipatan × 3 benih. Dilaporkan: AUC pada halaman dan
sumber tak terlihat, AUC per sumber, dan koefisien. Jumlah halaman kurasi dipakai seluruhnya yang lolos aturan.
Model belajar (DeepSets, Quantile-φ) dicatat sebagai sekunder dengan konfigurasi verifier-02/03.

Urutan halaman untuk kurva belajar = urutan selesainya probe (tercatat di log rantai), bukan urutan skor.

## Aturan berhenti (ditulis sebelum hasil)

| Kondisi | Keputusan |
|---|---|
| ≥ 60 halaman generik lolos aturan, dari ≥ 15 domain, dan AUC sumber-tak-terlihat **< 0,85** | **Berhenti menambah halaman generik.** Geometri saja tidak cukup; laporkan dan pindah ke fitur lain |
| ≥ 60 halaman generik, ≥ 15 domain, dan AUC ≥ 0,85 tetapi < 0,90 | Lanjut sampai 80 halaman atau sumber habis; putuskan setelah itu |
| AUC ≥ 0,90 pada ≥ 40 halaman generik dari ≥ 15 domain | Target tercapai; berhenti, validasi ulang dengan probe segar |
| Sumber habis atau target tercapai sebelum ambang | Laporkan apa adanya |

## Keterbatasan yang ditulis di depan

1. "Generik" = contoh resmi dan template populer dari 20 domain. Bukan semua halaman generik.
2. Kelasnya "kurasi (situs berpenghargaan) vs template". Bukan "berbakat vs tidak".
3. Halaman kurasi cohort lama di-probe ulang dengan resep baru: beberapa mungkin sudah berubah sejak dinilai.
4. AUC yang diukur pada kampanye ini dipakai untuk aturan berhenti — sedikit "mengintip" data uji secara
   berulang. Karena itu keputusan akhir divalidasi ulang dengan probe segar yang tidak ikut kurva (baris ketiga).
