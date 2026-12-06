#!/usr/bin/env python3
"""Embed rendered page screenshots for Inter-Page Visual Diversity (pixel-space).

Uses the SAME frozen backbones as `craft-verifier-v2-multimodal` so the new diversity
metric is comparable with the existing verifier:
  - DINOv2 ViT-S/14 @336 (timm, cached)
  - SigLIP ViT-B/16 @224 (open_clip, cached)

Per page directory it embeds the hero viewport (`screenshots/step_0.0.png`, 1440x900,
scrollY=0) and the mean of the per-section QA shots (`qa/desktop_sec_*.png`).
All vectors are L2-normalised. Output JSON:

  { "<abs page dir>": { "hero": {"dino": [...], "siglip": [...]},
                        "sections": {"dino": [...], "siglip": [...] } } }

Usage:
  python scripts/embed-design-diversity.py --out embeddings.json <pageDir>...
  python scripts/embed-design-diversity.py --root rendered/ablation_v31 --out e.json
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

import numpy as np
import torch
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
DEFAULT_V2_MODEL = os.path.join(ROOT, "models", "craft-verifier-v2-multimodal.json")


def page_dirs(targets: list[str], root: str | None) -> list[str]:
    out: list[str] = []
    if root:
        for r in root.split(","):
            r = r.strip()
            if not r:
                continue
            for name in sorted(os.listdir(r)):
                p = os.path.join(r, name)
                if os.path.isdir(p) and (os.path.isdir(os.path.join(p, "screenshots")) or os.path.isdir(os.path.join(p, "qa"))):
                    out.append(os.path.abspath(p))
    for t in targets:
        out.append(os.path.abspath(t))
    seen: set[str] = set()
    return [p for p in out if not (p in seen or seen.add(p))]


def shots_for(page_dir: str, max_sections: int) -> tuple[str | None, list[str]]:
    hero = os.path.join(page_dir, "screenshots", "step_0.0.png")
    if not os.path.isfile(hero):
        hero = None
    qa = os.path.join(page_dir, "qa")
    secs: list[str] = []
    if os.path.isdir(qa):
        secs = sorted(os.path.join(qa, f) for f in os.listdir(qa) if f.startswith("desktop_sec_") and f.endswith(".png"))
    return hero, secs[:max_sections]


def main() -> None:
    ap = argparse.ArgumentParser(description="Embed rendered pages for Inter-Page Visual Diversity")
    ap.add_argument("targets", nargs="*", help="page directories (each has screenshots/ and/or qa/)")
    ap.add_argument("--root", action="append", help="arm root: every <root>/<domain>/ is a page dir (repeatable, comma-separable)")
    ap.add_argument("--out", help="write JSON here instead of stdout")
    ap.add_argument("--max-sections", type=int, default=5)
    ap.add_argument("--no-sections", action="store_true", help="hero shot only (faster)")
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--threads", type=int, default=min(16, os.cpu_count() or 4))
    args = ap.parse_args()

    torch.set_num_threads(args.threads)
    import timm
    from torchvision import transforms
    import open_clip

    v2 = json.load(open(DEFAULT_V2_MODEL, encoding="utf-8"))
    dsize = int(v2["backbones"]["dino_img_size"])
    dino = timm.create_model(v2["backbones"]["dino_model_name"], pretrained=True, num_classes=0, dynamic_img_size=True).eval()
    dino_tf = transforms.Compose([
        transforms.Resize((dsize, dsize), interpolation=transforms.InterpolationMode.BICUBIC),
        transforms.ToTensor(),
        transforms.Normalize(mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225)),
    ])
    sig, _, sig_tf = open_clip.create_model_and_transforms(
        v2["backbones"]["siglip_model_name"], pretrained=v2["backbones"]["siglip_pretrained"]
    )
    sig.eval()

    dirs = page_dirs(args.targets, ",".join(args.root) if args.root else None)
    if not dirs:
        print("no page directories found", file=sys.stderr)
        sys.exit(2)

    # Collect every (page, slot, path) once so images are batched across pages.
    jobs: list[tuple[int, str, str]] = []  # (page index, "hero"|"sec", path)
    plan: list[tuple[str, str | None, list[str]]] = []
    for i, d in enumerate(dirs):
        hero, secs = shots_for(d, args.max_sections)
        if args.no_sections:
            secs = []
        plan.append((d, hero, secs))
        if hero:
            jobs.append((i, "hero", hero))
        for s in secs:
            jobs.append((i, "sec", s))
    if not jobs:
        print("no screenshots found", file=sys.stderr)
        sys.exit(2)

    dino_vecs: dict[tuple[int, str], list[np.ndarray]] = {}
    sig_vecs: dict[tuple[int, str], list[np.ndarray]] = {}
    t0 = time.time()
    for start in range(0, len(jobs), args.batch):
        chunk = jobs[start : start + args.batch]
        d_tensors, s_tensors = [], []
        for _, _, p in chunk:
            with Image.open(p) as im:
                rgb = im.convert("RGB")
            d_tensors.append(dino_tf(rgb))
            s_tensors.append(sig_tf(rgb))
        with torch.inference_mode():
            dv = dino(torch.stack(d_tensors, dim=0)).cpu().numpy().astype(np.float64)
            sv = sig.encode_image(torch.stack(s_tensors, dim=0)).cpu().numpy().astype(np.float64)
        for (pi, slot, _), a, b in zip(chunk, dv, sv):
            a = a / (np.linalg.norm(a) + 1e-9)
            b = b / (np.linalg.norm(b) + 1e-9)
            dino_vecs.setdefault((pi, slot), []).append(a)
            sig_vecs.setdefault((pi, slot), []).append(b)
        if (start // args.batch) % 8 == 0:
            done = min(len(jobs), start + args.batch)
            print(f"[embed] {done}/{len(jobs)} shots, {time.time() - t0:.0f}s", file=sys.stderr, flush=True)

    def mean_unit(vs: list[np.ndarray]) -> list[float]:
        if not vs:
            return []
        m = np.mean(np.stack(vs, axis=0), axis=0)
        m = m / (np.linalg.norm(m) + 1e-9)
        return [round(float(x), 6) for x in m]

    out: dict[str, dict] = {}
    for i, (d, _, _) in enumerate(plan):
        out[d] = {
            "domain": os.path.basename(d),
            "hero": {"dino": mean_unit(dino_vecs.get((i, "hero"), [])), "siglip": mean_unit(sig_vecs.get((i, "hero"), []))},
            "sections": {"dino": mean_unit(dino_vecs.get((i, "sec"), [])), "siglip": mean_unit(sig_vecs.get((i, "sec"), []))},
        }
    payload = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "backbones": {"dino": v2["backbones"]["dino"], "siglip": v2["backbones"]["siglip"]},
        "maxSections": 0 if args.no_sections else args.max_sections,
        "pages": out,
    }
    raw = json.dumps(payload)
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        with open(args.out, "w", encoding="utf-8") as f:
            f.write(raw)
        print(f"[embed] wrote {len(out)} pages -> {args.out} ({len(jobs)} shots, {time.time() - t0:.0f}s)", file=sys.stderr)
    else:
        print(raw)


if __name__ == "__main__":
    main()
