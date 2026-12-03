/**
 * Market Regime Detection Module V3
 * Enhanced with 6-state regime classification, proper ADX calculation,
 * multi-timeframe confluence, adaptive thresholds, and SMOOTH TRANSITIONS.
 * 
 * KEY IMPROVEMENTS V3:
 * - Hysteresis bands to prevent rapid regime flipping
 * - Exponential smoothing on regime signals
 * - Transition state tracking for smoother changes
 * - Memory of previous regime to bias toward continuity
 * 
 * REGIME STATES:
 * - TRENDING_UP_LOW_VOL: Strong uptrend with calm volatility (ideal for longs)
 * - TRENDING_UP_HIGH_VOL: Strong uptrend with high volatility (wider stops needed)
 * - TRENDING_DOWN_LOW_VOL: Strong downtrend with calm volatility (ideal for shorts)
 * - TRENDING_DOWN_HIGH_VOL: Strong downtrend with high volatility (wider stops needed)
 * - RANGING_LOW_VOL: Consolidation with low volatility (mean reversion opportunities)
 * - RANGING_HIGH_VOL: Choppy whipsaw action (avoid trading)
 */

import { Candle, Kline } from '../../types';

export type MarketRegime = 
  | 'TRENDING_UP_LOW_VOL'
  | 'TRENDING_UP_HIGH_VOL'
  | 'TRENDING_DOWN_LOW_VOL'
  | 'TRENDING_DOWN_HIGH_VOL'
  | 'RANGING_LOW_VOL'
  | 'RANGING_HIGH_VOL';

export interface RegimeData {
  regime: MarketRegime;
  adx: number;
  diPlus: number;
  diMinus: number;
  atrRatio: number;
  confidence: number; // 0-1 score of regime clarity
  isTrending: boolean;
  isHighVol: boolean;
  trendDirection: 'UP' | 'DOWN' | 'NEUTRAL';
  smoothedAdx: number; // EMA-smoothed ADX for stability
  adxTrend: 'RISING' | 'FALLING' | 'FLAT'; // Direction of ADX change
}

export interface RegimeState {
  previousRegime: MarketRegime | null;
  adxHistory: number[]; // Last 5 ADX values for smoothing
  lastChangeBar: number; // Bar index of last regime change
  consecutiveBars: number; // Bars in current regime
}

export interface AdaptiveParams {
  zScoreThreshold: number;
  stopLossMult: number;
  takeProfitRR: number;
  rsiOversold: number;
  rsiOverbought: number;
  enabled: boolean;
}

/**
 * Calculate True Range
 */
function calculateTrueRange(high: number, low: number, prevClose: number): number {
  const hl = high - low;
  const hpc = Math.abs(high - prevClose);
  const lpc = Math.abs(low - prevClose);
  return Math.max(hl, hpc, lpc);
}

/**
 * Wilder's Smoothing - Proper implementation for ADX/DMI
 * Uses exponential smoothing with alpha = 1/period
 */
function wildersSmooth(values: number[], period: number): number[] {
  const result = Array<number>(values.length).fill(NaN);
  if (period <= 0 || values.length === 0) return result;
  let start = -1;
  for (let i = 0; i <= values.length - period; i++) {
    if (values.slice(i, i + period).every(Number.isFinite)) { start = i; break; }
  }
  if (start < 0) return result;
  let sum = 0;
  for (let i = start; i < start + period; i++) sum += values[i];
  result[start + period - 1] = sum / period;
  for (let i = start + period; i < values.length; i++) {
    if (Number.isFinite(values[i]) && Number.isFinite(result[i - 1])) {
      result[i] = (result[i - 1] * (period - 1) + values[i]) / period;
    }
  }
  return result;
}

/**
 * Exponential Moving Average for signal smoothing
 */
function calculateEMA(values: number[], period: number): number[] {
  const result = Array<number>(values.length).fill(NaN);
  if (period <= 0 || values.length === 0) return result;
  const start = values.findIndex(Number.isFinite);
  if (start < 0) return result;
  const seed = values.slice(start, start + period).filter(Number.isFinite);
  if (seed.length === 0) return result;
  let previous = seed.reduce((sum, value) => sum + value, 0) / seed.length;
  const seedIndex = start + seed.length - 1;
  result[seedIndex] = previous;
  const multiplier = 2 / (period + 1);
  for (let i = seedIndex + 1; i < values.length; i++) {
    if (Number.isFinite(values[i])) {
      previous = (values[i] - previous) * multiplier + previous;
      result[i] = previous;
    }
  }
  return result;
}

