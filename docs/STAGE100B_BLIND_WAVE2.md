# STAGE100B — Zero-Touch Blind Held-Out Wave 2 (6 Situs Produksi Baru)

**Status:** CLOSED
**Date:** 2026-11-23
**Baseline HEAD:** `6ae1db4` (STAGE99 — mesin apa adanya, tanpa satu pun perubahan kode)
**Eksekusi:** `node scripts/stage100b-blind-wave2.mjs` (tanpa `STAGE100B_REUSE_PROBE`), proof di `runs/stage100b-blind-wave2/proof.json`, log `runs-stage100b.log`.
**Zero-touch terbukti:** `git diff src/ scripts/demo-run.ts` kosong sebelum & sesudah run (`proof.json` → `zeroTouch.srcAndDemoRunDiffEmpty = true`); semua `serverPid` `vite preview` mati; tidak ada proses vite tersisa.

---

## 1. Tujuan

Ukur **first-shot blind pass rate jujur** dari mesin STAGE99 (`6ae1db4`) apa adanya pada **6 situs produksi kelas berat visual yang 100% belum pernah dipakai/di-tune di repo ini** (bukan bagian dari `cohort75`, `stage95-*`, `stage96-*`, maupun stage apa pun sebelumnya). STAGE100B murni **pengukuran blind**: jika ditemukan bug atau fail, dicatat dan didiagnosa akar masalahnya secara jujur — **tidak di-patch lalu dijalankan ulang seolah-olah blind**. Perbaikan bug baru masuk stage terpisah.

## 2. Target Eksak (Terkunci Sebelum Eksekusi)

| # | Slug | URL | Tantangan Visual / Arsitektur |
| --- | --- | --- | --- |
| 1 | `stripe` | `https://stripe.com/` | Flagship SaaS — WebGL mesh gradient, diagram & kartu UI padat |
| 2 | `vercel` | `https://vercel.com/` | Platform dev — grid SVG presisi, showcase UI kompleks, tipografi kustom |
| 3 | `raycast` | `https://www.raycast.com/` | Dark glassmorphism — glow, kartu UI macOS padat, media kaya |
| 4 | `supabase` | `https://supabase.com/` | Dark SaaS — bento grid, panel kode/UI interaktif, gradien |
| 5 | `dixonbaxi` | `https://www.dixonbaxi.com/` | Agensi branding kelas Awwwards — media editorial full-bleed & motion |
| 6 | `clerk` | `https://clerk.com/` | Showcase komponen UI interaktif ultra-padat (stress-test `denseRaster`) |

**Fallback pra-deklarasi (satu-satunya):**
`https://www.framer.com/` — **HANYA** untuk mengganti situs yang terblokir saat probe oleh HTTP 403/429/CAPTCHA/anti-bot. Fallback **tidak boleh** dipakai untuk mengganti situs yang gagal secara visual/layout.

## 3. Parameter Probe & Evaluasi — IDENTIK DENGAN STAGE96 (BEKU)

### 3.1 Probe (`src/probe/run.ts`)

```
--viewport 1440x900
--max-elements 600
--max-keyframes 80
--max-text-length 0
--dense-step 25
--time-window 6000
--time-runs 2
--interaction-discover
--channel chrome
NODE_OPTIONS=--max-old-space-size=8192
timeout = 600000 ms (10 menit per probe)
```

### 3.2 Gate A — Visual Scroll Fidelity ×2 (deterministik)

`scripts/demo-run.ts --offline --channel chrome` dijalankan **2×** per situs dengan toleransi beku identik cohort75/STAGE96 (lokasi konstanta di kode):

- `MIN_LIFT = 0.25` dan `VACUOUS_BASELINE = 0.985` — `src/eval/visual-diff.ts` (baris 72–74); lift ternormalisasi `(score − baseline)/(1 − baseline)` harus `>= 0.25` pada setiap stop `visual:0.00 / 0.25 / 0.50 / 0.75 / 1.00`.
- `stabilityThreshold = 0.995` (stop 0.00 selalu 0.995) — `src/probe/scroll-sampler.ts`; reference wajib `frames settled`.
- Semua check ketat lain tanpa pelonggaran: `layout:*`, `occlusion:*`, `media`, `offline`, `runtime errors`, `reference: frames settled`.
- Determinisme ×2: verdict, pass/fail/unverified/vacuous, dan daftar fail harus identik antar run.

