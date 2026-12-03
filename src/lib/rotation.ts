import { PumpEvent } from '../types';
import { getDb } from './db';

// Initialize pump history table
export async function initRotationDb() {
  const db = await getDb();
  await db.run(`
    CREATE TABLE IF NOT EXISTS pump_history (
      symbol TEXT PRIMARY KEY,
      timestamp INTEGER NOT NULL,
      change_pct REAL NOT NULL,
      pump_price REAL
    )
  `);
}

async function loadPumpHistory(): Promise<PumpEvent[]> {
  const db = await getDb();
  const retentionMs = 48 * 60 * 60 * 1000;
  const cutoff = Date.now() - retentionMs;
  return db.all(`SELECT * FROM pump_history WHERE timestamp > ?`, [cutoff]);
}

export async function updateRotation(symbol: string, changePct: number, currentPrice?: number) {
  if (changePct >= 40) {
    const db = await getDb();
    await db.run(`
      INSERT INTO pump_history (symbol, timestamp, change_pct, pump_price)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(symbol) DO UPDATE SET
        timestamp = excluded.timestamp,
        change_pct = excluded.change_pct,
        pump_price = excluded.pump_price
    `, [symbol, Date.now(), changePct, currentPrice ?? null]);
    // Prune old entries
    await db.run(`DELETE FROM pump_history WHERE timestamp < ?`, [Date.now() - 48 * 60 * 60 * 1000]);
  }
}

export async function getRotationDays(symbol: string): Promise<number> {
  const db = await getDb();
  const event = await db.get(`SELECT * FROM pump_history WHERE symbol = ?`, [symbol]);
  if (!event) return 999;
  return (Date.now() - event.timestamp) / (1000 * 60 * 60 * 24);
}

export async function getShortCandidates(): Promise<PumpEvent[]> {
  return loadPumpHistory();
}
