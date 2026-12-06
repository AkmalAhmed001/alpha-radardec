-- =============================================================================
-- Alpha Radar — Phase 1 Additive & Idempotent Migration SQL
-- Target: PostgreSQL 14+ (Staging validation first — DO NOT auto-apply to prod)
-- Behavior:
--   1. Preserves every historical row in active_signals and signals intact.
--   2. Inspects active_signals for open duplicate symbols BEFORE creating partial
--      unique index (aborts safely with clear diagnostic rather than deleting data).
--   3. Adds nullable additive columns for execution realism, sizing, costs, and
--      experiment attribution without altering final_pnl semantics.
--   4. Creates rejected_signals and suppressed_signals tables with indexes.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. active_signals: Open-position status & admission metadata
-- -----------------------------------------------------------------------------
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

COMMENT ON COLUMN active_signals.status IS 'Lifecycle status for partial unique open-position index (OPEN).';

-- Pre-flight check: inspect active_signals for duplicate open symbols before
-- building active_signals_open_symbol_uniq. Never auto-delete or auto-close rows.
DO $$
DECLARE
  dup_report TEXT;
BEGIN
  SELECT string_agg(format('%s (count=%s)', symbol, cnt), ', ')
    INTO dup_report
  FROM (
    SELECT symbol, COUNT(*) AS cnt
    FROM active_signals
    WHERE status = 'OPEN'
    GROUP BY symbol
    HAVING COUNT(*) > 1
  ) dup;

  IF dup_report IS NOT NULL THEN
    RAISE EXCEPTION
      'Cannot create partial unique index active_signals_open_symbol_uniq: existing open duplicate symbols found [%]. Resolve open duplicates explicitly before re-running migration.',
      dup_report;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS active_signals_open_symbol_uniq
  ON active_signals (symbol)
  WHERE status = 'OPEN';

CREATE INDEX IF NOT EXISTS active_signals_status_ts_idx
  ON active_signals (status, timestamp DESC);

-- -----------------------------------------------------------------------------
-- 2. signals: Additive execution realism, sizing, and cost accounting columns
--    Historical final_pnl values are preserved untouched.
-- -----------------------------------------------------------------------------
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
  ADD COLUMN IF NOT EXISTS funding_accounting_status TEXT;

COMMENT ON COLUMN signals.final_pnl IS 'Preserved legacy gross trade return % (do not overwrite with net costs).';
COMMENT ON COLUMN signals.final_pnl_net_pct IS 'Net return % = gross_pnl_pct - fees_pct - slippage_pct - funding_pct (NULL when funding incomplete).';
COMMENT ON COLUMN signals.funding_pct IS 'Signed 8h funding cost % (+ debit, - credit, NULL when incomplete).';

CREATE INDEX IF NOT EXISTS signals_strategy_ts_idx
  ON signals (strategy, timestamp DESC);

CREATE INDEX IF NOT EXISTS signals_config_hash_idx
  ON signals (config_hash);

-- -----------------------------------------------------------------------------
-- 3. rejected_signals: Audit ledger for portfolio/realism/cooldown rejections
-- -----------------------------------------------------------------------------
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
  ON rejected_signals (ts DESC);

CREATE INDEX IF NOT EXISTS rejected_signals_symbol_ts_idx
  ON rejected_signals (symbol, ts DESC);

CREATE INDEX IF NOT EXISTS rejected_signals_reason_ts_idx
  ON rejected_signals (reason, ts DESC);

-- -----------------------------------------------------------------------------
-- 4. suppressed_signals: Audit ledger for multi-strategy arbitration winners
-- -----------------------------------------------------------------------------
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
  ON suppressed_signals (ts DESC);

CREATE INDEX IF NOT EXISTS suppressed_signals_symbol_bar_idx
  ON suppressed_signals (symbol, bar_close_time DESC);

COMMIT;

-- =============================================================================
-- ROLLBACK / CONTINGENCY SCRIPT (Run manually only if reverting Phase 1 schema)
-- NOTE: Dropping tables/columns discards Phase 1 telemetry captured post-deploy.
-- =============================================================================
-- BEGIN;
-- DROP INDEX IF EXISTS active_signals_open_symbol_uniq;
-- DROP INDEX IF EXISTS active_signals_status_ts_idx;
-- DROP INDEX IF EXISTS signals_strategy_ts_idx;
-- DROP INDEX IF EXISTS signals_config_hash_idx;
-- DROP TABLE IF EXISTS suppressed_signals;
-- DROP TABLE IF EXISTS rejected_signals;
-- ALTER TABLE active_signals
--   DROP COLUMN IF EXISTS status,
--   DROP COLUMN IF EXISTS strategy,
--   DROP COLUMN IF EXISTS side,
--   DROP COLUMN IF EXISTS bar_close_time,
--   DROP COLUMN IF EXISTS engine_version,
--   DROP COLUMN IF EXISTS config_hash,
--   DROP COLUMN IF EXISTS signal_reference_price,
--   DROP COLUMN IF EXISTS entry_price,
--   DROP COLUMN IF EXISTS entry_slippage_pct,
--   DROP COLUMN IF EXISTS estimated_execution_slippage_pct,
--   DROP COLUMN IF EXISTS open_positions_at_entry,
--   DROP COLUMN IF EXISTS same_direction_open_at_entry,
--   DROP COLUMN IF EXISTS strategy_open_at_entry,
--   DROP COLUMN IF EXISTS score_size_multiplier,
--   DROP COLUMN IF EXISTS position_size_mode,
--   DROP COLUMN IF EXISTS liquidity_tier,
--   DROP COLUMN IF EXISTS vol_mult;
-- ALTER TABLE signals
--   DROP COLUMN IF EXISTS strategy,
--   DROP COLUMN IF EXISTS side,
--   DROP COLUMN IF EXISTS bar_close_time,
--   DROP COLUMN IF EXISTS signal_timeframe,
--   DROP COLUMN IF EXISTS engine_version,
--   DROP COLUMN IF EXISTS config_hash,
--   DROP COLUMN IF EXISTS vol_mult,
--   DROP COLUMN IF EXISTS open_positions_at_entry,
--   DROP COLUMN IF EXISTS same_direction_open_at_entry,
--   DROP COLUMN IF EXISTS strategy_open_at_entry,
--   DROP COLUMN IF EXISTS signal_reference_price,
--   DROP COLUMN IF EXISTS entry_price,
--   DROP COLUMN IF EXISTS entry_slippage_pct,
--   DROP COLUMN IF EXISTS estimated_execution_slippage_pct,
--   DROP COLUMN IF EXISTS stop_slippage_pct,
--   DROP COLUMN IF EXISTS liquidity_tier,
--   DROP COLUMN IF EXISTS score_size_multiplier,
--   DROP COLUMN IF EXISTS position_size_mode,
--   DROP COLUMN IF EXISTS initial_qty,
--   DROP COLUMN IF EXISTS remaining_qty,
--   DROP COLUMN IF EXISTS notional_usd,
--   DROP COLUMN IF EXISTS gross_pnl_pct,
--   DROP COLUMN IF EXISTS fees_pct,
--   DROP COLUMN IF EXISTS slippage_pct,
--   DROP COLUMN IF EXISTS funding_pct,
--   DROP COLUMN IF EXISTS final_pnl_net_pct,
--   DROP COLUMN IF EXISTS funding_accounting_status;
-- COMMIT;
