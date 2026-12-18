import {
  CostAssumptionsConfig,
  LiquidityTier,
  PHASE1_CONFIG,
} from '../config/phase1';

export type ExitCostCategory = 'TP_MAKER' | 'STOP' | 'TIME_OR_MANUAL';

export interface ExitCostLeg {
  timestamp: number;
  qty: number;
  pnlPct: number;
  category: ExitCostCategory;
  stopSlippagePct?: number;
}

export interface HistoricalFundingRatePoint {
  fundingTime: number;
  fundingRate: number;
}

export interface PartialExitQuantityPoint {
  timestamp: number;
  qty: number;
}

export interface FundingSettlementRecord {
  fundingTime: number;
  fundingRate: number;
  remainingQty: number;
  remainingFraction: number;
  fundingCostPct: number;
}

export interface FundingCostResult {
  funding_pct: number | null;
  funding_accounting_status: 'COMPLETE' | 'NO_SETTLEMENT' | 'INCOMPLETE';
  funding_settlements: FundingSettlementRecord[];
}

export interface TradeCostBreakdown {
  gross_pnl_pct: number;
  fees_pct: number;
  slippage_pct: number;
  funding_pct: number | null;
  final_pnl_net_pct: number | null;
  funding_accounting_status: 'COMPLETE' | 'NO_SETTLEMENT' | 'INCOMPLETE';
  funding_settlements: FundingSettlementRecord[];
  fee_model_note: string;
}

const EIGHT_HOURS_MS = 8 * 60 * 60 * 1000;
const FUNDING_TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

export function inferFundingIntervalHours(
  historicalRates?: HistoricalFundingRatePoint[] | null,
  fallbackHours: number = 8
): number {
  if (!historicalRates || historicalRates.length < 2) return fallbackHours;
  const sortedTimes = historicalRates
    .map((r) => r.fundingTime)
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  const diffs: number[] = [];
  for (let i = 1; i < sortedTimes.length; i++) {
    const diff = sortedTimes[i] - sortedTimes[i - 1];
    if (diff > 0) diffs.push(diff);
  }
  if (diffs.length === 0) return fallbackHours;
  const minDiff = Math.min(...diffs);
  const hours = Math.round(minDiff / (60 * 60 * 1000));
  return hours > 0 ? hours : fallbackHours;
}

/**
 * Returns every funding settlement boundary (e.g. 8h, 4h, 1h UTC)
 * crossed strictly after `openedAt` and at or before `closedAt`.
 */
export function getExpectedFundingSettlementTimestamps(
  openedAt: number,
  closedAt: number,
  intervalHours: number = 8
): number[] {
  if (!Number.isFinite(openedAt) || !Number.isFinite(closedAt) || closedAt <= openedAt) {
    return [];
  }
  const safeIntervalHours = Math.max(1, Number.isFinite(intervalHours) ? intervalHours : 8);
  const intervalMs = safeIntervalHours * 60 * 60 * 1000;
  const firstBoundary = Math.floor(openedAt / intervalMs) * intervalMs + intervalMs;
  const boundaries: number[] = [];
  for (let ts = firstBoundary; ts <= closedAt; ts += intervalMs) {
    boundaries.push(ts);
  }
  return boundaries;
}

export interface ComputeFundingCostOptions {
  side: 'LONG' | 'SHORT';
  openedAt: number;
  closedAt: number;
  initialQty: number;
  partialExits?: PartialExitQuantityPoint[];
  historicalRates: HistoricalFundingRatePoint[] | null | undefined;
  fundingIntervalHours?: number | null;
}

/**
 * Computes signed funding cost (%) using exact settlement times from /fapi/v1/fundingRate
 * or the symbol's funding interval (8h, 4h, 1h), scaled by exact remaining position quantity.
 *
 * Sign convention:
 *   positive funding_pct = cost / debit reducing net PnL
 *   negative funding_pct = funding credit increasing net PnL
 *   null                 = funding data unavailable, interval changed mid-hold, or grid indeterminate (INCOMPLETE)
 */
