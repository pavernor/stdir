# `design-intent-lora-v2` (Qwen2.5-7B QLoRA SFT + Offline Anti-Goodhart DPO + Closed-Loop Online DPO)

- **Base Model:** `Qwen/Qwen2.5-7B-Instruct`
- **Adapter Type:** PEFT LoRA (`r=8`, `lora_alpha=16`, `20.19M` params = `0.264%`, `78 MB` safetensors)
- **Trained On:** PC-B NVIDIA GeForce RTX 5080 16GB (Blackwell `CC 12.0`, native `bfloat16`, 4-bit NF4)
- **3-Stage Alignment:**
  1. **SFT (`design-intent/2.0`)**: 2 epochs (`loss: 0.4395 → 0.1818`).
  2. **Offline DPO (`255` pairs incl. Anti-Goodhart negatives)**: 1 epoch (`dpo_loss=0.0460`, `acc=93.7%`).
  3. **Closed-Loop Online DPO (`35` Playwright + SigLIP + QA pairs)**: 1 epoch (`dpo_loss=0.3269`, `acc=74.3%`).
- **Corrected Held-Out Results (`21` unseen domains — instant scroll `0 px` error, 8-Gate QA, authentic Google Fonts, Holm–Bonferroni):**
  - JSON Valid: **`100.0%` (`21/21`)**, Schema Valid: **`95.2%` (`20/21`)**
  - **8-Gate QA Pass:** **`85.7%` uncond / `90.0%` cond** (`2` `hero_above_fold` fails; vs `0.0%` for `v1_dpo_3b` whose `18/18` outputs failed `real_fonts_loaded`)
  - **Real Fonts Loaded & Allowlist (Display + Body):** **`100%` / `100%`** on held-out domains (note: rare OOD `--upgrade` suffix hallucination `"Work Sans Pro"` caught by `real_fonts_loaded` and CLI sanitizer)
  - **`craft-v1 full`:** **`0.653`** uncond / **`0.686`** cond (`+0.294` vs Offline DPO, `20/0` wins, `p_holm16 = 3.05e-5`; `+0.166` vs `v1_dpo_3b`, `17/4` wins, `p_holm8 = 0.0432`)
  - **`craft-v2 siglip_hero`:** **`0.762`** uncond / **`0.800`** cond (`+0.195` vs Offline DPO, `18/2` wins, `p_holm16 = 0.0056`)
  - **`craft-v2 siglip_full`:** **`0.691`** uncond / **`0.726`** cond
  - **Known Trade-Offs:** RLHF style collapse onto `Gloock` + `Work Sans` (`11.2x` scale) and reduced showcase `items[]` coverage (`55.0%` held-out vs `82.4%` in `dpo_offline_7b`).
  - Warm PC-B HTTP Server: `http://100.94.221.7:8787` (`5.25 GB` VRAM, `--remote http://100.94.221.7:8787`)

See full corrected 6-arm ablation, measurement-audit errata, and Holm–Bonferroni statistics in [`experiments/design-lora-02/REPORT-LORA-02.md`](../../experiments/design-lora-02/REPORT-LORA-02.md).
