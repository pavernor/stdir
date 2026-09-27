#!/usr/bin/env bash
# Tahap 7.4 (lanjutan) — re-record dev references (COLLINS/foodnia/moremedia-r)
# dengan sensor readiness (vr/vn/ic) + rantai penuh per arm (canonical & legacy).
#
# Rantai per situs (meniru prosedur held-out stage7c2, lihat
# docs/MEDIA_LIFECYCLE_PLAN.md §7.4 dan docs/STAGE72_CALIBRATION_PROTOCOL.md §5):
#   1. run_site.py      : sensor v3 (ekstensi) -> runs/site-stage74/<slug>/trace-v3.jsonl
#   2. legacy_bridge.py : -> runs/demo-stage74/<slug>/trace.json
#   3. assets           : salin aset font lama (hanya wearecollins, paritas font)
#   4. src/dsl/run.ts   : -> stdir.json (+ stdir-legacy.json: field kanonik dilepas)
#   5. src/compiler     : -> src/generated/<slug>-stage74{,-legacy}
#   6. src/eval/run.ts  : EVAL_ARM=canonical|legacy -> runs/eval-stage74/<slug>-<arm>/...
#
# Pemakaian: [STAGE=stage74] [CONFIG=stdir-v3/config/cft.yaml] bash scripts/stage74-dev-rerecord.sh [slug ...]
# Default slug: wearecollins moremedia-r foodnia
set -uo pipefail
cd "$(dirname "$0")/.."

# STAGE dari lingkungan: re-record pasca-fix sensor (viewport-anchor Fase C)
# ditulis ke stage terpisah agar baseline stage74 tetap utuh untuk pembanding.
STAGE=${STAGE:-stage74}
# Trace full-range (foodnia P4: 2370 frame, 216 MB) melampaui heap default
# node 2 GB pada src/dsl/run.ts → OOM. Naikkan heap untuk rantai node.
export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}"
SITE_DIR="runs/site-$STAGE"
DEMO_DIR="runs/demo-$STAGE"
EVAL_DIR="runs/eval-$STAGE"
LOG_DIR="$SITE_DIR/logs"
PY=stdir-v3/.venv/bin/python
# CONFIG dari lingkungan: mis. cft-partial-967.yaml untuk rekaman parsial eksplisit.
CONFIG=${CONFIG:-stdir-v3/config/cft.yaml}
mkdir -p "$LOG_DIR"

url_for() {
  case "$1" in
    wearecollins) echo "https://wearecollins.com/" ;;
    foodnia) echo "https://foodnia.co.jp/" ;;
    moremedia-r) echo "https://www.moremedia.at" ;;
    *) echo "" ;;
  esac
}

step() { printf '\n[%s] %s %s\n' "$(date +%H:%M:%S)" "$1" "$2"; }

record() {
  local slug=$1 url
  url=$(url_for "$slug")
  if [ -z "$url" ]; then echo "[fail] slug tidak dikenal: $slug"; return 1; fi
  if [ -s "$SITE_DIR/$slug/trace-v3.jsonl" ]; then step record "[skip] $slug sudah direkam"; return 0; fi
  step record "$slug <- $url"
  # cft.yaml: Chrome branded mengabaikan --load-extension (docs/config);
  # Chrome for Testing (Playwright chromium) masih mendukungnya.
  # venv stdir-v3/.venv: dependensi pilot (pyautogui et al., requirements.txt).
  "$PY" stdir-v3/pipeline/run_site.py --url "$url" --slug "$slug" \
    --config "$CONFIG" \
    --out "$SITE_DIR/$slug" >"$LOG_DIR/$slug-record.log" 2>&1
  local rc=$?
  if ! python3 - "$SITE_DIR/$slug/meta.json" <<'EOF'
import json, sys
try:
    m = json.load(open(sys.argv[1]))
except Exception as error:
    print(f"  meta.json unreadable: {error}"); sys.exit(1)
frames = m.get("frames") or 0
print(f"  frames={frames} status={m.get('status')} durasi={m.get('duration_s', 0):.0f}s")
sys.exit(0 if frames >= 50 else 1)
EOF
  then echo "[fail] $slug rekaman tidak terpakai (run_site rc=$rc)"; tail -5 "$LOG_DIR/$slug-record.log"; return 1; fi
}

