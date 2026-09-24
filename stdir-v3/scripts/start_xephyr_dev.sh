#!/usr/bin/env bash
# Dev: Xephyr nested di atas sesi Anda — bot TERLIHAT bergerak di satu
# jendela di desktop KDE, kursor fisik tak tersentuh (docs/01 §1).
set -euo pipefail
NO="${1:-20}"
SIZE="${2:-1600x900x24}"

command -v Xephyr >/dev/null || { echo "sudo apt install xserver-xephyr  # atau: sudo pacman -S xorg-server-xephyr"; exit 1; }
command -v fluxbox >/dev/null || { echo "sudo apt install fluxbox         # atau: sudo pacman -S fluxbox"; exit 1; }

Xephyr ":$NO" -ac -screen "$SIZE" &
sleep 1
DISPLAY=":$NO" fluxbox -display ":$NO" &
sleep 1

cat <<EOF

Xephyr :$NO siap ($SIZE, WM fluxbox).
Luncurkan Chrome di dalamnya:

  DISPLAY=:$NO google-chrome --user-data-dir=/tmp/opencode/stdir-dev-profile \\
      --window-position=0,0 --load-extension="$(cd "$(dirname "$0")/../extension" && pwd)" \\
      https://example.com

Tekan Ctrl-C untuk mematikan WM; jendela Xephyr ditutup manual.
EOF
wait
