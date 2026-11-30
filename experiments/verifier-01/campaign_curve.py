#!/usr/bin/env python3
"""verifier-04 — kurva belajar kampanye korpus. Protokol: PROTOCOL-04.md.

AUC sumber-tak-terlihat (regresi logistik 13 fitur, CV menurut domain, 5 lipatan × 3 benih)
terhadap jumlah halaman generik nyata yang lolos aturan, dalam urutan selesainya probe.

    python3 campaign_curve.py                 # kurva (regresi logistik saja)
    python3 campaign_curve.py --torch         # tambahan: lengan belajar di titik akhir
    python3 campaign_curve.py --pages-campaign <dir> --log-campaign <chain.log>
"""
import argparse
import json
import os
import re
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SEEDS, FOLDS, STEP, CAP_PER_SOURCE = (0, 1, 2), 5, 20, 8


def completion_order(log_paths):
    """slug → waktu epoch selesainya probe, dari cap waktu di baris '[exit slug=..]'.
    Detik per sesi tidak dipakai: angkanya di-nol-kan tiap sesi, dan sesi sekarang banyak."""
    from datetime import datetime, timezone
    order = {}
    for path in log_paths:
        if not os.path.isfile(path):
            continue
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                match = re.match(r"\[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)([^\]]*)\].*\[exit (\S+)=\d+ @ \d+s\]", line)
                if not match:
                    continue
                stamp = datetime.fromisoformat(match.group(1) + match.group(2)).astimezone(timezone.utc).timestamp()
                slug = match.group(3)
                order[slug] = min(order.get(slug, stamp), stamp)  # probe ulang (mis. validasi) tidak mengubah urutan
    return order


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pages-campaign", default=os.path.join(HERE, "pages-campaign"))
    parser.add_argument("--log-campaign", default=os.path.join(HERE, "local", "campaign-chain.log"))
    parser.add_argument("--torch", action="store_true")
    parser.add_argument("--out", default=os.path.join(HERE, "local", "campaign"))
    args = parser.parse_args()
    sys.argv = [sys.argv[0]]
    sys.path.insert(0, HERE)
    import torch
    import train as T
    import generic_test as G
    import arch_test as A

    torch.set_num_threads(4)
    device = torch.device("cpu")
    started = time.time()
    T.features(np.zeros((2, 13)) + 1, 1440, 900)
    T.hand_features(np.zeros((2, 13)) + 1, 1440, 900)
    dim = len(T.FEATURE_NAMES)

    curated_old, _ = T.load_pages([os.path.join(HERE, "pages-laptop", "pages"), os.path.join(HERE, "pages-pc-d", "pages")])
    primary = [page for page in curated_old if page["settled"] and (page["vw"], page["vh"]) == T.PRIMARY_VIEWPORT]
    for page in primary:
        page["name"], page["source"] = "cur-" + page["slug"], "curated"
    camp_dir = [args.pages_campaign]
    G.EXCLUDED.clear()
    new_curated = G.load_extra(camp_dir, label="curated") if os.path.isdir(args.pages_campaign) else []
    generic_v03 = G.load_extra([os.path.join(HERE, "pages-generic")], label="generic")
    generic_v04 = G.load_extra(camp_dir, label="generic") if os.path.isdir(args.pages_campaign) else []
    excluded = list(G.EXCLUDED)
    curated_new = [page for page in new_curated if page["settled"] and (page["vw"], page["vh"]) == T.PRIMARY_VIEWPORT]
    for page in curated_new:
        page["source"] = "curated"
    curated = primary + curated_new

    # gabungkan generik: dedupe URL, lalu ≤ 8 lolos per domain menurut URL alfabetis (aturan protokol)
    seen, merged = set(), []
    for page in generic_v03 + generic_v04:
        if page["url"] in seen:
            continue
        seen.add(page["url"])
        merged.append(page)
    generic, per_domain = [], {}
    for page in sorted(merged, key=lambda p: p["url"]):
        if per_domain.get(page["domain"], 0) >= CAP_PER_SOURCE:
            continue
        per_domain[page["domain"]] = per_domain.get(page["domain"], 0) + 1
        generic.append(page)
    order = completion_order([os.path.join(HERE, "local", "generic-chain.log"), args.log_campaign])
    generic.sort(key=lambda p: (order.get(p["name"], 10 ** 9), p["name"]))
    curated.sort(key=lambda p: order.get(p["name"], 0))
    domains = sorted({p["domain"] for p in generic})
    name = lambda page: page["name"]
    print(f"kurasi {len(curated)} (34 lama + {len(curated_new)} baru) | generik lolos aturan {len(generic)} dari {len(domains)} domain | digugurkan <100 elemen: {len(excluded)}", flush=True)
    print("per domain:", {d: sum(1 for p in generic if p["domain"] == d) for d in domains}, flush=True)

    generic_ids = {id(page) for page in generic}
    combined_all = curated + generic
    checkpoints = sorted({min(n, len(generic)) for n in range(STEP, len(generic) + STEP, STEP)} | {len(generic)})
    points = []
    for n in checkpoints:
        subset = generic[:n]
        sub_ids = {id(page) for page in subset}
        combined = curated + subset
        folds, coefficients = [], []
        for seed in SEEDS:
            for fold in range(FOLDS):
                train_pages, _, test_pages = T.split_fold(combined, seed, FOLDS, fold)
                split = lambda pages: ([p for p in pages if id(p) not in sub_ids], [p for p in pages if id(p) in sub_ids])
                tr_pos, tr_neg = split(train_pages)
                te_pos, te_neg = split(test_pages)
                if not tr_neg or not te_pos or not te_neg:
                    continue
                model = G.hand_fit(tr_pos, tr_neg, seed)
                coefficients.append(T.hand_coefficients(model))
                rng = np.random.default_rng([seed, fold, 81])
                pos = G.page_scores(lambda s: T.hand_predict(model, s), te_pos, rng)
                neg = G.page_scores(lambda s: T.hand_predict(model, s), te_neg, rng)
                folds.append({"seed": seed, "fold": fold, "auc": T.auc_score([1] * len(pos) + [0] * len(neg), np.r_[pos, neg]),
                              "pos": pos.tolist(), "neg": {p["domain"] + ":" + name(p): float(v) for p, v in zip(te_neg, neg)}})
        aucs = np.asarray([f["auc"] for f in folds if f["auc"] == f["auc"]])
        per_source = {}
        for domain in sorted({p["domain"] for p in subset}):
            pos, neg = [], []
            for f in folds:
                hits = {k: v for k, v in f["neg"].items() if k.startswith(domain + ":")}
                if hits:
                    pos.extend(f["pos"])
                    neg.extend(hits.values())
            per_source[domain] = {"n": sum(1 for p in subset if p["domain"] == domain),
                                  "auc": T.auc_score([1] * len(pos) + [0] * len(neg), np.r_[pos, neg]) if pos and neg else float("nan")}
        coef = {feature: float(np.mean([c[feature] for c in coefficients])) for feature in T.HAND_NAMES}
        points.append({"n_generic": n, "n_domains": len({p["domain"] for p in subset}), "n_curated": len(curated),
                       "auc_mean": float(aucs.mean()) if len(aucs) else None, "auc_sd": float(aucs.std(ddof=1)) if len(aucs) > 1 else None, "n_folds": int(len(aucs)),
                       "per_source": per_source, "coefficients": coef, "coefficient_rank": sorted(coef, key=lambda k: -abs(coef[k]))})
        src = [v["auc"] for v in per_source.values() if v["auc"] == v["auc"]]
        print(f"n_generik={n:3d} domain={len(per_source):2d} kurasi={len(curated):3d} | AUC {aucs.mean():.3f} ± {aucs.std(ddof=1):.3f} (n={len(aucs)}) | per-sumber: min {np.min(src):.3f} median {np.median(src):.3f} | {time.time() - started:.0f}s", flush=True)

    # aturan berhenti (protokol), dievaluasi pada titik terakhir
    last = points[-1] if points else None
    verdict = "belum: butuh ≥ 40 halaman generik dari ≥ 15 domain"
    if last and last["n_domains"] >= 15 and last["auc_mean"] is not None:
        n, auc = last["n_generic"], last["auc_mean"]
        if n >= 60 and auc < 0.85:
            verdict = "BERHENTI: ≥ 60 halaman, ≥ 15 domain, AUC < 0,85 → geometri saja tidak cukup"
        elif n >= 40 and auc >= 0.90:
            verdict = "TARGET: AUC ≥ 0,90 pada ≥ 40 halaman dari ≥ 15 domain → validasi ulang dengan probe segar"
        elif n >= 60:
            verdict = "LANJUT sampai 80 halaman atau sumber habis (AUC 0,85–0,90)"
        else:
            verdict = "LANJUT: ambang jumlah halaman belum tercapai"
    elif last and last["n_domains"] < 15 and last["n_generic"] >= 60:
        verdict = "LANJUT: domain < 15 — tambah sumber, bukan halaman"
    torch_out = None
    if args.torch and last:
        subset = generic[: last["n_generic"]]
        sub_ids = {id(page) for page in subset}
        combined = curated + subset
        arms = {"A0_deepsets": lambda: A.build_models()["A0_deepsets"](dim), "A1_quantile_phi": lambda: A.build_models()["A1_quantile_phi"](dim)}
        torch_out = {arm: [] for arm in arms}
        for seed in SEEDS:
            for fold in range(FOLDS):
                train_pages, val_pages, test_pages = T.split_fold(combined, seed, FOLDS, fold)
                train_pages, val_pages = G.ensure_both_classes(train_pages, val_pages, sub_ids)
                split = lambda pages: ([p for p in pages if id(p) not in sub_ids], [p for p in pages if id(p) in sub_ids])
                tr_pos, tr_neg, va_pos, va_neg = split(train_pages) + split(val_pages)
                te_pos, te_neg = split(test_pages)
                if not (tr_pos and tr_neg and va_pos and va_neg and te_pos and te_neg):
                    continue
                rng = np.random.default_rng([seed, fold, 82])
                for arm, factory in arms.items():
                    torch.manual_seed(seed * 1000 + fold)
                    model = G.train_torch(factory(), tr_pos, tr_neg, va_pos, va_neg, seed * 1000 + fold, device)
                    pos = G.page_scores(lambda s: T.predict(model, s, device), te_pos, rng)
                    neg = G.page_scores(lambda s: T.predict(model, s, device), te_neg, rng)
                    torch_out[arm].append(T.auc_score([1] * len(pos) + [0] * len(neg), np.r_[pos, neg]))
                print(f"  torch seed={seed} fold={fold} | " + " | ".join(f"{arm} {torch_out[arm][-1]:.3f}" for arm in arms) + f" | {time.time() - started:.0f}s", flush=True)

    results = {"n_curated": len(curated), "n_curated_new": len(curated_new), "n_generic": len(generic), "domains": domains,
               "per_domain": {d: sum(1 for p in generic if p["domain"] == d) for d in domains},
               "generic_order": [name(p) for p in generic], "curated_names": [name(p) for p in curated_new],
               "excluded_below_threshold": sorted(excluded, key=lambda item: item["name"]), "points": points,
               "verdict": verdict, "torch": {arm: T.summarize(v) for arm, v in (torch_out or {}).items()} if torch_out else None,
               "elapsed_s": round(time.time() - started, 1)}
    os.makedirs(args.out, exist_ok=True)
    with open(os.path.join(args.out, "curve.json"), "w", encoding="utf-8") as handle:
        json.dump(results, handle, indent=1, default=float)
    fmt = lambda s: f"{s['mean']:.3f} ± {s['std']:.3f}" if s and s["mean"] is not None and s["n"] else "n/a"
    lines = ["# verifier-04 — kurva belajar kampanye korpus", "",
             f"Kurasi {len(curated)} (34 lama + {len(curated_new)} baru) · generik lolos aturan {len(generic)} dari {len(domains)} domain · digugurkan <100 elemen: {len(excluded)}", "",
             "| halaman generik | domain | kurasi | AUC sumber-tak-terlihat (regresi logistik) | per-sumber min / median | koefisien teratas |", "|---|---|---|---|---|---|"]
    for point in points:
        src = [v["auc"] for v in point["per_source"].values() if v["auc"] == v["auc"]]
        top = ", ".join(f"{k} {point['coefficients'][k]:+.2f}" for k in point["coefficient_rank"][:3])
        lines.append(f"| {point['n_generic']} | {point['n_domains']} | {point['n_curated']} | {point['auc_mean']:.3f} ± {point['auc_sd']:.3f} (n={point['n_folds']}) | {np.min(src):.3f} / {np.median(src):.3f} | {top} |" if point["auc_mean"] is not None else f"| {point['n_generic']} | {point['n_domains']} | {point['n_curated']} | n/a | n/a | n/a |")
    if last and last["per_source"]:
        lines += ["", "Per sumber pada titik terakhir:", "", "| domain | halaman | AUC |", "|---|---|---|"]
        lines += [f"| {d} | {v['n']} | {v['auc']:.3f} |" for d, v in last["per_source"].items()]
    if torch_out:
        lines += ["", "Lengan belajar pada titik akhir (sekunder): " + ", ".join(f"{arm} {fmt(v)}" for arm, v in results["torch"].items()), ""]
    lines += ["", f"**Aturan berhenti:** {verdict}", ""]
    with open(os.path.join(args.out, "report.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    print("\n" + "\n".join(lines), flush=True)


if __name__ == "__main__":
    main()
