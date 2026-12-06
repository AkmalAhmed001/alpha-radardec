import { Signal } from '../types';

export const PAPER_CSV_LEGACY_HEADERS = [
  'ID',
  'Symbol',
  'Side',
  'Strategy',
  'Score',
  'OpenedAt',
  'ClosedAt',
  'DurationMins',
  'EntryPrice',
  'ExitPrice',
  'Outcome',
  'ExitReason',
  'FinalPnLPct',
  'PeakPnLPct',
  'MaxDrawdownPct',
] as const;

export const PAPER_CSV_PHASE1_EXTRA_HEADERS = [
  'ExitPriceSource',
  'SignalReferencePrice',
  'EntrySlippagePct',
  'EstExecSlippagePct',
  'StopSlippagePct',
  'GrossPnLPct',
  'FeesPct',
  'SlippagePct',
  'FundingPct',
  'FinalPnLNetPct',
  'FundingAccountingStatus',
  'PositionSizeMode',
  'ScoreSizeMultiplier',
  'AppliedPositionSize',
  'LiquidityTier',
  'OpenPositionsAtEntry',
  'SameDirectionAtEntry',
  'StrategyOpenAtEntry',
  'SignalTimeframe',
  'SignalBarCloseTime',
  'EngineVersion',
  'ConfigHash',
  'CostAccountingSource',
] as const;

function fmtNum(val: number | null | undefined, decimals: number): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '';
  return val.toFixed(decimals);
}

export function buildPaperTradesCsv(records: Signal[]): string {
  const headers = [...PAPER_CSV_LEGACY_HEADERS, ...PAPER_CSV_PHASE1_EXTRA_HEADERS];
  const rows = records.map((r) => {
    const hasRecordedExitPrice =
      typeof r.exit_price === 'number' && Number.isFinite(r.exit_price);
    const exitPriceCell = hasRecordedExitPrice ? r.exit_price! : '';
    const exitPriceSource = hasRecordedExitPrice ? 'RECORDED' : 'MISSING_LEGACY';

    return [
      r.id,
      r.symbol,
      r.type,
      r.strategy_name || r.strategy || 'PAPER',
      r.score ?? '',
      r.opened_at || r.timestamp ? new Date(r.opened_at || r.timestamp).toISOString() : '',
      r.closed_at ? new Date(r.closed_at).toISOString() : '',
      r.duration_mins ?? '',
      r.entry_price ?? r.price,
      exitPriceCell,
      r.outcome ?? '',
      r.exit_reason ?? '',
      fmtNum(r.final_pnl, 4),
      fmtNum(r.peak_pnl, 4),
      fmtNum(r.max_drawdown_pnl, 4),
      exitPriceSource,
      r.signal_reference_price ?? '',
      fmtNum(r.entry_slippage_pct, 4),
      fmtNum(r.estimated_execution_slippage_pct, 4),
      fmtNum(r.stop_slippage_pct, 4),
      fmtNum(r.gross_pnl_pct, 4),
      fmtNum(r.fees_pct, 4),
      fmtNum(r.slippage_pct, 4),
      fmtNum(r.funding_pct, 4),
      fmtNum(r.final_pnl_net_pct, 4),
      r.funding_accounting_status ?? '',
      r.position_size_mode ?? '',
      r.score_size_multiplier ?? '',
      r.positionSize ?? '',
      r.liquidity_tier ?? '',
      r.open_positions_at_entry ?? '',
      r.same_direction_open_at_entry ?? '',
      r.strategy_open_at_entry ?? '',
      r.signal_timeframe ?? '',
      r.signal_bar_close_time ? new Date(r.signal_bar_close_time).toISOString() : '',
      r.engine_version ?? '',
      r.config_hash ?? '',
      r.cost_accounting_source ?? '',
    ];
  });

  return [
    headers.join(','),
    ...rows.map((row) =>
      row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')
    ),
  ].join('\n');
}
