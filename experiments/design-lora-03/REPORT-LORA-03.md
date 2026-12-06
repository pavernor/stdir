# Experiment Report: `design-lora-03` — Anti-Goodhart Qwen2.5-7B QLoRA (`design-intent/3.0`) + Multi-Archetype Compiler

**Date:** 2026-12-03  
**Hardware:** PC-B NVIDIA GeForce RTX 5080 16GB (Blackwell `CC 12.0`, native `bfloat16`, `lm_head` 128-token chunked backward, peak VRAM `11.0 GB`)  
**Base Model:** `Qwen/Qwen2.5-7B-Instruct` (4-bit NF4 QLoRA, `r=8, alpha=16`, `20,185,088` trainable params = `0.2643%`)  
**Flagship Adapter:** [`models/design-intent-lora-v3/`](../../models/design-intent-lora-v3/) (`v3_dpo_offline_7b`, `78 MB`)  
**Live PC-B Inference Endpoint:** `http://100.94.221.7:8787` (`5.25 GB` VRAM warm, `12.8–13.6 tok/s`)

---

## 1. Root-Cause Diagnosis of `v2` & Exact v3 Fixes

Feature-contribution forensics of `design-lora-02` uncovered four interlocking root causes:
1. **Goodhart’s Law / Reward Hacking in v2 Online DPO:** Maximizing raw `0.45 siglip_hero + 0.20 craft_v1 + 0.35 QA` caused `v2_dpo_online_7b` to score `0.686` on `craft-v1` (nearly `2×` higher than curated reference `ref_v2 = 0.369`) by:
   - Deleting showcase `items[]` (`82.4% → 55.0%`, empty on Kuro Studio) to inflate `log_median_gap` (`-0.19 → +0.09`),
   - Cranking display scale ratio to `11.2×` (`0%` within disciplined `4–8.5×`) to exploit `type_range + heading_scale`,
   - Collapsing 100% (`21/21`) onto dark `#0a0a0a + Gloock + full_bleed_overlay`,
   - Missing `capturedAssets.fonts` in `blueprint-probe.ts` (flat `-0.41` penalty across all arms).
2. **Compiler "Same-Page Syndrome":** All compiled pages shared one hero structure, one pill CTA, and one diagonal SVG backdrop regardless of archetype or `heroStrategy`.
3. **Dataset Scarcity & Truncated Prose:** `86` training domains (`106` SFT rows), truncated clauses (`"...that support how"`), `20%` empty showcase shells, and no Anti-Goodhart collapse negatives.
4. **Pure Visual Verifier Blind Spot:** `v1_dpo_3b` scored `0.908` on `craft-v2 visual_only` despite failing `18/18` (`0%`) 8-Gate QA (`real_fonts_loaded`).

### What v3 Fixed End-to-End
- **Probe & Anti-Goodhart Reward ([`blueprint-probe.ts`](../../src/compiler/blueprint-probe.ts), [`design-reward.ts`](../../src/eval/design-reward.ts)):**
  - Captures real loaded webfonts into `metadata.capturedAssets.fonts` (verified `0 px` scroll error across all `152/152` ablation pages).
  - Implements bounded `computeAntiGoodhartReward()`: hard QA cap (`<= 0.25` if any of the 8 gates fail), explicit penalty for empty showcase `items[]`, bounded scale bell curve (`4.0×–8.2×`, actively penalizing `> 8.5×`), capped `craft-v1` (`<= 0.72`), multi-stop `siglip_full`, and batch-frequency diversity regularization (`3/3` unit tests in [`design-reward.test.ts`](../../src/eval/design-reward.test.ts)).
- **Multi-Archetype Compiler ([`blueprint-compiler.ts`](../../src/compiler/blueprint-compiler.ts)):**
  - 3 distinct design skins (`editorial`, `technical`, `expressive`), 4 distinct hero architectures (`monumental_type_stage`, `asymmetric_split`, `full_bleed_overlay`, plus generic `centered_stack`), 2 rich showcase modes (`editorial_index` numbered architectural monograph + alternating 7/5 & 5/7 `staggered_bento`), 6 palette-derived SVG artwork idioms, and dangling-preposition nav cleaner (`7/7` unit suites).
- **Clean Expanded Dataset + Anti-Goodhart v3 Negatives ([`build_dataset_v3.py`](build_dataset_v3.py)):**
  - Identical `21` unseen held-out domains (`seed = 2026`) with sentence-complete prose.
  - `122` training domains (`86` real curated + `36` multi-discipline studio seeds), **`122/122` (`100%`)** populated showcase `items[]`, balanced across all `11` allowlisted fonts, all `3` hero strategies, and light/dark/high-contrast modes.
  - `402` Offline DPO pairs (`366` tokenized) including **Variant 3 Anti-Goodhart RLHF-Collapse negatives** (empty `items[]` + `12×` scale + `"Work Sans Pro"` suffix + forced `#0a0a0a + Gloock + full_bleed_overlay`).

---

## 2. Training Summary (PC-B RTX 5080)

| Stage | Data / Pairs | Metrics | Peak VRAM | Wall Time |
|---|---|---|---:|---:|
| **Stage 1: QLoRA SFT v3** | `129/244` tokenized (`max_len=2450`) × 2 ep | `loss: 0.4898 → 0.2539`; eval quick valid **`20/21`** | `11.0 GB` | `609.9s` + `334.8s` eval |
| **Stage 2: Offline Anti-Goodhart v3 DPO** | `366/402` tokenized × 1 ep | `dpo_loss=0.0385`, `margin=+32.35`, **`acc=95.6%`**; eval **`21/21` (`100%`)** | `11.0 GB` | `2326.1s` + `310.8s` eval |
| **Stage 3: Online Rollouts v3** | `36` stratified briefs × `K=4` (`T=0.80`) | `128/144` schema valid, **`126/128` (`98.4%`) 8/8 QA** → `36` diverse pairs (`9` fonts, `3` hero strategies) | `11.0 GB` | `~2070s` |
| **Stage 4: Anti-Goodhart Online DPO v3** | `36/36` pairs (`beta=0.15, rpo_alpha=0.25, lr=2e-5`) | `dpo_loss=0.5301`, `margin=+0.66`, `acc=61.1%`; eval `19/21` | `10.71 GB` | `653.2s` |

---

## 3. Complete 8-Arm Held-Out Ablation (`N = 21` Identical Unseen Domains)

Evaluated via [`eval_v3_ablation.ts`](eval_v3_ablation.ts) on raw model outputs with zero repair (`152` rendered pages, `maxScrollErrorPx = 0 px` across all 8 arms; full data: [`results/ablation_v3_eval.json`](results/ablation_v3_eval.json)):

