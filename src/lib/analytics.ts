import {
  Signal,
  PerformanceStats,
  AnalyticsSummaryV3,
  TopSetup,
  UtcConcentrationWarning,
} from '../types';
import { getAllSignalHistory } from './persistence';
import { normalizeStrategyId } from './signal_id';

/**
 * ALPHA RADAR ANALYTICS — Phase 1 Corrected
 *
 * Key integrity guarantees:
 * 1. analyzeDrawdown sorts chronologically by closed_at (fallback opened_at/timestamp)
 *    and explicitly declares unweighted trade-sequence basis.
 * 2. analyzeRMultiples strictly uses unmutated initial_stop_loss (never trailed SL).
 * 3. Composite VCI (0-100) is separated from raw RVOL (vol_mult); historical Funding
 *    rows that overloaded vol_mult into vci are excluded from composite VCI.
 * 4. Separates Unweighted, Size-Weighted, and Net-After-Costs summaries.
 * 5. Reports full UTC hour bucket concentration warnings (>30%).
 * 6. Explicitly labels Trap panel as not implemented.
 */

export function getPerformanceStats(trades: Signal[]): PerformanceStats {
  const closedTrades = trades.filter((t) => Boolean(t.outcome));
  const targetTrades = closedTrades.length > 0 ? closedTrades : trades;
  const total = targetTrades.length;
  const finalizedTrades = targetTrades.filter(
    (t) => typeof t.final_pnl === 'number' && Number.isFinite(t.final_pnl)
  );
  const finalizedTotal = finalizedTrades.length;
  const nullPnlCount = total - finalizedTotal;

  const wins = finalizedTrades.filter((t) => t.outcome === 'TP').length;
  const winRate = finalizedTotal > 0 ? (wins / finalizedTotal) * 100 : 0;

  const grossProfit = finalizedTrades
    .filter((t) => t.final_pnl! > 0)
    .reduce((sum, t) => sum + t.final_pnl!, 0);

  const grossLoss = Math.abs(
    finalizedTrades
      .filter((t) => t.final_pnl! < 0)
      .reduce((sum, t) => sum + t.final_pnl!, 0)
  );

  const profitFactor =
    grossLoss !== 0 ? grossProfit / grossLoss : grossProfit > 0 ? 999 : 0;

  const totalProfit = finalizedTrades.reduce((sum, t) => sum + t.final_pnl!, 0);

  const winningTrades = finalizedTrades.filter((t) => t.final_pnl! > 0);
  const losingTrades = finalizedTrades.filter((t) => t.final_pnl! < 0);

  const avgWin =
    winningTrades.length > 0
      ? winningTrades.reduce((sum, t) => sum + t.final_pnl!, 0) /
        winningTrades.length
      : 0;
  const avgLoss =
    losingTrades.length > 0
      ? losingTrades.reduce((sum, t) => sum + t.final_pnl!, 0) /
        losingTrades.length
      : 0;

  return {
    total,
    finalizedTotal,
    nullPnlCount,
    winRate,
    totalProfit,
    profitFactor,
    avgWin,
    avgLoss,
  };
}

export function getSizeWeightedPerformanceStats(trades: Signal[]): PerformanceStats {
  const closedTrades = trades.filter((t) => Boolean(t.outcome));
  const targetTrades = closedTrades.length > 0 ? closedTrades : trades;
  const total = targetTrades.length;
  const finalizedTrades = targetTrades.filter(
    (t) => typeof t.final_pnl === 'number' && Number.isFinite(t.final_pnl)
  );
  const finalizedTotal = finalizedTrades.length;
  const nullPnlCount = total - finalizedTotal;

  if (finalizedTotal === 0) {
    return {
      total,
      finalizedTotal: 0,
      nullPnlCount,
      winRate: 0,
      totalProfit: 0,
      profitFactor: 0,
      avgWin: 0,
      avgLoss: 0,
    };
  }

  let totalWeight = 0;
  let winWeight = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let weightedPnlSum = 0;
  let winningWeightSum = 0;
  let losingWeightSum = 0;

  for (const t of finalizedTrades) {
    const w =
      typeof t.positionSize === 'number' && Number.isFinite(t.positionSize) && t.positionSize > 0
        ? t.positionSize
        : 1.0;
    const pnl = t.final_pnl!;
    const weightedPnl = pnl * w;

    totalWeight += w;
    if (t.outcome === 'TP') winWeight += w;
    weightedPnlSum += weightedPnl;
    if (weightedPnl > 0) {
      grossProfit += weightedPnl;
      winningWeightSum += w;
    } else if (weightedPnl < 0) {
      grossLoss += Math.abs(weightedPnl);
      losingWeightSum += w;
    }
  }

  return {
    total,
    finalizedTotal,
    nullPnlCount,
    winRate: totalWeight > 0 ? (winWeight / totalWeight) * 100 : 0,
    totalProfit: weightedPnlSum,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 999 : 0,
    avgWin: winningWeightSum > 0 ? grossProfit / winningWeightSum : 0,
    avgLoss: losingWeightSum > 0 ? -grossLoss / losingWeightSum : 0,
  };
}

