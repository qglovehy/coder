@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\pack-release.ps1" %*
if errorlevel 1 (
  echo CodeR release packaging failed. See the message above.
  pause
  exit /b 1
)
pause
