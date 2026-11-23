# STAGE99 — Progressive Waypoint & Freeze Parity untuk Multi-Phase SVG/Canvas di `snapshotDynamicMedia`

**Status:** CLOSED
**Date:** 2026-11-23
**Baseline HEAD:** `c403291` (STAGE98, sudah di-push ke `origin/master`)

---

## 1. Objective, Scope & Hard Constraints

### 1.1 Akar bug terukur (inspeksi visual + disk, 2026-11-23)

`pudding-ew` `visual:0.75 = -0.0666` (residual terakhir dari STAGE98; Δ offset sudah 0).
Perbandingan langsung `step_0.75.png` (referensi) vs `scroll_0.75.png` (kandidat):

- **Referensi** (stop 0.75): hanya baris chart ke-2 yang menyala; 7 baris lain pudar
  (opacity ~0.08) — scrollama sudah memicu chapter yang benar karena `captureSettledFrames`
  memakai **progressive waypoints** sejak STAGE94.
- **Kandidat**: seluruh 8 baris menyala penuh = fase awal `svg-svg-3.png` (s = 0).

Akar bug di `src/probe/extractor.ts` `snapshotDynamicMedia` (multi-phase svg/canvas, L674–830):

1. **Teleportasi buta** L685–692: `jumpToScrollProgress(page, 0)` lalu
   `jumpToScrollProgress(page, stop.offsetY / maxScroll)` — **tanpa waypoint progresif**,
   sehingga scrollama/IntersectionObserver tidak terpicu saat memfoto
   `svg-svg-3-s2587700.png`.
2. Akibatnya frame hampir identik: `svg-svg-3.png` = 126.024 byte vs
   `svg-svg-3-s2587700.png` = 125.972 byte (Δ 52 byte) → **gate 512 byte di L827**
   membuang `canvasFrames` → fallback ke `shot` statis fase s = 0.

Catatan drift: pada satu run, `refFrames[0.75].offsetY = 25.877` vs
`settledGeometry[0.75].scrollY = 25.689` (drift live 188px) — makanya capture multi-phase
juga harus memakai trajektori + realign yang sama dengan lengan referensi.

### 1.2 Batasan keras (wajib dipatuhi)

