#!/usr/bin/env python3
"""verifier-06 — Multimodal Visual (Frozen DINOv2 & SigLIP) + Structural Fusion benchmark,
visual confounding audit (grayscale, within-light-mode, within-dark-mode), and export of
`models/craft-verifier-v2-multimodal.json`.
"""
import json
import os
import sys
from datetime import datetime, timezone

import numpy as np
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "experiments", "verifier-05"))
import train_craft_v1 as M

EMB_PATH = os.path.join(HERE, "embeddings.npz")
META_PATH = os.path.join(HERE, "visual-meta.json")
MODEL_V1_PATH = os.path.join(ROOT, "models", "craft-verifier-v1.json")
MODEL_V2_OUT = os.path.join(ROOT, "models", "craft-verifier-v2-multimodal.json")
BENCH_OUT = os.path.join(HERE, "benchmark-06.json")

SEEDS = tuple(range(20))
FOLDS = 5


def align_data():
    cur100, cur_lt, gen_all, ctrl, _ = M.load_datasets()
    cur_clean = [r for r in cur100 if r["genre"] != "curated_template_noise"]
    gen_standalone = [r for r in gen_all if r["genre"] in ("generic_classic_standalone", "generic_modern_standalone")]

    npz = np.load(EMB_PATH, allow_pickle=False)
    vmeta = json.load(open(META_PATH, encoding="utf-8"))
    id_to_idx = {str(x): i for i, x in enumerate(npz["ids"].tolist())}
    id_to_pix = {s["id"]: s["pixel_stats"] for s in vmeta["sites"]}

    def attach(rows):
        out = []
        for r in rows:
            idx = id_to_idx.get(r["id"])
            if idx is None:
                continue
            item = dict(r)
            item["v_idx"] = idx
            item["pixel_stats"] = id_to_pix[r["id"]]
            out.append(item)
        return out

    return (
        attach(cur_clean),
        attach(cur_lt),
        attach(gen_all),
        attach(gen_standalone),
        attach(ctrl),
        npz,
        vmeta,
    )


def get_visual_X(rows, npz, key):
    idxs = [r["v_idx"] for r in rows]
    if key == "pixel_luma":
        ks = ["mean_luma", "std_luma", "dark_frac", "light_frac", "mean_sat", "edge_density"]
        return np.asarray([[r["pixel_stats"][k] for k in ks] for r in rows], dtype=np.float64)
    return np.asarray(npz[key][idxs], dtype=np.float64)


def fit_branch(X_tr, y_tr, kind, C):
    if kind == "struct":
        pipe = make_pipeline(
            SimpleImputer(strategy="median"),
            StandardScaler(),
            LogisticRegression(C=C, max_iter=1000, class_weight="balanced"),
        )
    elif kind == "emb":
        # Embeddings are already L2-normalized unit vectors; do NOT standardize each of 768 noisy dims equally!
        pipe = LogisticRegression(C=C, max_iter=1000, class_weight="balanced")
    else:
        pipe = make_pipeline(
            StandardScaler(),
            LogisticRegression(C=C, max_iter=1000, class_weight="balanced"),
        )
    pipe.fit(X_tr, y_tr)
    return pipe


