@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0build\publish-source.ps1"
set "publishExit=%ERRORLEVEL%"
if not "%publishExit%"=="0" echo Upload stopped. Review the message above.
pause
exit /b %publishExit%
