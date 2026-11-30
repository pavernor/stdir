#!/usr/bin/env python3
"""verifier-03 — kelas negatif nyata (halaman generik tertulis pihak lain). Protokol: PROTOCOL-03.md.

    python3 generic_test.py                       # run penuh (butuh pages-generic/ dari A30)
    python3 generic_test.py --fake pages-control  # uji jalur kode: 4 halaman kontrol dipakai sebagai "generik" palsu
"""
import argparse
import json
import os
import random
import sys
import time

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SEEDS, FOLDS, MIN_ELEMENTS = (0, 1, 2), 5, 100


EXCLUDED = []


def load_extra(dirs, label=None):
    """Halaman dari direktori tambahan; nama = nama berkas, sumber = awalan nama.
    `label` bila diisi: hanya berkas dengan label itu. Yang di bawah ambang elemen dicatat di EXCLUDED."""
    sys.path.insert(0, HERE)
    import train as T

    pages = []
    for page, path in T.iter_page_files(dirs):
        rows = np.asarray(page["elements"], dtype=np.float64).reshape(-1, 13)
        if label is not None and page.get("label") != label:
            continue
        if len(rows) < MIN_ELEMENTS:
            EXCLUDED.append({"name": os.path.basename(path)[:-5], "n": len(rows)})
            continue
        page["rows"] = T.window(rows, float(page["viewport"][0]), float(page["viewport"][1]))
        page["vw"], page["vh"] = float(page["viewport"][0]), float(page["viewport"][1])
        page["domain"] = T.domain_of(page["url"], page.get("slug"))
        page["name"] = os.path.basename(path)[:-5]
        page["source"] = page["name"].split("-")[0]
        page["n_total"] = len(rows)
        pages.append(page)
    return pages


def hand_fit(pos, neg, seed, copies=4):
    """Regresi logistik pada 13 fitur; latih = halaman kurasi (1) vs halaman generik nyata (0), tanpa perturbasi."""
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import make_pipeline
    from sklearn.preprocessing import StandardScaler
    import train as T

    rng = np.random.default_rng([seed, 41])
    matrix, labels = [], []
    for pages, label in ((pos, 1), (neg, 0)):
        for page in pages:
            for _ in range(copies):
                matrix.append(T.hand_features(T.jitter(page["rows"], rng), page["vw"], page["vh"]))
                labels.append(label)
    model = make_pipeline(StandardScaler(), LogisticRegression(C=0.5, max_iter=5000, class_weight="balanced"))
    return model.fit(np.asarray(matrix), np.asarray(labels))


def train_torch(model, pos, neg, val_pos, val_neg, seed, device, epochs=400, patience=60):
    import torch
    import train as T

    torch.manual_seed(seed)
    random.seed(seed)
    model = model.to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=1e-3, weight_decay=1e-4)
    loss_fn = torch.nn.BCEWithLogitsLoss()
    rng = np.random.default_rng([seed, 9])

    def draw(pages, count):
        if not pages:
            return []
        index = rng.integers(0, len(pages), size=count)
        return [(T.jitter(pages[i]["rows"], rng), None, pages[i]["vw"], pages[i]["vh"]) for i in index]

    def fixed(pages, label, jitter_rng):
        return [(T.jitter(page["rows"], jitter_rng), label, page["vw"], page["vh"]) for page in pages]

    val_rng = np.random.default_rng([seed, 13])
    val_samples = fixed(val_pos, 1, val_rng) + fixed(val_neg, 0, val_rng)
    val_labels = np.asarray(T.labels_of(val_samples))
    steps = max(1, int(np.ceil(max(len(pos), len(neg)) / 8)))
    best_auc, best_state, stale = -1.0, None, 0
    for _ in range(epochs):
        model.train()
        for _ in range(steps):
            pos_samples = draw(pos, 8)
            neg_samples = draw(neg, 8)
            samples = pos_samples + neg_samples
            labels = [1] * len(pos_samples) + [0] * len(neg_samples)
            if not pos_samples or not neg_samples:
                continue
            batch, mask = T.pad(samples)
            optimizer.zero_grad()
            logits = model(torch.from_numpy(batch).to(device), torch.from_numpy(mask).to(device))
            loss = loss_fn(logits, torch.tensor(labels, dtype=torch.float32, device=device))
            loss.backward()
            optimizer.step()
        score = T.auc_score(val_labels, T.predict(model, val_samples, device))
        if score > best_auc + 1e-4:
            best_auc, stale = score, 0
            best_state = {key: value.detach().clone() for key, value in model.state_dict().items()}
        else:
            stale += 1
            if stale >= patience:
                break
    if best_state is not None:
        model.load_state_dict(best_state)
    return model


