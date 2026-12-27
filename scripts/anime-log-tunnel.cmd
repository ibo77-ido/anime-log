@echo off
setlocal EnableExtensions DisableDelayedExpansion
set "APP="
for %%D in ("%~dp0..") do set "APP=%%~fD"
set "MODE=--menu"
if /i "%~1"=="--check" set "MODE=--check"
if /i "%~1"=="--trial" set "MODE=--trial"
if /i "%~1"=="--local" set "MODE=--local"
if /i "%~1"=="--stop-web" set "MODE=--stop-web"
if not exist "%APP%\scripts\launch-all.mjs" (
  echo [ERROR] Cannot find %APP%\scripts\launch-all.mjs. Check the project drive.
  goto fail
)
where node.exe >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js 24 is required.
  goto fail
)
for /f "tokens=2 delims=:" %%C in ('chcp') do set "OLDCP=%%C"
chcp 65001 >nul || goto fail
title anime-log - R7
node.exe "%APP%\scripts\launch-all.mjs" %MODE%
set "RC=%ERRORLEVEL%"
if defined OLDCP chcp %OLDCP% >nul
if "%RC%"=="0" exit /b 0
:fail
if not "%MODE%"=="--check" pause
exit /b 1
