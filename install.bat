@echo off
rem SPDX-License-Identifier: MIT
rem Copyright (c) 2026 Moni Visual Pro
rem
rem Corridorkey2.0 studio-GUI - Windows setup helper.
rem
rem   install.bat             Set up from source: tools + npm packages + build + desktop shortcut
rem   install.bat /prereq     Only the run-time tools the app needs (Python, Git, FFmpeg)
rem   install.bat /desktop    Also download Electron so "npm run electron" works (+100 MB)
rem   add /quiet to skip the "press any key" pause (the Windows installer does this)
rem
rem Everything is printed on screen. Winget shows its own progress bar while it installs.
setlocal EnableExtensions
title Corridorkey2.0 studio-GUI - setup

set "MODE=full"
set "QUIET=0"
set "DESKTOP=0"
set "FAILED=0"
set "NOWINGET=0"

:parse
if "%~1"=="" goto parsed
if /i "%~1"=="/prereq"  set "MODE=prereq"
if /i "%~1"=="/quiet"   set "QUIET=1"
if /i "%~1"=="/desktop" set "DESKTOP=1"
shift
goto parse
:parsed

cd /d "%~dp0"
echo.
echo  Corridorkey2.0 studio-GUI - setup (%MODE% mode)
echo  ------------------------------------------------
echo  Installing tools can take several minutes. Please keep this window open.
echo.

rem ---- step 1: tools --------------------------------------------------------
echo [step 1] Checking required tools
call :refresh_path

call :has_python
if "%HAVE%"=="1" goto python_ok
call :need_winget
if "%NOWINGET%"=="1" goto finish
call :winget_install Python.Python.3.12 "Python 3.12"
call :has_python
if "%HAVE%"=="1" goto python_ok
echo [!!] Python 3.10 or newer is still missing. Install it from https://www.python.org/downloads/
echo      and tick "Add python.exe to PATH", then run this file again.
set "FAILED=1"
goto git_check
:python_ok
echo [ok] Python 3.10 or newer

:git_check
git --version >nul 2>nul
if not errorlevel 1 goto git_ok
call :need_winget
if "%NOWINGET%"=="1" goto finish
call :winget_install Git.Git "Git"
git --version >nul 2>nul
if not errorlevel 1 goto git_ok
echo [!!] Git is still missing. Install it from https://git-scm.com/download/win
set "FAILED=1"
goto ffmpeg_check
:git_ok
echo [ok] Git

:ffmpeg_check
ffmpeg -version >nul 2>nul
if not errorlevel 1 goto ffmpeg_ok
call :need_winget
if "%NOWINGET%"=="1" goto finish
call :winget_install Gyan.FFmpeg "FFmpeg"
ffmpeg -version >nul 2>nul
if not errorlevel 1 goto ffmpeg_ok
echo [!!] FFmpeg is still missing. Get a build from https://www.gyan.dev/ffmpeg/builds/
echo      and add its "bin" folder to PATH.
set "FAILED=1"
goto gpu_check
:ffmpeg_ok
echo [ok] FFmpeg

:gpu_check
nvidia-smi >nul 2>nul
if not errorlevel 1 goto gpu_ok
echo [??] No NVIDIA driver found. CorridorKey 2.0 needs an NVIDIA RTX GPU with a current driver:
echo      https://www.nvidia.com/Download/index.aspx
goto after_gpu
:gpu_ok
echo [ok] NVIDIA driver
:after_gpu

if "%MODE%"=="prereq" goto finish

rem ---- step 2: Node.js ------------------------------------------------------
echo.
echo [step 2] Node.js
call :has_node
if "%HAVE%"=="1" goto node_ok
call :need_winget
if "%NOWINGET%"=="1" goto finish
call :winget_install OpenJS.NodeJS.LTS "Node.js LTS"
call :has_node
if "%HAVE%"=="1" goto node_ok
echo [!!] Node.js 20 or newer is still missing. Get it from https://nodejs.org then run this file again.
echo      If you just installed it, close this window and open a new one first.
set "FAILED=1"
goto finish
:node_ok
echo [ok] Node.js

rem ---- step 3: packages -----------------------------------------------------
echo.
echo [step 3] Installing npm packages (first run: 1 to 3 minutes, npm shows a progress spinner)
rem The browser version does not need the 100 MB Electron download. Skip it unless asked.
if "%DESKTOP%"=="0" set "ELECTRON_SKIP_BINARY_DOWNLOAD=1"
if exist package-lock.json goto npm_ci
call npm install --no-audit --no-fund
goto npm_done
:npm_ci
call npm ci --no-audit --no-fund
:npm_done
if errorlevel 1 goto npm_fail

rem ---- step 4: build --------------------------------------------------------
echo.
echo [step 4] Building the app
call npm run build
if errorlevel 1 goto build_fail

rem ---- step 5: shortcut -----------------------------------------------------
echo.
echo [step 5] Creating a desktop shortcut
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\Corridorkey2.0 studio-GUI.lnk');$s.TargetPath='%~dp0start.bat';$s.WorkingDirectory='%~dp0';$s.IconLocation='%~dp0build\icon.ico';$s.Save()"
if errorlevel 1 echo [??] Could not create the shortcut. You can still run start.bat.
goto finish

rem ============================================================================
:has_python
set "HAVE=0"
py -3 -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 set "HAVE=1"
if "%HAVE%"=="1" goto :eof
python -c "import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)" >nul 2>nul
if not errorlevel 1 set "HAVE=1"
goto :eof

:has_node
set "HAVE=0"
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)" >nul 2>nul
if not errorlevel 1 set "HAVE=1"
goto :eof

:need_winget
winget --version >nul 2>nul
if not errorlevel 1 goto :eof
echo [!!] winget is not available on this PC, so tools cannot be installed automatically.
echo      Install these by hand, then run this file again:
echo        Python 3.10+  https://www.python.org/downloads/  (tick "Add python.exe to PATH")
echo        Git           https://git-scm.com/download/win
echo        FFmpeg        https://www.gyan.dev/ffmpeg/builds/
echo        Node.js 20+   https://nodejs.org   (only for the source setup)
set "FAILED=1"
set "NOWINGET=1"
goto :eof

:winget_install
echo.
echo [..] Installing %~2 with winget. A progress bar appears below. Windows may ask for permission.
winget install -e --id %~1 --source winget --silent --accept-package-agreements --accept-source-agreements
echo      winget finished (code %ERRORLEVEL%)
call :refresh_path
goto :eof

rem Programs installed by winget are not on this window's PATH yet, so read it again.
:refresh_path
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "[Environment]::ExpandEnvironmentVariables([Environment]::GetEnvironmentVariable('Path','Machine')+';'+[Environment]::GetEnvironmentVariable('Path','User'))"`) do set "PATH=%%P"
goto :eof

rem ============================================================================
:npm_fail
echo [!!] npm could not install the packages. Check your internet connection and read the messages above.
set "FAILED=1"
goto finish

:build_fail
echo [!!] The build failed. Read the messages above.
set "FAILED=1"
goto finish

:finish
echo.
if "%FAILED%"=="0" goto finished_ok
echo  Finished with problems. Fix the lines marked [!!] and run install.bat again.
goto end
:finished_ok
echo  All done. Start the app with start.bat or the desktop shortcut.
echo  Inside the app: Setup, Install engine. Then Models, Download everything missing.
:end
if "%QUIET%"=="0" pause
endlocal & exit /b %FAILED%
