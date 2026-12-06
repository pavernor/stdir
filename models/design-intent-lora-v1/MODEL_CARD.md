# `design-intent-lora-v1` (QLoRA SFT + DPO Adapter)

- **Base Model:** `Qwen/Qwen2.5-3B-Instruct`
- **Adapter Type:** PEFT LoRA (`r=16`, `lora_alpha=32`, `target_modules=[q,k,v,o,gate,up,down]_proj`, `29.93M` params / `0.96%`)
- **Output Space:** `design-intent/1.0` semantic web design blueprints (compiles deterministically to HTML/CSS/JS + `ST-DIR v2` via `src/compiler/blueprint-compiler.ts`)
- **Training Pipeline:**
  1. **Stage 1 SFT:** 2 epochs on 172 examples (86 zero-leakage `brief_to_blueprint` + 86 `upgrade_generic` across 86 curated domains), final `sft_loss = 0.1513`.
  2. **Stage 2 DPO:** 1 epoch on 172 contrastive curated-vs-generic pairs (`beta=0.1`, `rpo_alpha=0.1`), `dpo_loss = 0.0645`, `reward_accuracy = 90.7%`.
- **Held-Out Evaluation (`21` unseen domains, Playwright 1440×900 + Craft Verifier v1 & v2 Multimodal):**
  - Schema compliance: `0.0%` (Base) → `85.7%` (SFT+DPO)
  - `craft-v1 full` (valid): `0.584` (SFT) → `0.718` (DPO, `p = 0.0309`, 14/18 wins)
  - `craft-v2 siglip_static_hero` (valid): `0.701` (SFT) → `0.796` (DPO, `p = 0.0013`, 16/18 wins)
  - Typography scale contrast: `2.79x` (SFT) → `5.99x` (DPO); custom display fonts: `27.8%` → `72.2%`

See full report in [`experiments/design-lora-01/REPORT-LORA-01.md`](../../experiments/design-lora-01/REPORT-LORA-01.md).

> Note: `adapter_model.safetensors` (`115 MB`) is kept locally in this directory and excluded from git via `.gitignore` to stay under GitHub's 100 MiB object limit.
