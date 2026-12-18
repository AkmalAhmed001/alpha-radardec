import crypto from 'node:crypto';
import { count, desc, eq, gte, inArray, isNotNull, lt, and, notInArray, sql } from 'drizzle-orm';
import { Signal } from '../types';
import { db, createPool } from '../db/index.ts';
import {
  activeSignals,
  cache,
  rejectedSignals,
  scanCycles,
  scannerResults,
  signals as signalsTable,
  stats,
  suppressedSignals,
} from '../db/schema.ts';
import {
  PHASE1_CONFIG,
  PortfolioRiskConfig,
} from '../config/phase1';
import {
  evaluateSymbolTradeEligibility,
  isStopLossClosure,
  STOP_OUT_COOLDOWN_MS,
} from './paper';
import {
  evaluatePortfolioAdmission,
  PortfolioAdmissionSnapshot,
} from './risk/risk_manager';
import { normalizeStrategyId, normalizeSymbol } from './signal_id';

export interface Phase1DbCapabilities {
  checkedAt: number;
  activeHasPhase1Cols: boolean;
  signalsHasPhase1Cols: boolean;
  signalsHasCostSourceCol: boolean;
  hasRejectedSignalsTable: boolean;
  hasSuppressedSignalsTable: boolean;
}

let cachedCapabilities: Phase1DbCapabilities | null = null;
const CAPABILITY_CACHE_TTL_MS = 5 * 60_000;

export function resetPhase1DbCapabilityCache(): void {
  cachedCapabilities = null;
}

