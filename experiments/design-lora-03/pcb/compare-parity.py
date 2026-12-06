#!/usr/bin/env python3
"""Compare two rank_probe runs of the same pages (a parity check between machines).

    python3 experiments/design-lora-03/pcb/compare-parity.py \
        experiments/design-lora-03/results_v31/rank_probe_legacy_mini.json \
        experiments/design-lora-03/results_v31/rank_probe_legacy_mini_pcb.json \
        experiments/design-lora-03/results_v31/rank_probe_parity.json

Read-only for the two inputs; writes the per-page differences, the largest absolute difference per
score, and the ranker picks that changed. The decision rule agreed with the owner (2026-12-05): rerun a
result on the other machine only if the largest |Δ| of the anti-Goodhart reward exceeds 0.005 or a pick
changes.
"""
import json
import sys

SCORES = ["craftV1Full", "siglipFull", "siglipHero", "agSingle", "agDiv"]
THRESHOLD = 0.005


def main() -> None:
    a_path, b_path, out_path = sys.argv[1:4]
    a, b = json.load(open(a_path, encoding="utf-8")), json.load(open(b_path, encoding="utf-8"))
    rows_a = {(r["domain"], r["id"]): r for r in a["rows"]}
    rows_b = {(r["domain"], r["id"]): r for r in b["rows"]}
    if set(rows_a) != set(rows_b):
        sys.exit("the two runs did not measure the same pages")

    pages, largest = [], {s: 0.0 for s in SCORES}
    for key in sorted(rows_a):
        page = {"domain": key[0], "id": key[1], "qa_identical": rows_a[key]["qaPassed"] == rows_b[key]["qaPassed"]}
        for s in SCORES:
            va, vb = rows_a[key][s], rows_b[key][s]
            delta = None if va is None or vb is None else vb - va
            page[s] = {"a": va, "b": vb, "delta": delta}
            if delta is not None:
                largest[s] = max(largest[s], abs(delta))
        pages.append(page)

    changed = []
    for domain in sorted(a["summary"]["perBrief"]):
        for ranker, pick in a["summary"]["perBrief"][domain]["picks"].items():
            other = b["summary"]["perBrief"][domain]["picks"][ranker]
            if pick != other:
                changed.append({"domain": domain, "ranker": ranker, "a": pick, "b": other})

    result = {
        "a": {"file": a_path, **{k: a.get(k) for k in ("host", "platform", "node", "evaluatedAt")}},
        "b": {"file": b_path, **{k: b.get(k) for k in ("host", "platform", "node", "evaluatedAt")}},
        "pages": pages,
        "largest_abs_delta": largest,
        "qa_verdicts_identical": all(p["qa_identical"] for p in pages),
        "picks_compared": sum(len(v["picks"]) for v in a["summary"]["perBrief"].values()),
        "picks_changed": changed,
        "decision_rule": {"anti_goodhart_threshold": THRESHOLD, "rerun_recommended": largest["agSingle"] > THRESHOLD or bool(changed)},
    }
    json.dump(result, open(out_path, "w", encoding="utf-8"), indent=2)
    print(f"pages={len(pages)}  qa identical={result['qa_verdicts_identical']}  " + "  ".join(f"max|Δ{s}|={v:.4f}" for s, v in largest.items()))
    print(f"picks changed: {len(changed)}/{result['picks_compared']}  -> rerun_recommended={result['decision_rule']['rerun_recommended']}")
    for c in changed:
        print(f"  {c['domain']} [{c['ranker']}]: {c['a']} -> {c['b']}")


if __name__ == "__main__":
    main()
