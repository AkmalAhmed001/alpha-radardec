@echo off
setlocal enabledelayedexpansion
REM Railway CLI Deployment Script for 5 Parallel Alpha Radar Instances (Windows)

echo 🚀 Alpha Radar Railway Deployment Script
echo ========================================

REM Check if Railway CLI is installed
where railway >nul 2>nul
if %errorlevel% neq 0 (
    echo ❌ Railway CLI not found. Installing...
    call npm install -g @railway/cli
    echo ✅ Railway CLI installed
)

REM Check if logged in
echo 🔐 Checking Railway authentication...
railway whoami >nul 2>nul
if %errorlevel% neq 0 (
    echo Please login to Railway:
    call railway login
)

echo ✅ Authenticated

REM Navigate to script directory
cd /d "%~dp0"

REM Deploy each instance individually
echo.
echo 📦 Deploying Instance 1 (Conservative-High)
echo ----------------------------------------
call railway init --name alpha-radar-instance1 2>nul || echo ⚠️  Project may already exist
call railway variables import env.instance1.template
call railway variables set PORT=3000
call railway variables set NODE_ENV=production
call railway up --detach
echo ✅ Instance 1 deployed

echo.
echo 📦 Deploying Instance 2 (Conservative-Moderate)
echo ----------------------------------------
call railway init --name alpha-radar-instance2 2>nul || echo ⚠️  Project may already exist
call railway variables import env.instance2.template
call railway variables set PORT=3000
call railway variables set NODE_ENV=production
call railway up --detach
echo ✅ Instance 2 deployed

echo.
echo 📦 Deploying Instance 3 (Balanced-Standard)
echo ----------------------------------------
call railway init --name alpha-radar-instance3 2>nul || echo ⚠️  Project may already exist
call railway variables import env.instance3.template
call railway variables set PORT=3000
call railway variables set NODE_ENV=production
call railway up --detach
echo ✅ Instance 3 deployed

echo.
echo 📦 Deploying Instance 4 (Balanced-Lower)
echo ----------------------------------------
call railway init --name alpha-radar-instance4 2>nul || echo ⚠️  Project may already exist
call railway variables import env.instance4.template
call railway variables set PORT=3000
call railway variables set NODE_ENV=production
call railway up --detach
echo ✅ Instance 4 deployed

echo.
echo � Deploying Instance 5 (Aggressive-Low)
echo ----------------------------------------
call railway init --name alpha-radar-instance5 2>nul || echo ⚠️  Project may already exist
call railway variables import env.instance5.template
call railway variables set PORT=3000
call railway variables set NODE_ENV=production
call railway up --detach
echo ✅ Instance 5 deployed

echo.
echo ========================================
echo 🎉 All instances deployed!
echo.
echo Next steps:
echo 1. Monitor deployments: railway logs --tail
echo 2. Check status: railway status
echo 3. View URLs: railway domain
echo.
echo Note: Add your API keys to each instance's environment variables:
echo    - API_SECRET_KEY
echo    - GEMINI_API_KEY (optional)
echo    - COINSTATS_API_KEY (optional)
echo    - BINANCE_API_KEY (for live trading)
echo    - BINANCE_SECRET (for live trading)

pause