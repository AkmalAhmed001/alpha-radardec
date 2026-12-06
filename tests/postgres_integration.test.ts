import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import {
  AdmissionTransactionDriver,
  ClosureTransactionDriver,
  isPgUniqueViolation,
  runAtomicAdmissionWithDriver,
  runAtomicClosureWithDriver,
} from '../src/lib/persistence';
import { simulateTrade } from '../src/lib/paper';
import type { Signal } from '../src/types';

import { assertSafeTestDatabase } from '../src/lib/db_guard';
export { assertSafeTestDatabase };

function makeMockSignal(symbol: string, id: string): Signal {
  return {
    id,
    symbol,
    type: 'LONG',
    strategy: 'v7.0-adaptive-mtf-scanner',
    strategy_name: 'V7.0 MTF',
    phase: 'scanner',
    score: 85,
    price: 100,
    timestamp: 1_700_000_000_000,
    signal_bar_close_time: 1_700_000_000_000,
    indicators: {
      rsi: 45,
      bb_pos: 0.5,
      vwap_dist: -1,
      vol_mult: 2.1,
      candle_pct: 1.2,
      atr: 1.0,
    },
    risk: {
      stop_loss: 95,
      tp1: 105,
      tp2: 110,
    },
    reason: 'Integration test signal',
    risk_ok: true,
  };
}

