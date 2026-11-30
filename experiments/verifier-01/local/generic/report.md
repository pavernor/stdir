# verifier-03 — negatif nyata

Kurasi utama 34 · generik nyata 9 dari 5 sumber · kontrol 4 · 5 menit (CPU)
Ambang elemen ≥ 100; digugurkan karena di bawah ambang: 14 halaman.

## P1 — verifier-01 menilai generik nyata tanpa pernah dilatih padanya

AUC kurasi-vs-generik: **0.533 ± 0.028** (per benih) → gagal (ambang ≥ 0,90 / ≥ 0,75)
- persentil median halaman generik di antara skor kurasi: 35%
- fraksi generik di bawah median kurasi: 0.56

| halaman generik | sumber | skor | persentil di antara kurasi |
|---|---|---|---|
| sb-agency | sb | 0.20 | 3% |
| wp-neve | wp | 0.31 | 6% |
| wp-kadence | wp | 0.54 | 21% |
| h5u-editorial | h5u | 0.69 | 35% |
| sb-business-frontpage | sb | 0.70 | 35% |
| shadcn-blocks | shadcn | 0.89 | 65% |
| shadcn-blocks-sidebar | shadcn | 0.91 | 74% |
| bs-blog | bs | 0.95 | 91% |
| bs-dashboard | bs | 0.98 | 97% |

## P2 — dilatih dengan generik nyata sebagai negatif, CV menurut domain

| model | AUC uji (halaman tak terlihat, kedua kelas) |
|---|---|
| logistic | 0.774 ± 0.156 |
| A0_deepsets | 0.815 ± 0.135 |
| A1_quantile_phi | 0.698 ± 0.171 |

A0 − regresi logistik: +0.041 ± 0.069 (SE, n=9)

A1 − regresi logistik: -0.076 ± 0.071 (SE, n=9)

Per sumber (regresi logistik; halaman sumber itu selalu berada di lipatan uji, tak pernah dilatih):

| sumber | halaman | AUC |
|---|---|---|
| bs | 2 | 0.843 |
| h5u | 1 | 0.815 |
| sb | 2 | 0.598 |
| shadcn | 2 | 0.658 |
| wp | 2 | 0.814 |

## P3 — koefisien terstandar (regresi logistik, rata-rata lipatan)

- log_density_fold: +1.50
- log_median_gap: +1.26
- card_height_cv: -0.40
- centered_mass: +0.29
- log_font_variety: -0.28
- gap_cv: -0.25
- heading_scale: +0.19
- asymmetry: +0.14
- type_range: +0.14
- font_entropy: +0.10
- equal_row_fraction: -0.07
- head_body_ratio: +0.02
- y_on_grid8: +0.01

## Kontrol tulisan tangan (bukan bukti)

Skor menurut model P2: logistic 0.518 ± 0.342, A0_deepsets 0.414 ± 0.160, A1_quantile_phi 0.460 ± 0.185

