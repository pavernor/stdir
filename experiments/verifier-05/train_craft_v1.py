#!/usr/bin/env python3
"""verifier-05 / craft-verifier-v1 — benchmark, ablation, calibration, and model export.

Reads `experiments/verifier-05/corpus-rich.json` (extracted from full ST-DIR traces),
evaluates feature tiers with 20-seed × 5-fold domain-grouped CV, checks subgroup
stratification & minimalist curated recall, validates on independent stress sets
(control-a30, eval-direct LLM pages, <100 curated), and exports the white-box
calibrated model artifact to `models/craft-verifier-v1.json`.
"""
import json
import math
import os
import sys
from collections import Counter
from datetime import datetime, timezone

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
CORPUS_PATH = os.path.join(HERE, "corpus-rich.json")
MODEL_OUT = os.path.join(ROOT, "models", "craft-verifier-v1.json")
REPORT_OUT = os.path.join(HERE, "REPORT-05.md")
AUDIT_JSON_OUT = os.path.join(HERE, "benchmark-05.json")

SEEDS = tuple(range(20))
FOLDS = 5
CAP_PER_DOMAIN = 8

# Feature sets aligned with runtime input tiers in src/eval/craft-verifier.ts
FEATS_GEOM_MINIMAL = [
    "type_range",
    "font_entropy",
    "log_font_variety",
    "log_fold_text",
    "asymmetry_true",
    "centered_mass",
    "gap_cv",
    "log_median_gap",
]

FEATS_STATIC_GEOM = [
    "type_range",
    "head_body_ratio",
    "heading_scale",
    "font_entropy",
    "log_font_variety",
    "log_fold_media",
    "log_fold_text",
    "fold_layer_ratio",
    "asymmetry_true",
    "centered_mass",
    "equal_row_fraction",
    "gap_cv",
    "log_median_gap",
    "card_height_cv",
]

FEATS_TYPO_STYLE = [
    "custom_font_flag",
    "neg_tracking_frac",
    "log_weight_variety",
]

FEATS_STYLE = [
    "custom_font_flag",
    "log_scroll_depth",
    "neg_tracking_frac",
    "log_weight_variety",
    "bg_lum_std",
    "text_lum_mean",
]

FEATS_KINETICS = [
    "anim_transform_frac",
    "anim_opacity_frac",
    "local_motion_frac",
    "midpage_pin_frac",
    "log_parallax_diversity",
    "has_webgl",
    "log_captured_fonts",
]

# Production `static` profile (17 features): clean s=0 geometry + typography craftsmanship
# (best balance across standalone AUC 0.913, all AUC 0.938, Framer 0.784, Linear/Stripe/Resend/Raycast >= 0.64)
FEATS_STATIC_PROD = FEATS_STATIC_GEOM + FEATS_TYPO_STYLE

# Production `full` profile (22 features): static_prod + scroll depth, transform/opacity motion, WebGL, captured fonts
# (omits raw pin/parallax counts that Framer templates over-trigger)
FEATS_FULL_PROD = FEATS_STATIC_PROD + [
    "log_scroll_depth",
    "anim_transform_frac",
    "anim_opacity_frac",
    "has_webgl",
    "log_captured_fonts",
]

FEATS_STATIC = FEATS_STATIC_GEOM + FEATS_STYLE
FEATS_FULL = FEATS_STATIC + FEATS_KINETICS

