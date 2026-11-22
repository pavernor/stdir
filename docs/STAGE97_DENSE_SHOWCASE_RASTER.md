# STAGE97 — Budget-Evicted Dense Showcase Raster

**Status:** CLOSED
**Date:** 2026-11-23
**Baseline HEAD:** `f13448b` (post-STAGE96, branch `master`)

---

## 1. Objective, Scope & Hard Constraints

### 1.1 Satu masalah yang disasar

**Budget-evicted dense showcase container.** Bukti nyata dari STAGE96: `linear.app`
memiliki `5.024` raw DOM nodes yang dipotong oleh `--max-elements 600`, sehingga
kontainer mockup UI di pita `0.75` (`elem_421` `1326×560` & `elem_480` `1344×560`,
`overflow: hidden`) kehilangan mayoritas baris teks leaf-nya dan gagal di
`visual:0.75 = -0.0015` (sementara 53/54 cek lain PASS).

Perbaikan: kontainer semacam itu **ditandai saat pruning** (`denseRaster: true`),
direkam sebagai **satu snapshot raster statis terukur** lewat kanal `item.shot`
yang sudah ada (tanpa transport baru), lalu di hilir diikat sebagai `visual.src`
dengan seluruh descendant parsial di-suppress (anti-double-paint).

### 1.2 Secara eksplisit DI LUAR scope stage ini (jangan dicampur)

- Residual `pudding-ew` `visual:0.75 = 0.0823` (STAGE95): penyebabnya selisih tinggi
  ekspansi lazy + marquee, **bukan** budget pruning → akan ditangani terpisah
  (calon STAGE98, `src/probe/scroll-sampler.ts`).
- `<code>` syntax-line collapsing: di `linear.app` hanya ada 2 `<pre>` di seluruh
  trace; tidak ada bukti kebutuhan di cohort/held-out → **tidak dikerjakan di stage ini**.

### 1.3 Batasan keras (wajib dipatuhi)

