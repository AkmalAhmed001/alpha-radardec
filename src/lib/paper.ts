import { Signal, Ticker } from '../types';
import {
  classifySymbolLiquidity,
  computeConfigHash,
  CostAssumptionsConfig,
  LiquidityTier,
  PHASE1_CONFIG,
  Phase1Config,
  Phase2Flags,
  PositionSizeMode,
} from '../config/phase1';
import {
  computeFundingCost,
  computeTradeCostAccounting,
  findFundingAnomalies,
  exitReasonToCostCategory,
  HistoricalFundingRatePoint,
} from './costs';
import { PortfolioAdmissionSnapshot } from './risk/risk_manager';
import { normalizeStrategyId, normalizeSymbol } from './signal_id';

const FIFTEEN_MINUTES_MS = 15 * 60_000;
export const MAX_SIMILAR_TRADES_PER_SYMBOL = 1;
export const STOP_OUT_COOLDOWN_MS = PHASE1_CONFIG.stopOutCooldownMs;
export const SYMBOL_FREEZE_MS = STOP_OUT_COOLDOWN_MS;
export const DEFAULT_PAPER_TIME_STOP_MS = 12 * 60 * 60 * 1000; // 12 hours

export function getPaperTradeKey(signal: Signal): string {
  const sym = normalizeSymbol(signal.symbol);
  const strategy = normalizeStrategyId(signal.strategy || signal.strategy_name || 'default');
  const timeframe = signal.signal_timeframe || '15m';
  const barCloseTime =
    signal.signal_bar_close_time ??
    Math.floor((signal.timestamp || Date.now()) / FIFTEEN_MINUTES_MS) * FIFTEEN_MINUTES_MS;
  return `${sym}|${strategy}|${signal.type}|${timeframe}|${barCloseTime}`;
}

export function computeScoreSizeMultiplier(signal: Signal): number {
  if (signal.score_size_multiplier && Number.isFinite(signal.score_size_multiplier) && signal.score_size_multiplier > 0) {
    return signal.score_size_multiplier;
  }
  if (signal.positionSize && Number.isFinite(signal.positionSize) && signal.positionSize > 0) {
    return signal.positionSize;
  }
  const score = signal.score || signal.entryQuality || 75;
  if (score >= 90) return 1.5;
  if (score >= 82) return 1.25;
  if (score >= 75) return 1.0;
  return 0.75;
}

export function computeDynamicPositionSize(
  signal: Signal,
  mode: PositionSizeMode = PHASE1_CONFIG.positionSizeMode
): number {
  if (mode === 'FLAT') {
    return 1.0;
  }
  return computeScoreSizeMultiplier(signal);
}

export interface EntryRealismEvaluation {
  allowed: boolean;
  reason?:
    | 'TICKER_UNAVAILABLE'
    | 'TICKER_INVALID'
    | 'TICKER_STALE'
    | 'ADVERSE_ENTRY_DRIFT'
    | 'ADVERSE_STOP_BREACHED';
  detail?: string;
  signalReferencePrice?: number;
  entryPrice?: number;
  entrySlippagePct?: number;
  estimatedExecutionSlippagePct?: number;
  liquidityTier?: LiquidityTier;
  adverseMove?: number;
  maxAllowedMove?: number;
}

export function evaluateEntryRealism(
  signal: Signal,
  ticker: Ticker | undefined,
  tickerObservedAt: number | undefined,
  now: number = Date.now(),
  config: Phase1Config = PHASE1_CONFIG
): EntryRealismEvaluation {
  if (!ticker) {
    return {
      allowed: false,
      reason: 'TICKER_UNAVAILABLE',
      detail: `${signal.symbol}: live ticker unavailable`,
    };
  }

  if (!Number.isFinite(ticker.price) || ticker.price <= 0) {
    return {
      allowed: false,
      reason: 'TICKER_INVALID',
      detail: `${signal.symbol}: invalid ticker price (${ticker.price})`,
    };
  }

  if (
    tickerObservedAt === undefined ||
    !Number.isFinite(tickerObservedAt) ||
    now - tickerObservedAt > config.entryRealism.maxTickerAgeMs
  ) {
    return {
      allowed: false,
      reason: 'TICKER_STALE',
      detail: `${signal.symbol}: ticker is stale (${tickerObservedAt ? Math.round((now - tickerObservedAt) / 1000) : 'unknown'}s old)`,
    };
  }

  const signalReferencePrice =
    signal.signal_reference_price && Number.isFinite(signal.signal_reference_price) && signal.signal_reference_price > 0
      ? signal.signal_reference_price
      : signal.price;

  const livePrice = ticker.price;
  const isLong = signal.type === 'LONG';
  const adverseMove = isLong ? livePrice - signalReferencePrice : signalReferencePrice - livePrice;
  const entrySlippagePct = signalReferencePrice > 0 ? (adverseMove / signalReferencePrice) * 100 : 0;

  const liquidityTier = classifySymbolLiquidity(ticker.quoteVolume, config.costModel);
  const entrySlipBps =
    liquidityTier === 'LIQUID'
      ? config.costModel.liquidEntryTimeSlippageBps
      : config.costModel.otherEntryTimeSlippageBps;
  const estimatedExecutionSlippagePct = entrySlipBps / 100;

  if (signal.risk && Number.isFinite(signal.risk.stop_loss) && signal.risk.stop_loss > 0) {
    const sl = signal.risk.stop_loss;
    const stopBreached = isLong ? livePrice <= sl : livePrice >= sl;
    if (stopBreached) {
      return {
        allowed: false,
        reason: 'ADVERSE_STOP_BREACHED',
        detail: `${signal.symbol}: live price ${livePrice} already beyond stop ${sl}`,
        signalReferencePrice,
        entryPrice: livePrice,
        entrySlippagePct,
        estimatedExecutionSlippagePct,
        liquidityTier,
        adverseMove,
      };
    }

    const initialRiskDist = Math.abs(signalReferencePrice - sl);
    const maxAllowedMove = config.entryRealism.maxAdverseMoveRiskRatio * initialRiskDist;
    if (initialRiskDist > 0 && adverseMove > maxAllowedMove) {
      return {
        allowed: false,
        reason: 'ADVERSE_ENTRY_DRIFT',
        detail: `${signal.symbol}: adverse drift ${adverseMove.toFixed(6)} exceeds ${config.entryRealism.maxAdverseMoveRiskRatio}x risk (${maxAllowedMove.toFixed(6)})`,
        signalReferencePrice,
        entryPrice: livePrice,
        entrySlippagePct,
        estimatedExecutionSlippagePct,
        liquidityTier,
        adverseMove,
        maxAllowedMove,
      };
    }
  }

  return {
    allowed: true,
    signalReferencePrice,
    entryPrice: livePrice,
    entrySlippagePct,
    estimatedExecutionSlippagePct,
    liquidityTier,
    adverseMove,
  };
}

