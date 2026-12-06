import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Kline, Ticker } from '../../types';
import { evaluatePumpRejection, getOIFundingGateData } from './pump_rejection';

function buildShortClimaxKlines(): Kline[] {
  const start = Date.UTC(2026, 11, 5, 2, 0, 0);
  const klines: Kline[] = [];
  for (let i = 0; i < 26; i++) {
    const base = 100 + (i % 2 === 0 ? 0.05 : -0.05);
    klines.push({
      time: start + i * 15 * 60_000,
      open: base,
      high: base + 0.2,
      low: base - 0.2,
      close: base,
      volume: 1000,
    });
  }
  klines.push({
    time: start + 26 * 15 * 60_000,
    open: 100,
    high: 109,
    low: 99.8,
    close: 108,
    volume: 1500,
  });
  klines.push({
    time: start + 27 * 15 * 60_000,
    open: 108,
    high: 119,
    low: 107.5,
    close: 118,
    volume: 1500,
  });
  // Climax bar (prevK): massive volume spike
  klines.push({
    time: start + 28 * 15 * 60_000,
    open: 118,
    high: 132,
    low: 117,
    close: 128,
    volume: 10000,
  });
  // Shooting-star rejection bar (lastK): upperWick >= 2*body, lower high, declining volume, weak close
  klines.push({
    time: start + 29 * 15 * 60_000,
    open: 124.2,
    high: 131.5,
    low: 123.5,
    close: 124.0,
    volume: 3000,
  });
  return klines;
}

function buildLongCapitulationKlines(): Kline[] {
  const start = Date.UTC(2026, 11, 5, 2, 0, 0);
  const klines: Kline[] = [];
  for (let i = 0; i < 26; i++) {
    const base = 100 + (i % 2 === 0 ? 0.05 : -0.05);
    klines.push({
      time: start + i * 15 * 60_000,
      open: base,
      high: base + 0.2,
      low: base - 0.2,
      close: base,
      volume: 1000,
    });
  }
  klines.push({
    time: start + 26 * 15 * 60_000,
    open: 100,
    high: 100.2,
    low: 89.5,
    close: 90,
    volume: 1500,
  });
  klines.push({
    time: start + 27 * 15 * 60_000,
    open: 90,
    high: 90.5,
    low: 79.5,
    close: 80,
    volume: 1500,
  });
  // Capitulation climax bar (prevK)
  klines.push({
    time: start + 28 * 15 * 60_000,
    open: 80,
    high: 81,
    low: 64,
    close: 68,
    volume: 10000,
  });
  // Hammer reversal bar (lastK)
  klines.push({
    time: start + 29 * 15 * 60_000,
    open: 71.8,
    high: 72.5,
    low: 64.5,
    close: 72.0,
    volume: 3000,
  });
  return klines;
}

function makePumpTicker(symbol: string, price: number, priceChangePercent: number): Ticker {
  return {
    symbol,
    price,
    priceChangePercent,
    quoteVolume: 25_000_000, // well above MIN_QUOTE_VOLUME = 5,000,000
    volume: 25_000_000 / price,
  };
}

