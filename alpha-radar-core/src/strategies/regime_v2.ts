/**
 * Market Regime Detection Module V4
 * ENHANCED TRANSITION SMOOTHNESS & REGIME DEFINITIONS
 * 
 * NEW IN V4:
 * - Momentum decay weighting for gradual transitions
 * - Regime probability distribution instead of hard classification
 * - Adaptive hysteresis based on market volatility
 * - Time-decay memory for smoother state changes
 * - Early warning signals for impending regime shifts
 * 
 * REGIME DEFINITIONS (6-state):
 * 
 * TRENDING_UP_LOW_VOL (Ideal Long Environment):
 *   - ADX > 25, DI+ > DI-, ATR ratio ≤ 1.2
 *   - Characteristics: Steady directional movement, low noise
 *   - Strategy: Earlier entries, normal stops, extended targets (RR 1:2.8)
 *   - Position Size: 1.0-1.5x base
 * 
 * TRENDING_UP_HIGH_VOL (Aggressive Long Environment):
 *   - ADX > 25, DI+ > DI-, ATR ratio > 1.2
 *   - Characteristics: Strong trend with large candles, higher slippage risk
 *   - Strategy: Earlier entries, wider stops (1.25x), extended targets
 *   - Position Size: 0.8-1.2x base (reduced for vol control)
 * 
 * TRENDING_DOWN_LOW_VOL (Ideal Short Environment):
 *   - ADX > 25, DI- > DI+, ATR ratio ≤ 1.2
 *   - Characteristics: Steady decline, predictable movements
 *   - Strategy: Earlier entries, normal stops, extended targets
 *   - Position Size: 1.0-1.5x base
 * 
 * TRENDING_DOWN_HIGH_VOL (Aggressive Short Environment):
 *   - ADX > 25, DI- > DI+, ATR ratio > 1.2
 *   - Characteristics: Sharp declines, potential gap risks
 *   - Strategy: Earlier entries, wider stops, extended targets
 *   - Position Size: 0.8-1.2x base
 * 
 * RANGING_LOW_VOL (Mean Reversion Environment):
 *   - ADX < 20, ATR ratio ≤ 1.2
 *   - Characteristics: Tight consolidation, low breakout success
 *   - Strategy: Wait for extremes (z-score ±1.7), tight stops, quick profits
 *   - Position Size: 0.3-0.6x base
 * 
 * RANGING_HIGH_VOL (No-Trade Zone):
 *   - ADX < 20 OR transition zone, ATR ratio > 1.2
 *   - Characteristics: Choppy whipsaws, false breakouts, high noise
 *   - Strategy: STAY OUT, preserve capital
 *   - Position Size: 0.0x (disabled)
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
  smoothedAdx: number;
  adxTrend: 'RISING' | 'FALLING' | 'FLAT';
  
  // NEW V4: Transition metrics
  regimeProbability: Record<MarketRegime, number>; // Probability distribution
  momentumDecay: number; // Rate of regime momentum change (-1 to +1)
  transitionWarning: 'IMMINENT' | 'POSSIBLE' | 'STABLE'; // Early warning
  barsInRegime: number; // Consecutive bars in current regime
  avgTransitionTime: number; // Expected bars until next regime change
}

export interface RegimeState {
  previousRegime: MarketRegime | null;
  adxHistory: number[]; // Last 5 ADX values
  atrRatioHistory: number[]; // Last 5 ATR ratios
  regimeHistory: MarketRegime[]; // Last 10 regimes for pattern detection
  lastChangeBar: number;
  consecutiveBars: number;
  transitionCount: number; // Total regime changes (for adaptive hysteresis)
  timeWeightedRegime: Record<MarketRegime, number>; // Exponential decay memory
}

export interface AdaptiveParams {
  zScoreThreshold: number;
  stopLossMult: number;
  takeProfitRR: number;
  rsiOversold: number;
  rsiOverbought: number;
  enabled: boolean;
  positionSizeMult: number; // 0.0 to 1.5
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
 */
