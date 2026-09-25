#!/usr/bin/env python3
"""Stage 7.3 — independent replay determinism check (held-out).

Compares run-1 vs run-2 of the full chain: spec->component compile hashes,
candidate traces, reports and summaries. Volatile keys (timestamps and
run-directory proof paths) are stripped before hashing; raw hash equality is
reported separately so that any difference is explained, not hidden.
"""
from __future__ import annotations

import hashlib
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
HELDOUT = ROOT / "runs/stage72/heldout"
VOLATILE_KEYS = {"sampledAt", "generatedAt", "measuredAt", "capturedAt", "takenAt"}
VOLATILE_PATH_KEYS = {"visualDiffImages", "phaseProofs"}
# Preview server memakai port dinamis; url bukan properti konten.
VOLATILE_URL_KEYS = {"url"}


def sha256_file(p: pathlib.Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def strip(value, parent_key: str | None = None):
    if isinstance(value, dict):
        return {
            k: strip(v, k)
            for k, v in value.items()
            if k not in VOLATILE_KEYS
            and k not in VOLATILE_PATH_KEYS
            and not (k in VOLATILE_URL_KEYS and parent_key == "metadata")
        }
    if isinstance(value, list):
        return [strip(v) for v in value]
    return value


def content_hash(value) -> str:
    return hashlib.sha256(json.dumps(strip(value), sort_keys=True).encode()).hexdigest()


def diff_paths(a, b, path: str = "", out: list | None = None, limit: int = 40):
    out = out if out is not None else []
    if len(out) >= limit:
        return out
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a:
                out.append(f"{path}.{k}: only run2")
            elif k not in b:
                out.append(f"{path}.{k}: only run1")
            else:
                diff_paths(a[k], b[k], f"{path}.{k}", out, limit)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: len {len(a)} vs {len(b)}")
        else:
            for i, (x, y) in enumerate(zip(a, b)):
                diff_paths(x, y, f"{path}[{i}]", out, limit)
    elif a != b:
        out.append(f"{path}: {str(a)[:38]} vs {str(b)[:38]}")
    return out


def main() -> int:
    report = {"stage": "7.3 replay", "sites": {}, "allContentEqual": True}
    for identity_path in sorted(HELDOUT.glob("*-identity.json")):
        identity = json.loads(identity_path.read_text())
        slug, arm = identity["slug"], identity["arm"]
        d = identity["digests_full"]
        entry = report["sites"].setdefault(slug, {})
        arm_entry = entry.setdefault(arm, {})

        # component / kinetics: independent recompile of the SAME arm spec.
        replay_dir = pathlib.Path("/tmp/opencode/replay") / (slug if arm == "canonical" else f"{slug}-legacy")
        for key in ("component", "kinetics"):
            name = "GeneratedPage.tsx" if key == "component" else "kinetics.json"
            replay = replay_dir / name
            arm_entry[key] = (
                "recompiled_equal"
                if replay.exists() and sha256_file(replay) == d[key]["sha256"]
                else "RECOMPILE_MISMATCH"
            )

        # candidate trace / report / summary: run-1 vs run-2
        suffix = "-stage7c" if arm == "canonical" else "-stage7c-legacy"
        run1 = {
            "candidate": ROOT / d["candidate_trace"]["path"],
            "report": ROOT / d["report"]["path"],
            "summary": ROOT / d["summary"]["path"],
        }
        run2 = {
            "candidate": ROOT / f"runs/eval-stage7c/{slug}-{arm}-run2/{slug}/candidate{suffix}/trace.json",
            "report": ROOT / f"runs/eval-stage7c/{slug}-{arm}-run2/{slug}/report-v3{suffix}.json",
            "summary": ROOT / f"runs/eval-stage7c/{slug}-{arm}-run2/summary{suffix}.json",
        }
        for key in run1:
            a, b = run1[key], run2[key]
            if not a.exists() or not b.exists():
                arm_entry[key] = "MISSING_ARTIFACT"
                report["allContentEqual"] = False
                continue
            raw_a, raw_b = sha256_file(a), sha256_file(b)
            data_a, data_b = json.loads(a.read_text()), json.loads(b.read_text())
            content_equal = content_hash(data_a) == content_hash(data_b)
            differences = diff_paths(strip(data_a), strip(data_b))
            arm_entry[key] = {
                "content_equal": content_equal,
                "raw_equal": raw_a == raw_b,
                "raw_run1": raw_a[:16],
                "raw_run2": raw_b[:16],
                "difference_count": len(differences),
                "differences_sample": differences[:8],
            }
            if not content_equal:
                report["allContentEqual"] = False

    (HELDOUT / "replay.json").write_text(json.dumps(report, indent=2) + "\n")
    print(f"[replay] allContentEqual={report['allContentEqual']}")
    for slug, arms in report["sites"].items():
        for arm, entry in arms.items():
            flags = {k: (v if isinstance(v, str) else v["content_equal"]) for k, v in entry.items()}
            print(f"[replay] {slug}/{arm}: {flags}")
    return 0 if report["allContentEqual"] else 1


if __name__ == "__main__":
    raise SystemExit(main())