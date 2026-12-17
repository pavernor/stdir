# arXiv Submission Package — Learning Design Intent Without Goodhart Collapse

Folder ini khusus disiapkan untuk publikasi preprint ke **arXiv** memakai **template resmi ACM** (`acmart.cls`, format `manuscript`, opsi `nonacm`): satu kolom, US Letter, Libertine + Biolinum + Inconsolata + newtxmath, bibliografi `ACM-Reference-Format`. Tidak ada file `.sty` buatan sendiri — seluruh kelas, font, dan gaya sitasi sudah tersedia di TeX Live yang dipakai server arXiv.

## Struktur Folder

- `main.tex` — Manuskrip lengkap arXiv (diawali `\pdfoutput=1`, `\documentclass[manuscript,nonacm]{acmart}`, tanpa klaim header jurnal/konferensi).
- `references.bib` — Sumber BibTeX terverifikasi (26 referensi akademik).
- `main.bbl` — Bibliografi terkompilasi (wajib disertakan karena auto-TeX arXiv tidak menjalankan `bibtex`).
- `tables/zeroshot_status.tex` — Bagian zero-shot yang **digenerate** dari artefak JSON hasil eksperimen (bukan ditulis tangan); selama belum ada arm yang selesai, isinya menyatakan itu secara eksplisit.
- `figures/` — 3 grafik vektor PDF bersih yang digenerate langsung dari artefak JSON eksperimen (TrueType embedded, nol Type 3 font, nol font warning).
- `main.pdf` — Preview hasil compile lokal (25 halaman, **jangan** di-upload ke arXiv; arXiv hanya menerima source archive).
- `arxiv-submission.tar.gz` — **File final siap-upload ke arXiv** (hanya berisi `main.tex`, `main.bbl`, dan `figures/*.pdf`, sudah lolos simulasi kompilasi arXiv tanpa `bibtex`).
- `scripts/generate_figures.py` — Regenerasi seluruh grafik dari JSON di `../experiments/design-lora-03/`.
- `scripts/generate_zeroshot_section.py` — Regenerasi `tables/zeroshot_status.tex` dari `results_v31/zeroshot_*/`.
- `scripts/build.sh` — Build lokal (`generate_figures.py` → `pdflatex` → `bibtex` → `pdflatex` × 2 → cek error/warning/overfull & `pdffonts`).
- `scripts/package_arxiv.sh` — Membentuk `arxiv-submission.tar.gz` bersih dan menjalankan simulasi server auto-TeX arXiv di sandbox terisolasi.

## Prasyarat Lokal

```bash
sudo pacman -S texlive-publishers texlive-fontsextra texlive-plaingeneric
```

`texlive-publishers` menyediakan `acmart.cls`; `texlive-fontsextra` menyediakan `libertine`, `zi4` (Inconsolata), dan `newtxmath`; `texlive-plaingeneric` menyediakan `binhex.tex` yang dibutuhkan `newtxmath`. Tanpa font tersebut acmart diam-diam jatuh ke Computer Modern.

## Cara Rebuild & Re-package Setelah Edit

```bash
# 1. Compile PDF lokal dan cek warning/overfull/fonts
bash arxiv/scripts/build.sh

# 2. Buat ulang paket upload arXiv + verifikasi simulasi server arXiv
bash arxiv/scripts/package_arxiv.sh
```

## Metadata Siap-Salin untuk Form Submit arXiv

- **Primary Category:** `cs.SE` (Software Engineering)
- **Cross-list Categories:** `cs.HC` (Human-Computer Interaction), `cs.LG` (Machine Learning)
- **Title:**
  `Learning Design Intent Without Goodhart Collapse: Verifiable Web Craft, Compositional Compilation, and Inference-Time Brief-Fit Alignment`
- **Authors:**
  `Alvin Vincent Oswald Reba`
- **Comments:**
  `25 pages, 4 figures, 7 tables, 2 listings. Code, verifiers, and evaluation artifacts: https://github.com/pavernor/stdir`
