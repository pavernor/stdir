# Experiment Report: `design-lora-02` — Qwen2.5-7B QLoRA (`design-intent/2.0`) + Closed-Loop Online DPO

**Date:** 2026-12-03 *(Measurement audit & instant-scroll / 8-gate QA / Holm–Bonferroni correction applied 2026-12-03)*  
**Hardware:** PC-B NVIDIA GeForce RTX 5080 16GB (Blackwell `CC 12.0`, native `bfloat16`, `torch 2.11.0+cu128`, `bitsandbytes 0.50.2`)  
**Base Model:** `Qwen/Qwen2.5-7B-Instruct` (4-bit NF4 QLoRA, `r=8, alpha=16`, `20,185,088` trainable params = `0.2643%`, peak VRAM `11.03 GB`)  
**Final Adapter:** [`models/design-intent-lora-v2/`](../../models/design-intent-lora-v2/) (`78 MB`)  
**Live PC-B Inference Endpoint:** `http://100.94.221.7:8787` (`5.25 GB` VRAM warm, `12.5 tok/s` over Tailscale)

---

## 1. Motivation: Fixing Every Root Cause Found in `v1 (3B)` & Kuro Studio QA Audit

End-to-end visual + mobile QA of `design-lora-01` (`Qwen2.5-3B`) revealed four structural failure modes at the model/dataset level:
1. **Hallucinated fonts & CJK spillover** (`Kuro Studio Mono`, `Noto Sans JP` on Latin briefs; `0%` allowlist font compliance).
2. **Meta-copy leakage in `artDirection`** (`#0a0a0a/#f5f5f5`, `7.2x display contrast`, `scroll choreography` leaking into `94.4%` of v1 blueprints).
3. **Hero dead-zone over-sizing** (`94.4%` of v1 blueprints emitted `hero.heightScreens > 1.0`, pushing H1 below the fold).
4. **Empty showcase shells & 14.3% JSON failures** (`0%` `items[]` coverage; `3/21` held-out JSON failures).

`design-lora-02` addresses these directly at the **data + alignment + model-scale** level while keeping the **exact same 86-train / 21-heldout domain split** for strict apples-to-apples comparison:
- **Enriched `design-intent/2.0` dataset** ([`build_dataset_v2.py`](build_dataset_v2.py)): 100% curated open-source typeface allowlist (`Gloock`, `Crimson Pro`, `Young Serif`, `Noto Serif Display`, `Big Shoulders`, `Work Sans`, `Space Grotesk`, `Syne`, `Geist Mono`, `DM Mono`, `JetBrains Mono`), explicit `brandName`, prose-only `artDirection`, capped hero `heightScreens <= 0.95`, and real extracted showcase `items[]` (`85/107` domains).
- **Stage 2 Offline DPO (`255` pairs)**: includes Variant 2 **Anti-Goodhart hard negatives** (hallucinated brand-named fonts + `1.65x` hero dead-zone + meta-copy leaks + stripped `subcopy`/`items[]`).
- **Stage 3–4 Closed-Loop Online DPO (`35` on-policy pairs)**: sampled $K=4$ rollouts across `36` training briefs (`144` blueprints) → rendered every candidate in Playwright (`1440×900` desktop + `390×844` mobile) → scored with **`craft-v2 siglip_hero` (0.45) + `craft-v1` (0.20) + `QA` (0.35)** → paired `best vs worst` (`34` pure on-policy self-pairs + `1` reference anchor) for Stage 4 Online DPO (`lr=3e-5`, `rpo_alpha=0.15`, `611.6s`).

---

## 2. Measurement Audit & Protocol Corrections (Errata)

An independent audit of the initial v2 evaluation uncovered four instrumentation bugs in the evaluation harness & CLI (none of which modified the trained SFT/DPO weights). All four have been fixed prior to generating the corrected tables below, while preserving the pre-fix artifact at [`results/ablation_v2_eval_pre_scroll_fix.json`](results/ablation_v2_eval_pre_scroll_fix.json):

