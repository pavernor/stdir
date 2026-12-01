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

## Amandemen sebelum probe batch 2 (30 Nov 2026, pukul 23:10; sesi 1 baru memprobe sumber 1–6)

**Perubahan daftar sumber.** Enam domain di tabel atas dikeluarkan karena indeksnya dirender JS, tidak bisa
diekstrak, dan tidak ada URL demo publik yang terverifikasi: `styleshout.com`, `avada.theme-fusion.com`,
`qodeinteractive.com`, `elegantthemes.com`, `cruip.com`, `*.webflow.io`, `websitedemos.net`. Enam domain lain
masuk dengan kriteria yang sama (halaman demo/contoh publik, HTTP 200): `creative-tim.com`, `tabler.io`,
`adminlte.io`, `adminkit.io`, `flowbite.com`, `preline.co`. Daftar akhir: sumber 1–6, `bootstrapmade.com`,
`www.w3schools.com`, `kriesi.at`, `*.framer.website`, `colorlib.com`, `*.ghost.io`, `*.wordpress.com`, dan
enam domain baru itu — 19 domain.

**Cara menyusun daftar kandidat.** Bila indeks sumber bisa diekstrak statis (W3.CSS, BootstrapMade, Enfold,
Framer): semua tautan demo dari indeks, alfabetis. Bila tidak: URL demo publik yang terdokumentasi, alfabetis.
Keduanya lalu disaring HTTP 200 dari Pc-D (batch 2: 142 dari 172 hidup). Maksimal 8 kandidat diprobe per sumber
(alfabetis), jadi otomatis ≤ 8 lolos per sumber. Lampiran: `campaign-generic-urls-batch2.json`.
Tidak ada kandidat yang dipilih berdasarkan tampilan atau skor.

**Konsekuensi yang ditulis di depan:** "generik" sekarang juga mencakup halaman tema admin dan kit UI, bukan
hanya halaman pemasaran. Itu tetap contoh/template publik, tetapi komposisinya bergeser.

## Amandemen 1 Des 2026: resep ringan ditolak, urutan antrean diubah (ditulis setelah pengukuran titik 20–21)

**Resep ringan — diuji dan DITOLAK.** Alasan mencoba: satu probe ketat menahan A30 di 89 °C (*software thermal
slowdown*, batas operasi 90 °C) dan ~65% waktunya untuk frame referensi yang tidak dipakai verifier. Resep ringan
(`probe_light.ts`): tanpa screenshot dan frame referensi, tanpa lengan waktu, tanpa discovery interaksi.
Ambang ditetapkan sebelum uji: 8 halaman pertama yang selesai (4 kurasi + 4 generik) diprobe ulang ringan;
lulus bila id elemen sama dan ≥ 99% kotak cocok ≤ 0,5 px; semua harus lulus. Pembanding: 2 probe ketat ulang.

| halaman | hasil ringan vs ketat |
|---|---|
| cur-bande-digital, cur-ethanwong-photography | identik |
| bs-navbar-fixed, bs-navbar-static, bs-navbars, bs-offcanvas | identik |
| **cur-wearebou-com** | 594 vs 590 elemen; hanya 56% kotak cocok; geser maks 6.157 px |
| **cur-11moissanstoit-com** | 83 vs 83 elemen; hanya 41 kotak settle cocok, 7% dalam 0,5 px |
| ketat-ulang (bande-digital, navbar-fixed) | identik 2/2 |

6/8 lulus. Keduanya yang gagal adalah halaman **kurasi beranimasi**: resep ringan mengubah keadaan terukur.
Memakainya hanya untuk kelas generik akan menjadi perancu resep-antara-kelas. Kampanye tetap pada resep ketat.
Suhu saat probe ringan: 59–67 °C (ketat: 52–61 °C di akhir probe).

**Bug otomasi.** Penanda selesai validasi salah nama (`done-light compare`, spasi — `${*// /-}` menerapkan
substitusi per argumen). Orkestrator menunggu nama yang salah sampai 5 habis, lalu memilih resep ketat lewat
cabang "validasi tidak terjadi". Keputusannya kebetulan benar, tetapi pekerja mulai 06:06 padahal GPU lapang
sejak 01:57: **≈ 4 jam hilang**. Penanda diperbaiki.

**Urutan antrean diubah (09:59).** Aturan berhenti dibatasi jumlah **domain generik** (baru 5; kurasi sudah 52).
38 dari 52 halaman generik gugur karena < 100 elemen. Maka 62 halaman generik tersisa (14 domain batch 2)
diprobe lebih dulu, 56 kurasi menyusul. Tidak ada halaman yang dibuang; hanya urutan waktu.

