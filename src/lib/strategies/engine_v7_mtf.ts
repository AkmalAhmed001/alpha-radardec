import { Kline, Signal, Ticker } from '../../types';
import {
  calculateATR,
  calculateEMA,
  calculateRSI,
  calculateRollingVWAP,
  calculateVolumeMultiplier,
  calculateVWAP
} from '../indicators';
import { optimizeTpSlLevels } from '../risk/tp_sl_optimizer';
import type { Phase2Flags } from '../../config/phase1';
import {
  buildDeterministicSignalId,
  getBarCloseTime,
  getTimeframeIntervalMs,
  normalizeSymbol,
} from '../signal_id';

/**
 * Alpha Radar V7.0 Adaptive Momentum Engine.
 *
 * Scanner only: this module creates a signal candidate and risk levels. It never
 * submits, modifies, or cancels exchange orders.
 */
export const V7_CONFIG = {
  requiredCandles: 200,
  minQuoteVolumeUsd: 5_000_000,
  minRelativeVolume20: 1.8,
  minAtrExpansion: 1.10,
  longRsiMin: 22,
  longRsiMax: 48,
  shortRsiMin: 52,
  shortRsiMax: 82,
  minVwapDistancePct: 2,
  maxVwapDistancePct: 35,
  minVciScore: 60,
  minTotalScore: 65,
  atrStopMultiple: 2,
  // TP multiples upgraded from [1.5, 3, 5] to [2.5, 4, 6] for positive asymmetry (≥1.67R on TP1)
  takeProfitAtrMultiples: [2.5, 4, 6] as const,
  scoreWeights: { vci: 0.22, vwap: 0.20, macd: 0.18, rsi: 0.15, volume: 0.15, atr: 0.10 }
};

const clamp = (value: number, min = 0, max = 100): number =>
  Math.max(min, Math.min(max, Number.isFinite(value) ? value : 0));

const mean = (values: number[]): number =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

function averageTrueRangeSeries(klines: Kline[], period = 14): number[] {
  const trueRanges: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const candle = klines[i];
    const previous = klines[i - 1];
    trueRanges.push(Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previous.close),
      Math.abs(candle.low - previous.close)
    ));
  }
  const result: number[] = [];
  for (let i = period - 1; i < trueRanges.length; i++) {
    result.push(mean(trueRanges.slice(i - period + 1, i + 1)));
  }
  return result;
}

function calculateAtrExpansion(klines: Kline[]): { atr: number; ratio: number } {
  const atrSeries = averageTrueRangeSeries(klines, 14);
  if (atrSeries.length < 28) return { atr: 0, ratio: 0 };
  const recent = mean(atrSeries.slice(-14));
  const prior = mean(atrSeries.slice(-28, -14));
  return { atr: recent, ratio: prior > 0 ? recent / prior : 0 };
}

/** Rolling 24h VWAP over last 96 × 15m bars — no midnight reset blind spots. */
function calculateRollingVwap(klines: Kline[]): number {
  return calculateRollingVWAP(klines, 96);
}

function calculateMacdHistogram(closes: number[]): number[] {
  const ema12 = calculateEMA(closes, 12);
  const ema26 = calculateEMA(closes, 26);
  const macd = closes.map((_, index) => (ema12[index] || 0) - (ema26[index] || 0));
  const signal = calculateEMA(macd, 9);
  return macd.map((value, index) => value - (signal[index] || 0));
}

function standardDeviation(values: number[]): number {
  if (!values.length) return 0;
  const avg = mean(values);
  return Math.sqrt(mean(values.map(value => (value - avg) ** 2)));
}

function getSwingPoints(klines: Kline[], lookback = 40, wing = 2) {
  const subset = klines.slice(-lookback);
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = wing; i < subset.length - wing; i++) {
    const candle = subset[i];
    if (subset.slice(i - wing, i).every(k => candle.high > k.high) &&
        subset.slice(i + 1, i + wing + 1).every(k => candle.high >= k.high)) highs.push(candle.high);
    if (subset.slice(i - wing, i).every(k => candle.low < k.low) &&
        subset.slice(i + 1, i + wing + 1).every(k => candle.low <= k.low)) lows.push(candle.low);
  }
  return { highs, lows };
}

