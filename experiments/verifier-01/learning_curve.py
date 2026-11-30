#!/usr/bin/env python3
"""verifier-01 — kurva belajar: apakah menambah halaman latih menaikkan AUC uji?

Satu titik data (34 halaman) tidak bisa membedakan "datanya kurang" dari
"caranya salah". Kurva belajar bisa: kalau AUC uji naik terus seiring jumlah
halaman latih, halaman tambahan kemungkinan menolong; kalau datar, bukan
jumlah halaman yang menjadi kendala.

Model, hiperparameter, lipatan, dan sampel uji sama dengan run utama
(hidden 128, ≤400 epoch, 5 lipatan × 3 benih, uji = lipatan yang ditahan).
Hanya jumlah halaman latih yang diubah.
"""
import json
import os
import sys
import time

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = [sys.argv[0]]
import train as T  # noqa: E402

SIZES = [6, 12, 18, None]


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    curated, _ = T.load_pages([os.path.join(here, "pages-laptop", "pages"), os.path.join(here, "pages-pc-d", "pages")])
    primary = [page for page in curated if page["settled"] and (page["vw"], page["vh"]) == T.PRIMARY_VIEWPORT]
    T.features(primary[0]["rows"], 1440, 900)
    T.hand_features(primary[0]["rows"], 1440, 900)
    dim = len(T.FEATURE_NAMES)
    import torch

    device = torch.device("cpu")
    started = time.time()
    rows = []
    for seed in (0, 1, 2):
        for fold in range(5):
            train_pages, val_pages, test_pages = T.split_fold(primary, seed, 5, fold)
            order = np.random.default_rng([seed, fold, 31]).permutation(len(train_pages))
            shuffled = [train_pages[i] for i in order]
            for size in SIZES:
                subset = shuffled if size is None else shuffled[:size]
                model, _ = T.train_deepsets(subset, val_pages, dim, 128, seed * 1000 + fold, device)
                baseline = T.fit_hand_baseline(subset, seed)
                result = T.evaluate(model, baseline, test_pages, [seed, fold, 99], device)
                rows.append({"seed": seed, "fold": fold, "level": SIZES.index(size), "n_train": len(subset), "n_val": len(val_pages), "n_test": len(test_pages),
                             "deepsets": result["deepsets"]["auc"], "hand": result["hand"]["auc"]})
                print(f"seed={seed} fold={fold} latih={len(subset):2d} | deepsets AUC={result['deepsets']['auc']:.3f} | hand AUC={result['hand']['auc']:.3f}"
                      f" | {time.time() - started:.0f}s", flush=True)

    summary = []
    for level, size in enumerate(SIZES):
        subset = [row for row in rows if row["level"] == level]
        counts = sorted({row["n_train"] for row in subset})
        summary.append({"n_train": counts[0] if len(counts) == 1 else f"{counts[0]}–{counts[-1]}", "n_train_counts": counts,
                        "deepsets": T.summarize([row["deepsets"] for row in subset]),
                        "hand": T.summarize([row["hand"] for row in subset])})
    out = os.path.join(here, "local", "learning-curve")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as handle:
        json.dump({"rows": rows, "summary": summary, "elapsed_s": round(time.time() - started, 1)}, handle, indent=1)
    lines = ["# Kurva belajar — AUC uji terhadap jumlah halaman latih", "",
             "| halaman latih | DeepSets AUC uji | Pembanding AUC uji |", "|---|---|---|"]
    for item in summary:
        d, h = item["deepsets"], item["hand"]
        lines.append(f"| {item['n_train']} | {d['mean']:.3f} ± {d['std']:.3f} | {h['mean']:.3f} ± {h['std']:.3f} |")
    with open(os.path.join(out, "report.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    print("\n".join(lines), flush=True)


if __name__ == "__main__":
    main()