export async function detectPhase1DbCapabilities(): Promise<Phase1DbCapabilities> {
  if (cachedCapabilities && Date.now() - cachedCapabilities.checkedAt < CAPABILITY_CACHE_TTL_MS) {
    return cachedCapabilities;
  }

  try {
    const pool = createPool();
    const [colRes, tblRes] = await Promise.all([
      pool.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             (table_name = 'active_signals' AND column_name IN ('status', 'entry_price', 'open_positions_at_entry'))
             OR (table_name = 'signals' AND column_name IN ('gross_pnl_pct', 'final_pnl_net_pct', 'stop_slippage_pct', 'cost_accounting_source'))
           )`
      ),
      pool.query<{ rej: string | null; sup: string | null }>(
        `SELECT
           to_regclass('public.rejected_signals')::text AS rej,
           to_regclass('public.suppressed_signals')::text AS sup`
      ),
    ]);

    const activeCols = new Set(
      colRes.rows.filter((r) => r.table_name === 'active_signals').map((r) => r.column_name)
    );
    const sigCols = new Set(
      colRes.rows.filter((r) => r.table_name === 'signals').map((r) => r.column_name)
    );
    const tblRow = tblRes.rows[0];

    cachedCapabilities = {
      checkedAt: Date.now(),
      activeHasPhase1Cols:
        activeCols.has('status') &&
        activeCols.has('entry_price') &&
        activeCols.has('open_positions_at_entry'),
      signalsHasPhase1Cols:
        sigCols.has('gross_pnl_pct') &&
        sigCols.has('final_pnl_net_pct') &&
        sigCols.has('stop_slippage_pct'),
      signalsHasCostSourceCol: sigCols.has('cost_accounting_source'),
      hasRejectedSignalsTable: Boolean(tblRow?.rej),
      hasSuppressedSignalsTable: Boolean(tblRow?.sup),
    };
  } catch {
    cachedCapabilities = {
      checkedAt: Date.now(),
      activeHasPhase1Cols: false,
      signalsHasPhase1Cols: false,
      signalsHasCostSourceCol: false,
      hasRejectedSignalsTable: false,
      hasSuppressedSignalsTable: false,
    };
  }
  return cachedCapabilities;
}

export function isPgUniqueViolation(error: any): boolean {
  if (!error) return false;
  if (error.code === '23505') return true;
  if (error.cause && error.cause.code === '23505') return true;
  return false;
}

async function withDbRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (error: any) {
      if (isPgUniqueViolation(error)) {
        throw error;
      }
      attempt++;
      if (attempt > retries) {
        throw error;
      }
      try {
        const pool = createPool();
        await pool.query('SELECT 1').catch(() => {});
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
}

let lastActiveSave = 0;
const SIGNAL_SAVE_COOLDOWN = 60 * 1000;

let cachedActiveSignals: Signal[] = [];
let cachedHistory: Signal[] = [];
let lastHistoryFetch = 0;
let lastHistoryLimit = 0;
const HISTORY_CACHE_TTL = 15 * 1000;

const RECENT_REJECTION_CACHE_MAX = 5000;
const seenRejectionIds = new Set<string>();
const fallbackRejectionBuffer: RejectedSignalInput[] = [];
const fallbackSuppressedBuffer: SuppressedSignalInput[] = [];

function safeParseSignal(raw: string): Signal | null {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Signal) : null;
  } catch {
    return null;
  }
}

export async function saveActiveSignals(signalsList: Signal[], force: boolean = false) {
  const now = Date.now();
  cachedActiveSignals = [...signalsList];

  if (!force && now - lastActiveSave < SIGNAL_SAVE_COOLDOWN) {
    return;
  }

  try {
    const caps = await detectPhase1DbCapabilities();
    await withDbRetry(async () => {
      if (signalsList.length === 0) {
        await db.delete(activeSignals);
      } else {
        const keepIds = signalsList.map((s) => s.id);
        await db.delete(activeSignals).where(notInArray(activeSignals.id, keepIds));

        for (const sig of signalsList) {
          if (caps.activeHasPhase1Cols) {
            await db
              .insert(activeSignals)
              .values({
                id: sig.id,
                symbol: sig.symbol,
                metrics: JSON.stringify(sig),
                timestamp: sig.timestamp,
                status: 'OPEN',
                strategy: sig.strategy ?? null,
                side: sig.type ?? null,
                barCloseTime: sig.signal_bar_close_time ?? null,
                engineVersion: sig.engine_version ?? null,
                configHash: sig.config_hash ?? null,
                signalReferencePrice: sig.signal_reference_price ?? null,
                entryPrice: sig.entry_price ?? sig.price ?? null,
                entrySlippagePct: sig.entry_slippage_pct ?? null,
                estimatedExecutionSlippagePct: sig.estimated_execution_slippage_pct ?? null,
                openPositionsAtEntry: sig.open_positions_at_entry ?? null,
                sameDirectionOpenAtEntry: sig.same_direction_open_at_entry ?? null,
                strategyOpenAtEntry: sig.strategy_open_at_entry ?? null,
                scoreSizeMultiplier: sig.score_size_multiplier ?? null,
                positionSizeMode: sig.position_size_mode ?? null,
                liquidityTier: sig.liquidity_tier ?? null,
                volMult: sig.vol_mult ?? sig.indicators?.vol_mult ?? null,
              })
              .onConflictDoUpdate({
                target: activeSignals.id,
                set: {
                  symbol: sig.symbol,
                  metrics: JSON.stringify(sig),
                  timestamp: sig.timestamp,
                },
              });
          } else {
            await db.execute(
              sql`INSERT INTO active_signals (id, symbol, metrics, timestamp)
                  VALUES (${sig.id}, ${sig.symbol}, ${JSON.stringify(sig)}, ${sig.timestamp})
                  ON CONFLICT (id) DO UPDATE SET
                    symbol = EXCLUDED.symbol,
                    metrics = EXCLUDED.metrics,
                    timestamp = EXCLUDED.timestamp`
            );
          }
        }
      }
    });
    lastActiveSave = now;
  } catch (error: any) {
    console.error('Failed to persist active signals:', error);
    throw new Error('Failed to save active signals.', { cause: error });
  }
}

export async function removeActiveSignal(id: string) {
  try {
    await withDbRetry(async () => {
      await db.delete(activeSignals).where(eq(activeSignals.id, id));
    });
    cachedActiveSignals = cachedActiveSignals.filter((s) => s.id !== id);
  } catch (error: any) {
    console.error('Failed to remove active signal:', error);
    throw new Error('Failed to remove active signal.', { cause: error });
  }
}

export async function getActiveSignals(): Promise<Signal[]> {
  try {
    const rows = await withDbRetry(async () => {
      return await db
        .select({ metrics: activeSignals.metrics })
        .from(activeSignals);
    });
    const parsed = rows
      .map((r) => safeParseSignal(r.metrics))
      .filter((s): s is Signal => s !== null);
    cachedActiveSignals = [...parsed];
    return parsed;
  } catch (error: any) {
    console.error('Failed to query active signals:', error);
    return cachedActiveSignals;
  }
}

export interface AtomicAdmissionResult {
  admitted: boolean;
  reason?:
    | 'MAX_OPEN_PER_SYMBOL'
    | 'STOP_OUT_COOLDOWN'
    | 'STRATEGY_LOSS_STREAK_PAUSE'
    | 'MAX_OPEN_POSITIONS'
    | 'MAX_SAME_DIRECTION'
    | 'MAX_PER_STRATEGY'
    | 'DUPLICATE_OPEN_SYMBOL'
    | 'DUPLICATE_SIGNAL_ID';
  detail?: string;
  trade?: Signal;
  snapshot?: PortfolioAdmissionSnapshot;
  openTradesAfter?: Signal[];
}

export const DEFAULT_STRATEGY_MAX_CONSECUTIVE_LOSSES = 3;
export const DEFAULT_STRATEGY_LOSS_PAUSE_MS = 120 * 60_000; // 2 hours

/**
 * Durable per-strategy consecutive stop-loss circuit breaker.
 * If the most recent N closed trades for a strategy are all stop-losses and the latest stop-out
 * occurred within `pauseMs`, pauses new admissions for that strategy until `pauseMs` elapses.
 */
export function evaluateStrategyLossStreakPause(
  strategy: string | undefined,
  recentClosed: Signal[],
  now: number,
  maxConsecutiveLosses: number = DEFAULT_STRATEGY_MAX_CONSECUTIVE_LOSSES,
  pauseMs: number = DEFAULT_STRATEGY_LOSS_PAUSE_MS
): { paused: boolean; streak: number; pauseUntil?: number } {
  if (maxConsecutiveLosses <= 0 || pauseMs <= 0) {
    return { paused: false, streak: 0 };
  }
  const targetStrat = normalizeStrategyId(strategy || 'default');
  const stratClosed = recentClosed
    .filter((t) => normalizeStrategyId(t.strategy || t.strategy_name || 'default') === targetStrat)
    .sort((a, b) => (b.closed_at ?? b.timestamp ?? 0) - (a.closed_at ?? a.timestamp ?? 0));

  let streak = 0;
  for (const trade of stratClosed) {
    if (isStopLossClosure(trade)) {
      streak++;
    } else {
      break;
    }
  }
  if (streak < maxConsecutiveLosses) {
    return { paused: false, streak };
  }
  const latestClosedAt = stratClosed[0]?.closed_at ?? stratClosed[0]?.timestamp ?? 0;
  const pauseUntil = latestClosedAt + pauseMs;
  return { paused: now < pauseUntil, streak, pauseUntil };
}

export interface AdmissionTransactionDriver {
  acquireLock: (lockKey: string) => Promise<void>;
  getOpenSignals: () => Promise<Signal[]>;
  getRecentClosedSignals: (sinceTs: number) => Promise<Signal[]>;
  hasClosedSignalId?: (ids: string[]) => Promise<boolean>;
  insertActiveSignal: (trade: Signal) => Promise<void>;
}

export async function runAtomicAdmissionWithDriver(
  driver: AdmissionTransactionDriver,
  buildTrade: (snapshot: PortfolioAdmissionSnapshot) => Signal,
  candidate: Signal,
  options?: {
    now?: number;
    cooldownMs?: number;
    portfolioLimits?: PortfolioRiskConfig;
    maxConsecutiveStrategyLosses?: number;
    strategyLossPauseMs?: number;
  }
): Promise<AtomicAdmissionResult> {
  const now = options?.now ?? Date.now();
  const cooldownMs = options?.cooldownMs ?? STOP_OUT_COOLDOWN_MS;
  const portfolioLimits = options?.portfolioLimits ?? PHASE1_CONFIG.portfolioRisk;
  const maxConsecutiveLosses =
    options?.maxConsecutiveStrategyLosses ??
    (() => {
      const raw = process.env.STRATEGY_MAX_CONSECUTIVE_LOSSES?.trim();
      const parsed = raw ? Number(raw) : NaN;
      return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : DEFAULT_STRATEGY_MAX_CONSECUTIVE_LOSSES;
    })();
  const strategyLossPauseMs =
    options?.strategyLossPauseMs ??
    (() => {
      const raw = process.env.STRATEGY_LOSS_PAUSE_MINS?.trim();
      const parsed = raw ? Number(raw) : NaN;
      return Number.isFinite(parsed) && parsed >= 0 ? parsed * 60_000 : DEFAULT_STRATEGY_LOSS_PAUSE_MS;
    })();
  const normSym = normalizeSymbol(candidate.symbol);

  await driver.acquireLock(`paper_admission_${normSym}`);
  const openTrades = await driver.getOpenSignals();

  const candidateIds = Array.from(
    new Set([candidate.id, `${candidate.id}-paper`].filter((id): id is string => Boolean(id)))
  );

  if (openTrades.some((t) => candidateIds.includes(t.id) || t.sourceSignalId === candidate.id)) {
    return {
      admitted: false,
      reason: 'DUPLICATE_SIGNAL_ID',
      detail: `${normSym}: signal ${candidate.id} is already open`,
      openTradesAfter: openTrades,
    };
  }

  const recentLookbackMs = Math.max(cooldownMs, strategyLossPauseMs * 3);
  const recentClosed = await driver.getRecentClosedSignals(now - recentLookbackMs);
  const alreadyClosedSameId = driver.hasClosedSignalId
    ? await driver.hasClosedSignalId(candidateIds)
    : recentClosed.some((t) => candidateIds.includes(t.id) || t.sourceSignalId === candidate.id);
  if (alreadyClosedSameId) {
    return {
      admitted: false,
      reason: 'DUPLICATE_SIGNAL_ID',
      detail: `${normSym}: signal ${candidate.id} was already closed on this bar`,
      openTradesAfter: openTrades,
    };
  }

  const lossStreak = evaluateStrategyLossStreakPause(
    candidate.strategy || candidate.strategy_name,
    recentClosed,
    now,
    maxConsecutiveLosses,
    strategyLossPauseMs
  );
  if (lossStreak.paused) {
    const minsLeft = Math.max(1, Math.ceil(((lossStreak.pauseUntil ?? now) - now) / 60_000));
    return {
      admitted: false,
      reason: 'STRATEGY_LOSS_STREAK_PAUSE',
      detail: `${normSym}: strategy ${candidate.strategy || 'default'} paused after ${lossStreak.streak} consecutive SLs (${minsLeft}m remaining)`,
      openTradesAfter: openTrades,
    };
  }

  const symbolElig = evaluateSymbolTradeEligibility(
    normSym,
    openTrades,
    recentClosed,
    new Map(),
    now,
    cooldownMs
  );
  if (!symbolElig.allowed) {
    const mappedReason =
      symbolElig.reason === 'STOP_OUT_COOLDOWN'
        ? 'STOP_OUT_COOLDOWN'
        : 'MAX_OPEN_PER_SYMBOL';
    return {
      admitted: false,
      reason: mappedReason,
      detail:
        mappedReason === 'STOP_OUT_COOLDOWN'
          ? `${normSym}: in ${Math.round(cooldownMs / 60_000)}m stop-out cooldown`
          : `${normSym}: already has an open paper position`,
      openTradesAfter: openTrades,
    };
  }

  const portfolioCheck = evaluatePortfolioAdmission(openTrades, candidate, portfolioLimits);
  if (!portfolioCheck.allowed) {
    return {
      admitted: false,
      reason: portfolioCheck.reason,
      detail: portfolioCheck.detail,
      snapshot: portfolioCheck.snapshot,
      openTradesAfter: openTrades,
    };
  }

  const preparedTrade = buildTrade(portfolioCheck.snapshot);
  preparedTrade.open_positions_at_entry = portfolioCheck.snapshot.open_positions_at_entry;
  preparedTrade.same_direction_open_at_entry = portfolioCheck.snapshot.same_direction_open_at_entry;
  preparedTrade.strategy_open_at_entry = portfolioCheck.snapshot.strategy_open_at_entry;

  try {
    await driver.insertActiveSignal(preparedTrade);
  } catch (err: any) {
    if (isPgUniqueViolation(err)) {
      return {
        admitted: false,
        reason: 'DUPLICATE_OPEN_SYMBOL',
        detail: `${normSym}: concurrent insert blocked by unique constraint (23505)`,
        snapshot: portfolioCheck.snapshot,
        openTradesAfter: openTrades,
      };
    }
    throw err;
  }

  return {
    admitted: true,
    trade: preparedTrade,
    snapshot: portfolioCheck.snapshot,
    openTradesAfter: [...openTrades, preparedTrade],
  };
}

export async function admitPaperTradeAtomically(
  candidate: Signal,
  buildTrade: (snapshot: PortfolioAdmissionSnapshot) => Signal,
  options?: {
    now?: number;
    cooldownMs?: number;
    portfolioLimits?: PortfolioRiskConfig;
  }
): Promise<AtomicAdmissionResult> {
  const now = options?.now ?? Date.now();
  const cooldownMs = options?.cooldownMs ?? STOP_OUT_COOLDOWN_MS;
  const caps = await detectPhase1DbCapabilities();

  try {
    const result = await withDbRetry(async () =>
      db.transaction(async (tx) => {
        const driver: AdmissionTransactionDriver = {
          acquireLock: async () => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('alpha_radar_paper_admission'))`);
          },
          getOpenSignals: async () => {
            const rows = await tx
              .select({ metrics: activeSignals.metrics })
              .from(activeSignals);
            return rows
              .map((r) => safeParseSignal(r.metrics))
              .filter((s): s is Signal => s !== null);
          },
          getRecentClosedSignals: async (sinceTs: number) => {
            const lookbackWindow = sinceTs - 48 * 60 * 60 * 1000;
            const rows = await tx
              .select({ metrics: signalsTable.metrics })
              .from(signalsTable)
              .where(gte(signalsTable.timestamp, lookbackWindow))
              .orderBy(desc(signalsTable.timestamp))
              .limit(400);
            return rows
              .map((r) => safeParseSignal(r.metrics))
              .filter((s): s is Signal => s !== null)
              .filter((s) => (s.closed_at ?? s.timestamp ?? 0) >= sinceTs);
          },
          hasClosedSignalId: async (ids: string[]) => {
            if (ids.length === 0) return false;
            const rows = await tx
              .select({ id: signalsTable.id })
              .from(signalsTable)
              .where(inArray(signalsTable.id, ids))
              .limit(1);
            return rows.length > 0;
          },
          insertActiveSignal: async (trade: Signal) => {
            if (caps.activeHasPhase1Cols) {
              await tx.insert(activeSignals).values({
                id: trade.id,
                symbol: trade.symbol,
                metrics: JSON.stringify(trade),
                timestamp: trade.timestamp,
                status: 'OPEN',
                strategy: trade.strategy ?? null,
                side: trade.type ?? null,
                barCloseTime: trade.signal_bar_close_time ?? null,
                engineVersion: trade.engine_version ?? null,
                configHash: trade.config_hash ?? null,
                signalReferencePrice: trade.signal_reference_price ?? null,
                entryPrice: trade.entry_price ?? trade.price ?? null,
                entrySlippagePct: trade.entry_slippage_pct ?? null,
                estimatedExecutionSlippagePct: trade.estimated_execution_slippage_pct ?? null,
                openPositionsAtEntry: trade.open_positions_at_entry ?? null,
                sameDirectionOpenAtEntry: trade.same_direction_open_at_entry ?? null,
                strategyOpenAtEntry: trade.strategy_open_at_entry ?? null,
                scoreSizeMultiplier: trade.score_size_multiplier ?? null,
                positionSizeMode: trade.position_size_mode ?? null,
                liquidityTier: trade.liquidity_tier ?? null,
                volMult: trade.vol_mult ?? trade.indicators?.vol_mult ?? null,
              });
            } else {
              await tx.execute(
                sql`INSERT INTO active_signals (id, symbol, metrics, timestamp)
                    VALUES (${trade.id}, ${trade.symbol}, ${JSON.stringify(trade)}, ${trade.timestamp})`
              );
            }
          },
        };

        return runAtomicAdmissionWithDriver(driver, buildTrade, candidate, {
          now,
          cooldownMs,
          portfolioLimits: options?.portfolioLimits,
        });
      })
    );

    if (result.admitted && result.openTradesAfter) {
      cachedActiveSignals = [...result.openTradesAfter];
    }
    return result;
  } catch (err: any) {
    if (isPgUniqueViolation(err)) {
      return {
        admitted: false,
        reason: 'DUPLICATE_OPEN_SYMBOL',
        detail: `${candidate.symbol}: duplicate open position prevented by database constraint`,
      };
    }
    throw err;
  }
}