1. **Smooth-scroll probe lag (`blueprint-probe.ts`, `blueprint-qa.ts`):** Compiled pages set `html { scroll-behavior: smooth; }`, while the old probe called `window.scrollTo(0, y)` followed by `waitForTimeout(35)`. Chromium smooth scroll moved only ~10 px in 35 ms, so bottom stops reached only `6–59%` of page height and rare CPU contention caused `craft-v1` jitter. **Fix:** `window.scrollTo({ top: y, left: 0, behavior: 'instant' })` + double `requestAnimationFrame` + `document.fonts.ready` + explicit gate `scroll_stops_accurate` (`<= 2 px` error). Verified `maxScrollErrorPx = 0 px` across all `111/111` evaluated pages and `10/10` identical `craft-v1` scores (`0.468555...`, zero variance).
2. **Tautological font gate & `Syne`/`Space Grotesk` aliasing (`blueprint-qa.ts`, `blueprint-compiler.ts`, `eval_v2_ablation.ts`):** The old `real_font_resolved` gate only read the compiler's own alias attribute (passing hallucinated `"Kuro Studio Mono"`), `allowlistFont` only checked `displayFamily` (missing `"Work Sans Pro"` in `bodyFamily`), and `resolveFont()` silently mapped `Syne` and `Space Grotesk` to `Work Sans`. **Fix:** All 11 allowlisted typefaces now load their exact Google Font / local family (`Syne`, `Space Grotesk`, `Young Serif`, `Noto Serif Display`, `Geist Mono`, etc.), `eval_v2_ablation.ts` checks **both** `displayFamily` and `bodyFamily`, and the 8th QA gate `real_fonts_loaded` verifies both requested families via `document.fonts` + Canvas 2D glyph metrics vs `sans-serif`/`serif`/`monospace` (rejecting `"Kuro Studio Mono"`, `"Work Sans Pro"`, and every `v1_dpo_3b` page).
3. **Silent `brandName` fallback to hero headline (`scripts/design-generate.py`, `blueprint-compiler.ts`):** `--upgrade` on inputs without `brandName` previously fell back to `sections[0].headline` (`"Architecture of Light"`) without logging a repair note. **Fix:** Never fall back `brandName` to hero headline (priority: explicit `brandName` > explicit `--title` > contact email domain e.g. `hello@kuro.studio` → `"Kuro Studio"` > archetype title), sanitize hallucinated variant suffixes (`"Work Sans Pro"` → `"Work Sans"`), and log every CLI repair transparently.
4. **Multiple-testing correction (`eval_v2_ablation.ts`):** Added step-down **Holm–Bonferroni** adjusted p-values across both the 8 primary stage comparisons (`p_holm8`) and all 16 reported comparisons (`p_holm16`).

> **Note on Stage 3–4 Online DPO weights:** Model weights were **not** retrained in this correction pass. Because Stage 3–4 reward was dominated by `siglip_hero` (`0.45`, hero frame only — unaffected by scroll lag) and `QA` (`0.35`), while `craft-v1` (`0.20`) saw truncated scroll depths during Stage 3, the measurements below evaluate the exact existing checkpoints under the corrected, unbiased instant-scroll + 8-gate harness.

---

## 3. Training Summary (PC-B RTX 5080, Chunked `lm_head` BF16)

| Stage | Dataset / Pairs | Key Training Metrics | Peak VRAM | Wall Time |
|---|---|---|---:|---:|
| **Stage 0: Base 7B Eval** | 21 unseen domains | Quick JSON valid: `16/21` (`76.2%`) | `5.3 GB` | `179.9s` |
| **Stage 1: QLoRA SFT 7B** | `106` items × 2 ep (`max_len=2500`) | `loss: 0.4395 → 0.1818`; eval valid `19/21` (`90.5%`) | `11.03 GB` | `504.3s` + `296.2s` eval |
| **Stage 2: Offline DPO 7B** | `255` pairs × 1 ep (incl. Anti-Goodhart) | `dpo_loss=0.0460`, `margin=+44.82`, `acc=93.7%` | `11.03 GB` | `1569.5s` + `338.5s` eval |
| **Stage 3: Online Rollouts** | `36` briefs × `K=4` (`temp=0.75`) | `116/144` valid → `35` on-policy pairs (`34` self + `1` ref) | `11.03 GB` | `~2100s` |
| **Stage 4: Online DPO 7B** | `35` on-policy Playwright+SigLIP+QA pairs | `dpo_loss=0.3269`, `margin=+1.62`, `acc=74.3%`; eval **`21/21` (`100%`)** | `10.33 GB` | `611.6s` |

---

