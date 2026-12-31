@echo off
setlocal
cd /d "%~dp0.." || exit /b 1
node scripts\launch-r8.mjs
if errorlevel 1 (
  echo R8 launch failed. Check the build and Node 24.
  pause
  exit /b 1
)
