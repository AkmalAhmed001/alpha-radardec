#!/usr/bin/env node
/**
 * Alpha Radar — AWS CloudWatch Log Analyzer
 *
 * Parses exported AWS CloudWatch log archives (.log TSV/text or .json from
 * `aws logs filter-log-events`) and produces a structured Markdown health,
 * error, scanner performance, and trading-engine diagnostics report.
 *
 * Usage:
 *   node scripts/analyze-aws-logs.mjs <log-file-or-archive-dir> [--out report.md]
 */

import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const args = argv.slice(2);
  let target = '';
  let outPath = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outPath = args[++i];
    } else if (!args[i].startsWith('--') && !target) {
      target = args[i];
    }
  }
  return { target, outPath };
}

function collectInputFiles(targetPath) {
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) {
    return [targetPath];
  }
  const entries = fs.readdirSync(targetPath).sort();
  const logFiles = entries
    .filter((f) => f.endsWith('.log') || f.endsWith('.txt'))
    .map((f) => path.join(targetPath, f));
  if (logFiles.length > 0) return logFiles;
  return entries
    .filter((f) => f.endsWith('.json') && f.includes('log'))
    .map((f) => path.join(targetPath, f));
}

function parseEventsFromFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const trimmed = content.trim();
  if (!trimmed) return [];

  if (filePath.endsWith('.json') && trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    const events = Array.isArray(parsed.events) ? parsed.events : [];
    return events.map((ev) => ({
      timestamp: typeof ev.timestamp === 'number' ? new Date(ev.timestamp).toISOString() : '',
      stream: ev.logStreamName || path.basename(filePath),
      message: String(ev.message || '').replace(/\r?\n$/, ''),
      source: path.basename(filePath),
    }));
  }

  return trimmed.split(/\r?\n/).map((line) => {
    const parts = line.split('\t');
    if (parts.length >= 3 && /^\d{4}-\d{2}-\d{2}T/.test(parts[0])) {
      return {
        timestamp: parts[0],
        stream: parts[1],
        message: parts.slice(2).join('\t'),
        source: path.basename(filePath),
      };
    }
    const isoMatch = line.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+(.*)$/);
    if (isoMatch) {
      return {
        timestamp: isoMatch[1],
        stream: path.basename(filePath),
        message: isoMatch[2],
        source: path.basename(filePath),
      };
    }
    return {
      timestamp: '',
      stream: path.basename(filePath),
      message: line,
      source: path.basename(filePath),
    };
  });
}

function normalizeErrorSignature(message) {
  return message
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, '<TS>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<HEX>')
    .replace(/\b\d+(?:\.\d+)?\b/g, '<N>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140);
}

