@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title KAYRON FARMS ERP v3.0
if not exist "dist\server\index.js" ( echo Not installed yet. Run INSTALL.bat first. & pause & exit /b 1 )
set "PORT=3000"
for /f "tokens=1,* delims==" %%a in ('findstr /b /c:"PORT=" .env 2^>nul') do set "PORT=%%b"
echo Starting KAYRON FARMS ERP on http://127.0.0.1:%PORT% ^(close this window or run STOP.bat to stop^)
start "" "http://127.0.0.1:%PORT%"
node dist\server\index.js
echo.
echo The server has stopped.
pause