function structureDirection(klines: Kline[]): 'LONG' | 'SHORT' | 'MIXED' {
  const swings = getSwingPoints(klines, 60, 2);
  if (swings.highs.length < 2 || swings.lows.length < 2) return 'MIXED';
  const higherHigh = swings.highs.at(-1)! > swings.highs.at(-2)!;
  const higherLow = swings.lows.at(-1)! > swings.lows.at(-2)!;
  const lowerHigh = swings.highs.at(-1)! < swings.highs.at(-2)!;
  const lowerLow = swings.lows.at(-1)! < swings.lows.at(-2)!;
  if (higherHigh && higherLow) return 'LONG';
  if (lowerHigh && lowerLow) return 'SHORT';
  return 'MIXED';
}

function trendDirection(klines: Kline[]): 'LONG' | 'SHORT' | 'NEUTRAL' {
  const closes = klines.map(k => k.close);
  const ema20 = calculateEMA(closes, 20).at(-1) || 0;
  const ema50 = calculateEMA(closes, 50).at(-1) || 0;
  const close = closes.at(-1) || 0;
  if (ema20 > ema50 && close > ema20) return 'LONG';
  if (ema20 < ema50 && close < ema20) return 'SHORT';
  return 'NEUTRAL';
}

function scoreVci(relativeVolume20: number, atrExpansion: number, volatilityRatio: number): number {
  const volumeComponent = clamp(((relativeVolume20 - 1) / 2.5) * 100);
  const atrComponent = clamp(((atrExpansion - 1) / 0.5) * 100);
  const volatilityComponent = clamp(((volatilityRatio - 0.8) / 1.0) * 100);
  return clamp(volumeComponent * 0.55 + atrComponent * 0.30 + volatilityComponent * 0.15);
}

export interface V7Evaluation {
  signal: Signal | null;
  status: 'SIGNAL' | 'NO_SIGNAL' | 'INSUFFICIENT_DATA' | 'LOW_LIQUIDITY' | 'INVALID_DATA';
  reason: string;
  score?: number;
  side?: 'LONG' | 'SHORT';
}

/**
 * Evaluate one active Binance USDT perpetual contract using 15m entry candles,
 * 1h trend confirmation and 4h macro direction. All three timeframes need 200
 * candles. The 24h price-change percentage is metadata only, never a gate.
 */
export interface V7EvaluationOptions {
  flags?: Partial<Phase2Flags>;
}

