@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title KAYRON FARMS ERP v3.0 - Install
echo ============================================================
echo  KAYRON FARMS ERP v3.0 Enterprise - Installer
echo ============================================================
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js was not found. Install Node.js 20 or 22 LTS ^(64-bit^) from https://nodejs.org
  echo         then run INSTALL.bat again.
  pause & exit /b 1
)
for /f "delims=" %%v in ('node -v') do echo Node.js version: %%v
if not exist ".env" (
  copy /y ".env.example" ".env" >nul
  echo Created .env from .env.example. Review it before production use.
)
if not exist "data" mkdir "data"
echo.
echo [1/4] Installing dependencies ^(needs internet the first time^)...
call npm install --no-audit --no-fund
if errorlevel 1 ( echo [ERROR] npm install failed. & pause & exit /b 1 )
echo.
echo [2/4] Building application...
call npm run build
if errorlevel 1 ( echo [ERROR] Build failed. & pause & exit /b 1 )
echo.
echo [3/4] Preparing database...
if exist "data\kayron_erp.sqlite" (
  call npm run backup
  if errorlevel 1 ( echo [ERROR] Safety backup failed - stopping so nothing is changed. & pause & exit /b 1 )
)
node dist\server\cli.js migrate
if errorlevel 1 ( echo [ERROR] Database migration failed. & pause & exit /b 1 )
echo.
echo [4/4] Checking for a v2.0 database to import...
if exist "data\kayron_farms.sqlite" (
  if not exist "data\import-v2-report.json" (
    echo Found data\kayron_farms.sqlite - importing ^(the original file is NOT modified^).
    node dist\server\cli.js import-v2 data\kayron_farms.sqlite
    if errorlevel 1 ( echo [ERROR] Import failed or did not verify. Read the message above. & pause & exit /b 1 )
  ) else ( echo v2.0 data was already imported earlier - skipping. )
) else (
  echo No v2.0 database found. To migrate v2.0 data, copy its kayron_farms.sqlite into the data folder and run INSTALL.bat again.
)
echo.
echo ============================================================
echo  Install complete.
echo  Start the system with START.bat, then open http://127.0.0.1:3000
echo  A new database creates an administrator on first start. The password is in
echo  data\first-run-credentials.txt ^(unless ADMIN_PASSWORD is set in .env^).
echo  Delete that file after you have signed in and changed the password.
echo ============================================================
pause
