# Strategy V8 MTF + Market Regime Detection

## Overview
Enhanced multi-timeframe strategy with adaptive market regime detection that dynamically adjusts entry thresholds, stop losses, and take-profit targets based on market conditions.

---

## Timeframe Hierarchy (When Each Is Used)

| Timeframe | Purpose | Indicator | Role in Logic |
|-----------|---------|-----------|---------------|
| **24h (Daily)** | Major Trend Bias | EMA(50) | **"The River"** - Determines LONG/SHORT bias. Price > EMA = LONG only, Price < EMA = SHORT only |
| **4h** | Momentum + Regime | RSI(14) + ADX/DI | **"The Current"** - Confirms momentum alignment AND detects market regime (trending/ranging) |
| **1h** | Structural Value | VWAP | **"Fair Value"** - Ensures buying above value (LONG) or selling below value (SHORT) |
| **15m** | Entry Trigger | Z-Score + RSI | **"The Splash"** - Precision entry on statistical extremes (mean reversion pullback) |

---

## Direction Logic Flow

### LONG Setup (All 4 gates must pass):
```
┌─────────────────────────────────────────────────────┐
│ GATE 0: REGIME ≠ RANGING_HIGH_VOL (avoid choppy)   │
├─────────────────────────────────────────────────────┤
│ GATE 1: 24h - Price > EMA(50) → TrendBias = LONG   │
├─────────────────────────────────────────────────────┤
│ GATE 2: 4h - RSI(14) > 45 (not bearish momentum)   │
├─────────────────────────────────────────────────────┤
│ GATE 3: 1h - Price > VWAP (above fair value)       │
├─────────────────────────────────────────────────────┤
│ GATE 4: 15m - Z-Score ≤ -1.5 AND RSI < 35          │
│         (oversold pullback in uptrend)             │
└─────────────────────────────────────────────────────┘
                    ↓
            EXECUTE BUY
```

### SHORT Setup (All 4 gates must pass):
```
┌─────────────────────────────────────────────────────┐
│ GATE 0: REGIME ≠ RANGING_HIGH_VOL (avoid choppy)   │
├─────────────────────────────────────────────────────┤
│ GATE 1: 24h - Price < EMA(50) → TrendBias = SHORT  │
├─────────────────────────────────────────────────────┤
│ GATE 2: 4h - RSI(14) < 55 (not bullish momentum)   │
├─────────────────────────────────────────────────────┤
│ GATE 3: 1h - Price < VWAP (below fair value)       │
├─────────────────────────────────────────────────────┤
│ GATE 4: 15m - Z-Score ≥ 1.5 AND RSI > 65           │
│         (overbought rally in downtrend)            │
└─────────────────────────────────────────────────────┘
                    ↓
            EXECUTE SELL
```

---

## Market Regime Detection (4h Timeframe)

### Calculation Method:
Uses **ADX (Average Directional Index)** + **ATR Ratio** to classify market state:

**Components:**
- **ADX**: Measures trend strength (0-100 scale)
- **DI+ / DI-**: Directional indicators for up/down pressure
- **ATR Ratio**: Current ATR / 20-period average ATR (volatility relative to recent history)

### Four Regime States:

| State | Condition | Characteristics | Strategy Action |
|-------|-----------|-----------------|-----------------|
| **TRENDING_UP** | ADX > 25 AND DI+ > DI- | Strong upward momentum | ✅ Trade LONGs, adjust parameters |
| **TRENDING_DOWN** | ADX > 25 AND DI- > DI+ | Strong downward momentum | ✅ Trade SHORTs, adjust parameters |
| **RANGING_LOW_VOL** | ADX < 20 AND ATR Ratio ≤ 1.2 | Quiet consolidation | ✅ Trade both, tighter params |
| **RANGING_HIGH_VOL** | ADX < 20 AND ATR Ratio > 1.2 | Choppy whipsaw action | ❌ **NO TRADES** (skip all signals) |

### Regime-Adaptive Parameters:

