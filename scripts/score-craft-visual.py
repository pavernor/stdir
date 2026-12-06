#!/usr/bin/env python3
"""CLI siap pakai untuk Craft Verifier v2 Multimodal (Structural + Frozen DINOv2 & SigLIP).

Mendukung dua mode input:
  1. Direktori hasil probe (memuat `trace.json` + `screenshots/`) → Multimodal Fusion
     (skor struktural + skor visual DINOv2/SigLIP + skor gabungan + alasan fitur & konsep visual).
  2. Berkas screenshot tunggal (`.png` / `.jpg`) → Visual-only mode (tanpa trace.json).

Contoh pemakaian:
  npm run craft:score-visual -- runs/cohort75/cuberto
  npm run craft:score-visual -- --rank runs/cohort75/cuberto runs/cohort-new/linear runs/cohort75/overreacted
  npm run craft:score-visual -- --recipe siglip_static_hero runs/cohort75/lume-land
  npm run craft:score-visual -- experiments/taste-01/control/house-ui.png
"""
import argparse
import json
import os
import sys

import numpy as np
import torch
from PIL import Image
from torchvision import transforms

ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
sys.path.insert(0, os.path.join(ROOT, "experiments", "verifier-05"))
import extract_rich as E

DEFAULT_V2_MODEL = os.path.join(ROOT, "models", "craft-verifier-v2-multimodal.json")
STOPS = ("step_0.0.png", "step_0.25.png", "step_0.5.png", "step_0.75.png")


def sigmoid(x):
    return float(1.0 / (1.0 + np.exp(-x)))


def score_structural(trace_path, v1_model, profile_name="full"):
    trace = json.load(open(trace_path, encoding="utf-8"))
    row = E.extract_features_from_trace(trace, source_path=trace_path)
    p = v1_model["profiles"][profile_name]
    feats = p["features"]
    imp = np.asarray(p["impute_median"], dtype=np.float64)
    mu = np.asarray(p["scaler_mean"], dtype=np.float64)
    sd = np.asarray(p["scaler_scale"], dtype=np.float64)
    w = np.asarray(p["weights"], dtype=np.float64)

    contribs = []
    logit = float(p["intercept"])
    for i, k in enumerate(feats):
        raw = row["features"].get(k)
        val = imp[i] if raw is None else float(raw)
        z = (val - mu[i]) / (sd[i] if sd[i] != 0 else 1.0)
        c = float(z * w[i])
        logit += c
        meta = v1_model["featureMeta"].get(k, {})
        contribs.append({
            "feature": k,
            "label": meta.get("label", k),
            "contribution": c,
            "message": meta.get("low_msg", k) if c < 0 else meta.get("high_msg", k),
        })
    cal = p["calibration"]
    prob = sigmoid(cal["platt_a"] * logit + cal["platt_b"])
    neg = sorted([c for c in contribs if c["contribution"] < -0.05], key=lambda x: x["contribution"])[:3]
    pos = sorted([c for c in contribs if c["contribution"] > 0.05], key=lambda x: -x["contribution"])[:3]
    return {"logit": logit, "score": prob, "n_elements": row["n_elements"], "slug": row["slug"], "neg": neg, "pos": pos}


def eval_visual_branch(branch, vec):
    w = np.asarray(branch["weights"], dtype=np.float64)
    if branch["kind"] == "unit_emb_linear":
        logit = float(np.dot(vec, w) + float(branch["intercept"]))
    else:
        mu = np.asarray(branch["scaler_mean"], dtype=np.float64)
        sd = np.asarray(branch["scaler_scale"], dtype=np.float64)
        z = (vec - mu) / np.where(sd == 0, 1.0, sd)
        logit = float(np.dot(z, w) + float(branch["intercept"]))
    cal = branch["calibration"]
    return logit, sigmoid(cal["platt_a"] * logit + cal["platt_b"])


def resolve_target(target):
    full = os.path.abspath(target)
    if os.path.isfile(full) and full.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
        return {"kind": "image", "target": target, "trace": None, "shots": [full]}
    if os.path.isfile(full) and full.lower().endswith(".json"):
        base = os.path.dirname(full)
        sd = os.path.join(base, "screenshots")
        shots = []
        if os.path.isdir(sd):
            avail = sorted(f for f in os.listdir(sd) if f.endswith((".png", ".jpg", ".webp")))
            ordered = (["step_0.0.png"] + [f for f in avail if f != "step_0.0.png"]) if "step_0.0.png" in avail else avail
            shots = [os.path.join(sd, f) for f in ordered[:4]]
        return {"kind": "trace", "target": target, "trace": full, "shots": shots}
    if os.path.isdir(full):
        tr = os.path.join(full, "trace.json")
        if not os.path.isfile(tr):
            tr = os.path.join(full, ".probe", "trace.json")
        if os.path.isfile(tr):
            return resolve_target(tr)
        # Directory of images?
        imgs = sorted(os.path.join(full, f) for f in os.listdir(full) if f.lower().endswith((".png", ".jpg", ".webp")))
        if imgs:
            return {"kind": "image", "target": target, "trace": None, "shots": imgs[:4]}
    raise FileNotFoundError(f"Tidak ditemukan trace.json atau gambar di: {target}")


