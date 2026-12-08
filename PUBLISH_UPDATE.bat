@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ============================================================
echo   PRINT MASTER ERP - Publish New Auto-Update to GitHub
echo ============================================================
set /p VER=Enter new version number (example 1.0.1): 
if "%VER%"=="" (
  echo Version cannot be empty.
  pause
  exit /b 1
)
echo { "version": "%VER%", "repo": "hamzawy0/print-master-erp" } > version.json
git add -A
git commit -m "Release v%VER%"
git tag -f v%VER%
git -c http.sslBackend=openssl push origin main
git -c http.sslBackend=openssl push origin v%VER% --force
echo.
echo Done! GitHub Actions will build and publish v%VER% within ~1 minute.
echo All clients will auto-update automatically on their next launch.
pause
