@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not defined PORT set "PORT=5273"
set "HOST=127.0.0.1"
if /i "%~1"=="--lan" set "HOST=0.0.0.0"
rem Public sync is off by default; preserve an explicit opt-in.
if not defined ANIME_LOG_PUBLIC_SYNC set "ANIME_LOG_PUBLIC_SYNC=0"
node "%CD%\server\index.mjs" --resident
set "serverExit=%errorlevel%"
popd
exit /b %serverExit%
