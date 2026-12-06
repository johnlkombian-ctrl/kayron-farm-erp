@echo off
setlocal EnableExtensions
cd /d "%~dp0"
if not exist "dist\server\cli.js" ( echo Not installed yet. Run INSTALL.bat first. & pause & exit /b 1 )
echo ============================================================
echo  RESTORE - replaces the current database with a backup.
echo  The current database is first copied to a safety file.
echo  Stop the system before continuing ^(run STOP.bat^).
echo ============================================================
echo.
echo Available backups:
node dist\server\cli.js list-backups
echo.
set "F="
set /p F=Type the backup file name to restore ^(blank = newest^): 
set /p OK=Type RESTORE to confirm: 
if /i not "%OK%"=="RESTORE" ( echo Cancelled. & pause & exit /b 1 )
if "%F%"=="" ( node dist\server\cli.js restore ) else ( node dist\server\cli.js restore "%F%" )
if errorlevel 1 ( echo [ERROR] Restore failed. The current database was not replaced. & pause & exit /b 1 )
echo Restore finished. Start the system with START.bat.
pause
