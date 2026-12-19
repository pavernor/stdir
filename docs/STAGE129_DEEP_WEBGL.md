# STAGE129 — Kanal Tangkapan "Deep WebGL" Opsional (`--deep-webgl`)

**Status:** IMPLEMENTED — `npm run typecheck` + `src/probe/webgl-deep.test.ts` (34 pemeriksaan) + regresi `determinism` / `hulu-hilir` / `probe-fixtures` hijau. Smoke situs nyata **belum** dijalankan (dilakukan pemilik).
**Date:** 2026-12-18
**Baseline HEAD:** `a70b526` (branch `master`)

> Nomor 129 dipakai karena label STAGE128 sudah terpakai di kode (`STAGE128A`–`STAGE128G`, commit `3363834` "Stage 128 probe/DSL/compiler improvements") tanpa dokumen `docs/STAGE128_*`.

---

## 1. Motivasi

`webgl-intelligence.ts` hanya menambang ≤16 cuplikan GLSL (pratinjau 1200 karakter) dari teks
bundle dengan regex GLSL ES 1.00. Untuk situs shader-driven itu tidak cukup untuk merekonstruksi
visual: GLSL penuh, peta tekstur↔FBO, urutan pass, dan isi piksel render target tidak terlihat.

Kanal ini memindahkan logika hook yang sudah terbukti di
`portofolio/research/webgl-inspector` (`hook.js`, `report_builder.py`) ke probe sebagai **kanal
opsional**. Dengan flag mati tidak ada satu baris pun yang berjalan; semua keluaran lama identik
byte (§7).

## 2. Desain

### 2.1 Halaman sendiri, hook level-halaman

`captureDeepWebgl` membuka `context.newPage()` sendiri dan memasang `DEEP_WEBGL_PATCH_SCRIPT`
lewat `page.addInitScript` — **bukan** `context.addInitScript`. Init script konteks tetap
berlaku di halaman itu (scheduler determinisme, patch kanvas probe), berjalan **lebih dulu**
daripada hook level-halaman (terukur), sehingga pembungkusan metode level-instansi milik probe
dan patch prototipe milik hook tersambung dengan benar. Halaman utama, lengan reference-frames,
dan lengan discovery tidak disentuh; lalu lintas jaringan halaman tangkapan tidak masuk
`assets/manifest.json`.

Hook membungkus prototipe `WebGLRenderingContext`, `WebGL2RenderingContext`, serta
`HTMLCanvasElement.prototype.getContext` dan `OffscreenCanvas.prototype.getContext`. Setiap
metode transparan: `Reflect.apply(orig, this, args)` tepat satu kali, `this`/argumen/return
value asli, nama & `length` fungsi dipertahankan, isi hook di-guard `try/catch`, dan skrip
keluar lebih dulu bila `globalThis.__probeDeepWebgl` sudah ada.

### 2.2 Apa yang direkam

| Rekaman | Sejak | Sumber |
|---|---|---|
| GLSL penuh tiap shader, tautan program↔shader | konteks tercipta | `createShader`, `shaderSource`, `attachShader` |
| Nama uniform (`getUniformLocation`) + unit sampler (`uniform1i`, hanya nama yang dideklarasi sampler di GLSL) | konteks tercipta | `getUniformLocation`, `uniform1i/1iv` |
| Nilai uniform skalar/vektor/matriks terakhir (≤64 per program) | jendela tangkapan | `uniform*f`, `uniform*fv`, `uniformMatrix4fv` |
| Inventaris tekstur: ukuran, `internalFormat/format/type`, filter/wrap, jenis sumber | konteks tercipta | `texImage2D` (6 & 9 argumen), `texSubImage2D`, `texStorage2D`, `compressedTexImage2D` |
| Lampiran FBO (tekstur ↔ FBO, lampiran depth), ukuran byte buffer | konteks tercipta | `framebufferTexture2D`, `framebufferRenderbuffer`, `bufferData` |
| Total pasif: draw, triangle, line, point, instanced, vertex maksimum | konteks tercipta | `drawArrays*`, `drawElements*`, `drawRangeElements`, `ANGLE_instanced_arrays`, `WEBGL_multi_draw` |
| Log pass (≤400): frame, fn, mode, count, instances, program, FBO/tekstur keluaran, masukan sampler (unit teramati lewat `uniform1i`, atau urutan deklarasi bila tidak — `inferred: true`) | jendela tangkapan | idem |
| Nama enum | — | konstanta runtime dari konstruktor WebGL + objek ekstensi (tabel inti tervalidasi; tanpa angka tebakan) |