export interface SimulateTradeOptions {
  positionSizeMode?: PositionSizeMode;
  config?: Phase1Config;
  admissionSnapshot?: PortfolioAdmissionSnapshot;
  entryRealism?: {
    signalReferencePrice: number;
    entryPrice: number;
    entrySlippagePct: number;
    estimatedExecutionSlippagePct: number;
    liquidityTier: LiquidityTier;
  };
  flagOverrides?: Partial<Phase2Flags>;
}

export function simulateTrade(
  signal: Signal,
  now: number = Date.now(),
  options?: SimulateTradeOptions
): Signal {
  const config = options?.config ?? PHASE1_CONFIG;
  const positionSizeMode = options?.positionSizeMode ?? config.positionSizeMode;
  const openedAt = signal.opened_at ?? now;
  const entryTs = signal.timestamp || openedAt;
  const paperTradeKey = signal.paperTradeKey || getPaperTradeKey(signal);

  const signalReferencePrice =
    options?.entryRealism?.signalReferencePrice ??
    signal.signal_reference_price ??
    signal.price;
  const entryPrice =
    options?.entryRealism?.entryPrice ??
    signal.entry_price ??
    signal.price;
  const entrySlippagePct =
    options?.entryRealism?.entrySlippagePct ??
    signal.entry_slippage_pct ??
    0;
  const liquidityTier =
    options?.entryRealism?.liquidityTier ??
    signal.liquidity_tier ??
    'OTHER';
  const estimatedExecutionSlippagePct =
    options?.entryRealism?.estimatedExecutionSlippagePct ??
    signal.estimated_execution_slippage_pct ??
    (liquidityTier === 'LIQUID'
      ? config.costModel.liquidEntryTimeSlippageBps
      : config.costModel.otherEntryTimeSlippageBps) / 100;

  const scoreMultiplier = computeScoreSizeMultiplier(signal);
  const actualMultiplier = positionSizeMode === 'FLAT' ? 1.0 : scoreMultiplier;
  const notionalUsd = config.costModel.baseNotionalUsd * actualMultiplier;
  const initialQty = entryPrice > 0 ? notionalUsd / entryPrice : 0;

  const mergedFlags: Record<string, boolean> = {
    ...config.phase2Flags,
    ...(options?.flagOverrides || {}),
  };
  const configHash = computeConfigHash({
    ...config,
    positionSizeMode,
    phase2Flags: mergedFlags,
  });

  let baseRisk: Signal['risk'] = undefined;
  if (signal.risk) {
    const initialSl = signal.risk.initial_stop_loss ?? signal.risk.stop_loss;
    const isLong = signal.type === 'LONG';
    const validProtectiveSl =
      Number.isFinite(initialSl) &&
      initialSl > 0 &&
      entryPrice > 0 &&
      (isLong ? initialSl < entryPrice : initialSl > entryPrice);
    const actualRiskDist = validProtectiveSl ? Math.abs(entryPrice - initialSl) : 0;
    const actualRiskPct =
      actualRiskDist > 0 && entryPrice > 0
        ? Number(((actualRiskDist / entryPrice) * 100).toFixed(4))
        : signal.risk.risk_pct;
    const computeActualRr = (tp?: number, fallbackRr?: number): number | undefined => {
      if (actualRiskDist <= 0 || typeof tp !== 'number' || !Number.isFinite(tp) || tp <= 0) {
        return fallbackRr;
      }
      const rewardDist = isLong ? tp - entryPrice : entryPrice - tp;
      return Number((rewardDist / actualRiskDist).toFixed(2));
    };

    baseRisk = {
      ...signal.risk,
      initial_stop_loss: initialSl,
      planned_risk_pct: signal.risk.planned_risk_pct ?? signal.risk.risk_pct,
      planned_rr1: signal.risk.planned_rr1 ?? signal.risk.rr1,
      planned_rr2: signal.risk.planned_rr2 ?? signal.risk.rr2,
      planned_rr3: signal.risk.planned_rr3 ?? signal.risk.rr3,
      risk_pct: actualRiskPct,
      rr1: computeActualRr(signal.risk.tp1, signal.risk.rr1),
      rr2: computeActualRr(signal.risk.tp2, signal.risk.rr2),
      rr3: computeActualRr(signal.risk.tp3, signal.risk.rr3),
      breakeven_set: signal.risk.breakeven_set ?? false,
      time_stop_ms:
        signal.risk.time_stop_ms && signal.risk.time_stop_ms > 0
          ? signal.risk.time_stop_ms
          : DEFAULT_PAPER_TIME_STOP_MS,
      highestPriceSinceEntry: entryPrice,
      lowestPriceSinceEntry: entryPrice,
    };
  }

  return {
    ...signal,
    symbol: normalizeSymbol(signal.symbol),
    strategy: normalizeStrategyId(signal.strategy || signal.strategy_name || 'default'),
    id: signal.id.endsWith('-paper') ? signal.id : `${signal.id}-paper`,
    sourceSignalId: signal.sourceSignalId || signal.id,
    paperTradeKey,
    mode: 'PAPER',
    opened_at: openedAt,
    timestamp: entryTs,
    price: entryPrice,
    signal_reference_price: signalReferencePrice,
    entry_price: entryPrice,
    entry_slippage_pct: entrySlippagePct,
    estimated_execution_slippage_pct: estimatedExecutionSlippagePct,
    liquidity_tier: liquidityTier,
    positionSize: actualMultiplier,
    score_size_multiplier: scoreMultiplier,
    position_size_mode: positionSizeMode,
    notional_usd: notionalUsd,
    initial_qty: initialQty,
    remaining_qty: initialQty,
    engine_version: signal.engine_version || config.engineVersion,
    config_hash: signal.config_hash || configHash,
    active_flags: signal.active_flags || mergedFlags,
    open_positions_at_entry:
      options?.admissionSnapshot?.open_positions_at_entry ?? signal.open_positions_at_entry,
    same_direction_open_at_entry:
      options?.admissionSnapshot?.same_direction_open_at_entry ?? signal.same_direction_open_at_entry,
    strategy_open_at_entry:
      options?.admissionSnapshot?.strategy_open_at_entry ?? signal.strategy_open_at_entry,
    currentPrice: signal.currentPrice ?? entryPrice,
    pnl: signal.pnl ?? 0,
    peak_pnl: signal.peak_pnl ?? Math.max(0, signal.pnl ?? 0),
    max_drawdown_pnl: signal.max_drawdown_pnl ?? Math.min(0, signal.pnl ?? 0),
    pnlHistory:
      signal.pnlHistory && signal.pnlHistory.length > 0
        ? signal.pnlHistory
        : [{ timestamp: openedAt, pnl: 0 }],
    lifecycle: signal.lifecycle || { status: 'OPEN' },
    risk: baseRisk,
  };
}

