#!/usr/bin/env python3
"""
Design-Intent v3 (`Qwen/Qwen2.5-7B-Instruct` 4-bit BF16 QLoRA) Anti-Goodhart Training Engine
for PC-B (NVIDIA GeForce RTX 5080 16GB Blackwell, CC 12.0).

Coexists safely with other GPU workloads on PC-B:
  - Strictly uses `E:\\alvn-design\\v3` (never touches `C:` or v2 adapters in `E:\\alvn-design\\out`).
  - Hard-caps per-process VRAM at 72% (~11.7 GB) + chunked lm_head (256-tok) + PagedAdamW8bit (r=8).
  - Stages:
      `all_offline`: Stage 1 SFT v3 (244 diverse examples x 2 ep) + heldout eval ->
                     Stage 2 Offline Anti-Goodhart v3 DPO (402 pairs incl. Variant 3 RLHF-collapse
                     negatives & Variant 4 upgrade negatives, 1 ep) + heldout eval ->
                     Stage 3 Online Rollouts (36 diverse train briefs x K=4 = 144 rollouts at T=0.80).
      `dpo_online`:  Stage 4 Anti-Goodhart Online DPO from `lora_dpo_offline_v3_7b` using
                     instant-scroll + 8-Gate QA + bounded Anti-Goodhart reward pairs
                     (stronger KL anchor beta=0.15 + rpo_alpha=0.25 + lr=2e-5 to prevent collapse!)
                     -> final `lora_v3_7b/` + heldout eval.
"""

from __future__ import annotations

import argparse
import gc
import json
import math
import random
import time
from pathlib import Path
from typing import Any

import torch
import torch.nn.functional as F
from bitsandbytes.optim import PagedAdamW8bit
from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, get_cosine_schedule_with_warmup

DEFAULT_MODEL = "Qwen/Qwen2.5-7B-Instruct"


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
    kwargs: dict[str, Any] = {
        "quantization_config": bnb_cfg,
        "device_map": {"": 0},
        "low_cpu_mem_usage": True,
        "attn_implementation": "sdpa",
    }
    if int(_tf.__version__.split(".")[0]) >= 5:
        kwargs["dtype"] = compute_dtype
        kwargs["use_kernels"] = False
    else:
        kwargs["torch_dtype"] = compute_dtype

    model = AutoModelForCausalLM.from_pretrained(model_id, **kwargs)
    model.config.use_cache = False
    if hasattr(model, "generation_config") and model.generation_config is not None:
        model.generation_config.temperature = None
        model.generation_config.top_p = None
        model.generation_config.top_k = None
    return model, tokenizer


def tokenize_sft(tokenizer, messages: list[dict[str, str]], max_len: int) -> dict[str, Any] | None:
    prompt_text = tokenizer.apply_chat_template(messages[:-1], tokenize=False, add_generation_prompt=True)
    full_text = tokenizer.apply_chat_template(messages, tokenize=False, add_generation_prompt=False)
    p_ids = tokenizer.encode(prompt_text, add_special_tokens=False)
    f_ids = tokenizer.encode(full_text, add_special_tokens=False)
    if len(f_ids) > max_len or len(f_ids) <= len(p_ids):
        return None
    return {
        "input_ids": torch.tensor(f_ids, dtype=torch.long),
        "prompt_len": len(p_ids),
        "total_len": len(f_ids),
    }


def tokenize_dpo(
    tokenizer,
    prompt_msgs: list[dict[str, str]],
    chosen_msgs: list[dict[str, str]],
    rejected_msgs: list[dict[str, str]],
    max_len: int,
) -> dict[str, Any] | None:
    p_text = tokenizer.apply_chat_template(prompt_msgs, tokenize=False, add_generation_prompt=True)
    c_text = tokenizer.apply_chat_template(prompt_msgs + chosen_msgs, tokenize=False, add_generation_prompt=False)
    r_text = tokenizer.apply_chat_template(prompt_msgs + rejected_msgs, tokenize=False, add_generation_prompt=False)
    p_ids = tokenizer.encode(p_text, add_special_tokens=False)
    c_ids = tokenizer.encode(c_text, add_special_tokens=False)
    r_ids = tokenizer.encode(r_text, add_special_tokens=False)
    if len(c_ids) > max_len or len(r_ids) > max_len or len(c_ids) <= len(p_ids) or len(r_ids) <= len(p_ids):
        return None
    return {
        "prompt_len": len(p_ids),
        "chosen_ids": torch.tensor(c_ids, dtype=torch.long),
        "rejected_ids": torch.tensor(r_ids, dtype=torch.long),
    }


