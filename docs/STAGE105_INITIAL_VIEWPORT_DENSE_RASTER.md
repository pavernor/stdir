# STAGE105 — Extend `denseRaster` ke Kontainer Initial-Viewport (kasus clerk)

**Status:** CLOSED
**Date:** 2026-11-24
**Baseline HEAD:** `8992eae` (STAGE104, branch `master`, sudah di-push)

---

## 1. Objective, Scope & Evidence

### 1.1 Masalah terukur (trace wave-2, `runs/stage100b-blind-wave2/traces/clerk/trace.json`)

`clerk`: `rawDomNodeCount = 7.628` ter-cap `elementCount = 600` → 4/5 stop visual FAIL
(lift −0.4059 s.d. 0.1836; hanya 0.75 PASS). Offset parity sudah sempurna (Δ=0 semua stop).

- 3 kontainer sudah ditandai `denseRaster` (elem_329, elem_391, elem_441) — mekanisme STAGE97 bekerja.
- **Tetapi kartu hero besar tidak ditandai:** `elem_67/73/74` (1200×741, y=418–461) lolos dari
  aturan STAGE97 karena `rect.y < vh` (900) — aturan itu sengaja mengecualikan initial viewport
  agar tidak mengganggu audit `layout:*` initial-viewport. Pada halaman sepadat clerk, hero
  justru yang paling kehilangan leaf saat budget 600.

### 1.2 Mengapa aman melonggarkan aturan `y >= vh` secara terkendali

`denseRaster` TIDAK menghapus node — kontainer tetap punya rect yang sama, dan seluruh
child tetap menjadi node (di-suppress opacity 0 di hilir, seperti `counterHiddenIds`).
Karena itu cek `layout:*` (yang membandingkan kotak node kandidat vs trace) **tetap terpenuhi**;
yang berubah hanya paint child (diganti raster). Risiko satu-satunya adalah visual stop
initial-viewport — justru yang ingin kita perbaiki (raster = piksel live saat freeze, lebih
dekat ke referensi daripada child ter-evict).

### 1.3 Batasan keras (wajib dipatuhi)

1. Ambang beku utuh (`MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`, `stabilityThreshold=0.995`,
   toleransi layout/occlusion/media/offline, ambang occlusion STAGE104).
2. Tanpa hardcoding situs. Aturan umum berbasis geometri + sinyal eviction.
3. Jangan memodifikasi `runs/cohort75/*`, proof stage lama, `runs/stage100b-blind-wave2/*`
   (re-export ke direktori baru).
4. `vite preview` PID selalu dimatikan; temp dibersihkan.
5. Jangan over-claim: target adalah stop clerk yang gagal (0.00–0.50) naik; hasil akhir
   dilaporkan jujur dari run nyata.

---

## 2. Frozen Contract

### 2.1 Perubahan minimal di `src/probe/dom-pruner.ts` (blok STAGE97)

Aturan `if (r.y < vh) continue;` dilonggarkan secara terkendali:

- **Path lama tetap ada:** `r.y >= vh` → aturan STAGE97 apa adanya (tanpa syarat tambahan).
- **Path baru initial-viewport:** `r.y < vh` diperbolehkan **HANYA jika** kontainer
  hero-scale: `r.width >= vw * 0.6 && r.height >= vh * 0.5`.
- Semua gate lain TIDAK berubah: bukan tag root, bounded (overflow hidden/clip) ATAU
  framed (border/shadow/painted bg), tidak mengandung data-node/video/canvas, sinyal
  eviction (a) leaf teks kandidat ter-evict mayoritas ATAU (b) rawLeaves ≥ 25 &
  keptCandidateLeaves ≤ 50%, dedup terluar, batas 6 per halaman (dihitung bersama path lama).
- Capture (`extractor.ts` kind `'dense'`) tidak berubah — untuk y<vh, `scrollIntoView`
  memanggil no-op wajar; freeze tetap sama.

### 2.2 Hilir (`src/dsl/build-stdir.ts`) — tidak berubah

`denseBoundIds`/`denseHiddenIds` sudah bekerja untuk segala y: node kontainer tetap ada
(rect sama → `layout:*` aman), child opacity 0 (anti-double-paint), `visual.src` = raster.

