#!/usr/bin/env python3
"""verifier-06 — fast batched CPU extractor for frozen DINOv2 (336px) + SigLIP (224/256px)
visual embeddings and zero-shot design concept scores from cached multi-stop screenshots.

Outputs: `experiments/verifier-06/embeddings.npz` + `experiments/verifier-06/visual-meta.json`.
"""
import json
import os
import time

import numpy as np
import torch
from PIL import Image
from torchvision import transforms

HERE = os.path.dirname(os.path.abspath(__file__))
SHOTS_DIR = os.path.join(HERE, "shots")
MANIFEST_PATH = os.path.join(HERE, "shots-manifest.json")
OUT_NPZ = os.path.join(HERE, "embeddings.npz")
OUT_META = os.path.join(HERE, "visual-meta.json")

DINO_MODEL_NAME = "vit_small_patch14_dinov2.lvd142m"
DINO_IMG_SIZE = 336  # multiple of 14 (24x24 patches), 5x faster than 518 on CPU
SIGLIP_MODEL_NAME = "ViT-B-16-SigLIP"
SIGLIP_PRETRAINED = "webli"
BATCH_SIZE = 16

CONCEPT_PROMPTS = {
    "zs_editorial_award": "an award-winning bespoke editorial website with bold art direction and custom typography",
    "zs_monumental_type": "a web page featuring monumental oversized display typography as a graphic element",
    "zs_designed_space": "a minimalist website with intentional negative space and refined visual composition",
    "zs_bespoke_visual": "a high-craft creative studio portfolio website with distinctive photography or 3D artwork",
    "zs_generic_template": "a generic cookie-cutter Bootstrap or WordPress website template with standard layout",
    "zs_generic_saas": "a standard generic SaaS landing page with three symmetric feature cards and stock icons",
    "zs_admin_dashboard": "a dense software admin dashboard with sidebar navigation, KPI widgets, and data tables",
    "zs_doc_gallery": "a UI component library documentation page showing code previews and widgets",
    "zs_cluttered_blog": "a cluttered traditional blog webpage with crowded text columns and default styling",
    "zs_clean_product": "a sleek modern software product website with crisp typography and dark or subtle UI polish",
}


def pixel_stats(img: Image.Image):
    small = img.convert("RGB").resize((240, 150), Image.Resampling.BILINEAR)
    arr = np.asarray(small, dtype=np.float32) / 255.0
    luma = 0.2126 * arr[:, :, 0] + 0.7152 * arr[:, :, 1] + 0.0722 * arr[:, :, 2]
    mx = arr.max(axis=2)
    mn = arr.min(axis=2)
    sat = np.where(mx > 1e-5, (mx - mn) / np.maximum(mx, 1e-5), 0.0)
    gx = np.abs(np.diff(luma, axis=1)).mean()
    gy = np.abs(np.diff(luma, axis=0)).mean()
    return {
        "mean_luma": float(luma.mean()),
        "std_luma": float(luma.std()),
        "dark_frac": float((luma < 0.2).mean()),
        "light_frac": float((luma > 0.8).mean()),
        "mean_sat": float(sat.mean()),
        "edge_density": float(0.5 * (gx + gy)),
    }


def encode_batched(paths, tf, fn, grayscale=False):
    out = []
    with torch.no_grad():
        for start in range(0, len(paths), BATCH_SIZE):
            chunk = paths[start:start + BATCH_SIZE]
            tensors = []
            for p in chunk:
                with Image.open(p) as im:
                    rgb = im.convert("L").convert("RGB") if grayscale else im.convert("RGB")
                    tensors.append(tf(rgb))
            batch = torch.stack(tensors, dim=0)
            vecs = fn(batch).cpu().numpy().astype(np.float32)
            norms = np.linalg.norm(vecs, axis=1, keepdims=True) + 1e-9
            out.append(vecs / norms)
    return np.vstack(out)


