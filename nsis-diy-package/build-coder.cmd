@echo off
setlocal
cd /d "%~dp0.."
node scripts\pack-windows-installer.mjs %*
if errorlevel 1 (
  echo CodeR installer packaging failed.
  pause
  exit /b 1
)
pause