# Human-readable Indonesian + English diagnostic templates for actionable feedback
FEATURE_META = {
    "type_range": {
        "label": "Rentang skala tipografi",
        "direction": "higher_better",
        "low_msg": "Rentang skala tipografi terlalu sempit (display vs body kurang kontras); tingkatkan kontras ukuran judul utama terhadap teks tubuh.",
        "high_msg": "Skala tipografi memiliki hierarki display-ke-body yang kuat.",
    },
    "head_body_ratio": {
        "label": "Rasio judul terhadap teks tubuh",
        "direction": "higher_better",
        "low_msg": "Judul utama terlalu dekat dengan ukuran body text; perbesar skala heading utama.",
        "high_msg": "Rasio heading terhadap body tegas.",
    },
    "heading_scale": {
        "label": "Skala absolut judul utama",
        "direction": "higher_better",
        "low_msg": "Ukuran heading terbesar masih terlalu kecil untuk headline editorial/hero.",
        "high_msg": "Heading utama cukup monumental.",
    },
    "font_entropy": {
        "label": "Entropi distribusi ukuran font",
        "direction": "higher_better",
        "low_msg": "Distribusi ukuran teks terlalu seragam (monoton).",
        "high_msg": "Distribusi hierarki ukuran teks berimbang.",
    },
    "log_font_variety": {
        "label": "Disiplin jumlah ukuran font unik",
        "direction": "lower_better",
        "low_msg": "Terlalu banyak ukuran font unik yang tanggung; rapikan ke sistem skala tipografi yang lebih disiplin (4–6 tingkat).",
        "high_msg": "Jumlah tingkat ukuran font disiplin.",
    },
    "log_fold_media": {
        "label": "Cakupan media hero di atas lipatan",
        "direction": "higher_better",
        "low_msg": "Area di atas lipatan miskin jangkar visual/media hero (gambar, kanvas, atau video).",
        "high_msg": "Area di atas lipatan memiliki jangkar visual/media yang kuat.",
    },
    "log_fold_text": {
        "label": "Cakupan teks di atas lipatan",
        "direction": "neutral",
        "low_msg": "Kepadatan blok teks di atas lipatan kurang selaras dengan profil halaman kurasi.",
        "high_msg": "Kepadatan blok teks di atas lipatan memadai.",
    },
    "fold_layer_ratio": {
        "label": "Kedalaman komposisi lapis hero",
        "direction": "higher_better",
        "low_msg": "Komposisi di atas lipatan terlalu datar (tanpa pelapisan visual/teks di atas media).",
        "high_msg": "Komposisi di atas lipatan berlapis dengan baik.",
    },
    "asymmetry_true": {
        "label": "Asimetri luas kiri–kanan",
        "direction": "neutral",
        "low_msg": "Keseimbangan massa kiri–kanan kurang selaras dengan profil target.",
        "high_msg": "Keseimbangan massa kiri–kanan sesuai profil.",
    },
    "centered_mass": {
        "label": "Fokus massa di poros tengah",
        "direction": "higher_better",
        "low_msg": "Massa visual terlalu tersebar di tepi/sidebar alih-alih membentuk fokus komposisi yang jelas.",
        "high_msg": "Fokus komposisi poros tengah jelas.",
    },
    "equal_row_fraction": {
        "label": "Fraksi baris kartu seragam (anti-klise grid)",
        "direction": "lower_better",
        "low_msg": "Terlalu banyak kartu/media tersusun dalam baris grid seragam (pola klise 3-kolom template); pecah ritme dengan ukuran atau tata letak asimetris.",
        "high_msg": "Tata letak kartu tidak jatuh ke pola grid seragam yang klise.",
    },
    "gap_cv": {
        "label": "Variasi ritme jarak vertikal",
        "direction": "lower_better",
        "low_msg": "Ritme spasi vertikal antar-blok tidak teratur (terlalu liar); rapikan sistem spasi seksi.",
        "high_msg": "Ritme spasi vertikal terjaga.",
    },
    "log_median_gap": {
        "label": "Keleluasaan jarak vertikal antar-blok",
        "direction": "higher_better",
        "low_msg": "Jarak vertikal antar-blok teks terlalu rapat/sesak; tambahkan ruang bernapas (whitespace) antar-seksi.",
        "high_msg": "Ruang bernapas vertikal antar-seksi lega.",
    },
    "card_height_cv": {
        "label": "Variasi tinggi kartu/media",
        "direction": "neutral",
        "low_msg": "Variasi tinggi kartu/media kurang selaras dengan profil target.",
        "high_msg": "Proporsi tinggi kartu/media selaras.",
    },
    "custom_font_flag": {
        "label": "Identitas typeface kustom (non-bawaan)",
        "direction": "higher_better",
        "low_msg": "Halaman hanya memakai font bawaan/template standar (Arial/Roboto/Open Sans/system); gunakan typeface display/editorial yang berkarakter.",
        "high_msg": "Menggunakan identitas typeface kustom.",
    },
    "log_scroll_depth": {
        "label": "Kedalaman narasi scroll",
        "direction": "higher_better",
        "low_msg": "Panjang alur scroll terlalu pendek/dangkal untuk narasi editorial penuh.",
        "high_msg": "Kedalaman alur scroll memadai.",
    },
    "neg_tracking_frac": {
        "label": "Penyetelan tracking negatif (kerning display)",
        "direction": "higher_better",
        "low_msg": "Tidak ada penyetelan letter-spacing ketat pada teks/heading; pertimbangkan tracking sedikit negatif (-0.02em s.d. -0.04em) pada judul besar.",
        "high_msg": "Detail tracking tipografi halus.",
    },
    "log_weight_variety": {
        "label": "Keragaman bobot font",
        "direction": "neutral",
        "low_msg": "Hierarki bobot font kurang optimal.",
        "high_msg": "Hierarki bobot font selaras.",
    },
    "bg_lum_std": {
        "label": "Kontras tonal permukaan antar-seksi",
        "direction": "higher_better",
        "low_msg": "Permukaan latar terlalu seragam sepanjang halaman; gunakan kontras tonal antar-seksi untuk membangun ritme visual.",
        "high_msg": "Kontras tonal permukaan bervariasi dengan baik.",
    },
    "text_lum_mean": {
        "label": "Luminansi rata-rata teks",
        "direction": "neutral",
        "low_msg": "Kontras nada teks kurang selaras dengan profil kurasi.",
        "high_msg": "Nada warna teks selaras.",
    },
    "anim_transform_frac": {
        "label": "Fraksi elemen beranimasi transform scroll",
        "direction": "higher_better",
        "low_msg": "Halaman terlalu statis tanpa transisi transform berbasis scroll; tambahkan koreografi gerak halus yang terikat progres scroll.",
        "high_msg": "Koreografi transform scroll aktif.",
    },
    "anim_opacity_frac": {
        "label": "Fraksi transisi opasitas (reveal)",
        "direction": "higher_better",
        "low_msg": "Minim transisi reveal/opasitas saat seksi masuk viewport.",
        "high_msg": "Transisi reveal opasitas berjalan baik.",
    },
    "local_motion_frac": {
        "label": "Fraksi gerak lokal / paralaks non-pin",
        "direction": "higher_better",
        "low_msg": "Tidak ada gerak paralaks/offset lokal relatif terhadap alur scroll dokumen.",
        "high_msg": "Gerak paralaks/lokal terasa hidup.",
    },
    "midpage_pin_frac": {
        "label": "Elemen terjangkar (sticky/pin) tengah halaman",
        "direction": "higher_better",
        "low_msg": "Tidak ada seksi terjangkar (sticky/pin) untuk narasi bertahap di tengah halaman.",
        "high_msg": "Seksi sticky/pin tengah halaman terdeteksi.",
    },
    "log_parallax_diversity": {
        "label": "Keragaman rasio kecepatan paralaks",
        "direction": "higher_better",
        "low_msg": "Gerak scroll hanya satu kecepatan seragam (tanpa multi-ratio parallax).",
        "high_msg": "Terdapat keragaman rasio kecepatan paralaks.",
    },
    "has_webgl": {
        "label": "Lapisan kanvas WebGL / hybrid",
        "direction": "higher_better",
        "low_msg": "Tidak ada lapisan visual interaktif WebGL/hybrid.",
        "high_msg": "Memiliki lapisan WebGL/hybrid.",
    },
    "log_captured_fonts": {
        "label": "Kelengkapan aset webfont terunduh",
        "direction": "higher_better",
        "low_msg": "Minim berkas webfont autentik yang dimuat halaman.",
        "high_msg": "Memuat berkas webfont autentik.",
    },
}


