import dotenv from 'dotenv';
dotenv.config();

import { createPool } from '../src/db/index';

export interface DailyReasonCount {
  day: string;
  reason: string;
  count: number;
}

export interface RejectionsReportSummary {
  totalRejections: number;
  byDayAndReason: DailyReasonCount[];
  dailyTotals: Record<string, number>;
  reasonTotals: Record<string, number>;
}

export async function generateRejectionsReport(options?: {
  sinceDays?: number;
  symbol?: string;
}): Promise<RejectionsReportSummary> {
  const pool = createPool();
  const sinceDays = options?.sinceDays ?? 30;
  const sinceTs = Date.now() - sinceDays * 24 * 60 * 60 * 1000;

  // Check if rejected_signals table exists
  const checkRes = await pool.query<{ exists: boolean }>(`
    SELECT EXISTS (
      SELECT FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name = 'rejected_signals'
    );
  `);

  if (!checkRes.rows[0]?.exists) {
    return {
      totalRejections: 0,
      byDayAndReason: [],
      dailyTotals: {},
      reasonTotals: {},
    };
  }

  let query = `
    SELECT
      to_char(to_timestamp(ts / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
      reason,
      COUNT(*)::int AS count
    FROM rejected_signals
    WHERE ts >= $1
  `;
  const params: any[] = [sinceTs];

  if (options?.symbol) {
    query += ` AND symbol = $2`;
    params.push(options.symbol.toUpperCase().trim());
  }

  query += `
    GROUP BY day, reason
    ORDER BY day DESC, count DESC;
  `;

  const res = await pool.query<{ day: string; reason: string; count: number }>(query, params);

  const byDayAndReason: DailyReasonCount[] = res.rows.map((r) => ({
    day: r.day,
    reason: r.reason,
    count: Number(r.count),
  }));

  const dailyTotals: Record<string, number> = {};
  const reasonTotals: Record<string, number> = {};
  let totalRejections = 0;

  for (const row of byDayAndReason) {
    dailyTotals[row.day] = (dailyTotals[row.day] || 0) + row.count;
    reasonTotals[row.reason] = (reasonTotals[row.reason] || 0) + row.count;
    totalRejections += row.count;
  }

  return {
    totalRejections,
    byDayAndReason,
    dailyTotals,
    reasonTotals,
  };
}

async function main() {
  console.log('===============================================================');
  console.log('ALPHA RADAR — REJECTED SIGNALS AUDIT REPORT');
  console.log('===============================================================');

  const args = process.argv.slice(2);
  const symbolArg = args.find((a) => a.startsWith('--symbol='))?.split('=')[1];
  const daysArg = parseInt(args.find((a) => a.startsWith('--days='))?.split('=')[1] || '30', 10);

  try {
    const report = await generateRejectionsReport({
      sinceDays: daysArg,
      symbol: symbolArg,
    });

    if (report.totalRejections === 0) {
      console.log('No rejected signal records found in the specified window (or table not yet created).');
      console.log('===============================================================');
      process.exit(0);
    }

    console.log(`Window: Last ${daysArg} days${symbolArg ? ` | Symbol: ${symbolArg}` : ''}`);
    console.log(`Total Rejections Recorded: ${report.totalRejections}`);
    console.log('---------------------------------------------------------------');
    console.log(
      'Date (UTC)'.padEnd(12) +
      ' | ' +
      'Rejection Reason'.padEnd(30) +
      ' | ' +
      'Count'.padStart(8)
    );
    console.log('---------------------------------------------------------------');

    let currentDay = '';
    for (const row of report.byDayAndReason) {
      const dayLabel = row.day === currentDay ? ' '.repeat(10) : row.day;
      currentDay = row.day;
      console.log(
        dayLabel.padEnd(12) +
        ' | ' +
        row.reason.padEnd(30) +
        ' | ' +
        String(row.count).padStart(8)
      );
    }

    console.log('---------------------------------------------------------------');
    console.log('SUMMARY BY REASON (ALL DAYS):');
    for (const [reason, count] of Object.entries(report.reasonTotals).sort((a, b) => b[1] - a[1])) {
      const pct = ((count / report.totalRejections) * 100).toFixed(1);
      console.log(`  • ${reason.padEnd(30)}: ${String(count).padStart(6)} (${pct}%)`);
    }

    console.log('---------------------------------------------------------------');
    console.log('DAILY TOTALS:');
    for (const [day, count] of Object.entries(report.dailyTotals)) {
      console.log(`  • ${day}: ${count} rejections`);
    }
    console.log('===============================================================');
  } catch (error: any) {
    console.error('Failed to generate rejections report:', error.message || error);
    process.exit(1);
  } finally {
    const pool = createPool();
    await pool.end().catch(() => {});
  }
}

if (process.argv[1] && process.argv[1].endsWith('report_rejected_signals.ts')) {
  main();
}
