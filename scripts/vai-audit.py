#!/usr/bin/env python3
"""Audit read-only VIEWPORT_ANCHOR_INVERSION (track report-quality) — Fase A/C.

Mengelompokkan violation berdasarkan target, ancestor/root, p reference vs
candidate, span viewportY/ty, rect parent-child, dan keanggotaan subtree fixed
yang sama. Tidak mengubah kode, threshold, atau generator.

Fase C (overshoot): span viewportY reference dihitung DUA kali —
  - `viewport_span_full`  : seluruh state (termasuk ekor y > maxScroll pada
    trace sensor pra-clamp: rect beku, pos.y = nilai diminta → viewportY palsu);
  - `viewport_span_valid` : hanya state y ≤ maxScroll (maxScroll = metadata
    bridge P4, fallback totalScrollHeight − viewport[1]).
Trace lama TIDAK di-clamp: ekornya dihitung (`scroll.tailSamples`) dan
diberi label; bukti utama pasca-fix adalah rekaman ulang (--stage).

Sumber dev (bukan held-out):
- moremedia-r : kasus utama viewport anchor
- foodnia     : drift (+ anchor bila ada)
- wearecollins: non-regression check (harus 0 anchor)

Pemakaian: python3 scripts/vai-audit.py [--stage stage74] [--label audit]
Output: runs/vai-track/<label>.json + <label>.md (key non-`cases` yang sudah
ada di JSON lama dipertahankan — catatan tangan tidak hilang saat re-run).
"""
from __future__ import annotations

import argparse
import datetime
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "runs/vai-track"
SITES = ("moremedia-r", "foodnia", "wearecollins")
ANCHOR_EPS = 8.0  # ambang refAnchored/genAnchored di metrics-v3 (Δy_viewport ≤ 8)


def case_paths(stage: str, site: str) -> dict:
    return {
        "ref": f"runs/demo-{stage}/{site}/trace.json",
        "cand": f"runs/eval-{stage}/{site}-canonical/{site}/candidate-{stage}/trace.json",
        "report": f"runs/eval-{stage}/{site}-canonical/{site}/report-v3-{stage}.json",
        "spec": f"runs/demo-{stage}/{site}/stdir.json",
    }


def load(p: str):
    with open(ROOT / p, encoding="utf-8") as f:
        return json.load(f)


def span(values) -> float:
    values = [v for v in values if isinstance(v, (int, float))]
    return round(max(values) - min(values), 2) if values else 0.0


def state_viewport(rect_y: float, state: dict):
    """Perkiraan viewportY ala evaluator (v3-adapter): docY - scrollY."""
    lm_y = (state.get("lm") or [0, 0])[1]
    ax_y = ((state.get("ax") or {}).get("t") or [0, 0, 0])[1]
    scroll_y = state.get("y", 0)
    return rect_y + lm_y + ax_y - scroll_y


