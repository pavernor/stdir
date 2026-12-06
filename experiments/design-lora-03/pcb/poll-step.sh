#!/usr/bin/env bash
# Show whether a step launched with launch-step.sh is still running, and the tail of its log.
#   poll-step.sh <tag> [lines]
tag="$1"; lines="${2:-12}"; R='E:\opencode-riset'
ps=$(cat <<PS_EOF
\$id = Get-Content "$R\\logs\\$tag.pid" -ErrorAction SilentlyContinue
\$alive = if (\$id) { [bool](Get-Process -Id \$id -ErrorAction SilentlyContinue) } else { \$false }
"=== $tag : pid \$id alive=\$alive ==="
Get-Content "$R\\logs\\$tag.log" -ErrorAction SilentlyContinue -Tail $lines | ForEach-Object { \$_.Substring(0,[Math]::Min(180,\$_.Length)) }

PS_EOF
)
ssh -o BatchMode=yes -o ConnectTimeout=8 Private-PC-B "powershell -NoProfile -Command -" <<< "$ps" | tr -d '\r' | grep -avE '^\s*$' || true
