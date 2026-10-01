# STAGE73 — Kandidat Kohor Konfirmatori (REVISI-2: 7 utama + 3 cadangan)

Status: USULAN REVISI — menanggapi putusan validator atas shortlist pertama.
Perubahan dari revisi-1: (1) S5 datocms DIGUGURKAN (runtime: 0 mux-player,
0 video, 0 shadow-host — hanya thumbnail image.mux.com); (2) Waaark
digeser ke cadangan (3 agensi → 2, batas kategori); (3) howvideo.works
masuk utama (mux-video + halaman 40.497px terverifikasi runtime); (4)
lume.land masuk utama (shadow DOM terverifikasi runtime: lume-menu,
lume-code-menu); (5) composition direkonsiliasi; (6) urutan lock-analisis
diperbaiki (lock mendahului perekaman).

## Tabel kandidat (semua terverifikasi runtime 2026-09-30/10-01)

| # | URL final | Domain | Sumber | Mekanisme (perkiraan; final dari trace) | Bukti awal (runtime) | Independensi vs runs/ | Kelayakan | Peran |
|---|---|---|---|---|---|---|---|---|
| S1 | https://locomotive.ca/en | locomotive.ca | pengetahuan bidang | A fixed+anim; D parallax/flow; C transform(?) | [200]; lenis✓ video✓; agensi smooth-scroll | bersih | akses OK | UTAMA |
| S2 | https://cuberto.com | cuberto.com | pengetahuan bidang | A GSAP-pin; B sticky; E video | [200]; ScrollTrigger✓ webgl✓ video✓ | bersih | akses OK; kombinasi GSAP+video+WebGL | UTAMA |
| S3 | https://pudding.cool/2026/07/essential-words | pudding.cool | direktori esai | B sticky scrollytelling; E sparse/panjang | [200]; sticky-CSS✓; 905k HTML | bersih | akses OK; editorial | UTAMA |
| S4 | https://lume.land | lume.land | verifikasi runtime | **shadow DOM** (lume-menu, lume-code-menu); D flow | [200]; shadowHosts=[lume-menu, lume-code-menu]; 7 custom elements | bersih (hanya muncul sebagai konten dalam mux-home) | akses OK; web-components | UTAMA |
| S5 | https://howvideo.works | howvideo.works | verifikasi runtime | **custom media** (stream.mux.com HLS); E halaman **40.497px** (>20k ✓) | [200]; video src=stream.mux.com✓; docHeight=40497✓ | bersih (idem) | akses OK; dibuat oleh Mux (dicatat — potensi bias implementasi) | UTAMA |
| S6 | https://overreacted.io | overreacted.io | pengetahuan bidang | D BERSIH (kontrol #1) | [200]; tanpa animasi; 89k | bersih | akses OK | UTAMA |
| S7 | https://brittanychiang.com | brittanychiang.com | pengetahuan bidang | D BERSIH (kontrol #2) + sticky ringan | [200]; sticky ringan | bersih | akses OK | UTAMA |
| B1 | https://www.waaark.com | waaark.com | revisi-1 | B sticky-scroll storytelling; E panjang | [200]; 1.31MB | bersih | akses OK | CAD-1 |
| B2 | https://pudding.cool/2026/05/kpop-generations | pudding.cool | revisi-1 | E video native + 101 gambar | [200]; video✓ | **sama domain dengan S3** — dilaporkan sebagai keluarga-situs, bukan 2 situs independen | akses OK | CAD-2 |
| B3 | https://lusion.co | lusion.co | revisi-1 | A/C fixed-in-transform + WebGL | [200] | bersih | akses OK; WebGL berat | CAD-3 |

## Matriks mekanisme × situs (perkiraan; final dari trace)

| Kelas | S1 | S2 | S3 | S4 | S5 | S6 | S7 | B1 | B2 | B3 |
|---|---|---|---|---|---|---|---|---|---|---|
| A fixed+anim | ✓ | ✓ | ? | — | — | — | — | ? | — | ✓ |
| B sticky kunci–lepas | ? | ✓ | ✓ | — | — | — | ringan | ✓ | ringan | ? |
| C containing-block transform | ? | ? | ? | — | — | — | — | ? | — | ✓ |
| D parallax/flow | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| E sparse/menghilang/panjang | — | ✓ | ✓ | — | **✓ 40k** | ✓ | — | ✓ | ✓ | — |
| Kontrol bersih | — | — | — | — | — | ✓ | ✓ | — | — | — |

**Keterbukaan**: kelas C (containing-block ber-transform) tidak memiliki
kandidat utama yang terverifikasi kuat — hanya B3 (lusion). Jika trace kohor
tidak menunjukkan mekanisme C pada S1/S2/S3, ini dilaporkan sebagai celah
cakupan, bukan disembunyikan.