| Arm (`N = 21` Unseen) | Schema Valid | 8-Gate QA (Uncond/Cond) | Showcase `items[]` | Scale `4–8.5×` (Mean) | Diversity `F/H/S` | `AntiGoodhartDiv` (Uncond/Cond) | `craft-v1` (Uncond/Cond) | `siglip_full` (Uncond/Cond) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `v1_dpo_3b` | 85.7% | **0.0% / 0.0%** | 0.0% | 88.9% (5.99×) | 10 / 3 / 3 | 0.182 / 0.212 | 0.509 / 0.593 | 0.663 / 0.774 |
| `base_7b` | 76.2% | 76.2% / 100% | 68.8% | 56.3% (3.70×) | 3 / 3 / 1 | 0.405 / 0.531 | 0.065 / 0.085 | 0.244 / 0.321 |
| `v2_dpo_offline_7b` | 81.0% | 81.0% / 100% | 82.4% | 94.1% (6.98×) | 6 / 1 / 2 | 0.662 / 0.818 | 0.474 / 0.585 | 0.571 / 0.705 |
| `v2_dpo_online_7b` | 95.2% | 95.2% / 100% | 55.0% | **0.0%** (11.20×) | **1** / 2 / 4 | 0.626 / 0.657 | **0.658 / 0.691** | **0.690 / 0.725** |
| `v3_sft_7b` | 95.2% | 95.2% / 100% | 95.0% | **100%** (6.68×) | 6 / 2 / 2 | 0.811 / 0.851 | 0.477 / 0.501 | 0.651 / 0.683 |
| **`v3_dpo_offline_7b`** | **100.0%** | **100.0% / 100%** | **95.2%** | **100%** (6.66×) | **7 / 3 / 3** | **0.822** / 0.822 | 0.357 / 0.357 | 0.605 / 0.605 |
| **`v3_dpo_online_7b`** | 90.5% | 90.5% / 100% | **100.0%** | **100%** (6.77×) | 4 / 2 / 6 | 0.790 / **0.873** | 0.602 / 0.665 | 0.638 / 0.705 |
| `ref_v3` *(target ceiling)* | 100.0% | 100.0% / 100% | 100.0% | 100% (5.87×) | 9 / 3 / 3 | 0.853 / 0.853 | 0.434 / 0.434 | 0.651 / 0.651 |

*Diversity `F/H/S` = Unique Display Fonts / Unique Hero Strategies / Unique Surface Modes. All 7B arms had `0` QA failures on valid pages (`100%` `real_fonts_loaded` on BOTH display & body, `0 px` scroll error); `v1_dpo_3b` failed `18/18` `real_fonts_loaded` + `4/18` `zero_placeholder_copy`.*

### Paired Significance (Unconditional across all `N = 21`, Holm–Bonferroni Adjusted)

| Comparison | Metric | Δ ± SE | W / L | `p_raw` | `p_holm` | Interpretation |
|---|---|---:|---:|---:|---:|---|
| **`v3_dpo_offline_7b − v2_dpo_online_7b`** | `AntiGoodhartDiv` | **`+0.1961`** | **20 / 1** | `2.10e-5` | — | **Strong**: eliminates Goodhart collapse & matches `ref_v3` (`0.822` vs `0.853`) |
| **`v3_dpo_offline_7b − v1_dpo_3b`** | `AntiGoodhartDiv` | **`+0.6404`** | **21 / 0** | `9.54e-7` | — | **Strong**: 21/21 sweep over v1 (3B) |
| **`v3_dpo_online_7b − v2_dpo_online_7b`** | `AntiGoodhartDiv` | **`+0.1643 ± 0.0736`** | **19 / 2** | `0.00022` | **`0.0022` (`pH_all=0.0044`)** | **Strong**: Anti-Goodhart Online DPO decisively beats naive Online DPO |
| **`v3_dpo_online_7b − v1_dpo_3b`** | `AntiGoodhartDiv` | **`+0.6086 ± 0.0642`** | **19 / 2** | `0.00022` | **`0.0022` (`pH_all=0.0044`)** | **Strong** |
| **`v3_dpo_online_7b − v3_dpo_offline_7b`** | `craft-v1 full` | `+0.2444 ± 0.0669` | 16 / 5 | `0.0266` | `0.399` | Suggestive craft gain (`0.873` cond), offset by 2 JSON failures (`danielkiss.hu`, `vercel.com`) |

---

## 4. `v3.1` Compact-Upgrade Fix & Dual-Task Held-Out Evaluation (`brief` + `--upgrade`)

To eliminate the `--upgrade` token-length bottleneck discovered in v3 (where only `7/122` verbose 4 KB JSON upgrade examples fit under `max_len=2450`), `v3.1` ([`build_dataset_v3.py`](build_dataset_v3.py) `--out-dir data_v31`, [`design-generate.py`](../../scripts/design-generate.py)) replaces the verbose generic JSON blob in the upgrade prompt with a deterministic `~115`-token diagnostic summary (`summarize_generic_blueprint()`). This raised tokenized SFT coverage from `129/244` → **`242/244` (`99.2%`)** (`122/122` brief + `120/122` upgrade) and Offline Anti-Goodhart DPO to **`438/445` pairs (`dpo_loss=0.0325`, `acc=96.35%`)**.

Evaluated via [`eval_v31_upgrade.ts`](eval_v31_upgrade.ts) ([`results_v31/ablation_v31_eval.json`](results_v31/ablation_v31_eval.json)) across all 21 unseen domains (`103` pages, `maxScrollError = 0 px`):

| Arm (`N = 21` Unseen) | Schema Valid | 8-Gate QA (U/C) | `items[]` | Scale `4–8.5×` | Clean Brand | `F/H/S` | `AntiGoodhartDiv` (U/C) | `craft-v1` (U/C) | `siglip_full` (U/C) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `generic_input` *(baseline)* | 100.0% | 0.0% / 0.0% | 100.0% | 0.0% (2.98×) | 47.6% | 2 / 2 / 1 | 0.219 / 0.219 | 0.000 / 0.000 | 0.032 / 0.032 |
| `v31_sft_brief_7b` | **100.0%** | **100.0% / 100%** | 95.2% | **100%** (6.67×) | 95.2% | 2 / 1 / 2 | **0.844** / 0.844 | **0.561** / 0.561 | **0.716** / 0.716 |
| **`v31_dpo_brief_7b`** | 95.2% | 95.2% / **100%** | 95.0% | **100%** (6.59×) | 90.0% | 4 / 2 / 2 | 0.810 / **0.851** | 0.520 / 0.546 | 0.670 / 0.704 |
| **`v31_dpo_upgrade_7b`** | **95.2%** | **95.2% / 100%** | **95.0%** | **100%** (6.74×) | **95.0%** | 3 / **3** / 2 | **0.758** / 0.796 | 0.280 / 0.294 | 0.550 / 0.577 |
| `ref_v31` *(ceiling)* | 100.0% | 100.0% / 100% | 100.0% | 100% (5.87×) | 95.2% | 9 / 3 / 3 | 0.853 / 0.853 | 0.434 / 0.434 | 0.651 / 0.651 |

- **Paired `v31_dpo_upgrade_7b − generic_input`:** **`20/1` wins (`p = 2.10e-5`)** across `AntiGoodhartDiv` (`+0.539`), `craft-v1` (`+0.280`), and `siglip_full` (`+0.517`), with **`100%` `real_fonts_loaded`** on all 20 valid upgrades (zero `"Canton"`, `"Work+Sans"`, or `"Work Sans Pro"`).

## 5. End-to-End Kuro Studio Live Verification (`v3.1` on PC-B `8787` + Real Visuals + React/Tailwind)

1. **#1 Kuro Studio Brief ([`kuro-v31-brief.json`](rendered/kuro-v31-e2e/kuro-v31-brief.json) → [`kuro-v31-brief-site/index.html`](rendered/kuro-v31-e2e/kuro-v31-brief-site/index.html)):**
   - **8/8 QA PASS**, `Gloock + Work Sans`, `monumental_type_stage`, `H1 top=275px, bottom=362px`, mobile `390/390`, `maxScrollError=0px`, 3 populated pavilions.
2. **#2 Kuro Generic `--upgrade` (WITHOUT `--title`!) ([`kuro-v31-upgraded.json`](rendered/kuro-v31-e2e/kuro-v31-upgraded.json) → [`kuro-v31-upgraded-site/index.html`](rendered/kuro-v31-e2e/kuro-v31-upgraded-site/index.html)):**
   - **ZERO CLI repairs** (100% raw model output!): emitted `brandName: "Kuro Studio"`, `Gloock + Work Sans` (`6.77×`), dark `monumental_type_stage`, and 3 concrete works (*Kuro House I*, *Kuro Pavilion II*, *Kuro Study III*) → **8/8 QA PASS** (`H1 top=231px, bottom=406px`, `mobile 390/390`, `0 px` scroll error).