`kind` tekstur: `render-target` (pernah dilampirkan sebagai color attachment FBO), atau jenis
isinya `static-image | canvas | video | data | compressed | empty`; `initialized` menyimpan
jenis isi awal.

### 2.3 Jendela tangkapan dan penstep frame

Urutan: `load` → tunggu tenang 1,5 dtk → eksitasi pointer zig-zag (4 baris per kanvas
terlihat, maks. 4 kanvas, arah berselang-seling) → pasang intersepsi rAF → `startCapture` →
8 frame (dua gerakan pointer di dalam jendela, sebelum frame ke-3 dan ke-6, agar renderer
berbasis event ikut menggambar) → `freeze` → `finishCapture`.

**Temuan terukur.** `pumpFrames` scheduler determinisme tidak menggerakkan rantai rAF yang
terdaftar native: 0 frame per 5 pompa. Ia hanya menembakkan interval timer dan rAF yang
diminta *di dalam* mode pompa. Pompa saja karena itu menghasilkan jendela yang tampak
sintetis padahal draw-nya berasal dari frame nyata yang berlomba dengan loop pompa.

Solusinya: selama jendela, hook mencegat `requestAnimationFrame` di halaman tangkapan. Begitu
dipasang, rantai situs yang terjadwal native pindah ke antrean hook pada frame nyata
berikutnya; lalu Node menjalankan tiap frame secara sinkron (`runFrames(1)`: satu batch callback
= satu frame tercatat, indeks frame 0..7). `pumpFrames(page, 1)` tetap dipanggil per frame
untuk interval timer. Bila intersepsi gagal dipasang dalam 600 ms (rAF tidak menyala), jatuh
ke jendela real-time 1200 ms dengan ticker frame.

`frameWindow.mode` mencatat jalur mana yang terjadi (`synthetic-pump` | `real-time`) dan
`framesAdvanced` jumlah frame (atau `null`). Bila `dismissCookies` aktif, residu overlay consent
di halaman tangkapan disembunyikan dengan `hideConsentResidue` (tanpa klik — perlakuan yang
sama dengan halaman utama) supaya pointer mencapai kanvas.

### 2.4 Klasifikasi murni (Node, unit-testable)

- `classifyProgramTechniques(glsl)` — kata kunci atas **GLSL efektif**: komentar dibuang dan
  blok `#ifdef/#ifndef/#if` yang makronya tidak didefinisikan sumber itu sendiri dianggap mati.
  Tanpa itu setiap material three.js "memakai" dithering (chunk `dithering_fragment` di-guard
  `#ifdef DITHERING`). Aturan: `ordered-dither`, `fbm-noise`, `fluid-sim`, `fresnel-rim`,
  `pbr-metallic-roughness`, `normal-mapping`, `environment-ibl`, `blur-bloom`, `instancing`,
  `sdf-raymarch`, `halftone-pixelation`, ditambah `hash-grain`. `instancing` juga ditambahkan
  bila program itu dipakai oleh draw ber-instance.
- `detectPingPong(passes)` — kelompok render-target menurut resolusi; `pingPong` = bukti
  mutual (A dibaca saat B ditulis **dan** B dibaca saat A ditulis), bukan rantai satu arah.
- `classifyPipeline(result)` — `fullscreen-quad-shader` (semua draw triangle ≤ 6 vertex, tanpa
  instancing/LINES/lampiran depth), `geometry-3d` (> 6 vertex, LINES, atau instancing), `mixed`,
  `none`. "Depth" = lampiran depth pada FBO, bukan atribut konteks. Tanpa pass di jendela,
  klasifikasi memakai totals pasif dan alasannya ditandai.
- `renderMermaidGraph(result, maxNodes = 40)` — flowchart satu frame representatif per konteks
  (frame dengan pass terbanyak; seri → terakhir), dipotong sesuai anggaran simpul.

## 3. Keluaran