function buildNetAfterCostsBucketStats(
  targetTrades: Signal[]
): import('../types').NetAfterCostsBucketStats {
  const completeTrades = targetTrades.filter(
    (t) =>
      typeof t.final_pnl_net_pct === 'number' &&
      Number.isFinite(t.final_pnl_net_pct) &&
      t.funding_accounting_status !== 'INCOMPLETE'
  );
  const incompleteFundingTrades = targetTrades.filter(
    (t) => t.funding_accounting_status === 'INCOMPLETE'
  ).length;
  const totalClosed = targetTrades.length;
  const unassignedNetTrades = Math.max(0, totalClosed - completeTrades.length - incompleteFundingTrades);
  const coveragePct = totalClosed > 0 ? (completeTrades.length / totalClosed) * 100 : 0;

  if (completeTrades.length === 0) {
    return {
      total: 0,
      winRate: 0,
      totalProfit: 0,
      profitFactor: 0,
      avgWin: 0,
      avgLoss: 0,
      coveredTrades: 0,
      incompleteFundingTrades,
      unassignedNetTrades,
      totalClosed,
      coveragePct,
    };
  }

  const wins = completeTrades.filter((t) => (t.final_pnl_net_pct ?? 0) > 0);
  const losses = completeTrades.filter((t) => (t.final_pnl_net_pct ?? 0) < 0);
  const grossProfit = wins.reduce((sum, t) => sum + (t.final_pnl_net_pct ?? 0), 0);
  const grossLoss = Math.abs(losses.reduce((sum, t) => sum + (t.final_pnl_net_pct ?? 0), 0));
  const totalProfit = completeTrades.reduce((sum, t) => sum + (t.final_pnl_net_pct ?? 0), 0);

  return {
    total: completeTrades.length,
    winRate: (wins.length / completeTrades.length) * 100,
    totalProfit,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 999 : 0,
    avgWin: wins.length > 0 ? grossProfit / wins.length : 0,
    avgLoss: losses.length > 0 ? -grossLoss / losses.length : 0,
    coveredTrades: completeTrades.length,
    incompleteFundingTrades,
    unassignedNetTrades,
    totalClosed,
    coveragePct,
  };
}

export function getNetAfterCostsPerformanceStats(
  trades: Signal[]
): import('../types').NetAfterCostsBucketStats & {
  simulated: import('../types').NetAfterCostsBucketStats;
  retroEstimate: import('../types').NetAfterCostsBucketStats;
  unassigned: import('../types').NetAfterCostsBucketStats;
} {
  const closedTrades = trades.filter((t) => Boolean(t.outcome));
  const targetTrades = closedTrades.length > 0 ? closedTrades : trades;

  const simulatedTrades = targetTrades.filter(
    (t) => t.cost_accounting_source === 'SIMULATED'
  );
  const retroTrades = targetTrades.filter(
    (t) => t.cost_accounting_source === 'RETRO_ESTIMATE'
  );
  const unassignedTrades = targetTrades.filter(
    (t) => t.cost_accounting_source !== 'SIMULATED' && t.cost_accounting_source !== 'RETRO_ESTIMATE'
  );

  const overall = buildNetAfterCostsBucketStats(targetTrades);
  const simulated = buildNetAfterCostsBucketStats(simulatedTrades);
  const retroEstimate = buildNetAfterCostsBucketStats(retroTrades);
  const unassigned = buildNetAfterCostsBucketStats(unassignedTrades);

  return {
    ...overall,
    simulated,
    retroEstimate,
    unassigned,
  };
}

