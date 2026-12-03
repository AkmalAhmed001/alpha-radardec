import { Signal } from '../types';

const FIFTEEN_MINUTES_MS = 15 * 60_000;
export const MAX_SIMILAR_TRADES_PER_SYMBOL = 2;
export const SYMBOL_FREEZE_MS = 2 * 60 * 60 * 1000; // 2 hours
export const DEFAULT_PAPER_TIME_STOP_MS = 12 * 60 * 60 * 1000; // 12 hours

export function getPaperTradeKey(signal: Signal): string {
  const strategy = signal.strategy || signal.strategy_name || 'default';
  // V7 signal IDs already encode the 15m candle timestamp; other engines use Date.now().
  const barBucket = Math.floor((signal.timestamp || Date.now()) / FIFTEEN_MINUTES_MS);
  return `${signal.symbol}|${strategy}|${signal.type}|${barBucket}`;
}

export function computeDynamicPositionSize(signal: Signal): number {
  if (signal.positionSize && Number.isFinite(signal.positionSize) && signal.positionSize > 0) {
    return signal.positionSize;
  }
  const score = signal.score || signal.entryQuality || 75;
  if (score >= 90) return 1.5;
  if (score >= 82) return 1.25;
  if (score >= 75) return 1.0;
  return 0.75;
}

