/**
 * Strategy V8 Lite - 3-Gate Hierarchy with Regime Filter
 * 
 * Architecture:
 * GATE 1: REGIME (4h) - Must be trending (ADX > 20)
 * GATE 2: VALUE (1h) - Price must be at extreme relative to VWAP
 * GATE 3: TRIGGER (15m) - RSI/Z-Score reversal signal
 * 
 * Timeframes:
 * - 24h/4h: Trend Direction & Regime
 * - 1h: Value Zone (VWAP)
 * - 15m: Entry Trigger
 */

import { Candle, Signal, SignalType } from '../../types';
import { detectMarketRegime, isDirectionAllowed, MarketRegime } from './regime_v2';

interface V8LiteConfig {
  vwapDeviationThreshold: number; // e.g., 2.0 = 2 std devs from VWAP
  rsiOversold: number;            // e.g., 30
  rsiOverbought: number;          // e.g., 70
  zScoreThreshold: number;        // e.g., 1.5
  atrMultiplier: number;          // e.g., 2.0 for stops
}

const DEFAULT_CONFIG: V8LiteConfig = {
  vwapDeviationThreshold: 2.0,
  rsiOversold: 30,
  rsiOverbought: 70,
  zScoreThreshold: 1.5,
  atrMultiplier: 2.0,
};

/**
 * Calculate VWAP (Volume Weighted Average Price)
 * Resets daily, so we assume candles passed are within 24h or we calculate cumulative
 */
function calculateVWAP(candles: Candle[]): number {
  let cumulativePV = 0;
  let cumulativeV = 0;
  
  for (const candle of candles) {
    const typicalPrice = (candle.high + candle.low + candle.close) / 3;
    cumulativePV += typicalPrice * candle.volume;
    cumulativeV += candle.volume;
  }
  
  return cumulativeV === 0 ? 0 : cumulativePV / cumulativeV;
}

/**
 * Calculate Z-Score of current price relative to recent mean
 */
function calculateZScore(candles: Candle[], period: number = 20): number {
  if (candles.length < period) return 0;
  
  const recent = candles.slice(-period);
  const closes = recent.map(c => c.close);
  
  const mean = closes.reduce((a, b) => a + b, 0) / period;
  const variance = closes.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / period;
  const stdDev = Math.sqrt(variance);
  
  const currentPrice = candles[candles.length - 1].close;
  
  return stdDev === 0 ? 0 : (currentPrice - mean) / stdDev;
}

/**
 * Calculate RSI
 */
function calculateRSI(candles: Candle[], period: number = 14): number {
  if (candles.length < period + 1) return 50;
  
  let gains = 0;
  let losses = 0;
  
  for (let i = candles.length - period; i < candles.length; i++) {
    const change = candles[i].close - candles[i - 1].close;
    if (change > 0) gains += change;
    else losses -= change;
  }
  
  const avgGain = gains / period;
  const avgLoss = losses / period;
  
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - (100 / (1 + rs));
}

/**
 * Calculate ATR
 */
function calculateATR(candles: Candle[], period: number = 14): number {
  if (candles.length < period + 1) return 0;
  
  const trValues: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const high = candles[i].high;
    const low = candles[i].low;
    const prevClose = candles[i - 1].close;
    
    const tr = Math.max(
      high - low,
      Math.abs(high - prevClose),
      Math.abs(low - prevClose)
    );
    trValues.push(tr);
  }
  
  const recentTR = trValues.slice(-period);
  return recentTR.reduce((a, b) => a + b, 0) / period;
}

/**
 * Main Strategy Function - 3-Gate Hierarchy
 */
