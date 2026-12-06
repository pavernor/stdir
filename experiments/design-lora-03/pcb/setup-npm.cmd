@echo off
call E:\opencode-riset\env.cmd
if not exist "%R%\logs" mkdir "%R%\logs"
cd /d %R%\OpenCode
echo [npm ci] start %DATE% %TIME%
call npm.cmd ci --no-audit --no-fund
echo [npm ci] exit %ERRORLEVEL% %TIME%
echo [playwright install chromium] start %TIME%
call npx.cmd playwright install chromium
echo [playwright install chromium] exit %ERRORLEVEL% %TIME%
echo [setup-npm] done %TIME%