def main():
    torch.set_num_threads(min(10, os.cpu_count() or 4))
    t0 = time.time()
    manifest = json.load(open(MANIFEST_PATH, encoding="utf-8"))
    print(f"Loaded manifest: {len(manifest)} sites", flush=True)

    pix_rows = []
    flat_paths = []
    site_slices = []
    hero_paths = []
    for m in manifest:
        d = os.path.join(SHOTS_DIR, m["id"])
        files = m["files"]
        ordered = (["step_0.0.png"] + [f for f in files if f != "step_0.0.png"]) if "step_0.0.png" in files else list(files)
        stops = [os.path.join(d, fn) for fn in ordered[:4]]
        start = len(flat_paths)
        flat_paths.extend(stops)
        site_slices.append((start, len(flat_paths)))
        hero_paths.append(stops[0])
        with Image.open(stops[0]) as im:
            pix_rows.append(pixel_stats(im))

    def pool_sites(flat_vecs):
        hero = np.stack([flat_vecs[s] for s, _ in site_slices], axis=0).astype(np.float32)
        multi = []
        for s, e in site_slices:
            mv = flat_vecs[s:e].mean(axis=0)
            mv /= (np.linalg.norm(mv) + 1e-9)
            multi.append(mv)
        return hero, np.stack(multi, axis=0).astype(np.float32)

    # 1. Frozen DINOv2 (batched, 336px)
    import timm
    print(f"Loading frozen DINOv2 ({DINO_MODEL_NAME} @ {DINO_IMG_SIZE}px)...", flush=True)
    dino = timm.create_model(DINO_MODEL_NAME, pretrained=True, num_classes=0, dynamic_img_size=True)
    dino.eval()
    dino_tf = transforms.Compose([
        transforms.Resize((DINO_IMG_SIZE, DINO_IMG_SIZE), interpolation=transforms.InterpolationMode.BICUBIC),
        transforms.ToTensor(),
        transforms.Normalize(mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225)),
    ])
    print(f"Encoding DINOv2 on {len(flat_paths)} PNGs (batch={BATCH_SIZE})...", flush=True)
    dino_flat = encode_batched(flat_paths, dino_tf, dino)
    dino_hero, dino_multi = pool_sites(dino_flat)
    print(f"  DINOv2 color done: {dino_multi.shape} ({time.time()-t0:.1f}s)", flush=True)

    print(f"Encoding DINOv2 grayscale hero on {len(hero_paths)} PNGs...", flush=True)
    dino_gray = encode_batched(hero_paths, dino_tf, dino, grayscale=True)
    print(f"  DINOv2 grayscale done: {dino_gray.shape} ({time.time()-t0:.1f}s)", flush=True)
    del dino

    # 2. Frozen SigLIP (batched) + zero-shot concepts
    import open_clip
    print(f"Loading frozen SigLIP ({SIGLIP_MODEL_NAME}, {SIGLIP_PRETRAINED})...", flush=True)
    sig_model, _, sig_tf = open_clip.create_model_and_transforms(SIGLIP_MODEL_NAME, pretrained=SIGLIP_PRETRAINED)
    sig_tok = open_clip.get_tokenizer(SIGLIP_MODEL_NAME)
    sig_model.eval()

    prompt_keys = list(CONCEPT_PROMPTS.keys())
    with torch.no_grad():
        toks = sig_tok([CONCEPT_PROMPTS[k] for k in prompt_keys])
        text_embs = sig_model.encode_text(toks)
        text_embs = text_embs / text_embs.norm(dim=-1, keepdim=True)
        text_embs_np = text_embs.numpy().astype(np.float32)

    print(f"Encoding SigLIP on {len(flat_paths)} PNGs (batch={BATCH_SIZE})...", flush=True)
    sig_flat = encode_batched(flat_paths, sig_tf, sig_model.encode_image)
    sig_hero, sig_multi = pool_sites(sig_flat)
    zs_hero = sig_hero @ text_embs_np.T
    zs_multi = sig_multi @ text_embs_np.T
    print(f"  SigLIP done: {sig_multi.shape} ({time.time()-t0:.1f}s)", flush=True)

    ids = np.array([m["id"] for m in manifest])
    np.savez_compressed(
        OUT_NPZ,
        ids=ids,
        dino_hero=dino_hero,
        dino_multi=dino_multi,
        dino_gray=dino_gray,
        siglip_hero=sig_hero,
        siglip_multi=sig_multi,
        siglip_text_embs=text_embs_np,
        zs_hero=zs_hero,
        zs_multi=zs_multi,
    )
    meta = {
        "n_sites": len(manifest),
        "backbones": {
            "dino": f"timm:{DINO_MODEL_NAME}@{DINO_IMG_SIZE}",
            "dino_model_name": DINO_MODEL_NAME,
            "dino_img_size": DINO_IMG_SIZE,
            "siglip": f"open_clip:{SIGLIP_MODEL_NAME}:{SIGLIP_PRETRAINED}",
            "siglip_model_name": SIGLIP_MODEL_NAME,
            "siglip_pretrained": SIGLIP_PRETRAINED,
        },
        "prompt_keys": prompt_keys,
        "concept_prompts": CONCEPT_PROMPTS,
        "sites": [
            {
                **m,
                "pixel_stats": pix_rows[i],
                "zs_hero": {k: round(float(zs_hero[i, j]), 5) for j, k in enumerate(prompt_keys)},
                "zs_multi": {k: round(float(zs_multi[i, j]), 5) for j, k in enumerate(prompt_keys)},
            }
            for i, m in enumerate(manifest)
        ],
    }
    with open(OUT_META, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=1)
    print(f"Saved embeddings -> {OUT_NPZ} & meta -> {OUT_META} in {time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