### 3.3 Gate B — Standalone Multi-Viewport Offline Export ×2 (deterministik)

`src/compiler/export-app.ts --trace <trace.json> --build --verify-offline`, dijalankan **2×** per situs (verifikasi internal sudah berjalan ×2 di dalam `--verify-offline`), pada viewport:

- Desktop `1440×900`, Tablet `1024×768`, Tablet `768×1024`, Mobile `390×844`.
- Lulus ketat: `spillRate < 5%` per viewport (`scrollW <= vw + 2`: 1440→≤1442, 1024→≤1026, 768→≤770, 390→≤392), `0` broken images, `0` bad HTTP responses, `0` console/page errors, `0` external requests (offline penuh), web fonts tercapture, media lokal 100% (`missing = 0`).

### 3.4 Telemetri Diagnostik per Situs (wajib dicatat di `proof.json`)

Diambil dari `trace.json` hasil probe + log probe (read-only, tanpa mengubah kode):

- `rawDomNodeCount`, `elementCount` (`trace.metadata`)
- `denseRasterCount` (jumlah elemen ber-flag `denseRaster` di `trace.elements`)
- `parityPassTriggered` — atau sebagai ganti: `max |refOffsetY − settledScrollY|` antar stop (dari `scroll-sampler` STAGE98 parity pass / states referensi)
- `canvasFramesCount` (total frame canvas/video yang terekam di seluruh elemen)
- `probeDurationSec` (durasi probe aktual per situs, detik)

## 4. Aturan Zero-Touch (STRICT — DIKUNCI SEBELUM PROBE)

1. **DILARANG mengubah satu baris pun di `src/` atau `scripts/demo-run.ts` selama STAGE100B.** Jika ditemukan bug/fail → catat jujur + diagnosa akar masalah; jangan di-patch lalu dijalankan ulang seolah blind.
2. **DILARANG melonggarkan ambang beku:** `MIN_LIFT = 0.25`, `VACUOUS_BASELINE = 0.985`, `stabilityThreshold = 0.995`, serta seluruh toleransi layout/occlusion/media/offline/export.
3. **Isolasi per situs di runner:** satu situs error/crash saat probe atau demo-run → try/catch per situs, lanjut ke situs berikutnya; status `probe-error` / `demo-error` / `FAIL` dilaporkan transparan di `proof.json` (batch tidak boleh dihentikan oleh 1 kegagalan).
4. **DILARANG memodifikasi** `runs/cohort75/*` atau `runs/stage95-*` / `runs/stage96-*`.
5. **Selalu matikan `vite preview` server PID** (`artifact.json` → `serverPid`) di blok `finally` dan bersihkan direktori temporer.

## 5. Taksonomi Pelaporan Jujur (untuk setiap fail/error di `proof.json`)

| Kategori | Makna |
| --- | --- |
| `probe-crash` | Probe itself error/crash (timeout, browser crash, dsb.) |
| `anti-bot` | Situs memblokir probe (403/429/CAPTCHA) → eligible untuk fallback `framer.com` |
| `layout` | Check `layout:*` gagal |
| `occlusion` | Check `occlusion:*` gagal |
| `media` | Check `media` gagal (poster/frame/video) |
| `visual-lift` | Stop `visual:*` dengan `lift < 0.25` (bukan vacuous) |
| `vacuous` | Stop `visual:*` vacuous (baseline ≥ 0.985 / referensi tidak stabil) — dilaporkan, tidak dihitung sebagai fail, tetap menghalangi PASS |
| `nondeterministic` | Run ×2 tidak identik |
| `export-spill` | Gate B gagal: spill ≥ 5%, scrollW > vw+2, broken image, bad HTTP, console error, atau external request saat offline |