def eval_multimodal_cv(pos_rows, neg_rows, npz, spec, seeds=SEEDS):
    """spec = list of (weight, source_type, key_or_feats, C) for late logit fusion.
    Each branch is fitted strictly inside each training fold, standardized by its own
    training-fold logit SD, and combined linearly with fixed weights (zero meta-overfitting!).
    """
    combined = list(pos_rows) + list(neg_rows)
    y_all = np.asarray([1] * len(pos_rows) + [0] * len(neg_rows), dtype=np.int64)

    branch_mats = []
    for _, stype, key, _ in spec:
        if stype == "struct":
            branch_mats.append(M.to_matrix(combined, key))
        else:
            branch_mats.append(get_visual_X(combined, npz, key))

    aucs = []
    oof_scores = {r["url"]: [] for r in combined}
    per_domain_fold = {}

    for seed in seeds:
        splits = M.make_domain_folds(combined, FOLDS, seed)
        for fold in range(FOLDS):
            te_set = set(splits[fold])
            tr_idx = [i for i in range(len(combined)) if i not in te_set]
            te_list = splits[fold]
            y_tr, y_te = y_all[tr_idx], y_all[te_list]
            if len(np.unique(y_tr)) < 2 or len(np.unique(y_te)) < 2:
                continue

            fused_logit = np.zeros(len(te_list), dtype=np.float64)
            w_sum = 0.0
            for b_i, (bw, stype, _, cval) in enumerate(spec):
                X = branch_mats[b_i]
                clf = fit_branch(X[tr_idx], y_tr, stype, cval)
                tr_logits = clf.decision_function(X[tr_idx])
                te_logits = clf.decision_function(X[te_list])
                # Normalize branch logit scale on training fold so 50/50 fusion is scale-invariant
                l_sd = float(np.std(tr_logits))
                if l_sd < 1e-6:
                    l_sd = 1.0
                fused_logit += bw * (te_logits / l_sd)
                w_sum += bw
            fused_logit = fused_logit / max(w_sum, 1e-9) * 2.0  # preserve readable logit temperature
            probs = 1.0 / (1.0 + np.exp(-fused_logit))
            aucs.append(float(roc_auc_score(y_te, probs)))

            te_pos_scores = [float(probs[k]) for k, idx in enumerate(te_list) if y_all[idx] == 1]
            for k, idx in enumerate(te_list):
                r = combined[idx]
                oof_scores[r["url"]].append(float(probs[k]))
                if y_all[idx] == 0:
                    entry = per_domain_fold.setdefault(r["domain"], {"pos": [], "neg": []})
                    entry["neg"].append(float(probs[k]))
            for d in {combined[idx]["domain"] for idx in te_list if y_all[idx] == 0}:
                per_domain_fold[d]["pos"].extend(te_pos_scores)

    oof_by_url = {r["url"]: float(np.mean(oof_scores[r["url"]])) for r in combined if oof_scores[r["url"]]}
    oof_y = np.asarray([r["binary_label"] for r in combined if r["url"] in oof_by_url])
    oof_p = np.asarray([oof_by_url[r["url"]] for r in combined if r["url"] in oof_by_url])
    oof_auc = float(roc_auc_score(oof_y, oof_p))

    per_source = {}
    for d, vals in sorted(per_domain_fold.items()):
        if vals["pos"] and vals["neg"]:
            per_source[d] = float(roc_auc_score([1] * len(vals["pos"]) + [0] * len(vals["neg"]), vals["pos"] + vals["neg"]))
    src_vals = list(per_source.values())

    cur_oof = [oof_by_url[r["url"]] for r in pos_rows if r["url"] in oof_by_url]
    framer_oof = [oof_by_url[r["url"]] for r in neg_rows if r["domain"] == "framer.website" and r["url"] in oof_by_url]
    framer_auc = float(roc_auc_score([1] * len(cur_oof) + [0] * len(framer_oof), cur_oof + framer_oof)) if framer_oof else float("nan")
    min_scores = [oof_by_url[r["url"]] for r in pos_rows if r["genre"] == "curated_minimalist_saas" and r["url"] in oof_by_url]

    # Confounding audit: within-light-mode (mean_luma > 0.5) & within-dark-mode (mean_luma <= 0.5)
    light_y = [r["binary_label"] for r in combined if r["url"] in oof_by_url and r["pixel_stats"]["mean_luma"] > 0.5]
    light_p = [oof_by_url[r["url"]] for r in combined if r["url"] in oof_by_url and r["pixel_stats"]["mean_luma"] > 0.5]
    dark_y = [r["binary_label"] for r in combined if r["url"] in oof_by_url and r["pixel_stats"]["mean_luma"] <= 0.5]
    dark_p = [oof_by_url[r["url"]] for r in combined if r["url"] in oof_by_url and r["pixel_stats"]["mean_luma"] <= 0.5]
    light_auc = float(roc_auc_score(light_y, light_p)) if len(set(light_y)) == 2 else float("nan")
    dark_auc = float(roc_auc_score(dark_y, dark_p)) if len(set(dark_y)) == 2 else float("nan")

    dark_fracs = np.asarray([r["pixel_stats"]["dark_frac"] for r in combined if r["url"] in oof_by_url])
    dark_corr = float(np.corrcoef(oof_p, dark_fracs)[0, 1])

    return {
        "auc_mean": float(np.mean(aucs)),
        "auc_sd": float(np.std(aucs, ddof=1)),
        "oof_auc": oof_auc,
        "src_min": float(np.min(src_vals)) if src_vals else float("nan"),
        "src_med": float(np.median(src_vals)) if src_vals else float("nan"),
        "per_source": per_source,
        "framer_oof_auc": framer_auc,
        "minimalist_mean_score": float(np.mean(min_scores)) if min_scores else float("nan"),
        "minimalist_pass_50": float(np.mean([s >= 0.5 for s in min_scores])) if min_scores else float("nan"),
        "light_only_auc": light_auc,
        "dark_only_auc": dark_auc,
        "corr_with_dark_frac": dark_corr,
        "oof_by_url": oof_by_url,
    }