export function evaluateAlphaRadarV7(
  symbol: string,
  klines15m: Kline[],
  klines1h: Kline[],
  klines4h: Kline[],
  ticker?: Ticker,
  _options?: V7EvaluationOptions
): V7Evaluation {
  if ([klines15m, klines1h, klines4h].some(series => series.length < V7_CONFIG.requiredCandles)) {
    return { signal: null, status: 'INSUFFICIENT_DATA', reason: 'Requires at least 200 candles on 15m, 1h and 4h' };
  }
  if (ticker && ticker.quoteVolume < V7_CONFIG.minQuoteVolumeUsd) {
    return { signal: null, status: 'LOW_LIQUIDITY', reason: '24h quote volume below USD 5,000,000' };
  }

  const last = klines15m.at(-1)!;
  const close = last.close;
  const closes = klines15m.map(k => k.close);
  const ema20_15m = calculateEMA(closes, 20).at(-1) || 0;
  const ema50_15m = calculateEMA(closes, 50).at(-1) || 0;
  const entryEmaTrend = ema20_15m > ema50_15m ? 'LONG' : ema20_15m < ema50_15m ? 'SHORT' : 'NEUTRAL';
  const rsiValues = calculateRSI(closes, 14);
  const rsi = rsiValues.at(-1) || 50;
  const atrResult = calculateAtrExpansion(klines15m);
  const atr = calculateATR(klines15m, 14);
  const vwap = calculateRollingVwap(klines15m);
  if (![close, atr, vwap].every(Number.isFinite) || close <= 0 || atr <= 0 || vwap <= 0) {
    return { signal: null, status: 'INVALID_DATA', reason: 'Non-finite or zero technical data' };
  }

  const relativeVolume20 = calculateVolumeMultiplier(klines15m, 20);
  const vwapDistancePct = ((close - vwap) / vwap) * 100;
  const absoluteVwapDistance = Math.abs(vwapDistancePct);
  const macd = calculateMacdHistogram(closes);
  const macdNow = macd.at(-1) || 0;
  const macdPrevious = macd.at(-2) || 0;
  const macroTrend = trendDirection(klines4h);
  const hourlyTrend = trendDirection(klines1h);
  const hourlyCloses = klines1h.map(k => k.close);
  const hourlyRsi = calculateRSI(hourlyCloses, 14).at(-1) || 50;
  const hourlyMacd = calculateMacdHistogram(hourlyCloses);
  const hourlyMacdNow = hourlyMacd.at(-1) || 0;
  const hourlyMacdPrevious = hourlyMacd.at(-2) || 0;
  const hourlyMomentum =
    hourlyRsi > 50 && hourlyMacdNow > hourlyMacdPrevious ? 'LONG' :
    hourlyRsi < 50 && hourlyMacdNow < hourlyMacdPrevious ? 'SHORT' : 'NEUTRAL';
  const hourlyStructure = structureDirection(klines1h);
  const swings = getSwingPoints(klines15m, 40, 2);
  const priorHigh = Math.max(...klines15m.slice(-21, -1).map(k => k.high));
  const priorLow = Math.min(...klines15m.slice(-21, -1).map(k => k.low));
  const bullishBreakout = close > priorHigh;
  const bearishBreakout = close < priorLow;
  const closeReturns = closes.slice(1).map((value, index) =>
    closes[index] > 0 ? (value - closes[index]) / closes[index] : 0
  );
  const volatilityRatio = standardDeviation(closeReturns.slice(-10)) /
    (standardDeviation(closeReturns.slice(-50)) || 1);
  const vciScore = scoreVci(relativeVolume20, atrResult.ratio, volatilityRatio);

  if (relativeVolume20 < V7_CONFIG.minRelativeVolume20) {
    return { signal: null, status: 'NO_SIGNAL', reason: `RVOL20 ${relativeVolume20.toFixed(2)}x below 1.8x` };
  }
  if (atrResult.ratio < V7_CONFIG.minAtrExpansion) {
    return { signal: null, status: 'NO_SIGNAL', reason: `ATR expansion ${atrResult.ratio.toFixed(2)}x below 1.10x` };
  }
  if (absoluteVwapDistance < V7_CONFIG.minVwapDistancePct ||
      absoluteVwapDistance > V7_CONFIG.maxVwapDistancePct) {
    return { signal: null, status: 'NO_SIGNAL', reason: `VWAP distance ${absoluteVwapDistance.toFixed(2)}% outside 2–35%` };
  }
  if (vciScore < V7_CONFIG.minVciScore) {
    return { signal: null, status: 'NO_SIGNAL', reason: `VCI score ${vciScore.toFixed(1)} below 60` };
  }

  let side: 'LONG' | 'SHORT' | null = null;
  if (macroTrend === 'LONG' && hourlyTrend === 'LONG' && hourlyMomentum === 'LONG' &&
      hourlyStructure === 'LONG' &&
      rsi >= V7_CONFIG.longRsiMin && rsi <= V7_CONFIG.longRsiMax &&
      vwapDistancePct < 0 && macdNow > macdPrevious) {
    side = 'LONG';
  } else if (macroTrend === 'SHORT' && hourlyTrend === 'SHORT' && hourlyMomentum === 'SHORT' &&
      hourlyStructure === 'SHORT' &&
      rsi >= V7_CONFIG.shortRsiMin && rsi <= V7_CONFIG.shortRsiMax &&
      vwapDistancePct > 0 && macdNow < macdPrevious) {
    side = 'SHORT';
  }
  if (!side) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `MTF/entry gates not aligned (4h ${macroTrend}, 1h ${hourlyTrend}, 1h momentum ${hourlyMomentum}, RSI ${rsi.toFixed(1)})`
    };
  }

  const direction = side === 'LONG' ? 1 : -1;
  const macdAligned = side === 'LONG' ? macdNow > macdPrevious : macdNow < macdPrevious;
  const macdSignAligned = side === 'LONG' ? macdNow > 0 : macdNow < 0;
  let macdScore = macdAligned ? (macdSignAligned ? 100 : 75) : 25;
  // 15m EMA20/EMA50 are the entry-timeframe trend-quality adjustment, not a new hard gate.
  macdScore = clamp(macdScore + (entryEmaTrend === side ? 10 : -20));
  const vwapScore = clamp(100 - Math.abs(absoluteVwapDistance - 8) * 2.5, 35, 100);
  const rsiTarget = side === 'LONG' ? 35 : 67;
  const rsiScore = clamp(100 - Math.abs(rsi - rsiTarget) * 2.7, 25, 100);
  const volumeScore = clamp(((relativeVolume20 - 1) / 2.5) * 100);
  const atrScore = clamp(((atrResult.ratio - 1) / 0.5) * 100);
  const totalScore = Math.round(
    vciScore * V7_CONFIG.scoreWeights.vci +
    vwapScore * V7_CONFIG.scoreWeights.vwap +
    macdScore * V7_CONFIG.scoreWeights.macd +
    rsiScore * V7_CONFIG.scoreWeights.rsi +
    volumeScore * V7_CONFIG.scoreWeights.volume +
    atrScore * V7_CONFIG.scoreWeights.atr
  );

  if (totalScore < V7_CONFIG.minTotalScore) {
    return { signal: null, status: 'NO_SIGNAL', reason: `Total score ${totalScore} below 65`, score: totalScore, side };
  }

  const swingStructure = hourlyStructure === side ? 'aligned' : 'mixed';
  const breakout = side === 'LONG' ? bullishBreakout : bearishBreakout;
  const [tp1Multiple, tp2Multiple, tp3Multiple] = V7_CONFIG.takeProfitAtrMultiples;
  const riskLevels = optimizeTpSlLevels({
    side,
    entryPrice: close,
    atr,
    klines15m,
    baseSlAtrMult: V7_CONFIG.atrStopMultiple,
    tp1AtrMult: tp1Multiple,
    tp2AtrMult: tp2Multiple,
    tp3AtrMult: tp3Multiple,
    minSlPct: 0.008,
    maxSlPct: 0.08,
    minTp1R: 1.25,
    minTp2R: 2.2,
    minTp3R: 3.4,
  });

  const normalizedSymbol = normalizeSymbol(symbol);
  const strategyId = 'v7.0-adaptive-mtf-scanner';
  const timeframe = '15m';
  const intervalMs = getTimeframeIntervalMs(timeframe);
  const barCloseTime = getBarCloseTime(last.time, intervalMs);

  const signal: Signal = {
    id: buildDeterministicSignalId(normalizedSymbol, strategyId, timeframe, barCloseTime),
    symbol: normalizedSymbol,
    type: side,
    strategy_name: 'Alpha Radar V7.0 Adaptive Momentum Engine',
    phase: 'scanner',
    score: totalScore,
    positionSize: 0,
    price: close,
    timestamp: barCloseTime,
    signal_timeframe: timeframe,
    signal_bar_close_time: barCloseTime,
    signal_reference_price: close,
    vol_mult: relativeVolume20,
    vci: vciScore,
    indicators: {
      rsi,
      stoch_rsi: 0,
      bb_pos: 0.5,
      vwap_dist: vwapDistancePct,
      vol_mult: relativeVolume20,
      candle_pct: ticker?.priceChangePercent || 0,
      atr,
      price_vol_corr: 0
    },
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
      time_stop_ms: 0,
      highestPriceSinceEntry: close,
      lowestPriceSinceEntry: close
    },
    strategy: strategyId,
    entryQuality: totalScore,
    reason: `V7.0 ${side} | score=${totalScore} | VCI=${vciScore.toFixed(1)} | RSI15m=${rsi.toFixed(1)} | RVOL20=${relativeVolume20.toFixed(2)}x | ATRexp=${atrResult.ratio.toFixed(2)}x | 15m EMA20/50=${entryEmaTrend} | 1h=${hourlyTrend}/momentum-${hourlyMomentum}/structure-${swingStructure} | 4h=${macroTrend} | ${breakout ? 'breakout-confirmed' : 'no-breakout'} | SL=-${riskLevels.risk_pct.toFixed(2)}% (${riskLevels.sl_source}), R:R=${riskLevels.rr1}R/${riskLevels.rr2}R/${riskLevels.rr3}R`,
    risk_ok: true
  };
  (signal as any).timeframes = { entry: '15m', confirmation: '1h', macro: '4h' };
  (signal as any).ema20_15m = ema20_15m;
  (signal as any).ema50_15m = ema50_15m;
  (signal as any).entryEmaTrend = entryEmaTrend;
  (signal as any).swingHigh15m = swings.highs.at(-1) || null;
  (signal as any).swingLow15m = swings.lows.at(-1) || null;
  (signal as any).breakoutConfirmed = breakout;
  return { signal, status: 'SIGNAL', reason: signal.reason, score: totalScore, side };
}
