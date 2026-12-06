# verifier-05 / Craft Verifier v1 — Model Siap Pakai (White-Box, Tanpa GPU)

Dibangun 2026-12-02 dari audit `verifier-01..04` tanpa mengubah satu pun berkas protokol beku (`experiments/verifier-01/` tetap utuh).

## 1. Perbaikan Bug & Prinsip Desain dari Audit `verifier-04`

Audit terhadap `experiments/verifier-01/train.py` mengungkap empat masalah yang diperbaiki pada pipa bersih `extract_rich.py` → `train_craft_v1.py` → `src/eval/craft-verifier.ts`:

1. **Koefisien terstandar asli:** memakai `regression.coef_[0]` langsung, bukan `scaler.scale_ * regression.coef_[0]` (yang sebelumnya menekan fitur ber-SD kecil 2–8× seperti `log_font_variety` dan `equal_row_fraction`).
2. **Asimetri kiri–kanan sejati (`asymmetry_true`):** memotong luas tiap kotak di garis tengah `vw / 2` (sebelumnya `center >= vw / 2` memasukkan hero full-width/centered 100% ke sisi kanan).
3. **Jarak vertikal median (`log_median_gap`):** memakai median asli (bukan mean) dan imputasi median latih saat 0 gap (bukan default `0.0`).
4. **Cakupan lipatan bersih & anti-perancu:** memisahkan `log_fold_media` vs `log_fold_text` dengan *union* piksel (tanpa hitung ganda kotak bertumpuk), **mengeluarkan `<iframe>`** dari hero media (sehingga pratinjau dokumentasi `ui.shadcn.com/blocks` tidak dikira hero media), serta lantai anti-*gaming* `max(p05(fs), 8px)` untuk `type_range`.
5. **Korpus latih bersih (`standalone`):** kelas negatif latih memakai **23 template situs utuh** (7 domain: `framer.website`, `getbootstrap.com` non-dashboard, `ghost.io`, `github.io`, `html5up.net`, `wp-themes.com`) melawan **51 situs kurasi bersih** (membuang 1 template Webflow yang ikut masuk kohort kurasi lama). Dashboard admin/cart/invoice (`11` halaman) dan galeri dokumentasi `<iframe>` (`5` halaman) dikeluarkan dari pelatihan dan diuji sebagai *zero-shot stress test*.

## 2. Ablasi Lapisan Fitur (20 benih × 5 lipatan CV menurut domain = 100 lipatan)

| Lengan Fitur | All-Generic CV (51 vs 39, 15 dom) | Standalone CV (51 vs 23, 7 dom) | Framer OOF | Catatan |
|---|---:|---:|---:|---|
| `verifier-04` lama (AS-IS, 13 fitur) | `0,883 ± 0,092` | `0,887 ± 0,079` | `0,747` | 3 bug fitur + perancu admin |
| `T0` — `geometry_minimal` (8 fitur) | `0,867 ± 0,100` | `0,788 ± 0,120` | `0,627` | Untuk fallback `PageNodeMetric[]` |
| `T1` — `static_geom` bersih (14 fitur) | `0,910 ± 0,067` | `0,890 ± 0,093` | `0,817` | Perbaikan bug + pisah `iframe`/union |
| **`static` produksi (17 fitur: T1 + 3 gaya tipografi)** | **`0,938 ± 0,059`** (`min 0,816 / med 0,956`) | **`0,913 ± 0,086`** | **`0,784`** | **Terbaik tanpa scroll scrubbing** |
| **`full` produksi (22 fitur: static + scroll depth, transform/opacity, WebGL, font aset)** | **`0,949 ± 0,052`** (`min 0,769 / med 0,961`) | **`0,922 ± 0,087`** | **`0,739`** | **Terbaik untuk `trace.json` penuh** |
| `T4` — 27 fitur (Regresi Logistik C=0,2) | `0,937 ± 0,063` | `0,902 ± 0,120` | `0,562` | Kinetik pin/paralaks mentah kalah di Framer |
| `T4` — 27 fitur (`HistGradientBoosting`) | `0,898 ± 0,088` | `0,804 ± 0,167` | `0,320` | Overfit pada N≈74; kalah dari linear |