def export_visual_branch(pos_rows, neg_rows, npz, key, kind, C):
    combined = list(pos_rows) + list(neg_rows)
    X = get_visual_X(combined, npz, key)
    y = np.asarray([1] * len(pos_rows) + [0] * len(neg_rows), dtype=np.int64)
    clf = fit_branch(X, y, kind, C)
    tr_logits = clf.decision_function(X)
    logit_sd = float(np.std(tr_logits)) or 1.0

    # Prior-neutral OOF Platt calibration
    oof_l, oof_y = [], []
    for seed in SEEDS[:10]:
        splits = M.make_domain_folds(combined, FOLDS, seed)
        for fold in range(FOLDS):
            te_set = set(splits[fold])
            tr_idx = [i for i in range(len(combined)) if i not in te_set]
            te_list = splits[fold]
            if len(np.unique(y[tr_idx])) < 2 or len(np.unique(y[te_list])) < 2:
                continue
            c = fit_branch(X[tr_idx], y[tr_idx], kind, C)
            oof_l.extend(c.decision_function(X[te_list]).tolist())
            oof_y.extend(y[te_list].tolist())
    ol = np.asarray(oof_l).reshape(-1, 1)
    oy = np.asarray(oof_y)
    cal = LogisticRegression(C=10.0, max_iter=1000, class_weight="balanced").fit(ol, oy)
    sw = np.where(oy == 1, 0.5 / max((oy == 1).mean(), 1e-9), 0.5 / max((oy == 0).mean(), 1e-9))
    b_raw = float(brier_score_loss(oy, 1.0 / (1.0 + np.exp(-ol.ravel())), sample_weight=sw))
    b_cal = float(brier_score_loss(oy, 1.0 / (1.0 + np.exp(-(float(cal.coef_[0][0]) * ol.ravel() + float(cal.intercept_[0])))), sample_weight=sw))
    cal_a, cal_b = (float(cal.coef_[0][0]), float(cal.intercept_[0])) if b_cal < b_raw else (1.0, 0.0)

    if kind == "emb":
        lr = clf
        return {
            "kind": "unit_emb_linear",
            "embedding_key": key,
            "dim": int(X.shape[1]),
            "weights": [round(float(v), 7) for v in lr.coef_[0]],
            "intercept": round(float(lr.intercept_[0]), 7),
            "logit_sd": round(logit_sd, 7),
            "calibration": {"platt_a": round(cal_a, 7), "platt_b": round(cal_b, 7), "oof_brier": round(min(b_raw, b_cal), 4)},
        }
    sc = clf.named_steps["standardscaler"]
    lr = clf.named_steps["logisticregression"]
    return {
        "kind": "scaled_linear",
        "embedding_key": key,
        "dim": int(X.shape[1]),
        "scaler_mean": [round(float(v), 7) for v in sc.mean_],
        "scaler_scale": [round(float(v), 7) for v in sc.scale_],
        "weights": [round(float(v), 7) for v in lr.coef_[0]],
        "intercept": round(float(lr.intercept_[0]), 7),
        "logit_sd": round(logit_sd, 7),
        "calibration": {"platt_a": round(cal_a, 7), "platt_b": round(cal_b, 7), "oof_brier": round(min(b_raw, b_cal), 4)},
    }


