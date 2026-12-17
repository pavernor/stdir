#!/usr/bin/env python3
"""Zero-training proposer baselines on the 21 held-out briefs (review item R1).

The paper's Section 7.1 claim --- that routing compute to the Compositional Compiler +
Brief-Fit beats retraining a 7B model, and that it "transfers directly to any
OpenAI-compatible frontier LLM" --- was asserted without ever running a frontier or
base-model arm. This script closes that gap with the cheapest possible experiment:
the *same* 21 zero-leakage briefs, the *same* system prompt as `v3.1` SFT, and the
*same* sampling protocol (K=4, T=0.7, plus one greedy T=0 sample per brief), but a
proposer with zero task training.

Arms are pluggable through `--api-base/--api-model`; two are meaningful:
  * a base instruct model (e.g. Qwen2.5-7B-Instruct served by vLLM/Ollama) --- the
    zero-shot counterpart of the paper's `base_7b` row;
  * a frontier hosted model (any OpenAI-compatible endpoint).

Outputs are written in the exact shape the existing CPU evaluator consumes:
  <out>/greedy.jsonl   {"domain", "raw_output"}            (T=0)
  <out>/samples.jsonl  {"domain", "k", "raw_output", "error"?}  (K samples, T=0.7)
so `eval_zero_shot_baseline.ts` can build Table 6 columns without any rendering.

Usage:
  python3 experiments/design-lora-03/zero_shot_baseline.py \
    --api-base https://api.z.ai/api/paas/v4 --api-model glm-4.5-flash \
    --api-key "$ZAI_KEY" --samples 4 --temperature 0.7 --concurrency 4 \
    --out experiments/design-lora-03/results_v31/zeroshot_glm45flash
"""
from __future__ import annotations

import argparse
import concurrent.futures as futures
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HELDOUT = ROOT / "experiments" / "design-lora-03" / "data_v31" / "heldout_test.jsonl"


def system_prompt() -> str:
    """Import the *same* SYSTEM_BRIEF text the v3.1 SFT rows were generated under."""
    src = (ROOT / "scripts" / "design-generate.py").read_text(encoding="utf-8")
    m = re.search(r"SYSTEM_BRIEF = \(\n(.*?)\n\)\n", src, re.S)
    if not m:
        raise SystemExit("could not locate SYSTEM_BRIEF in scripts/design-generate.py")
    joined = "".join(re.findall(r'"((?:[^"\\]|\\.)*)"', m.group(1)))
    return joined.encode("utf-8").decode("unicode_escape")


