# 06 — Cakupan Cacat: COLLINS F1–F10 & Blokir Anti-Bot

Sumber cacat: `docs/COLLINS_DIAGNOSIS.md`. Tabel ini memetakan tiap cacat ke
komponen v3 yang menambalnya — dan yang **tidak** (kejujuran lebih baik dari
KVF 1.000 palsu).

## 1. Cacat COLLINS

| # | Cacat | Komponen v3 penambal | Status |
|---|---|---|---|
| F1 | `text-align` tak pernah terekam → centering rusak | sensor `s.textAlign` → bridge `ta` → `typography.textAlign` | ✅ terekam + dijembatani; kanal alignment tuntas di DSL v2 (`buildSTDIR`) |
| F2 | logo 1×1 SVG → kotak persegi | `r:[x,y,w,h]` eksak utk semua node termasuk svg | ⚠️ terekam; aturan sizing media v2 (`react-generator`) = TODO |
| F3 | tinggi button/text leaf hilang | `r` memuat h untuk semua elemen | ⚠️ terekam; sizing leaf non-media v2 = TODO |
| F4 | matrix3d diratakan jadi `scale` skalar | sensor simpan **string matrix3d mentah** → bridge `ax` (t/s/r/k terdekomposisi) | ✅ bridge ✅; `buildTracks` v2 mengekstrak track `rotateX`/`scaleX`/`scaleY` terpisah |
| F5 | transition `clip-path` on-enter diregangkan jadi scrub | sensor `s.clipPath`+`s.transition` → bridge `trig` (at/durasi/easing/delay) | ✅ bridge ✅; `buildTriggerTimeline` v2 menghasilkan timeline transisi non-scrub (`isTrigger: true`) |
| F6 | shelf horizontal tak terwakili (scrollLeft 0 selamanya) | `findHScrollers()` + scrub `HFRAME` → bridge `hscroll`+`hx` | ✅ bridge ✅; `buildTracks` v2 mengikat track gerak `translateX` ke kontainer `hx` |
| F7 | `mux-player` (shadow-DOM media) dibuang pruner | deteksi `media` via `shadowRoot` | ✅ terekam (2 elemen/frame, shadow=True) + role `media` di trace v2 |
| F8 | paragraf editorial kalah kuota pruner | cuplikan teks `x` + retensi semantik bridge | ✅ 222/222 frame, hadir di `elements[]` |
| F9 | evaluator buta (KVF 1.000 palsu) | Algoritma DSRG (EPR topologis), ST-DTW elastis, & Weighted L2 Norm $\mathbb{R}^{11}$ | ✅ implementasi referensi di `src/eval/metrics-v3.ts` (7 unit test lulus via `npm test`) |
| F10 | LLM setia pada trace lossy | trace v3 + bridge → `ProbeOutput` v2 (schema VALID) + umpan balik diagnostik dimensional | ✅ umpan balik diagnostik bergradien kesalahan terstruktur di `src/eval/metrics-v3.ts` |

## 2. Cacat "15 situs diblokir"

| Penyebab blokir | Penambal |
|---|---|
| fingerprint CDP/Playwright | tidak ada CDP sama sekali; input = X11 asli (`isTrusted=true`) |
| perilaku mouse linier/teleport | Bézier + easing + jitter + overshoot (docs/02 §1) |
| WebGL = llvmpipe | spoof `getParameter` (docs/02 §2) + batas jujurnya (§4) |
| headless/instansi ganda | profil per worker, WM per display, window nyata 1920×1080 |

## 3. Kriteria lulus v3 (dari sudut pandang sensor)

1. Di situs yang dulu diblokir: `SCAN` + ≥90% frame penuh `maxScroll/25 + 1`
   berhasil terekam (P4: sweep berhenti di maxScroll = docHeight − clientHeight;
   sebelum P4 nilainya `docHeight/25`, termasuk ekor ter-clamp).
2. Di situs COLLINS: keempat atribut vital ada di trace pada elemen yang
   benar (verifikasi manual vs DevTools).
3. `dropped_frames = 0` pada 5 situs kohor pertama; timeout pilot < 5%.

## 4. Status verifikasi (run COLLINS, 2026-09-23)

Klaim "sudah diimplementasikan end-to-end" baru berlaku setelah 8 bug integrasi
diperbaiki — lihat `docs/07-CATATAN-INTEGRASI.md`. Hasil pada
`runs/site/wearecollins/trace-v3.jsonl`:

| Kriteria | Hasil |
|---|---|
| Frame lengkap | 384/384 (222 `FRAME` + 162 `HFRAME`), `docHeight 5547` |
| `dropped_frames` | 0 |
| F1–F8 terekam | ya — bukti per-cacat di docs/07 §2 (dicek `pipeline/coverage_check.py`) |
| Determinisme jam | satu delta `tv` = 16,0 ms di seluruh frame |
| Cocok ground truth | ya untuk F1–F8 (pembanding Playwright tanpa freeze) |
| F9 evaluator, F10 LLM | implementasi referensi & 7 unit test lulus di `src/eval/metrics-v3.ts`; konsumsi DSL/compiler tuntas di `build-stdir.ts` |

Yang **belum** terbukti: efektivitas anti-bot (COLLINS tanpa challenge) dan
kesetaraan semantik hasil bridge ke ST-DIR v2 (masih TODO).
