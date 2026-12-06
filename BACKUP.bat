@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if not exist "dist\server\cli.js" ( echo Not installed yet. Run INSTALL.bat first. & pause & exit /b 1 )
call npm run backup
if errorlevel 1 ( echo [ERROR] Backup failed. & pause & exit /b 1 )
echo.
echo Backups are in data\backups. Copy them to an external drive or cloud storage - this script does not upload them anywhere.
pause