def call(api_base: str, api_model: str, api_key: str, system: str, user: str,
         temperature: float, max_tokens: int, timeout: int, disable_thinking: bool) -> str:
    base = api_base.rstrip("/")
    endpoint = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
    headers = {"Content-Type": "application/json"}
    if api_key.strip():
        headers["Authorization"] = f"Bearer {api_key.strip()}"
    body = {
        "model": api_model,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "temperature": temperature,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
    }
    if disable_thinking:
        # Reasoning models spend the whole completion budget on hidden reasoning and
        # return an empty `content`; the baseline needs the JSON, not the monologue.
        body["thinking"] = {"type": "disabled"}
    req = urllib.request.Request(endpoint, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    msg = (data.get("choices") or [{}])[0].get("message") or {}
    return (msg.get("content") or "").strip()


def json_object(text: str) -> dict | None:
    for candidate in (text, *re.findall(r"```(?:json)?\s*([\s\S]*?)```", text)):
        try:
            return json.loads(candidate)
        except Exception:
            pass
    m = re.search(r"\{[\s\S]*\}", text)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except Exception:
        return None


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--api-base", required=True)
    ap.add_argument("--api-model", required=True)
    ap.add_argument("--api-key", default=os.environ.get("DESIGN_API_KEY", ""))
    ap.add_argument("--samples", type=int, default=4)
    ap.add_argument("--temperature", type=float, default=0.7)
    ap.add_argument("--max-tokens", type=int, default=4000)
    ap.add_argument("--timeout", type=int, default=420)
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--retries", type=int, default=2)
    ap.add_argument("--disable-thinking", action="store_true")
    ap.add_argument("--limit", type=int, default=0, help="Smoke-test on the first N briefs only")
    ap.add_argument("--resume", action="store_true", help="Keep successful candidates already on disk")
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    heldout = [json.loads(line) for line in HELDOUT.read_text(encoding="utf-8").splitlines() if line.strip()]
    heldout.sort(key=lambda r: r["domain"])
    if args.limit:
        heldout = heldout[: args.limit]
    system = system_prompt()
    print(f"[zero-shot] arm={args.api_model} briefs={len(heldout)} K={args.samples} T={args.temperature}", flush=True)

    # (domain, kind, k, temperature) — one greedy anchor plus K sampled candidates per brief.
    done: set[tuple[str, str, int]] = set()
    if args.resume:
        for name in ("greedy.jsonl", "samples.jsonl"):
            f = args.out / name
            if not f.exists():
                continue
            for line in f.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                r = json.loads(line)
                if not r.get("error") and r.get("raw_output"):
                    done.add((r["domain"], "greedy" if name == "greedy.jsonl" else "sample", int(r.get("k", 0))))
        if done:
            print(f"[zero-shot] resume: {len(done)} candidate(s) already on disk", flush=True)
    jobs = []
    for row in heldout:
        if (row["domain"], "greedy", 0) not in done:
            jobs.append((row["domain"], "greedy", 0, 0.0))
        for k in range(args.samples):
            if (row["domain"], "sample", k) not in done:
                jobs.append((row["domain"], "sample", k, args.temperature))
    briefs = {row["domain"]: row["brief"] for row in heldout}

    def run(job):
        domain, kind, k, temp = job
        last_err = ""
        for attempt in range(args.retries + 1):
            t0 = time.monotonic()
            try:
                raw = call(args.api_base, args.api_model, args.api_key, system, briefs[domain],
                           temp, args.max_tokens, args.timeout, args.disable_thinking)
                obj = json_object(raw)
                if obj is None:
                    raise RuntimeError("unparseable JSON")
                return {"domain": domain, "kind": kind, "k": k, "raw_output": json.dumps(obj, ensure_ascii=False),
                        "elapsedS": round(time.monotonic() - t0, 1), "attempt": attempt}
            except Exception as exc:  # noqa: BLE001 - the arm must record, not crash
                last_err = f"{type(exc).__name__}: {exc}"[:300]
                if any(t in last_err for t in ("Insufficient balance", "Access to model denied")):
                    break
                # Hosted endpoints rate-limit aggressively under parallel sampling; back off hard
                # on 429 instead of burning the retry budget in 1.5 s steps.
                delay = 20.0 * (attempt + 1) if "429" in last_err else 2.0 * (attempt + 1)
                if attempt < args.retries:
                    time.sleep(delay)
        return {"domain": domain, "kind": kind, "k": k, "raw_output": "", "error": last_err}

    results = []

    def persist(res: dict) -> None:
        """Append immediately: a long 429 backoff or a killed run must not discard finished work."""
        if res.get("error") or not res.get("raw_output"):
            return
        name = "greedy.jsonl" if res["kind"] == "greedy" else "samples.jsonl"
        payload = (
            {"domain": res["domain"], "raw_output": res["raw_output"]}
            if name == "greedy.jsonl"
            else res
        )
        with open(args.out / name, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(payload) + "\n")

    with futures.ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as pool:
        for i, res in enumerate(pool.map(run, jobs), 1):
            results.append(res)
            persist(res)
            flag = "ERR" if res.get("error") else "ok"
            print(f"  [{i}/{len(jobs)}] {res['domain']:<26} {res['kind']}{res['k']} {flag}", flush=True)

    # Merge with anything already on disk so --resume accumulates instead of truncating.
    def merge(name: str, fresh: list[dict]) -> list[dict]:
        f = args.out / name
        old = []
        if f.exists():
            old = [json.loads(l) for l in f.read_text(encoding="utf-8").splitlines() if l.strip()]
        key = (lambda r: (r["domain"], int(r.get("k", 0)))) if name == "samples.jsonl" else (lambda r: (r["domain"], 0))
        by_key = {key(r): r for r in old}
        for r in fresh:
            if not r.get("error") or key(r) not in by_key:
                by_key[key(r)] = r
        return [by_key[k] for k in sorted(by_key)]

    greedy = merge("greedy.jsonl", [r for r in results if r["kind"] == "greedy"])
    samples = merge("samples.jsonl", [r for r in results if r["kind"] == "sample"])
    (args.out / "greedy.jsonl").write_text(
        "\n".join(json.dumps({"domain": r["domain"], "raw_output": r.get("raw_output", "")}) for r in greedy) + "\n",
        encoding="utf-8")
    (args.out / "samples.jsonl").write_text("\n".join(json.dumps(r) for r in samples) + "\n", encoding="utf-8")
    meta = {
        "arm": args.api_model,
        "apiBase": args.api_base,
        "samples": args.samples,
        "temperature": args.temperature,
        "briefs": len(heldout),
        "greedyFailures": sum(1 for r in greedy if r.get("error")),
        "sampleFailures": sum(1 for r in samples if r.get("error")),
        "errors": sorted({r["error"].split(":")[0] for r in results if r.get("error")}),
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    (args.out / "meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(meta, indent=2), flush=True)


if __name__ == "__main__":
    main()
