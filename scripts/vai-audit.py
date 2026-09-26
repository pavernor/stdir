#!/usr/bin/env python3
"""Fase A — audit read-only VIEWPORT_ANCHOR_INVERSION (track report-quality).

Mengelompokkan violation berdasarkan target, ancestor/root, p reference vs
candidate, span viewportY/ty, rect parent-child, dan keanggotaan subtree fixed
yang sama. Tidak mengubah kode, threshold, atau generator.

Sumber dev (bukan held-out):
- moremedia-r : kasus utama viewport anchor
- foodnia     : drift (+ anchor bila ada)
- wearecollins: non-regression check (harus 0 anchor)

Output: runs/vai-track/audit.json + audit.md
"""
from __future__ import annotations

import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "runs/vai-track"

CASES = {
    "moremedia-r": {
        "ref": "runs/demo-stage74/moremedia-r/trace.json",
        "cand": "runs/eval-stage74/moremedia-r-canonical/moremedia-r/candidate-stage74/trace.json",
        "report": "runs/eval-stage74/moremedia-r-canonical/moremedia-r/report-v3-stage74.json",
        "spec": "runs/demo-stage74/moremedia-r/stdir.json",
    },
    "foodnia": {
        "ref": "runs/demo-stage74/foodnia/trace.json",
        "cand": "runs/eval-stage74/foodnia-canonical/foodnia/candidate-stage74/trace.json",
        "report": "runs/eval-stage74/foodnia-canonical/foodnia/report-v3-stage74.json",
        "spec": "runs/demo-stage74/foodnia/stdir.json",
    },
    "wearecollins": {
        "ref": "runs/demo-stage74/wearecollins/trace.json",
        "cand": "runs/eval-stage74/wearecollins-canonical/wearecollins/candidate-stage74/trace.json",
        "report": "runs/eval-stage74/wearecollins-canonical/wearecollins/report-v3-stage74.json",
        "spec": "runs/demo-stage74/wearecollins/stdir.json",
    },
}


def load(p: str):
    with open(ROOT / p, encoding="utf-8") as f:
        return json.load(f)


def span(values) -> float:
    values = [v for v in values if isinstance(v, (int, float))]
    return round(max(values) - min(values), 2) if values else 0.0


def state_viewport(rect_y: float, state: dict):
    """Perkiraan viewportY ala evaluator: docY - scrollY."""
    lm_y = (state.get("lm") or [0, 0])[1]
    ax_y = ((state.get("ax") or {}).get("t") or [0, 0, 0])[1]
    scroll_y = state.get("y", 0)
    return rect_y + lm_y + ax_y - scroll_y


def spec_fixed_roots(spec: dict):
    """Id simpul spec dengan layout.position == 'fixed' + seluruh subtree-nya."""
    fixed = set()

    def walk(node, in_fixed: bool):
        now = in_fixed or (node.get("layout") or {}).get("position") == "fixed"
        if now:
            fixed.add(node["id"])
        for child in node.get("children", []):
            walk(child, now)

    walk(spec["root"], False)
    roots = set()

    def walk2(node, in_fixed: bool):
        now = in_fixed or (node.get("layout") or {}).get("position") == "fixed"
        if (node.get("layout") or {}).get("position") == "fixed" and not in_fixed:
            roots.add(node["id"])
        for child in node.get("children", []):
            walk2(child, now)

    walk2(spec["root"], False)
    return roots, fixed


def ancestors(element_id: str, by_id: dict) -> list:
    out = []
    seen = set()
    # jalur q-path dulu (semantik parent_path bridge)
    if element_id.startswith("q"):
        path = element_id[1:].split("#")[0]
        while "." in path:
            path = path[: path.rfind(".")]
            head = path[:-1] if path.endswith("s") else path
            out.append(f"q{head}")
    current = by_id.get(element_id, {}).get("p")
    while current and current not in seen:
        seen.add(current)
        if current not in out:
            out.append(current)
        current = by_id.get(current, {}).get("p")
    return out


