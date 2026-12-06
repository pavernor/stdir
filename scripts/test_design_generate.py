#!/usr/bin/env python3
"""
Tests for `scripts/design-generate.py`:
  1. Natural one-sentence `--prompt` parsing (English & Bahasa Indonesia)
  2. OpenAI-compatible API backend with automatic `response_format` fallback retry
  3. End-to-end single-shot & multi-variant (`--variants 3 --pool 5 --react`) CLI runs
     against a local mock OpenAI HTTP server (stdlib only, zero external network calls).
"""
from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "design-generate.py"


def load_module():
    spec = importlib.util.spec_from_file_location("design_generate", SCRIPT)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def make_blueprint(
    brand: str,
    display_font: str,
    surface_mode: str,
    ground: str,
    surface: str,
    ink: str,
    accent: str,
    hero_strategy: str,
    cta_label: str = "Start Free",
) -> dict[str, Any]:
    return {
        "version": "design-intent/1.0",
        "brandName": brand,
        "archetype": "minimalist_saas",
        "artDirection": f"{brand} developer platform pairing {display_font} with clean technical precision.",
        "theme": {
            "surfaceMode": surface_mode,
            "colors": {
                "ground": ground,
                "surface": surface,
                "ink": ink,
                "muted": "#9ca3af" if surface_mode == "dark" else "#6b7280",
                "accent": accent,
            },
            "typography": {
                "displayFamily": display_font,
                "bodyFamily": "Work Sans",
                "scalePx": [13, 16, 28, 48, 84],
                "scaleRatio": 6.46,
                "displayWeight": 600,
                "bodyWeight": 400,
                "displayTrackingEm": -0.02,
            },
        },
        "composition": {
            "scrollDepthScreens": 4.4,
            "heroStrategy": hero_strategy,
            "aboveFoldMediaRatio": 0.65,
            "antiUniformGrid": True,
            "sectionGapPx": 96,
            "sections": [
                {
                    "id": "sec_0",
                    "role": "hero",
                    "layout": hero_strategy,
                    "heightScreens": 0.85,
                    "surface": "ground",
                    "headlinePx": 84,
                    "headline": f"{brand} Edge Postgres",
                    "subcopy": "Serverless Postgres with sub-second database branching and global edge reads.",
                    "ctaLabel": cta_label,
                    "hasMedia": True,
                    "mediaStyle": "asymmetric_frame",
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "opacity_reveal",
                },
                {
                    "id": "sec_1",
                    "role": "showcase",
                    "layout": "staggered_bento",
                    "heightScreens": 1.0,
                    "surface": "surface",
                    "headlinePx": 48,
                    "headline": "Core Capabilities",
                    "subcopy": "Designed for zero-ops Postgres clusters.",
                    "items": [
                        {"title": "Instant Branches", "meta": "< 200ms", "description": "Isolated preview databases for every PR."},
                        {"title": "Global Replicas", "meta": "35 PoPs", "description": "Read replicas routed near every user."},
                        {"title": "Built-in Pooler", "meta": "100k conns", "description": "Multiplex serverless traffic effortlessly."},
                    ],
                    "hasMedia": True,
                    "mediaStyle": "asymmetric_frame",
                    "cardCount": 3,
                    "equalRowGrid": False,
                    "motion": "opacity_reveal",
                },
                {
                    "id": "sec_2",
                    "role": "pricing",
                    "layout": "pricing",
                    "heightScreens": 0.85,
                    "surface": "ground",
                    "headlinePx": 44,
                    "headline": "Pricing",
                    "subcopy": "Predictable compute and storage plans.",
                    "items": [
                        {"title": "Free", "meta": "$0/mo", "description": "10 GB storage and instant branches."},
                        {"title": "Pro (Popular)", "meta": "$49/mo", "description": "Autoscaling compute and point-in-time recovery."},
                        {"title": "Scale", "meta": "$249/mo", "description": "Dedicated clusters and 99.99% uptime SLA."},
                    ],
                    "hasMedia": False,
                    "mediaStyle": "none",
                    "cardCount": 3,
                    "equalRowGrid": False,
                    "motion": "static",
                },
                {
                    "id": "sec_3",
                    "role": "faq",
                    "layout": "faq",
                    "heightScreens": 0.75,
                    "surface": "surface",
                    "headlinePx": 40,
                    "headline": "Frequently Asked Questions",
                    "subcopy": "Common questions from engineering teams.",
                    "items": [
                        {"title": "Is it Postgres compatible?", "description": "Yes, 100% wire-compatible with standard Postgres drivers."},
                        {"title": "How does branching work?", "description": "Copy-on-write storage forks full databases in milliseconds."},
                    ],
                    "hasMedia": False,
                    "mediaStyle": "none",
                    "cardCount": 2,
                    "equalRowGrid": False,
                    "motion": "static",
                },
                {
                    "id": "sec_4",
                    "role": "footer",
                    "layout": "editorial_stack",
                    "heightScreens": 0.5,
                    "surface": "inverted",
                    "headlinePx": 28,
                    "headline": brand,
                    "subcopy": "hello@voltdb.dev",
                    "hasMedia": False,
                    "mediaStyle": "none",
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "static",
                },
            ],
        },
        "kinetics": {"paradigm": "dom", "motionDensity": "subtle", "hasMidpagePin": False, "parallaxLayers": 1},
    }


