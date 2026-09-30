# STAGE73 — Kandidat Kohor Konfirmatori (7 utama + 3 cadangan, urutan tetap)

Status: USULAN — menunggu persetujuan validator sebelum perekaman.
Verifikasi per 2026-09-30 (HTTP GET + deteksi teknologi dari HTML mentah;
pembacaan penuh tetap perlu sensor). Mekanisme = PERKIRAAN; matriks final
dikONFIRMASI DARI TRACE (analisis-plan §1).

## Aturan seleksi (praregistrasi)

- Kelayakan dinilai dari mekanisme & kondisi perekaman saja; hasil
  generator/gate TIDAK dipakai memilih situs.
- Independensi: domain + keluarga domain + alias/redirect diperiksa terhadap
  seluruh `runs/` (bench-91, vai-track, stage74). Kandidat `obys.agency`
  DIGUGURkan karena `format.obys.agency` tercatat di kohor-91.
- Keragaman: maksimal 2 situs per kategori pembuat (agensi/freelancer/media);
  tanpa dua situs studio yang sama.
- Penggantian hanya dengan alasan praregistrasi: (a) tak dapat diakses saat
  rekaman (DNS/403/timeout), (b) replikat tak stabil (Δrep > 0,04523),
  (c) consent-wall/bot-wall tak terlewati. KEGAGALAN METODE pada situs yang
  terekam TETAP menjadi hasil kohor yang dilaporkan (bukan alasan ganti).
- Cadangan dipakai sesuai urutan B1 → B2 → B3.

## Tabel kandidat

| # | URL (final) | Domain | Sumber | Mekanisme (perkiraan) | Bukti awal (fetch 2026-09-30) | Independensi vs runs/ | Kelayakan | Peran |
|---|---|---|---|---|---|---|---|---|
| S1 | https://locomotive.ca/en | locomotive.ca | pengetahuan bidang (agensi Montreal, asal locomotive-scroll) | A fixed+anim sendiri; D parallax/flow; C transform (perkiraan) | [200]; len 66.7k; lenis=true; video=true | bersih (tidak ada di runs/) | akses OK; video ringan; smooth-scroll kelas berat — uji realistis pin+transform | UTAMA |
| S2 | https://cuberto.com | cuberto.com | pengetahuan bidang (agensi, SOTD berulang) | A fixed+anim (GSAP pin); B sticky; E video | [200]; len 72.6k; gsap+ScrollTrigger=true; lenis=true; video=true; webgl=true | bersih | akses OK; kombinasi GSAP+video+WebGL menekan observabilitas — baik untuk stress | UTAMA |
| S3 | https://www.waaark.com | waaark.com | pengetahuan bidang (studio kreatif Prancis) | B sticky kunci–lepas (scroll-storytelling); E panjang/sparse | [200]; len 1.31M (halaman berat) | bersih | akses OK; halaman besar → risiko budget node; dicatat sebagai kondisi perekaman | UTAMA |
| S4 | https://pudding.cool/2026/07/essential-words | pudding.cool | direktori esai terbaru Pudding | B sticky scrollytelling; E halaman panjang + segmen sparse | [200]; len 905k; sticky=true (CSS) | bersih (pudding.cool tak ada di runs/) | akses OK; media jurnalistik — kontras implementasi vs kohor agensi | UTAMA |
| S5 | https://www.datocms.com | datocms.com | verifikasi teknologi langsung | E-media custom (mux-player + web-components/shadow DOM); C kemungkinan | [200]; len 452k; mux=true; webcomp=true | bersih | akses OK; memenuhi syarat ≥1 custom-media & ≥1 shadow-DOM (STAGE72 §5 Fase C) | UTAMA |
| S6 | https://overreacted.io | overreacted.io | pengetahuan bidang (blog teknis) | D native/static BERSIH (kontrol #1); E panjang | [200]; len 89k; tanpa gsap/sticky/video | bersih | akses OK; kontrol spesifisitas | UTAMA |
| S7 | https://brittanychiang.com | brittanychiang.com | pengetahuan bidang (portfolio dev) | D BERSIH (kontrol #2) + sticky ringan | [200]; len 63k; sticky=true ringan | bersih | akses OK; kontrol kedua dengan sedikit sticky native | UTAMA |
| B1 | https://lusion.co | lusion.co | pengetahuan bidang (studio 3D) | A/C fixed-in-transform + WebGL | [200]; len 59.6k | bersih | akses OK; WebGL berat — risiko rekaman tertinggi → cadangan pertama | CAD-1 |
| B2 | https://pudding.cool/2026/05/kpop-generations | pudding.cool | direktori Pudding | E-media native (video + 101 gambar); B ringan | [200]; len 223k; video=true | bersih (subdomain berbeda esai) | akses OK; mengisi slot media bila S5 gagal | CAD-2 |
| B3 | https://nuxt.com | nuxt.com | verifikasi langsung | D/E web-components + sticky ringan | [200]; len 327k; sticky=true; webcomp=true | bersih | akses OK; situs korporat teknologi besar | CAD-3 |

## Matriks mekanisme × situs (perkiraan; final dari trace)

| Kelas (analisis-plan §1) | S1 | S2 | S3 | S4 | S5 | S6 | S7 | B1 | B2 | B3 |
|---|---|---|---|---|---|---|---|---|---|---|
| A fixed + animasi sendiri | ✓ | ✓ | ? | ? | ? | — | — | ✓ | — | — |
| B sticky kunci–lepas | ? | ✓ | ✓ | ✓ | — | — | ringan | ? | ringan | ringan |
| C containing-block ber-transform | ? | ? | ? | ? | ? | — | — | ✓ | — | — |
| D parallax + natural flow | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| E sparse / menghilang / panjang | — | ✓ | ✓ | ✓ | ✓ | ✓ | — | — | ✓ | ✓ |
| Kontrol bersih (≥2) | — | — | — | — | — | ✓ | ✓ | — | — | — |
| Custom media + shadow DOM (STAGE72) | — | — | — | — | ✓ | — | — | — | (native) | — |

(✓ = perkiraan kuat dari bukti awal; ? = mungkin, dikonfirmasi dari trace;
— = tidak diharapkan.)

## Catatan pelaporan (koreksi validator, mengikat)

Angka risiko 0 / coverage 0,31 pada `ablation-risk-coverage.json` adalah
hasil SAMPEL AUDIT DEV TERSTRATIFIKASI (bukan estimasi risiko populasi) —
mendukung perbaikan pada sampel; kohor akan menghasilkan estimasi kohor.
Setiap ukuran wajib mencantumkan pembilang dan penyebutnya
(mis. 0/31 confirmed salah; 31/98 relevan-teraudit confirmed).
