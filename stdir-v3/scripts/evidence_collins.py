#!/usr/bin/env python3
"""Bukti kuantitatif F1–F8 pada trace COLLINS (pendamping docs/07 §2).

Generik untuk halaman sekelas COLLINS (`.card__inner`, `mux-video`, shelf
horizontal). Untuk pemeriksaan cakupan umum, pakai `coverage_check.py`.

Pemakaian:
    python3 scripts/evidence_collins.py runs/site/wearecollins/trace-v3.jsonl
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter


def matrix3d(transform: str | None):
    """16 angka matrix3d(…) — nama fungsi dibuang lebih dulu (jebakan '3d')."""
    if not transform or "matrix3d" not in transform:
        return None
    body = transform[transform.index("(") + 1: transform.rindex(")")]
    nums = [float(x) for x in body.split(",")]
    return nums if len(nums) == 16 else None


def theta_x(transform: str | None):
    m = matrix3d(transform)
    if not m:
        return None
    return round(math.degrees(math.acos(max(-1.0, min(1.0, m[5])))), 2)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("trace")
    args = ap.parse_args()

    rows = [json.loads(l) for l in open(args.trace, encoding="utf-8")]
    V = [r for r in rows if r["type"] == "FRAME"]
    H = [r for r in rows if r["type"] == "HFRAME"]

    def cards(nodes):
        return [n for n in nodes if n["t"] == "div" and "card__inner" in (n.get("c") or "")]

    theta, clip, trans = Counter(), Counter(), set()
    for r in V:
        for n in cards(r["nodes"]):
            t = theta_x(n.get("s", {}).get("transform"))
            if t is not None:
                theta[t] += 1
            if "clipPath" in n.get("s", {}):
                clip[n["s"]["clipPath"]] += 1
            if "transition" in n.get("s", {}):
                trans.add(n["s"]["transition"])

    print("F4 rotateX .card__inner — sebaran θ dari matrix3d mentah:")
    for v, k in theta.most_common(12):
        print(f"   θ={v:>7}°  ×{k}")
    if len(theta) > 12:
        print(f"   … {len(theta) - 12} nilai antara lain (tangga un-tilt)")

    print("\nF5 clip-path .card__inner:")
    for v, k in clip.most_common(3):
        print(f"   ×{k:<5} {v}")
    for t in list(trans)[:1]:
        print(f"   transition: {t[:120]}")

    biggest = None
    for r in H:
        cs = [n for n in r["nodes"] if "card" in (n.get("c") or "") and n["r"][2] > 200]
        if cs:
            if biggest is None:
                biggest = (r["pos"]["scrollLeft"], round(cs[0]["r"][0], 1))
            last = (r["pos"]["scrollLeft"], round(cs[0]["r"][0], 1))
    print(f"\nF6 shelf: {len(H)} HFRAME | scrollLeft {biggest[0]} → {last[0]} | "
          f"Δx kartu {biggest[1]} → {last[1]} (Δ{last[1]-biggest[1]:+.0f}px)")

    hero = [(r["pos"]["y"], n) for r in V for n in r["nodes"] if n["t"] == "mux-video"]
    per_frame = len(hero) // max(1, len(V))
    print(f"\nF7 mux-video: {per_frame} elemen/frame, shadow={hero[0][1].get('shadow')}, "
          f"r={hero[0][1]['r']}")

    hit = [(r["pos"]["y"], n) for r in V for n in r["nodes"]
           if "irresistible" in (n.get("x") or "").lower()]
    print(f"F8 frasa editorial: {len(hit)}/{len(V)} frame, r={hit[0][1]['r']}")

    ta = Counter(n["s"]["textAlign"] for r in V for n in r["nodes"]
                 if n.get("s", {}).get("textAlign"))
    print(f"\nF1 text-align non-default: {dict(ta)}")
    logo = next((n for r in V for n in r["nodes"] if n["t"] == "svg" and n["r"][2] < 100), None)
    btn = next((n for r in V for n in r["nodes"]
                if n["t"] == "button" and "menu" in (n.get("c") or "")), None)
    if logo:
        print(f"F2 logo svg  : {logo['r']}")
    if btn:
        print(f"F3 menu btn  : {btn['r']}")
    deltas = {round(V[i + 1]["tv"] - V[i]["tv"], 2) for i in range(len(V) - 1)}
    print(f"jam virtual  : delta unik {sorted(deltas)} | node/frame ≤ "
          f"{max(len(r['nodes']) for r in V)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())