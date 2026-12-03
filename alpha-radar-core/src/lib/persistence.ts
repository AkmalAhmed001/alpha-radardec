
import { Signal } from '../types';
import { getDb } from './db';

let lastActiveSave = 0;
const SIGNAL_SAVE_COOLDOWN = 1 * 60 * 1000; // Reduced cooldown for SQLite

// 🚀 Memory Fallback Cache
let cachedActiveSignals: Signal[] = [];
let cachedHistory: Signal[] = [];
let lastHistoryFetch = 0;
const HISTORY_CACHE_TTL = 1 * 60 * 1000; // 1 minute (lower than firebase since local is fast)

export async function saveActiveSignals(signals: Signal[], force: boolean = false) {
  const now = Date.now();
  cachedActiveSignals = [...signals];

  if (!force && (now - lastActiveSave < SIGNAL_SAVE_COOLDOWN)) {
    return;
  }
  
  try {
    const db = await getDb();
    // Use transaction for saving multiple signals
    await db.run('BEGIN TRANSACTION');
    // Clear old active signals first (or sync)
    // For simplicity, we'll clear and re-insert or use UPSERT
    for (const sig of signals) {
      await db.run(
        'INSERT OR REPLACE INTO active_signals (id, symbol, metrics, timestamp) VALUES (?, ?, ?, ?)',
        sig.id, sig.symbol, JSON.stringify(sig), sig.timestamp
      );
    }
    await db.run('COMMIT');
    lastActiveSave = now;
  } catch (error: any) {
    console.error('[DB] Failed to save active signals:', error);
  }
}

export async function removeActiveSignal(id: string) {
  try {
    const db = await getDb();
    await db.run('DELETE FROM active_signals WHERE id = ?', id);
    cachedActiveSignals = cachedActiveSignals.filter(s => s.id !== id);
  } catch (error: any) {
    console.error('[DB] Failed to remove active signal:', error);
  }
}

export async function getActiveSignals(): Promise<Signal[]> {
  try {
    const db = await getDb();
    const rows = await db.all('SELECT metrics FROM active_signals');
    const signals = rows.map(r => JSON.parse(r.metrics) as Signal);
    cachedActiveSignals = [...signals];
    return signals;
  } catch (e: any) {
    console.error('[DB] Failed to get active signals:', e);
    return cachedActiveSignals;
  }
}

export async function logSignalOutcome(signal: Signal, outcome: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL', finalPnl: number) {
  const closedAt = Date.now();
  const durationMins = Math.floor((closedAt - signal.timestamp) / 60000);
  
  const signalData = {
    ...signal,
    outcome,
    final_pnl: finalPnl,
    closed_at: closedAt,
    duration_mins: durationMins
  };
  
  console.log(`[PERSISTENCE] Logged ${signal.symbol} outcome: ${outcome} (${finalPnl.toFixed(2)}%)`);
  
  try {
    const db = await getDb();
    await db.run(
      'INSERT OR REPLACE INTO signals (id, symbol, timestamp, metrics, outcome, final_pnl) VALUES (?, ?, ?, ?, ?, ?)',
      signal.id, signal.symbol, signal.timestamp, JSON.stringify(signalData), outcome, finalPnl
    );
    await removeActiveSignal(signal.id);
  } catch (error: any) {
    console.error('[DB] Failed to log signal outcome:', error);
  }
}

export async function getSignalHistory(limitVal: number = 50, offset: number = 0): Promise<Signal[]> {
  if (Date.now() - lastHistoryFetch < HISTORY_CACHE_TTL && cachedHistory.length > 0 && offset === 0) {
    return cachedHistory.slice(0, limitVal);
  }

  try {
    const db = await getDb();
    const rows = await db.all(
      'SELECT metrics FROM signals ORDER BY timestamp DESC LIMIT ? OFFSET ?',
      limitVal, offset
    );
    
    const signals = rows.map(r => JSON.parse(r.metrics) as Signal);
    
    if (offset === 0) {
      cachedHistory = [...signals];
      lastHistoryFetch = Date.now();
    }
    
    return signals;
  } catch (e: any) {
    console.error('[DB] Signal history fetch failed:', e);
    return cachedHistory.slice(offset, offset + limitVal);
  }
}

export async function getSignalHistoryCount(): Promise<number> {
  try {
    const db = await getDb();
    const result = await db.get('SELECT COUNT(*) as count FROM signals');
    return result.count;
  } catch (e: any) {
    console.error('[DB] Failed to get history count:', e);
    return cachedHistory.length;
  }
}

export async function saveDailyStats(loss: number, day: number) {
  try {
    const db = await getDb();
    await db.run(
      'INSERT OR REPLACE INTO stats (id, loss, day, lastUpdate) VALUES (?, ?, ?, ?)',
      'daily', loss, day, Date.now()
    );
  } catch (error: any) {
    console.error('[DB] Failed to save stats:', error);
  }
}

export async function getDailyStats(): Promise<{ loss: number, day: number } | null> {
  try {
    const db = await getDb();
    const row = await db.get('SELECT loss, day FROM stats WHERE id = ?', 'daily');
    if (row) return row as { loss: number, day: number };
  } catch (e: any) {
    console.error('[DB] Failed to get stats:', e);
  }
  return null;
}

export async function saveNewsToDb(news: any[]) {
  try {
    const db = await getDb();
    await db.run(
      'INSERT OR REPLACE INTO cache (key, metrics, updatedAt) VALUES (?, ?, ?)',
      'news', JSON.stringify(news), Date.now()
    );
  } catch (e: any) {
    console.error('[DB] Failed to save news cache:', e);
  }
}

export async function getNewsFromDb(): Promise<any[]> {
  try {
    const db = await getDb();
    const row = await db.get('SELECT metrics FROM cache WHERE key = ?', 'news');
    if (row) {
      return JSON.parse(row.metrics) || [];
    }
  } catch (e) {
    console.error('[DB] News cache fetch failed');
  }
  return [];
}
