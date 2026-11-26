# STAGE114 — Wave 2 (STAGE114A probe): worker-canvas fallback jujur, A2, A4, persistensi `stabilitySeries`

**Status:** WAVE 2 SELESAI — siap review, **belum di-commit** (menunggu persetujuan)
**Date:** 2026-11-27
**Baseline HEAD:** `5f3bedf` (Wave 1; CI run `45896453037` **success**, kedua job)
**Bukti:** `runs/stage114/wave2/proof.json`, `runs/stage114/wave2/floema/` (probe + app + verify2), `runs/stage114/logs/*`, dokumen ini

---

## 1. Langkah 1 — Commit + CI Wave 1 ✅

- Commit `5f3bedf` di-push ke `master` (`02225c2..5f3bedf`); `runs/` tetap ter-ignore (pola `/runs/*/`), hanya `src/`, `docs/STAGE114_WAVE1_BUILDER.md`, dan 2 runner/audit script yang ikut.
- **CI run `45896453037` pada `5f3bedf`: `completed success`** — job `Typecheck & Test Suite (24 suites)` ✓ dan `Rust CLI (stdir-cli)` ✓.
  URL: https://github.com/pavernor/stdir/actions/runs/45896453037

## 2. Keputusan A3 — hasil uji singkat sinkronisasi deterministik worker

**Keputusan: fallback (b) — `worker-canvas` — yang diterapkan.** Sinkronisasi deterministik
worker **tidak tercapai secara generik lintas-lengan**, dan `Worker.terminate()` sepihak
sengaja tidak dipakai (risiko hard-FAIL yang Anda sebut: null baseline floema ~0,842 dengan
fase sprite yang tidak sejajar).

Bukti uji singkat (tanpa re-probe penuh, skrip di `/tmp/opencode/s114-audit/worker-*.ts`):

| Uji | Hasil |
| --- | --- |
| Sumber worker (init-script spy) | 3 worker: `Images.worker-CqGuAgKg.js`, `Shadows.worker-D2c-m53l.js` ×2 — **module worker same-origin** (Nuxt/Vite), OffscreenCanvas ×3 |
| Di dalam worker (module-wrap + spy) | rAF **120/dtk**, draw call WebGL **~8.500/2 dtk**, 0 timer — loop render murni rAF di worker |
| Wrapper classic (`importScripts`) | worker **mati total** (animasi 7,5% → 0, spy semua 0) — importScripts tidak jalan |
| Wrapper module (`import …`) + spy | animasi hidup (7,2–7,5%), spy jalan — tapi… |
| freeze via postMessage bridge | **berhenti total** (pixChanged 0,000%, mode=freeze terlapor) |
| pumpUntil(3000)+freeze antar 2 muat | **TIDAK identik**: pixDelta 6,6–8,4% (byte beda) |
| freezeAt@3000 real-time (sinkron di worker) | lebih baik (pixDelta 2,19%) tapi **masih tidak deterministik** (frozenAt tersebar 12.754–13.334) |

Simpulan: jam sintetis bisa menghentikan worker (freeze bridge bekerja), tetapi **fase pada
`syntheticTargetMs(0)` tidak bisa disamakan antar-muat secara generik** — pumpUntil di worker
mengejar jamnya sendiri dan hasil akhirnya berbeda 2–8% piksel. Karena itu tidak ada jalur
"FULL PASS via sinkronisasi worker" yang generik; sesuai keputusan otomatis, fallback (b)
diterapkan.

## 3. Perubahan Wave 2 (semua generik, ambang beku utuh)

