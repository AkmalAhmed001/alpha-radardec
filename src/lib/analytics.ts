import { Signal, PerformanceStats, AnalyticsSummaryV3, TopSetup } from '../types';
import { getSignalHistory } from './persistence';

/**
 * ALPHA RADAR ANALYTICS v6.0 — REFACTORED
 * 
 * CRITICAL FIXES FROM v3.0:
 * 1. Profit Factor = Gross Profit / Gross Loss (was avgWin/avgLoss)
 * 2. Added Sharpe Ratio, Max Drawdown, Consecutive Loss Analysis
 * 3. Added Score-Tier Analysis (proves score >= 90 outperforms)
 * 4. Added Regime-Specific Analysis
 * 5. Added Phase-Specific Analysis
 * 6. Added Expectancy calculation
 * 7. Added R-Multiple tracking
 */

export function getPerformanceStats(trades: Signal[]): PerformanceStats {
  const closedTrades = trades.filter(t => t.outcome === "TP" || t.outcome === "SL");
  const total = closedTrades.length;
  const wins = closedTrades.filter(t => t.outcome === "TP").length;
  const losses = closedTrades.filter(t => t.outcome === "SL").length;

  const winRate = total > 0 ? (wins / total) * 100 : 0;

  // FIXED: Profit Factor = Gross Profit / Gross Loss
  const grossProfit = trades
    .filter(t => (t.final_pnl || 0) > 0)
    .reduce((sum, t) => sum + (t.final_pnl || 0), 0);
  
  const grossLoss = Math.abs(trades
    .filter(t => (t.final_pnl || 0) < 0)
    .reduce((sum, t) => sum + (t.final_pnl || 0), 0));

  const profitFactor = grossLoss !== 0 ? grossProfit / grossLoss : (grossProfit > 0 ? 999 : 0);

  const totalProfit = trades.reduce((sum, t) => sum + (t.final_pnl || 0), 0);

  const winningTrades = trades.filter(t => (t.final_pnl || 0) > 0);
  const losingTrades = trades.filter(t => (t.final_pnl || 0) < 0);

  const avgWin = winningTrades.length > 0 ? winningTrades.reduce((sum, t) => sum + (t.final_pnl || 0), 0) / winningTrades.length : 0;
  const avgLoss = losingTrades.length > 0 ? losingTrades.reduce((sum, t) => sum + (t.final_pnl || 0), 0) / losingTrades.length : 0;

  return {
    total,
    winRate,
    totalProfit,
    profitFactor,
    avgWin,
    avgLoss
  };
}

// =============================================================================
// NEW: Score-Tier Analysis
// =============================================================================
export function analyzeScoreTiers(trades: Signal[]) {
  const tiers = {
    '90+': trades.filter(t => (t.score || t.entryQuality || 0) >= 90),
    '80-89': trades.filter(t => { const s = t.score || t.entryQuality || 0; return s >= 80 && s < 90; }),
    '70-79': trades.filter(t => { const s = t.score || t.entryQuality || 0; return s >= 70 && s < 80; }),
    '<70': trades.filter(t => (t.score || t.entryQuality || 0) < 70),
  };

  const result: Record<string, any> = {};
  for (const [tier, tierTrades] of Object.entries(tiers)) {
    if (tierTrades.length > 0) {
      const stats = getPerformanceStats(tierTrades);
      result[tier] = {
        ...stats,
        sampleSize: tierTrades.length,
        expectancy: stats.winRate > 0 
          ? (stats.winRate/100 * stats.avgWin) + ((1 - stats.winRate/100) * stats.avgLoss)
          : 0
      };
    }
  }
  return result;
}