ADMIN_KW = ("admin", "tabler", "dashboard", "invoice", "analytics", "cart", "design-system", "examples-html")
DOC_GALLERY_DOMAINS = {"shadcn.com", "flowbite.com", "preline.co"}
MODERN_TPL_DOMAINS = {"framer.website", "flowbite.com", "shadcn.com"}
MINIMALIST_SAAS_DOMAINS = {
    "linear.app", "supabase.com", "resend.com", "overreacted.io",
    "brittanychiang.com", "pudding.cool", "superlist.com", "stripe.com", "raycast.com",
}


def classify_genre(row):
    if row["binary_label"] == 1:
        if "template" in (row.get("url") or "").lower():
            return "curated_template_noise"
        if row["domain"] in MINIMALIST_SAAS_DOMAINS:
            return "curated_minimalist_saas"
        return "curated_showcase"
    nm = (row.get("name") or "").lower()
    dom = row["domain"]
    if any(k in nm for k in ADMIN_KW):
        return "generic_admin_utility"
    if dom in DOC_GALLERY_DOMAINS:
        return "generic_doc_gallery"
    if dom == "framer.website":
        return "generic_modern_standalone"
    return "generic_classic_standalone"


def load_datasets():
    raw = json.load(open(CORPUS_PATH, encoding="utf-8"))

    # Dedupe curated (laptop + pc-d + campaign-v04 curated) by URL, keeping settled & max n_elements
    cur_best, gen_best = {}, {}
    controls, direct_llm = [], []
    for r in raw:
        b = r.get("bucket")
        if b == "control-a30":
            controls.append(r)
            continue
        if b == "eval-direct":
            direct_llm.append(r)
            continue
        is_cur = (r.get("label") in ("curated", "laptop", "pc-d"))
        is_gen = (r.get("label") == "generic")
        url = r.get("url") or ""
        if not url:
            continue
        if is_cur:
            prev = cur_best.get(url)
            if prev is None or (bool(r["settled"]), r["n_elements"]) > (bool(prev["settled"]), prev["n_elements"]):
                cur_best[url] = r
        elif is_gen:
            prev = gen_best.get(url)
            if prev is None or (bool(r["settled"]), r["n_elements"]) > (bool(prev["settled"]), prev["n_elements"]):
                gen_best[url] = r

    curated_all_1440 = [
        r for r in cur_best.values()
        if r["settled"] and tuple(r["viewport"]) == (1440.0, 900.0)
    ]
    curated_100 = [r for r in curated_all_1440 if r["n_elements"] >= 100]
    curated_lt100 = [r for r in curated_all_1440 if r["n_elements"] < 100]

    gen_1440_100 = [
        r for r in gen_best.values()
        if r["settled"] and tuple(r["viewport"]) == (1440.0, 900.0) and r["n_elements"] >= 100
    ]
    # Cap <= 8 per domain alphabetically by URL
    gen_capped, per_dom = [], {}
    for r in sorted(gen_1440_100, key=lambda x: x["url"]):
        if per_dom.get(r["domain"], 0) >= CAP_PER_DOMAIN:
            continue
        per_dom[r["domain"]] = per_dom.get(r["domain"], 0) + 1
        gen_capped.append(r)

    for r in curated_100 + curated_lt100:
        r["binary_label"] = 1
        r["genre"] = classify_genre(r)
    for r in gen_capped:
        r["binary_label"] = 0
        r["genre"] = classify_genre(r)
    for r in controls + direct_llm:
        r["binary_label"] = 0
        r["genre"] = r["bucket"]

    return curated_100, curated_lt100, gen_capped, controls, direct_llm