## 6. Kriteria Selesai STAGE100B

1. Semua **6 situs selesai diukur ×2** (Gate A ×2 + Gate B ×2), termasuk yang berakhir `probe-error`/`demo-error`/`FAIL` (asalkan dilaporkan transparan).
2. Proof tersimpan di `runs/stage100b-blind-wave2/proof.json` (wajib `git add -f` karena berada di bawah `runs/`), berisi tabel Gate A & Gate B lengkap + seluruh telemetri §3.4 per situs.
3. Setiap fail/error didiagnosa penyebab nyatanya (baca-saja: `contract.json`, `step_*.png` vs `scroll_*.png`, `trace.json`) dan diklasifikasikan per taksonomi §5 — **tanpa menyentuh `src/`**.
4. `git diff src/ scripts/demo-run.ts` kosong (bukti zero-touch), tidak ada proses `vite preview` tersisa, dokumen ini diubah ke `Status: CLOSED`.

## 7. Rencana Eksekusi (Fase 2 — hanya setelah kontrak ini disetujui)

1. Buat `scripts/stage100b-blind-wave2.mjs` mengikuti pola `scripts/stage96-awwwards-heldout.mjs`, dengan: dukungan `STAGE100B_REUSE_PROBE=1` & `STAGE100B_ONLY=<csv>`, `try/catch` per situs (1 kegagalan tidak menghentikan batch), penyimpanan Run-1 screenshots + `contract.json` ke `runs/stage100b-blind-wave2/shots/<slug>/`, penulisan `runs/stage100b-blind-wave2/proof.json` lengkap telemetri §3.4, pematian `serverPid` di `finally`, dan pembersihan direktori temporer.
2. Jalankan penuh `node scripts/stage100b-blind-wave2.mjs` **tanpa mengubah `src/`**.
3. Diagnosa baca-saja untuk setiap situs FAIL/error.
4. Perbarui dokumen ini ke `Status: CLOSED` (tabel hasil, skor blind `X/6` visual strict PASS, `Y/6` export PASS, `Z/30` visual stops PASS, total vacuous/unverified, determinisme ×2, taksonomi akar masalah).
5. Verifikasi `git diff src/ scripts/demo-run.ts` kosong, tidak ada `vite preview` tersisa, commit file eksplisit lalu push ke `origin/master`.

---

## 8. HASIL EKSEKUSI (Status: CLOSED)

### 8.1 Skor blind first-shot jujur

| Metrik | Hasil |
| --- | --- |
| Situs terukur | **6/6** diproses (5/6 terukur penuh; `raycast` = `probe-error`) |
| **Gate A visual full strict PASS** | **`2/6` declared (`2/5` terukur): `vercel`, `supabase`** |
| Visual stops PASS | **`13/25`** (5 situs terukur × 5 stop; `raycast` tidak terukur) |
| **Gate B export multi-viewport PASS** | **`5/5` terukur** (stripe, vercel, supabase, dixonbaxi, clerk — semua `ok=true`) |
| Vacuous total | **5** (semua dari `dixonbaxi`: 5/5 stop) |
| Unverified total | **2** (`dixonbaxi`: `reference: scroll driver`, `time:elem_10/opacity`) |
| Determinisme ×2 | **100%** — semua pasangan run identik (verdict, pass/fail/vacuous, daftar fail) pada Gate A & Gate B |
| Fallback `framer.com` dipakai | **TIDAK** — tidak ada situs yang terblokir HTTP 403/429/CAPTCHA/anti-bot saat probe |
| Zero-touch | `git diff src/ scripts/demo-run.ts` **kosong**; semua `serverPid` mati |

### 8.2 Gate A — Visual Scroll Fidelity ×2 (`demo-run --offline --channel chrome`, MIN_LIFT=0.25 beku)

