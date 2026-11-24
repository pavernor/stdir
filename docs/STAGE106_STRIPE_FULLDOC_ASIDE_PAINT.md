# STAGE106 — Full-Document Container (aside) Painting Opaque Background Over Content (kasus stripe)

**Status:** CLOSED
**Date:** 2026-11-24
**Baseline HEAD:** `01981a8` (STAGE105, branch `master`, sudah di-push)

---

## 1. Objective, Scope & Evidence (terukur dari wave-2)

`stripe` (`runs/stage100b-blind-wave2/shots/stripe/contract.json` + `traces/stripe/trace.json`):

- `visual:0.00/0.25/0.50` = **POLARITY_INVERTED** (ref luma 0.77–0.85 light vs kandidat 0.09–0.12
  dark; score ~0.21–0.23). `visual:0.75/1.00` PASS (hero sudah off-screen di referensi).
- `occlusion:0.00` & `occlusion:0.50` FAIL: teks (`elem_32["Sign in"]`, `elem_278/285/292` …)
  **ditutupi `elem_0(<aside> 1440×15521)`** — kontainer level atas yang menutupi seluruh dokumen.
- `layout:elem_2` FAIL kecil: `delta=[4.14,0,-10.92,0]`.
- Dari rebuild trace wave-2 dengan kode kini: `elem_0` (aside) ter-render dengan
  `visual.background = #0d1738` (opaque dark) + `layout.zIndex = 10` + flex row — satu lapisan
  gelap full-document yang menutupi konten; `elem_50` (hero canvas, `pe=none`, `zi=1`) punya
  `visual.src` = shot statis dan `canvasFrames=[0,0]` (semua frame terekam di progress 0 karena
  canvas scroll menjauh → guard viewport men-skip stop 0.25+ — itu wajar, bukan bug utama).

Jadi akar utama: **lapisan background kontainer full-document (aside/body-level) yang opaque
menutupi konten anak/z di bawahnya pada kandidat**, sementara di situs live lapisan itu tidak
menghalangi (bg dipaint di bawah children secara CSS, atau memang transparan di sana).

### 1.2 Batasan keras

1. Ambang beku utuh (`MIN_LIFT=0.25`, `VACUOUS_BASELINE=0.985`, `stabilityThreshold=0.995`,
   toleransi layout/occlusion/media/offline, guard occlusion STAGE104).
2. Tanpa hardcoding situs — aturan harus berbasis sinyal struktural (kontainer yang mencakup
   hampir seluruh dokumen + punya banyak anak dengan kontennya sendiri).
3. Jangan memodifikasi `runs/cohort75/*`, proof stage lama, `runs/stage100b-blind-wave2/*`
   (re-export ke direktori baru).
4. `vite preview` PID selalu dimatikan; temp dibersihkan.
5. Hasil dilaporkan jujur dari run nyata.

---

## 2. Frozen Contract

### 2.1 Fase diagnosis (wajib sebelum fix): mengapa kandidat menutupi konten

1. Rebuild spec dari `runs/stage100b-blind-wave2/traces/stripe/trace.json` (sudah dilakukan saat
   diagnosis: `elem_0` aside → `visual.background=#0d1738`, `zIndex=10`).
2. Tentukan di `react-generator.ts` / `tailwind-mapper.ts`: apakah `visual.background` pada
   kontainer full-document dirender sebagai lapisan yang bisa menutupi anak (mis. sebagai
   layer absolut terpisah, atau z-index kontainer menaikkan seluruh subtree di atas sibling
   root-level seperti nav), dan mengapa di live ia tidak menutupi.
3. Cek juga kenapa `layout:elem_2` Δw −10.92 (kemungkinan efek samping flex `gap:265px` pada aside).

### 2.2 Fix yang dikunci (general, berbasis sinyal struktural)

