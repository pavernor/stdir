#!/usr/bin/env bash
# verifier-04 — orkestrator otonom di Pc-D: setelah validasi resep ringan selesai, lanjutkan kampanye
# tanpa menunggu laptop. Keputusan resep = aturan pra-registrasi (PROTOCOL-04.md, amandemen resep).
#   validasi lolos (semua halaman ringan lulus) → pekerja resep ringan
#   validasi gagal / tidak terjadi dalam 5 jam         → pekerja resep ketat
# Pekerja punya penjaga sendiri (VRAM, utilitas, suhu) dan anggaran 12 jam.
cd ~/Documents/Riset/OpenCode
BASE=runs/verifier-04; BIN=$BASE/bin; LOG=$BASE/chain.log
for i in $(seq 1 600); do [ -f "$BASE/validation/done-light-compare" ] && break; sleep 30; done   # maks 5 jam
if [ -f "$BASE/validation/done-light-compare" ] && grep -q "RESEP RINGAN DITERIMA" "$BASE/validation/validation.log"; then
  MODE=light; WHY="validasi lolos"
else
  MODE=strict; WHY="validasi gagal atau tidak terjadi dalam 5 jam"
fi
echo "[$(date -Is)] [orkestrator] keputusan: resep $MODE ($WHY) | GPU $(nvidia-smi --query-gpu=utilization.gpu,temperature.gpu --format=csv,noheader)" >> "$LOG"
BUDGET=43200 THERMAL=86 TAG=auto bash "$BIN/worker.sh" "$MODE" "$BASE/queue.tsv"
echo "[$(date -Is)] [orkestrator] selesai | trace: $(ls -d "$BASE"/traces/*/trace.json 2>/dev/null | wc -l)/175 | gagal: $(ls "$BASE"/traces/*.failed 2>/dev/null | wc -l) | halaman: $(ls "$BASE"/pages/pages 2>/dev/null | wc -l)" >> "$LOG"
touch "$BASE/done-campaign"