function wildersSmooth(values: number[], period: number): number[] {
  const result: number[] = [];
  
  if (values.length < period) {
    return values;
  }
  
  // Initial SMA for first value
  let sum = 0;
  for (let i = 0; i < period; i++) {
    sum += values[i];
  }
  result[period - 1] = sum / period;
  
  // Wilder's smoothing: S_t = (S_{t-1} * (n-1) + V_t) / n
  for (let i = period; i < values.length; i++) {
    result[i] = (result[i - 1] * (period - 1) + values[i]) / period;
  }
  
  return result;
}

/**
 * Exponential Moving Average for signal smoothing
 */
function calculateEMA(values: number[], period: number): number[] {
  const result: number[] = [];
  const multiplier = 2 / (period + 1);
  
  if (values.length === 0) return result;
  
  // First EMA is SMA
  let sum = 0;
  for (let i = 0; i < period && i < values.length; i++) {
    sum += values[i];
  }
  result[period - 1] = sum / period;
  
  for (let i = period; i < values.length; i++) {
    result[i] = (values[i] - result[i - 1]) * multiplier + result[i - 1];
  }
  
  return result;
}

/**
 * V4 ENHANCEMENT: Calculate exponential decay weights for time-weighted memory
 * More recent observations have higher weight
 */
function calculateExponentialWeights(length: number, decayFactor: number = 0.85): number[] {
  const weights: number[] = [];
  for (let i = 0; i < length; i++) {
    weights.push(Math.pow(decayFactor, length - 1 - i));
  }
  // Normalize weights to sum to 1
  const sum = weights.reduce((a, b) => a + b, 0);
  return weights.map(w => w / sum);
}

/**
 * V4 ENHANCEMENT: Calculate regime probability distribution
 * Instead of hard classification, returns probability for each regime
 */
function calculateRegimeProbabilities(
  smoothedAdx: number,
  diPlus: number,
  diMinus: number,
  atrRatio: number,
  previousState?: RegimeState
): Record<MarketRegime, number> {
  const probabilities: Record<MarketRegime, number> = {
    TRENDING_UP_LOW_VOL: 0,
    TRENDING_UP_HIGH_VOL: 0,
    TRENDING_DOWN_LOW_VOL: 0,
    TRENDING_DOWN_HIGH_VOL: 0,
    RANGING_LOW_VOL: 0,
    RANGING_HIGH_VOL: 0
  };
  
  // Calculate trend strength probability (based on ADX and DI differential)
  const diDiff = diPlus - diMinus;
  const trendStrength = Math.abs(diDiff) / 50; // Normalize to 0-1
  const adxTrendProb = Math.min(1.0, smoothedAdx / 40); // ADX 40 = 100% trending
  
  // Calculate volatility probability
  const volProb = atrRatio > 1.2 ? 1.0 : 0.0;
  const lowVolProb = 1.0 - volProb;
  
  // Directional probabilities
  const upProb = diPlus > diMinus ? trendStrength : (1 - trendStrength);
  const downProb = diMinus > diPlus ? trendStrength : (1 - trendStrength);
  
  // Combine into regime probabilities
  if (smoothedAdx > 20) {
    // Trending regimes
    probabilities.TRENDING_UP_LOW_VOL = upProb * adxTrendProb * lowVolProb;
    probabilities.TRENDING_UP_HIGH_VOL = upProb * adxTrendProb * volProb;
    probabilities.TRENDING_DOWN_LOW_VOL = downProb * adxTrendProb * lowVolProb;
    probabilities.TRENDING_DOWN_HIGH_VOL = downProb * adxTrendProb * volProb;
  } else {
    // Ranging regimes
    const rangeProb = 1.0 - adxTrendProb;
    probabilities.RANGING_LOW_VOL = rangeProb * lowVolProb;
    probabilities.RANGING_HIGH_VOL = rangeProb * volProb;
  }
  
  // Apply continuity bias from previous regime (prevents rapid flipping)
  if (previousState?.previousRegime) {
    const continuityBonus = 0.15; // 15% bias toward previous regime
    probabilities[previousState.previousRegime] += continuityBonus;
  }
  
  // Normalize to sum to 1.0
  const total = Object.values(probabilities).reduce((a, b) => a + b, 0);
  if (total > 0) {
    Object.keys(probabilities).forEach(key => {
      probabilities[key as MarketRegime] /= total;
    });
  }
  
  return probabilities;
}