## Amandemen 1 Des 2026, 10:40: validasi silang-mesin (Kaggle GPU) — ditulis sebelum hasil

**Alasan.** A30 dipakai bersama dan passif (89 °C); pekerja 118 menit menunggu GPU orang lain. Mesin lain hanya boleh
dipakai bila geometrinya **terbukti sama** — pelajaran resep ringan: lingkungan render lain (font sistem, GPU,
driver) bisa mengubah kotak tanpa terlihat.

**Uji.** 8 halaman yang sama dengan validasi resep ringan, resep ketat yang sama, **berurutan** (bukan paralel,
supaya yang diuji hanya efek mesin), di Kaggle T4. Lingkungan direplikasi dari Pc-D: Node 24.14.1, Chrome stabil,
paket font yang sama (106 paket, disaring ke yang dikenal apt), argumen peluncuran Chrome yang sama (`gl-egl`).
Referensi: geometri Pc-D dari trace kampanye. Pencatat suhu per probe.

**Ambang (sama dengan resep ringan):** id elemen sama dan ≥ 99% kotak cocok ≤ 0,5 px; **semua 8** harus lulus.
Lolos → sisa kampanye boleh diprobe di Kaggle (Paralel 4 diuji terpisah sebelum dipakai). Gagal → korpus dua mesin
tidak dicampur; laporkan penyebabnya (font? perender?).

**Dicatat:** ini mengubah aturan proyek "pekerjaan GPU hanya di A30" — diizinkan pengguna, 1 Des 2026 ("uji dengan
gpu kaggle dulu"). Biaya: T4 ~1,1 unit/jam; validasi ini ≈ 0,5–0,7 jam.

### Hasil validasi silang-mesin (1 Des 2026, 11:54) — TIDAK SETARA

Lingkungan yang tercapai di Kaggle T4: Chrome **154.0.8037.97** (identik dengan Pc-D), Node 24.14.1, 106 paket font
semua terpasang (196 keluarga vs 208 di Pc-D; sans bawaan sama: DejaVu Sans), Ubuntu 24.04 (Pc-D 22.04).

**Penyebab yang terukur:** `gl-egl` jatuh ke perangkat lunak — `WebGL: ANGLE (Mesa, llvmpipe (LLVM 20.1.2),
OpenGL ES 3.2)`; `libEGL_nvidia` tidak ada di kontainer Kaggle. T4 tidak dipakai untuk render (suhu puncak 37 °C).

| halaman | Pc-D / Kaggle | hasil |
|---|---|---|
| bs-navbar-fixed, bs-navbar-static, bs-navbars, bs-offcanvas (statis) | elemen & tinggi sama | **identik 4/4** (0,00 px) |
| cur-ethanwong-photography | 106 / 106 | lolos tipis: 99,06% dalam 0,5 px |
| cur-bande-digital | 45 / 45, tinggi 900 / **1148** | gagal (64% kotak; font web 1/4 vs 1/5 terresolve di kedua mesin) |
| cur-wearebou-com | 594 / 592 | gagal (57% kotak; font web 1/1 terresolve di kedua mesin) |
| cur-11moissanstoit-com | 83 / **73** | gagal (10% kotak; font web 7/7 terresolve di kedua mesin) |

Font web bukan penyebab pada dua halaman terakhir. Halaman **statis identik; halaman beranimasi tidak.**
Durasi di Kaggle: 98–121 s (statis) sampai 791 s (bande-digital) — tidak lebih cepat dari Pc-D.

**Keputusan menurut ambang:** korpus dua mesin **tidak dicampur**. Kampanye tetap di A30. Kaggle tidak dipakai
untuk korpus. Melampirkan `libEGL_nvidia` ke kontainer Kaggle tidak dicoba: versi driver tamu harus persis sama
dengan modul kernel host, dan GPU-nya pun berbeda (T4 lawan A30) — tidak akan menghapus perbedaan waktu render.

## Keterbatasan yang ditulis di depan

1. "Generik" = contoh resmi dan template populer dari 20 domain. Bukan semua halaman generik.
2. Kelasnya "kurasi (situs berpenghargaan) vs template". Bukan "berbakat vs tidak".
3. Halaman kurasi cohort lama di-probe ulang dengan resep baru: beberapa mungkin sudah berubah sejak dinilai.
4. AUC yang diukur pada kampanye ini dipakai untuk aturan berhenti — sedikit "mengintip" data uji secara
   berulang. Karena itu keputusan akhir divalidasi ulang dengan probe segar yang tidak ikut kurva (baris ketiga).
