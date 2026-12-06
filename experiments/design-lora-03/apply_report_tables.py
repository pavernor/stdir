#!/usr/bin/env python3
"""Splice the generated numbers into REPORT-LORA-03.md §7.5–§7.6.

Every numeric block in those sections is produced by `render_report_tables.py` from the result
JSONs and inserted between HTML comment markers; nothing in them is typed by hand. Run after
`sync_artifacts.sh` (which regenerates the JSONs):

    python3 experiments/design-lora-03/render_report_tables.py > results_v31/report_tables.md
    python3 experiments/design-lora-03/apply_report_tables.py
"""
from __future__ import annotations

import os
import re
import subprocess
import sys

EXP = os.path.dirname(os.path.abspath(__file__))
REPORT = os.path.join(EXP, 'REPORT-LORA-03.md')
PY = sys.executable

# (start marker regex, end marker regex or None = up to the next blank line, generator section)
BLOCKS = [
    # §7.5 table
    (re.compile(r'^\| Arm \| Compiler \| QA 8-Gate U/C \|'), re.compile(r'^\| `v3_dpo_offline` \| \*\*grammar\*\*.*\|$'), '7.5'),
    # §7.5 bullets
    (re.compile(r'^- The grammar compiler raises hero pixel diversity'), re.compile(r'^- Paired \(exact sign tests.*'), '7.5-bullets'),
    # §7.5.1 table
    (re.compile(r'^\| Arm \(DINOv2 hero mean; twins `<0\.06`\) \|'), re.compile(r'^\| `v3_dpo_offline` \| 0\.\d+ \(\d+/210\).*\|$'), '7.5.1'),
    # §7.5.1 closing paragraph
    (re.compile(r'^\*\*75.*% of the hero-diversity gain|^\*\*The grammar families carry'), re.compile(r'^.*That is why `strategy` is the default\.$'), '7.5.1-text'),
    # §7.6 intro + attribution bullets (the "Reading" bullet ends with the static verifier paragraph)
    (re.compile(r'^QA is identical in every arm|^\*\*75|^QA pass rates between the two compilers|^- QA is identical|^QA pass rates are identical'), re.compile(r'^- \*\*Reading:\*\*.*before\*\* training/DPO v4\.$'), '7.6'),
]


def generated(section: str) -> str:
    out = subprocess.run([PY, os.path.join(EXP, 'render_report_tables.py'), '--section', section], capture_output=True, text=True, check=True).stdout
    lines = [ln for ln in out.split('\n') if ln.strip() and not ln.startswith('<!--') and not ln.startswith('sections strategy/content')]
    return '\n'.join(lines)


def splice(text: str, start: re.Pattern, end: re.Pattern, body: str) -> str:
    lines = text.split('\n')
    s = next((i for i, ln in enumerate(lines) if start.match(ln)), None)
    if s is None:
        raise SystemExit(f'start marker not found: {start.pattern[:60]}')
    e = next((i for i in range(s, len(lines)) if end.match(lines[i])), None)
    if e is None:
        raise SystemExit(f'end marker not found after line {s}: {end.pattern[:60]}')
    return '\n'.join(lines[:s] + body.split('\n') + lines[e + 1:])


def main() -> None:
    text = open(REPORT, encoding='utf-8').read()
    for start, end, section in BLOCKS:
        text = splice(text, start, end, generated(section))
    open(REPORT, 'w', encoding='utf-8').write(text)
    print(f'applied generated tables/bullets to {os.path.relpath(REPORT)} (sections: {", ".join(b[2] for b in BLOCKS)})')


if __name__ == '__main__':
    main()
