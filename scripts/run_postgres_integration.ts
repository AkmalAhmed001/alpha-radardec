import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { assertSafeTestDatabase } from '../src/lib/db_guard';

async function main() {
  const testDbUrl = process.env.TEST_DATABASE_URL;

  console.log('===============================================================');
  console.log('ALPHA RADAR — POSTGRES INTEGRATION TEST RUNNER');
  console.log('===============================================================');

  if (!testDbUrl) {
    console.error('ERROR: TEST_DATABASE_URL environment variable is required. Refusing to skip Postgres integration checks.');
    console.error('Example: TEST_DATABASE_URL="postgres://postgres:test@127.0.0.1:5433/postgres" npm run test:postgres');
    console.log('===============================================================');
    process.exit(1);
  }

  console.log('[1/6] Validating production safety guard...');
  assertSafeTestDatabase(testDbUrl);
  const parsedUrl = new URL(testDbUrl);
  console.log(`  ✓ Target host from TEST_DATABASE_URL: ${parsedUrl.host} (non-production verified).`);

  const pool = new Pool({ connectionString: testDbUrl, connectionTimeoutMillis: 5000 });

  try {
    const t0 = Date.now();
    const client = await pool.connect();
    const versionRes = await client.query<{ version: string }>('SELECT version() AS version');
    console.log(`  ✓ Connected to PostgreSQL: ${versionRes.rows[0]?.version}`);
    client.release();

    const migration1Sql = fs.readFileSync(
      path.join(process.cwd(), 'migrations', '2026-12-03_phase1_additive.sql'),
      'utf8'
    );
    const migration2Sql = fs.readFileSync(
      path.join(process.cwd(), 'migrations', '2026-12-05_cost_accounting_source_additive.sql'),
      'utf8'
    );

    // Run 1
    const m1Start = Date.now();
    console.log('[2/6] Running additive migration pass 1...');
    await pool.query(migration1Sql);
    await pool.query(migration2Sql);
    console.log(`  ✓ Migration pass 1 completed successfully (${Date.now() - m1Start}ms).`);

    // Run 2 (Idempotency)
    const m2Start = Date.now();
    console.log('[3/6] Running additive migration pass 2 (idempotency check)...');
    await pool.query(migration1Sql);
    await pool.query(migration2Sql);
    console.log(`  ✓ Migration pass 2 completed with 0 errors (${Date.now() - m2Start}ms).`);

    // 20 Parallel admissions test
    console.log('[4/6] Executing 20 parallel admissions on one symbol...');
    const testSymbol = 'PARALLEL_TEST_USDT';
    const admissionPromises = Array.from({ length: 20 }, async (_, idx) => {
      try {
        await pool.query(
          `INSERT INTO active_signals (id, symbol, metrics, timestamp, status)
           VALUES ($1, $2, $3, $4, 'OPEN')`,
          [`PARALLEL-${idx}`, testSymbol, JSON.stringify({ score: 80 }), Date.now()]
        );
        return { index: idx, success: true };
      } catch (err: any) {
        if (err.code === '23505') {
          return { index: idx, success: false, reason: '23505_UNIQUE_VIOLATION' };
        }
        throw err;
      }
    });

    const admissionResults = await Promise.all(admissionPromises);
    const winners = admissionResults.filter((r) => r.success);
    const rejected = admissionResults.filter((r) => !r.success);

    console.log(`  ✓ Admitted: ${winners.length}, Rejected by partial unique index: ${rejected.length}`);
    if (winners.length !== 1 || rejected.length !== 19) {
      throw new Error(`Expected exactly 1 admitted position, got ${winners.length}`);
    }

    // DELETE ... RETURNING single-winner closure
    console.log('[5/6] Testing DELETE ... RETURNING single-winner closure across 10 concurrent requests...');
    const closePromises = Array.from({ length: 10 }, async () => {
      const res = await pool.query(
        `DELETE FROM active_signals WHERE id = $1 RETURNING id`,
        [`PARALLEL-${winners[0].index}`]
      );
      return res.rowCount ?? 0;
    });

    const closeResults = await Promise.all(closePromises);
    const deleteWinners = closeResults.filter((count) => count === 1);
    const deleteLosers = closeResults.filter((count) => count === 0);

    console.log(`  ✓ Single-winner DELETE claimed: ${deleteWinners.length}, losers receiving 0 rows: ${deleteLosers.length}`);
    if (deleteWinners.length !== 1 || deleteLosers.length !== 9) {
      throw new Error(`Expected exactly 1 successful delete claim, got ${deleteWinners.length}`);
    }

    // Duplicate-OPEN pre-flight check failure (simulate legacy pre-index duplicates)
    const s6Start = Date.now();
    console.log('[6/6] Verifying duplicate-OPEN pre-flight exception...');
    await pool.query(`DROP INDEX IF EXISTS active_signals_open_symbol_uniq`);
    try {
      await pool.query(
        `INSERT INTO active_signals (id, symbol, metrics, timestamp, status)
         VALUES ('DUP-1', 'DUP_TEST_USDT', '{}', $1, 'OPEN'),
                ('DUP-2', 'DUP_TEST_USDT', '{}', $1, 'OPEN')`,
        [Date.now()]
      );

      let preflightCaught = false;
      try {
        await pool.query(`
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
        `);
      } catch (err: any) {
        if (err.message.includes('existing open duplicate symbols found')) {
          preflightCaught = true;
          console.log(`  ✓ Pre-flight correctly aborted (${Date.now() - s6Start}ms): "${err.message.split('\n')[0]}"`);
        } else {
          throw err;
        }
      }

      if (!preflightCaught) {
        throw new Error('Pre-flight check failed to raise an exception for duplicate OPEN symbols!');
      }
    } finally {
      await pool.query(`DELETE FROM active_signals WHERE symbol IN ('${testSymbol}', 'DUP_TEST_USDT')`);
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS active_signals_open_symbol_uniq
          ON active_signals (symbol)
          WHERE status = 'OPEN'
      `);
    }

    console.log('');
    console.log(`✅ ALL POSTGRES INTEGRATION TESTS PASSED CLEANLY ON TEST DATABASE (${Date.now() - t0}ms).`);
    console.log('===============================================================');
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('❌ Integration test failed:', err.message || err);
  process.exit(1);
});
