#!/usr/bin/env python3
"""
Fast Design-Intent Inference HTTP Server for PC-B (RTX 5080 16GB).

Supports two backends over Tailscale (`0.0.0.0:8787`):
  1. `--gguf <model.gguf>` (RECOMMENDED — ~138 tok/s on RTX 5080, ~2s startup, 4 parallel slots):
     Spawns local `llama-server.exe` (`-ngl 99 -fa on -np 4`) and exposes:
       - `GET  /health`               (server metadata & backend status)
       - `POST /generate`             (concurrent `/generate` API for `design-generate.py --remote`)
       - `POST /v1/chat/completions`  (OpenAI-compatible proxy for `--api-base http://...:8787/v1`)
       - `GET  /v1/models`
  2. `--adapter <lora_dir>` (PyTorch + PEFT + bitsandbytes 4-bit NF4 fallback).

Usage on PC-B (GGUF fast path):
  E:\\alvn-design\\venv\\Scripts\\python.exe E:\\alvn-design\\scripts\\design-server-pcb.py \
      --gguf E:\\alvn-design\\v31\\out\\design-intent-v31-7b-q6_k.gguf \
      --llama-server E:\\alvn-design\\llama\\llama-server.exe \
      --parallel 4 --port 8787
"""

from __future__ import annotations

import argparse
import atexit
import json
import subprocess
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

LOCK = threading.Lock()
MODEL = None
TOKENIZER = None
META: dict[str, Any] = {}
LLAMA_URL: str | None = None
LLAMA_PROC: subprocess.Popen[bytes] | None = None


def _detect_gpu_name() -> str:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            text=True,
            timeout=5,
        ).strip()
        if out:
            return out.splitlines()[0].strip()
    except Exception:
        pass
    return "CUDA GPU"


def _stop_llama() -> None:
    global LLAMA_PROC
    if LLAMA_PROC is not None and LLAMA_PROC.poll() is None:
        try:
            LLAMA_PROC.terminate()
            LLAMA_PROC.wait(timeout=5)
        except Exception:
            try:
                LLAMA_PROC.kill()
            except Exception:
                pass
    LLAMA_PROC = None


def start_llama_backend(
    gguf_path: Path,
    llama_server_bin: Path,
    llama_port: int,
    parallel: int,
    ctx_size: int,
    alias: str,
) -> None:
    global LLAMA_URL, LLAMA_PROC, META
    if not gguf_path.exists():
        raise FileNotFoundError(f"GGUF model not found: {gguf_path}")
    if not llama_server_bin.exists():
        raise FileNotFoundError(f"llama-server binary not found: {llama_server_bin}")

    LLAMA_URL = f"http://127.0.0.1:{llama_port}"
    cmd = [
        str(llama_server_bin),
        "-m",
        str(gguf_path),
        "--alias",
        alias,
        "--host",
        "127.0.0.1",
        "--port",
        str(llama_port),
        "-ngl",
        "99",
        "-fa",
        "on",
        "-np",
        str(max(1, parallel)),
        "-c",
        str(max(4096, ctx_size)),
        "--no-webui",
    ]
    print(f"[design-server] starting llama-server: {' '.join(cmd)}", flush=True)
    LLAMA_PROC = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    atexit.register(_stop_llama)

    deadline = time.time() + 90.0
    last_err = ""
    while time.time() < deadline:
        if LLAMA_PROC.poll() is not None:
            err_out = ""
            if LLAMA_PROC.stderr:
                err_out = LLAMA_PROC.stderr.read().decode("utf-8", errors="replace")[-1200:]
            raise RuntimeError(f"llama-server exited early (code {LLAMA_PROC.returncode}):\n{err_out}")
        try:
            with urllib.request.urlopen(f"{LLAMA_URL}/health", timeout=2) as resp:
                if resp.status == 200:
                    data = json.loads(resp.read().decode("utf-8"))
                    if data.get("status") == "ok":
                        break
        except Exception as exc:
            last_err = str(exc)
        time.sleep(0.4)
    else:
        _stop_llama()
        raise RuntimeError(f"Timed out waiting for llama-server /health ({last_err})")

    META = {
        "status": "ok",
        "backend": "llama.cpp",
        "model": alias,
        "gguf": str(gguf_path),
        "size_gb": round(gguf_path.stat().st_size / (1024 ** 3), 2),
        "parallel_slots": max(1, parallel),
        "ctx_size": max(4096, ctx_size),
        "gpu": _detect_gpu_name(),
    }
    print("SERVER_READY:", json.dumps(META), flush=True)


