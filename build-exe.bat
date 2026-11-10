@echo off
setlocal
cd /d "%~dp0"
set "PATH=%PATH%;%SystemRoot%\System32\WindowsPowerShell\v1.0"

echo [1/3] Installing dependencies...
call npm.cmd install
if errorlevel 1 (
  echo Dependency installation failed.
  exit /b 1
)

echo [2/3] Building the web application and Windows EXE...
call npm.cmd run dist
if errorlevel 1 (
  echo EXE build failed.
  exit /b 1
)

echo [3/3] Build complete.
echo Installer and portable EXE are in:
echo %~dp0release
explorer "%~dp0release"
endlocal
