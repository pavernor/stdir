# STAGE114 — Wave 3 (Sondaven B2+B4+B5): stop menaik + plateau, kanvas tinggi terpotong presisi, budget & telemetri probe

**Status:** WAVE 3 SELESAI — siap review, **belum di-commit**
**Date:** 2026-11-27
**Baseline HEAD:** `31eebd0` (Wave 2; CI run `45906827964` **success**, kedua job) — https://github.com/pavernor/stdir/actions/runs/45906827964
**Bukti:** `runs/stage114/wave3/proof.json`, `runs/stage114/wave3/sondaven/` (probe + app + verify2), `runs/stage114/logs/*`, dokumen ini

---

## 1. Langkah 1 — Commit + CI Wave 2 ✅

- Commit `31eebd0` di-push ke `master` (`5f3bedf..31eebd0`); `runs/` tetap ter-ignore.
- **CI run `45906827964` pada `31eebd0`: `completed success`** — `Typecheck & Test Suite (24 suites)` ✓, `Rust CLI (stdir-cli)` ✓.

## 2. Perubahan Wave 3 (semua generik; ambang evaluasi tidak disentuh)

| Area | Perubahan |
| --- | --- |
| **B2** `src/probe/scroll-sampler.ts` | Stop visual (`0.25/0.5/0.75`) digabung ke grid coarse **menaik sejak awal** — tidak ada lompat mundur di akhir sweep. `durationStats` (min/p50/p95/max) durasi sampel dense → `denseAdaptive.sampleMs`. |
| **B2** `src/probe/extractor.ts` | `plateauBoundaryIndexes` — dekimasi kini melindungi keyframe **terakhir dari setiap run nilai-konstan panjang ≥2** (ujung plateau), dengan flow-deviation (abaikan viewportY yang mengalir wajar saat scroll). |
| **B4** `src/probe/extractor.ts` | `canvasIntersectsViewport` pre-check sebelum `waitForCanvasSettle` & tangkapan frame (target off-screen langsung settled, 0 ms). Kanvas lebih tinggi/lebar dari viewport direkam **terpotong viewport** dengan `shotCrop`/`crop` per frame (offset relatif kotak elemen; `tryWriteCanvasDataUrl` memotong buffer saat crop). Kanvas berinduk sticky/fixed di-`scrollIntoView` terhadap scrollport-nya. Pre-check juga pada video per stop. |
| **B5** `src/probe/extractor.ts`, `scroll-sampler.ts` | Penanda fase bertimestamp di `probe.log` + `metadata.phaseBreakdownMs`; `snapshotDynamicMedia` mencatat durasi per target (terbesar) + anggaran 120 dtk/target; deadline `waitForCanvasSettle` ditegakkan **per-poll** (tidak melar ke 25–35 dtk); `sampleMs` per dense scan. |
| **B4 render** `src/compiler/react-generator.ts`, `src/dsl/*` | `shotCrop`/`crop` diteruskan ke generator: frame terpotong dirender pada koordinat/ukuran potongan (`object-position` negatif + width/height potongan), **tidak diregangkan** ke kotak penuh. |
| Test baru | pruner Test 17 (plateau), 18 (pre-check + deadline per-poll), 19 (kanvas tinggi terpotong + crop presisi); scroller 3p-b (stop menaik, urutan y non-tururn) + B5 durationStats. |

## 3. Hasil re-probe Sondaven (`runs/stage114/wave3/sondaven/`, **probe 4344 dtk vs RAW 3498 dtk** — naik karena dense kini lebih jujur; lihat breakdown)

**Breakdown fase (telemetri baru, `phaseBreakdownMs` + log):** load+calibrate 148,8 dtk → **dense-scan 1344 dtk (p50 4,6 dtk/sampel, p95 21 dtk, max 25,6 dtk, n=204)** → reference-frames 335 dtk → snapshot-dynamic-media sisanya (20 target, terbesar canvas-9 202,8 dtk; total 2499 dtk, banyak melewati anggaran 120 dtk → tercatat jujur). Dibanding RAW: dense scan dulu “murah” karena sampel diabaikan cepat; kini sampleMs menunjukkan halaman jank (main thread WebGL software-rendering), dan anggaran per-target mencegah satu kanvas menghabiskan puluhan menit.

Verdict: RAW `fail 22/8/1/0` → wave1 `fail 30/1/1/0` → **wave3 `incomplete 28/0/1/0`** (0 fail; det ×2):