def load_warm_pytorch_model(adapter_dir: Path, base_override: str | None) -> None:
    global MODEL, TOKENIZER, META
    import torch
    import transformers as _tf
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    cfg = json.loads((adapter_dir / "adapter_config.json").read_text(encoding="utf-8"))
    base_id = base_override or cfg.get("base_model_name_or_path", "Qwen/Qwen2.5-7B-Instruct")
    p = torch.cuda.get_device_properties(0)
    dtype = torch.bfloat16 if (p.major >= 8 and torch.cuda.is_bf16_supported()) else torch.float16
    bnb = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=False,
        bnb_4bit_compute_dtype=dtype,
    )
    kwargs: dict[str, Any] = {
        "quantization_config": bnb,
        "device_map": {"": 0},
        "low_cpu_mem_usage": True,
        "attn_implementation": "sdpa",
    }
    if int(_tf.__version__.split(".")[0]) >= 5:
        kwargs["dtype"] = dtype
        kwargs["use_kernels"] = False
    else:
        kwargs["torch_dtype"] = dtype

    TOKENIZER = AutoTokenizer.from_pretrained(str(adapter_dir))
    if TOKENIZER.pad_token is None:
        TOKENIZER.pad_token = TOKENIZER.eos_token
    base = AutoModelForCausalLM.from_pretrained(base_id, **kwargs)
    MODEL = PeftModel.from_pretrained(base, str(adapter_dir))
    MODEL.eval()
    if hasattr(MODEL, "generation_config") and MODEL.generation_config is not None:
        MODEL.generation_config.temperature = None
        MODEL.generation_config.top_p = None
        MODEL.generation_config.top_k = None

    META = {
        "status": "ok",
        "backend": "pytorch-bnb",
        "base_model": base_id,
        "adapter": str(adapter_dir),
        "gpu": p.name,
        "vram_allocated_gb": round(torch.cuda.memory_allocated() / (1024 ** 3), 2),
    }
    print("SERVER_READY:", json.dumps(META), flush=True)


