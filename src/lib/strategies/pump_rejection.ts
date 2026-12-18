import { Kline, RotationContext, Signal, Ticker, MarketRegime } from '../../types';
import { calculateEMA, calculateRSI, calculateATR, calculateVCI } from '../indicators';
import { optimizeTpSlLevels } from '../risk/tp_sl_optimizer';
import { fetchSelectiveOpenInterestVelocity, fetchPremiumIndexMap } from '../binance';
import {
  buildDeterministicSignalId,
  getBarCloseTime,
  getTimeframeIntervalMs,
  normalizeSymbol,
} from '../signal_id';

// =============================================================================
// TIER 2: ASSEMBLING OI / FUNDING RATES (NON-BLOCKING DICTIONARY LAYER)
// =============================================================================
const rejectionLogLastSeen = new Map<string, number>();

/** True at most once per `windowMs` for a given key (default: one 15m candle), so a persistent rejection
 *  re-evaluated every 60s does not flood CloudWatch. Internal map is bounded. */
export function shouldLogRejection(key: string, now: number = Date.now(), windowMs: number = 15 * 60_000): boolean {
  const last = rejectionLogLastSeen.get(key);
  if (last !== undefined && now - last < windowMs) return false;
  rejectionLogLastSeen.set(key, now);
  if (rejectionLogLastSeen.size > 5000) {
    for (const [k, t] of rejectionLogLastSeen) if (now - t >= windowMs) rejectionLogLastSeen.delete(k);
  }
  return true;
}

export interface OIFundingGate {
  symbol: string;
  oiVelocity: number;       // velocity over 4 hours (e.g. % change or ratio)
  fundingRate: number;      // current funding rate
  lastUpdated: number;
  stale?: boolean;          // true when data is missing/cold — gates must FAIL CLOSED
}

const oiFundingCache = new Map<string, OIFundingGate>();
const pendingFetches = new Set<string>();

export async function fetchOIFundingData(symbol: string): Promise<OIFundingGate> {
  try {
    const [oiSnap, premiumMap] = await Promise.all([
      fetchSelectiveOpenInterestVelocity(symbol),
      fetchPremiumIndexMap(),
    ]);

    const oiVelocity = oiSnap?.oiVelocity4h ?? 0;
    const premium = premiumMap.get(symbol);
    const fundingRate = premium ? premium.fundingRate : 0.0001;

    return {
      symbol,
      oiVelocity,
      fundingRate,
      lastUpdated: Date.now(),
      stale: !premium && !oiSnap,
    };
  } catch {
    return {
      symbol,
      oiVelocity: 0,
      fundingRate: 0.0001,
      lastUpdated: Date.now(),
      stale: true,
    };
  }
}

export function getOIFundingGateData(symbol: string): OIFundingGate {
  const cached = oiFundingCache.get(symbol);
  const now = Date.now();
  if (!cached || (now - cached.lastUpdated > 5 * 60 * 1000)) {
    if (!pendingFetches.has(symbol)) {
      pendingFetches.add(symbol);
      fetchOIFundingData(symbol).then(data => {
        oiFundingCache.set(symbol, data);
        pendingFetches.delete(symbol);
      }).catch(() => {
        pendingFetches.delete(symbol);
      });
    }
  }

  return cached || {
    symbol,
    oiVelocity: 0.0,
    fundingRate: 0.0001,
    lastUpdated: 0,
    stale: true // cold cache — fail closed at the execution gate
  };
}

export function canScalePosition(currentKline: Kline, prevKline: Kline): boolean {
  const currentRange = currentKline.high - currentKline.low;
  const prevRange = prevKline.high - prevKline.low;
  return currentRange < prevRange || currentKline.volume < prevKline.volume;
}

/**
 * ALPHA RADAR v6.0 — EXHAUSTION REVERSAL SNIPER (REFACTORED)
 * 
 * CRITICAL FIXES FROM v5.5:
 * 1. VWAP now resets daily at UTC 00:00 (not 25h cumulative)
 * 2. SL based on 2.5x ATR instead of fixed 40% (liquidation risk)
 * 3. TP2 calculated correctly (further from entry, not closer)
 * 4. RSI gate raised to 65 for shorts (was 55)
 * 5. Removed redundant exhaustion flags (isExhaustionSHORT vs shortExhaustion)
 * 6. DCA now adjusts SL and TP proportionally
 * 7. Confidence system cleaned up (removed dead code paths)
 * 8. Volume sequence check relaxed (single candle decline vs 3-candle)
 * 9. Added structural support for score-tier backtesting
 */