## 4. Corrected 6-Arm Held-Out Ablation (`N = 21` Identical Unseen Domains)

Evaluated via [`eval_v2_ablation.ts`](eval_v2_ablation.ts) on raw model outputs with **zero repair** (full per-domain data: [`results/ablation_v2_eval.json`](results/ablation_v2_eval.json)) through the corrected compiler (`blueprint-compiler.ts`), instant-scroll probe (`maxScrollErrorPx = 0 px` across all `111/111` rendered pages), **8-Gate Desktop+Mobile QA** (`blueprint-qa.ts`), `craft-verifier-v1`, and `craft-verifier-v2-multimodal`.

| Metric (Unseen 21 Domains) | `v1_dpo_3b` | `base_7b` | `sft_7b` | `dpo_offline_7b` | `dpo_online_7b` | `ref_v2` |
|---|---:|---:|---:|---:|---:|---:|
| **JSON Parse Valid %** | 85.7% | 76.2% | 90.5% | 85.7% | **100.0%** | 100.0% |
| **Schema Compliant %** | 85.7% | 76.2% | 90.5% | 81.0% | **95.2%** | 100.0% |
| **8-Gate QA Pass % (Uncond / Cond)** | **0.0% / 0.0%** | 76.2% / 100% | **85.7%** / 94.7% | 81.0% / **100%** | **85.7%** / 90.0% | 100% / 100% |
| **QA Gate Failures (Valid Pages)** | `fonts:18, placeholder:4` | `none` | `placeholder:1` | `none` | `hero_above_fold:2` | `none` |
| **Max Scroll Error (All Stops)** | `0 px` | `0 px` | `0 px` | `0 px` | `0 px` | `0 px` |
| **Real Fonts Loaded (Disp+Body, Cond)** | **0.0%** | 100.0% | 100.0% | **100.0%** | **100.0%** | 100.0% |
| **Allowlist Both Fonts (Disp & Body, Cond)** | **0.0%** | 100.0% | 100.0% | **100.0%** | **100.0%** | 100.0% |
| **Showcase `items[]` % (Cond)** | **0.0%** | 68.8% | 36.8% | **82.4%** | 55.0% | 85.7% |
| **Clean `artDirection` (0 Meta-Leak) %** | **5.6%** | 100.0% | 100.0% | **100.0%** | **100.0%** | 100.0% |
| **Hero `heightScreens <= 1.0` %** | **5.6%** | 100.0% | 100.0% | **100.0%** | **100.0%** | 100.0% |
| **Display Scale Ratio (`max/min`)** | 5.99x | 3.70x | 3.07x | **6.98x** | **11.20x** | 5.87x |
| **Unique Display / Body Fonts** | 10 / 9 *(missing)* | 3 / 1 | 2 / 1 *(collapse)* | **6 / 1** *(diverse)* | 1 / 1 *(RLHF collapse)* | 9 / 2 |
| **`craft-v1 full` (Uncond / Cond)** | 0.487 / 0.569 | 0.068 / 0.089 | 0.217 / 0.240 | 0.359 / 0.444 | **0.653 / 0.686** | 0.369 |
| **`craft-v2 siglip_full` (Uncond / Cond)** | 0.658 / 0.767 | 0.271 / 0.356 | 0.474 / 0.523 | 0.535 / 0.660 | **0.691 / 0.726** | 0.620 |
| **`craft-v2 siglip_hero` (Uncond / Cond)** | 0.649 / 0.757 | 0.318 / 0.418 | 0.475 / 0.526 | 0.567 / 0.701 | **0.762 / 0.800** | 0.634 |
| **`craft-v2 visual_only` (Uncond / Cond)** | **0.777 / 0.907**\* | 0.407 / 0.534 | 0.645 / 0.713 | 0.645 / 0.796 | 0.742 / 0.779 | 0.769 |

*\*Important methodological finding: `v1_dpo_3b` scores `0.907` conditional on `visual_only` (`0.767` on `siglip_full`) despite failing `18/18` (`0%`) 8-Gate QA due to missing/hallucinated fonts, `94.4%` `artDirection` meta-copy leaks, and `94.4%` oversized hero specs (`heightScreens > 1.0`). Pure visual embeddings cannot verify font authenticity or content hygiene on their own.*

### Paired Statistical Significance with Holm–Bonferroni Correction (Unconditional, `N = 21`)

