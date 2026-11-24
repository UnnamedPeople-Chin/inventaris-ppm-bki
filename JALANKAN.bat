@echo off
title Sistem Inventaris QR Code - PPM BKI Semarang
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js tidak ditemukan. Silakan install Node.js v20+ terlebih dahulu.
    pause
    exit /b 1
)

if not exist "node_modules" (
    echo [INFO] Menginstall dependencies pertama kali...
    call npm install
    if errorlevel 1 (
        echo [ERROR] Gagal menjalankan npm install.
        pause
        exit /b 1
    )
)

echo ==================================================
echo   SISTEM INVENTARIS QR CODE - PPM BINA KHOIRUL INSAN
echo   Menjalankan server lokal di http://localhost:3000
echo ==================================================
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3000"
node server.js
pause
