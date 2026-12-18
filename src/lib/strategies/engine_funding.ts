/**
 * Alpha Radar — Optimized Funding Squeeze Engine
 *
 * Strategy: Extreme perpetual funding rates paired with Mark-Index basis skew,
 * rising Open Interest (crowded positioning), 8h settlement proximity, and
 * 1h/4h regime exhaustion predict high-probability short-squeezes (funding < 0)
 * or long-squeezes (funding > 0).
 *
 * SCANNER ONLY: no order execution is performed.
 */

import { Kline, Signal, Ticker } from '../../types';
import {
  calculateATR,
  calculateEMA,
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

export type FundingPresetId = 'strict_sniper' | 'balanced' | 'pre_settlement';

export interface FundingPresetConfig {
  id: FundingPresetId;
  label: string;
  description: string;
  extremeShortFundingThreshold: number;
  extremeLongFundingThreshold: number;
  minAbsFundingRate: number;
  minBasisAbsPct: number;
  maxMinutesToSettlement: number | null;
  minOiVelocity: number;
  requireMtfExhaustion: boolean;
  maxVwapDistPct: number;
  minVolumeMult: number;
  minConfidence: number;
  slAtrMult: number;
  tp1AtrMult: number;
  tp2AtrMult: number;
  tp3AtrMult: number;
  minQuoteVolumeUsd: number;
  vwapPeriodBars: number;
}

export const FUNDING_PRESETS: Record<FundingPresetId, FundingPresetConfig> = {
  strict_sniper: {
    id: 'strict_sniper',
    label: 'Strict Sniper',
    description:
      'Default high-selectivity profile requiring deep funding skew, aligned Mark-Index basis, +2% 4h OI crowding, $20M+ liquidity, 4% max natural stop, and confirmed reversal turn.',
    extremeShortFundingThreshold: -0.00075, // -0.075% per 8h
    extremeLongFundingThreshold: 0.00075,   // +0.075% per 8h
    minAbsFundingRate: 0.00075,
    minBasisAbsPct: 0.03,
    maxMinutesToSettlement: null,
    minOiVelocity: 0.02, // +2.0% 4h OI buildup
    requireMtfExhaustion: true,
    maxVwapDistPct: 5.5,
    minVolumeMult: 1.65,
    minConfidence: 76,
    slAtrMult: 1.8,
    tp1AtrMult: 1.8,
    tp2AtrMult: 3.4,
    tp3AtrMult: 5.2,
    minQuoteVolumeUsd: 20_000_000,
    vwapPeriodBars: 96,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced Institutional',
    description:
      'Moderate funding and OI crowding thresholds with $20M+ liquidity, 4% stop cap, and MTF protections.',
    extremeShortFundingThreshold: -0.00055,
    extremeLongFundingThreshold: 0.00055,
    minAbsFundingRate: 0.00055,
    minBasisAbsPct: 0.02,
    maxMinutesToSettlement: null,
    minOiVelocity: 0.01, // +1.0% 4h OI buildup
    requireMtfExhaustion: true,
    maxVwapDistPct: 5.5,
    minVolumeMult: 1.45,
    minConfidence: 70,
    slAtrMult: 1.9,
    tp1AtrMult: 1.9,
    tp2AtrMult: 3.5,
    tp3AtrMult: 5.5,
    minQuoteVolumeUsd: 20_000_000,
    vwapPeriodBars: 96,
  },
  pre_settlement: {
    id: 'pre_settlement',
    label: 'Pre-Settlement Burst',
    description:
      'Focuses strictly on the final 150 minutes before the 8h funding payout on $20M+ liquid pairs.',
    extremeShortFundingThreshold: -0.0006,
    extremeLongFundingThreshold: 0.0006,
    minAbsFundingRate: 0.0006,
    minBasisAbsPct: 0.025,
    maxMinutesToSettlement: 150,
    minOiVelocity: 0.015,
    requireMtfExhaustion: true,
    maxVwapDistPct: 5.0,
    minVolumeMult: 1.5,
    minConfidence: 72,
    slAtrMult: 1.8,
    tp1AtrMult: 1.8,
    tp2AtrMult: 3.4,
    tp3AtrMult: 5.2,
    minQuoteVolumeUsd: 20_000_000,
    vwapPeriodBars: 96,
  },
};

export const DEFAULT_FUNDING_PRESET: FundingPresetId = 'strict_sniper';
export const FUNDING_CONFIG = FUNDING_PRESETS.strict_sniper;
export const DEFAULT_FUNDING_MAX_NATURAL_STOP_PCT = 4.0;

export function resolveFundingMaxNaturalStopPct(
  override?: number,
  env: Record<string, string | undefined> = process.env
): number {
  const envVal = env.FUNDING_MAX_STOP_PCT?.trim();
  const raw = override ?? (envVal ? Number(envVal) : NaN);
  if (Number.isFinite(raw) && raw >= 0) return raw;
  return DEFAULT_FUNDING_MAX_NATURAL_STOP_PCT;
}

export function resolveFundingPreset(preset?: FundingPresetId | FundingPresetConfig): FundingPresetConfig {
  if (!preset) return FUNDING_PRESETS[DEFAULT_FUNDING_PRESET];
  if (typeof preset === 'string') {
    return FUNDING_PRESETS[preset] || FUNDING_PRESETS[DEFAULT_FUNDING_PRESET];
  }
  return preset;
}

export type FundingGateStage =
  | 'LIQUIDITY'
  | 'DATA'
  | 'FUNDING_RATE'
  | 'SETTLEMENT_WINDOW'
  | 'BASIS_MISMATCH'
  | 'MTF_REGIME'
  | 'BTC_REGIME'
  | 'OI_CROWDING'
  | 'CANDLE_TRIGGER'
  | 'VWAP_DIST'
  | 'VOLUME'
  | 'CONFIDENCE'
  | 'STOP_TOO_WIDE'
  | 'QUALIFIED';

export interface FundingEvaluationContext {
  klines1h?: Kline[];
  klines4h?: Kline[];
  markPrice?: number;
  indexPrice?: number;
  basisPct?: number;
  minutesToSettlement?: number;
  oiVelocity?: number | null;
  preset?: FundingPresetId | FundingPresetConfig;
  flags?: Partial<Phase2Flags>;
  btcTrend?: 'LONG' | 'SHORT' | 'NEUTRAL';
  maxNaturalStopPct?: number;
}

export interface FundingEvaluation {
  signal: Signal | null;
  status: 'SIGNAL' | 'NO_SIGNAL' | 'INSUFFICIENT_DATA' | 'LOW_LIQUIDITY' | 'INVALID_DATA';
  gateStage: FundingGateStage;
  reason: string;
  score?: number;
  side?: 'LONG' | 'SHORT';
  basisPct?: number;
  oiVelocity?: number | null;
  minutesToSettlement?: number;
}

export function isFundingPreScreenCandidate(
  fundingRate: number | undefined,
  ticker: Ticker | undefined,
  preset?: FundingPresetId | FundingPresetConfig
): boolean {
  if (fundingRate === undefined || !Number.isFinite(fundingRate) || !ticker) return false;
  const config = resolveFundingPreset(preset);
  if (ticker.quoteVolume < config.minQuoteVolumeUsd) return false;
  return (
    fundingRate <= config.extremeShortFundingThreshold ||
    fundingRate >= config.extremeLongFundingThreshold
  );
}

/**
 * Evaluate a symbol for an optimized multi-factor funding-squeeze setup.
 */
export function evaluateFundingSqueeze(
  symbol: string,
  klines15m: Kline[],
  ticker: Ticker | undefined,
  fundingRate: number,
  prevFunding?: number,
  context?: FundingEvaluationContext
): FundingEvaluation {
  const config = resolveFundingPreset(context?.preset);
  const basisPct = context?.basisPct;
  const minutesToSettlement = context?.minutesToSettlement;
  const oiVelocity = context?.oiVelocity;

  // ── 1. Liquidity gate ────────────────────────────────────────────────────
  if (!ticker || ticker.quoteVolume < config.minQuoteVolumeUsd) {
    return {
      signal: null,
      status: 'LOW_LIQUIDITY',
      gateStage: 'LIQUIDITY',
      reason: `${symbol}: 24h quote volume below USD ${config.minQuoteVolumeUsd.toLocaleString()}`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 2. Data sufficiency ──────────────────────────────────────────────────
  if (klines15m.length < 50) {
    return {
      signal: null,
      status: 'INSUFFICIENT_DATA',
      gateStage: 'DATA',
      reason: `${symbol}: need at least 50 candles, got ${klines15m.length}`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 3. Funding extremity gate ────────────────────────────────────────────
  const absRate = Math.abs(fundingRate);
  if (absRate < config.minAbsFundingRate) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'FUNDING_RATE',
      reason: `${symbol}: funding rate |${(fundingRate * 100).toFixed(4)}%| below ${(config.minAbsFundingRate * 100).toFixed(3)}% threshold`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  let squeezeSide: 'LONG' | 'SHORT' | null = null;
  if (fundingRate <= config.extremeShortFundingThreshold) {
    squeezeSide = 'LONG';
  } else if (fundingRate >= config.extremeLongFundingThreshold) {
    squeezeSide = 'SHORT';
  }
  if (!squeezeSide) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'FUNDING_RATE',
      reason: `${symbol}: funding rate ${(fundingRate * 100).toFixed(4)}% not extreme enough`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 4. 8h Settlement window gate (if preset enforces countdown window) ──
  if (
    config.maxMinutesToSettlement !== null &&
    minutesToSettlement !== undefined &&
    Number.isFinite(minutesToSettlement) &&
    minutesToSettlement > config.maxMinutesToSettlement
  ) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'SETTLEMENT_WINDOW',
      side: squeezeSide,
      reason: `${symbol}: ${Math.round(minutesToSettlement)}m to settlement exceeds ${config.maxMinutesToSettlement}m window`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 5. Mark-Index price basis confirmation ───────────────────────────────
  if (basisPct !== undefined && Number.isFinite(basisPct)) {
    if (squeezeSide === 'LONG' && basisPct > -config.minBasisAbsPct) {
      return {
        signal: null,
        status: 'NO_SIGNAL',
        gateStage: 'BASIS_MISMATCH',
        side: squeezeSide,
        reason: `${symbol}: LONG squeeze blocked — perp basis ${basisPct.toFixed(3)}% lacks discount (need <= -${config.minBasisAbsPct.toFixed(3)}%)`,
        basisPct,
        oiVelocity,
        minutesToSettlement,
      };
    }
    if (squeezeSide === 'SHORT' && basisPct < config.minBasisAbsPct) {
      return {
        signal: null,
        status: 'NO_SIGNAL',
        gateStage: 'BASIS_MISMATCH',
        side: squeezeSide,
        reason: `${symbol}: SHORT squeeze blocked — perp basis ${basisPct.toFixed(3)}% lacks premium (need >= +${config.minBasisAbsPct.toFixed(3)}%)`,
        basisPct,
        oiVelocity,
        minutesToSettlement,
      };
    }
  }

  // ── 6. 1h & 4h Multi-Timeframe Regime & Exhaustion Gate ──────────────────
  let mtfAlignedBonus = false;
  if (
    config.requireMtfExhaustion &&
    context?.klines1h &&
    context.klines1h.length >= 50 &&
    context?.klines4h &&
    context.klines4h.length >= 50
  ) {
    const closes4h = context.klines4h.map((k) => k.close);
    const ema20_4h = calculateEMA(closes4h, 20).at(-1);
    const ema50_4h = calculateEMA(closes4h, 50).at(-1);

    const closes1h = context.klines1h.map((k) => k.close);
    const ema20_1h = calculateEMA(closes1h, 20).at(-1);
    const last1h = context.klines1h.at(-1)!;
    const prev1h = context.klines1h.at(-2)!;

    if (
      ema20_4h !== undefined &&
      ema50_4h !== undefined &&
      ema20_1h !== undefined
    ) {
      if (squeezeSide === 'LONG') {
        const strongBear4h = ema20_4h < ema50_4h * 0.992;
        const acceleratingDown1h =
          last1h.close < ema20_1h * 0.992 && last1h.close < prev1h.close;
        if (strongBear4h && acceleratingDown1h) {
          return {
            signal: null,
            status: 'NO_SIGNAL',
            gateStage: 'MTF_REGIME',
            side: squeezeSide,
            reason: `${symbol}: LONG squeeze blocked — strong 4h bearish trend & 1h price accelerating lower`,
            basisPct,
            oiVelocity,
            minutesToSettlement,
          };
        }
        if (ema20_4h >= ema50_4h || last1h.close > ema20_1h) {
          mtfAlignedBonus = true;
        }
      } else {
        const strongBull4h = ema20_4h > ema50_4h * 1.008;
        const acceleratingUp1h =
          last1h.close > ema20_1h * 1.008 && last1h.close > prev1h.close;
        if (strongBull4h && acceleratingUp1h) {
          return {
            signal: null,
            status: 'NO_SIGNAL',
            gateStage: 'MTF_REGIME',
            side: squeezeSide,
            reason: `${symbol}: SHORT squeeze blocked — strong 4h bullish trend & 1h price accelerating higher`,
            basisPct,
            oiVelocity,
            minutesToSettlement,
          };
        }
        if (ema20_4h <= ema50_4h || last1h.close < ema20_1h) {
          mtfAlignedBonus = true;
        }
      }
    }
  }

  // ── 6b. BTC Higher-Timeframe Regime Gate (for altcoins) ──────────────────
  if (
    normalizeSymbol(symbol) !== 'BTCUSDT' &&
    context?.btcTrend &&
    context.btcTrend !== 'NEUTRAL' &&
    context.btcTrend !== squeezeSide
  ) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'BTC_REGIME',
      side: squeezeSide,
      reason: `${symbol}: Funding squeeze ${squeezeSide} blocked by opposing BTC regime (${context.btcTrend})`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 7. Open Interest velocity crowding gate ──────────────────────────────
  if (oiVelocity !== undefined) {
    if (oiVelocity === null || !Number.isFinite(oiVelocity) || oiVelocity < config.minOiVelocity) {
      const oiLabel = oiVelocity === null || oiVelocity === undefined ? 'unavailable' : `${(oiVelocity * 100).toFixed(2)}%`;
      return {
        signal: null,
        status: 'NO_SIGNAL',
        gateStage: 'OI_CROWDING',
        side: squeezeSide,
        reason: `${symbol}: 4h OI velocity (${oiLabel}) below +${(config.minOiVelocity * 100).toFixed(1)}% crowding requirement`,
        basisPct,
        oiVelocity,
        minutesToSettlement,
      };
    }
  }

  // ── 8. Technical indicators & 15m reversal turn confirmation ─────────────
  const atr = calculateATR(klines15m, 14);
  const vwap = calculateRollingVWAP(klines15m, config.vwapPeriodBars);
  const lastBar = klines15m.at(-1)!;
  const lastClose = lastBar.close;
  const signedVwapDistPct = vwap > 0 ? ((lastClose - vwap) / vwap) * 100 : 99;
  const vwapDistPct = Math.abs(signedVwapDistPct);
  const volMult = calculateVolumeMultiplier(klines15m, 20);

  if (!Number.isFinite(atr) || atr <= 0) {
    return {
      signal: null,
      status: 'INVALID_DATA',
      gateStage: 'DATA',
      side: squeezeSide,
      reason: `${symbol}: non-finite ATR — flat market`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  const barRange = Math.max(lastBar.high - lastBar.low, 1e-9);
  const closePosInBar = (lastBar.close - lastBar.low) / barRange;
  if (squeezeSide === 'LONG') {
    const bullishClose = lastBar.close > lastBar.open && closePosInBar >= 0.5;
    const lowerWickRatio = (Math.min(lastBar.open, lastBar.close) - lastBar.low) / barRange;
    const strongHammer = lowerWickRatio >= 0.55 && closePosInBar >= 0.5;
    if (!bullishClose && !strongHammer) {
      return {
        signal: null,
        status: 'NO_SIGNAL',
        gateStage: 'CANDLE_TRIGGER',
        side: squeezeSide,
        reason: `${symbol}: LONG squeeze awaiting bullish 15m close in upper half or lower-wick hammer (no knife-catching)`,
        basisPct,
        oiVelocity,
        minutesToSettlement,
      };
    }
  } else {
    const bearishClose = lastBar.close < lastBar.open && closePosInBar <= 0.5;
    const upperWickRatio = (lastBar.high - Math.max(lastBar.open, lastBar.close)) / barRange;
    const strongShootingStar = upperWickRatio >= 0.55 && closePosInBar <= 0.5;
    if (!bearishClose && !strongShootingStar) {
      return {
        signal: null,
        status: 'NO_SIGNAL',
        gateStage: 'CANDLE_TRIGGER',
        side: squeezeSide,
        reason: `${symbol}: SHORT squeeze awaiting bearish 15m close in lower half or upper-wick rejection`,
        basisPct,
        oiVelocity,
        minutesToSettlement,
      };
    }
  }

  // ── 9. VWAP & Volume confirmation gates ──────────────────────────────────
  if (vwapDistPct > config.maxVwapDistPct) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'VWAP_DIST',
      side: squeezeSide,
      reason: `${symbol}: price ${vwapDistPct.toFixed(1)}% from VWAP (max ${config.maxVwapDistPct}%)`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  if (volMult < config.minVolumeMult) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'VOLUME',
      side: squeezeSide,
      reason: `${symbol}: RVOL ${volMult.toFixed(2)}x below minimum ${config.minVolumeMult}x`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 10. Calibrated 100-pt confidence scoring ─────────────────────────────
  let confidence = 0;

  // Funding extremity (0–30 pts; |0.10%| per 8h = full 30 pts)
  confidence += Math.min(30, (absRate / 0.001) * 30);

  // Funding acceleration (0–10 pts)
  if (prevFunding !== undefined) {
    const rateAcceleration = fundingRate - prevFunding;
    if (squeezeSide === 'LONG' && rateAcceleration < 0) confidence += 10;
    if (squeezeSide === 'SHORT' && rateAcceleration > 0) confidence += 10;
  }

  // Mark-Index Basis confirmation (0–15 pts; 0.08% spread = full 15 pts)
  if (basisPct !== undefined && Number.isFinite(basisPct)) {
    confidence += Math.min(15, (Math.abs(basisPct) / 0.08) * 15);
  } else {
    confidence += 6;
  }

  // Open Interest crowding velocity (0–20 pts; +6% 4h OI buildup = full 20 pts)
  if (typeof oiVelocity === 'number' && Number.isFinite(oiVelocity) && oiVelocity > 0) {
    confidence += Math.min(20, (oiVelocity / 0.06) * 20);
  } else if (oiVelocity === undefined) {
    confidence += 8;
  }

  // 8h settlement timing proximity (0–10 pts)
  if (minutesToSettlement !== undefined && Number.isFinite(minutesToSettlement)) {
    if (minutesToSettlement <= 60) confidence += 10;
    else if (minutesToSettlement <= 120) confidence += 7;
    else if (minutesToSettlement <= 240) confidence += 4;
    else confidence += 1;
  } else {
    confidence += 4;
  }

  // Volume expansion & MTF alignment (0–15 pts)
  const volScore = Math.min(8, Math.max(0, (volMult - 1) * 4));
  const mtfScore = mtfAlignedBonus ? 7 : 3;
  confidence += volScore + mtfScore;

  confidence = Math.min(100, confidence);

  if (confidence < config.minConfidence) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'CONFIDENCE',
      side: squeezeSide,
      score: Math.round(confidence),
      reason: `${symbol}: confidence ${confidence.toFixed(0)}% below minimum ${config.minConfidence}% (${config.label})`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 10b. Natural ATR stop-width guard (reject fat-tail volatile setups) ──
  const maxNaturalStopPct = resolveFundingMaxNaturalStopPct(context?.maxNaturalStopPct);
  const naturalStopPct = ((config.slAtrMult * atr) / lastClose) * 100;
  if (maxNaturalStopPct > 0 && naturalStopPct > maxNaturalStopPct) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'STOP_TOO_WIDE',
      side: squeezeSide,
      score: Math.round(confidence),
      reason: `${symbol}: Funding squeeze ATR stop ${naturalStopPct.toFixed(2)}% exceeds ${maxNaturalStopPct.toFixed(2)}% cap (STOP_TOO_WIDE)`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

  // ── 11. Risk levels (structure-aware + R:R validated) ───────────────────
  const riskLevels = optimizeTpSlLevels({
    side: squeezeSide,
    entryPrice: lastClose,
    atr,
    klines15m,
    baseSlAtrMult: config.slAtrMult,
    tp1AtrMult: config.tp1AtrMult,
    tp2AtrMult: config.tp2AtrMult,
    tp3AtrMult: config.tp3AtrMult,
    minSlPct: 0.009,
    maxSlPct: 0.04,
    minTp1R: 1.25,
    minTp2R: 2.2,
    minTp3R: 3.3,
    vwapTarget: vwap,
  });

  const oiText =
    typeof oiVelocity === 'number' && Number.isFinite(oiVelocity)
      ? ` | OI=${oiVelocity >= 0 ? '+' : ''}${(oiVelocity * 100).toFixed(1)}%`
      : '';
  const basisText =
    basisPct !== undefined && Number.isFinite(basisPct)
      ? ` | basis=${basisPct >= 0 ? '+' : ''}${basisPct.toFixed(3)}%`
      : '';
  const settleText =
    minutesToSettlement !== undefined && Number.isFinite(minutesToSettlement)
      ? ` | settle=${Math.round(minutesToSettlement)}m`
      : '';

  const normalizedSymbol = normalizeSymbol(symbol);
  const strategyId = 'funding-squeeze-v1';
  const timeframe = '15m';
  const intervalMs = getTimeframeIntervalMs(timeframe);
  const barCloseTime = getBarCloseTime(lastBar.time, intervalMs);

  const signal: Signal = {
    id: buildDeterministicSignalId(normalizedSymbol, strategyId, timeframe, barCloseTime),
    symbol: normalizedSymbol,
    type: squeezeSide,
    strategy_name: 'Alpha Radar Funding Squeeze',
    phase: 'scanner',
    score: Math.round(confidence),
    positionSize: 0,
    price: lastClose,
    timestamp: barCloseTime,
    signal_timeframe: timeframe,
    signal_bar_close_time: barCloseTime,
    signal_reference_price: lastClose,
    vol_mult: volMult,
    indicators: {
      bb_pos: 0.5,
      vwap_dist: ((lastClose - vwap) / vwap) * 100,
      vol_mult: volMult,
      candle_pct: ticker?.priceChangePercent ?? 0,
      atr,
      oi_velocity: typeof oiVelocity === 'number' ? oiVelocity : 0,
      funding_rate: fundingRate,
      basis_pct: basisPct,
      settlement_mins: minutesToSettlement,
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
      highestPriceSinceEntry: lastClose,
      lowestPriceSinceEntry: lastClose,
    },
    strategy: strategyId,
    entryQuality: Math.round(confidence),
    reason: `Funding Squeeze (${config.label}) ${squeezeSide} | rate=${(fundingRate * 100).toFixed(4)}%${basisText}${oiText}${settleText} | RVOL=${volMult.toFixed(2)}x | SL=-${riskLevels.risk_pct.toFixed(2)}% | R:R=${riskLevels.rr1}R/${riskLevels.rr2}R | conf=${Math.round(confidence)}%`,
    risk_ok: true,
  };

  return {
    signal,
    status: 'SIGNAL',
    gateStage: 'QUALIFIED',
    reason: signal.reason,
    score: Math.round(confidence),
    side: squeezeSide,
    basisPct,
    oiVelocity,
    minutesToSettlement,
  };
}
