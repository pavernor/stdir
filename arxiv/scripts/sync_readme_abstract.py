#!/usr/bin/env python3
"""Rebuild the copy-pasteable ASCII abstract in arxiv/README.md from main.tex.

Why this exists: the abstract block in the README is what gets pasted into arXiv's submission form.
An earlier version was produced by an ad-hoc regex strip, which silently ate `\\times` (20x5 -> 205),
`\\times`-based multiplication (11.20x -> 11.20), the exponent separator (2.10 10^-5) and `\\cref`
resolution ("((see text))"). This converter has explicit rules for those cases and refuses to emit
text containing the known failure signatures.

Usage: python3 arxiv/scripts/sync_readme_abstract.py
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TEX = ROOT / "arxiv" / "main.tex"
README = ROOT / "arxiv" / "README.md"

REPLACEMENTS = [
    (r"\times", "x"),
    (r"\cdot", "x"),
    (r"\times10^", "x10^"),
    (r"10^{-5}", "e-5"),
    (r"\ddash", "--"),
    (r"\emph", ""),
    (r"\textbf", ""),
    (r"\code", ""),
    (r"\fpath", ""),
    (r"\texttt", ""),
]


def strip_latex(tex: str) -> str:
    t = tex
    # command-with-one-braced-argument -> its content
    for _ in range(6):
        t = re.sub(r"\\(?:emph|textbf|texttt|code|fpath|textit|text)\{([^{}]*)\}", r"\1", t)
        t = re.sub(r"\\(?:ddash|times|cdot)\b", lambda m: {"\\ddash": "--", "\\times": "x", "\\cdot": "x"}[m.group(0)], t)
    # \cref / \Cref -> short parenthetical, never doubled
    t = re.sub(r"\\[cC]ref\{([^{}]*)\}", "", t)
    # math: keep the inner expression, converting the operators we care about
    def math(m: re.Match[str]) -> str:
        inner = m.group(1)
        # exponents first, so 10^{-5} -> 1e-5 before any operator rewriting
        inner = re.sub(r"10\^\{\s*-\s*5\s*\}", "1e-5", inner)
        inner = re.sub(r"10\^\{-?\s*(\d+)\s*\}", lambda mm: "10^" + str(int(mm.group(1)) * -1 if "-" in mm.group(0) else int(mm.group(1))), inner)
        inner = inner.replace(r"\times", "x").replace(r"\cdot", "x")
        inner = inner.replace("\\,", " ").replace("\\;", " ").replace("\\ ", " ")
        inner = re.sub(r"\\[a-zA-Z]+", "", inner)
        inner = inner.replace("{", "").replace("}", "")
        return inner
    t = re.sub(r"\$([^$]*)\$", math, t)
    # remaining commands and braces
    t = re.sub(r"\\[a-zA-Z]+\*?", "", t)
    t = t.replace("{", "").replace("}", "")
    t = t.replace("~", " ").replace("\\%", "%").replace("---", "--").replace("--", "--")
    t = t.replace("``", '"').replace("''", '"').replace("\\ ", " ")
    t = t.replace("\u00d7", "x").replace("\u2212", "-").replace("\u2192", "->").replace("\u2248", "~")
    t = re.sub(r"[ \t]+", " ", t)
    t = re.sub(r"\n+", " ", t)
    return t.strip()


def main() -> None:
    tex = TEX.read_text(encoding="utf-8")
    m = re.search(r"\\begin\{abstract\}(.*?)\\end\{abstract\}", tex, re.S)
    if not m:
        sys.exit("sync_readme_abstract: no abstract found in main.tex")
    body = strip_latex(m.group(1))

    # Guard rails: refuse to write text with the known corruption signatures.
    problems = []
    if "205 CV" in body or "20\u00d75" in body:
        problems.append("superscript lost: '20x5' became '205'")
    if re.search(r"\d\.\d\d display", body):
        problems.append("multiplication sign lost before 'display'")
    if re.search(r"\d\.\d\d 10\^", body):
        problems.append("exponent separator lost")
    if "((" in body or "see text" in body:
        problems.append("cref placeholder leaked")
    if problems:
        sys.exit("sync_readme_abstract: refusing to write, detected: " + "; ".join(problems))

    readme = README.read_text(encoding="utf-8")
    block = re.search(r"```text\n(Training language models.*?)\n```", readme, re.S)
    if not block:
        sys.exit("sync_readme_abstract: abstract block not found in README.md")
    readme = readme[: block.start(1)] + body + readme[block.end(1) :]
    README.write_text(readme, encoding="utf-8")

    figs = len(re.findall(r"\\includegraphics", tex)) + len(re.findall(r"\\begin\{tikzpicture\}", tex))
    tables = len(re.findall(r"\\begin\{table\}", tex))
    listings = len(re.findall(r"\\begin\{lstlisting\}", tex))
    pages = "?"
    pdf = ROOT / "arxiv" / "main.pdf"
    if pdf.exists():
        import subprocess

        out = subprocess.run(["pdfinfo", str(pdf)], capture_output=True, text=True).stdout
        pm = re.search(r"Pages:\s+(\d+)", out)
        if pm:
            pages = pm.group(1)
    # keep the metadata comment line in sync so the README cannot drift from the PDF again
    readme = README.read_text(encoding="utf-8")
    readme = re.sub(
        r"`\d+ pages, \d+ figures, \d+ tables, \d+ listings\.",
        f"`{pages} pages, {figs} figures, {tables} tables, {listings} listings.",
        readme,
    )
    readme = re.sub(r"\(pastikan \d+ halaman", f"(pastikan {pages} halaman", readme)
    readme = re.sub(r"compile lokal \(\d+ halaman", f"compile lokal ({pages} halaman", readme)
    README.write_text(readme, encoding="utf-8")
    print(f"sync_readme_abstract: abstract {len(body)} chars; PDF {pages} pages, {figs} figures, {tables} tables, {listings} listings")


if __name__ == "__main__":
    main()