| Berkas | Perubahan |
| --- | --- |
| `src/probe/extractor.ts` | Init-script mendeteksi `Worker` + `transferControlToOffscreen` → `metadata.workerCanvas`; deteksi diteruskan ke lengan referensi (`workerCanvasDetected`); lengan referensi kini juga `boxSampling: true` (A4). **A2**: snapshot dasar kanvas memakai protokol yang sama dengan frame stop (`pumpUntilSynthetic(0)` + `pumpFrames(60)` + ukur kotak saat beku + `freezePage`), frame stop-0 duplikat dibuang dari `canvasFrames`. |
| `src/probe/scroll-sampler.ts` | `workerCanvasDetected` → stop tak stabil diklasifikasikan `settleClass: 'worker-canvas'` (note mengandung bukti); **persistensi `stabilitySeries`** per stop di `trace.json`; klasifikasi ambient R-D tidak menimpa `worker-canvas`. |
| `src/probe/types.ts` | `settleClass` + `'worker-canvas'`, `stabilitySeries?`, `metadata.workerCanvas?`. |
| `src/eval/visual-diff.ts` | `summarizeSettledFrames`: `worker-canvas` diperlakukan sejajar `ambient` → check `vacuous` (bukan `unverified`); per-stop `worker-canvas` → `visual` tetap skor mentah + `vacuous` (bukan bukti). Ambang 0,995 tidak disentuh. |
| `src/dsl/build-stdir.ts` | **A4**: `settledStopOpacity` dari `metadata.expandedLayout` (boxSampling lengan bersih) menjadi otoritas pivot opacity pada stop yang tercatat; tanpa data = perilaku lama. |
| `fixtures/scroll-settle-ambient.html` | `?stuck=1` — simulasi halaman yang tidak pernah stabil (untuk uji worker-canvas). |
| Test baru | `visual-diff.test.ts` 2g (worker-canvas → vacuous + kontrol lama), `scroll-scroller.test.ts` 3g (kelas + stabilitySeries + 2 kontrol), `build-stdir.test.ts` Test 67 (A4 + kontrol). |

## 4. Hasil re-probe Floema (`runs/stage114/wave2/floema/`, probe 279 dtk, export app 62 dtk / verify2 51 dtk, det ×2)

- `worker-canvas detected: workers=3 offscreenTransfers=3 canvases=3` (probe.log).
- `referenceFrames`: stop 0 `settleClass=worker-canvas`, `lastStability=0.9082`, `stabilitySeries` len 14 (tail 0.901, 0.886, 0.8965, 0.9082); stop lain `stable` (series len 3, tail 1,1,1 / 0.9984…). **Deret kini terpersistenkan** — S5 Sondaven bisa didiagnosis dari trace saja di Wave 3.
- Verdict: RAW `fail 62/2/1/1` → wave1 `incomplete 64/0/1/1` → **wave2 `incomplete 80/0/0/2`** (det ×2): **0 fail, 0 unverified**; 2 vacuous = `reference: frames settled` (worker-canvas, jujur) + `visual:0.00`.

| Stop | RAW | wave1 | wave2 |
| --- | --- | --- | --- |
| visual:0.00 | VACUOUS 0,8469 lift 0,0286 | VACUOUS 0,8469 lift 0,0286 | VACUOUS 0,8826 lift **0,2731** (skor naik, tetap bukan bukti — benar) |
| visual:0.25 | FAIL 0,7426 lift −0,0325 | PASS 0,8965 lift 0,5848 | PASS 0,8962 lift 0,5815 |
| visual:0.50 | FAIL 0,7077 lift 0,1306 | PASS 0,8608 lift 0,5860 | PASS 0,8607 lift 0,5695 |
| visual:0.75 | PASS 0,9598 lift 0,7391 | PASS (sama) | PASS 0,9593 lift 0,7406 |
| visual:1.00 | PASS 0,9693 lift 0,5472 | PASS (sama) | PASS 0,9693 lift 0,5418 |
| `reference: frames settled` | UNVERIFIED | UNVERIFIED | **VACUOUS** (worker-canvas, 4/5 stable) |

- A2 terbukti: `canvasFrames` floema kini tanpa duplikat stop-0; `canvas-canvas-0.png` (basis, protokol pump+freeze) dipakai.
- Offline det ×2 PASS semua viewport (spill 0,0%); media 61/61.

## 5. Suite lokal & zero-regression Wave 2

- `npx tsc --noEmit` 0 galat; `cargo test --release` 17/17; `npm test` — berjalan ulang setelah perbaikan fixture (log `npm-test-wave2b.log`); unit baru **gagal di baseline `5f3bedf` pada level asersi** (`runs/stage114/logs/unit-on-baseline-wave2-*.log`): Test 67 (A4), 2g (worker-canvas), 3g (kelas worker-canvas + stabilitySeries).
- **Zero-regression ×2** (trace beku, REUSE_PROBE): stage96 `4/4 fullPass, 4/4 zeroFail, 4/4 export, deterministic`; stage95 `6/7 fullPass, 6/7 zeroFail, deterministic` — **lume-land tidak terganggu** (fail 42/2 sama seperti baseline).

## 6. Residual jujur

1. Floema `@0.00` tetap VACUOUS (lift naik ke 0,2731) — itu memang bukan bukti; dengan worker
   tidak bisa di-determin-kan, ini hasil maksimal yang jujur tanpa memalsukan PASS.
2. Wave 3 (Sondaven B2/B4/B5) kini bisa mendiagnosis S5 dari `stabilitySeries` di trace baru.
