import { Kline, Signal, Ticker } from '../../types';
import {
  calculateATR,
  calculateBollingerBands,
  calculateEMA,
  calculateRSI,
  calculateRollingVWAP,
  calculateVolumeMultiplier,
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
 * Alpha Radar — Volatility Squeeze Breakout Entry Strategy
 *
 * Captures range-expansion breakouts following Bollinger Band compression on 15m,
 * confirmed by relative volume expansion, RSI momentum, and 1h/4h EMA alignment.
 *
 * SCANNER ONLY: produces signal candidates and directional ATR risk levels;
 * never submits, modifies, or cancels exchange orders.
 */
export const SQUEEZE_BREAKOUT_CONFIG = {
  requiredCandles: 200,
  minQuoteVolumeUsd: 20_000_000,
  bbPeriod: 20,
  bbStdDev: 2,
  squeezeLookbackBars: 80,
  squeezeCompressionWindow: 12,
  maxSqueezeRatio: 0.80,
  swingLookbackBars: 16,
  minRelativeVolume20: 1.75,
  longRsiMin: 52,
  longRsiMax: 72,
  shortRsiMin: 28,
  shortRsiMax: 48,
  minScore: 72,
  maxVwapExtensionPct: 3.5,
  minBreakoutBodyRatio: 0.35,
  slAtrMultiple: 1.8,
  tpAtrMultiples: [2.2, 3.8, 5.5] as const,
};

export interface SqueezeBreakoutEvaluation {
  signal: Signal | null;
  status: 'SIGNAL' | 'NO_SIGNAL' | 'INSUFFICIENT_DATA' | 'LOW_LIQUIDITY' | 'INVALID_DATA';
  reason: string;
  score?: number;
  side?: 'LONG' | 'SHORT';
}

const clamp = (value: number, min = 0, max = 100): number =>
  Math.max(min, Math.min(max, Number.isFinite(value) ? value : 0));

function median(values: number[]): number {
  const valid = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!valid.length) return 0;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0 ? (valid[mid - 1] + valid[mid]) / 2 : valid[mid];
}

export function computeEmaTrend(klines: Kline[]): 'LONG' | 'SHORT' | 'NEUTRAL' {
  const closes = klines.map((k) => k.close);
  const ema20 = calculateEMA(closes, 20).at(-1) ?? NaN;
  const ema50 = calculateEMA(closes, 50).at(-1) ?? NaN;
  const close = closes.at(-1) ?? 0;
  if (!Number.isFinite(ema20) || !Number.isFinite(ema50)) return 'NEUTRAL';
  if (ema20 > ema50 && close > ema20) return 'LONG';
  if (ema20 < ema50 && close < ema20) return 'SHORT';
  return 'NEUTRAL';
}

const emaTrend = computeEmaTrend;

export interface SqueezeEvaluationOptions {
  flags?: Partial<Phase2Flags>;
  /**
   * Reject setups whose natural ATR stop (slAtrMultiple x ATR / price) is wider than this percent.
   * Defaults to SQUEEZE_MAX_STOP_PCT (4.0). 0 disables. The 12-day live audit showed fat-tail
   * stop-outs (-6.5% to -9.8%) on high-ATR thin altcoins; rejecting them keeps R:R intact, whereas
   * clamping the stop tighter would only raise the stop-out rate.
   */
  maxNaturalStopPct?: number;
  /**
   * Optional BTC higher-timeframe regime ('LONG' | 'SHORT' | 'NEUTRAL').
   * When set, non-BTC altcoin breakouts opposing confirmed BTC trend are blocked.
   */
  btcTrend?: 'LONG' | 'SHORT' | 'NEUTRAL';
}

export const DEFAULT_SQUEEZE_MAX_NATURAL_STOP_PCT = 4.0;

export function resolveSqueezeMaxNaturalStopPct(
  override?: number,
  env: Record<string, string | undefined> = process.env
): number {
  const envVal = env.SQUEEZE_MAX_STOP_PCT?.trim();
  const raw = override ?? (envVal ? Number(envVal) : NaN);
  if (Number.isFinite(raw) && raw >= 0) return raw;
  return DEFAULT_SQUEEZE_MAX_NATURAL_STOP_PCT;
}