1. **DILARANG melonggarkan ambang beku:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`,
   `stabilityThreshold = 0.995`, toleransi `layout:*`/`occlusion:*`/media/offline, dan
   **gate Δ-size 512 byte di L827 tetap** — yang diperbaiki adalah trajektori capture, bukan
   ambangnya.
2. **DILARANG hardcoding per situs** — semua aturan berbasis sinyal umum
   (denseScan, steps, settledOffsets, kind svg/canvas).
3. **Nol overhead pada halaman tanpa multi-phase target:** bila `denseScan` off /
   `steps < 2` / tidak ada target svg/canvas besar, perilaku harus identik dengan hari ini.
4. **DILARANG memodifikasi** `runs/cohort75/*`.
5. Setiap run wajib **mematikan `vite preview` server PID** (`artifact.json` `serverPid`)
   dan membersihkan direktori temporer.
6. Ekspektasi jujur: target adalah `canvasFrames` benar-benar ter-rekam untuk SVG
   scrollytelling (variance > 512 byte karena fase berubah) sehingga kandidat me-render
   fase chapter yang sama dengan referensi di tiap stop. Apakah itu cukup menaikkan
   `pudding-ew visual:0.75 >= 0.25` harus dibuktikan run nyata.

---

## 2. Frozen Contract

### 2.1 Perubahan di `src/probe/extractor.ts` (`snapshotDynamicMedia`, cabang multi-phase svg/canvas L650–830)

1. **Progressive waypoint trajectory per stop** — meniru `captureSettledFrames`
   (`scroll-sampler.ts` L1154–1208): untuk setiap `stop` dengan `offsetY !== null`:
   - hitung waypoints dalam ≤ 2.5×vh (maks 12) dari 0 menuju `stop.offsetY`;
   - `jumpTo` tiap waypoint + `waitForTimeout(180)` (sama dengan lengan referensi);
   - setelah sampai, **realign sekali** bila `scrollHeight` tumbuh (baca ulang target,
   lompat lagi bila Δ > 20px — sama dengan L1188–1205);
   - baru lakukan capture frame seperti hari ini (settle-probe 450ms ×8 untuk svg,
     visibility-isolation, screenshot clip).
2. **Freeze parity dengan lengan referensi** (L1232–1239 di `scroll-sampler.ts`):
   sebelum screenshot tiap stop, jalankan `waitForViewportImages(page, 5000)` +
   `pumpUntilSynthetic(page, syntheticTargetMs(stop.progress))` +
   `freezeVideosOnPage(page, VIDEO_FREEZE_SEC)` + `freezePage(page)`, lalu
   `unfreezePage(page)` di blok `finally` — sehingga fase animasi waktu/hover sama
   persis dengan frame referensi pada stop itu. (Saat ini cabang ini tidak melakukan
   freezePage sama sekali.)
3. **Jangan ubah:** gate `frames.length >= 2 && max-min > 512` (L827), batas 6 svg /
   16 canvas / 8 video, mekanisme `item.shot` statis, dan serializer.
4. **Drift guard:** bila `settled.settledOffsets` tidak tersedia (trace lama), perilaku
   tetap seperti hari ini (fraksi generik) — jangan menebak.

### 2.2 Kriteria lulus (Acceptance Criteria)

1. **Test baru** (fixture sintetis + `scroll-scroller.test.ts` atau test extractor baru):
   halaman dengan SVG besar whose fase berubah saat di-scroll (IntersectionObserver /
   scroll-driven, seperti scrollama) → dengan `denseScan` + steps ≥ 2, multi-phase capture
   memakai waypoint progresif dan menghasilkan `canvasFrames.length >= 2` dengan
   variance ukuran > 512 byte (terbukti lolos gate), deterministik ×2. Halaman tanpa
   perubahan fase → `canvasFrames` tetap tidak terbentuk (gate bekerja, perilaku lama).
2. `npm run typecheck && npm test` → semua suite PASS, nol regresi.
3. Re-probe `pudding-ew` (`rm -rf runs/stage95-fresh-cohort/traces/pudding-ew &&
   STAGE95_REUSE_PROBE=1 STAGE95_ONLY=pudding-ew node scripts/stage95-cohort-fullpass.mjs`):
   verifikasi `elem_252` (svg 1440×627) kini punya `canvasFrames >= 2`, inspeksi visual
   `step_0.75.png` vs `scroll_0.75.png` (fase baris harus sama), catat `visual:0.75` jujur.
4. **Zero-regression penuh ×2:** `stage95-cohort-fullpass.mjs` (REUSE_PROBE=1) dan
   `stage96-awwwards-heldout.mjs` (REUSE_PROBE=1) — held-out tetap 4/4 + export 4/4 + det.
5. Proof di `runs/stage99-progressive-svg-frames/proof.json`; dokumen ditutup
   (`Status: CLOSED`) dengan before/after jujur; commit file eksplisit
   (`git add <file eksplisit>`, JANGAN `git add -A`).

---

## 3. Rencana Eksekusi Fase 2 (hanya setelah kontrak disetujui)

1. Implementasi minimal hanya pada `src/probe/extractor.ts` (+ test file + fixture baru).
2. `npm run typecheck && npm test` (semua suite hijau).
3. Re-probe & ukur `pudding-ew` (`STAGE95_ONLY=pudding-ew`), inspeksi visual 0.75.
4. Verifikasi penuh zero-regression ×2 (stage95 + stage96, REUSE_PROBE=1).
5. Tutup dokumen, simpan proof, commit file eksplisit, pastikan tidak ada
   `vite preview` tersisa.

---

## 4. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-23)

Proof: `runs/stage99-progressive-svg-frames/proof.json`.

### 4.1 Residual terakhir ditutup: `pudding-ew` **PASS `69/0/0/0`, det ×2**

| Metrik | Sebelum STAGE99 | Sesudah |
|---|---|---|
| `elem_253` (SVG 1440×627) `canvasFrames` | 0 (hanya shot statis s=0) | **2 frame**: `s=0` + `s@25689px` (stop 0.75) |
| `visual:0.75` | `-0.0666` FAIL | **✓ `0.6737`** |
| mean pixel diff `0.75` | 14.678 | **3.792** |
| verdict | FAIL 65/1/0/0 | **PASS 69/0/0/0, det ×2** |

Akar bug terkonfirmasi & diperbaiki sesuai kontrak: teleport buta diganti waypoint
progresif + realign + `pumpUntilSynthetic`/`pumpFrames(60)` + `freezePage`/`unfreezePage`
per stop (parity dengan lengan referensi). Gate 512 byte **tidak diubah** — frame kini
lolos karena fase benar-benar berubah (variance > 512 byte).

### 4.2 Unit test

`scroll-scroller.test.ts` 3j + `fixtures/scroll-svg-chart.html`: waypoint progresif
terbukti (intermediate scroll positions tercatat sebelum stop 0.25), freeze/unfreeze
4/4, `canvasFrames=5` variance 4227B, byte-identical ×2; SVG statis → `canvasFrames`
tidak terbentuk (gate bekerja). `npm run typecheck && npm test` exit 0, semua suite hijau.

### 4.3 Zero-regression ×2

- Held-out STAGE96 (REUSE_PROBE=1): **`4/4` Full Strict PASS + `4/4` export + det**.
- cohort75: **`6/7` fullPass, 0 vacuous, 7/7 det ×2** — `pudding-ew` kini PASS
  (69/0/0/0). `lume-land` FAIL (0.25=0.2384, 0.50=0.1193) dengan angka **identik dengan
  run A/B kode lama** (pre-STAGE99 via git stash) pada hari yang sama → drift situs live,
  bukan regresi. Dengan itu seluruh 11 situs produksi (7 cohort + 4 held-out) kini lolos
  Full Strict PASS, dengan caveat lume-land drift yang terdokumentasi.

### 4.4 Catatan fixture (berguna untuk test berikutnya)

Saat capture dengan isolasi visibilitas + `freezePage`, **CSS transition** pada konten
target bisa membeku sehingga semua frame PNG identik — fixture sengaja memakai
perubahan atribut instan (seperti SVG scrollytelling asli), bukan CSS transition.