3. **#3 Kuro Studio Production Showcase with Real Architectural Photography & React/Tailwind Export ([`kuro-showcase-real/`](rendered/kuro-showcase-real/)):**
   - Compiled `kuro-v31-brief.json` with `--assets` (5 generated architectural photographs) and `--react` ([`react-compiler.ts`](../../src/compiler/react-compiler.ts) → Vite + React 19 + Tailwind CSS v4 project in [`kuro-showcase-real/react/`](rendered/kuro-showcase-real/react/)), passing **8/8 QA** on desktop and `390px` mobile.

---

## 6. Practical Recommendation & Deployed Checkpoints

- **Deployed Flagship (`models/design-intent-lora-v3/`, live on PC-B `8787`):** **`v3.1` (`E:\alvn-design\v31\out\lora_dpo_offline_v3_7b`)** — solves BOTH `brief` (`0.851` cond `AntiGoodhartDiv`, `0.704` `siglip_full`, `95.2%` 8-Gate QA) AND `--upgrade` (`95.2%` 8-Gate QA, `20/1` `p = 2.1e-5` vs generic, **zero repair** on Kuro `--upgrade`!).
- **Archived Research Checkpoints on PC-B:** `v3_dpo_offline_7b` (`E:\alvn-design\v3\out\lora_dpo_offline_v3_7b`, maximum 7-font brief diversity, `100%` 21/21 brief QA) and `v3_dpo_online_7b` (`E:\alvn-design\v3\out\lora_v3_7b`, `0.873` cond Anti-Goodhart score, `100%` `items[]`).
- **Blind Human Evaluation Studio:** Run `npm run eval:blind -- --port 8799` ([`scripts/blind-eval-server.ts`](../../scripts/blind-eval-server.ts)) to collect blinded A/B/C human preferences and compute unblinded win-rates + Cohen's kappa (`npm run eval:blind -- --summarize`).

---

## 7. Tahap A — "Design Monoculture": Measured, Attributed, and Addressed at the Compiler Layer

Auditing the raw `v3`/`v3.1` outputs and opening the screenshots of four held-out domains from very different industries ([supabase.com](rendered/ablation_v31/v31_dpo_brief_7b/supabase.com/screenshots/step_0.0.png), [reapi.ai](rendered/ablation_v31/v31_dpo_brief_7b/reapi.ai/screenshots/step_0.0.png), [nightkidz.shop](rendered/ablation_v31/v31_dpo_brief_7b/nightkidz.shop/screenshots/step_0.0.png), [wearecollins.com](rendered/ablation_v31/v31_dpo_brief_7b/wearecollins.com/screenshots/step_0.0.png)) showed the technical and Goodhart failures of §1 were closed, but exposed a deeper one: **a Postgres platform and a video-API product rendered as the same dark serif sheet with the same "Explore Work" button; a streetwear shop and a creative agency as the same white sheet.** Nothing in §3–§4 could see it, because every metric there is *per page*.

### 7.1 Sharpened diagnosis (independent recomputation from raw `blueprint.json` / `sft_train.jsonl` / `dpo_train.jsonl`)

| Fact (v3.1) | Value | Consequence |
|---|---|---|
| SFT targets (`244` rows): display font | Gloock **28/244 (11%)**, `11` fonts balanced (Space Grotesk 34, Syne 34, Work Sans 28, …) | The *targets* are not a font monoculture |
| SFT targets: grounds / accents / heroes | `64` unique grounds, chromatic accent `146/244 (60%)`, heroes `68/62/114` | Nor a colour or hero monoculture |
| `v31_sft` output | Gloock **19/21**, `full_bleed_overlay` **21/21** | The collapse happens **at SFT**, on a target that is not collapsed |
| DPO `chosen` vs `rejected` (`445` pairs) | rejected: Gloock **183/445 (41%)**, `#0a0a0a` **199/445**, `full_bleed_overlay` **246/445** | DPO pushes *away* from Gloock (19 → 15) — right direction, too weak to repair SFT |
| SFT targets: hero CTA / body font | `"Explore Work"` **172/244 (71%)**, Work Sans **222/244 (91%)** | The two leaks that *are* data: output `19/20` and `20/20` — learned faithfully from the wrong target |
| `ref_v31` (the "ceiling") | `"Explore Work"` **21/21**; every page `hero → 2× staggered_bento → footer` | `AntiGoodhartDiv 0.851 ≈ ref 0.853` is not evidence of diversity: the ceiling is itself a monoculture |
| `archetype` → render | nightkidz (`portfolio`) vs collins (`product_showcase`): different archetype, **identical page** | Archetype only changed the eyebrow text `01 — PORTFOLIO`; it never reached the DOM |

Root causes in order: **(1)** SFT mode collapse on a diverse target (greedy argmax; v3.1 saw 242 vs 129 tokenized rows, i.e. ≈2× the steps per domain); **(2)** dataset boilerplate (`"Explore Work"`, body Work Sans); **(3)** a compiler with one aesthetic family (Swiss hairline monograph) and one fixed 68px top bar; **(4)** a schema with no industry section vocabulary.

### 7.2 New metric — Inter-Page Design Diversity (two layers; report-only by design)

- **Blueprint-space** ([`src/eval/design-diversity.ts`](../../src/eval/design-diversity.ts)): deterministic pairwise distance over interpretable dimensions (display-font class, hero strategy, surface, palette ΔE76, accent, scale, layout/role sequence, headline tone), per-dimension category spread (`effectiveCount = exp(H)`), and named twin pairs. Compiler-independent → the **model's** contribution.
- **Pixel-space** ([`scripts/embed-design-diversity.py`](../../scripts/embed-design-diversity.py)): DINOv2 ViT-S/14@336 + SigLIP B/16 — the same frozen backbones as `craft-verifier-v2` — on the 1440×900 hero and the section shots; mean/percentile-10 pairwise cosine distance, twin pairs. End-to-end.
- Thresholds frozen on the pre-change baseline: twin = blueprint distance `< 0.10`, DINOv2 distance `< 0.06`. DINOv2 is primary (SigLIP compresses to 0.36–0.40 for every arm). It is never a per-sample reward: rewarding "difference" yields random fonts.
- Evaluator: [`eval_diversity.ts`](eval_diversity.ts) → [`results_v31/diversity_baseline_legacy.json`](results_v31/diversity_baseline_legacy.json), [`results_v31/diversity_tahap_a.json`](results_v31/diversity_tahap_a.json).

### 7.3 Baseline on the legacy compiler (the blind spot, quantified)

| Legacy renderer (`N = 20–21`) | `v2_dpo_online` | `v3_dpo_offline` | `v3_sft` | `v31_sft` | **`v31_dpo_brief`** | `ref_v31` |
|---|---:|---:|---:|---:|---:|---:|
| Blueprint mean pairwise distance | 0.237 | **0.420** | 0.404 | 0.261 | 0.298 | **0.478** |
| Blueprint twin pairs (`<0.10`) | 51/190 | 8/210 | 12/190 | 51/210 | 33/190 | 1/210 |
| Effective display fonts | 1.00 | 5.94 | 4.06 | 1.37 | 2.28 | 7.83 |
| **DINOv2 hero mean distance** | 0.132 | **0.203** | 0.271 | 0.174 | 0.182 | 0.245 |
| DINOv2 hero p10 (closest pairs) | 0.012 | 0.031 | 0.019 | 0.016 | 0.022 | 0.087 |
| DINOv2 hero twins (`<0.06`) | 95/190 | 26/210 | 34/190 | 68/210 | 48/190 | 18/210 |
| DINOv2 sections mean (below the fold) | 0.081 | 0.099 | 0.116 | 0.097 | 0.091 | 0.108 |