export function calculatePnlPct(type: 'LONG' | 'SHORT', entryPrice: number, exitPrice: number): number {
  if (!Number.isFinite(entryPrice) || entryPrice <= 0 || !Number.isFinite(exitPrice) || exitPrice <= 0) {
    return 0;
  }
  return type === 'LONG'
    ? ((exitPrice - entryPrice) / entryPrice) * 100
    : ((entryPrice - exitPrice) / entryPrice) * 100;
}

export function markPaperTradeToMarket(trade: Signal, currentPrice: number, now: number = Date.now()): Signal {
  if (!Number.isFinite(currentPrice) || currentPrice <= 0 || !Number.isFinite(trade.price) || trade.price <= 0) {
    return trade;
  }

  const entryBasis =
    trade.entry_price && Number.isFinite(trade.entry_price) && trade.entry_price > 0
      ? trade.entry_price
      : trade.price;
  const pnlPct = calculatePnlPct(trade.type, entryBasis, currentPrice);
  const existingHistory = Array.isArray(trade.pnlHistory) ? trade.pnlHistory : [];
  const lastPoint = existingHistory[existingHistory.length - 1];
  const shouldAppend = !lastPoint || now - lastPoint.timestamp >= 15_000;
  const nextHistory = shouldAppend
    ? [...existingHistory, { timestamp: now, pnl: pnlPct }].slice(-120)
    : existingHistory;

  const prevHigh = trade.risk?.highestPriceSinceEntry ?? entryBasis;
  const prevLow = trade.risk?.lowestPriceSinceEntry ?? entryBasis;
  const prevPeak = trade.peak_pnl ?? 0;
  const prevDrawdown = trade.max_drawdown_pnl ?? 0;

  return {
    ...trade,
    mode: 'PAPER',
    opened_at: trade.opened_at ?? trade.timestamp ?? now,
    currentPrice,
    pnl: pnlPct,
    peak_pnl: Math.max(prevPeak, pnlPct),
    max_drawdown_pnl: Math.min(prevDrawdown, pnlPct),
    pnlHistory: nextHistory,
    risk: trade.risk
      ? {
          ...trade.risk,
          initial_stop_loss: trade.risk.initial_stop_loss ?? trade.risk.stop_loss,
          highestPriceSinceEntry: Math.max(prevHigh, currentPrice),
          lowestPriceSinceEntry: Math.min(prevLow, currentPrice),
        }
      : trade.risk,
  };
}