def _chunk_nll_sum(lm_head, h_chunk: torch.Tensor, t_chunk: torch.Tensor) -> torch.Tensor:
    logits = lm_head(h_chunk).float()
    return F.cross_entropy(logits.reshape(-1, logits.size(-1)), t_chunk.reshape(-1), reduction="sum")


def seq_response_logprob(
    model,
    input_ids_1d: torch.Tensor,
    prompt_len: int,
    device: torch.device,
) -> tuple[torch.Tensor, torch.Tensor]:
    inp = input_ids_1d.unsqueeze(0).to(device)
    resp_targets = inp[:, prompt_len:]
    resp_len = int(resp_targets.shape[1])

    inner = model.base_model.model if hasattr(model, "base_model") and hasattr(model.base_model, "model") else model
    backbone = inner.model
    lm_head = inner.lm_head

    hidden = backbone(input_ids=inp, use_cache=False).last_hidden_state
    resp_hidden = hidden[:, prompt_len - 1 : -1, :]

    chunk_size = 128
    total_nll = torch.zeros((), device=device, dtype=torch.float32)
    use_ckpt = torch.is_grad_enabled() and resp_hidden.requires_grad
    for s in range(0, resp_len, chunk_size):
        h_c = resp_hidden[:, s : s + chunk_size, :]
        t_c = resp_targets[:, s : s + chunk_size]
        if use_ckpt:
            c_nll = torch.utils.checkpoint.checkpoint(_chunk_nll_sum, lm_head, h_c, t_c, use_reentrant=False)
        else:
            c_nll = _chunk_nll_sum(lm_head, h_c, t_c)
        total_nll = total_nll + c_nll

    summed_logp = -total_nll
    mean_nll = total_nll / max(1, resp_len)
    return summed_logp, mean_nll


def quick_valid_json(text: str) -> bool:
    try:
        s = text.strip()
        if "```" in s:
            for p in s.split("```"):
                p2 = p.strip()
                if p2.startswith("json"):
                    p2 = p2[4:].strip()
                if p2.startswith("{"):
                    s = p2
                    break
        obj = json.loads(s[s.find("{") : s.rfind("}") + 1])
        return (
            isinstance(obj, dict)
            and obj.get("version") == "design-intent/1.0"
            and isinstance(obj.get("theme"), dict)
            and isinstance(obj.get("kinetics"), dict)
            and bool(obj["kinetics"].get("paradigm"))
        )
    except Exception:
        return False


@torch.inference_mode()
def generate_batch(
    model,
    tokenizer,
    rows: list[dict[str, Any]],
    tag: str,
    batch_size: int = 7,
    max_new_tokens: int = 1600,
    temperature: float = 0.0,
    num_samples: int = 1,
) -> list[dict[str, Any]]:
    model.eval()
    prev_cache = model.config.use_cache
    model.config.use_cache = True
    prev_pad = tokenizer.padding_side
    tokenizer.padding_side = "left"

    expanded: list[tuple[dict[str, Any], int, str]] = []
    for r in rows:
        msgs = [{"role": "system", "content": r["system"]}, {"role": "user", "content": r["brief"]}]
        pt = tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
        for k in range(num_samples):
            expanded.append((r, k, pt))

    out_rows: list[dict[str, Any]] = []
    t0 = time.time()
    n_ok = 0

    for i in range(0, len(expanded), batch_size):
        chunk = expanded[i : i + batch_size]
        enc = tokenizer([c[2] for c in chunk], return_tensors="pt", padding=True, truncation=False).to(model.device)
        in_len = enc["input_ids"].shape[1]

        gen_kwargs: dict[str, Any] = {
            "max_new_tokens": max_new_tokens,
            "pad_token_id": tokenizer.pad_token_id,
            "eos_token_id": tokenizer.eos_token_id,
        }
        if temperature > 0.0:
            gen_kwargs.update({"do_sample": True, "temperature": temperature, "top_p": 0.92})
        else:
            gen_kwargs["do_sample"] = False

        gen = model.generate(**enc, **gen_kwargs)
        for j, (r, k, _) in enumerate(chunk):
            txt = tokenizer.decode(gen[j, in_len:], skip_special_tokens=True).strip()
            ok = quick_valid_json(txt)
            if ok:
                n_ok += 1
            out_rows.append({
                "tag": tag,
                "domain": r["domain"],
                "sample_idx": k,
                "url": r.get("url", ""),
                "title": r.get("title", ""),
                "valid_json_quick": ok,
                "output_chars": len(txt),
                "raw_output": txt,
            })
        done = min(i + batch_size, len(expanded))
        print(f"[{tag}] generated {done}/{len(expanded)} ({time.time() - t0:.1f}s, quick_valid={n_ok}/{done})", flush=True)

    tokenizer.padding_side = prev_pad
    model.config.use_cache = prev_cache
    torch.cuda.empty_cache()
    return out_rows


