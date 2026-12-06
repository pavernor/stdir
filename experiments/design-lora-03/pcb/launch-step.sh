#!/usr/bin/env bash
# Run one of the E:\opencode-riset\*.cmd steps on PC-B (ssh alias `Private-PC-B`), detached from the SSH
# session. Poll it with poll-step.sh. Everything a step writes stays on E:\ (see env.cmd).
#
#   launch-step.sh <tag> <step.cmd> [args...]     e.g. launch-step.sh siglip prefetch-siglip.cmd
#   launch-step.sh rank run-rank.cmd --limit 2
#
# Measured on PC-B (2026-12-05), so do not rediscover it:
#   - a process started with Start-Process from an SSH session DIES when the session ends;
#     Win32_Process.Create (WMI) survives it.
#   - the SSH shell is PowerShell and the execution policy blocks .ps1 files, so the PowerShell
#     snippet goes over stdin ("powershell -NoProfile -Command -"); a multi-line block needs the
#     blank line at the end. npm/npx are called as npm.cmd/npx.cmd inside the .cmd files.
#   - a WMI-spawned process does NOT see per-user (HKCU) fonts. On PC-B the gate `real_fonts_loaded`
#     then fails for every page whose display family is "Big Shoulders" (2026-12-05: 6 of 121). A run
#     that depends on an installed font must be started from the SSH session itself, synchronously:
#       ssh Private-PC-B 'cmd /c E:\opencode-riset\run-rank.cmd --resume'      (≈2 min for 6 pages)
set -euo pipefail
tag="$1"; shift
step="$1"; shift
R='E:\opencode-riset'
cmd="cmd /c ${R}\\${step} $* > ${R}\\logs\\${tag}.log 2>&1"
ps=$(cat <<PS_EOF
if (-not (Test-Path $R\\logs)) { New-Item -ItemType Directory $R\\logs | Out-Null }
Remove-Item $R\\logs\\$tag.log -ErrorAction SilentlyContinue
\$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '$cmd' }
\$r.ProcessId | Set-Content $R\\logs\\$tag.pid
"$tag spawned pid \$(\$r.ProcessId) returnvalue \$(\$r.ReturnValue)"

PS_EOF
)
ssh -o BatchMode=yes -o ConnectTimeout=8 Private-PC-B "powershell -NoProfile -Command -" <<< "$ps" | tr -d '\r' | grep -v '^$' || true
