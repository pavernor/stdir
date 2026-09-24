#!/bin/bash
set -e

echo "=========================================================="
echo "1. Generating Scientific Vector Charts (Python Matplotlib)..."
echo "=========================================================="
python3 generate_charts.py

echo ""
echo "=========================================================="
echo "2. Compiling Architecture Flowchart (Graphviz DOT)..."
echo "=========================================================="
dot -Tpdf figures/architecture.dot -o figures/architecture.pdf

echo ""
echo "=========================================================="
echo "3. Compiling Technical Research Report (technical_report.tex)..."
echo "=========================================================="
pdflatex -interaction=nonstopmode technical_report.tex
pdflatex -interaction=nonstopmode technical_report.tex

echo ""
echo "=========================================================="
echo "4. Compiling IEEE Journal Paper (paper.tex)..."
echo "=========================================================="
pdflatex -interaction=nonstopmode paper.tex
bibtex paper
pdflatex -interaction=nonstopmode paper.tex
pdflatex -interaction=nonstopmode paper.tex

echo ""
echo "=========================================================="
echo "SUCCESS! All documents compiled:"
echo " - paper/technical_report.pdf (10-page Technical Research Report with Flowchart & Plots)"
echo " - paper/paper.pdf (IEEE Transactions 2-column Journal Paper)"
echo "=========================================================="