v3.1 **regressed** against v3 in both layers (blueprint 0.420 → 0.298, hero 0.203 → 0.182) — the first objective confirmation of the audit. `wearecollins.com ↔ vercel.com` (an agency and a dev platform) were design twins at blueprint distance **0.003**. Even `ref_v31` is only 0.245 in pixel space and **0.08–0.11 below the fold** for every arm: the lower page was one template for all 21 domains.

### 7.4 Compositional Design Grammars (compiler layer, no retrain)

[`src/compiler/design-grammar.ts`](../../src/compiler/design-grammar.ts) (resolution) + [`src/compiler/design-grammars.ts`](../../src/compiler/design-grammars.ts) (renderers):

| Grammar | Header | Hero (default `heroVariants: 'strategy'`) | Industry sections | CTA |
|---|---|---|---|---|
| `swiss_monograph` (architecture / gallery / portfolio) | `minimal_bar` | the original renderer, **byte-identical** | — | blueprint |
| `dev_bento_spec` (SaaS / devtool) | `floating_pill` | split with an architectural spec card (dedicated schematic frame, opaque blueprint spec rows, **no fabricated CLI**) — or a centred stage when the blueprint's own `heroStrategy` is type-led; accent-coloured closing words | overview strip, accent-coded bento (4 technical diagram motifs), spec table, statement | Start building / View docs |
| `brutalist_poster` (agency / culture / music) | `bordered_grid` (full-height accent CTA cell, `--on-accent` WCAG AA) | full-bleed giant uppercase poster on an accent field; one word in a duotone `<mark>` | duotone tiles (4 constructivist poster motifs), inverted colour band with marquee, giant wordmark footer | Start a project / See the work |
| `commerce_lookbook` (retail / streetwear) | `centered_masthead` (+ announcement row) | campaign hero / full-bleed banner with copy card | product lookbook with index badge + price slot + aspect-aware wide showcase, campaign split | Shop collection / Browse categories |
| `editorial_magazine` (media / journal) | `centered_masthead` (double rule) | lead story + plate + pull-quote rail | numbered index, drop-cap two-column body | Read the story / Browse issues |

- **Grammar is inferred from the blueprint's own copy** (field-weighted lexicon: brand + hero = 1.0, far section headlines = 0.35; dataset template strings and the archetype's own words removed first; always case-insensitive; no held-out brand/domain tokens). Calibrated on the 122 *training* domains, then applied to the held-out set: supabase.com → dev 0.904, reapi.ai → dev 0.831, wearecollins.com → brutalist 0.868, nightkidz.shop → commerce 0.939.
- **Every override is reported** (`data-*-source`, `compile-meta.json`) and switchable (`contextualFallbacks: false`): generic `"Explore Work"` → grammar CTA; achromatic accent → per-grammar palette hashed by brand; text-serif display on dev/brutalist → Space Grotesk / Syne. Pages with ≥1 override: `v31_dpo_brief` 10/21, `v31_sft` 14/21, `v31_dpo_upgrade` 16/21, `ref_v31` 15/21 — that count is the Tahap B target.
- **Default `heroVariants: 'strategy'`**: inside a grammar the hero variant follows ONLY the blueprint's own `heroStrategy`. An opt-in `'content'` mode (centred stage for AI platforms, reversed light product stage, split poster for long H1) was added after inspecting held-out renders; it is kept solely so its effect stays measurable (§7.5.1) and is never what the reward loop is evaluated against.
- **Generic / collapsed specs never enter a grammar** (the `generic_input` baseline keeps measuring what it measured).
- **Evidence** ([`grammar-evidence/`](grammar-evidence/)): built first in `adapt` mode from the research spec, then checked against 16 Mobbin screens ([`references.json`](grammar-evidence/references.json)) — Supabase/Clerk/Railway (centred dev heroes), Ditto/Weavy/Leonardo (duotone highlight, square CTA cell, giant type), adidas/H&M (campaign banner, title + price cards), NYT/Quartz (masthead, lead story). Two documented divergences: the commerce centred masthead (spec) and the serif ban on dev (Railway uses a serif). Fidelity: **adapted, not measured**.
- **Regression safety:** `compileBlueprintToHtml(bp, { grammar: 'legacy' })` is byte-identical to the pre-refactor renderer on all 22 pages rendered by the last pre-refactor compiler (`v31_dpo_brief_7b` 20/20 + Kuro 2/2, re-verified after the default flip). Kuro through `auto` → `swiss_monograph` is byte-identical to the published page. 18 new unit suites pass alongside the existing ones (`design-grammar` 4, `design-grammars` 6 — WCAG AA `--on-accent` on `#ffd21f`, word-boundary truncation, hero-variant selection asserted on the `<section>` class, strict no-fabricated-CLI — and `design-diversity` 8; all wired into `npm test`).
- **QA robustness:** `real_fonts_loaded` had transient false negatives under CPU/network contention (`document.fonts.ready` resolving before a slow webfont stylesheet delivered its faces); the gate now force-loads the requested faces first ([`blueprint-qa.ts`](../../src/compiler/blueprint-qa.ts)).

### 7.5 Result — the same blueprints through two compilers (complete 5-arm matrix)

[`eval_v31_upgrade.ts --grammar`](eval_v31_upgrade.ts) → [`ablation_v31_grammar_eval.json`](results_v31/ablation_v31_grammar_eval.json), [`eval_v3_grammar.ts`](eval_v3_grammar.ts) → [`eval_v3_dpo_offline_grammar.json`](results_v31/eval_v3_dpo_offline_grammar.json), [`eval_diversity.ts`](eval_diversity.ts) → [`diversity_tahap_a.json`](results_v31/diversity_tahap_a.json) (21 identical unseen domains per arm, raw model output, zero repair, `heroVariants: strategy` recorded in every artifact). **The table below is generated from those JSONs by [`render_report_tables.py`](render_report_tables.py)** — do not retype it:

| Arm | Compiler | QA 8-Gate U/C | `AGDiv` C | craft-v1 C | SigLIP C | **DINOv2 hero mean** | hero p10 | hero twins `<0.06` | DINOv2 sections mean | Blueprint mean |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `v31_dpo_brief` | legacy | 95.2/100 | 0.851 | 0.546 | 0.704 | 0.182 | 0.022 | 48/190 | 0.091 | 0.298 |
| `v31_dpo_brief` | **grammar** | **95.2/100** | 0.799 | 0.361 | 0.607 | **0.241 (+32%)** | **0.109** | **9/190 (-81%)** | **0.166** | 0.298 |
| `v31_sft_brief` | legacy | 100/100 | 0.844 | 0.561 | 0.716 | 0.174 | 0.016 | 68/210 | 0.097 | 0.261 |
| `v31_sft_brief` | **grammar** | **100/100** | 0.803 | 0.384 | 0.668 | **0.284 (+63%)** | **0.093** | **13/210 (-81%)** | **0.188** | 0.261 |
| `v31_dpo_upgrade` | legacy | 95.2/100 | 0.796 | 0.294 | 0.577 | 0.212 | 0.018 | 45/190 | 0.106 | 0.388 |
| `v31_dpo_upgrade` | **grammar** | **95.2/100** | 0.801 | 0.299 | 0.600 | **0.309 (+45%)** | **0.144** | **5/190 (-89%)** | **0.200** | 0.388 |
| `ref_v31` | legacy | 100/100 | 0.853 | 0.434 | 0.651 | 0.245 | 0.087 | 18/210 | 0.108 | 0.478 |
| `ref_v31` | **grammar** | **100/100** | 0.841 | 0.388 | 0.631 | **0.304 (+24%)** | **0.155** | **6/210 (-67%)** | **0.183** | 0.478 |
| `v3_dpo_offline` | legacy | 100/100 | 0.822 | 0.357 | 0.605 | 0.203 | 0.031 | 26/210 | 0.099 | 0.420 |
| `v3_dpo_offline` | **grammar** | **100/100** | 0.818 | 0.319 | 0.619 | **0.286 (+41%)** | **0.128** | **10/210 (-62%)** | **0.178** | 0.420 |

