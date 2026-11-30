# verifier-03 — negatif nyata

Kurasi utama 34 · generik nyata 23 dari 6 sumber · kontrol 4 · 5 menit (CPU)
Ambang elemen ≥ 1; digugurkan karena di bawah ambang: 0 halaman.

## P1 — verifier-01 menilai generik nyata tanpa pernah dilatih padanya

AUC kurasi-vs-generik: **0.726 ± 0.008** (per benih) → gagal (ambang ≥ 0,90 / ≥ 0,75)
- persentil median halaman generik di antara skor kurasi: 9%
- fraksi generik di bawah median kurasi: 0.78

| halaman generik | sumber | skor | persentil di antara kurasi |
|---|---|---|---|
| bs-cover | bs | 0.03 | 3% |
| sb-freelancer | sb | 0.10 | 3% |
| sb-clean-blog | sb | 0.16 | 3% |
| bs-carousel | bs | 0.16 | 3% |
| sb-agency | sb | 0.21 | 3% |
| bs-album | bs | 0.21 | 6% |
| sb-grayscale | sb | 0.30 | 6% |
| wp-neve | wp | 0.31 | 6% |
| twui-headers | twui | 0.32 | 9% |
| twui-heroes | twui | 0.32 | 9% |
| bs-checkout | bs | 0.33 | 9% |
| twui-footers | twui | 0.35 | 9% |
| twui-cta-sections | twui | 0.36 | 9% |
| wp-kadence | wp | 0.54 | 21% |
| wp-hestia | wp | 0.62 | 26% |
| wp-hello-elementor | wp | 0.66 | 26% |
| sb-business-frontpage | sb | 0.69 | 35% |
| h5u-editorial | h5u | 0.71 | 35% |
| shadcn-blocks-sidebar | shadcn | 0.90 | 71% |
| shadcn-blocks | shadcn | 0.91 | 71% |
| sb-coming-soon | sb | 0.91 | 74% |
| bs-blog | bs | 0.95 | 91% |
| bs-dashboard | bs | 0.98 | 97% |

## P2 — dilatih dengan generik nyata sebagai negatif, CV menurut domain

| model | AUC uji (halaman tak terlihat, kedua kelas) |
|---|---|
| logistic | 0.896 ± 0.090 |
| A0_deepsets | 0.886 ± 0.089 |
| A1_quantile_phi | 0.838 ± 0.116 |

A0 − regresi logistik: -0.010 ± 0.032 (SE, n=13)

A1 − regresi logistik: -0.057 ± 0.044 (SE, n=13)

Per sumber (regresi logistik; halaman sumber itu selalu berada di lipatan uji, tak pernah dilatih):

| sumber | halaman | AUC |
|---|---|---|
| bs | 6 | 0.849 |
| h5u | 1 | 0.921 |
| sb | 6 | 0.903 |
| shadcn | 2 | 0.667 |
| twui | 4 | 0.991 |
| wp | 4 | 0.961 |

## P3 — koefisien terstandar (regresi logistik, rata-rata lipatan)

- log_density_fold: +2.87
- log_median_gap: +0.95
- type_range: +0.72
- asymmetry: +0.19
- centered_mass: +0.17
- equal_row_fraction: -0.13
- head_body_ratio: -0.11
- log_font_variety: -0.09
- gap_cv: +0.09
- heading_scale: -0.09
- y_on_grid8: -0.06
- card_height_cv: -0.03
- font_entropy: +0.03

## Kontrol tulisan tangan (bukan bukti)

Skor menurut model P2: logistic 0.211 ± 0.235, A0_deepsets 0.349 ± 0.174, A1_quantile_phi 0.346 ± 0.227