def to_matrix(rows, feat_names):
    mat = []
    for r in rows:
        f = r["features"]
        mat.append([np.nan if f.get(k) is None else float(f[k]) for k in feat_names])
    return np.asarray(mat, dtype=np.float64)


def make_domain_folds(rows, folds, seed):
    domains = sorted({r["domain"] for r in rows})
    rng = np.random.default_rng([seed, 3])
    order = rng.permutation(len(domains))
    buckets = [[] for _ in range(folds)]
    for pos, idx in enumerate(order):
        buckets[pos % folds].append(domains[idx])
    out = []
    for bucket in buckets:
        s = set(bucket)
        out.append([i for i, r in enumerate(rows) if r["domain"] in s])
    return out


def eval_cv(pos_rows, neg_rows, feat_names, model_kind="logreg", C=0.5, seeds=SEEDS):
    combined = list(pos_rows) + list(neg_rows)
    X_all = to_matrix(combined, feat_names)
    y_all = np.asarray([1] * len(pos_rows) + [0] * len(neg_rows), dtype=np.int64)

    aucs = []
    coefs = []
    oof_scores = {r["url"]: [] for r in combined}
    per_domain_fold = {}

    for seed in seeds:
        splits = make_domain_folds(combined, FOLDS, seed)
        for fold in range(FOLDS):
            te_idx = set(splits[fold])
            tr_idx = [i for i in range(len(combined)) if i not in te_idx]
            te_list = splits[fold]
            y_tr, y_te = y_all[tr_idx], y_all[te_list]
            if len(np.unique(y_tr)) < 2 or len(np.unique(y_te)) < 2:
                continue

            if model_kind == "logreg":
                pipe = make_pipeline(
                    SimpleImputer(strategy="median"),
                    StandardScaler(),
                    LogisticRegression(C=C, max_iter=1000, class_weight="balanced"),
                )
            else:
                pipe = HistGradientBoostingClassifier(
                    max_depth=3, max_iter=80, learning_rate=0.06, min_samples_leaf=6, random_state=seed * 100 + fold
                )
            pipe.fit(X_all[tr_idx], y_tr)
            probs = pipe.predict_proba(X_all[te_list])[:, 1]
            aucs.append(float(roc_auc_score(y_te, probs)))

            if model_kind == "logreg":
                coefs.append(pipe.named_steps["logisticregression"].coef_[0])

            te_pos_scores = [float(probs[k]) for k, idx in enumerate(te_list) if y_all[idx] == 1]
            for k, idx in enumerate(te_list):
                r = combined[idx]
                oof_scores[r["url"]].append(float(probs[k]))
                if y_all[idx] == 0:
                    d = r["domain"]
                    entry = per_domain_fold.setdefault(d, {"pos": [], "neg": []})
                    entry["neg"].append(float(probs[k]))
            # attach pos scores once per fold per tested neg domain
            for d in {combined[idx]["domain"] for idx in te_list if y_all[idx] == 0}:
                per_domain_fold[d]["pos"].extend(te_pos_scores)

    # Pooled OOF stats
    oof_y, oof_p = [], []
    oof_by_url = {}
    for r in combined:
        if oof_scores[r["url"]]:
            m = float(np.mean(oof_scores[r["url"]]))
            oof_by_url[r["url"]] = m
            oof_y.append(r["binary_label"])
            oof_p.append(m)
    oof_y = np.asarray(oof_y)
    oof_p = np.asarray(oof_p)
    oof_auc = float(roc_auc_score(oof_y, oof_p))
    brier = float(brier_score_loss(oof_y, oof_p))

    per_source = {}
    for d, vals in sorted(per_domain_fold.items()):
        if vals["pos"] and vals["neg"]:
            per_source[d] = float(roc_auc_score([1] * len(vals["pos"]) + [0] * len(vals["neg"]), vals["pos"] + vals["neg"]))

    # Minimalist SaaS curated recall at 0.50 + mean score
    min_scores = [oof_by_url[r["url"]] for r in pos_rows if r["genre"] == "curated_minimalist_saas" and r["url"] in oof_by_url]
    # Modern template AUC (Framer / Flowbite / Shadcn) against all OOF curated
    cur_oof = [oof_by_url[r["url"]] for r in pos_rows if r["url"] in oof_by_url]
    mod_oof = [oof_by_url[r["url"]] for r in neg_rows if r["domain"] in MODERN_TPL_DOMAINS and r["url"] in oof_by_url]
    framer_oof = [oof_by_url[r["url"]] for r in neg_rows if r["domain"] == "framer.website" and r["url"] in oof_by_url]
    mod_auc = float(roc_auc_score([1] * len(cur_oof) + [0] * len(mod_oof), cur_oof + mod_oof)) if mod_oof else float("nan")
    framer_auc = float(roc_auc_score([1] * len(cur_oof) + [0] * len(framer_oof), cur_oof + framer_oof)) if framer_oof else float("nan")

    mean_coef = dict(zip(feat_names, np.mean(coefs, axis=0).tolist())) if coefs else {}
    coef_rank = sorted(mean_coef, key=lambda k: -abs(mean_coef[k])) if mean_coef else []
    src_vals = list(per_source.values())

    return {
        "auc_mean": float(np.mean(aucs)),
        "auc_sd": float(np.std(aucs, ddof=1)),
        "oof_auc": oof_auc,
        "brier": brier,
        "src_min": float(np.min(src_vals)) if src_vals else float("nan"),
        "src_med": float(np.median(src_vals)) if src_vals else float("nan"),
        "per_source": per_source,
        "modern_oof_auc": mod_auc,
        "framer_oof_auc": framer_auc,
        "minimalist_mean_score": float(np.mean(min_scores)) if min_scores else float("nan"),
        "minimalist_pass_50": float(np.mean([s >= 0.5 for s in min_scores])) if min_scores else float("nan"),
        "oof_by_url": oof_by_url,
        "coefficients": mean_coef,
        "coef_rank": coef_rank,
    }


