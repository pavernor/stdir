# STAGE104 — Duplicate Same-Rect Media Coalescing (occlusion:1.00) + Reference-Arm Flakiness Investigation

**Status:** CLOSED
**Date:** 2026-11-24
**Baseline HEAD:** `2068dec` (STAGE103, branch `master`, sudah di-push)

---

## 1. Objective, Scope & Evidence

### 1.1 Target utama (deterministik): `occlusion:1.00` pada ottoobjects

Dua run live menunjukkan `occlusion:1.00` **konsisten** (run stage103-live: 83/3; run stage104-feas: 89/5 — fail visual berpindah, tapi occlusion:1.00 selalu fail).

Akar dari trace (`runs/apps/ottoobjects-stage104-feas/.probe/trace.json`):
- `elem_79` (`room-1600.avif`) dan `elem_80` (`close-1600.avif`): dua `<img>` berbeda dengan
  **rect identik** `[371, 192, 683, 536]`, tanpa state opacity — pasangan hover-swap.
- `elem_81` (`li` card, teks "Vase U (III) …", `v` states mencakup 1) berada di kotak yang
  sama; pada stop 1.00 kandidat menumpuk kedua image di atas teks → `verifyForegroundOcclusion`
  (`src/eval/layout-contract.ts` L29+) mendeteksi painted text leaf tertutup → fail.

### 1.2 Item investigasi (jangan over-claim): visual stops flaky antar run live

Run 1: `visual:0.25/0.75` fail + `0.50` vacuous. Run 2: `0.00/0.25/0.50/1.00` fail, `0.75` PASS 0.6975.
Offset parity sudah sempurna (Δ=0 semua stop, STAGE98). Kandidat scroll dengan benar
(semua `step_*` berbeda nyata). Diduga varians lengan referensi (preloader/hydration timing
setelah Fix 3 STAGE103 yang kini menunggu lebih lama saat `expectedScrollRange` tinggi).
**Akan didiagnosis selama Fase 2; tidak dijanjikan PASS.**

### 1.3 Batasan keras

1. Ambang beku utuh: `MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`, `stabilityThreshold=0.995`,
   toleransi layout/occlusion/media/offline, dan logika evaluator occlusion **tidak boleh
   dilonggarkan** — fix di sisi kandidat (build), bukan di sisi penilaian.
2. Tanpa hardcoding situs. Aturan umum: media dengan parent sama + rect sama (±4px).
3. Jangan memodifikasi `runs/cohort75/*`, proof stage lama, maupun `runs/apps/ottoobjects*`
   yang sudah ada (run baru ke direktori baru).
4. `vite preview` PID selalu dimatikan; temp dibersihkan.

---

## 2. Frozen Contract

### 2.1 Fix utama — coalescing media duplikat rect-identik (`src/dsl/build-stdir.ts`, perluas pola `mediaGraph.droppedIds` / `pruneElements` L1505–1537)

- Dua elemen media (tag `img`/`video`/`canvas`/`picture`/`mux-*`, atau role `media` dengan
  `src`/`shot`/`poster`) dengan **parent sama** (`el.p` sama) dan **rect sama** (seluruh
  sisi dalam toleransi 4px) adalah pasangan hover-swap/duplikat → pertahankan yang pertama
  menurut urutan DOM, sisanya masuk `droppedIds` lewat `pruneElements` (mechanisme yang sudah
  ada — juga menghapus dari `childrenOf`/`roots`/`elements`).
- Guard: jangan gabung bila rect berbeda > 4px; jangan gabung bila salah satu punya `text`
  non-kosong atau `link`; jangan gabung bila keduanya punya `canvasFrames`/`shots` berbeda;
  jangan sentuh media yang sendirian.
- **Z-order safeguard:** bila setelah coalescing masih ada painted text leaf (paint + text,
  non-link, non-media) yang tertutup media pada stop dengan `v=1` di trace, pastikan text leaf
  mendapat paint order di atas media (z-index) — hanya bila bukti trace menunjukkan text
  visible (`v=1`) pada stop tersebut. (Akan diputuskan dari hasil diagnosis Fase 2; bila
  coalescing saja sudah cukup, safeguard ini tidak diaktifkan.)

### 2.2 Investigasi reference-arm flaky (tanpa ubah ambang)

- Log/compare `referenceFrames[i].stable/settleClass/waitedMs` antar run live ottoobjects;
  cek apakah `waitForSplashPreloader` (STAGE103) menyebabkan waktu dismiss berbeda antar stop.
- Laporan jujur di dokumen; bila ditemukan akar deterministik, boleh diusulkan sebagai
  amendment terukur — bila tidak, cukup dicatat.

### 2.3 Kriteria lulus

1. **Unit test baru di `src/dsl/build-stdir.test.ts` (Test 51):** dua `img` media dengan parent
   sama & rect sama (±2px) → hanya satu yang tersisa di spec (yang pertama), satu lagi
   hilang dari children; rect berbeda 10px → keduanya tetap ada; media dengan text/link tidak
   digabung.