### Uji Stress Independen (*Zero-Shot*, tidak pernah masuk pelatihan)

Model produksi dilatih pada `51 kurasi vs 23 template situs utuh` dengan kalibrasi Platt netral-prior (`50/50`), lalu diuji pada 5 himpunan luar:
- **`control-a30` (4 halaman klise tulisan tangan, resep ketat):** `full` rata-rata `0,010` (`static` `0,049`) — 4/4 ditolak telak.
- **`eval-direct` (31 halaman hasil prompt langsung Qwen/DeepSeek):** `full` menolak **81%** (`< 0,50`), `static` menolak **61%** — tanpa pernah dilatih pada output LLM; jauh lebih tajam dibanding ketika admin dashboard mencemari pelatihan (`65%`).
- **`admin/dashboard/cart/invoice` (11 halaman):** `full` rata-rata `0,077` (`static` `0,148`) — tetap ditolak bersih meski dikeluarkan dari latih.
- **`doc-gallery` (`shadcn`/`flowbite`/`preline`, 5 halaman):** `full` rata-rata `0,193` (`static` `0,154`) — tidak lagi tertipu `<iframe>`.
- **Kurasi minimalis `< 100` elemen (8 halaman Awwwards):** `static` rata-rata `0,491` (`full` `0,379`), otomatis ditandai `confidence=medium/low` oleh penjaga OOD.

## 3. Artefak & Paritas Produksi

- **Bobot model:** `models/craft-verifier-v1.json` (~22 KB, nol Python/PyTorch/GPU saat inferensi).
- **Runtime TypeScript:** `src/eval/craft-verifier.ts` (mendukung `scoreCraftFromTrace`, `scoreCraftFromNodes`, `craftToFeedbackViolations`, `formatCraftReport`).
- **CLI siap pakai:** `scripts/score-craft.ts` via `npm run craft:score`.
- **Paritas numerik Python ↔ TypeScript** pada 7 trace nyata lintas ketiga profil (`full`, `static`, `geometry_minimal`):
  - Selisih maksimum fitur: `1,78 × 10⁻¹⁵`
  - Selisih maksimum skor: `3,33 × 10⁻¹⁶` (presisi IEEE-754 float64)

## 4. Cara Pemakaian

```bash
# Skor satu halaman dari trace.json atau direktori probe
npm run craft:score -- runs/cohort75/cuberto

# Mode Best-of-N reranker (mengurutkan beberapa kandidat dari terbaik ke terburuk)
npm run craft:score -- --rank runs/cohort75/cuberto runs/cohort-new/linear runs/eval-direct/apc/candidate-direct-qwen-nofonts

# Emit saran terstruktur (DiagnosticFeedbackViolation) untuk loop perbaikan LLM
npm run craft:score -- --feedback runs/cohort-new/linear

# Skor cepat tanpa kinetika scroll (profil static 17 fitur) atau keluaran JSON
npm run craft:score -- --profile static --json runs/cohort75/lume-land/trace.json
```

## 5. Batasan Jujur (Harus Diperhatikan Saat Dipakai)

1. **Jangan jadikan *hard blocker* untuk situs ultra-minimalis berbasis teks:** blog/portofolio teks murni (`overreacted.io`, `brittanychiang.com`, esai `pudding.cool`) tetap cenderung mendapat skor rendah (`0,15–0,25`), sedangkan SaaS modern bermedia/tipografi (`stripe.com` `0,88`, `resend.com` `0,78`, `raycast.com` `0,69`, `linear.app` `0,60–0,64`) lulus. Gunakan sebagai **diagnostik, Best-of-N reranker, dan umpan balik LLM** — bukan gate tunggal penolak halaman.
2. **Template Framer modern (`AUC ~0,74–0,78`) masih menjadi lawan terberat:** template Framer meniru skala tipografi besar dan animasi scroll; pembeda utamanya adalah `equal_row_fraction` dan disiplin bobot/ukuran font.
3. **Resep input ideal:** model dilatih pada viewport `1440×900` dengan `≥ 100` elemen. Input di bawah `50` elemen atau viewport lain otomatis ditandai `confidence=low/medium`.
