#!/usr/bin/env python3
"""
QLoRA SFT + DPO Training & Held-Out Generation Pipeline for Design-Intent Space (`design-intent/1.0`).

Runs end-to-end on a single Colab GPU (L4 24GB -> Qwen2.5-7B-Instruct; T4 15GB -> Qwen2.5-3B-Instruct):
  1. Zero-shot Baseline inference on all 21 unseen held-out design briefs (+ generic upgrade benchmark).
  2. Stage 1: QLoRA SFT (assistant-only cross-entropy loss, cosine schedule, gradient checkpointing).
     Saves `lora_sft/` and runs held-out inference -> `eval_sft.jsonl`.
  3. Stage 2: QLoRA DPO with precomputed SFT reference log-probs + small RPO NLL anchor (`rpo_alpha=0.1`).
     Saves final `lora_dpo/` and runs held-out inference -> `eval_dpo.jsonl`.

Version-resilient: uses pure PyTorch + HuggingFace `transformers` + `peft` + `bitsandbytes`
(no brittle `trl` Trainer signature dependencies).
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import os
import random
import time
from pathlib import Path
from typing import Any

import torch
import torch.nn.functional as F
from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, get_cosine_schedule_with_warmup


def set_seed(seed: int) -> None:
    random.seed(seed)
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    with path.open("r", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def save_jsonl(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def detect_gpu_and_defaults() -> dict[str, Any]:
    assert torch.cuda.is_available(), "CUDA GPU required for QLoRA training"
    props = torch.cuda.get_device_properties(0)
    vram_gb = props.total_memory / (1024 ** 3)
    # Only Ampere+ (CC >= 8.0) has native hardware BF16 Tensor Cores; Turing T4 (7.5) must use FP16!
    bf16_ok = (props.major >= 8) and torch.cuda.is_bf16_supported()
    # Select 7B on L4/A100/H100 (>=21GB), 3B on T4 (15GB) for fast, zero-OOM execution
    if vram_gb >= 21.0:
        model_id = "Qwen/Qwen2.5-7B-Instruct"
        gen_batch = 7
    else:
        model_id = "Qwen/Qwen2.5-3B-Instruct"
        gen_batch = 7
    return {
        "gpu_name": props.name,
        "cc": f"{props.major}.{props.minor}",
        "vram_gb": round(vram_gb, 2),
        "bf16": bf16_ok,
        "compute_dtype": torch.bfloat16 if bf16_ok else torch.float16,
        "default_model": model_id,
        "gen_batch": gen_batch,
    }


def load_base_4bit(model_id: str, compute_dtype: torch.dtype):
    bnb_cfg = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=compute_dtype,
    )
    tokenizer = AutoTokenizer.from_pretrained(model_id, trust_remote_code=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    import transformers as _tf
    load_kwargs: dict[str, Any] = {
        "quantization_config": bnb_cfg,
        "device_map": "auto",
        "attn_implementation": "sdpa",
    }
    if int(_tf.__version__.split(".")[0]) >= 5:
        load_kwargs["dtype"] = compute_dtype
    else:
        load_kwargs["torch_dtype"] = compute_dtype

    model = AutoModelForCausalLM.from_pretrained(model_id, **load_kwargs)
    model.config.use_cache = False
    if hasattr(model, "generation_config") and model.generation_config is not None:
        model.generation_config.temperature = None
        model.generation_config.top_p = None
        model.generation_config.top_k = None
    return model, tokenizer


def tokenize_sft_example(
    tokenizer,
    messages: list[dict[str, str]],
    max_length: int,
) -> dict[str, torch.Tensor] | None:
    prompt_msgs = messages[:-1]
    prompt_text = tokenizer.apply_chat_template(
        prompt_msgs, tokenize=False, add_generation_prompt=True
    )
    full_text = tokenizer.apply_chat_template(
        messages, tokenize=False, add_generation_prompt=False
    )
    prompt_ids = tokenizer.encode(prompt_text, add_special_tokens=False)
    full_ids = tokenizer.encode(full_text, add_special_tokens=False)
    if len(full_ids) > max_length:
        # Never truncate JSON assistant targets silently; skip if absurdly long
        return None
    if len(full_ids) <= len(prompt_ids):
        return None
    labels = [-100] * len(prompt_ids) + full_ids[len(prompt_ids):]
    return {
        "input_ids": torch.tensor(full_ids, dtype=torch.long),
        "labels": torch.tensor(labels, dtype=torch.long),
        "prompt_len": len(prompt_ids),
        "total_len": len(full_ids),
    }


def tokenize_dpo_pair(
    tokenizer,
    prompt_msgs: list[dict[str, str]],
    chosen_msgs: list[dict[str, str]],
    rejected_msgs: list[dict[str, str]],
    max_length: int,
) -> dict[str, Any] | None:
    prompt_text = tokenizer.apply_chat_template(
        prompt_msgs, tokenize=False, add_generation_prompt=True
    )
    chosen_text = tokenizer.apply_chat_template(
        prompt_msgs + chosen_msgs, tokenize=False, add_generation_prompt=False
    )
    rejected_text = tokenizer.apply_chat_template(
        prompt_msgs + rejected_msgs, tokenize=False, add_generation_prompt=False
    )
    p_ids = tokenizer.encode(prompt_text, add_special_tokens=False)
    c_ids = tokenizer.encode(chosen_text, add_special_tokens=False)
    r_ids = tokenizer.encode(rejected_text, add_special_tokens=False)
    if len(c_ids) > max_length or len(r_ids) > max_length:
        return None
    if len(c_ids) <= len(p_ids) or len(r_ids) <= len(p_ids):
        return None
    return {
        "prompt_len": len(p_ids),
        "chosen_ids": torch.tensor(c_ids, dtype=torch.long),
        "rejected_ids": torch.tensor(r_ids, dtype=torch.long),
    }


def seq_response_logprob(
    model,
    input_ids_1d: torch.Tensor,
    prompt_len: int,
    device: torch.device,
) -> tuple[torch.Tensor, torch.Tensor]:
    """Return (summed_logp, mean_nll) over assistant response tokens strictly in fp32.
    Uses `logits_to_keep` when supported by Transformers 5.x to skip lm_head on prompt tokens.
    """
    inp = input_ids_1d.unsqueeze(0).to(device)
    resp_len = int(input_ids_1d.shape[0] - prompt_len)
    try:
        # Keep the last (resp_len + 1) positions so [:, :-1, :] aligns 1-to-1 with resp_targets
        out = model(input_ids=inp, logits_to_keep=resp_len + 1)
        resp_logits = out.logits[:, :-1, :].float()
    except TypeError:
        out = model(input_ids=inp)
        start = prompt_len - 1
        resp_logits = out.logits[:, start:-1, :].float()
    resp_targets = inp[:, prompt_len:]
    log_probs = F.log_softmax(resp_logits, dim=-1)
    token_lp = log_probs.gather(-1, resp_targets.unsqueeze(-1)).squeeze(-1)
    summed = token_lp.sum()
    mean_nll = -token_lp.mean()
    return summed, mean_nll


@torch.inference_mode()
def generate_heldout(
    model,
    tokenizer,
    heldout_rows: list[dict[str, Any]],
    tag: str,
    batch_size: int = 7,
    max_new_tokens: int = 1150,
) -> list[dict[str, Any]]:
    model.eval()
    prev_use_cache = model.config.use_cache
    model.config.use_cache = True
    prev_padding_side = tokenizer.padding_side
    tokenizer.padding_side = "left"

    prompts: list[str] = []
    for row in heldout_rows:
        msgs = [
            {"role": "system", "content": row["system"]},
            {"role": "user", "content": row["brief"]},
        ]
        prompts.append(
            tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
        )

    results: list[dict[str, Any]] = []
    t0 = time.time()
    n_json_ok = 0

    for i in range(0, len(prompts), batch_size):
        chunk_prompts = prompts[i : i + batch_size]
        chunk_rows = heldout_rows[i : i + batch_size]
        enc = tokenizer(
            chunk_prompts,
            return_tensors="pt",
            padding=True,
            truncation=False,
        ).to(model.device)
        in_len = enc["input_ids"].shape[1]

        gen = model.generate(
            **enc,
            max_new_tokens=max_new_tokens,
            do_sample=False,  # Deterministic greedy decoding for clean, reproducible ablation!
            pad_token_id=tokenizer.pad_token_id,
            eos_token_id=tokenizer.eos_token_id,
        )

        for j, row in enumerate(chunk_rows):
            out_ids = gen[j, in_len:]
            text = tokenizer.decode(out_ids, skip_special_tokens=True).strip()
            valid_json = False
            try:
                s = text
                if "```" in s:
                    parts = s.split("```")
                    for p in parts:
                        p2 = p.strip()
                        if p2.startswith("json"):
                            p2 = p2[4:].strip()
                        if p2.startswith("{"):
                            s = p2
                            break
                obj = json.loads(s[s.find("{") : s.rfind("}") + 1])
                valid_json = isinstance(obj, dict) and obj.get("version") == "design-intent/1.0"
            except Exception:
                valid_json = False
            if valid_json:
                n_json_ok += 1
            results.append(
                {
                    "tag": tag,
                    "domain": row["domain"],
                    "url": row.get("url", ""),
                    "title": row.get("title", ""),
                    "valid_json_quick": valid_json,
                    "output_chars": len(text),
                    "raw_output": text,
                }
            )
        print(
            f"[{tag}] generated {min(i + batch_size, len(prompts))}/{len(prompts)} "
            f"(elapsed {time.time() - t0:.1f}s, quick_valid={n_json_ok}/{min(i + batch_size, len(prompts))})",
            flush=True,
        )

    tokenizer.padding_side = prev_padding_side
    model.config.use_cache = prev_use_cache
    return results


def train_sft(
    model,
    sft_items: list[dict[str, torch.Tensor]],
    epochs: int,
    grad_accum: int,
    lr: float,
    compute_dtype: torch.dtype,
    seed: int,
) -> list[dict[str, float]]:
    model.train()
    model.config.use_cache = False
    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=lr,
        weight_decay=0.01,
    )
    steps_per_epoch = math.ceil(len(sft_items) / grad_accum)
    total_steps = steps_per_epoch * epochs
    warmup_steps = max(2, int(0.08 * total_steps))
    scheduler = get_cosine_schedule_with_warmup(optimizer, warmup_steps, total_steps)
    scaler = torch.amp.GradScaler("cuda", enabled=(compute_dtype == torch.float16))
    device = model.device

    history: list[dict[str, float]] = []
    rng = random.Random(seed)
    global_step = 0

    for ep in range(1, epochs + 1):
        t0 = time.time()
        order = list(range(len(sft_items)))
        rng.shuffle(order)
        ep_loss = 0.0
        optimizer.zero_grad(set_to_none=True)

        for step_idx, idx in enumerate(order, start=1):
            item = sft_items[idx]

            with torch.amp.autocast("cuda", dtype=compute_dtype):
                # Compute loss strictly over assistant response tokens (skips ~2K prompt tokens in lm_head!)
                _, mean_nll = seq_response_logprob(model, item["input_ids"], item["prompt_len"], device)
                loss = mean_nll / grad_accum

            ep_loss += float(mean_nll.detach().cpu())
            if scaler.is_enabled():
                scaler.scale(loss).backward()
            else:
                loss.backward()

            if step_idx % grad_accum == 0 or step_idx == len(order):
                if scaler.is_enabled():
                    scaler.unscale_(optimizer)
                    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                    scaler.step(optimizer)
                    scaler.update()
                else:
                    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                    optimizer.step()
                scheduler.step()
                optimizer.zero_grad(set_to_none=True)
                global_step += 1

        avg_loss = ep_loss / max(1, len(order))
        rec = {
            "epoch": ep,
            "sft_loss": round(avg_loss, 4),
            "lr": round(scheduler.get_last_lr()[0], 7),
            "sec": round(time.time() - t0, 1),
        }
        history.append(rec)
        print(f"[SFT] epoch {ep}/{epochs}: loss={rec['sft_loss']:.4f}, lr={rec['lr']:.2e}, time={rec['sec']}s", flush=True)

    return history


def train_dpo(
    model,
    dpo_items: list[dict[str, Any]],
    epochs: int,
    grad_accum: int,
    lr: float,
    beta: float,
    rpo_alpha: float,
    compute_dtype: torch.dtype,
    seed: int,
) -> list[dict[str, float]]:
    device = model.device

    # Step 1: Precompute frozen SFT reference log-probs once (halves VRAM & doubles speed!)
    print(f"[DPO] precomputing SFT reference log-probs for {len(dpo_items)} pairs...", flush=True)
    t_ref = time.time()
    model.eval()
    model.config.use_cache = False
    ref_cache: list[tuple[float, float]] = []
    with torch.inference_mode(), torch.amp.autocast("cuda", dtype=compute_dtype):
        for item in dpo_items:
            c_lp, _ = seq_response_logprob(model, item["chosen_ids"], item["prompt_len"], device)
            r_lp, _ = seq_response_logprob(model, item["rejected_ids"], item["prompt_len"], device)
            ref_cache.append((float(c_lp.cpu()), float(r_lp.cpu())))
    print(f"[DPO] precomputed {len(ref_cache)} reference pairs in {time.time() - t_ref:.1f}s", flush=True)

    # Step 2: Optimize LoRA policy against frozen SFT reference log-probs via exact split-backward
    # Disable LoRA dropout during DPO so Pass 1 (no_grad) and Pass 3 (grad) match bit-for-bit!
    for m in model.modules():
        if hasattr(m, "lora_dropout"):
            for k in list(m.lora_dropout.keys()):
                if hasattr(m.lora_dropout[k], "p"):
                    m.lora_dropout[k].p = 0.0
    model.train()
    optimizer = torch.optim.AdamW(
        [p for p in model.parameters() if p.requires_grad],
        lr=lr,
        weight_decay=0.01,
    )
    steps_per_epoch = math.ceil(len(dpo_items) / grad_accum)
    total_steps = steps_per_epoch * epochs
    warmup_steps = max(2, int(0.1 * total_steps))
    scheduler = get_cosine_schedule_with_warmup(optimizer, warmup_steps, total_steps)
    scaler = torch.amp.GradScaler("cuda", enabled=(compute_dtype == torch.float16))

    history: list[dict[str, float]] = []
    rng = random.Random(seed + 99)

    for ep in range(1, epochs + 1):
        t0 = time.time()
        order = list(range(len(dpo_items)))
        rng.shuffle(order)
        ep_loss = 0.0
        ep_dpo_only = 0.0
        ep_margin = 0.0
        ep_acc = 0.0
        optimizer.zero_grad(set_to_none=True)

        for step_idx, idx in enumerate(order, start=1):
            item = dpo_items[idx]
            ref_c, ref_r = ref_cache[idx]

            # Pass 1 (no grad): evaluate rejected logp to get exact margin scalar
            with torch.no_grad(), torch.amp.autocast("cuda", dtype=compute_dtype):
                pi_r_val_t, _ = seq_response_logprob(model, item["rejected_ids"], item["prompt_len"], device)
                pi_r_val = float(pi_r_val_t.cpu())

            # Pass 2 (grad on chosen only): frees chosen activation graph immediately!
            with torch.amp.autocast("cuda", dtype=compute_dtype):
                pi_c, chosen_nll = seq_response_logprob(model, item["chosen_ids"], item["prompt_len"], device)
                pi_c_val = float(pi_c.detach().cpu())
                margin_val = beta * ((pi_c_val - ref_c) - (pi_r_val - ref_r))
                sig_neg = 1.0 / (1.0 + math.exp(max(-40.0, min(40.0, margin_val))))  # 1 - sigmoid(margin)
                dpo_val = math.log1p(math.exp(-max(-40.0, min(40.0, margin_val))))
                loss_c = ((-beta * sig_neg) * pi_c + rpo_alpha * chosen_nll) / grad_accum

            ep_loss += dpo_val + rpo_alpha * float(chosen_nll.detach().cpu())
            ep_dpo_only += dpo_val
            ep_margin += margin_val
            ep_acc += 1.0 if margin_val > 0.0 else 0.0

            if scaler.is_enabled():
                scaler.scale(loss_c).backward()
            else:
                loss_c.backward()
            del pi_c, chosen_nll, loss_c

            # Pass 3 (grad on rejected only): exact chain-rule gradient +beta*(1 - sigmoid(margin)) * d(pi_r)/d(theta)
            with torch.amp.autocast("cuda", dtype=compute_dtype):
                pi_r, _ = seq_response_logprob(model, item["rejected_ids"], item["prompt_len"], device)
                loss_r = ((+beta * sig_neg) * pi_r) / grad_accum

            if scaler.is_enabled():
                scaler.scale(loss_r).backward()
            else:
                loss_r.backward()
            del pi_r, loss_r

            if step_idx % grad_accum == 0 or step_idx == len(order):
                if scaler.is_enabled():
                    scaler.unscale_(optimizer)
                    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                    scaler.step(optimizer)
                    scaler.update()
                else:
                    torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                    optimizer.step()
                scheduler.step()
                optimizer.zero_grad(set_to_none=True)

        n = max(1, len(order))
        rec = {
            "epoch": ep,
            "total_loss": round(ep_loss / n, 4),
            "dpo_loss": round(ep_dpo_only / n, 4),
            "reward_margin": round(ep_margin / n, 4),
            "reward_accuracy": round(ep_acc / n, 4),
            "lr": round(scheduler.get_last_lr()[0], 7),
            "sec": round(time.time() - t0, 1),
        }
        history.append(rec)
        print(
            f"[DPO] epoch {ep}/{epochs}: dpo_loss={rec['dpo_loss']:.4f}, "
            f"margin={rec['reward_margin']:+.3f}, acc={rec['reward_accuracy']*100:.1f}%, "
            f"time={rec['sec']}s",
            flush=True,
        )

    return history


def stage0_base(
    data_dir: str = "/content",
    out_dir: str = "/content/out",
    model_override: str = "",
    seed: int = 42,
) -> dict[str, Any]:
    """Load 4-bit base model once into persistent kernel state and run Stage 0 baseline eval."""
    t_start = time.time()
    set_seed(seed)
    hw = detect_gpu_and_defaults()
    model_id = model_override or hw["default_model"]
    compute_dtype = hw["compute_dtype"]

    print(f"=== Hardware: {hw['gpu_name']} (CC {hw['cc']}, {hw['vram_gb']} GB, bf16={hw['bf16']}) ===", flush=True)
    print(f"=== Base model: {model_id} ===", flush=True)

    d_dir, o_dir = Path(data_dir), Path(out_dir)
    o_dir.mkdir(parents=True, exist_ok=True)
    sft_rows = load_jsonl(d_dir / "sft_train.jsonl")
    dpo_rows = load_jsonl(d_dir / "dpo_train.jsonl")
    heldout_rows = load_jsonl(d_dir / "heldout_test.jsonl")
    print(f"Loaded SFT={len(sft_rows)}, DPO={len(dpo_rows)}, Heldout={len(heldout_rows)}", flush=True)

    model, tokenizer = load_base_4bit(model_id, compute_dtype)

    print("\n=== STAGE 0: Zero-Shot Base Model Inference ===", flush=True)
    eval_base = generate_heldout(model, tokenizer, heldout_rows, tag="base", batch_size=hw["gen_batch"])
    save_jsonl(o_dir / "eval_base.jsonl", eval_base)
    torch.cuda.empty_cache()

    return {
        "t_start": t_start,
        "hw": hw,
        "model_id": model_id,
        "compute_dtype": compute_dtype,
        "out_dir": o_dir,
        "sft_rows": sft_rows,
        "dpo_rows": dpo_rows,
        "heldout_rows": heldout_rows,
        "model": model,
        "tokenizer": tokenizer,
        "eval_base": eval_base,
        "seed": seed,
    }


def stage1_sft(
    state: dict[str, Any],
    sft_epochs: int = 2,
    sft_lr: float = 2e-4,
    lora_r: int = 16,
    lora_alpha: int = 32,
    grad_accum: int = 8,
    max_sft_len: int = 3200,
    max_dpo_len: int = 2300,
) -> dict[str, Any]:
    """Attach QLoRA adapter, run Stage 1 SFT, save lora_sft.tar.gz, and run Stage 1 eval."""
    import tarfile

    model = state["model"]
    tokenizer = state["tokenizer"]
    o_dir: Path = state["out_dir"]
    compute_dtype = state["compute_dtype"]

    sft_items = [
        tok for r in state["sft_rows"]
        if (tok := tokenize_sft_example(tokenizer, r["messages"], max_sft_len)) is not None
    ]
    dpo_items = [
        tok for r in state["dpo_rows"]
        if (tok := tokenize_dpo_pair(tokenizer, r["prompt"], r["chosen"], r["rejected"], max_dpo_len)) is not None
    ]
    print(
        f"Tokenized SFT={len(sft_items)}/{len(state['sft_rows'])} (max_len={max(x['total_len'] for x in sft_items)}), "
        f"DPO={len(dpo_items)}/{len(state['dpo_rows'])} (max_len={max(max(len(x['chosen_ids']), len(x['rejected_ids'])) for x in dpo_items)})",
        flush=True,
    )

    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    lora_cfg = LoraConfig(
        r=lora_r,
        lora_alpha=lora_alpha,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()

    print("\n=== STAGE 1: QLoRA SFT Training ===", flush=True)
    sft_history = train_sft(
        model=model,
        sft_items=sft_items,
        epochs=sft_epochs,
        grad_accum=grad_accum,
        lr=sft_lr,
        compute_dtype=compute_dtype,
        seed=state["seed"],
    )
    sft_dir = o_dir / "lora_sft"
    model.save_pretrained(sft_dir)
    tokenizer.save_pretrained(sft_dir)
    with tarfile.open(o_dir / "lora_sft.tar.gz", "w:gz") as tf:
        tf.add(sft_dir, arcname="lora_sft")
    torch.cuda.empty_cache()

    print("\n=== STAGE 1 EVAL: SFT LoRA Inference ===", flush=True)
    eval_sft = generate_heldout(
        model, tokenizer, state["heldout_rows"], tag="sft", batch_size=state["hw"]["gen_batch"]
    )
    save_jsonl(o_dir / "eval_sft.jsonl", eval_sft)
    torch.cuda.empty_cache()

    state.update({
        "model": model,
        "sft_items": sft_items,
        "dpo_items": dpo_items,
        "sft_history": sft_history,
        "sft_cfg": {"examples": len(sft_items), "epochs": sft_epochs, "lr": sft_lr, "grad_accum": grad_accum},
        "lora_cfg": {"r": lora_r, "alpha": lora_alpha, "dropout": 0.05},
        "eval_sft": eval_sft,
    })
    return state


def stage2_dpo(
    state: dict[str, Any],
    dpo_epochs: int = 2,
    dpo_lr: float = 5e-5,
    dpo_beta: float = 0.1,
    rpo_alpha: float = 0.1,
    grad_accum: int = 8,
) -> dict[str, Any]:
    """Run Stage 2 split-backward DPO from SFT LoRA, save lora_dpo.tar.gz + train_metrics.json, and eval."""
    import tarfile

    model = state["model"]
    tokenizer = state["tokenizer"]
    o_dir: Path = state["out_dir"]

    print("\n=== STAGE 2: QLoRA DPO Training ===", flush=True)
    dpo_history = train_dpo(
        model=model,
        dpo_items=state["dpo_items"],
        epochs=dpo_epochs,
        grad_accum=grad_accum,
        lr=dpo_lr,
        beta=dpo_beta,
        rpo_alpha=rpo_alpha,
        compute_dtype=state["compute_dtype"],
        seed=state["seed"],
    )
    dpo_dir = o_dir / "lora_dpo"
    model.save_pretrained(dpo_dir)
    tokenizer.save_pretrained(dpo_dir)
    with tarfile.open(o_dir / "lora_dpo.tar.gz", "w:gz") as tf:
        tf.add(dpo_dir, arcname="lora_dpo")
    torch.cuda.empty_cache()

    print("\n=== STAGE 2 EVAL: SFT+DPO LoRA Inference ===", flush=True)
    eval_dpo = generate_heldout(
        model, tokenizer, state["heldout_rows"], tag="dpo", batch_size=state["hw"]["gen_batch"]
    )
    save_jsonl(o_dir / "eval_dpo.jsonl", eval_dpo)

    summary = {
        "hardware": {k: v for k, v in state["hw"].items() if k != "compute_dtype"},
        "base_model": state["model_id"],
        "lora": state["lora_cfg"],
        "sft": {**state["sft_cfg"], "history": state["sft_history"]},
        "dpo": {
            "pairs": len(state["dpo_items"]),
            "epochs": dpo_epochs,
            "lr": dpo_lr,
            "beta": dpo_beta,
            "rpo_alpha": rpo_alpha,
            "grad_accum": grad_accum,
            "history": dpo_history,
        },
        "quick_json_valid": {
            "base": sum(1 for r in state["eval_base"] if r["valid_json_quick"]),
            "sft": sum(1 for r in state["eval_sft"] if r["valid_json_quick"]),
            "dpo": sum(1 for r in eval_dpo if r["valid_json_quick"]),
            "total": len(state["heldout_rows"]),
        },
        "total_wall_sec": round(time.time() - state["t_start"], 1),
    }
    (o_dir / "train_metrics.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print("\n=== TRAINING & EVAL COMPLETE ===", flush=True)
    print(json.dumps(summary, indent=2), flush=True)
    return summary


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", type=Path, default=Path("/content/data"))
    ap.add_argument("--out-dir", type=Path, default=Path("/content/out"))
    ap.add_argument("--model", type=str, default="")
    ap.add_argument("--sft-epochs", type=int, default=2)
    ap.add_argument("--dpo-epochs", type=int, default=2)
    ap.add_argument("--sft-lr", type=float, default=2e-4)
    ap.add_argument("--dpo-lr", type=float, default=5e-5)
    ap.add_argument("--dpo-beta", type=float, default=0.1)
    ap.add_argument("--rpo-alpha", type=float, default=0.1)
    ap.add_argument("--lora-r", type=int, default=16)
    ap.add_argument("--lora-alpha", type=int, default=32)
    ap.add_argument("--grad-accum", type=int, default=8)
    ap.add_argument("--max-sft-len", type=int, default=3200)
    ap.add_argument("--max-dpo-len", type=int, default=2300)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    t_start = time.time()
    set_seed(args.seed)
    hw = detect_gpu_and_defaults()
    model_id = args.model or hw["default_model"]
    compute_dtype = hw["compute_dtype"]

    print(f"=== Hardware: {hw['gpu_name']} ({hw['vram_gb']} GB, bf16={hw['bf16']}) ===", flush=True)
    print(f"=== Base model: {model_id} ===", flush=True)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    sft_rows = load_jsonl(args.data_dir / "sft_train.jsonl")
    dpo_rows = load_jsonl(args.data_dir / "dpo_train.jsonl")
    heldout_rows = load_jsonl(args.data_dir / "heldout_test.jsonl")
    print(f"Loaded SFT={len(sft_rows)}, DPO={len(dpo_rows)}, Heldout={len(heldout_rows)}", flush=True)

    model, tokenizer = load_base_4bit(model_id, compute_dtype)

    # 1) Baseline Zero-Shot Inference on Held-out Test Briefs
    print("\n=== STAGE 0: Zero-Shot Base Model Inference ===", flush=True)
    eval_base = generate_heldout(
        model, tokenizer, heldout_rows, tag="base", batch_size=hw["gen_batch"]
    )
    save_jsonl(args.out_dir / "eval_base.jsonl", eval_base)
    torch.cuda.empty_cache()

    # Tokenize SFT & DPO datasets cleanly
    sft_items = []
    for r in sft_rows:
        tok = tokenize_sft_example(tokenizer, r["messages"], args.max_sft_len)
        if tok is not None:
            sft_items.append(tok)
    dpo_items = []
    for r in dpo_rows:
        tok = tokenize_dpo_pair(tokenizer, r["prompt"], r["chosen"], r["rejected"], args.max_dpo_len)
        if tok is not None:
            dpo_items.append(tok)
    print(
        f"Tokenized SFT={len(sft_items)}/{len(sft_rows)} (max_len={max(x['total_len'] for x in sft_items)}), "
        f"DPO={len(dpo_items)}/{len(dpo_rows)} (max_len={max(max(len(x['chosen_ids']), len(x['rejected_ids'])) for x in dpo_items)})",
        flush=True,
    )

    # Prepare 4-bit model + attach QLoRA adapters across all linear attention + MLP projections
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    lora_cfg = LoraConfig(
        r=args.lora_r,
        lora_alpha=args.lora_alpha,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=[
            "q_proj", "k_proj", "v_proj", "o_proj",
            "gate_proj", "up_proj", "down_proj",
        ],
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()

    # 2) Stage 1: QLoRA SFT
    print("\n=== STAGE 1: QLoRA SFT Training ===", flush=True)
    sft_history = train_sft(
        model=model,
        sft_items=sft_items,
        epochs=args.sft_epochs,
        grad_accum=args.grad_accum,
        lr=args.sft_lr,
        compute_dtype=compute_dtype,
        seed=args.seed,
    )
    sft_dir = args.out_dir / "lora_sft"
    model.save_pretrained(sft_dir)
    tokenizer.save_pretrained(sft_dir)
    torch.cuda.empty_cache()

    print("\n=== STAGE 1 EVAL: SFT LoRA Inference ===", flush=True)
    eval_sft = generate_heldout(
        model, tokenizer, heldout_rows, tag="sft", batch_size=hw["gen_batch"]
    )
    save_jsonl(args.out_dir / "eval_sft.jsonl", eval_sft)
    torch.cuda.empty_cache()

    # 3) Stage 2: QLoRA DPO (from SFT checkpoint, with precomputed frozen SFT ref log-probs)
    print("\n=== STAGE 2: QLoRA DPO Training ===", flush=True)
    dpo_history = train_dpo(
        model=model,
        dpo_items=dpo_items,
        epochs=args.dpo_epochs,
        grad_accum=args.grad_accum,
        lr=args.dpo_lr,
        beta=args.dpo_beta,
        rpo_alpha=args.rpo_alpha,
        compute_dtype=compute_dtype,
        seed=args.seed,
    )
    dpo_dir = args.out_dir / "lora_dpo"
    model.save_pretrained(dpo_dir)
    tokenizer.save_pretrained(dpo_dir)
    torch.cuda.empty_cache()

    print("\n=== STAGE 2 EVAL: SFT+DPO LoRA Inference ===", flush=True)
    eval_dpo = generate_heldout(
        model, tokenizer, heldout_rows, tag="dpo", batch_size=hw["gen_batch"]
    )
    save_jsonl(args.out_dir / "eval_dpo.jsonl", eval_dpo)

    # Save training metrics summary
    summary = {
        "hardware": {k: v for k, v in hw.items() if k != "compute_dtype"},
        "base_model": model_id,
        "lora": {"r": args.lora_r, "alpha": args.lora_alpha, "dropout": 0.05},
        "sft": {
            "examples": len(sft_items),
            "epochs": args.sft_epochs,
            "lr": args.sft_lr,
            "grad_accum": args.grad_accum,
            "history": sft_history,
        },
        "dpo": {
            "pairs": len(dpo_items),
            "epochs": args.dpo_epochs,
            "lr": args.dpo_lr,
            "beta": args.dpo_beta,
            "rpo_alpha": args.rpo_alpha,
            "grad_accum": args.grad_accum,
            "history": dpo_history,
        },
        "quick_json_valid": {
            "base": sum(1 for r in eval_base if r["valid_json_quick"]),
            "sft": sum(1 for r in eval_sft if r["valid_json_quick"]),
            "dpo": sum(1 for r in eval_dpo if r["valid_json_quick"]),
            "total": len(heldout_rows),
        },
        "total_wall_sec": round(time.time() - t_start, 1),
    }
    (args.out_dir / "train_metrics.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    print("\n=== TRAINING & EVAL COMPLETE ===", flush=True)
    print(json.dumps(summary, indent=2), flush=True)

    del model
    gc.collect()
    torch.cuda.empty_cache()


if __name__ == "__main__":
    main()
