import { createPool } from './index.ts';

/**
 * Idempotently bootstraps all required PostgreSQL tables, additive Phase 1
 * columns, and indexes so a freshly provisioned AWS RDS database boots cleanly
 * while existing databases remain untouched and strictly additive.
 */
export async function ensureDatabaseSchema(): Promise<{ ok: boolean; error?: string }> {
  const pool = createPool();

  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        uid TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS watchlist (
        id SERIAL PRIMARY KEY,
        user_uid TEXT NOT NULL REFERENCES users(uid),
        symbol TEXT NOT NULL,
        added_at BIGINT NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS watchlist_user_symbol_idx
        ON watchlist (user_uid, symbol);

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

      CREATE TABLE IF NOT EXISTS stats (
        id TEXT PRIMARY KEY,
        loss DOUBLE PRECISION,
        day BIGINT,
        last_update BIGINT
      );

      CREATE TABLE IF NOT EXISTS cache (
        key TEXT PRIMARY KEY,
        metrics TEXT NOT NULL,
        updated_at BIGINT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scanner_results (
        symbol TEXT PRIMARY KEY,
        scanned_at BIGINT NOT NULL,
        status TEXT NOT NULL,
        score DOUBLE PRECISION,
        side TEXT,
        reason TEXT,
        signal_json TEXT
      );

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
    `);

    // Create partial unique index separately so pre-existing duplicate OPEN rows
    // on a legacy database log an actionable warning instead of crashing boot.
    try {
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS active_signals_open_symbol_uniq
          ON active_signals (symbol)
          WHERE status = 'OPEN';
      `);
    } catch (idxErr: any) {
      console.warn(
        '[DB] Could not create partial unique index active_signals_open_symbol_uniq (resolve duplicate OPEN symbols first):',
        idxErr?.message || idxErr
      );
    }

    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || String(err) };
  }
}
