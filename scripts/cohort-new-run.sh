#!/usr/bin/env bash
# Kohor baru (pengujian umum): 3 situs scroll-animated di luar kohort stage75.
# Tujuan: menguji apakah kelas yang sudah diperbaiki (terkunci-konsisten,
# provenance teks) berlaku umum — bukan hanya pada situs yang dilatih.
# Probe dijalankan langsung (trace baru), lalu kontrak demo per situs.
set -u
cd "$(dirname "$0")/.."
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=8192"
SITES=(
  "linear|https://linear.app/"
  "rive|https://rive.app/"
  "superlist|https://superlist.com/"
)
mkdir -p runs/cohort-new
i=0
for entry in "${SITES[@]}"; do
  site="${entry%%|*}"
  url="${entry#*|}"
  port=$((5400 + i))
  echo "[$(date -Is)] === $site ($url) ===" | tee -a runs/cohort-new/batch.log

  if [ -s "runs/cohort-new/$site/trace.json" ]; then
    echo "[$(date -Is)] $site: trace sudah ada — probe dilewati" | tee -a runs/cohort-new/batch.log
  else
    npx tsx src/probe/run.ts --url "$url" --out "runs/cohort-new/$site" --viewport 1440x900 \
      --max-elements 600 --time-window 12000 --time-runs 3 --interaction-discover \
      --channel chrome >> "runs/cohort-new/batch.log" 2>&1 \
      || { echo "[$(date -Is)] $site: PROBE GAGAL" | tee -a runs/cohort-new/batch.log; i=$((i + 1)); continue; }
  fi

  npx tsx src/dsl/run.ts --trace "runs/cohort-new/$site/trace.json" \
    --out "runs/cohort-new/$site/stdir.json" >> "runs/cohort-new/batch.log" 2>&1 \
    || { echo "[$(date -Is)] $site: DSL GAGAL" | tee -a runs/cohort-new/batch.log; i=$((i + 1)); continue; }

  npx tsx src/compiler/run.ts --spec "runs/cohort-new/$site/stdir.json" \
    --out "src/generated/cn-$site-det" >> "runs/cohort-new/batch.log" 2>&1 \
    || { echo "[$(date -Is)] $site: COMPILER GAGAL" | tee -a runs/cohort-new/batch.log; i=$((i + 1)); continue; }

  npx tsx scripts/demo-run.ts --spec-dir "runs/cohort-new/$site" --slug "cn-$site" \
    --suffix "-det" --playground "playground-cn-$site" --port "$port" \
    --offline --channel chrome >> "runs/cohort-new/batch.log" 2>&1 \
    || echo "[$(date -Is)] $site: DEMO GAGAL" | tee -a runs/cohort-new/batch.log
  i=$((i + 1))
done

python3 - >> runs/cohort-new/SUMMARY.md <<'PY' || true
import json, pathlib, re
rows = []
for contract_path in sorted(pathlib.Path("runs/cohort-new").glob("*/proof/contract.json")):
    site = contract_path.parent.parent.name
    try:
        data = json.loads(contract_path.read_text())
    except Exception as error:
        rows.append((site, "READ-ERROR", str(error)[:40], "", ""))
        continue
    s = data["summary"]
    lifts = []
    for check in data["checks"]:
        if check["name"].startswith("visual:"):
            m = re.search(r"lift=(-?[\d.]+)", check["detail"])
            lifts.append(m.group(1) if m else "?")
    rows.append((site, s["verdict"], f"{s['pass']}/{s['fail']}/{s['unverified']}/{s.get('vacuous', 0)}", " ".join(lifts),
                 ", ".join(s.get("unverifiedChecks", [])) or "-"))
print("\n## Kohort baru — situs di luar pelatihan\n")
print("| Situs | Verdict | pass/fail/unverified/vacuous | Lift visual | Unverified |")
print("|---|---|---|---|---|")
for row in rows:
    print("| " + " | ".join(str(x) for x in row) + " |")
PY
echo "[$(date -Is)] BATCH BARU SELESAI" | tee -a runs/cohort-new/batch.log
