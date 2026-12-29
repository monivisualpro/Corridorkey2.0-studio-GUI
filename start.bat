@echo off
rem SPDX-License-Identifier: MIT
rem Copyright (c) 2026 Moni Visual Pro
rem One-step launcher for Windows. Installs packages and builds on the first run.
setlocal EnableExtensions
title Corridorkey2.0 studio-GUI
cd /d "%~dp0"

node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)" >nul 2>nul
if not errorlevel 1 goto node_ok
echo Node.js 20 or newer is required. Run install.bat, or get it from https://nodejs.org
pause
exit /b 1
:node_ok

if exist node_modules goto have_modules
echo First start: installing packages. This takes 1 to 3 minutes...
set "ELECTRON_SKIP_BINARY_DOWNLOAD=1"
call npm install --no-audit --no-fund
if errorlevel 1 goto failed
:have_modules

if exist dist\index.html goto have_build
echo First start: building the app...
call npm run build
if errorlevel 1 goto failed
:have_build

if "%PORT%"=="" set "PORT=3000"
echo Starting Corridorkey2.0 studio-GUI at http://localhost:%PORT%  (close this window to stop it)
start "" "http://localhost:%PORT%"
call npm start
echo.
echo The server stopped. If it says the port is in use, close the other copy or set PORT=3001 first.
pause
exit /b 0

:failed
echo Something went wrong. Read the messages above.
pause
exit /b 1
