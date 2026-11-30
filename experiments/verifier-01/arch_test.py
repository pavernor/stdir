#!/usr/bin/env python3
"""verifier-02 — uji arsitektur: pooling sadar-distribusi. Protokol: PROTOCOL-02.md.

    python arch_test.py            # run penuh (CPU lokal)
    python arch_test.py --smoke    # uji pipeline: 1 benih, 1 lipatan, 30 epoch, tanpa LOOO
"""
import argparse
import json
import os
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import train as T  # noqa: E402

QUANTILES = (0.0, 0.1, 0.25, 0.5, 0.75, 0.9, 1.0)
PER_PAGE = 17  # 1 positif + 16 negatif per halaman pada evaluasi utama


def build_models():
    import torch
    from torch import nn

    def quantile_pool(z, mask):
        """7 kuantil tiap saluran pada himpunan elemen yang valid."""
        filled = z.masked_fill(~mask.unsqueeze(-1), torch.finfo(z.dtype).max / 4)
        ordered = filled.sort(dim=1).values
        counts = mask.sum(1).clamp(min=1)
        position = torch.tensor(QUANTILES, device=z.device) * (counts.unsqueeze(1) - 1)
        index = position.round().long().clamp(min=0, max=z.shape[1] - 1)
        picked = ordered.gather(1, index.unsqueeze(-1).expand(-1, -1, z.shape[-1]))
        return picked.reshape(z.shape[0], -1)

    class QuantilePhi(nn.Module):
        def __init__(self, dim, hidden):
            super().__init__()
            self.phi = nn.Sequential(nn.Linear(dim, hidden), nn.GELU(), nn.Linear(hidden, hidden), nn.GELU(), nn.LayerNorm(hidden))
            narrow = max(8, hidden // 2)
            self.rho = nn.Sequential(nn.Linear(len(QUANTILES) * hidden, hidden), nn.GELU(), nn.Dropout(0.1),
                                     nn.Linear(hidden, narrow), nn.GELU(), nn.Linear(narrow, 1))

        def forward(self, x, mask):
            return self.rho(quantile_pool(self.phi(x), mask)).squeeze(1)

    class QuantileRaw(nn.Module):
        def __init__(self, dim, hidden=128):
            super().__init__()
            self.rho = nn.Sequential(nn.Linear(len(QUANTILES) * dim, hidden), nn.GELU(), nn.Dropout(0.1),
                                     nn.Linear(hidden, hidden // 2), nn.GELU(), nn.Linear(hidden // 2, 1))

        def forward(self, x, mask):
            return self.rho(quantile_pool(x, mask)).squeeze(1)

    return {
        "A0_deepsets": (lambda dim: T.build_model(dim, 128)),
        "A1_quantile_phi": (lambda dim: QuantilePhi(dim, 128)),
        "A2_quantile_raw": (lambda dim: QuantileRaw(dim, 128)),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--main-only", action="store_true", help="lewati LOOO")
    parser.add_argument("--looo-from-log", default=None, help="ambil hasil LOOO dari log run sebelumnya, tanpa melatih ulang")
    args = parser.parse_args()
    sys.argv = [sys.argv[0]]  # setelah argumen dibaca
    import torch

    torch.set_num_threads(4)
    device = torch.device("cpu")
    started = time.time()
    seeds, folds, epochs, looo_on = (0, 1, 2), 5, 400, not (args.main_only or args.looo_from_log)
    if args.smoke:
        seeds, folds, epochs, looo_on = (0,), 1, 30, False

    curated, control = T.load_pages([os.path.join(HERE, "pages-laptop", "pages"), os.path.join(HERE, "pages-pc-d", "pages"),
                                      os.path.join(HERE, "pages-control", "pages")])
    primary = [page for page in curated if page["settled"] and (page["vw"], page["vh"]) == T.PRIMARY_VIEWPORT]
    primary_ids = {id(page) for page in primary}
    transfer = [page for page in curated if id(page) not in primary_ids]
    T.features(primary[0]["rows"], 1440, 900)
    T.hand_features(primary[0]["rows"], 1440, 900)
    dim = len(T.FEATURE_NAMES)
    arms = build_models()
    params = {name: int(sum(p.numel() for p in factory(dim).parameters())) for name, factory in arms.items()}
    control_samples = [(page["rows"], 1, page["vw"], page["vh"]) for page in control]
    print(f"halaman utama {len(primary)} | perpindahan {len(transfer)} | kontrol {len(control)} | parameter {params}", flush=True)

    rows, looo = [], {}
    for seed in seeds:
        for fold in range(folds):
            train_pages, val_pages, test_pages = T.split_fold(primary, seed, 5, fold)
            baseline = T.fit_hand_baseline(train_pages, seed)
            for name, factory in arms.items():
                torch.manual_seed(seed * 1000 + fold)
                model, val_auc = T.train_deepsets(train_pages, val_pages, dim, 128, seed * 1000 + fold, device, epochs=epochs, model=factory(dim))
                strong = T.evaluate(model, baseline, test_pages, [seed, fold, 99], device)
                mild = T.evaluate(model, baseline, test_pages, [seed, fold, 98], device, strong=False)
                moved = T.evaluate(model, baseline, transfer, [seed, fold, 97], device)
                positive_deep = T.predict(model, strong["samples"], device)[::PER_PAGE]
                positive_hand = T.hand_predict(baseline, strong["samples"])[::PER_PAGE]
                row = {"seed": seed, "fold": fold, "arm": name, "val_auc": val_auc, "n_train": len(train_pages),
                       "strong": strong["deepsets"]["auc"], "strong_hand": strong["hand"]["auc"],
                       "acc": strong["deepsets"]["acc"], "acc_hand": strong["hand"]["acc"],
                       "mild": mild["deepsets"]["auc"], "mild_hand": mild["hand"]["auc"],
                       "transfer": moved["deepsets"]["auc"], "transfer_hand": moved["hand"]["auc"],
                       "test_pages": [page["slug"] for page in test_pages],
                       "positive": positive_deep.tolist(), "positive_hand": positive_hand.tolist(),
                       "control": T.predict(model, control_samples, device).tolist(), "control_hand": T.hand_predict(baseline, control_samples).tolist()}
                rows.append(row)
                print(f"seed={seed} fold={fold} {name:17s} | AUC uji {row['strong']:.3f} | ringan {row['mild']:.3f} | perpindahan {row['transfer']:.3f}"
                      f" | pembanding {row['strong_hand']:.3f} | {time.time() - started:.0f}s", flush=True)
            if looo_on:
                for operator in T.OP_NAMES:
                    torch.manual_seed(seed * 1000 + fold)
                    model, _ = T.train_deepsets(train_pages, val_pages, dim, 128, seed * 1000 + fold, device, exclude=(operator,),
                                                epochs=epochs, model=arms["A1_quantile_phi"](dim))
                    held = T.fit_hand_baseline(train_pages, seed, exclude=(operator,))
                    result = T.evaluate(model, held, test_pages, [seed, fold, 555, T.OP_NAMES.index(operator)], device, negatives=4, single=operator)
                    looo.setdefault(operator, {"A1": [], "hand": []})
                    looo[operator]["A1"].append(result["deepsets"]["auc"])
                    looo[operator]["hand"].append(result["hand"]["auc"])
                    print(f"  looo {operator:16s} seed={seed} fold={fold} | A1 AUC {result['deepsets']['auc']:.3f} | pembanding {result['hand']['auc']:.3f} | {time.time() - started:.0f}s", flush=True)

    out = os.path.join(HERE, "local", "arch-smoke" if args.smoke else "arch")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "rows.json"), "w", encoding="utf-8") as handle:  # disimpan sebelum agregasi
        json.dump({"rows": rows, "looo": looo, "params": params, "elapsed_s": round(time.time() - started, 1)}, handle, indent=1, default=float)

    def paired(field_a, arm_a, field_b, arm_b):
        keys = sorted({(row["seed"], row["fold"]) for row in rows})
        index = {(row["seed"], row["fold"], row["arm"]): row for row in rows}
        left = np.array([index[(seed, fold, arm_a)][field_a] for seed, fold in keys])
        right = np.array([index[(seed, fold, arm_b)][field_b] for seed, fold in keys])
        delta = left - right
        se = delta.std(ddof=1) / np.sqrt(len(delta)) if len(delta) > 1 else float("nan")
        t975 = 2.145 if len(delta) == 15 else float("nan")  # t(0,975) untuk df 14
        return {"mean": float(delta.mean()), "se": float(se), "ci95": [float(delta.mean() - t975 * se), float(delta.mean() + t975 * se)],
                "positive": int((delta > 0).sum()), "n": int(len(delta))}

    by_arm = {name: [row for row in rows if row["arm"] == name] for name in arms}
    summary = {name: {field: T.summarize([row[field] for row in group]) for field in ("strong", "mild", "transfer", "acc", "strong_hand", "acc_hand", "mild_hand", "transfer_hand")}
               for name, group in by_arm.items()}
    contrasts = {"A1_minus_A0": paired("strong", "A1_quantile_phi", "strong", "A0_deepsets"),
                 "A2_minus_A0": paired("strong", "A2_quantile_raw", "strong", "A0_deepsets"),
                 "A1_minus_hand": paired("strong", "A1_quantile_phi", "strong_hand", "A1_quantile_phi"),
                 "A2_minus_hand": paired("strong", "A2_quantile_raw", "strong_hand", "A2_quantile_raw"),
                 "A0_minus_hand": paired("strong", "A0_deepsets", "strong_hand", "A0_deepsets")}

    def control_table(arm, field_positive, field_control):
        group = by_arm[arm]
        positives = np.concatenate([np.asarray(row[field_positive]) for row in group])
        out = {}
        for index, page in enumerate(control):
            scores = np.asarray([row[field_control][index] for row in group])
            out[page["slug"]] = {"mean": float(scores.mean()), "percentile_of_curated_pages": float((positives < scores.mean()).mean() * 100)}
        return {"curated_page_scores": T.summarize(positives.tolist()), "controls": out}

    controls = {name: control_table(name, "positive", "control") for name in arms}
    controls["hand"] = control_table("A0_deepsets", "positive_hand", "control_hand")
    if args.looo_from_log:
        import re
        looo = {}
        for line in open(args.looo_from_log, encoding="utf-8"):
            match = re.match(r"\s+looo (\S+)\s+seed=(\d+) fold=(\d+) \| A1 AUC ([\d.]+) \| pembanding ([\d.]+)", line)
            if match:
                looo.setdefault(match.group(1), {"A1": [], "hand": []})
                looo[match.group(1)]["A1"].append(float(match.group(4)))
                looo[match.group(1)]["hand"].append(float(match.group(5)))
        print(f"LOOO diambil dari log {args.looo_from_log}: {sum(len(v['A1']) for v in looo.values())} pelatihan", flush=True)
    results = {"params": params, "looo_source": args.looo_from_log or "run ini", "n_primary": len(primary), "n_transfer": len(transfer), "epochs": epochs, "seeds": list(seeds), "folds": folds,
               "summary": {name: {field: value["mean"] for field, value in fields.items()} for name, fields in summary.items()},
               "summary_full": summary, "contrasts": contrasts,
               "looo": {name: {"A1": T.summarize(values["A1"]), "hand": T.summarize(values["hand"])} for name, values in looo.items()},
               "controls": controls, "elapsed_s": round(time.time() - started, 1), "rows": rows}
    out = os.path.join(HERE, "local", "arch-smoke" if args.smoke else "arch")
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as handle:
        json.dump(results, handle, indent=1, default=float)

    fmt = lambda s: f"{s['mean']:.3f} ± {s['std']:.3f}" if s and s["mean"] is not None else "n/a"
    lines = ["# verifier-02 — uji arsitektur", "", f"Halaman utama {len(primary)} · lipatan menurut domain · benih {list(seeds)} · {folds} lipatan · {results['elapsed_s']/60:.0f} menit (CPU)", "",
             "| lengan | parameter | AUC uji (kuat) | akurasi | AUC ringan | AUC perpindahan |", "|---|---|---|---|---|---|"]
    for name in arms:
        s = summary[name]
        lines.append(f"| {name} | {params[name]:,} | {fmt(s['strong'])} | {fmt(s['acc'])} | {fmt(s['mild'])} | {fmt(s['transfer'])} |")
    s = summary["A0_deepsets"]
    lines.append(f"| pembanding (13 fitur) | 14 | {fmt(s['strong_hand'])} | {fmt(s['acc_hand'])} | {fmt(s['mild_hand'])} | {fmt(s['transfer_hand'])} |")
    lines += ["", "## Selisih berpasangan pada AUC uji", "", "| perbandingan | Δ | SE | interval 95% | naik pada |", "|---|---|---|---|---|"]
    for name, c in contrasts.items():
        lines.append(f"| {name} | {c['mean']:+.3f} | {c['se']:.3f} | [{c['ci95'][0]:+.3f}, {c['ci95'][1]:+.3f}] | {c['positive']}/{c['n']} |")
    if looo:
        lines += ["", "## Leave-one-operator-out (A1)", "", "| operator | A1 AUC | pembanding AUC |", "|---|---|---|"]
        for name, values in results["looo"].items():
            lines.append(f"| {name} | {fmt(values['A1'])} | {fmt(values['hand'])} |")
    lines += ["", "## Kontrol generik: skor dan persentil di antara skor per-halaman kurasi uji", "",
              "| model | kurasi uji (median) | " + " | ".join(page["slug"] for page in control) + " |", "|---|---|" + "---|" * len(control)]
    for name, table in controls.items():
        median = float(np.median(np.asarray([v for row in (by_arm[name] if name in arms else by_arm["A0_deepsets"]) for v in (row["positive"] if name in arms else row["positive_hand"])])))
        cells = " | ".join(f"{table['controls'][page['slug']]['mean']:.2f} (p{table['controls'][page['slug']]['percentile_of_curated_pages']:.0f})" for page in control)
        lines.append(f"| {name} | {median:.2f} | {cells} |")
    with open(os.path.join(out, "report.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    print("\n" + "\n".join(lines), flush=True)


if __name__ == "__main__":
    main()
