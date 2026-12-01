#!/usr/bin/env bash
# verifier-04 — pekerja kampanye korpus. Protokol: experiments/verifier-01/PROTOCOL-04.md (+ amandemen).
#   BUDGET=28800 THERMAL=88 TAG=w1 bash stdir-v04-worker.sh light|strict [antrean.tsv]
# Dapat dilanjutkan: trace yang sudah ada tidak diulang; yang gagal ditandai .failed dan tidak diulang.
# Penjaga: VRAM > 6000 MiB (model orang lain) → tunggu maksimal 60 menit; GPU ≥ THERMAL °C → dinginkan dulu.
source ~/.nvm/nvm.sh >/dev/null 2>&1
cd ~/Documents/Riset/OpenCode
BASE=runs/verifier-04
MODE="${1:-light}"; QUEUE="${2:-$BASE/queue.tsv}"; TAG="${TAG:-w}"
mkdir -p "$BASE/traces" "$BASE/pages/pages" "$BASE/logs"
LOG="$BASE/chain.log"; touch "$LOG"
START=$(date +%s); BUDGET=${BUDGET:-28800}; THERMAL=${THERMAL:-88}
STRICT="--viewport 1440x900 --max-elements 600 --max-text-length 0 --dense-step 25 --time-window 6000 --time-runs 2 --interaction-discover --channel chrome --gpu-angle gl-egl"
VRAM() { nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits | head -1; }
TEMP() { nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits | head -1; }
sweep() {  # ekstraksi susulan untuk trace yang belum punya berkas halaman
  local d slug cls
  for d in "$BASE"/traces/*/; do
    slug=$(basename "$d")
    [ -f "$d/trace.json" ] || continue
    [ -f "$BASE/pages/pages/$slug.json" ] && continue
    cls=$(awk -F'\t' -v s="$slug" '$2==s{print $1; exit}' "$BASE/queue.tsv")
    [ -n "$cls" ] || continue
    if python3 /tmp/stdir-extract.py --root "$d/trace.json" --out "$BASE/pages/pages/$slug.json" --label "$cls" >> "$LOG" 2>&1; then
      echo "[$(date -Is)] [$TAG] ekstraksi susulan: $slug ($cls)" >> "$LOG"
    fi
  done
}
echo $$ > "$BASE/run-$TAG.pid"   # aturan 1: status lewat berkas, bukan pencocokan pola proses
trap 'rm -f "$BASE/run-$TAG.pid"; touch "$BASE/done-$TAG"' EXIT   # aturan 2: penanda selesai, nama dari variabel
echo "[$(date -Is)] [$TAG] PEKERJA MULAI | resep $MODE | $(grep -vc '^$' "$QUEUE") baris | VRAM $(VRAM) MiB $(TEMP)°C" >> "$LOG"
sweep
while IFS=$'\t' read -r cls slug url; do
  [ -z "$slug" ] && continue
  case "$slug" in \#*) continue;; esac
  [ -f "$BASE/traces/$slug/trace.json" ] && continue
  [ -f "$BASE/traces/$slug.failed" ] && continue
  now=$(date +%s)
  if [ $((now - START)) -ge $BUDGET ]; then echo "[$(date -Is)] [$TAG] ANGGARAN HABIS: berhenti sebelum $slug" >> "$LOG"; break; fi
  # Penjaga GPU orang lain: VRAM > 6000 MiB, ATAU util ≥ 80% pada tiga sampel berurutan (pekerjaan pengguna lain),
  # ATAU suhu ≥ THERMAL. Tunggu maksimal 60 menit; jangan merebut GPU.
  waited=0
  while :; do
    busy=""
    [ "$(VRAM)" -ge 6000 ] && busy="VRAM $(VRAM) MiB"
    if [ -z "$busy" ]; then
      u=0; for k in 1 2 3; do x=$(nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits | head -1); [ "$x" -ge 80 ] && u=$((u + 1)); sleep 2; done
      [ "$u" -ge 3 ] && busy="util ${x}%"
    fi
    if [ -z "$busy" ]; then t=$(TEMP); [ "$t" -ge "$THERMAL" ] && busy="${t}°C"; fi
    [ -z "$busy" ] && break
    # Jangan berhenti permanen: GPU bersama boleh sibuk berjam-jam dan tak ada yang menjalankan ulang.
    # Tunggu (catat tiap 10 menit) sampai GPU lapang atau anggaran pekerja habis.
    if [ $(( $(date +%s) - START )) -ge $BUDGET ]; then echo "[$(date -Is)] [$TAG] anggaran habis saat menunggu GPU ($busy)" >> "$LOG"; break 2; fi
    if [ $(( waited % 10 )) -eq 0 ]; then echo "[$(date -Is)] [$TAG] GPU dipakai orang lain / panas ($busy) — menunggu, sudah $waited menit ($slug)" >> "$LOG"; fi
    sleep 60; waited=$((waited + 1))
  done
  echo "[$(date -Is)] [$TAG] === $slug === ($cls, $MODE)" >> "$LOG"
  if [ "$MODE" = light ]; then
    timeout 600 npx tsx /tmp/stdir-probe-light.ts "$url" "$BASE/traces/$slug" > "$BASE/logs/$slug.log" 2>&1; code=$?
  else
    timeout 720 npx tsx src/probe/run.ts --url "$url" --out "$BASE/traces/$slug" $STRICT > "$BASE/logs/$slug.log" 2>&1; code=$?
  fi
  if [ -f "$BASE/traces/$slug/trace.json" ]; then
    python3 /tmp/stdir-extract.py --root "$BASE/traces/$slug/trace.json" --out "$BASE/pages/pages/$slug.json" --label "$cls" >> "$LOG" 2>&1
  else
    touch "$BASE/traces/$slug.failed"
  fi
  echo "[$(date -Is)] [exit $slug=$code @ $(( $(date +%s) - START ))s] $(TEMP)°C [$TAG $MODE]" >> "$LOG"
done < "$QUEUE"
sweep
echo "[$(date -Is)] [$TAG] PEKERJA SELESAI @ $(( $(date +%s) - START ))s | trace: $(ls -d "$BASE"/traces/*/trace.json 2>/dev/null | wc -l) | gagal: $(ls "$BASE"/traces/*.failed 2>/dev/null | wc -l) | halaman: $(ls "$BASE"/pages/pages 2>/dev/null | wc -l)" >> "$LOG"
