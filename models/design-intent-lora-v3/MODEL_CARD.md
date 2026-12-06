# `design-intent-lora-v3` (`v3.1` Dual-Task Anti-Goodhart Qwen2.5-7B QLoRA)

- **Base Model:** `Qwen/Qwen2.5-7B-Instruct`
- **Adapter Type:** PEFT LoRA (`r=8`, `lora_alpha=16`, `20.19M` params = `0.264%`, `78 MB` safetensors)
- **Active Checkpoint:** `v3.1` (`E:\alvn-design\v31\out\lora_dpo_offline_v3_7b`) — trained on `242/244` SFT examples (`122` brief + `120` compact `--upgrade`) and `438/445` Anti-Goodhart Offline DPO pairs (`dpo_loss=0.0325`, `acc=96.35%`) on PC-B RTX 5080 (`peak VRAM 11.01 GB`).
- **Held-Out Results (`21` identical unseen domains — instant scroll `0 px`, 8-Gate QA, multi-archetype compiler):**
  - **`brief_to_blueprint`:** `95.2%` (`20/21`) schema & 8-Gate QA (`100%` cond), `100%` `real_fonts_loaded` (disp+body), `95.0%` `items[]`, `100%` disciplined scale (`6.59×`), `AntiGoodhartDiv = 0.810` uncond / **`0.851` cond** (matching `ref_v31 = 0.853`), `siglip_full = 0.704` cond.
  - **`--upgrade` (from collapsed generic blueprints):** **`95.2%` (`20/21`) schema & 8-Gate QA (`100%` cond)**, `100%` `real_fonts_loaded` (disp+body), `95.0%` `items[]`, `95.0%` clean `brandName` (up from `47.6%`), all `3` hero strategies, **`20/1` wins (`p = 2.10e-5`)** over generic input across `AntiGoodhartDiv` (`+0.539`), `craft-v1` (`+0.280`), and `siglip_full` (`+0.517`).
  - **Kuro Studio Live E2E (`http://100.94.221.7:8787`):** BOTH `#1 brief` AND `#2 --upgrade` (without `--title`, **zero CLI repair**) pass **8/8 QA** with `Gloock + Work Sans`, populated pavilions, `0 px` scroll error, and `390/390` mobile.
- **Compiler Features:** Static responsive HTML, ST-DIR v2, `--assets <manifest.json>` real photography slots, and `--react` Vite + React 19 + Tailwind CSS v4 export.
- **Live Warm Server:** `http://100.94.221.7:8787` (`5.25 GB` VRAM, `--remote http://100.94.221.7:8787`).

See full synthesis in [`experiments/THESIS-SYNTHESIS.md`](../../experiments/THESIS-SYNTHESIS.md) and detailed ablation in [`experiments/design-lora-03/REPORT-LORA-03.md`](../../experiments/design-lora-03/REPORT-LORA-03.md).