- **Recommended License:** `CC BY 4.0` (atau `arXiv.org perpetual, non-exclusive license`)
- **Abstract (ASCII-safe untuk form arXiv):**

```text
Training language models directly on raw HTML and CSS entangles high-level design intent--typographic hierarchy, tonal surface systems, spatial rhythm, layout archetype, and scroll choreography--with verbose markup syntax, driving outputs toward repetitive generic templates. We present a three-stage neurosymbolic architecture that decouples verifiable craft measurement, declarative design-intent synthesis (design-intent/1.0 JSON), and deterministic multi-archetype compilation into responsive HTML, spatiotemporal intermediate specifications, and buildable Vite/React 19/Tailwind CSS v4 applications. Across six audited milestones on a domain-strict corpus (122 training domains and 21 completely unseen held-out domains with zero style leakage in prompts), we establish five empirical results: (1) learned visual verifiers (craft-verifier-v2, domain-grouped 20x5 CV AUC 0.968 in-distribution, 0.739--0.784 out-of-fold on modern site builders) exhibit a critical blind spot--scoring a broken 3B model 0.908 conditional on pure visual embeddings even though 0/18 rendered pages pass deterministic runtime font-loading and copy-hygiene gates; (2) naive closed-loop Online DPO triggers severe Goodhart reward hacking (conditional craft-v1 0.691 vs. reference 0.434, achieved via showcase deletion, 11.20x display-scale inflation, and 20/20 collapse onto a single display typeface), which a redesigned v3/v3.1 alignment stack (sanitized SFT targets, bounded AGDiv, hard runtime QA gates) removes (20/1 wins, p = 2.10 x 1e-5); a stage-isolation analysis shows the recovery is attributable to target sanitation and QA gates, not to the DPO stage, which on a fixed corpus is neutral-to-negative versus SFT (); (3) per-page craft rewards mask severe inter-page monoculture across industries, whereas five deterministic Compositional Design Grammars backed by a Unified Page Model raise DINOv2 hero diversity by +24% to +63% and cut hero twins by 62%--89% on identical model weights with zero QA regression; and (4) pure blueprint-space inference-time Brief-Fit Best-of-N ranking over K=4, T=0.7 samples raises blueprint diversity and compiler fidelity without GPU retraining or OS-dependent score drift: dominant-font (Gloock) picks fall from 15/20 to 6.0/21, mean blueprint distance rises from 0.298 to 0.466, and override-free compilation from 60.0% to 95.2%, at the cost of a significant grammarFit-only baseline matching it on diversity while losing on brief content fit (). (5) two zero-training controls redraw the compute trade-off: an untrained Qwen2.5-7B collapses structurally (76.2% validity, no canonical hero, 13/16 pages on one face), while a hosted proposer with no design-intent training resolves 21/21 briefs and needs fewer compiler overrides than frozen v3.1 on the same paired briefs (0.35 vs. 1.40 per page; exact sign test p = 0.039); the base model's apparent 93.8% font compliance is an artefact of a compiler rule that catches serif but not sans monoculture. Together, these results support compositional compilation and blueprint-space verification as a competitive alternative to repeated 7B weight retraining, but not as a substitute for it: override compliance is a schema property any competent proposer already satisfies, while dispersion is the only axis where fine-tuning still leads, and no arm in this paper has been judged by a human.
```

## Langkah Upload ke arXiv

1. Buka [arxiv.org/submit](https://arxiv.org/submit) dan login (hubungkan **ORCID iD** di profil akun jika sudah punya).
2. Jika ini submit pertama pada kategori `cs.SE`/`cs.HC`/`cs.LG` memakai email non-institusional, selesaikan langkah **endorsement** terlebih dahulu dari endorser terverifikasi arXiv.
3. Pilih **TeX Live 2025** (default arXiv) dan upload **hanya** file `arxiv/arxiv-submission.tar.gz`.
4. Klik **Process Files**, periksa preview PDF yang di-generate server arXiv (pastikan 25 halaman, seluruh sitasi `[1]`–`[26]` dan 3 figur tampil utuh), lalu isi metadata di atas dan submit.