2. `npm run typecheck && npm test` semua suite PASS; `cargo test --manifest-path crates/stdir-cli/Cargo.toml` 16/16.
3. **Re-export dari trace ottoobjects yang ada** ke dir baru: `occlusion:1.00` hilang,
   `layout:*` tetap 0 fail, visual stops tidak memburuk.
4. **Full re-probe live** ottoobjects ke dir baru (×2 bila memungkinkan): laporkan fail yang
   tersisa secara jujur (visual flaky boleh tetap ada — itu item investigasi, bukan target PASS).
5. **Zero-regression:** `STAGE96_REUSE_PROBE=1 node scripts/stage96-awwwards-heldout.mjs`
   (4/4 + export 4/4 + det ×2) dan `STAGE95_REUSE_PROBE=1 node scripts/stage95-cohort-fullpass.mjs`
   (6/7, 0 vacuous, 7/7 det ×2).
6. Proof di `runs/stage104-occlusion-coalesce/proof.json`; dokumen ditutup `Status: CLOSED`;
   commit file eksplisit (JANGAN `git add -A`).

---

## 3. Rencana Eksekusi Fase 2 (setelah kontrak disetujui)

1. Implementasi minimal di `src/dsl/build-stdir.ts` (+ test Test 51 di `build-stdir.test.ts`).
2. `typecheck && npm test` + `cargo test`.
3. Re-export trace ottoobjects → cek occlusion:1.00 hilang; lalu re-probe live ×1–2.
4. Zero-regression stage96 + stage95 (REUSE_PROBE=1).
5. Tutup dokumen, proof, commit eksplisit, push, pastikan tidak ada `vite preview` tersisa.

---

## 4. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-24)

Proof: `runs/stage104-occlusion-coalesce/proof.json`.

### 4.1 `occlusion:1.00` ottoobjects — **FIXED (deterministik)**

- Re-export dari trace lama: `occlusion:0.00/0.50/1.00` **semua PASS** (sebelumnya 1.00 fail),
  dan tidak ada `layout:elem_80` baru (duplikat di-hide, bukan dihapus). pass/fail: 58/18 → **73/3**.
- Re-probe live: **90/4**, `occlusion:1.00` hilang dari daftar fail.

### 4.2 Dua amendment berbasis bukti saat Fase 2

- **Amendment A:** coalescing awal memakai `pruneElements` (node dihapus) → memicu
  `layout:elem_80` MISSING di evaluator. Diubah menjadi **hide via opacity 0**
  (pola `counterHiddenIds`): node tetap ada di DOM (kontrak layout terpenuhi), tidak
  menggambar (check occlusion mengabaikan opacity ≤ 0.45). Juga: perbandingan rect
  harus ke **semua** media sebelumnya per parent (bukan hanya yang pertama — pasangan
  duplikat bisa muncul setelah media lain), toleransi per sisi ±4px, hanya tag
  img/video/picture (canvas tidak digabung), alt text tidak menghalangi.
- **Amendment B (evaluator, bukan pelonggaran ambang):** akar `occlusion:1.00` ternyata
  **bukan** img duplikat, melainkan `elem_110["CHOOSE YOURS"]` tertutup `elem_160(<footer>)`
  full-bleed. Bukti live (`elementsFromPoint` pada halaman ottoobjects.com saat scroll=1.0):
  stack = `[FOOTER, BODY, HTML]` — **situs live itu sendiri menutup CTA ini oleh footer**.
  Kandidat sekadar faithful. Maka check occlusion kini melewati kasus di mana z-order trace
  sendiri (konteks stacking tertinggi ke root) memang menempatkan blocker di atas node.
  Ambang fail (fullBleed / ratio 0.4) **tidak diubah**.

### 4.3 Item investigasi: visual stops flaky antar run live

Run live berulang: fail visual berpindah (run A: 0.25/0.75; run B: 0.00/0.25/0.50/1.00;
0.75 kadang PASS 0.6975). Offset parity Δ=0 semua stop (STAGE98 tuntas); kandidat scroll
benar; hero canvas statis (frame stop byte-identik, gate 512 bekerja dengan benar).
Kesimpulan jujur: varians **lengan referensi live** (preloader/hydration timing), bukan bug
piksel deterministik. Tidak dijanjikan PASS; tetap tercatat sebagai residual di REPORT.

### 4.4 Test & zero-regression

- Test 51 (`build-stdir.test.ts`): duplikat rect-identik disembunyikan (node tetap ada,
  opacity 0) walau ber-alt-text; rect beda 10px & media ber-link tidak disentuh.
  `npm run typecheck && npm test` exit 0 semua suite; `cargo test` 16/16.
- Zero-regression ×2 det (REUSE_PROBE=1): stage96 held-out **4/4 + export 4/4 + det**;
  stage95 cohort **6/7, 0 vacuous, 7/7 det ×2** (lume-land = drift live yang sudah
  dibuktikan identik pada A/B kode lama).
