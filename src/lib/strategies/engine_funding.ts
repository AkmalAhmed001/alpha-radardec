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
  calculateRSI,
  calculateATR,
  calculateEMA,
  calculateRollingVWAP,
  calculateVolumeMultiplier,
} from '../indicators';
import { optimizeTpSlLevels } from '../risk/tp_sl_optimizer';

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
  rsiPeriod: number;
  maxRsiForLong: number;
  minRsiForShort: number;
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
      'Default high-win-rate profile requiring deep funding skew, aligned Mark-Index basis, +2% 4h OI crowding, and 1h/4h exhaustion.',
    extremeShortFundingThreshold: -0.0006, // -0.06% per 8h
    extremeLongFundingThreshold: 0.0006,   // +0.06% per 8h
    minAbsFundingRate: 0.0006,
    minBasisAbsPct: 0.03,
    maxMinutesToSettlement: null,
    minOiVelocity: 0.02, // +2.0% 4h OI buildup
    requireMtfExhaustion: true,
    rsiPeriod: 14,
    maxRsiForLong: 54,
    minRsiForShort: 46,
    maxVwapDistPct: 5.5,
    minVolumeMult: 1.5,
    minConfidence: 72,
    slAtrMult: 2.0,
    tp1AtrMult: 1.6,
    tp2AtrMult: 3.2,
    tp3AtrMult: 5.0,
    minQuoteVolumeUsd: 5_000_000,
    vwapPeriodBars: 96,
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced Institutional',
    description:
      'Moderate funding and OI crowding thresholds capturing wider multi-session squeeze rotations while keeping MTF protections.',
    extremeShortFundingThreshold: -0.00045,
    extremeLongFundingThreshold: 0.00045,
    minAbsFundingRate: 0.00045,
    minBasisAbsPct: 0.015,
    maxMinutesToSettlement: null,
    minOiVelocity: 0.005, // +0.5% 4h OI buildup
    requireMtfExhaustion: true,
    rsiPeriod: 14,
    maxRsiForLong: 58,
    minRsiForShort: 42,
    maxVwapDistPct: 7.0,
    minVolumeMult: 1.35,
    minConfidence: 65,
    slAtrMult: 2.2,
    tp1AtrMult: 1.8,
    tp2AtrMult: 3.5,
    tp3AtrMult: 5.5,
    minQuoteVolumeUsd: 5_000_000,
    vwapPeriodBars: 96,
  },
  pre_settlement: {
    id: 'pre_settlement',
    label: 'Pre-Settlement Burst',
    description:
      'Focuses strictly on the final 150 minutes before the 8h funding payout when carry traders rush to unwind.',
    extremeShortFundingThreshold: -0.0005,
    extremeLongFundingThreshold: 0.0005,
    minAbsFundingRate: 0.0005,
    minBasisAbsPct: 0.025,
    maxMinutesToSettlement: 150,
    minOiVelocity: 0.01,
    requireMtfExhaustion: true,
    rsiPeriod: 14,
    maxRsiForLong: 56,
    minRsiForShort: 44,
    maxVwapDistPct: 6.5,
    minVolumeMult: 1.4,
    minConfidence: 68,
    slAtrMult: 2.0,
    tp1AtrMult: 1.7,
    tp2AtrMult: 3.4,
    tp3AtrMult: 5.2,
    minQuoteVolumeUsd: 5_000_000,
    vwapPeriodBars: 96,
  },
};