Two-sided exact binomial sign tests across all `N = 21` unseen domains (invalid schema = `0.0`), with step-down Holm–Bonferroni adjustment over the **8 primary tests** (`p_holm8`: 4 stage pairs × `{craft-v1 full, siglip_hero}`) and over **all 16 tests** (`p_holm16`: 4 stage pairs × all 4 metrics):

| Comparison | Metric | Δ ± SE | W / T / L | `p_raw` | `p_holm8` | `p_holm16` | Evidence Strength |
|---|---|---:|---:|---:|---:|---:|---|
| **`onlineDpo7b − offlineDpo7b`** | `craft-v1 full` | **`+0.2938 ± 0.0547`** | **20 / 1 / 0** | `1.91e-6` | **`1.53e-5`** | **`3.05e-5`** | **Strong (p < 0.001)** |
| **`onlineDpo7b − offlineDpo7b`** | `siglip_hero` | **`+0.1947 ± 0.0614`** | **18 / 1 / 2** | `0.00040` | **`0.0028`** | **`0.0056`** | **Strong (p < 0.01)** |
| **`onlineDpo7b − offlineDpo7b`** | `siglip_full` | `+0.1567 ± 0.0593` | 15 / 1 / 5 | `0.04139` | — | `0.2897` | Suggestive only |
| **`sft7b − base7b`** | `visual_only` | **`+0.2385 ± 0.0804`** | **19 / 0 / 2** | `0.00022` | — | **`0.0033`** | **Strong (p < 0.01)** |
| **`sft7b − base7b`** | `siglip_full` | **`+0.2024 ± 0.0645`** | **17 / 1 / 3** | `0.00258` | — | **`0.0335`** | **Significant (p < 0.05)** |
| **`sft7b − base7b`** | `craft-v1 full` | `+0.1490 ± 0.0488` | 15 / 0 / 6 | `0.07835` | `0.2351` | `0.4701` | Not significant |
| **`sft7b − base7b`** | `siglip_hero` | `+0.1571 ± 0.0663` | 15 / 0 / 6 | `0.07835` | `0.2351` | `0.4701` | Not significant |
| **`offlineDpo7b − sft7b`** | `craft-v1 full` | `+0.1424 ± 0.0635` | 16 / 1 / 4 | `0.01182` | `0.0591` | `0.1300` | **Suggestive / weaker** (`p_holm8 = 0.059`) |
| **`offlineDpo7b − sft7b`** | `siglip_hero` | `+0.0917 ± 0.0738` | 16 / 1 / 4 | `0.01182` | `0.0591` | `0.1300` | **Suggestive / weaker** (`p_holm8 = 0.059`) |
| **`onlineDpo7b − v1_dpo_3b`** | `craft-v1 full` | **`+0.1655 ± 0.0751`** | **17 / 0 / 4** | `0.00720` | **`0.0432`** | `0.0864` | **Significant (primary-8)** |
| **`onlineDpo7b − v1_dpo_3b`** | `siglip_hero` | `+0.1127 ± 0.0805` | 13 / 0 / 8 | `0.3833` | `0.3833` | `1.0000` | Not significant |
| **`onlineDpo7b − v1_dpo_3b`** | `siglip_full` | `+0.0338 ± 0.0761` | 8 / 0 / 13 | `0.3833` | — | `1.0000` | Not significant |

---

## 5. Key Scientific Insights & Honest Trade-Offs (For Thesis)

1. **Instant-scroll + real font verification exposed the true gap between v1 (3B) and v2 (7B):**
   Under the real `real_fonts_loaded` gate (testing both `displayFamily` and `bodyFamily`), **`v1_dpo_3b` drops from `77.8%` to `0.0%` (`0/18`)** because every v1 output requested unresolvable or non-allowlisted typefaces (`Futura Md BT`, `Aeonik`, `Atelier One`, `Montserrat`, `Inter`, `Noto Sans JP`), while all v2 7B models load **100% authentic fonts** across all 21 held-out domains (zero `real_fonts_loaded` failures).
