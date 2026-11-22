# STAGE86 — Responsive Mobile Reflow (`< 768px`, Zero Desktop Regression)

**Status:** **TUTUP — 4/4 SITUS NYATA PASS ×2 DETERMINISTIK (0,0 px DESKTOP DRIFT)** (2026-11-22, lanjutan STAGE85 `11eb38b`; bukti: `runs/stage86-responsive/proof.json`).

## 0. Masalah Produksi yang Ditutup
Pada compiler sebelumnya ([react-generator.ts](file:///home/alvn/Documents/Riset/OpenCode/src/compiler/react-generator.ts)), halaman `measured` hanya mengandalkan koordinat piksel absolut desktop (`left-[...] top-[...] w-[...] max-w-none`) dan `scale(window.innerWidth / DESIGN_W)`:
- Di lebar ponsel `390px`, teks `16px` pada desain `1911px` menyusut menjadi `~3,2px` (tidak terbaca sebagai situs mobile produksi) dan/atau elemen absolut/fixed meluber secara horizontal (`spill@390` ~77–90% pada baseline Fase 4.6).
- Track GSAP ScrollTrigger desktop berbasis koordinat piksel absolut tetap mendorong elemen keluar layar pada viewport sempit.

## 1. Kontrak STAGE86 (BEKU)
1. **Nol regresi desktop (`≥ 768px`):**
   - Seluruh aturan reflow berada eksklusif di dalam `@media (max-width: 767px)` dan di-scope ke `[data-stdir-root="true"]`.
   - `gsap.matchMedia()` menjalankan `applyKinetics` penuh pada `(min-width: 768px)` dan me-revert otomatis di `< 768px` (sementara `applyRecordedBehavior` tetap aktif di semua lebar).
   - Opsi `responsive?: boolean` (default `true`; opt-out `--no-responsive` di `src/compiler/run.ts`) tersedia untuk perbandingan A/B deterministik.
   - Pada viewport desktop (`1440×900` / viewport trace), geometri bounding-box & screenshot kandidat harus **identik (`0px` drift)** terhadap baseline `--no-responsive`.
2. **Mobile reflow produksi (`390px`):**
   - Tanpa `transform: scale(0.2×)` pada `scopeRef` di `< 768px`.
   - Urutan baca semantik (`--stdir-m-order` berdasarkan pita `(top, left)` desktop) dipertahankan tanpa mengubah urutan DOM desktop.
   - Tipografi terbaca di `390px`: body tidak menyusut di bawah ukuran aslinya (`≥ 12px`), display heading dibatasi `clamp(22px..36px)` agar tidak memicu horizontal spill kata panjang.
   - Media responsif: `[data-media-host]` dan `[data-canvas-frames]` mempertahankan `position: relative` + `aspect-ratio` terukur (`--stdir-ar`); `<img>`/`<video>` besar mengisi lebar (`width: 100%`), ikon kecil (`≤ 120px`) tidak dibesarkan paksa.
   - Elemen `opacity: 0` yang merupakan target scroll-reveal GSAP ditandai `data-stdir-scroll-hidden="true"` agar tetap terlihat saat ScrollTrigger desktop nonaktif di `< 768px` (tanpa memaksa tampil panel interaksi tertutup atau frame kanvas non-aktif).
3. **Target terukur (A/B lintas 4 situs nyata ×2 fresh-load):**
   - Situs uji: `brittanychiang`, `overreacted`, `howvideo`, `door-dennis` (hybrid DOM+WebGL).
   - `spill@390` turun tajam menjadi **`< 5%`** (dari baseline tanpa reflow) di keempat situs.
   - Ukuran font efektif terukur di `390px` (setelah memperhitungkan transform skala): median teks `≥ 13px` (bukan `3–5px` hasil `scale(0.27)`).
   - Desktop parity (`responsive` vs `--no-responsive` di viewport desktop): **0px max delta** & seluruh `npm test` (24/24) + `npm run typecheck` PASS.

## 2. Hasil A/B Terverifikasi Lintas 4 Situs Nyata (`runs/stage86-responsive/proof.json`)

| Situs | Desktop Parity (Arm B vs A) | 390px Baseline (`--no-responsive`) | 390px Responsive (Default) | Deterministik ×2 |
|---|---|---|---|---|
| `brittanychiang` (`1440×900`, 231 node) | **0,0 px** | `scale=0,271`, `spill=0,4%`, **`medFont=2,98 px`** | **`scale=1,0`, `spill=0,0%`, `scrollW=390`, `medFont=14 px`** | **PASS ✓** |
| `overreacted` (`1440×900`, 302 node) | **0,0 px** | `scale=0,271`, `spill=0,0%`, **`medFont=3,52 px`** | **`scale=1,0`, `spill=0,0%`, `scrollW=390`, `medFont=16 px`** | **PASS ✓** |
| `howvideo` (`1440×900`, 575 node + `canvasFrames`) | **0,0 px** | `scale=0,271`, `spill=0,0%`, **`medFont=3,52 px`** | **`scale=1,0`, `spill=0,7%`, `scrollW=390`, `medFont=16 px`** | **PASS ✓** |
| `door-dennis` (`1440×900`, 40 node + 3D WebGL `SceneStage`) | **0,0 px** | `scale=1,0`, **`spill=42,9%`**, `medFont=12 px` | **`scale=1,0`, `spill=0,0%`, `scrollW=390`, `medFont=18,72 px`** | **PASS ✓** |

## 3. Celah Lapangan yang Ditemukan & Ditutup Saat Verifikasi Visual
1. **Sticky `__slot` offset (`howvideo`):** wrapper `elem_30__slot` duduk di `top-[0px]` dengan anak `offsetY: 1297px` (`mt-[1297px]`) yang mendorong konten 1.297 px ke bawah di mobile. Ditutup dengan `margin-top: 0 !important` pada reflow mobile dan perhitungan `effectiveTop = top + child.offsetY` di `computeMobileOrderMap`.
2. **Konflik spesifisitas CSS pada `[data-canvas-frames]` / `[data-media-host]` (`howvideo`):** selektor reset `:not(...):not(...)` ber-spesifisitas `(0,7,0)` mengalahkan `position: relative !important` pada `[data-canvas-frames="true"]` `(0,2,0)`, membuat `<img data-canvas-frame>` kabur ke root. Ditutup dengan membungkus reset dasar dalam `:where(...)` (spesifisitas `0`) sehingga `position: relative` host media selalu menang.
3. **Floor keterbacaan tipografi (`brittanychiang`):** `fluidClamp` menurunkan teks 14px/12px menjadi 11px di 390px; `--stdir-m-fs` memulihkan ukuran desktop terukur dengan lantai `13 px` (`14–16 px` body, `24–36 px` display).
4. **Framing kamera portrait 3D (`door-dennis`):** `SceneStage.tsx` kini menskalakan jarak kamera Z proporsional ketika `aspect < 1` (portrait mobile) dan tetap `1,0×` identik di desktop (`aspect ≥ 1`).

## Log
- 2026-11-22 — Kontrak STAGE86 dibekukan sebelum implementasi.
- 2026-11-22 — Implementasi `src/compiler/responsive-builder.ts`, integrasi `react-generator.ts` (`gsap.matchMedia()`, `--no-responsive`), portrait framing `scene-builder.ts`, Test 23 di `react-generator.test.ts`, dan bukti A/B 4 situs (`scripts/stage86-responsive-proof.mjs`). `npm run typecheck`, `npm test` (24/24), dan bukti visual 390px seluruhnya PASS. **STAGE86 TUTUP.**