export interface RejectedSignalInput {
  ts?: number;
  symbol: string;
  strategy: string;
  side: string;
  score?: number | null;
  reason: string;
  barCloseTime?: number | null;
  configHash?: string | null;
  details?: Record<string, unknown> | string;
}

export function buildRejectionDedupId(input: RejectedSignalInput): string {
  const sym = normalizeSymbol(input.symbol);
  const strat = normalizeStrategyId(input.strategy || 'default');
  const side = String(input.side || 'UNKNOWN').toUpperCase();
  const bucket = input.barCloseTime ?? Math.floor((input.ts ?? Date.now()) / (15 * 60_000)) * (15 * 60_000);
  const reason = String(input.reason || 'UNKNOWN').toUpperCase();
  const rawKey = `${sym}|${strat}|${side}|${bucket}|${reason}`;
  return crypto.createHash('sha256').update(rawKey).digest('hex').slice(0, 24);
}

export async function recordRejectedSignal(input: RejectedSignalInput): Promise<boolean> {
  const ts = input.ts ?? Date.now();
  const id = buildRejectionDedupId({ ...input, ts });
  if (seenRejectionIds.has(id)) {
    return false;
  }
  seenRejectionIds.add(id);
  if (seenRejectionIds.size > RECENT_REJECTION_CACHE_MAX) {
    const first = seenRejectionIds.values().next().value;
    if (first) seenRejectionIds.delete(first);
  }

  const caps = await detectPhase1DbCapabilities();
  const detailsText =
    typeof input.details === 'string'
      ? input.details
      : input.details
        ? JSON.stringify(input.details)
        : null;

  if (!caps.hasRejectedSignalsTable) {
    fallbackRejectionBuffer.push(input);
    if (fallbackRejectionBuffer.length > 500) fallbackRejectionBuffer.shift();
    return true;
  }

  try {
    await db
      .insert(rejectedSignals)
      .values({
        id,
        ts,
        symbol: normalizeSymbol(input.symbol),
        strategy: normalizeStrategyId(input.strategy || 'default'),
        side: String(input.side || 'UNKNOWN').toUpperCase(),
        score: input.score ?? null,
        reason: input.reason,
        barCloseTime: input.barCloseTime ?? null,
        configHash: input.configHash ?? null,
        details: detailsText,
      })
      .onConflictDoNothing({ target: rejectedSignals.id });
    return true;
  } catch (error: any) {
    console.warn('[PERSISTENCE] Could not persist rejected signal:', error?.message || error);
    return false;
  }
}

