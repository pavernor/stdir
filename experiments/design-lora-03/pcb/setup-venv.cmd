@echo off
call E:\opencode-riset\env.cmd
if not exist "%R%\logs" mkdir "%R%\logs"
set "PY=%R%\venv-score\Scripts\python.exe"
echo [venv] create %DATE% %TIME%
py -3.13 -m venv %R%\venv-score
echo [venv] exit %ERRORLEVEL% %TIME%
%PY% -m pip install --upgrade pip
echo [pip upgrade] exit %ERRORLEVEL% %TIME%
%PY% -m pip install torch==2.15.0+cpu torchvision==0.29.2+cpu --index-url https://download.pytorch.org/whl/cpu
echo [pip torch cpu] exit %ERRORLEVEL% %TIME%
%PY% -m pip install open_clip_torch==4.2.2 numpy==2.5.4 pillow==13.0.0 scikit-learn==1.9.1 scipy==1.18.1 timm==1.0.31 transformers==5.25.0 huggingface_hub==2.5.0 safetensors==0.8.0 ftfy==6.3.1 regex==2026.11.30
echo [pip scoring stack] exit %ERRORLEVEL% %TIME%
echo [setup-venv] done %TIME%
