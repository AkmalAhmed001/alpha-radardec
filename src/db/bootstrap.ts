import { createPool } from './index.ts';

interface MigrationStep {
  name: string;
  sql: string;
  nonFatal?: boolean;
}

/**
 * Idempotently bootstraps and upgrades all required PostgreSQL tables, additive
 * Phase 1 columns, and indexes so both freshly provisioned and legacy AWS RDS
 * databases match src/db/schema.ts cleanly.
 *
 * Each table/index step runs independently so a legacy constraint on one table
 * never rolls back additive migrations on the core strategy/analytics tables.
 */
export async function ensureDatabaseSchema(): Promise<{
  ok: boolean;
  warnings: string[];
  error?: string;
}> {
  const pool = createPool();
  const warnings: string[] = [];

  const steps: MigrationStep[] = [
    {
      name: 'users',
      sql: `
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          uid TEXT NOT NULL UNIQUE,
          email TEXT NOT NULL,
          created_at TIMESTAMP DEFAULT NOW()
        );
        ALTER TABLE users
          ADD COLUMN IF NOT EXISTS uid TEXT,
          ADD COLUMN IF NOT EXISTS email TEXT,
          ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT NOW();
        CREATE UNIQUE INDEX IF NOT EXISTS users_uid_uniq ON users (uid);
      `,
    },
    {
      name: 'watchlist',
      sql: `
        CREATE TABLE IF NOT EXISTS watchlist (
          id SERIAL PRIMARY KEY,
          user_uid TEXT NOT NULL REFERENCES users(uid),
          symbol TEXT NOT NULL,
          added_at BIGINT NOT NULL
        );
        ALTER TABLE watchlist
          ADD COLUMN IF NOT EXISTS user_uid TEXT,
          ADD COLUMN IF NOT EXISTS symbol TEXT,
          ADD COLUMN IF NOT EXISTS added_at BIGINT;
      `,
    },
    {
      name: 'watchlist_user_symbol_idx',
      nonFatal: true,
      sql: `
        CREATE UNIQUE INDEX IF NOT EXISTS watchlist_user_symbol_idx
          ON watchlist (user_uid, symbol);
      `,
    },
    {
      name: 'active_signals',
      sql: `
        CREATE TABLE IF NOT EXISTS active_signals (
          id TEXT PRIMARY KEY,
          symbol TEXT NOT NULL,
          metrics TEXT NOT NULL,
          timestamp BIGINT NOT NULL,
          status TEXT NOT NULL DEFAULT 'OPEN',
          strategy TEXT,
          side TEXT,
          bar_close_time BIGINT,
          engine_version TEXT,
          config_hash TEXT,
          signal_reference_price DOUBLE PRECISION,
          entry_price DOUBLE PRECISION,
          entry_slippage_pct DOUBLE PRECISION,
          estimated_execution_slippage_pct DOUBLE PRECISION,
          open_positions_at_entry INTEGER,
          same_direction_open_at_entry INTEGER,
          strategy_open_at_entry INTEGER,
          score_size_multiplier DOUBLE PRECISION,
          position_size_mode TEXT,
          liquidity_tier TEXT,
          vol_mult DOUBLE PRECISION
        );
        ALTER TABLE active_signals
          ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'OPEN',
          ADD COLUMN IF NOT EXISTS strategy TEXT,
          ADD COLUMN IF NOT EXISTS side TEXT,
          ADD COLUMN IF NOT EXISTS bar_close_time BIGINT,
          ADD COLUMN IF NOT EXISTS engine_version TEXT,
          ADD COLUMN IF NOT EXISTS config_hash TEXT,
          ADD COLUMN IF NOT EXISTS signal_reference_price DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS entry_price DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS entry_slippage_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS estimated_execution_slippage_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS open_positions_at_entry INTEGER,
          ADD COLUMN IF NOT EXISTS same_direction_open_at_entry INTEGER,
          ADD COLUMN IF NOT EXISTS strategy_open_at_entry INTEGER,
          ADD COLUMN IF NOT EXISTS score_size_multiplier DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS position_size_mode TEXT,
          ADD COLUMN IF NOT EXISTS liquidity_tier TEXT,
          ADD COLUMN IF NOT EXISTS vol_mult DOUBLE PRECISION;
        CREATE INDEX IF NOT EXISTS active_signals_status_ts_idx
          ON active_signals (status, timestamp DESC);
      `,
    },
    {
      name: 'active_signals_open_symbol_uniq',
      nonFatal: true,
      sql: `
        CREATE UNIQUE INDEX IF NOT EXISTS active_signals_open_symbol_uniq
          ON active_signals (symbol)
          WHERE status = 'OPEN';
      `,
    },
    {
      name: 'signals',
      sql: `
        CREATE TABLE IF NOT EXISTS signals (
          id TEXT PRIMARY KEY,
          symbol TEXT NOT NULL,
          timestamp BIGINT NOT NULL,
          metrics TEXT NOT NULL,
          outcome TEXT,
          final_pnl DOUBLE PRECISION,
          strategy TEXT,
          side TEXT,
          bar_close_time BIGINT,
          signal_timeframe TEXT,
          engine_version TEXT,
          config_hash TEXT,
          vol_mult DOUBLE PRECISION,
          open_positions_at_entry INTEGER,
          same_direction_open_at_entry INTEGER,
          strategy_open_at_entry INTEGER,
          signal_reference_price DOUBLE PRECISION,
          entry_price DOUBLE PRECISION,
          entry_slippage_pct DOUBLE PRECISION,
          estimated_execution_slippage_pct DOUBLE PRECISION,
          stop_slippage_pct DOUBLE PRECISION,
          liquidity_tier TEXT,
          score_size_multiplier DOUBLE PRECISION,
          position_size_mode TEXT,
          initial_qty DOUBLE PRECISION,
          remaining_qty DOUBLE PRECISION,
          notional_usd DOUBLE PRECISION,
          gross_pnl_pct DOUBLE PRECISION,
          fees_pct DOUBLE PRECISION,
          slippage_pct DOUBLE PRECISION,
          funding_pct DOUBLE PRECISION,
          final_pnl_net_pct DOUBLE PRECISION,
          funding_accounting_status TEXT,
          cost_accounting_source TEXT
        );
        ALTER TABLE signals
          ADD COLUMN IF NOT EXISTS outcome TEXT,
          ADD COLUMN IF NOT EXISTS final_pnl DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS strategy TEXT,
          ADD COLUMN IF NOT EXISTS side TEXT,
          ADD COLUMN IF NOT EXISTS bar_close_time BIGINT,
          ADD COLUMN IF NOT EXISTS signal_timeframe TEXT,
          ADD COLUMN IF NOT EXISTS engine_version TEXT,
          ADD COLUMN IF NOT EXISTS config_hash TEXT,
          ADD COLUMN IF NOT EXISTS vol_mult DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS open_positions_at_entry INTEGER,
          ADD COLUMN IF NOT EXISTS same_direction_open_at_entry INTEGER,
          ADD COLUMN IF NOT EXISTS strategy_open_at_entry INTEGER,
          ADD COLUMN IF NOT EXISTS signal_reference_price DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS entry_price DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS entry_slippage_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS estimated_execution_slippage_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS stop_slippage_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS liquidity_tier TEXT,
          ADD COLUMN IF NOT EXISTS score_size_multiplier DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS position_size_mode TEXT,
          ADD COLUMN IF NOT EXISTS initial_qty DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS remaining_qty DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS notional_usd DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS gross_pnl_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS fees_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS slippage_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS funding_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS final_pnl_net_pct DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS funding_accounting_status TEXT,
          ADD COLUMN IF NOT EXISTS cost_accounting_source TEXT;
        CREATE INDEX IF NOT EXISTS signals_strategy_ts_idx
          ON signals (strategy, timestamp DESC);
        CREATE INDEX IF NOT EXISTS signals_config_hash_idx
          ON signals (config_hash);
        CREATE INDEX IF NOT EXISTS signals_cost_accounting_source_idx
          ON signals (cost_accounting_source);
      `,
    },
    {
      name: 'rejected_signals',
      sql: `
        CREATE TABLE IF NOT EXISTS rejected_signals (
          id TEXT PRIMARY KEY,
          ts BIGINT NOT NULL,
          symbol TEXT NOT NULL,
          strategy TEXT NOT NULL,
          side TEXT NOT NULL,
          score DOUBLE PRECISION,
          reason TEXT NOT NULL,
          bar_close_time BIGINT,
          config_hash TEXT,
          details TEXT
        );
        CREATE INDEX IF NOT EXISTS rejected_signals_ts_idx
          ON rejected_signals (ts);
        CREATE INDEX IF NOT EXISTS rejected_signals_symbol_ts_idx
          ON rejected_signals (symbol, ts);
        CREATE INDEX IF NOT EXISTS rejected_signals_reason_ts_idx
          ON rejected_signals (reason, ts);
      `,
    },
    {
      name: 'suppressed_signals',
      sql: `
        CREATE TABLE IF NOT EXISTS suppressed_signals (
          id TEXT PRIMARY KEY,
          ts BIGINT NOT NULL,
          symbol TEXT NOT NULL,
          strategy TEXT NOT NULL,
          side TEXT NOT NULL,
          score DOUBLE PRECISION NOT NULL,
          winning_strategy TEXT NOT NULL,
          winning_score DOUBLE PRECISION NOT NULL,
          reason TEXT NOT NULL,
          bar_close_time BIGINT NOT NULL,
          config_hash TEXT,
          signal_json TEXT
        );
        CREATE INDEX IF NOT EXISTS suppressed_signals_ts_idx
          ON suppressed_signals (ts);
        CREATE INDEX IF NOT EXISTS suppressed_signals_symbol_bar_idx
          ON suppressed_signals (symbol, bar_close_time);
      `,
    },
    {
      name: 'stats',
      sql: `
        CREATE TABLE IF NOT EXISTS stats (
          id TEXT PRIMARY KEY,
          loss DOUBLE PRECISION,
          day BIGINT,
          last_update BIGINT
        );
        ALTER TABLE stats
          ADD COLUMN IF NOT EXISTS loss DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS day BIGINT,
          ADD COLUMN IF NOT EXISTS last_update BIGINT;
      `,
    },
    {
      name: 'cache',
      sql: `
        CREATE TABLE IF NOT EXISTS cache (
          key TEXT PRIMARY KEY,
          metrics TEXT NOT NULL,
          updated_at BIGINT NOT NULL
        );
        ALTER TABLE cache
          ADD COLUMN IF NOT EXISTS metrics TEXT,
          ADD COLUMN IF NOT EXISTS updated_at BIGINT;
      `,
    },
    {
      name: 'scanner_results',
      sql: `
        CREATE TABLE IF NOT EXISTS scanner_results (
          symbol TEXT PRIMARY KEY,
          scanned_at BIGINT NOT NULL,
          status TEXT NOT NULL,
          score DOUBLE PRECISION,
          side TEXT,
          reason TEXT,
          signal_json TEXT
        );
        ALTER TABLE scanner_results
          ADD COLUMN IF NOT EXISTS scanned_at BIGINT,
          ADD COLUMN IF NOT EXISTS status TEXT,
          ADD COLUMN IF NOT EXISTS score DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS side TEXT,
          ADD COLUMN IF NOT EXISTS reason TEXT,
          ADD COLUMN IF NOT EXISTS signal_json TEXT;
      `,
    },
    {
      name: 'scan_cycles',
      sql: `
        CREATE TABLE IF NOT EXISTS scan_cycles (
          id TEXT PRIMARY KEY,
          started_at BIGINT NOT NULL,
          finished_at BIGINT NOT NULL,
          symbols_total INTEGER NOT NULL,
          symbols_scanned INTEGER NOT NULL,
          eligible_symbols INTEGER NOT NULL,
          signals_found INTEGER NOT NULL,
          errors INTEGER NOT NULL
        );
        ALTER TABLE scan_cycles
          ADD COLUMN IF NOT EXISTS started_at BIGINT,
          ADD COLUMN IF NOT EXISTS finished_at BIGINT,
          ADD COLUMN IF NOT EXISTS symbols_total INTEGER,
          ADD COLUMN IF NOT EXISTS symbols_scanned INTEGER,
          ADD COLUMN IF NOT EXISTS eligible_symbols INTEGER,
          ADD COLUMN IF NOT EXISTS signals_found INTEGER,
          ADD COLUMN IF NOT EXISTS errors INTEGER;
      `,
    },
  ];

  const failures: string[] = [];
  for (const step of steps) {
    try {
      await pool.query(step.sql);
    } catch (err: any) {
      const msg = `${step.name}: ${err?.message || err}`;
      if (step.nonFatal) {
        warnings.push(msg);
        console.warn(`[DB] Non-fatal schema step warning (${msg})`);
      } else {
        failures.push(msg);
        console.error(`[DB] Schema step failed (${msg})`);
      }
    }
  }

  if (failures.length > 0) {
    return { ok: false, warnings, error: failures.join('; ') };
  }
  return { ok: true, warnings };
}