/**
 * Apply hysteresis to prevent rapid regime flipping
 * Requires stronger signal to change regime than to maintain it
 */
function applyHysteresis(
  rawRegime: MarketRegime,
  previousRegime: MarketRegime | null,
  adx: number,
  atrRatio: number
): MarketRegime {
  if (!previousRegime || previousRegime === rawRegime) {
    return rawRegime;
  }
  
  // Hysteresis bands: require ADX to move 5 points beyond threshold to change
  const hysteresisBuffer = 5;
  
  // If currently trending, require ADX to drop below 20 (not 25) to switch to ranging
  if (previousRegime.includes('TRENDING')) {
    if (rawRegime.includes('RANGING') && adx > 20) {
      return previousRegime; // Maintain trending state
    }
  }
  
  // If currently ranging, require ADX to rise above 30 (not 25) to switch to trending
  if (previousRegime.includes('RANGING')) {
    if (rawRegime.includes('TRENDING') && adx < 30) {
      return previousRegime; // Maintain ranging state
    }
  }
  
  // Volatility transitions: require larger ATR ratio change
  const volHysteresis = 0.15;
  if (previousRegime.includes('_LOW_VOL') && rawRegime.includes('_HIGH_VOL')) {
    if (atrRatio < 1.35) { // 1.2 + 0.15 buffer
      return previousRegime;
    }
  }
  if (previousRegime.includes('_HIGH_VOL') && rawRegime.includes('_LOW_VOL')) {
    if (atrRatio > 1.05) { // 1.2 - 0.15 buffer
      return previousRegime;
    }
  }
  
  return rawRegime;
}

/**
 * Calculate ADX trend direction (rising/falling/flat)
 */
function calculateAdxTrend(adxHistory: number[]): 'RISING' | 'FALLING' | 'FLAT' {
  if (adxHistory.length < 3) {
    return 'FLAT';
  }
  
  const recent = adxHistory.slice(-3);
  const slope = (recent[2] - recent[0]) / 2;
  
  if (slope > 1.5) return 'RISING';
  if (slope < -1.5) return 'FALLING';
  return 'FLAT';
}

/**
 * Calculate ATR for volatility assessment
 */
function calculateATR(candles: Candle[], period: number = 14): number[] {
  if (candles.length < period + 1) {
    return Array(candles.length).fill(0);
  }

  const trValues: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    trValues.push(calculateTrueRange(candles[i].high, candles[i].low, candles[i - 1].close));
  }

  // Keep the output aligned with candles while avoiding a NaN seed. The first
  // bar has no previous close, so seed it with the first valid true range.
  const firstTR = trValues[0] ?? 0;
  const smoothed = wildersSmooth([firstTR, ...trValues], period);
  return [0, ...smoothed.slice(1, candles.length)];
}

/**
 * Detect Market Regime based on 4h candles
 * Enhanced with proper ADX calculation, volatility classification,
 * and SMOOTH TRANSITIONS using hysteresis and EMA smoothing.
 * @param candles Array of 4h candles (minimum 50 recommended)
 * @param previousState Optional previous regime state for continuity
 * @returns RegimeData object with 6-state classification and smooth transitions
 */