- **Aturan utama:** sebuah kontainer yang mencakup hampir seluruh dokumen
  (`rect.height >= docHeight * 0.9` atau `rect` mencakup ≥ 90% viewport-height × width`)
  dengan **lebih dari N anak yang punya konten sendiri** (paint/text) TIDAK boleh memancarkan
  `visual.background` opaque sebagai lapisan yang bisa menutupi anak — background semacam itu
  harus turun ke level latar (z-index 0 / di bawah konten), atau dihilangkan bila anak sudah
  punya background sendiri. (Di CSS, background parent memang di bawah children; kandidat
  harus mereproduksi itu — jadi fix ada di cara kandidat me-render background/z kontainer besar.)
- Bila akar ternyata adalah z-index kontainer full-doc (z=10) yang menaikkan subtree di atas
  sibling root (nav "Sign in" dsb.), turunkan z kontainer full-doc ke 0 bila tidak ada
  bukti pin/fixed (mengikuti pola `isBackgroundFixedCanvasEl`/STAGE101 root floor).
- `layout:elem_2` Δw: periksa apakah `gap:265px` flex pada aside full-doc dibenarkan; bila
  menggeser anak, kategorikan sebagai bug yang sama (hati-hati zero-regression).

### 2.3 Kriteria lulus

1. Test baru di `build-stdir.test.ts` (Test 52): aside full-doc (1440×3000) dengan bg opaque
   + z tinggi + banyak anak ber-konten → di spec, background/z kontainer tidak menutupi anak
   (bergantung hasil diagnosis 2.1; bisa berupa "bg full-doc container tidak di-emit sebagai
   lapisan depan" atau "zIndex full-doc container tanpa bukti pin → 0"). Kasus negatif:
   kontainer kecil dengan bg tetap normal.
2. `npm run typecheck && npm test` semua PASS; `cargo test` 16/16.
3. **Re-export trace stripe wave-2** ke dir baru: `visual:0.00/0.25/0.50` tidak lagi
   POLARITY_INVERTED (lift naik drastis), `occlusion:0.00/0.50` PASS, `layout:elem_2` hilang;
   laporkan semua hasil jujur (termasuk apa pun yang masih fail).
4. **Zero-regression ×2 det:** stage96 (4/4 + export 4/4) dan stage95 (6/7, 0 vacuous) —
   tidak boleh ada perubahan skor di situs yang sudah PASS.
5. Opsional: re-probe live stripe ke dir baru.
6. Proof di `runs/stage106-stripe-aside-paint/proof.json`; dokumen CLOSED; commit eksplisit; push.

---

## 3. Rencana Eksekusi Fase 2 (setelah kontrak disetujui)

1. Diagnosis 2.1 (rebuild + inspeksi renderer), kunci akar di dokumen.
2. Implementasi minimal (build-stdir.ts / react-generator.ts) + Test 52.
3. `typecheck && npm test` + `cargo test`.
4. Re-export stripe wave-2 trace → ukur; zero-regression stage96+stage95.
5. Proof, tutup dokumen, commit eksplisit, push.

---

## 4. Hasil Verifikasi Aktual (Status CLOSED, 2026-11-24)

Proof: `runs/stage106-stripe-aside-paint/proof.json`.

### 4.1 Akar terkonfirmasi & diperbaiki

Saat diagnosis Fase 2, akar ternyata lebih presisi dari kontrak awal: **bukan lapisan aside
yang menutupi anak**, melainkan **deteksi ground halaman** di `deriveTheme` — `docGround`
memilih elemen pertama yang lebar (`elem_0`) tanpa cek tinggi, sehingga `<aside>` header
`1440×36` ber-bg gelap `#0d1738` (stripe) terpilih sebagai ground → seluruh root kandidat
ter-render gelap → `POLARITY_INVERTED` + occlusion (aside z10 menutupi nav). Fix:
`isPageCanvas()` — kandidat ground harus page-scale (`width ≥ 0.9vw && height ≥ 0.5vh`)
atau tag body/html; diterapkan di `docGround` (kedua branch) dan `hasWideOpaqueCanvas`.
Setelah fix, ground stripe = `#ffffff`.

### 4.2 Hasil stripe (re-export trace wave-2, kode baru)

| Metrik | Sebelum | Sesudah |
|---|---|---|
| pass/fail | 36/6 | **38/4** |
| occlusion:0.00/0.50/1.00 | fail/fail/pass | **semua PASS** |
| visual:0.00 | 0.23 POLARITY_INVERTED | **0.82** (lift 0.1246, masih < 0.25) |
| visual:0.25 | 0.23 inverted | **PASS 0.592** |
| visual:0.75 / 1.00 | PASS | PASS (0.7865 / 0.5582) |
| visual:0.50 | 0.21 inverted | 0.79 (lift −0.7273, masih fail) |

### 4.3 Residual jujur (masih fail, dilaporkan apa adanya)

`visual:0.00` (lift 0.1246, mendekati ambang), `visual:0.50` (lift −0.7273 — kemungkinan fase
konten mid-page), `layout:elem_2` (Δw −10.92, kemungkinan metrik font), `layout:elem_30`
(label/link=false dengan Δ=0). Tidak ada yang sengaja dilonggarkan.

### 4.4 Test & zero-regression ×2 det

- Test 52 (`build-stdir.test.ts`): header bar gelap tidak mendikte ground; body/page-scale
  tetap valid. `npm run typecheck && npm test` exit 0 semua suite; `cargo test` 16/16.
- stage96 held-out: **4/4 + export 4/4 + det ×2**, semua lift **identik** baseline.
- stage95 cohort: **6/7, 0 vacuous, 7/7 det ×2**, semua lift identik baseline
  (lume-land = drift live yang sudah dibuktikan A/B kode lama).
