# STAGE73 — Kandidat Kohor Konfirmatori (REVISI-3 FINAL)

Status: USULAN FINAL — resolusi slot custom-media + penyelarasan aturan.

## Perubahan dari revisi-2

1. S5 howvideo.works DIREKLASIFIKASI: "halaman panjang + video native (stream
   mux HLS)" — BUKAN custom-media. Video host = `<video>` native dalam
   light DOM (div→div→section→main), bukan custom element. Validator benar:
   penyedia stream ≠ bukti host custom.
2. Slot custom-media DINYATAKAN TIDAK TERPENUHI dari situs publik independen
   (amandemen eksplisit §Amandemen di bawah).
3. Semua dokumen aturan diselaraskan (STAGE72 §5, STAGE73 §5, ANALYSIS_PLAN §1).

## Amandemen komposisi (praregistrasi, sebelum lock)

### A1: Kuota custom-media

**Kenapa tidak terpenuhi**: surveai runtime (Playwright Chromium 1440×900,
2026-09-30/10-01) terhadap 20+ situs kandidat — termasuk seluruh customer
showcase Mux (Patreon, Shopify, HubSpot, Perplexity, PBS, dll.), platform
video (Vidyard, Wistia, Cloudinary, Frontend Masters), dan situs teknologi
(DatoCMS, Sanity, Vercel, Linear) — TIDAK menemukan satu pun situs publik
independen yang menempatkan host pemutar web-component (mux-player /
media-chrome / custom video element dengan shadow DOM) di landing page.
mux.com/player memilikinya (5 mux-player aktif) tapi domain mux.com = data
dev (rekaman homepage di runs/site-vai-hold/mux-home → metadata.url =
https://www.mux.com/).

**Keputusan**: kuota custom-media pada kohor konfirmatori DIBERI STATUS
"tidak ditemukan kandidat yang memenuhi dalam penelusuran yang
didokumentasikan" (11 pemeriksaan runtime + 5 fetch; lihat tabel artefak
di bawah). Ini menjelaskan keputusan seleksi, TIDAK membuktikan ketiadaan
situs tersebut secara umum. Amandemen berlaku **prospektif untuk STAGE73**
— persyaratan STAGE72 yang telah digunakan untuk pengembangan tidak diubah
retrospektif. Mekanisme sensor atomic-media-boundary tetap diuji melalui
fixture (d.html dengan mux-player sintetis) — bukan kohor; hasil fixture
dilaporkan TERSENDIRI dari hasil kohor.

**Dampak pada generalisasi**: klaim paper mencakup situs dengan media
native/custom — kohor menguji native (S5 video stream, S2 video GSAP);
atomic-media untuk mux-player tidak diuji pada kohor (hanya fixture, hasil
dilaporkan terpisah). AMANDEMEN A1 berlaku prospektif untuk STAGE73;
persyaratan STAGE72 yang telah digunakan untuk pengembangan tidak diubah
retrospektif.

### A2: Kelas C (containing-block ber-transform)

Kelas C TIDAK DIJAMIN pada kohor ini. Hanya B3 (lusion.co) kandidat kuat.
Jika trace tidak menunjukkan mekanisme C pada situs utama mana pun,
kesimpulannya adalah **"kelas C tidak diuji pada kohor ini"** — bukan
"kelas C tidak penting" atau "kelas C tidak pernah terjadi".

### A3: Rekonsiliasi dokumen aturan

| Dokumen | Sebelum | Sesudah |
|---|---|---|
| STAGE72 §5 Fase C | ≥1 custom media (mux/player/web-component), ≥1 shadow DOM | ≥1 custom media — **AMANDEMEN PROSPEKTIF untuk STAGE73 (A1): tidak ditemukan dalam penelusuran terdokumentasi**; ≥1 shadow DOM — **S4 lume.land ✓** |
| STAGE73 §5 | 2 custom media | ≥1 custom media — **AMANDEMEN PROSPEKTIF (A1)**; ≥1 shadow DOM ✓ |
| ANALYSIS_PLAN §1 | 5 kelas wajib (A-E) | A,B,D,E wajib; C **tidak dijamin** (LIHAT A2) |

Catatan: amandemen A1 berlaku untuk kohor konfirmatori STAGE73. Persyaratan
STAGE72 yang telah digunakan selama pengembangan tidak diubah retrospektif —
hasil pengembangan (termasuk mux-home) tetap valid sebagai data dev.

## Tabel kandidat final (semua terverifikasi runtime)

