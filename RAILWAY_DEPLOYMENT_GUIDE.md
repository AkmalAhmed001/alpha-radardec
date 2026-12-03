# Railway.app Deployment Guide for 5 Parallel Trading Bot Instances

## 🚀 Quick Start

### 1. Create Railway.app Account
1. Go to [railway.app](https://railway.app)
2. Sign up with GitHub (recommended)
3. You'll get $5/month free credit automatically

### 2. Deploy Your First Instance
1. Click "New Project" → "Deploy from GitHub repo"
2. Select your `alpha-radar-remix-29-may` repository
3. Railway will automatically detect the Node.js project
4. Click "Deploy"

### 3. Configure Environment Variables
For each instance, add these environment variables in Railway dashboard:

**Instance 1 (Conservative-High):**
```
INSTANCE_ID=instance1
INSTANCE_NAME=Conservative-High
MIN_VOLUME_MULT=4.0
MIN_VCI=2.0
MIN_RSI_SHORT=70
MIN_VWAP_DIST=6.0
SCORE_THRESHOLD=75
TRADING_MODE=paper
LIVE_ENABLED=false
```

**Instance 2 (Conservative-Moderate):**
```
INSTANCE_ID=instance2
INSTANCE_NAME=Conservative-Moderate
MIN_VOLUME_MULT=3.5
MIN_VCI=1.5
MIN_RSI_SHORT=65
MIN_VWAPDist=5.0
SCORE_THRESHOLD=70
TRADING_MODE=paper
LIVE_ENABLED=false
```

**Instance 3 (Balanced-Standard):**
```
INSTANCE_ID=instance3
INSTANCE_NAME=Balanced-Standard
MIN_VOLUME_MULT=3.0
MIN_VCI=1.0
MIN_RSI_SHORT=60
MIN_VWAP_DIST=4.0
SCORE_THRESHOLD=65
TRADING_MODE=paper
LIVE_ENABLED=false
```

**Instance 4 (Balanced-Lower):**
```
INSTANCE_ID=instance4
INSTANCE_NAME=Balanced-Lower
MIN_VOLUME_MULT=2.5
MIN_VCI=0.8
MIN_RSI_SHORT=55
MIN_VWAP_DIST=3.5
SCORE_THRESHOLD=60
TRADING_MODE=paper
LIVE_ENABLED=false
```

**Instance 5 (Aggressive-Low):**
```
INSTANCE_ID=instance5
INSTANCE_NAME=Aggressive-Low
MIN_VOLUME_MULT=2.0
MIN_VCI=0.5
MIN_RSI_SHORT=50
MIN_VWAP_DIST=3.0
SCORE_THRESHOLD=55
TRADING_MODE=paper
LIVE_ENABLED=false
```

### 4. Deploy 5 Parallel Instances

**Option A: Single Project with Multiple Services**
1. In your Railway project, click "New Service"
2. Select "GitHub Repo" again
3. Choose the same repository
4. Configure different environment variables for each service
5. Repeat for all 5 instances

**Option B: Multiple Projects (Recommended)**
1. Create 5 separate Railway projects
2. Deploy the same repository to each project
3. Configure different environment variables per project
4. This gives better isolation and individual scaling

### 5. Add Required API Keys
For each instance, add these environment variables:
```
API_SECRET_KEY=your-secret-key-here
GEMINI_API_KEY=your-gemini-key-here (optional)
COINSTATS_API_KEY=your-coinstats-key-here (optional)
BINANCE_API_KEY=your-binance-key (for live trading)
BINANCE_SECRET=your-binance-secret (for live trading)
```

## 📊 Monitoring Your Instances

### View Logs
- Go to each instance in Railway dashboard
- Click "Logs" tab to see real-time logs
- Each instance will show its INSTANCE_NAME in logs

### Health Check
- Access: `https://your-instance-url.railway.app/api/status`
- Returns system status, database connection, Binance connectivity

### Dashboard
- Access: `https://your-instance-url.railway.app/`
- Full trading dashboard for each instance

## 💰 Cost Management

### Free Tier Usage
- Each instance uses ~$0.50-1.00/month
- 5 instances = ~$2.50-5.00/month (within $5 free credit)
- After free credit: $5-10/month total

### Cost Optimization
1. **Start with 2-3 instances** to test performance
2. **Scale up successful configurations**
3. **Stop underperforming instances**
4. **Use paper trading** until confident in results

## 🔧 Troubleshooting

### Instance Not Starting
- Check logs for configuration errors
- Verify all required environment variables are set
- Ensure build process completes successfully

### No Signals Generated
- Lower MIN_VOLUME_MULT threshold
- Check if Binance API is accessible
- Verify scoring thresholds aren't too high

### Database Issues
- Railway automatically provisions PostgreSQL
- Check database connection in logs
- Schema auto-initializes on first run

## 🚀 Production Deployment

### Switch to Live Trading
1. Change environment variable: `TRADING_MODE=live`
2. Change environment variable: `LIVE_ENABLED=true`
3. Add Binance API credentials
4. Start with small position sizes
5. Monitor closely for first week

### Safety First
- Keep at least 1 instance in paper trading mode
- Use daily loss limits (MAX_DAILY_LOSS=20)
- Set emergency halt mechanisms
- Monitor performance metrics regularly

## 📈 Performance Comparison

After 1-2 weeks of running:
1. Compare win rates across instances
2. Analyze PnL for each configuration
3. Identify best-performing parameters
4. Scale up successful configurations
5. Disable underperforming ones

## 🎯 Next Steps

1. **Deploy first instance** and test basic functionality
2. **Add 2-3 more instances** with different parameters
3. **Monitor for 1 week** in paper trading mode
4. **Analyze results** and optimize parameters
5. **Scale successful configurations** to live trading
6. **Continue monitoring** and adjust as needed

## 📞 Support

- Railway documentation: [docs.railway.app](https://docs.railway.app)
- Issues: Check logs in Railway dashboard
- Debug: Use `/api/admin/diagnostics` endpoint

---

**Note**: Always start with paper trading mode and small position sizes when deploying trading bots to live environments.