2. **Closed-Loop Online DPO remains the strongest statistical driver — even under exact full-page probing:**
   Relative to `dpo_offline_7b`, `dpo_online_7b` wins **`20/20` non-tied domains (`p_holm16 = 3.1e-5`) on `craft-v1 full`** (`+0.294`) and **`18/20` (`p_holm16 = 0.0056`) on `siglip_hero`** (`+0.195`), pushing JSON validity to `100%` (`21/21`). Meanwhile, Stage 2 Offline DPO's `16/4` gain over SFT (`p_raw = 0.0118`) sits just above `α = 0.05` after Holm–Bonferroni correction (`p_holm8 = 0.0591`) and should be reported as **suggestive/weaker evidence** on scalar craft scores, even though its structural diversity benefits are unambiguous (`6` vs `2` fonts, `82.4%` vs `36.8%` showcase `items[]`, `100%` vs `94.7%` conditional QA pass).
3. **Honest RLHF Entropy-Collapse & Out-of-Distribution Failure Modes:**
   - **Style collapse:** Optimizing a single scalar reward pushed `dpo_online_7b` to `1/1` font (`Gloock` + `Work Sans` at `11.2x` scale ratio) on all 21 held-out domains, caused `2/20` `hero_above_fold` failures where giant headlines wrapped past `y = 860 px`, and reduced `showcase items[]` coverage from `82.4% → 55.0%`.
   - **Out-of-distribution Kuro Studio check:** On the fresh Kuro Studio brief, `dpo_online_7b` passed `8/8` QA gates (`Gloock` + `Work Sans`, `0 px` scroll error, `0.469` `craft-v1` deterministic across `10/10` renders) but left `items[]` empty on `"Selected Pavilions"`. On the `--upgrade` prompt of `kuro-generic.json`, the raw model emitted a hallucinated suffix `"Work Sans Pro"` in `bodyFamily` — which now **genuinely fails `real_fonts_loaded`** on raw QA and is transparently sanitized (`"Work Sans Pro" → "Work Sans"`) with an explicit log note in `scripts/design-generate.py`.
   - **Visual-embedding blind spot:** `craft-v2 visual_only` (`SigLIP` + `DINOv2`) assigned `0.907` conditional to `v1_dpo_3b` (and `0.93–0.99` to single Kuro renders) despite broken/missing fonts and meta-copy leaks — empirically proving that visual verifiers must be combined with deterministic runtime QA gates (`8-Gate QA`) rather than used standalone.
   - **Practical recommendation:** Both adapters are saved on PC-B:
     - **`lora_v2_7b` (`dpo_online_7b`, default on port `8787`)**: highest JSON reliability (`100%`) and highest `craft-v1` (`0.686`) / `siglip_hero` (`0.800`), at the cost of single-font (`Gloock`) convergence and occasional empty `items[]`.
     - **`lora_dpo_offline_7b`**: highest typeface diversity (`6` curated families), highest showcase `items[]` rate (`82.4%`), and `100%` conditional 8-Gate QA pass.
     - **Next experiment (optional v3 Online DPO):** Re-run Stage 3–4 Online DPO under the corrected instant-scroll probe with a **diversity / KL penalty**, explicit **`items[]` completeness reward**, and **body-font allowlist penalty** to combine Offline DPO's diversity with Online DPO's craft gains.

---

## 6. Fast Production Usage (via PC-B RTX 5080 Server)

```bash
# 1) Generate Kuro Studio via warm PC-B RTX 5080 server (~60s, 0 local GPU/RAM!) + compile + 8-Gate QA
npm run design:generate -- \
  --remote http://100.94.221.7:8787 \
  --title "Kuro Studio" \
  --category "editorial studio" \
  --sections "Hero: Architecture of Light :: Kuro Studio is an architecture practice working between Zurich and Kyoto, shaping quiet buildings around daylight, mass, and material.|Showcase: Selected Pavilions :: Concrete, timber, and glass pavilion studies anchored to alpine and temple landscapes.|Editorial: Material Craft :: Patient construction rooted in raw timber joinery, board-formed concrete, and calibrated apertures.|Footer: Zurich & Kyoto :: Studio visits by appointment. Write to hello@kuro.studio." \
  --out out/kuro-blueprint.json \
  --compile-out out/kuro-site \
  --render

# 2) Upgrade any generic blueprint via PC-B RTX 5080 server (pass --title if input omits brandName)
npm run design:generate -- \
  --remote http://100.94.221.7:8787 \
  --title "Kuro Studio" \
  --upgrade generic.json \
  --out out/upgraded-blueprint.json \
  --compile-out out/upgraded-site \
  --render
```
