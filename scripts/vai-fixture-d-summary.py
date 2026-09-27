#!/usr/bin/env python3
"""Render runs/vai-track/fixture-d.json (Fase D counterfactual) → fixture-d.md.

Tabel per arm: geometri kandidat vs referensi (Δrect per peran, simpul subtree
yang bergeser > toleransi), span viewportY kandidat, evaluator (fidelity, EPR,
violation). Tidak menghitung ulang apa pun — hanya membaca hasil harness.
"""
from __future__ import annotations

import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT = ROOT / "runs/vai-track"


def fmt_delta(row) -> str:
    d = row.get("delta")
    return f"[{d[0]:+d},{d[1]:+d}]" if d else "—"


def fmt_diag(arm: dict) -> str:
    g = (arm.get("diagnostics") or {}).get("geometry")
    if not g:
        return "—"
    roots = ", ".join(f"{r['id']}:{r['displaced']}" for r in g.get("roots", [])[:3])
    return f"{g['displaced']}/{g['compared']} (netNew {g['netNew']}) {roots}"


def fmt_viol(v: dict) -> str:
    return ", ".join(f"{k.replace('_', ' ').lower()} {n}" for k, n in sorted(v.items())) or "tidak ada"


def main() -> int:
    d = json.loads((OUT / "fixture-d.json").read_text(encoding="utf-8"))
    tol = d.get("tolerancePx", 4)
    lines = ["# Fase D — counterfactual constant-transform / nested-fixed (rantai produksi)", "",
             f"Sumber: `scripts/vai-fixture-d.ts` → `fixture-d.json` ({d.get('generatedAt', '')[:10]}). "
             f"Toleransi geometri ±{tol} px. Semua arm = opsi opt-in `BuildSTDIROptions`; default tidak berubah.", "",
             "Arm: current = perilaku saat ini · allow = fixedGuard allow-constant-transform (M3) · "
             "rootonly = fixedSubtree root-only (M1) · pretx = measuredInset pre-transform (M2).", ""]
    f = d.get("fixture")
    if f:
        s = f["sensor"]; m = f["mapping"]
        lines += ["## Fixture `fixtures/vai/d.html` (sensor v3, rekaman `record-d`)", "",
                  f"- sensor: {s['frames']} frame · maxScroll {s['maxScroll']} · ekor {s['tailSamples']} · clamp {s['scrollClamped']} · lengkap {s['complete']}",
                  f"- peran → q-path: {json.dumps(m)}", "",
                  "| Arm | pinT (root transform) Δ | pinT spec | pinTCopy (cucu) Δ | pinP (root plain) Δ | pinPCopy (cucu) Δ | subtree T bergeser | subtree P bergeser | flowCopy Δ / span | fidelity | EPR | violation | diag geometri (netNew / root) | diag anchorFlow |",
                  "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
        for arm, a in f["arms"].items():
            r = a["roles"]; st = a["subtrees"]; ev = a["evaluator"]
            t = st[m["pinT"]]; p = st[m["pinP"]]
            spec = r["pinT"]["spec"]
            fc = r["flowCopy"]["cand"] or {}
            lines.append(f"| {arm} | {fmt_delta(r['pinT'])} | {spec['position']} {spec['inset']} | {fmt_delta(r['pinTCopy'])} | {fmt_delta(r['pinP'])} | {fmt_delta(r['pinPCopy'])} | "
                         f"{t['displaced']}/{t['nodes']} | {p['displaced']}/{p['nodes']} | {fmt_delta(r['flowCopy'])} / {fc.get('viewportSpan')} | "
                         f"{ev['fidelity']} | {ev['epr']} | {fmt_viol(ev['violations'])} | {fmt_diag(a)} | {len((a.get('diagnostics') or {}).get('anchorFlow') or [])} |")
        lines.append("")
        fp = f.get("flowPair")
        if fp:
            lines += ["### Pasangan natural-flow (`d-c-flow.html`: pin-t & pin-p dipaksa static, di-probe langsung)", "",
                      f"- evaluator terkunci: verdict {fp['evaluator']['verdict']}, VIEWPORT_ANCHOR_INVERSION pada {fp['evaluator']['anchorInversionTargets'] or 'tidak ada'} ({fmt_viol(fp['evaluator']['violations'])})",
                      f"- diagnostik VIEWPORT_ANCHOR_FLOW: {json.dumps(fp['diagnostic']['anchorFlow'])}",
                      f"- ekspektasi: {json.dumps(fp['expectations'])}", ""]
    for slug, entry in (d.get("dev") or {}).items():
        lines += [f"## Dev `{slug}` (stage {entry.get('stage')}, trace vai-c)", ""]
        subtrees = sorted({k for a in entry["arms"].values() for k in a["subtrees"].keys()})
        roles = sorted({k for a in entry["arms"].values() for k in a["roles"].keys()})
        di = entry.get("defaultIdentity")
        if di:
            lines += [f"- identitas default vs spec pra-Fase D `{di['specPath']}`: **{'IDENTIK' if di['identical'] else 'BERBEDA'}** (root+kinetics; sha256 {di['sha256Before'][:12]} vs {di['sha256Now'][:12]})", ""]
        head = "| Arm | " + " | ".join(f"{s} bergeser (fixed, pruned)" for s in subtrees) + " | " + " | ".join(f"{r} Δ / span / pinned" for r in roles[:3]) + " | fidelity | EPR | violation | diag geometri (netNew / top root) | diag anchorFlow |"
        lines += [head, "|" + "---|" * (head.count("|") - 1)]
        for arm, a in entry["arms"].items():
            ev = a["evaluator"]
            cells = [f"{a['subtrees'][s]['displaced']}/{a['subtrees'][s]['nodes']} ({a['subtrees'][s]['fixedNodes']}, {a['subtrees'][s].get('pruned', 0)})" for s in subtrees]
            rcells = []
            for r in roles[:3]:
                row = a["roles"].get(r) or {}
                c = row.get("cand") or {}
                rcells.append(f"{fmt_delta(row)} / {c.get('viewportSpan', '—')} / {c.get('pinned', '—')}")
            lines.append(f"| {arm} | " + " | ".join(cells) + " | " + " | ".join(rcells) + f" | {ev['fidelity']} | {ev['epr']} | {fmt_viol(ev['violations'])} | {fmt_diag(a)} | {len((a.get('diagnostics') or {}).get('anchorFlow') or [])} |")
        lines.append("")
    (OUT / "fixture-d.md").write_text("\n".join(lines), encoding="utf-8")
    print("wrote runs/vai-track/fixture-d.md")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