// =============================================================================
// NEW: Regime-Specific Analysis
// =============================================================================
export function analyzeByRegime(trades: Signal[]) {
  const regimes: Record<string, Signal[]> = {
    'TREND': [],
    'ROTATION': [],
    'CHOP': [],
    'MANIA': [],
    'UNKNOWN': []
  };

  trades.forEach(t => {
    const regime = t.regimeAtEntry ?? 'UNKNOWN';
    const key = typeof regime === 'string' ? regime : 
                regime === 0 ? 'TREND' : regime === 1 ? 'ROTATION' : regime === 2 ? 'CHOP' : 'MANIA';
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

// =============================================================================
// NEW: Phase-Specific Analysis
// =============================================================================
export function analyzeByPhase(trades: Signal[]) {
  const phases: Record<string, Signal[]> = {
    'EARLY': [],
    'MID': [],
    'LATE': [],
    'reversion': [],
    'UNKNOWN': []
  };

  trades.forEach(t => {
    const phase = t.phase?.toUpperCase() || 'UNKNOWN';
    if (phases[phase]) phases[phase].push(t);
    else phases['UNKNOWN'].push(t);
  });

  const result: Record<string, any> = {};
  for (const [phase, phaseTrades] of Object.entries(phases)) {
    if (phaseTrades.length > 0) {
      result[phase] = getPerformanceStats(phaseTrades);
    }
  }
  return result;
}

// =============================================================================
// NEW: R-Multiple Analysis
// =============================================================================
export function analyzeRMultiples(trades: Signal[]) {
  const rMultiples = trades.map(t => {
    if (!t.risk || !t.final_pnl) return null;
    const riskAmount = Math.abs(t.price - t.risk.stop_loss) / t.price * 100;
    return riskAmount > 0 ? t.final_pnl / riskAmount : null;
  }).filter((r): r is number => r !== null);

  if (rMultiples.length === 0) return null;

  return {
    avgR: rMultiples.reduce((a, b) => a + b, 0) / rMultiples.length,
    maxR: Math.max(...rMultiples),
    minR: Math.min(...rMultiples),
    rDistribution: {
      'R < 0': rMultiples.filter(r => r < 0).length,
      '0 <= R < 1': rMultiples.filter(r => r >= 0 && r < 1).length,
      '1 <= R < 2': rMultiples.filter(r => r >= 1 && r < 2).length,
      'R >= 2': rMultiples.filter(r => r >= 2).length,
    }
  };
}

// =============================================================================
// NEW: Max Drawdown & Consecutive Loss Analysis
// =============================================================================
export function analyzeDrawdown(trades: Signal[]) {
  if (trades.length === 0) {
    return {
      maxDrawdown: 0,
      maxConsecutiveLosses: 0,
      sharpeRatio: 0,
      cumulativePnL: 0,
    };
  }

  const pnls = trades.map(t => t.final_pnl || 0);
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

    if ((trades[i].final_pnl || 0) < 0) {
      currentStreak++;
      if (currentStreak > maxConsecutiveLosses) maxConsecutiveLosses = currentStreak;
    } else {
      currentStreak = 0;
    }
  }

  // Sharpe ratio (simplified)
  const returns = pnls;
  const meanReturn = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + Math.pow(r - meanReturn, 2), 0) / returns.length;
  const stdDev = Math.sqrt(variance);
  const sharpe = stdDev > 0 ? (meanReturn / stdDev) * Math.sqrt(252) : 0;

  return {
    maxDrawdown,
    maxConsecutiveLosses,
    sharpeRatio: sharpe,
    cumulativePnL: cumulative.length > 0 ? cumulative[cumulative.length - 1] : 0
  };
}

export function groupByVCI(trades: Signal[]) {
  const buckets = {
    high: [] as Signal[],
    mid: [] as Signal[],
    low: [] as Signal[]
  };

  trades.forEach(t => {
    const vci = t.vci || 0;
    if (vci > 5.0) buckets.high.push(t);
    else if (vci > 2.5) buckets.mid.push(t);
    else buckets.low.push(t);
  });

  return {
    high: getPerformanceStats(buckets.high),
    mid: getPerformanceStats(buckets.mid),
    low: getPerformanceStats(buckets.low)
  };
}

export function groupBySession(trades: Signal[]) {
  const sessions = { Asia: [] as Signal[], EU: [] as Signal[], US: [] as Signal[] };

  trades.forEach(t => {
    const hour = new Date(t.timestamp).getUTCHours();
    if (hour >= 0 && hour < 8) sessions.Asia.push(t);
    else if (hour >= 8 && hour < 16) sessions.EU.push(t);
    else sessions.US.push(t);
  });

  return {
    Asia: getPerformanceStats(sessions.Asia),
    EU: getPerformanceStats(sessions.EU),
    US: getPerformanceStats(sessions.US)
  };
}

export function patternAnalysis(trades: Signal[]) {
  const trapTrades = trades.filter(t => t.trap_confirmed);
  const noTrapTrades = trades.filter(t => !t.trap_confirmed);

  return {
    trap: getPerformanceStats(trapTrades),
    noTrap: getPerformanceStats(noTrapTrades)
  };
}

export function getTopSetup(trades: Signal[]) {
  const buckets: Record<string, Signal[]> = {};
  
  trades.forEach(t => {
    const vciBand = t.vci !== undefined ? (t.vci > 5.0 ? 'VCI > 5.0' : t.vci > 2.5 ? 'VCI 2.5-5.0' : 'Low VCI') : 'No VCI';
    const trapStatus = t.trap_confirmed ? 'Trap Detected' : 'No Trap';
    const scoreTier = (t.score || t.entryQuality || 0) >= 90 ? 'Score 90+' : (t.score || t.entryQuality || 0) >= 75 ? 'Score 75-89' : 'Score <75';
    const hour = new Date(t.timestamp).getUTCHours();
    let session = 'US Session';
    if (hour >= 0 && hour < 8) session = 'Asia Session';
    else if (hour >= 8 && hour < 16) session = 'EU Session';
    
    const key = `${vciBand} + ${trapStatus} + ${scoreTier} + ${session}`;
    if (!buckets[key]) buckets[key] = [];
    buckets[key].push(t);
  });

  let bestSetup: TopSetup | null = null;
  let bestWinRate = -1;

  Object.entries(buckets).forEach(([key, bucketTrades]) => {
    if (bucketTrades.length >= 2) {
      const stats = getPerformanceStats(bucketTrades);
      const confidence = bucketTrades.length >= 10 ? 'high' : bucketTrades.length >= 5 ? 'medium' : 'low';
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

  return bestSetup || {
    conditions: "Gathering specific setups...",
    winRate: 0,
    sampleSize: 0,
    profitFactor: 0,
    confidence: 'low',
  };
}

export async function computeAnalytics(mode?: 'LIVE' | 'PAPER'): Promise<AnalyticsSummaryV3> {
  let trades = await getSignalHistory() as Signal[];
  
  if (mode) {
    trades = trades.filter(t => t.mode === mode);
  }
  
  const overview = trades.length > 0 ? getPerformanceStats(trades) : {
      total: 0,
      winRate: 0,
      totalProfit: 0,
      profitFactor: 0,
      avgWin: 0,
      avgLoss: 0
  };

  // NEW: Extended analytics
  const scoreTiers = analyzeScoreTiers(trades);
  const regimeStats = analyzeByRegime(trades);
  const phaseStats = analyzeByPhase(trades);
  const rMultiples = analyzeRMultiples(trades);
  const drawdown = analyzeDrawdown(trades);

  return {
    overview,
    vci: groupByVCI(trades),
    sessions: groupBySession(trades),
    patterns: patternAnalysis(trades),
    topSetup: getTopSetup(trades),
    // Extended fields (add to types.ts)
    scoreTiers,
    regimeStats,
    phaseStats,
    rMultiples,
    drawdown
  } as any; // Cast needed until types.ts is updated
}