export interface PaperTradeEvaluation {
  status: 'OPEN' | 'CLOSED';
  trade: Signal;
  changed: boolean;
  outcome?: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL';
  exitPrice?: number;
  exitReason?: Signal['exit_reason'];
  pnlPct?: number;
}

export function evaluateAndAdvancePaperTrade(
  trade: Signal,
  currentPrice: number,
  now: number = Date.now()
): PaperTradeEvaluation {
  const marked = markPaperTradeToMarket(trade, currentPrice, now);
  if (!marked.risk || !Number.isFinite(currentPrice) || currentPrice <= 0 || !Number.isFinite(marked.price) || marked.price <= 0) {
    return { status: 'OPEN', trade: marked, changed: false };
  }

  const isLong = marked.type === 'LONG';
  const entry =
    marked.entry_price && Number.isFinite(marked.entry_price) && marked.entry_price > 0
      ? marked.entry_price
      : marked.price;
  const prevLifecycleStatus = marked.lifecycle?.status || 'OPEN';
  const prevStopLoss = marked.risk.stop_loss;
  const lifecycle: NonNullable<Signal['lifecycle']> = {
    ...(marked.lifecycle || { status: 'OPEN' }),
  };
  const risk: NonNullable<Signal['risk']> = {
    ...marked.risk,
    initial_stop_loss: marked.risk.initial_stop_loss ?? marked.risk.stop_loss,
  };

  // 1. Check stop-loss trigger against current active stop with gap-through fill realism
  const hitSL = isLong ? currentPrice <= risk.stop_loss : currentPrice >= risk.stop_loss;
  if (hitSL) {
    const fillPrice = isLong
      ? Math.min(risk.stop_loss, currentPrice)
      : Math.max(risk.stop_loss, currentPrice);
    const stopSlippagePct =
      risk.stop_loss > 0
        ? isLong
          ? Math.max(0, ((risk.stop_loss - fillPrice) / risk.stop_loss) * 100)
          : Math.max(0, ((fillPrice - risk.stop_loss) / risk.stop_loss) * 100)
        : 0;
    const pnlPct = calculatePnlPct(marked.type, entry, fillPrice);
    const outcome: 'TP' | 'SL' = pnlPct >= 0 ? 'TP' : 'SL';
    const exitReason: Signal['exit_reason'] =
      pnlPct > 0.05 ? 'TRAILING_TP' : pnlPct < 0 ? 'STOP_LOSS' : risk.breakeven_set ? 'BREAKEVEN_SL' : 'STOP_LOSS';

    const closedTrade: Signal = {
      ...marked,
      risk,
      currentPrice: fillPrice,
      pnl: pnlPct,
      final_pnl: pnlPct,
      gross_pnl_pct: pnlPct,
      stop_slippage_pct: stopSlippagePct,
      exit_price: fillPrice,
      exit_reason: exitReason,
      outcome,
      closed_at: now,
      duration_mins: Math.max(0, Math.round((now - (marked.opened_at ?? marked.timestamp ?? now)) / 60_000)),
      lifecycle: {
        ...lifecycle,
        status: 'CLOSED',
        closed_at: now,
      },
    };
    return { status: 'CLOSED', trade: closedTrade, changed: true, outcome, exitPrice: fillPrice, exitReason, pnlPct };
  }

  const atr =
    marked.indicators?.atr && Number.isFinite(marked.indicators.atr) && marked.indicators.atr > 0
      ? marked.indicators.atr
      : entry * 0.012;

  const hasTp2 =
    Number.isFinite(risk.tp2) &&
    risk.tp2 > 0 &&
    (isLong ? risk.tp2 > risk.tp1 : risk.tp2 < risk.tp1);
  const hasTp3 =
    typeof risk.tp3 === 'number' &&
    Number.isFinite(risk.tp3) &&
    risk.tp3 > 0 &&
    (isLong ? risk.tp3 > risk.tp2 : risk.tp3 < risk.tp2);

  // 2. Check TP1 milestone -> lock breakeven+ if further targets exist, else take profit
  const hitTP1 =
    Number.isFinite(risk.tp1) &&
    risk.tp1 > 0 &&
    (isLong ? currentPrice >= risk.tp1 : currentPrice <= risk.tp1);

  if (hitTP1 && lifecycle.status === 'OPEN') {
    if (!hasTp2) {
      const exitPrice = risk.tp1;
      const pnlPct = calculatePnlPct(marked.type, entry, exitPrice);
      const closedTrade: Signal = {
        ...marked,
        risk,
        currentPrice: exitPrice,
        pnl: pnlPct,
        final_pnl: pnlPct,
        gross_pnl_pct: pnlPct,
        exit_price: exitPrice,
        exit_reason: 'TP1_TARGET',
        outcome: 'TP',
        closed_at: now,
        duration_mins: Math.max(0, Math.round((now - (marked.opened_at ?? marked.timestamp ?? now)) / 60_000)),
        lifecycle: { ...lifecycle, status: 'CLOSED', tp1_hit_at: now, closed_at: now },
      };
      return {
        status: 'CLOSED',
        trade: closedTrade,
        changed: true,
        outcome: 'TP',
        exitPrice,
        exitReason: 'TP1_TARGET',
        pnlPct,
      };
    }

    lifecycle.status = 'TP1';
    lifecycle.tp1_hit_at = lifecycle.tp1_hit_at ?? now;
    const initialRiskDist = Math.abs(entry - (risk.initial_stop_loss ?? risk.stop_loss));
    const minLockGain = Math.max(entry * 0.0015, initialRiskDist * 0.15);
    const breakevenBuffer = isLong ? entry + minLockGain : entry - minLockGain;
    risk.stop_loss = isLong
      ? Math.max(risk.stop_loss, breakevenBuffer)
      : Math.min(risk.stop_loss, breakevenBuffer);
    risk.breakeven_set = true;
    risk.trailing_stop = risk.stop_loss;
  }

  // 3. Check TP2 milestone -> tighten stop to TP1 if TP3 exists, else close at TP2
  const hitTP2 = hasTp2 && (isLong ? currentPrice >= risk.tp2 : currentPrice <= risk.tp2);
  if (hitTP2 && (lifecycle.status === 'OPEN' || lifecycle.status === 'TP1')) {
    if (!hasTp3) {
      const exitPrice = risk.tp2;
      const pnlPct = calculatePnlPct(marked.type, entry, exitPrice);
      const closedTrade: Signal = {
        ...marked,
        risk,
        currentPrice: exitPrice,
        pnl: pnlPct,
        final_pnl: pnlPct,
        gross_pnl_pct: pnlPct,
        exit_price: exitPrice,
        exit_reason: 'TP2_TARGET',
        outcome: 'TP',
        closed_at: now,
        duration_mins: Math.max(0, Math.round((now - (marked.opened_at ?? marked.timestamp ?? now)) / 60_000)),
        lifecycle: {
          ...lifecycle,
          status: 'CLOSED',
          tp1_hit_at: lifecycle.tp1_hit_at ?? now,
          tp2_hit_at: now,
          closed_at: now,
        },
      };
      return {
        status: 'CLOSED',
        trade: closedTrade,
        changed: true,
        outcome: 'TP',
        exitPrice,
        exitReason: 'TP2_TARGET',
        pnlPct,
      };
    }

    lifecycle.status = 'TP2';
    lifecycle.tp1_hit_at = lifecycle.tp1_hit_at ?? now;
    lifecycle.tp2_hit_at = lifecycle.tp2_hit_at ?? now;
    risk.stop_loss = isLong ? Math.max(risk.stop_loss, risk.tp1) : Math.min(risk.stop_loss, risk.tp1);
    risk.breakeven_set = true;
    risk.trailing_stop = risk.stop_loss;
  }

  // 4. Check final TP3 milestone
  const hitTP3 = hasTp3 && (isLong ? currentPrice >= risk.tp3! : currentPrice <= risk.tp3!);
  if (hitTP3) {
    const exitPrice = risk.tp3!;
    const pnlPct = calculatePnlPct(marked.type, entry, exitPrice);
    const closedTrade: Signal = {
      ...marked,
      risk,
      currentPrice: exitPrice,
      pnl: pnlPct,
      final_pnl: pnlPct,
      gross_pnl_pct: pnlPct,
      exit_price: exitPrice,
      exit_reason: 'TP3_TARGET',
      outcome: 'TP',
      closed_at: now,
      duration_mins: Math.max(0, Math.round((now - (marked.opened_at ?? marked.timestamp ?? now)) / 60_000)),
      lifecycle: {
        ...lifecycle,
        status: 'CLOSED',
        tp1_hit_at: lifecycle.tp1_hit_at ?? now,
        tp2_hit_at: lifecycle.tp2_hit_at ?? now,
        closed_at: now,
      },
    };
    return {
      status: 'CLOSED',
      trade: closedTrade,
      changed: true,
      outcome: 'TP',
      exitPrice,
      exitReason: 'TP3_TARGET',
      pnlPct,
    };
  }

  // 5. Dynamic ATR trailing stop once TP1 or TP2 has been reached
  if (lifecycle.status === 'TP1' || lifecycle.status === 'TP2') {
    const initialRiskDist = Math.abs(entry - (risk.initial_stop_loss ?? risk.stop_loss));
    const trailDist =
      lifecycle.status === 'TP2'
        ? Math.max(atr * 1.4, initialRiskDist * 0.6, entry * 0.006)
        : Math.max(atr * 1.85, initialRiskDist * 0.85, entry * 0.008);
    if (isLong) {
      const peakPrice = Math.max(risk.highestPriceSinceEntry ?? currentPrice, currentPrice);
      const trailCandidate = Math.min(currentPrice * 0.996, peakPrice - trailDist);
      if (trailCandidate > risk.stop_loss) {
        risk.stop_loss = trailCandidate;
        risk.trailing_stop = trailCandidate;
      }
    } else {
      const troughPrice = Math.min(risk.lowestPriceSinceEntry ?? currentPrice, currentPrice);
      const trailCandidate = Math.max(currentPrice * 1.004, troughPrice + trailDist);
      if (trailCandidate < risk.stop_loss) {
        risk.stop_loss = trailCandidate;
        risk.trailing_stop = trailCandidate;
      }
    }
  }

  // 6. Check time-stop expiration
  const baseMaxHoldMs =
    risk.time_stop_ms && risk.time_stop_ms > 0 ? risk.time_stop_ms : DEFAULT_PAPER_TIME_STOP_MS;
  const maxHoldMs =
    lifecycle.status === 'TP2'
      ? baseMaxHoldMs * 2
      : lifecycle.status === 'TP1'
        ? Math.round(baseMaxHoldMs * 1.5)
        : baseMaxHoldMs;
  const openedAt = marked.opened_at ?? marked.timestamp ?? now;
  if (now - openedAt >= maxHoldMs) {
    const exitPrice = currentPrice;
    const pnlPct = calculatePnlPct(marked.type, entry, exitPrice);
    const closedTrade: Signal = {
      ...marked,
      risk,
      currentPrice: exitPrice,
      pnl: pnlPct,
      final_pnl: pnlPct,
      gross_pnl_pct: pnlPct,
      exit_price: exitPrice,
      exit_reason: 'TIME_STOP',
      outcome: 'EXPIRED',
      closed_at: now,
      duration_mins: Math.max(0, Math.round((now - openedAt) / 60_000)),
      lifecycle: {
        ...lifecycle,
        status: 'CLOSED',
        closed_at: now,
      },
    };
    return {
      status: 'CLOSED',
      trade: closedTrade,
      changed: true,
      outcome: 'EXPIRED',
      exitPrice,
      exitReason: 'TIME_STOP',
      pnlPct,
    };
  }

  const stageOrSlChanged =
    lifecycle.status !== prevLifecycleStatus || risk.stop_loss !== prevStopLoss;
  return {
    status: 'OPEN',
    trade: {
      ...marked,
      lifecycle,
      risk,
    },
    changed: stageOrSlChanged,
  };
}

