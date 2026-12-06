@echo off
rem Usage: run-rank.cmd [rank_probe.ts args, e.g. --limit 2]
call E:\opencode-riset\env.cmd
cd /d %R%\OpenCode
call npx.cmd tsx experiments/design-lora-03/rank_probe.ts %*
echo [rank_probe] exit %ERRORLEVEL% %TIME%