1. **DILARANG melonggarkan ambang beku:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`,
   `stabilityThreshold = 0.995`, serta seluruh toleransi `layout:*` / `occlusion:*` /
   media / offline — tidak berubah.
2. **DILARANG hardcoding per situs** (`if (url.includes(...))`, selector/class
   khusus `linear`, dsb.). Semua aturan harus general berbasis sinyal DOM/CSS.
3. **DILARANG memodifikasi** `runs/cohort75/*` (baseline beku).
4. Setiap run verifikasi wajib **mematikan `vite preview` server PID**
   (`artifact.json` `serverPid`) dan membersihkan direktori temporer.
5. Jangan klaim angka sebelum terbukti run nyata. Target realistis: residual
   budget-eviction pada held-out `linear.app` terselesaikan (potensi held-out
   `3/4 → 4/4`) + **zero regression** di 10 situs lainnya.

---

## 2. Frozen Contract

### 2.1 Definisi eksak "Budget-Evicted Dense Showcase Container"

Di `src/probe/dom-pruner.ts`, dihitung **tepat setelah** pemotongan budget heuristik
(`keep` di L1195, `selected` di L1196), dengan himpunan nyata:

```ts
const evicted = optional.filter((_, i) => !keep.has(i));
```

Sebuah kontainer kandidat `c` (dari `optional`, i.e. bukan anggota `preserved`
L1026–1027) ditandai `denseRaster: true` **HANYA JIKA SEMUA** syarat berikut terpenuhi:

1. **Bukan root/layout global:** `tag` bukan `html`, `body`, `main`, `header`, `nav`, `footer`.
2. **Bounded showcase surface:** `rect.width >= 200`, `rect.height >= 120`,
   `rect.width <= viewportWidth * 1.15`, `rect.height <= viewportHeight * 1.2`, DAN
   memiliki `overflow: hidden|clip` **ATAU** permukaan berbingkai/bercat
   (`borderWidth > 0` / `boxShadow !== 'none'` / painted `backgroundColor`).
3. **Di luar audit `layout:*` viewport awal:** `rect.y >= viewportHeight` (agar tidak
   pernah mengganggu kontrak `layout:*` initial-viewport).
4. **Bebas node kontrak/media aktif:** tidak mengandung descendant dengan atribut
   `data-node`, `<video>`, atau `<canvas>` (keduanya sudah punya kanal multi-phase
   sendiri — `canvasFrames`). **Amendment B:** descendant `preserved`
   (`options.preserveSelectors` / `[data-stdir-reveal]`) **tidak lagi mengecualikan**
   kontainer — bukti linear.app 0.75: semua frame mockup gagal karena satu elemen
   preserved di dalamnya; node preserved tetap selalu lolos (`required`) dan di hilir
   tertutup raster (subtree di-suppress opacity 0, node tetap ada untuk evaluator).
5. **Terbukti kehilangan mayoritas konten leaf-nya** — dua sinyal, salah satu cukup:
   - **(a) Kontrak asli (leaf teks kandidat):** di antara kandidat leaf-teks
     (`text.trim().length > 0`) di dalam `c.el`, `totalTextLeaves >= 25` **DAN**
     `evictedTextLeaves / totalTextLeaves > 0.50`, **ATAU** `evictedTextLeaves >= 15`
     **DAN** rasio `> 0.50`.
   - **(b) Amendment A (leaf DOM mentah, evidence-driven):** `rawLeaves` = jumlah
     descendant `c.el` tanpa anak elemen (leaf DOM murni) `>= 25` **DAN**
     `keptCandidateLeaves <= rawLeaves * 0.5` — menangkap kasus di mana mayoritas
     leaf tidak terwakili di trace karena ditolak gerbang kandidat ATAU ter-evict
     budget. **Bukti linear.app 0.75 (diagnosis Fase 2):** mockup `1344×560` di
     y≈6642 berisi 172 simpul berteks DOM mentah, tetapi hanya **1** yang menjadi
     kandidat leaf teks (`candText=1/172`), sehingga sinyal (a) saja tidak pernah
     terpicu (`total=0`); sinyal (b) terpicu dengan `lost ≈ 171`.
6. **Dedup terluar + batas aman:** jika ancestor sudah ditandai `denseRaster`,
   descendant-nya tidak ikut ditandai; maksimum **6** kontainer `denseRaster` per
   halaman, dipilih berdasarkan jumlah leaf yang HILANG terbesar
   (`lost = max(textEvicted, rawLeaves - keptCandidateLeaves)`; pola sama dengan
   batas `svgRaster < 6` di extractor L380).

> **Amendment A (2026-11-23, saat diagnosis Fase 2):** sinyal (b) ditambahkan setelah
> re-probe `linear` pertama menunjukkan sinyal (a) tidak terpicu pada mockup 0.75
> (leaf teks kandidat di dalamnya hampir nol — kehilangan terjadi di gerbang
> kandidat/budget untuk leaf DOM mentah, mayoritas berupa svg/img/span). Target dan
> batasan lain kontrak tidak berubah.
>
> **Amendment B (2026-11-23, diagnosis Fase 2 lanjutan):** pengecualian `preserved`
> dicabut. Log gate pada re-probe linear menunjukkan frame mockup 0.75
> (`elem_420/421/480/485`, `1344×560`) gagal SATU-satunya karena `fail: "preserved"`
> — satu elemen preserved di dalamnya; frame polos `elem_490` lolos gate tetapi
> kosong (`rawLeaves=0`). Tanpa Amendment B, mockup 0.75 tidak pernah ditandai.

`denseRaster` hanya mengubah **cara konten direkam** (raster vs DOM parsial); node
kontainer itu sendiri tetap ada di output pruner seperti biasa.

### 2.2 Perubahan tipe (`src/probe/types.ts`)

- `BrowserPrunedElement` (L822–862): tambah `denseRaster?: boolean` (dekat `svgRaster?`
  L857), dengan komentar kontrak.
- `CompactElement` (L336+): tambah `denseRaster?: number` (1 = hadir, konsisten dengan
  gaya flag `mh/mp/mc/mf` L378–381).

### 2.3 Kontrak capture & determinisme (`src/probe/extractor.ts`, `snapshotDynamicMedia` L326+)

- Perluas `rasterIds` (L340) / daftar target (L341–437) untuk mendukung
  `kind: 'dense'` (maks 6, sama dengan batas `svgRaster`), di-mark via
  `data-probe-shot="dense-<idx>"` seperti kanal lain.
- Capture memakai **kanal yang sama**: `item.shot = 'assets/media/dense-<idx>.png'`
  (L650–651 pola `item.shot`), tanpa transport/format baru.
- **Kunci determinisme ×2 (WAJIB):** sebelum memfoto kontainer `'dense'`:
  1. scroll kontainer ke dalam viewport (`jumpToScrollProgress` / `scrollIntoView`),
  2. tunggu gambar di dalamnya siap (`waitForViewportImages` — saat ini private di
     `src/probe/scroll-sampler.ts` L1017; akan di-export atau dipakai ulang apa adanya),
  3. `pumpUntilSynthetic(page, …)` + `freezePage(page)` (dari `src/probe/determinism.ts`
     L207/L223) agar animasi/hover/cursor liar tidak masuk raster,
  4. `page.screenshot({ clip, path, omitBackground: true })` dengan clip viewport-relative
     yang di-clamp ke viewport (pola sama dengan cabang video L625–637),
  5. `unfreezePage(page)` (L213) di blok `finally`, lalu kembalikan posisi scroll.
- Kontainer `'dense'` hanya butuh **1 static settled `item.shot`** — bukan multi-phase
  `canvasFrames`.
- Serializer `CompactElement` (extractor L1480–1535): tambah
  `if (item.denseRaster) compact.denseRaster = 1;` setelah `if (item.shot) compact.shot = item.shot;` (L1516).

### 2.4 Kontrak hilir & anti-double-paint (`src/dsl/build-stdir.ts`)

- Sekitar L2849, perluas kondisi binding `element.shot`:
  ```ts
  if ((element.tag === 'canvas' || element.tag === 'svg' || element.denseRaster) && element.shot && !element.src) {
    visual.src = localizeMediaUrl(element.shot);
  }
  ```
- **Kunci anti-double-paint (WAJIB):** bila sebuah node ditandai `denseRaster` **dan**
  berhasil mengikat `visual.src` lokal (file shot ada di disk), **suppress seluruh
  descendant parsial** di bawah node tersebut (lewat rantai `p`/parentRef — anak tidak
  dirender) **dan kosongkan `node.text`** bila ada, agar `<svg>`/`<img>`/`<pre>`/teks
  parsial yang sempat lolos budget TIDAK dirender dobel di atas raster `shot` dan tidak
  memicu occlusion/layout ganda.
- **Fallback jujur:** jika `item.shot` gagal direkam/hilang di disk, perilaku kembali
  ke DOM lama — child parsial tetap dirender normal, tidak ada yang hilang.

---

## 3. Acceptance Criteria (Kriteria Lulus)

1. **Unit test baru** di `src/probe/pruner-instrumented.test.ts`: verifikasi kriteria
   eviction sinyal (a) (`totalTextLeaves >= 25` & rasio `> 0.50`, atau `evicted >= 15`
   & `> 0.50`) **dan** sinyal (b) Amendment A (`rawLeaves >= 25` & `keptCandidateLeaves
   <= 50%` — kasus leaf DOM ter-clamp sehingga bukan kandidat), eksklusi
   `rect.y < viewportHeight`, eksklusi tag root (`html/body/main/header/nav/footer`),
   eksklusi kontainer mengandung `data-node`, eksklusi `<video>`/`<canvas>`,
   kontainer mengandung elemen `preserved` **tetap ditandai** (Amendment B),
   eksklusi kontainer raksasa (`> 1.15×vw` / `> 1.2×vh`), batas ukuran minimum
   (`< 200×120`), dedup ancestor (terluar menang), dan batas maksimal 6 per halaman.
2. **Unit test baru** di `src/dsl/build-stdir.test.ts` (**Test 48**): `denseRaster + shot`
   mengikat `visual.src` dan menyuppress child parsial + `node.text`; tanpa `shot`
   (file hilang) → fallback ke child DOM normal.
3. `npm run typecheck && npm test` → **24/24 suite PASS** (ditambah test baru di atas;
   tidak ada suite yang dihapus/dilonggarkan).
4. **Re-verifikasi penuh ×2 deterministik tanpa relaksasi ambang:**
   - 4 held-out STAGE96: `STAGE96_REUSE_PROBE=1 node scripts/stage96-awwwards-heldout.mjs`
     dengan re-probe `linear` (`rm -rf runs/stage96-awwwards-heldout/traces/linear`,
     `STAGE96_ONLY=linear`); pastikan `two26`, `resend`, `14islands` tetap PASS ×2 dan
     `export-app --build --verify-offline` 4/4 PASS ×2.
   - 7 `cohort75`: `STAGE95_REUSE_PROBE=1 node scripts/stage95-cohort-fullpass.mjs` —
     zero regression: tetap minimal `6/7` Full Strict PASS, `0` vacuous, `7/7`
     deterministik ×2.
5. Inspeksi manual visual `scroll_0.75.png` vs `step_0.75.png` pada `linear` dan cek
   `denseRaster` terpicu secara tepat (tidak over-trigger di bagian lain halaman).
6. Proof disimpan di `runs/stage97-dense-raster/proof.json`; dokumen ini diubah ke
   `Status: CLOSED` dengan angka aktual (jujur apa adanya, termasuk residual apa pun).

---

## 4. Rencana Eksekusi Fase 2 (hanya setelah kontrak ini disetujui)

Perubahan minimal hanya pada:

- `src/probe/types.ts`
- `src/probe/dom-pruner.ts`
- `src/probe/extractor.ts`
- `src/probe/scroll-sampler.ts` (hanya bila `waitForViewportImages` perlu di-export)
- `src/dsl/build-stdir.ts`
- `src/probe/pruner-instrumented.test.ts`
- `src/dsl/build-stdir.test.ts`

Urutan: (1) implementasi → (2) `npm run typecheck && npm test` 24/24+ hijau →
(3) re-probe `linear` saja + inspeksi visual → (4) bila bersih, verifikasi penuh
(held-out 4 situs ×2 + cohort75 7 situs ×2) → (5) tutup dokumen + proof + commit
file eksplisit (`git add <file eksplisit>`, JANGAN `git add -A`).

---

## 5. Ekspektasi Jujur

- Target terukur: held-out `3/4 → 4/4` Full Strict PASS **bila** residual `linear`
  `0.75` memang disebabkan budget-eviction (bukti STAGE96 §3 mendukung ini).
- `cohort75` ditargetkan **zero regression** (minimal tetap `6/7`); tidak ada klaim
  `7/7` — residual `pudding-ew` sengaja tidak disasar di stage ini.
- Bila setelah implementasi `linear` masih FAIL di `0.75`, laporkan residual secara
  jujur lengkap dengan penyebab terdiagnosis — jangan relaksasi ambang.

---

## 6. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-23)

Proof: `runs/stage97-dense-raster/proof.json`.

### 6.1 Held-out STAGE96 — **`4/4` Full Strict PASS** (sebelumnya `3/4`), export `4/4`, deterministik ×2

| Site | Sebelum | Sesudah STAGE97 |
|---|---|---|
| `linear` | FAIL `53/1/0/0`, `0.75 = -0.0015` | **PASS `54/0/0/0`**, `0.75 = ✓0.8468`, det ×2, export PASS (media 25/25) |
| `two26` / `resend` / `14islands` | PASS | **PASS** (tanpa perubahan; `denseRaster = 0` pada ketiganya — tidak over-trigger) |

`linear` ditandai `denseRaster` pada 5 kontainer (termasuk frame mockup 0.75
`elem_420` `1344×578` & `elem_480` `1344×560`) dengan 5 file `dense-*.png` ter-rekam di disk.

### 6.2 cohort75 (reuse trace era-STAGE95, kode STAGE97) — **zero regression: `6/7`, 0 vacuous, 7/7 det ×2**

Sama persis dengan hasil STAGE95; residual `pudding-ew 0.75 = 0.0823` tidak berubah
(di luar scope — calon STAGE98).

### 6.3 Catatan jujur: fresh re-probe hari ini menunjukkan drift situs live

Re-probe fresh `lume-land`/`pudding-ew` dengan kode STAGE97 menunjukkan beberapa stop
gagal (mis. `lume-land 0.50`), tetapi A/B dengan **kode lama** (git stash) pada hari yang
sama juga gagal pada stop serupa, dan `denseRaster = 0` pada kedua trace fresh tersebut →
perbedaan berasal dari drift/probe variance situs live, **bukan** dari STAGE97. Verifikasi
zero-regression yang sah adalah run reuse pada trace beku (6.2).

### 6.4 Unit & regresi

`npm run typecheck` pass; `npm test` exit 0 (semua suite hijau), termasuk test baru:
pruner Test 7a–7h (kriteria sinyal a+b, eksklusi, dedup, cap 6, Amendment B) dan
build-stdir Test 48 (ikat `visual.src` + suppress descendant + fallback jujur tanpa shot).
