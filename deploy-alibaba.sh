#!/bin/bash
# Alibaba Cloud ECS Deployment Script for Crypto Bot
# Run this ONCE after SSH-ing into your new ECS instance

echo "🚀 Starting Alibaba Cloud Deployment..."

# 1. Update System
sudo apt update && sudo apt upgrade -y

# 2. Install Node.js 20.x & PM2
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs git build-essential

# 3. Install Project Dependencies
cd /home/ubuntu
git clone https://github.com/YOUR_USERNAME/YOUR_REPO.git crypto-bot
cd crypto-bot
npm install --production

# 4. Setup Environment Variables (SECURE)
echo "⚠️  Creating .env file..."
cat > .env << EOL
NODE_ENV=production
PORT=3000
BINANCE_API_KEY=YOUR_KEY_HERE
BINANCE_API_SECRET=YOUR_SECRET_HERE
TRADING_MODE=paper
TELEGRAM_BOT_TOKEN=YOUR_TELEGRAM_TOKEN
TELEGRAM_CHAT_ID=YOUR_CHAT_ID
EOL

echo "❗ EDIT .env NOW with your real keys before starting!"
nano .env

# 5. Build & Start with PM2
npm run build
pm2 start dist/server.cjs --name "crypto-bot"
pm2 save
pm2 startup

# 6. Setup Firewall (UFW)
sudo ufw allow 22/tcp
sudo ufw allow 3000/tcp
sudo ufw enable

echo "✅ Deployment Complete!"
echo "Access dashboard at: http://YOUR_ECS_IP:3000"
echo "Logs: pm2 logs crypto-bot"
