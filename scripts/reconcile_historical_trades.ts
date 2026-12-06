import dotenv from 'dotenv';
dotenv.config();

import { Pool } from 'pg';
import { assertSafeTestDatabase } from '../src/lib/db_guard';
import {
  HistoricalReconciliationReport,
  reconcileHistoricalRecords,
} from '../src/lib/reconciliation';
import type { Signal } from '../src/types';

export const RECONCILE_READ_ONLY_SQL = {
  selectClosedSignals: `SELECT id, symbol, outcome, final_pnl, gross_pnl_pct, final_pnl_net_pct, funding_accounting_status, cost_accounting_source, metrics FROM signals ORDER BY timestamp DESC`,
  selectActiveSignals: `SELECT id, symbol, metrics FROM active_signals ORDER BY timestamp DESC`,
} as const;

function safeParse(raw: unknown): Signal | null {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Signal) : null;
  } catch {
    return null;
  }
}

export async function runReadOnlyHistoricalReconciliation(): Promise<HistoricalReconciliationReport | null> {
  const testDbUrl = process.env.TEST_DATABASE_URL?.trim();
  const allowConfiguredReadOnly = process.env.RECONCILE_ALLOW_CONFIGURED_DB === 'true';

  if (!testDbUrl && !allowConfiguredReadOnly) {
    console.log(
      '[RECONCILE] Skipping database query: no TEST_DATABASE_URL set and RECONCILE_ALLOW_CONFIGURED_DB != true (read-only Cloud SQL safety guard).'
    );
    return null;
  }

  let pool: Pool;
  if (testDbUrl) {
    assertSafeTestDatabase(testDbUrl);
    pool = new Pool({ connectionString: testDbUrl, max: 3, connectionTimeoutMillis: 10_000 });
  } else {
    const host = (process.env.SQL_HOST || '').toLowerCase();
    if (host.includes('/cloudsql/')) {
      throw new Error('SECURITY REFUSAL: reconciliation script cannot connect directly to Cloud SQL unix sockets.');
    }
    pool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 3,
      connectionTimeoutMillis: 10_000,
    });
  }

  try {
    // Strictly execute READ-ONLY transaction & SELECT statements
    await pool.query('BEGIN READ ONLY');
    const [closedRes, activeRes] = await Promise.all([
      pool.query<{ metrics: string }>(RECONCILE_READ_ONLY_SQL.selectClosedSignals),
      pool.query<{ metrics: string }>(RECONCILE_READ_ONLY_SQL.selectActiveSignals),
    ]);
    await pool.query('COMMIT');

    const closedTrades = closedRes.rows.map((r) => safeParse(r.metrics)).filter((s): s is Signal => s !== null);
    const activeTrades = activeRes.rows.map((r) => safeParse(r.metrics)).filter((s): s is Signal => s !== null);

    return reconcileHistoricalRecords(closedTrades, activeTrades);
  } finally {
    await pool.end().catch(() => {});
  }
}

async function main() {
  console.log('===============================================================');
  console.log('ALPHA RADAR — READ-ONLY HISTORICAL RECONCILIATION REPORT');
  console.log('===============================================================');

  try {
    const report = await runReadOnlyHistoricalReconciliation();
    if (!report) {
      process.exit(0);
    }

    console.log(`Read-Only Verified: ${report.readOnly}`);
    console.log(`Closed Trades:      ${report.closedCount}`);
    console.log(`Active Trades:      ${report.activeCount}`);
    console.log('Populations:', JSON.stringify(report.populations));
    console.log('RETRO Audit:', JSON.stringify(report.retroAudit));
    console.log('Anomaly Counts:', JSON.stringify(report.anomalyCounts, null, 2));
    if (report.anomalies.length > 0) {
      console.log(`Sample Anomalies (first ${Math.min(20, report.anomalies.length)}):`);
      for (const a of report.anomalies.slice(0, 20)) {
        console.log(`  [${a.severity}] (${a.category}) ${a.symbol} ${a.id}: ${a.detail}`);
      }
    }
    console.log('===============================================================');
  } catch (err: any) {
    console.error('[RECONCILE] Error:', err?.message || err);
    process.exit(1);
  }
}

if (process.argv[1] && process.argv[1].endsWith('reconcile_historical_trades.ts')) {
  main();
}