def test_parse_natural_prompt(mod) -> None:
    # 1) English dark-mode dev platform with pricing + FAQ
    brand, cat, outline, notes = mod.parse_natural_prompt(
        "Dark-mode developer platform for an edge Postgres database called VoltDB with pricing and FAQ"
    )
    assert brand == "VoltDB", f"got brand={brand!r}"
    assert cat == "developer platform", f"got cat={cat!r}"
    roles = [s["role"] for s in outline]
    assert roles == ["hero", "showcase", "pricing", "faq", "footer"], f"got roles={roles}"
    assert "Dark-mode" in notes

    # 2) Bahasa Indonesia architecture studio with FAQ & explicit style notes
    brand, cat, outline, notes = mod.parse_natural_prompt(
        "Landing page studio arsitektur kayu di Bandung bernama Rimba Atelier, tema terang, tipografi serif, tampilkan proyek dan FAQ"
    )
    assert brand == "Rimba Atelier", f"got brand={brand!r}"
    assert cat == "editorial studio", f"got cat={cat!r}"
    assert "faq" in [s["role"] for s in outline]
    assert [s["headline"] for s in outline] == ["Rimba Atelier", "Karya Pilihan", "Pertanyaan Umum", "Hubungi Kami"]
    assert "tema terang" in notes and "tipografi serif" in notes

    # 3) Quoted agency name
    brand, cat, outline, _ = mod.parse_natural_prompt(
        "Brutalist agency site for 'Neon Foundry' showcasing bold brand campaigns"
    )
    assert brand == "Neon Foundry", f"got brand={brand!r}"
    assert cat == "creative agency", f"got cat={cat!r}"

    # 4) E-commerce storefront with pricing
    brand, cat, outline, _ = mod.parse_natural_prompt(
        "Minimalist e-commerce storefront for handmade ceramic coffee drippers named Kama Goods with pricing"
    )
    assert brand == "Kama Goods", f"got brand={brand!r}"
    assert cat == "commerce storefront", f"got cat={cat!r}"
    assert "pricing" in [s["role"] for s in outline]

    # 5) Editorial magazine with unquoted 2-word name followed by lowercase prose
    brand, cat, outline, _ = mod.parse_natural_prompt(
        "Editorial magazine about modern Asian cinema called Frame Nine exploring directors"
    )
    assert brand == "Frame Nine", f"got brand={brand!r}"
    assert cat == "editorial magazine", f"got cat={cat!r}"
    print("  ✓ Suite 1: parse_natural_prompt (EN + ID, brand/category/business sections)")


