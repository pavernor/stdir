#!/usr/bin/env bash
set -euo pipefail

# ST-DIR CLI Uninstaller

INSTALL_DIR="${STDIR_INSTALL_DIR:-$HOME/.local/bin}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/stdir"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix)
      [[ $# -ge 2 ]] || { echo "[uninstall] error: --prefix requires a directory" >&2; exit 2; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    -h|--help)
      echo "Usage: ./scripts/uninstall.sh [--prefix <dir>]"
      exit 0
      ;;
    *)
      echo "[uninstall] error: unknown option '$1'" >&2
      exit 2
      ;;
  esac
done

BIN_DST="${INSTALL_DIR}/stdir"
if [[ -e "${BIN_DST}" || -L "${BIN_DST}" ]]; then
  rm -f "${BIN_DST}"
  echo "[uninstall] removed ${BIN_DST}"
else
  echo "[uninstall] binary not found at ${BIN_DST} (already removed)"
fi

if [[ -f "${CONFIG_DIR}/engine-root" ]]; then
  rm -f "${CONFIG_DIR}/engine-root"
  echo "[uninstall] removed ${CONFIG_DIR}/engine-root"
fi
if [[ -d "${CONFIG_DIR}" ]]; then
  rmdir "${CONFIG_DIR}" 2>/dev/null || true
fi

echo "[uninstall] done."