async function warmOIFundingCache(symbols: string[]): Promise<void> {
  vi.spyOn(axios, 'get').mockImplementation(async (url: string, config?: any) => {
    if (url.includes('/futures/data/openInterestHist')) {
      return {
        headers: {},
        data: [
          { sumOpenInterest: '1000', sumOpenInterestValue: '100000' },
          { sumOpenInterest: '950', sumOpenInterestValue: '95000' }, // declining OI (< 0.05) -> exhaustion allowed
        ],
      } as any;
    }
    if (url.includes('/fapi/v1/premiumIndex')) {
      return {
        headers: {},
        data: symbols.map((sym) => ({
          symbol: sym,
          lastFundingRate: '0.0001',
          markPrice: '100',
          indexPrice: '100',
          nextFundingTime: Date.now() + 3600_000,
        })),
      } as any;
    }
    throw new Error(`Unexpected mocked axios URL: ${url} ${JSON.stringify(config)}`);
  });

  for (const sym of symbols) {
    getOIFundingGateData(sym);
  }
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (symbols.every((sym) => !getOIFundingGateData(sym).stale)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe('Pump Rejection (Alpha Mean v6.0) — 60% 24h Minimum Price Change Boundary Tests', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects 39.99%, 40.00%, and 59.99% 24h moves while accepting >= 60.00% (60.00%, 60.01%, 75.00%)', async () => {
    const sym = 'PUMPBOUNDUSDT';
    await warmOIFundingCache([sym]);
    const klines = buildShortClimaxKlines();

    // Below 60% MUST reject
    expect(evaluatePumpRejection(sym, klines, makePumpTicker(sym, 124, 39.99))).toBeNull();
    expect(evaluatePumpRejection(sym, klines, makePumpTicker(sym, 124, 40.0))).toBeNull();
    expect(evaluatePumpRejection(sym, klines, makePumpTicker(sym, 124, 59.99))).toBeNull();

    // At and above 60% MUST produce SHORT signal with unchanged scoring & SL/TP optimizer
    const sig60 = evaluatePumpRejection(sym, klines, makePumpTicker(sym, 124, 60.0));
    expect(sig60).not.toBeNull();
    expect(sig60!.type).toBe('SHORT');
    expect(sig60!.strategy).toBe('alpha-mean-v6');
    expect(sig60!.score).toBeGreaterThanOrEqual(70);
    expect(sig60!.risk!.stop_loss).toBeGreaterThan(sig60!.price);
    expect(sig60!.risk!.tp1).toBeLessThan(sig60!.price);
    expect(sig60!.risk!.tp2).toBeLessThan(sig60!.risk!.tp1);

    const sig6001 = evaluatePumpRejection(sym, klines, makePumpTicker(sym, 124, 60.01));
    expect(sig6001).not.toBeNull();
    expect(sig6001!.type).toBe('SHORT');

    const sig75 = evaluatePumpRejection(sym, klines, makePumpTicker(sym, 124, 75.0));
    expect(sig75).not.toBeNull();
    expect(sig75!.type).toBe('SHORT');
    expect(sig75!.score).toBe(sig60!.score);
  });

  it('applies 60% symmetric threshold to negative capitulation moves (-59.99% rejected; -60.00% & -75.00% LONG accepted)', async () => {
    const sym = 'DUMPBONDUSDT';
    await warmOIFundingCache([sym]);
    const klines = buildLongCapitulationKlines();

    expect(evaluatePumpRejection(sym, klines, makePumpTicker(sym, 72, -59.99))).toBeNull();

    const sigNeg60 = evaluatePumpRejection(sym, klines, makePumpTicker(sym, 72, -60.0));
    expect(sigNeg60).not.toBeNull();
    expect(sigNeg60!.type).toBe('LONG');
    expect(sigNeg60!.risk!.stop_loss).toBeLessThan(sigNeg60!.price);
    expect(sigNeg60!.risk!.tp1).toBeGreaterThan(sigNeg60!.price);

    const sigNeg75 = evaluatePumpRejection(sym, klines, makePumpTicker(sym, 72, -75.0));
    expect(sigNeg75).not.toBeNull();
    expect(sigNeg75!.type).toBe('LONG');
  });

  it('keeps Top 5 leaderboard restriction disabled (rank: 99 passes) and retains cold-cache OI fail-closed safety', async () => {
    const warmedSym = 'NONTOP5USDT';
    await warmOIFundingCache([warmedSym]);
    const klines = buildShortClimaxKlines();

    const nonTop5Signal = evaluatePumpRejection(
      warmedSym,
      klines,
      makePumpTicker(warmedSym, 124, 65.0),
      undefined,
      { rank: 99 }
    );
    expect(nonTop5Signal).not.toBeNull();
    expect(nonTop5Signal!.type).toBe('SHORT');

    // Cold symbol whose OI/funding cache is unpopulated must still fail closed (return null)
    vi.spyOn(axios, 'get').mockRejectedValue(new Error('Network unavailable'));
    const coldSym = 'COLDFAILCLOSEDUSDT';
    expect(
      evaluatePumpRejection(coldSym, klines, makePumpTicker(coldSym, 124, 80.0))
    ).toBeNull();
  });
});
