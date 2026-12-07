@echo off
if "%~1"=="--version" (
  echo codex-cli 9.9.9-mock
  exit /b 0
)
node "%~dp0mock-codex.mjs" %*