export function simulateTrade(signal: Signal, now: number = Date.now()): Signal {
  const openedAt = signal.opened_at ?? now;
  const entryTs = signal.timestamp || openedAt;
  const paperTradeKey = signal.paperTradeKey || getPaperTradeKey(signal);
  const baseRisk = signal.risk
    ? {
        ...signal.risk,
        initial_stop_loss: signal.risk.initial_stop_loss ?? signal.risk.stop_loss,
        breakeven_set: signal.risk.breakeven_set ?? false,
        time_stop_ms:
          signal.risk.time_stop_ms && signal.risk.time_stop_ms > 0
            ? signal.risk.time_stop_ms
            : DEFAULT_PAPER_TIME_STOP_MS,
        highestPriceSinceEntry: signal.risk.highestPriceSinceEntry ?? signal.price,
        lowestPriceSinceEntry: signal.risk.lowestPriceSinceEntry ?? signal.price,
      }
    : undefined;

  return {
    ...signal,
    id: signal.id.endsWith('-paper') ? signal.id : `${signal.id}-paper`,
    sourceSignalId: signal.sourceSignalId || signal.id,
    paperTradeKey,
    mode: 'PAPER',
    opened_at: openedAt,
    timestamp: entryTs,
    positionSize: computeDynamicPositionSize(signal),
    currentPrice: signal.currentPrice ?? signal.price,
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

  const pnlPct = calculatePnlPct(trade.type, trade.price, currentPrice);
  const existingHistory = Array.isArray(trade.pnlHistory) ? trade.pnlHistory : [];
  const lastPoint = existingHistory[existingHistory.length - 1];
  const shouldAppend = !lastPoint || now - lastPoint.timestamp >= 15_000;
  const nextHistory = shouldAppend
    ? [...existingHistory, { timestamp: now, pnl: pnlPct }].slice(-120)
    : existingHistory;

  const prevHigh = trade.risk?.highestPriceSinceEntry ?? trade.price;
  const prevLow = trade.risk?.lowestPriceSinceEntry ?? trade.price;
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
  const entry = marked.price;
  const prevLifecycleStatus = marked.lifecycle?.status || 'OPEN';
  const prevStopLoss = marked.risk.stop_loss;
  const lifecycle: NonNullable<Signal['lifecycle']> = {
    ...(marked.lifecycle || { status: 'OPEN' }),
  };
  const risk: NonNullable<Signal['risk']> = {
    ...marked.risk,
    initial_stop_loss: marked.risk.initial_stop_loss ?? marked.risk.stop_loss,
  };

  // 1. Check stop-loss trigger against current active stop (raw, breakeven, or trailing)
  const hitSL = isLong ? currentPrice <= risk.stop_loss : currentPrice >= risk.stop_loss;
  if (hitSL) {
    const exitPrice = risk.stop_loss;
    const pnlPct = calculatePnlPct(marked.type, entry, exitPrice);
    const outcome: 'TP' | 'SL' = pnlPct >= 0 ? 'TP' : 'SL';
    const exitReason: Signal['exit_reason'] =
      pnlPct > 0.05 ? 'TRAILING_TP' : risk.breakeven_set ? 'BREAKEVEN_SL' : 'STOP_LOSS';

    const closedTrade: Signal = {
      ...marked,
      risk,
      currentPrice: exitPrice,
      pnl: pnlPct,
      final_pnl: pnlPct,
      exit_price: exitPrice,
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
    return { status: 'CLOSED', trade: closedTrade, changed: true, outcome, exitPrice, exitReason, pnlPct };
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
    const trailDist = lifecycle.status === 'TP2' ? atr * 0.9 : atr * 1.35;
    if (isLong) {
      const peakPrice = Math.max(risk.highestPriceSinceEntry ?? currentPrice, currentPrice);
      const trailCandidate = Math.min(currentPrice * 0.998, peakPrice - trailDist);
      if (trailCandidate > risk.stop_loss) {
        risk.stop_loss = trailCandidate;
        risk.trailing_stop = trailCandidate;
      }
    } else {
      const troughPrice = Math.min(risk.lowestPriceSinceEntry ?? currentPrice, currentPrice);
      const trailCandidate = Math.max(currentPrice * 1.002, troughPrice + trailDist);
      if (trailCandidate < risk.stop_loss) {
        risk.stop_loss = trailCandidate;
        risk.trailing_stop = trailCandidate;
      }
    }
  }

  // 6. Check time-stop expiration
  const maxHoldMs =
    risk.time_stop_ms && risk.time_stop_ms > 0 ? risk.time_stop_ms : DEFAULT_PAPER_TIME_STOP_MS;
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
  const pnlPct = calculatePnlPct(marked.type, marked.price, exitPrice);
  const openedAt = marked.opened_at ?? marked.timestamp ?? now;
  const closedTrade: Signal = {
    ...marked,
    currentPrice: exitPrice,
    pnl: pnlPct,
    final_pnl: pnlPct,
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

export interface SymbolEligibilityResult {
  allowed: boolean;
  reason?: 'FROZEN' | 'MAX_SIMILAR_TRADES';
  freezeUntil?: number;
  openCount: number;
  recentCount: number;
}

export function pruneExpiredFreezes(freezeMap: Map<string, number>, now: number = Date.now()): void {
  for (const [symbol, until] of freezeMap.entries()) {
    if (!Number.isFinite(until) || until <= now) {
      freezeMap.delete(symbol);
    }
  }
}

export function syncSymbolFreezesFromTrades(
  openTrades: Signal[],
  recentClosedTrades: Signal[],
  freezeMap: Map<string, number>,
  now: number = Date.now()
): boolean {
  let changed = false;
  const bySymbol = new Map<string, number[]>();

  for (const t of openTrades) {
    const list = bySymbol.get(t.symbol) || [];
    list.push(t.timestamp || now);
    bySymbol.set(t.symbol, list);
  }
  for (const t of recentClosedTrades) {
    if (now - (t.timestamp || 0) < SYMBOL_FREEZE_MS) {
      const list = bySymbol.get(t.symbol) || [];
      list.push(t.timestamp || now);
      bySymbol.set(t.symbol, list);
    }
  }

  for (const [symbol, timestamps] of bySymbol.entries()) {
    if (timestamps.length >= MAX_SIMILAR_TRADES_PER_SYMBOL) {
      const latestTs = Math.max(...timestamps);
      const targetFreeze = latestTs + SYMBOL_FREEZE_MS;
      const currentFreeze = freezeMap.get(symbol) || 0;
      if (targetFreeze > now && targetFreeze > currentFreeze) {
        freezeMap.set(symbol, targetFreeze);
        changed = true;
      }
    }
  }

  return changed;
}

export function evaluateSymbolTradeEligibility(
  symbol: string,
  openTrades: Signal[],
  recentClosedTrades: Signal[],
  freezeMap: Map<string, number>,
  now: number = Date.now()
): SymbolEligibilityResult {
  const openForSymbol = openTrades.filter((t) => t.symbol === symbol);
  const recentClosedForSymbol = recentClosedTrades.filter(
    (t) => t.symbol === symbol && now - (t.timestamp || 0) < SYMBOL_FREEZE_MS
  );

  const openCount = openForSymbol.length;
  const recentCount = openCount + recentClosedForSymbol.length;

  const existingFreeze = freezeMap.get(symbol);
  if (existingFreeze && now < existingFreeze) {
    return {
      allowed: false,
      reason: 'FROZEN',
      freezeUntil: existingFreeze,
      openCount,
      recentCount,
    };
  }

  if (openCount >= MAX_SIMILAR_TRADES_PER_SYMBOL || recentCount >= MAX_SIMILAR_TRADES_PER_SYMBOL) {
    const timestamps = [...openForSymbol, ...recentClosedForSymbol].map((t) => t.timestamp || now);
    const latestTs = timestamps.length > 0 ? Math.max(...timestamps) : now;
    const freezeUntil = latestTs + SYMBOL_FREEZE_MS;
    if (freezeUntil > now) {
      freezeMap.set(symbol, freezeUntil);
    }
    return {
      allowed: false,
      reason: 'MAX_SIMILAR_TRADES',
      freezeUntil: freezeUntil > now ? freezeUntil : undefined,
      openCount,
      recentCount,
    };
  }

  return {
    allowed: true,
    openCount,
    recentCount,
  };
}