export function analyzeScoreTiers(trades: Signal[]) {
  const tiers = {
    '90+': trades.filter((t) => (t.score || t.entryQuality || 0) >= 90),
    '80-89': trades.filter((t) => {
      const s = t.score || t.entryQuality || 0;
      return s >= 80 && s < 90;
    }),
    '70-79': trades.filter((t) => {
      const s = t.score || t.entryQuality || 0;
      return s >= 70 && s < 80;
    }),
    '<70': trades.filter((t) => (t.score || t.entryQuality || 0) < 70),
  };

  const result: Record<string, any> = {};
  for (const [tier, tierTrades] of Object.entries(tiers)) {
    if (tierTrades.length > 0) {
      const stats = getPerformanceStats(tierTrades);
      result[tier] = {
        ...stats,
        sampleSize: tierTrades.length,
        expectancy:
          stats.winRate > 0
            ? (stats.winRate / 100) * stats.avgWin + (1 - stats.winRate / 100) * stats.avgLoss
            : 0,
      };
    }
  }
  return result;
}

export function analyzeByRegime(trades: Signal[]) {
  const regimes: Record<string, Signal[]> = {
    TREND: [],
    ROTATION: [],
    CHOP: [],
    MANIA: [],
    UNKNOWN: [],
  };

  trades.forEach((t) => {
    const regime = t.regimeAtEntry ?? 'UNKNOWN';
    const key =
      typeof regime === 'string'
        ? regime
        : regime === 0
          ? 'TREND'
          : regime === 1
            ? 'ROTATION'
            : regime === 2
              ? 'CHOP'
              : 'MANIA';
    if (!regimes[key]) regimes[key] = [];
    regimes[key].push(t);
  });

  const result: Record<string, any> = {};
  for (const [regime, regimeTrades] of Object.entries(regimes)) {
    if (regimeTrades.length > 0) {
      result[regime] = getPerformanceStats(regimeTrades);
    }
  }
  return result;
}

export function analyzeByPhase(trades: Signal[]) {
  const phases: Record<string, Signal[]> = {
    EARLY: [],
    MID: [],
    LATE: [],
    reversion: [],
    UNKNOWN: [],
  };

  trades.forEach((t) => {
    const phase = t.phase?.toUpperCase() || 'UNKNOWN';
    if (phases[phase]) phases[phase].push(t);
    else phases.UNKNOWN.push(t);
  });

  const result: Record<string, any> = {};
  for (const [phase, phaseTrades] of Object.entries(phases)) {
    if (phaseTrades.length > 0) {
      result[phase] = getPerformanceStats(phaseTrades);
    }
  }
  return result;
}

/**
 * Computes realized R-multiples using ONLY unmutated initial stop distance:
 *   - Uses risk.initial_stop_loss if present.
 *   - Otherwise uses risk.stop_loss ONLY when breakeven_set is falsy, trailing_stop is falsy,
 *     and stop_loss lies on the protective side of entry (initial_stop_loss not mutated).
 *   - Skips corrupted legacy rows cleanly rather than dividing by trailed/zero risk.
 */
export function analyzeRMultiples(trades: Signal[]) {
  let skippedInvalid = 0;
  const rMultiples = trades
    .map((t) => {
      if (!t.risk || t.final_pnl === undefined || t.final_pnl === null || !Number.isFinite(t.final_pnl)) {
        skippedInvalid++;
        return null;
      }

      const entryBasis =
        t.entry_price && Number.isFinite(t.entry_price) && t.entry_price > 0
          ? t.entry_price
          : t.price;
      if (!Number.isFinite(entryBasis) || entryBasis <= 0) {
        skippedInvalid++;
        return null;
      }

      const hasInitialSl =
        typeof t.risk.initial_stop_loss === 'number' &&
        Number.isFinite(t.risk.initial_stop_loss) &&
        t.risk.initial_stop_loss > 0;
      const slUnmutated = !t.risk.breakeven_set && !t.risk.trailing_stop;
      const initialSl = hasInitialSl
        ? t.risk.initial_stop_loss!
        : slUnmutated && Number.isFinite(t.risk.stop_loss) && t.risk.stop_loss > 0
          ? t.risk.stop_loss
          : null;

      if (initialSl === null) {
        skippedInvalid++;
        return null;
      }

      // Ensure initial SL sits on protective side of entry (reject corrupted legacy records)
      const protectiveSideValid =
        t.type === 'LONG' ? initialSl < entryBasis : initialSl > entryBasis;
      if (!protectiveSideValid) {
        skippedInvalid++;
        return null;
      }

      const riskPct = (Math.abs(entryBasis - initialSl) / entryBasis) * 100;
      if (!Number.isFinite(riskPct) || riskPct <= 0) {
        skippedInvalid++;
        return null;
      }

      return t.final_pnl / riskPct;
    })
    .filter((r): r is number => r !== null);

  if (rMultiples.length === 0) return null;

  return {
    avgR: rMultiples.reduce((a, b) => a + b, 0) / rMultiples.length,
    maxR: Math.max(...rMultiples),
    minR: Math.min(...rMultiples),
    sampleSize: rMultiples.length,
    skippedInvalid,
    rDistribution: {
      'R < 0': rMultiples.filter((r) => r < 0).length,
      '0 <= R < 1': rMultiples.filter((r) => r >= 0 && r < 1).length,
      '1 <= R < 2': rMultiples.filter((r) => r >= 1 && r < 2).length,
      'R >= 2': rMultiples.filter((r) => r >= 2).length,
    },
  };
}