| Situs | Verdict | P/F/U/V | Lifts (`0.00/0.25/0.50/0.75/1.00`) | Det ×2 | Tax |
| --- | --- | --- | --- | --- | --- |
| `stripe` | **FAIL** | 36/6/0/0 | ✗- / ✗- / ✗- / ✓0.6248 / ✓0.5582 | true | visual-lift, occlusion, layout |
| `vercel` | **PASS** | 42/0/0/0 | ✓0.9362 / ✓0.7402 / ✓0.7275 / ✓0.8239 / ✓0.8915 | true | — |
| `raycast` | **probe-error** | — | — (probe timeout, lihat §8.5) | — | probe-crash |
| `supabase` | **PASS** | 78/0/0/0 | ✓0.8100 / ✓0.8026 / ✓0.4548 / ✓0.3914 / ✓0.8384 | true | — |
| `dixonbaxi` | **FAIL** | 21/5/2/5 | ~ / ~ / ~ / ~ / ~ (semua vacuous) | true | vacuous, layout |
| `clerk` | **FAIL** | 33/4/0/0 | ✗-0.1572 / ✗0.1836 / ✗-0.4059 / ✓0.4584 / ✗-0.1408 | true | visual-lift |

### 8.3 Gate B — Export Multi-Viewport Offline ×2 (`export-app --build --verify-offline`, spill<5%, scrollW≤vw+2)

| Situs | Verdict | Det ×2 | Fonts | Media | Desktop 1440 (broken/bad/err/ext) | 768 | 1024 | 390 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `stripe` | **PASS** | true | 2 | 43/43 | 0/0/0/0 | 0.0%/768 | 0.0%/1024 | 0.0%/390 |
| `vercel` | **PASS** | true | 7 | 10/10 | 0/0/0/0 | 0.0%/768 | 0.0%/1024 | 0.0%/390 |
| `raycast` | — (probe-error) | — | — | — | — | — | — | — |
| `supabase` | **PASS** | true | 4 | 46/46 | 0/0/0/0 | 0.0%/768 | 0.0%/1024 | 0.4%/390 |
| `dixonbaxi` | **PASS** | true | 13 | 31/31 | 0/0/0/0 | 0.0%/768 | 0.0%/1024 | 0.0%/390 |
| `clerk` | **PASS** | true | 14 | 60/60 | 0/0/0/0 | 0.0%/768 | 0.0%/1024 | 0.0%/390 |

### 8.4 Telemetri diagnostik per situs (dari `proof.json`)

| Situs | Durasi probe (s) | rawDom | elementCount | denseRaster | parityPass | max\|refOffsetY−settledScrollY\| | canvasFrames | Paradigm |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `stripe` | 390.8 | 4334 | 600 | 4 | 4 | 0 | 2 | webgl-canvas |
| `vercel` | 244.3 | 1229 | 300 | 0 | 4 | 222 | 2 | dom |
| `raycast` | timeout 600 | — | — | — | — | — | — | — |
| `supabase` | 423.6 | 7640 | 600 | 4 | 0 | 3310 | 0 | dom |
| `dixonbaxi` | 127.4 | 1214 | 122 | 0 | 0 | 0 | 0 | dom |
| `clerk` | 299.6 | 7628 | 600 | 3 | 0 | 0 | 0 | dom |

(Catatan jujur: `vercel` Δoffset=222px dan `supabase` Δoffset=3310px tetap PASS karena Gate A membandingkan kandidat vs frame referensi, bukan vs settledGeometry; `dixonbaxi` `totalScrollHeight=900` == tinggi viewport → `maxScroll=0`.)

### 8.5 Taksonomi akar masalah (diagnosa baca-saja: `contract.json`, `scroll_*.png`, `trace.json`, `export-manifest.json` — tanpa menyentuh `src/`)

