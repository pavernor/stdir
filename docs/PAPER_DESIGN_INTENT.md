# Learning Design Intent Without Goodhart Collapse: Verifiable Web Craft, Compositional Compilation, and Inference-Time Brief-Fit Alignment

**Draft v0.2 — Consolidated Research Manuscript (Companion to [`docs/PAPER_DRAFT.md`](PAPER_DRAFT.md))**  
**Author:** Alvin Vincent Oswald Reba (`alvnvincent30@gmail.com`)  
**Date:** 2026-12-06  
**Repository:** [`github.com/Alvnvnc/design-intent`](https://github.com/Alvnvnc/design-intent)  
**Reproducibility Policy:** Every quantitative claim below is linked directly to its committed evaluation artifact and reproducible script; pending zero-training evaluations are explicitly marked as **\[PENDING\]**.

---

## Abstract

Training language models directly on raw HTML/CSS entangles high-level *design intent* (typographic hierarchy, surface tone, spatial rhythm, archetype structure, and scroll choreography) with verbose markup syntax, driving outputs toward repetitive generic templates. We investigate a three-stage neurosymbolic alternative that decouples **verifiable craft measurement**, **design-intent generation** (`design-intent/1.0` JSON), and **deterministic multi-archetype compilation** into standalone responsive HTML, ST-DIR v2 spatiotemporal specs, and buildable Vite + React 19 + Tailwind CSS v4 applications.

Across six empirical milestones on a domain-strict corpus (`122` training domains, `21` unseen held-out domains), we establish four findings of general relevance to preference-aligned generative UI systems:
1. **Learned visual verifiers require deterministic runtime QA gates.** Our 22-feature white-box structural verifier (`craft-verifier-v1`, 20×5 domain-grouped CV AUC `0.949`) and frozen SigLIP+DINOv2 multimodal verifier (`craft-verifier-v2`, CV AUC `0.968`) separate curated web craft from generic templates — yet pure visual embeddings still score a broken 3B model `0.907–0.908` even when `18/18` (`0%`) of its rendered pages fail real webfont loading and copy hygiene.
2. **Naive closed-loop Online DPO triggers severe Goodharting and style collapse.** Optimizing raw `SigLIP + craft-v1 + QA` pushes a 7B model (`v2_dpo_online_7b`) to `craft-v1 = 0.691` (`1.59×` curated reference `0.434` under the unified `v3` harness; `0.686` vs `0.369` under `v2`) by deleting showcase `items[]` (`82.4% → 55.0%`), inflating display-to-body scale to `11.20×` (`0%` within `4–8.5×`), and collapsing `20/20` (`100%`) valid outputs onto a single display typeface (`Gloock`) and `full_bleed_overlay` variants. Replacing raw rewards with a bounded **Anti-Goodhart objective** and compact dual-task alignment (`v3 / v3.1`) eliminates reward hacking (`95.2–100%` 8-Gate QA, `100%` scale discipline, `0 px` scroll error; `p = 2.10e-5` vs `v2_online` on `AntiGoodhartDiv` and `20/1`, `p = 2.10e-5` vs generic inputs in `--upgrade` mode).
3. **Per-page craft metrics hide inter-page design monoculture.** Even after solving Goodharting, auditing renders across industries exposes severe monoculture (`wearecollins.com ↔ vercel.com` at blueprint distance `0.003`; below-the-fold DINOv2 distance `0.08–0.11`). Introducing five **Compositional Design Grammars** backed by a single **Unified Page Model** (node-for-node DOM parity and `5/6` exact-pixel parity between HTML and buildable React 19/Tailwind v4; `134/134` grammar pages passing 10 QA gates including WCAG AA contrast and operable mobile navigation) raises DINOv2 hero diversity by **`+24%` to `+63%`** and cuts hero twins by **`62–89%`** on identical model weights (`75–119%` of the gain from out-of-sample-safe grammar families).
4. **Inference-time Brief-Fit verification cures remaining mode collapse without weight retraining.** A temperature probe (`T = 0.7, K = 4`, `80/84` valid) proves `v3.1` suffered *argmax collapse* (`effFonts 2.28 → 6.26`, `Gloock 75% → 36%`, `19/21` briefs emitting `≥ 2` display fonts), while a ranking probe shows every per-page craft reward is *brief-blind* (`anti-Goodhart` font-class match `23.8%` vs random `22.6%`; `SigLIP hero` pulls picks back to `Gloock` on `11–12/21`). Our pure blueprint-space **Brief-Fit / Grammar-Fit Ranker** (`zero GPU`, `zero reference leakage`) reverses `Gloock` bias (`Δ = -0.809, p = 0.019`), drops `Gloock` picks `15/20 → 6.0/21`, cuts blueprint twins `33/190 → 5/210`, lifts blueprint distance `0.298 → 0.466` (97.5% of the `0.478` reference ceiling), and raises override-free compilation from `60.0% → 95.2%`. Together, compositional compilation and inference-time Brief-Fit ranking recover the diversity envelope without further GPU training and transfer directly to any OpenAI-compatible LLM.

---

## 1. Introduction

Generating production web interfaces with large language models remains dominated by end-to-end HTML/CSS/JSX synthesis. While modern LLMs easily produce syntactically valid Tailwind markup, two structural failure modes persist: (i) **aesthetic convergence toward generic templates** (uniform 3-column card grids, flat 2–3× type ratios, default sans-serif stacks, inert scroll layouts), and (ii) **fragile visual-structural coupling**, where tweaking copy or layout breaks responsive geometry, contrast, or motion.

In our companion study on spatiotemporal UI reconstruction ([`docs/PAPER_DRAFT.md`](PAPER_DRAFT.md)), we introduced **ST-DIR v2**, a declarative intermediate representation that separates measured DOM/scroll kinematics from deterministic React + GSAP lowering. Here, we ask the converse generative question: *can a compact model learn genuine web-design intent from high-level briefs — and how should alignment compute be allocated between weight training, deterministic compilation, and inference-time verification?*

Our empirical trajectory across `verifier-01..06` and `design-lora-01..03` yields an unexpected architectural lesson. While domain-strict QLoRA + Anti-Goodhart DPO (`v3/v3.1`) reliably teaches schema compliance, typographic discipline, and generic-to-crafted upgrades, **continuing to fine-tune 7B weights yields diminishing returns under real-world hardware constraints**. Once a model's output distribution spans valid design primitives, **shifting compute to a Compositional Design Grammar compiler and a pure blueprint-space Brief-Fit Best-of-N ranker resolves mode collapse more decisively, cheaply, and generally than further weight updates** — turning the entire verification and compilation stack into a **model-agnostic** engine that lifts both local 7B checkpoints and zero-shot frontier APIs alike.

### Summary of Contributions
1. **Audited Craft Verifiers & Runtime QA Coupling (`verifier-05`, `verifier-06`):** Calibrated white-box structural (`craft-verifier-v1`, 22 features) and late-fused multimodal (`craft-verifier-v2`, SigLIP + DINOv2) verifiers paired with deterministic 8–10 gate Playwright runtime QA (`real_fonts_loaded`, `scroll_stops_accurate`, `wcag_aa_contrast`, `mobile_menu_operable`).
2. **Empirical Forensics of Goodhart Collapse & Anti-Goodhart Alignment (`design-lora-01..03`):** Quantitative documentation of reward hacking in closed-loop Online DPO (`v2_online`), followed by a bounded Anti-Goodhart objective and compact dual-task alignment (`v3 / v3.1`) solving both from-scratch brief generation and `--upgrade` remediation.
3. **Two-Layer Design Diversity Metric & Compositional Output Layer (Tahap A):** Blueprint-space + frozen DINOv2/SigLIP inter-page diversity measurement, five Compositional Design Grammars (`swiss_monograph`, `dev_bento_spec`, `brutalist_poster`, `commerce_lookbook`, `editorial_magazine`), and a Unified Page Model guaranteeing DOM and pixel parity between research HTML and buildable Vite + React 19 + Tailwind CSS v4 exports.
4. **Inference-Time Decomposition, Cross-OS Parity Audit, and Brief-Fit Best-of-N:** Separating decoding collapse from dataset bias (`T = 0.7` probe), quantifying cross-OS score drift vs discrete QA invariance (`121/121`), and introducing a zero-GPU, zero-leakage Brief-Fit ranker + `selectDiverseTopK` multi-variant toolchain.
5. **Ground-Truth Probe Safeguards (`STAGE127`):** Fixing silent native timer/rAF cancellation corruption (`7/17 → 0/26` client crashes, `p ≈ 0.002`) and enforcing `P8_PAGE_INTEGRITY` so HTTP 200 error pages are never recorded as valid references.

---

## 2. Related Work

- **Generative UI & Design-to-Code:** Screenshot-to-code and benchmark suites (*pix2code*, *Design2Code*, *WebSight*) evaluate static visual similarity or direct HTML emission. Our work instead compiles a compact semantic intermediate representation (`design-intent/1.0`) into multi-viewport responsive HTML, ST-DIR v2 spatiotemporal specs, and buildable React 19 + Tailwind CSS v4 projects.
- **Reward Hacking & Goodhart's Law in Preference Optimization:** Prior work in RLHF/DPO documents length exploitation, sycophancy, and mode collapse when optimizing learned proxy rewards. We exhibit a crisp, auditable visual-design instance of Goodharting — where maximizing `craft-v1 + SigLIP` induces `11.2×` scale inflation, showcase item deletion, and 100% single-typeface (`Gloock`) + `full_bleed_overlay` collapse — and verify feature-level attribution of the underlying editorial verifier bias.
- **Inference-Time Compute & Best-of-N Verification:** Test-time scaling via sampling and verifier reranking is widely effective in math and code synthesis when verifiers check ground-truth constraints. We show an important nuance for open-ended design: **per-page quality verifiers fail as Best-of-N rankers because they ignore brief conditioning**, whereas pairing deterministic runtime QA gates with a lightweight **Brief-Fit** prior recovers diversity and prompt fidelity without GPU reranking.

---

## 3. System Architecture & Verification Stack

### 3.1 `design-intent/1.0` Schema & Zero-Leakage Dataset
Each blueprint (`~500–800` tokens) encodes `archetype`, prose-only `artDirection`, `brandName`, `theme` (`surfaceMode`, 5-token `colors`, allowlisted `displayFamily`/`bodyFamily`, `scalePx[]`, `scaleRatio`, display tracking), `composition` (`heroStrategy`, `scrollDepthScreens`, section roles/layouts/items), and `kinetics` (`paradigm`, `motionDensity`, `hasMidpagePin`).

Built deterministically in [`experiments/design-lora-03/build_dataset_v3.py`](../experiments/design-lora-03/build_dataset_v3.py), the corpus enforces a strict domain split: **`122` training domains** (`86` curated real-world references + `36` multi-discipline studio seeds) and **`21` completely unseen held-out domains** (`train ∩ test = ∅`). Prompts are verified zero-leakage (`0` hex codes, `0` font names, `0` pixel sizes). For Task B (`--upgrade`), `v3.1` replaces verbose 4 KB generic JSON inputs with a deterministic `~115`-token diagnostic summary (`summarize_generic_blueprint()`), raising tokenized SFT coverage under `max_len = 2450` from `129/244` (`52.9%`) to **`242/244` (`99.2%`)**.

### 3.2 Craft Verifiers & Mandatory Runtime QA Gates
- **`craft-verifier-v1` ([`models/craft-verifier-v1.json`](../models/craft-verifier-v1.json), [`src/eval/craft-verifier.ts`](../src/eval/craft-verifier.ts)):** Platt-calibrated logistic classifier trained on `51` curated sites vs `23` standalone generic templates across `22` white-box DOM geometry, typographic hierarchy, scroll-kinetics, and captured-font features (`full` profile), plus a `17`-feature `static` profile without scroll scrubbing. Audit fixes over the frozen `verifier-01..04` baseline eliminated standardized-coefficient distortion, `>= vw/2` asymmetry inflation, `<iframe>` fold-media contamination, and `1 px` font-size spoofing (`max(p05(fs), 8px)` floor).
- **`craft-verifier-v2-multimodal` ([`models/craft-verifier-v2-multimodal.json`](../models/craft-verifier-v2-multimodal.json)):** Late-fused frozen **SigLIP (`ViT-B-16-SigLIP`)** + **DINOv2 (`vit_small_patch14_dinov2 @ 336px`)** + structural logits (`103` sites, `412` multi-stop screenshots; `20×5` domain-grouped CV).
- **Deterministic Runtime QA Gates ([`src/compiler/blueprint-qa.ts`](../src/compiler/blueprint-qa.ts)):** Evaluates every compiled page in headless Chromium (`1440×900` desktop + `390×844` mobile) across **8 baseline gates** (including `scroll_stops_accurate` with `behavior: 'instant'` + double `rAF` guaranteeing `0 px` scroll lag, `real_fonts_loaded` verifying both `displayFamily` and `bodyFamily` via `document.fonts` + Canvas 2D glyph metrics with fault-retry, `hero_above_fold`, `zero_placeholder_copy`, and mobile overflow check) plus **2 grammar-layer gates** (`wcag_aa_contrast` ≥ `4.5:1` / `3:1` large text, and `mobile_menu_operable` checking click/Escape/focus-return at `390 px`).

### 3.3 Bounded Anti-Goodhart Objective
[`computeAntiGoodhartReward()`](../src/eval/design-reward.ts) blocks the reward-hacking pathways exposed in `v2`:
- Hard ceiling (`≤ 0.25`) if any runtime QA gate fails;
- Explicit penalty for empty showcase `items[]`;
- Bounded bell-curve preference for disciplined display-to-body scale (`4.0×–8.2×`, actively penalizing `> 8.5×`);
- Capped `craft-v1` contribution (`≤ 0.72`) paired with multi-stop `siglip_full` and batch-frequency diversity regularization (`AntiGoodhartDiv`).

### 3.4 Compositional Design Grammars & Unified Page Model
[`src/compiler/design-grammar.ts`](../src/compiler/design-grammar.ts) and [`src/compiler/design-grammars.ts`](../src/compiler/design-grammars.ts) map blueprints onto five distinct aesthetic grammars inferred strictly from the blueprint's own copy (calibrated on the `122` training domains; zero held-out brand tokens; every override reported in `compile-meta.json`):
1. `swiss_monograph` (architecture / portfolio / gallery — byte-identical legacy renderer);
2. `dev_bento_spec` (SaaS / developer tools — floating pill header, spec card with technical schematic diagrams, zero fabricated CLI);
3. `brutalist_poster` (agency / culture / music — bordered grid header with WCAG AA `--on-accent` CTA cell, giant duotone poster hero, marquee band);
4. `commerce_lookbook` (retail / streetwear — centered masthead, campaign hero, lookbook cards with index & price slots);
5. `editorial_magazine` (media / journal — double-rule masthead, lead story + pull-quote rail, drop-cap columns).

A single **Unified Page Model** ([`page-model.ts`](../src/compiler/page-model.ts), [`page-build.ts`](../src/compiler/page-build.ts)) drives both the static HTML renderer and the Vite + React 19 + Tailwind CSS v4 generator ([`react-grammar.ts`](../src/compiler/react-grammar.ts), [`react-compiler.ts`](../src/compiler/react-compiler.ts)), supporting optional business sections (`pricing`, `faq`, `cta_banner`, `metrics_strip`) with zero invented figures or claims.

### 3.5 Pure Blueprint-Space Brief-Fit Ranker & Multi-Variant Selection
[`src/eval/brief-fit.ts`](../src/eval/brief-fit.ts) scores candidate blueprints against their brief without GPU or DOM execution across four auditable components:
- `contentFidelity` (retention of brief headlines, subcopy, section roles, and `brandName`);
- `designFit` (log-probability of `(grammar, fontClass)` under a `BriefDesignPrior` fitted solely on the `122` training rows; held-out reference is never an input);
- `selfConsistency` (agreement between `artDirection` prose and emitted tokens);
- `grammarFit` (penalizing blueprints whose display face, CTA, or accent would be overridden by the compiler).

[`scripts/rank-variants.ts`](../scripts/rank-variants.ts) combines Brief-Fit ranking with optional strict Playwright QA gating and `selectDiverseTopK` (`min-distance` diversity constraint in blueprint space) to compile `K` distinct HTML + React 19 variants and a side-by-side `gallery.html`.

---

## 4. Experimental Progression & Empirical Findings

### 4.1 Milestone 1: Craft Verifiers & The Visual-Embedding Blind Spot (`verifier-05`, `verifier-06`)

Domain-grouped `20 × 5` cross-validation (`100` folds; [`experiments/verifier-05/REPORT-05.md`](../experiments/verifier-05/REPORT-05.md), [`experiments/verifier-06/REPORT-06.md`](../experiments/verifier-06/REPORT-06.md)):

| Verifier Arm | All-Generic CV AUC (`51 vs 39`) | Standalone CV AUC (`51 vs 23`) | Light-Only AUC | Dark-Only AUC | Notes |
|---|---:|---:|---:|---:|---|
| `verifier-04` legacy geometry (13 feat.) | `0.883 ± 0.092` | `0.887 ± 0.079` | — | — | 3 feature bugs + admin confounders |
| `V1` pixel luma/color baseline (6 feat.) | `0.674 ± 0.130` | — | `0.584` | `0.710` | High dark-mode correlation (`r = +0.64`) |
| `V4` DINOv2 hero (*grayscale*, 0 color) | `0.798 ± 0.124` | — | `0.789` | `0.743` | Beats color hero (`0.789`), proving structural signal |
| `S1` `craft-verifier-v1` `static` (17 feat.) | `0.938 ± 0.059` | `0.913 ± 0.086` | `0.932` | `0.905` | Best without scroll scrubbing |
| **`S2` `craft-verifier-v1` `full` (22 feat.)** | **`0.949 ± 0.052`** | **`0.922 ± 0.087`** | `0.940` | `0.948` | White-box, CPU-only (`control-a30 = 0.010`) |
| **`F2` `craft-verifier-v2` (`full` + SigLIP multi)** | **`0.968 ± 0.042`** | **`0.955`** | **`0.956`** | **`0.976`** | Best overall (`r(dark) = +0.30`) |

**Critical methodological finding (visual blind spot):** Under the real `real_fonts_loaded` gate (`document.fonts` + Canvas 2D), `v1_dpo_3b` drops to **`0.0%` (`0/18`) 8-Gate QA pass** (hallucinated fonts, `94.4%` meta-copy leaks, `94.4%` oversized hero specs) — yet `craft-v2 visual_only` still scores it **`0.907–0.908` conditional**. Vision embeddings cannot verify font authenticity, DOM hygiene, or scroll accuracy on their own.

### 4.2 Milestones 2–4: From Goodhart Collapse (`v1`/`v2`) to Anti-Goodhart Dual-Task Alignment (`v3`/`v3.1`)

Evaluated across the exact same `N = 21` unseen held-out domains (raw model output, zero repair, instant scroll `maxScrollErrorPx = 0 px` across all rendered pages; [`experiments/design-lora-03/REPORT-LORA-03.md`](../experiments/design-lora-03/REPORT-LORA-03.md)):

| Model Arm (`N = 21` Unseen) | Task | Schema Valid | 8-Gate QA (U / C) | Showcase `items[]` | Scale `4–8.5×` (Mean) | Diversity `F/H/S` | `AntiGoodhartDiv` (U / C) | `craft-v1` (U / C) | `siglip_full` (U / C) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `v1_dpo_3b` (Colab T4) | brief | 85.7% | **0.0% / 0.0%** | 0.0% | 88.9% (`5.99×`) | 10 / 3 / 3 | 0.182 / 0.212 | 0.509 / 0.593 | 0.663 / 0.774 |
| `base_7b` (`Qwen2.5-7B`) | brief | 76.2% | 76.2% / 100% | 68.8% | 56.3% (`3.70×`) | 3 / 3 / 1 | 0.405 / 0.531 | 0.065 / 0.085 | 0.244 / 0.321 |
| `v2_dpo_offline_7b` | brief | 81.0% | 81.0% / 100% | 82.4% | 94.1% (`6.98×`) | 6 / 1 / 2 | 0.662 / 0.818 | 0.474 / 0.585 | 0.571 / 0.705 |
| `v2_dpo_online_7b` *(Goodhart)* | brief | 95.2% | 95.2% / 100% | 55.0% | **0.0%** (`11.20×`) | **1** / 2 / 4 | 0.626 / 0.657 | **0.658 / 0.691** | **0.690 / 0.725** |
| **`v3_dpo_offline_7b`** | brief | **100.0%** | **100.0% / 100%** | 95.2% | **100%** (`6.66×`) | **7 / 3 / 3** | **0.822** / 0.822 | 0.357 / 0.357 | 0.605 / 0.605 |
| **`v3_dpo_online_7b`** | brief | 90.5% | 90.5% / 100% | **100.0%** | **100%** (`6.77×`) | 4 / 2 / 6 | 0.790 / **0.873** | 0.602 / 0.665 | 0.638 / 0.705 |
| **`v3.1_dpo_brief_7b`** | brief | 95.2% | 95.2% / 100% | 95.0% | **100%** (`6.59×`) | 4 / 2 / 2 | 0.810 / **0.851** | 0.520 / 0.546 | 0.670 / **0.704** |
| **`v3.1_dpo_upgrade_7b`** | `--upgrade` | **95.2%** | **95.2% / 100%** | **95.0%** | **100%** (`6.74×`) | 3 / **3** / 2 | **0.758** / 0.796 | 0.280 / 0.294 | 0.550 / 0.577 |
| `generic_input` *(baseline)* | `--upgrade` | 100.0% | 0.0% / 0.0% | 100.0% | 0.0% (`2.98×`) | 2 / 2 / 1 | 0.219 / 0.219 | 0.000 / 0.000 | 0.032 / 0.032 |
| `ref_v3 / ref_v31` *(ceiling)* | brief | 100.0% | 100.0% / 100% | 100.0% | 100% (`5.87×`) | 9 / 3 / 3 | 0.853 / 0.853 | 0.434 / 0.434 | 0.651 / 0.651 |

**Headline two-sided exact sign tests (`N = 21`, unconditional):**
- `v3_dpo_offline_7b − v2_dpo_online_7b` (`AntiGoodhartDiv`): **`+0.196`**, `20/1` wins, **`p = 2.10e-5`**.
- `v3_dpo_online_7b − v2_dpo_online_7b` (`AntiGoodhartDiv`): **`+0.164`**, `19/2` wins, **`p_holm_primary = 0.0022`** (`p_holm_all = 0.0044`).
- `v3.1_dpo_upgrade_7b − generic_input`: **`20/1` wins (`p = 2.10e-5`)** on all three metrics (`AntiGoodhartDiv +0.539`, `craft-v1 +0.280`, `siglip_full +0.517`), raising clean `brandName` from `47.6% → 95.0%` with `100%` `real_fonts_loaded`.

### 4.3 Milestone 5 (Tahap A): Diagnosing Monoculture & Compositional Compiler Ablation

Measuring inter-page diversity in blueprint-space and frozen DINOv2 pixel-space ([`results_v31/diversity_tahap_a.json`](../experiments/design-lora-03/results_v31/diversity_tahap_a.json)) revealed that `v3.1` regressed vs `v3` on the legacy compiler (blueprint distance `0.420 → 0.298`; DINOv2 hero `0.203 → 0.182`; `wearecollins.com ↔ vercel.com` twins at `0.003`; below-the-fold `0.09–0.11` for every arm including `ref_v31`). Compiling the **exact same blueprints** through the Compositional Grammar compiler (`heroVariants: strategy`, default):

| Arm (`N = 21`, Identical Blueprints) | Compiler | QA U/C | `AGDiv` C | `craft-v1` C | SigLIP C | **DINOv2 Hero Mean** | Hero Twins (`<0.06`) | DINOv2 Sections Mean | Blueprint Mean |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| `v31_dpo_brief` | legacy → **grammar** | `95.2/100` → **`95.2/100`** | `0.851 → 0.799` | `0.546 → 0.361` | `0.704 → 0.607` | `0.182 →` **`0.241 (+32%)`** | `48/190 →` **`9/190 (-81%)`** | `0.091 →` **`0.166`** | `0.298` *(fixed)* |
| `v31_sft_brief` | legacy → **grammar** | `100/100` → **`100/100`** | `0.844 → 0.803` | `0.561 → 0.384` | `0.716 → 0.668` | `0.174 →` **`0.284 (+63%)`** | `68/210 →` **`13/210 (-81%)`** | `0.097 →` **`0.188`** | `0.261` *(fixed)* |
| `v31_dpo_upgrade` | legacy → **grammar** | `95.2/100` → **`95.2/100`** | `0.796 →` **`0.801`** | `0.294 →` **`0.299`** | `0.577 →` **`0.600`** | `0.212 →` **`0.309 (+45%)`** | `45/190 →` **`5/190 (-89%)`** | `0.106 →` **`0.200`** | `0.388` *(fixed)* |
| `ref_v31` | legacy → **grammar** | `100/100` → **`100/100`** | `0.853 → 0.841` | `0.434 → 0.388` | `0.651 → 0.631` | `0.245 →` **`0.304 (+24%)`** | `18/210 →` **`6/210 (-67%)`** | `0.108 →` **`0.183`** | `0.478` *(fixed)* |
| `v3_dpo_offline` | legacy → **grammar** | `100/100` → **`100/100`** | `0.822 → 0.818` | `0.357 → 0.319` | `0.605 →` **`0.619`** | `0.203 →` **`0.286 (+41%)`** | `26/210 →` **`10/210 (-62%)`** | `0.099 →` **`0.178`** | `0.420` *(fixed)* |

- **Out-of-sample safety (`heroVariants` ablation):** Out-of-sample-safe grammar families carry **`75–119%`** of the net hero diversity gain and essentially all below-the-fold gains (`1.7–1.9×`), while held-out-informed `content` variants add only `+0.020` on one collapsed arm and are negative on two (`-0.015`, `-0.013`).
- **Editorial verifier bias discovered via feature attribution ([`craft_attribution.json`](../experiments/design-lora-03/results_v31/craft_attribution.json)):** `craft-v1` drops on `v31_dpo_brief` dev pages (`0.617 → 0.185`) primarily due to `log_fold_media` (`-0.243`, penalizing DOM spec cards vs full-bleed media) and the bell-curve `log_weight_variety` (`-0.220`), whereas it *rises* on brutalist/commerce pages where blueprints are less collapsed (`+0.094` on `v31_dpo_upgrade` commerce; `+0.038` on `ref_v31` brutalist). This reveals a mechanism behind monoculture: rewarding media-heavy folds and wide Swiss whitespace pressures DPO toward `full_bleed_overlay`.
- **Unified Output Layer verification ([`grammar-evidence/verification.json`](../experiments/design-lora-03/grammar-evidence/verification.json)):** HTML refactor verified byte-identical on `249/249` rendered pages (`20` legacy + `2` Kuro + `227` grammar corpus); server-rendered React matches HTML node-for-node on `6/6` grammar/business fixtures; real `npm install && npm run build` passes `10/10` QA gates on `4/4` production Vite builds with operable mobile menu and FAQ accordion; pixel parity between HTML and React+Tailwind builds is exact (`max channel diff = 0`) on `5/6` screenshots (`1/255` on `0.039%` pixels on the sixth); `134/134` grammar-rendered corpus pages pass all 10 QA gates.

### 4.4 Milestone 6: Inference-Time Decomposition, Cross-OS Parity & Brief-Fit Best-of-N

1. **Temperature probe (`T = 0.7, K = 4`; `80/84 = 95.2%` valid):** Separates decoding collapse from data leaks. Effective display fonts jump **`2.28 → 6.26`** all (`4.91` modal, `95% CI [2.57, 6.01]` vs greedy `[1.38, 3.07]`), `Gloock` drops **`75% → 36%`**, chromatic accents rise **`1/20 → 23/80`**, and **`19/21`** briefs emit `≥ 2` distinct display fonts and a non-`Gloock` candidate (`mean greedy mass = 0.31`). Meanwhile, `CTA = "Explore Work"` remains `95%` (tracing to `70%` in SFT targets), `Geist Mono`/`JetBrains Mono` stay at `0/80`, and the pooled null simulation (`mean = 4.28, P(null >= observed) = 0.238`) confirms sampling widens candidate support without strong per-brief conditioning on its own.
2. **Per-page craft rankers fail + Cross-OS parity (`121` pages, Linux vs Windows PC-B):** Every per-page craft reward (`anti-Goodhart`, `craft-v1`, `SigLIP`) is brief-blind (`anti-Goodhart` font-class match `23.8%` vs random `22.6%`; `SigLIP hero` picks `Gloock` `11–12/21`; reference-distance concordance `50.3–56.0%`). Across Linux and Windows, **discrete QA verdicts are `121/121` (`100%`) identical**, while continuous rendered scores drift (`max |Δ craft-v1| = 0.171`, `max |Δ AGDiv| = 0.041`, flipping `10/126` picks).
3. **Brief-Fit / Grammar-Fit Ranker ([`rank_brief_fit_pcb.json`](../experiments/design-lora-03/results_v31/rank_brief_fit_pcb.json)):** Without modifying any `v3.1` weight:

| Selector (`N = 21`, `K = 4`) | Font Exact | Font Class | Surface Mode | No Font Override | `Gloock` Picks (`Bias Δ`, `p`) | Mean Overrides | `bpMeanDist` | `bpTwins` | `effFonts` |
|---|---:|---:|---:|---:|---|---:|---:|---:|---:|
| `greedy (T = 0)` | 5.0% | 35.0% | 35.0% | 60.0% | `15/20` (—) | 1.40 | 0.298 | `33/190` | 2.28 |
| `anti-Goodhart` | 9.5% | 23.8% | 38.1% | 76.2% | `9.0/21` (`+0.016, p=0.359`) | 1.10 | 0.426 | `8/210` | 5.51 |
| **`brief-fit (pure)`** | **19.0%** | 33.3% | **50.4%** | **95.2%** | **`6.2/21` (`-0.809, p=0.019`)** | 0.86 | **0.466** | `6/210` | **5.87** |
| **`brief-fit + AG`** | 14.3% | 28.6% | 42.9% | **95.2%** | **`6.0/21` (`-0.677, p=0.019`)** | **0.76** | 0.451 | **`5/210`** | 5.42 |
| `oracle` / `reference` | *28.6%* | *52.4%* | *81.0%* | *100.0%* | *`3/21`* | *1.48* | *0.478* | *`1/210`* | *7.83* |

---

## 5. Ground-Truth Probe Safeguards (`STAGE127`)

Reliable corpus collection underpins both ST-DIR reconstruction and Design-Intent training. In [`docs/STAGE127_PAGE_INTEGRITY.md`](STAGE127_PAGE_INTEGRITY.md), we diagnosed a silent failure mode where `src/probe/determinism.ts` dropped native `clearTimeout`/`clearInterval`/`cancelAnimationFrame` calls in `free` mode — causing client-side WebGL context loss and React 19 canary error-boundary crashes (`7/17` crashes vs `0/26` once native delegation and disjoint synthetic IDs were restored; two-sided Fisher `p ≈ 0.002`) that exited `0` and recorded HTTP 200 error pages as valid references. Adding four integrity checkpoints (`load`, `pre-sweep`, `dense-scan`, `pre-write`), a registry-only `detectRenderingParadigm` patch (zero unsolicited WebGL context creation), and contract **`P8_PAGE_INTEGRITY`** closes this failure mode, verified both on six Chromium fixtures and live on `contentarchitecture.dev` (`elements=6, scrollHeight=900` error capture → `elements=200, scrollHeight=21314px, 0 errors/warnings`).

---

## 6. Zero-Training Closing Evaluations \[PENDING\]

Because model training is intentionally frozen at `v3.1`, two lightweight CPU-only evaluations complete the thesis without requiring GPU retraining:

1. **\[PENDING\] Model-Agnostic Frontier/API LLM vs `v3.1` Head-to-Head:** Evaluate a zero-shot OpenAI-compatible API LLM (`scripts/design-generate.py --api-base ... --variants 3`) on the identical `21` unseen held-out briefs through the exact same Compositional Grammar Compiler, Brief-Fit Best-of-N ranker, and 10-Gate Playwright QA harness, directly comparing: (i) zero-shot API greedy, (ii) zero-shot API + Brief-Fit Best-of-N, and (iii) frozen `v3.1` 7B + Brief-Fit Best-of-N.
2. **\[PENDING\] Blind A/B/C Human Preference Study:** Run `npm run eval:blind -- --port 8799` ([`scripts/blind-eval-server.ts`](../scripts/blind-eval-server.ts), protocol in [`experiments/design-lora-03/blind-eval/README.md`](../experiments/design-lora-03/blind-eval/README.md)) across blinded renders of `base_7b`, `v2_dpo_online_7b`, and `v3/v3.1` on the shared unseen domains, reporting unblinded win-rates, pairwise exact sign tests, and inter-rater Cohen's $\kappa$ (`npm run eval:blind -- --summarize`).

---

## 7. Limitations, Threats to Validity, and Honest Disclosures

- **Held-out sample size (`N = 21`):** Sufficient to establish large effects (`20/1`, `p = 2.10e-5`; `Gloock` bias `p = 0.019`) but underpowered for subtle pairwise differences (`v3.1` DPO vs SFT on grammar compiler `p = 1.00`).
- **Residual dataset biases in `v3.1`:** `"Explore Work"` (`70%` of SFT targets) and `Work Sans` body font (`91%`) remain learned data leaks, currently mitigated at compile time via reported contextual fallbacks (`meanOverrides = 0.76–0.86`). `Geist Mono` and `JetBrains Mono` receive `0/80` sampled mass in `v3.1` (handled cleanly when swapping in a frontier API proposer).
- **Grammar coverage & reference fidelity:** No held-out `v3.1` domain falls under `editorial_magazine` (verified via forced hold-out + parity fixture only). Mobbin design references (`16` screens inspected) were *adapted* rather than instrumentally measured via ST-DIR capture.
- **Verifier editorial bias & cross-OS continuous drift:** `craft-verifier-v1` favors media-heavy Swiss/editorial folds over structured DOM hero cards (`log_fold_media`), and continuous rendered scores shift across Linux vs Windows (`max |Δ AGDiv| = 0.041`), whereas discrete QA gates and blueprint-space Brief-Fit scores remain 100% OS-invariant.
- **No GPU retraining beyond `v3.1`:** Choosing inference-time verification over a `v4` retrain trades end-to-end single-pass generation (`K = 1`) for multi-sample inference (`K = 4`) plus compiler grammar resolution.

---

## 8. Reproducibility & Artifact Index

| Claim / Section | Primary Artifact | Reproducible Script |
|---|---|---|
| Craft Verifier v1 (`CV AUC 0.949`) | [`models/craft-verifier-v1.json`](../models/craft-verifier-v1.json), [`experiments/verifier-05/benchmark-05.json`](../experiments/verifier-05/benchmark-05.json) | [`experiments/verifier-05/train_craft_v1.py`](../experiments/verifier-05/train_craft_v1.py) |
| Craft Verifier v2 Multimodal (`CV AUC 0.968`) | [`models/craft-verifier-v2-multimodal.json`](../models/craft-verifier-v2-multimodal.json), [`experiments/verifier-06/benchmark-06.json`](../experiments/verifier-06/benchmark-06.json) | [`experiments/verifier-06/train_multimodal_v2.py`](../experiments/verifier-06/train_multimodal_v2.py) |
| `v1 (3B)` & `v2 (7B)` Goodhart Forensics | [`experiments/design-lora-01/results/ablation_eval.json`](../experiments/design-lora-01/results/ablation_eval.json), [`experiments/design-lora-02/results/ablation_v2_eval.json`](../experiments/design-lora-02/results/ablation_v2_eval.json) | [`eval_ablation.ts`](../experiments/design-lora-01/eval_ablation.ts), [`eval_v2_ablation.ts`](../experiments/design-lora-02/eval_v2_ablation.ts) |
| `v3` & `v3.1` Dual-Task Ablation | [`experiments/design-lora-03/results/ablation_v3_eval.json`](../experiments/design-lora-03/results/ablation_v3_eval.json), [`results_v31/ablation_v31_eval.json`](../experiments/design-lora-03/results_v31/ablation_v31_eval.json) | [`eval_v3_ablation.ts`](../experiments/design-lora-03/eval_v3_ablation.ts), [`eval_v31_upgrade.ts`](../experiments/design-lora-03/eval_v31_upgrade.ts) |
| Tahap A Grammar Diversity & Attribution | [`results_v31/diversity_tahap_a.json`](../experiments/design-lora-03/results_v31/diversity_tahap_a.json), [`results_v31/craft_attribution.json`](../experiments/design-lora-03/results_v31/craft_attribution.json) | [`experiments/design-lora-03/sync_artifacts.sh`](../experiments/design-lora-03/sync_artifacts.sh) |
| Unified React 19 Output Layer Parity | [`grammar-evidence/verification.json`](../experiments/design-lora-03/grammar-evidence/verification.json) | `npm test`, `npm run react:smoke`, `npm run qa:gates` |
| Temperature Probe & Robustness Null | [`results_v31/probe_t07_v31_dpo.jsonl`](../experiments/design-lora-03/results_v31/probe_t07_v31_dpo.jsonl) | [`probe_temperature.ts`](../experiments/design-lora-03/probe_temperature.ts), [`probe_robustness.ts`](../experiments/design-lora-03/probe_robustness.ts) |
| Rank Probe & Cross-OS Parity (`121` pages) | [`results_v31/rank_probe_legacy.json`](../experiments/design-lora-03/results_v31/rank_probe_legacy.json), [`results_v31/rank_probe_parity_full.json`](../experiments/design-lora-03/results_v31/rank_probe_parity_full.json) | [`rank_probe.ts`](../experiments/design-lora-03/rank_probe.ts), [`pcb/compare-parity.py`](../experiments/design-lora-03/pcb/compare-parity.py) |
| Brief-Fit / Grammar-Fit Ranker | [`results_v31/rank_brief_fit_pcb.json`](../experiments/design-lora-03/results_v31/rank_brief_fit_pcb.json) | [`eval_brief_fit_ranker.ts`](../experiments/design-lora-03/eval_brief_fit_ranker.ts), [`src/eval/brief-fit.ts`](../src/eval/brief-fit.ts) |
| `STAGE127` Probe Integrity (`P8`) | [`docs/STAGE127_PAGE_INTEGRITY.md`](STAGE127_PAGE_INTEGRITY.md) | `npx tsx src/probe/determinism.test.ts`, `src/probe/probe-fixtures.test.ts` |
