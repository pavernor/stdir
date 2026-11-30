# verifier-01 — hasil

Perangkat: cuda Tesla T4 · torch 2.11.0+cu130 · 3933.5 s

Halaman kurasi: 58 (57 domain) · himpunan utama: 34 · uji perpindahan: 24 ({'1440x900': 38, '1911x988': 19, '960x600': 1}) · kontrol generik: 4

## CV utama (lipatan menurut domain, halaman uji tak terlihat)

| hidden | parameter | DeepSets AUC kuat | akurasi | AUC ringan | Metrik tesis AUC kuat | akurasi | AUC ringan | AUC perpindahan (DeepSets / metrik tesis) |
|---|---|---|---|---|---|---|---|---|
| 64 | 20,353 | 0.727 ± 0.046 | 0.863 ± 0.075 | 0.652 ± 0.053 | 0.887 ± 0.039 | 0.780 ± 0.050 | 0.828 ± 0.046 | — |
| 128 | 77,569 | 0.731 ± 0.041 | 0.834 ± 0.084 | 0.662 ± 0.057 | 0.887 ± 0.039 | 0.780 ± 0.050 | 0.828 ± 0.046 | 0.686 ± 0.027 / 0.837 ± 0.019 |
| 256 | 302,593 | 0.755 ± 0.044 | 0.825 ± 0.125 | 0.633 ± 0.039 | 0.887 ± 0.039 | 0.780 ± 0.050 | 0.828 ± 0.046 | — |

Model utama (hidden 128): skor rata-rata kurasi = 0.353 ± 0.093, negatif kuat = 0.192 ± 0.050.

## Leave-one-operator-out (latih tanpa operator, uji pada operator itu)

| operator | DeepSets AUC | Metrik tesis AUC |
|---|---|---|
| type_flatten | 0.478 ± 0.047 | 0.467 ± 0.080 |
| snap_grid | 0.510 ± 0.018 | 0.879 ± 0.079 |
| even_rows | 0.479 ± 0.035 | 0.538 ± 0.066 |
| center_content | 0.498 ± 0.033 | 0.497 ± 0.052 |
| vertical_rhythm | 0.507 ± 0.027 | 0.951 ± 0.061 |
| uniform_height | 0.491 ± 0.039 | 0.537 ± 0.123 |

## Kontrol generik (tak pernah dilatih): skor 'kurasi'

| halaman | elemen | skor |
|---|---|---|
| gradient-cards | 39 | 0.201 ± 0.165 |
| house-ui | 33 | 0.098 ± 0.115 |
| pricing-tiers | 61 | 0.160 ± 0.182 |
| testimonial-footer | 77 | 0.118 ± 0.118 |

## Kotak putih

Sensitivitas DeepSets (|∂skor/∂fitur|, dinormalkan):

- log_font: 0.073
- center_x: 0.071
- log_aspect: 0.070
- role_container: 0.055
- tag_other: 0.052
- log_area: 0.048
- height: 0.046
- top_y: 0.044
- width: 0.042
- tag_media: 0.040
- has_text: 0.040
- role_media: 0.039
- role_heading: 0.038
- tag_heading: 0.036
- role_card: 0.033
- role_typography: 0.032
- depth: 0.032
- bg_luminance: 0.031
- font_weight: 0.031
- role_button: 0.030
- tag_interactive: 0.030
- text_luminance: 0.029
- fixed_or_sticky: 0.029
- text_length: 0.028

Koefisien terstandar regresi logistik:

- type_range: +1.14
- y_on_grid8: -0.79
- card_height_cv: +0.68
- log_density_fold: +0.64
- log_median_gap: -0.62
- log_font_variety: -0.35
- head_body_ratio: +0.21
- heading_scale: -0.12
- equal_row_fraction: -0.11
- centered_mass: -0.11
- font_entropy: -0.08
- asymmetry: +0.03
- gap_cv: +0.01