def train_sft(
    model,
    sft_items: list[dict[str, Any]],
    epochs: int,
    grad_accum: int,
    lr: float,
    compute_dtype: torch.dtype,
    seed: int,
) -> list[dict[str, float]]:
    model.train()
    model.config.use_cache = False
    optimizer = PagedAdamW8bit([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.01)
    total_steps = math.ceil(len(sft_items) / grad_accum) * epochs
    scheduler = get_cosine_schedule_with_warmup(optimizer, max(2, int(0.08 * total_steps)), total_steps)
    device = model.device
    history: list[dict[str, float]] = []
    rng = random.Random(seed)

    for ep in range(1, epochs + 1):
        t0 = time.time()
        order = list(range(len(sft_items)))
        rng.shuffle(order)
        ep_loss = 0.0
        optimizer.zero_grad(set_to_none=True)

        for step_idx, idx in enumerate(order, start=1):
            it = sft_items[idx]
            with torch.amp.autocast("cuda", dtype=compute_dtype):
                _, mean_nll = seq_response_logprob(model, it["input_ids"], it["prompt_len"], device)
                loss = mean_nll / grad_accum
            ep_loss += float(mean_nll.detach().cpu())
            loss.backward()
            del mean_nll, loss
            torch.cuda.empty_cache()

            if step_idx % grad_accum == 0 or step_idx == len(order):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad(set_to_none=True)
                torch.cuda.empty_cache()

            if step_idx % 60 == 0:
                print(
                    f"  [SFT-V3] ep {ep} step {step_idx}/{len(order)}: avg_loss={ep_loss/step_idx:.4f}, "
                    f"alloc={torch.cuda.memory_allocated()/1024**3:.2f}GB, elapsed={time.time()-t0:.1f}s",
                    flush=True,
                )

        vram_gb = torch.cuda.max_memory_allocated() / (1024 ** 3)
        rec = {
            "epoch": ep,
            "sft_loss": round(ep_loss / max(1, len(order)), 4),
            "lr": round(scheduler.get_last_lr()[0], 7),
            "peak_vram_gb": round(vram_gb, 2),
            "sec": round(time.time() - t0, 1),
        }
        history.append(rec)
        print(f"[SFT-V3] epoch {ep}/{epochs}: loss={rec['sft_loss']:.4f}, vram={rec['peak_vram_gb']}GB, time={rec['sec']}s", flush=True)
    torch.cuda.empty_cache()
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
    label: str = "DPO-V3",
) -> list[dict[str, float]]:
    device = model.device
    for m in model.modules():
        if hasattr(m, "lora_dropout"):
            for k in list(m.lora_dropout.keys()):
                if hasattr(m.lora_dropout[k], "p"):
                    m.lora_dropout[k].p = 0.0

    print(f"[{label}] precomputing reference log-probs for {len(dpo_items)} pairs...", flush=True)
    t_ref = time.time()
    model.eval()
    model.config.use_cache = False
    ref_cache: list[tuple[float, float]] = []
    with torch.inference_mode(), torch.amp.autocast("cuda", dtype=compute_dtype):
        for it in dpo_items:
            c_lp, _ = seq_response_logprob(model, it["chosen_ids"], it["prompt_len"], device)
            r_lp, _ = seq_response_logprob(model, it["rejected_ids"], it["prompt_len"], device)
            ref_cache.append((float(c_lp.cpu()), float(r_lp.cpu())))
    print(f"[{label}] precomputed {len(ref_cache)} ref pairs in {time.time() - t_ref:.1f}s", flush=True)

    model.train()
    optimizer = PagedAdamW8bit([p for p in model.parameters() if p.requires_grad], lr=lr, weight_decay=0.01)
    total_steps = math.ceil(len(dpo_items) / grad_accum) * epochs
    scheduler = get_cosine_schedule_with_warmup(optimizer, max(2, int(0.1 * total_steps)), total_steps)
    history: list[dict[str, float]] = []
    rng = random.Random(seed + 77)

    for ep in range(1, epochs + 1):
        t0 = time.time()
        order = list(range(len(dpo_items)))
        rng.shuffle(order)
        ep_loss = ep_dpo = ep_margin = ep_acc = 0.0
        optimizer.zero_grad(set_to_none=True)

        for step_idx, idx in enumerate(order, start=1):
            it = dpo_items[idx]
            ref_c, ref_r = ref_cache[idx]

            with torch.no_grad(), torch.amp.autocast("cuda", dtype=compute_dtype):
                pi_r_val_t, _ = seq_response_logprob(model, it["rejected_ids"], it["prompt_len"], device)
                pi_r_val = float(pi_r_val_t.cpu())

            with torch.amp.autocast("cuda", dtype=compute_dtype):
                pi_c, chosen_nll = seq_response_logprob(model, it["chosen_ids"], it["prompt_len"], device)
                pi_c_val = float(pi_c.detach().cpu())
                margin_val = beta * ((pi_c_val - ref_c) - (pi_r_val - ref_r))
                clamped_m = max(-40.0, min(40.0, margin_val))
                sig_neg = 1.0 / (1.0 + math.exp(clamped_m))
                dpo_val = math.log1p(math.exp(-clamped_m))
                loss_c = ((-beta * sig_neg) * pi_c + rpo_alpha * chosen_nll) / grad_accum

            ep_loss += dpo_val + rpo_alpha * float(chosen_nll.detach().cpu())
            ep_dpo += dpo_val
            ep_margin += margin_val
            ep_acc += 1.0 if margin_val > 0.0 else 0.0
            loss_c.backward()
            del pi_c, chosen_nll, loss_c
            torch.cuda.empty_cache()

            with torch.amp.autocast("cuda", dtype=compute_dtype):
                pi_r, _ = seq_response_logprob(model, it["rejected_ids"], it["prompt_len"], device)
                loss_r = ((+beta * sig_neg) * pi_r) / grad_accum
            loss_r.backward()
            del pi_r, loss_r
            torch.cuda.empty_cache()

            if step_idx % grad_accum == 0 or step_idx == len(order):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad(set_to_none=True)
                torch.cuda.empty_cache()

            if step_idx % 60 == 0:
                print(
                    f"  [{label}] ep {ep} step {step_idx}/{len(order)}: dpo_loss={ep_dpo/step_idx:.4f}, "
                    f"acc={ep_acc/step_idx*100:.1f}%, elapsed={time.time()-t0:.1f}s",
                    flush=True,
                )

        n = max(1, len(order))
        vram_gb = torch.cuda.max_memory_allocated() / (1024 ** 3)
        rec = {
            "epoch": ep,
            "total_loss": round(ep_loss / n, 4),
            "dpo_loss": round(ep_dpo / n, 4),
            "reward_margin": round(ep_margin / n, 4),
            "reward_accuracy": round(ep_acc / n, 4),
            "peak_vram_gb": round(vram_gb, 2),
            "sec": round(time.time() - t0, 1),
        }
        history.append(rec)
        print(
            f"[{label}] epoch {ep}/{epochs}: dpo_loss={rec['dpo_loss']:.4f}, margin={rec['reward_margin']:+.2f}, "
            f"acc={rec['reward_accuracy']*100:.1f}%, vram={rec['peak_vram_gb']}GB, time={rec['sec']}s",
            flush=True,
        )
    torch.cuda.empty_cache()
    return history


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--stage", choices=["all_offline", "dpo_online"], required=True)
    ap.add_argument("--data-dir", type=Path, required=True)
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--model", type=str, default=DEFAULT_MODEL)
    ap.add_argument("--sft-epochs", type=int, default=2)
    ap.add_argument("--dpo-epochs", type=int, default=1)
    ap.add_argument("--online-dpo-epochs", type=int, default=1)
    ap.add_argument("--rollout-briefs", type=int, default=36)
    ap.add_argument("--rollout-k", type=int, default=4)
    ap.add_argument("--skip-rollouts", action="store_true", help="Skip Stage 3 rollouts (fast Offline Anti-Goodhart v3.1 path)")
    ap.add_argument("--gen-batch", type=int, default=7)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()

    t0 = time.time()
    set_seed(args.seed)
    assert torch.cuda.is_available(), "CUDA GPU required"
    p = torch.cuda.get_device_properties(0)
    # Coexist safely with other PC-B workloads (~1.8 GB) -> cap at 76% (~12.1 GB), chunk_size=128 keeps peak ~9.8 GB!
    torch.cuda.set_per_process_memory_fraction(0.76, device=0)
    bf16 = (p.major >= 8) and torch.cuda.is_bf16_supported()
    dtype = torch.bfloat16 if bf16 else torch.float16
    print(f"=== GPU: {p.name} (CC {p.major}.{p.minor}, {p.total_memory/1024**3:.2f}GB, bf16={bf16}, vram_cap=76%, lm_chunk=128) ===", flush=True)
    print(f"=== Model: {args.model} | Stage: {args.stage} (v3 Anti-Goodhart) ===", flush=True)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    heldout = load_jsonl(args.data_dir / "heldout_test.jsonl")

    if args.stage == "all_offline":
        sft_rows = load_jsonl(args.data_dir / "sft_train.jsonl")
        dpo_rows = load_jsonl(args.data_dir / "dpo_train.jsonl")
        model, tokenizer = load_base_4bit(args.model, dtype)

        sft_items = [t for r in sft_rows if (t := tokenize_sft(tokenizer, r["messages"], 2450)) is not None]
        dpo_items = [t for r in dpo_rows if (t := tokenize_dpo(tokenizer, r["prompt"], r["chosen"], r["rejected"], 2300)) is not None]
        print(f"Tokenized v3 SFT={len(sft_items)}/{len(sft_rows)}, DPO={len(dpo_items)}/{len(dpo_rows)}", flush=True)

        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
        lora_cfg = LoraConfig(
            r=8, lora_alpha=16, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
            target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        )
        model = get_peft_model(model, lora_cfg)
        model.print_trainable_parameters()

        # Stage 1: QLoRA SFT v3
        print("\n=== STAGE 1: QLoRA SFT v3 7B ===", flush=True)
        sft_hist = train_sft(model, sft_items, args.sft_epochs, grad_accum=8, lr=2e-4, compute_dtype=dtype, seed=args.seed)
        sft_dir = args.out_dir / "lora_sft_v3_7b"
        model.save_pretrained(sft_dir)
        tokenizer.save_pretrained(sft_dir)

        print("\n=== STAGE 1 EVAL: SFT v3 7B ===", flush=True)
        eval_sft = generate_batch(model, tokenizer, heldout, "v3_sft_7b", batch_size=args.gen_batch)
        save_jsonl(args.out_dir / "eval_v3_sft_7b.jsonl", eval_sft)

        # Stage 2: Offline Anti-Goodhart v3 DPO (rejects SaaS + hallucinated fonts + RLHF collapse!)
        print("\n=== STAGE 2: Offline Anti-Goodhart v3 DPO 7B ===", flush=True)
        dpo_hist = train_dpo(
            model, dpo_items, args.dpo_epochs, grad_accum=8, lr=4.5e-5, beta=0.12, rpo_alpha=0.15,
            compute_dtype=dtype, seed=args.seed, label="DPO-OFFLINE-V3",
        )
        off_dir = args.out_dir / "lora_dpo_offline_v3_7b"
        model.save_pretrained(off_dir)
        tokenizer.save_pretrained(off_dir)

        print("\n=== STAGE 2 EVAL: Offline Anti-Goodhart v3 DPO 7B ===", flush=True)
        eval_off = generate_batch(model, tokenizer, heldout, "v3_dpo_offline_7b", batch_size=args.gen_batch)
        save_jsonl(args.out_dir / "eval_v3_dpo_offline_7b.jsonl", eval_off)

        eval_upg: list[dict[str, Any]] = []
        upg_test_path = args.data_dir / "heldout_upgrade_test.jsonl"
        if upg_test_path.exists():
            heldout_upg = load_jsonl(upg_test_path)
            print(f"\n=== STAGE 2 UPGRADE EVAL: Offline Anti-Goodhart v3 DPO 7B ({len(heldout_upg)} domains) ===", flush=True)
            eval_upg = generate_batch(model, tokenizer, heldout_upg, "v3_dpo_offline_upgrade_7b", batch_size=args.gen_batch)
            save_jsonl(args.out_dir / "eval_v3_dpo_offline_upgrade_7b.jsonl", eval_upg)

        rollouts: list[dict[str, Any]] = []
        if not args.skip_rollouts:
            # Stage 3: Stratified Online Rollouts (18 real domains + 18 studio seeds x K=4 = 144 rollouts at T=0.80)
            print(f"\n=== STAGE 3: Online Candidate Rollouts ({args.rollout_briefs} briefs x K={args.rollout_k}) ===", flush=True)
            real_briefs = [r for r in sft_rows if r["task"] == "brief_to_blueprint" and not r["domain"].startswith("curated-seed-")]
            seed_briefs = [r for r in sft_rows if r["task"] == "brief_to_blueprint" and r["domain"].startswith("curated-seed-")]
            rng = random.Random(args.seed + 10)
            rng.shuffle(real_briefs)
            rng.shuffle(seed_briefs)
            half = args.rollout_briefs // 2
            chosen_briefs = real_briefs[:half] + seed_briefs[: args.rollout_briefs - half]
            rollout_src = [
                {
                    "domain": r["domain"],
                    "system": r["messages"][0]["content"],
                    "brief": r["messages"][1]["content"],
                    "title": r["domain"],
                }
                for r in chosen_briefs
            ]
            rollouts = generate_batch(
                model, tokenizer, rollout_src, "rollout_v3_7b",
                batch_size=args.gen_batch, max_new_tokens=1600, temperature=0.80, num_samples=args.rollout_k,
            )
            save_jsonl(args.out_dir / "online_rollouts_v3.jsonl", rollouts)

        metrics = {
            "gpu": p.name,
            "base_model": args.model,
            "sft_tokenized": len(sft_items),
            "dpo_tokenized": len(dpo_items),
            "sft_history": sft_hist,
            "dpo_offline_history": dpo_hist,
            "quick_valid": {
                "v3_sft_7b": sum(1 for r in eval_sft if r["valid_json_quick"]),
                "v3_dpo_offline_7b": sum(1 for r in eval_off if r["valid_json_quick"]),
                "v3_dpo_offline_upgrade_7b": sum(1 for r in eval_upg if r["valid_json_quick"]),
                "rollouts_valid": sum(1 for r in rollouts if r["valid_json_quick"]),
                "rollouts_total": len(rollouts),
                "total_heldout": len(heldout),
            },
            "offline_wall_sec": round(time.time() - t0, 1),
        }
        (args.out_dir / "metrics_offline_v3.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        print("\n=== V3 ALL_OFFLINE COMPLETE ===", flush=True)
        print(json.dumps(metrics, indent=2), flush=True)

    elif args.stage == "dpo_online":
        online_rows = load_jsonl(args.data_dir / "online_dpo_pairs_v3.jsonl")
        off_dir = args.out_dir / "lora_dpo_offline_v3_7b"
        assert (off_dir / "adapter_config.json").exists(), f"Missing {off_dir}"
        model, tokenizer = load_base_4bit(args.model, dtype)
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
        model = PeftModel.from_pretrained(model, str(off_dir), is_trainable=True)
        model.print_trainable_parameters()

        on_items = [t for r in online_rows if (t := tokenize_dpo(tokenizer, r["prompt"], r["chosen"], r["rejected"], 2800)) is not None]
        print(f"Tokenized Online DPO v3 pairs={len(on_items)}/{len(online_rows)}", flush=True)

        # Stronger KL anchor (beta=0.15) + NLL anchor (rpo_alpha=0.25) + gentler lr=2e-5 prevents RLHF style collapse!
        on_hist = train_dpo(
            model, on_items, args.online_dpo_epochs, grad_accum=4, lr=2e-5, beta=0.15, rpo_alpha=0.25,
            compute_dtype=dtype, seed=args.seed + 5, label="DPO-ONLINE-V3",
        )
        final_dir = args.out_dir / "lora_v3_7b"
        model.save_pretrained(final_dir)
        tokenizer.save_pretrained(final_dir)

        print("\n=== STAGE 4 EVAL: Anti-Goodhart Online DPO v3 7B ===", flush=True)
        eval_on = generate_batch(model, tokenizer, heldout, "v3_dpo_online_7b", batch_size=args.gen_batch)
        save_jsonl(args.out_dir / "eval_v3_dpo_online_7b.jsonl", eval_on)

        metrics = {
            "dpo_online_pairs": len(on_items),
            "dpo_online_history": on_hist,
            "quick_valid_online_v3_7b": sum(1 for r in eval_on if r["valid_json_quick"]),
            "total_heldout": len(heldout),
            "online_wall_sec": round(time.time() - t0, 1),
        }
        (args.out_dir / "metrics_online_v3.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        print("\n=== V3 DPO_ONLINE COMPLETE ===", flush=True)
        print(json.dumps(metrics, indent=2), flush=True)

    gc.collect()
    torch.cuda.empty_cache()


if __name__ == "__main__":
    main()
