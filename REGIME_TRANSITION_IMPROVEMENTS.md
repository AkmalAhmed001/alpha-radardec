# Regime Detection V4 - Transition Smoothness & Definition Improvements

## Overview
Version 4 introduces **ultra-smooth regime transitions** through probabilistic modeling, adaptive hysteresis, and momentum decay tracking. This eliminates the rapid regime flipping that can cause whipsaw trading signals.

---

## 📊 Regime Definitions (6-State System)

### 1. TRENDING_UP_LOW_VOL ⭐ (Ideal Long Environment)
- **Criteria**: ADX > 25, DI+ > DI-, ATR Ratio ≤ 1.2
- **Characteristics**: 
  - Steady directional movement with low noise
  - Predictable price action, minimal slippage
  - High win rate for trend-following entries
- **Strategy Adjustments**:
  - Entry: Earlier (z-score × 0.85)
  - Stop Loss: Normal (× 1.0)
  - Take Profit: Extended (RR × 1.4 = ~2.8:1)
  - RSI Bands: 40/60 (tighter for trends)
  - Position Size: 1.2× base (up to 1.5× with high confidence)

### 2. TRENDING_UP_HIGH_VOL (Aggressive Long Environment)
- **Criteria**: ADX > 25, DI+ > DI-, ATR Ratio > 1.2
- **Characteristics**:
  - Strong uptrend with large candles
  - Higher slippage risk, potential gap-ups
  - Good for trends but requires wider stops
- **Strategy Adjustments**:
  - Entry: Earlier (z-score × 0.85)
  - Stop Loss: Wider (× 1.25) to avoid noise
  - Take Profit: Extended (RR × 1.4)
  - RSI Bands: 40/60
  - Position Size: 0.9× base (reduced for vol control)

### 3. TRENDING_DOWN_LOW_VOL ⭐ (Ideal Short Environment)
- **Criteria**: ADX > 25, DI- > DI+, ATR Ratio ≤ 1.2
- **Characteristics**:
  - Steady decline with predictable movements
  - Low noise, clean breakdowns
- **Strategy Adjustments**: Same as TRENDING_UP_LOW_VOL (mirrored)
- **Position Size**: 1.2× base

### 4. TRENDING_DOWN_HIGH_VOL (Aggressive Short Environment)
- **Criteria**: ADX > 25, DI- > DI+, ATR Ratio > 1.2
- **Characteristics**:
  - Sharp declines, potential gap-downs
  - Higher volatility requires caution
- **Strategy Adjustments**: Same as TRENDING_UP_HIGH_VOL (mirrored)
- **Position Size**: 0.9× base

### 5. RANGING_LOW_VOL (Mean Reversion Environment)
- **Criteria**: ADX < 20, ATR Ratio ≤ 1.2
- **Characteristics**:
  - Tight consolidation, low breakout success
  - Price oscillates between support/resistance
  - Ideal for counter-trend scalps
- **Strategy Adjustments**:
  - Entry: Wait for extremes (z-score × 1.15)
  - Stop Loss: Tighter (× 0.85)
  - Take Profit: Quick (RR × 0.9 = ~1.8:1)
  - RSI Bands: 30/70 (wider for ranges)
  - Position Size: 0.5× base

### 6. RANGING_HIGH_VOL ❌ (No-Trade Zone)
- **Criteria**: ADX < 20 OR transition zone, ATR Ratio > 1.2
- **Characteristics**:
  - Choppy whipsaws, false breakouts
  - High noise-to-signal ratio
  - Capital preservation mode
- **Strategy Adjustments**:
  - **TRADING DISABLED** (z-score × 2.0)
  - Position Size: 0.0× (no positions)

---

## 🔄 Transition Smoothness Enhancements (V4)

### 1. **Probabilistic Regime Classification**
Instead of hard binary classification, V4 calculates a **probability distribution** across all 6 regimes:

```typescript
regimeProbability: {
  TRENDING_UP_LOW_VOL: 0.45,
  TRENDING_UP_HIGH_VOL: 0.25,
  TRENDING_DOWN_LOW_VOL: 0.05,
  TRENDING_DOWN_HIGH_VOL: 0.05,
  RANGING_LOW_VOL: 0.15,
  RANGING_HIGH_VOL: 0.05
}
```

**Benefits**:
- Detects early signs of regime change before hard threshold breach
- Allows gradual position sizing adjustments
- Provides uncertainty metric for risk management

### 2. **Momentum Decay Tracking**
Measures how quickly the current regime is losing strength:

```typescript
momentumDecay: -0.6 // Negative = weakening, Positive = strengthening
```

**Calculation**:
- ADX slope over last 3 bars (normalized to -1 to +1)
- ATR ratio slope over last 3 bars (normalized)
- Combined average indicates regime health

