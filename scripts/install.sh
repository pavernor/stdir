#!/usr/bin/env bash
set -euo pipefail

# ST-DIR CLI Production Installer (Linux / macOS)
# Builds the native Rust CLI (`stdir`), installs it into ~/.local/bin (or --prefix),
# saves the ST-DIR engine root to ~/.config/stdir/engine-root so the installed binary
# works from any directory, and verifies the installation with `stdir doctor`.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
INSTALL_DIR="${STDIR_INSTALL_DIR:-$HOME/.local/bin}"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/stdir"
MODE="copy" # copy (standalone binary, resilient to cargo clean) | symlink (dev mode)
SKIP_DEPS=0
INSTALL_BROWSERS=0

usage() {
  cat <<EOF
ST-DIR CLI Installer

Usage:
  ./scripts/install.sh [options]

Options:
  --prefix <dir>       Install directory for the \`stdir\` binary (default: \$HOME/.local/bin)
  --symlink            Install as a symlink to crates/stdir-cli/target/release/stdir (dev mode)
  --copy               Install as a standalone binary copy (default)
  --skip-deps          Skip Node.js dependency check/install
  --install-browsers   Run \`npx playwright install chromium\` if needed
  -h, --help           Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --prefix)
      [[ $# -ge 2 ]] || { echo "[install] error: --prefix requires a directory" >&2; exit 2; }
      INSTALL_DIR="$2"
      shift 2
      ;;
    --symlink)
      MODE="symlink"
      shift
      ;;
    --copy)
      MODE="copy"
      shift
      ;;
    --skip-deps)
      SKIP_DEPS=1
      shift
      ;;
    --install-browsers)
      INSTALL_BROWSERS=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "[install] error: unknown option '$1'" >&2
      usage >&2
      exit 2
      ;;
  esac
done

echo "[install] ST-DIR engine root : ${ENGINE_ROOT}"
echo "[install] target binary dir  : ${INSTALL_DIR}"
echo "[install] install mode       : ${MODE}"

# 1. Verify required toolchains
if ! command -v node >/dev/null 2>&1; then
  echo "[install] error: Node.js (>= 20) not found in PATH." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [[ "${NODE_MAJOR}" -lt 20 ]]; then
  echo "[install] error: Node.js >= 20 required (found $(node -v))." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "[install] error: npm not found in PATH." >&2
  exit 1
fi
if ! command -v cargo >/dev/null 2>&1; then
  echo "[install] error: cargo/rustc not found in PATH. Install Rust via https://rustup.rs" >&2
  exit 1
fi
echo "[install] toolchains ok      : node $(node -v), $(cargo --version)"

# 2. Ensure Node dependencies exist
if [[ "${SKIP_DEPS}" -eq 0 ]]; then
  if [[ ! -d "${ENGINE_ROOT}/node_modules" ]]; then
    echo "[install] installing root npm dependencies..."
    (cd "${ENGINE_ROOT}" && npm install)
  fi
  if [[ -f "${ENGINE_ROOT}/playground-demo/package.json" && ! -d "${ENGINE_ROOT}/playground-demo/node_modules" ]]; then
    echo "[install] installing playground-demo build cache dependencies..."
    (cd "${ENGINE_ROOT}/playground-demo" && npm install)
  fi
  if [[ "${INSTALL_BROWSERS}" -eq 1 ]]; then
    echo "[install] installing Playwright Chromium browser..."
    (cd "${ENGINE_ROOT}" && npx playwright install chromium)
  fi
fi

# 3. Build native Rust CLI release binary
echo "[install] building Rust CLI release binary..."
if [[ -f "${ENGINE_ROOT}/crates/stdir-cli/Cargo.lock" ]]; then
  cargo build --release --locked --manifest-path "${ENGINE_ROOT}/crates/stdir-cli/Cargo.toml"
else
  cargo build --release --manifest-path "${ENGINE_ROOT}/crates/stdir-cli/Cargo.toml"
fi

BIN_SRC="${ENGINE_ROOT}/crates/stdir-cli/target/release/stdir"
if [[ ! -x "${BIN_SRC}" ]]; then
  echo "[install] error: release binary missing at ${BIN_SRC}" >&2
  exit 1
fi

# 4. Install binary + persist engine root config
mkdir -p "${INSTALL_DIR}" "${CONFIG_DIR}"
printf '%s\n' "${ENGINE_ROOT}" > "${CONFIG_DIR}/engine-root"

BIN_DST="${INSTALL_DIR}/stdir"
if [[ "${MODE}" == "symlink" ]]; then
  ln -sf "${BIN_SRC}" "${BIN_DST}"
else
  # Atomic replace via install(1) so a running stdir binary isn't corrupted
  install -m 0755 "${BIN_SRC}" "${BIN_DST}"
fi

echo "[install] installed binary   : ${BIN_DST}"
echo "[install] saved engine root  : ${CONFIG_DIR}/engine-root"

# 5. PATH guidance
case ":${PATH}:" in
  *":${INSTALL_DIR}:"*)
    echo "[install] PATH check         : OK (${INSTALL_DIR} is already in PATH)"
    ;;
  *)
    echo "[install] NOTE: ${INSTALL_DIR} is not currently in your PATH."
    echo "          Add this line to your ~/.zshrc or ~/.bashrc:"
    echo "            export PATH=\"${INSTALL_DIR}:\$PATH\""
    ;;
esac

# 6. End-to-end verification from /tmp (proves global CWD independence)
echo "[install] verifying via \`stdir doctor\` from /tmp..."
(cd /tmp && "${BIN_DST}" doctor)
echo "[install] done! You can now run \`stdir --help\` from any directory."
