import dotenv from 'dotenv';
dotenv.config();

import { createPool } from '../src/db/index';
import { fetchHistoricalFundingRates, fetchFundingIntervalHours } from '../src/lib/binance';
import { applyRetroFundingBackfill } from '../src/lib/paper';
import type { Signal } from '../src/types';

export interface BackfillFundingSummary {
  scanned: number;
  updated: number;
  skipped: number;
  stillIncomplete: number;
  dryRun: boolean;
}

export async function runFundingBackfillJob(options?: {
  dryRun?: boolean;
  limit?: number;
}): Promise<BackfillFundingSummary> {
  const isDryRun = options?.dryRun ?? true;
  const limit = options?.limit ?? 200;
  const pool = createPool();

  console.log(`[BACKFILL] Starting funding-only backfill job (mode: ${isDryRun ? 'DRY-RUN (no DB writes)' : 'EXECUTE (writing to DB)'}, limit: ${limit})...`);

  // Check required columns exist on signals table (including cost_accounting_source)
  const colCheck = await pool.query<{ column_name: string }>(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'signals'
      AND column_name IN ('funding_accounting_status', 'final_pnl_net_pct', 'funding_pct', 'cost_accounting_source');
  `);

  const presentCols = new Set(colCheck.rows.map((r) => r.column_name));
  if (
    !presentCols.has('funding_accounting_status') ||
    !presentCols.has('final_pnl_net_pct') ||
    !presentCols.has('funding_pct')
  ) {
    console.warn('[BACKFILL] Target columns (funding_accounting_status, final_pnl_net_pct, funding_pct) do not exist yet in signals table.');
    return {
      scanned: 0,
      updated: 0,
      skipped: 0,
      stillIncomplete: 0,
      dryRun: isDryRun,
    };
  }
  const hasCostSourceCol = presentCols.has('cost_accounting_source');
  if (!hasCostSourceCol && !isDryRun) {
    console.warn('[BACKFILL] Missing cost_accounting_source column on signals table — apply additive migration first.');
    return {
      scanned: 0,
      updated: 0,
      skipped: 0,
      stillIncomplete: 0,
      dryRun: isDryRun,
    };
  }

  // Query candidates: rows marked INCOMPLETE or with null final_pnl_net_pct
  const queryRes = await pool.query<{ id: string; symbol: string; metrics: string; timestamp: string }>(`
    SELECT id, symbol, metrics, timestamp
    FROM signals
    WHERE (funding_accounting_status = 'INCOMPLETE' OR final_pnl_net_pct IS NULL)
      AND outcome IS NOT NULL
    ORDER BY timestamp DESC
    LIMIT $1;
  `, [limit]);

  const rows = queryRes.rows;
  console.log(`[BACKFILL] Found ${rows.length} candidate trade rows requiring funding-only evaluation.`);

  let updatedCount = 0;
  let skippedCount = 0;
  let stillIncompleteCount = 0;

  for (const row of rows) {
    let signal: Signal | null = null;
    try {
      signal = JSON.parse(row.metrics);
    } catch {
      signal = null;
    }

    if (!signal) {
      skippedCount++;
      continue;
    }

    const openedAt = signal.opened_at ?? signal.timestamp;
    const closedAt = signal.closed_at ?? (signal.timestamp + (signal.duration_mins ? signal.duration_mins * 60_000 : 0));

    if (!openedAt || !closedAt || closedAt <= openedAt) {
      skippedCount++;
      continue;
    }

    try {
      const [rates, intervalHours] = await Promise.all([
        fetchHistoricalFundingRates(signal.symbol, openedAt, closedAt),
        fetchFundingIntervalHours(signal.symbol),
      ]);

      // Funding-only backfill: never invents or overwrites fee/slippage/gross fields; tags RETRO_ESTIMATE
      const costed = applyRetroFundingBackfill(signal, rates, intervalHours);

      if (costed.funding_accounting_status === 'COMPLETE' || costed.funding_accounting_status === 'NO_SETTLEMENT') {
        updatedCount++;
        console.log(
          `  ✓ [${costed.symbol}] ${costed.id}: funding=${costed.funding_pct?.toFixed(4)}%, net=${costed.final_pnl_net_pct?.toFixed(2)}%, status=${costed.funding_accounting_status}, source=${costed.cost_accounting_source}`
        );

        if (!isDryRun) {
          await pool.query(
            `UPDATE signals
             SET funding_pct = $1,
                 final_pnl_net_pct = $2,
                 funding_accounting_status = $3,
                 cost_accounting_source = $4,
                 metrics = $5
             WHERE id = $6`,
            [
              costed.funding_pct,
              costed.final_pnl_net_pct,
              costed.funding_accounting_status,
              costed.cost_accounting_source,
              JSON.stringify(costed),
              row.id,
            ]
          );
        }
      } else {
        stillIncompleteCount++;
        console.log(
          `  ⏳ [${signal.symbol}] ${signal.id}: rates/grid still unavailable or changed mid-hold (INCOMPLETE).`
        );
      }
    } catch (err: any) {
      skippedCount++;
      console.warn(`  ✗ [${signal.symbol}] ${signal.id}: backfill error: ${err.message || err}`);
    }
  }

  return {
    scanned: rows.length,
    updated: updatedCount,
    skipped: skippedCount,
    stillIncomplete: stillIncompleteCount,
    dryRun: isDryRun,
  };
}

async function main() {
  console.log('===============================================================');
  console.log('ALPHA RADAR — FUNDING-ONLY RETRO_ESTIMATE BACKFILL JOB');
  console.log('===============================================================');

  const args = process.argv.slice(2);
  const executeMode = args.includes('--execute');
  const dryRun = !executeMode;
  const limitArg = parseInt(args.find((a) => a.startsWith('--limit='))?.split('=')[1] || '100', 10);

  if (dryRun) {
    console.log('NOTE: Running in DRY-RUN mode. No database records will be modified.');
    console.log('Pass --execute flag to write reconciled funding values to the database.');
    console.log('');
  }

  try {
    const summary = await runFundingBackfillJob({ dryRun, limit: limitArg });

    console.log('---------------------------------------------------------------');
    console.log('BACKFILL JOB SUMMARY:');
    console.log(`  • Rows Scanned:          ${summary.scanned}`);
    console.log(`  • Successfully Resolved:  ${summary.updated} (tagged RETRO_ESTIMATE, funding-only)`);
    console.log(`  • Still Incomplete:       ${summary.stillIncomplete}`);
    console.log(`  • Skipped / Unparseable:  ${summary.skipped}`);
    console.log(`  • Mode:                  ${summary.dryRun ? 'DRY-RUN (Simulated)' : 'COMMITTED TO DATABASE'}`);
    console.log('===============================================================');
  } catch (error: any) {
    console.error('Backfill job encountered a fatal error:', error.message || error);
    process.exit(1);
  } finally {
    const pool = createPool();
    await pool.end().catch(() => {});
  }
}

if (process.argv[1] && process.argv[1].endsWith('backfill_funding_incomplete.ts')) {
  main();
}