**Usage**:
- `momentumDecay < -0.5`: Triggers "IMMINENT" transition warning
- Reduces position size proactively before regime actually changes
- Allows earlier exit from deteriorating setups

### 3. **Adaptive Hysteresis Bands**
Hysteresis thresholds now **adapt to market conditions**:

| Condition | ADX Down Threshold | ADX Up Threshold | Vol Buffer |
|-----------|-------------------|------------------|------------|
| High Vol (ATR > 1.5) | 18 | 32 | 0.20 |
| Normal | 20 | 30 | 0.15 |
| Low Vol (ATR < 0.8) | 22 | 28 | 0.10 |
| ADX Rising | -2 adjustment | - | - |
| ADX Falling | - | +2 adjustment | - |

**Example**:
- In high volatility: Requires ADX to drop to **18** (not 20) to exit trending
- In low volatility: Requires ADX to rise to **28** (not 30) to enter trending
- Prevents whipsaw during noisy periods while remaining responsive in calm markets

### 4. **Time-Weighted Regime Memory**
Uses exponential decay to remember past regimes:

```typescript
timeWeightedRegime: {
  TRENDING_UP_LOW_VOL: 3.2,  // Recent weight
  RANGING_LOW_VOL: 0.8,      // Older weight (decayed)
  ...
}
```

**Mechanism**:
- Each bar, existing weights decay by 10% (factor = 0.9)
- Current regime gets +1.0 weight added
- Provides continuity bias toward recent regimes

**Benefit**: Prevents rapid flipping when market hovers near threshold boundaries

### 5. **Three-Tier Transition Warning System**

| Warning Level | Trigger Conditions | Action |
|--------------|-------------------|---------|
| **STABLE** | High confidence, positive momentum, max probability > 0.6 | Normal trading |
| **POSSIBLE** | Another regime gaining probability (+0.2), or moderate negative momentum | Reduce size 15%, tighten stops |
| **IMMINENT** | Momentum decay < -0.5, or regime just changed | Reduce size 30%, prepare to flatten |

**Early Warning Score** (0-100):
```typescript
score = (1 - confidence) × 30           // Low confidence
      + |momentumDecay| × 30            // Negative momentum
      + transitionWarning bonus         // 0/12/25 points
      + (1 - maxProbability) × 15       // Uncertainty
```

- **Score > 70**: High risk of regime change within 1-2 bars
- **Score 40-70**: Moderate risk, monitor closely
- **Score < 40**: Stable regime, trade normally

---

## 📈 Comparison: V3 vs V4 Transition Behavior

### Scenario: Trend Weakening to Range

**V3 Behavior**:
```
Bar 100: ADX=26, TRENDING_UP → Trading full size
Bar 101: ADX=24, RANGING → SUDDEN switch, stop trading
Bar 102: ADX=25, TRENDING_UP → SUDDEN switch back, resume trading
Bar 103: ADX=23, RANGING → SUDDEN switch again
```
**Result**: 4 regime changes in 4 bars = whipsaw losses

**V4 Behavior**:
```
Bar 100: ADX=26, TRENDING_UP, momentum=+0.2, warning=STABLE → 100% size
Bar 101: ADX=24, TRENDING_UP, momentum=-0.3, warning=POSSIBLE → 75% size (proactive reduction)
Bar 102: ADX=23, TRENDING_UP, momentum=-0.6, warning=IMMINENT → 50% size (further reduction)
Bar 103: ADX=22, RANGING_LOW, momentum=-0.4, warning=IMMINENT → 40% size (gradual transition)
```
**Result**: Smooth transition, reduced exposure during uncertainty, no whipsaw

---

## 🔧 Implementation Details

### Key Functions

#### `calculateRegimeProbabilities()`
Returns probability distribution across all 6 regimes based on:
- ADX level (trending vs ranging probability)
- DI+ vs DI- differential (directional probability)
- ATR ratio (volatility probability)
- Continuity bias (+15% to previous regime)

#### `calculateMomentumDecay()`
```typescript
adxMomentum = (ADX[2] - ADX[0]) / 20    // Normalize to -1 to +1
atrMomentum = (ATR[2] - ATR[0]) / 0.6   // Normalize to -1 to +1
momentumDecay = (adxMomentum + atrMomentum) / 2
```

#### `calculateAdaptiveHysteresis()`
Dynamically adjusts thresholds based on:
- Current ATR ratio (volatility regime)
- ADX trend direction (strengthening/weakening)

#### `getRegimeChangeWarningScore()`
Composite score combining:
1. Confidence level (30% weight)
2. Momentum decay (30% weight)
3. Transition warning state (25% weight)
4. Probabilistic uncertainty (15% weight)

---

## 🎯 Usage Examples

