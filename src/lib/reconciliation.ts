import { PHASE1_CONFIG } from '../config/phase1';
import { Signal } from '../types';
import { normalizeSymbol } from './signal_id';

export type ReconciliationAnomalyCategory =
  | 'NULL_FINAL_PNL'
  | 'INCOMPLETE_FUNDING'
  | 'MISSING_COST_SOURCE'
  | 'RETRO_ESTIMATE_MISMATCH'
  | 'DOUBLE_COUNTED_STOP_SLIPPAGE'
  | 'MISSING_OR_INVERTED_INITIAL_SL'
  | 'STALE_ENTRY_RISK_METRICS'
  | 'MISSING_EXIT_PRICE'
  | 'MISSING_OR_INVALID_TIMESTAMPS'
  | 'DUPLICATE_OPEN_SYMBOLS';

export type ReconciliationSeverity = 'HIGH' | 'MEDIUM' | 'INFO';

export interface ReconciliationAnomalyItem {
  id: string;
  symbol: string;
  category: ReconciliationAnomalyCategory;
  severity: ReconciliationSeverity;
  detail: string;
}

export interface HistoricalReconciliationReport {
  generatedAt: number;
  readOnly: true;
  closedCount: number;
  activeCount: number;
  populations: {
    simulated: number;
    retroEstimate: number;
    incomplete: number;
    unassigned: number;
    nullGrossPnl: number;
  };
  retroAudit: {
    totalRetro: number;
    cleanRetro: number;
    mismatchedRetro: number;
  };
  anomalyCounts: Record<ReconciliationAnomalyCategory, number>;
  totalAnomalies: number;
  hasAnomalies: boolean;
  anomalies: ReconciliationAnomalyItem[];
}

