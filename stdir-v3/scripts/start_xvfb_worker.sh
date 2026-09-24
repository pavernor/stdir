#!/usr/bin/env bash
# Produksi: Xvfb buta + fluxbox + Chrome bermuatan ekstensi v3 (docs/01 §4).
# Pemakaian: ./start_xvfb_worker.sh <display-no> [URL]
set -euo pipefail
NO="${1:?usage: start_xvfb_worker.sh <display-no> [URL]}"
URL="${2:-}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

cleanup() {
  [[ -n "${CHROME_PID:-}" ]] && kill "$CHROME_PID" 2>/dev/null || true
  [[ -n "${WM_PID:-}" ]] && kill "$WM_PID" 2>/dev/null || true
  [[ -n "${XVFB_PID:-}" ]] && kill "$XVFB_PID" 2>/dev/null || true
}
trap cleanup EXIT

Xvfb ":$NO" -screen 0 1920x1080x24 -nolisten tcp &
XVFB_PID=$!
sleep 0.5
DISPLAY=":$NO" fluxbox -display ":$NO" &
WM_PID=$!
sleep 1
DISPLAY=":$NO" xdpyinfo >/dev/null || { echo "display :$NO tak siap"; exit 1; }

ARGS=(--user-data-dir="/tmp/opencode/stdir-w$NO-profile" --no-first-run
      --window-size=1920,1080 --window-position=0,0
      --load-extension="$HERE/extension")
[[ -n "$URL" ]] && ARGS+=("$URL")

DISPLAY=":$NO" google-chrome "${ARGS[@]}" &
CHROME_PID=$!
echo "worker :$NO hidup (xvfb=$XVFB_PID wm=$WM_PID chrome=$CHROME_PID). Ctrl-C untuk matikan."
wait "$CHROME_PID"