/**
 * Chronological unweighted trade-sequence drawdown & loss-streak analyzer.
 * Explicitly sorts ascending by closed_at (falling back to opened_at / timestamp)
 * regardless of caller input ordering.
 */
export function analyzeDrawdown(trades: Signal[]) {
  const finalized = trades.filter(
    (t) => typeof t.final_pnl === 'number' && Number.isFinite(t.final_pnl)
  );
  if (finalized.length === 0) {
    return {
      maxDrawdown: 0,
      maxConsecutiveLosses: 0,
      sharpeRatio: 0,
      cumulativePnL: 0,
      basis: 'UNWEIGHTED_TRADE_SEQUENCE' as const,
      note: 'Unweighted trade-sequence sum (not compounded portfolio equity drawdown)',
    };
  }

  const ordered = [...finalized].sort(
    (a, b) =>
      (a.closed_at ?? a.opened_at ?? a.timestamp ?? 0) -
      (b.closed_at ?? b.opened_at ?? b.timestamp ?? 0)
  );

  const pnls = ordered.map((t) => t.final_pnl!);
  const cumulative = pnls.reduce((acc: number[], pnl) => {
    const last = acc.length > 0 ? acc[acc.length - 1] : 0;
    acc.push(last + pnl);
    return acc;
  }, []);

  let maxDrawdown = 0;
  let peak = 0;
  let maxConsecutiveLosses = 0;
  let currentStreak = 0;

  for (let i = 0; i < cumulative.length; i++) {
    if (cumulative[i] > peak) peak = cumulative[i];
    const dd = peak - cumulative[i];
    if (dd > maxDrawdown) maxDrawdown = dd;

    if (ordered[i].final_pnl! < 0) {
      currentStreak++;
      if (currentStreak > maxConsecutiveLosses) maxConsecutiveLosses = currentStreak;
    } else {
      currentStreak = 0;
    }
  }

  const returns = pnls;
  const meanReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance =
    returns.reduce((sum, r) => sum + Math.pow(r - meanReturn, 2), 0) / returns.length;
  const stdDev = Math.sqrt(variance);
  const sharpe = stdDev > 0 ? (meanReturn / stdDev) * Math.sqrt(252) : 0;

  return {
    maxDrawdown,
    maxConsecutiveLosses,
    sharpeRatio: sharpe,
    cumulativePnL: cumulative.length > 0 ? cumulative[cumulative.length - 1] : 0,
    basis: 'UNWEIGHTED_TRADE_SEQUENCE' as const,
    note: 'Unweighted trade-sequence sum (not compounded portfolio equity drawdown)',
  };
}

function isLegacyFundingOverloadedVci(t: Signal): boolean {
  const strat = normalizeStrategyId(t.strategy || t.strategy_name || 'default');
  if (strat.includes('funding')) return true;
  // Historical Funding Squeeze had vci <= 15 equal to vol_mult
  if (
    typeof t.vci === 'number' &&
    t.vci <= 15 &&
    t.indicators?.vol_mult !== undefined &&
    Math.abs(t.vci - t.indicators.vol_mult) < 1e-6
  ) {
    return true;
  }
  return false;
}

/**
 * Composite VCI breakdown (0-100 scale). Strictly excludes raw RVOL-overloaded rows.
 */
