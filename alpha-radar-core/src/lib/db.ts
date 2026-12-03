import sqlite3 from 'sqlite3';
import { open, Database } from 'sqlite';
import path from 'path';

let dbInstance: Database | null = null;

export async function getDb(): Promise<Database> {
  if (dbInstance) return dbInstance;

  const dbPath = path.join(process.cwd(), 'data.db');
  
  dbInstance = await open({
    filename: dbPath,
    driver: sqlite3.Database
  });

  // Initialize schema
  await dbInstance.exec(`
    CREATE TABLE IF NOT EXISTS active_signals (
      id TEXT PRIMARY KEY,
      symbol TEXT,
      metrics TEXT,
      timestamp INTEGER
    );

    CREATE TABLE IF NOT EXISTS signals (
      id TEXT PRIMARY KEY,
      symbol TEXT,
      timestamp INTEGER,
      metrics TEXT,
      outcome TEXT,
      final_pnl REAL
    );

    CREATE TABLE IF NOT EXISTS stats (
      id TEXT PRIMARY KEY,
      loss REAL,
      day INTEGER,
      lastUpdate INTEGER
    );

    CREATE TABLE IF NOT EXISTS cache (
      key TEXT PRIMARY KEY,
      metrics TEXT,
      updatedAt INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_signals_timestamp ON signals(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_active_symbol ON active_signals(symbol);
  `);

  console.log('[DB] SQLite Initialized at', dbPath);
  return dbInstance;
}

export async function initDb() {
  const db = await getDb();
  await db.exec(`
    CREATE TABLE IF NOT EXISTS watchlist (
      symbol TEXT PRIMARY KEY,
      added_at INTEGER
    );
  `);
  console.log('[DB] Watchlist table ready');
  return db;
}

export async function getWatchlistApi(): Promise<string[]> {
  const db = await getDb();
  const rows = await db.all('SELECT symbol FROM watchlist');
  return rows.map(r => r.symbol);
}

export async function addToWatchlistApi(symbol: string) {
  const db = await getDb();
  await db.run('INSERT OR REPLACE INTO watchlist (symbol, added_at) VALUES (?, ?)', symbol, Date.now());
}

export async function removeFromWatchlistApi(symbol: string) {
  const db = await getDb();
  await db.run('DELETE FROM watchlist WHERE symbol = ?', symbol);
}
