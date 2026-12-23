@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\pack-standalone.ps1" -Flavor release %*
if errorlevel 1 (
  echo CodeR standalone packaging failed. See the message above.
  pause
  exit /b 1
)
pause