export function evaluateSqueezeBreakout(
  symbol: string,
  klines15m: Kline[],
  klines1h: Kline[],
  klines4h: Kline[],
  ticker?: Ticker,
  options?: SqueezeEvaluationOptions
): SqueezeBreakoutEvaluation {
  if ([klines15m, klines1h, klines4h].some((s) => s.length < SQUEEZE_BREAKOUT_CONFIG.requiredCandles)) {
    return {
      signal: null,
      status: 'INSUFFICIENT_DATA',
      reason: `${symbol}: Squeeze Breakout requires 200 candles on 15m, 1h and 4h`,
    };
  }

  if (ticker && ticker.quoteVolume < SQUEEZE_BREAKOUT_CONFIG.minQuoteVolumeUsd) {
    return {
      signal: null,
      status: 'LOW_LIQUIDITY',
      reason: `${symbol}: 24h quote volume below USD ${SQUEEZE_BREAKOUT_CONFIG.minQuoteVolumeUsd.toLocaleString()}`,
    };
  }

  const closes = klines15m.map((k) => k.close);
  const last = klines15m.at(-1)!;
  const close = last.close;
  const atr = calculateATR(klines15m, 14);
  const vwap = calculateRollingVWAP(klines15m, 96);
  const bb = calculateBollingerBands(
    closes,
    SQUEEZE_BREAKOUT_CONFIG.bbPeriod,
    SQUEEZE_BREAKOUT_CONFIG.bbStdDev
  );

  const upperNow = bb.upper.at(-1) ?? NaN;
  const lowerNow = bb.lower.at(-1) ?? NaN;
  const midNow = bb.sma.at(-1) ?? NaN;

  if (
    ![close, atr, vwap, upperNow, lowerNow, midNow].every(Number.isFinite) ||
    close <= 0 ||
    atr <= 0 ||
    vwap <= 0 ||
    midNow <= 0
  ) {
    return {
      signal: null,
      status: 'INVALID_DATA',
      reason: `${symbol}: Non-finite technical values for Squeeze Breakout`,
    };
  }

  // Bandwidth series over recent lookback to verify Bollinger squeeze preceded expansion
  const bandwidths: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    const u = bb.upper[i];
    const l = bb.lower[i];
    const m = bb.sma[i];
    if (Number.isFinite(u) && Number.isFinite(l) && Number.isFinite(m) && m > 0) {
      bandwidths.push((u - l) / m);
    }
  }

  if (bandwidths.length < SQUEEZE_BREAKOUT_CONFIG.squeezeLookbackBars) {
    return {
      signal: null,
      status: 'INSUFFICIENT_DATA',
      reason: `${symbol}: Insufficient Bollinger history for squeeze calculation`,
    };
  }

  const baselineWidths = bandwidths.slice(-SQUEEZE_BREAKOUT_CONFIG.squeezeLookbackBars, -1);
  const priorSqueezeWindow = bandwidths.slice(-SQUEEZE_BREAKOUT_CONFIG.squeezeCompressionWindow - 1, -1);
  const medianWidth = median(baselineWidths);
  const minPriorWidth = priorSqueezeWindow.length ? Math.min(...priorSqueezeWindow) : Infinity;
  const squeezeRatio = medianWidth > 0 ? minPriorWidth / medianWidth : 1;

  if (squeezeRatio > SQUEEZE_BREAKOUT_CONFIG.maxSqueezeRatio) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `${symbol}: No Bollinger squeeze prior to bar (ratio ${squeezeRatio.toFixed(2)} > ${SQUEEZE_BREAKOUT_CONFIG.maxSqueezeRatio})`,
    };
  }

  const rvol20 = calculateVolumeMultiplier(klines15m, 20);
  if (rvol20 < SQUEEZE_BREAKOUT_CONFIG.minRelativeVolume20) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `${symbol}: RVOL20 ${rvol20.toFixed(2)}x below ${SQUEEZE_BREAKOUT_CONFIG.minRelativeVolume20}x breakout gate`,
    };
  }

  const rsi = calculateRSI(closes, 14).at(-1) ?? 50;
  const swingWindow = klines15m.slice(-SQUEEZE_BREAKOUT_CONFIG.swingLookbackBars - 1, -1);
  const priorSwingHigh = Math.max(...swingWindow.map((k) => k.high));
  const priorSwingLow = Math.min(...swingWindow.map((k) => k.low));

  const trend1h = emaTrend(klines1h);
  const trend4h = emaTrend(klines4h);
  const barRange = Math.max(last.high - last.low, 1e-9);
  const bodyRatio = Math.abs(close - last.open) / barRange;
  const closePosInBar = (close - last.low) / barRange;
  const vwapDistPct = ((close - vwap) / vwap) * 100;

  const isBullBreakout =
    close > upperNow &&
    close > priorSwingHigh &&
    close > last.open &&
    bodyRatio >= SQUEEZE_BREAKOUT_CONFIG.minBreakoutBodyRatio &&
    closePosInBar >= 0.65 &&
    rsi >= SQUEEZE_BREAKOUT_CONFIG.longRsiMin &&
    rsi <= SQUEEZE_BREAKOUT_CONFIG.longRsiMax &&
    trend1h === 'LONG' &&
    trend4h === 'LONG';

  const isBearBreakout =
    close < lowerNow &&
    close < priorSwingLow &&
    close < last.open &&
    bodyRatio >= SQUEEZE_BREAKOUT_CONFIG.minBreakoutBodyRatio &&
    closePosInBar <= 0.35 &&
    rsi >= SQUEEZE_BREAKOUT_CONFIG.shortRsiMin &&
    rsi <= SQUEEZE_BREAKOUT_CONFIG.shortRsiMax &&
    trend1h === 'SHORT' &&
    trend4h === 'SHORT';

  if (!isBullBreakout && !isBearBreakout) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `${symbol}: Squeeze active (ratio ${squeezeRatio.toFixed(2)}) but breakout/MTF/candle gates not triggered`,
    };
  }

  const side: 'LONG' | 'SHORT' = isBullBreakout ? 'LONG' : 'SHORT';

  // Block chasing breakouts already overextended past 24h VWAP in the breakout direction
  if (
    (side === 'LONG' && vwapDistPct > SQUEEZE_BREAKOUT_CONFIG.maxVwapExtensionPct) ||
    (side === 'SHORT' && vwapDistPct < -SQUEEZE_BREAKOUT_CONFIG.maxVwapExtensionPct)
  ) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `${symbol}: Squeeze breakout ${side} overextended from VWAP (${vwapDistPct.toFixed(2)}% > ${SQUEEZE_BREAKOUT_CONFIG.maxVwapExtensionPct}%)`,
      side,
    };
  }

  // Block altcoin breakouts opposing confirmed BTC higher-timeframe trend
  const normSym = normalizeSymbol(symbol);
  if (
    normSym !== 'BTCUSDT' &&
    options?.btcTrend &&
    options.btcTrend !== 'NEUTRAL' &&
    options.btcTrend !== side
  ) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `${symbol}: Squeeze breakout ${side} blocked by opposing BTC regime (${options.btcTrend})`,
      side,
    };
  }

  // Weighted quality score (0-100)
  const squeezeScore = clamp(((SQUEEZE_BREAKOUT_CONFIG.maxSqueezeRatio - squeezeRatio) / 0.45) * 100, 40, 100);
  const volumeScore = clamp(((rvol20 - 1) / 2.2) * 100, 40, 100);
  const bbPenetrationPct =
    side === 'LONG' ? ((close - upperNow) / upperNow) * 100 : ((lowerNow - close) / lowerNow) * 100;
  const breakoutScore = clamp(55 + bbPenetrationPct * 35, 55, 100);
  const mtfScore = trend4h === side ? 100 : 75;
  const rsiIdeal = side === 'LONG' ? 62 : 38;
  const rsiScore = clamp(100 - Math.abs(rsi - rsiIdeal) * 2.5, 45, 100);

  const totalScore = Math.round(
    squeezeScore * 0.25 +
      volumeScore * 0.25 +
      breakoutScore * 0.2 +
      mtfScore * 0.15 +
      rsiScore * 0.15
  );

  if (totalScore < SQUEEZE_BREAKOUT_CONFIG.minScore) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `${symbol}: Squeeze breakout score ${totalScore} below ${SQUEEZE_BREAKOUT_CONFIG.minScore}`,
      score: totalScore,
      side,
    };
  }

  const maxNaturalStopPct = resolveSqueezeMaxNaturalStopPct(options?.maxNaturalStopPct);
  const naturalStopPct = ((SQUEEZE_BREAKOUT_CONFIG.slAtrMultiple * atr) / close) * 100;
  if (maxNaturalStopPct > 0 && naturalStopPct > maxNaturalStopPct) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      reason: `${symbol}: Squeeze breakout ATR stop ${naturalStopPct.toFixed(2)}% exceeds ${maxNaturalStopPct.toFixed(2)}% cap (STOP_TOO_WIDE)`,
      score: totalScore,
      side,
    };
  }

  const bandSpan = upperNow - lowerNow;
  const bbPos = bandSpan > 0 ? (close - lowerNow) / bandSpan : 0.5;
  const vciComposite = clamp(volumeScore * 0.55 + squeezeScore * 0.45);

  const [tp1Mult, tp2Mult, tp3Mult] = SQUEEZE_BREAKOUT_CONFIG.tpAtrMultiples;
  const riskLevels = optimizeTpSlLevels({
    side,
    entryPrice: close,
    atr,
    klines15m,
    baseSlAtrMult: SQUEEZE_BREAKOUT_CONFIG.slAtrMultiple,
    tp1AtrMult: tp1Mult,
    tp2AtrMult: tp2Mult,
    tp3AtrMult: tp3Mult,
    minSlPct: 0.009, // Protect tight Bollinger squeeze entries from noise wicks
    maxSlPct: 0.075,
    minTp1R: 1.25,
    minTp2R: 2.2,
    minTp3R: 3.4,
  });

  const normalizedSymbol = normalizeSymbol(symbol);
  const strategyId = 'squeeze-breakout-v1';
  const timeframe = '15m';
  const intervalMs = getTimeframeIntervalMs(timeframe);
  const barCloseTime = getBarCloseTime(last.time, intervalMs);

  const signal: Signal = {
    id: buildDeterministicSignalId(normalizedSymbol, strategyId, timeframe, barCloseTime),
    symbol: normalizedSymbol,
    type: side,
    strategy_name: 'Alpha Radar Squeeze Breakout',
    phase: 'breakout',
    score: totalScore,
    positionSize: 0,
    price: close,
    timestamp: barCloseTime,
    signal_timeframe: timeframe,
    signal_bar_close_time: barCloseTime,
    signal_reference_price: close,
    vol_mult: rvol20,
    vci: vciComposite,
    indicators: {
      rsi,
      stoch_rsi: 0,
      bb_pos: bbPos,
      vwap_dist: vwapDistPct,
      vol_mult: rvol20,
      candle_pct: ticker?.priceChangePercent ?? 0,
      atr,
      price_vol_corr: 0,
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
      lowestPriceSinceEntry: close,
    },
    strategy: strategyId,
    entryQuality: totalScore,
    reason: `Squeeze Breakout ${side} | score=${totalScore} | BB squeeze=${squeezeRatio.toFixed(2)} | RVOL20=${rvol20.toFixed(2)}x | RSI15m=${rsi.toFixed(1)} | 1h=${trend1h}, 4h=${trend4h} | SL=-${riskLevels.risk_pct.toFixed(2)}% (${riskLevels.sl_source}), R:R=${riskLevels.rr1}R/${riskLevels.rr2}R/${riskLevels.rr3}R`,
    risk_ok: true,
  };

  return { signal, status: 'SIGNAL', reason: signal.reason, score: totalScore, side };
}