export function closePaperTradeManually(
  trade: Signal,
  currentPrice: number,
  now: number = Date.now()
): { trade: Signal; exitPrice: number; pnlPct: number } {
  const exitPrice =
    Number.isFinite(currentPrice) && currentPrice > 0
      ? currentPrice
      : trade.currentPrice && Number.isFinite(trade.currentPrice) && trade.currentPrice > 0
        ? trade.currentPrice
        : trade.price;
  const marked = markPaperTradeToMarket(trade, exitPrice, now);
  const entry =
    marked.entry_price && Number.isFinite(marked.entry_price) && marked.entry_price > 0
      ? marked.entry_price
      : marked.price;
  const pnlPct = calculatePnlPct(marked.type, entry, exitPrice);
  const openedAt = marked.opened_at ?? marked.timestamp ?? now;
  const closedTrade: Signal = {
    ...marked,
    currentPrice: exitPrice,
    pnl: pnlPct,
    final_pnl: pnlPct,
    gross_pnl_pct: pnlPct,
    exit_price: exitPrice,
    exit_reason: 'MANUAL_CLOSE',
    outcome: 'MANUAL',
    closed_at: now,
    duration_mins: Math.max(0, Math.round((now - openedAt) / 60_000)),
    lifecycle: {
      ...(marked.lifecycle || { status: 'OPEN' }),
      status: 'CLOSED',
      closed_at: now,
    },
  };
  return { trade: closedTrade, exitPrice, pnlPct };
}