def start_mock_openai_server(responses: list[str], reject_json_mode_once: bool = False):
    state = {"idx": 0, "rejected_once": False, "requests": []}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            body = json.loads(raw)
            state["requests"].append({"path": self.path, "auth": self.headers.get("Authorization"), "body": body})
            if reject_json_mode_once and not state["rejected_once"] and "response_format" in body:
                state["rejected_once"] = True
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"error": "response_format unsupported"}).encode("utf-8"))
                return
            i = min(state["idx"], len(responses) - 1)
            state["idx"] += 1
            payload = {
                "id": f"chatcmpl-test-{i}",
                "choices": [{"index": 0, "message": {"role": "assistant", "content": responses[i]}}],
                "usage": {"completion_tokens": 420},
            }
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(payload).encode("utf-8"))

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}/v1", state


def test_openai_single_and_fallback() -> None:
    bp = make_blueprint("VoltDB", "Space Grotesk", "dark", "#0b0e14", "#141923", "#f3f4f6", "#22c55e", "asymmetric_split")
    server, api_base, state = start_mock_openai_server([json.dumps(bp)], reject_json_mode_once=True)
    try:
        with tempfile.TemporaryDirectory(prefix="dg-single-") as td:
            out_dir = Path(td) / "site"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--prompt",
                    "Dark-mode developer platform for an edge Postgres database called VoltDB with pricing and FAQ",
                    "--api-base",
                    api_base,
                    "--api-model",
                    "mock-gpt",
                    "--api-key",
                    "sk-test-123",
                    "--compile-out",
                    str(out_dir),
                    "--react",
                ],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=True,
            )
            assert len(state["requests"]) == 2, f"expected 1 rejected + 1 retried request, got {len(state['requests'])}"
            assert state["requests"][0]["auth"] == "Bearer sk-test-123"
            assert "response_format" not in state["requests"][1]["body"]
            assert (out_dir / "index.html").exists()
            assert (out_dir / "blueprint.json").exists()
            assert (out_dir / "react" / "package.json").exists()
            assert "parsed --prompt -> brand='VoltDB'" in proc.stderr
    finally:
        server.shutdown()
    print("  ✓ Suite 2: OpenAI-compatible API single-shot + response_format 400 fallback + React export")


