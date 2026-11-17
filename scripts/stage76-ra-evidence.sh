#!/usr/bin/env bash
# R-A bukti (stage76): re-probe dengan gate replay → build → demo 2× fresh-load.
#   1. superlist  (runs/cohort-new) — kanal interaksi 5 fail basi pra-88cc1a9
#   2. pudding-ew (runs/cohort75)   — kanal interaksi 3 pass, kini dengan gate
#   3. kalibrasi-delta: ref-two26 (tanpa interaksi) — verdict tak berubah
# Kontrak: docs/STAGE76_R-A_REPLAY_CONTRACT.md; papan: docs/STAGE76_PAPAN.md §3 R-A.
# Artefak: runs/*/proof/contract.ra1.json + contract.ra2.json (dua fresh-load).
set -u
cd "$(dirname "$0")/.."
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=8192"
LOG=runs/stage76-ra.log
: > "$LOG"

reprobe_build_demo_twice () {
  local dir="$1" site="$2" url="$3" port="$4" prefix="$5"
  echo "[$(date -Is)] === $site: re-probe (gate R-A) ==="
  mv "$dir/$site/trace.json" "$dir/$site/trace.prevRA.json" 2>/dev/null || true
  mv "$dir/$site/stdir.json" "$dir/$site/stdir.prevRA.json" 2>/dev/null || true
  rm -rf "$dir/$site/assets" "$dir/$site/screenshots"
  npx tsx src/probe/run.ts --url "$url" --out "$dir/$site" --viewport 1440x900 \
    --max-elements 600 --time-window 12000 --time-runs 3 --interaction-discover \
    --channel chrome >> "$LOG" 2>&1 \
    || { echo "[$(date -Is)] $site: PROBE GAGAL"; return 1; }
  echo "[$(date -Is)] === $site: build ==="
  npx tsx src/dsl/run.ts --trace "$dir/$site/trace.json" \
    --out "$dir/$site/stdir.json" >> "$LOG" 2>&1 \
    || { echo "[$(date -Is)] $site: DSL GAGAL"; return 1; }
  npx tsx src/compiler/run.ts --spec "$dir/$site/stdir.json" \
    --out "src/generated/$prefix-$site-det" >> "$LOG" 2>&1 \
    || { echo "[$(date -Is)] $site: COMPILER GAGAL"; return 1; }
  for i in 1 2; do
    echo "[$(date -Is)] === $site: demo fresh-load $i/2 ==="
    fuser -k "$port/tcp" 2>/dev/null; sleep 1
    rm -rf "playground-$prefix-$site-$i"
    npx tsx scripts/demo-run.ts --spec-dir "$dir/$site" --slug "$prefix-$site" \
      --suffix "-det" --playground "playground-$prefix-$site-$i" --port "$port" \
      --offline --channel chrome >> "$LOG" 2>&1 \
      || echo "[$(date -Is)] $site: DEMO run $i GAGAL (verdict fail — proof tetap tertulis)"
    cp "$dir/$site/proof/contract.json" "$dir/$site/proof/contract.ra$i.json" 2>/dev/null \
      || echo "[$(date -Is)] $site: contract.ra$i.json tidak tertulis"
  done
}

reprobe_build_demo_twice "runs/cohort-new" "superlist" "https://superlist.com/" 5402 ra
reprobe_build_demo_twice "runs/cohort75" "pudding-ew" "https://pudding.cool/2026/07/essential-words/" 5306 ra

echo "[$(date -Is)] === kalibrasi-delta: ref-two26 (tanpa interaksi tergate) ==="
fuser -k 4259/tcp 2>/dev/null; sleep 1
rm -rf playground-ref-two26-ra
npx tsx scripts/demo-run.ts --spec-dir runs/demo/ref-two26 --slug ref-two26 --suffix -det \
  --playground playground-ref-two26-ra --port 4259 --offline --channel chrome 2>&1 \
  | grep -E "VERDICT|TRACE-CONSISTENT|REFERENCE-FAITHFUL" | cut -c1-140
cp runs/demo/ref-two26/proof/contract.json runs/demo/ref-two26/proof/contract.ra.json 2>/dev/null || true

echo "[$(date -Is)] R-A RANTAI BUKTI SELESAI"