def fit_and_export_profile(pos_rows, neg_rows, feat_names, C=0.5, cv_metrics=None):
    combined = list(pos_rows) + list(neg_rows)
    X = to_matrix(combined, feat_names)
    y = np.asarray([1] * len(pos_rows) + [0] * len(neg_rows), dtype=np.int64)

    imputer = SimpleImputer(strategy="median")
    X_imp = imputer.fit_transform(X)
    scaler = StandardScaler()
    X_std = scaler.fit_transform(X_imp)
    lr = LogisticRegression(C=C, max_iter=2000, class_weight="balanced")
    lr.fit(X_std, y)

    # Fit out-of-fold Platt temperature/shift calibration on logits for honest probability calibration
    oof_logits, oof_y = [], []
    for seed in SEEDS[:10]:
        splits = make_domain_folds(combined, FOLDS, seed)
        for fold in range(FOLDS):
            te_idx = set(splits[fold])
            tr_idx = [i for i in range(len(combined)) if i not in te_idx]
            te_list = splits[fold]
            if len(np.unique(y[tr_idx])) < 2 or len(np.unique(y[te_list])) < 2:
                continue
            p = make_pipeline(SimpleImputer(strategy="median"), StandardScaler(), LogisticRegression(C=C, max_iter=1000, class_weight="balanced"))
            p.fit(X[tr_idx], y[tr_idx])
            logits = p.decision_function(X[te_list])
            oof_logits.extend(logits.tolist())
            oof_y.extend(y[te_list].tolist())
    oof_logits_arr = np.asarray(oof_logits).reshape(-1, 1)
    oof_y_arr = np.asarray(oof_y)
    # Prior-neutral (balanced 50/50) Platt calibration so threshold 0.50 is not skewed by 51:23 corpus ratio
    cal = LogisticRegression(C=10.0, max_iter=1000, class_weight="balanced")
    cal.fit(oof_logits_arr, oof_y_arr)
    cal_a = float(cal.coef_[0][0])
    cal_b = float(cal.intercept_[0])
    raw_probs = 1.0 / (1.0 + np.exp(-oof_logits_arr.ravel()))
    cal_probs = 1.0 / (1.0 + np.exp(-(cal_a * oof_logits_arr.ravel() + cal_b)))
    sw = np.where(oof_y_arr == 1, 0.5 / max((oof_y_arr == 1).mean(), 1e-9), 0.5 / max((oof_y_arr == 0).mean(), 1e-9))
    brier_raw = float(brier_score_loss(oof_y_arr, raw_probs, sample_weight=sw))
    brier_cal = float(brier_score_loss(oof_y_arr, cal_probs, sample_weight=sw))
    # Only apply Platt scaling if it actually improves OOF Brier score
    if brier_cal >= brier_raw:
        cal_a, cal_b = 1.0, 0.0
        brier_used = brier_raw
    else:
        brier_used = brier_cal

    # Feature quantile bounds for OOD monitoring
    bounds = {}
    for j, k in enumerate(feat_names):
        col = X_imp[:, j]
        bounds[k] = {
            "p05": round(float(np.percentile(col, 5)), 6),
            "p50": round(float(np.percentile(col, 50)), 6),
            "p95": round(float(np.percentile(col, 95)), 6),
        }

    return {
        "features": list(feat_names),
        "impute_median": [round(float(v), 8) for v in imputer.statistics_],
        "scaler_mean": [round(float(v), 8) for v in scaler.mean_],
        "scaler_scale": [round(float(v), 8) for v in scaler.scale_],
        "weights": [round(float(v), 8) for v in lr.coef_[0]],
        "intercept": round(float(lr.intercept_[0]), 8),
        "calibration": {
            "platt_a": round(cal_a, 8),
            "platt_b": round(cal_b, 8),
            "oof_brier_raw": round(brier_raw, 4),
            "oof_brier_calibrated": round(brier_used, 4),
        },
        "bounds": bounds,
        "cv_summary": {
            "auc_mean": round(cv_metrics["auc_mean"], 4),
            "auc_sd": round(cv_metrics["auc_sd"], 4),
            "oof_auc": round(cv_metrics["oof_auc"], 4),
            "src_min": round(cv_metrics["src_min"], 4),
            "src_med": round(cv_metrics["src_med"], 4),
            "modern_oof_auc": round(cv_metrics["modern_oof_auc"], 4),
            "framer_oof_auc": round(cv_metrics["framer_oof_auc"], 4),
            "minimalist_mean_score": round(cv_metrics["minimalist_mean_score"], 4),
            "minimalist_pass_50": round(cv_metrics["minimalist_pass_50"], 4),
        } if cv_metrics else None,
    }


