# verifier-04 — kurva belajar kampanye korpus

Kurasi 52 (34 lama + 18 baru) · generik lolos aturan 39 dari 15 domain · digugurkan <100 elemen: 46

| halaman generik | domain | kurasi | AUC sumber-tak-terlihat (regresi logistik) | per-sumber min / median | koefisien teratas |
|---|---|---|---|---|---|
| 20 | 5 | 52 | 0.855 ± 0.086 (n=11) | 0.805 / 0.854 | log_density_fold +1.95, type_range +1.36, log_median_gap +0.83 |
| 39 | 15 | 52 | 0.883 ± 0.092 (n=15) | 0.625 / 0.906 | type_range +1.82, log_density_fold +1.59, log_median_gap +0.55 |

Per sumber pada titik terakhir:

| domain | halaman | AUC |
|---|---|---|
| adminkit.io | 1 | 0.958 |
| adminlte.io | 2 | 1.000 |
| creative-tim.com | 2 | 0.960 |
| flowbite.com | 3 | 0.774 |
| framer.website | 3 | 0.747 |
| getbootstrap.com | 4 | 0.868 |
| ghost.io | 1 | 0.864 |
| github.io | 3 | 0.869 |
| html5up.net | 4 | 0.906 |
| kriesi.at | 2 | 0.981 |
| preline.co | 1 | 0.926 |
| shadcn.com | 2 | 0.625 |
| tabler.io | 2 | 0.969 |
| w3schools.com | 1 | 0.963 |
| wp-themes.com | 8 | 0.876 |

**Aturan berhenti:** LANJUT: ambang jumlah halaman belum tercapai