def ensure_both_classes(train_pages, val_pages, generic_ids):
    """Validasi wajib memuat kedua kelas. Bila satu kelas kosong di validasi, satu domain kelas itu
    (yang terakhir menurut abjad) dipindahkan dari latih ke validasi. Deterministik."""
    train, val = list(train_pages), list(val_pages)
    for is_generic in (True, False):
        member = (lambda page: id(page) in generic_ids) if is_generic else (lambda page: id(page) not in generic_ids)
        if any(member(page) for page in train) and not any(member(page) for page in val):
            domain = sorted({page["domain"] for page in train if member(page)})[-1]
            moved = [page for page in train if page["domain"] == domain]
            train = [page for page in train if page["domain"] != domain]
            val = val + moved
    return train, val


def page_scores(score_fn, pages, rng):
    """Skor satu halaman = rata-rata 4 salinan jitter."""
    return np.array([float(np.mean(score_fn([(T_jitter(page, rng), 1, page["vw"], page["vh"])]))) for page in pages])


def T_jitter(page, rng):
    import train as T

    return T.jitter(page["rows"], rng)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--fake", nargs="*", default=None, help="direktori halaman palsu untuk uji jalur kode")
    parser.add_argument("--out", default=None)
    parser.add_argument("--min-elements", type=int, default=100, help="aturan gugur: <100 elemen (protokol); diturunkan hanya untuk uji jalur kode / analisis sensitivitas")
    parser.add_argument("--tag", default=None, help="akhiran nama direktori keluaran (mis. sensitivity)")
    args = parser.parse_args()
    global MIN_ELEMENTS
    MIN_ELEMENTS = args.min_elements
    sys.argv = [sys.argv[0]]
    import torch
    import train as T
    import arch_test as A

    torch.set_num_threads(4)
    device = torch.device("cpu")
    started = time.time()
    curated, _ = T.load_pages([os.path.join(HERE, "pages-laptop", "pages"), os.path.join(HERE, "pages-pc-d", "pages")])
    primary = [page for page in curated if page["settled"] and (page["vw"], page["vh"]) == T.PRIMARY_VIEWPORT]
    T.features(primary[0]["rows"], 1440, 900)
    T.hand_features(primary[0]["rows"], 1440, 900)
    dim = len(T.FEATURE_NAMES)
    fake = bool(args.fake)
    generic = load_extra(args.fake if fake else [os.path.join(HERE, "pages-generic")], label=None if fake else "generic")
    control_dir = os.path.join(HERE, "pages-control-a30" if not fake else "pages-control")
    MIN_ELEMENTS_SAVE = MIN_ELEMENTS
    MIN_ELEMENTS = 1  # kontrol adalah kontrol: tidak digugurkan oleh ambang elemen
    controls = load_extra([control_dir], label="control") if os.path.isdir(control_dir) else []
    MIN_ELEMENTS = MIN_ELEMENTS_SAVE
    name = lambda page: page.get("name", page["slug"])
    by_id = {id(page): page for page in primary}
    print(f"kurasi utama {len(primary)} | generik nyata {len(generic)} dari {len({p['source'] for p in generic})} sumber | kontrol {len(controls)}"
          + (" | MODE PALSU (uji jalur kode)" if fake else ""), flush=True)
    print("elemen generik:", {name(p): len(p["rows"]) for p in generic}, flush=True)
    results = {"fake": fake, "n_primary": len(primary), "n_generic": len(generic), "min_elements": MIN_ELEMENTS,
               "excluded_below_threshold": sorted(EXCLUDED, key=lambda item: item["name"]),
               "generic": [{"name": name(p), "source": p["source"], "domain": p["domain"], "n": len(p["rows"]), "url": p["url"]} for p in generic]}

    # ── P1: verifier-01 (kurasi + perturbasi) menilai halaman generik nyata, tanpa pernah dilatih padanya ──
    p1 = {"auc_seed": {}, "curated": {}, "generic": {}}
    for seed in SEEDS:
        models, curated_scores = [], {}
        for fold in range(FOLDS):
            train_pages, _, test_pages = T.split_fold(primary, seed, FOLDS, fold)
            model = T.fit_hand_baseline(train_pages, seed)
            models.append(model)
            rng = np.random.default_rng([seed, fold, 71])
            for value, page in zip(page_scores(lambda s: T.hand_predict(model, s), test_pages, rng), test_pages):
                curated_scores.setdefault(name(page), []).append(float(value))
        rng = np.random.default_rng([seed, 72])
        generic_scores = {name(page): [] for page in generic}
        for model in models:
            for value, page in zip(page_scores(lambda s: T.hand_predict(model, s), generic, rng), generic):
                generic_scores[name(page)].append(float(value))
        cur = np.asarray([np.mean(v) for v in curated_scores.values()])
        gen = np.asarray([np.mean(v) for v in generic_scores.values()])
        p1["auc_seed"][seed] = T.auc_score([1] * len(cur) + [0] * len(gen), np.r_[cur, gen])
        for key, value in curated_scores.items():
            p1["curated"].setdefault(key, []).append(float(np.mean(value)))
        for key, value in generic_scores.items():
            p1["generic"].setdefault(key, []).append(float(np.mean(value)))
        print(f"P1 seed={seed}: AUC kurasi-vs-generik = {p1['auc_seed'][seed]:.3f} | {time.time() - started:.0f}s", flush=True)
    cur_all = np.asarray([np.mean(v) for v in p1["curated"].values()])
    gen_all = np.asarray([np.mean(v) for v in p1["generic"].values()])
    percentiles = {key: float((cur_all < np.mean(v)).mean() * 100) for key, v in p1["generic"].items()}
    results["p1"] = {"auc_mean": float(np.mean(list(p1["auc_seed"].values()))), "auc_sd": float(np.std(list(p1["auc_seed"].values()), ddof=1)),
                     "auc_pooled": T.auc_score([1] * len(cur_all) + [0] * len(gen_all), np.r_[cur_all, gen_all]),
                     "curated_scores": {k: float(np.mean(v)) for k, v in p1["curated"].items()},
                     "generic_scores": {k: float(np.mean(v)) for k, v in p1["generic"].items()},
                     "generic_percentile": percentiles,
                     "generic_below_curated_median": float((gen_all < np.median(cur_all)).mean()),
                     "median_percentile": float(np.median(list(percentiles.values())))}

    # ── P2: dilatih dengan generik nyata sebagai negatif, CV menurut domain ──
    combined = primary + generic
    generic_ids = {id(page) for page in generic}
    arms = {"logistic": None, "A0_deepsets": lambda: A.build_models()["A0_deepsets"](dim), "A1_quantile_phi": lambda: A.build_models()["A1_quantile_phi"](dim)}
    folds_out, coefficients = [], []
    control_scores = {arm: [] for arm in arms}
    for seed in SEEDS:
        for fold in range(FOLDS):
            train_pages, val_pages, test_pages = T.split_fold(combined, seed, FOLDS, fold)
            train_pages, val_pages = ensure_both_classes(train_pages, val_pages, generic_ids)
            split = lambda pages: ([p for p in pages if id(p) not in generic_ids], [p for p in pages if id(p) in generic_ids])
            tr_pos, tr_neg = split(train_pages)
            va_pos, va_neg = split(val_pages)
            te_pos, te_neg = split(test_pages)
            rng = np.random.default_rng([seed, fold, 73])
            test_rng = np.random.default_rng([seed, fold, 74])
            models = {"logistic": hand_fit(tr_pos, tr_neg, seed)}
            if len(va_pos) and len(va_neg):
                for arm in ("A0_deepsets", "A1_quantile_phi"):
                    torch.manual_seed(seed * 1000 + fold)
                    models[arm] = train_torch(arms[arm](), tr_pos, tr_neg, va_pos, va_neg, seed * 1000 + fold, device)
            coefficients.append(T.hand_coefficients(models["logistic"]))
            entry = {"seed": seed, "fold": fold, "n_train_pos": len(tr_pos), "n_train_neg": len(tr_neg)}
            for arm, model in models.items():
                scorer = (lambda m: (lambda s: T.hand_predict(m, s)))(model) if arm == "logistic" else (lambda m: (lambda s: T.predict(m, s, device)))(model)
                pos_scores = page_scores(scorer, te_pos, test_rng)
                neg_scores = page_scores(scorer, te_neg, test_rng)
                entry[arm] = {"auc": T.auc_score([1] * len(pos_scores) + [0] * len(neg_scores), np.r_[pos_scores, neg_scores]),
                              "pos": {name(p): float(v) for p, v in zip(te_pos, pos_scores)},
                              "neg": {f"{p['source']}:{name(p)}": float(v) for p, v in zip(te_neg, neg_scores)}}
                if controls:
                    control_scores[arm].extend(page_scores(scorer, controls, test_rng).tolist())
            folds_out.append(entry)
            print(f"P2 seed={seed} fold={fold} latih +{len(tr_pos)}/-{len(tr_neg)} uji +{len(te_pos)}/-{len(te_neg)} | "
                  + " | ".join(f"{arm} AUC={entry[arm]['auc']:.3f}" for arm in models) + f" | {time.time() - started:.0f}s", flush=True)

    def arm_summary(arm):
        values = [e[arm]["auc"] for e in folds_out if arm in e and e[arm]["auc"] == e[arm]["auc"]]
        return T.summarize(values)

    def paired(a, b):
        pairs = [(e[a]["auc"] - e[b]["auc"]) for e in folds_out if a in e and b in e and e[a]["auc"] == e[a]["auc"] and e[b]["auc"] == e[b]["auc"]]
        pairs = np.asarray(pairs)
        if len(pairs) < 2:
            return None
        se = pairs.std(ddof=1) / np.sqrt(len(pairs))
        return {"mean": float(pairs.mean()), "se": float(se), "n": int(len(pairs)), "positive": int((pairs > 0).sum())}

    source_auc = {}
    for source in sorted({p["source"] for p in generic}):
        pos, neg = [], []
        for e in folds_out:
            neg_pages = {k: v for k, v in e["logistic"]["neg"].items() if k.startswith(source + ":")}
            if not neg_pages:
                continue
            pos.extend(e["logistic"]["pos"].values())
            neg.extend(neg_pages.values())
        source_auc[source] = {"n_pages": len(neg) // max(1, len(SEEDS)), "auc_logistic": T.auc_score([1] * len(pos) + [0] * len(neg), np.r_[pos, neg])}
    coef = {feature: float(np.mean([c[feature] for c in coefficients])) for feature in T.HAND_NAMES}
    results["p2"] = {"arms": {arm: arm_summary(arm) for arm in arms},
                     "A1_minus_logistic": paired("A1_quantile_phi", "logistic"), "A0_minus_logistic": paired("A0_deepsets", "logistic"),
                     "source_auc_logistic": source_auc, "coefficients": coef,
                     "coefficient_rank": sorted(coef, key=lambda k: -abs(coef[k])),
                     "control_scores": {arm: T.summarize(v) for arm, v in control_scores.items() if v},
                     "folds": [{k: v for k, v in e.items() if k not in ("A0_deepsets", "A1_quantile_phi", "logistic")} | {arm: {"auc": e[arm]["auc"]} for arm in e if arm in arms} for e in folds_out]}
    results["elapsed_s"] = round(time.time() - started, 1)

    out = args.out or os.path.join(HERE, "local", "generic-fake" if fake else "generic" + ("-" + args.tag if args.tag else ""))
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "results.json"), "w", encoding="utf-8") as handle:
        json.dump(results, handle, indent=1, default=float)
    fmt = lambda s: f"{s['mean']:.3f} ± {s['std']:.3f}" if s and s["mean"] is not None and s["n"] else "n/a"
    verdict = lambda auc: "lolos" if auc >= 0.90 else ("sebagian" if auc >= 0.75 else "gagal")
    lines = ["# verifier-03 — negatif nyata" + (" (MODE PALSU — uji jalur kode, bukan hasil)" if fake else ""), "",
             f"Kurasi utama {len(primary)} · generik nyata {len(generic)} dari {len(source_auc)} sumber · kontrol {len(controls)} · {results['elapsed_s']/60:.0f} menit (CPU)",
             f"Ambang elemen ≥ {MIN_ELEMENTS}; digugurkan karena di bawah ambang: {len(EXCLUDED)} halaman.", "",
             "## P1 — verifier-01 menilai generik nyata tanpa pernah dilatih padanya", "",
             f"AUC kurasi-vs-generik: **{results['p1']['auc_mean']:.3f} ± {results['p1']['auc_sd']:.3f}** (per benih) → {verdict(results['p1']['auc_mean'])} (ambang ≥ 0,90 / ≥ 0,75)",
             f"- persentil median halaman generik di antara skor kurasi: {results['p1']['median_percentile']:.0f}%",
             f"- fraksi generik di bawah median kurasi: {results['p1']['generic_below_curated_median']:.2f}", "",
             "| halaman generik | sumber | skor | persentil di antara kurasi |", "|---|---|---|---|"]
    for key in sorted(results["p1"]["generic_scores"], key=lambda k: results["p1"]["generic_scores"][k]):
        lines.append(f"| {key} | {key.split('-')[0]} | {results['p1']['generic_scores'][key]:.2f} | {results['p1']['generic_percentile'][key]:.0f}% |")
    lines += ["", "## P2 — dilatih dengan generik nyata sebagai negatif, CV menurut domain", "",
              "| model | AUC uji (halaman tak terlihat, kedua kelas) |", "|---|---|"]
    for arm in arms:
        lines.append(f"| {arm} | {fmt(results['p2']['arms'][arm])} |")
    for key, label in (("A0_minus_logistic", "A0 − regresi logistik"), ("A1_minus_logistic", "A1 − regresi logistik")):
        c = results["p2"][key]
        lines.append(f"\n{label}: {c['mean']:+.3f} ± {c['se']:.3f} (SE, n={c['n']})" if c else f"\n{label}: n/a")
    lines += ["", "Per sumber (regresi logistik; halaman sumber itu selalu berada di lipatan uji, tak pernah dilatih):", "",
              "| sumber | halaman | AUC |", "|---|---|---|"]
    for source, value in source_auc.items():
        lines.append(f"| {source} | {value['n_pages']} | {value['auc_logistic']:.3f} |")
    lines += ["", "## P3 — koefisien terstandar (regresi logistik, rata-rata lipatan)", ""]
    lines += [f"- {feature}: {coef[feature]:+.2f}" for feature in results["p2"]["coefficient_rank"]]
    if controls:
        lines += ["", "## Kontrol tulisan tangan (bukan bukti)", "", "Skor menurut model P2: " + ", ".join(f"{arm} {fmt(v)}" for arm, v in results["p2"]["control_scores"].items()), ""]
    with open(os.path.join(out, "report.md"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")
    print("\n" + "\n".join(lines), flush=True)


if __name__ == "__main__":
    main()