| Stop | RAW | wave1 | wave3 |
| --- | --- | --- | --- |
| visual:0.00 | PASS 0,8662 (0,5933) | PASS 0,9390 (0,8146) | PASS 0,9369 (0,8080) |
| visual:0.25 | PASS 0,9695 (0,8627) | PASS 0,9750 (0,8874) | PASS 0,9733 (0,8794) |
| visual:0.50 | PASS 0,7901 (0,2692) | PASS 0,7941 (0,2831) | **PASS 0,9168 (lift 0,7077)** |
| visual:0.75 | **FAIL 0,7142 (−0,0078)** | FAIL 0,7161 (−0,0011) | **PASS 0,9667 (lift 0,8824)** |
| visual:1.00 | PASS 0,9403 (0,5558) | PASS 0,9588 (0,6935) | PASS 0,9590 (0,6954) |
| `pin:` | FAIL drift 75,9 px | PASS 0 px | **PASS 0 px** |
| layout fails | 6 | 0 | **0** |
| spill desktop 1440 | 4,7% | 2,9% | **2,9%** (sisa trek galeri di dalam kontainer terklip) |

- **B4 terbukti:** `visual:0.75` PASS (0,9667) — kanvas `elem_378` (960 px > viewport) kini terekam (`canvas-canvas-11.png` + frame per stop dengan crop), begitu pula `elem_148`/`elem_163` (berinduk sticky) yang kini punya shot + frames. Media 66/66.
- **B2 terbukti sebagian:** `elem_2` kini hanya punya state `y=0` pada s=0, 0.25, 1.0 (state hantu di 0.25 masih ada satu: `0.2500: y=0 v=1` di antara `0.2473: −76` dan `0.2500: −76` — satu sampel transisi), pin PASS (drift 0). Layout semua PASS.
- Offline det ×2 PASS semua viewport.

## 4. S5 (`@0.25` unverified) — deret `stabilitySeries` & diagnosis pasti

Dari trace baru: stop 0.25 `settleClass=unstable, stable=false, last=1, stabilitySeries=[1, 1]` (hanya 2 sampel dalam 21,6 dtk — streak 3× tidak tercapai), stop lain `stable` series [1,1,1]. **Penyebab pasti dari time-arm:** pada jendela scroll 0.25, `elem_2` (nav) bergerak `y: 0 → −76` antara t=1…938 ms lalu diam total sampai t=6228 (sama untuk `elem_31/32` opacity 0→1, `elem_80`, `elem_117`). Artinya halaman **memang sempat bergerak saat tiba di 0.25** (entrance/scroll-linked yang baru selesai ~1 dtk setelah lompatan), lalu benar-benar diam (last=1). Ini **bukan loop abadi** (tidak seperti Floema worker-canvas) — hanya frame yang direkam saat masih bergerak. `stabilitySeries` sekarang cukup untuk diagnosis ini tanpa re-probe.

**Tindak lanjut kecil (opsional, Wave 4):** perpanjang `stabilityDeadlineMs` stop-0.25 atau tunggu settle tambahan setelah lompatan bila `lastStability ≥ 0.995` namun streak < 3 (kasus “provisional” yang sudah ada di evaluator akan menilainya; `frames settled` akan tetap `unverified` sampai streak 3×, itu memang kontrak). Tidak saya ubah karena menyentuh ambang/protocol — menunggu persetujuan.

## 5. Suite lokal & zero-regression Wave 3

- `npx tsc --noEmit` 0 galat; `npm test` exit 0 (24 suite, Test 17–19 + 3p-b + B5 baru); `cargo test --release` 17/17.
- Unit baru **gagal di baseline `31eebd0` pada level asersi/tipe** (`runs/stage114/logs/unit-on-baseline-wave3-*.log`, ringkasan `unit-on-baseline-wave3-SUMMARY.txt`): Test 17 (ekspor `plateauBoundaryIndexes`), Test 18 (ekspor `canvasIntersectsViewport` + deadline), 3p-b (`sampleMs`), B5 (`durationStats`); varian direct sama. Catatan jujur: blok Test 19 saat dijalankan sendirian di baseline memicu `TypeError: plateauBoundaryIndexes is not a function` (ia memanggil Test 17) — itu juga bukti fail-on-baseline, walau satu varian sempat timeout pada mesin bersama (dibunuh bersih; worktree dipulihkan).
- **Zero-regression ×2** (trace beku): stage96 `4/4 fullPass, 4/4 zeroFail, 4/4 export, det`; stage95 `6/7 fullPass, 6/7 zeroFail, det` — **lume-land tidak terganggu** (42/2 sama seperti baseline).

## 6. Residual jujur

1. S5 `@0.25` masih `unverified` (lihat §4 — penyebab pasti sudah terukur; perbaikan = perluas protokol streak, bukan kode builder).
2. Probe Sondaven masih 4344 dtk (dense scan paling besar, wajar pada halaman WebGL software-rendering; kini terukur per sampel dan per target). Bila perlu dipangkas lagi, opsi berikutnya adalah coarse step adaptif yang lebih agresif — sengaja tidak saya lakukan demi akurasi dense.
3. B6 (label statistik `@0.75`) tetap ditunda — margin sudah tidak lagi krusial karena 0.75 kini PASS 0,9667.
