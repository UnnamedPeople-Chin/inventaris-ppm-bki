@echo off
title Sistem Inventaris QR Code - Mode Online (Cloudflare Tunnel)
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Node.js tidak ditemukan. Silakan install Node.js v20+ terlebih dahulu.
    pause
    exit /b 1
)

set "CF_CMD=cloudflared"
where cloudflared >nul 2>nul
if errorlevel 1 (
    if exist "C:\Program Files (x86)\cloudflared\cloudflared.exe" (
        set "CF_CMD=C:\Program Files (x86)\cloudflared\cloudflared.exe"
    ) else if exist "C:\Program Files\cloudflared\cloudflared.exe" (
        set "CF_CMD=C:\Program Files\cloudflared\cloudflared.exe"
    ) else (
        echo [ERROR] cloudflared tidak ditemukan. Install via: winget install Cloudflare.cloudflared
        pause
        exit /b 1
    )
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

echo ============================================================
echo   SISTEM INVENTARIS QR CODE - PPM BINA KHOIRUL INSAN
echo   Menyalakan server lokal + Tunnel Online (HTTPS)
echo   Link https://...trycloudflare.com akan muncul di bawah.
echo   Biarkan window ini tetap terbuka selama dipakai bersama.
echo ============================================================
echo.

start "Server Inventaris PPM BKI" /min cmd /c "cd /d "%~dp0" && node server.js"
timeout /t 2 /nobreak >nul
"%CF_CMD%" tunnel --url http://127.0.0.1:3000 --protocol http2
pause