1. **`raycast` — `probe-crash` (probe-error).** Probe `https://www.raycast.com/` terkena timeout 600s (`spawnSync` status 143/SIGTERM) saat fase `--interaction-discover` dengan banyak klik di-skip (`member click timeout/intercepted`); scroll driver baru ready setelah 21678ms. **Tidak ada sinyal HTTP 403/429/CAPTCHA/anti-bot** pada output → fallback `framer.com` **tidak** dipakai sesuai kontrak. Bukti: `runs-stage100b.log`, `proof.json → sites[raycast].probe.error`. Input stage berikutnya: probe raycast butuh timeout lebih panjang atau strategi discover lebih konservatif (perbaikan ada di stage terpisah, bukan di sini).
2. **`stripe` — `visual-lift` + `occlusion` + `layout` (deterministik ×2).**
   - Hero WebGL canvas `elem_50` hanya terekam **2 frame, keduanya @progress 0** (`canvasFramesCount=2`, di bawah ambang ≥3 abstain untuk replay multi-fase) → pada stop 0.00/0.25/0.50 kandidat menampilkan frame statis dengan `POLARITY_INVERTED` (luma ref 0.77–0.85 → cand 0.09–0.12, score ≈ 0.21–0.23); stop 0.75/1.00 PASS saat hero sudah off-screen (✓0.6248 / ✓0.5582).
   - `occlusion:0.00` & `occlusion:0.50`: di kandidat, `elem_0` (`<aside>`, rect trace 1440×36) **melebar menjadi 1440×15521 (satu dokumen penuh)** sehingga meng-oklusi `elem_32` ("Sign in") dan 6 elemen lain (kartu berita "Lovable…", "Gamma…", "Runway…").
   - `layout:elem_2`: link "Learn more" meleset Δx=4.14px, Δw=−10.92px.
3. **`dixonbaxi` — `vacuous` (5/5 stop) + `layout` (5 fail) + 2 `unverified`.** `totalScrollHeight=900` == viewport 900 → `maxScroll=0`, scroll driver `static-fallback` ("no vertical scroll range to calibrate"; situs memakai scroll berbasis transform, bukan window scroll) → kelima frame referensi identik (null=1 antar-referensi) sehingga **semua stop visual VACUOUS jujur** (bukan PASS palsu). Layout: `elem_1` (logo link) Δx=65px; `elem_101/105/109/113` (kartu "NEW WORK …" berupa `<a role=button>`) gagal label (teks tidak selamat, meski geometri Δ=0). Unverified: `reference: scroll driver`, `time:elem_10/opacity` (pemicu −580px di luar [0,0]).
4. **`clerk` — `visual-lift` (4/5 stop, deterministik ×2).** `rawDomNodeCount=7628` dengan `elementCount` ter-cap 600 + 3 kontainer `denseRaster` (showcase ultra-padat) → pada stop 0.00/0.25/0.50/1.00 kandidat justru lebih dekat ke `static-layer`/referensi stop lain (lift −0.4059 s.d. 0.1836 < 0.25); hanya 0.75 yang PASS (✓0.4584). Ini konsisten dengan limit budget elemen yang sama seperti residual `linear.app` 0.75 pada STAGE96 — dilaporkan jujur tanpa pelonggaran.
5. **`vercel`, `supabase` — PASS penuh** (semua stop, semua check; export 0.0% spill, media 100% lokal).

### 8.6 Bahan input objektif untuk stage berikutnya

- Rekam **≥3 frame multi-progres** untuk canvas WebGL hero seperti stripe (saat ini 2 frame @progress sama → abstain), dan audit mengapa `<aside>` nav (elem_0) melebar ke tinggi dokumen penuh di kandidat (occlusion massal).
- Tangani situs **tanpa rentang scroll window native** (dixonbaxi: transform-scroll, maxScroll=0) — saat ini semua stop menjadi vacuous; perlu lengan referensi berbasis transform/expandedLayout agar bisa diukur, bukan sekadar vacuous.
- Naikkan fidelity pada situs ultra-padat (clerk: 7628 raw DOM vs cap 600 + denseRaster) — stop scroll-driven reveal masih di bawah MIN_LIFT.
- Probe `raycast` membutuhkan timeout > 600s atau discover yang lebih konservatif (bukan anti-bot; fallback framer tidak relevan).