export interface SuppressedSignalInput {
  ts?: number;
  signal: Signal;
  winningStrategy: string;
  winningScore: number;
  reason?: string;
  configHash?: string;
}

export async function recordSuppressedSignal(input: SuppressedSignalInput): Promise<boolean> {
  const ts = input.ts ?? Date.now();
  const sig = input.signal;
  const barCloseTime = sig.signal_bar_close_time ?? sig.timestamp ?? ts;
  const id = sig.id;
  const reason =
    input.reason ||
    `SUPPRESSED_BY_HIGHER_SCORE_SIGNAL (${input.winningStrategy} score=${input.winningScore} >= ${sig.score})`;

  const caps = await detectPhase1DbCapabilities();
  if (!caps.hasSuppressedSignalsTable) {
    fallbackSuppressedBuffer.push(input);
    if (fallbackSuppressedBuffer.length > 500) fallbackSuppressedBuffer.shift();
    return true;
  }

  try {
    await db
      .insert(suppressedSignals)
      .values({
        id,
        ts,
        symbol: normalizeSymbol(sig.symbol),
        strategy: normalizeStrategyId(sig.strategy || sig.strategy_name || 'default'),
        side: sig.type,
        score: sig.score,
        winningStrategy: normalizeStrategyId(input.winningStrategy),
        winningScore: input.winningScore,
        reason,
        barCloseTime,
        configHash: input.configHash ?? sig.config_hash ?? null,
        signalJson: JSON.stringify(sig),
      })
      .onConflictDoNothing({ target: suppressedSignals.id });
    return true;
  } catch (error: any) {
    console.warn('[PERSISTENCE] Could not persist suppressed signal:', error?.message || error);
    return false;
  }
}