export function analyzeLogEvents(events) {
  const streams = new Set();
  const timestamps = [];
  const scanCycles = [];
  const errorCounts = new Map();
  const errorSamples = new Map();
  const warningCounts = new Map();

  let bootCount = 0;
  let shutdownCount = 0;
  let fatalCount = 0;
  let dbErrorCount = 0;
  let authWarnCount = 0;
  let binanceErrorCount = 0;
  let paperErrorCount = 0;
  let paperActivityCount = 0;

  const scanRegex =
    /\[SCANNER\] Cycle complete:\s*symbols=(\d+),\s*liquid=(\d+),\s*evaluated=(\d+),\s*signals=(\d+),\s*skipped=(\d+),\s*duration=([\d.]+)s/i;

  for (const ev of events) {
    if (ev.stream) streams.add(ev.stream);
    if (ev.timestamp) timestamps.push(ev.timestamp);
    const msg = ev.message || '';

    if (/Server running on port/i.test(msg)) {
      bootCount++;
    }
    if (/\[SHUTDOWN\]|SIGTERM|SIGINT/i.test(msg)) {
      shutdownCount++;
    }
    if (/\[BOOT\] Fatal|UnhandledPromiseRejection|uncaughtException|ENOMEM|JavaScript heap out of memory/i.test(msg)) {
      fatalCount++;
    }

    const scanMatch = msg.match(scanRegex);
    if (scanMatch) {
      scanCycles.push({
        symbols: Number(scanMatch[1]),
        liquid: Number(scanMatch[2]),
        evaluated: Number(scanMatch[3]),
        signals: Number(scanMatch[4]),
        skipped: Number(scanMatch[5]),
        durationSec: Number(scanMatch[6]),
      });
    }

    if (/\[PAPER\]/i.test(msg)) {
      if (/fail|error/i.test(msg)) paperErrorCount++;
      else paperActivityCount++;
    }

    if (/\[AUTH\]|verifyIdToken/i.test(msg) && /warn|error|skipped|invalid/i.test(msg)) {
      authWarnCount++;
    }

    if (/ECONNREFUSED|PostgreSQL|relation .* does not exist|password authentication failed|SSL|terminating connection|SQL pool|\[DB\]/i.test(msg) && /error|fail|refused|fatal|denied|warn/i.test(msg)) {
      dbErrorCount++;
    }

    if (/binance|fapi|429|418|rate limit|ETIMEDOUT|ECONNRESET/i.test(msg) && /error|fail|429|418|timeout|reset/i.test(msg)) {
      binanceErrorCount++;
    }

    const isError = /\b(ERROR|FATAL|Exception)\b|failed:|failure:/i.test(msg);
    const isWarn = !isError && /\bWARN\b|\[AUTH\].*skipped|Could not/i.test(msg);

    if (isError) {
      const sig = normalizeErrorSignature(msg);
      errorCounts.set(sig, (errorCounts.get(sig) || 0) + 1);
      if (!errorSamples.has(sig)) errorSamples.set(sig, msg.slice(0, 220));
    } else if (isWarn) {
      const sig = normalizeErrorSignature(msg);
      warningCounts.set(sig, (warningCounts.get(sig) || 0) + 1);
    }
  }

  timestamps.sort();
  const durations = scanCycles.map((c) => c.durationSec).sort((a, b) => a - b);
  const avgDuration =
    durations.length > 0 ? durations.reduce((a, b) => a + b, 0) / durations.length : 0;
  const p95Duration =
    durations.length > 0 ? durations[Math.min(durations.length - 1, Math.floor(durations.length * 0.95))] : 0;
  const maxDuration = durations.length > 0 ? durations[durations.length - 1] : 0;
  const totalSignals = scanCycles.reduce((s, c) => s + c.signals, 0);
  const totalSkipped = scanCycles.reduce((s, c) => s + c.skipped, 0);
  const avgEvaluated =
    scanCycles.length > 0
      ? scanCycles.reduce((s, c) => s + c.evaluated, 0) / scanCycles.length
      : 0;

  const topErrors = Array.from(errorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 15)
    .map(([signature, count]) => ({
      signature,
      count,
      sample: errorSamples.get(signature) || signature,
    }));

  const topWarnings = Array.from(warningCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([signature, count]) => ({ signature, count }));

  return {
    totalEvents: events.length,
    streamCount: streams.size,
    firstTimestamp: timestamps[0] || 'N/A',
    lastTimestamp: timestamps[timestamps.length - 1] || 'N/A',
    bootCount,
    shutdownCount,
    fatalCount,
    dbErrorCount,
    authWarnCount,
    binanceErrorCount,
    paperErrorCount,
    paperActivityCount,
    scanStats: {
      cycleCount: scanCycles.length,
      avgDurationSec: Number(avgDuration.toFixed(2)),
      p95DurationSec: Number(p95Duration.toFixed(2)),
      maxDurationSec: Number(maxDuration.toFixed(2)),
      avgEvaluated: Number(avgEvaluated.toFixed(1)),
      totalSignals,
      totalSkipped,
    },
    totalErrors: Array.from(errorCounts.values()).reduce((a, b) => a + b, 0),
    totalWarnings: Array.from(warningCounts.values()).reduce((a, b) => a + b, 0),
    topErrors,
    topWarnings,
  };
}