export function detectMarketRegime(
  candles: Candle[], 
  previousState?: RegimeState
): RegimeData {
  if (candles.length < 50) {
    return { 
      regime: 'RANGING_HIGH_VOL', 
      adx: 0, 
      diPlus: 0, 
      diMinus: 0,
      atrRatio: 0,
      confidence: 0,
      isTrending: false,
      isHighVol: true,
      trendDirection: 'NEUTRAL',
      smoothedAdx: 0,
      adxTrend: 'FLAT'
    };
  }

  const adxPeriod = 14;
  const atrLookback = 20;
  
  const trValues: number[] = [];
  const plusDmValues: number[] = [];
  const minusDmValues: number[] = [];

  // Calculate DM and TR
  for (let i = 1; i < candles.length; i++) {
    const current = candles[i];
    const prev = candles[i - 1];
    
    const moveUp = current.high - prev.high;
    const moveDown = prev.low - current.low;
    
    let plusDm = 0;
    let minusDm = 0;
    
    if (moveUp > moveDown && moveUp > 0) {
      plusDm = moveUp;
    } else if (moveDown > moveUp && moveDown > 0) {
      minusDm = moveDown;
    }
    
    const tr = calculateTrueRange(current.high, current.low, prev.close);
    
    trValues.push(tr);
    plusDmValues.push(plusDm);
    minusDmValues.push(minusDm);
  }

  // Smooth values using Wilder's method
  const smoothedTR = wildersSmooth(trValues, adxPeriod);
  const smoothedPlusDM = wildersSmooth(plusDmValues, adxPeriod);
  const smoothedMinusDM = wildersSmooth(minusDmValues, adxPeriod);

  // Calculate DI+ and DI-
  const lastIdx = smoothedTR.length - 1;
  
  const avgTR = smoothedTR[lastIdx];
  const avgPlusDM = smoothedPlusDM[lastIdx];
  const avgMinusDM = smoothedMinusDM[lastIdx];

  const diPlus = avgTR === 0 ? 0 : (avgPlusDM / avgTR) * 100;
  const diMinus = avgTR === 0 ? 0 : (avgMinusDM / avgTR) * 100;
  
  // Calculate DX series and smooth to get ADX
  const dxSeries: number[] = [];
  for (let i = 0; i < smoothedTR.length; i++) {
    const tr = smoothedTR[i];
    const pDM = smoothedPlusDM[i];
    const mDM = smoothedMinusDM[i];
    
    const dP = tr === 0 ? 0 : (pDM / tr) * 100;
    const dM = tr === 0 ? 0 : (mDM / tr) * 100;
    
    const dxVal = (dP + dM) === 0 ? 0 : (Math.abs(dP - dM) / (dP + dM)) * 100;
    dxSeries.push(dxVal);
  }
  
  // Smooth DX to get ADX using Wilder's method
  const adxSeries = wildersSmooth(dxSeries, adxPeriod);
  const rawAdx = adxSeries[lastIdx];
  
  // Apply EMA smoothing to ADX for extra stability
  const smoothedAdxSeries = calculateEMA(adxSeries, 5);
  const smoothedAdx = smoothedAdxSeries[lastIdx] || rawAdx;
  
  // Build ADX history for trend calculation
  const adxHistory = previousState?.adxHistory 
    ? [...previousState.adxHistory.slice(-4), smoothedAdx]
    : [smoothedAdx];

  // Calculate ATR Ratio for volatility assessment
  const atrSeries = calculateATR(candles, adxPeriod);
  const recentATR = atrSeries.slice(-atrLookback).filter(v => !isNaN(v));
  const avgATR = recentATR.length > 0 
    ? recentATR.reduce((a, b) => a + b, 0) / recentATR.length 
    : atrSeries[lastIdx] || 0;
  const currentATR = atrSeries[lastIdx] || 0;
  const atrRatio = avgATR === 0 ? 1 : currentATR / avgATR;

  // Determine RAW regime before hysteresis
  let rawRegime: MarketRegime = 'RANGING_HIGH_VOL';
  let confidence = 0;
  let trendDirection: 'UP' | 'DOWN' | 'NEUTRAL' = 'NEUTRAL';
  
  const isHighVol = atrRatio > 1.2;
  const isLowVol = atrRatio <= 1.2;
  
  if (smoothedAdx > 25) {
    // Strong trend
    if (diPlus > diMinus) {
      trendDirection = 'UP';
      rawRegime = isHighVol ? 'TRENDING_UP_HIGH_VOL' : 'TRENDING_UP_LOW_VOL';
      confidence = Math.min((diPlus - diMinus) / 40, 1.0);
    } else {
      trendDirection = 'DOWN';
      rawRegime = isHighVol ? 'TRENDING_DOWN_HIGH_VOL' : 'TRENDING_DOWN_LOW_VOL';
      confidence = Math.min((diMinus - diPlus) / 40, 1.0);
    }
  } else if (smoothedAdx < 20) {
    // Ranging market
    trendDirection = 'NEUTRAL';
    rawRegime = isHighVol ? 'RANGING_HIGH_VOL' : 'RANGING_LOW_VOL';
    confidence = 1.0 - (smoothedAdx / 20);
  } else {
    // Transition zone (ADX 20-25)
    rawRegime = isHighVol ? 'RANGING_HIGH_VOL' : 'RANGING_LOW_VOL';
    confidence = 0.3;
  }

  // Apply hysteresis for smooth transitions
  const previousRegime = previousState?.previousRegime || null;
  const finalRegime = applyHysteresis(rawRegime, previousRegime, smoothedAdx, atrRatio);
  
  // Calculate ADX trend direction
  const adxTrend = calculateAdxTrend(adxHistory);
  
  // Boost confidence if regime hasn't changed recently
  const consecutiveBars = previousState && previousState.previousRegime === finalRegime
    ? previousState.consecutiveBars + 1
    : 1;
  const stabilityBonus = Math.min(0.1, consecutiveBars * 0.01);
  const adjustedConfidence = Math.min(1.0, confidence + stabilityBonus);

  return {
    regime: finalRegime,
    adx: rawAdx,
    smoothedAdx,
    diPlus,
    diMinus,
    atrRatio,
    confidence: adjustedConfidence,
    isTrending: finalRegime.includes('TRENDING'),
    isHighVol,
    trendDirection,
    adxTrend
  };
}