def test_multi_variant_pipeline() -> None:
    # 5 responses: 1 wrong light/Gloock candidate, 1 duplicate of k1, 3 genuinely distinct dark dev candidates
    c1 = make_blueprint("VoltDB", "Space Grotesk", "dark", "#0b0e14", "#141923", "#f3f4f6", "#22c55e", "asymmetric_split")
    c2 = make_blueprint("VoltDB", "Space Grotesk", "dark", "#0b0e14", "#141923", "#f3f4f6", "#22c55e", "asymmetric_split")
    c3 = make_blueprint("VoltDB", "Geist Mono", "dark", "#09090b", "#18181b", "#fafafa", "#38bdf8", "monumental_type_stage")
    c4 = make_blueprint("VoltDB", "Syne", "dark", "#0d1117", "#161b22", "#f0f6fc", "#f59e0b", "full_bleed_overlay")
    c5 = make_blueprint("VoltDB", "Gloock", "light", "#ffffff", "#f3f4f6", "#111111", "#111111", "asymmetric_split", cta_label="Explore Work")
    server, api_base, state = start_mock_openai_server([json.dumps(x) for x in [c5, c1, c2, c3, c4]])
    try:
        with tempfile.TemporaryDirectory(prefix="dg-variants-") as td:
            out_dir = Path(td) / "voltdb"
            out_json = Path(td) / "winner.json"
            proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--prompt",
                    "Dark-mode developer platform for an edge Postgres database called VoltDB with pricing and FAQ",
                    "--api-base",
                    api_base,
                    "--api-model",
                    "mock-gpt",
                    "--variants",
                    "3",
                    "--pool",
                    "5",
                    "--domain",
                    "voltdb.dev",
                    "--out",
                    str(out_json),
                    "--compile-out",
                    str(out_dir),
                    "--react",
                ],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=True,
            )
            assert len(state["requests"]) == 5, f"expected 5 pool samples, got {len(state['requests'])}"
            # Verify multi-variant auto-bumped temperature to 0.7
            assert abs(state["requests"][0]["body"]["temperature"] - 0.7) < 1e-6
            assert out_json.exists()
            assert (out_dir / "gallery.html").exists()
            assert (out_dir / "variants.json").exists()
            assert (out_dir / "index.html").exists()
            assert (out_dir / "react" / "package.json").exists()
            manifest = json.loads((out_dir / "variants.json").read_text(encoding="utf-8"))
            assert manifest["poolSize"] == 5
            assert manifest["selectedCount"] == 3
            # Even though c5 (light + Gloock) was sampled first (k1), Brief-Fit must NOT pick it in top 3!
            picked_ids = [v["candidateId"] for v in manifest["variants"]]
            assert "k1" not in picked_ids, f"light/Gloock k1 should be ranked last, picked={picked_ids}"
            assert all(v["surfaceMode"] == "dark" for v in manifest["variants"])
            for i in range(1, 4):
                assert (out_dir / f"variant-{i}" / "index.html").exists()
                assert (out_dir / f"variant-{i}" / "react" / "package.json").exists()
            # Ensure temporary _pool was cleaned up
            assert not (out_dir / "_pool").exists()
            assert "Gallery ->" in proc.stderr
    finally:
        server.shutdown()
    print("  ✓ Suite 3: Multi-variant Best-of-N (--variants 3 --pool 5) + Brief-Fit ranking + gallery.html + React")


def test_fail_fast_on_auth_and_billing() -> None:
    def make_err_server(status_code: int, body: dict[str, Any]):
        state = {"count": 0}

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:
                return

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0"))
                _ = self.rfile.read(length)
                state["count"] += 1
                self.send_response(status_code)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(body).encode("utf-8"))

        srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        return srv, f"http://127.0.0.1:{srv.server_address[1]}/v1", state

    for code, err_payload in [
        (401, {"error": {"message": "Incorrect API key provided"}}),
        (429, {"error": {"message": "Insufficient balance / quota exceeded"}}),
    ]:
        srv, api_base, state = make_err_server(code, err_payload)
        try:
            proc = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--prompt",
                    "Dark-mode developer platform called VoltDB",
                    "--api-base",
                    api_base,
                    "--api-model",
                    "mock-gpt",
                    "--variants",
                    "3",
                    "--pool",
                    "5",
                ],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
            )
            assert proc.returncode != 0, f"HTTP {code} should exit non-zero"
            assert state["count"] == 1, f"HTTP {code} must fail fast on 1st call, got {state['count']} calls"
            assert "Aborting immediately" in proc.stderr
        finally:
            srv.shutdown()
    print("  ✓ Suite 4: Fail-fast on fatal HTTP 401 & HTTP 429 quota/billing (1 call instead of 5)")


