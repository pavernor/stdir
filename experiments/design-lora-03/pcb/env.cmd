@echo off
rem Shared environment for the OpenCode research work on PC-B. Everything lives on E:.
set "R=E:\opencode-riset"
set "PLAYWRIGHT_BROWSERS_PATH=%R%\ms-playwright"
set "PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT=120000"
set "HF_HOME=%R%\hf_cache"
set "CRAFT_PYTHON=%R%\venv-score\Scripts\python.exe"
set "npm_config_cache=%R%\npm-cache"
set "PIP_CACHE_DIR=%R%\pip-cache"
set "TEMP=%R%\tmp"
set "TMP=%R%\tmp"