def main():
    cur_clean, cur_lt, gen_all, gen_st, ctrl, npz, vmeta = align_data()
    print(f"ALIGNED MULTIMODAL CORPUS: cur_clean={len(cur_clean)}, cur_<100={len(cur_lt)}, gen_all={len(gen_all)}, gen_standalone={len(gen_st)}, ctrl={len(ctrl)}")

    # Print light/dark distribution so confounding audit is transparent
    for lbl, grp in [("Curated (51)", cur_clean), ("Gen-All (39)", gen_all), ("Gen-Standalone (23)", gen_st)]:
        n_dark = sum(r["pixel_stats"]["mean_luma"] <= 0.5 for r in grp)
        print(f"  {lbl:20s}: dark (luma<=0.5) = {n_dark}/{len(grp)} ({100*n_dark/len(grp):.0f}%) | mean_luma={np.mean([r['pixel_stats']['mean_luma'] for r in grp]):.3f}")

    arms = {
        # Structural baselines (craft-v1)
        "S1_static (17)": [(1.0, "struct", M.FEATS_STATIC_PROD, 0.3)],
        "S2_full (22)": [(1.0, "struct", M.FEATS_FULL_PROD, 0.25)],
        # Visual confounding floor
        "V1_pixel_luma (6)": [(1.0, "scaled", "pixel_luma", 0.5)],
        # Frozen DINOv2 (pure visual composition)
        "V2_dino_hero (384)": [(1.0, "emb", "dino_hero", 2.0)],
        "V3_dino_multi (384)": [(1.0, "emb", "dino_multi", 2.0)],
        "V4_dino_gray (384)": [(1.0, "emb", "dino_gray", 2.0)],
        # Frozen SigLIP (vision-language + zero-shot concepts)
        "V5_siglip_zs_hero (10)": [(1.0, "scaled", "zs_hero", 0.3)],
        "V6_siglip_zs_multi (10)": [(1.0, "scaled", "zs_multi", 0.3)],
        "V7_siglip_hero (768)": [(1.0, "emb", "siglip_hero", 3.0)],
        "V8_siglip_multi (768)": [(1.0, "emb", "siglip_multi", 3.0)],
        # Multimodal Late Fusion (zero meta-overfitting, scale-normalized logits)
        "F1_full + dino_multi": [(0.5, "struct", M.FEATS_FULL_PROD, 0.25), (0.5, "emb", "dino_multi", 2.0)],
        "F2_full + siglip_multi": [(0.5, "struct", M.FEATS_FULL_PROD, 0.25), (0.5, "emb", "siglip_multi", 3.0)],
        "F3_full + siglip_zs_multi": [(0.6, "struct", M.FEATS_FULL_PROD, 0.25), (0.4, "scaled", "zs_multi", 0.3)],
        "F4_static + siglip_hero": [(0.5, "struct", M.FEATS_STATIC_PROD, 0.3), (0.5, "emb", "siglip_hero", 3.0)],
        "F5_full + dino + siglip": [(0.4, "struct", M.FEATS_FULL_PROD, 0.25), (0.3, "emb", "dino_multi", 2.0), (0.3, "emb", "siglip_multi", 3.0)],
    }

    bench = {"all_generic": {}, "standalone": {}}
    for ds_name, neg_s in [("all_generic", gen_all), ("standalone", gen_st)]:
        print(f"\n==================== {ds_name.upper()} (51 cur vs {len(neg_s)} gen) ====================")
        print(f"{'Arm':26s} | {'CV AUC':>11s} | {'OOF':>5s} | {'Min/Med':>11s} | {'Fram':>5s} | {'MinSaaS':>9s} | {'Light':>5s} | {'Dark':>5s} | {'rDark':>5s}")
        print("-" * 105)
        for aname, spec in arms.items():
            res = eval_multimodal_cv(cur_clean, neg_s, npz, spec)
            bench[ds_name][aname] = {k: v for k, v in res.items() if k != "oof_by_url"}
            print(
                f"{aname:26s} | {res['auc_mean']:.3f}±{res['auc_sd']:.3f} | {res['oof_auc']:.3f} | "
                f"{res['src_min']:.3f}/{res['src_med']:.3f} | {res['framer_oof_auc']:.3f} | "
                f"{res['minimalist_mean_score']:.2f}({res['minimalist_pass_50']*100:2.0f}%) | "
                f"{res['light_only_auc']:.3f} | {res['dark_only_auc']:.3f} | {res['corr_with_dark_frac']:+.2f}"
            )

    # Print Minimalist SaaS & Framer per-site OOF comparison: S2_full vs V8_siglip_multi vs F5_triple (standalone)
    print("\n==================== PER-SITE OOF: MINIMALIST SAAS & FRAMER (standalone CV) ====================")
    r_s2 = eval_multimodal_cv(cur_clean, gen_st, npz, arms["S2_full (22)"])
    r_v3 = eval_multimodal_cv(cur_clean, gen_st, npz, arms["V3_dino_multi (384)"])
    r_v8 = eval_multimodal_cv(cur_clean, gen_st, npz, arms["V8_siglip_multi (768)"])
    r_f5 = eval_multimodal_cv(cur_clean, gen_st, npz, arms["F5_full + dino + siglip"])

    print("\n  [Minimalist SaaS Curated — want HIGH]")
    for r in sorted([x for x in cur_clean if x["genre"] == "curated_minimalist_saas"], key=lambda x: x["url"]):
        u = r["url"]
        print(f"    {u:46s} | S2={r_s2['oof_by_url'][u]:.3f} | DINO={r_v3['oof_by_url'][u]:.3f} | SigLIP={r_v8['oof_by_url'][u]:.3f} | F5={r_f5['oof_by_url'][u]:.3f}")

    print("\n  [Framer Modern Templates — want LOW]")
    for r in sorted([x for x in gen_st if x["domain"] == "framer.website"], key=lambda x: x["url"]):
        u = r["url"]
        print(f"    {u:46s} | S2={r_s2['oof_by_url'][u]:.3f} | DINO={r_v3['oof_by_url'][u]:.3f} | SigLIP={r_v8['oof_by_url'][u]:.3f} | F5={r_f5['oof_by_url'][u]:.3f}")

    # Zero-shot stress test on control-a30, <100 curated, admin, doc-gallery (trained on standalone 51 vs 23)
    print("\n==================== ZERO-SHOT STRESS TEST (trained on standalone 51 vs 23) ====================")
    # Fit production visual branches + structural logit SD on standalone
    b_sig_multi = export_visual_branch(cur_clean, gen_st, npz, "siglip_multi", "emb", 3.0)
    b_sig_hero = export_visual_branch(cur_clean, gen_st, npz, "siglip_hero", "emb", 3.0)
    b_dino_multi = export_visual_branch(cur_clean, gen_st, npz, "dino_multi", "emb", 2.0)
    b_dino_hero = export_visual_branch(cur_clean, gen_st, npz, "dino_hero", "emb", 2.0)
    b_zs_multi = export_visual_branch(cur_clean, gen_st, npz, "zs_multi", "scaled", 0.3)

    # Also get structural branch logit SDs directly from training set matching craft-verifier-v1.json
    v1_art = json.load(open(MODEL_V1_PATH, encoding="utf-8"))
    def struct_logits(pname, rows):
        p = v1_art["profiles"][pname]
        X = M.to_matrix(rows, p["features"])
        imp = np.asarray(p["impute_median"])
        mu = np.asarray(p["scaler_mean"])
        sd = np.asarray(p["scaler_scale"])
        w = np.asarray(p["weights"])
        X = np.where(np.isnan(X), imp, X)
        Z = (X - mu) / np.where(sd == 0, 1.0, sd)
        return Z @ w + float(p["intercept"])

    tr_comb = cur_clean + gen_st
    sd_struct_full = float(np.std(struct_logits("full", tr_comb))) or 1.0
    sd_struct_static = float(np.std(struct_logits("static", tr_comb))) or 1.0

    def eval_branch(b, rows):
        X = get_visual_X(rows, npz, b["embedding_key"])
        w = np.asarray(b["weights"])
        if b["kind"] == "unit_emb_linear":
            logits = X @ w + float(b["intercept"])
        else:
            Z = (X - np.asarray(b["scaler_mean"])) / np.where(np.asarray(b["scaler_scale"]) == 0, 1.0, np.asarray(b["scaler_scale"]))
            logits = Z @ w + float(b["intercept"])
        probs = 1.0 / (1.0 + np.exp(-(b["calibration"]["platt_a"] * logits + b["calibration"]["platt_b"])))
        return logits, probs

    admin_rows = [r for r in gen_all if r["genre"] == "generic_admin_utility"]
    doc_rows = [r for r in gen_all if r["genre"] == "generic_doc_gallery"]
    for grp_name, rows in [("control-a30 (4)", ctrl), ("<100 curated (8)", cur_lt), ("admin (11)", admin_rows), ("doc-gallery (5)", doc_rows)]:
        ls_full = struct_logits("full", rows) / sd_struct_full
        lv_dino, pv_dino = eval_branch(b_dino_multi, rows)
        lv_sig, pv_sig = eval_branch(b_sig_multi, rows)
        lf_f5 = (0.4 * ls_full + 0.3 * (lv_dino / b_dino_multi["logit_sd"]) + 0.3 * (lv_sig / b_sig_multi["logit_sd"])) * 2.0
        pf_f5 = 1.0 / (1.0 + np.exp(-lf_f5))
        print(f"  {grp_name:18s} | DINO_multi={pv_dino.mean():.3f} | SigLIP_multi={pv_sig.mean():.3f} | F5_fused={pf_f5.mean():.3f} (min={pf_f5.min():.3f}, max={pf_f5.max():.3f})")

    # Export v2 multimodal artifact
    v2_art = {
        "schemaVersion": "craft-verifier-multimodal/2.0",
        "modelVersion": "v2.0.0-multimodal",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "structuralModelPath": "models/craft-verifier-v1.json",
        "backbones": vmeta["backbones"],
        "promptKeys": vmeta["prompt_keys"],
        "conceptPrompts": vmeta["concept_prompts"],
        "structuralLogitSd": {
            "full": round(sd_struct_full, 7),
            "static": round(sd_struct_static, 7),
        },
        "fusionRecipes": {
            "triple_full": {"struct_full": 0.4, "dino_multi": 0.3, "siglip_multi": 0.3, "temperature": 2.0},
            "siglip_full": {"struct_full": 0.5, "siglip_multi": 0.5, "temperature": 2.0},
            "siglip_static_hero": {"struct_static": 0.5, "siglip_hero": 0.5, "temperature": 2.0},
            "visual_only_ensemble": {"dino_multi": 0.5, "siglip_multi": 0.5, "temperature": 2.0},
        },
        "thresholds": {"curated": 0.65, "generic": 0.35},
        "visualBranches": {
            "dino_hero": b_dino_hero,
            "dino_multi": b_dino_multi,
            "siglip_hero": b_sig_hero,
            "siglip_multi": b_sig_multi,
            "zs_multi": b_zs_multi,
        },
        "cvSummary": {
            "all_generic": {k: bench["all_generic"][k] for k in ("S2_full (22)", "V3_dino_multi (384)", "V8_siglip_multi (768)", "F2_full + siglip_multi", "F5_full + dino + siglip")},
            "standalone": {k: bench["standalone"][k] for k in ("S2_full (22)", "V3_dino_multi (384)", "V8_siglip_multi (768)", "F2_full + siglip_multi", "F5_full + dino + siglip")},
        },
    }
    with open(MODEL_V2_OUT, "w", encoding="utf-8") as fh:
        json.dump(v2_art, fh, indent=2)
    with open(BENCH_OUT, "w", encoding="utf-8") as fh:
        json.dump(bench, fh, indent=2, default=float)
    print(f"\nExported multimodal verifier -> {MODEL_V2_OUT} ({os.path.getsize(MODEL_V2_OUT)} bytes)")


if __name__ == "__main__":
    main()
