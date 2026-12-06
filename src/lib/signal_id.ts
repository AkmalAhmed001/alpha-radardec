export const TIMEFRAME_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 3 * 60_000,
  '5m': 5 * 60_000,
  '15m': 15 * 60_000,
  '30m': 30 * 60_000,
  '1h': 60 * 60_000,
  '2h': 2 * 60 * 60_000,
  '4h': 4 * 60 * 60_000,
  '1d': 24 * 60 * 60_000,
};

const STRATEGY_CANONICAL_MAP: Record<string, string> = {
  'v7': 'v7.0-adaptive-mtf-scanner',
  'v7-mtf': 'v7.0-adaptive-mtf-scanner',
  'v7.0-adaptive-mtf-scanner': 'v7.0-adaptive-mtf-scanner',
  'alpha radar v7.0 adaptive momentum engine': 'v7.0-adaptive-mtf-scanner',
  'squeeze': 'squeeze-breakout-v1',
  'squeeze-breakout-v1': 'squeeze-breakout-v1',
  'alpha radar squeeze breakout': 'squeeze-breakout-v1',
  'funding': 'funding-squeeze-v1',
  'funding-squeeze-v1': 'funding-squeeze-v1',
  'alpha radar funding squeeze': 'funding-squeeze-v1',
  'am60': 'alpha-mean-v6',
  'alpha mean': 'alpha-mean-v6',
  'alpha-mean-v6': 'alpha-mean-v6',
  'pump-rejection': 'alpha-mean-v6',
};

export function normalizeSymbol(symbol: string): string {
  return String(symbol || '').trim().toUpperCase();
}

export function normalizeStrategyId(strategy: string): string {
  const cleaned = String(strategy || '').trim().toLowerCase();
  if (STRATEGY_CANONICAL_MAP[cleaned]) {
    return STRATEGY_CANONICAL_MAP[cleaned];
  }
  return cleaned.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'default';
}

export function normalizeTimeframe(timeframe: string): string {
  return String(timeframe || '15m').trim().toLowerCase();
}

export function getTimeframeIntervalMs(timeframe: string): number {
  const tf = normalizeTimeframe(timeframe);
  return TIMEFRAME_MS[tf] ?? 15 * 60_000;
}

export function getBarCloseTime(candleOpenTimeMs: number, intervalMs: number): number {
  return candleOpenTimeMs + intervalMs;
}

export function buildDeterministicSignalId(
  symbol: string,
  strategy: string,
  timeframe: string,
  barCloseTime: number
): string {
  const sym = normalizeSymbol(symbol);
  const strat = normalizeStrategyId(strategy);
  const tf = normalizeTimeframe(timeframe);
  return `${sym}-${strat}-${tf}-${barCloseTime}`;
}
