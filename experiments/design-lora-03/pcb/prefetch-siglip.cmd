@echo off
call E:\opencode-riset\env.cmd
if not exist "%R%\logs" mkdir "%R%\logs"
set "PY=%R%\venv-score\Scripts\python.exe"
echo [siglip prefetch] start %DATE% %TIME%
%PY% -c "import open_clip; m,_,p = open_clip.create_model_and_transforms('ViT-B-16-SigLIP', pretrained='webli'); print('siglip ok:', sum(x.numel() for x in m.parameters())//1000000, 'M params')"
echo [siglip prefetch] exit %ERRORLEVEL% %TIME%
