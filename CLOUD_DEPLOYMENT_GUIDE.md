# 🚀 Cloud Deployment Guide - Trading Bot v8.1 MTF Regime

## ✅ Deployment Readiness Checklist

- [x] **Code Complete**: Strategy V8.1 Lite MTF with 3-Gate Hierarchy implemented
- [x] **TypeScript Verified**: No compilation errors
- [x] **Build Tested**: Successfully compiles to `dist/server.cjs`
- [x] **Docker Ready**: Dockerfile configured for production
- [x] **Railway Config**: `railway.json` with health checks
- [x] **Environment Templates**: 5 instance templates available

---

## 🌐 Deployment Options

### Option 1: Railway (Recommended - Easiest)

**Why Railway:**
- One-click deployment from GitHub
- Auto-builds on git push
- Built-in environment variables UI
- Free tier available ($5 credit/month)
- Automatic HTTPS & SSL

**Steps:**

1. **Push to GitHub:**
```bash
git add .
git commit -m "Deploy v8.1 MTF Regime strategy"
git push origin main
```

2. **Connect to Railway:**
   - Go to [railway.app](https://railway.app)
   - Click "New Project" → "Deploy from GitHub repo"
   - Select your repository

3. **Configure Environment Variables:**
   ```bash
   # In Railway Dashboard → Variables tab
   API_SECRET_KEY=your-secure-key
   GEMINI_API_KEY=your-gemini-key
   COINSTATS_API_KEY=your-coinstats-key
   MAX_DAILY_LOSS=20
   MAX_CONCURRENT_POSITIONS=7
   NODE_ENV=production
   PORT=3000
   TRADING_MODE=paper  # Start with paper trading!
   BINANCE_API_KEY=your-binance-key
   BINANCE_SECRET=your-binance-secret
   ```

4. **Deploy:**
   - Railway auto-detects Node.js and builds
   - Monitor logs in real-time
   - Health check at `/api/status`

**Estimated Time:** 10 minutes  
**Cost:** Free tier or $5/month for always-on

---

### Option 2: Docker + Any Cloud Provider

**Supported Platforms:**
- AWS ECS/Fargate
- Google Cloud Run
- Azure Container Instances
- DigitalOcean App Platform
- Render.com

**Build & Push Docker Image:**

```bash
# Build image
docker build -t trading-bot-v8.1 .

# Tag for registry (example: Docker Hub)
docker tag trading-bot-v8.1 yourusername/trading-bot:v8.1

# Push to registry
docker push yourusername/trading-bot:v8.1
```

**Deploy to Google Cloud Run (Example):**

```bash
gcloud run deploy trading-bot \
  --image gcr.io/your-project/trading-bot:v8.1 \
  --platform managed \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars="TRADING_MODE=paper,NODE_ENV=production,PORT=8080" \
  --memory 512Mi \
  --cpu 1 \
  --min-instances 1  # Keep warm for continuous operation
```

**Estimated Time:** 20-30 minutes  
**Cost:** $10-25/month depending on provider

---

### Option 3: VPS (Full Control)

**Providers:**
- DigitalOcean Droplet ($6/month)
- Linode ($5/month)
- Vultr ($6/month)
- Hetzner (€5/month)

**Setup Script:**

```bash
# SSH into VPS
ssh root@your-server-ip

# Install Node.js 18
curl -fsSL https://deb.nodesource.com/setup_18.x | bash -
apt-get install -y nodejs npm git

# Clone repo
cd /opt
git clone https://github.com/yourusername/trading-bot.git
cd trading-bot

# Install dependencies
npm ci --only=production

# Build
npm run build

# Create systemd service
cat > /etc/systemd/system/trading-bot.service << EOF
[Unit]
Description=Crypto Trading Bot v8.1
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/opt/trading-bot
Environment="NODE_ENV=production"
Environment="PORT=3000"
Environment="TRADING_MODE=paper"
ExecStart=/usr/bin/node dist/server.cjs
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF

# Enable and start
systemctl daemon-reload
systemctl enable trading-bot
systemctl start trading-bot

# Check status
systemctl status trading-bot
journalctl -u trading-bot -f
```

**Estimated Time:** 30-45 minutes  
**Cost:** $5-10/month

---

## 🔐 Critical Security Steps

### 1. Environment Variables (NEVER commit secrets!)

Create `.env.production`:
```bash
# API Security
API_SECRET_KEY=generate-secure-random-string-32-chars
GEMINI_API_KEY=AIzaSy...

# Exchange Credentials (Paper Trading First!)
BINANCE_API_KEY=your-paper-trading-key
BINANCE_SECRET=your-paper-trading-secret
TRADING_MODE=paper  # CHANGE TO 'live' ONLY AFTER TESTING

# Risk Management
MAX_DAILY_LOSS=20
MAX_CONCURRENT_POSITIONS=7
SQUEEZE_MAX_STOP_PCT=4.0  # reject squeeze-breakout setups with ATR stop wider than this % (0 disables)

# Optional: News & Analytics
COINSTATS_API_KEY=...

# Server Config
NODE_ENV=production
PORT=3000
```

### 2. Generate Secure API Key:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### 3. Firewall Rules:
```bash
# Only allow necessary ports
ufw allow 3000  # Web interface
ufw allow 22    # SSH (change to non-standard port in production)
ufw enable
```

---

## 📊 Post-Deployment Verification

### 1. Health Check:
```bash
curl https://your-deployment-url/api/status
# Expected: {"status":"ok","mode":"paper","version":"v8.1"}
```

### 2. Active Signals:
```bash
curl https://your-deployment-url/api/signals/active
```

### 3. System Metrics:
```bash
curl https://your-deployment-url/api/metrics
```

### 4. Test Web Interface:
Open browser: `https://your-deployment-url`

---

## 🧪 Paper Trading Phase (MANDATORY - 1-2 Weeks)

**Before going live:**

1. **Set `TRADING_MODE=paper`** in environment
2. **Monitor for 7-14 days:**
   - Signal accuracy
   - False positive rate
   - Drawdown patterns
   - Regime filter effectiveness

3. **Key Metrics to Track:**
   ```
   - Win Rate: Target > 55%
   - Profit Factor: Target > 1.5
   - Max Drawdown: Should be < 15%
   - Average R:R: Target > 2:1
   - Signals per day: Expect 2-5 quality signals
   ```

4. **Adjust if needed:**
   - Too few signals? Lower Z-Score threshold from -1.5 to -1.2
   - Too many false signals? Increase ADX threshold from 20 to 25
   - High drawdown? Reduce MAX_CONCURRENT_POSITIONS to 5

---

## 🚨 Going Live Checklist

- [ ] Paper trading profitable for 2+ weeks
- [ ] All security keys rotated from test to production
- [ ] `TRADING_MODE=live` set in environment
- [ ] `MAX_DAILY_LOSS` configured appropriately
- [ ] Emergency stop procedure documented
- [ ] Monitoring/alerting setup (logs, uptime)
- [ ] Binance API keys with **Futures Trading ONLY** permissions
- [ ] Withdrawal permissions DISABLED on API keys
- [ ] IP whitelist enabled on exchange (if supported)

---

## 📈 Monitoring & Alerts

### Recommended Tools:

**Uptime Monitoring:**
- UptimeRobot (free): Monitor `/api/status`
- Pingdom: Advanced alerting

**Log Aggregation:**
- Railway built-in logs
- Papertrail: $7/month
- Grafana Loki: Self-hosted

**Alert Triggers:**
- Service down > 5 minutes
- Daily loss > 80% of limit
- No signals generated in 24h (possible data issue)
- Exchange API errors > 10/hour

---

## 🔄 CI/CD Pipeline (Optional)

**GitHub Actions Example** (`.github/workflows/deploy.yml`):

```yaml
name: Deploy to Railway

on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      
      - name: Setup Node
        uses: actions/setup-node@v3
        with:
          node-version: '18'
      
      - name: Install & Build
        run: |
          npm ci
          npm run build
      
      - name: Deploy to Railway
        uses: railwayapp/railway-deploy@v1
        with:
          railway-token: ${{ secrets.RAILWAY_TOKEN }}
```

---

## 💰 Cost Breakdown

| Platform | Monthly Cost | Best For |
|----------|-------------|----------|
| **Railway** | $5-10 | Solo traders, quick setup |
| **Google Cloud Run** | $10-20 | Scalability, pay-per-use |
| **DigitalOcean** | $6 | Full control, budget |
| **AWS Fargate** | $15-30 | Enterprise, compliance |
| **VPS (Hetzner)** | €5 | Maximum budget control |

**Recommendation:** Start with Railway free tier → upgrade to $5 plan after 1 week of successful paper trading.

---

## 🆘 Troubleshooting

### Common Issues:

**1. Build Fails:**
```bash
# Check Node version
node -v  # Should be 18+

# Clear cache and rebuild
rm -rf node_modules package-lock.json
npm install
npm run build
```

**2. Port Binding Error:**
```bash
# Ensure PORT env var is set
echo $PORT  # Should be 3000 or 8080

# Check if port is in use
netstat -tulpn | grep :3000
```

**3. Exchange API Errors:**
- Verify API keys have Futures permissions
- Check IP whitelist settings
- Ensure server time is synchronized: `timedatectl status`

**4. Memory Issues:**
```bash
# Increase memory limit (Railway)
railway up --memory 1024

# Or optimize SQLite
PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
```

---

## 📞 Support Resources

- **Documentation:** `/STRATEGY_V8_LITE_MTF_REGIME.md`
- **Strategy Logic:** `/src/lib/strategies/engine_v8_lite.ts`
- **Regime Filter:** `/src/lib/strategies/regime_v1.ts`
- **Server Entry:** `/server.ts`

**Next Steps:**
1. Choose deployment platform
2. Set up environment variables
3. Deploy with `TRADING_MODE=paper`
4. Monitor for 1-2 weeks
5. Review metrics and tune parameters
6. Switch to live trading

**Good luck! Trade responsibly.** 🚀📈