export function finalizeClosedTradeCosts(
  closedTrade: Signal,
  historicalFundingRates: HistoricalFundingRatePoint[] | null | undefined,
  costModel: CostAssumptionsConfig = PHASE1_CONFIG.costModel,
  fundingIntervalHours?: number | null
): Signal {
  const openedAt = closedTrade.opened_at ?? closedTrade.timestamp ?? Date.now();
  const closedAt = closedTrade.closed_at ?? Date.now();
  const initialQty =
    closedTrade.initial_qty && Number.isFinite(closedTrade.initial_qty) && closedTrade.initial_qty > 0
      ? closedTrade.initial_qty
      : 1;
  const partialExits = Array.isArray(closedTrade.partial_exits) ? closedTrade.partial_exits : [];
  const partialQtyClosed = partialExits.reduce((s, p) => s + (Number.isFinite(p.qty) ? p.qty : 0), 0);
  const remainingFinalQty = Math.max(0, initialQty - partialQtyClosed) || initialQty;

  const rawFinalPnl =
    typeof closedTrade.gross_pnl_pct === 'number' && Number.isFinite(closedTrade.gross_pnl_pct)
      ? closedTrade.gross_pnl_pct
      : typeof closedTrade.final_pnl === 'number' && Number.isFinite(closedTrade.final_pnl)
        ? closedTrade.final_pnl
        : null;

  const exitLegs = [
    ...partialExits.map((p) => ({
      timestamp: p.timestamp,
      qty: p.qty,
      pnlPct: p.pnlPct,
      category: exitReasonToCostCategory(p.reason),
    })),
    {
      timestamp: closedAt,
      qty: remainingFinalQty,
      pnlPct: rawFinalPnl ?? 0,
      category: exitReasonToCostCategory(closedTrade.exit_reason),
      stopSlippagePct: closedTrade.stop_slippage_pct,
    },
  ];

  const breakdown = computeTradeCostAccounting({
    side: closedTrade.type,
    openedAt,
    closedAt,
    initialQty,
    liquidityTier: closedTrade.liquidity_tier ?? 'OTHER',
    exitLegs,
    partialExitsForFunding: partialExits.map((p) => ({ timestamp: p.timestamp, qty: p.qty })),
    historicalFundingRates,
    fundingIntervalHours,
    costModel,
  });

  const fundingAnomalies = findFundingAnomalies(breakdown);
  if (fundingAnomalies.length > 0) {
    console.warn(
      `[FUNDING ANOMALY] ${closedTrade.symbol} ${closedTrade.type} ${closedTrade.id}: funding_pct=${breakdown.funding_pct?.toFixed(3)}% ` +
        `(negative = credit) held ${((closedAt - openedAt) / 3_600_000).toFixed(1)}h; ` +
        `verify against /fapi/v1/fundingRate: ${JSON.stringify(fundingAnomalies)}`
    );
  }

  if (rawFinalPnl === null && partialExits.length === 0) {
    return {
      ...closedTrade,
      remaining_qty: 0,
      fees_pct: breakdown.fees_pct,
      slippage_pct: breakdown.slippage_pct,
      funding_pct: breakdown.funding_pct,
      final_pnl_net_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: breakdown.funding_settlements,
      fee_model_note: breakdown.fee_model_note,
      cost_accounting_source: 'SIMULATED',
    };
  }

  return {
    ...closedTrade,
    remaining_qty: 0,
    gross_pnl_pct: breakdown.gross_pnl_pct,
    fees_pct: breakdown.fees_pct,
    slippage_pct: breakdown.slippage_pct,
    funding_pct: breakdown.funding_pct,
    final_pnl_net_pct: breakdown.final_pnl_net_pct,
    funding_accounting_status: breakdown.funding_accounting_status,
    funding_settlements: breakdown.funding_settlements,
    fee_model_note: breakdown.fee_model_note,
    cost_accounting_source: 'SIMULATED',
  };
}

