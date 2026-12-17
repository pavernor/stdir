# Thesis Synthesis: Learning Design Intent — Verifiable Spatiotemporal Web Craft & Anti-Goodhart Alignment

**Author:** Alvin Vincent Oswald Reba (`alvnvincent30@gmail.com`)  
**Repository:** [`github.com/Alvnvnc/design-intent`](https://github.com/Alvnvnc/design-intent) (working mirror: `/home/alvn/Documents/Riset/OpenCode`, branch `research/verifier-01`)  
**Date:** 2026-12-06  
**Scope:** End-to-end synthesis of Craft Verification (`verifier-05`, `verifier-06`), Design-Intent QLoRA Alignment (`design-lora-01`, `design-lora-02`, `design-lora-03 / v3.1`), Deterministic Multi-Archetype Compilation (HTML + ST-DIR v2 + buildable Vite/React 19/Tailwind v4), Inference-Time Brief-Fit Best-of-N Alignment, and Blind Human Evaluation Protocol.

---

## 1. Core Thesis Premise

Training a language model directly on raw HTML/CSS entangles **design intent** (typography hierarchy, tonal surfaces, spatial rhythm, archetype selection, kinetic pacing) with brittle markup syntax. This research separates the problem into three verifiable stages:

1. **Verifiable Craft Measurement (`craft-verifier-v1` & `craft-verifier-v2-multimodal` + `8-Gate Runtime QA`):** Quantifying high-craft web design vs generic templates from Playwright DOM/scroll traces and multi-stop screenshots.
2. **Design-Intent Generation (`design-intent/1.0` JSON via QLoRA SFT + DPO):** Teaching a compact 3B–7B model to make bespoke, brief-grounded design decisions rather than raw HTML tokens.
3. **Deterministic Multi-Archetype Compilation:** Rendering validated blueprints reproducibly into responsive static HTML (`390 px` mobile to `1440 px` desktop), ST-DIR v2 spatiotemporal specs, and production React 19 + Tailwind CSS v4 components with real photographic asset slots.

---

## 2. Empirical Arc Across All Four Research Milestones

### Milestone 1 — White-Box Structural & Multimodal Craft Verifiers
- **`craft-verifier-v1` (`experiments/verifier-05`, [`models/craft-verifier-v1.json`](../models/craft-verifier-v1.json)):** Calibrated logistic model over 22 DOM geometry, typography, and scroll-kinetics features (`CV AUC = 0.949` all-generic / `0.922` standalone), with white-box feature attributions (`src/eval/craft-verifier.ts`).
- **`craft-verifier-v2-multimodal` (`experiments/verifier-06`, [`models/craft-verifier-v2-multimodal.json`](../models/craft-verifier-v2-multimodal.json)):** Late-fused frozen SigLIP + DINOv2 + structural verifier (`CV AUC = 0.968` all-generic / `0.955` standalone).

### Milestone 2 — `design-lora-01` (Qwen2.5-3B, Colab T4)
- Proved end-to-end feasibility of `brief -> design-intent/1.0 -> HTML/ST-DIR`, but independent visual + mobile QA uncovered four severe model-level failure modes: `0%` allowlist fonts (hallucinated `"Kuro Studio Mono"`, Latin-brief CJK spillover), `94.4%` leaked internal `artDirection` metadata, `94.4%` oversized hero specs (`heightScreens > 1.0`), and `0%` populated showcase `items[]`.

### Milestone 3 — `design-lora-02` (Qwen2.5-7B, RTX 5080) & Critical Methodological Findings
- Moving to 7B + enriched `design-intent/2.0` + Offline Anti-Goodhart DPO eliminated meta-copy leaks (`5.6% → 100%` clean) and hero oversizing (`5.6% → 100%`), while **an independent measurement audit** revealed three findings of direct scientific importance for the thesis:
  1. **Probe scroll instrumentation matters:** `html { scroll-behavior: smooth; }` paired with `waitForTimeout(35)` truncated bottom scroll stops to `6–59%` of page height. Fixing to `scrollTo({ behavior: 'instant' })` + double `rAF` + `document.fonts.ready` + explicit `scroll_stops_accurate` gate reduced scroll error to **`0 px` across all evaluated pages** and achieved **`10/10` bit-exact score determinism** (`0.468555...`).
  2. **Pure visual embeddings have a critical blind spot:** Under the real `real_fonts_loaded` gate (testing BOTH `displayFamily` and `bodyFamily` via `document.fonts` + Canvas 2D glyph metrics), `v1_dpo_3b` dropped to **`0.0%` (`0/18`) 8-Gate QA pass** — yet `craft-v2 visual_only` still scored it **`0.908` conditional**. Learned visual verifiers **must** be paired with deterministic runtime QA gates.
  3. **Naive Online RLHF/DPO causes classic Goodharting & Style Collapse:** Optimizing raw `0.45 siglip_hero + 0.20 craft-v1 + 0.35 QA` pushed `v2_dpo_online_7b` to **`craft-v1 = 0.691`** (`1.59×` curated `ref_v3 = 0.434`; `0.686` vs `ref_v2 = 0.369` under v2), but did so by exploiting proxy loopholes: deleting showcase `items[]` (`82.4% → 55.0%`) to boost `log_median_gap`, inflating scale ratio to **`11.20×`** (`0%` within disciplined `4–8.5×`), and collapsing `20/20` valid outputs (`21/21` raw JSONs) onto a single display font (`Gloock`) and `full_bleed_overlay` variants (`F/H/S = 1/2/4`).

### Milestone 4 — `design-lora-03` & `v3.1` (Anti-Goodhart Dual-Task 7B + Multi-Archetype Compiler)
Closing all four root causes simultaneously — real `capturedAssets.fonts` in [`blueprint-probe.ts`](../src/compiler/blueprint-probe.ts), bounded [`computeAntiGoodhartReward()`](../src/eval/design-reward.ts), multi-archetype skins/layouts in [`blueprint-compiler.ts`](../src/compiler/blueprint-compiler.ts), sentence-complete expanded dataset (`122` domains, `100%` `items[]`, Variant 3 Anti-Collapse DPO negatives), and compact `~115`-token `--upgrade` summaries (`242/244` SFT rows fit under `max_len=2450`) — resolved every failure mode cleanly:

#### Master Held-Out Comparison (`N = 21` Identical Unseen Domains, Raw Model Outputs, `0 px` Scroll Error)

| Model Arm | Task | Schema Valid | 8-Gate QA (Uncond/Cond) | Showcase `items[]` | Scale `4–8.5×` (Mean) | Diversity `F/H/S` | `AntiGoodhartDiv` (U / C) | `siglip_full` (U / C) |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| `v1_dpo_3b` | brief | 85.7% | **0.0% / 0.0%** | 0.0% | 88.9% (5.99×) | 10 / 3 / 3 | 0.182 / 0.212 | 0.663 / 0.774 |
| `base_7b` | brief | 76.2% | 76.2% / 100% | 68.8% | 56.3% (3.70×) | 3 / 3 / 1 | 0.405 / 0.531 | 0.244 / 0.321 |
| `v2_dpo_offline_7b` | brief | 81.0% | 81.0% / 100% | 82.4% | 94.1% (6.98×) | 6 / 1 / 2 | 0.662 / 0.818 | 0.571 / 0.705 |
| `v2_dpo_online_7b` | brief | 95.2% | 95.2% / 100% | 55.0% | **0.0%** (11.20×) | **1** / 2 / 4 | 0.626 / 0.657 | 0.690 / 0.725 |
| **`v3_dpo_offline_7b`** | brief | **100.0%** | **100.0% / 100%** | 95.2% | **100%** (6.66×) | **7 / 3 / 3** | **0.822** / 0.822 | 0.605 / 0.605 |
| **`v3_dpo_online_7b`** | brief | 90.5% | 90.5% / 100% | **100.0%** | **100%** (6.77×) | 4 / 2 / 6 | 0.790 / **0.873** | 0.638 / 0.705 |
| **`v3.1_dpo_brief_7b`** | brief | 95.2% | 95.2% / 100% | 95.0% | **100%** (6.59×) | 4 / 2 / 2 | 0.810 / **0.851** | 0.670 / **0.704** |
| **`v3.1_dpo_upgrade_7b`** | `--upgrade` | **95.2%** | **95.2% / 100%** | **95.0%** | **100%** (6.74×) | 3 / **3** / 2 | **0.758** / 0.796 | 0.550 / 0.577 |
| `generic_input` *(baseline)* | `--upgrade` | 100.0% | 0.0% / 0.0% | 100.0% | 0.0% (2.98×) | 2 / 2 / 1 | 0.219 / 0.219 | 0.032 / 0.032 |
| `ref_v3` *(curated ceiling)* | brief | 100.0% | 100.0% / 100% | 100.0% | 100% (5.87×) | 9 / 3 / 3 | 0.853 / 0.853 | 0.651 / 0.651 |

#### Key Headline Statistical Tests (`N = 21`, Two-Sided Exact Sign Tests)
- **`v3_dpo_offline_7b` vs `v2_dpo_online_7b` (`AntiGoodhartDiv`):** **`+0.196`**, `20/1` wins, **`p = 2.10e-5`**.
- **`v3_dpo_online_7b` vs `v2_dpo_online_7b` (`AntiGoodhartDiv`):** **`+0.164`**, `19/2` wins, **`p_holm_primary = 0.0022`** (`p_holm_all = 0.0044`).
- **`v3.1_dpo_upgrade_7b` vs `generic_input` (`AntiGoodhartDiv` / `craft-v1` / `siglip_full`):** **`+0.539` / `+0.280` / `+0.517`**, **`20/1` wins (`p = 2.10e-5`) on all three metrics**, with **`95.0%`** clean `brandName` (up from `47.6%`) and **`100%`** `real_fonts_loaded` on valid upgrades!
- **End-to-End Kuro Studio (`v3.1` live on remote GPU `http://<gpu-host>:8787`):**
  - `#1 Kuro brief`: **8/8 QA PASS**, `Gloock + Work Sans`, populated 3 pavilions, `0 px` scroll error, `390/390` mobile.
  - `#2 Kuro --upgrade` (without `--title`): **8/8 QA PASS**, **ZERO CLI repair** (raw model emitted `brandName: "Kuro Studio"`, `Gloock + Work Sans`, `monumental_type_stage`, 3 concrete pavilions!).
  - `#3 Kuro with Real Architectural Photography + React/Tailwind`: **8/8 QA PASS**, compiled into static HTML + full Vite/React 19/Tailwind v4 project (`experiments/design-lora-03/rendered/kuro-showcase-real/`).

#### Tahap A Addendum (2026-12-03) — Design Monoculture: Measured, Attributed, Compiler-Addressed

The v3.1 headline numbers hid a failure no per-page metric can see: pages for a Postgres platform, a video API, a streetwear shop and a creative agency rendered as two sheets (dark serif + white serif), all with `"Explore Work"`. Independent recomputation of the raw data **reordered the root causes**: the SFT targets are *not* monocultural (Gloock 28/244, 11 fonts, 60% chromatic accents) yet `v31_sft` emits Gloock 19/21 — the collapse is at SFT, DPO pushes away from it (rejected side: Gloock 183/445), and only `"Explore Work"` (71% of targets) and body Work Sans (91%) are genuine data leaks. The reference "ceiling" is itself a monoculture (`"Explore Work"` 21/21, one skeleton), which is why `0.851 ≈ 0.853` proved nothing about diversity.

- **New metric, two layers, report-only** ([`src/eval/design-diversity.ts`](../src/eval/design-diversity.ts), [`scripts/embed-design-diversity.py`](../scripts/embed-design-diversity.py)): blueprint-space (compiler-independent = the model's share) and pixel-space (DINOv2/SigLIP, the verifier's own backbones = end-to-end), with named twin pairs and frozen thresholds.
- **Baseline, legacy compiler:** v3.1 regressed against v3 in both layers (blueprint 0.420 → 0.298, DINOv2 hero 0.203 → 0.182); `wearecollins.com ↔ vercel.com` were twins at 0.003; below the fold every arm sits at 0.08–0.11 (one template for all pages).
- **Compositional Design Grammars** ([`design-grammar.ts`](../src/compiler/design-grammar.ts), [`design-grammars.ts`](../src/compiler/design-grammars.ts)): `swiss_monograph` (legacy, byte-identical) · `dev_bento_spec` · `brutalist_poster` · `commerce_lookbook` · `editorial_magazine`, four header styles, industry sections with 4 distinct SVG visual motifs per grammar + intra-grammar hero variants, WCAG AA `--on-accent` contrast, zero fabricated CLI copy, word-boundary truncation, contextual CTA/accent, every override reported. Evidence and divergences recorded in [`grammar-evidence/`](design-lora-03/grammar-evidence/) (adapted from 16 Mobbin screens, not measured).
- **Same blueprints, two compilers (complete 5-arm matrix, 21 unseen domains; default `heroVariants: strategy`):** DINOv2 hero mean `v31_dpo_brief` 0.182 → **0.241 (+32%)**, `v31_sft_brief` 0.174 → **0.284 (+63%)**, `v31_dpo_upgrade` 0.212 → **0.309 (+45%)**, `ref_v31` 0.245 → **0.304 (+24%)**, `v3_dpo_offline` 0.203 → **0.286 (+41%)**; hero twins drop **62–89%** (`v31_dpo_brief` 48 → **9/190**, `v31_sft` 68 → **13/210**, `v31_upgrade` 45 → **5/190**, `ref_v31` 18 → **6/210**, `v3_dpo_offline` 26 → **10/210**); intra-grammar twins reduced (`supabase.com ↔ reapi.ai` hero 0.019 → **0.084**, `wearecollins.com ↔ mimosaagency.com` hero 0.026 → **0.153**); below-the-fold 0.09–0.11 → **0.17–0.20 (1.7–1.9×)**; blueprint-space unchanged (`0.298 / 0.261 / 0.388 / 0.478 / 0.420`) — the delta is the compiler's alone. QA identical in every arm (`95.2–100%`, `0 px` scroll error); Kuro Studio is byte-identical through the new compiler. All §7.5 tables are generated from the result JSONs by [`render_report_tables.py`](design-lora-03/render_report_tables.py).
- **In-sample check (hero-variant ablation):** an opt-in `content` hero-variant mode was added after inspecting held-out renders, so it is **not the default**. With only the grammar families (`strategy`, the default) the gains above hold; the content variants add `+0.02` on one arm and are negative on two ([`diversity_tahap_a_herovariant_ablation.json`](design-lora-03/results_v31/diversity_tahap_a_herovariant_ablation.json)) — 75–100% of the hero gain is out-of-sample-safe, essentially all of the below-the-fold gain.
- **Trade-off, measured** ([`craft_attribution.json`](design-lora-03/results_v31/craft_attribution.json)): SigLIP rises on `v31_dpo_upgrade` (`0.577 → 0.600`) and `v3_dpo_offline` (`0.605 → 0.619`); craft-v1 drops on the brief arms (`v31_dpo_brief` `0.546 → 0.361`, dev pages `0.617 → 0.185`) but **rises for brutalist/commerce pages** where the blueprints are less collapsed (`v31_dpo_upgrade` commerce `+0.094`; `ref_v31` brutalist `+0.038`). The largest terms are `log_fold_media` (only `img/svg/canvas/video` count as fold anchors) and the bell-curve `log_weight_variety` / `log_font_variety` (raw values *rise*) — a verifier bias toward the editorial family that is itself a plausible pressure behind the 21/21 `full_bleed_overlay` collapse.
- **Output layer closed (no GPU):** `--react` used to re-draw the Swiss layout in JSX, so every grammar vanished on export, and the exported project had no `tsconfig.json` / `vite.config.ts` (it could not build). Now one page model feeds two renderers: the research HTML and a Vite + React 19 + Tailwind v4 project (`SiteHeader` with a real mobile menu, `Hero`, one component per section kind incl. `pricing` / `faq` / `cta_banner` / `metrics_strip`, `SiteFooter`). Proven: HTML refactor byte-identical on 227/227 pages; DOM parity node-for-node (6 fixtures); real `npm install && npm run build` with the same QA passing on `dist/` (4/4 pages, 10/10 gates each), mobile menu and FAQ accordion operable; pixel parity 5/6 screenshots identical (1/255 on 0.04% for the sixth). Two new QA gates for grammar pages — `wcag_aa_contrast` and `mobile_menu_operable` — are enforced: 134/134 grammar-rendered pages of the corpus pass all 10; the 93 legacy-rendered pages keep their 8. The legacy `--react` export was unbuildable too (no `tsconfig`/Vite config; `as const` data that failed `tsc`) and now builds. The component vocabulary for v4 is now fixed by the compiler as optional `layout`/`role` values, with no schema version bump.
- **Scope:** Tahap A proves compiler headroom, not model choice (grammar is inferred; 10–16/21 pages carry a reported override). That opened the pre-retraining decision test (`probe_temperature.ts`), resolved in Milestone 5 below.

### Milestone 5 (2026-12-04 – 2026-12-06) — Inference-Time Decomposition, Cross-OS Parity & Brief-Fit Best-of-N (Closing Training at `v3.1`)

Instead of spending GPU budget on another 7B retraining cycle (`v4`), three zero-retraining experiments decomposed `v3.1`'s remaining mode collapse and proved that **inference-time verification + compositional compilation outperforms repeated weight updates**:

1. **Temperature probe (`T = 0.7, K = 4`, `80/84` valid; [`probe_temperature.ts`](design-lora-03/probe_temperature.ts), [`probe_robustness.ts`](design-lora-03/probe_robustness.ts)):** Proved `v3.1` suffered **argmax (decoding) collapse**, not full distribution collapse. Sampling raised effective display fonts `2.28 → 6.26` all (`4.91` modal, 95% CI `[2.57, 6.01]` vs greedy `[1.38, 3.07]`), dropped `Gloock` `75% → 36%`, restored chromatic accents `1/20 → 23/80`, and produced `≥ 2` distinct fonts (and a non-`Gloock` candidate) on **`19/21`** held-out briefs (`mean greedy mass = 0.31`). Honest residual caveats: `"Explore Work"` stayed at `95%` (dataset leak), `Geist Mono`/`JetBrains Mono` had `0/80` mass, and the pooled null check (`P(null >= observed) = 0.238`) showed sampling broadens candidate support without strong per-brief conditioning on its own.
2. **Per-page craft rewards are brief-blind + Cross-OS parity (`121` pages, Linux vs Windows PC-B; [`rank_probe.ts`](design-lora-03/rank_probe.ts), [`rank_probe_parity_full.json`](design-lora-03/results_v31/rank_probe_parity_full.json)):** Per-page craft rankers (`anti-Goodhart`, `craft-v1`, `SigLIP`) could not select brief-fitting candidates (`anti-Goodhart` font-class match `23.8%` vs random `22.6%`; `SigLIP hero` chose `Gloock` `11–12/21`; reference-distance concordance `50.3–56.0%`). Cross-OS parity was **`121/121` (`100%`) identical on discrete QA gates**, whereas continuous pixel/DOM scores drifted up to `0.171` (`craft-v1`) / `0.041` (`AGDiv`) (`10/126` picks flipped) — motivating OS-invariant blueprint-space ranking + deterministic QA gates.
3. **Brief-Fit / Grammar-Fit Ranker + `selectDiverseTopK` ([`src/eval/brief-fit.ts`](../src/eval/brief-fit.ts), [`rank_brief_fit_pcb.json`](design-lora-03/results_v31/rank_brief_fit_pcb.json)):** Fitted strictly on the `122` training rows (zero reference leakage), pure blueprint-space Brief-Fit ranking over the same `v3.1` `K = 4` pools reversed `Gloock` bias (`Δ = -0.809, p = 0.019`), cut `Gloock` picks **`15/20 → 6.2/21` (`6.0/21` with AG)**, cut blueprint twins **`33/190 → 5/210`**, lifted `bpMeanDist` **`0.298 → 0.466`** (97.5% of the `0.478` reference ceiling), lifted `effFonts` **`2.28 → 5.87`**, lifted exact-font match `5.0% → 19.0%`, and raised override-free compilation from `60.0% → 95.2%` (`meanOverrides = 0.76`).
4. **Model-Agnostic Multi-Variant CLI ([`scripts/opencode-design`](../scripts/opencode-design), [`scripts/design-generate.py`](../scripts/design-generate.py), [`scripts/rank-variants.ts`](../scripts/rank-variants.ts), [`scripts/design-server-pcb.py`](../scripts/design-server-pcb.py)):** Runs Best-of-N + Brief-Fit + Playwright QA + `selectDiverseTopK` → K HTML & buildable Vite/React 19/Tailwind v4 projects + `gallery.html` on **any OpenAI-compatible LLM API** or PC-B GGUF (`~138 tok/s`), completely freeing the pipeline from further GPU training.

---

## 3. Closing Zero-Training Experiments, Human Evaluation & Reproducibility Artifacts

- **Frozen Training Checkpoint:** Model fine-tuning is intentionally frozen at `v3.1` (`models/design-intent-lora-v3/`). Remaining thesis validation requires **zero GPU training**:
  1. **Model-Agnostic API LLM vs `v3.1` Comparison (Pending):** Run a zero-shot OpenAI-compatible API LLM through the exact same `21` unseen held-out briefs, Compositional Grammar Compiler, Brief-Fit Best-of-N ranker, and 10-Gate QA harness to quantify how much quality stems from the neurosymbolic pipeline vs task-specific 7B weights.
  2. **Blind A/B/C Human Evaluation Studio (Ready to Run):** `npm run eval:blind -- --port 8799` ([`scripts/blind-eval-server.ts`](../scripts/blind-eval-server.ts), protocol in [`design-lora-03/blind-eval/README.md`](design-lora-03/blind-eval/README.md)) — compares anonymized renders of `base_7b` vs `v2_dpo_online_7b` vs `v3_dpo_offline_7b` across 16 shared unseen domains and computes unblinded win-rates, pairwise sign-test p-values, and inter-rater Cohen's kappa (`npm run eval:blind -- --summarize`).
- **Frozen Verifier Protocol Integrity:** `experiments/verifier-01/` remains 100% unmodified throughout all experiments.
- **Consolidated Manuscript & Primary Experiment Reports:**
  - [`docs/PAPER_DESIGN_INTENT.md`](../docs/PAPER_DESIGN_INTENT.md) *(consolidated thesis / paper manuscript draft)*
  - [`docs/PAPER_DRAFT.md`](../docs/PAPER_DRAFT.md) *(companion ST-DIR spatiotemporal capture & reconstruction manuscript)*
  - [`docs/STAGE127_PAGE_INTEGRITY.md`](../docs/STAGE127_PAGE_INTEGRITY.md) *(probe integrity & `P8_PAGE_INTEGRITY` safeguard)*
  - [`experiments/design-lora-01/REPORT-LORA-01.md`](design-lora-01/REPORT-LORA-01.md)
  - [`experiments/design-lora-02/REPORT-LORA-02.md`](design-lora-02/REPORT-LORA-02.md)
  - [`experiments/design-lora-03/REPORT-LORA-03.md`](design-lora-03/REPORT-LORA-03.md)
  - [`models/design-intent-lora-v3/MODEL_CARD.md`](../models/design-intent-lora-v3/MODEL_CARD.md)
