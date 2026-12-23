@echo off
setlocal
if "%~1"=="" (
  start "" "%SystemRoot%\System32\wscript.exe" "%~dp0Start-CodeR.vbs"
  exit /b 0
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\first-start.ps1" %*
if errorlevel 1 (
  echo.
  echo CodeR could not start. Please read the message above, then run this file again.
  pause
  exit /b 1
)
pause
