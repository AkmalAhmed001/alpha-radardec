# Alpha Radar Core - Production Trading System

## Overview
Alpha Radar Core is a production-grade algorithmic trading system featuring advanced mathematical analysis, multi-strategy orchestration, and institutional-quality risk management.

## Project Structure
```
alpha-radar-core/
├── src/
│   ├── types/           # TypeScript type definitions
│   ├── lib/             # Core utility libraries
│   ├── math/            # Advanced mathematics & signal processing
│   ├── risk/            # Risk management system
│   ├── backtest/        # Event-driven backtesting engine
│   ├── engine/          # Strategy execution engines
│   ├── strategies/      # Trading strategy implementations
│   ├── orchestration/   # Multi-strategy orchestrator
│   └── config/          # Configuration files
├── tests/               # Comprehensive test suite
├── docs/                # Documentation
├── package.json
└── tsconfig.json
```

## Key Features

### 1. Advanced Mathematical Modules
- **Statistics**: Hurst Exponent, Mean Reversion Half-Life, ADF Test, Rolling Statistics
- **Signal Processing**: Kalman Filter, Super Smoother, Fisher Transform, Hilbert Transform, Wavelet Denoising

### 2. Risk Management System
- Value at Risk (VaR) - Historical & Parametric
- Conditional VaR (Expected Shortfall)
- Real-time Drawdown Monitoring
- Kelly Criterion Position Sizing
- Volatility-Adjusted Sizing
- Portfolio Correlation Analysis

### 3. Multi-Strategy Engine
- Regime-adaptive strategy selection
- Multi-timeframe analysis
- Signal confidence scoring
- Dynamic capital allocation

### 4. Event-Driven Backtester
- Realistic simulation with slippage and commissions
- Tick-level precision
- Integrated risk management
- Comprehensive performance analytics

### 5. Trading Strategies
- **Regime V2**: 6-state regime detection with smooth transitions
- **Engine V8 MTF**: Multi-timeframe regime strategy
- **Engine V8 Lite**: 3-Gate hierarchy system
- **Pump Rejection**: Anti-manipulation protection

## Quick Start

### Installation
```bash
npm install
```

### Run Tests
```bash
npm test
```

### Run Backtest
```bash
npx ts-node src/test_production.ts
```

## Architecture

### Core Components

1. **Mathematical Foundation** (`src/math/`)
   - Statistical analysis for market regime detection
   - Signal processing for noise reduction
   - Cycle detection and trend identification

2. **Risk Management** (`src/risk/`)
   - Pre-trade risk checks
   - Real-time position monitoring
   - Portfolio-level risk constraints

3. **Strategy Engine** (`src/engine/`)
   - Multi-strategy orchestration
   - Signal aggregation and filtering
   - Dynamic position sizing

4. **Backtesting** (`src/backtest/`)
   - Event-driven architecture
   - Realistic transaction cost modeling
   - Performance attribution

## Performance Metrics

The system tracks comprehensive performance metrics:
- Total Return & CAGR
- Sharpe Ratio & Sortino Ratio
- Maximum Drawdown
- Win Rate & Profit Factor
- Average Trade Duration
- Risk-Adjusted Returns

## Configuration

Edit `src/config/default.config.ts` to customize:
- Trading pairs
- Risk parameters
- Strategy weights
- Timeframe settings

## Testing

The test suite covers:
- Mathematical function validation
- Risk calculation accuracy
- Strategy logic verification
- Integration testing
- Edge case handling

Run all tests:
```bash
npm test
```

## Deployment

See deployment guides in `/docs` for:
- Railway deployment
- Docker containerization
- Environment configuration
- Monitoring setup

## License

Proprietary - All rights reserved

## Support

For issues and questions, refer to the documentation in `/docs`.
