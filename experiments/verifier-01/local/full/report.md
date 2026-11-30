# verifier-01 — hasil

Perangkat: cpu  · torch 2.15.0+cpu · 5034.0 s

Halaman kurasi: 58 (57 domain) · himpunan utama: 34 · uji perpindahan: 24 ({'1440x900': 38, '1911x988': 19, '960x600': 1}) · kontrol generik: 4

## CV utama (lipatan menurut domain, halaman uji tak terlihat)

| hidden | parameter | DeepSets AUC kuat | akurasi | AUC ringan | Metrik tesis AUC kuat | akurasi | AUC ringan | AUC perpindahan (DeepSets / metrik tesis) |
|---|---|---|---|---|---|---|---|---|
| 64 | 20,353 | 0.725 ± 0.053 | 0.873 ± 0.095 | 0.658 ± 0.050 | 0.893 ± 0.039 | 0.789 ± 0.052 | 0.832 ± 0.049 | — |
| 128 | 77,569 | 0.745 ± 0.059 | 0.836 ± 0.092 | 0.652 ± 0.048 | 0.893 ± 0.039 | 0.789 ± 0.052 | 0.832 ± 0.049 | 0.690 ± 0.024 / 0.836 ± 0.019 |
| 256 | 302,593 | 0.742 ± 0.051 | 0.838 ± 0.112 | 0.643 ± 0.040 | 0.893 ± 0.039 | 0.789 ± 0.052 | 0.832 ± 0.049 | — |

Model utama (hidden 128): skor rata-rata kurasi = 0.317 ± 0.112, negatif kuat = 0.169 ± 0.060.

## Leave-one-operator-out (latih tanpa operator, uji pada operator itu)

| operator | DeepSets AUC | Metrik tesis AUC |
|---|---|---|
| type_flatten | 0.481 ± 0.041 | 0.457 ± 0.100 |
| snap_grid | 0.511 ± 0.022 | 0.862 ± 0.072 |
| even_rows | 0.475 ± 0.030 | 0.541 ± 0.057 |
| center_content | 0.488 ± 0.030 | 0.500 ± 0.045 |
| vertical_rhythm | 0.502 ± 0.020 | 0.948 ± 0.060 |
| uniform_height | 0.485 ± 0.033 | 0.543 ± 0.093 |

## Kontrol generik (tak pernah dilatih): skor 'kurasi'

| halaman | elemen | skor |
|---|---|---|
| gradient-cards | 39 | 0.180 ± 0.183 |
| house-ui | 33 | 0.113 ± 0.169 |
| pricing-tiers | 61 | 0.142 ± 0.190 |
| testimonial-footer | 77 | 0.111 ± 0.167 |

## Kotak putih

Sensitivitas DeepSets (|∂skor/∂fitur|, dinormalkan):

- center_x: 0.096
- log_font: 0.072
- log_aspect: 0.067
- role_container: 0.052
- tag_other: 0.048
- log_area: 0.046
- has_text: 0.045
- height: 0.042
- top_y: 0.042
- width: 0.042
- role_media: 0.038
- role_heading: 0.037
- tag_heading: 0.036
- tag_media: 0.036
- role_typography: 0.033
- depth: 0.032
- bg_luminance: 0.031
- text_luminance: 0.030
- font_weight: 0.030
- role_button: 0.030
- role_card: 0.030
- text_length: 0.029
- tag_interactive: 0.029
- fixed_or_sticky: 0.028

Koefisien terstandar regresi logistik:

- type_range: +1.16
- y_on_grid8: -0.77
- card_height_cv: +0.72
- log_median_gap: -0.65
- log_density_fold: +0.60
- log_font_variety: -0.37
- head_body_ratio: +0.21
- heading_scale: -0.12
- equal_row_fraction: -0.12
- centered_mass: -0.09
- font_entropy: -0.09
- asymmetry: +0.02
- gap_cv: -0.00