export interface OutcomeMetadata {
  exitPrice?: number;
  exitReason?: Signal['exit_reason'];
  peakPnl?: number;
  maxDrawdownPnl?: number;
  lifecycle?: Signal['lifecycle'];
  risk?: Signal['risk'];
  closedAt?: number;
}

export function buildClosedSignalPayload(
  signal: Signal,
  outcome: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL',
  finalPnl: number,
  meta?: OutcomeMetadata
): Signal {
  const closedAt = meta?.closedAt ?? signal.closed_at ?? Date.now();
  const openedAt = signal.opened_at ?? signal.timestamp ?? closedAt;
  const durationMins = Math.max(0, Math.round((closedAt - openedAt) / 60000));
  const exitPrice = meta?.exitPrice ?? signal.exit_price ?? signal.currentPrice ?? signal.price;
  const exitReason = meta?.exitReason ?? signal.exit_reason;
  const peakPnl = meta?.peakPnl ?? signal.peak_pnl ?? Math.max(0, finalPnl);
  const maxDrawdownPnl = meta?.maxDrawdownPnl ?? signal.max_drawdown_pnl ?? Math.min(0, finalPnl);

  return {
    ...signal,
    mode: signal.mode || 'PAPER',
    opened_at: openedAt,
    outcome,
    final_pnl: finalPnl,
    gross_pnl_pct: signal.gross_pnl_pct ?? finalPnl,
    exit_price: exitPrice,
    exit_reason: exitReason,
    peak_pnl: peakPnl,
    max_drawdown_pnl: maxDrawdownPnl,
    closed_at: closedAt,
    duration_mins: durationMins,
    currentPrice: exitPrice,
    pnl: finalPnl,
    risk: meta?.risk ?? signal.risk,
    lifecycle: meta?.lifecycle ?? {
      ...(signal.lifecycle || { status: 'OPEN' }),
      status: 'CLOSED',
      closed_at: closedAt,
    },
  };
}

export interface ClosureTransactionDriver {
  claimAndDeleteActiveSignal: (id: string) => Promise<boolean>;
  insertClosedSignalIfAbsent: (closedSignal: Signal) => Promise<void>;
}

export async function runAtomicClosureWithDriver(
  driver: ClosureTransactionDriver,
  signal: Signal,
  outcome: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL',
  finalPnl: number,
  meta?: OutcomeMetadata
): Promise<{ closed: boolean; alreadyClosed: boolean; signal: Signal | null }> {
  const claimed = await driver.claimAndDeleteActiveSignal(signal.id);
  if (!claimed) {
    return { closed: false, alreadyClosed: true, signal: null };
  }
  const signalData = buildClosedSignalPayload(signal, outcome, finalPnl, meta);
  await driver.insertClosedSignalIfAbsent(signalData);
  return { closed: true, alreadyClosed: false, signal: signalData };
}

