#!/bin/bash

# 🚀 Quick Deploy Script for Trading Bot v8.1 MTF Regime
# This script automates the deployment process

set -e  # Exit on error

echo "🔍 Checking prerequisites..."

# Check if .env exists
if [ ! -f .env ]; then
    echo "⚠️  No .env file found. Copying from template..."
    cp .env.production.template .env
    echo "✅ Created .env file. Please edit it with your credentials before deploying!"
    echo "   Required: BINANCE_API_KEY, BINANCE_SECRET, GEMINI_API_KEY"
    exit 1
fi

# Check if Docker is available
if command -v docker &> /dev/null; then
    echo "✅ Docker found"
    DOCKER_AVAILABLE=true
else
    echo "⚠️  Docker not found. Will prepare for Railway/VPS deployment only."
    DOCKER_AVAILABLE=false
fi

# Check Node.js version
NODE_VERSION=$(node -v | cut -d'v' -f2 | cut -d'.' -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
    echo "❌ Node.js version must be 18 or higher. Current: $(node -v)"
    exit 1
fi
echo "✅ Node.js version: $(node -v)"

echo ""
echo "📦 Building application..."
npm ci --only=production
npm run build

echo ""
echo "✅ Build successful!"
echo ""
echo "📋 Next Steps:"
echo ""

if [ "$DOCKER_AVAILABLE" = true ]; then
    echo "Option 1: Deploy with Docker"
    echo "  docker build -t trading-bot-v8.1 ."
    echo "  docker run -p 3000:3000 --env-file .env trading-bot-v8.1"
    echo ""
fi

echo "Option 2: Deploy to Railway"
echo "  1. Push code to GitHub: git add . && git commit -m 'v8.1 deploy' && git push"
echo "  2. Go to railway.app and connect your repo"
echo "  3. Add environment variables from .env file"
echo ""

echo "Option 3: Deploy to VPS"
echo "  1. Copy files to server: scp -r . user@server:/opt/trading-bot"
echo "  2. SSH into server and run: npm run build && npm start"
echo "  3. Or use the systemd service template in CLOUD_DEPLOYMENT_GUIDE.md"
echo ""

echo "⚠️  IMPORTANT: Make sure TRADING_MODE=paper in your .env before going live!"
echo ""
echo "📖 Full documentation: CLOUD_DEPLOYMENT_GUIDE.md"
