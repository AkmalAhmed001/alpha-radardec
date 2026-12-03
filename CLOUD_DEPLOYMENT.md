# ☁️ Cloud Deployment Guide

## Option A: Alibaba Cloud ECS (Recommended for Asia/Low Latency)

### 1. Create Instance
- **Region**: Choose closest to Binance servers (Singapore/Tokyo)
- **Instance Type**: `ecs.t6-c1m2.large` (2 vCPU, 4GB RAM) - ~$15/month
- **OS**: Ubuntu 22.04 LTS
- **Storage**: 40GB ESSD
- **Security Group**: Open ports 22 (SSH), 3000 (Dashboard)

### 2. Deploy via Script
```bash
# SSH into your instance
ssh root@YOUR_ECS_IP

# Run deployment script
curl -O https://raw.githubusercontent.com/YOUR_REPO/deploy-alibaba.sh
chmod +x deploy-alibaba.sh
./deploy-alibaba.sh
```

### 3. Configure Environment
Edit `.env` with your keys:
```bash
nano .env
# Update BINANCE_API_KEY, BINANCE_API_SECRET, etc.
```

### 4. Verify & Monitor
```bash
pm2 status
pm2 logs crypto-bot
# Access: http://YOUR_ECS_IP:3000
```

---

## Option B: Railway (Easiest - No Server Management)

### 1. One-Click Deploy
[![Deploy on Railway](https://railway.app/button.svg)](https://railway.app/template/new?template=https://github.com/YOUR_REPO)

### 2. Set Environment Variables
In Railway Dashboard → Settings → Variables:
```
NODE_ENV=production
BINANCE_API_KEY=...
BINANCE_API_SECRET=...
TRADING_MODE=paper
PORT=3000
```

### 3. Auto-Deploy
Railway automatically builds and deploys on every git push.

---

## Option C: Docker (Universal)

### 1. Build Image
```bash
docker build -t crypto-bot .
```

### 2. Run Container
```bash
docker run -d \
  --name crypto-bot \
  --restart unless-stopped \
  -p 3000:3000 \
  --env-file .env \
  crypto-bot
```

### 3. Logs
```bash
docker logs -f crypto-bot
```

---

## 🔒 Security Checklist

- [ ] API Keys: Futures trading ONLY, NO withdrawal permissions
- [ ] Firewall: Only ports 22 & 3000 open
- [ ] .env: Never commit to git (added to .gitignore)
- [ ] SSH: Use key-based auth, disable password login
- [ ] Updates: `sudo apt update && sudo apt upgrade -y` weekly

---

## 📊 Post-Deployment Monitoring

### PM2 Commands (ECS/VPS)
```bash
pm2 monit          # Real-time monitoring
pm2 logs           # View logs
pm2 restart crypto-bot  # Restart bot
pm2 stop crypto-bot     # Stop bot
```

### Health Check Endpoint
```bash
curl http://YOUR_IP:3000/api/health
# Returns: {"status":"ok","mode":"paper","uptime":12345}
```

### Expected Performance
- **Startup Time**: < 30 seconds
- **Memory Usage**: ~150-250MB
- **CPU Usage**: < 5% (idle), < 20% (active trades)
- **Signal Frequency**: 2-5 per day

---

## 🆘 Troubleshooting

| Issue | Solution |
|-------|----------|
| Bot not starting | Check `pm2 logs` for API key errors |
| No signals | Verify TRADING_MODE=paper, check 4h ADX > 20 |
| High memory | Increase instance RAM or reduce kline history |
| Connection lost | Check Security Group rules, verify IP whitelist |

---

## 💰 Cost Estimates

| Provider | Monthly Cost | Best For |
|----------|-------------|----------|
| Alibaba ECS | $15-20 | Low latency to Binance Asia |
| Railway | $5-10 (Hobby) | Quick setup, no maintenance |
| DigitalOcean | $12 | Balanced performance/cost |
| AWS Lightsail | $10 | Reliable, scalable |

**Recommendation**: Start with **Railway** for testing, migrate to **Alibaba ECS** for production trading.
