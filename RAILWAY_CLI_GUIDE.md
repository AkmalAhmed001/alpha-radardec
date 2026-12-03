# Railway CLI Deployment Guide

## 🚀 Railway CLI Installation

### Windows Installation
```bash
# Using npm (recommended)
npm install -g @railway/cli

# Or using Homebrew
brew install railwaycli

# Verify installation
railway --version
```

### Linux/Mac Installation
```bash
# Using npm
npm install -g @railway/cli

# Or using Homebrew
brew install railwaycli

# Or download binary
curl -sSL https://railway.app/install.sh | sh
```

## 🔐 Authentication

### Login to Railway
```bash
railway login
```
This will open a browser window where you can authenticate with your GitHub account.

### Verify Authentication
```bash
railway whoami
```

## 📋 Initial Setup

### Link Your Repository
```bash
# Navigate to your project directory
cd C:\Users\ak\Documents\alpha-radar-remix-29-may

# Initialize Railway project
railway init
```

This will:
1. Ask if you want to create a new project or use existing
2. Link your GitHub repository
3. Set up Railway configuration

### Configure Project
```bash
# Set project name
railway variables set PROJECT_NAME=alpha-radar

# Set environment (optional)
railway variables set NODE_ENV=production
```

## 🚀 Deployment Commands

### Deploy to Railway
```bash
# Deploy current branch
railway up

# Deploy specific branch
railway up --branch main

# Deploy with detached mode (don't wait for completion)
railway up --detach
```

### Monitor Deployment
```bash
# View deployment logs
railway logs

# View recent logs
railway logs --lines 100

# Follow logs in real-time
railway logs --tail
```

## 🔧 Environment Variables

### Set Individual Variables
```bash
# General configuration
railway variables set API_SECRET_KEY=your-secret-key
railway variables set INSTANCE_ID=instance1
railway variables set INSTANCE_NAME=Conservative-High

# Engine configuration
railway variables set MIN_VOLUME_MULT=4.0
railway variables set MIN_VCI=2.0
railway variables set MIN_RSI_SHORT=70
railway variables set MIN_VWAP_DIST=6.0
railway variables set SCORE_THRESHOLD=75

# Trading configuration
railway variables set TRADING_MODE=paper
railway variables set LIVE_ENABLED=false
```

### Import from File
```bash
# Create a .env file with your variables
# Then import
railway variables import .env

# Or import from template
railway variables import env.instance1.template
```

### List Current Variables
```bash
railway variables
```

### Delete Variables
```bash
railway variables unset INSTANCE_ID
```

## 📊 Service Management

### List Services
```bash
railway services
```

### Restart Service
```bash
railway restart
```

### Delete Service
```bash
railway delete
```

## 🗄️ Database Management

### Create PostgreSQL Database
```bash
railway add postgresql
```

### Connect to Database
```bash
railway connect postgresql
```

### View Database Variables
```bash
railway variables | grep DATABASE
```

## 🎯 Multi-Instance Deployment

### Create 5 Separate Projects
```bash
# Project 1
cd C:\Users\ak\Documents\alpha-radar-remix-29-may
railway init --name alpha-radar-instance1
railway variables import env.instance1.template
railway up

# Project 2
cd C:\Users\ak\Documents\alpha-radar-remix-29-may
railway init --name alpha-radar-instance2
railway variables import env.instance2.template
railway up

# Repeat for instances 3, 4, 5
```

### Or Use Services within One Project
```bash
# Initialize main project
railway init --name alpha-radar-multi

# Add service for instance 1
railway add --service-name instance1
railway variables import env.instance1.template

# Add service for instance 2
railway add --service-name instance2
railway variables import env.instance2.template

# Repeat for instances 3, 4, 5
```

## 📈 Monitoring

### View Project Status
```bash
railway status
```

### View Resource Usage
```bash
railway metrics
```

### View Service URLs
```bash
railway domain
```

## 🔄 CI/CD Integration

### Automatic Deployment from GitHub
Railway automatically deploys when you push to GitHub if you've linked your repository.

### Manual Deployment
```bash
# Force deployment
railway up --force
```

## 🛠️ Troubleshooting

### Deployment Failed
```bash
# Check logs
railway logs

# Check build status
railway status

# Redeploy
railway up --force
```

### Database Connection Issues
```bash
# Verify database is running
railway services

# Check database variables
railway variables

# Recreate database
railway delete
railway add postgresql
```

### Environment Variable Issues
```bash
# List all variables
railway variables

# Redeploy after variable changes
railway up
```

## 💰 Cost Management

### View Current Usage
```bash
railway usage
```

### Set Budget Alerts
```bash
# This is done in Railway UI, not CLI
# Go to Settings → Billing → Budget Alerts
```

### Delete Unused Services
```bash
# List services
railway services

# Delete unused service
railway delete --service-name unused-service
```

## 🎯 Quick Start Script

### One-Command Deployment for Instance 1
```bash
# Navigate to project
cd C:\Users\ak\Documents\alpha-radar-remix-29-may

# Login (first time only)
railway login

# Initialize project
railway init --name alpha-radar-instance1

# Import environment variables
railway variables import env.instance1.template

# Deploy
railway up

# Monitor logs
railway logs --tail
```

### Batch Deployment Script
```bash
#!/bin/bash
# deploy-all-instances.sh

instances=("instance1" "instance2" "instance3" "instance4" "instance5")
templates=("env.instance1.template" "env.instance2.template" "env.instance3.template" "env.instance4.template" "env.instance5.template")

for i in "${!instances[@]}"; do
    echo "Deploying ${instances[$i]}..."
    railway init --name "alpha-radar-${instances[$i]}"
    railway variables import "${templates[$i]}"
    railway up
    echo "✅ ${instances[$i]} deployed"
done
```

## 📞 Support

- Railway CLI Documentation: https://docs.railway.app/reference/cli
- Railway Support: https://railway.app/support
- Issues: railway logs