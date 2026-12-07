@echo off
setlocal
title Intelli-Link companion
cd /d "%~dp0"

set "NODE_BIN=%INTELLI_LINK_NODE%"
if not defined NODE_BIN set "NODE_BIN=node"

if exist "%NODE_BIN%" goto :node_ready
where "%NODE_BIN%" >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Node.js was not found on this PC.
  echo   Install Node 22 or newer from https://nodejs.org/
  echo   Then run this file again.
  echo.
  pause
  exit /b 1
)
:node_ready

if not defined FACTORY_CODEX_PATH (
  if exist "%USERPROFILE%\.codex\.sandbox-bin\codex.exe" set "FACTORY_CODEX_PATH=%USERPROFILE%\.codex\.sandbox-bin\codex.exe"
)

"%NODE_BIN%" companion.mjs
echo.
echo   The companion stopped. Press any key to close this window.
pause >nul
