#!/usr/bin/env python3
"""Bandingkan geometri settle s=0 antara dua trace (id elemen → kotak rendered). Murni stdlib."""
import json, os, sys

BASE = "runs/verifier-04"
TOL = 0.5      # px
PASS_FRAC = 0.99


def boxes(path):
    t = json.load(open(path))
    md = t.get("metadata") or {}
    zero = next((s for s in (md.get("settledGeometry") or []) if s.get("progress") == 0 and s.get("scrollY") == 0), None)
    out = {}
    for eid, b in ((zero or {}).get("boxes") or {}).items():
        r = b.get("rendered")
        if r:
            out[eid] = r
    rects = {e["id"]: e.get("rect") for e in t.get("elements") or []}
    return out, rects, len(t.get("elements") or []), md.get("totalScrollHeight"), zero is not None


def compare(a, b):
    ba, ra, na, ha, sa = boxes(a)
    bb, rb, nb, hb, sb = boxes(b)
    both = set(ba) & set(bb)
    if not both:
        return {"matched": 0, "pass": False, "why": "tidak ada kotak settle yang cocok"}
    diffs = [max(abs(ba[k][i] - bb[k][i]) for i in range(4)) for k in both]
    ok = sum(1 for d in diffs if d <= TOL)
    both_rect = set(ra) & set(rb)
    rdiffs = [max(abs(ra[k][i] - rb[k][i]) for i in range(4)) for k in both_rect if ra[k] and rb[k]]
    rok = sum(1 for d in rdiffs if d <= TOL)
    same_ids = set(ba) == set(bb)
    pass_ = same_ids and ok / len(diffs) >= PASS_FRAC and (not rdiffs or rok / len(rdiffs) >= PASS_FRAC)
    return {"matched": len(both), "only_a": len(set(ba) - set(bb)), "only_b": len(set(bb) - set(ba)), "elements": (na, nb),
            "settle_frac_ok": ok / len(diffs), "rect_frac_ok": (rok / len(rdiffs)) if rdiffs else None,
            "max_diff": max(diffs), "height": (ha, hb), "pass": pass_}


def main():
    import re
    rows, verdicts = [], []
    # daftar kandidat = aturan yang sama dengan stdir-validate.sh: 4 kurasi + 4 generik pertama yang selesai
    done = [re.sub(r"^\[exit ([^=]*)=.*", r"\1", l.strip()) for l in open(f"{BASE}/chain.log") if l.startswith("[exit ")]
    cur = [s for s in done if s.startswith("cur-")][:4]
    gen = [s for s in done if s.split("-")[0] in ("bs", "sb", "wp", "h5u", "twui")][:4]
    cands = cur + gen
    for slug in cands:
        orig, light = f"{BASE}/traces/{slug}/trace.json", f"{BASE}/validation/{slug}-light/trace.json"
        if os.path.exists(light) and os.path.exists(orig):
            r = compare(orig, light)
            rows.append((slug, "ringan", r)); verdicts.append(r["pass"])
    strict_pairs = [(s, "ketat-ulang") for s in cands if os.path.exists(f"{BASE}/validation/{s}-strict2/trace.json")]
    for slug, mode in strict_pairs:
        r = compare(f"{BASE}/traces/{slug}/trace.json", f"{BASE}/validation/{slug}-strict2/trace.json")
        rows.append((slug, mode, r))
    print("\n=== PERBANDINGAN GEOMETRI s=0 (asli ketat vs ulang) ===")
    print(f"{'slug':30s} {'mode':13s} {'elemen':9s} {'cocok':6s} {'hanyaA':7s} {'hanyaB':7s} {'settle≤0.5px':13s} {'rect≤0.5px':11s} {'maksΔ':7s} {'tinggi':14s} lulus")
    for slug, mode, r in rows:
        if not r.get("matched"):
            print(f"{slug:30s} {mode:13s} {r.get('why')}"); continue
        rf = r["rect_frac_ok"]
        print(f"{slug:30s} {mode:13s} {str(r['elements']):9s} {r['matched']:<6d} {r['only_a']:<7d} {r['only_b']:<7d} {r['settle_frac_ok']:<13.4f} {('<n/a>' if rf is None else format(rf, '.4f')):<11s} {r['max_diff']:<7.2f} {str(r['height']):14s} {'YA' if r['pass'] else 'TIDAK'}")
    light_pass = sum(1 for s, m, r in rows if m == "ringan" and r["pass"]); light_n = sum(1 for s, m, r in rows if m == "ringan")
    strict_pass = sum(1 for s, m, r in rows if m == "ketat-ulang" and r["pass"]); strict_n = sum(1 for s, m, r in rows if m == "ketat-ulang")
    print(f"\nringan: {light_pass}/{light_n} lulus | ketat-ulang (baseline variasi): {strict_pass}/{strict_n} lulus")
    print("KEPUTUSAN (ambang: semua ringan lulus):", "RESEP RINGAN DITERIMA" if light_n and light_pass == light_n else "RESEP RINGAN DITOLAK / PERLU TINJAUAN")


    out = {"rows": [{"slug": s, "mode": m, **{k: v for k, v in r.items() if not isinstance(v, tuple)}} for s, m, r in rows]}
    json.dump(out, open(f"{BASE}/validation/compare.json", "w"), indent=1, default=float)


if __name__ == "__main__":
    main()