When **TRENDING** (UP or DOWN):
```javascript
zScoreThreshold *= 0.85   // Enter earlier (trend can stay extended)
stopLossMult    *= 1.25   // Wider stops (trend noise)
takeProfitRR    *= 1.4    // Let winners run (1.4x normal RR)
```

When **RANGING_LOW_VOL**:
```javascript
zScoreThreshold *= 1.1    // Wait for more extreme moves
stopLossMult    *= 0.85   // Tighter stops (quiet market)
takeProfitRR    *= 0.9    // Quick scalps (0.9x normal RR)
```

When **RANGING_HIGH_VOL**:
```javascript
// RETURN NULL - Skip all trades
// High volatility without direction = whipsaw risk
```

---

## Mathematical Components

### 1. Z-Score (Mean Reversion)
```
Z = (CurrentPrice - Mean(20)) / StdDev(20)
```
- **Purpose**: Statistical measure of how far price has deviated from its 20-period mean
- **Entry Trigger**: Z ≤ -1.5 (LONG) or Z ≥ 1.5 (SHORT)
- **Interpretation**: Price is 1.5+ standard deviations away = statistically overextended

### 2. ADX (Trend Strength)
```
TR = Max(High-Low, |High-PrevClose|, |Low-PrevClose|)
+DM = Max(0, High-PrevHigh)
-DM = Max(0, PrevLow-Low)

Smoothed with Wilder's 14-period method:
+DI = (+DM / TR) * 100
-DI = (-DM / TR) * 100
DX  = |+DI - -DI| / (+DI + -DI) * 100
ADX = DX (simplified smoothing)
```

### 3. ATR Ratio (Volatility Context)
```
ATR_Ratio = Current_ATR / Average_ATR(20)
```
- **> 1.2**: Volatility expanding (caution)
- **< 0.8**: Volatility contracting (calm)
- **~1.0**: Normal volatility

### 4. Risk Calculation (Regime-Adjusted)
```javascript
stopDistance = ATR(14) * stopMult  // stopMult adapts to regime

if (BUY) {
  stopLoss   = entry - stopDistance
  takeProfit = entry + (stopDistance * rrRatio)
} else {
  stopLoss   = entry + stopDistance
  takeProfit = entry - (stopDistance * rrRatio)
}
```

### 5. Confidence Score
```javascript
momentumFactor = (trendBias === 'LONG') 
  ? (H4_RSI - 50) 
  : (50 - H4_RSI)

baseConfidence = |Z-Score| * 25 + momentumFactor * 0.5
confidence     = Min(100, baseConfidence + regime.confidence * 20)
```
- Combines Z-Score extremity, momentum alignment, and regime clarity
- Capped at 100, minimum 10

---

## Key Advantages Over Previous Versions

1. **Avoids Choppy Markets**: RANGING_HIGH_VOL filter prevents whipsaw losses
2. **Adaptive to Conditions**: Parameters change based on regime (not one-size-fits-all)
3. **Mathematical Rigor**: Z-Score provides statistical edge vs arbitrary levels
4. **Multi-Timeframe Alignment**: All 4 timeframes must agree (reduces false signals)
5. **Fewer Gates Than V7**: Simplified from 10+ gates to 5 core checks (Gate 0-4)

---

## Example Signal Output

```json
{
  "symbol": "BTCUSDT",
  "type": "BUY",
  "entry": 67500,
  "stopLoss": 66800,
  "takeProfit": 69200,
  "confidence": 78,
  "strategy": "V8_MTF_REGIME",
  "timeframe": "15m",
  "reason": "Regime:TRENDING_UP(ADX:32), 24h:LONG, 4h RSI:58.3, 15m Z:-1.82"
}
```

---

## Usage in Engine

```typescript
import strategyV8 from './src/lib/strategies/engine_v8_mtf';

const signal = strategyV8.analyze('BTCUSDT', {
  '1d': dailyKlines,
  '4h': h4Klines,
  '1h': h1Klines,
  '15m': m15Klines
}, currentPrice);

if (signal) {
  // Execute trade with signal.entry, signal.stopLoss, signal.takeProfit
}
```
