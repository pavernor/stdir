#!/usr/bin/env python3
"""Remove candidates' lines from a rank_probe checkpoint so `--resume` measures them again.

    python drop-ckpt-lines.py <ckpt.jsonl> <domain>:<id> [<domain>:<id> ...]

Used when pages failed for an environment reason (e.g. a font that was missing on the machine) and the
environment has since been fixed. Everything else in the checkpoint is kept byte for byte.
"""
import json
import sys

path, pairs = sys.argv[1], {tuple(p.split(":", 1)) for p in sys.argv[2:]}
text = open(path, encoding="utf-8").read()
kept, dropped = [], []
for line in text.split("\n"):
    if line.strip():
        row = json.loads(line)
        if (row["domain"], row["id"]) in pairs:
            dropped.append(f"{row['domain']}:{row['id']}")
            continue
    kept.append(line)
open(path, "w", encoding="utf-8", newline="\n").write("\n".join(kept))
print(f"dropped {len(dropped)} line(s): {', '.join(dropped)} | kept {sum(1 for k in kept if k.strip())}")
