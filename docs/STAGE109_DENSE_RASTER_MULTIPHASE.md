# STAGE109 — Multi-Phase `denseRaster` (showcase yang berubah fase per stop, kasus clerk)

**Status:** OPEN → dieksekusi dalam mode orkestrator (diputuskan sendiri, hasil dilaporkan jujur)
**Date:** 2026-11-25
**Baseline HEAD:** `757c38c` (master, STAGE108 + cleanup)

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
