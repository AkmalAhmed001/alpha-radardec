
export interface RawKline {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  closeTime: number;
  quoteAssetVolume: number;
  trades: number;
  takerBaseVolume: number;
  takerQuoteVolume: number;
}

export interface Kline {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// Candle type for strategy modules (alias for Kline with timestamp)
export interface Candle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// SignalType for simplified strategies
export type SignalType = 'LONG' | 'SHORT';

export interface Ticker {
  symbol: string;
  price: number;
  priceChangePercent: number;
  quoteVolume: number;
  volume?: number;
  avgVolume?: number;
}

export enum MarketRegime {
  TREND,
  ROTATION,
  CHOP,
  MANIA
}

export interface RotationContext {
  appearancesLast2Hours: number;
  rank: number;
  prevRank: number;
  numManiaCoins: number; // Coins above 40%
  avgMarketRSI: number;
  lossesLast10: number;
  session: 'ASIA' | 'LONDON' | 'NEWYORK' | 'OTHER';
  regime: MarketRegime;
  btcRSI: number;
  timeAtExtremeMs: number;
  sizeMultiplier?: number;
}
export interface Signal {
  id: string;
  symbol: string;
  type: 'LONG' | 'SHORT';
  strategy_name?: string; // <--- To separate logs and mechanics
  leverage?: number; // Override default leverage
  phase: string;
  score: number;
  price: number;
  timestamp: number;
  indicators: {
    rsi?: number;
    stoch_rsi?: number;
    bb_pos: number;
    vwap_dist: number;
    vol_mult: number;
    candle_pct: number;
    atr?: number;
    oi_velocity?: number;
    funding_rate?: number;
    basis_pct?: number;
    settlement_mins?: number;
    price_vol_corr?: number;
  };
  news_signal?: string;
  rotation_days?: number;
  vci?: number;
  trap_confirmed?: boolean;
  distribution_score?: number;
  aiAudit?: {
    decision: 'PROCEED' | 'CAUTION' | 'ABORT';
    reasoning: string;
    confidence: number;
  };
  risk?: {
    stop_loss: number;
    initial_stop_loss?: number;
    trailing_stop?: number;
    tp1: number;
    tp2: number;
    tp3?: number;
    risk_pct?: number;
    rr1?: number;
    rr2?: number;
    rr3?: number;
    planned_risk_pct?: number;
    planned_rr1?: number;
    planned_rr2?: number;
    planned_rr3?: number;
    sl_source?: 'STRUCTURE_SWING' | 'ATR_VOLATILITY' | 'GUARDRAIL_CLAMPED';
    tp_source?: 'LIQUIDITY_SNAPPED' | 'R_MULTIPLE_LADDER';
    dca_target?: number; // Price to trigger Dollar Cost Average
    dca_executed?: boolean; // Has it fired?
    dca_multiplier?: number;
    dca_rounds?: number;
    max_dca_rounds?: number;
    breakeven_set?: boolean;
    time_stop_ms?: number; // Max holding time
    highestPriceSinceEntry?: number;
    lowestPriceSinceEntry?: number;
  };
  strategy?: string;
  entryQuality?: number;
  momentumConfirmed?: boolean;
  positionSize?: number;
  reason: string;
  risk_ok: boolean;
  pnl?: number; // Added PNL field
  peak_pnl?: number;
  max_drawdown_pnl?: number;
  regimeAtEntry?: MarketRegime;
  currentPrice?: number; // Added currentPrice field for live sync
  pnlHistory?: { timestamp: number; pnl: number }[]; // Track PNL over time
  outcome?: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL';
  final_pnl?: number;
  exit_price?: number;
  exit_reason?:
    | 'TP1_TARGET'
    | 'TP2_TARGET'
    | 'TP3_TARGET'
    | 'TRAILING_TP'
    | 'BREAKEVEN_SL'
    | 'STOP_LOSS'
    | 'TIME_STOP'
    | 'MANUAL_CLOSE';
  duration_mins?: number;
  opened_at?: number;
  closed_at?: number;
  mode?: 'PAPER' | 'LIVE';
  lifecycle?: {
    status: 'OPEN' | 'TP1' | 'TP2' | 'CLOSED';
    tp1_hit_at?: number;
    tp2_hit_at?: number;
    closed_at?: number;
  };
  slippage?: number;
  live_entry_price?: number;
  executionAudit?: {
    entryPrice: number;
    avgPrice: number;
    slippage: number;
    executionTime: number;
    orderStatus: string;
    sl_error?: string;
    tp_error?: string;
  };
  error?: string;
  orders_synced?: boolean;
  exchangeOrders?: any[];
  sourceSignalId?: string;
  paperTradeKey?: string;
  // Phase 1 deterministic identity & experiment metadata
  signal_timeframe?: string;
  signal_bar_close_time?: number;
  engine_version?: string;
  config_hash?: string;
  active_flags?: Record<string, boolean>;
  vol_mult?: number;
  // Phase 1 admission snapshots
  open_positions_at_entry?: number;
  same_direction_open_at_entry?: number;
  strategy_open_at_entry?: number;
  // Phase 1 entry & stop realism
  signal_reference_price?: number;
  entry_price?: number;
  entry_slippage_pct?: number;
  estimated_execution_slippage_pct?: number;
  stop_slippage_pct?: number;
  liquidity_tier?: 'LIQUID' | 'OTHER';
  // Phase 1 sizing A/B telemetry
  score_size_multiplier?: number;
  position_size_mode?: 'FLAT' | 'SCORE';
  initial_qty?: number;
  remaining_qty?: number;
  notional_usd?: number;
  partial_exits?: Array<{
    timestamp: number;
    price: number;
    qty: number;
    fraction: number;
    reason: string;
    pnlPct: number;
    feePct: number;
    slippagePct: number;
  }>;
  // Phase 1 additive cost & funding accounting (preserves final_pnl)
  gross_pnl_pct?: number;
  fees_pct?: number;
  slippage_pct?: number;
  funding_pct?: number | null;
  final_pnl_net_pct?: number | null;
  funding_accounting_status?: 'COMPLETE' | 'NO_SETTLEMENT' | 'INCOMPLETE';
  funding_settlements?: Array<{
    fundingTime: number;
    fundingRate: number;
    remainingQty: number;
    remainingFraction: number;
    fundingCostPct: number;
  }>;
  fee_model_note?: string;
  cost_accounting_source?: 'SIMULATED' | 'RETRO_ESTIMATE';
}

export interface MarketPerformer {
  symbol: string;
  change7d: number;
  change3h: number;
  currentPrice: number;
}

export interface WeeklyPerformance {
  gainers: MarketPerformer[];
  losers: MarketPerformer[];
  lastUpdate: number;
}

export interface PerformanceStats {
  total: number;
  finalizedTotal?: number;
  nullPnlCount?: number;
  winRate: number;
  totalProfit: number;
  profitFactor: number;
  avgWin: number;
  avgLoss: number;
  expectancy?: number;
}

export interface TopSetup {
  conditions: string;
  winRate: number;
  sampleSize: number;
  profitFactor: number;
  confidence: 'low' | 'medium' | 'high';
}

export interface UtcConcentrationWarning {
  triggered: boolean;
  topBucket: string | null;
  count: number;
  total: number;
  pct: number;
  message: string | null;
}

export interface NetAfterCostsBucketStats extends PerformanceStats {
  coveredTrades: number;
  incompleteFundingTrades: number;
  unassignedNetTrades?: number;
  totalClosed?: number;
  coveragePct?: number;
}

export interface AnalyticsSummaryV3 {
  overview: PerformanceStats;
  unweightedOverview?: PerformanceStats;
  sizeWeightedOverview?: PerformanceStats;
  netAfterCostsOverview?: NetAfterCostsBucketStats & {
    simulated?: NetAfterCostsBucketStats;
    retroEstimate?: NetAfterCostsBucketStats;
    unassigned?: NetAfterCostsBucketStats;
  };
  vci: { high: PerformanceStats; mid: PerformanceStats; low: PerformanceStats };
  compositeVciByStrategy?: Record<string, { high: PerformanceStats; mid: PerformanceStats; low: PerformanceStats }>;
  rvolBuckets?: { low: PerformanceStats; mid: PerformanceStats; high: PerformanceStats; extreme: PerformanceStats; coveredTrades: number };
  sessions: { Asia: PerformanceStats; EU: PerformanceStats; US: PerformanceStats };
  patterns: {
    trap: PerformanceStats;
    noTrap: PerformanceStats;
    status?: string;
    implemented?: boolean;
  };
  topSetup: TopSetup;
  utcConcentrationWarning?: UtcConcentrationWarning;
  scoreTiers?: Record<string, any>;
  regimeStats?: Record<string, any>;
  phaseStats?: Record<string, any>;
  rMultiples?: any;
  drawdown?: any;
}

export interface PumpEvent {
  symbol: string;
  timestamp: number;
  change_pct: number;
  pump_price?: number;
}

export interface ShortCandidate {
  symbol: string;
  pump_pct: number;
  current_change: number;
  rotation_days: number;
  pump_timestamp: number;
  last_price: number;
  vci: number;
  vci_status: 'expansion' | 'weakening' | 'decay' | 'kill-zone';
}

// Production-grade types for backtesting and execution
export interface OHLCV {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Position {
  symbol: string;
  side: 'long' | 'short';
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  unrealizedPnL: number;
  realizedPnL: number;
  openTimestamp: number;
  stopLoss?: number;
  takeProfit?: number;
}

export interface Trade {
  symbol: string;
  side: 'long' | 'short';
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  pnl: number;
  entryTimestamp: number;
  exitTimestamp: number;
  exitReason: 'take_profit' | 'stop_loss' | 'market' | 'time_stop' | 'manual';
}

export interface StrategySignal {
  symbol: string;
  direction: 'long' | 'short';
  entry: number;
  quantity: number;
  stopLoss?: number;
  takeProfit?: number;
  timestamp: number;
  market: boolean;
  confidence?: number;
  metadata?: Record<string, any>;
}
