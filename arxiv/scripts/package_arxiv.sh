#!/usr/bin/env bash
set -euo pipefail

ARXIV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ARXIV_DIR"

# Ensure fresh build first
bash scripts/build.sh

BUNDLE="arxiv-submission.tar.gz"
rm -f "$BUNDLE"

echo "=== 1. Creating clean arXiv submission archive ($BUNDLE) ==="
# acmart.cls, ACM-Reference-Format.bst and the Libertine/Inconsolata fonts all
# ship with arXiv's TeX Live, so only sources and the compiled .bbl are needed.
tar --sort=name --owner=0 --group=0 --numeric-owner -czf "$BUNDLE" \
  main.tex \
  main.bbl \
  tables/zeroshot_status.tex \
  figures/fig_goodhart_alignment.pdf \
  figures/fig_compiler_diversity.pdf \
  figures/fig_brieffit_inference.pdf

echo "Archive contents:"
tar -tzvf "$BUNDLE"

echo "=== 2. Simulating arXiv auto-TeX server (isolated compile WITHOUT bibtex/.bib) ==="
SANDBOX="$(mktemp -d /tmp/arxiv_autotex_sim.XXXXXX)"
trap 'rm -rf "$SANDBOX"' EXIT
tar -xzf "$BUNDLE" -C "$SANDBOX"

(
  cd "$SANDBOX"
  pdflatex -interaction=nonstopmode -halt-on-error main.tex > pass1.log
  pdflatex -interaction=nonstopmode -halt-on-error main.tex > pass2.log
  # Third pass: a two-pass build can still report "Label(s) may have changed" when a
  # \input-generated table lands on a new page. arXiv runs TeX to a fixed point; match it.
  pdflatex -interaction=nonstopmode -halt-on-error main.tex > pass3.log

  echo "Checking sandbox warnings/errors:"
  if grep -nE "^! " main.log; then
    echo "ERROR: LaTeX errors in arXiv simulation!"
    exit 1
  fi
  if grep -nE "Overfull \\\\hbox|Undefined control|undefined|LaTeX Warning" main.log \
     | grep -vE "rerunfilecheck|Temporary extra page"; then
    echo "ERROR: Unexpected warnings or overfull boxes in arXiv simulation!"
    exit 1
  fi
  echo "PASS: Zero errors, zero overfull boxes, zero undefined refs/citations."

  echo "Checking sandbox PDF metadata:"
  pdfinfo main.pdf | grep -E "Title|Author|Pages|Page size|PDF version"

  echo "Checking sandbox embedded fonts (no Type 3, no mismatch):"
  FONTS_OUT="$(pdffonts main.pdf 2>&1)"
  echo "$FONTS_OUT"
  if echo "$FONTS_OUT" | grep -qiE "Type 3|Syntax Warning|Error"; then
    echo "ERROR: Font hygiene check failed!"
    exit 1
  fi
  echo "PASS: Font hygiene verified."
)

# Remove local build transients (keep main.pdf and main.bbl)
rm -f main.aux main.log main.out main.blg

echo "=== SUCCESS: $ARXIV_DIR/$BUNDLE is verified and ready to upload to arXiv! ==="