| Berkas | Isi |
|---|---|
| `webgl-deep.json` | hasil lengkap (`version: 1`, `url`, `capturedAt`, `frameWindow`, `contexts[]`, `pipeline`); path relatif `outDir`, pemisah POSIX |
| `WEBGL-DEEP.md` | tabel konteks/program/tekstur/FBO/dump/pass + graf Mermaid |
| `assets/webgl/shaders/gl{n}_prog{p}_{vertex\|fragment}.glsl` | GLSL penuh (shader yatim: `gl{n}_shader{s}_{type}.glsl`) |
| `assets/webgl/textures/gl{n}_fbo{f}_tex{t}_{w}x{h}_{mode}.png` | dump FBO |
| `assets/webgl/textures/gl{n}_fbo-screen_tex-screen_{w}x{h}_{mode}.png` | framebuffer bawaan |
| `assets/webgl/textures/gl{n}_fbo-none_tex{t}_{w}x{h}_{mode}.png` | tekstur non-render-target |

Integrasi (hanya bila flag hidup dan tangkapan berhasil):

- `trace.json` level atas: `webglDeep: { paradigm, contexts, programs, maxDrawCount, report }`
  — **bukan** di `metadata`, jadi tidak ikut ke prompt LLM.
- `webgl-intelligence.json`: `deep: { paradigm, report }` disisipkan bila berkas itu sudah ada
  (tidak dibuat baru).
- Hasil nihil adalah pengukuran: halaman tanpa WebGL → 0 konteks, `paradigm: none`, berkas
  tetap ditulis. Kegagalan (HTTP galat, koneksi ditolak, halaman macet > 120 dtk) → `null`,
  satu baris stderr, tidak ada berkas.

## 4. Aturan dump akhir-frame

`finishCapture()` dipanggil dari Node (`page.evaluate`) **di antara frame**, setelah halaman
dibekukan — bukan setelah draw pertama seperti referensi. Urutan per konteks:

1. **FBO yang pernah menerima draw** — prioritas draw di jendela ↓, draw seumur hidup ↓, luas ↓.
   Bind → `checkFramebufferStatus` === `FRAMEBUFFER_COMPLETE` → `readPixels`. Format float
   dibaca dulu sebagai `RGBA/FLOAT` (terukur di SwiftShader: fallback `UNSIGNED_BYTE` pada
   target float = `INVALID_OPERATION`), format `*UI` lewat `RGBA_INTEGER`, lalu `UNSIGNED_BYTE`.
2. **Framebuffer bawaan** sekali per konteks: baca langsung; bila gagal dan WebGL2, blit ke FBO
   sementara (tekstur RGBA8 baru) lalu baca dari sana.
3. **Tekstur non-render-target** (≤12 per konteks): byte RGBA8 eksak dari `texImage2D`, snapshot
   sumber DOM (`img`/`canvas`/`video`, gagal pada CORS-tainted), atau readback lewat FBO sementara
   untuk tekstur data float.

Remap float (port `remapFloatToRgba8`): `signed-vector` (0,5 ± 0,5·v/|v|max), `hdr-reinhard`,
`auto-stretch` (maks < 0,35), `linear-float`, `empty-zero`; integer → `uint-stretch`; 8-bit →
`rgba8`. Statistik per dump: `nonZeroPct / min / max / mode`. PNG di-downscale ke ≤512 px sisi
panjang dengan nearest. Ikatan framebuffer (READ/DRAW) disimpan dan dipulihkan; panggilan
internal memakai fungsi native langsung agar tidak mencemari inventaris.

Anggaran: ≤16 dump FBO + 12 tekstur per konteks, ≤48 total; baca dibatasi 1.048.576 piksel
(potongan dari origin GL bila lebih — tercatat di `dumpCrop`).

## 5. Batasan

- **Alpha dipaksa 255** di semua PNG: kanvas 2D membuang warna pada alfa 0 (terukur:
  `[255,0,0,0]` → `[0,0,0,0]`). Alfa mentah tidak tersedia di dump.
- **WebGL di Web Worker tidak ter-hook**: init script tidak menjangkau worker. OffscreenCanvas
  di window context tercakup.
- **Data vertex tidak dibaca**: isi `ARRAY_BUFFER` tidak didump; efek yang dihitung lewat
  transform feedback hanya terhitung sebagai draw call.