def main():
    parser = argparse.ArgumentParser(description="Craft Verifier v2 Multimodal (Structural + Frozen DINOv2 & SigLIP)")
    parser.add_argument("targets", nargs="+", help="Direktori probe, trace.json, atau berkas screenshot (.png/.jpg)")
    parser.add_argument("--recipe", default="siglip_full", choices=["siglip_full", "siglip_static_hero", "triple_full", "visual_only_ensemble"])
    parser.add_argument("--model", default=DEFAULT_V2_MODEL)
    parser.add_argument("--rank", action="store_true", help="Urutkan kandidat dari skor tertinggi ke terendah (Best-of-N)")
    parser.add_argument("--json", action="store_true", help="Keluaran JSON terstruktur")
    args = parser.parse_args()

    torch.set_num_threads(min(8, os.cpu_count() or 4))
    v2 = json.load(open(args.model, encoding="utf-8"))
    v1_path = os.path.join(ROOT, v2["structuralModelPath"])
    v1 = json.load(open(v1_path, encoding="utf-8"))
    recipe = v2["fusionRecipes"][args.recipe]

    need_dino = any(k.startswith("dino_") for k in recipe)
    need_siglip = any(k.startswith("siglip_") for k in recipe) or True  # always compute SigLIP concepts for explainability
    hero_only = all(k.endswith("_hero") for k in recipe if k.startswith(("dino_", "siglip_")))

    resolved = [resolve_target(t) for t in args.targets]
    if hero_only:
        for r in resolved:
            r["shots"] = r["shots"][:1]
    has_any_shots = any(r["shots"] for r in resolved)

    dino_model = dino_tf = None
    if need_dino and has_any_shots:
        import timm
        dname = v2["backbones"]["dino_model_name"]
        dsize = int(v2["backbones"]["dino_img_size"])
        dino_model = timm.create_model(dname, pretrained=True, num_classes=0, dynamic_img_size=True).eval()
        dino_tf = transforms.Compose([
            transforms.Resize((dsize, dsize), interpolation=transforms.InterpolationMode.BICUBIC),
            transforms.ToTensor(),
            transforms.Normalize(mean=(0.485, 0.456, 0.406), std=(0.229, 0.224, 0.225)),
        ])

    sig_model = sig_tf = text_embs_np = None
    prompt_keys = v2["promptKeys"]
    if need_siglip and has_any_shots:
        import open_clip
        sig_model, _, sig_tf = open_clip.create_model_and_transforms(
            v2["backbones"]["siglip_model_name"], pretrained=v2["backbones"]["siglip_pretrained"]
        )
        sig_model.eval()
        cached_npz = os.path.join(ROOT, "experiments", "verifier-06", "embeddings.npz")
        if os.path.isfile(cached_npz):
            text_embs_np = np.load(cached_npz)["siglip_text_embs"].astype(np.float64)
        else:
            sig_tok = open_clip.get_tokenizer(v2["backbones"]["siglip_model_name"])
            with torch.no_grad():
                te = sig_model.encode_text(sig_tok([v2["conceptPrompts"][k] for k in prompt_keys]))
                text_embs_np = (te / te.norm(dim=-1, keepdim=True)).cpu().numpy().astype(np.float64)

    def encode_images(paths, tf, fn):
        tensors = []
        for p in paths:
            with Image.open(p) as im:
                tensors.append(tf(im.convert("RGB")))
        with torch.no_grad():
            batch = torch.stack(tensors, dim=0)
            vecs = fn(batch).cpu().numpy().astype(np.float64)
        norms = np.linalg.norm(vecs, axis=1, keepdims=True) + 1e-9
        vecs = vecs / norms
        hero = vecs[0]
        multi = vecs.mean(axis=0)
        multi /= (np.linalg.norm(multi) + 1e-9)
        return hero, multi

    results = []
    for item in resolved:
        struct_res = None
        if item["trace"]:
            s_prof = "static" if "struct_static" in recipe else "full"
            struct_res = score_structural(item["trace"], v1, profile_name=s_prof)

        visual_scores = {}
        visual_logits_norm = {}
        top_concepts = []
        if item["shots"]:
            if dino_model is not None:
                dh, dm = encode_images(item["shots"], dino_tf, dino_model)
                for bk, vec in (("dino_hero", dh), ("dino_multi", dm)):
                    lg, pr = eval_visual_branch(v2["visualBranches"][bk], vec)
                    visual_scores[bk] = pr
                    visual_logits_norm[bk] = lg / v2["visualBranches"][bk]["logit_sd"]
            if sig_model is not None:
                sh, sm = encode_images(item["shots"], sig_tf, sig_model.encode_image)
                for bk, vec in (("siglip_hero", sh), ("siglip_multi", sm)):
                    lg, pr = eval_visual_branch(v2["visualBranches"][bk], vec)
                    visual_scores[bk] = pr
                    visual_logits_norm[bk] = lg / v2["visualBranches"][bk]["logit_sd"]
                sims = sm @ text_embs_np.T
                top_concepts = sorted(
                    [(prompt_keys[i], float(sims[i])) for i in range(len(prompt_keys))],
                    key=lambda x: -x[1],
                )[:4]

        # Fuse available branches according to recipe (graceful fallback if trace or shots missing)
        temp = float(recipe.get("temperature", 2.0))
        num, den = 0.0, 0.0
        used_branches = {}
        for k, bw in recipe.items():
            if k == "temperature":
                continue
            if k == "struct_full" and struct_res is not None:
                num += bw * (struct_res["logit"] / v2["structuralLogitSd"]["full"])
                den += bw
                used_branches[k] = round(struct_res["score"], 4)
            elif k == "struct_static" and struct_res is not None:
                num += bw * (struct_res["logit"] / v2["structuralLogitSd"]["static"])
                den += bw
                used_branches[k] = round(struct_res["score"], 4)
            elif k in visual_logits_norm:
                num += bw * visual_logits_norm[k]
                den += bw
                used_branches[k] = round(visual_scores[k], 4)

        # If only a single branch is available (e.g., standalone screenshot without trace.json),
        # preserve its exact Platt-calibrated probability directly instead of re-tempering.
        if len(used_branches) == 1:
            fused_score = float(next(iter(used_branches.values())))
        else:
            fused_logit = (num / max(den, 1e-9)) * temp
            fused_score = sigmoid(fused_logit)
        th = v2["thresholds"]
        band = "curated" if fused_score >= th["curated"] else ("generic" if fused_score <= th["generic"] else "borderline")

        results.append({
            "target": item["target"],
            "recipe": args.recipe,
            "score": round(fused_score, 4),
            "band": band,
            "branches": used_branches,
            "n_shots": len(item["shots"]),
            "n_elements": struct_res["n_elements"] if struct_res else None,
            "top_visual_concepts": [{"concept": c, "cosine": round(v, 4)} for c, v in top_concepts],
            "structural_negatives": struct_res["neg"] if struct_res else [],
            "structural_positives": struct_res["pos"] if struct_res else [],
        })

    if args.rank:
        results.sort(key=lambda r: -r["score"])

    if args.json:
        print(json.dumps(results[0] if (len(results) == 1 and not args.rank) else results, indent=2))
        return

    if args.rank and len(results) > 1:
        print(f"=== Multimodal Best-of-N Ranking ({len(results)} kandidat | {args.recipe}) ===")
        for idx, r in enumerate(results, 1):
            bstr = ", ".join(f"{k}={v:.3f}" for k, v in r["branches"].items())
            print(f"{idx}. {r['score']:.3f} [{r['band']:10s}]  {r['target']}  ({bstr})")
        print()

    for r in results:
        bstr = ", ".join(f"{k}={v:.3f}" for k, v in r["branches"].items())
        print(f"[craft-v2-multimodal | {r['recipe']}] {r['target']}: score={r['score']:.3f} ({r['band'].upper()}) | {bstr}")
        if r["top_visual_concepts"]:
            cstr = ", ".join(f"{x['concept']}={x['cosine']:.3f}" for x in r["top_visual_concepts"])
            print(f"  Konsep visual SigLIP teratas: {cstr}")
        if r["structural_negatives"]:
            print("  Penarik struktural ke arah generik:")
            for n in r["structural_negatives"]:
                print(f"    - {n['feature']} ({n['contribution']:+.2f}): {n['message']}")
        if len(results) > 1:
            print()


if __name__ == "__main__":
    main()
