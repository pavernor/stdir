#!/usr/bin/env bash
# verifier-04 — validasi resep ringan terhadap resep ketat (PROTOCOL-04.md, amandemen resep).
#   bash stdir-validate.sh [light] [strict] [compare]   — fase yang disebut saja yang dijalankan
# 8 halaman pertama yang selesai (4 kurasi + 4 generik): ulang ringan; 2 di antaranya juga ulang ketat
# sebagai baseline variasi antar-run. Ambang: id elemen sama, ≥ 99% kotak cocok dalam 0,5 px.
source ~/.nvm/nvm.sh >/dev/null 2>&1
cd ~/Documents/Riset/OpenCode
BASE=runs/verifier-04; VAL=$BASE/validation
mkdir -p "$VAL"
LOG=$VAL/validation.log
STRICT="--viewport 1440x900 --max-elements 600 --max-text-length 0 --dense-step 25 --time-window 6000 --time-runs 2 --interaction-discover --channel chrome --gpu-angle gl-egl"
VRAM() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | head -1; }
TEMP() { nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits | head -1; }
url_of() { awk -F'\t' -v s="$1" '$2==s{print $3; exit}' "$BASE/queue.tsv"; }
mapfile -t CUR < <(grep "^\[exit cur-" "$BASE/chain.log" | head -4 | sed 's/^\[exit \([^=]*\)=.*/\1/')
mapfile -t GEN < <(grep "^\[exit bs-\|^\[exit sb-\|^\[exit wp-\|^\[exit h5u-\|^\[exit twui-" "$BASE/chain.log" | head -4 | sed 's/^\[exit \([^=]*\)=.*/\1/')
run() { # mode slug
  local mode="$1" slug="$2" url t0 code
  url=$(url_of "$slug"); t0=$(date +%s)
  while [ "$(VRAM)" -ge 6000 ]; do echo "[$(date -Is)] GPU sibuk ($(VRAM) MiB) — tunggu" >> "$LOG"; sleep 60; done
  echo "[$(date -Is)] === $mode $slug ===" >> "$LOG"
  if [ "$mode" = light ]; then
    timeout 600 npx tsx /tmp/stdir-probe-light.ts "$url" "$VAL/$slug-light" > "$VAL/$slug-$mode.out" 2>&1; code=$?
  else
    timeout 720 npx tsx src/probe/run.ts --url "$url" --out "$VAL/$slug-strict2" $STRICT > "$VAL/$slug-$mode.out" 2>&1; code=$?
  fi
  echo "[$(date -Is)] [exit $mode $slug=$code @ $(( $(date +%s) - t0 ))s | $(TEMP)°C | VRAM $(VRAM) MiB]" >> "$LOG"
}
for phase in "$@"; do
  case "$phase" in
    light)   for s in "${CUR[@]}"; do run light "$s"; done; for s in "${GEN[@]}"; do run light "$s"; done ;;
    strict)  run strict "${CUR[0]}"; run strict "${GEN[0]}" ;;
    compare) python3 /tmp/stdir-compare.py >> "$LOG" 2>&1 ;;
  esac
done
echo "[$(date -Is)] === FASE SELESAI: $* ===" >> "$LOG"
phases="$*"; touch "$VAL/done-${phases// /-}"
