#!/usr/bin/env python3
"""Merangkum kontrak kohort stage75 menjadi tabel markdown."""
import json
import pathlib
import re

ROOT = pathlib.Path("runs/demo")
rows = []
for contract_path in sorted(ROOT.glob("c75-*/proof/contract.json")):
    site = contract_path.parent.parent.name.replace("c75-", "")
    try:
        data = json.loads(contract_path.read_text())
    except Exception as error:
        rows.append((site, "READ-ERROR", str(error)[:40], "", ""))
        continue
    summary = data["summary"]
    lifts = []
    for check in data["checks"]:
        if check["name"].startswith("visual:"):
            match = re.search(r"lift=(-?[\d.]+)", check["detail"])
            lifts.append(match.group(1) if match else "?")
    unverified = ", ".join(summary.get("unverifiedChecks", [])) or "-"
    rows.append((
        site,
        summary["verdict"],
        f"{summary['pass']}/{summary['fail']}/{summary['unverified']}/{summary.get('vacuous', 0)}",
        " ".join(lifts),
        unverified,
    ))

print("\n## Kohort stage75 — verdict pipeline baru per situs\n")
print("| Situs | Verdict | pass/fail/unverified/vacuous | Lift visual (0,00→1,00) | Unverified |")
print("|---|---|---|---|---|")
for site, verdict, counts, lifts, unverified in rows:
    print(f"| {site} | {verdict} | {counts} | {lifts} | {unverified} |")