## Rekonsiliasi komposisi (dengan STAGE72 §5 + ANALYSIS_PLAN §1)

| Persyaratan | Status |
|---|---|
| ≥1 custom media | S5 howvideo.works (stream.mux.com HLS — **terverifikasi runtime**) |
| ≥1 shadow DOM | S4 lume.land (lume-menu + lume-code-menu — **terverifikasi runtime**) |
| ≥2 kontrol bersih | S6 overreacted + S7 brittanychiang |
| Maks 2 per kategori | 2 agensi (locomotive, cuberto); 1 editorial; 1 web-components; 1 tech/media; 1 blog; 1 portfolio ✓ |
| Halaman >20.000 px | S5 howvideo.works (40.497px — **terverifikasi runtime**) |
| 5 kelas mekanisme | A,B,D,E kuat; C **celah terbuka** (lihat di atas) |

STAGE73 §5 awal menyebut "2 custom media" — direkonsiliasi ke minimum
STAGE72 §5 (≥1 custom media + ≥1 shadow DOM, boleh situs berbeda). Jika
kohor menunjukkan kebutuhan kuota lebih, B2 (video native) dapat
dimasukkan via aturan penggantian.

## Aturan penggantian cadangan (deterministik, praregistrasi)

Urutan B1→B2→B3 dengan aturan LEWATI-YANG-TIDAK-COCOK:

1. Jika slot yang kosong = **custom-media**: ambil cadangan pertama yang
   punya pemutar video web-component atau stream custom; jika tidak ada →
   laporkan kuota tidak terpenuhi (bukan paksa).
2. Jika slot yang kosong = **shadow-DOM**: ambil cadangan pertama yang punya
   shadow host non-framework; jika tidak ada → laporkan.
3. Jika slot yang kosong = **kontrol bersih / native**: B1 waaark TIDAK
   cocok (animasi berat) → lewati; ambil cadangan pertama yang memenuhi.
4. B2 (kpop-generations) = **keluarga-situs S3** (sama domain pudding.cool)
   — jika keduanya masuk, dilaporkan sebagai 2 halaman dari 1 keluarga,
   TIDAK dihitung sebagai 2 situs independen.
5. Alasan penggantian hanya: (a) tak dapat diakses (DNS/403/timeout ≥3
   percobaan dengan jeda 30 detik), (b) Δrep referensi > 0,04523 setelah
   **2 percobaan** replikasi, (c) consent/bot-wall tak terlewati setelah
   protokol dismissal. **Kegagalan metode pada situs yang terekam tetap
   menjadi hasil kohor yang dilaporkan** (bukan alasan penggantian).
6. Seluruh situs yang dicoba, gagal, atau diganti masuk log rotasi.

## Δrep — batas operasional (praregistrasi)

- Δrep seleksi dihitung dari **replikasi referensi** (2 kunjungan sensor
  independen sebelum perekaman kohor); ambang 0,04523 (kontrak STAGE72).
- **Ketidakstabilan kandidat TIDAK dipakai untuk seleksi** — dilaporkan
  sebagai hasil.
- Jumlah percobaan seleksi: maksimal 2 per situs; gagal 2× → ganti cadangan.
- Generalisasi berlaku untuk situs yang memenuhi kriteria stabilitas.

## Sensitivitas sampling (ditetapkan SEKARANG, sebelum hasil)

Situs untuk uji sensitivitas denseStepPx ∈ {250, 500}: **S1 (locomotive)**
dan **S3 (pudding essential-words)** — dipilih karena mewakili agensi-GSAP
dan editorial-sticky, dua implementasi yang paling dipengaruhi resolusi.

## Urutan lock yang benar (diperbaiki dari revisi ANALYSIS_PLAN)

1. **Finalisasi kohor** (dokumen ini + persetujuan validator).
2. **Commit lock metode** (`runs/stage73/protocol-lock.json`: commit hash +
   sha256 seluruh produsen bukti §8.5 + konfigurasi sampling + dokumen
   protokol) — **SEBELUM perekaman konfirmatori pertama**.
3. **Rekam** 7 situs (sensor P5; probe 3× fresh-load per jadwal terkunci).
4. **Tambah manifest artefak** hasil secara terpisah (commit kedua).
5. **Kunci adjudikasi** (label dikomit) **sebelum reveal**.

## Catatan potensi bias S5

howvideo.works dibuat oleh tim Mux. Ini dicatat sebagai potensi bias
implementasi media — kontennya tetap menjadi pengujian sensor yang sah
(stream HLS custom, halaman panjang), namun dilaporkan sebagai
keterbatasan.