bridge() {
  local slug=$1
  step bridge "$slug"
  mkdir -p "$DEMO_DIR/$slug"
  "$PY" stdir-v3/pipeline/legacy_bridge.py "$SITE_DIR/$slug/trace-v3.jsonl" \
    --meta "$SITE_DIR/$slug/meta.json" -o "$DEMO_DIR/$slug/trace.json" \
    >"$LOG_DIR/$slug-bridge.log" 2>&1 || { echo "[fail] bridge $slug"; tail -5 "$LOG_DIR/$slug-bridge.log"; return 1; }
}

copy_assets() {
  local slug=$1
  if [ "$slug" = wearecollins ] && [ -d runs/demo/wearecollins-v3/assets ] && [ ! -d "$DEMO_DIR/$slug/assets" ]; then
    step assets "$slug (font dari wearecollins-v3)"
    cp -r runs/demo/wearecollins-v3/assets "$DEMO_DIR/$slug/"
  fi
}

build_stdir() {
  local slug=$1
  step stdir "$slug"
  npx tsx src/dsl/run.ts --trace "$DEMO_DIR/$slug/trace.json" \
    --out "$DEMO_DIR/$slug/stdir.json" >"$LOG_DIR/$slug-stdir.log" 2>&1 || { echo "[fail] dsl $slug"; tail -5 "$LOG_DIR/$slug-stdir.log"; return 1; }
  node scripts/strip-canonical-media.mjs "$DEMO_DIR/$slug/stdir.json" "$DEMO_DIR/$slug/stdir-legacy.json" \
    >>"$LOG_DIR/$slug-stdir.log" 2>&1 || { echo "[fail] strip legacy $slug"; tail -5 "$LOG_DIR/$slug-stdir.log"; return 1; }
  npx tsx src/dsl/run.ts --validate "$DEMO_DIR/$slug/stdir-legacy.json" >>"$LOG_DIR/$slug-stdir.log" 2>&1 || { echo "[fail] validasi legacy $slug"; tail -5 "$LOG_DIR/$slug-stdir.log"; return 1; }
}

compile() {
  local slug=$1
  step compile "$slug (canonical + legacy)"
  npx tsx src/compiler/run.ts --spec "$DEMO_DIR/$slug/stdir.json" \
    --out "src/generated/$slug-$STAGE" >"$LOG_DIR/$slug-compile.log" 2>&1 || { echo "[fail] compile canonical $slug"; tail -5 "$LOG_DIR/$slug-compile.log"; return 1; }
  npx tsx src/compiler/run.ts --spec "$DEMO_DIR/$slug/stdir-legacy.json" \
    --out "src/generated/$slug-$STAGE-legacy" >>"$LOG_DIR/$slug-compile.log" 2>&1 || { echo "[fail] compile legacy $slug"; tail -5 "$LOG_DIR/$slug-compile.log"; return 1; }
}

evaluate() {
  local slug=$1
  step eval "$slug canonical"
  EVAL_ARM=canonical EVAL_OUT_DIR="$EVAL_DIR/$slug-canonical" \
    npx tsx src/eval/run.ts --variants "$slug" --ref-dir "$DEMO_DIR" --suffix "-$STAGE" \
    >"$LOG_DIR/$slug-eval-canonical.log" 2>&1 || { echo "[fail] eval canonical $slug"; tail -8 "$LOG_DIR/$slug-eval-canonical.log"; return 1; }
  step eval "$slug legacy"
  EVAL_ARM=legacy EVAL_OUT_DIR="$EVAL_DIR/$slug-legacy" \
    npx tsx src/eval/run.ts --variants "$slug" --ref-dir "$DEMO_DIR" --suffix "-$STAGE-legacy" \
    >"$LOG_DIR/$slug-eval-legacy.log" 2>&1 || { echo "[fail] eval legacy $slug"; tail -8 "$LOG_DIR/$slug-eval-legacy.log"; return 1; }
}

SITES=("$@")
[ ${#SITES[@]} -eq 0 ] && SITES=(wearecollins moremedia-r foodnia)
FAILED=()
for slug in "${SITES[@]}"; do
  echo "=== $slug ==="
  record "$slug" && bridge "$slug" && copy_assets "$slug" && build_stdir "$slug" && compile "$slug" && evaluate "$slug" || FAILED+=("$slug")
done
echo
if [ ${#FAILED[@]} -gt 0 ]; then echo "[selesai dengan GAGAL: ${FAILED[*]}]"; exit 1; fi
echo "[selesai: semua situs OK]"
