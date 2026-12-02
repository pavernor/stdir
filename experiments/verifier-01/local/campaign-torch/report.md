# verifier-04 — kurva belajar kampanye korpus

Kurasi 55 (34 lama + 21 baru) · generik lolos aturan 61 dari 15 domain · digugurkan <100 elemen: 57

| halaman generik | domain | kurasi | AUC sumber-tak-terlihat (regresi logistik) | per-sumber min / median | koefisien teratas |
|---|---|---|---|---|---|
| 20 | 5 | 55 | 0.877 ± 0.046 (n=12) | 0.846 / 0.862 | log_density_fold +1.98, type_range +1.24, log_median_gap +0.94 |
| 40 | 15 | 55 | 0.889 ± 0.055 (n=14) | 0.683 / 0.920 | type_range +1.72, log_density_fold +1.67, log_median_gap +0.58 |
| 60 | 15 | 55 | 0.825 ± 0.109 (n=14) | 0.566 / 0.839 | type_range +1.65, log_density_fold +0.86, heading_scale +0.74 |
| 61 | 15 | 55 | 0.827 ± 0.113 (n=14) | 0.559 / 0.839 | type_range +1.65, log_density_fold +0.85, heading_scale +0.74 |

Per sumber pada titik terakhir:

| domain | halaman | AUC |
|---|---|---|
| adminkit.io | 1 | 0.989 |
| adminlte.io | 4 | 0.965 |
| creative-tim.com | 5 | 0.794 |
| flowbite.com | 8 | 0.756 |
| framer.website | 8 | 0.559 |
| getbootstrap.com | 4 | 0.940 |
| ghost.io | 1 | 0.911 |
| github.io | 3 | 0.833 |
| html5up.net | 4 | 0.839 |
| kriesi.at | 7 | 0.824 |
| preline.co | 1 | 0.851 |
| shadcn.com | 2 | 0.583 |
| tabler.io | 3 | 0.990 |
| w3schools.com | 2 | 0.970 |
| wp-themes.com | 8 | 0.793 |

Lengan belajar pada titik akhir (sekunder): A0_deepsets 0.859 ± 0.113, A1_quantile_phi 0.826 ± 0.138


**Aturan berhenti:** BERHENTI: ≥ 60 halaman, ≥ 15 domain, AUC < 0,85 → geometri saja tidak cukup

