#!/usr/bin/env bash
# Kohort stage75: re-probe situs kohort stage73 dengan pipeline baru
# (settled-geometry arm, ambient masking, time-window 12 dtk, discovery),
# lalu kontrak demo per situs. Hasil diringkas ke runs/cohort75/SUMMARY.md.
set -u
cd "$(dirname "$0")/.."
# Time-arm 12 dtk x ~900 binding x 6 jendela menghasilkan jutaan sampel —
# heap default Node OOM pada situs berat (cuberto 890 elemen).
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=8192"
SITES=(
  "locomotive|https://locomotive.ca/en"
  "cuberto|https://cuberto.com/"
  "brittanychiang|https://brittanychiang.com/"
  "howvideo|https://howvideo.works/"
  "lume-land|https://lume.land/"
  "overreacted|https://overreacted.io/"
  "pudding-ew|https://pudding.cool/2026/07/essential-words/"
)
mkdir -p runs/cohort75
i=0
for entry in "${SITES[@]}"; do
  site="${entry%%|*}"
  url="${entry#*|}"
  port=$((4300 + i))
  echo "[$(date -Is)] === $site ($url) ===" | tee -a runs/cohort75/batch.log

  # Trace dari percobaan sebelumnya dipakai ulang (probe = langkah termahal).
  if [ -s "runs/cohort75/$site/trace.json" ]; then
    echo "[$(date -Is)] $site: trace sudah ada — probe dilewati" | tee -a runs/cohort75/batch.log
  else
    npx tsx src/probe/run.ts --url "$url" --out "runs/cohort75/$site" --viewport 1440x900 \
      --max-elements 600 --time-window 12000 --time-runs 3 --interaction-discover \
      --channel chrome >> "runs/cohort75/batch.log" 2>&1 \
      || { echo "[$(date -Is)] $site: PROBE GAGAL" | tee -a runs/cohort75/batch.log; i=$((i + 1)); continue; }
  fi

  npx tsx src/dsl/run.ts --trace "runs/cohort75/$site/trace.json" \
    --out "runs/cohort75/$site/stdir.json" >> "runs/cohort75/batch.log" 2>&1 \
    || { echo "[$(date -Is)] $site: DSL GAGAL" | tee -a runs/cohort75/batch.log; i=$((i + 1)); continue; }

  npx tsx src/compiler/run.ts --spec "runs/cohort75/$site/stdir.json" \
    --out "src/generated/c75-$site-det" >> "runs/cohort75/batch.log" 2>&1 \
    || { echo "[$(date -Is)] $site: COMPILER GAGAL" | tee -a runs/cohort75/batch.log; i=$((i + 1)); continue; }

  npx tsx scripts/demo-run.ts --spec-dir "runs/cohort75/$site" --slug "c75-$site" \
    --suffix "-det" --playground "playground-c75-$site" --port "$port" \
    --offline --channel chrome >> "runs/cohort75/batch.log" 2>&1 \
    || echo "[$(date -Is)] $site: DEMO GAGAL" | tee -a runs/cohort75/batch.log
  i=$((i + 1))
done
python3 scripts/cohort75-summary.py >> runs/cohort75/SUMMARY.md 2>&1 || true
echo "[$(date -Is)] BATCH SELESAI" | tee -a runs/cohort75/batch.log