export function analyzeSignalV8Lite(
  candles24h: Candle[],
  candles4h: Candle[],
  candles1h: Candle[],
  candles15m: Candle[],
  config: V8LiteConfig = DEFAULT_CONFIG
): Signal | null {
  // ========================================
  // GATE 1: REGIME FILTER (4h)
  // ========================================
  const regimeData = detectMarketRegime(candles4h);
  
  // If high volatility ranging, NO TRADES allowed
  if (regimeData.regime === 'RANGING_HIGH_VOL') {
    return null;
  }
  
  // Determine trend direction from 6-state regime
  const trendDirection: 'LONG' | 'SHORT' | null = 
    regimeData.regime.includes('TRENDING_UP') ? 'LONG' :
    regimeData.regime.includes('TRENDING_DOWN') ? 'SHORT' : null;
  
  if (!trendDirection) return null; // No clear trend direction
  
  // ========================================
  // GATE 2: VALUE ZONE (1h)
  // ========================================
  const vwap = calculateVWAP(candles1h);
  const currentPrice = candles1h[candles1h.length - 1].close;
  
  // Calculate deviation from VWAP in percentage
  const vwapDeviation = vwap === 0 ? 0 : ((currentPrice - vwap) / vwap) * 100;
  
  // Check if we're at an extreme value zone
  let isValueZone = false;
  
  if (trendDirection === 'LONG') {
    // For longs, we want price BELOW VWAP (pullback in uptrend)
    // Negative deviation means price is below VWAP
    isValueZone = vwapDeviation < -config.vwapDeviationThreshold;
  } else {
    // For shorts, we want price ABOVE VWAP (rally in downtrend)
    // Positive deviation means price is above VWAP
    isValueZone = vwapDeviation > config.vwapDeviationThreshold;
  }
  
  if (!isValueZone) {
    return null; // Not at a good value entry point
  }
  
  // ========================================
  // GATE 3: TRIGGER (15m)
  // ========================================
  const rsi = calculateRSI(candles15m);
  const zScore = calculateZScore(candles15m);
  const atr = calculateATR(candles15m);
  
  let triggerConfirmed = false;
  let signalType: SignalType | null = null;
  
  if (trendDirection === 'LONG') {
    // Long trigger: RSI oversold OR Z-Score very negative (mean reversion)
    if (rsi < config.rsiOversold || zScore < -config.zScoreThreshold) {
      triggerConfirmed = true;
      signalType = 'LONG';
    }
  } else {
    // Short trigger: RSI overbought OR Z-Score very positive
    if (rsi > config.rsiOverbought || zScore > config.zScoreThreshold) {
      triggerConfirmed = true;
      signalType = 'SHORT';
    }
  }
  
  if (!triggerConfirmed || !signalType) {
    return null;
  }
  
  // ========================================
  // GENERATE SIGNAL
  // ========================================
  const entryPrice = currentPrice;
  const stopLossDistance = atr * config.atrMultiplier;
  const stopLoss = signalType === 'LONG' 
    ? entryPrice - stopLossDistance 
    : entryPrice + stopLossDistance;
    
  // Target 2R (risk-reward ratio of 2:1)
  const targetDistance = stopLossDistance * 2;
  const takeProfit = signalType === 'LONG'
    ? entryPrice + targetDistance
    : entryPrice - targetDistance;
  
  // Confidence score based on regime strength and trigger strength
  const regimeConfidence = regimeData.confidence;
  const triggerStrength = Math.min(Math.abs(zScore), 3) / 3; // Normalize to 0-1
  const confidence = Math.round((regimeConfidence * 0.6 + triggerStrength * 0.4) * 100);
  
  return {
    id: `v8lite-${Date.now()}`,
    type: signalType,
    price: entryPrice,
    stopLoss,
    takeProfit1: takeProfit,
    confidence,
    strategy: 'V8_LITE_MTF',
    timeframe: '15m',
    reason: `Regime: ${regimeData.regime} (ADX: ${regimeData.adx.toFixed(1)}), VWAP Dev: ${vwapDeviation.toFixed(2)}%, RSI: ${rsi.toFixed(1)}, Z: ${zScore.toFixed(2)}`,
    metadata: {
      regime: regimeData.regime,
      adx: regimeData.adx,
      vwap,
      vwapDeviation: vwapDeviation,
      rsi,
      zScore,
      atr,
      entry: entryPrice,
      stopLoss,
      takeProfit,
      confidence,
    },
    timestamp: Date.now(),
  } as any;
}