export function renderMarkdownReport(summary, sourceLabel) {
  const findings = [];
  if (summary.fatalCount > 0) {
    findings.push(`- **CRITICAL**: Detected ${summary.fatalCount} fatal boot/runtime crash event(s). Inspect top errors before cutover.`);
  }
  if (summary.dbErrorCount > 0) {
    findings.push(`- **HIGH**: Detected ${summary.dbErrorCount} PostgreSQL/DB error(s). Verify RDS env vars (\`DB_HOST\`, \`DATABASE_SSL\`, \`RDS_CA_BUNDLE\`) and schema bootstrap.`);
  }
  if (summary.binanceErrorCount > 0) {
    findings.push(`- **MEDIUM**: Detected ${summary.binanceErrorCount} Binance/network error(s). Check rate limits or regional latency in \`ap-southeast-2\`.`);
  }
  if (summary.scanStats.maxDurationSec > 55) {
    findings.push(`- **MEDIUM**: Max scan cycle duration (${summary.scanStats.maxDurationSec}s) approached/exceeded the 60s scan interval.`);
  }
  if (findings.length === 0) {
    findings.push('- No critical crash, database, or scan-overrun anomalies detected in the archived logs.');
  }

  const lines = [
    '# AWS Alpha Radar — CloudWatch Log Analysis Report',
    '',
    `- **Source**: \`${sourceLabel}\``,
    `- **Time Window (UTC)**: \`${summary.firstTimestamp}\` → \`${summary.lastTimestamp}\``,
    `- **Total Log Events**: ${summary.totalEvents} across ${summary.streamCount} log stream(s)`,
    '',
    '## Health & Reliability Summary',
    '',
    '| Metric | Count |',
    '|---|---:|',
    `| Container starts / boots | ${summary.bootCount} |`,
    `| Graceful shutdowns | ${summary.shutdownCount} |`,
    `| Fatal crashes / OOM | ${summary.fatalCount} |`,
    `| Total error lines | ${summary.totalErrors} |`,
    `| Total warning lines | ${summary.totalWarnings} |`,
    `| PostgreSQL / DB errors | ${summary.dbErrorCount} |`,
    `| Firebase Auth warnings | ${summary.authWarnCount} |`,
    `| Binance / API network errors | ${summary.binanceErrorCount} |`,
    `| Paper monitor errors | ${summary.paperErrorCount} |`,
    '',
    '## Scanner Cycle Telemetry',
    '',
    '| Metric | Value |',
    '|---|---:|',
    `| Completed scan cycles | ${summary.scanStats.cycleCount} |`,
    `| Avg cycle duration | ${summary.scanStats.avgDurationSec}s |`,
    `| P95 cycle duration | ${summary.scanStats.p95DurationSec}s |`,
    `| Max cycle duration | ${summary.scanStats.maxDurationSec}s |`,
    `| Avg symbols evaluated / cycle | ${summary.scanStats.avgEvaluated} |`,
    `| Total signals emitted | ${summary.scanStats.totalSignals} |`,
    `| Total skipped / errored symbol fetches | ${summary.scanStats.totalSkipped} |`,
    '',
    '## Key Findings & Recommendations',
    '',
    ...findings,
    '',
  ];

  if (summary.topErrors.length > 0) {
    lines.push('## Top Error Signatures', '', '| Count | Sample |', '|---:|---|');
    for (const item of summary.topErrors) {
      lines.push(`| ${item.count} | \`${item.sample.replace(/`/g, "'").replace(/\|/g, '\\|')}\` |`);
    }
    lines.push('');
  }

  if (summary.topWarnings.length > 0) {
    lines.push('## Top Warning Signatures', '', '| Count | Pattern |', '|---:|---|');
    for (const item of summary.topWarnings) {
      lines.push(`| ${item.count} | \`${item.signature.replace(/`/g, "'").replace(/\|/g, '\\|')}\` |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isCli) {
  const { target, outPath } = parseArgs(process.argv);
  if (!target) {
    console.error('Usage: node scripts/analyze-aws-logs.mjs <log-file-or-archive-dir> [--out report.md]');
    process.exit(1);
  }
  const files = collectInputFiles(target);
  const allEvents = files.flatMap(parseEventsFromFile);
  const summary = analyzeLogEvents(allEvents);
  const markdown = renderMarkdownReport(summary, target);

  if (outPath) {
    fs.writeFileSync(outPath, markdown, 'utf8');
    console.log(`Log analysis report written to ${outPath}`);
  }
  console.log('\n' + markdown);
}
