#!/usr/bin/env python3
"""verifier-04 — pemeriksaan ketahanan (PASCA-HOC): AUC pada susunan halaman acak.

Kurva utama mengikuti urutan selesainya probe (alfabetis di dalam sumber), jadi penurunan 40 → 60
bisa mencerminkan komposisi halaman, bukan derau. Di sini: 24 susunan acak dari N halaman generik
(dan juga seluruh 61) → sebaran AUC. Dilabeli pasca-hoc; tidak mengubah aturan berhenti.
"""
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.argv = [sys.argv[0]]


def main():
    import torch
    import train as T
    import generic_test as G

    torch.set_num_threads(6)
    T.features(np.zeros((2, 13)) + 1, 1440, 900)
    T.hand_features(np.zeros((2, 13)) + 1, 1440, 900)
    curated_old, _ = T.load_pages([os.path.join(HERE, "pages-laptop", "pages"), os.path.join(HERE, "pages-pc-d", "pages")])
    primary = [p for p in curated_old if p["settled"] and (p["vw"], p["vh"]) == T.PRIMARY_VIEWPORT]
    for p in primary:
        p["name"], p["source"] = "cur-" + p["slug"], "curated"
    G.EXCLUDED.clear()
    new_cur = [p for p in G.load_extra([os.path.join(HERE, "pages-campaign")], label="curated") if p["settled"] and (p["vw"], p["vh"]) == T.PRIMARY_VIEWPORT]
    for p in new_cur:
        p["source"] = "curated"
    curated = primary + new_cur
    merged, seen = [], set()
    for p in G.load_extra([os.path.join(HERE, "pages-generic")], label="generic") + G.load_extra([os.path.join(HERE, "pages-campaign")], label="generic"):
        if p["url"] not in seen:
            seen.add(p["url"]); merged.append(p)
    generic, per = [], {}
    for p in sorted(merged, key=lambda q: q["url"]):
        if per.get(p["domain"], 0) >= 8:
            continue
        per[p["domain"]] = per.get(p["domain"], 0) + 1
        generic.append(p)
    n_all = len(generic)
    print(f"kurasi {len(curated)} | generik {n_all} dari {len(per)} domain")

    def cv_auc(subset):
        ids = {id(p) for p in subset}
        combined = curated + subset
        aucs, src_pos, src_neg = [], {}, {}
        for seed in (0, 1, 2):
            for fold in range(5):
                tr, _, te = T.split_fold(combined, seed, 5, fold)
                split = lambda pages: ([p for p in pages if id(p) not in ids], [p for p in pages if id(p) in ids])
                tr_pos, tr_neg = split(tr); te_pos, te_neg = split(te)
                if not (tr_neg and te_pos and te_neg):
                    continue
                model = G.hand_fit(tr_pos, tr_neg, seed)
                rng = np.random.default_rng([seed, fold, 81])
                pos = G.page_scores(lambda s: T.hand_predict(model, s), te_pos, rng)
                neg = G.page_scores(lambda s: T.hand_predict(model, s), te_neg, rng)
                aucs.append(T.auc_score([1] * len(pos) + [0] * len(neg), np.r_[pos, neg]))
                for p, v in zip(te_neg, neg):
                    src_neg.setdefault(p["domain"], []).append(float(v))
                    src_pos.setdefault(p["domain"], []).extend(pos.tolist())
        aucs = np.asarray(aucs)
        per_source = {d: T.auc_score([1] * len(v) + [0] * len(src_neg[d]), np.r_[v, src_neg[d]]) for d, v in src_pos.items() if src_neg.get(d)}
        return float(aucs.mean()), float(aucs.std(ddof=1)), per_source

    out = {"n_generic_all": n_all, "n_curated": len(curated), "n_domains": len(per), "points": []}
    rng = np.random.default_rng(2026)
    for n in (20, 40, n_all):
        runs = 24 if n < n_all else 1
        vals, macros = [], []
        for r in range(runs):
            idx = rng.permutation(n_all)[:n] if n < n_all else np.arange(n_all)
            mean, sd, per_source = cv_auc([generic[i] for i in idx])
            vals.append(mean); macros.append(float(np.median(list(per_source.values()))))
        vals, macros = np.asarray(vals), np.asarray(macros)
        row = {"n": n, "runs": runs, "auc_mean": float(vals.mean()), "auc_sd": float(vals.std(ddof=1)) if runs > 1 else None,
               "auc_min": float(vals.min()), "auc_max": float(vals.max()), "median_source_auc": float(macros.mean()),
               "frac_runs_below_085": float((vals < 0.85).mean()), "per_source_last": per_source}
        out["points"].append(row)
        print(f"n={n:2d} ({runs} susunan): AUC {row['auc_mean']:.3f} ± {row['auc_sd'] if row['auc_sd'] is None else format(row['auc_sd'], '.3f')} | rentang {row['auc_min']:.3f}–{row['auc_max']:.3f} | median per-sumber {row['median_source_auc']:.3f} | susunan < 0,85: {row['frac_runs_below_085']:.2f}")
    last = out["points"][-1]["per_source_last"]
    print("per sumber (semua halaman):", {d: round(v, 3) for d, v in sorted(last.items(), key=lambda kv: kv[1])})
    os.makedirs(os.path.join(HERE, "local", "campaign"), exist_ok=True)
    with open(os.path.join(HERE, "local", "campaign", "robustness.json"), "w", encoding="utf-8") as handle:
        json.dump(out, handle, indent=1, default=float)


if __name__ == "__main__":
    main()
