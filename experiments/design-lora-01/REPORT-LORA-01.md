# Experiment Report: `design-lora-01` — Design-Intent QLoRA (SFT + DPO)

**Date:** 2026-12-02  
**Branch:** `research/verifier-01`  
**Base Model:** `Qwen/Qwen2.5-3B-Instruct` (4-bit NF4 double-quant QLoRA, FP16 compute on Tesla T4 14.56 GB)  
**LoRA Adapter Output:** [`models/design-intent-lora-v1/`](../../models/design-intent-lora-v1/) (`r=16, alpha=32`, all attention + MLP projections, `29,933,568` trainable params = `0.9607%`)

---

## 1. Research Hypothesis & Architectural Rationale

Standard code-generation fine-tuning trains an LLM to emit verbose HTML/CSS/Tailwind syntax tokens, which wastes model capacity on markup boilerplate and reinforces generic template priors (Inter/Roboto, flat 2x type scales, symmetric 3-column feature grids).

Instead, **`design-lora-01` trains QLoRA strictly in Semantic Design-Intent Space (`design-intent/1.0`)**:
- Each design blueprint (~500–800 tokens) encodes only **high-leverage design decisions**: `archetype`, `artDirection`, `theme.surfaceMode`, 5-token `colors` palette, disciplined `typography` (`displayFamily`, `bodyFamily`, `scalePx[]`, `scaleRatio`, weights, tight display tracking), `composition` (`scrollDepthScreens`, `heroStrategy`, `aboveFoldMediaRatio`, `antiUniformGrid`, `sectionGapPx`, per-section layout/surface/media/motion), and `kinetics` (`paradigm`, `motionDensity`, `hasMidpagePin`, `parallaxLayers`).
- A **strictly neutral deterministic compiler** ([`src/compiler/blueprint-compiler.ts`](../../src/compiler/blueprint-compiler.ts)) materializes ANY valid `design-intent/1.0` JSON into:
  1. Standalone rendered HTML/CSS/JS (`index.html`) with live scroll choreography, and
  2. Valid `ST-DIR v2` (`stdir.json`).
- Every generated blueprint is evaluated **closed-loop** by rendering in headless **Playwright Chromium at `1440×900`** across 5 scroll stops (`0.0..1.0`) and scoring with TWO independent verifiers never used directly as gradients during SFT:
  1. **Craft Verifier v1** (`models/craft-verifier-v1.json`) — white-box structural + typographic + spatiotemporal kinetics classifier.
  2. **Craft Verifier v2 Multimodal** (`models/craft-verifier-v2-multimodal.json`) — frozen **SigLIP + DINOv2** vision encoders + structural fusion (`siglip_full`, `siglip_static_hero`, and pixel-only `visual_only_ensemble`).

---

## 2. Dataset Construction & Leakage Audit

Built deterministically via [`experiments/design-lora-01/build_dataset.py`](build_dataset.py) from `107` unique curated domains across the local ST-DIR corpus:
- **Domain-strict 80/20 split:** `86` training domains ∩ `21` held-out test domains = **∅** (zero domain overlap).
- **Zero-leakage briefs:** `brief_to_blueprint` prompts contain ONLY brand title, high-level category, section outline/copy, and schema summary — verified `0` hex colors and `0` pixel sizes leaked into prompts.
- **Stage 1 SFT (`172` examples, `max_len=3010` tokens):**
  - `86` Task A (`brief_to_blueprint`): zero-leakage brief → curated `design-intent/1.0` blueprint.
  - `86` Task B (`upgrade_generic`): degraded generic blueprint + structured `craft-verifier` critique → upgraded curated blueprint.
- **Stage 2 DPO (`172` contrastive preference pairs, `max_len=1764` tokens):**
  - `2` distinct degraded generic variants per training domain (`rejected`: generic SaaS/Bootstrap palette, system/template fonts `Roboto`/`Open Sans`/`Inter`/`Montserrat`, flat 2x type scale across messy sizes, uniform 3-column card rows, static scroll) contrasted against the authentic curated blueprint (`chosen`) for the exact same brief.
- **Held-out test set (`21` unseen domains):** `adammount.org`, `builtenvirons.com.au`, `charmling.app`, `danielkiss.hu`, `esrbespoke.au`, `howvideo.works`, `juanmoraromero.com`, `m3-pg.de`, `mattjinn.com`, `mimosaagency.com`, `nightkidz.shop`, `ondastudio.co`, `reapi.ai`, `rewordsai.app`, `sandeep.design`, `supabase.com`, `superlist.com`, `tej.as`, `vercel.com`, `wama.com.br`, `wearecollins.com`.

---

## 3. Training Procedure & Convergence (Google Colab Tesla T4)

Executed via [`experiments/design-lora-01/colab_train_qlora.py`](colab_train_qlora.py) (`total_wall_sec = 4457.4s`, native Turing `CC 7.5` FP16 Tensor Cores, response-only `logits_to_keep` loss masking, and memory-exact split-backward DPO):