export function computeFundingCost(params: ComputeFundingCostOptions): FundingCostResult {
  const { side, openedAt, closedAt, initialQty, partialExits = [], historicalRates } = params;
  if (!Number.isFinite(openedAt) || !Number.isFinite(closedAt) || closedAt <= openedAt) {
    return {
      funding_pct: 0,
      funding_accounting_status: 'NO_SETTLEMENT',
      funding_settlements: [],
    };
  }

  // Explicitly null / non-positive / non-integer fundingIntervalHours => expected grid cannot be determined
  if (params.fundingIntervalHours === null) {
    return {
      funding_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: [],
    };
  }
  if (
    params.fundingIntervalHours !== undefined &&
    (!Number.isFinite(params.fundingIntervalHours) ||
      params.fundingIntervalHours <= 0 ||
      !Number.isInteger(params.fundingIntervalHours))
  ) {
    return {
      funding_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: [],
    };
  }

  // Inspect observed historical settlement timestamps to detect mid-hold interval changes or off-grid spacing
  const validRates = Array.isArray(historicalRates)
    ? historicalRates.filter((r) => Number.isFinite(r.fundingTime) && Number.isFinite(r.fundingRate))
    : [];

  const sortedUniqueRates: HistoricalFundingRatePoint[] = [];
  const seenValidTimes = new Set<number>();
  for (const pt of [...validRates].sort((a, b) => a.fundingTime - b.fundingTime)) {
    if (!seenValidTimes.has(pt.fundingTime)) {
      seenValidTimes.add(pt.fundingTime);
      sortedUniqueRates.push(pt);
    }
  }

  const observedDiffHours = new Set<number>();
  for (let i = 1; i < sortedUniqueRates.length; i++) {
    const diffMs = sortedUniqueRates[i].fundingTime - sortedUniqueRates[i - 1].fundingTime;
    const hours = Math.round(diffMs / (60 * 60 * 1000));
    if (
      hours <= 0 ||
      Math.abs(diffMs - hours * 60 * 60 * 1000) > FUNDING_TIMESTAMP_TOLERANCE_MS
    ) {
      return {
        funding_pct: null,
        funding_accounting_status: 'INCOMPLETE',
        funding_settlements: [],
      };
    }
    observedDiffHours.add(hours);
  }

  // Interval changed during hold (or skipped settlement gap) -> INCOMPLETE / null
  if (observedDiffHours.size > 1) {
    return {
      funding_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: [],
    };
  }

  if (params.fundingIntervalHours !== undefined && observedDiffHours.size === 1) {
    const [observedHours] = Array.from(observedDiffHours);
    if (observedHours !== params.fundingIntervalHours) {
      return {
        funding_pct: null,
        funding_accounting_status: 'INCOMPLETE',
        funding_settlements: [],
      };
    }
  }

  const intervalHours =
    params.fundingIntervalHours ??
    (observedDiffHours.size === 1 ? Array.from(observedDiffHours)[0] : 8);

  const expectedBoundaries = getExpectedFundingSettlementTimestamps(openedAt, closedAt, intervalHours);

  // If no rates array provided at all
  if (!Array.isArray(historicalRates)) {
    if (expectedBoundaries.length === 0) {
      return {
        funding_pct: 0,
        funding_accounting_status: 'NO_SETTLEMENT',
        funding_settlements: [],
      };
    }
    return {
      funding_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: [],
    };
  }

  // Direct settlements from fundingTime values in historicalRates within (openedAt, closedAt]
  const dedupedSettlements = sortedUniqueRates.filter(
    (r) => r.fundingTime > openedAt && r.fundingTime <= closedAt
  );

  // If expected boundaries exist but rates array has zero entries in the window
  if (expectedBoundaries.length > 0 && dedupedSettlements.length === 0) {
    return {
      funding_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: [],
    };
  }

  // If neither expected boundaries nor historical rates fall into the window
  if (expectedBoundaries.length === 0 && dedupedSettlements.length === 0) {
    return {
      funding_pct: 0,
      funding_accounting_status: 'NO_SETTLEMENT',
      funding_settlements: [],
    };
  }

  // Ensure 1-to-1 consistency between expected grid boundaries and observed settlements in window
  if (expectedBoundaries.length === 0 && dedupedSettlements.length > 0) {
    return {
      funding_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: [],
    };
  }

  for (const bTs of expectedBoundaries) {
    const hasMatch = dedupedSettlements.some(
      (r) => Math.abs(r.fundingTime - bTs) <= FUNDING_TIMESTAMP_TOLERANCE_MS
    );
    if (!hasMatch) {
      return {
        funding_pct: null,
        funding_accounting_status: 'INCOMPLETE',
        funding_settlements: [],
      };
    }
  }

  for (const s of dedupedSettlements) {
    const matchesExpected = expectedBoundaries.some(
      (bTs) => Math.abs(s.fundingTime - bTs) <= FUNDING_TIMESTAMP_TOLERANCE_MS
    );
    if (!matchesExpected) {
      return {
        funding_pct: null,
        funding_accounting_status: 'INCOMPLETE',
        funding_settlements: [],
      };
    }
  }

  const settlements: FundingSettlementRecord[] = [];
  let totalFundingPct = 0;
  const dirSign = side === 'LONG' ? 1 : -1;

  for (const ratePoint of dedupedSettlements) {
    const closedBefore = partialExits
      .filter((p) => Number.isFinite(p.timestamp) && p.timestamp <= ratePoint.fundingTime && Number.isFinite(p.qty) && p.qty > 0)
      .reduce((sum, p) => sum + p.qty, 0);
    const remainingQty = Math.max(0, initialQty - closedBefore);
    const remainingFraction = initialQty > 0 ? Math.min(1, remainingQty / initialQty) : 0;

    // Positive rate => LONG pays (+), SHORT receives (-)
    const fundingCostPct = dirSign * ratePoint.fundingRate * 100 * remainingFraction;
    totalFundingPct += fundingCostPct;

    settlements.push({
      fundingTime: ratePoint.fundingTime,
      fundingRate: ratePoint.fundingRate,
      remainingQty,
      remainingFraction,
      fundingCostPct,
    });
  }

  return {
    funding_pct: totalFundingPct,
    funding_accounting_status: 'COMPLETE',
    funding_settlements: settlements,
  };
}