### Example 1: Check Regime Stability Before Entry
```typescript
const regimeData = detectMarketRegime(candles4h, previousState);
const warningScore = getRegimeChangeWarningScore(regimeData);

if (warningScore > 60) {
  // High risk of regime change - skip entry or reduce size
  positionSize = baseSize * 0.5;
} else if (regimeData.regime === 'RANGING_HIGH_VOL') {
  // No-trade zone
  positionSize = 0;
} else {
  // Normal trading
  positionSize = getPositionSizeMultiplier(
    regimeData.regime, 
    regimeData.confidence,
    regimeData.transitionWarning
  );
}
```

### Example 2: Adaptive Parameter Selection
```typescript
const params = getAdaptiveParams(regimeData.regime, {
  zScoreThreshold: 1.5,
  stopLossMult: 2.0,
  takeProfitRR: 2.0
});

// Use params.zScoreThreshold for entry signal
// Use params.stopLossMult for stop calculation
// Use params.takeProfitRR for target calculation
// Use params.positionSizeMult for sizing
```

### Example 3: Multi-Timeframe Confluence
```typescript
const mtfRegime = detectMTFRegimeConfluence(candles4h, candles1h, previousState);

if (mtfRegime.confluenceScore >= 1.0) {
  // Both timeframes aligned - highest confidence
  confidenceMultiplier = 1.2;
} else if (mtfRegime.confluenceScore < 0.5) {
  // Timeframes conflict - reduce confidence
  confidenceMultiplier = 0.6;
}
```

---

## 📋 State Management

### RegimeState Structure (V4 Enhanced)
```typescript
{
  previousRegime: MarketRegime | null,
  adxHistory: number[],          // Last 5 ADX values
  atrRatioHistory: number[],     // Last 5 ATR ratios
  regimeHistory: MarketRegime[], // Last 10 regimes for pattern detection
  lastChangeBar: number,
  consecutiveBars: number,
  transitionCount: number,       // Total changes (for adaptive hysteresis tuning)
  timeWeightedRegime: Record<MarketRegime, number> // Exponential decay memory
}
```

### Update Cycle
```typescript
// Initialize once
let state = initializeRegimeState();

// On each new candle
const regimeData = detectMarketRegime(candles, state);
state = updateRegimeState(
  state, 
  regimeData.regime, 
  regimeData.smoothedAdx,
  regimeData.atrRatio,
  currentBarIndex
);
```

---

## 🎛️ Tuning Parameters

### Adjustable Constants
| Parameter | Default | Description | Adjustment Guidance |
|-----------|---------|-------------|---------------------|
| `ADX_TREND_THRESHOLD` | 25 | ADX level for trending | Increase for fewer trend signals |
| `ADX_RANGE_THRESHOLD` | 20 | ADX level for ranging | Decrease for more range signals |
| `ATR_VOL_RATIO` | 1.2 | ATR ratio for high vol | Increase to allow more vol before disabling |
| `HYSTERESIS_BASE` | 5 | Base ADX buffer | Increase to reduce flipping |
| `CONTINUITY_BIAS` | 0.15 | Probability bonus | Increase for more stability |
| `DECAY_FACTOR` | 0.9 | Memory decay rate | Lower = faster forgetting |

### Recommended Backtest Scenarios
1. **High Frequency**: Reduce hysteresis, tighten bands
2. **Trend Following**: Increase ADX threshold, widen hysteresis
3. **Mean Reversion**: Focus on RANGING_LOW_VOL, reduce transition penalties
4. **Multi-Asset**: Calibrate ATR ratio per asset class

---

## ✅ Testing Checklist

- [ ] Verify no regime flips in stable trending markets (ADX > 30 for 10+ bars)
- [ ] Confirm smooth transition during ADX 20-25 zone
- [ ] Test position sizing reduces during "IMMINENT" warnings
- [ ] Validate MTF confluence improves win rate
- [ ] Measure reduction in whipsaw trades vs V3
- [ ] Backtest across different asset classes (crypto, forex, equities)
- [ ] Stress test during high volatility events (earnings, FOMC, etc.)

---

## 📚 Related Files
- `/workspace/src/lib/strategies/regime_v1.ts` - Previous version (V3)
- `/workspace/src/lib/strategies/regime_v2.ts` - New version (V4) with smooth transitions
- `/workspace/src/lib/strategies/engine_v8_mtf.ts` - Strategy engine using regime data
- `/workspace/src/lib/strategies/engine_v8_lite.ts` - Lightweight strategy variant

---

## 🔮 Future Enhancements (V5 Roadmap)
1. **Machine Learning Classifier**: Train model to predict regime changes
2. **Volume Confirmation**: Add volume profile to regime definition
3. **Correlation-Based Regimes**: Detect market-wide regime shifts
4. **Auto-Calibration**: Self-adjusting thresholds based on recent performance
5. **Regime Duration Prediction**: Estimate expected bars until next transition
