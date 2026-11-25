# STAGE109 — Multi-Phase `denseRaster` (showcase yang berubah fase per stop, kasus clerk)

**Status:** CLOSED (commit `5ae2b40`, 2026-11-25) — dieksekusi dalam mode orkestrator; hasil diverifikasi ulang dan dilaporkan jujur
**Date:** 2026-11-25
**Baseline HEAD:** `757c38c` (master, STAGE108 + cleanup)
**Result HEAD:** `5ae2b40` (STAGE109 + STAGE110)

---

## 1. Bukti (wave-3, `runs/stage109-blind-wave3/traces/clerk/trace.json`)

- Hero card `elem_74` (1200×698) SUDAH ter-`denseRaster` (STAGE105) dengan 1 shot statis (s=0).
- Visual clerk masih fail 4/5 stop dengan skor tinggi (0.81–0.91) tetapi **lift negatif** —
  kandidat@0.25 justru lebih mirip `reference@0.75` (lift 0.1836 vs null itu): konten showcase
  clerk (komponen interaktif) **berubah fase antar stop**, sedangkan kandidat membeku di fase s=0
  dari shot tunggal. `edge=0.518` di 0.25 adalah sinyal konten berbeda.
- Pola yang sudah terbukti: `canvasFrames` multi-phase (STAGE99) untuk svg/canvas.

## 2. Kontrak Perubahan (minimal, umum, tanpa hardcoding situs)

1. **Probe — `src/probe/extractor.ts`, cabang `kind === 'dense'`:** bila `denseScan` aktif dan
   `settled.settledOffsets` tersedia (≥2 stop), ambil juga frame per stop
   (`dense-<idx>-s<px>.png`) dengan jalur waypoint progresif + `pumpUntilSynthetic` +
   `freezePage`/`unfreezePage` yang sama seperti cabang svg/canvas (STAGE99). Simpan ke
   `item.canvasFrames` bila `frames.length >= 2 && maxSize − minSize > 512` (gate yang sama —
   tidak diubah). Shot statis s=0 tetap menjadi frame pertama (progress 0).
2. **Hilir — `src/dsl/build-stdir.ts`:** izinkan `canvasFrames` untuk node `denseRaster`
   (bukan hanya canvas/svg/video): perluas kondisi binding `element.shot`/`canvasFrames`
   di ~L2849/L2864 agar `denseBoundIds.has(element.id)` ikut. Anti-double-paint tetap: bila
   multi-phase aktif, child parsial tetap di-suppress seperti biasa.
3. **Batasan keras:** ambang beku utuh; tanpa hardcoding situs; `runs/cohort75/*`,
   `runs/stage95-*` … `runs/stage109-*` tidak dimodifikasi (run baru ke `runs/stage109-*`);
   `vite preview` dimatikan; temp dibersihkan.

## 3. Kriteria lulus

1. Unit test baru (`pruner-instrumented`/`build-stdir.test.ts` Test 54): elemen `denseRaster`
   dengan `canvasFrames ≥ 2` → spec mengikat `canvasFrames` (bukan hanya `visual.src`); tanpa
   frames → fallback ke `visual.src` seperti sekarang.
2. `npm run typecheck && npm test` PASS; `cargo test` 16/16.
3. Re-export trace clerk wave-3 ke dir baru + re-probe live clerk ke `runs/stage109-*/`:
   ukur perbaikan `visual:0.00..1.00`, laporkan jujur.
4. Zero-regression ×2 det: stage96 (4/4 + export 4/4), stage95 (6/7, 0 vacuous, 7/7 det), lift identik.
5. Proof di `runs/stage109-dense-multiphase/proof.json`; dokumen CLOSED; commit eksplisit; push.

---

## 4. Hasil Aktual (Terverifikasi pada `5ae2b40`)

- **STAGE109 (`denseRaster` multi-phase):**
  - `src/probe/extractor.ts` kini merekam frame per stop untuk kontainer `dense` dengan waypoint progresif + freeze (sama seperti STAGE99) dan gate variance `> 512 byte` yang tidak diubah.
  - `src/dsl/build-stdir.ts` mengizinkan `denseBoundIds` mengikat `canvasFrames` (Test 54a/54b).
  - Re-probe live `clerk` (`runs/stage109-dense-multiphase/app-live`): kontainer dense terekam (`elem_74/330/392`), namun frame per stop byte-identik dengan base sehingga gate dengan benar menolak `canvasFrames` (tidak ada regresi).
- **STAGE110 (`networkidle` per stop di lengan referensi):**
  - `src/probe/scroll-sampler.ts`: `captureSettledFrames` menunggu `networkidle` bounded 3000ms + 350ms per stop sebelum memfoto referensi.
  - Re-probe live `clerk` (`runs/stage110-lazy-iframe/app-live`): skor visual tidak berubah (**33/4**, `visual:0.25` lift masih `0.1836`). Panel kosong pada referensi adalah state settle bawaan situs; tidak di-patch paksa.
- **Wave-3 blind (`runs/stage109-blind-wave3/proof.json`, 4 situs diukur lengkap, `zeroTouchDiffEmpty=true`, `det=true`):**
  - `dixonbaxi`: **PASS 33/0/0/0**, det ×2, export PASS (`31/31` media, `0.0%` spill).
  - `stripe`: **FAIL 34/4/0/0** (`layout:elem_2`, `layout:elem_27`, `visual:0.25`, `visual:0.50`), det ×2, export PASS (`41/41` media, `0.0%` spill).
  - `clerk`: **FAIL 33/4/0/0** (`visual:0.00/0.25/0.50/1.00`), det ×2, export PASS (`60/60` media, `0.0%` spill).
  - `raycast`: **FAIL 17/16/0/0** (`reference: scroll settle`, `layout:elem_5..15,17`, `visual:0.00/0.50/0.75`), det ×2, export PASS (`75/75` media, `0.0%` spill) — probe ulang berhasil penuh tanpa perlu fallback `framer.com`.
  - Ringkasan wave-3: `visualFullPass=1/4`, `visualStops=11/20`, `exportPass=4/4`, `vacuous=0`, `unverified=0`, `deterministic=true`.
- **Verifikasi test & zero-regression:**
  - `npm run typecheck`: exit 0 (`tsc --noEmit` bersih).
  - `npm test`: exit 0 (**24/24** suite di `package.json`).
  - `cargo test`: **16/16** PASS.
  - Zero-regression terbaru: `stage96` **4/4 PASS + export 4/4 + det ×2**; `stage95` **6/7 PASS, 0 vacuous, 7/7 det ×2** (total **10/11 PASS**; `lume-land` FAIL `42/2/0/0` akibat drift live situs yang dibuktikan A/B).
  - CI: workflow GitHub Actions baru ditambahkan di `.github/workflows/ci.yml` (`typecheck` + `npm test` 24 suite + `cargo test`). Sebelumnya repo `pavernor/stdir` memang belum memiliki workflow CI sama sekali.