/**
 * Funding-only retrospective backfill helper for incomplete/legacy closed trades.
 * Never invents or mutates fee, slippage, or legacy final_pnl fields; tags filled
 * rows as cost_accounting_source = 'RETRO_ESTIMATE'.
 */
export function applyRetroFundingBackfill(
  trade: Signal,
  historicalFundingRates: HistoricalFundingRatePoint[] | null | undefined,
  fundingIntervalHours?: number | null
): Signal {
  const openedAt = trade.opened_at ?? trade.timestamp ?? Date.now();
  const closedAt =
    trade.closed_at ??
    openedAt + (trade.duration_mins ? trade.duration_mins * 60_000 : 0);
  const initialQty =
    trade.initial_qty && Number.isFinite(trade.initial_qty) && trade.initial_qty > 0
      ? trade.initial_qty
      : 1;
  const partialExits = Array.isArray(trade.partial_exits) ? trade.partial_exits : [];

  const fundingResult = computeFundingCost({
    side: trade.type,
    openedAt,
    closedAt,
    initialQty,
    partialExits: partialExits.map((p) => ({ timestamp: p.timestamp, qty: p.qty })),
    historicalRates: historicalFundingRates,
    fundingIntervalHours,
  });

  if (fundingResult.funding_accounting_status === 'INCOMPLETE' || fundingResult.funding_pct === null) {
    return {
      ...trade,
      funding_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: [],
    };
  }

  const baseGross =
    typeof trade.gross_pnl_pct === 'number' && Number.isFinite(trade.gross_pnl_pct)
      ? trade.gross_pnl_pct
      : (typeof trade.final_pnl === 'number' && Number.isFinite(trade.final_pnl) ? trade.final_pnl : null);
  const existingFees =
    typeof trade.fees_pct === 'number' && Number.isFinite(trade.fees_pct) ? trade.fees_pct : 0;
  const existingSlip =
    typeof trade.slippage_pct === 'number' && Number.isFinite(trade.slippage_pct) ? trade.slippage_pct : 0;

  if (baseGross === null) {
    return {
      ...trade,
      funding_pct: fundingResult.funding_pct,
      funding_accounting_status: 'INCOMPLETE',
      funding_settlements: fundingResult.funding_settlements,
      final_pnl_net_pct: null,
      cost_accounting_source: 'RETRO_ESTIMATE',
    };
  }

  return {
    ...trade,
    funding_pct: fundingResult.funding_pct,
    funding_accounting_status: fundingResult.funding_accounting_status,
    funding_settlements: fundingResult.funding_settlements,
    final_pnl_net_pct: baseGross - existingFees - existingSlip - fundingResult.funding_pct,
    cost_accounting_source: 'RETRO_ESTIMATE',
  };
}

