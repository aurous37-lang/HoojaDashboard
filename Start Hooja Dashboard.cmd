@echo off
setlocal
cd /d "%~dp0"

set "PORT=18790"
if exist ".env" (
  for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    if /i "%%A"=="PORT" set "PORT=%%B"
    if /i "%%A"=="LAUNCH_WALLET" set "LAUNCH_WALLET=%%B"
  )
)

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is required to run the local server.
  echo Alternatively, open index.html via any static web server or GitHub Pages.
  pause
  exit /b 1
)

set "URL=http://127.0.0.1:%PORT%/"
if defined LAUNCH_WALLET set "URL=http://127.0.0.1:%PORT%/#wallet=%LAUNCH_WALLET%"

echo Starting Hooja Community Portfolio Dashboard on %URL% ...
start "" "%URL%"
node "%~dp0server.cjs"
endlocal