def test_cwd_independence_wrapper() -> None:
    wrapper = ROOT / "scripts" / "opencode-design"
    c1 = make_blueprint("VoltDB", "Space Grotesk", "dark", "#0b0e14", "#141923", "#f3f4f6", "#22c55e", "asymmetric_split")
    c2 = make_blueprint("VoltDB", "Geist Mono", "dark", "#09090b", "#18181b", "#fafafa", "#38bdf8", "monumental_type_stage")
    server, api_base, _ = start_mock_openai_server([json.dumps(c1), json.dumps(c2)])
    try:
        # Run from a completely external temp folder with NO package.json!
        with tempfile.TemporaryDirectory(prefix="external-cwd-") as ext:
            ext_dir = Path(ext)
            subprocess.run(
                [
                    str(wrapper),
                    "generate",
                    "--prompt",
                    "Dark-mode developer platform called VoltDB with pricing and FAQ",
                    "--api-base",
                    api_base,
                    "--api-model",
                    "mock-gpt",
                    "--variants",
                    "2",
                    "--pool",
                    "2",
                    "--compile-out",
                    "out/voltdb",
                    "--react",
                ],
                cwd=str(ext_dir),
                capture_output=True,
                text=True,
                check=True,
            )
            assert (ext_dir / "out" / "voltdb" / "gallery.html").exists()
            assert (ext_dir / "out" / "voltdb" / "index.html").exists()
            assert (ext_dir / "out" / "voltdb" / "react" / "package.json").exists()
            assert (ext_dir / "out" / "voltdb" / "variant-2" / "react" / "package.json").exists()

            # Also verify `opencode-design rank` works from external CWD using relative paths!
            pool_dir = ext_dir / "pool"
            pool_dir.mkdir()
            (pool_dir / "a.json").write_text(json.dumps(c1), encoding="utf-8")
            (pool_dir / "b.json").write_text(json.dumps(c2), encoding="utf-8")
            (ext_dir / "brief.txt").write_text("Dark-mode developer platform called VoltDB", encoding="utf-8")
            subprocess.run(
                [
                    str(wrapper),
                    "rank",
                    "--candidates-dir",
                    "pool",
                    "--brief",
                    "brief.txt",
                    "--variants",
                    "2",
                    "--out",
                    "out/ranked",
                    "--react",
                ],
                cwd=str(ext_dir),
                capture_output=True,
                text=True,
                check=True,
            )
            assert (ext_dir / "out" / "ranked" / "gallery.html").exists()
            assert (ext_dir / "out" / "ranked" / "react" / "package.json").exists()
    finally:
        server.shutdown()
    print("  ✓ Suite 5: CWD-independent opencode-design wrapper (generate + rank from external folder)")