export async function closePaperTradeAtomically(
  signal: Signal,
  outcome: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL',
  finalPnl: number,
  meta?: OutcomeMetadata
): Promise<{ closed: boolean; alreadyClosed: boolean; signal: Signal | null }> {
  const caps = await detectPhase1DbCapabilities();

  const res = await withDbRetry(async () =>
    db.transaction(async (tx) => {
      const driver: ClosureTransactionDriver = {
        claimAndDeleteActiveSignal: async (id: string) => {
          const deleted = await tx
            .delete(activeSignals)
            .where(eq(activeSignals.id, id))
            .returning({ id: activeSignals.id });
          return deleted.length > 0;
        },
        insertClosedSignalIfAbsent: async (s: Signal) => {
          if (caps.signalsHasPhase1Cols) {
            await tx
              .insert(signalsTable)
              .values({
                id: s.id,
                symbol: s.symbol,
                timestamp: s.timestamp,
                metrics: JSON.stringify(s),
                outcome: s.outcome ?? outcome,
                finalPnl: s.final_pnl ?? finalPnl,
                strategy: s.strategy ?? null,
                side: s.type ?? null,
                barCloseTime: s.signal_bar_close_time ?? null,
                signalTimeframe: s.signal_timeframe ?? null,
                engineVersion: s.engine_version ?? null,
                configHash: s.config_hash ?? null,
                volMult: s.vol_mult ?? s.indicators?.vol_mult ?? null,
                openPositionsAtEntry: s.open_positions_at_entry ?? null,
                sameDirectionOpenAtEntry: s.same_direction_open_at_entry ?? null,
                strategyOpenAtEntry: s.strategy_open_at_entry ?? null,
                signalReferencePrice: s.signal_reference_price ?? null,
                entryPrice: s.entry_price ?? s.price ?? null,
                entrySlippagePct: s.entry_slippage_pct ?? null,
                estimatedExecutionSlippagePct: s.estimated_execution_slippage_pct ?? null,
                stopSlippagePct: s.stop_slippage_pct ?? null,
                liquidityTier: s.liquidity_tier ?? null,
                scoreSizeMultiplier: s.score_size_multiplier ?? null,
                positionSizeMode: s.position_size_mode ?? null,
                initialQty: s.initial_qty ?? null,
                remainingQty: s.remaining_qty ?? null,
                notionalUsd: s.notional_usd ?? null,
                grossPnlPct: s.gross_pnl_pct ?? null,
                feesPct: s.fees_pct ?? null,
                slippagePct: s.slippage_pct ?? null,
                fundingPct: s.funding_pct ?? null,
                finalPnlNetPct: s.final_pnl_net_pct ?? null,
                fundingAccountingStatus: s.funding_accounting_status ?? null,
                ...(caps.signalsHasCostSourceCol
                  ? { costAccountingSource: s.cost_accounting_source ?? null }
                  : {}),
              })
              .onConflictDoNothing({ target: signalsTable.id });
          } else {
            await tx.execute(
              sql`INSERT INTO signals (id, symbol, timestamp, metrics, outcome, final_pnl)
                  VALUES (${s.id}, ${s.symbol}, ${s.timestamp}, ${JSON.stringify(s)}, ${s.outcome ?? outcome}, ${s.final_pnl ?? finalPnl})
                  ON CONFLICT (id) DO NOTHING`
            );
          }
        },
      };

      return runAtomicClosureWithDriver(driver, signal, outcome, finalPnl, meta);
    })
  );

  if (res.closed && res.signal) {
    cachedActiveSignals = cachedActiveSignals.filter((s) => s.id !== signal.id);
    lastHistoryFetch = 0;
    lastHistoryLimit = 0;
    console.log(
      `[PERSISTENCE] Atomically closed ${signal.symbol} (${res.signal.id}): ${outcome}${meta?.exitReason ? ` (${meta.exitReason})` : ''} (gross=${finalPnl.toFixed(2)}%, net=${res.signal.final_pnl_net_pct !== null && res.signal.final_pnl_net_pct !== undefined ? `${res.signal.final_pnl_net_pct.toFixed(2)}%` : 'N/A'})`
    );
  }
  return res;
}

export async function logSignalOutcome(
  signal: Signal,
  outcome: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL',
  finalPnl: number,
  meta?: OutcomeMetadata
): Promise<Signal> {
  const signalData = buildClosedSignalPayload(signal, outcome, finalPnl, meta);
  const caps = await detectPhase1DbCapabilities();

  console.log(
    `[PERSISTENCE] Logged ${signal.symbol} outcome: ${outcome}${signalData.exit_reason ? ` (${signalData.exit_reason})` : ''} (${finalPnl.toFixed(2)}%, ${signalData.duration_mins}m)`
  );

  try {
    await withDbRetry(async () => {
      if (caps.signalsHasPhase1Cols) {
        await db
          .insert(signalsTable)
          .values({
            id: signal.id,
            symbol: signal.symbol,
            timestamp: signal.timestamp,
            metrics: JSON.stringify(signalData),
            outcome,
            finalPnl,
            strategy: signalData.strategy ?? null,
            side: signalData.type ?? null,
            barCloseTime: signalData.signal_bar_close_time ?? null,
            signalTimeframe: signalData.signal_timeframe ?? null,
            engineVersion: signalData.engine_version ?? null,
            configHash: signalData.config_hash ?? null,
            volMult: signalData.vol_mult ?? signalData.indicators?.vol_mult ?? null,
            openPositionsAtEntry: signalData.open_positions_at_entry ?? null,
            sameDirectionOpenAtEntry: signalData.same_direction_open_at_entry ?? null,
            strategyOpenAtEntry: signalData.strategy_open_at_entry ?? null,
            signalReferencePrice: signalData.signal_reference_price ?? null,
            entryPrice: signalData.entry_price ?? signalData.price ?? null,
            entrySlippagePct: signalData.entry_slippage_pct ?? null,
            estimatedExecutionSlippagePct: signalData.estimated_execution_slippage_pct ?? null,
            stopSlippagePct: signalData.stop_slippage_pct ?? null,
            liquidityTier: signalData.liquidity_tier ?? null,
            scoreSizeMultiplier: signalData.score_size_multiplier ?? null,
            positionSizeMode: signalData.position_size_mode ?? null,
            initialQty: signalData.initial_qty ?? null,
            remainingQty: signalData.remaining_qty ?? null,
            notionalUsd: signalData.notional_usd ?? null,
            grossPnlPct: signalData.gross_pnl_pct ?? null,
            feesPct: signalData.fees_pct ?? null,
            slippagePct: signalData.slippage_pct ?? null,
            fundingPct: signalData.funding_pct ?? null,
            finalPnlNetPct: signalData.final_pnl_net_pct ?? null,
            fundingAccountingStatus: signalData.funding_accounting_status ?? null,
            ...(caps.signalsHasCostSourceCol
              ? { costAccountingSource: signalData.cost_accounting_source ?? null }
              : {}),
          })
          .onConflictDoUpdate({
            target: signalsTable.id,
            set: {
              symbol: signal.symbol,
              timestamp: signal.timestamp,
              metrics: JSON.stringify(signalData),
              outcome,
              finalPnl,
            },
          });
      } else {
        await db.execute(
          sql`INSERT INTO signals (id, symbol, timestamp, metrics, outcome, final_pnl)
              VALUES (${signal.id}, ${signal.symbol}, ${signal.timestamp}, ${JSON.stringify(signalData)}, ${outcome}, ${finalPnl})
              ON CONFLICT (id) DO UPDATE SET
                symbol = EXCLUDED.symbol,
                timestamp = EXCLUDED.timestamp,
                metrics = EXCLUDED.metrics,
                outcome = EXCLUDED.outcome,
                final_pnl = EXCLUDED.final_pnl`
        );
      }
    });
    await removeActiveSignal(signal.id);
    lastHistoryFetch = 0;
    lastHistoryLimit = 0;
    return signalData;
  } catch (error: any) {
    console.error('Failed to log signal outcome:', error);
    throw new Error('Failed to record signal outcome.', { cause: error });
  }
}

