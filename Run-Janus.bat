@echo off
rem ── Janus AdCP demo launcher ──────────────────────────────────────────
rem Double-click me. Needs Node.js 18+ (https://nodejs.org).
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js 18+ is required but was not found.
  echo   Install it from https://nodejs.org and run me again.
  echo.
  pause
  exit /b 1
)
echo.
echo   Starting Janus (buyer agent + seller agent + dashboard)...
echo   Dashboard: http://127.0.0.1:4000   (opens automatically)
echo   Keep this window open. Ctrl+C or close it to stop.
echo.
start "" /min cmd /c "timeout /t 2 >nul & start "" http://127.0.0.1:4000"
node start.js
pause