def scroll_range(trace: dict) -> dict:
    """Rentang gulir valid dari metadata bridge P4; fallback untuk trace lama."""
    meta = trace.get("metadata") or {}
    steps = [s for s in meta.get("scrollSteps") or [] if isinstance(s, (int, float))]
    viewport_h = (meta.get("viewport") or [0, 0])[1]
    max_scroll = meta.get("maxScroll")
    if max_scroll is None:
        max_scroll = max(0.0, float(meta.get("totalScrollHeight") or 0) - float(viewport_h or 0))
    max_observed = meta.get("maxObservedY")
    if max_observed is None:
        max_observed = max(steps) if steps else 0
    tail = meta.get("scrollTailSamples")
    if tail is None:
        tail = sum(1 for y in steps if y > max_scroll + 0.5)
    complete = meta.get("scrollComplete")
    if complete is None:  # trace lama: lengkap bila sweep melewati bound
        complete = float(max_observed) >= float(max_scroll) - 25
    coverage = meta.get("scrollCoverage")
    if coverage is None:
        coverage = round(min(1.0, float(max_observed) / float(max_scroll)), 4) if max_scroll else 1.0
    return {
        "docHeight": meta.get("totalScrollHeight"),
        "viewportHeight": viewport_h,
        "maxScroll": max_scroll,
        "maxObservedY": max_observed,
        "frames": len(steps),
        "tailSamples": tail,
        "validSamples": len(steps) - tail,
        "lagSamples": meta.get("scrollLagSamples") or 0,
        "sensorClampsScroll": meta.get("scrollClamped") is True,
        "overshootPx": round(max(0.0, float(max_observed) - float(max_scroll)), 1),
        # PARSIAL: ekor 0 hanya membuktikan bagian yang teramati bersih.
        "complete": bool(complete),
        "coverage": coverage,
        "recordStatus": meta.get("recordStatus"),
    }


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
    scroll = scroll_range(ref)
    max_scroll = float(scroll["maxScroll"])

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
        r_valid = [s for s in r_states if s.get("y", 0) <= max_scroll + 0.5]
        r_vp_full = [state_viewport(r["rect"][1], s) for s in r_states] if r else []
        r_vp_valid = [state_viewport(r["rect"][1], s) for s in r_valid] if r else []
        # Kandidat: state kompak probe menyimpan `y` = viewportY LANGSUNG
        # (extractor.ts: y = state.viewportY; metrics.ts: viewportY = state.y),
        # jadi span = span(state.y) — bukan docY − scrollY. State kandidat
        # sparse (hanya saat berubah), sehingga span ini indikatif, bukan
        # trajektori penuh (denseSamples tidak disimpan di trace.json).
        c_vp = [s.get("y") for s in c_states if isinstance(s.get("y"), (int, float))] if c else []
        r_ty = [((s.get("ax") or {}).get("t") or [0, 0])[1] for s in r_states]
        c_ty = [((s.get("ax") or {}).get("t") or [0, 0])[1] for s in c_states]
        r_anc = ancestors(target, ref_by)
        c_anc = ancestors(target, can_by)
        in_fixed = target in fixed_subtree
        fixed_root = next((a for a in [target, *c_anc] if a in fixed_roots), None)
        parent = can_by.get(c.get("p")) if c and c.get("p") else None
        span_full = span(r_vp_full)
        span_valid = span(r_vp_valid)
        return {
            "target": target,
            "tag": (c or r or {}).get("tag"),
            "ref": {
                "present": r is not None,
                "rect": [round(v, 1) for v in r["rect"]] if r else None,
                "states": len(r_states),
                "states_valid": len(r_valid),
                "has_p": any(s.get("p") == 1 for s in r_states),
                "viewport_span": span_full,  # kompatibilitas Fase A (= full)
                "viewport_span_full": span_full,
                "viewport_span_valid": span_valid,
                "ty_span": span(r_ty),
            },
            "cand": {
                "present": c is not None,
                "rect": [round(v, 1) for v in c["rect"]] if c else None,
                "states": len(c_states),
                "has_p": any(s.get("p") == 1 for s in c_states),
                "viewport_span": span(c_vp),
                "viewport_span_source": "state.y = viewportY (sparse)",
                "ty_span": span(c_ty),
                "parent_rect": [round(v, 1) for v in parent["rect"]] if parent else None,
            },
            "ref_root": r_anc[-1] if r_anc else None,
            "in_spec_fixed_subtree": in_fixed,
            "spec_fixed_root": fixed_root,
            "cand_p_without_ref_p": any(s.get("p") == 1 for s in c_states) and not any(s.get("p") == 1 for s in r_states),
            # Label artefak: reference stabil pada rentang valid tetapi span
            # penuh > ambang cabang-2 (refSpan > 100) → violation berasal dari ekor.
            "tail_driven": span_valid <= ANCHOR_EPS and span_full > 100,
            # Trace parsial: reference hanya teramati sebagian rentang.
            "range": "full" if scroll["complete"] else f"partial ({scroll['coverage']:.0%})",
        }

    rows = [describe(v["target"]) for v in violations]
    by_root: dict = {}
    for row in rows:
        by_root.setdefault(row["spec_fixed_root"], []).append(row["target"])
    result = {
        "site": name,
        "scroll": scroll,
        "anchor_violations": len(violations),
        "anchor_targets": sorted({v["target"] for v in violations}),
        "drift_violations": len(drifts),
        "spec_fixed_roots": sorted(fixed_roots),
        "violations_per_fixed_root": {str(k): len(v) for k, v in by_root.items()},
        "in_fixed_subtree": sum(1 for r in rows if r["in_spec_fixed_subtree"]),
        "cand_p_without_ref_p": sum(1 for r in rows if r["cand_p_without_ref_p"]),
        "stable_full": sum(1 for r in rows if r["ref"]["viewport_span_full"] <= ANCHOR_EPS),
        "stable_valid": sum(1 for r in rows if r["ref"]["viewport_span_valid"] <= ANCHOR_EPS),
        "tail_driven": sum(1 for r in rows if r["tail_driven"]),
        "rows": rows,
    }
    print(f"[{name}] anchor={len(violations)} targets={len({v['target'] for v in violations})} "
          f"fixed_roots={len(fixed_roots)} in_fixed={result['in_fixed_subtree']} "
          f"cand_p_without_ref_p={result['cand_p_without_ref_p']} drift={len(drifts)} | "
          f"maxScroll={scroll['maxScroll']:g} maxY={scroll['maxObservedY']:g} tail={scroll['tailSamples']}/{scroll['frames']} "
          f"clamped={scroll['sensorClampsScroll']} complete={scroll['complete']} ({scroll['coverage']:.0%}) "
          f"stable_valid={result['stable_valid']} stable_full={result['stable_full']} tail_driven={result['tail_driven']}")
    return result


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--stage", default="stage74", help="stage rekaman dev (runs/demo-<stage>, runs/eval-<stage>)")
    ap.add_argument("--label", default="audit", help="nama berkas keluaran di runs/vai-track/")
    ap.add_argument("--sites", nargs="*", default=list(SITES))
    args = ap.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    cases = {}
    for site in args.sites:
        paths = case_paths(args.stage, site)
        missing = [p for p in paths.values() if not (ROOT / p).exists()]
        if missing:
            print(f"[{site}] dilewati — berkas tidak ada: {missing[0]}")
            continue
        cases[site] = audit_case(site, paths)

    json_path = OUT / f"{args.label}.json"
    previous = {}
    if json_path.exists():
        try:
            previous = json.loads(json_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            previous = {}
    payload = {k: v for k, v in previous.items() if k not in ("track", "date", "stage", "cases", "scroll_summary")}
    payload = {
        "track": f"viewport-anchor audit (read-only, {args.stage})",
        "date": datetime.date.today().isoformat(),
        "stage": args.stage,
        "scroll_summary": {
            site: {
                "maxScroll": c["scroll"]["maxScroll"],
                "maxObservedY": c["scroll"]["maxObservedY"],
                "tailSamples": c["scroll"]["tailSamples"],
                "validSamples": c["scroll"]["validSamples"],
                "sensorClampsScroll": c["scroll"]["sensorClampsScroll"],
                "complete": c["scroll"]["complete"],
                "coverage": c["scroll"]["coverage"],
                "anchor_violations": c["anchor_violations"],
                "stable_valid": c["stable_valid"],
                "stable_full": c["stable_full"],
                "tail_driven": c["tail_driven"],
            }
            for site, c in cases.items()
        },
        "cases": cases,
        **payload,
    }
    json_path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")

    lines = [f"# Audit VIEWPORT_ANCHOR_INVERSION (read-only) — {args.stage}", "",
             f"Dihasilkan `scripts/vai-audit.py --stage {args.stage} --label {args.label}` ({payload['date']}). "
             "Catatan mekanisme/rekonsiliasi: `runs/vai-track/notes.md`.", ""]
    for name, case in cases.items():
        sc = case["scroll"]
        lines.append(f"## {name}: {case['anchor_violations']} violations / {len(case['anchor_targets'])} target unik / drift {case['drift_violations']}")
        lines.append(f"- rentang gulir: maxScroll {sc['maxScroll']:g} · maxObservedY {sc['maxObservedY']:g} · "
                     f"ekor {sc['tailSamples']}/{sc['frames']} frame (overshoot {sc['overshootPx']:g}px) · lag {sc['lagSamples']} · "
                     f"sensor clamp: {'ya' if sc['sensorClampsScroll'] else 'tidak (pra-P4, ekor ditandai)'} · "
                     f"cakupan: {'LENGKAP' if sc['complete'] else 'PARSIAL'} ({sc['coverage']:.0%}, status {sc['recordStatus']})")
        lines.append(f"- reference stabil (Δviewport ≤ {ANCHOR_EPS:g}px) pada rentang valid: {case['stable_valid']}/{case['anchor_violations']}; "
                     f"pada rentang penuh: {case['stable_full']}/{case['anchor_violations']}; tail-driven: {case['tail_driven']}")
        lines.append(f"- spec fixed roots: {case['spec_fixed_roots'] or 'tidak ada'}")
        lines.append(f"- violations per fixed-root: {json.dumps(case['violations_per_fixed_root'])}")
        lines.append(f"- dalam subtree fixed: {case['in_fixed_subtree']}; candidate p=1 tanpa reference p: {case['cand_p_without_ref_p']}")
        lines.append("")
    (OUT / f"{args.label}.md").write_text("\n".join(lines), encoding="utf-8")
    print(f"wrote runs/vai-track/{args.label}.json + {args.label}.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