| Stage | Config | Epoch | Loss / Metrics | Wall Time |
|---|---|---:|---|---:|
| **Stage 0: Base Eval** | Zero-shot greedy (`max_new_tokens=1150`) | — | Quick JSON valid: `9/21` (`42.9%`) | `298.0s` |
| **Stage 1: QLoRA SFT** | `lr=2e-4`, cosine, `grad_accum=8`, assistant-only NLL | 1 | `sft_loss = 0.3285` | `746.1s` |
| **Stage 1: QLoRA SFT** | `lr=2e-4`, cosine, `grad_accum=8`, assistant-only NLL | 2 | `sft_loss = 0.1513` | `746.4s` |
| **Stage 1: SFT Eval** | Greedy (`max_new_tokens=1150`) | — | Quick JSON valid: `18/21` (`85.7%`) | `495.6s` |
| **Stage 2: QLoRA DPO** | `lr=5e-5`, `beta=0.1`, `rpo_alpha=0.1`, frozen SFT ref logps | 1 | `dpo_loss = 0.0645`, `margin = +64.67`, `acc = 90.7%` | `1505.7s` (ref + train) |
| **Stage 2: DPO Eval** | Greedy (`max_new_tokens=1150`) | — | Quick JSON valid: `18/21` (`85.7%`) | `498.3s` |

Zero OOM errors, zero NaNs; Colab VM terminated immediately after artifact download.

---

## 4. Closed-Loop Held-Out Ablation Results (`N = 21` Unseen Domains)

Evaluated via [`experiments/design-lora-01/eval_ablation.ts`](eval_ablation.ts) (full per-domain data in [`results/ablation_eval.json`](results/ablation_eval.json)).  
Both **Unconditional** (invalid JSON penalized as `0.0`) and **Conditional on Valid Schema** metrics are reported.

### 4.1 Aggregate Comparison

| Metric (Unseen 21 Held-out Domains) | Base (`Qwen2.5-3B`) | Stage 1: QLoRA SFT | Stage 2: QLoRA SFT+DPO | Reference Curated Ceiling |
|---|---:|---:|---:|---:|
| **JSON Parse Valid %** | 42.9% (9/21) | **85.7% (18/21)** | **85.7% (18/21)** | 100.0% (21/21) |
| **Schema Compliant %** | **0.0% (0/21)** | **85.7% (18/21)** | **85.7% (18/21)** | 100.0% (21/21) |
| **`craft-v1 full` (Unconditional)** | `0.000` | `0.501` | **`0.615`** | `0.670` |
| **`craft-v1 full` (Conditional Valid)** | — | `0.584` | **`0.718`** | `0.670` |
| **`craft-v1 static` (Conditional Valid)** | — | `0.693` | **`0.844`** | `0.745` |
| **`craft-v2 siglip_full` (Unconditional)** | `0.000` | `0.610` | **`0.677`** | `0.751` |
| **`craft-v2 siglip_full` (Conditional Valid)** | — | `0.712` | **`0.790`** | `0.751` |
| **`craft-v2 siglip_static_hero` (Conditional Valid)** | — | `0.701` | **`0.796`** | `0.731` |
| **`craft-v2 visual_only_ensemble` (Pixels Only, Cond.)** | — | `0.879` | **`0.928`** | `0.865` |
| **Display-to-Body Scale Ratio (`max/min`)** | — | `2.79x` | **`5.99x`** | `6.42x` |
| **Authentic Custom Display Font %** | — | `27.8%` (4 families) | **`72.2%`** (10 families) | `85.7%` |
| **Anti-Uniform Grid %** | — | `100.0%` | **`100.0%`** | `100.0%` |
| **Scroll Kinetics %** | — | `100.0%` | **`100.0%`** | `100.0%` |

### 4.2 Paired Statistical Tests (`DPO − SFT` on exact same `n = 18` valid unseen domains)

| Metric | Mean Delta (`DPO − SFT`) | SE | Wins / Losses | Exact 2-Sided Sign Test `p` |
|---|---:|---:|---:|---:|
| **`craft-v1 full` (structural + kinetics)** | **`+0.134`** | `± 0.036` | **14 / 4** | **`0.0309`** (`p < 0.05`) |
| **`craft-v2 siglip_full` (multimodal 4-stop)** | **`+0.078`** | `± 0.020` | **15 / 3** | **`0.0075`** (`p < 0.01`) |
| **`craft-v2 siglip_static_hero` (multimodal hero)** | **`+0.096`** | `± 0.025` | **16 / 2** | **`0.0013`** (`p < 0.005`) |
| **`craft-v2 visual_only_ensemble` (pixels only)** | **`+0.049`** | `± 0.020` | **13 / 5** | `0.0963` |

*(For `SFT − Base` and `DPO − Base` unconditional across all `21` domains: **18 wins / 0 losses / 3 ties**, exact sign test **`p = 7.6e-6`** across every verifier.)*

---

## 5. Key Scientific Findings (For Thesis)

