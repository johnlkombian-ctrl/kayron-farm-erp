@echo off
setlocal EnableExtensions
cd /d "%~dp0"
set "PORT=3000"
for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"PORT=" .env 2^>nul') do set "PORT=%%b"
set "FOUND="
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
  set "FOUND=1"
  echo Stopping process %%p listening on port %PORT%...
  taskkill /pid %%p /f >nul 2>nul
)
if not defined FOUND echo Nothing is listening on port %PORT%.
timeout /t 2 >nul
