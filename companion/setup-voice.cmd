@echo off
setlocal
title Intelli-Link voice setup
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo.
  echo   Python was not found. Install Python 3.11+ from https://python.org/
  echo   and tick "Add Python to PATH" during setup.
  echo.
  pause
  exit /b 1
)

if not exist ".venv\Scripts\python.exe" (
  echo Creating the local Python environment...
  python -m venv .venv
  if errorlevel 1 goto :failed
)

echo Installing the optional speech capture packages...
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements-voice.txt
if errorlevel 1 goto :failed

echo Downloading the base English speech model (one time, about 150 MB)...
".venv\Scripts\python.exe" -c "from faster_whisper import WhisperModel; WhisperModel('base.en', device='cpu', compute_type='int8')"
if errorlevel 1 goto :failed

echo.
echo   Voice capture is ready. Restart the companion to use it.
echo.
pause
exit /b 0

:failed
echo.
echo   Voice setup did not finish. Check the messages above.
echo   Voice is optional; Intelli-Link works without it.
echo.
pause
exit /b 1
