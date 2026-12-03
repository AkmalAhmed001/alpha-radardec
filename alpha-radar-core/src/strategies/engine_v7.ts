import { Kline, Signal, Ticker, PumpEvent, MarketRegime } from '../../types';
import { calculateRSI, calculateATR, calculateVWAP, calculateVolumeMultiplier, calculateVolatility, calculatePriceVolumeCorrelation } from '../indicators';

/**
 * ALPHA RADAR IGNITION v7.1 LITE — SIMPLIFIED STRATEGY MODULE
 * 
 * KEY CHANGES FROM v7.0:
 * - REMOVED: RSI divergence detection gate
 * - REMOVED: Volume profile Z-score analysis gate
 * - REMOVED: Correlation filter gate
 * - REMOVED: Kelly criterion complexity
 * - REMOVED: Volatility regime switching
 * - KEPT: Core VWAP mean reversion logic
 * - KEPT: Simple volume confirmation
 * - KEPT: Fixed ATR stops (2x)
 * - RESULT: Cleaner, faster execution with fewer rejection points
 */

export const CONFIG_V7_LITE = {
  MIN_VOLUME_MULT: 2.5,        // Lowered from 3.5
  MIN_RSI_SHORT: 60,           // Lowered from 65
  MIN_RSI_LONG: 40,            // Lowered from 35
  MIN_VWAP_DIST: 4.0,          // Lowered from 5.0
  SCORE_THRESHOLD: 55,         // Lowered from 70
  ATR_MULTIPLIER: 2.0,         // Fixed, no adaptive switching
  TP_RATIO: 3.0,               // Simple 1:3 risk/reward
  POSITION_SIZE: 0.5,          // Fixed position size
};

/**
 * Main Strategy Evaluation Function - v7.1 Lite (Simplified)
 */
export function evaluateSymbol_v7Lite(
  symbol: string,
  klines: Kline[],
  ticker?: Ticker,
  newsSignal?: string,
  rotationDays: number = 999,
  pumpEvent?: PumpEvent,
  marketTrend: 'up' | 'down' | 'neutral' = 'neutral',
  btc1h?: Kline[],
  context?: any
): Signal | null {
  if (klines.length < 50) return null;

  const closes = klines.map(k => k.close);
  const rsiValues = calculateRSI(closes, 14);
  const lastRSI = rsiValues[rsiValues.length - 1] || 50;
  const prevRSI = rsiValues[rsiValues.length - 2] || lastRSI;
  const rsiSlope = lastRSI - prevRSI;
  
  const atr = calculateATR(klines);
  const vwapArray = calculateVWAP(klines);
  const vwap = vwapArray[vwapArray.length - 1];
  const lastClose = klines[klines.length - 1].close;
  const vwapDist = vwap !== 0 ? ((lastClose - vwap) / vwap) * 100 : 0;
  
  const volMult = calculateVolumeMultiplier(klines);
  const tickerPctChange24h = ticker ? ticker.priceChangePercent : 0;

  // Do not emit a trade with invalid market data or a zero-risk stop.
  if (!Number.isFinite(lastClose) || lastClose <= 0 ||
      !Number.isFinite(vwap) || vwap <= 0 ||
      !Number.isFinite(atr) || atr <= 0 ||
      !Number.isFinite(volMult)) {
    return null;
  }

  // SIMPLE DIRECTION LOGIC
  let type: 'LONG' | 'SHORT' = 'SHORT';
  if (tickerPctChange24h < -30 && lastRSI < 45 && rsiSlope > 0) {
    type = 'LONG';
  }

  // MINIMAL VALIDATION GATES (Only 3 simple checks)
  let rejectReason = '';
  
  if (volMult < CONFIG_V7_LITE.MIN_VOLUME_MULT) rejectReason = 'LOW_VOLUME';
  else if (type === 'SHORT' && lastRSI < CONFIG_V7_LITE.MIN_RSI_SHORT) rejectReason = 'RSI_LOW';
  else if (Math.abs(vwapDist) < CONFIG_V7_LITE.MIN_VWAP_DIST) rejectReason = 'NEAR_VWAP';

  if (rejectReason) {
    return null;
  }

  // SIMPLE SCORING (Max 100)
  let totalScore = 0;
  
  // RSI Score (0-40 pts)
  if (type === 'SHORT') {
    if (lastRSI > 75) totalScore += 40;
    else if (lastRSI > 65) totalScore += 30;
    else if (lastRSI > 55) totalScore += 20;
  } else {
    if (lastRSI < 30) totalScore += 40;
    else if (lastRSI < 40) totalScore += 30;
    else if (lastRSI < 50) totalScore += 20;
  }

  // VWAP Distance Score (0-30 pts)
  if (Math.abs(vwapDist) > 12) totalScore += 30;
  else if (Math.abs(vwapDist) > 8) totalScore += 20;
  else if (Math.abs(vwapDist) > 4) totalScore += 10;

  // Volume Score (0-30 pts)
  if (volMult > 6.0) totalScore += 30;
  else if (volMult > 4.0) totalScore += 20;
  else if (volMult > 2.5) totalScore += 10;

  if (totalScore < CONFIG_V7_LITE.SCORE_THRESHOLD) {
    return null;
  }

  // SIMPLE RISK CALCULATION (Fixed ATR multiplier)
  // Risk levels must be on the correct side of the entry:
  // longs stop below entry / targets above; shorts stop above / targets below.
  const direction = type === 'SHORT' ? -1 : 1;
  const riskAmount = CONFIG_V7_LITE.ATR_MULTIPLIER * atr;
  const stopLoss = lastClose - direction * riskAmount;
  const tp1 = lastClose + direction * riskAmount * CONFIG_V7_LITE.TP_RATIO / 2.0;
  const tp2 = lastClose + direction * riskAmount * CONFIG_V7_LITE.TP_RATIO;
  const tp3 = lastClose + direction * riskAmount * CONFIG_V7_LITE.TP_RATIO * 1.5;

  // FIXED POSITION SIZE
  const positionSize = CONFIG_V7_LITE.POSITION_SIZE;

  return {
    id: `${symbol}-v7lite-${Date.now()}`,
    symbol,
    type,
    strategy_name: 'Alpha Radar Ignition v7.1 Lite',
    phase: 'reversion',
    score: totalScore,
    positionSize,
    price: lastClose,
    timestamp: Date.now(),
    vci: 0,
    indicators: {
      rsi: lastRSI,
      stoch_rsi: 0,
      bb_pos: 0.5,
      vwap_dist: vwapDist,
      vol_mult: volMult,
      candle_pct: tickerPctChange24h,
      price_vol_corr: 0,
      atr: atr,
      oi_velocity: 0,
      funding_rate: 0
    },
    risk: {
      stop_loss: stopLoss,
      tp1,
      tp2,
      tp3,
      dca_target: 0,
      time_stop_ms: 0,  // No time decay
      lowestPriceSinceEntry: lastClose,
      highestPriceSinceEntry: lastClose
    },
    strategy: "engine_ignition_v7_lite",
    entryQuality: totalScore,
    reason: `v7.1 Lite: ${type} | Score=${totalScore}% | RSI=${lastRSI.toFixed(0)} | VWAP=${vwapDist.toFixed(1)}% | Vol=${volMult.toFixed(1)}x`,
    risk_ok: true
  };
}
