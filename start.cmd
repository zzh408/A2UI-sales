@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Please install Node.js 24 LTS first.
  pause
  exit /b 1
)
set "config="
if not exist ".env" if exist "..\tools\package-demo.py" if exist "..\src\sales-template.json" if exist "..\.env" (
  set "config=--workspace-config"
  echo Using the existing A2UI workspace settings in read-only mode.
)
if /I "%~1"=="--early-voice" (
  set "config=%config% --early-voice"
  shift
)
if /I "%~1"=="--single" (
  set "config=%config% --single"
  shift
)
if /I "%~1"=="--check" (
  node server.mjs %config% --check
) else if /I "%~1"=="--no-open" (
  node server.mjs %config%
) else (
  node server.mjs %config% --open
  if errorlevel 1 pause
)
