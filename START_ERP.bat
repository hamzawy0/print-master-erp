@echo off
title PRINT MASTER ERP - Local Offline & LAN Server
cd /d "%~dp0"
echo ======================================================
echo   PRINT MASTER ERP - Starting Local Offline Server
echo ======================================================
echo   URL (Local): http://localhost:4000
echo   URL (LAN)  : http://YOUR-PC-IP:4000
echo   Default Login: admin / Admin@123
echo ======================================================
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start "" http://localhost:4000"
node apps\api\dist\server.js
pause