export interface SymbolEligibilityResult {
  allowed: boolean;
  reason?: 'STOP_OUT_COOLDOWN' | 'MAX_OPEN_PER_SYMBOL' | 'FROZEN' | 'MAX_SIMILAR_TRADES';
  freezeUntil?: number;
  openCount: number;
  recentCount: number;
}

export function getEffectiveNetPnlForCooldown(trade: Signal): number | null {
  if (typeof trade.final_pnl_net_pct === 'number' && Number.isFinite(trade.final_pnl_net_pct)) {
    return trade.final_pnl_net_pct;
  }
  const gross =
    typeof trade.gross_pnl_pct === 'number' && Number.isFinite(trade.gross_pnl_pct)
      ? trade.gross_pnl_pct
      : (typeof trade.final_pnl === 'number' && Number.isFinite(trade.final_pnl) ? trade.final_pnl : null);
  if (gross === null) return null;
  const fees = typeof trade.fees_pct === 'number' && Number.isFinite(trade.fees_pct) ? trade.fees_pct : 0;
  const slip = typeof trade.slippage_pct === 'number' && Number.isFinite(trade.slippage_pct) ? trade.slippage_pct : 0;
  return gross - fees - slip;
}

export function isCooldownTriggerClosure(trade: Signal): boolean {
  if (trade.exit_reason === 'STOP_LOSS') return true;
  if (trade.exit_reason === 'MANUAL_CLOSE' || trade.outcome === 'MANUAL') return true;
  if (trade.outcome === 'SL') return true;
  const netPnl = getEffectiveNetPnlForCooldown(trade);
  if (netPnl !== null && netPnl < 0) return true;
  return false;
}

export function isStopLossClosure(trade: Signal): boolean {
  return isCooldownTriggerClosure(trade);
}

export function pruneExpiredFreezes(freezeMap: Map<string, number>, now: number = Date.now()): void {
  for (const [symbol, until] of freezeMap.entries()) {
    if (!Number.isFinite(until) || until <= now) {
      freezeMap.delete(symbol);
    }
  }
}

export function syncSymbolFreezesFromTrades(
  _openTrades: Signal[],
  recentClosedTrades: Signal[],
  freezeMap: Map<string, number>,
  now: number = Date.now(),
  cooldownMs: number = STOP_OUT_COOLDOWN_MS
): boolean {
  let changed = false;
  for (const t of recentClosedTrades) {
    if (!isCooldownTriggerClosure(t)) continue;
    const sym = normalizeSymbol(t.symbol);
    const closedAt = t.closed_at ?? t.timestamp ?? 0;
    if (!closedAt) continue;
    const targetFreeze = closedAt + cooldownMs;
    const currentFreeze = freezeMap.get(sym) || 0;
    if (targetFreeze > now && targetFreeze > currentFreeze) {
      freezeMap.set(sym, targetFreeze);
      changed = true;
    }
  }
  return changed;
}

export function evaluateSymbolTradeEligibility(
  symbol: string,
  openTrades: Signal[],
  recentClosedTrades: Signal[],
  freezeMap: Map<string, number>,
  now: number = Date.now(),
  cooldownMs: number = STOP_OUT_COOLDOWN_MS
): SymbolEligibilityResult {
  const normSym = normalizeSymbol(symbol);
  const openForSymbol = openTrades.filter((t) => normalizeSymbol(t.symbol) === normSym);
  const recentStopOuts = recentClosedTrades.filter((t) => {
    if (normalizeSymbol(t.symbol) !== normSym) return false;
    if (!isCooldownTriggerClosure(t)) return false;
    const closedAt = t.closed_at ?? t.timestamp ?? 0;
    return closedAt > 0 && now - closedAt < cooldownMs;
  });

  const openCount = openForSymbol.length;
  const recentCount = openCount + recentStopOuts.length;

  // 1. Strict 1 open position per symbol across ALL strategies and directions
  if (openCount >= MAX_SIMILAR_TRADES_PER_SYMBOL) {
    return {
      allowed: false,
      reason: 'MAX_OPEN_PER_SYMBOL',
      openCount,
      recentCount,
    };
  }

  // 2. Cooldown applies for 120m from closed_at after net loss, STOP_LOSS, or MANUAL_CLOSE
  const existingFreeze = freezeMap.get(normSym);
  if (existingFreeze && now < existingFreeze) {
    return {
      allowed: false,
      reason: 'STOP_OUT_COOLDOWN',
      freezeUntil: existingFreeze,
      openCount,
      recentCount,
    };
  }

  if (recentStopOuts.length > 0) {
    const latestClosedAt = Math.max(...recentStopOuts.map((t) => t.closed_at ?? t.timestamp ?? 0));
    const freezeUntil = latestClosedAt + cooldownMs;
    if (freezeUntil > now) {
      freezeMap.set(normSym, freezeUntil);
      return {
        allowed: false,
        reason: 'STOP_OUT_COOLDOWN',
        freezeUntil,
        openCount,
        recentCount,
      };
    }
  }

  return {
    allowed: true,
    openCount,
    recentCount,
  };
}