- **Pass lewat `blitFramebuffer` dan `clear` tidak terhitung** sebagai draw; hanya
  `drawArrays*` / `drawElements*` (termasuk varian ekstensi).
- **Ukuran tekstur hanya untuk `TEXTURE_2D`**; tekstur cube/3D/2D-array tercatat sebagai
  binding dan sampler saja.
- **Sampler tanpa `uniform1i`**: unit mengikuti urutan deklarasi (aturan default GLSL ES);
  masukan pass seperti itu ditandai `inferred: true`. `program.samplers` hanya memuat
  penugasan `uniform1i` yang benar-benar teramati.
- **Jam waktu nyata** selama penstep frame: `performance.now()` hampir konstan antar-frame
  sintetis, sehingga animasi berbasis `dt` maju sedikit. Animasi berbasis timestamp rAF maju
  normal. Situs yang hanya menggambar saat event pointer dicakup oleh sapuan di jendela, tapi
  tidak dijamin.
- **Framebuffer bawaan tanpa `preserveDrawingBuffer`** dapat kosong setelah compositing
  (tercatat di `defaultFramebuffer.note`). Pada halaman tangkapan dengan init script probe,
  atribut itu dipaksa `true` oleh probe.
- **Klasifikasi teknik berbasis kata kunci** — bisa salah positif/negatif; anggap sebagai
  petunjuk, bukan kebenaran. `#include` yang belum diekspansi (three.js sudah mengekspansi
  sebelum `shaderSource`) tidak terurai.
- **Pass cap 400**: situs dengan >400 pass per frame hanya mendapat frame parsial.
- **Scroll 0 saja**: halaman tangkapan dimuat di puncak dokumen. Uniform yang digerakkan
  scroll (progress ScrollTrigger dsb.) tidak dieksitasi; kanal ini bukan pengganti sweep
  scroll probe utama.
- Konteks di iframe (termasuk lintas origin) ikut tercakup dengan indeks global; penstep frame
  dijalankan per frame dokumen.
- Tidak diekspos lewat CLI Rust (`stdir export`) — hanya pipeline TypeScript. Gerbang
  `--replicate-gate` sengaja tidak menjalankan kanal ini (hanya mengukur Δrep).
- Biaya: satu page load tambahan per target (≈3–5 dtk pada halaman ringan).

## 6. Cara menjalankan

```bash
# Kanal deep pada satu URL
npx tsx src/probe/run.ts --url https://example.com --out runs/demo/example --deep-webgl

# Uji (fungsi murni + fixture Chromium buatan sendiri)
npx tsx src/probe/webgl-deep.test.ts
```

## 7. Verifikasi

- `npm run typecheck` → 0 error.
- `npx tsx src/probe/webgl-deep.test.ts` → **34 pemeriksaan** (30 fungsi murni + 4 blok fixture
  Chromium: 1 konteks WebGL2, 2 program + 4 berkas GLSL ES 3.00, render target 128×96,
  tekstur data 8×8, 16 pass = 2 draw × 8 frame, 3 dump PNG valid, `paradigm:
  fullscreen-quad-shader`; jalur real-time; hasil nihil; 404/koneksi ditolak → `null`;
  integrasi `runProbe` flag hidup/mati).
- Regresi (jumlah sama dengan baseline sebelum perubahan): `determinism.test.ts` 9,
  `hulu-hilir.test.ts` 7, `probe-fixtures.test.ts` 20.
- **Identitas byte dengan flag mati** (kode `HEAD` diekspor dengan `git archive` vs pohon kerja,
  tiga fixture `fixtures/`, opsi cepat, port tetap): `dense.json`, `assets/coverage.json`,
  `webgl-intelligence.json` identik mentah; `trace.json` dan `assets/manifest.json` berbeda
  hanya pada cap waktu/durasi yang juga berbeda antara dua run kode **yang sama** (lantai derau
  = 0 jalur berbeda setelah pelucutan). Dengan flag hidup: satu-satunya delta `trace.json` ialah
  kunci `webglDeep`; `webgl-intelligence.json` mendapat `deep`; berkas baru `webgl-deep.json` +
  `WEBGL-DEEP.md`.
- Smoke situs nyata: belum dijalankan.
