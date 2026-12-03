import { readFileSync } from 'node:fs';

const server = readFileSync('server.ts', 'utf8');
const forbidden = [
  ['execution engine import', /from\s+['"][^'"]*\/executor['"]/],
  ['live order submission', /\bexecuteLiveTrade\s*\(/],
  ['signal execution', /\bexecuteSignal\s*\(/],
  ['live position fetching', /\bfetchLivePositions\s*\(/],
  ['live position closing', /\bforceClosePosition\s*\(/],
  ['protection order placement', /\bensureProtectionOrders\s*\(/],
  ['bulk live-position closure', /\bcloseAllLivePositions\s*\(/],
  ['open-order polling', /\bfetchAllOpenOrders\s*\(/],
  ['exchange order creation', /\b(placeOrder|submitOrder|createOrder)\s*\(/]
];

const violations = forbidden
  .filter(([, pattern]) => pattern.test(server))
  .map(([label]) => label);

const required = [
  ['V7.0 evaluator', /evaluateAlphaRadarV7\s*\(/],
  ['Mean reversal evaluator', /evaluatePumpRejection\s*\(/],
  ['Funding squeeze evaluator', /evaluateFundingSqueeze\s*\(/],
  ['60-second scan interval', /SCAN_INTERVAL_MS\s*=\s*60_000/],
  ['200 candles per timeframe', /REQUIRED_CANDLES\s*=\s*200/],
  ['scanner-only hard lock', /const\s+SCANNER_ONLY\s*=\s*true/]
];

const missing = required
  .filter(([, pattern]) => !pattern.test(server))
  .map(([label]) => label);

if (violations.length || missing.length) {
  if (violations.length) console.error('Forbidden runtime paths: ' + violations.join(', '));
  if (missing.length) console.error('Required scanner invariants missing: ' + missing.join(', '));
  process.exit(1);
}

console.log('Scanner-only static guard passed: no live execution path in server.ts.');
