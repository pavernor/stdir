#!/usr/bin/env bash
# Tunggu GPU benar-benar lapang (util < 30% dan suhu < 75°C, tiga sampel berurutan; maks 4 jam),
# lalu jalankan validasi resep ringan. Tidak merebut GPU dari pekerjaan pengguna lain.
cd ~/Documents/Riset/OpenCode
LOG=runs/verifier-04/validation/validation.log
U() { nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits | head -1; }
T() { nvidia-smi --query-gpu=temperature.gpu --format=csv,noheader,nounits | head -1; }
echo "[$(date -Is)] penunggu-GPU mulai | util $(U)% | $(T)°C" >> "$LOG"
c=0
for i in $(seq 1 1440); do
  u=$(U); t=$(T)
  if [ "$u" -lt 30 ] && [ "$t" -lt 75 ]; then c=$((c + 1)); else c=0; fi
  if [ "$c" -ge 3 ]; then
    echo "[$(date -Is)] GPU lapang (util ${u}%, ${t}°C) — validasi ringan dimulai" >> "$LOG"
    bash /tmp/stdir-validate.sh light compare
    exit 0
  fi
  sleep 10
done
echo "[$(date -Is)] GPU tidak pernah lapang dalam 4 jam — penunggu-GPU berhenti tanpa validasi" >> "$LOG"