1. **Zero-shot 3B LLMs fail structured design-intent synthesis completely (`0/21` schema compliant):**
   Base `Qwen2.5-3B-Instruct` ignored `"no markdown fences"`, misplaced `colors`/`typography` inside `artDirection` instead of `theme`, and hallucinated nonsensical design primitives (`scalePx: [100, 120, 140, 160]`, `scrollDepthScreens: [1000, 768, 480]`).
2. **SFT alone teaches schema & layout structure, but suffers generic typography mode collapse:**
   After 2 epochs of QLoRA SFT, schema compliance jumped `0% → 85.7%` and anti-uniform/kinetics compliance hit `100%`, **yet SFT mode-collapsed onto generic template typography**: `12/18` (`66.7%`) valid outputs selected `Montserrat` and `1/18` selected `Inter`, with a compressed `2.79x` mean scale ratio (`2.0x` median).
3. **Contrastive DPO breaks generic mode collapse and transfers to frozen visual perception:**
   A single epoch of DPO against degraded generic templates (`172` pairs, `rpo_alpha=0.1`):
   - More than **doubled typographic scale contrast** (`2.79x → 5.99x`, matching the `6.42x` human curated ceiling),
   - Slashed `Montserrat` repetition from `12/18 → 3/18` and expanded display typeface diversity from **4 → 10 distinct families** (`Aeonik`, `Futura Md BT`, `Noto Sans JP`, `Atelier One`, `Monda`, `Futura PT`, `Merriweather`, etc.), lifting custom font rate from `27.8% → 72.2%`,
   - Improved **frozen SigLIP+DINOv2 multimodal scores on 16/18 unseen domains (`p = 0.0013`)**, even though SigLIP pixels were never used inside the DPO training objective!
4. **Standout unseen upgrades (SFT → DPO):**
   - `reapi.ai`: `siglip_hero` `0.442 → 0.795` (`+0.353`, `3x Montserrat → 6x Aeonik`)
   - `tej.as`: `siglip_hero` `0.584 → 0.898` (`+0.314`, `craft-v1` `0.512 → 0.966`)
   - `danielkiss.hu`: `craft-v1` `0.673 → 0.966`, `siglip_hero` `0.760 → 0.908` (`2x Montserrat → 4.29x Atelier One`)
   - `vercel.com`: `siglip_hero` `0.734 → 0.862` (`3x → 10x Futura PT`)

---

## 6. Honest Limitations & Failure Analysis

- **3/21 (`14.3%`) JSON failures in both SFT & DPO** (`charmling.app`, `mimosaagency.com`, `superlist.com`):
  - Two (`charmling.app`, `mimosaagency.com`) were caused by hitting the fixed `max_new_tokens=1150` eval ceiling right before the final closing `}}` on 6+ section briefs (fixed in production CLI [`scripts/design-generate.py`](../../scripts/design-generate.py) by raising default `--max-new-tokens 1600`).
  - One (`superlist.com`) produced malformed JSON inside a section string despite finishing cleanly.
- **Small-corpus cultural font spillover (`N=86` training domains):**
  - DPO emitted `Noto Sans JP` on 3 non-Japanese held-out briefs (`ondastudio.co`, `rewordsai.app`, `supabase.com`) because Japanese curated studios in the training corpus exhibit strong craft signatures. Expanding the training set to 300–500 curated domains and conditioning on brief language will resolve this cleanly.
- **Compiler visual ceiling effect:**
  - The neutral compiler renders crisp palette-faithful SVG visuals and layout rhythm for any valid curated blueprint, which explains why valid DPO renders scored `0.928` on `visual_only_ensemble` (above `Ref` `0.865`, where a few real-world minimal developer docs sites like `rewordsai.app` or `m3-pg.de` had lower structural contrast). Crucially, within the exact same compiler, degraded generic blueprints score **`0.043` (`siglip_full`) / `0.288` (`siglip_multi`)**, proving the compiler does not mask generic design decisions.

---

## 7. Ready-to-Use Commands

```bash
# 1. Generate a new high-craft design-intent/1.0 blueprint from a brand brief (uses models/design-intent-lora-v1)
npm run design:generate -- \
  --title "Kuro Architecture" \
  --category "editorial studio" \
  --sections "Hero: Silence in Concrete|Showcase: Selected Pavilions|Editorial: Tectonic Craft|Footer: Zurich & Kyoto" \
  --out out/kuro-blueprint.json \
  --compile-out out/kuro-site \
  --render

# 2. Upgrade an existing generic blueprint into a curated design blueprint
npm run design:generate -- --upgrade generic-blueprint.json --compile-out out/upgraded-site --render

# 3. Compile any design-intent/1.0 JSON directly into HTML + ST-DIR v2 + Craft Verifier score
npm run design:compile -- path/to/blueprint.json --out out/my-site --render

# 4. Score visually with Craft Verifier v2 Multimodal (SigLIP + DINOv2)
HF_HUB_OFFLINE=1 npm run craft:score-visual -- --recipe siglip_full out/my-site
```