// =============================================================================
// DAILY-RESET VWAP (FIXED from 25h cumulative)
// =============================================================================
function calculateVWAP(klines: Kline[]): number {
  let totalPV = 0;
  let totalV = 0;
  let lastDay: number | null = null;
  
  for (const k of klines) {
    const dt = new Date(k.time);
    const currentDay = dt.getUTCDate();
    
    // Reset at UTC midnight
    if (lastDay !== null && currentDay !== lastDay) {
      totalPV = 0;
      totalV = 0;
    }
    
    const avgPrice = (k.high + k.low + k.close) / 3;
    totalPV += (avgPrice * (k.volume || 0));
    totalV += (k.volume || 0);
    lastDay = currentDay;
  }
  return totalV === 0 ? klines[klines.length - 1].close : totalPV / totalV;
}

// =============================================================================
// CONFIGURATION PARAMETERS
// =============================================================================
export const alphaMeanLossMap = new Map<string, number>();

const CONFIG = {
  MIN_CHANGE_PCT: 60,
  MIN_QUOTE_VOLUME: 5_000_000,
  MIN_VOLUME_MULT: 3.5,     // NEW: Climax volume threshold
  MIN_RSI_SHORT: 75,        // Raised from 65
  MIN_RSI_LONG: 25,         // Lowered from 35
  MIN_VWAP_DIST: 5.0,
  MIN_CONFIDENCE: 70,       // Raised from 65
  ATR_MULT_SL: 2.5,
  TP1_ATR_MULT: 2.0,
  TP2_ATR_MULT: 4.0,
  MAX_TIME_HOLD_HOURS: 36,
  BASE_MARGIN: 10,          // Fixed $10 margin
  LEVERAGE: 10,             // Fixed 10x leverage
};

export function isLongReversal(klines: Kline[]): boolean {
  if (klines.length < 3) return false;
  const k = klines[klines.length - 1];
  const prevK = klines[klines.length - 2];
  const range = k.high - k.low;
  if (range <= 0) return false;

  const body = Math.abs(k.open - k.close);
  const lowerWick = Math.min(k.open, k.close) - k.low;
  const condition1 = lowerWick >= (body * 2.0);  // Relaxed from 2.5
  const condition2 = k.low > prevK.low;
  const condition3 = (k.volume || 0) < (prevK.volume || 0);     // Single candle (relaxed)
  const condition4 = k.close >= (k.low + 0.75 * range);

  return condition1 && condition2 && condition3 && condition4;
}

export function isShortReversal(klines: Kline[]): boolean {
  if (klines.length < 3) return false;
  const k = klines[klines.length - 1];
  const prevK = klines[klines.length - 2];
  const range = k.high - k.low;
  if (range <= 0) return false;

  const body = Math.abs(k.open - k.close);
  const upperWick = k.high - Math.max(k.open, k.close);
  const condition1 = upperWick >= (body * 2.0);   // Relaxed from 2.5
  const condition2 = k.high < prevK.high;
  const condition3 = (k.volume || 0) < (prevK.volume || 0);
  const condition4 = k.close <= (k.low + 0.25 * range);

  return condition1 && condition2 && condition3 && condition4;
}