/**
 * V4 ENHANCEMENT: Calculate momentum decay rate
 * Measures how quickly the current regime is losing strength
 */
function calculateMomentumDecay(adxHistory: number[], atrRatioHistory: number[]): number {
  if (adxHistory.length < 3) return 0;
  
  const recentAdx = adxHistory.slice(-3);
  const recentAtr = atrRatioHistory.slice(-3);
  
  // ADX momentum (positive = strengthening trend, negative = weakening)
  const adxSlope = (recentAdx[2] - recentAdx[0]) / 2;
  const adxMomentum = Math.max(-1, Math.min(1, adxSlope / 10)); // Normalize to -1 to +1
  
  // ATR momentum (positive = increasing volatility)
  const atrSlope = (recentAtr[2] - recentAtr[0]) / 2;
  const atrMomentum = Math.max(-1, Math.min(1, atrSlope / 0.3)); // Normalize
  
  // Combined decay: negative values indicate regime weakening
  const combinedMomentum = (adxMomentum + atrMomentum) / 2;
  
  return combinedMomentum;
}

/**
 * V4 ENHANCEMENT: Detect transition warnings
 */
function detectTransitionWarning(
  rawRegime: MarketRegime,
  previousRegime: MarketRegime | null,
  probabilities: Record<MarketRegime, number>,
  momentumDecay: number
): 'IMMINENT' | 'POSSIBLE' | 'STABLE' {
  if (!previousRegime || previousRegime === rawRegime) {
    // Check if another regime is gaining probability
    const currentProb = probabilities[rawRegime];
    const maxOtherProb = Math.max(...Object.entries(probabilities)
      .filter(([key]) => key !== rawRegime)
      .map(([, prob]) => prob));
    
    if (maxOtherProb > currentProb + 0.2) {
      return 'POSSIBLE';
    }
    if (momentumDecay < -0.5) {
      return 'IMMINENT';
    }
    return 'STABLE';
  }
  
  // Currently in transition
  return 'IMMINENT';
}

/**
 * V4 ENHANCEMENT: Adaptive hysteresis based on market conditions
 * Wider bands in volatile markets, tighter in calm markets
 */
function calculateAdaptiveHysteresis(atrRatio: number, adxTrend: 'RISING' | 'FALLING' | 'FLAT'): {
  adxDownThreshold: number;
  adxUpThreshold: number;
  volBuffer: number;
} {
  // Base thresholds
  let adxDownThreshold = 20;
  let adxUpThreshold = 30;
  let volBuffer = 0.15;
  
  // Adjust based on volatility
  if (atrRatio > 1.5) {
    // High volatility: widen bands to prevent whipsaw
    adxDownThreshold = 18;
    adxUpThreshold = 32;
    volBuffer = 0.20;
  } else if (atrRatio < 0.8) {
    // Very low volatility: tighten bands for faster response
    adxDownThreshold = 22;
    adxUpThreshold = 28;
    volBuffer = 0.10;
  }
  
  // Adjust based on ADX trend direction
  if (adxTrend === 'RISING') {
    // ADX rising: more confident in trending, harder to exit
    adxDownThreshold -= 2;
  } else if (adxTrend === 'FALLING') {
    // ADX falling: trend weakening, easier to exit
    adxUpThreshold += 2;
  }
  
  return { adxDownThreshold, adxUpThreshold, volBuffer };
}

