# STAGE79 — Capture→IR scene nyata: coloniazacamil.com (clock-driven + arming)

**Status:** sesi capture→IR (kelanjutan STAGE78; paket ratifikasi: "capture→IR
untuk scene nyata dengan pola bukti identik").
**Kasus:** coloniazacamil.com — docHeight 900 (**tanpa scroll**); alur situs:
hero tipografi → klik **Discover** (arming) → fly-through kamera di atas
model 3D kampung (`models/compressed/model.glb`, 5,5 MB, 1,66 juta segitiga)
→ tiba. Ini kasus pertama sumbu **τ murni** (clock driver) dengan pemicu
arming ala R-A.

## 1. Protokol capture referensi (frozen)

1. Muat situs (1440×900), tunggu scene siap (canvas + indikator hero).
2. Snapshot τ0 (hero, pra-arming).
3. **Arming**: klik tombol Discover (refusal-check gaya R-A: bukan navigasi/
   submit); τ dihitung dari momen klik (t=0).
4. Sampel canvas tiap 2 dtk hingga 60 dtk; deteksi anchor pakai stabilitas
   gaya R-D (dua sampel berurutan Δcensus < 0,002 → kamera beku = anchor
   akhir); anchor tengah = sampel dengan perubahan terbesar di paruh pertama.
5. Referensi = screenshot canvas penuh pada anchor terpilih + timeline τ
   terukur. Provenance: harness terinstrumentasi, fresh-load.

## 2. IR scene clock-driven (skema v0.1)

```jsonc
{
  "version": "scene-ir/0.1",
  "stage": { "kind": "webgl", "model": "models/zacamil.glb" },
  "drivers": { "scroll": "none", "clock": "synthetic", "arming": "click" },
  "anchors": [
    { "tau": 0,    "armed": true, "state": { "camX": .., "camY": .., "camZ": .., "targetY": .. } },
    { "tau": T1,   "armed": true, "state": { ... mid-flight ... } },
    { "tau": T2,   "armed": true, "state": { ... landed ... } }
  ],
  "reference": { "dir": "runs/stage79-zacamil/reference", "frames": ["tau0.png", ...] }
}
```

- Keadaan = pose kamera (posisi + tinggi target) — di-FIT terhadap referensi
  (iterasi visual terbatas; parameter asli situs tidak tersedia). Provenance
  fit dicatat di IR (`fit: {rounds, tolerance}`).
- Arming: eksekutor memulai dari keadaan pasca-klik; keadaan pra-arming bukan
  wilayah eksekutor scene (hero DOM = di luar cakupan, dideklarasikan).

## 3. Paritas struktural (frozen — bukan piksel-exact)

Pixel-exact tidak diklaim (parameter kamera asli situs tidak tersedia; fit
visual). Paritas v0 = STRUKTURAL, ambang beku sebelum bukti:

| Kanal | Ambang |
|---|---|
| Rasio non-latar canvas | ±0,05 dari referensi |
| Luminans rata-rata | ±8 dari referensi |
| centroid region non-latar (x,y) | ±8% dimensi dari referensi |
| Settle | census ganda 250 ms Δ < 0,002 + rotasi/pose beku |

Determinisme: seluruh anchor di-replay 2× fresh-load → hasil identik.

## 4. Kriteria keluaran sesi — HASIL

1. **Referensi terinstrumentasi** ✅ — `runs/stage79-zacamil/timeline.json`
   (partial jujur: watchdog 300 dtk memotong sampling; 19 sampel sensus
   lengkap) + `reference/tau0.png` (anchor mid/end **tidak terbentuk** —
   sampling partial; dinyatakan jujur, bukan dianggap ada).
2. **IR derivation + fit terprovenance** ✅ — `scene-ir-zacamil.json`
   (scene-ir/0.1: camera pose, background, lights, `ambientBand`);
   fit 4 putaran tercatat: **lum 173,7 → 154,7 → 142,3 → 132,2 → 126,85**
   (band [119,06–127,83]), toleransi §3 tidak diubah.
3. **Bukti eksekutor** ✅ — `runs/stage79-zacamil/proof.json`:
   **pass ×2 fresh-load, deterministik** (ratio 0,9949 |Δ0,031|≤0,05;
   lum 126,85 di dalam band; centroid ±0,002 ≤0,08; komposisi stabil).

## 5. Batas jujur

- Paritas struktural ≠ piksel-exact: menjamin komposisi/pose kamera pada
  kelas yang sama, bukan render identik.
- Hero DOM situs (tipografi landing) dan tur terpandu ROUTES/PRESENT di
  luar cakupan eksekutor scene v0.1 — dideklarasikan, tidak disembunyikan.
- Referensi bergantung pada muatan situs hidup; variasi load dilaporkan
  (pola R-D: band ambient — stabil atau vacuous jujur dengan alasan).

## Pelajaran proses (jujur)

1. **Kelas situs**: coloniazacamil = explorer interaktif (bukan timeline
   otomatis). Arming satu klik hanya membuka explorer steady dengan gerak
   ambient; tur terpandu (ROUTES/PRESENT) memakai kontrol custom yang tidak
   terjangkau selector sederhana → dideklarasikan batas (tidak dikejar).
2. **Referensi scene ambient = BAND, bukan frame**: komposisi beku
   (ratio rentang 0,0005; centroid 0,0001–0,0002) sementara luminans
   beredar (119–128). Generalisasi lantai ambient R-D ke IR: referensi
   direkam sebagai band per kanal; parity = nilai kandidat di dalam band
   + toleransi struktural §3.
3. **Anti-hang harness** (aturan baru STAGE79): `page.evaluate` pada
   halaman yang main-thread-nya disaturasi render software menggantung
   tanpa batas — piksel via `page.screenshot` (compositor), census via
   halaman pembantu idle ber-race 5 dtk; watchdog menulis timeline
   PARSIAL sebelum keluar (bukti tidak dibuang).

## Log

- 2026-11-18 — Protokol capture + ambang paritas struktural dibekukan
  sebelum capture referensi dijalankan.
- 2026-11-18 — Amandemen §1 (terukur, bukan tuner): headless Chromium
  merender 1,66 juta segitiga via SwiftShader (software GL) — satu frame
  >10 dtk sehingga screenshot 10 dtk tidak pernah selesai begitu fly-through
  berjalan (bukti: tau=2 dtk overlay berhasil, tau≥4 dtk semua timeout).
  Amandemen: viewport 960×600 DPR 1, langkah sampling 4 dtk, timeout
  screenshot 45 dtk, watchdog 420 dtk. Alasan = anggaran render software,
  bukan penyetelan hasil.
- 2026-11-18 — Keluaran sesi terpenuhi (§4): fit 4 putaran konvergen,
  eksekutor pass ×2 deterministik terhadap band ambient situs hidup.
  Rantai ratifikasi tuntas: R-D (sertifikasi visual) → STAGE77 (kontrak
  v2) → STAGE78 (eksekutor IR sintetis) → STAGE79 (capture→IR scene nyata).