function emptyCategoryCounts(): Record<ReconciliationAnomalyCategory, number> {
  return {
    NULL_FINAL_PNL: 0,
    INCOMPLETE_FUNDING: 0,
    MISSING_COST_SOURCE: 0,
    RETRO_ESTIMATE_MISMATCH: 0,
    DOUBLE_COUNTED_STOP_SLIPPAGE: 0,
    MISSING_OR_INVERTED_INITIAL_SL: 0,
    STALE_ENTRY_RISK_METRICS: 0,
    MISSING_EXIT_PRICE: 0,
    MISSING_OR_INVALID_TIMESTAMPS: 0,
    DUPLICATE_OPEN_SYMBOLS: 0,
  };
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Strictly read-only historical accounting & risk reconciliation analyzer.
 * Never mutates input signals and performs zero persistence writes.
 */
export function reconcileHistoricalRecords(
  closedTrades: readonly Signal[],
  activeTrades: readonly Signal[] = []
): HistoricalReconciliationReport {
  const counts = emptyCategoryCounts();
  const anomalies: ReconciliationAnomalyItem[] = [];

  const pushAnomaly = (
    id: string,
    symbol: string,
    category: ReconciliationAnomalyCategory,
    severity: ReconciliationSeverity,
    detail: string
  ) => {
    counts[category] += 1;
    anomalies.push({ id, symbol, category, severity, detail });
  };

  let simulated = 0;
  let retroEstimate = 0;
  let incomplete = 0;
  let unassigned = 0;
  let nullGrossPnl = 0;

  let totalRetro = 0;
  let cleanRetro = 0;
  let mismatchedRetro = 0;

  for (const t of closedTrades) {
    const sym = normalizeSymbol(t.symbol || 'UNKNOWN');

    // 1. Population accounting
    if (!isFiniteNum(t.final_pnl)) {
      nullGrossPnl += 1;
      pushAnomaly(
        t.id,
        sym,
        'NULL_FINAL_PNL',
        'HIGH',
        `Closed trade (${t.outcome ?? 'UNKNOWN'}) has missing/null final_pnl; excluded from finalized KPIs.`
      );
    }

    const isIncomplete =
      t.funding_accounting_status === 'INCOMPLETE' || !isFiniteNum(t.final_pnl_net_pct);

    if (t.cost_accounting_source === 'SIMULATED' && !isIncomplete) {
      simulated += 1;
    } else if (t.cost_accounting_source === 'RETRO_ESTIMATE' && !isIncomplete) {
      retroEstimate += 1;
    } else if (t.funding_accounting_status === 'INCOMPLETE') {
      incomplete += 1;
    } else {
      unassigned += 1;
    }

    if (t.funding_accounting_status === 'INCOMPLETE') {
      pushAnomaly(
        t.id,
        sym,
        'INCOMPLETE_FUNDING',
        'MEDIUM',
        `Trade has funding_accounting_status=INCOMPLETE (funding_pct=${t.funding_pct ?? 'null'}, net=${t.final_pnl_net_pct ?? 'null'}).`
      );
    } else if (!isFiniteNum(t.final_pnl_net_pct)) {
      pushAnomaly(
        t.id,
        sym,
        'INCOMPLETE_FUNDING',
        'MEDIUM',
        `Trade missing final_pnl_net_pct despite funding_accounting_status=${t.funding_accounting_status ?? 'UNSET'}.`
      );
    } else if (
      t.cost_accounting_source !== 'SIMULATED' &&
      t.cost_accounting_source !== 'RETRO_ESTIMATE'
    ) {
      pushAnomaly(
        t.id,
        sym,
        'MISSING_COST_SOURCE',
        'MEDIUM',
        `Finalized net PnL (${t.final_pnl_net_pct.toFixed(4)}%) lacks cost_accounting_source provenance.`
      );
    }

    // 2. RETRO_ESTIMATE arithmetic integrity (fees/slippage/gross preserved)
    if (t.cost_accounting_source === 'RETRO_ESTIMATE') {
      totalRetro += 1;
      const baseGross = isFiniteNum(t.gross_pnl_pct)
        ? t.gross_pnl_pct
        : isFiniteNum(t.final_pnl)
          ? t.final_pnl
          : null;
      const fees = isFiniteNum(t.fees_pct) ? t.fees_pct : 0;
      const slip = isFiniteNum(t.slippage_pct) ? t.slippage_pct : 0;
      const funding = isFiniteNum(t.funding_pct) ? t.funding_pct : null;

      if (baseGross === null || funding === null || !isFiniteNum(t.final_pnl_net_pct)) {
        mismatchedRetro += 1;
        pushAnomaly(
          t.id,
          sym,
          'RETRO_ESTIMATE_MISMATCH',
          'HIGH',
          `RETRO_ESTIMATE row missing gross (${baseGross}), funding (${funding}), or net (${t.final_pnl_net_pct}).`
        );
      } else {
        const expectedNet = baseGross - fees - slip - funding;
        if (Math.abs(expectedNet - t.final_pnl_net_pct) > 0.01) {
          mismatchedRetro += 1;
          pushAnomaly(
            t.id,
            sym,
            'RETRO_ESTIMATE_MISMATCH',
            'HIGH',
            `RETRO_ESTIMATE arithmetic mismatch: stored net=${t.final_pnl_net_pct.toFixed(4)}% vs gross(${baseGross.toFixed(4)})-fees(${fees.toFixed(4)})-slip(${slip.toFixed(4)})-funding(${funding.toFixed(4)})=${expectedNet.toFixed(4)}%.`
          );
        } else {
          cleanRetro += 1;
        }
      }
    }

    // 3. Historical stop-slippage double-counting check
    if (
      isFiniteNum(t.stop_slippage_pct) &&
      t.stop_slippage_pct > 0 &&
      isFiniteNum(t.slippage_pct) &&
      t.cost_accounting_source === 'SIMULATED'
    ) {
      const entryOnlySlipPct =
        (t.liquidity_tier === 'LIQUID'
          ? PHASE1_CONFIG.costModel.liquidEntryTimeSlippageBps
          : PHASE1_CONFIG.costModel.otherEntryTimeSlippageBps) / 100;
      if (t.slippage_pct > entryOnlySlipPct + 0.01) {
        pushAnomaly(
          t.id,
          sym,
          'DOUBLE_COUNTED_STOP_SLIPPAGE',
          'MEDIUM',
          `Historical trade has stop_slippage_pct=${t.stop_slippage_pct.toFixed(4)}% embedded in exit_price AND modelled exit stop slippage (slippage_pct=${t.slippage_pct.toFixed(4)}% > entry-only ${entryOnlySlipPct.toFixed(4)}%).`
        );
      }
    }

    // 4. Exit price & timestamps check
    if (!isFiniteNum(t.exit_price) || t.exit_price <= 0) {
      pushAnomaly(
        t.id,
        sym,
        'MISSING_EXIT_PRICE',
        'INFO',
        `Closed trade lacks positive recorded exit_price (exit_price=${t.exit_price ?? 'null'}).`
      );
    }

    const openedAt = t.opened_at ?? t.timestamp;
    if (!isFiniteNum(openedAt) || !isFiniteNum(t.closed_at) || t.closed_at < openedAt) {
      pushAnomaly(
        t.id,
        sym,
        'MISSING_OR_INVALID_TIMESTAMPS',
        'MEDIUM',
        `Invalid holding timestamps (opened_at=${openedAt ?? 'null'}, closed_at=${t.closed_at ?? 'null'}).`
      );
    }
  }

  // 5. Risk integrity across both closed and active trades
  const allRiskChecked = [...closedTrades, ...activeTrades];
  for (const t of allRiskChecked) {
    if (!t.risk) continue;
    const sym = normalizeSymbol(t.symbol || 'UNKNOWN');
    const entry = isFiniteNum(t.entry_price) && t.entry_price > 0 ? t.entry_price : t.price;
    const trailed = Boolean(t.risk.breakeven_set || (isFiniteNum(t.risk.trailing_stop) && t.risk.trailing_stop > 0));
    const initSl = isFiniteNum(t.risk.initial_stop_loss)
      ? t.risk.initial_stop_loss
      : trailed
        ? null
        : isFiniteNum(t.risk.stop_loss)
          ? t.risk.stop_loss
          : null;

    if (initSl === null || initSl <= 0) {
      pushAnomaly(
        t.id,
        sym,
        'MISSING_OR_INVERTED_INITIAL_SL',
        'HIGH',
        `Trailed/active trade missing initial_stop_loss (stop_loss=${t.risk.stop_loss}).`
      );
      continue;
    }

    const validPolarity = t.type === 'LONG' ? initSl < entry : initSl > entry;
    if (!validPolarity) {
      pushAnomaly(
        t.id,
        sym,
        'MISSING_OR_INVERTED_INITIAL_SL',
        'HIGH',
        `Invalid ${t.type} initial_stop_loss=${initSl} vs entry=${entry}.`
      );
      continue;
    }

    if (
      isFiniteNum(t.entry_price) &&
      t.entry_price > 0 &&
      isFiniteNum(t.signal_reference_price) &&
      Math.abs(t.entry_price - t.signal_reference_price) / t.signal_reference_price > 0.0001 &&
      isFiniteNum(t.risk.risk_pct)
    ) {
      const actualRiskPct = (Math.abs(t.entry_price - initSl) / t.entry_price) * 100;
      if (Math.abs(t.risk.risk_pct - actualRiskPct) > 0.05) {
        pushAnomaly(
          t.id,
          sym,
          'STALE_ENTRY_RISK_METRICS',
          'MEDIUM',
          `Stored risk_pct=${t.risk.risk_pct.toFixed(2)}% reflects signal reference (${t.signal_reference_price}) rather than actual admitted entry (${t.entry_price}, expected ${actualRiskPct.toFixed(2)}%).`
        );
      }
    }
  }

  // 6. Duplicate open symbol check on active trades
  const activeBySymbol = new Map<string, string[]>();
  for (const t of activeTrades) {
    const sym = normalizeSymbol(t.symbol || 'UNKNOWN');
    const list = activeBySymbol.get(sym) ?? [];
    list.push(t.id);
    activeBySymbol.set(sym, list);
  }
  for (const [sym, ids] of activeBySymbol.entries()) {
    if (ids.length > 1) {
      pushAnomaly(
        ids.join(','),
        sym,
        'DUPLICATE_OPEN_SYMBOLS',
        'HIGH',
        `${ids.length} active positions share symbol ${sym}: ${ids.join(', ')}`
      );
    }
  }

  const totalAnomalies = Object.values(counts).reduce((s, n) => s + n, 0);

  return {
    generatedAt: Date.now(),
    readOnly: true,
    closedCount: closedTrades.length,
    activeCount: activeTrades.length,
    populations: {
      simulated,
      retroEstimate,
      incomplete,
      unassigned,
      nullGrossPnl,
    },
    retroAudit: {
      totalRetro,
      cleanRetro,
      mismatchedRetro,
    },
    anomalyCounts: counts,
    totalAnomalies,
    hasAnomalies: totalAnomalies > 0,
    anomalies,
  };
}