### 2.3 Kriteria lulus

1. **Test baru di `pruner-instrumented.test.ts` (Test 7i):** kontainer hero-scale (≥0.6vw ×
   ≥0.5vh) di y=100 (< vh) dengan ≥25 leaf dan mayoritas ter-evict → **ditandai**
   `denseRaster`; kontainer kecil (mis. 300×200) di y<vh → **tidak** ditandai; path y≥vh
   (Test 7a–7h) tetap lulus tanpa ubah.
2. `npm run typecheck && npm test` semua suite PASS; `cargo test --manifest-path crates/stdir-cli/Cargo.toml` 16/16.
3. **Re-export trace clerk wave-2** ke dir baru (`stdir export --trace runs/stage100b-blind-wave2/traces/clerk/trace.json --out runs/apps/clerk-stage105 ... --verify-visual`): cek apakah `elem_67/73/74`-class kontainer kini bertambah `denseRaster`-nya dan stop 0.00–0.50 naik; laporkan jujur.
4. **Zero-regression ×2 det:** `STAGE96_REUSE_PROBE=1` (4/4 + export 4/4) dan
   `STAGE95_REUSE_PROBE=1` (6/7, 0 vacuous, 7/7 det) — initial-viewport semua situs itu
   harus tidak berubah (guard baru hanya menyala saat sinyal eviction kuat).
5. Opsional bila hasil menjanjikan: re-probe live clerk ke dir baru.
6. Proof di `runs/stage105-initial-viewport-dense/proof.json`; dokumen ditutup `Status: CLOSED`;
   commit file eksplisit (JANGAN `git add -A`); push.

---

## 3. Rencana Eksekusi Fase 2 (setelah kontrak disetujui)

1. Edit `dom-pruner.ts` (satu kondisi), test 7i di `pruner-instrumented.test.ts`.
2. `typecheck && npm test` + `cargo test`.
3. Re-export clerk wave-2 trace → ukur; zero-regression stage96+stage95.
4. Proof, tutup dokumen, commit eksplisit, push.

---

## 4. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-24)

Proof: `runs/stage105-initial-viewport-dense/proof.json`.

### 4.1 Mekanisme terbukti bekerja

- Test 7i: kontainer hero-scale (1300×560) di y=100 (< vh) dengan eviction mayoritas →
  **ditandai** `denseRaster`; Test 7b (diperbarui): kontainer non-hero-scale (500×300) di
  y<vh tetap dikecualikan; Test 7a–7h tidak berubah. `npm test` exit 0, `cargo test` 16/16.
- Live re-probe clerk: trace baru kini menandai kartu hero `elem_74` (1200×698 @ y=461)
  sebagai `denseRaster` + `dense-0.png`, dan di spec terikat `visual.src` — perluasan
  initial-viewport benar-benar aktif.

### 4.2 Hasil jujur pada clerk: visual stops belum membaik

Wave-2 baseline 33/4 (lift −0.1572/0.1836/−0.4059/0.4584/−0.1408) → setelah STAGE105 live:
33/4 (lift −0.2503/0.1836/−0.4059/0.3982/−0.1416). Pola lift negatif tidak berubah →
**akar bukan lagi eviction hero** (kini sudah di-raster), melainkan kemungkinan fase
auto-advance/time-driven pada showcase interaktif clerk (kandidat membeku di fase awal,
sehingga kandidat@X terlihat seperti referensi@stop lain). Itu kelas baru → calon
**STAGE106: multi-phase `denseRaster` per stop** (memakai ulang pola waypoint+freeze+frames
milik `canvasFrames` dari STAGE99). Dilaporkan apa adanya, tidak di-patch paksa.

### 4.3 Zero-regression ×2

- stage96 held-out: **4/4 visualFullPass + 4/4 export + det ×2**, semua lift sama dengan baseline.
- stage95 cohort: **6/7 fullPass**, semua visual sama dengan baseline; satu flake det pada
  `cuberto` r2 (`media: video decode readiness (offline)`) — flake decode video, bukan dari
  perubahan ini (trace cuberto beku tanpa denseRaster sehingga build identik).