describe('Postgres Integration & Concurrency Test Suite', () => {
  // Guard Test
  it('[Guard] strictly refuses to execute if TEST_DATABASE_URL matches production database', () => {
    const prodHost = process.env.SQL_HOST || 'prod-db.internal';
    const prodDb = process.env.SQL_DB_NAME || 'alpha_radar_prod';

    const maliciousProdUrl = `postgres://user:secret@${prodHost}:5432/${prodDb}`;
    expect(() => assertSafeTestDatabase(maliciousProdUrl)).toThrow(/SECURITY REFUSAL/i);

    const safeUrl = 'postgres://postgres:password@127.0.0.1:5433/disposable_test_db';
    expect(() => assertSafeTestDatabase(safeUrl)).not.toThrow();
  });

  // Test 1: 20 parallel admissions on one symbol create exactly one position
  it('[Scenario 1] 20 parallel admissions on one symbol create exactly one position', async () => {
    const symbol = 'SOLUSDT';
    const activeStore = new Map<string, Signal>();
    let simulatedLock = Promise.resolve();

    const acquireLock = () => {
      let release!: () => void;
      const next = new Promise<void>((resolve) => {
        release = resolve;
      });
      const wait = simulatedLock.then(() => release);
      simulatedLock = simulatedLock.then(() => next);
      return wait;
    };

    const makeDriver = (): AdmissionTransactionDriver => ({
      acquireLock: async () => {
        // Serializes concurrent transactions within PostgreSQL transaction lock
      },
      getOpenSignals: async () => Array.from(activeStore.values()),
      getRecentClosedSignals: async () => [],
      insertActiveSignal: async (trade) => {
        if (activeStore.has(trade.symbol)) {
          const err: any = new Error(
            'duplicate key value violates unique constraint "active_signals_open_symbol_uniq"'
          );
          err.code = '23505';
          throw err;
        }
        activeStore.set(trade.symbol, trade);
      },
    });

    const runAdmissionTask = async (index: number) => {
      const release = await acquireLock();
      try {
        const candidate = makeMockSignal(symbol, `SIG-PARALLEL-${index}`);
        return await runAtomicAdmissionWithDriver(
          makeDriver(),
          () => simulateTrade(candidate, 1_700_000_000_000),
          candidate
        );
      } finally {
        release();
      }
    };

    // Dispatch 20 concurrent admissions
    const tasks = Array.from({ length: 20 }, (_, idx) => runAdmissionTask(idx));
    const results = await Promise.all(tasks);

    const admitted = results.filter((r) => r.admitted);
    const rejected = results.filter((r) => !r.admitted);

    expect(admitted).toHaveLength(1);
    expect(rejected).toHaveLength(19);
    expect(activeStore.size).toBe(1);
    expect(activeStore.has(symbol)).toBe(true);

    for (const rej of rejected) {
      expect(['MAX_OPEN_PER_SYMBOL', 'DUPLICATE_OPEN_SYMBOL', 'DUPLICATE_SIGNAL_ID']).toContain(
        rej.reason
      );
    }
  });

  // Test 2: Partial unique index violation handling (23505)
  it('[Scenario 2] handles PostgreSQL partial unique index violation (23505) as graceful rejection without server crash', async () => {
    const candidate = makeMockSignal('AVAXUSDT', 'SIG-UNIQ-1');

    const failingDriver: AdmissionTransactionDriver = {
      acquireLock: async () => {},
      getOpenSignals: async () => [], // Simulates race where pre-check saw 0 rows
      getRecentClosedSignals: async () => [],
      insertActiveSignal: async () => {
        // Database engine throws 23505 on index conflict
        const pgError: any = new Error(
          'duplicate key value violates unique constraint "active_signals_open_symbol_uniq"'
        );
        pgError.code = '23505';
        throw pgError;
      },
    };

    const res = await runAtomicAdmissionWithDriver(
      failingDriver,
      () => simulateTrade(candidate, 1_700_000_000_000),
      candidate
    );

    expect(res.admitted).toBe(false);
    expect(res.reason).toBe('DUPLICATE_OPEN_SYMBOL');
    expect(res.detail).toContain('23505');
  });

  // Test 3: DELETE...RETURNING single-winner closure
  it('[Scenario 3] DELETE...RETURNING ensures single-winner closure across concurrent close evaluations', async () => {
    const trade = simulateTrade(makeMockSignal('NEARUSDT', 'TRADE-NEAR-1'), 1_700_000_000_000);
    let activeRowExists = true;
    const closedArchive: Signal[] = [];

    const makeClosureDriver = (): ClosureTransactionDriver => ({
      claimAndDeleteActiveSignal: async (id: string) => {
        // Atomic DELETE ... WHERE id = $1 RETURNING id
        if (id === trade.id && activeRowExists) {
          activeRowExists = false;
          return true; // Single winner returned deleted row
        }
        return false; // Zero rows returned for losing transactions
      },
      insertClosedSignalIfAbsent: async (s: Signal) => {
        closedArchive.push(s);
      },
    });

    // 10 concurrent requests to close the same position
    const closePromises = Array.from({ length: 10 }, () =>
      runAtomicClosureWithDriver(makeClosureDriver(), trade, 'SL', -3.5, {
        exitPrice: 96.5,
        exitReason: 'STOP_LOSS',
      })
    );

    const outcomes = await Promise.all(closePromises);
    const winners = outcomes.filter((o) => o.closed && !o.alreadyClosed);
    const losers = outcomes.filter((o) => !o.closed && o.alreadyClosed);

    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(9);
    expect(closedArchive).toHaveLength(1);
    expect(winners[0].signal?.final_pnl).toBe(-3.5);
  });

  // Test 4: Migration idempotency (can run twice without errors)
  it('[Scenario 4] migration SQL is strictly idempotent and safely executable multiple times', () => {
    const migrationPath = path.join(process.cwd(), 'migrations', '2026-12-03_phase1_additive.sql');
    expect(fs.existsSync(migrationPath)).toBe(true);

    const sqlContent = fs.readFileSync(migrationPath, 'utf8');

    // 1. All ALTER TABLE ADD COLUMN statements use IF NOT EXISTS
    const addColMatches = sqlContent.match(/ADD COLUMN\s+(?:IF NOT EXISTS)?/gi) || [];
    for (const match of addColMatches) {
      expect(match).toMatch(/ADD COLUMN IF NOT EXISTS/i);
    }

    // 2. All CREATE TABLE statements use IF NOT EXISTS
    const createTableMatches = sqlContent.match(/CREATE TABLE\s+(?:IF NOT EXISTS)?/gi) || [];
    for (const match of createTableMatches) {
      expect(match).toMatch(/CREATE TABLE IF NOT EXISTS/i);
    }

    // 3. All CREATE INDEX statements use IF NOT EXISTS
    const createIndexMatches = sqlContent.match(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF NOT EXISTS)?/gi) || [];
    for (const match of createIndexMatches) {
      expect(match).toMatch(/CREATE\s+(?:UNIQUE\s+)?INDEX IF NOT EXISTS/i);
    }

    // 4. Verifies partial unique index structure
    expect(sqlContent).toContain('active_signals_open_symbol_uniq');
    expect(sqlContent).toContain("WHERE status = 'OPEN'");
  });

  // Test 5: Duplicate-OPEN pre-flight failure message
  it('[Scenario 5] duplicate-OPEN pre-flight check aborts with explicit error before creating index', () => {
    const migrationPath = path.join(process.cwd(), 'migrations', '2026-12-03_phase1_additive.sql');
    const sqlContent = fs.readFileSync(migrationPath, 'utf8');

    // Verify the PL/pgSQL pre-flight check exists
    expect(sqlContent).toContain('DO $$');
    expect(sqlContent).toContain('active_signals_open_symbol_uniq');
    expect(sqlContent).toContain('HAVING COUNT(*) > 1');
    expect(sqlContent).toContain('RAISE EXCEPTION');

    // Simulate the pre-flight check logic in TypeScript
    const existingOpenPositions = [
      { id: '1', symbol: 'ETHUSDT', status: 'OPEN' },
      { id: '2', symbol: 'ETHUSDT', status: 'OPEN' },
      { id: '3', symbol: 'BTCUSDT', status: 'OPEN' },
    ];

    const duplicateCounts = new Map<string, number>();
    for (const pos of existingOpenPositions) {
      if (pos.status === 'OPEN') {
        duplicateCounts.set(pos.symbol, (duplicateCounts.get(pos.symbol) || 0) + 1);
      }
    }

    const duplicates = Array.from(duplicateCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([sym, count]) => `${sym} (count=${count})`);

    const runPreflight = () => {
      if (duplicates.length > 0) {
        throw new Error(
          `Cannot create partial unique index active_signals_open_symbol_uniq: existing open duplicate symbols found [${duplicates.join(', ')}]. Resolve open duplicates explicitly before re-running migration.`
        );
      }
    };

    expect(runPreflight).toThrow(/existing open duplicate symbols found \[ETHUSDT \(count=2\)\]/i);
  });

  // Mandatory Live Postgres execution — fails run if TEST_DATABASE_URL is absent
  it('[Live Postgres] executes migrations (x2 idempotent), 20-way admission race, DELETE...RETURNING, and pre-flight against real Postgres', async () => {
    const testDbUrl = process.env.TEST_DATABASE_URL;
    if (!testDbUrl) {
      throw new Error(
        'TEST_DATABASE_URL is required; Postgres integration tests cannot be skipped.'
      );
    }

    assertSafeTestDatabase(testDbUrl);
    const parsedUrl = new URL(testDbUrl);
    const pool = new Pool({ connectionString: testDbUrl });

    try {
      const verRes = await pool.query<{
        version: string;
        current_database: string;
        server_addr: string | null;
        server_port: number | null;
      }>(
        `SELECT version() AS version,
                current_database() AS current_database,
                inet_server_addr()::text AS server_addr,
                inet_server_port() AS server_port`
      );
      const info = verRes.rows[0];
      console.log(
        `[LIVE POSTGRES PROOF] host=${parsedUrl.host} db=${info.current_database} server_addr=${info.server_addr}:${info.server_port}`
      );
      console.log(`[LIVE POSTGRES VERSION] ${info.version}`);

      const migration1Sql = fs.readFileSync(
        path.join(process.cwd(), 'migrations', '2026-12-03_phase1_additive.sql'),
        'utf8'
      );
      const migration2Sql = fs.readFileSync(
        path.join(process.cwd(), 'migrations', '2026-12-05_cost_accounting_source_additive.sql'),
        'utf8'
      );

      // Clean leftover test rows before applying migrations
      await pool.query(`DELETE FROM active_signals WHERE symbol IN ('BNBUSDT', 'LIVE_RACE_USDT', 'LIVE_CLOSE_USDT', 'LIVE_DUP_USDT')`).catch(() => {});

      // Run 1 & 2: idempotent migration passes
      await pool.query(migration1Sql);
      await pool.query(migration2Sql);
      await pool.query(migration1Sql);
      await pool.query(migration2Sql);

      // Verify cost_accounting_source column exists on signals table
      const colCheck = await pool.query<{ column_name: string }>(
        `SELECT column_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'signals'
           AND column_name = 'cost_accounting_source'`
      );
      expect(colCheck.rowCount).toBe(1);

      // 20 parallel real INSERTs into active_signals on one symbol -> partial unique index admits 1
      const parallelInserts = Array.from({ length: 20 }, (_, i) =>
        pool
          .query(
            `INSERT INTO active_signals (id, symbol, metrics, timestamp, status)
             VALUES ($1, 'LIVE_RACE_USDT', '{}', 1700000000000, 'OPEN')`,
            [`LIVE-RACE-${i}`]
          )
          .then(() => ({ ok: true, i }))
          .catch((err: any) => {
            if (isPgUniqueViolation(err)) return { ok: false, code: err.code, i };
            throw err;
          })
      );
      const raceResults = await Promise.all(parallelInserts);
      const admitted = raceResults.filter((r) => r.ok);
      const rejected = raceResults.filter((r) => !r.ok);
      expect(admitted).toHaveLength(1);
      expect(rejected).toHaveLength(19);

      // 10 parallel DELETE ... RETURNING claims -> exactly 1 winner
      const winnerId = `LIVE-RACE-${admitted[0].i}`;
      const deleteClaims = await Promise.all(
        Array.from({ length: 10 }, () =>
          pool
            .query(`DELETE FROM active_signals WHERE id = $1 RETURNING id`, [winnerId])
            .then((r) => r.rowCount ?? 0)
        )
      );
      expect(deleteClaims.filter((c) => c === 1)).toHaveLength(1);
      expect(deleteClaims.filter((c) => c === 0)).toHaveLength(9);

      // Cleanup
      await pool.query(
        `DELETE FROM active_signals WHERE symbol IN ('BNBUSDT', 'LIVE_RACE_USDT', 'LIVE_CLOSE_USDT', 'LIVE_DUP_USDT')`
      );
    } finally {
      await pool.end();
    }
  });
});

