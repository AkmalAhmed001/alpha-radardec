import { count, desc, eq, gte, isNotNull, lt, and, notInArray } from 'drizzle-orm';
import { Signal } from '../types';
import { db } from '../db/index.ts';
import {
  activeSignals,
  cache,
  scanCycles,
  scannerResults,
  signals as signalsTable,
  stats,
} from '../db/schema.ts';

let lastActiveSave = 0;
const SIGNAL_SAVE_COOLDOWN = 60 * 1000;

let cachedActiveSignals: Signal[] = [];
let cachedHistory: Signal[] = [];
let lastHistoryFetch = 0;
let lastHistoryLimit = 0;
const HISTORY_CACHE_TTL = 60 * 1000;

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
    if (signalsList.length === 0) {
      await db.delete(activeSignals);
    } else {
      const keepIds = signalsList.map((s) => s.id);
      await db.delete(activeSignals).where(notInArray(activeSignals.id, keepIds));

      for (const sig of signalsList) {
        await db
          .insert(activeSignals)
          .values({
            id: sig.id,
            symbol: sig.symbol,
            metrics: JSON.stringify(sig),
            timestamp: sig.timestamp,
          })
          .onConflictDoUpdate({
            target: activeSignals.id,
            set: {
              symbol: sig.symbol,
              metrics: JSON.stringify(sig),
              timestamp: sig.timestamp,
            },
          });
      }
    }
    lastActiveSave = now;
  } catch (error: any) {
    console.error('Failed to persist active signals:', error);
    throw new Error('Failed to save active signals.', { cause: error });
  }
}

export async function removeActiveSignal(id: string) {
  try {
    await db.delete(activeSignals).where(eq(activeSignals.id, id));
    cachedActiveSignals = cachedActiveSignals.filter((s) => s.id !== id);
  } catch (error: any) {
    console.error('Failed to remove active signal:', error);
    throw new Error('Failed to remove active signal.', { cause: error });
  }
}

export async function getActiveSignals(): Promise<Signal[]> {
  try {
    const rows = await db
      .select({ metrics: activeSignals.metrics })
      .from(activeSignals);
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

export interface OutcomeMetadata {
  exitPrice?: number;
  exitReason?: Signal['exit_reason'];
  peakPnl?: number;
  maxDrawdownPnl?: number;
  lifecycle?: Signal['lifecycle'];
  risk?: Signal['risk'];
  closedAt?: number;
}

export async function logSignalOutcome(
  signal: Signal,
  outcome: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL',
  finalPnl: number,
  meta?: OutcomeMetadata
): Promise<Signal> {
  const closedAt = meta?.closedAt ?? signal.closed_at ?? Date.now();
  const openedAt = signal.opened_at ?? signal.timestamp ?? closedAt;
  const durationMins = Math.max(0, Math.round((closedAt - openedAt) / 60000));
  const exitPrice = meta?.exitPrice ?? signal.exit_price ?? signal.currentPrice ?? signal.price;
  const exitReason = meta?.exitReason ?? signal.exit_reason;
  const peakPnl = meta?.peakPnl ?? signal.peak_pnl ?? Math.max(0, finalPnl);
  const maxDrawdownPnl = meta?.maxDrawdownPnl ?? signal.max_drawdown_pnl ?? Math.min(0, finalPnl);

  const signalData: Signal = {
    ...signal,
    mode: signal.mode || 'PAPER',
    opened_at: openedAt,
    outcome,
    final_pnl: finalPnl,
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

  console.log(
    `[PERSISTENCE] Logged ${signal.symbol} outcome: ${outcome}${exitReason ? ` (${exitReason})` : ''} (${finalPnl.toFixed(2)}%, ${durationMins}m)`
  );

  try {
    await db
      .insert(signalsTable)
      .values({
        id: signal.id,
        symbol: signal.symbol,
        timestamp: signal.timestamp,
        metrics: JSON.stringify(signalData),
        outcome,
        finalPnl,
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
    const rows = await db
      .select({ metrics: signalsTable.metrics })
      .from(signalsTable)
      .orderBy(desc(signalsTable.timestamp))
      .limit(limitVal)
      .offset(offset);

    const parsed = rows
      .map((r) => safeParseSignal(r.metrics))
      .filter((s): s is Signal => s !== null);

    if (offset === 0) {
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

export async function getSignalHistoryCount(): Promise<number> {
  try {
    const rows = await db.select({ value: count() }).from(signalsTable);
    return Number(rows[0]?.value ?? 0);
  } catch (error: any) {
    console.error('Failed to query history count:', error);
    return cachedHistory.length;
  }
}

export async function getRecentClosedSignals(sinceTimestamp: number): Promise<Signal[]> {
  try {
    const rows = await db
      .select({ metrics: signalsTable.metrics })
      .from(signalsTable)
      .where(gte(signalsTable.timestamp, sinceTimestamp))
      .orderBy(desc(signalsTable.timestamp));
    return rows
      .map((r) => safeParseSignal(r.metrics))
      .filter((s): s is Signal => s !== null);
  } catch (error: any) {
    console.error('Failed to query recent closed signals:', error);
    return cachedHistory.filter((s) => (s.timestamp || 0) >= sinceTimestamp);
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
  } catch (error: any) {
    console.error('Failed to persist scanner run:', error);
    throw new Error('Failed to save scanner run.', { cause: error });
  }
}

export async function getLatestScannerSignals(limitVal = 100): Promise<Signal[]> {
  try {
    const rows = await db
      .select({ signalJson: scannerResults.signalJson })
      .from(scannerResults)
      .where(and(eq(scannerResults.status, 'SIGNAL'), isNotNull(scannerResults.signalJson)))
      .orderBy(desc(scannerResults.scannedAt))
      .limit(limitVal);
    return rows
      .filter((row) => typeof row.signalJson === 'string')
      .map((row) => JSON.parse(row.signalJson!) as Signal);
  } catch (error: any) {
    console.error('Failed to query latest scanner signals:', error);
    return [];
  }
}

export async function getLatestScanCycle(): Promise<any | null> {
  try {
    const rows = await db
      .select()
      .from(scanCycles)
      .orderBy(desc(scanCycles.finishedAt))
      .limit(1);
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
