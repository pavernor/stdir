# STAGE107 — Deteksi & Kalibrasi Transform-Scroll pada Halaman `maxScroll=0` (kasus dixonbaxi)

**Status:** CLOSED (dengan residual jujur — lihat §6)
**Date:** 2026-11-24
**Baseline HEAD:** `4822bdd` (STAGE106; WIP `dupTextHiddenIds` di-stash agar baseline bersih)

---

## 1. Bukti Diagnosis Live (read-only Playwright, 1440×900, `https://www.dixonbaxi.com/`)

- `document.documentElement.scrollHeight = 900 == vh`, `window.scrollY` **tetap 0** setelah
  10× `mouse.wheel(0,240)` + `wheel(240,0)` + `PageDown` — window tidak pernah scroll;
  tidak ada kontainer `overflow-x: auto/scroll` (`hscroll` kosong).
- **Namun ada elemen ber-transform besar yang digerakkan wheel secara persisten:**
  kontainer shelf `_9FzZvW_container` (lebar ~1016px, berisi 29 kartu 288×378 berjajar
  horizontal) dengan `transform: matrix(1,0,0,1,tx,0)`; dengan kursor di (720,600),
  tiap `wheel(0,240)` menggeser `tx` ≈ −136…−240px secara monoton
  (−18786 → −20146 setelah 10 tick; −20603 setelah PageDown). Tanpa wheel, saat diam 2s,
  nilai tidak berubah (tidak ada auto-drift).
- Kesimpulan tegas: **Cabang A — wheel-driven transform-scroll** (JS wheel-listener yang
  mentranslate kontainer pada halaman 100vh), bukan single-viewport statis.
- Konsekuensi saat ini: `calibrateScrollDriver` early-return `static-fallback`
  ("no vertical scroll range") → 5/5 frame referensi identik → semua stop **vacuous**
  (`null=1`) + `reference: scroll driver` unverified — meski raw score kandidat 0.9654.
- Catatan terpisah (bukan target utama): `layout:elem_1` Δx=+65px (tepat w/2) dan
  `layout:elem_101/105/109/113` label/link=false dengan Δ=[0,0,0,0].

## 2. Batasan Keras

1. Ambang beku utuh: `MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`, `stabilityThreshold=0.995`,
   seluruh toleransi layout/occlusion/media/offline/export.
2. **Tanpa hardcoding** URL/domain/class/selector situs — deteksi harus berbasis sinyal
   perilaku umum (wheel menggerakkan rect/transform sebuah elemen besar secara persisten
   sementara window & container tidak bergerak).
3. Jangan memodifikasi `runs/cohort75/*`, `runs/stage95-*`, `runs/stage96-*`,
   `runs/stage100b-blind-wave2/*` — run baru ke `runs/stage107-*`.
4. `vite preview` PID selalu dimatikan; temp dibersihkan.
5. Tidak ada edit `src/` sebelum kontrak ini disetujui; hasil dilaporkan apa adanya.

---

## 3. Frozen Contract — Perubahan Minimal per File

### 3.1 `src/probe/types.ts`

- `ScrollDriverEvidence.driver` ditambah `'transform'`; field baru opsional:
  `transform?: { selector: string; axis: 'x' | 'y'; min: number; max: number }`
  (rentang translate yang terukur saat kalibrasi).

### 3.2 `src/probe/scroll-sampler.ts` — `calibrateScrollDriver` (~L713)

Setelah pemeriksaan window/container yang ada, **sebelum** early-return `static-fallback`:

1. Kirim beberapa `mouse.wheel(0, ±240)` (kursor dipusatkan ke tengah viewport) sambil
   memindai elemen ber-`transform` non-identity dengan luas besar (≥ 30% viewport).
2. Deteksi sinyal: ada elemen yang `getBoundingClientRect()`-nya (sumbu dominan) berubah
   ≥ 40px secara monoton searah dengan wheel, sementara `window.scrollY` dan semua
   kontainer scroll tidak bergerak → `driver: 'transform'`, `selector` = path elemen itu,
   `axis` = sumbu dominan, `min/max` = rentang translate terukur (dari posisi awal sampai
   batas setelah cukup banyak wheel).
3. Bila tidak ada sinyal seperti itu → tetap `static-fallback` seperti hari ini
   (halaman 100vh statis tidak berubah perilakunya — nol overhead/risiko).

### 3.3 `src/probe/scroll-owner.ts` — dukungan driver `'transform'`