export interface FundingAnomaly {
  kind: 'SETTLEMENT' | 'TOTAL';
  fundingTime?: number;
  fundingRate?: number;
  pct: number;
}

/**
 * Diagnostic only: flags single settlements or totals that are unusually large (credit OR debit) so they can
 * be verified against Binance /fapi/v1/fundingRate. Never alters PnL: extreme funding on thin alts is real,
 * and the 12-day audit's +6% to +8% credits have not been shown to be a unit error.
 */
export function findFundingAnomalies(
  result: Pick<FundingCostResult, 'funding_pct' | 'funding_settlements'>,
  perSettlementPct = 1.0,
  totalPct = 2.0
): FundingAnomaly[] {
  const out: FundingAnomaly[] = [];
  for (const s of result.funding_settlements ?? []) {
    if (Number.isFinite(s.fundingCostPct) && Math.abs(s.fundingCostPct) > perSettlementPct) {
      out.push({ kind: 'SETTLEMENT', fundingTime: s.fundingTime, fundingRate: s.fundingRate, pct: s.fundingCostPct });
    }
  }
  if (typeof result.funding_pct === 'number' && Number.isFinite(result.funding_pct) && Math.abs(result.funding_pct) > totalPct) {
    out.push({ kind: 'TOTAL', pct: result.funding_pct });
  }
  return out;
}

export function exitReasonToCostCategory(exitReason?: string): ExitCostCategory {
  if (
    exitReason === 'TP1_TARGET' ||
    exitReason === 'TP2_TARGET' ||
    exitReason === 'TP3_TARGET'
  ) {
    return 'TP_MAKER';
  }
  if (exitReason === 'STOP_LOSS' || exitReason === 'BREAKEVEN_SL' || exitReason === 'TRAILING_TP') {
    return 'STOP';
  }
  return 'TIME_OR_MANUAL';
}

/**
 * Computes additive simulated fee, slippage, funding, and net PnL accounting:
 *   final_pnl_net_pct = gross_pnl_pct - fees_pct - slippage_pct - funding_pct
 *
 * All fees and execution slippage are explicitly simulated assumptions (not exchange fills)
 * and never double-count signal drift (entry_slippage_pct) or stop gap-through (stop_slippage_pct),
 * which are already reflected inside entry_price and exit_price.
 */