- The grammar compiler raises hero pixel diversity by **24–63%** on every arm and cuts hero twins by **62–89%**. 4 of 5 arms surpass the **reference's legacy ceiling** (`0.245`): `0.241` (v31 dpo brief), `0.284` (v31 sft brief), `0.309` (v31 dpo upgrade), `0.304` (ref v31).
- **Intra-grammar twins (DINOv2, recomputed from the embeddings, `v31_dpo_brief`):** `supabase.com ↔ reapi.ai` hero `0.019 → 0.084`; `wearecollins.com ↔ mimosaagency.com` hero `0.026 → 0.153`. Of the 9 residual twin pairs, 8 are Swiss-page pairs (byte-identical legacy renders); the closest non-Swiss pair is `rewordsai.app ↔ vercel.com` (`0.039`, both `dev_bento_spec`). Not every dev pair separates: `vercel.com ↔ rewordsai.app` move `0.286 → 0.039`.
- **Blueprint-space is identical in both columns** (`0.298 / 0.261 / 0.388 / 0.478 / 0.420`): the model did not change, so the delta is the compiler's and nothing else. The remaining 33/190 blueprint twins in `v31_dpo_brief` are the model's share.
- Per-page change (DINOv2 legacy ↔ grammar, same domain, `v31_dpo_brief`): supabase.com `0.262`, reapi.ai `0.297`, nightkidz.shop `0.188`, wearecollins.com `0.307`, vercel.com `0.205`, mimosaagency.com `0.242`; pages routed to `swiss_monograph` `0.000` (10/20, by design). Side-by-side (hero, full page, mobile, decision, overrides): [`rendered/compare_tahap_a/index.html`](rendered/compare_tahap_a/index.html) via [`build_compare_page.ts`](build_compare_page.ts).
- Rendered grammar mix (Swiss · dev · brutalist · commerce): `v31_dpo_brief` 10 · 6 · 3 · 1; `v31_sft` 7 · 6 · 6 · 2; `v31_dpo_upgrade` 4 · 6 · 8 · 2; `ref_v31` 6 · 8 · 6 · 1.
- Paired (exact sign tests, unconditional, `N = 21`): both v3.1 tasks beat the generic baseline on all three metrics (`v31_dpo_upgrade − generic`: `AGDiv +0.544`, 20/1, `p = 2.1e-05`); `v3_dpo_offline` on the grammar compiler vs legacy: craft-v1 `-0.038` (6 W / 6 L / 9 ties — the Swiss pages are byte-identical), SigLIP `+0.014` (8 W / 6 L / 7 ties), `AGDiv` `-0.004` (6 W / 7 L / 8 ties). Within v3.1 on the grammar compiler, DPO vs SFT (`AGDiv`): `-0.041`, 10/11, `p = 1.00`.

#### 7.5.1 How much of the compiler gain is in-sample? (hero-variant ablation)

The opt-in `content` hero variants were chosen **after inspecting held-out renders**, so their effect on the held-out set is not an out-of-sample estimate. The default `strategy` renderer switches them off; everything else — grammar families, lexicon, sections, fallbacks — is identical. The `content` column is rendered with [`render_grammar.ts --hero-variants content`](render_grammar.ts) into its own directory (`rendered/grammar_herovar_content/`, 103/103 QA) so this table stays reproducible ([`diversity_tahap_a_herovariant_ablation.json`](results_v31/diversity_tahap_a_herovariant_ablation.json), generated by `render_report_tables.py --section 7.5.1`):

| Arm (DINOv2 hero mean; twins `<0.06`) | legacy | `strategy` (default) | `content` (opt-in) | gain from the grammar families | marginal effect of the content variants |
|---|---|---|---|---:|---:|
| `v31_dpo_brief` | 0.182 (48/190) | **0.241 (+32%)**, 9/190 | 0.261 (+43%), 9/190 | +0.059 | +0.020 |
| `v31_sft_brief` | 0.174 (68/210) | **0.284 (+63%)**, 13/210 | 0.297 (+70%), 9/210 | +0.110 | +0.012 |
| `v31_dpo_upgrade` | 0.212 (45/190) | **0.309 (+45%)**, 5/190 | 0.294 (+38%), 5/190 | +0.097 | -0.015 |
| `ref_v31` | 0.245 (18/210) | **0.304 (+24%)**, 6/210 | 0.306 (+25%), 5/210 | +0.058 | +0.002 |
| `v3_dpo_offline` | 0.203 (26/210) | **0.286 (+41%)**, 10/210 | 0.273 (+34%), 9/210 | +0.083 | -0.013 |

**The grammar families carry `+0.059 / +0.110 / +0.097 / +0.058 / +0.083` of hero distance — 75–119% of the net gain (above 100% where the content variants subtract) — and effectively all of the below-the-fold gain** (sections `strategy` vs `content`: 0.166 / 0.188 / 0.200 / 0.183 / 0.178 vs 0.167 / 0.186 / 0.199 / 0.185 / 0.176). Their vocabulary was fixed from the training domains and the research spec before the held-out renders were inspected. The held-out-informed hero variants add `+0.020` on one collapsed arm and are *negative* on two arms: they re-arrange *which* pairs are twins (e.g. `supabase.com ↔ reapi.ai` `0.084 → 0.132`) rather than raising aggregate diversity. With `strategy` alone, 4 of five arms already exceed the reference's legacy ceiling (`v31_dpo_brief` reaches 0.241 vs 0.245). That is why `strategy` is the default.

### 7.6 The trade-off: craft verifiers reward the editorial family

