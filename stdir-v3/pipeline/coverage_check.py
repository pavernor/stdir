#!/usr/bin/env python3
"""Verifikasi cakupan sensor v3 pada satu trace-v3.jsonl (docs/06 §1, F1–F8).

Membaca trace hasil run_site dan melaporkan bukti per-cacat COLLINS, apa adanya:
kalau sinyal tidak ada, dilaporkan TIDAK ADA (bukan dianggap lulus).

Pemakaian:
    python3 pipeline/coverage_check.py runs/site/wearecollins/trace-v3.jsonl
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter


def load(path: str) -> list[dict]:
    rows = []
    with open(path, "r", encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def walk_nodes(rows: list[dict]):
    for r in rows:
        for n in r.get("nodes", []):
            yield r, n


def sample(items, n=3):
    out = []
    for it in items[:n]:
        out.append(it)
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("trace")
    ap.add_argument("--text", default="Design a future so irresistible",
                    help="cuplikan editorial F8 yang dicari (case-insensitive)")
    args = ap.parse_args()

    rows = load(args.trace)
    if not rows:
        print("trace kosong — tidak ada yang bisa diverifikasi")
        return 1

    frames = [r for r in rows if r["type"] == "FRAME"]
    hframes = [r for r in rows if r["type"] == "HFRAME"]
    all_nodes = list(walk_nodes(rows))
    tags = Counter(n["t"] for _, n in all_nodes)

    print(f"frame     : {len(frames)} FRAME + {len(hframes)} HFRAME")
    print(f"node      : {len(all_nodes)} total, {len(tags)} tag unik")
    print(f"truncated : {sum(1 for r in rows if r.get('truncated'))} frame")

    # F1 — text-align
    ta = [(n, n["s"]["textAlign"]) for _, n in all_nodes if "textAlign" in n.get("s", {})]
    print(f"\nF1 text-align      : {len(ta)} node")
    for n, v in sample(ta):
        print(f"   {n['t']}.{(n.get('c') or '')[:28]:<28} {v:<8} r={n['r']}")

    # F2/F3 — ukuran eksak non-media
    sized = [n for _, n in all_nodes if n["t"] in ("svg", "button", "img") and n["r"][3] > 0]
    print(f"\nF2/F3 rect eksak   : {len(sized)} node svg/button/img tinggi>0")
    for n in sample(sized):
        print(f"   {n['t']:<6} {n['r'][2]:>7.1f}x{n['r'][3]:<7.1f} {(n.get('c') or '')[:30]}")

    # F4 — matrix3d mentah
    m3 = [n for _, n in all_nodes if "matrix3d" in n.get("s", {}).get("transform", "")]
    print(f"\nF4 matrix3d        : {len(m3)} node")
    for n in sample(m3):
        print(f"   {n['t']}.{(n.get('c') or '')[:26]:<26} {n['s']['transform'][:60]}")

    # F5 — clip-path / transition
    cp = [n for _, n in all_nodes if "clipPath" in n.get("s", {})]
    tr = [(n, n["s"]["transition"]) for _, n in all_nodes
          if "transition" in n.get("s", {}) and "clip" in n["s"]["transition"]]
    print(f"\nF5 clip-path       : {len(cp)} node | transisi ber-clip: {len(tr)}")
    for n, v in sample(tr):
        print(f"   {n['t']}.{(n.get('c') or '')[:26]:<26} {v[:70]}")

    # F6 — scroller horizontal
    hs = [n for _, n in all_nodes if "hscroll" in n]
    print(f"\nF6 h-scroller      : {len(hs)} node ber-hscroll")
    for n in sample(hs):
        print(f"   {n['t']}.{(n.get('c') or '')[:30]:<30} {n['hscroll']}")
    for r in hframes:
        print(f"   HFRAME fid={r['fid']} pos={r['pos']}")

    # F7 — media shadow-DOM
    media = [(n, n.get("shadow")) for _, n in all_nodes if n.get("media")]
    print(f"\nF7 media           : {len(media)} node (shadow={sum(1 for _, s in media if s)})")
    for n, s in sample(media):
        print(f"   {n['t']:<14} shadow={s} r={n['r']}")

    # F8 — cuplikan teks
    texts = [n["x"] for _, n in all_nodes if n.get("x")]
    hit = [t for t in texts if args.text.lower() in t.lower()]
    print(f"\nF8 teks            : {len(texts)} node bertekst | frasa dicari: "
          f"{'DITEMUKAN' if hit else 'TIDAK ADA'}")
    for t in sample(hit):
        print(f"   {t[:100]}")

    # determinisme jam virtual
    if len(frames) > 2:
        deltas = {round(frames[i + 1]["tv"] - frames[i]["tv"], 2)
                  for i in range(len(frames) - 1)}
        print(f"\njam virtual        : {len(deltas)} nilai delta tv, contoh {sorted(deltas)[:4]}")
    return 0


if __name__ == "__main__":
    sys.exit(main())