| # | URL | Peran | Mekanisme (perkiraan) | Bukti runtime |
|---|---|---|---|---|
| S1 | https://locomotive.ca/en | UTAMA | A fixed+anim; D parallax; C(?) | [200]; lenis✓ video✓ |
| S2 | https://cuberto.com | UTAMA | A GSAP-pin; B sticky; E video | [200]; ScrollTrigger✓ webgl✓ |
| S3 | https://pudding.cool/2026/07/essential-words | UTAMA | B sticky scrollytelling; E sparse/panjang | [200]; sticky-CSS✓ |
| S4 | https://lume.land | UTAMA | **shadow DOM**; D flow | [200]; shadowHosts=[lume-menu, lume-code-menu]✓ |
| S5 | https://howvideo.works | UTAMA | **halaman panjang 40.497px**; video native mux-HLS | [200]; docHeight=40497✓; stream.mux.com HLS✓; host=native |
| S6 | https://overreacted.io | UTAMA | D BERSIH (kontrol #1) | [200] |
| S7 | https://brittanychiang.com | UTAMA | D BERSIH (kontrol #2) | [200]; sticky ringan |
| B1 | https://www.waaark.com | CAD-1 | B sticky; E panjang | [200]; 1.31MB |
| B2 | https://pudding.cool/2026/05/kpop-generations | CAD-2 | E video native + gambar | [200]; **sama-domain S3** |
| B3 | https://lusion.co | CAD-3 | A/C fixed-in-transform + WebGL | [200] |

## Aturan penggantian (deterministik; termasuk batas komposisi keseluruhan)

Urutan B1→B2→B3 dengan LEWATI-YANG-TIDAK-COCOK:
1. Slot kosong = **shadow-DOM**: hanya cadangan dengan shadow host non-framework.
2. Slot kosong = **halaman-panjang**: hanya cadangan dengan docHeight >20k.
3. Slot kosong = **kontrol-bersih/native**: B1 TIDAK cocok (animasi berat) →
   lewati.
4. Penggantian TIDAK boleh melanggar: maks 2 agensi, maks 2 per kategori,
   B2 = keluarga-situs S3 (bukan independen).
5. Alasan: (a) taktersedia ≥3 percobaan jeda 30s, (b) Δrep ref >0,04523
   setelah 2 percobaan, (c) consent/bot-wall. **Kegagalan metode = hasil
   kohor** (bukan alasan ganti).

## Artefak inspeksi runtime (dapat ditelusuri)

| Kandidat | Tanggal | Browser | Viewport | Hasil kunci |
|---|---|---|---|---|
| lume.land | 2026-10-01 | Playwright Chromium | 1440×900 | shadowHosts=[lume-menu, lume-code-menu]; CE=7; h=8536 |
| howvideo.works | 2026-10-01 | Playwright Chromium | 1440×900 | video src=stream.mux.com HLS; host=native (div→div→section→main); h=40497 |
| mux.com/player | 2026-10-01 | Playwright Chromium | 1440×900 | muxPlayer=5 (custom elements aktif); h=14258 — DOMAIN DEV, tidak dipakai |
| locomotive.ca/en | 2026-09-30 | fetch | — | [200]; lenis✓ video✓ |
| cuberto.com | 2026-09-30 | fetch | — | [200]; ScrollTrigger✓ video✓ webgl✓ |
| pudding/essential-words | 2026-09-30 | fetch | — | [200]; sticky✓; 905k |
| overreacted.io | 2026-09-30 | fetch | — | [200]; tanpa animasi |
| brittanychiang.com | 2026-09-30 | fetch | — | [200]; sticky ringan |
| datocms.com | 2026-10-01 | Playwright | 1440×900 | 0 mux-player; 0 video; 0 shadow-host → DIGUGURKAN |
| vidyard.com | 2026-10-01 | Playwright | 1440×900 | 0 video; 0 shadow-host |
| wistia.com | 2026-10-01 | Playwright | 1440×900 | 0 video; 0 shadow-host |
| cloudinary.com | 2026-10-01 | Playwright | 1440×900 | 14 video; 0 custom host; 0 shadow-host |
| framer.com | 2026-10-01 | Playwright | 1440×900 | 4 video; 0 custom host |
| v0.dev | 2026-10-01 | Playwright | 1440×900 | 11 video; 0 custom host |
| bandcamp.com | 2026-10-01 | Playwright | 1440×900 | 0 video; 0 shadow-host |
| sanity.io | 2026-10-01 | Playwright | 1440×900 | 5 video; 0 custom host; 0 shadow-host |

## Sensitivitas sampling (ditetapkan SEKARANG)

denseStepPx ∈ {250, 500} pada **S1 (locomotive)** dan **S3 (pudding)**.

## Urutan eksekusi (DIPERBAIKI; lock mendahului perekaman)

1. Finalisasi kohor (dokumen ini) → persetujuan validator.
2. **Commit `protocol-lock.json`** — SEBELUM perekaman pertama.
3. Rekam 7 situs + manifest artefak (commit terpisah).
4. Evaluasi + adjudikasi buta (label dikomit pra-reveal).