QA pass rates between the two compilers (`v31 dpo brief` 100.0% → 100.0%, `v31 sft brief` 100.0% → 100.0%, `v31 dpo upgrade` 100.0% → 100.0%, `ref v31` 100.0% → 100.0% conditional; `0 px` scroll error), and no rendered grammar page fails either of the two additional gates (`wcag_aa_contrast`, `mobile_menu_operable`). SigLIP rises on `v31_dpo_upgrade` (`0.577 → 0.600`) and `v3_dpo_offline` (`0.605 → 0.619`); craft-v1 drops on the brief arms (table above). Attribution by [`craft_attribution.ts`](craft_attribution.ts) → [`craft_attribution.json`](results_v31/craft_attribution.json):
- **Where the drop is:** on `v31_dpo_brief`, dev pages `0.617 → 0.185` (`-0.432`), brutalist `0.578 → 0.312` (`-0.266`), commerce `0.690 → 0.395` (`-0.295`), Swiss `0.478 → 0.478` (`+0.000`). Where the model's blueprints are less collapsed the sign flips: on `v31_dpo_upgrade` brutalist `+0.009` and commerce `+0.094` (dev `-0.028`); on `ref_v31` brutalist `+0.038` (dev `-0.120`, commerce `-0.217`).
- **Which terms:** the two largest on `v31_dpo_brief` are **`log_fold_media`** (`-0.243`) and **`log_weight_variety`** (`-0.220`, raw `0.734 → 0.939`). `log_fold_media` measures `HERO_MEDIA_TAGS = {img, video, canvas, svg, picture}` covering the fold (raw `-0.444 → -1.357`): a spec card is DOM, so the first dev hero without a schematic frame scored `log(0.001)`; see [`ablation_v31_grammar_eval.v1-no-diagram.json`](results_v31/ablation_v31_grammar_eval.v1-no-diagram.json), kept as history from before the default flip. then `log_median_gap` (`-0.135`, raw `-2.810 → -3.258`) and `centered_mass` (`-0.128`, raw `0.461 → 0.308`), which prefer the wide, centred whitespace of the Swiss sheet. On `v31_dpo_upgrade` `log_fold_media` is — (legacy had almost no fold media there) while `asymmetry_true` is `-0.542`, raw `0.293 → 0.135`; on `ref_v31` the largest terms are the bell curves `log_weight_variety` (`-0.233`, raw `0.848 → 1.065`) and `log_font_variety` (`-0.133`, raw `2.035 → 2.177`).
- **Reading:** the grammar pages are more asymmetric and load more real fonts (`log_captured_fonts` `+0.070 … +0.101`); what they lose are features whose "ideal" is the curated Swiss/editorial corpus. This is also a mechanism for the monoculture itself: a reward that pays for media-heavy folds, wide gaps and the curated weight range, applied through DPO, is a pressure toward `full_bleed_overlay` on a Swiss sheet — which is what `v31_sft` learned (21/21). The fix belongs in the verifier (recognise structured DOM anchors; drop the bell-curve penalty on multi-grammar typography; re-check SigLIP concepts per grammar) **before** training/DPO v4.

### 7.7 What Tahap A does and does not show, and what is next

- **Shown:** on identical model output across all 5 evaluated arms, the compiler layer alone raises inter-page hero diversity by **24–63%**, raises below-the-fold diversity **1.7–1.9×**, and removes **62–89%** of hero twins, with zero QA regression, WCAG AA contrast across accent surfaces, zero fabricated CLI copy, the legacy renderer intact, and every table regenerable from the result JSONs.
- **Not shown:** that the model can *choose*. In Tahap A the compiler infers the grammar and overrides generic tokens on 10–16 of 21 pages; blueprint-space diversity is unchanged. The model-side fix is Tahap B: **verifier extension first**, then **v4 dataset** (contextual CTAs instead of the 71% `"Explore Work"`; more than one body font; clean scraped copy noise such as `"Skip to content."` / `"Background slide 3."`; commerce & editorial seeds; explicit `designGrammar`/`headerStyle`/`colorPersonality` target fields), **sampled Best-of-N instead of greedy T=0** (ranked by anti-Goodhart + brief-grammar fit), and **diversity as a batch metric in the thesis table**, never a per-sample reward.
- **Open:** 10/21 v3.1 brief pages still route to the Swiss renderer (portfolios and studios by design; `superlist.com` is a genuine miss at confidence 0); `editorial_magazine` has no held-out domain and was verified by a forced render only; React/Tailwind and ST-DIR exports still describe the legacy layout; one new intra-grammar twin pair appeared (`vercel.com ↔ rewordsai.app`, `0.039`).
- **Decide (a) vs (b) before retraining** with [`probe_temperature.ts`](probe_temperature.ts) (needs the PC-B endpoint): sample the 21 briefs at T≈0.7, K=4 and compare effective fonts against greedy (2.28) and the SFT targets (10.35). If sampling recovers the target mix, the argmax collapsed; note that v4 dataset + retrain is still required for model-selected `designGrammar`, contextual CTAs, and body-font diversity.

---

## 8. The Output Layer — Grammar-Aware React/Tailwind Export, Real Components, WCAG Gates

Tahap A closed the monoculture in the **HTML preview**. The production promise, however, lived in `--react`, and `react-compiler.ts` re-drew the Swiss layout from the blueprint in JSX: every grammar disappeared on export. Two further gaps surfaced on inspection: the exported project had **no `tsconfig.json` and no `vite.config.ts`**, so its own `build` script (`tsc -b && vite build`) could not run and `@import "tailwindcss"` was never processed (no Tailwind plugin was registered); and the mobile header simply hid links.

### 8.1 One page model, two renderers (parity by construction)

| Module | Owns | Used by |
|---|---|---|
| [`page-model-types.ts`](../../src/compiler/page-model-types.ts) | the page-model types, standalone (no imports, no logic) | copied verbatim into the export as `src/types.ts` |
| [`page-model.ts`](../../src/compiler/page-model.ts) | compile context, token derivation, WCAG colour maths | builders |
| [`page-build.ts`](../../src/compiler/page-build.ts) | **every content and colour decision**: copy, truncation, spans, seeds, hero variant, business-section mapping, inline style strings | both renderers |
| [`grammar-art.ts`](../../src/compiler/grammar-art.ts) | SVG motifs | both renderers |
| [`grammar-css.ts`](../../src/compiler/grammar-css.ts) | the stylesheet + header-menu script | HTML inlines it; the export writes it to `src/styles.css` |
| [`design-grammars.ts`](../../src/compiler/design-grammars.ts) | HTML **markup only** (716 lines, down from 1,555) | research renderer |
| [`react-grammar.ts`](../../src/compiler/react-grammar.ts) | a Vite + React 19 + Tailwind CSS v4 project: `SiteHeader` (real mobile menu), `Hero`, `Sections` (one component per kind), `SiteFooter`, all grammar-agnostic and reading `PAGE` | `--react` |

- The refactor of the research renderer was proven lossless before anything was added: **227/227 rendered pages byte-identical** to the pre-refactor output ([`scripts/verify-render-identity.ts`](../../scripts/verify-render-identity.ts)).
- The export's grammar layer is the renderer's stylesheet, not a re-translation into utility classes: re-expressing 350 lines of grammar CSS as Tailwind would be a second implementation that drifts. Tailwind is still first-class — the tokens are registered in `@theme`, so `bg-accent`, `text-ink`, `text-muted`, `font-display` exist from the first line of user code.
- A deliberately measured, not guessed, parity block: exactly two links in the HTML preview render underlined by browser default (`getComputedStyle` across the four grammars); Tailwind's preflight removes that default, so those two rules are re-added in the export.

### 8.2 What is in the box

