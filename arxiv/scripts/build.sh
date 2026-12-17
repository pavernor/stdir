#!/usr/bin/env bash
# Local build for the arXiv preprint.
#
# The manuscript uses the OFFICIAL ACM class (acmart.cls, manuscript format,
# nonacm) — there is no custom .sty in this directory any more. Everything
# loaded is available on arXiv's TeX Live, so this local build and the arXiv
# auto-TeX build use the same class and the same fonts.
set -euo pipefail

ARXIV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ARXIV_DIR"

echo "=== 1. Regenerating vector figures from committed JSON artifacts ==="
python3 scripts/generate_figures.py

python3 scripts/generate_zeroshot_section.py

echo "=== 2. Compiling (pdfLaTeX -> BibTeX -> pdfLaTeX x2) ==="
rm -f main.aux main.bbl main.blg main.out main.log
pdflatex -interaction=nonstopmode -halt-on-error main.tex > /tmp/arxiv_pass1.log
bibtex main > /tmp/arxiv_bibtex.log
pdflatex -interaction=nonstopmode -halt-on-error main.tex > /tmp/arxiv_pass2.log
pdflatex -interaction=nonstopmode -halt-on-error main.tex > /tmp/arxiv_pass3.log

echo "=== 3. Checking LaTeX errors, warnings, and overfull boxes ==="
if grep -nE "^! " main.log; then
  echo "FAIL: LaTeX errors found in main.log"
  exit 1
fi
# acmart prints informational warnings for every image; \Description is supplied.
if grep -nE "Overfull \\\\hbox|Undefined control|undefined|LaTeX Warning" main.log \
   | grep -vE "rerunfilecheck|Temporary extra page"; then
  echo "FAIL: unexpected warnings/overfull boxes in main.log"
  exit 1
fi
echo "PASS: zero LaTeX errors, zero overfull boxes, zero undefined references."

echo "=== 4. Checking PDF metadata & font embedding ==="
pdfinfo main.pdf | grep -E "Title|Author|Pages|Page size|PDF version"
if pdffonts main.pdf | grep -qiE "Type 3"; then
  echo "FAIL: Type 3 fonts present"
  exit 1
fi
echo "PASS: no Type 3 fonts."
pdffonts main.pdf

echo "=== DONE: $ARXIV_DIR/main.pdf ==="