export function groupByVCI(trades: Signal[]) {
  const buckets = {
    high: [] as Signal[],
    mid: [] as Signal[],
    low: [] as Signal[],
  };

  trades.forEach((t) => {
    if (typeof t.vci !== 'number' || !Number.isFinite(t.vci)) return;
    if (isLegacyFundingOverloadedVci(t)) return;

    if (t.vci >= 80) buckets.high.push(t);
    else if (t.vci >= 65) buckets.mid.push(t);
    else buckets.low.push(t);
  });

  return {
    high: getPerformanceStats(buckets.high),
    mid: getPerformanceStats(buckets.mid),
    low: getPerformanceStats(buckets.low),
  };
}

export function analyzeCompositeVciByStrategy(trades: Signal[]) {
  const byStrategy = new Map<string, Signal[]>();
  for (const t of trades) {
    if (typeof t.vci !== 'number' || !Number.isFinite(t.vci)) continue;
    if (isLegacyFundingOverloadedVci(t)) continue;
    const strat = normalizeStrategyId(t.strategy || t.strategy_name || 'default');
    const list = byStrategy.get(strat) || [];
    list.push(t);
    byStrategy.set(strat, list);
  }

  const out: Record<
    string,
    { high: PerformanceStats; mid: PerformanceStats; low: PerformanceStats }
  > = {};
  for (const [strat, list] of byStrategy.entries()) {
    out[strat] = groupByVCI(list);
  }
  return out;
}

/**
 * Raw RVOL (vol_mult) edge breakdown. Returns null/omits rows missing valid raw vol_mult
 * rather than substituting zero or mixing with composite VCI.
 */
export function analyzeRawRvol(trades: Signal[]) {
  const low: Signal[] = [];
  const mid: Signal[] = [];
  const high: Signal[] = [];
  const extreme: Signal[] = [];
  let coveredTrades = 0;

  for (const t of trades) {
    const rawRvol =
      typeof t.vol_mult === 'number' && Number.isFinite(t.vol_mult) && t.vol_mult > 0
        ? t.vol_mult
        : typeof t.indicators?.vol_mult === 'number' &&
            Number.isFinite(t.indicators.vol_mult) &&
            t.indicators.vol_mult > 0
          ? t.indicators.vol_mult
          : null;

    if (rawRvol === null) continue;
    coveredTrades++;

    if (rawRvol < 1.5) low.push(t);
    else if (rawRvol < 2.5) mid.push(t);
    else if (rawRvol < 4.0) high.push(t);
    else extreme.push(t);
  }

  return {
    low: getPerformanceStats(low),
    mid: getPerformanceStats(mid),
    high: getPerformanceStats(high),
    extreme: getPerformanceStats(extreme),
    coveredTrades,
  };
}

export function analyzeUtcConcentration(trades: Signal[]): UtcConcentrationWarning {
  const closedOrAll = trades.filter((t) => Boolean(t.outcome));
  const target = closedOrAll.length > 0 ? closedOrAll : trades;
  const total = target.length;
  if (total === 0) {
    return {
      triggered: false,
      topBucket: null,
      count: 0,
      total: 0,
      pct: 0,
      message: null,
    };
  }

  const counts = new Map<string, number>();
  for (const t of target) {
    const ts = t.opened_at ?? t.timestamp;
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const bucket = `${new Date(ts).toISOString().slice(0, 13)}:00Z`;
    counts.set(bucket, (counts.get(bucket) || 0) + 1);
  }

  let topBucket: string | null = null;
  let maxCount = 0;
  for (const [bucket, cnt] of counts.entries()) {
    if (cnt > maxCount) {
      maxCount = cnt;
      topBucket = bucket;
    }
  }

  const pct = (maxCount / total) * 100;
  const triggered = pct > 30;
  return {
    triggered,
    topBucket,
    count: maxCount,
    total,
    pct,
    message: triggered
      ? `Sample concentrated in single UTC hour bucket ${topBucket} (${maxCount}/${total} = ${pct.toFixed(1)}% > 30%) — session breakdown may reflect short-window clustering.`
      : null,
  };
}

export function groupBySession(trades: Signal[]) {
  const sessions = { Asia: [] as Signal[], EU: [] as Signal[], US: [] as Signal[] };

  trades.forEach((t) => {
    const hour = new Date(t.opened_at ?? t.timestamp).getUTCHours();
    if (hour >= 0 && hour < 8) sessions.Asia.push(t);
    else if (hour >= 8 && hour < 16) sessions.EU.push(t);
    else sessions.US.push(t);
  });

  return {
    Asia: getPerformanceStats(sessions.Asia),
    EU: getPerformanceStats(sessions.EU),
    US: getPerformanceStats(sessions.US),
  };
}

