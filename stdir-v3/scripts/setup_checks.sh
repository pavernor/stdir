#!/usr/bin/env bash
# Cek kesiapan lingkungan ST-DIR v3 (docs/01 §5).
set -u
fail=0

echo "── binary OS/X11 ─────────────────────────────"
for b in Xvfb Xephyr xdpyinfo fluxbox openbox xdotool scrot python3; do
  if command -v "$b" >/dev/null 2>&1; then
    echo "ok    $b"
  else
    echo "MISS  $b"
    [[ "$b" == Xvfb || "$b" == xdpyinfo || "$b" == fluxbox ]] && fail=1
  fi
done
command -v scrot >/dev/null 2>&1 || \
  echo "hint  scrot dibutuhkan locate_click/locateOnScreen (pyscreeze X11) — docs/08"
command -v apt >/dev/null 2>&1 && \
  echo "hint  sudo apt install xvfb x11-utils fluxbox xserver-xephyr xdotool scrot"
command -v pacman >/dev/null 2>&1 && \
  echo "hint  sudo pacman -S xorg-server-xvfb xorg-server-xephyr xorg-xdpyinfo fluxbox openbox xdotool scrot"

echo "── python deps ───────────────────────────────"
python3 - <<'EOF' || fail=1
import importlib
for m in ("yaml", "PIL", "pyautogui"):
    try:
        importlib.import_module(m)
        print(f"ok    {m}")
    except Exception as exc:
        print(f"MISS  {m}: {type(exc).__name__}")
EOF
python3 -c "import pyautogui" 2>/dev/null || {
  echo "hint  pyautogui tak ada di repo Arch (AUR-only). Pakai venv:"
  echo "      python3 -m venv .venv && .venv/bin/pip install pyautogui pyyaml pillow"
  echo "      lalu: make site ... PY=.venv/bin/python"
}

echo "── chrome ────────────────────────────────────"
CHROME=""
for c in chromium chromium-browser google-chrome google-chrome-stable; do
  command -v "$c" >/dev/null 2>&1 && CHROME="$c" && break
done
if [[ -n "$CHROME" ]]; then
  ver="$("$CHROME" --version 2>/dev/null || echo '?')"
  echo "ok    $CHROME ($ver)"
  major="$(echo "$ver" | grep -oE '[0-9]+' | head -1)"
  if [[ "$CHROME" == google-chrome* && "${major:-0}" -ge 136 ]]; then
    echo "WARN  Chrome branded ≥136 mengabaikan --load-extension."
    echo "      Gunakan chromium distro / Chrome for Testing (docs/00 §6)."
  fi
  if [[ "${major:-0}" -lt 111 && "$major" != "" ]]; then
    echo "WARN  Chrome <111 tidak mendukung content script world:'MAIN'."
  fi
else
  echo "MISS  tidak ada binary chrome/chromium"
  fail=1
fi

echo "── kesimpulan ────────────────────────────────"
if [[ $fail -eq 1 ]]; then
  echo "BELUM SIAP — perbaiki item MISS di atas."
  exit 1
fi
echo "siap. langkah berikutnya: make host-install EXT_ID=<id>  (docs/05 §2)"
