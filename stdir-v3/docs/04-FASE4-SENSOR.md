# 04 — Fase 4: Penambalan Cacat — Time-Freezing & Sensor Lanjutan

## 1. Time-freezing jam V8 (`extension/content/00-timefreeze.js`)

Tanpa CDP (`Emulation.setVirtualTimePolicy`), ekstensi membekukan waktu dengan
membajak tiga sumber jam, terpasang di **MAIN world, `document_start`**:

| API dibajak | Perilaku saat beku |
|---|---|
| `requestAnimationFrame` | callback masuk antrean; hanya jalan saat `pump()` |
| `performance.now()` | nilai virtual `tv` |
| `Date.now()` | epoch virtual |

### Semantik pump (kunci determinisme)

```
freeze()      tv = now() saat ini; semua rAF berikutnya masuk antrean
scrollTo(y)   event scroll halaman terpicu (GSAP ScrollTrigger mendaftar rAF)
pump(16)      flush antrean rAF dengan tv += 16  →  animasi melangkah 1 tick
settle()      layout & style terhitung
snapshot()    sensor membaca keadaan diam
```

Karena satu frame peristiwa = satu pump berukuran tetap (`pumpMs=16`), snapshot
antar Δy=25px **konsisten secara temporal** — animasi WebGL/video/GSAP tidak
lagi variatif antar sampel. Kontrol dari world ISOLATED ke MAIN memakai
`window.postMessage({__stdir:'ctl', cmd:'freeze'|'pump'|'unfreeze'})`.

**Jembatan dua world (wajib).** `window.__STDIR_TIME__` yang dipasang di MAIN
world **tidak terlihat** dari isolated world, sedangkan `02-scroller.js` hidup
di isolated dan butuh `freeze/pump/now`. Karena itu `01-sensor.js` memasang
*proksi* `__STDIR_TIME__` di isolated world: perintah diteruskan via
`postMessage` dan `vNow/vEpoch` dicerminkan lokal (naik `pumpMs` per pump),
sehingga `tv` pada trace = jam virtual MAIN world. Scroller **wajib** memakai
`T.pump(ms)` — bukan `postMessage` langsung — supaya kedua jam tidak melenceng
(ditemukan saat run COLLINS: `tv` konstan karena pump melewati proksi).

Tidak dibekukan (dan mengapa): `setTimeout/setInterval` (dipakai infrastruktur
halaman; membekukannya berisiko halaman mati), CSS animation jam kompositor
(docs/00 §6).

## 2. Pemulihan sensor — 4 atribut vital COLLINS

`extension/content/01-sensor.js` menangkap, per elemen terlihat:

| Atribut | Menutup cacat | Catatan |
|---|---|---|
| `text-align` (+`textTransform`, `letterSpacing`) | **F1** centering rusak | computed style, hanya disimpan bila menyimpang dari default |
| `clip-path` (+ string `transition`) | **F5** reveal on-enter | memungkinkan builder membedakan trigger vs scrub |
| `overflow-x` + `scrollLeft` + `scrollWidth/clientWidth` | **F6** shelf horizontal | kontainer terdeteksi `findHScrollers()`; di-scrub `HFRAME` terpisah |
| `transform` **matrix3d mentah** | **F4** rotateX un-tilt | string penuh disimpan — builder v2 tinggal dekomposisi sumbu, bukan rata-rata kolom |

Plus perbaikan lanjutan dari F7/F8:

- **media shadow-DOM**: elemen custom (`*-player`, `*-viewer`, dsb.) dengan
  `shadowRoot` berisi `<video>`/model ditandai `media:true` — tak lagi dibuang
  pruner;
- **teks editorial**: `x` (cuplikan 120 char) direkam untuk node ber-text-node,
  supaya salinan tidak hilang di level trace;
- kap `node_cap` (default 2500) dengan penanda `truncated` di frame.

## 3. Format `trace-v3.jsonl`