/**
 * Apply hysteresis to prevent rapid regime flipping
 * V4 ENHANCEMENT: Now uses adaptive thresholds based on market conditions
 */
function applyHysteresis(
  rawRegime: MarketRegime,
  previousRegime: MarketRegime | null,
  adx: number,
  atrRatio: number,
  adxTrend: 'RISING' | 'FALLING' | 'FLAT'
): MarketRegime {
  if (!previousRegime || previousRegime === rawRegime) {
    return rawRegime;
  }
  
  // Get adaptive thresholds
  const { adxDownThreshold, adxUpThreshold, volBuffer } = 
    calculateAdaptiveHysteresis(atrRatio, adxTrend);
  
  // If currently trending, require ADX to drop below adaptive threshold
  if (previousRegime.includes('TRENDING')) {
    if (rawRegime.includes('RANGING') && adx > adxDownThreshold) {
      return previousRegime; // Maintain trending state
    }
  }
  
  // If currently ranging, require ADX to rise above adaptive threshold
  if (previousRegime.includes('RANGING')) {
    if (rawRegime.includes('TRENDING') && adx < adxUpThreshold) {
      return previousRegime; // Maintain ranging state
    }
  }
  
  // Volatility transitions with adaptive buffer
  if (previousRegime.includes('_LOW_VOL') && rawRegime.includes('_HIGH_VOL')) {
    if (atrRatio < 1.2 + volBuffer - 0.15) {
      return previousRegime;
    }
  }
  if (previousRegime.includes('_HIGH_VOL') && rawRegime.includes('_LOW_VOL')) {
    if (atrRatio > 1.2 - volBuffer + 0.15) {
      return previousRegime;
    }
  }
  
  return rawRegime;
}

/**
 * Calculate ADX trend direction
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
    const tr = calculateTrueRange(candles[i].high, candles[i].low, candles[i - 1].close);
    trValues.push(tr);
  }
  
  const paddedTR = [NaN, ...trValues];
  const smoothedATR = wildersSmooth(paddedTR, period);
  
  return smoothedATR;
}

/**
 * V4 ENHANCEMENT: Update time-weighted regime memory
 * Uses exponential decay to remember past regimes
 */
function updateTimeWeightedMemory(
  currentTimeWeighted: Record<MarketRegime, number>,
  currentRegime: MarketRegime,
  decayFactor: number = 0.9
): Record<MarketRegime, number> {
  const updated: Record<MarketRegime, number> = {
    TRENDING_UP_LOW_VOL: 0,
    TRENDING_UP_HIGH_VOL: 0,
    TRENDING_DOWN_LOW_VOL: 0,
    TRENDING_DOWN_HIGH_VOL: 0,
    RANGING_LOW_VOL: 0,
    RANGING_HIGH_VOL: 0
  };
  
  // Decay all existing values
  Object.entries(currentTimeWeighted).forEach(([regime, weight]) => {
    updated[regime as MarketRegime] = weight * decayFactor;
  });
  
  // Add current regime
  updated[currentRegime] += 1.0;
  
  return updated;
}