- **Buildable by default**: `package.json` (`tsc --noEmit -p tsconfig.json && vite build`), `tsconfig.json`, `vite.config.ts` (`@vitejs/plugin-react` + `@tailwindcss/vite`), `README.md`, `src/page.ts` (typed page data), `src/types.ts`, `src/lib/style.ts` (shared style strings → React style objects), `src/lib/motion.ts` (the renderer's scroll behaviour as a hook; applies the body `class`, CSS variables and `data-*` before first render so the QA harness reads the same page).
- **Real mobile menu in both renderers**: a `<button>` with an accessible name, `aria-expanded`/`aria-controls`, Escape and click-outside close, focus returned to the button, close on link tap; hamburger ⇄ ✕. The HTML preview uses a 20-line script, React a `useState` state machine — same DOM.
- **Business sections in every grammar**, triggered by the blueprint alone (`layout` or `role`): `pricing` / `plans` (items = plans: name, price when a currency is present, meta, summary, per-plan CTA, one featured plan — the blueprint's own word when it says "Popular", else the middle plan), `faq` (items = question + answer: native `<details>/<summary>` in HTML, an animated `aria` accordion in React), `cta_banner`, `metrics_strip`. **No invented numbers, prices, dates or policies** — asserted by test.
- **Two QA gates for grammar pages** ([`blueprint-qa.ts`](../../src/compiler/blueprint-qa.ts)), never applied to the frozen legacy baseline:
  - `wcag_aa_contrast` — every visible text node ≥ 4.5:1 (3:1 large text) against its effective background; text over imagery is reported "not checkable" rather than assumed fine.
  - `mobile_menu_operable` — at 390px the button is visible and named, opens its panel, Escape closes it and returns focus.

### 8.3 Verification

| Check | Result |
|---|---|
| [`react-grammar.test.ts`](../../src/compiler/react-grammar.test.ts) — generated TypeScript compiles under `strict` | passes for 6 grammar/variant fixtures (this guarantee caught a typo'd prop and two unused imports during development) |
| Same test — **DOM parity**: server-rendered React vs the research HTML (elements, classes, ids, inline styles, behavioural attributes, text, SVG markup) | node-for-node identical for 6 fixtures incl. pricing / FAQ / CTA banner / metrics |
| [`react-build-smoke.ts`](../../scripts/react-build-smoke.ts) — genuine `npm install` + `npm run build`, then the same QA on `dist/` served over HTTP | 4/4 built (dev, brutalist, commerce, business fixture), **4/4 pass all 10 gates on the production build**, 4/4 mobile menu PASS (click → open → Escape → focus returned; outside click), FAQ accordion PASS, 0 console errors |
| Pixel parity, HTML preview vs React + Tailwind build (1440×900 and 390×844 with the menu open) | 5 of 6 screenshots **identical (max channel diff 0)**; the sixth differs by 1/255 on 0.04% of pixels (anti-aliasing) |
| [`qa-gates-smoke.ts`](../../scripts/qa-gates-smoke.ts) — 10 gates on held-out pages | every grammar page 10/10; the legacy page keeps exactly its 8 |
| The full research corpus re-rendered with the final renderer ([`sync_artifacts.sh`](sync_artifacts.sh)) | **134/134 grammar-rendered pages pass all 10 gates** (55 + 12 + 67 across the canonical, v3 and opt-in sets), 93 legacy pages keep 8; render identity 249/249; diversity reproducible from embeddings for 25/25 arms; craft-v1 reproducible from traces for 5/5 arms |
| [`blueprint-qa.test.ts`](../../src/compiler/blueprint-qa.test.ts) — the font gate under injected network faults | one and two aborted webfont requests are retried and recovered; a face that never arrives still **fails** (no false pass) |
| Legacy `--react` output (Swiss monograph blueprints such as Kuro Studio) | same component, now **buildable**: it also lacked `tsconfig.json` / `vite.config.ts`, and its embedded `as const` data made `tsc` reject every blueprint lacking a given layout ("no overlap") with three `string | undefined` attribute errors on top — fixed, asserted in [`react-compiler.test.ts`](../../src/compiler/react-compiler.test.ts) suite 3, and verified by a real `vite build` |

The same real-build discipline applied to the business fixture ([`grammar-evidence/fixtures/business-sections.json`](grammar-evidence/fixtures/business-sections.json), `npm run react:smoke -- --blueprints grammar-evidence/fixtures`): built, QA 8/8 on `dist/`, mobile menu PASS, **FAQ accordion PASS** (closed initially → opens with `aria-expanded` → one panel at a time), 0 console errors.

Two things the pixel/DOM parity **could not** catch, because they were wrong identically in both renderers, and what did: the menu's CSS was first placed inside the *dev* grammar's media query (only dev pages got a styled menu) and `.topbar nav { display:flex }` out-specified the masthead's mobile hide rule. Both were found by the **behavioural** smoke test (`links=0`, button not visible) and by looking at the mobile screenshot.

### 8.4 What this does and does not change for the thesis

- The export path costs no GPU and lifts every model at once: a blueprint from the 7B LoRA or from a frontier API gets the same grammar-aware React project.
- The research corpus is unchanged in structure; re-rendering it with the final renderer (menu markup hidden on desktop, WCAG-adjusted muted/accent text colours) moved the canonical numbers only at the third decimal (e.g. `v31_dpo_brief` `AGDiv` 0.800 → 0.799, SigLIP 0.608 → 0.607; hero diversity unchanged at 0.241). Every number in §7.5–§7.6 is now spliced from the JSONs by [`apply_report_tables.py`](apply_report_tables.py) (step 9 of [`sync_artifacts.sh`](sync_artifacts.sh)) — the report can no longer drift from the artifacts.
- Component vocabulary for v4 is now fixed and **enforced by the compiler**: `pricing`, `faq`, `cta_banner`, `metrics_strip` are things a blueprint can ask for by name. A v4 dataset can target them directly, and the schema did not need a version bump — they are optional `layout`/`role` values.

---

## 9. Inference-Time Decomposition: Temperature Probe, Cross-OS Parity, and Brief-Fit Best-of-N (2026-12-04 – 2026-12-06)

Section 7.7 posed a pre-retraining decision test: before spending GPU budget on a `v4` dataset and retrain, measure whether `v3.1`'s `Gloock` monoculture (`15/20` at greedy `T=0`) is **(a) argmax/decoding collapse** over an intact distribution or **(b) full distribution collapse**. Three zero-retraining experiments answered this question and reshaped the architecture around inference-time verification.

### 9.1 Temperature Probe (`T = 0.7, K = 4`): Decoding Collapse vs Dataset Bias

Evaluated via [`probe_temperature.ts`](probe_temperature.ts) and [`probe_robustness.ts`](probe_robustness.ts) on the `21` unseen held-out briefs (`84` sampled generations, `80/84 = 95.2%` schema-valid, `0` endpoint errors; raw artifact: [`results_v31/probe_t07_v31_dpo.jsonl`](results_v31/probe_t07_v31_dpo.jsonl)):

| Slice | `n` | Effective Display Fonts (`eff@21`) | Top Display Font | Unique Fonts | Hero Strategy `eff` (`full_bleed`) | Surface `eff` | Chromatic Accents | Top CTA |
|---|---:|---:|---|---:|---|---:|---:|---|
| `v31_dpo` greedy (`T = 0`) | 20 | `2.28` (`[1.38, 3.07]`) | `Gloock` (`75%`) | 4 | `1.53` (`85%`) | `1.75` | `1/20` (`5.0%`) | `"Explore Work"` (`95%`) |
| `v31_dpo` sampled modal/brief (`T = 0.7`) | 21 | **`4.91`** (`[2.57, 6.01]`) | `Gloock` (`43%`) | 8 | `2.41` (`62%`) | `2.33` | `6/21` (`28.6%`) | `"Explore Work"` (`95%`) |
| `v31_dpo` sampled all (`K = 4, T = 0.7`) | 80 | **`6.26`** (`eff@20 = 5.34`) | `Gloock` (`36%`, `29/80`) | **9** | **`2.56`** (`57%`) | `2.03` | **`23/80`** (`28.8%`) | `"Explore Work"` (`95%`) |
| SFT targets (`data_v31`, brief task) | 122 | `10.35` (`eff@21 = 7.93–8.24`) | `Space Grotesk` (`14%`) | 11 | `2.89` (`47%`) | `2.65` | `69/122` (`56.6%`) | `"Explore Work"` (`70%`) |

Key diagnostic findings (including the adversarial null simulation in [`probe_robustness.ts`](probe_robustness.ts)):
- **Argmax collapse confirmed for typography, hero strategy, and color:** `19/21` briefs emit `≥ 2` distinct display fonts across `K = 4` samples (`20/21` lenient), `19/21` contain at least one non-`Gloock` candidate (only `builtenvirons.com.au` and `m3-pg.de` remain all-`Gloock`), `19/20` emit a font differing from greedy, and mean sampled probability mass on the greedy choice is only `0.31` (`greedy == modal` on `8/20`).
- **Two genuine distribution/data gaps remain:** (1) `CTA = "Explore Work"` stays at `95%` even at `T = 0.7` because `70%` of SFT targets carry it (data leak, handled by compiler contextual fallbacks); (2) `Geist Mono` (`5%` target) and `JetBrains Mono` (`5%` target) have `0/80` sampled mass, and the pooled-distribution null check gives `modal eff mean = 4.28` (`95% CI [2.66, 6.14]`, `P(null >= observed) = 0.238`) — meaning sampling widens **within-brief candidate support**, rather than conditioning strongly per brief on its own. That directly motivates a **brief-aware ranker**.

### 9.2 Per-Page Craft Rewards Are Brief-Blind & Cross-OS Parity Audit

Running [`rank_probe.ts`](rank_probe.ts) over the identical `80` sampled + `20` greedy + `21` reference blueprints (`121` pages) on both Linux ([`results_v31/rank_probe_legacy.json`](results_v31/rank_probe_legacy.json)) and Windows/PC-B ([`results_v31/rank_probe_legacy_pcb.json`](results_v31/rank_probe_legacy_pcb.json); parity diff in [`results_v31/rank_probe_parity_full.json`](results_v31/rank_probe_parity_full.json)) established two methodological results:

1. **Every per-page craft reward is blind to the brief:** On the `K = 4` candidate pools, `anti-Goodhart` matches the reference's font class `23.8%` of the time vs `22.6%` for a uniform random pick (`oracle = 52.4%`) and surface mode `38.1%` vs `47.2%` random (`oracle = 81.0%`). `SigLIP hero` actively pulls picks back toward `Gloock` (`11/21` PC-B, `12/21` Linux; `Δ = +0.043..+0.051`), and pairwise concordance with blueprint distance to the reference stays near chance (`50.3–56.0%` across `193` pairs).
2. **Cross-OS parity (`121` rendered pages, Linux vs Windows PC-B):** Discrete runtime QA verdicts are **`121/121` (`100%`) identical** across operating systems. Continuous rendered-page scores, however, drift due to OS font-rasterization and rendering subtleties (`max |Δ craft-v1| = 0.171`, `max |Δ SigLIP hero| = 0.083`, `max |Δ SigLIP full| = 0.056`, `max |Δ AGDiv| = 0.041` — exceeding the pre-registered `0.005` threshold and flipping `10/126` picks). Consequently, **cross-platform ranking should rely on deterministic QA gates and pure blueprint-space scoring**, keeping continuous pixel/DOM scores on a fixed host.

### 9.3 Brief-Fit / Grammar-Fit Ranker (`src/eval/brief-fit.ts`) — Zero-Retraining Recovery

To score what per-page craft metrics cannot see — *does this blueprint fit its brief?* — [`src/eval/brief-fit.ts`](../../src/eval/brief-fit.ts) evaluates four transparent, pure blueprint-space components (no GPU, no DOM, zero reference leakage): `contentFidelity`, `designFit` (a brief-conditional prior `P(grammar, fontClass | brief)` fitted strictly on the `122` training rows), `selfConsistency`, and `grammarFit` (penalizing compiler overrides). Evaluated head-to-head via [`eval_brief_fit_ranker.ts`](eval_brief_fit_ranker.ts) on the PC-B `K = 4` pools ([`results_v31/rank_brief_fit_pcb.json`](results_v31/rank_brief_fit_pcb.json)):

| Selector (`N = 21` Unseen Briefs, `K = 4`) | Font Exact | Font Class | Resolved Grammar | Surface Mode | No Font Override | `Gloock` Picks (`Bias Δ`, `p`) | Mean Overrides | `bpMeanDist` | `bpTwins` (`<0.10`) | `effFonts` |
|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|
| `greedy (T = 0)` | 5.0% | 35.0% | 80.0% | 35.0% | 60.0% | `15/20` (—) | 1.40 | 0.298 | `33/190` | 2.28 |
| `random` (pool expectation) | 8.3% | 22.6% | 83.3% | 47.2% | 75.0% | — | — | — | — | — |
| `anti-Goodhart` (per-page craft) | 9.5% | 23.8% | 81.0% | 38.1% | 76.2% | `9.0/21` (`+0.016`, `p=0.359`) | 1.10 | 0.426 | `8/210` | 5.51 |
| `designFit` (prior alone) | 14.3% | **38.1%** | **90.5%** | 43.3% | 61.9% | `10.8/21` (`+0.530`, `p=0.648`) | 1.43 | 0.428 | `5/210` | 4.01 |
| **`brief-fit (pure)`** | **19.0%** | 33.3% | 81.0% | **50.4%** | **95.2%** | **`6.2/21` (`-0.809`, `p=0.019`)** | 0.86 | **0.466** | `6/210` | **5.87** |
| **`brief-fit + AG`** | 14.3% | 28.6% | 81.0% | 42.9% | **95.2%** | **`6.0/21` (`-0.677`, `p=0.019`)** | **0.76** | 0.451 | **`5/210`** | 5.42 |
| `oracle` / `reference` *(ceiling)* | *28.6%* | *52.4%* | *90.5%* | *81.0%* | *100.0%* | *`3/21`* | *1.48* | *0.478* | *`1/210`* | *7.83* |

Without changing a single weight of `v3.1`, **T = 0.7 sampling + `brief-fit` ranking** cuts `Gloock` picks from `15/20 → 6.0/21` (statistically significant negative Gloock bias, `p = 0.019`), drops blueprint twin pairs from `33/190 → 5/210`, lifts `bpMeanDist` from `0.298 → 0.466` (97.5% of the `0.478` reference ceiling), raises `effFonts` from `2.28 → 5.87`, and eliminates compiler font overrides on **`95.2%`** of held-out pages (up from `60.0%`).

### 9.4 Model-Agnostic Multi-Variant Toolchain & Freezing Training at `v3.1`

The full inference-time stack is packaged as a CWD-independent, CPU-friendly CLI ([`scripts/opencode-design`](../../scripts/opencode-design), [`scripts/design-generate.py`](../../scripts/design-generate.py), [`scripts/rank-variants.ts`](../../scripts/rank-variants.ts), and GGUF fast-path server [`scripts/design-server-pcb.py`](../../scripts/design-server-pcb.py)):
- Accepts a natural one-sentence `--prompt` (English or Bahasa Indonesia), structured briefs, or `--upgrade`, and supports **any OpenAI-compatible API (`--api-base`, `--api-model`)**, remote PC-B GGUF (`~138 tok/s`, 4 parallel slots), or local adapter.
- Samples `N` candidates, repairs/validates schema, ranks via **Brief-Fit + optional strict Playwright QA gate**, selects `K` genuinely distinct winners with `selectDiverseTopK`, and emits `K` standalone HTML + buildable **Vite / React 19 / Tailwind CSS v4** projects alongside a visual `gallery.html` picker.
- **Research conclusion on compute allocation:** Stopping local LoRA retraining at `v3.1` is both practically and scientifically superior under hardware constraints — shifting compute from repeated 7B weight updates to **compositional grammar compilation (Tahap A) + inference-time Brief-Fit Best-of-N verification (§9)** cures mode collapse with higher effect size, zero GPU training overhead, and immediate transferability to frontier API LLMs.
