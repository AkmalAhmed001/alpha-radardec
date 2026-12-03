import { 
  calculateBollingerBands, 
  calculateRSI, 
  calculateSMA, 
  calculateVWAP, 
  calculateStochRSI, 
  calculateVolumeMultiplier,
  calculateATR,
  calculateVolatility,
  calculateVCI,
  calculateCrossCorrelation,
  calculatePriceVolumeCorrelation
} from './indicators';
import { Kline, Signal, Ticker, PumpEvent, MarketRegime } from '../types';
import { analyzeSignalV8Lite } from './strategies/engine_v8_lite';

/**
 * ALPHA RADAR IGNITION v7.1 LITE — SIMPLIFIED SHORT HUNTER
 * 
 * CHANGES FROM v7.0 (REMOVED COMPLEXITY):
 * - REMOVED: Multi-timeframe RSI divergence detection
 * - REMOVED: Adaptive ATR multipliers (now fixed 2.0x)
 * - REMOVED: Volume profile Z-score analysis
 * - REMOVED: Kelly Criterion position sizing
 * - REMOVED: Trailing stop-loss mechanism
 * - REMOVED: Correlation filter
 * - REMOVED: Time-decay exit logic
 * - KEPT: Core VWAP mean reversion
 * - KEPT: Simple volume confirmation
 * - RESULT: Faster execution, fewer gates, more trades
 */

export function classifyPhase(klines: Kline[], ticker?: Ticker): string {
  if (klines.length < 20) return 'neutral';
  
  const last = klines[klines.length - 1];
  const prev = klines[klines.length - 2];
  const closes = klines.map(k => k.close);
  const sma20 = calculateSMA(closes, 20);
  const currentSMA = sma20[sma20.length - 1];
  
  const priceChange = ((last.close - prev.close) / prev.close) * 100;
  const volMult = calculateVolumeMultiplier(klines);

  if (volMult >= 5 && priceChange >= 5) return 'ignition';
  if (ticker && ticker.priceChangePercent >= 40) return 'distribution';
  if (last.close < currentSMA && priceChange < -5) return 'dump';
  if (last.close > currentSMA && priceChange > 0) return 'accumulation';
  
  return 'neutral';
}

function detectBullTrap(klines: Kline[]): boolean {
  if (klines.length < 3) return false;
  const last = klines[klines.length - 1];
  if (!last || typeof last.high !== 'number' || typeof last.low !== 'number') return false; 
  const prev = klines[klines.length - 2];
  const window = klines.slice(-20, -1).filter(k => k && typeof k.high === 'number');
  const maxHigh = Math.max(...window.filter(k => k && typeof k.high === 'number').map(k => k.high), 0);

  // Pattern: Price breaks higher, but rejects immediately
  const brokeHigh = last.high > maxHigh;
  const rejected = last.close < (last.high - (last.high - last.low) * 0.75);
  const volumeSpike = calculateVolumeMultiplier(klines) > 1.2;

  return brokeHigh && rejected && volumeSpike;
}

function calculateDistributionScore(klines: Kline[]): number {
  let score = 0;
  const last5 = klines.slice(-5);
  
  // 1. Increasing upper wicks
  const wicks = last5
    .filter(k => k && typeof k.high === 'number' && typeof k.low === 'number')
    .map(k => (k.high - Math.max(k.open, k.close)) / (k.high - k.low || 1));
  const avgWick = wicks.reduce((a, b) => a + b, 0) / wicks.length;
  if (avgWick > 0.4) score += 30;

  // 2. Decreasing volume on up candles
  const upCandles = last5.filter(k => k.close > k.open);
  if (upCandles.length >= 2) {
    const volTrend = upCandles[upCandles.length - 1].volume < upCandles[0].volume;
    if (volTrend) score += 40;
  }

  // 3. Lower high formation
  const lastK = klines[klines.length - 1];
  if (lastK && typeof lastK.high === 'number') {
    const highWithinLast10 = Math.max(...klines.slice(-20, -1).filter(k=>k && typeof k.high === 'number').map(k => k.high), 0);
    if (lastK.high < highWithinLast10) {
      score += 30;
    }
  }

  return score;
}