export function evaluatePumpRejection(
  symbol: string,
  klines: Kline[],
  ticker?: Ticker,
  newsSignal?: string,
  context?: any
): Signal | null {
  if (!ticker || klines.length < 20) return null;

  const changePct = ticker.priceChangePercent;
  const quoteVolume = ticker.quoteVolume;
  
  // Phase 1: Volatility & Liquidity Gates
  const volGate = Math.abs(changePct) >= CONFIG.MIN_CHANGE_PCT;
  const liqGate = quoteVolume >= CONFIG.MIN_QUOTE_VOLUME;
  
  if (!volGate || !liqGate) return null;

  // News Filter
  if (newsSignal && (newsSignal.includes('listing') || newsSignal.includes('new pair'))) return null;

  // =============================================================================
  // INDICATORS
  // =============================================================================
  const closes = klines.map(k => k.close);
  const rsiValues = calculateRSI(closes, 14);
  const currentRSI = rsiValues[rsiValues.length - 1] ?? 50;
  const prevRSI = rsiValues[rsiValues.length - 2] ?? currentRSI;
  const rsiSlope = currentRSI - prevRSI;
  const recentMaxRSI = Math.max(...rsiValues.slice(-10).filter(r => !isNaN(r)));
  const recentMinRSI = Math.min(...rsiValues.slice(-10).filter(r => !isNaN(r)));

  const lastK = klines[klines.length - 1];
  const prevK = klines[klines.length - 2];
  const lastClose = lastK.close;

  // Volume climax detection (The climax usually occurs on the previous candle)
  const volSMA20 = klines.slice(-21, -1).reduce((sum, k) => sum + (k.volume || 0), 0) / 20;
  const volMult = (prevK.volume || 0) / (volSMA20 || 1);

  // Dynamic regime-adjusted volume threshold
  let minVolumeMult = CONFIG.MIN_VOLUME_MULT; // default 3.5
  if (context?.regime !== undefined) {
    const regime = context.regime;
    if (regime === MarketRegime.MANIA) {
      minVolumeMult = 5.0;
    } else if (regime === MarketRegime.TREND) {
      minVolumeMult = 4.0;
    } else if (regime === MarketRegime.CHOP) {
      minVolumeMult = 2.5;
    } else if (regime === MarketRegime.ROTATION) {
      minVolumeMult = 3.5;
    }
  }

  const volumeGate = volMult >= minVolumeMult;

  if (!volumeGate) {
    if (Math.abs(changePct) >= CONFIG.MIN_CHANGE_PCT && shouldLogRejection(`${symbol}:no-climax`)) {
      console.log(`[AUDIT AM v6.0] ${symbol} REJECTED: No Liquidation Climax (${volMult.toFixed(2)}x < ${minVolumeMult}x Volume for regime ${context?.regime !== undefined ? MarketRegime[context.regime] : 'default'})`);
    }
    return null;
  }

  const vwap = calculateVWAP(klines);  // FIXED: Daily reset
  const vwapDist = ((lastClose - vwap) / vwap) * 100;
  
  const emaValues = calculateEMA(closes, 20);
  const ema20 = emaValues[emaValues.length - 1];
  const atr = calculateATR(klines);

  // =============================================================================
  // PHASE CLASSIFICATION
  // =============================================================================
  const basePrice = klines[0].low;
  const moveFromBase = ((lastClose - basePrice) / basePrice) * 100;
  const combinedMove = Math.max(Math.abs(moveFromBase), Math.abs(changePct));
  
  let movePhase = 'EARLY';
  if (combinedMove > 80) movePhase = 'LATE';
  else if (combinedMove > 40) movePhase = 'MID';

  if (movePhase === 'EARLY') {
    if (shouldLogRejection(`${symbol}:early-phase`)) {
      console.log(`[AUDIT AM v6.0] ${symbol} REJECTED: Alpha Mean disabled in EARLY phase.`);
    }
    return null;
  }

  // =============================================================================
  // RSI & VWAP GATES (FIXED: Raised thresholds)
  // =============================================================================
  const isShort = changePct > 0;
  
  if (isShort) {
    if (currentRSI < CONFIG.MIN_RSI_SHORT) {
      if (shouldLogRejection(`${symbol}:rsi-short`)) console.log(`[AUDIT AM v6.0] ${symbol} REJECTED: RSI too low for SHORT (${currentRSI.toFixed(1)} < ${CONFIG.MIN_RSI_SHORT})`);
      return null;
    }
    if (vwapDist < CONFIG.MIN_VWAP_DIST) {
      if (shouldLogRejection(`${symbol}:vwap-short`)) console.log(`[AUDIT AM v6.0] ${symbol} REJECTED: Insufficient VWAP distance (${vwapDist.toFixed(2)}% < ${CONFIG.MIN_VWAP_DIST}%)`);
      return null;
    }
  } else {
    if (currentRSI > CONFIG.MIN_RSI_LONG) return null;
    if (vwapDist > -CONFIG.MIN_VWAP_DIST) return null;
  }

  // =============================================================================
  // CONFIDENCE SCORING (ALPHA MEAN v6.0 MIRRORED)
  // =============================================================================
  let confidence = 0;
  
  if (isShort) {
    // SHORT HUNTER (Pump Rejection)
    if (isShortReversal(klines)) confidence += 35; // The Wick Rejection
    if (currentRSI >= CONFIG.MIN_RSI_SHORT) confidence += 20; // Extreme RSI
    if (vwapDist >= CONFIG.MIN_VWAP_DIST) confidence += 15; // VWAP Distance
    
    // Bonus for extreme overextension (Rubber band)
    if (currentRSI >= 85) confidence += 15;
    if (vwapDist >= 12) confidence += 15;
  } else {
    // LONG HUNTER (Capitulation Reversion)
    if (isLongReversal(klines)) confidence += 35; // The Bottom Hammer
    if (currentRSI <= CONFIG.MIN_RSI_LONG) confidence += 20; // Extreme Panic
    if (vwapDist <= -CONFIG.MIN_VWAP_DIST) confidence += 15; // VWAP Stretch
    
    // Bonus for extreme capitulation (Rubber band)
    if (currentRSI <= 15) confidence += 15;
    if (vwapDist <= -12) confidence += 15;
  }

  confidence = Math.min(confidence, 100);

  if (confidence < CONFIG.MIN_CONFIDENCE) {
    if (shouldLogRejection(`${symbol}:low-confidence`)) console.log(`[AUDIT AM v6.0] ${symbol} REJECTED: Low Confidence (${confidence.toFixed(0)}% < ${CONFIG.MIN_CONFIDENCE}%)`);
    return null;
  }

  // =============================================================================
  // TIER 2: OI/FUNDING EXECUTION GATE
  // =============================================================================
  const oiData = getOIFundingGateData(symbol);

  // FAIL CLOSED: if OI/funding data is unavailable (cold cache or API error),
  // block new entries rather than trading blind on default values.
  if (oiData.stale) {
    console.log(`[OI/FUNDING GATE] ${symbol} BLOCKED: OI/funding data unavailable (stale). Failing closed.`);
    return null;
  }

  if (isShort) {
    // Short Setup Rules:
    // Block the short entry if Open Interest is rising aggressively (oiVelocity >= 0.05)
    // and Funding is neutral or healthy (fundingRate <= 0.0005) -> organic buyer momentum.
    if (oiData.oiVelocity >= 0.05 && oiData.fundingRate <= 0.0005) {
      console.log(`[OI/FUNDING GATE] ${symbol} SHORT BLOCKED: Rising OI (${(oiData.oiVelocity * 100).toFixed(1)}%) and neutral Funding (${(oiData.fundingRate * 100).toFixed(4)}%) indicate organic buyer momentum.`);
      return null;
    } else if (oiData.oiVelocity < 0.05) {
      console.log(`[OI/FUNDING GATE] ${symbol} SHORT ALLOWED: OI flatlines/declines (${(oiData.oiVelocity * 100).toFixed(1)}%) indicating late-stage short liquidation squeeze climax.`);
    }
  } else {
    // Long Mean Reversion Setup Rules (Symmetric):
    // Block the long entry if Open Interest is rising aggressively (oiVelocity >= 0.05)
    // and Funding is neutral or healthy (fundingRate >= -0.0005) -> organic seller momentum.
    if (oiData.oiVelocity >= 0.05 && oiData.fundingRate >= -0.0005) {
      console.log(`[OI/FUNDING GATE] ${symbol} LONG BLOCKED: Rising OI (${(oiData.oiVelocity * 100).toFixed(1)}%) and neutral Funding (${(oiData.fundingRate * 100).toFixed(4)}%) indicate organic seller momentum.`);
      return null;
    } else if (oiData.oiVelocity < 0.05) {
      console.log(`[OI/FUNDING GATE] ${symbol} LONG ALLOWED: OI flatlines/declines (${(oiData.oiVelocity * 100).toFixed(1)}%) indicating forced long liquidation exhaustion block.`);
    }
  }

  // =============================================================================
  // RISK CALCULATION — STRUCTURE-AWARE & R:R OPTIMIZED
  // =============================================================================
  const signalType: 'LONG' | 'SHORT' = isShort ? 'SHORT' : 'LONG';
  const rawMeanTarget = isShort ? Math.min(vwap, ema20) : Math.max(vwap, ema20);
  const riskLevels = optimizeTpSlLevels({
    side: signalType,
    entryPrice: lastClose,
    atr,
    klines15m: klines,
    baseSlAtrMult: CONFIG.ATR_MULT_SL,
    tp1AtrMult: CONFIG.ATR_MULT_SL,
    tp2AtrMult: CONFIG.TP2_ATR_MULT,
    tp3AtrMult: CONFIG.TP2_ATR_MULT * 1.45,
    minSlPct: 0.01,
    maxSlPct: 0.08,
    minTp1R: 1.15,
    minTp2R: 2.0,
    minTp3R: 3.1,
    vwapTarget: rawMeanTarget,
  });

  // =============================================================================
  // POSITION SIZING ($10 Fixed Margin, scaling from 0.5x to 1.0x)
  // =============================================================================
  // Scale factor: 0.5 at score 70, 1.0 at score 100
  const scale = 0.5 + ((confidence - 70) / 30) * 0.5;
  let positionSize = scale;

  const normalizedSymbol = normalizeSymbol(symbol);
  const strategyId = 'alpha-mean-v6';
  const timeframe = '15m';
  const intervalMs = getTimeframeIntervalMs(timeframe);
  const barCloseTime = getBarCloseTime(lastK.time, intervalMs);

  console.log(`[ALPHA MEAN v6.0] ${normalizedSymbol}: Score=${confidence}, Type=${signalType}, Size=${(positionSize * CONFIG.BASE_MARGIN).toFixed(2)} USDT, SL=${riskLevels.stop_loss.toFixed(4)} (${riskLevels.sl_source})`);

  return {
    id: buildDeterministicSignalId(normalizedSymbol, strategyId, timeframe, barCloseTime),
    symbol: normalizedSymbol,
    type: signalType,
    strategy: strategyId,
    strategy_name: 'ALPHA MEAN',
    leverage: CONFIG.LEVERAGE,
    phase: 'reversion',
    score: confidence,
    positionSize,
    price: lastClose,
    timestamp: barCloseTime,
    signal_timeframe: timeframe,
    signal_bar_close_time: barCloseTime,
    signal_reference_price: lastClose,
    vol_mult: volMult,
    indicators: {
      rsi: currentRSI,
      stoch_rsi: 0,
      bb_pos: 0,
      vwap_dist: vwapDist,
      vol_mult: volMult,
      candle_pct: changePct,
      atr,
      oi_velocity: oiData.oiVelocity,
      funding_rate: oiData.fundingRate
    },
    reason: `ALPHA MEAN v6.0: ${confidence >= 85 ? 'Institutional' : (confidence >= 75 ? 'Strong' : 'Standard')} Mirrored Reversion - Conf: ${confidence}% | SL=-${riskLevels.risk_pct.toFixed(2)}% | R:R=${riskLevels.rr1}R/${riskLevels.rr2}R`,
    entryQuality: confidence,
    risk_ok: true,
    risk: {
      stop_loss: riskLevels.stop_loss,
      tp1: riskLevels.tp1,
      tp2: riskLevels.tp2,
      tp3: riskLevels.tp3,
      risk_pct: riskLevels.risk_pct,
      rr1: riskLevels.rr1,
      rr2: riskLevels.rr2,
      rr3: riskLevels.rr3,
      sl_source: riskLevels.sl_source,
      tp_source: riskLevels.tp_source,
      dca_target: 0,
      time_stop_ms: CONFIG.MAX_TIME_HOLD_HOURS * 60 * 60 * 1000,
      lowestPriceSinceEntry: lastClose,
      highestPriceSinceEntry: lastClose
    }
  };
}