def predict_profile(profile_dict, rows):
    feats = profile_dict["features"]
    imp = np.asarray(profile_dict["impute_median"], dtype=np.float64)
    mu = np.asarray(profile_dict["scaler_mean"], dtype=np.float64)
    sd = np.asarray(profile_dict["scaler_scale"], dtype=np.float64)
    w = np.asarray(profile_dict["weights"], dtype=np.float64)
    b = float(profile_dict["intercept"])
    a = float(profile_dict["calibration"]["platt_a"])
    cb = float(profile_dict["calibration"]["platt_b"])
    X = to_matrix(rows, feats)
    nan_mask = np.isnan(X)
    X = np.where(nan_mask, imp, X)
    Z = (X - mu) / np.where(sd == 0, 1.0, sd)
    logits = Z @ w + b
    probs = 1.0 / (1.0 + np.exp(-(a * logits + cb)))
    return probs


def main():
    curated_100, curated_lt100, gen_all, controls, direct_llm = load_datasets()
    # Clean curated removes the Webflow template accidentally present in bench3 curated URLs
    curated_clean = [r for r in curated_100 if r["genre"] != "curated_template_noise"]
    gen_standalone = [r for r in gen_all if r["genre"] in ("generic_classic_standalone", "generic_modern_standalone")]
    gen_non_admin = [r for r in gen_all if r["genre"] != "generic_admin_utility"]

    print(f"CORPUS LOADED:")
    print(f"  curated (>=100): {len(curated_100)} (clean without webflow tpl: {len(curated_clean)}, minimalist_saas: {sum(r['genre']=='curated_minimalist_saas' for r in curated_clean)})")
    print(f"  curated (<100, held-out stress): {len(curated_lt100)}")
    print(f"  generic (>=100, capped<=8/dom): {len(gen_all)} ({len({r['domain'] for r in gen_all})} domains)")
    print(f"    genre breakdown: {dict(Counter(r['genre'] for r in gen_all))}")
    print(f"  standalone generic (no admin, no doc-gallery): {len(gen_standalone)} ({len({r['domain'] for r in gen_standalone})} domains)")
    print(f"  stress sets: control-a30={len(controls)}, eval-direct={len(direct_llm)}")

    # 1. Ablation ladder on ALL generic vs STANDALONE generic
    tiers = [
        ("T0_geom_minimal (8)", FEATS_GEOM_MINIMAL, "logreg", 0.5),
        ("T1_static_geom (14)", FEATS_STATIC_GEOM, "logreg", 0.5),
        ("T2_static+style (20)", FEATS_STATIC, "logreg", 0.5),
        ("T3_kinetics_only (7)", FEATS_KINETICS, "logreg", 0.5),
        ("T4_full_logreg_C0.5 (27)", FEATS_FULL, "logreg", 0.5),
        ("T4_full_logreg_C0.2 (27)", FEATS_FULL, "logreg", 0.2),
        ("T4_full_gbdt (27)", FEATS_FULL, "gbdt", 0.5),
    ]

    bench = {"all_generic": {}, "non_admin": {}, "standalone": {}}
    for ds_key, pos_s, neg_s in [
        ("all_generic", curated_clean, gen_all),
        ("non_admin", curated_clean, gen_non_admin),
        ("standalone", curated_clean, gen_standalone),
    ]:
        print(f"\n================ BENCHMARK: {ds_key} (pos={len(pos_s)}, neg={len(neg_s)}, neg_doms={len({r['domain'] for r in neg_s})}) ================")
        for tname, fnames, mkind, cval in tiers:
            res = eval_cv(pos_s, neg_s, fnames, model_kind=mkind, C=cval)
            bench[ds_key][tname] = {k: v for k, v in res.items() if k != "oof_by_url"}
            top3 = ", ".join(f"{k} {res['coefficients'][k]:+.2f}" for k in res["coef_rank"][:4]) if res["coef_rank"] else "GBDT"
            print(
                f"  {tname:25s} | AUC {res['auc_mean']:.3f}±{res['auc_sd']:.3f} (OOF {res['oof_auc']:.3f}, Brier {res['brier']:.3f}) "
                f"| min/med {res['src_min']:.3f}/{res['src_med']:.3f} | Framer {res['framer_oof_auc']:.3f} | MinSaaS {res['minimalist_mean_score']:.2f} ({res['minimalist_pass_50']*100:.0f}%)"
            )
            if res["coef_rank"]:
                print(f"      top4: {top3}")

    # Inspect per-site OOF scores for Minimalist SaaS + Framer under T1 vs T2 vs T4 (trained on non_admin or all_generic)
    print("\n================ MINIMALIST CURATED & FRAMER OOF SCORES (standalone training, T1 vs T2 vs T4) ================")
    r_t1 = eval_cv(curated_clean, gen_standalone, FEATS_STATIC_GEOM, "logreg", 0.5)
    r_t2 = eval_cv(curated_clean, gen_standalone, FEATS_STATIC, "logreg", 0.3)
    r_t4 = eval_cv(curated_clean, gen_standalone, FEATS_FULL, "logreg", 0.2)
    for grp_label, items in [
        ("Minimalist SaaS Curated (want HIGH)", [r for r in curated_clean if r["genre"] == "curated_minimalist_saas"]),
        ("Framer Modern Templates (want LOW)", [r for r in gen_standalone if r["domain"] == "framer.website"]),
    ]:
        print(f"\n  [{grp_label}]")
        for r in sorted(items, key=lambda x: x["domain"] + x["name"]):
            u = r["url"]
            print(f"    {r['name']:36s} | T1_geom={r_t1['oof_by_url'].get(u, -1):.3f} | T2_static={r_t2['oof_by_url'].get(u, -1):.3f} | T4_full={r_t4['oof_by_url'].get(u, -1):.3f}")

    # Export production model trained on CLEAN STANDALONE + ALL?
    #Wait: let's compare training on `non_admin` vs `standalone` vs `all_generic` on stress sets AND on ALL generic!
    print("\n================ PRODUCTION TRAINING CORPUS CHOICE CHECK (T4_full C=0.2) ================")
    for tr_name, neg_tr in [("all_generic (39)", gen_all), ("non_admin (28)", gen_non_admin), ("standalone (22)", gen_standalone)]:
        prof = fit_and_export_profile(curated_clean, neg_tr, FEATS_FULL, C=0.2)
        p_ctrl = predict_profile(prof, controls)
        p_dir = predict_profile(prof, direct_llm)
        p_lt100 = predict_profile(prof, curated_lt100)
        p_admin = predict_profile(prof, [r for r in gen_all if r["genre"] == "generic_admin_utility"])
        p_doc = predict_profile(prof, [r for r in gen_all if r["genre"] == "generic_doc_gallery"])
        print(
            f"  Trained on {tr_name:18s} -> control-a30 mean={p_ctrl.mean():.3f} (max {p_ctrl.max():.3f}) "
            f"| direct-LLM mean={p_dir.mean():.3f} (<0.5: {(p_dir<0.5).mean()*100:.0f}%) "
            f"| <100 curated mean={p_lt100.mean():.3f} (>=0.5: {(p_lt100>=0.5).mean()*100:.0f}%) "
            f"| admin mean={p_admin.mean():.3f} | doc-gallery mean={p_doc.mean():.3f}"
        )

    # Export production model trained on CLEAN STANDALONE (51 curated vs 23 standalone templates)
    # Excludes admin/cart/invoice genre confounders and iframe doc-gallery frames.
    prod_neg = gen_standalone
    cv_full = eval_cv(curated_clean, prod_neg, FEATS_FULL_PROD, "logreg", C=0.25)
    cv_full_all = eval_cv(curated_clean, gen_all, FEATS_FULL_PROD, "logreg", C=0.25)
    cv_static = eval_cv(curated_clean, prod_neg, FEATS_STATIC_PROD, "logreg", C=0.3)
    cv_static_all = eval_cv(curated_clean, gen_all, FEATS_STATIC_PROD, "logreg", C=0.3)
    cv_min = eval_cv(curated_clean, prod_neg, FEATS_GEOM_MINIMAL, "logreg", C=0.5)
    cv_min_all = eval_cv(curated_clean, gen_all, FEATS_GEOM_MINIMAL, "logreg", C=0.5)

    print("\n================ FINAL PRODUCTION PROFILES (standalone CV / all-generic CV) ================")
    for pname, fset, c_st, c_al, cval in [
        ("full (22)", FEATS_FULL_PROD, cv_full, cv_full_all, 0.25),
        ("static (17)", FEATS_STATIC_PROD, cv_static, cv_static_all, 0.3),
        ("geometry_minimal (8)", FEATS_GEOM_MINIMAL, cv_min, cv_min_all, 0.5),
    ]:
        prof = fit_and_export_profile(curated_clean, prod_neg, fset, C=cval, cv_metrics=c_st)
        p_ctrl = predict_profile(prof, controls)
        p_dir = predict_profile(prof, direct_llm)
        p_lt = predict_profile(prof, curated_lt100)
        p_adm = predict_profile(prof, [r for r in gen_all if r["genre"] == "generic_admin_utility"])
        p_doc = predict_profile(prof, [r for r in gen_all if r["genre"] == "generic_doc_gallery"])
        print(
            f"  {pname:21s} | StAUC={c_st['auc_mean']:.3f}±{c_st['auc_sd']:.3f} (Framer {c_st['framer_oof_auc']:.3f}) "
            f"| AllAUC={c_al['auc_mean']:.3f}±{c_al['auc_sd']:.3f} (min/med {c_al['src_min']:.3f}/{c_al['src_med']:.3f}) "
            f"| Ctrl={p_ctrl.mean():.3f} | DirAI<0.5={(p_dir<0.5).mean()*100:.0f}% | Admin={p_adm.mean():.3f} | Doc={p_doc.mean():.3f} | <100Cur={p_lt.mean():.3f}"
        )

    prof_full = fit_and_export_profile(curated_clean, prod_neg, FEATS_FULL_PROD, C=0.25, cv_metrics=cv_full)
    prof_full["cv_all_generic"] = {
        "auc_mean": round(cv_full_all["auc_mean"], 4),
        "auc_sd": round(cv_full_all["auc_sd"], 4),
        "src_min": round(cv_full_all["src_min"], 4),
        "src_med": round(cv_full_all["src_med"], 4),
    }
    prof_static = fit_and_export_profile(curated_clean, prod_neg, FEATS_STATIC_PROD, C=0.3, cv_metrics=cv_static)
    prof_static["cv_all_generic"] = {
        "auc_mean": round(cv_static_all["auc_mean"], 4),
        "auc_sd": round(cv_static_all["auc_sd"], 4),
        "src_min": round(cv_static_all["src_min"], 4),
        "src_med": round(cv_static_all["src_med"], 4),
    }
    prof_min = fit_and_export_profile(curated_clean, prod_neg, FEATS_GEOM_MINIMAL, C=0.5, cv_metrics=cv_min)
    prof_min["cv_all_generic"] = {
        "auc_mean": round(cv_min_all["auc_mean"], 4),
        "auc_sd": round(cv_min_all["auc_sd"], 4),
        "src_min": round(cv_min_all["src_min"], 4),
        "src_med": round(cv_min_all["src_med"], 4),
    }

    artifact = {
        "schemaVersion": "craft-verifier/1.0",
        "modelVersion": "v1.0.0",
        "trainedAt": datetime.now(timezone.utc).isoformat(),
        "trainingCorpus": {
            "curatedCount": len(curated_clean),
            "genericCount": len(prod_neg),
            "genericDomains": sorted({r["domain"] for r in prod_neg}),
            "excludedFromTraining": [
                "admin/dashboard/cart/invoice utility pages (genre confounder)",
                "iframe documentation gallery pages (shadcn/flowbite/preline)",
                "axiom-power-template.webflow.io (template mislabeled in curated cohort)",
                "pages with < 100 elements (evaluated separately as stress test)",
            ],
        },
        "thresholds": {
            "curated": 0.65,
            "generic": 0.35,
            "minElementsHighConfidence": 100,
            "minElementsMediumConfidence": 50,
            "oodMaxAbsZ": 5.0,
        },
        "featureMeta": FEATURE_META,
        "profiles": {
            "full": prof_full,
            "static": prof_static,
            "geometry_minimal": prof_min,
        },
    }

    os.makedirs(os.path.dirname(MODEL_OUT), exist_ok=True)
    with open(MODEL_OUT, "w", encoding="utf-8") as fh:
        json.dump(artifact, fh, indent=2)
    print(f"\nExported production model -> {MODEL_OUT} ({os.path.getsize(MODEL_OUT)} bytes)")

    with open(AUDIT_JSON_OUT, "w", encoding="utf-8") as fh:
        json.dump(bench, fh, indent=2, default=float)
    print(f"Saved full benchmark JSON -> {AUDIT_JSON_OUT}")


if __name__ == "__main__":
    main()