// =============================================================================
// CONFIGURATION PARAMETERS (tunable)
// =============================================================================
export const CONFIG = {
  MIN_VOLUME_MULT: 2.5,        // Lowered for v7.1 Lite (was 3.5)
  MIN_VCI: 1.5,                // Adjusted from 6.0 for realistic calculation results
  MIN_RSI_SHORT: 60,           // Lowered for v7.1 Lite (was 65)
  MIN_RSI_LONG: 40,            // Lowered for v7.1 Lite (was 35)
  MIN_VWAP_DIST: 4.0,          // Lowered for v7.1 Lite (was 5.0)
  SCORE_THRESHOLD: 55,         // Lowered for v7.1 Lite (was 70)
  ATR_MULT_SL: 2.0,
  ATR_MULT_TP1: 1.5,
  ATR_MULT_TP2: 3.0,
  ATR_MULT_TP3: 5.0,
  ASIA_PENALTY: 5,
  MID_PHASE_PENALTY: 5,
  EXTREME_SCORE_CAP: 98,
  MACRO_PENALTY_MAX: 15,       // Max penalty for macro conditions
  
  // V7.1 LITE - SIMPLIFIED PARAMETERS (no adaptive/kelly/correlation)
};

// =============================================================================
// V8 LITE MTF - 3-GATE HIERARCHY WITH REGIME FILTER
// =============================================================================
/**
 * Multi-timeframe strategy using 3-Gate architecture:
 * GATE 1: REGIME (4h) - ADX > 20, trending market only
 * GATE 2: VALUE (1h) - Price at VWAP extreme
 * GATE 3: TRIGGER (15m) - RSI/Z-Score reversal
 */
export function evaluateV8LiteMTF(
  symbol: string,
  klines15m: Kline[],
  klines1h: Kline[],
  klines4h: Kline[],
  klines24h: Kline[],
  ticker?: Ticker
): Signal | null {
  // Convert Kline to Candle format for V8 engine
  const convertToCandle = (k: Kline) => ({
    timestamp: k.time,
    open: k.open,
    high: k.high,
    low: k.low,
    close: k.close,
    volume: k.volume
  });

  const candles15m = klines15m.map(convertToCandle);
  const candles1h = klines1h.map(convertToCandle);
  const candles4h = klines4h.map(convertToCandle);
  const candles24h = klines24h.map(convertToCandle);

  // Run V8 Lite analysis
  const signal = analyzeSignalV8Lite(candles24h, candles4h, candles1h, candles15m);

  if (!signal) return null;

  // Convert V8 signal to engine Signal format (using metadata which contains all V8 fields)
  const meta = (signal as any).metadata || {};
  const confidence = (signal as any).confidence || 0;
  const price = signal.price;
  const stopLoss = meta.stopLoss || 0;
  const takeProfit = meta.takeProfit || 0;
  
  return {
    id: signal.id,
    symbol,
    type: signal.type,
    strategy_name: 'V8 Lite MTF',
    phase: 'entry',
    score: confidence,
    positionSize: confidence >= 80 ? 1.0 : confidence >= 60 ? 0.75 : 0.5,
    price: price,
    timestamp: signal.timestamp,
    vci: 0,
    indicators: {
      rsi: meta.rsi || 0,
      stoch_rsi: 0,
      bb_pos: 0.5,
      vwap_dist: meta.vwapDeviation || 0,
      vol_mult: 0,
      candle_pct: ticker?.priceChangePercent || 0,
      price_vol_corr: 0,
      atr: meta.atr || 0
    },
    risk: {
      stop_loss: stopLoss,
      tp1: takeProfit,
      tp2: takeProfit + (takeProfit - price) * 0.5,
      tp3: takeProfit + (takeProfit - price),
      time_stop_ms: 24 * 3600 * 1000,
      lowestPriceSinceEntry: price,
      highestPriceSinceEntry: price
    },
    strategy: "v8_lite_mtf",
    entryQuality: confidence,
    reason: signal.reason || '',
    risk_ok: true
  };
}

// Function to override config for parameterized backtesting
export function overrideConfig(customConfig: Partial<typeof CONFIG>): void {
  Object.assign(CONFIG, customConfig);
}