/**
 * Detect Market Regime V4
 * Enhanced with probability distributions, momentum decay, adaptive hysteresis,
 * and time-weighted memory for ULTRA-SMOOTH transitions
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
      adxTrend: 'FLAT',
      regimeProbability: {
        TRENDING_UP_LOW_VOL: 0,
        TRENDING_UP_HIGH_VOL: 0,
        TRENDING_DOWN_LOW_VOL: 0,
        TRENDING_DOWN_HIGH_VOL: 0,
        RANGING_LOW_VOL: 0,
        RANGING_HIGH_VOL: 1
      },
      momentumDecay: 0,
      transitionWarning: 'STABLE',
      barsInRegime: 0,
      avgTransitionTime: 0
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
  
  // Build ADX history
  const adxHistory = previousState?.adxHistory 
    ? [...previousState.adxHistory.slice(-4), smoothedAdx]
    : [smoothedAdx];

  // Calculate ATR Ratio
  const atrSeries = calculateATR(candles, adxPeriod);
  const recentATR = atrSeries.slice(-atrLookback).filter(v => !isNaN(v));
  const avgATR = recentATR.length > 0 
    ? recentATR.reduce((a, b) => a + b, 0) / recentATR.length 
    : atrSeries[lastIdx] || 0;
  const currentATR = atrSeries[lastIdx] || 0;
  const atrRatio = avgATR === 0 ? 1 : currentATR / avgATR;
  
  // Build ATR ratio history
  const atrRatioHistory = previousState?.atrRatioHistory
    ? [...previousState.atrRatioHistory.slice(-4), atrRatio]
    : [atrRatio];

  // Determine RAW regime before hysteresis
  let rawRegime: MarketRegime = 'RANGING_HIGH_VOL';
  let confidence = 0;
  let trendDirection: 'UP' | 'DOWN' | 'NEUTRAL' = 'NEUTRAL';
  
  const isHighVol = atrRatio > 1.2;
  const isLowVol = atrRatio <= 1.2;
  
  if (smoothedAdx > 25) {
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
    trendDirection = 'NEUTRAL';
    rawRegime = isHighVol ? 'RANGING_HIGH_VOL' : 'RANGING_LOW_VOL';
    confidence = 1.0 - (smoothedAdx / 20);
  } else {
    rawRegime = isHighVol ? 'RANGING_HIGH_VOL' : 'RANGING_LOW_VOL';
    confidence = 0.3;
  }

  // Calculate ADX trend direction
  const adxTrend = calculateAdxTrend(adxHistory);
  
  // Apply V4 adaptive hysteresis
  const previousRegime = previousState?.previousRegime || null;
  const finalRegime = applyHysteresis(rawRegime, previousRegime, smoothedAdx, atrRatio, adxTrend);
  
  // V4: Calculate regime probability distribution
  const regimeProbability = calculateRegimeProbabilities(
    smoothedAdx, diPlus, diMinus, atrRatio, previousState
  );
  
  // V4: Calculate momentum decay
  const momentumDecay = calculateMomentumDecay(adxHistory, atrRatioHistory);
  
  // V4: Detect transition warnings
  const transitionWarning = detectTransitionWarning(
    finalRegime, previousRegime, regimeProbability, momentumDecay
  );
  
  // Update consecutive bars
  const consecutiveBars = previousState && previousState.previousRegime === finalRegime
    ? previousState.consecutiveBars + 1
    : 1;
  
  // Boost confidence with stability and MTF alignment
  const stabilityBonus = Math.min(0.1, consecutiveBars * 0.01);
  const adjustedConfidence = Math.min(1.0, confidence + stabilityBonus);
  
  // Estimate average transition time (empirical)
  const avgTransitionTime = consecutiveBars > 20 ? 15 : 8;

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
    adxTrend,
    regimeProbability,
    momentumDecay,
    transitionWarning,
    barsInRegime: consecutiveBars,
    avgTransitionTime
  };
}

/**
 * Multi-Timeframe Regime Confluence V4
 */
