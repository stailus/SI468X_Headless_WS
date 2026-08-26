@echo off
setlocal EnableDelayedExpansion
echo.
echo ============================================
echo   DAB+ Webserver - Node.js Launcher
echo ============================================
echo.
:: ----------------------------------------------------------------
:: Configuration - modify as needed
:: ----------------------------------------------------------------
set NODE_SCRIPT=server.js
set NODE_ARGS=
:: set NODE_ARGS=--port 8080
:: ----------------------------------------------------------------
:: Check if node is installed
where node >nul 2>&1
if errorlevel 1 (
    echo   [ERROR] Node.js was not found in PATH^^!
    echo   Install Node.js from https://nodejs.org
    echo.
    pause
    exit /b 1
)
:: Display node version
for /f "tokens=*" %%V in ('node --version 2^>nul') do set NODE_VER=%%V
echo   Node.js: %NODE_VER%
:: Check if script exists
if not exist "%NODE_SCRIPT%" (
    echo   [ERROR] File "%NODE_SCRIPT%" was not found^^!
    echo   Run this script from the server directory.
    echo.
    pause
    exit /b 1
)
echo   Script:   %NODE_SCRIPT%
echo   Directory: %CD%
echo.
echo ============================================
echo   Starting server... (Ctrl+C to stop)
echo ============================================
echo.
:restart
node %NODE_SCRIPT% %NODE_ARGS%
set EXIT_CODE=%ERRORLEVEL%
echo.
echo ============================================
if %EXIT_CODE%==0 (
    echo   Server stopped normally (exit 0).
) else (
    echo   Server stopped with error (exit code: %EXIT_CODE%).
)
echo ============================================
echo.
echo   [R] Restart server
echo   [X] Exit
echo.
choice /c RX /n /m "  Choice: "
if errorlevel 2 goto :end
if errorlevel 1 (
    echo.
    echo   Restarting...
    echo.
    goto :restart
)
:end
echo.
echo   Goodbye^^!
echo.
timeout /t 2 >nul
exit /b 0