```jsonc
// FRAME — posisi vertikal. P4: `y` = window.scrollY AKTUAL (ter-clamp
// browser), `requested` = nilai yang diminta, `maxScroll` = scrollHeight −
// clientHeight saat frame diambil; sweep berhenti tepat di maxScroll.
// Trace pra-P4 hanya memuat `y` = nilai diminta dan berlanjut sampai
// docHeight dengan rect beku (ekor tidak valid untuk kanal viewport).
{"type":"FRAME","fid":12,"pos":{"y":300,"requested":300,"maxScroll":3540},
 "tv":812.5,"parts":1,"viewport":{...},"nodes":[ /* compactEl */ ]}

// FRAME_PART — kelanjutan nodes bila >CHUNK (400), fid+seq menyatukan
{"type":"FRAME_PART","fid":12,"seq":1,"nodes":[...]}

// HFRAME — scrub kontainer horizontal ke-i
{"type":"HFRAME","fid":40,"pos":{"index":0,"scrollLeft":125},"tv":...,"nodes":[...]}
```

Skema `compactEl`: `{t, i?, c?, r:[x,y,w,h], s:{...styles menyimpang}, hscroll?,
doc?, media?, shadow?, x?}` — koordinat `r` sudah doc-space (`top + scrollY`).

## 4. Jembatan ke ST-DIR v2 (`pipeline/legacy_bridge.py`)

**Terimplementasi penuh** (2026-09-23); hasil = `ProbeOutput` v2
(`src/probe/types.ts`) sehingga `src/dsl` + `src/compiler` bekerja tanpa
diubah. Pemetaan:

- frame kontigu `pos.y` → `states[]` scrub (`s`, `y`, `v`, `o`, `t`, `lm`);
  `s` = y/docHeight (fraksi dokumen; compiler mengoreksi ke rentang gulir
  via `scrollScale`), `y` = scrollY aktual. Metadata memuat `maxScroll`,
  `maxObservedY`, `scrollTailSamples`, `scrollClamped`; trace pra-P4 yang
  berekor (y > maxScroll) ditandai, tidak dipangkas; trace P4 yang
  melanggar y ≤ maxScroll ditolak. Kontrak bound: `pos.maxScroll` per frame
  (dokumen bisa tumbuh saat digulir) — invarian divalidasi per frame,
  `maxScroll` metadata = bound terbesar, `scrollBounds` per frame; frame
  diurutkan per `fid` (emisi), frame `lag` (reset transien) dikeluarkan dari
  states secara eksplisit (`scrollLagSamples`); `scrollComplete`/
  `scrollCoverage` menandai trace parsial (run timeout);
- identitas node: `q` (path DFS dari sensor) → `id` stabil, `p` (parent),
  `d` (depth) — penyelarasan antar-frame tak lagi heuristik;
- `s.transform` → `ax`: dekomposisi sumbu (translate/scale/rotate/skew,
  tanda perspektif) — **F4**;
- `s.clipPath` + `s.transition` → `trig`: `{at, durMs, ease, delayMs, prop,
  clipFrom, clipTo}` — **F5**;
- `hscroll` → `hscroll` + track `hx` (`[[scrollLeft, x], …]`) — **F6**;
- retensi semantik: heading/media/teks diprioritaskan, kuota `--max-elements`
  membuang container lebih dulu — **F8**;
- `ta` (text-align non-default), `media`/`shadow`, cuplikan `x` → field aditif
  (builder v2 mengabaikan yang tak dikenal).

Verifikasi: `tsx src/dsl/run.ts --trace trace.json` → **schema VALID** pada
trace COLLINS (296 node, 59 timeline, 74 track); `--selftest` menguji
dekomposisi matriks (rotateX/scale/translate + matriks rotateX 50° COLLINS).

Batas yang tetap ada: berkas font (woff) tidak direkam v3
(`capturedAssets.fonts = 0`), dan **konsumsi** `ax`/`trig`/`hx`/`ta` di
`src/dsl`/`src/compiler` masih TODO — bridge menyediakan datanya, skema v2
belum punya kanal `scaleX/rotateX`, kinetika `trigger`, track horizontal, dan
alignment.