export async function getSignalHistory(limitVal: number = 50, offset: number = 0): Promise<Signal[]> {
  if (
    Date.now() - lastHistoryFetch < HISTORY_CACHE_TTL &&
    cachedHistory.length > 0 &&
    offset === 0 &&
    lastHistoryLimit >= limitVal
  ) {
    return cachedHistory.slice(0, limitVal);
  }

  try {
    const rows = await withDbRetry(async () =>
      db
        .select({ metrics: signalsTable.metrics })
        .from(signalsTable)
        .orderBy(desc(signalsTable.timestamp))
        .limit(limitVal)
        .offset(offset)
    );

    const parsed = rows
      .map((r) => safeParseSignal(r.metrics))
      .filter((s): s is Signal => s !== null);

    if (offset === 0 && (limitVal >= lastHistoryLimit || Date.now() - lastHistoryFetch >= HISTORY_CACHE_TTL)) {
      cachedHistory = [...parsed];
      lastHistoryFetch = Date.now();
      lastHistoryLimit = limitVal;
    }

    return parsed;
  } catch (error: any) {
    console.error('Failed to query signal history:', error);
    return cachedHistory.slice(offset, offset + limitVal);
  }
}

export async function getAllSignalHistory(): Promise<Signal[]> {
  return getSignalHistory(10000, 0);
}

export async function getSignalHistoryCount(): Promise<number> {
  try {
    const rows = await withDbRetry(async () =>
      db.select({ value: count() }).from(signalsTable)
    );
    return Number(rows[0]?.value ?? 0);
  } catch (error: any) {
    console.error('Failed to query history count:', error);
    return cachedHistory.length;
  }
}

export async function getRecentClosedSignals(sinceClosedTimestamp: number): Promise<Signal[]> {
  // Look back further on entry timestamp because a multi-hour trade can close inside the cooldown window.
  const entryLookback = sinceClosedTimestamp - 48 * 60 * 60 * 1000;
  try {
    const rows = await withDbRetry(async () =>
      db
        .select({ metrics: signalsTable.metrics })
        .from(signalsTable)
        .where(gte(signalsTable.timestamp, entryLookback))
        .orderBy(desc(signalsTable.timestamp))
        .limit(500)
    );
    return rows
      .map((r) => safeParseSignal(r.metrics))
      .filter((s): s is Signal => s !== null)
      .filter((s) => (s.closed_at ?? s.timestamp ?? 0) >= sinceClosedTimestamp);
  } catch (error: any) {
    console.error('Failed to query recent closed signals:', error);
    return cachedHistory.filter((s) => (s.closed_at ?? s.timestamp ?? 0) >= sinceClosedTimestamp);
  }
}

export async function saveSymbolFreezes(freezes: Record<string, number>): Promise<void> {
  try {
    const now = Date.now();
    await db
      .insert(cache)
      .values({
        key: 'symbol_freezes',
        metrics: JSON.stringify(freezes),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: cache.key,
        set: {
          metrics: JSON.stringify(freezes),
          updatedAt: now,
        },
      });
  } catch (error: any) {
    console.error('Failed to save symbol freezes:', error);
  }
}

export async function getSymbolFreezes(): Promise<Record<string, number>> {
  try {
    const rows = await db
      .select({ metrics: cache.metrics })
      .from(cache)
      .where(eq(cache.key, 'symbol_freezes'))
      .limit(1);
    if (rows[0]?.metrics) {
      const parsed = JSON.parse(rows[0].metrics);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, number>;
      }
    }
  } catch (error: any) {
    console.error('Failed to load symbol freezes:', error);
  }
  return {};
}

export async function saveDailyStats(loss: number, day: number) {
  try {
    const now = Date.now();
    await db
      .insert(stats)
      .values({
        id: 'daily',
        loss,
        day,
        lastUpdate: now,
      })
      .onConflictDoUpdate({
        target: stats.id,
        set: {
          loss,
          day,
          lastUpdate: now,
        },
      });
  } catch (error: any) {
    console.error('Failed to save daily stats:', error);
  }
}

export async function getDailyStats(): Promise<{ loss: number; day: number } | null> {
  try {
    const rows = await db
      .select({ loss: stats.loss, day: stats.day })
      .from(stats)
      .where(eq(stats.id, 'daily'))
      .limit(1);
    const row = rows[0];
    if (row && row.loss !== null && row.day !== null) {
      return { loss: row.loss, day: row.day };
    }
  } catch (error: any) {
    console.error('Failed to get daily stats:', error);
  }
  return null;
}

