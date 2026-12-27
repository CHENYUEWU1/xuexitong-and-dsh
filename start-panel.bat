@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".env" if exist ".env.example" copy ".env.example" ".env" >nul
start "" /min cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8790"
node dashboard.mjs
pause
