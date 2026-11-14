#!/usr/bin/env bash
# Rantai QA penuh pasca 3 kelas perbaikan sensor (raster svg multi-fase
# settle, url() fragmen-internal, font-feature-settings):
#   1. re-probe pudding  → build → demo      (kanal raster)
#   2. re-probe linear   → build → demo      (fragmen-internal offline)
#   3. re-probe brittany → build → demo      (ffs elem_50)
#   4. rebuild kohort penuh (trace reuse)    (regresi)
#   5. dua26 (fixture rujukan)               (regresi)
#   6. ringkasan
set -u
cd "$(dirname "$0")/.."
export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=8192"

reprobe_build_demo () {
  local dir="$1" site="$2" url="$3" port="$4" prefix="$5"
  echo "[$(date -Is)] === $site: re-probe ==="
  mv "$dir/$site/trace.json" "$dir/$site/trace.prev.json" 2>/dev/null || true
  rm -rf "$dir/$site/assets" "$dir/$site/screenshots"
  npx tsx src/probe/run.ts --url "$url" --out "$dir/$site" --viewport 1440x900 \
    --max-elements 600 --time-window 12000 --time-runs 3 --interaction-discover \
    --channel chrome >> runs/cohort75/batch.log 2>&1 \
    || { echo "[$(date -Is)] $site: PROBE GAGAL"; return 1; }
  echo "[$(date -Is)] === $site: build + demo ==="
  fuser -k "$port/tcp" 2>/dev/null; sleep 1
  npx tsx src/dsl/run.ts --trace "$dir/$site/trace.json" \
    --out "$dir/$site/stdir.json" >> runs/cohort75/batch.log 2>&1 \
    || { echo "[$(date -Is)] $site: DSL GAGAL"; return 1; }
  npx tsx src/compiler/run.ts --spec "$dir/$site/stdir.json" \
    --out "src/generated/$prefix-$site-det" >> runs/cohort75/batch.log 2>&1 \
    || { echo "[$(date -Is)] $site: COMPILER GAGAL"; return 1; }
  rm -rf "playground-$prefix-$site"
  npx tsx scripts/demo-run.ts --spec-dir "$dir/$site" --slug "$prefix-$site" \
    --suffix "-det" --playground "playground-$prefix-$site" --port "$port" \
    --offline --channel chrome >> runs/cohort75/batch.log 2>&1 \
    || echo "[$(date -Is)] $site: DEMO GAGAL (verdict fail — proof tetap tertulis)"
}

reprobe_build_demo "runs/cohort75" "pudding-ew" "https://pudding.cool/2026/07/essential-words/" 5306 c75
reprobe_build_demo "runs/cohort-new" "linear" "https://linear.app/" 5307 cn
reprobe_build_demo "runs/cohort75" "brittanychiang" "https://brittanychiang.com/" 5302 c75

echo "[$(date -Is)] === kohort penuh (trace reuse) ==="
for p in 5300 5301 5302 5303 5304 5305 5306; do fuser -k $p/tcp 2>/dev/null; done
sleep 1
rm -rf runs/cohort75/*/proof playground-c75-*
rm -f runs/cohort75/SUMMARY.md
bash scripts/cohort75-run.sh

echo "[$(date -Is)] === dua26 regresi ==="
npx tsx src/dsl/run.ts --trace runs/demo/ref-two26/trace.json --out runs/demo/ref-two26/stdir.json 2>&1 | grep -E "schema|warning" | head -3
npx tsx src/compiler/run.ts --spec runs/demo/ref-two26/stdir.json --out src/generated/ref-two26-det 2>&1 | tail -1
rm -rf playground-ref-two26-r29
npx tsx scripts/demo-run.ts --spec-dir runs/demo/ref-two26 --slug ref-two26 --suffix -det --playground playground-ref-two26-r29 --port 4258 --offline --channel chrome 2>&1 | grep -E "VERDICT|TRACE-CONSISTENT|REFERENCE-FAITHFUL" | cut -c1-140

echo "[$(date -Is)] RANTAI QA SELESAI"