/**
 * Multi-Timeframe Regime Confluence with Smooth Transitions
 * Combines regime signals from multiple timeframes for higher confidence
 * @param candles4h 4h candles
 * @param candles1h 1h candles
 * @param previousState Optional previous state for continuity
 */
export function detectMTFRegimeConfluence(
  candles4h: Candle[],
  candles1h: Candle[],
  previousState?: RegimeState
): RegimeData & { confluenceScore: number; alignedTimeframes: number } {
  const regime4h = detectMarketRegime(candles4h, previousState);
  const regime1h = detectMarketRegime(candles1h);
  
  // Extract trend direction from 6-state regime
  const getTrendDir = (regime: MarketRegime): 'UP' | 'DOWN' | 'NEUTRAL' => {
    if (regime.includes('TRENDING_UP')) return 'UP';
    if (regime.includes('TRENDING_DOWN')) return 'DOWN';
    return 'NEUTRAL';
  };
  
  const trend4h = getTrendDir(regime4h.regime);
  const trend1h = getTrendDir(regime1h.regime);
  
  // Calculate confluence score
  let alignedTimeframes = 0;
  let confluenceScore = 0;
  
  if (trend4h !== 'NEUTRAL' && trend1h !== 'NEUTRAL') {
    if (trend4h === trend1h) {
      alignedTimeframes = 2;
      confluenceScore = 1.0;
    } else {
      alignedTimeframes = 0;
      confluenceScore = 0.3; // Conflicting signals
    }
  } else if (trend4h !== 'NEUTRAL' || trend1h !== 'NEUTRAL') {
    alignedTimeframes = 1;
    confluenceScore = 0.6; // One timeframe showing trend
  }
  
  // Weight towards 4h regime but factor in 1h confluence
  const combinedConfidence = (regime4h.confidence * 0.7 + regime1h.confidence * 0.3) * confluenceScore;
  
  // Use 4h regime as primary, but downgrade if 1h conflicts
  let finalRegime = regime4h.regime;
  if (confluenceScore < 0.5 && regime4h.isTrending) {
    // Downgrade trending to ranging if timeframes conflict
    finalRegime = regime4h.isHighVol ? 'RANGING_HIGH_VOL' : 'RANGING_LOW_VOL';
  }
  
  return {
    ...regime4h,
    regime: finalRegime,
    confidence: combinedConfidence,
    confluenceScore,
    alignedTimeframes
  };
}

/**
 * Initialize regime state tracker
 */
export function initializeRegimeState(): RegimeState {
  return {
    previousRegime: null,
    adxHistory: [],
    lastChangeBar: 0,
    consecutiveBars: 0
  };
}

/**
 * Update regime state after each calculation
 */
export function updateRegimeState(
  currentState: RegimeState,
  newRegime: MarketRegime,
  smoothedAdx: number,
  currentBar: number
): RegimeState {
  const newHistory = [...currentState.adxHistory.slice(-4), smoothedAdx];
  const regimeChanged = currentState.previousRegime !== newRegime;
  
  return {
    previousRegime: newRegime,
    adxHistory: newHistory,
    lastChangeBar: regimeChanged ? currentBar : currentState.lastChangeBar,
    consecutiveBars: regimeChanged ? 1 : currentState.consecutiveBars + 1
  };
}

/**
 * Get adaptive parameters based on regime state
 */
