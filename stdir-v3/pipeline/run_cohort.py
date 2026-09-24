#!/usr/bin/env python3
"""Kohor paralel: N worker × (display + Chrome) dari satu queue situs.

Worker i memakai DISPLAY = base_display + i dan profil Chrome terpisah
(docs/01 §3). Setiap situs = satu subprocess run_site.py (isolasi penuh).
"""
from __future__ import annotations

import argparse
import json
import os
import queue
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

import yaml  # noqa: E402


def load_sites(path: str) -> list[tuple[str, str, list | None]]:
    with open(path, "r", encoding="utf-8") as fh:
        raw = yaml.safe_load(fh) or {}
    sites = []
    for slug, spec in raw.items():
        if isinstance(spec, str):
            sites.append((slug, spec, None))
        else:
            sites.append((slug, spec["url"], spec.get("actions")))
    return sites


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--sites", default=os.path.join(ROOT, "config", "sites.example.yaml"))
    ap.add_argument("--workers", type=int, default=3)
    ap.add_argument("--out", default=os.path.join(ROOT, "runs", "cohort"))
    ap.add_argument("--config", default=None)
    args = ap.parse_args()

    sites = load_sites(args.sites)
    os.makedirs(args.out, exist_ok=True)
    q: queue.Queue = queue.Queue()
    for item in sites:
        q.put(item)

    results: list[dict] = []
    lock = threading.Lock()

    def worker(i: int):
        while True:
            try:
                slug, url, actions = q.get_nowait()
            except queue.Empty:
                return
            site_out = os.path.join(args.out, slug)
            cmd = [sys.executable, os.path.join(HERE, "run_site.py"),
                   "--url", url, "--slug", slug, "--out", site_out,
                   "--display-no", str(base + i), "--config", args.config or ""]
            if actions:
                af = os.path.join(site_out, "actions.json")
                os.makedirs(site_out, exist_ok=True)
                with open(af, "w", encoding="utf-8") as fh:
                    json.dump(actions, fh)
                cmd += ["--actions", f"@{af}"]
            rc = subprocess.run(cmd, capture_output=True, text=True)
            meta_path = os.path.join(site_out, "meta.json")
            meta = {}
            if os.path.exists(meta_path):
                with open(meta_path, encoding="utf-8") as fh:
                    meta = json.load(fh)
            with lock:
                results.append({"slug": slug, "rc": rc.returncode, **{
                    k: meta.get(k) for k in ("status", "frames", "dropped_frames")}})
                print(f"[cohort] {slug}: {meta.get('status', f'rc={rc.returncode}')} "
                      f"frames={meta.get('frames')} dropped={meta.get('dropped_frames')}")
            q.task_done()

    base = 10  # selaras config/defaults.yaml base_display
    threads = [threading.Thread(target=worker, args=(i,), daemon=True)
               for i in range(args.workers)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    print("\nslug                 status     frames  dropped")
    for r in sorted(results, key=lambda r: r["slug"]):
        print(f"{r['slug']:<20} {str(r.get('status')):<10} "
              f"{str(r.get('frames')):<7} {r.get('dropped_frames')}")
    bad = [r for r in results if r.get("status") != "done"]
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