export async function saveNewsToDb(news: any[]) {
  try {
    const now = Date.now();
    await db
      .insert(cache)
      .values({
        key: 'news',
        metrics: JSON.stringify(news),
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: cache.key,
        set: {
          metrics: JSON.stringify(news),
          updatedAt: now,
        },
      });
  } catch (error: any) {
    console.error('Failed to save news cache:', error);
  }
}

export async function getNewsFromDb(): Promise<any[]> {
  try {
    const rows = await db
      .select({ metrics: cache.metrics })
      .from(cache)
      .where(eq(cache.key, 'news'))
      .limit(1);
    if (rows[0]?.metrics) {
      return JSON.parse(rows[0].metrics) || [];
    }
  } catch (error: any) {
    console.error('Failed to get news cache:', error);
  }
  return [];
}

export interface ScannerResultRecord {
  symbol: string;
  status: string;
  score?: number;
  side?: 'LONG' | 'SHORT';
  reason: string;
  signal?: Signal | null;
}

export interface ScannerCycleSummary {
  id: string;
  startedAt: number;
  finishedAt: number;
  symbolsTotal: number;
  symbolsScanned: number;
  eligibleSymbols: number;
  signalsFound: number;
  errors: number;
}

export async function saveScannerRun(
  records: ScannerResultRecord[],
  summary: ScannerCycleSummary
): Promise<void> {
  try {
    await withDbRetry(async () => {
      for (const record of records) {
        const reasonText = record.reason.slice(0, 1000);
        const signalJsonText = record.signal ? JSON.stringify(record.signal) : null;
        await db
          .insert(scannerResults)
          .values({
            symbol: record.symbol,
            scannedAt: summary.finishedAt,
            status: record.status,
            score: record.score ?? null,
            side: record.side ?? null,
            reason: reasonText,
            signalJson: signalJsonText,
          })
          .onConflictDoUpdate({
            target: scannerResults.symbol,
            set: {
              scannedAt: summary.finishedAt,
              status: record.status,
              score: record.score ?? null,
              side: record.side ?? null,
              reason: reasonText,
              signalJson: signalJsonText,
            },
          });
      }

      await db
        .insert(scanCycles)
        .values({
          id: summary.id,
          startedAt: summary.startedAt,
          finishedAt: summary.finishedAt,
          symbolsTotal: summary.symbolsTotal,
          symbolsScanned: summary.symbolsScanned,
          eligibleSymbols: summary.eligibleSymbols,
          signalsFound: summary.signalsFound,
          errors: summary.errors,
        })
        .onConflictDoUpdate({
          target: scanCycles.id,
          set: {
            startedAt: summary.startedAt,
            finishedAt: summary.finishedAt,
            symbolsTotal: summary.symbolsTotal,
            symbolsScanned: summary.symbolsScanned,
            eligibleSymbols: summary.eligibleSymbols,
            signalsFound: summary.signalsFound,
            errors: summary.errors,
          },
        });

      await db
        .delete(scanCycles)
        .where(lt(scanCycles.finishedAt, summary.finishedAt - 30 * 24 * 60 * 60 * 1000));
    });
  } catch (error: any) {
    console.error('Failed to persist scanner run:', error);
    throw new Error('Failed to save scanner run.', { cause: error });
  }
}

export async function getLatestScannerSignals(limitVal = 100): Promise<Signal[]> {
  try {
    const rows = await withDbRetry(async () =>
      db
        .select({ signalJson: scannerResults.signalJson })
        .from(scannerResults)
        .where(and(eq(scannerResults.status, 'SIGNAL'), isNotNull(scannerResults.signalJson)))
        .orderBy(desc(scannerResults.scannedAt))
        .limit(limitVal)
    );
    return rows
      .filter((row) => typeof row.signalJson === 'string')
      .map((row) => safeParseSignal(row.signalJson!))
      .filter((s): s is Signal => s !== null);
  } catch (error: any) {
    console.error('Failed to query latest scanner signals:', error);
    return [];
  }
}

export async function getLatestScanCycle(): Promise<any | null> {
  try {
    const rows = await withDbRetry(async () =>
      db
        .select()
        .from(scanCycles)
        .orderBy(desc(scanCycles.finishedAt))
        .limit(1)
    );
    return rows[0] ?? null;
  } catch (error: any) {
    console.error('Failed to query latest scan cycle:', error);
    return null;
  }
}

export async function saveFundingPreset(presetId: string): Promise<void> {
  try {
    await db
      .insert(cache)
      .values({
        key: 'funding_preset',
        metrics: JSON.stringify({ presetId }),
        updatedAt: Date.now(),
      })
      .onConflictDoUpdate({
        target: cache.key,
        set: {
          metrics: JSON.stringify({ presetId }),
          updatedAt: Date.now(),
        },
      });
  } catch (error: any) {
    console.error('Failed to persist funding preset:', error);
  }
}

export async function getFundingPreset(): Promise<string | null> {
  try {
    const rows = await db
      .select({ metrics: cache.metrics })
      .from(cache)
      .where(eq(cache.key, 'funding_preset'))
      .limit(1);
    if (rows[0]?.metrics) {
      const parsed = JSON.parse(rows[0].metrics);
      if (parsed && typeof parsed.presetId === 'string') {
        return parsed.presetId;
      }
    }
  } catch (error: any) {
    console.error('Failed to load funding preset:', error);
  }
  return null;
}

export function getInMemoryRejectionsSnapshot() {
  return [...fallbackRejectionBuffer];
}

export function getInMemorySuppressedSnapshot() {
  return [...fallbackSuppressedBuffer];
}

export function isStopOutEligibleForCooldown(signal: Signal): boolean {
  return isStopLossClosure(signal);
}