def audit_case(name: str, paths: dict) -> dict:
    ref = load(paths["ref"])
    cand = load(paths["cand"])
    report = load(paths["report"])
    spec = load(paths["spec"])
    ref_by = {e["id"]: e for e in ref["elements"]}
    can_by = {e["id"]: e for e in cand["elements"]}
    fixed_roots, fixed_subtree = spec_fixed_roots(spec)

    violations = []
    for channel in ("kinematic_evaluation",):
        for v in (report.get(channel) or {}).get("violations", []):
            if v["type"] == "VIEWPORT_ANCHOR_INVERSION":
                violations.append(v)
    drifts = []
    for channel in ("topological_evaluation", "kinematic_evaluation", "appearance_evaluation"):
        for v in (report.get(channel) or {}).get("violations", []):
            if v["type"] == "ALIGNMENT_DRIFT":
                drifts.append(v)

    def describe(target: str):
        r = ref_by.get(target)
        c = can_by.get(target)
        r_states = r.get("states", []) if r else []
        c_states = c.get("states", []) if c else []
        r_vp = [state_viewport(r["rect"][1], s) for s in r_states] if r else []
        c_vp = [state_viewport(c["rect"][1], s) for s in c_states] if c else []
        r_ty = [((s.get("ax") or {}).get("t") or [0, 0])[1] for s in r_states]
        c_ty = [((s.get("ax") or {}).get("t") or [0, 0])[1] for s in c_states]
        r_anc = ancestors(target, ref_by)
        c_anc = ancestors(target, can_by)
        in_fixed = target in fixed_subtree
        fixed_root = next((a for a in [target, *c_anc] if a in fixed_roots), None)
        parent = can_by.get(c.get("p")) if c and c.get("p") else None
        return {
            "target": target,
            "tag": (c or r or {}).get("tag"),
            "ref": {
                "present": r is not None,
                "rect": [round(v, 1) for v in r["rect"]] if r else None,
                "states": len(r_states),
                "has_p": any(s.get("p") == 1 for s in r_states),
                "viewport_span": span(r_vp),
                "ty_span": span(r_ty),
            },
            "cand": {
                "present": c is not None,
                "rect": [round(v, 1) for v in c["rect"]] if c else None,
                "states": len(c_states),
                "has_p": any(s.get("p") == 1 for s in c_states),
                "viewport_span": span(c_vp),
                "ty_span": span(c_ty),
                "parent_rect": [round(v, 1) for v in parent["rect"]] if parent else None,
            },
            "ref_root": r_anc[-1] if r_anc else None,
            "in_spec_fixed_subtree": in_fixed,
            "spec_fixed_root": fixed_root,
            "cand_p_without_ref_p": any(s.get("p") == 1 for s in c_states) and not any(s.get("p") == 1 for s in r_states),
        }

    rows = [describe(v["target"]) for v in violations]
    by_root: dict = {}
    for row in rows:
        by_root.setdefault(row["spec_fixed_root"], []).append(row["target"])
    result = {
        "site": name,
        "anchor_violations": len(violations),
        "anchor_targets": sorted({v["target"] for v in violations}),
        "drift_violations": len(drifts),
        "spec_fixed_roots": sorted(fixed_roots),
        "violations_per_fixed_root": {str(k): len(v) for k, v in by_root.items()},
        "in_fixed_subtree": sum(1 for r in rows if r["in_spec_fixed_subtree"]),
        "cand_p_without_ref_p": sum(1 for r in rows if r["cand_p_without_ref_p"]),
        "rows": rows,
    }
    print(f"[{name}] anchor={len(violations)} targets={len({v['target'] for v in violations}) if violations else set()} "
          f"fixed_roots={sorted(fixed_roots)} in_fixed={result['in_fixed_subtree']} "
          f"cand_p_without_ref_p={result['cand_p_without_ref_p']} drift={len(drifts)}")
    return result


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    cases = {name: audit_case(name, paths) for name, paths in CASES.items()}
    (OUT / "audit.json").write_text(json.dumps(
        {"track": "viewport-anchor Fase A (read-only)", "date": "2026-09-26", "cases": cases},
        indent=2) + "\n", encoding="utf-8")
    lines = ["# Fase A — audit VIEWPORT_ANCHOR_INVERSION (read-only)", ""]
    for name, case in cases.items():
        lines.append(f"## {name}: {case['anchor_violations']} violations / {len(case['anchor_targets'])} target unik / drift {case['drift_violations']}")
        lines.append(f"- spec fixed roots: {case['spec_fixed_roots'] or 'tidak ada'}")
        lines.append(f"- violations per fixed-root: {json.dumps(case['violations_per_fixed_root'])}")
        lines.append(f"- dalam subtree fixed: {case['in_fixed_subtree']}; candidate p=1 tanpa reference p: {case['cand_p_without_ref_p']}")
        lines.append("")
    (OUT / "audit.md").write_text("\n".join(lines), encoding="utf-8")
    print("wrote runs/vai-track/audit.json + audit.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
