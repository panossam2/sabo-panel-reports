@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is missing. Install the LTS version from https://nodejs.org & pause & exit /b 1)
node server.js %*
pause