export function detectMTFRegimeConfluence(
  candles4h: Candle[],
  candles1h: Candle[],
  previousState?: RegimeState
): RegimeData & { confluenceScore: number; alignedTimeframes: number } {
  const regime4h = detectMarketRegime(candles4h, previousState);
  const regime1h = detectMarketRegime(candles1h);
  
  const getTrendDir = (regime: MarketRegime): 'UP' | 'DOWN' | 'NEUTRAL' => {
    if (regime.includes('TRENDING_UP')) return 'UP';
    if (regime.includes('TRENDING_DOWN')) return 'DOWN';
    return 'NEUTRAL';
  };
  
  const trend4h = getTrendDir(regime4h.regime);
  const trend1h = getTrendDir(regime1h.regime);
  
  let alignedTimeframes = 0;
  let confluenceScore = 0;
  
  if (trend4h !== 'NEUTRAL' && trend1h !== 'NEUTRAL') {
    if (trend4h === trend1h) {
      alignedTimeframes = 2;
      confluenceScore = 1.0;
    } else {
      alignedTimeframes = 0;
      confluenceScore = 0.3;
    }
  } else if (trend4h !== 'NEUTRAL' || trend1h !== 'NEUTRAL') {
    alignedTimeframes = 1;
    confluenceScore = 0.6;
  }
  
  const combinedConfidence = (regime4h.confidence * 0.7 + regime1h.confidence * 0.3) * confluenceScore;
  
  let finalRegime = regime4h.regime;
  if (confluenceScore < 0.5 && regime4h.isTrending) {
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
 * Initialize regime state tracker V4
 */
export function initializeRegimeState(): RegimeState {
  return {
    previousRegime: null,
    adxHistory: [],
    atrRatioHistory: [],
    regimeHistory: [],
    lastChangeBar: 0,
    consecutiveBars: 0,
    transitionCount: 0,
    timeWeightedRegime: {
      TRENDING_UP_LOW_VOL: 0,
      TRENDING_UP_HIGH_VOL: 0,
      TRENDING_DOWN_LOW_VOL: 0,
      TRENDING_DOWN_HIGH_VOL: 0,
      RANGING_LOW_VOL: 0,
      RANGING_HIGH_VOL: 0
    }
  };
}

/**
 * Update regime state V4
 */
export function updateRegimeState(
  currentState: RegimeState,
  newRegime: MarketRegime,
  smoothedAdx: number,
  atrRatio: number,
  currentBar: number
): RegimeState {
  const newAdxHistory = [...currentState.adxHistory.slice(-4), smoothedAdx];
  const newAtrHistory = [...currentState.atrRatioHistory.slice(-4), atrRatio];
  const newRegimeHistory = [...currentState.regimeHistory.slice(-9), newRegime];
  const regimeChanged = currentState.previousRegime !== newRegime;
  
  // Update time-weighted memory
  const updatedTimeWeighted = updateTimeWeightedMemory(
    currentState.timeWeightedRegime,
    newRegime
  );
  
  return {
    previousRegime: newRegime,
    adxHistory: newAdxHistory,
    atrRatioHistory: newAtrHistory,
    regimeHistory: newRegimeHistory,
    lastChangeBar: regimeChanged ? currentBar : currentState.lastChangeBar,
    consecutiveBars: regimeChanged ? 1 : currentState.consecutiveBars + 1,
    transitionCount: regimeChanged ? currentState.transitionCount + 1 : currentState.transitionCount,
    timeWeightedRegime: updatedTimeWeighted
  };
}

/**
 * Get adaptive parameters V4
 * Now includes position size multiplier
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
      return {
        zScoreThreshold: base.zScoreThreshold * 0.85,
        stopLossMult: base.stopLossMult * 1.0,
        takeProfitRR: base.takeProfitRR * 1.4,
        rsiOversold: 40,
        rsiOverbought: 60,
        enabled: true,
        positionSizeMult: 1.2
      };
      
    case 'TRENDING_UP_HIGH_VOL':
    case 'TRENDING_DOWN_HIGH_VOL':
      return {
        zScoreThreshold: base.zScoreThreshold * 0.85,
        stopLossMult: base.stopLossMult * 1.25,
        takeProfitRR: base.takeProfitRR * 1.4,
        rsiOversold: 40,
        rsiOverbought: 60,
        enabled: true,
        positionSizeMult: 0.9
      };
      
    case 'RANGING_LOW_VOL':
      return {
        zScoreThreshold: base.zScoreThreshold * 1.15,
        stopLossMult: base.stopLossMult * 0.85,
        takeProfitRR: base.takeProfitRR * 0.9,
        rsiOversold: 30,
        rsiOverbought: 70,
        enabled: true,
        positionSizeMult: 0.5
      };
      
    case 'RANGING_HIGH_VOL':
    default:
      return {
        zScoreThreshold: base.zScoreThreshold * 2.0,
        stopLossMult: base.stopLossMult,
        takeProfitRR: base.takeProfitRR,
        rsiOversold: base.rsiOversold,
        rsiOverbought: base.rsiOverbought,
        enabled: false,
        positionSizeMult: 0.0
      };
  }
}

/**
 * Check if trade direction aligns with regime
 */
export function isDirectionAllowed(
  regime: MarketRegime, 
  direction: 'LONG' | 'SHORT',
  requireTrending: boolean = false
): boolean {
  if (regime === 'RANGING_HIGH_VOL') return false;
  
  if (requireTrending) {
    if (direction === 'LONG' && (regime === 'TRENDING_UP_LOW_VOL' || regime === 'TRENDING_UP_HIGH_VOL')) return true;
    if (direction === 'SHORT' && (regime === 'TRENDING_DOWN_LOW_VOL' || regime === 'TRENDING_DOWN_HIGH_VOL')) return true;
    return false;
  }
  
  if (direction === 'LONG' && regime.includes('TRENDING_UP')) return true;
  if (direction === 'SHORT' && regime.includes('TRENDING_DOWN')) return true;
  if (regime === 'RANGING_LOW_VOL') return true;
  
  return false;
}

/**
 * Calculate position size multiplier V4
 */
export function getPositionSizeMultiplier(
  regime: MarketRegime, 
  confidence: number,
  transitionWarning?: 'IMMINENT' | 'POSSIBLE' | 'STABLE'
): number {
  if (regime === 'RANGING_HIGH_VOL') return 0.0;
  
  const params = getAdaptiveParams(regime);
  let baseMultiplier = params.positionSizeMult;
  
  // Adjust for confidence
  const confidenceAdjustment = (confidence - 0.5) * 0.4; // ±20% based on confidence
  
  // Reduce size if transition is imminent
  const transitionPenalty = transitionWarning === 'IMMINENT' ? 0.3 : 
                           transitionWarning === 'POSSIBLE' ? 0.15 : 0;
  
  return Math.max(0, Math.min(1.5, baseMultiplier + confidenceAdjustment - transitionPenalty));
}

/**
 * Calculate dynamic stop loss V4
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
  
  return direction === 'LONG' ? entryPrice - stopDistance : entryPrice + stopDistance;
}

/**
 * Calculate dynamic take profit V4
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
  
  return direction === 'LONG' ? entryPrice + reward : entryPrice - reward;
}

/**
 * V4 NEW: Get early warning score for regime change
 * Returns 0-100 score where higher = more likely to change soon
 */
export function getRegimeChangeWarningScore(regimeData: RegimeData): number {
  let score = 0;
  
  // Factor 1: Low confidence (0-30 points)
  score += (1 - regimeData.confidence) * 30;
  
  // Factor 2: Negative momentum decay (0-30 points)
  if (regimeData.momentumDecay < 0) {
    score += Math.abs(regimeData.momentumDecay) * 30;
  }
  
  // Factor 3: Transition warning (0-25 points)
  if (regimeData.transitionWarning === 'IMMINENT') {
    score += 25;
  } else if (regimeData.transitionWarning === 'POSSIBLE') {
    score += 12;
  }
  
  // Factor 4: Probabilistic uncertainty (0-15 points)
  const maxProb = Math.max(...Object.values(regimeData.regimeProbability));
  score += (1 - maxProb) * 15;
  
  return Math.min(100, score);
}