def _llama_post(path: str, payload: dict[str, Any], timeout: int = 300) -> tuple[int, bytes]:
    assert LLAMA_URL is not None
    req = urllib.request.Request(
        f"{LLAMA_URL}{path}",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict[str, Any]) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _send_raw_json(self, code: int, raw: bytes) -> None:
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if self.path == "/health":
            self._send_json(200, META)
        elif self.path == "/v1/models" and LLAMA_URL is not None:
            try:
                with urllib.request.urlopen(f"{LLAMA_URL}/v1/models", timeout=10) as resp:
                    self._send_raw_json(resp.status, resp.read())
            except Exception as exc:
                self._send_json(502, {"error": str(exc)})
        else:
            self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        raw_body = self.rfile.read(length)

        if self.path == "/v1/chat/completions" and LLAMA_URL is not None:
            try:
                body = json.loads(raw_body.decode("utf-8"))
                code, resp_bytes = _llama_post("/v1/chat/completions", body)
                self._send_raw_json(code, resp_bytes)
            except Exception as exc:
                self._send_json(500, {"error": str(exc)})
            return

        if self.path != "/generate":
            self._send_json(404, {"error": "not found"})
            return

        try:
            body = json.loads(raw_body.decode("utf-8"))
            system = str(body.get("system", ""))
            prompt = str(body.get("prompt", ""))
            max_new = min(2048, max(256, int(body.get("max_new_tokens", 1600))))
            temp = float(body.get("temperature", 0.0))

            if LLAMA_URL is not None:
                # Concurrent execution across llama-server parallel slots (no global lock!)
                t0 = time.time()
                req_body: dict[str, Any] = {
                    "model": META.get("model", "design-intent-v31"),
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": prompt},
                    ],
                    "max_tokens": max_new,
                    "temperature": temp,
                    "top_p": 0.9 if temp > 0.0 else 1.0,
                }
                if body.get("json_mode", True):
                    req_body["response_format"] = {"type": "json_object"}
                code, resp_bytes = _llama_post("/v1/chat/completions", req_body)
                if code != 200:
                    self._send_json(code, {"error": resp_bytes.decode("utf-8", errors="replace")[:500]})
                    return
                data = json.loads(resp_bytes.decode("utf-8"))
                text = str(((data.get("choices") or [{}])[0].get("message") or {}).get("content", "")).strip()
                usage = data.get("usage") or {}
                timings = data.get("timings") or {}
                n_tok = int(usage.get("completion_tokens") or timings.get("predicted_n") or 0)
                dt = round(time.time() - t0, 2)
                tps = round(float(timings.get("predicted_per_second") or (n_tok / max(0.01, dt))), 1)
                self._send_json(200, {
                    "raw_output": text,
                    "tokens": n_tok,
                    "elapsed_sec": dt,
                    "tok_per_sec": tps,
                })
                return

            import torch

            msgs = [{"role": "system", "content": system}, {"role": "user", "content": prompt}]
            t0 = time.time()
            with LOCK, torch.inference_mode():
                pt = TOKENIZER.apply_chat_template(msgs, tokenize=False, add_generation_prompt=True)
                enc = TOKENIZER(pt, return_tensors="pt").to(MODEL.device)
                gen_kw: dict[str, Any] = {
                    "max_new_tokens": max_new,
                    "pad_token_id": TOKENIZER.pad_token_id,
                    "eos_token_id": TOKENIZER.eos_token_id,
                }
                if temp > 0.0:
                    gen_kw.update({"do_sample": True, "temperature": temp, "top_p": 0.9})
                else:
                    gen_kw["do_sample"] = False
                out = MODEL.generate(**enc, **gen_kw)
                out_ids = out[0, enc["input_ids"].shape[1] :]
                text = TOKENIZER.decode(out_ids, skip_special_tokens=True).strip()
                n_tok = int(out_ids.shape[0])
            dt = round(time.time() - t0, 2)
            self._send_json(200, {
                "raw_output": text,
                "tokens": n_tok,
                "elapsed_sec": dt,
                "tok_per_sec": round(n_tok / max(0.01, dt), 1),
            })
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})

    def log_message(self, fmt: str, *args: Any) -> None:
        print(f"[design-server] {self.address_string()} - {fmt % args}", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--gguf", type=Path, default=None, help="Merged GGUF model path (fast llama.cpp CUDA backend)")
    ap.add_argument("--llama-server", type=Path, default=Path("E:/alvn-design/llama/llama-server.exe"))
    ap.add_argument("--llama-port", type=int, default=8788)
    ap.add_argument("--parallel", type=int, default=4, help="Parallel slots (-np) for concurrent multi-variant generation")
    ap.add_argument("--ctx-size", type=int, default=16384, help="Total KV context size shared across slots")
    ap.add_argument("--alias", type=str, default="design-intent-v31")
    ap.add_argument("--adapter", type=Path, default=None, help="Fallback PyTorch LoRA adapter directory")
    ap.add_argument("--base-model", type=str, default=None)
    ap.add_argument("--host", type=str, default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8787)
    args = ap.parse_args()

    if args.gguf is not None:
        start_llama_backend(
            gguf_path=args.gguf,
            llama_server_bin=args.llama_server,
            llama_port=args.llama_port,
            parallel=args.parallel,
            ctx_size=args.ctx_size,
            alias=args.alias,
        )
    elif args.adapter is not None:
        load_warm_pytorch_model(args.adapter, args.base_model)
    else:
        ap.error("Provide either --gguf <model.gguf> or --adapter <lora_dir>")

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"Listening on http://{args.host}:{args.port}", flush=True)
    try:
        srv.serve_forever()
    finally:
        _stop_llama()


if __name__ == "__main__":
    main()