export function getAdaptiveParams(regime: MarketRegime, baseConfig: {
  zScoreThreshold?: number;
  stopLossMult?: number;
  takeProfitRR?: number;
  rsiOversold?: number;
  rsiOverbought?: number;
} = {}): AdaptiveParams {
  const base = {
    zScoreThreshold: baseConfig.zScoreThreshold || 1.5,
    stopLossMult: baseConfig.stopLossMult || 2.0,
    takeProfitRR: baseConfig.takeProfitRR || 2.0,
    rsiOversold: baseConfig.rsiOversold || 35,
    rsiOverbought: baseConfig.rsiOverbought || 65
  };
  
  switch (regime) {
    case 'TRENDING_UP_LOW_VOL':
    case 'TRENDING_DOWN_LOW_VOL':
      // Ideal trending conditions: enter earlier, let winners run
      return {
        zScoreThreshold: base.zScoreThreshold * 0.85,
        stopLossMult: base.stopLossMult * 1.0,
        takeProfitRR: base.takeProfitRR * 1.4,
        rsiOversold: 40,
        rsiOverbought: 60,
        enabled: true
      };
      
    case 'TRENDING_UP_HIGH_VOL':
    case 'TRENDING_DOWN_HIGH_VOL':
      // High vol trending: wider stops, earlier entry
      return {
        zScoreThreshold: base.zScoreThreshold * 0.85,
        stopLossMult: base.stopLossMult * 1.25,
        takeProfitRR: base.takeProfitRR * 1.4,
        rsiOversold: 40,
        rsiOverbought: 60,
        enabled: true
      };
      
    case 'RANGING_LOW_VOL':
      // Quiet consolidation: wait for extreme moves, quick scalps
      return {
        zScoreThreshold: base.zScoreThreshold * 1.15,
        stopLossMult: base.stopLossMult * 0.85,
        takeProfitRR: base.takeProfitRR * 0.9,
        rsiOversold: 30,
        rsiOverbought: 70,
        enabled: true
      };
      
    case 'RANGING_HIGH_VOL':
    default:
      // Choppy whipsaw: disable trading
      return {
        zScoreThreshold: base.zScoreThreshold * 2.0, // Effectively disable
        stopLossMult: base.stopLossMult,
        takeProfitRR: base.takeProfitRR,
        rsiOversold: base.rsiOversold,
        rsiOverbought: base.rsiOverbought,
        enabled: false
      };
  }
}

/**
 * Check if a trade direction aligns with the regime
 * Enhanced for 6-state regime system
 */
export function isDirectionAllowed(
  regime: MarketRegime, 
  direction: 'LONG' | 'SHORT',
  requireTrending: boolean = false
): boolean {
  // Never trade in high volatility ranging markets
  if (regime === 'RANGING_HIGH_VOL') return false;
  
  if (requireTrending) {
    // Only allow trades in trending regimes
    if (direction === 'LONG' && regime === 'TRENDING_UP_LOW_VOL') return true;
    if (direction === 'LONG' && regime === 'TRENDING_UP_HIGH_VOL') return true;
    if (direction === 'SHORT' && regime === 'TRENDING_DOWN_LOW_VOL') return true;
    if (direction === 'SHORT' && regime === 'TRENDING_DOWN_HIGH_VOL') return true;
    return false;
  }
  
  // Allow trades in trending or low-vol ranging
  if (direction === 'LONG' && regime.includes('TRENDING_UP')) return true;
  if (direction === 'SHORT' && regime.includes('TRENDING_DOWN')) return true;
  if (regime === 'RANGING_LOW_VOL') return true; // Allow both directions in quiet ranges
  
  return false;
}

/**
 * Calculate regime-aware position size multiplier
 * Returns 0.0 to 1.5 based on regime quality
 */
export function getPositionSizeMultiplier(regime: MarketRegime, confidence: number): number {
  if (regime === 'RANGING_HIGH_VOL') return 0.0; // No position
  
  const baseMultiplier = regime.includes('TRENDING') ? 1.0 : 0.5;
  const confidenceBonus = confidence * 0.5;
  
  return Math.min(1.5, baseMultiplier + confidenceBonus);
}

/**
 * Calculate dynamic stop loss distance based on regime and ATR
 */
export function calculateDynamicStopLoss(
  entryPrice: number,
  direction: 'LONG' | 'SHORT',
  atr: number,
  regime: MarketRegime,
  baseMult: number = 2.0
): number {
  const params = getAdaptiveParams(regime, { stopLossMult: baseMult });
  const stopDistance = atr * params.stopLossMult;
  
  if (direction === 'LONG') {
    return entryPrice - stopDistance;
  } else {
    return entryPrice + stopDistance;
  }
}

/**
 * Calculate dynamic take profit based on regime
 */
export function calculateDynamicTakeProfit(
  entryPrice: number,
  stopLoss: number,
  direction: 'LONG' | 'SHORT',
  regime: MarketRegime,
  baseRR: number = 2.0
): number {
  const params = getAdaptiveParams(regime, { takeProfitRR: baseRR });
  const risk = Math.abs(entryPrice - stopLoss);
  const reward = risk * params.takeProfitRR;
  
  if (direction === 'LONG') {
    return entryPrice + reward;
  } else {
    return entryPrice - reward;
  }
}