export function evaluateSymbol(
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
  const rsi = calculateRSI(closes, 14);
  const bb = calculateBollingerBands(closes, 20, 2);
  const volMult = calculateVolumeMultiplier(klines);
  const vci = calculateVCI(klines);
  const atr = calculateATR(klines);
  const vwapArray = calculateVWAP(klines); // Now daily-reset
  const vwap = vwapArray[vwapArray.length - 1];
  const priceVolCorr = calculatePriceVolumeCorrelation(klines, 20);
  
  const lastK = klines[klines.length - 1];
  const lastClose = lastK.close;
  const vwapDist = vwap !== 0 ? ((lastClose - vwap) / vwap) * 100 : 0;
  
  const lastRSI = rsi[rsi.length - 1];
  const prevRSI = rsi.length > 1 ? rsi[rsi.length - 2] : lastRSI;
  const rsiSlope = lastRSI - prevRSI;
  const tickerPctChange24h = ticker ? ticker.priceChangePercent : 0;
  
  // =============================================================================
  // PHASE CLASSIFICATION
  // =============================================================================
  const basePrice = klines[0].low;
  const moveFromBase = ((lastClose - basePrice) / basePrice) * 100;
  const combinedMove = Math.max(Math.abs(moveFromBase), Math.abs(tickerPctChange24h));
  
  let movePhase = 'EARLY';
  if (combinedMove > 80) movePhase = 'LATE';
  else if (combinedMove > 40) movePhase = 'MID';

  // =============================================================================
  // DIRECTION LOGIC — FIXED
  // =============================================================================
  // Always SHORT for pump exhaustion. Only go LONG on extreme dumps with reversal.
  let type: 'LONG' | 'SHORT' = 'SHORT';
  if (tickerPctChange24h < -40 && lastRSI < 35 && rsiSlope > 0) {
    type = 'LONG';
  }

  // =============================================================================
  // HARD VALIDATION LAYER
  // =============================================================================
  let rejectReason = '';
  
  const utcHour = new Date().getUTCHours();
  const isAsia = utcHour >= 0 && utcHour < 8;
  const isUS = utcHour >= 16 && utcHour <= 23;
  
  if (volMult < CONFIG.MIN_VOLUME_MULT) rejectReason = 'VOLUME_INSUFFICIENT';
  else if (type === 'SHORT' && lastRSI < CONFIG.MIN_RSI_SHORT) rejectReason = 'RSI_TOO_LOW_FOR_SHORT';
  else if (type === 'SHORT' && Math.abs(vwapDist) < CONFIG.MIN_VWAP_DIST) rejectReason = 'NEAR_VWAP_EQUILIBRIUM';
  else if (movePhase === 'EARLY' && type === 'SHORT') rejectReason = 'EARLY_PHASE_SHORT_REJECTED';
  
  // Liquidity trap check (kept but relaxed)
  const window = klines.slice(-20, -1);
  const localHighs = window.map(k => k.high);
  const equalHighs = Math.abs(lastK.high - Math.max(...localHighs)) / lastK.high < 0.001;
  const compression = Math.abs(lastK.high - lastK.low) < (atr * 0.8);
  const highTrapProb = equalHighs && compression;
  if (highTrapProb) rejectReason = 'LIQUIDITY_TRAP_PROXIMITY';

  if (rejectReason) {
    if (vci >= 3 || volMult >= 2) {
      console.log(`[AUDIT ENGINE v6.0] ${symbol} REJECTED [VALIDATION_FAIL]: ${rejectReason} | ` +
        `Phase: ${movePhase}, RSI: ${lastRSI.toFixed(1)}, VWAPDist: ${vwapDist.toFixed(1)}%`);
    }
    return null;
  }

  // =============================================================================
  // SCORING ENGINE — REBALANCED
  // =============================================================================
  let totalScore = 0;
  
  // 1. RSI Imbalance (0-35 pts) — rebalanced to favor advantage over activity
  if (type === 'SHORT') {
    if (lastRSI > 80) totalScore += 35;
    else if (lastRSI > 75) totalScore += 30;
    else if (lastRSI > 70) totalScore += 25;
    else if (lastRSI > 65) totalScore += 15;
  } else {
    if (lastRSI < 25) totalScore += 35;
    else if (lastRSI < 30) totalScore += 25;
    else if (lastRSI < 35) totalScore += 15;
  }

  // 2. VWAP Distance (0-25 pts)
  if (Math.abs(vwapDist) > 15) totalScore += 25;
  else if (Math.abs(vwapDist) > 10) totalScore += 20;
  else if (Math.abs(vwapDist) > 7) totalScore += 15;
  else if (Math.abs(vwapDist) > 5) totalScore += 10;

  // 3. VCI & Volume Confirmation (0-20 pts)
  if (vci >= 10 || volMult > 8.0) totalScore += 20;
  else if (vci >= 5 || volMult > 5.0) totalScore += 15;
  else if (vci >= CONFIG.MIN_VCI || Math.min(volMult, 20) > CONFIG.MIN_VOLUME_MULT) totalScore += 10;

  // 3.5 Price-Volume Correlation (0-15 pts) — directional soundness
  if (type === 'SHORT') {
    // For shorts: negative correlation (price down, volume up) is good
    if (priceVolCorr < -0.5) totalScore += 15;
    else if (priceVolCorr < -0.3) totalScore += 10;
    else if (priceVolCorr < 0) totalScore += 5;
  } else {
    // For longs: positive correlation (price up, volume up) is good
    if (priceVolCorr > 0.5) totalScore += 15;
    else if (priceVolCorr > 0.3) totalScore += 10;
    else if (priceVolCorr > 0) totalScore += 5;
  }

  // 4. Momentum Quality (0-20 pts) — reward deceleration, not just level
  if (type === 'SHORT') {
    if (rsiSlope < -2) totalScore += 20;      // Strong deceleration
    else if (rsiSlope < -0.5) totalScore += 15;
    else if (rsiSlope < 0) totalScore += 10;  // Any deceleration
  } else {
    if (rsiSlope > 2) totalScore += 20;
    else if (rsiSlope > 0.5) totalScore += 15;
    else if (rsiSlope > 0) totalScore += 10;
  }

  // 5. Contextual Penalties (REDUCED)
  if (isAsia) totalScore -= CONFIG.ASIA_PENALTY;
  if (movePhase === 'MID') totalScore -= CONFIG.MID_PHASE_PENALTY;
  
  // Macro penalty (BTC trend misalignment)
  let macroPenalty = 0;
  if (marketTrend === 'up' && tickerPctChange24h > 35) macroPenalty = 10;
  if (marketTrend === 'down' && tickerPctChange24h < -35) macroPenalty = 10;
  totalScore -= Math.min(macroPenalty, CONFIG.MACRO_PENALTY_MAX);

  // Extreme score cap (prevents overconfidence without punishing excellence)
  if (totalScore >= CONFIG.EXTREME_SCORE_CAP) {
    totalScore = CONFIG.EXTREME_SCORE_CAP;
  }

  if (totalScore < CONFIG.SCORE_THRESHOLD) {
    if (vci >= 4 || volMult >= 2.5) {
      console.log(`[AUDIT ENGINE v6.0] ${symbol} REJECTED [SCORE_FAIL]: ${totalScore}/${CONFIG.SCORE_THRESHOLD} | ` +
        `Phase: ${movePhase}, BaseScore: ${totalScore}, MoveDist: ${moveFromBase.toFixed(1)}%`);
    }
    return null;
  }

  // =============================================================================
  // EXECUTION — FIXED RISK STRUCTURE
  // =============================================================================
  const lastLower = bb.lower[bb.lower.length - 1];
  const lastUpper = bb.upper[bb.upper.length - 1];
  const bbRange = lastUpper - lastLower;
  const bbPos = bbRange !== 0 ? (lastClose - lastLower) / bbRange : 0.5;

  const multiplier = type === 'SHORT' ? -1 : 1;
  const riskAmount = CONFIG.ATR_MULT_SL * atr;
  
  const stopLoss = lastClose + (multiplier * riskAmount);
  const tp1 = lastClose + (multiplier * riskAmount * CONFIG.ATR_MULT_TP1 / 2.0);
  const tp2 = lastClose + (multiplier * riskAmount * CONFIG.ATR_MULT_TP2 / 2.0);
  const tp3 = lastClose + (multiplier * riskAmount * CONFIG.ATR_MULT_TP3 / 2.0);

  // Adaptive Positioning
  let positionSize = 0.5;
  if (totalScore >= 95) positionSize = 1.0;
  else if (totalScore >= 85) positionSize = 0.75;
  else if (totalScore >= 75) positionSize = 0.6;

  console.log(`[ENGINE v6.0] Executed ${symbol}: Score=${totalScore}, Phase=${movePhase}, Type=${type}, Size=${positionSize}, Session=${isUS ? 'US' : isAsia ? 'ASIA' : 'EU'}`);

  return {
    id: `${symbol}-${Date.now()}`,
    symbol,
    type,
    strategy_name: 'Alpha Radar Ignition',
    phase: movePhase.toLowerCase(),
    score: totalScore,
    positionSize,
    price: lastClose,
    timestamp: Date.now(),
    vci: vci,
    indicators: {
      rsi: lastRSI,
      stoch_rsi: 0,
      bb_pos: bbPos,
      vwap_dist: vwapDist,
      vol_mult: volMult,
      candle_pct: tickerPctChange24h,
      price_vol_corr: priceVolCorr,
      atr: atr
    },
    risk: { 
      stop_loss: stopLoss, 
      tp1, 
      tp2, 
      tp3,
      time_stop_ms: 48 * 3600 * 1000, 
      lowestPriceSinceEntry: lastClose,
      highestPriceSinceEntry: lastClose
    },
    strategy: "engine_2_ignition_v6",
    entryQuality: totalScore,
    reason: `Confidence: ${totalScore}/100, Phase: ${movePhase}, Vol: ${volMult.toFixed(1)}x, VWAP: ${vwapDist.toFixed(1)}%`,
    risk_ok: true
  };
}
