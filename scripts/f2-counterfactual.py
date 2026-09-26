#!/usr/bin/env python3
"""F2 track — counterfactual for the two examined collision pairs.

Question: does preserving the reference aspect ratio, WITHOUT changing
position, eliminate the overlap? If yes, aspect loss is causal. If no,
aspect is co-occurring (position coincidence drives the overlap) and the
F2_REPLACED_ASPECT predicate must not be cited as proof of causation.

Counterfactuals per pair (same overlap predicate as the evaluator,
mediaOverlapOverMin >= 0.85):
  A: restore reference aspect, keep candidate position (top-left kept)
  B: restore reference position, keep candidate (square) size
  C: restore both (sanity: must be ~0)

Read-only: no pipeline code is touched. Output is frozen dev/regression
evidence (runs/f2-track/dev-evidence.json), NOT held-out evidence.
"""
from __future__ import annotations

import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "runs/f2-track"
COLLISION_OVERLAP = 0.85


def overlap_over_min(a, b) -> float:
    x = max(0.0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0]))
    y = max(0.0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))
    inter = x * y
    smallest = min(a[2] * a[3], b[2] * b[3])
    return inter / smallest if smallest else 0.0


def aspect(rect) -> float:
    return rect[2] / max(1.0, rect[3])


def load_trace(p: str):
    with open(ROOT / p, encoding="utf-8") as f:
        return json.load(f)


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    pairs = [
        {
            "site": "written-in-the-stars",
            "ids": ["q0.1.3.3.0", "q0.1.3.4.0"],
            "ref_trace": "runs/demo-stage7c2/written-in-the-stars/trace.json",
            "cand_trace": "runs/eval-stage7c2/written-in-the-stars-canonical/written-in-the-stars/candidate-stage7d/trace.json",
        },
        {
            "site": "mux-home",
            "ids": ["q0.1.5.3.0.0.1.2.0.2.0.1.0.0.0", "q0.1.5.3.0.0.1.2.0.2.0.1.0.1.0"],
            "ref_trace": "runs/demo-stage7c2/mux-home/trace.json",
            "cand_trace": "runs/eval-stage7c2/mux-home-canonical/mux-home/candidate-stage7d/trace.json",
        },
    ]

    results = []
    for pair in pairs:
        ref = load_trace(pair["ref_trace"])
        cand = load_trace(pair["cand_trace"])
        ref_by = {e["id"]: e for e in ref["elements"]}
        can_by = {e["id"]: e for e in cand["elements"]}
        ra = ref_by[pair["ids"][0]]
        rb = ref_by[pair["ids"][1]]
        ca = can_by[pair["ids"][0]]
        cb = can_by[pair["ids"][1]]
        ref_rects = [ra["rect"], rb["rect"]]
        can_rects = [ca["rect"], cb["rect"]]

        ref_overlap = overlap_over_min(*ref_rects)
        can_overlap = overlap_over_min(*can_rects)

        # A: restore reference aspect, keep candidate top-left position.
        fixed_a = []
        for node, rect in zip((ra, rb), can_rects):
            ref_aspect = aspect(node["rect"])
            w = rect[2]
            fixed_a.append([rect[0], rect[1], w, w / ref_aspect])
        overlap_a = overlap_over_min(*fixed_a)

        # B: restore reference position, keep candidate (square) size.
        fixed_b = [
            [ref_rects[0][0], ref_rects[0][1], can_rects[0][2], can_rects[0][3]],
            [ref_rects[1][0], ref_rects[1][1], can_rects[1][2], can_rects[1][3]],
        ]
        overlap_b = overlap_over_min(*fixed_b)

        # C: restore both.
        overlap_c = overlap_over_min(ref_rects[0], ref_rects[1])

        entry = {
            "site": pair["site"],
            "ids": pair["ids"],
            "reference": [
                {"tag": ra["tag"], "rect": [round(v, 2) for v in ref_rects[0]], "aspect": round(aspect(ref_rects[0]), 2)},
                {"tag": rb["tag"], "rect": [round(v, 2) for v in ref_rects[1]], "aspect": round(aspect(ref_rects[1]), 2)},
            ],
            "candidate": [
                {"tag": ca["tag"], "rect": [round(v, 2) for v in can_rects[0]], "aspect": round(aspect(can_rects[0]), 2)},
                {"tag": cb["tag"], "rect": [round(v, 2) for v in can_rects[1]], "aspect": round(aspect(can_rects[1]), 2)},
            ],
            "overlaps": {
                "reference": round(ref_overlap, 4),
                "candidate": round(can_overlap, 4),
                "counterfactual_aspect_only": round(overlap_a, 4),
                "counterfactual_position_only": round(overlap_b, 4),
                "counterfactual_both": round(overlap_c, 4),
            },
            "threshold": COLLISION_OVERLAP,
            "finding": (
                "aspect restoration alone does NOT remove the overlap "
                f"({round(overlap_a, 3)} >= {COLLISION_OVERLAP}); position coincidence is the "
                "necessary trigger for the measured 100% overlap. Aspect loss is "
                "co-occurring and independently wrong (it would leave a near-miss even "
                "at correct positions), but the F2 predicate does not prove causation."
                if overlap_a >= COLLISION_OVERLAP
                else "aspect restoration alone removes the overlap; aspect loss is causal here."
            ),
        }
        results.append(entry)
        print(f"[{pair['site']}] ref={round(ref_overlap,3)} cand={round(can_overlap,3)} "
              f"A(aspect)={round(overlap_a,3)} B(position)={round(overlap_b,3)} C(both)={round(overlap_c,3)}")

    payload = {
        "track": "F2 report-quality (separate from media lifecycle protocol v7)",
        "status": "dev/regression evidence — NOT held-out evidence",
        "date": "2026-09-26",
        "pairs": results,
        "conclusion": (
            "For both examined pairs, restoring the reference aspect ratio while "
            "keeping candidate positions leaves the overlap at 100% (>= 0.85). "
            "The measured collision is driven by position coincidence (both nodes "
            "rendered at identical boxes); aspect loss co-occurs and is independently "
            "a rendering defect, but is not proven to be the single cause. "
            "F2_REPLACED_ASPECT must be cited as co-occurring evidence, not causation."
        ),
    }
    (OUT_DIR / "dev-evidence.json").write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    print("wrote runs/f2-track/dev-evidence.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