def test_business_section_prompt_and_focused_fill(mod) -> None:
    # 1) build_brief_prompt adds business shapes ONLY when business roles are present
    plain_prompt = mod.build_brief_prompt("Kuro", "editorial studio", [{"role": "hero", "headline": "Kuro", "subcopy": ""}])
    assert "Required Business Section Shapes" not in plain_prompt
    biz_prompt = mod.build_brief_prompt(
        "VoltDB",
        "developer platform",
        [
            {"role": "hero", "headline": "VoltDB", "subcopy": ""},
            {"role": "pricing", "headline": "Pricing", "subcopy": ""},
            {"role": "faq", "headline": "Frequently Asked Questions", "subcopy": ""},
        ],
    )
    assert "Required Business Section Shapes" in biz_prompt
    assert '"layout":"pricing"' in biz_prompt and '"layout":"faq"' in biz_prompt

    # 2) Mock model simulating LoRA v3.1 behavior: omits pricing/faq items[] & hero subcopy on pass 1,
    #    then answers the focused 1-shot copy fill cleanly; verify compiled HTML & React get real pricing & FAQ!
    sparse_bp = make_blueprint("VoltDB", "Space Grotesk", "dark", "#0c0c0d", "#1a1a1c", "#ffffff", "#06b6d4", "full_bleed_overlay", cta_label="Explore Work")
    sparse_bp["composition"]["sections"][0]["headline"] = "VoltDB"
    sparse_bp["composition"]["sections"][0]["subcopy"] = "Core Capabilities"  # redundant cross-section subcopy!
    sparse_bp["composition"]["sections"][2]["layout"] = "staggered_bento"
    sparse_bp["composition"]["sections"][2]["subcopy"] = "Pricing"  # echoes own headline!
    sparse_bp["composition"]["sections"][2].pop("items", None)
    sparse_bp["composition"]["sections"][3]["layout"] = "sticky_narrative"
    sparse_bp["composition"]["sections"][3]["subcopy"] = "Frequently Asked Questions"  # echoes own headline!
    sparse_bp["composition"]["sections"][3].pop("items", None)

    focused_fill = {
        "hero": {
            "headline": "Dark-MODE Edge Postgres Built for Instant Scale",
            "subcopy": "Deploy globally replicated Postgres databases with sub-second branching and zero cold starts.",
            "ctaLabel": "Start Building",
        },
        "pricing": {
            "subcopy": "Predictable plans that scale from hobby clusters to global workloads.",
            "items": [
                {"title": "Starter", "meta": "$0/mo", "description": "10 GB storage, instant branches, and community support."},
                {"title": "Pro (Popular)", "meta": "$49/mo", "description": "Autoscaling compute, 35 edge read replicas, and daily backups."},
                {"title": "Enterprise", "meta": "$299/mo", "description": "Dedicated clusters, SOC2 compliance, and 99.99% uptime SLA."},
            ],
        },
        "faq": {
            "subcopy": "Answers for engineering teams moving to edge Postgres.",
            "items": [
                {"title": "Is VoltDB wire-compatible with Postgres?", "description": "Yes, connect with psql, Prisma, Drizzle, or any standard Postgres driver."},
                {"title": "How fast are database branches?", "description": "Copy-on-write storage creates isolated database branches in under 200ms."},
                {"title": "Where do read replicas run?", "description": "Read replicas run across 35 global edge locations close to your users."},
            ],
        },
    }

    server, api_base, state = start_mock_openai_server([json.dumps(sparse_bp), json.dumps(focused_fill)])
    try:
        with tempfile.TemporaryDirectory(prefix="dg-bizfill-") as td:
            out_dir = Path(td) / "voltdb"
            subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--prompt",
                    "Dark-mode developer platform for an edge Postgres database called VoltDB with pricing and FAQ",
                    "--api-base",
                    api_base,
                    "--api-model",
                    "mock-lora-sim",
                    "--domain",
                    "voltdb.dev",
                    "--compile-out",
                    str(out_dir),
                    "--react",
                ],
                cwd=str(ROOT),
                capture_output=True,
                text=True,
                check=True,
            )
            assert len(state["requests"]) == 2, f"expected 1 main + 1 focused fill, got {len(state['requests'])}"
            bp_out = json.loads((out_dir / "blueprint.json").read_text(encoding="utf-8"))
            secs = bp_out["composition"]["sections"]
            assert secs[0]["headline"] == "Edge Postgres Built for Instant Scale"
            assert secs[0]["subcopy"] != ""
            assert secs[0]["ctaLabel"] == "Start Building"
            assert secs[2]["layout"] == "pricing" and len(secs[2]["items"]) == 3
            assert secs[3]["layout"] == "faq" and len(secs[3]["items"]) == 3
            html = (out_dir / "index.html").read_text(encoding="utf-8")
            assert "gh-pricing" in html and "$49/mo" in html
            assert "gh-faq" in html and "Is VoltDB wire-compatible with Postgres?" in html
            react_page = (out_dir / "react" / "src" / "page.ts").read_text(encoding="utf-8")
            assert '"kind": "pricing"' in react_page and '"kind": "faq"' in react_page
    finally:
        server.shutdown()
    print("  ✓ Suite 6: Business-section prompt hints + layout normalization + focused pricing/FAQ/hero fill")


