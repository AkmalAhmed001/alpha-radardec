-- =============================================================================
-- Alpha Radar — Additive Cost Accounting Source Migration
-- Target: PostgreSQL 14+ (DO NOT auto-apply to production)
-- Behavior:
--   1. Adds nullable cost_accounting_source ('SIMULATED' | 'RETRO_ESTIMATE')
--      column to signals table via idempotent IF NOT EXISTS.
--   2. Preserves all existing historical rows untouched.
-- =============================================================================

BEGIN;

ALTER TABLE signals
  ADD COLUMN IF NOT EXISTS cost_accounting_source TEXT;

COMMENT ON COLUMN signals.cost_accounting_source IS
  'Cost accounting origin: SIMULATED (live Phase 1 close) or RETRO_ESTIMATE (funding-only backfill job).';

CREATE INDEX IF NOT EXISTS signals_cost_accounting_source_idx
  ON signals (cost_accounting_source);

COMMIT;

-- =============================================================================
-- ROLLBACK / CONTINGENCY SCRIPT (Run manually only if reverting)
-- =============================================================================
-- BEGIN;
-- DROP INDEX IF EXISTS signals_cost_accounting_source_idx;
-- ALTER TABLE signals DROP COLUMN IF EXISTS cost_accounting_source;
-- COMMIT;
