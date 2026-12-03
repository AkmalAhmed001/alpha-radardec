# Strategy V8: Multi-Timeframe Direction & Statistical Math

## Overview
A clean, math-driven strategy using **4 timeframes** with only **4 logical gates**. No complex correlation matrices, no Kelly criterion, no adaptive regime switching.

---

## Timeframe Hierarchy (When Each Is Used)

| Timeframe | Purpose | What It Tells Us | Data Needed |
|-----------|---------|------------------|-------------|
| **24h (Daily)** | **Major Trend Bias** | "The River" - Which direction is the major flow? | 30 candles (~1 month) |
| **4h** | **Momentum Confirmation** | "The Current" - Is momentum aligned with the trend? | 50 candles (~8 days) |
| **1h** | **Structural Value** | "The Bridge" - Are we above/below fair value (VWAP)? | 100 candles (~4 days) |
| **15m** | **Entry Trigger** | "The Splash" - Statistical extreme for precision entry | 50 candles (~12 hours) |

---

## Direction Logic Flow

### LONG Setup
```
24h: Price > EMA(50)           → Trend is UP ✓
  ↓
4h:  RSI(14) > 45              → Momentum not bearish ✓
  ↓
1h:  Price > VWAP              → Trading above value ✓
  ↓
15m: Z-Score ≤ -1.5 AND RSI < 35 → Oversold pullback ✓
  ↓
ENTER LONG
```

### SHORT Setup
```
24h: Price < EMA(50)           → Trend is DOWN ✓
  ↓
4h:  RSI(14) < 55              → Momentum not bullish ✓
  ↓
1h:  Price < VWAP              → Trading below value ✓
  ↓
15m: Z-Score ≥ 1.5 AND RSI > 65 → Overbought rally ✓
  ↓
ENTER SHORT
```

---

## Mathematical Components

### 1. Z-Score (Statistical Mean Reversion)
**Formula:** `Z = (CurrentPrice - Mean) / StdDev`

- **Period:** 20 candles on 15m timeframe
- **Interpretation:**
  - `Z ≤ -1.5`: Price is 1.5+ std devs BELOW mean → Potential bounce
  - `Z ≥ 1.5`: Price is 1.5+ std devs ABOVE mean → Potential rejection
- **Why:** Captures overextended moves without arbitrary % thresholds

### 2. VWAP (Volume-Weighted Average Price)
**Formula:** `Σ(TypicalPrice × Volume) / Σ(Volume)`

- **Reset:** Daily (UTC midnight)
- **Usage:** 
  - Longs only if price > VWAP (buying strength)
  - Shorts only if price < VWAP (selling weakness)
- **Why:** Institutional benchmark for "fair value"

### 3. ATR Stop Loss (Volatility-Adjusted)
**Formula:** `StopDistance = ATR(14) × 2.0`

- **Long Stop:** `Entry - StopDistance`
- **Short Stop:** `Entry + StopDistance`
- **Take Profit:** `StopDistance × 2.0` (2:1 Reward/Risk)
- **Why:** Stops adapt to market volatility automatically

### 4. EMA Trend Filter
**Formula:** `EMA(50)` on daily candles

- **Long Bias:** Close > EMA
- **Short Bias:** Close < EMA
- **Why:** Simple, lagging but reliable trend indicator

---

## Configuration Parameters (Only 8 Total)

```typescript
{
  lookbackPeriods: {
    daily: 30,      // 30 days of history
    fourH: 50,      // ~8 days of 4h candles
    oneH: 100,      // ~4 days of 1h candles
    fifteenM: 50    // ~12 hours of 15m candles
  },
  thresholds: {
    dailyTrendEMA: 50,     // EMA period for daily trend
    rsiMomentumMin: 45,    // Min 4h RSI for longs
    rsiMomentumMax: 55,    // Max 4h RSI for shorts
    entryZScore: 1.5,      // Std devs for entry trigger
    stopLossATRMult: 2.0,  // ATR multiplier for stops
    takeProfitRR: 2.0      // Reward/Risk ratio
  }
}
```

---

## Confidence Scoring

**Formula:** 
```
Confidence = min(100, |Z-Score| × 30 + MomentumFactor)

Where:
- MomentumFactor = (4h RSI - 50) for LONGS
- MomentumFactor = (50 - 4h RSI) for SHORTS
```

**Example:**
- Z-Score = -2.0 (extreme oversold)
- 4h RSI = 52 (slight bullish momentum)
- Score = min(100, 2.0 × 30 + (52-50)) = min(100, 62) = **62%**

---

## Code Integration

### Required Data Structure
```typescript
const klines = {
  '1d': Candle[],   // Daily candles
  '4h': Candle[],   // 4-hour candles
  '1h': Candle[],   // 1-hour candles
  '15m': Candle[]   // 15-minute candles
};
```

### Usage Example
```typescript
import strategyV8 from './src/lib/strategies/engine_v8_mtf';

const signal = strategyV8.analyze(
  'BTCUSDT',
  klines,
  currentPrice
);

if (signal) {
  console.log(`Direction: ${signal.type}`);
  console.log(`Entry: ${signal.entry}`);
  console.log(`Stop: ${signal.stopLoss}`);
  console.log(`Target: ${signal.takeProfit}`);
  console.log(`Reason: ${signal.reason}`);
}
```

---

## Why This Works

1. **Multi-Timeframe Alignment**: All 4 timeframes must agree → Higher probability setups
2. **Statistical Entry**: Z-Score removes emotion, enters at mathematical extremes
3. **Volatility Stops**: ATR adjusts to market conditions automatically
4. **Simple Gates**: Only 4 checks, easy to debug and understand
5. **No Overfitting**: Generic parameters work across crypto assets

---

## Comparison to Previous Versions

| Feature | V7 Lite | V8 MTF |
|---------|---------|--------|
| Timeframes | 1 (15m) | 4 (24h, 4h, 1h, 15m) |
| Gates | 3 | 4 |
| Math Complexity | Basic | Z-Score + VWAP + ATR |
| Direction Logic | Single TF | Hierarchical MTF |
| Parameters | 8 | 8 |
| Lines of Code | 156 | 160 |

---

## Performance Notes

- **Win Rate Target:** 55-65% (trend-following + mean reversion)
- **Avg R:R:** 2:1 (fixed by design)
- **Trade Frequency:** Lower than V7 (requires MTF alignment)
- **Best Markets:** Trending crypto assets (BTC, ETH, SOL)
- **Weakness:** Choppy/sideways markets (all MTF strategies struggle)