def test_indonesian_boilerplate_cleanup_and_auto_images() -> None:
    # Simulate LoRA pass-1 outputting memorized SFT boilerplate + duplicate cards + English spillover on an ID prompt
    boilerplate_bp = {
        "version": "design-intent/1.0",
        "brandName": "Rimba Atelier",
        "archetype": "editorial_studio",
        "artDirection": "Warm timber architectural monograph for Rimba Atelier.",
        "theme": {
            "surfaceMode": "light",
            "colors": {"ground": "#f8f5ef", "surface": "#ebe7e0", "ink": "#1a1a1a", "muted": "#6b655d", "accent": "#8b5a2b"},
            "typography": {
                "displayFamily": "Crimson Pro",
                "bodyFamily": "Work Sans",
                "scalePx": [13, 16, 28, 48, 84],
                "scaleRatio": 6.46,
                "displayWeight": 600,
                "bodyWeight": 400,
                "displayTrackingEm": -0.02,
            },
        },
        "composition": {
            "scrollDepthScreens": 4.2,
            "heroStrategy": "asymmetric_split",
            "aboveFoldMediaRatio": 0.65,
            "antiUniformGrid": True,
            "sectionGapPx": 100,
            "sections": [
                {
                    "id": "sec_0",
                    "role": "hero",
                    "layout": "asymmetric_split",
                    "heightScreens": 0.85,
                    "surface": "ground",
                    "headlinePx": 84,
                    "headline": "Rimba Atelier",
                    "subcopy": "",
                    "ctaLabel": "Explore Work",
                    "hasMedia": True,
                    "mediaStyle": "asymmetric_frame",
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "opacity_reveal",
                },
                {
                    "id": "sec_1",
                    "role": "showcase",
                    "layout": "staggered_bento",
                    "heightScreens": 1.0,
                    "surface": "surface",
                    "headlinePx": 48,
                    "headline": "Selected Work",
                    "subcopy": "",
                    "items": [
                        {
                            "title": "Rimba Archive Edition",
                            "meta": "2023 · Editorial",
                            "description": "Measured system design balancing structural hierarchy, motion pacing, and clarity.",
                        },
                        {
                            "title": "Rimba Archive Edition",
                            "meta": "2023 · Editorial",
                            "description": "Measured system design balancing structural hierarchy, motion pacing, and clarity.",
                        },
                        {
                            "title": "Rimba Monograph I",
                            "meta": "2024 · Primary Study",
                            "description": "Measured system design balancing structural hierarchy, motion pacing, and clarity.",
                        },
                    ],
                    "hasMedia": True,
                    "mediaStyle": "asymmetric_frame",
                    "cardCount": 3,
                    "equalRowGrid": False,
                    "motion": "opacity_reveal",
                },
                {
                    "id": "sec_2",
                    "role": "editorial",
                    "layout": "asymmetric_split",
                    "heightScreens": 0.8,
                    "surface": "ground",
                    "headlinePx": 42,
                    "headline": "Approach & Craft",
                    "subcopy": "",
                    "hasMedia": True,
                    "mediaStyle": "asymmetric_frame",
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "static",
                },
                {
                    "id": "sec_3",
                    "role": "footer",
                    "layout": "editorial_stack",
                    "heightScreens": 0.55,
                    "surface": "inverted",
                    "headlinePx": 32,
                    "headline": "Get in Touch",
                    "subcopy": "",
                    "hasMedia": False,
                    "mediaStyle": "none",
                    "cardCount": 0,
                    "equalRowGrid": False,
                    "motion": "static",
                },
            ],
        },
        "kinetics": {"paradigm": "dom", "motionDensity": "subtle", "hasMidpagePin": False, "parallaxLayers": 1},
    }

    id_fill = {
        "hero": {
            "headline": "Arsitektur Kayu Tropis yang Bernapas",
            "subcopy": "Merancang hunian, paviliun, dan ruang publik berbahan kayu lokal berkelanjutan di Bandung.",
            "ctaLabel": "Mulai Konsultasi",
        },
        "showcase": {
            "headline": "Karya Pilihan",
            "subcopy": "Tiga proyek arsitektur kayu dan bambu yang menyatu dengan lanskap Jawa Barat.",
            "items": [
                {"title": "Paviliun Dago Pakar", "meta": "Hunian Tropis", "description": "Rumah panggung kayu jati daur ulang dengan bukaan silang menghadap lembah."},
                {"title": "Galeri Teh Ciwidey", "meta": "Ruang Publik", "description": "Bangunan bentang lebar berstruktur kayu laminasi untuk ruang seduh dan pameran."},
                {"title": "Vila Lembang Asri", "meta": "Resor Mikro", "description": "Tiga kabin kayu merbau hemat energi di lereng pinus pegunungan."},
            ],
        },
        "editorial": {
            "headline": "Pendekatan & Material",
            "subcopy": "Kami bekerja langsung bersama pengrajin kayu Jawa Barat untuk memastikan sambungan presisi dan ketahanan iklim lembap.",
        },
        "footer": {
            "headline": "Diskusikan Proyek Anda",
            "subcopy": "Studio Bandung · Kunjungan dengan janji temu — halo@rimba-atelier.id",
        },
    }

    # Tiny local HTTP server serving mock JPEG bytes (> 2 KB) so prepare_auto_images runs 100% offline
    fake_jpg = b"\xff\xd8\xff\xe0" + (b"\x00" * 2500) + b"\xff\xd9"

    class ImgHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(fake_jpg)))
            self.end_headers()
            self.wfile.write(fake_jpg)

    img_srv = ThreadingHTTPServer(("127.0.0.1", 0), ImgHandler)
    threading.Thread(target=img_srv.serve_forever, daemon=True).start()
    img_base = f"http://127.0.0.1:{img_srv.server_address[1]}"

    llm_srv, api_base, state = start_mock_openai_server([json.dumps(boilerplate_bp), json.dumps(id_fill)])
    try:
        with tempfile.TemporaryDirectory(prefix="dg-id-img-") as td:
            out_dir = Path(td) / "rimba"
            env = {**os.environ, "DESIGN_NO_AUTO_IMAGES": "0", "DESIGN_IMAGE_BASE_URL": img_base}
            subprocess.run(
                [
                    sys.executable,
                    str(SCRIPT),
                    "--prompt",
                    "Landing page studio arsitektur kayu di Bandung bernama Rimba Atelier, tema terang, tipografi serif",
                    "--api-base",
                    api_base,
                    "--api-model",
                    "mock-lora",
                    "--compile-out",
                    str(out_dir),
                    "--react",
                ],
                cwd=str(ROOT),
                env=env,
                capture_output=True,
                text=True,
                check=True,
            )
            assert len(state["requests"]) == 2
            html = (out_dir / "index.html").read_text(encoding="utf-8")
            assert "Measured system design" not in html
            assert "Archive Edition" not in html
            assert "Get in Touch" not in html
            assert "Paviliun Dago Pakar" in html
            assert "Galeri Teh Ciwidey" in html
            assert "halo@rimba-atelier.id" in html
            assert "./assets/hero.jpg" in html
            assert (out_dir / "assets" / "hero.jpg").exists()
            assert (out_dir / "react" / "public" / "assets" / "hero.jpg").exists()
            assert (out_dir / "react" / "public" / "assets" / "item-1.jpg").exists()
    finally:
        llm_srv.shutdown()
        img_srv.shutdown()
    print("  ✓ Suite 7: SFT boilerplate purge + duplicate card rejection + 100% Bahasa Indonesia + local auto-images synced to HTML & React")


def main() -> None:
    os.environ["DESIGN_NO_AUTO_IMAGES"] = "1"
    mod = load_module()
    test_parse_natural_prompt(mod)
    test_openai_single_and_fallback()
    test_multi_variant_pipeline()
    test_fail_fast_on_auth_and_billing()
    test_cwd_independence_wrapper()
    test_business_section_prompt_and_focused_fill(mod)
    test_indonesian_boilerplate_cleanup_and_auto_images()
    print("test_design_generate.py: ALL 7 SUITES PASSED")


if __name__ == "__main__":
    main()
