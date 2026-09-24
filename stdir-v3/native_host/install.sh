#!/usr/bin/env bash
# Pasang manifest Native Messaging untuk Chrome/Chromium/Brave.
# Pemakaian: ./install.sh <extension-id>     (lihat docs/05 §2)
set -euo pipefail

EXT_ID="${1:-}"
HOST_ID="com.stdir.host"
SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
HOST_PATH="$SRC_DIR/stdir_host.py"

if [[ -z "$EXT_ID" ]]; then
  echo "usage: $0 <extension-id>" >&2
  echo "ID terbaca di chrome://extensions setelah 'Load unpacked' folder extension/." >&2
  exit 1
fi

chmod +x "$HOST_PATH"
TEMPLATE="$SRC_DIR/$HOST_ID.json"

TARGETS=(
  "$HOME/.config/google-chrome/NativeMessagingHosts"
  "$HOME/.config/chromium/NativeMessagingHosts"
  "$HOME/.config/BraveSoftware/Brave-Browser/NativeMessagingHosts"
)

for dir in "${TARGETS[@]}"; do
  mkdir -p "$dir"
  sed -e "s|@HOST_PATH@|$HOST_PATH|g" -e "s|@EXT_ID@|$EXT_ID|g" \
      "$TEMPLATE" > "$dir/$HOST_ID.json"
  echo "terpasang: $dir/$HOST_ID.json"
done

echo "Selesai. Pastikan EXT_ID cocok dengan ID ekstensi yang dimuat Chrome."
