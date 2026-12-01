# verifier-04 — kurva belajar kampanye korpus

Kurasi 52 (34 lama + 18 baru) · generik lolos aturan 21 dari 5 domain · digugurkan <100 elemen: 38

| halaman generik | domain | kurasi | AUC sumber-tak-terlihat (regresi logistik) | per-sumber min / median | koefisien teratas |
|---|---|---|---|---|---|
| 20 | 5 | 52 | 0.855 ± 0.086 (n=11) | 0.805 / 0.854 | log_density_fold +1.95, type_range +1.36, log_median_gap +0.83 |
| 21 | 5 | 52 | 0.861 ± 0.091 (n=11) | 0.830 / 0.858 | log_density_fold +1.83, type_range +1.31, log_median_gap +0.82 |

Per sumber pada titik terakhir:

| domain | halaman | AUC |
|---|---|---|
| getbootstrap.com | 4 | 0.888 |
| github.io | 3 | 0.841 |
| html5up.net | 4 | 0.830 |
| shadcn.com | 2 | 0.869 |
| wp-themes.com | 8 | 0.858 |

**Aturan berhenti:** belum: butuh ≥ 40 halaman generik dari ≥ 15 domain

