# verifier-02 — uji arsitektur

Halaman utama 34 · lipatan menurut domain · benih [0, 1, 2] · 5 lipatan · 23 menit (CPU)

| lengan | parameter | AUC uji (kuat) | akurasi | AUC ringan | AUC perpindahan |
|---|---|---|---|---|---|
| A0_deepsets | 77,569 | 0.743 ± 0.053 | 0.832 ± 0.116 | 0.668 ± 0.050 | 0.689 ± 0.023 |
| A1_quantile_phi | 143,105 | 0.728 ± 0.051 | 0.874 ± 0.092 | 0.657 ± 0.060 | 0.683 ± 0.030 |
| A2_quantile_raw | 29,953 | 0.647 ± 0.049 | 0.842 ± 0.161 | 0.574 ± 0.034 | 0.593 ± 0.031 |
| pembanding (13 fitur) | 14 | 0.893 ± 0.039 | 0.789 ± 0.052 | 0.832 ± 0.049 | 0.836 ± 0.019 |

## Selisih berpasangan pada AUC uji

| perbandingan | Δ | SE | interval 95% | naik pada |
|---|---|---|---|---|
| A1_minus_A0 | -0.015 | 0.016 | [-0.048, +0.019] | 7/15 |
| A2_minus_A0 | -0.096 | 0.018 | [-0.135, -0.057] | 3/15 |
| A1_minus_hand | -0.164 | 0.015 | [-0.196, -0.133] | 0/15 |
| A2_minus_hand | -0.246 | 0.015 | [-0.277, -0.214] | 0/15 |
| A0_minus_hand | -0.150 | 0.013 | [-0.178, -0.122] | 0/15 |

## Leave-one-operator-out (A1)

| operator | A1 AUC | pembanding AUC |
|---|---|---|
| type_flatten | 0.484 ± 0.053 | 0.457 ± 0.100 |
| snap_grid | 0.509 ± 0.019 | 0.862 ± 0.072 |
| even_rows | 0.487 ± 0.036 | 0.541 ± 0.057 |
| center_content | 0.489 ± 0.028 | 0.500 ± 0.045 |
| vertical_rhythm | 0.513 ± 0.028 | 0.948 ± 0.060 |
| uniform_height | 0.478 ± 0.045 | 0.543 ± 0.094 |

## Kontrol generik: skor dan persentil di antara skor per-halaman kurasi uji

| model | kurasi uji (median) | gradient-cards | house-ui | pricing-tiers | testimonial-footer |
|---|---|---|---|---|---|
| A0_deepsets | 0.37 | 0.22 (p29) | 0.14 (p24) | 0.19 (p26) | 0.13 (p24) |
| A1_quantile_phi | 0.25 | 0.09 (p17) | 0.06 (p13) | 0.09 (p17) | 0.07 (p16) |
| A2_quantile_raw | 0.22 | 0.18 (p22) | 0.21 (p34) | 0.19 (p23) | 0.21 (p41) |
| hand | 0.83 | 0.06 (p3) | 0.01 (p0) | 0.20 (p6) | 0.21 (p6) |
