import { Kline } from '../../types';

export interface TpSlOptimizationInput {
  side: 'LONG' | 'SHORT';
  entryPrice: number;
  atr: number;
  klines15m: Kline[];
  baseSlAtrMult: number;
  tp1AtrMult: number;
  tp2AtrMult: number;
  tp3AtrMult: number;
  minSlPct?: number;
  maxSlPct?: number;
  minTp1R?: number;
  minTp2R?: number;
  minTp3R?: number;
  vwapTarget?: number;
}

export interface OptimizedTpSlResult {
  stop_loss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  risk_pct: number;
  rr1: number;
  rr2: number;
  rr3: number;
  sl_source: 'STRUCTURE_SWING' | 'ATR_VOLATILITY' | 'GUARDRAIL_CLAMPED';
  tp_source: 'LIQUIDITY_SNAPPED' | 'R_MULTIPLE_LADDER';
}

function extractRecentSwings(klines: Kline[], lookback = 36, wing = 2) {
  const subset = klines.slice(-lookback, -1);
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = wing; i < subset.length - wing; i++) {
    const bar = subset[i];
    if (
      subset.slice(i - wing, i).every((k) => bar.high > k.high) &&
      subset.slice(i + 1, i + wing + 1).every((k) => bar.high >= k.high)
    ) {
      highs.push(bar.high);
    }
    if (
      subset.slice(i - wing, i).every((k) => bar.low < k.low) &&
      subset.slice(i + 1, i + wing + 1).every((k) => bar.low <= k.low)
    ) {
      lows.push(bar.low);
    }
  }
  return { highs, lows };
}

/**
 * Computes volatility-bounded, swing-structure-aware SL and strictly
 * asymmetric R-multiple TP1/TP2/TP3 levels with optional liquidity snapping.
 */
export function optimizeTpSlLevels(input: TpSlOptimizationInput): OptimizedTpSlResult {
  const {
    side,
    entryPrice,
    atr,
    klines15m,
    baseSlAtrMult,
    tp1AtrMult,
    tp2AtrMult,
    tp3AtrMult,
    minSlPct = 0.008,  // 0.8% noise/fee floor
    maxSlPct = 0.08,   // 8.0% hard stop ceiling
    minTp1R = 1.25,
    minTp2R = 2.2,
    minTp3R = 3.4,
    vwapTarget,
  } = input;

  const dir = side === 'LONG' ? 1 : -1;
  const safeEntry = Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : 1;
  const safeAtr = Number.isFinite(atr) && atr > 0 ? atr : safeEntry * 0.012;

  const rawAtrSlDist = safeAtr * baseSlAtrMult;
  const minSlDist = safeEntry * minSlPct;
  const maxSlDist = safeEntry * maxSlPct;
  const clampedAtrSlDist = Math.min(maxSlDist, Math.max(minSlDist, rawAtrSlDist));

  const swings = klines15m.length >= 10 ? extractRecentSwings(klines15m, 36, 2) : { highs: [], lows: [] };

  let slDist = clampedAtrSlDist;
  let slSource: OptimizedTpSlResult['sl_source'] =
    rawAtrSlDist !== clampedAtrSlDist ? 'GUARDRAIL_CLAMPED' : 'ATR_VOLATILITY';

  const buffer = safeAtr * 0.25;
  if (side === 'LONG') {
    const candidateSwings = swings.lows
      .map((low) => safeEntry - (low - buffer))
      .filter(
        (dist) =>
          dist >= Math.max(minSlDist, rawAtrSlDist * 0.7) &&
          dist <= Math.min(maxSlDist, rawAtrSlDist * 1.45)
      );
    if (candidateSwings.length > 0) {
      // Closest protective swing beyond the noise floor
      slDist = Math.min(...candidateSwings);
      slSource = 'STRUCTURE_SWING';
    }
  } else {
    const candidateSwings = swings.highs
      .map((high) => (high + buffer) - safeEntry)
      .filter(
        (dist) =>
          dist >= Math.max(minSlDist, rawAtrSlDist * 0.7) &&
          dist <= Math.min(maxSlDist, rawAtrSlDist * 1.45)
      );
    if (candidateSwings.length > 0) {
      slDist = Math.min(...candidateSwings);
      slSource = 'STRUCTURE_SWING';
    }
  }

  slDist = Math.min(maxSlDist, Math.max(minSlDist, slDist));
  const stopLoss = Math.max(safeEntry * 0.0001, side === 'LONG' ? safeEntry - slDist : safeEntry + slDist);
  const riskDist = Math.abs(safeEntry - stopLoss);

  // Asymmetric R-multiple TP ladder
  let tp1Dist = Math.max(safeAtr * tp1AtrMult, riskDist * minTp1R);
  if (typeof vwapTarget === 'number' && Number.isFinite(vwapTarget) && vwapTarget > 0) {
    const vwapDist = side === 'LONG' ? vwapTarget - safeEntry : safeEntry - vwapTarget;
    if (vwapDist >= riskDist * minTp1R && vwapDist <= tp1Dist * 1.35) {
      tp1Dist = vwapDist;
    }
  }

  let tp2Dist = Math.max(safeAtr * tp2AtrMult, riskDist * minTp2R, tp1Dist + riskDist * 0.65);
  let tpSource: OptimizedTpSlResult['tp_source'] = 'R_MULTIPLE_LADDER';

  // Liquidity magnet snapping: if a prior swing high/low sits just above/below TP2,
  // place TP2 slightly inside that pool so targets fill cleanly ahead of resistance/support.
  if (side === 'LONG' && swings.highs.length > 0) {
    const magnet = swings.highs
      .map((h) => h * 0.9985 - safeEntry)
      .filter((d) => d >= tp1Dist + riskDist * 0.55 && d >= tp2Dist * 0.88 && d <= tp2Dist * 1.03);
    if (magnet.length > 0) {
      tp2Dist = Math.max(riskDist * minTp2R, Math.min(...magnet));
      tpSource = 'LIQUIDITY_SNAPPED';
    }
  } else if (side === 'SHORT' && swings.lows.length > 0) {
    const magnet = swings.lows
      .map((l) => safeEntry - l * 1.0015)
      .filter((d) => d >= tp1Dist + riskDist * 0.55 && d >= tp2Dist * 0.88 && d <= tp2Dist * 1.03);
    if (magnet.length > 0) {
      tp2Dist = Math.max(riskDist * minTp2R, Math.min(...magnet));
      tpSource = 'LIQUIDITY_SNAPPED';
    }
  }

  const tp3Dist = Math.max(safeAtr * tp3AtrMult, riskDist * minTp3R, tp2Dist + riskDist * 0.9);

  const tp1 = Math.max(safeEntry * 0.0001, safeEntry + dir * tp1Dist);
  const tp2 = Math.max(safeEntry * 0.0001, safeEntry + dir * tp2Dist);
  const tp3 = Math.max(safeEntry * 0.0001, safeEntry + dir * tp3Dist);

  return {
    stop_loss: stopLoss,
    tp1,
    tp2,
    tp3,
    risk_pct: (riskDist / safeEntry) * 100,
    rr1: Number((tp1Dist / riskDist).toFixed(2)),
    rr2: Number((tp2Dist / riskDist).toFixed(2)),
    rr3: Number((tp3Dist / riskDist).toFixed(2)),
    sl_source: slSource,
    tp_source: tpSource,
  };
}