export function patternAnalysis(trades: Signal[]) {
  const trapTrades = trades.filter((t) => t.trap_confirmed);
  const noTrapTrades = trades.filter((t) => !t.trap_confirmed);

  return {
    trap: getPerformanceStats(trapTrades),
    noTrap: getPerformanceStats(noTrapTrades),
    status: 'N/A — trap telemetry not implemented',
    implemented: false,
  };
}

export function getTopSetup(trades: Signal[]): TopSetup {
  const buckets: Record<string, Signal[]> = {};

  trades.forEach((t) => {
    const hasCompositeVci =
      typeof t.vci === 'number' && Number.isFinite(t.vci) && !isLegacyFundingOverloadedVci(t);
    const vciBand = hasCompositeVci
      ? t.vci! >= 80
        ? 'VCI 80+'
        : t.vci! >= 65
          ? 'VCI 65-79'
          : 'VCI <65'
      : 'RVOL-Only';
    const scoreTier =
      (t.score || t.entryQuality || 0) >= 90
        ? 'Score 90+'
        : (t.score || t.entryQuality || 0) >= 75
          ? 'Score 75-89'
          : 'Score <75';
    const hour = new Date(t.opened_at ?? t.timestamp).getUTCHours();
    let session = 'US Session';
    if (hour >= 0 && hour < 8) session = 'Asia Session';
    else if (hour >= 8 && hour < 16) session = 'EU Session';

    const key = `${vciBand} + ${scoreTier} + ${session}`;
    if (!buckets[key]) buckets[key] = [];
    buckets[key].push(t);
  });

  let bestSetup: TopSetup | null = null;
  let bestWinRate = -1;

  Object.entries(buckets).forEach(([key, bucketTrades]) => {
    if (bucketTrades.length >= 2) {
      const stats = getPerformanceStats(bucketTrades);
      const confidence =
        bucketTrades.length >= 10 ? 'high' : bucketTrades.length >= 5 ? 'medium' : 'low';
      if (stats.winRate > bestWinRate) {
        bestWinRate = stats.winRate;
        bestSetup = {
          conditions: key,
          winRate: stats.winRate,
          sampleSize: stats.total,
          profitFactor: stats.profitFactor,
          confidence,
        };
      }
    }
  });

  return (
    bestSetup || {
      conditions: 'Gathering specific setups...',
      winRate: 0,
      sampleSize: 0,
      profitFactor: 0,
      confidence: 'low',
    }
  );
}

export async function computeAnalytics(mode?: 'LIVE' | 'PAPER'): Promise<AnalyticsSummaryV3> {
  let trades = (await getAllSignalHistory()) as Signal[];

  if (mode) {
    trades = trades.filter((t) => t.mode === mode);
  }

  const unweightedOverview =
    trades.length > 0
      ? getPerformanceStats(trades)
      : {
          total: 0,
          winRate: 0,
          totalProfit: 0,
          profitFactor: 0,
          avgWin: 0,
          avgLoss: 0,
        };

  const sizeWeightedOverview = getSizeWeightedPerformanceStats(trades);
  const netAfterCostsOverview = getNetAfterCostsPerformanceStats(trades);
  const scoreTiers = analyzeScoreTiers(trades);
  const regimeStats = analyzeByRegime(trades);
  const phaseStats = analyzeByPhase(trades);
  const rMultiples = analyzeRMultiples(trades);
  const drawdown = analyzeDrawdown(trades);
  const compositeVciByStrategy = analyzeCompositeVciByStrategy(trades);
  const rvolBuckets = analyzeRawRvol(trades);
  const utcConcentrationWarning = analyzeUtcConcentration(trades);

  return {
    overview: unweightedOverview,
    unweightedOverview,
    sizeWeightedOverview,
    netAfterCostsOverview,
    vci: groupByVCI(trades),
    compositeVciByStrategy,
    rvolBuckets,
    sessions: groupBySession(trades),
    patterns: patternAnalysis(trades),
    topSetup: getTopSetup(trades),
    utcConcentrationWarning,
    scoreTiers,
    regimeStats,
    phaseStats,
    rMultiples,
    drawdown,
  };
}