- `jumpToScrollProgress` / `readScrollOffset` / `scrollOwnerJump` untuk `driver==='transform'`:
  set `el.style.transform = translate{axis}(lerp(min,max,progress))` secara langsung
  (deterministik, rewind-able ke posisi awal dengan progress 0), lalu kembalikan `{y, maxScroll}`
  dengan `maxScroll = max-min` agar progress existing tetap berlaku.
- Jaga agar penulisan transform tidak memicu loop: tulis apa adanya (satu kali per jump).

### 3.4 `src/probe/scroll-sampler.ts` — `prepareScroll` & sampler

- `prepareScroll` mengembalikan driver transform bila evidence-nya ada (sekarang
  `verified: true` bila sinyal wheel-terukur kuat).
- Sampling state per stop memakai `getBoundingClientRect` yang sudah memantulkan transform —
  tidak perlu ubah; cukup pastikan 5 stop `[0,0.25,0.5,0.75,1]` di-drive via jump transform dan
  rewind bersih ke 0 (deterministik ×2).

### 3.5 Hilir (bila diperlukan saat Fase 2)

- Bila ada efek samping (mis. elemen fixed yang seharusnya tidak ikut), tetap dijaga oleh
  mekanisme pin/fixed yang ada; tidak ada perubahan ambang.

## 4. Rencana Test (baru di `src/probe/scroll-scroller.test.ts`)

- **Positif:** fixture halaman 100vh dengan shelf besar + wheel-listener yang
  mentranslate shelf (mensimulasikan dixonbaxi) → `calibrateScrollDriver` menghasilkan
  `driver: 'transform'` / `wheel-verified`, dan 5 stop ter-drive dengan offset berbeda,
  rewind ke 0 bersih, deterministik ×2.
- **Negatif:** halaman 100vh benar-benar statis → tetap `static-fallback` (tidak ada
  deteksi palsu).

## 5. Kriteria Lulus

1. `npm run typecheck && npm test` semua suite PASS; `cargo test --manifest-path crates/stdir-cli/Cargo.toml` 16/16.
2. Re-probe live `https://www.dixonbaxi.com/` ke `runs/stage107-transform-scroll/` (dir baru):
   `0 vacuous`, `reference: scroll driver` = PASS, deterministik ×2; laporkan visual apa adanya.
3. Zero-regression ×2 det: `STAGE96_REUSE_PROBE=1` (4/4 + export 4/4) dan
   `STAGE95_REUSE_PROBE=1` (6/7, 0 vacuous, 7/7 det).
4. Proof di `runs/stage107-transform-scroll/proof.json`; dokumen ditutup CLOSED; commit
   file eksplisit (JANGAN `git add -A`); push; tidak ada `vite preview` tersisa.

---

## 6. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-24)

Proof: `runs/stage107-transform-scroll/proof.json`.

### 6.1 Deteksi & kalibrasi transform-scroll: BERHASIL

- Diagnosis live (dicatat di §1): shelf `_9FzZvW_container` digerakkan wheel secara
  monoton (≈−200..−240px/tick; **wheel pertama terserap intro** — perlu 2 wheel sebelum diff;
  saat diam tidak ada drift).
- Live re-probe (`runs/stage107-transform-scroll/app`): `scroll driver: transform
  div._9FzZvW_container (wheel-verified, range=45934px)` — **vacuous 5 → 0** dan
  `reference: scroll driver` = **PASS** (sebelumnya unverified). Rentang diukur dari
  overflow elemen (`scrollWidth − clientWidth`), deterministik — bukan dari wheel
  sampai mentok (lerp membuat itu tidak deterministik: 606px vs 1814px antar run saat
  diukur via wheel).
- Unit test 3k (positif/negatif) lolos; `npm test` exit 0; `cargo test` 16/16.

### 6.2 Residual jujur (belum terselesaikan — calon STAGE108)

Re-probe live masih 17 fail: `reference: scroll settle` unverified, `layout:elem_101..119`
(kartu-kartu shelf), dan semua `visual:*` (lift negatif). Artinya **sisi kandidat belum
merekonstruksi transform-scroll sebagai scroll window** — shelf tidak bergerak di kandidat
sehingga semua stop terlihat sama. Itu pekerjaan builder/hilir (memetakan translate shelf
ke track scroll), sengaja tidak dipaksakan di stage ini.

### 6.3 Zero-regression ×2 det

stage96 held-out **4/4 + export 4/4 + det**; stage95 cohort **6/7, 0 vacuous, 7/7 det**,
semua lift identik baseline (deteksi transform hanya aktif saat `windowMax ≤ 200 &&
largestContainer ≤ 200`, jadi halaman normal tidak terpengaruh).
