@echo off
setlocal
cd /d "%~dp0.."

set "ASSETS_REPO=https://github.com/Teriss/Stronghold-Protocol-Assets.git"

echo ==========================================
echo   Stronghold-Protocol Launcher (Managed)
echo   WorkDir: %CD%
echo ==========================================

:: 1. Ensure Node.js is installed and in PATH
where node >nul 2>&1
if errorlevel 1 (
    if exist "C:\Program Files\nodejs\node.exe" (
        set "PATH=C:\Program Files\nodejs;%PATH%"
    ) else (
        echo [Setup] Node.js not found. Installing Node.js LTS via winget...
        winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
        if errorlevel 1 goto :error
        set "PATH=C:\Program Files\nodejs;%PATH%"
    )
)

:: 2. Auto-detect local proxy port silently (no prompt)
set "PROXY_URL="
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "foreach($p in 7890,7897,10809,1080){try{$c=New-Object Net.Sockets.TcpClient('127.0.0.1',$p);$c.Close();'http://127.0.0.1:'+$p;break}catch{}}"`) do set "PROXY_URL=%%P"

if not "%PROXY_URL%"=="" (
    echo [Proxy] Detected local proxy %PROXY_URL% ^(download only^)
    set "HTTP_PROXY=%PROXY_URL%"
    set "HTTPS_PROXY=%PROXY_URL%"
    set "GIT_PROXY_ARGS=-c http.proxy=%PROXY_URL% -c https.proxy=%PROXY_URL%"
) else (
    echo [Proxy] No local proxy detected, using direct connection.
    set "GIT_PROXY_ARGS="
)

:: 3. Clone or Pull Assets repository
if not exist "Stronghold-Protocol-Assets\.git" (
    echo [2/4] Cloning Stronghold-Protocol-Assets...
    git %GIT_PROXY_ARGS% clone --depth 1 "%ASSETS_REPO%" Stronghold-Protocol-Assets
    if errorlevel 1 goto :error
) else (
    echo [2/4] Updating Stronghold-Protocol-Assets...
    git %GIT_PROXY_ARGS% -C Stronghold-Protocol-Assets pull
    if errorlevel 1 goto :error
)

cd /d "%~dp0"

:: 4. Link public\assets to ..\Stronghold-Protocol-Assets\public\assets
if exist "public\assets\public" (
    echo [Setup] Removing outdated public\assets junction...
    rmdir "public\assets"
    if errorlevel 1 goto :error
)
if not exist "public\assets" (
    echo [Setup] Linking public\assets to ..\Stronghold-Protocol-Assets\public\assets...
    mklink /J "public\assets" "%~dp0..\Stronghold-Protocol-Assets\public\assets" >nul
    if errorlevel 1 goto :error
)

:: 5. Auto-extract jiuren-emotes plugin when missing or zip updated
if exist "%~dp0..\Stronghold-Protocol-Assets\plugins\jiuren-emotes-1.0.0.zip" (
    powershell -NoProfile -Command "$z='%~dp0..\Stronghold-Protocol-Assets\plugins\jiuren-emotes-1.0.0.zip'; $d='plugins\jiuren-emotes'; $s=Join-Path $d '.zip_stamp'; $t=(Get-Item $z).LastWriteTimeUtc.Ticks.ToString(); if (!(Test-Path $d) -or !(Test-Path $s) -or ((Get-Content $s -Raw).Trim() -ne $t)) { Write-Host '[Setup] Installing/Updating jiuren-emotes plugin...'; Expand-Archive -Path $z -DestinationPath $d -Force; Set-Content -Path $s -Value $t -NoNewline }"
    if errorlevel 1 goto :error
)

:: 6. Install dependencies if needed
if not exist "node_modules" (
    echo [3/4] Installing dependencies ^(npm install^)...
    call npm install --registry=https://registry.npmmirror.com
    if errorlevel 1 goto :error
) else (
    echo [3/4] node_modules exists, skipping npm install.
)

:: 7. Clear proxy before starting game so the game runs directly
set "HTTP_PROXY="
set "HTTPS_PROXY="

echo [4/4] Starting game ^(direct connection^)...
call npm start
goto :eof

:error
echo.
echo [ERROR] Failed. Please check your network, Git login, or winget availability.
pause
exit /b 1