export const DEFAULT_FUNDING_PRESET: FundingPresetId = 'strict_sniper';
export const FUNDING_CONFIG = FUNDING_PRESETS.strict_sniper;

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
  | 'OI_CROWDING'
  | 'CANDLE_TRIGGER'
  | 'RSI_EXTREME'
  | 'VWAP_DIST'
  | 'VOLUME'
  | 'CONFIDENCE'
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
    const rsi1h = calculateRSI(closes1h, 14).at(-1);
    const last1h = context.klines1h.at(-1)!;
    const prev1h = context.klines1h.at(-2)!;

    if (
      ema20_4h !== undefined &&
      ema50_4h !== undefined &&
      ema20_1h !== undefined &&
      rsi1h !== undefined
    ) {
      if (squeezeSide === 'LONG') {
        const strongBear4h = ema20_4h < ema50_4h * 0.992;
        const acceleratingDown1h =
          last1h.close < ema20_1h * 0.992 && last1h.close < prev1h.close && rsi1h < 32;
        if (strongBear4h && acceleratingDown1h) {
          return {
            signal: null,
            status: 'NO_SIGNAL',
            gateStage: 'MTF_REGIME',
            side: squeezeSide,
            reason: `${symbol}: LONG squeeze blocked — 4h bearish & 1h RSI ${rsi1h.toFixed(1)} accelerating lower without exhaustion`,
            basisPct,
            oiVelocity,
            minutesToSettlement,
          };
        }
        if (ema20_4h >= ema50_4h || rsi1h > 38) {
          mtfAlignedBonus = true;
        }
      } else {
        const strongBull4h = ema20_4h > ema50_4h * 1.008;
        const acceleratingUp1h =
          last1h.close > ema20_1h * 1.008 && last1h.close > prev1h.close && rsi1h > 68;
        if (strongBull4h && acceleratingUp1h) {
          return {
            signal: null,
            status: 'NO_SIGNAL',
            gateStage: 'MTF_REGIME',
            side: squeezeSide,
            reason: `${symbol}: SHORT squeeze blocked — 4h bullish & 1h RSI ${rsi1h.toFixed(1)} accelerating higher without exhaustion`,
            basisPct,
            oiVelocity,
            minutesToSettlement,
          };
        }
        if (ema20_4h <= ema50_4h || rsi1h < 62) {
          mtfAlignedBonus = true;
        }
      }
    }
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

  // ── 8. Technical indicators & 15m candle confirmation ────────────────────
  const closes = klines15m.map((k) => k.close);
  const rsiArr = calculateRSI(closes, config.rsiPeriod);
  const rsi = rsiArr.at(-1) ?? 50;
  const atr = calculateATR(klines15m, 14);
  const vwap = calculateRollingVWAP(klines15m, config.vwapPeriodBars);
  const lastBar = klines15m.at(-1)!;
  const lastClose = lastBar.close;
  const vwapDistPct = vwap > 0 ? Math.abs((lastClose - vwap) / vwap) * 100 : 99;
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
  if (squeezeSide === 'LONG') {
    const bullishClose = lastBar.close >= lastBar.open;
    const lowerWickRatio = (Math.min(lastBar.open, lastBar.close) - lastBar.low) / barRange;
    if (!bullishClose && lowerWickRatio < 0.5) {
      return {
        signal: null,
        status: 'NO_SIGNAL',
        gateStage: 'CANDLE_TRIGGER',
        side: squeezeSide,
        reason: `${symbol}: LONG squeeze awaiting bullish 15m close or lower-wick rejection`,
        basisPct,
        oiVelocity,
        minutesToSettlement,
      };
    }
  } else {
    const bearishClose = lastBar.close <= lastBar.open;
    const upperWickRatio = (lastBar.high - Math.max(lastBar.open, lastBar.close)) / barRange;
    if (!bearishClose && upperWickRatio < 0.5) {
      return {
        signal: null,
        status: 'NO_SIGNAL',
        gateStage: 'CANDLE_TRIGGER',
        side: squeezeSide,
        reason: `${symbol}: SHORT squeeze awaiting bearish 15m close or upper-wick rejection`,
        basisPct,
        oiVelocity,
        minutesToSettlement,
      };
    }
  }

  // ── 9. RSI, VWAP & Volume confirmation gates ─────────────────────────────
  if (squeezeSide === 'LONG' && rsi > config.maxRsiForLong) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'RSI_EXTREME',
      side: squeezeSide,
      reason: `${symbol}: LONG squeeze blocked — RSI ${rsi.toFixed(1)} overbought (>${config.maxRsiForLong})`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }
  if (squeezeSide === 'SHORT' && rsi < config.minRsiForShort) {
    return {
      signal: null,
      status: 'NO_SIGNAL',
      gateStage: 'RSI_EXTREME',
      side: squeezeSide,
      reason: `${symbol}: SHORT squeeze blocked — RSI ${rsi.toFixed(1)} oversold (<${config.minRsiForShort})`,
      basisPct,
      oiVelocity,
      minutesToSettlement,
    };
  }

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

  // 15m RSI, RVOL & MTF alignment (0–15 pts)
  const rsiScore =
    squeezeSide === 'LONG'
      ? Math.max(0, 6 - (rsi / config.maxRsiForLong) * 6)
      : Math.max(0, ((rsi - config.minRsiForShort) / (100 - config.minRsiForShort)) * 6);
  const volScore = Math.min(5, Math.max(0, (volMult - 1) * 3.5));
  const mtfScore = mtfAlignedBonus ? 4 : 2;
  confidence += rsiScore + volScore + mtfScore;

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
    maxSlPct: 0.08,
    minTp1R: 1.2,
    minTp2R: 2.1,
    minTp3R: 3.2,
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

  const signal: Signal = {
    id: `${symbol}-funding-${Date.now()}`,
    symbol,
    type: squeezeSide,
    strategy_name: 'Alpha Radar Funding Squeeze',
    phase: 'scanner',
    score: Math.round(confidence),
    positionSize: 0,
    price: lastClose,
    timestamp: Date.now(),
    vci: volMult,
    indicators: {
      rsi,
      stoch_rsi: 0,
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
    strategy: 'funding-squeeze-v1',
    entryQuality: Math.round(confidence),
    reason: `Funding Squeeze (${config.label}) ${squeezeSide} | rate=${(fundingRate * 100).toFixed(4)}%${basisText}${oiText}${settleText} | RSI=${rsi.toFixed(1)} | RVOL=${volMult.toFixed(2)}x | SL=-${riskLevels.risk_pct.toFixed(2)}% | R:R=${riskLevels.rr1}R/${riskLevels.rr2}R | conf=${Math.round(confidence)}%`,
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