export function computeTradeCostAccounting(params: {
  side: 'LONG' | 'SHORT';
  openedAt: number;
  closedAt: number;
  initialQty: number;
  liquidityTier: LiquidityTier;
  exitLegs: ExitCostLeg[];
  partialExitsForFunding?: PartialExitQuantityPoint[];
  historicalFundingRates: HistoricalFundingRatePoint[] | null | undefined;
  fundingIntervalHours?: number | null;
  costModel?: CostAssumptionsConfig;
}): TradeCostBreakdown {
  const {
    side,
    openedAt,
    closedAt,
    initialQty,
    liquidityTier,
    exitLegs,
    partialExitsForFunding,
    historicalFundingRates,
    fundingIntervalHours,
    costModel = PHASE1_CONFIG.costModel,
  } = params;

  const safeInitialQty = Number.isFinite(initialQty) && initialQty > 0 ? initialQty : 1;

  const entryFeePct = costModel.takerEntryBps / 100;
  const entrySlipBps =
    liquidityTier === 'LIQUID'
      ? costModel.liquidEntryTimeSlippageBps
      : costModel.otherEntryTimeSlippageBps;
  const entrySlipPct = entrySlipBps / 100;

  let grossPnlPct = 0;
  let exitFeePct = 0;
  let exitSlipPct = 0;

  for (const leg of exitLegs) {
    const legQty = Number.isFinite(leg.qty) && leg.qty > 0 ? leg.qty : 0;
    const fraction = Math.min(1, legQty / safeInitialQty);
    grossPnlPct += fraction * (Number.isFinite(leg.pnlPct) ? leg.pnlPct : 0);

    let legFeeBps = costModel.takerExitBps;
    let legSlipBps =
      liquidityTier === 'LIQUID'
        ? costModel.liquidEntryTimeSlippageBps
        : costModel.otherEntryTimeSlippageBps;

    if (leg.category === 'TP_MAKER') {
      legFeeBps = costModel.makerTpBps;
      legSlipBps = 0; // Limit TP assumption avoids additional exit market impact
    } else if (leg.category === 'STOP') {
      legFeeBps = costModel.takerExitBps;
      const hasObservedGapSlippage =
        typeof leg.stopSlippagePct === 'number' &&
        Number.isFinite(leg.stopSlippagePct) &&
        leg.stopSlippagePct > 0;
      legSlipBps = hasObservedGapSlippage
        ? 0 // Observed gap-through stop slippage is already embedded in gross_pnl_pct
        : liquidityTier === 'LIQUID'
          ? costModel.liquidStopSlippageBps
          : costModel.otherStopSlippageBps;
    }

    exitFeePct += fraction * (legFeeBps / 100);
    exitSlipPct += fraction * (legSlipBps / 100);
  }

  const feesPct = entryFeePct + exitFeePct;
  const slippagePct = entrySlipPct + exitSlipPct;

  const fundingResult = computeFundingCost({
    side,
    openedAt,
    closedAt,
    initialQty: safeInitialQty,
    partialExits: partialExitsForFunding ?? exitLegs.slice(0, -1).map((l) => ({ timestamp: l.timestamp, qty: l.qty })),
    historicalRates: historicalFundingRates,
    fundingIntervalHours,
  });

  const finalPnlNetPct =
    fundingResult.funding_pct !== null
      ? grossPnlPct - feesPct - slippagePct - fundingResult.funding_pct
      : null;

  return {
    gross_pnl_pct: grossPnlPct,
    fees_pct: feesPct,
    slippage_pct: slippagePct,
    funding_pct: fundingResult.funding_pct,
    final_pnl_net_pct: finalPnlNetPct,
    funding_accounting_status: fundingResult.funding_accounting_status,
    funding_settlements: fundingResult.funding_settlements,
    fee_model_note:
      `Simulated fee & slippage model (${liquidityTier}): taker=${costModel.takerEntryBps}/${costModel.takerExitBps}bps, makerTP=${costModel.makerTpBps}bps, entrySlip=${entrySlipBps}bps`,
  };
}
