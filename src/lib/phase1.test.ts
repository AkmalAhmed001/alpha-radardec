import fs from 'node:fs';
import path from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildPhase1Config,
  classifySymbolLiquidity,
  computeConfigHash,
  PHASE1_CONFIG,
} from '../config/phase1';
import {
  buildDeterministicSignalId,
  getBarCloseTime,
  getTimeframeIntervalMs,
  normalizeStrategyId,
  normalizeSymbol,
} from './signal_id';
import {
  computeFundingCost,
  computeTradeCostAccounting,
  findFundingAnomalies,
  getExpectedFundingSettlementTimestamps,
  inferFundingIntervalHours,
} from './costs';
import {
  evaluatePortfolioAdmission,
  RiskManager,
} from './risk/risk_manager';
import {
  _resetFundingInfoCacheForTests,
  fetchFundingIntervalHours,
  getFundingIntervalHoursFromInfo,
} from './binance';
import { getRiskDisplaySummary } from './risk/risk_display';
import { assertSafeTestDatabase } from './db_guard';
import { reconcileHistoricalRecords } from './reconciliation';
import { RECONCILE_READ_ONLY_SQL } from '../../scripts/reconcile_historical_trades';
import {
  applyRetroFundingBackfill,
  closePaperTradeManually,
  evaluateAndAdvancePaperTrade,
  evaluateEntryRealism,
  evaluateSymbolTradeEligibility,
  finalizeClosedTradeCosts,
  MAX_SIMILAR_TRADES_PER_SYMBOL,
  simulateTrade,
  STOP_OUT_COOLDOWN_MS,
} from './paper';
import {
  AdmissionTransactionDriver,
  buildRejectionDedupId,
  ClosureTransactionDriver,
  evaluateStrategyLossStreakPause,
  isPgUniqueViolation,
  runAtomicAdmissionWithDriver,
  runAtomicClosureWithDriver,
} from './persistence';
import {
  analyzeCompositeVciByStrategy,
  analyzeDrawdown,
  analyzeRawRvol,
  analyzeRMultiples,
  analyzeUtcConcentration,
  getNetAfterCostsPerformanceStats,
  getPerformanceStats,
  getSizeWeightedPerformanceStats,
  groupByVCI,
  patternAnalysis,
} from './analytics';
import { buildPaperTradesCsv, PAPER_CSV_LEGACY_HEADERS } from './csv';
import { evaluateAlphaRadarV7 } from './strategies/engine_v7_mtf';
import { evaluateSqueezeBreakout, resolveSqueezeMaxNaturalStopPct } from './strategies/engine_squeeze_breakout';
import { evaluateFundingSqueeze, resolveFundingMaxNaturalStopPct } from './strategies/engine_funding';
import { evaluatePumpRejection, shouldLogRejection } from './strategies/pump_rejection';
import type { Kline, Signal, Ticker } from '../types';

function makeSignal(overrides: Partial<Signal> = {}): Signal {
  return {
    id: overrides.id ?? 'BTCUSDT-v7.0-adaptive-mtf-scanner-15m-1700000900000',
    symbol: overrides.symbol ?? 'BTCUSDT',
    type: overrides.type ?? 'LONG',
    strategy: overrides.strategy ?? 'v7.0-adaptive-mtf-scanner',
    strategy_name: overrides.strategy_name ?? 'Alpha Radar V7.0 Adaptive Momentum Engine',
    phase: 'scanner',
    score: overrides.score ?? 88,
    price: overrides.price ?? 100,
    signal_reference_price: overrides.signal_reference_price ?? overrides.price ?? 100,
    timestamp: overrides.timestamp ?? 1_700_000_900_000,
    signal_timeframe: '15m',
    signal_bar_close_time: overrides.signal_bar_close_time ?? 1_700_000_900_000,
    vol_mult: overrides.vol_mult ?? 2.4,
    vci: overrides.vci ?? 84,
    indicators: {
      rsi: 40,
      bb_pos: 0.4,
      vwap_dist: -3,
      vol_mult: overrides.vol_mult ?? 2.4,
      candle_pct: 1.5,
      atr: 1.5,
      ...(overrides.indicators || {}),
    },
    risk: {
      stop_loss: 96,
      initial_stop_loss: 96,
      tp1: 105,
      tp2: 109,
      tp3: 114,
      ...(overrides.risk || {}),
    },
    reason: 'Unit test signal',
    risk_ok: true,
    ...overrides,
  };
}

function makeTicker(symbol: string, price: number, quoteVolume = 80_000_000): Ticker {
  return {
    symbol,
    price,
    priceChangePercent: 3.2,
    quoteVolume,
    volume: quoteVolume / price,
  };
}

function uptrendCandles(count: number, intervalMs: number): Kline[] {
  return Array.from({ length: count }, (_, index) => {
    const cycle = Math.floor(index / 11);
    const phase = index % 11;
    const swing = phase <= 5 ? phase * 0.2 : (10 - phase) * 0.2;
    const close = 100 + cycle * 1.5 + swing;
    return {
      time: Date.UTC(2026, 9, 28) + index * intervalMs,
      open: close - 0.03,
      high: close + 0.2,
      low: close - 0.2,
      close,
      volume: 1000,
    };
  });
}

function longPullbackCandles(): Kline[] {
  const count = 200;
  const closes = Array.from({ length: count }, (_, index) =>
    100 + index * 0.1 + Math.sin(index * 0.24) * 0.15
  );
  const offsets = [-2, -4.3, -6.6, -8.9, -11.2, -13.5, -15.8, -18.1, -17.2, -16.3, -15.4, -14.5, -13.6, -12.7];
  for (let i = 0; i < offsets.length; i++) closes[count - offsets.length + i] += offsets[i];
  return closes.map((close, index) => ({
    time: Date.UTC(2026, 9, 29, 23, 45) - (count - index - 1) * 15 * 60_000,
    open: close - 0.05,
    high: close + 0.2,
    low: close - 0.2,
    close,
    volume: index === count - 1 ? 5000 : 1000,
  }));
}

function squeezeLongBreakoutCandles(): Kline[] {
  const count = 200;
  const start = Date.UTC(2026, 9, 29, 23, 45) - (count - 1) * 15 * 60_000;
  return Array.from({ length: count }, (_, i) => {
    const t = start + i * 15 * 60_000;
    if (i < count - 20) {
      const close = 100 + Math.sin(i * 0.45) * 3.0;
      return { time: t, open: close - 0.2, high: close + 0.8, low: close - 0.8, close, volume: 1000 };
    }
    if (i < count - 1) {
      const close = 100.5 + Math.sin(i * 0.5) * 0.08;
      return { time: t, open: close - 0.02, high: close + 0.12, low: close - 0.12, close, volume: 800 };
    }
    return { time: t, open: 100.6, high: 102.6, low: 100.5, close: 102.4, volume: 4200 };
  });
}

describe('Phase 1 — 30 Comprehensive Verification Checks', () => {
  // Test 1
  it('[1] prevents concurrent twin-entry admissions on the same symbol atomically', async () => {
    const store: Signal[] = [];
    let lockChain = Promise.resolve();
    const acquireLock = () => {
      let release!: () => void;
      const next = new Promise<void>((res) => {
        release = res;
      });
      const wait = lockChain.then(() => release);
      lockChain = lockChain.then(() => next);
      return wait;
    };

    const runLockedAdmission = async (sig: Signal) => {
      const release = await acquireLock();
      try {
        const driver: AdmissionTransactionDriver = {
          acquireLock: async () => {},
          getOpenSignals: async () => [...store],
          getRecentClosedSignals: async () => [],
          insertActiveSignal: async (trade) => {
            if (store.some((s) => s.symbol === trade.symbol)) {
              const err: any = new Error('duplicate key');
              err.code = '23505';
              throw err;
            }
            store.push(trade);
          },
        };
        return await runAtomicAdmissionWithDriver(driver, () => simulateTrade(sig), sig);
      } finally {
        release();
      }
    };

    const sig1 = makeSignal({ id: 'SIG-A', symbol: 'SOLUSDT', strategy: 'v7.0-adaptive-mtf-scanner' });
    const sig2 = makeSignal({ id: 'SIG-B', symbol: 'SOLUSDT', strategy: 'squeeze-breakout-v1' });

    const [res1, res2] = await Promise.all([runLockedAdmission(sig1), runLockedAdmission(sig2)]);
    const admittedCount = [res1, res2].filter((r) => r.admitted).length;
    const rejectedCount = [res1, res2].filter((r) => !r.admitted).length;

    expect(admittedCount).toBe(1);
    expect(rejectedCount).toBe(1);
    expect(store).toHaveLength(1);
  });

  // Test 2
  it('[2] enforces MAX_SIMILAR_TRADES_PER_SYMBOL = 1 across strategies and directions', () => {
    expect(MAX_SIMILAR_TRADES_PER_SYMBOL).toBe(1);
    const open = [makeSignal({ id: 'OPEN-1', symbol: 'ETHUSDT', type: 'LONG', strategy: 'v7.0-adaptive-mtf-scanner' })];
    const eligDiffStrategyAndSide = evaluateSymbolTradeEligibility('ethusdt', open, [], new Map(), 1_700_000_000_000);
    expect(eligDiffStrategyAndSide.allowed).toBe(false);
    expect(eligDiffStrategyAndSide.reason).toBe('MAX_OPEN_PER_SYMBOL');
  });

  // Test 3
  it('[3] applies stop-out cooldown from actual SL closure timestamp (stricter 2h / 120m rule)', () => {
    expect(STOP_OUT_COOLDOWN_MS).toBe(120 * 60_000);
    const openedAt = 1_700_000_000_000;
    const closedAt = openedAt + 2 * 60 * 60_000; // held 2 hours before stopping out
    const closedSl = makeSignal({
      symbol: 'DOGEUSDT',
      opened_at: openedAt,
      closed_at: closedAt,
      outcome: 'SL',
      exit_reason: 'STOP_LOSS',
      final_pnl: -3.2,
    });

    const at60m = evaluateSymbolTradeEligibility('DOGEUSDT', [], [closedSl], new Map(), closedAt + 60 * 60_000);
    expect(at60m.allowed).toBe(false);
    expect(at60m.reason).toBe('STOP_OUT_COOLDOWN');

    const at121m = evaluateSymbolTradeEligibility('DOGEUSDT', [], [closedSl], new Map(), closedAt + 121 * 60_000);
    expect(at121m.allowed).toBe(true);
  });

  // Test 4
  it('[4] triggers 120m cooldown on net loss, STOP_LOSS, or MANUAL_CLOSE, and skips cooldown on net-positive TP/BE', () => {
    const closedAt = 1_700_010_000_000;
    const now = closedAt + 5 * 60_000;

    // 1. Profitable TP/trailing/BE -> NO cooldown
    const closedTp = makeSignal({
      symbol: 'AVAXUSDT',
      closed_at: closedAt,
      outcome: 'TP',
      exit_reason: 'TRAILING_TP',
      final_pnl: 2.1,
      final_pnl_net_pct: 1.95,
    });
    const closedBe = makeSignal({
      symbol: 'LINKUSDT',
      closed_at: closedAt,
      outcome: 'TP',
      exit_reason: 'BREAKEVEN_SL',
      final_pnl: 0.25,
      final_pnl_net_pct: 0.12,
    });
    expect(evaluateSymbolTradeEligibility('AVAXUSDT', [], [closedTp], new Map(), now).allowed).toBe(true);
    expect(evaluateSymbolTradeEligibility('LINKUSDT', [], [closedBe], new Map(), now).allowed).toBe(true);

    // 2. MANUAL_CLOSE (even when profitable) -> triggers 120m cooldown from closed_at
    const closedManualWin = makeSignal({
      symbol: 'XRPUSDT',
      closed_at: closedAt,
      outcome: 'MANUAL',
      exit_reason: 'MANUAL_CLOSE',
      final_pnl: 1.4,
      final_pnl_net_pct: 1.28,
    });
    const manualWithin120m = evaluateSymbolTradeEligibility('XRPUSDT', [], [closedManualWin], new Map(), now);
    expect(manualWithin120m.allowed).toBe(false);
    expect(manualWithin120m.reason).toBe('STOP_OUT_COOLDOWN');
    expect(manualWithin120m.freezeUntil).toBe(closedAt + STOP_OUT_COOLDOWN_MS);
    expect(
      evaluateSymbolTradeEligibility('XRPUSDT', [], [closedManualWin], new Map(), closedAt + 121 * 60_000).allowed
    ).toBe(true);

    // 3. Net loss without STOP_LOSS exit_reason (e.g. TIME_STOP with net loss or cost-flipped net < 0) -> triggers 120m cooldown
    const timeStopNetLoss = makeSignal({
      symbol: 'BNBUSDT',
      closed_at: closedAt,
      outcome: 'EXPIRED',
      exit_reason: 'TIME_STOP',
      final_pnl: 0.05,
      gross_pnl_pct: 0.05,
      fees_pct: 0.1,
      slippage_pct: 0.04,
      final_pnl_net_pct: -0.09,
    });
    const netLossEligibility = evaluateSymbolTradeEligibility('BNBUSDT', [], [timeStopNetLoss], new Map(), now);
    expect(netLossEligibility.allowed).toBe(false);
    expect(netLossEligibility.reason).toBe('STOP_OUT_COOLDOWN');
  });

  // Test 5
  it('[5] handles PostgreSQL 23505 unique constraint violation gracefully as duplicate rejection', async () => {
    expect(isPgUniqueViolation({ code: '23505' })).toBe(true);
    expect(isPgUniqueViolation({ cause: { code: '23505' } })).toBe(true);

    const driver: AdmissionTransactionDriver = {
      acquireLock: async () => {},
      getOpenSignals: async () => [],
      getRecentClosedSignals: async () => [],
      insertActiveSignal: async () => {
        const pgErr: any = new Error('duplicate key value violates unique constraint "active_signals_open_symbol_uniq"');
        pgErr.code = '23505';
        throw pgErr;
      },
    };

    const sig = makeSignal({ symbol: 'ADAUSDT' });
    const res = await runAtomicAdmissionWithDriver(driver, () => simulateTrade(sig), sig);
    expect(res.admitted).toBe(false);
    expect(res.reason).toBe('DUPLICATE_OPEN_SYMBOL');
  });

  // Test 6
  it('[6] deduplicates rejected signal IDs across retries so duplicate rejections cannot spam DB', () => {
    const id1 = buildRejectionDedupId({
      ts: 1_700_000_000_000,
      symbol: 'btcusdt',
      strategy: 'V7',
      side: 'long',
      barCloseTime: 1_700_000_900_000,
      reason: 'MAX_OPEN_PER_SYMBOL',
    });
    const id2 = buildRejectionDedupId({
      ts: 1_700_000_060_000, // 60s later scan retry on same bar
      symbol: 'BTCUSDT',
      strategy: 'v7.0-adaptive-mtf-scanner',
      side: 'LONG',
      barCloseTime: 1_700_000_900_000,
      reason: 'max_open_per_symbol',
    });
    const idDiffReason = buildRejectionDedupId({
      ts: 1_700_000_060_000,
      symbol: 'BTCUSDT',
      strategy: 'v7.0-adaptive-mtf-scanner',
      side: 'LONG',
      barCloseTime: 1_700_000_900_000,
      reason: 'ADVERSE_ENTRY_DRIFT',
    });

    expect(id1).toBe(id2);
    expect(id1).not.toBe(idDiffReason);
  });

  // Test 7
  it('[7] produces identical deterministic barCloseTime IDs and timestamps across retries', () => {
    const entry = longPullbackCandles();
    const conf = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);
    const tkr = makeTicker('TESTUSDT', 100);
    const expectedClose = getBarCloseTime(entry.at(-1)!.time, getTimeframeIntervalMs('15m'));

    const run1 = evaluateAlphaRadarV7('testusdt', entry, conf, macro, tkr);
    const run2 = evaluateAlphaRadarV7('TESTUSDT', entry, conf, macro, tkr);
    expect(run1.signal!.id).toBe(run2.signal!.id);
    expect(run1.signal!.timestamp).toBe(expectedClose);
    expect(run1.signal!.id).toBe(`TESTUSDT-v7.0-adaptive-mtf-scanner-15m-${expectedClose}`);
  });

  // Test 8
  it('[8] avoids timeframe collisions and normalizes symbols & strategy aliases consistently', () => {
    const barClose = 1_700_000_900_000;
    const id15m = buildDeterministicSignalId(' ethusdt ', 'V7', '15m', barClose);
    const id1h = buildDeterministicSignalId('ETHUSDT', 'v7.0-adaptive-mtf-scanner', '1h', barClose);
    expect(id15m).not.toBe(id1h);
    expect(normalizeSymbol(' solusdt ')).toBe('SOLUSDT');
    expect(normalizeStrategyId('Alpha Radar Squeeze Breakout')).toBe('squeeze-breakout-v1');
    expect(normalizeStrategyId('squeeze')).toBe('squeeze-breakout-v1');
  });

  // Test 9
  it('[9] enforces maxOpenPositions = 8 and records accurate admission snapshots', async () => {
    const openTrades = Array.from({ length: 8 }, (_, idx) =>
      makeSignal({
        id: `OPEN-${idx}`,
        symbol: `SYM${idx}USDT`,
        type: idx % 2 === 0 ? 'LONG' : 'SHORT',
        strategy: idx < 3 ? 'v7.0-adaptive-mtf-scanner' : idx < 6 ? 'squeeze-breakout-v1' : 'funding-squeeze-v1',
      })
    );

    const candidate9 = makeSignal({ id: 'CAND-9', symbol: 'NEWUSDT', type: 'LONG', strategy: 'alpha-mean-v6' });
    const rejected = evaluatePortfolioAdmission(openTrades, candidate9, PHASE1_CONFIG.portfolioRisk);
    expect(rejected.allowed).toBe(false);
    expect(rejected.reason).toBe('MAX_OPEN_POSITIONS');

    const acceptedDriver: AdmissionTransactionDriver = {
      acquireLock: async () => {},
      getOpenSignals: async () => openTrades.slice(0, 5), // 3 LONG, 2 SHORT
      getRecentClosedSignals: async () => [],
      insertActiveSignal: async () => {},
    };
    const candShort = makeSignal({ id: 'CAND-OK', symbol: 'OKUSDT', type: 'SHORT', strategy: 'funding-squeeze-v1' });
    const admitted = await runAtomicAdmissionWithDriver(
      acceptedDriver,
      (snap) => simulateTrade(candShort, 1_700_000_900_000, { admissionSnapshot: snap }),
      candShort
    );
    expect(admitted.admitted).toBe(true);
    expect(admitted.trade!.open_positions_at_entry).toBe(5);
    expect(admitted.trade!.same_direction_open_at_entry).toBe(2);
    expect(admitted.trade!.strategy_open_at_entry).toBe(0);
  });

  // Test 10
  it('[10] enforces maxSameDirection = 3 while still permitting the opposite direction', () => {
    const openLongs = [
      makeSignal({ symbol: 'AUSDT', type: 'LONG', strategy: 'v7.0-adaptive-mtf-scanner' }),
      makeSignal({ symbol: 'BUSDT', type: 'LONG', strategy: 'squeeze-breakout-v1' }),
      makeSignal({ symbol: 'CUSDT', type: 'LONG', strategy: 'funding-squeeze-v1' }),
    ];

    const rm = new RiskManager();
    const resLong = rm.evaluatePortfolioAdmission(
      openLongs,
      makeSignal({ symbol: 'DUSDT', type: 'LONG', strategy: 'alpha-mean-v6' }),
      PHASE1_CONFIG.portfolioRisk
    );
    expect(resLong.allowed).toBe(false);
    expect(resLong.reason).toBe('MAX_SAME_DIRECTION');

    const resShort = rm.evaluatePortfolioAdmission(
      openLongs,
      makeSignal({ symbol: 'DUSDT', type: 'SHORT', strategy: 'alpha-mean-v6' }),
      PHASE1_CONFIG.portfolioRisk
    );
    expect(resShort.allowed).toBe(true);
  });

  // Test 11
  it('[11] enforces maxPerStrategy = 4 independently of symbol and direction', () => {
    const open = [
      makeSignal({ symbol: 'AUSDT', type: 'LONG', strategy: 'v7.0-adaptive-mtf-scanner' }),
      makeSignal({ symbol: 'BUSDT', type: 'LONG', strategy: 'v7.0-adaptive-mtf-scanner' }),
      makeSignal({ symbol: 'CUSDT', type: 'SHORT', strategy: 'v7.0-adaptive-mtf-scanner' }),
      makeSignal({ symbol: 'DUSDT', type: 'SHORT', strategy: 'v7.0-adaptive-mtf-scanner' }),
    ];
    const blocked = evaluatePortfolioAdmission(
      open,
      makeSignal({ symbol: 'EUSDT', type: 'LONG', strategy: 'v7.0-adaptive-mtf-scanner' }),
      PHASE1_CONFIG.portfolioRisk
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe('MAX_PER_STRATEGY');

    const otherAllowed = evaluatePortfolioAdmission(
      open,
      makeSignal({ symbol: 'EUSDT', type: 'LONG', strategy: 'squeeze-breakout-v1' }),
      PHASE1_CONFIG.portfolioRisk
    );
    expect(otherAllowed.allowed).toBe(true);
  });

  // Test 12
  it('[12] opens simulated entries at live ticker price and records separate signal drift vs execution slippage', () => {
    const now = 1_700_000_901_000;
    const sig = makeSignal({ symbol: 'BTCUSDT', type: 'LONG', price: 100, risk: { stop_loss: 95, tp1: 106, tp2: 112 } });
    // +1% adverse drift (< 0.35 * 5 = 1.75)
    const liveTicker = makeTicker('BTCUSDT', 101.0, 120_000_000);
    const realism = evaluateEntryRealism(sig, liveTicker, now - 2_000, now);

    expect(realism.allowed).toBe(true);
    expect(realism.signalReferencePrice).toBe(100);
    expect(realism.entryPrice).toBe(101.0);
    expect(realism.entrySlippagePct).toBeCloseTo(1.0, 6);
    expect(realism.liquidityTier).toBe('LIQUID');
    expect(realism.estimatedExecutionSlippagePct).toBeCloseTo(0.02, 6); // 2 bps

    const opened = simulateTrade(sig, now, { entryRealism: realism as any });
    expect(opened.price).toBe(101.0);
    expect(opened.entry_price).toBe(101.0);
    expect(opened.signal_reference_price).toBe(100);
  });

  // Test 13
  it('[13] rejects unavailable, invalid, or stale tickers rather than falling back to last.close', () => {
    const now = 1_700_000_900_000;
    const sig = makeSignal({ price: 100 });

    expect(evaluateEntryRealism(sig, undefined, now, now).reason).toBe('TICKER_UNAVAILABLE');
    expect(evaluateEntryRealism(sig, makeTicker('BTCUSDT', 0), now, now).reason).toBe('TICKER_INVALID');
    expect(evaluateEntryRealism(sig, makeTicker('BTCUSDT', 100), now - 60_000, now).reason).toBe('TICKER_STALE');
  });

  // Test 14
  it('[14] rejects LONG entries exceeding 0.35 * initialRiskDist adverse move and permits favorable pulls', () => {
    const now = 1_700_000_900_000;
    const sig = makeSignal({ type: 'LONG', price: 100, risk: { stop_loss: 90, tp1: 115, tp2: 125 } }); // risk = 10 -> max drift = 3.5

    const rejected = evaluateEntryRealism(sig, makeTicker('BTCUSDT', 103.6), now, now);
    expect(rejected.allowed).toBe(false);
    expect(rejected.reason).toBe('ADVERSE_ENTRY_DRIFT');

    const favorable = evaluateEntryRealism(sig, makeTicker('BTCUSDT', 98.5), now, now);
    expect(favorable.allowed).toBe(true);
    expect(favorable.entrySlippagePct).toBeLessThan(0);
  });

  // Test 15
  it('[15] rejects SHORT entries exceeding 0.35 * initialRiskDist adverse move or breaching SL', () => {
    const now = 1_700_000_900_000;
    const sig = makeSignal({ type: 'SHORT', price: 100, risk: { stop_loss: 110, tp1: 85, tp2: 75 } }); // max drop = 3.5

    const rejectedDrift = evaluateEntryRealism(sig, makeTicker('BTCUSDT', 96.4), now, now);
    expect(rejectedDrift.allowed).toBe(false);
    expect(rejectedDrift.reason).toBe('ADVERSE_ENTRY_DRIFT');

    const rejectedSl = evaluateEntryRealism(sig, makeTicker('BTCUSDT', 110.2), now, now);
    expect(rejectedSl.allowed).toBe(false);
    expect(rejectedSl.reason).toBe('ADVERSE_STOP_BREACHED');
  });

  // Test 16
  it('[16] fills LONG stop-loss at min(stopPrice, observedPrice) on gap-through and records stop_slippage_pct', () => {
    const opened = simulateTrade(makeSignal({ type: 'LONG', price: 100, risk: { stop_loss: 96, tp1: 108, tp2: 112 } }), 1_700_000_000_000);
    const closed = evaluateAndAdvancePaperTrade(opened, 94.0, 1_700_000_060_000);

    expect(closed.status).toBe('CLOSED');
    expect(closed.outcome).toBe('SL');
    expect(closed.exitPrice).toBe(94.0);
    expect(closed.trade.stop_slippage_pct).toBeCloseTo(((96 - 94) / 96) * 100, 6);
    expect(closed.pnlPct).toBeCloseTo(-6.0, 6);
  });

  // Test 17
  it('[17] fills SHORT stop-loss at max(stopPrice, observedPrice) on gap-through and records stop_slippage_pct', () => {
    const opened = simulateTrade(makeSignal({ type: 'SHORT', price: 100, risk: { stop_loss: 104, tp1: 92, tp2: 88 } }), 1_700_000_000_000);
    const closed = evaluateAndAdvancePaperTrade(opened, 106.5, 1_700_000_060_000);

    expect(closed.status).toBe('CLOSED');
    expect(closed.outcome).toBe('SL');
    expect(closed.exitPrice).toBe(106.5);
    expect(closed.trade.stop_slippage_pct).toBeCloseTo(((106.5 - 104) / 104) * 100, 6);
    expect(closed.pnlPct).toBeCloseTo(-6.5, 6);
  });

  // Test 18
  it('[18] guarantees atomic single-winner closure so concurrent close cycles cannot double-close or double-deduct costs', async () => {
    const sig = simulateTrade(makeSignal({ id: 'TRADE-1' }), 1_700_000_000_000);
    const activeIds = new Set([sig.id]);
    const archived: Signal[] = [];
    const driver: ClosureTransactionDriver = {
      claimAndDeleteActiveSignal: async (id) => {
        if (!activeIds.has(id)) return false;
        activeIds.delete(id);
        return true;
      },
      insertClosedSignalIfAbsent: async (s) => {
        archived.push(s);
      },
    };

    const [c1, c2] = await Promise.all([
      runAtomicClosureWithDriver(driver, sig, 'SL', -4),
      runAtomicClosureWithDriver(driver, sig, 'SL', -4),
    ]);

    expect([c1, c2].filter((r) => r.closed)).toHaveLength(1);
    expect([c1, c2].filter((r) => r.alreadyClosed)).toHaveLength(1);
    expect(archived).toHaveLength(1);
  });

  // Test 19
  it('[19] preserves final_pnl and computes additive fees, liquidity-tier slippage, and final_pnl_net_pct without double-counting drift/gap', () => {
    const openedAt = Date.UTC(2026, 11, 3, 1, 0, 0);
    const closedAt = Date.UTC(2026, 11, 3, 5, 0, 0); // no 8h UTC boundary crossed

    // Liquid TP maker close: entry taker 5bps + maker TP 2bps = 7bps (0.07%); entry slip 2bps + exit 0bps = 2bps (0.02%)
    const resLiquidTp = computeTradeCostAccounting({
      side: 'LONG',
      openedAt,
      closedAt,
      initialQty: 1,
      liquidityTier: 'LIQUID',
      exitLegs: [{ timestamp: closedAt, qty: 1, pnlPct: 4.0, category: 'TP_MAKER' }],
      historicalFundingRates: [],
    });
    expect(resLiquidTp.fees_pct).toBeCloseTo(0.07, 6);
    expect(resLiquidTp.slippage_pct).toBeCloseTo(0.02, 6);
    expect(resLiquidTp.funding_pct).toBe(0);
    expect(resLiquidTp.funding_accounting_status).toBe('NO_SETTLEMENT');
    expect(resLiquidTp.final_pnl_net_pct).toBeCloseTo(4.0 - 0.07 - 0.02, 6);

    // Other-tier SL close WITH observed gap-through slippage (stop_slippage_pct > 0):
    // Observed gap-through is already embedded inside exit_price / gross_pnl_pct, so
    // modelled stop slippage (30bps) MUST NOT be double-counted; only entry slippage (8bps) applies.
    const closedGappedStop = makeSignal({
      opened_at: openedAt,
      closed_at: closedAt,
      liquidity_tier: 'OTHER',
      entry_slippage_pct: 0.45, // already embedded in entry_price -> MUST NOT be added again
      stop_slippage_pct: 1.2, // already embedded in exit_price -> suppresses modelled 0.30% stop slip
      final_pnl: -5.2,
      gross_pnl_pct: -5.2,
      outcome: 'SL',
      exit_reason: 'STOP_LOSS',
      initial_qty: 2,
    });
    const costedGapped = finalizeClosedTradeCosts(closedGappedStop, []);
    expect(costedGapped.final_pnl).toBe(-5.2); // preserved untouched
    expect(costedGapped.fees_pct).toBeCloseTo(0.10, 6);
    expect(costedGapped.slippage_pct).toBeCloseTo(0.08, 6);
    expect(costedGapped.final_pnl_net_pct).toBeCloseTo(-5.2 - 0.10 - 0.08, 6);

    // Other-tier SL close AT level (stop_slippage_pct = 0): modelled entry 8bps + stop 30bps = 38bps (0.38%)
    const closedOnLevelStop = makeSignal({
      opened_at: openedAt,
      closed_at: closedAt,
      liquidity_tier: 'OTHER',
      stop_slippage_pct: 0,
      final_pnl: -5.2,
      gross_pnl_pct: -5.2,
      outcome: 'SL',
      exit_reason: 'STOP_LOSS',
      initial_qty: 2,
    });
    const costedOnLevel = finalizeClosedTradeCosts(closedOnLevelStop, []);
    expect(costedOnLevel.fees_pct).toBeCloseTo(0.10, 6);
    expect(costedOnLevel.slippage_pct).toBeCloseTo(0.38, 6);
    expect(costedOnLevel.final_pnl_net_pct).toBeCloseTo(-5.2 - 0.10 - 0.38, 6);

    // SHORT end-to-end gapped stop via evaluateAndAdvancePaperTrade -> finalizeClosedTradeCosts
    const openedShort = simulateTrade(
      makeSignal({
        id: 'SHORT-GAP-1',
        type: 'SHORT',
        price: 100,
        liquidity_tier: 'OTHER',
        risk: { stop_loss: 104, initial_stop_loss: 104, tp1: 95, tp2: 90, tp3: 85 },
      }),
      openedAt
    );
    const closedShortRes = evaluateAndAdvancePaperTrade(openedShort, 105.04, closedAt);
    expect(closedShortRes.status).toBe('CLOSED');
    expect(closedShortRes.trade.stop_slippage_pct).toBeCloseTo(1.0, 4);
    const shortCosted = finalizeClosedTradeCosts(closedShortRes.trade, []);
    expect(shortCosted.slippage_pct).toBeCloseTo(0.08, 6); // zero stop double-count
    expect(shortCosted.fees_pct).toBeCloseTo(0.10, 6);
    expect(shortCosted.final_pnl_net_pct).toBeCloseTo(
      shortCosted.gross_pnl_pct! - 0.10 - 0.08,
      6
    );

    // Trailing / breakeven stop without gap continues to use modelled STOP slippage
    const beStop = finalizeClosedTradeCosts(
      makeSignal({
        opened_at: openedAt,
        closed_at: closedAt,
        liquidity_tier: 'LIQUID',
        stop_slippage_pct: 0,
        final_pnl: 0.15,
        gross_pnl_pct: 0.15,
        outcome: 'TP',
        exit_reason: 'BREAKEVEN_SL',
        initial_qty: 1,
      }),
      []
    );
    expect(beStop.fees_pct).toBeCloseTo(0.10, 6);
    expect(beStop.slippage_pct).toBeCloseTo(0.07, 6); // 2bps entry + 5bps liquid stop
    expect(beStop.final_pnl_net_pct).toBeCloseTo(0.15 - 0.17, 6);
  });

  // Test 20
  it('[20] models signed 8h funding settlements scaled by remaining quantity at each settlement', () => {
    const openedAt = Date.UTC(2026, 11, 3, 7, 30, 0); // before 08:00 UTC
    const boundary1 = Date.UTC(2026, 11, 3, 8, 0, 0);
    const boundary2 = Date.UTC(2026, 11, 3, 16, 0, 0);
    const closedAt = Date.UTC(2026, 11, 3, 17, 0, 0);

    expect(getExpectedFundingSettlementTimestamps(openedAt, closedAt, 8)).toEqual([boundary1, boundary2]);

    const rates = [
      { fundingTime: boundary1, fundingRate: 0.001 }, // +0.10%
      { fundingTime: boundary2, fundingRate: 0.001 }, // +0.10%
    ];

    expect(inferFundingIntervalHours(rates)).toBe(8);

    // Close 50% at 12:00 UTC (between boundary1 and boundary2)
    const partial = [{ timestamp: Date.UTC(2026, 11, 3, 12, 0, 0), qty: 5 }];
    const longFunding = computeFundingCost({
      side: 'LONG',
      openedAt,
      closedAt,
      initialQty: 10,
      partialExits: partial,
      historicalRates: rates,
      fundingIntervalHours: 8,
    });
    // Boundary 1: +0.10% * 1.0 = +0.10%, Boundary 2: +0.10% * 0.5 = +0.05% => total +0.15% debit
    expect(longFunding.funding_accounting_status).toBe('COMPLETE');
    expect(longFunding.funding_pct).toBeCloseTo(0.15, 6);
    expect(longFunding.funding_settlements).toHaveLength(2);
    expect(longFunding.funding_settlements[0].fundingTime).toBe(boundary1);
    expect(longFunding.funding_settlements[1].fundingTime).toBe(boundary2);

    const shortFunding = computeFundingCost({
      side: 'SHORT',
      openedAt,
      closedAt,
      initialQty: 10,
      partialExits: partial,
      historicalRates: rates,
      fundingIntervalHours: 8,
    });
    // Negative funding cost = credit increasing SHORT net PnL
    expect(shortFunding.funding_pct).toBeCloseTo(-0.15, 6);
  });

  // Test 20b: 4h symbols (e.g. TRBUSDT, BLZUSDT)
  it('[20b] models 4h funding settlements taken directly from /fapi/v1/fundingRate fundingTime values', () => {
    const openedAt = Date.UTC(2026, 11, 3, 3, 30, 0); // 03:30 UTC
    const b04 = Date.UTC(2026, 11, 3, 4, 0, 0); // 04:00 UTC
    const b08 = Date.UTC(2026, 11, 3, 8, 0, 0); // 08:00 UTC
    const b12 = Date.UTC(2026, 11, 3, 12, 0, 0); // 12:00 UTC
    const closedAt = Date.UTC(2026, 11, 3, 12, 30, 0); // 12:30 UTC (crosses 04:00, 08:00, 12:00)

    expect(getExpectedFundingSettlementTimestamps(openedAt, closedAt, 4)).toEqual([b04, b08, b12]);

    const rates4h = [
      { fundingTime: b04, fundingRate: 0.0005 }, // +0.05%
      { fundingTime: b08, fundingRate: 0.0008 }, // +0.08%
      { fundingTime: b12, fundingRate: -0.0003 }, // -0.03%
    ];

    expect(inferFundingIntervalHours(rates4h)).toBe(4);

    const result = computeFundingCost({
      side: 'LONG',
      openedAt,
      closedAt,
      initialQty: 2.0,
      historicalRates: rates4h,
      fundingIntervalHours: 4,
    });

    expect(result.funding_accounting_status).toBe('COMPLETE');
    expect(result.funding_settlements).toHaveLength(3);
    // 0.05 + 0.08 - 0.03 = +0.10% debit
    expect(result.funding_pct).toBeCloseTo(0.10, 6);
  });

  // Test 20c: 1h symbols (e.g. volatile contracts with 1h settlements)
  it('[20c] models 1h funding settlements taken directly from /fapi/v1/fundingRate fundingTime values', () => {
    const openedAt = Date.UTC(2026, 11, 3, 10, 15, 0); // 10:15 UTC
    const b11 = Date.UTC(2026, 11, 3, 11, 0, 0); // 11:00 UTC
    const b12 = Date.UTC(2026, 11, 3, 12, 0, 0); // 12:00 UTC
    const closedAt = Date.UTC(2026, 11, 3, 12, 45, 0); // 12:45 UTC (crosses 11:00, 12:00)

    expect(getExpectedFundingSettlementTimestamps(openedAt, closedAt, 1)).toEqual([b11, b12]);

    const rates1h = [
      { fundingTime: b11, fundingRate: 0.0002 }, // +0.02%
      { fundingTime: b12, fundingRate: 0.0003 }, // +0.03%
    ];

    expect(inferFundingIntervalHours(rates1h)).toBe(1);

    const result = computeFundingCost({
      side: 'LONG',
      openedAt,
      closedAt,
      initialQty: 1.0,
      historicalRates: rates1h,
      fundingIntervalHours: 1,
    });

    expect(result.funding_accounting_status).toBe('COMPLETE');
    expect(result.funding_settlements).toHaveLength(2);
    // +0.02% + +0.03% = +0.05%
    expect(result.funding_pct).toBeCloseTo(0.05, 6);
  });

  // Test 20d: Position closing near a boundary
  it('[20d] handles positions closing near a funding boundary with exact settlement inclusion/exclusion', () => {
    const boundaryTs = Date.UTC(2026, 11, 3, 8, 0, 0); // 08:00:00.000 UTC
    const ratePoint = [{ fundingTime: boundaryTs, fundingRate: 0.0005 }]; // 0.05%

    // 1. Closes 1 second before boundary -> NO settlement applied
    const closedBefore = computeFundingCost({
      side: 'LONG',
      openedAt: boundaryTs - 30 * 60_000,
      closedAt: boundaryTs - 1_000, // 07:59:59 UTC
      initialQty: 1,
      historicalRates: ratePoint,
      fundingIntervalHours: 8,
    });
    expect(closedBefore.funding_accounting_status).toBe('NO_SETTLEMENT');
    expect(closedBefore.funding_pct).toBe(0);
    expect(closedBefore.funding_settlements).toHaveLength(0);

    // 2. Closes exactly on boundary -> Settlement applied
    const closedOnBoundary = computeFundingCost({
      side: 'LONG',
      openedAt: boundaryTs - 30 * 60_000,
      closedAt: boundaryTs, // 08:00:00.000 UTC
      initialQty: 1,
      historicalRates: ratePoint,
      fundingIntervalHours: 8,
    });
    expect(closedOnBoundary.funding_accounting_status).toBe('COMPLETE');
    expect(closedOnBoundary.funding_pct).toBeCloseTo(0.05, 6);
    expect(closedOnBoundary.funding_settlements).toHaveLength(1);
    expect(closedOnBoundary.funding_settlements[0].fundingTime).toBe(boundaryTs);

    // 3. Closes 1 second after boundary -> Settlement applied
    const closedAfter = computeFundingCost({
      side: 'LONG',
      openedAt: boundaryTs - 30 * 60_000,
      closedAt: boundaryTs + 1_000, // 08:00:01 UTC
      initialQty: 1,
      historicalRates: ratePoint,
      fundingIntervalHours: 8,
    });
    expect(closedAfter.funding_accounting_status).toBe('COMPLETE');
    expect(closedAfter.funding_pct).toBeCloseTo(0.05, 6);

    // 4. Opens exactly on boundary -> NOT charged for past settlement at that boundary
    const openedOnBoundary = computeFundingCost({
      side: 'LONG',
      openedAt: boundaryTs, // 08:00:00.000 UTC
      closedAt: boundaryTs + 30 * 60_000, // 08:30:00 UTC
      initialQty: 1,
      historicalRates: ratePoint,
      fundingIntervalHours: 8,
    });
    expect(openedOnBoundary.funding_accounting_status).toBe('NO_SETTLEMENT');
    expect(openedOnBoundary.funding_pct).toBe(0);
    expect(openedOnBoundary.funding_settlements).toHaveLength(0);
  });

  // Test 21
  it('[21] marks crossed settlements with missing rates as INCOMPLETE / null (never 0) and 0 boundaries as NO_SETTLEMENT', () => {
    const openedAt = Date.UTC(2026, 11, 3, 7, 45, 0);
    const closedAt = Date.UTC(2026, 11, 3, 8, 15, 0); // crosses 08:00 UTC

    const incomplete = computeFundingCost({
      side: 'LONG',
      openedAt,
      closedAt,
      initialQty: 1,
      historicalRates: null,
    });
    expect(incomplete.funding_accounting_status).toBe('INCOMPLETE');
    expect(incomplete.funding_pct).toBeNull();

    const noSettlement = computeFundingCost({
      side: 'LONG',
      openedAt: Date.UTC(2026, 11, 3, 9, 0, 0),
      closedAt: Date.UTC(2026, 11, 3, 11, 0, 0),
      initialQty: 1,
      historicalRates: null,
    });
    expect(noSettlement.funding_accounting_status).toBe('NO_SETTLEMENT');
    expect(noSettlement.funding_pct).toBe(0);
  });

  // Test 21b: Mid-hold interval change / indeterminate settlement grid -> INCOMPLETE + null
  it('[21b] marks mid-hold funding interval changes or indeterminate settlement grids as INCOMPLETE with null funding_pct', () => {
    const openedAt = Date.UTC(2026, 11, 2, 23, 0, 0);
    const t00 = Date.UTC(2026, 11, 3, 0, 0, 0);
    const t08 = Date.UTC(2026, 11, 3, 8, 0, 0); // 8h step
    const t12 = Date.UTC(2026, 11, 3, 12, 0, 0); // shifted mid-hold to 4h step
    const t16 = Date.UTC(2026, 11, 3, 16, 0, 0);
    const closedAt = Date.UTC(2026, 11, 3, 17, 0, 0);

    const midHoldChanged = computeFundingCost({
      side: 'LONG',
      openedAt,
      closedAt,
      initialQty: 1,
      historicalRates: [
        { fundingTime: t00, fundingRate: 0.0005 },
        { fundingTime: t08, fundingRate: 0.0005 },
        { fundingTime: t12, fundingRate: 0.0005 },
        { fundingTime: t16, fundingRate: 0.0005 },
      ],
      fundingIntervalHours: 4,
    });
    expect(midHoldChanged.funding_accounting_status).toBe('INCOMPLETE');
    expect(midHoldChanged.funding_pct).toBeNull();

    // Also when observed intervals disagree with declared fundingIntervalHours
    const mismatchInterval = computeFundingCost({
      side: 'LONG',
      openedAt: t08 - 30 * 60_000,
      closedAt: t16 + 30 * 60_000,
      initialQty: 1,
      historicalRates: [
        { fundingTime: t08, fundingRate: 0.0004 },
        { fundingTime: t12, fundingRate: 0.0004 },
        { fundingTime: t16, fundingRate: 0.0004 },
      ],
      fundingIntervalHours: 8,
    });
    expect(mismatchInterval.funding_accounting_status).toBe('INCOMPLETE');
    expect(mismatchInterval.funding_pct).toBeNull();

    // Indeterminate grid (fundingIntervalHours === null)
    const indeterminateGrid = computeFundingCost({
      side: 'LONG',
      openedAt: t08 + 10 * 60_000,
      closedAt: t08 + 30 * 60_000,
      initialQty: 1,
      historicalRates: [],
      fundingIntervalHours: null,
    });
    expect(indeterminateGrid.funding_accounting_status).toBe('INCOMPLETE');
    expect(indeterminateGrid.funding_pct).toBeNull();
  });

  // Test 21c: Symbol absent from /fapi/v1/fundingInfo defaults to 8h
  it('[21c] treats a symbol absent from /fapi/v1/fundingInfo as 8h interval while returning null when fundingInfo is unavailable', () => {
    const fundingInfoPayload = [
      { symbol: 'TRBUSDT', fundingIntervalHours: 4 },
      { symbol: 'MEMEUSDT', fundingIntervalHours: 1 },
    ];

    expect(getFundingIntervalHoursFromInfo('TRBUSDT', fundingInfoPayload)).toBe(4);
    expect(getFundingIntervalHoursFromInfo('BTCUSDT', fundingInfoPayload)).toBe(8);
    expect(getFundingIntervalHoursFromInfo('ETHUSDT', fundingInfoPayload)).toBe(8);
    expect(getFundingIntervalHoursFromInfo('BTCUSDT', null)).toBeNull();

    const intervalForAbsent = getFundingIntervalHoursFromInfo('BTCUSDT', fundingInfoPayload);
    const t08 = Date.UTC(2026, 11, 3, 8, 0, 0);
    const funded = computeFundingCost({
      side: 'LONG',
      openedAt: t08 - 15 * 60_000,
      closedAt: t08 + 15 * 60_000,
      initialQty: 1,
      historicalRates: [{ fundingTime: t08, fundingRate: 0.0006 }],
      fundingIntervalHours: intervalForAbsent,
    });
    expect(funded.funding_accounting_status).toBe('COMPLETE');
    expect(funded.funding_pct).toBeCloseTo(0.06, 6);
  });

  // Test 22
  it('[22] enforces FLAT sizing baseline (1.0x) by default while recording score_size_multiplier and supporting SCORE mode', () => {
    expect(PHASE1_CONFIG.positionSizeMode).toBe('FLAT');
    const sig = makeSignal({ score: 94, price: 100 });

    const flatTrade = simulateTrade(sig, 1_700_000_000_000);
    expect(flatTrade.position_size_mode).toBe('FLAT');
    expect(flatTrade.positionSize).toBe(1.0);
    expect(flatTrade.score_size_multiplier).toBe(1.5);
    expect(flatTrade.notional_usd).toBe(100);

    const scoreTrade = simulateTrade(sig, 1_700_000_000_000, { positionSizeMode: 'SCORE' });
    expect(scoreTrade.position_size_mode).toBe('SCORE');
    expect(scoreTrade.positionSize).toBe(1.5);
    expect(scoreTrade.notional_usd).toBe(150);
  });

  // Test 23
  it('[23] sorts trades chronologically in analyzeDrawdown regardless of caller ordering', () => {
    const t1 = makeSignal({ id: '1', closed_at: 1_000, outcome: 'TP', final_pnl: 5 });
    const t2 = makeSignal({ id: '2', closed_at: 2_000, outcome: 'SL', final_pnl: -3 });
    const t3 = makeSignal({ id: '3', closed_at: 3_000, outcome: 'SL', final_pnl: -3 });
    const t4 = makeSignal({ id: '4', closed_at: 4_000, outcome: 'TP', final_pnl: 2 });

    const asc = analyzeDrawdown([t1, t2, t3, t4]);
    const reversed = analyzeDrawdown([t4, t3, t2, t1]); // newest-first DB order

    expect(asc.maxDrawdown).toBe(6);
    expect(asc.maxConsecutiveLosses).toBe(2);
    expect(asc.basis).toBe('UNWEIGHTED_TRADE_SEQUENCE');
    expect(reversed.maxDrawdown).toBe(asc.maxDrawdown);
    expect(reversed.maxConsecutiveLosses).toBe(asc.maxConsecutiveLosses);
    expect(reversed.cumulativePnL).toBe(asc.cumulativePnL);
  });

  // Test 24
  it('[24] computes R-multiples strictly from unmutated initial_stop_loss and excludes corrupted legacy stops', () => {
    const validTrailed = makeSignal({
      type: 'LONG',
      price: 100,
      final_pnl: 8,
      risk: { stop_loss: 104, initial_stop_loss: 96, breakeven_set: true, tp1: 104, tp2: 108 }, // risk = 4% -> 2R
    });
    const corruptedLegacyNoInit = makeSignal({
      type: 'LONG',
      price: 100,
      final_pnl: 4,
      risk: { stop_loss: 101, breakeven_set: true, tp1: 104, tp2: 108 }, // mutated without initial_stop_loss
    });
    const zeroPnlValid = makeSignal({
      type: 'SHORT',
      price: 100,
      final_pnl: 0,
      risk: { stop_loss: 105, tp1: 95, tp2: 90 }, // risk = 5% -> 0R
    });

    const res = analyzeRMultiples([validTrailed, corruptedLegacyNoInit, zeroPnlValid]);
    expect(res).not.toBeNull();
    expect(res!.sampleSize).toBe(2);
    expect(res!.skippedInvalid).toBe(1);
    expect(res!.avgR).toBeCloseTo(1.0, 6);
  });

  // Test 25
  it('[25] separates composite VCI (0-100) from raw RVOL (vol_mult) and omits missing RVOL rows', () => {
    const v7Trade = makeSignal({
      id: 'V7-1',
      strategy: 'v7.0-adaptive-mtf-scanner',
      vci: 85,
      vol_mult: 3.1,
      outcome: 'TP',
      final_pnl: 3.0,
    });
    const fundingLegacyOverloaded = makeSignal({
      id: 'FUND-LEG',
      strategy: 'funding-squeeze-v1',
      strategy_name: 'Alpha Radar Funding Squeeze',
      vci: 2.8, // legacy overloaded vol_mult
      vol_mult: undefined,
      indicators: { bb_pos: 0.5, vwap_dist: 1, vol_mult: 2.8, candle_pct: 1 },
      outcome: 'SL',
      final_pnl: -2.0,
    });
    const missingRvolRow = makeSignal({
      id: 'NO-RVOL',
      strategy: 'alpha-mean-v6',
      vci: undefined,
      vol_mult: undefined,
      indicators: { bb_pos: 0, vwap_dist: 5, vol_mult: 0, candle_pct: 40 },
      outcome: 'TP',
      final_pnl: 1.0,
    });

    const composite = groupByVCI([v7Trade, fundingLegacyOverloaded, missingRvolRow]);
    expect(composite.high.total).toBe(1);
    expect(composite.low.total).toBe(0); // Funding overloaded row MUST NOT pollute composite VCI

    const byStrat = analyzeCompositeVciByStrategy([v7Trade, fundingLegacyOverloaded]);
    expect(Object.keys(byStrat)).toEqual(['v7.0-adaptive-mtf-scanner']);

    const rvol = analyzeRawRvol([v7Trade, fundingLegacyOverloaded, missingRvolRow]);
    expect(rvol.coveredTrades).toBe(2); // missingRvolRow excluded rather than defaulting to 0
    expect(rvol.high.total).toBe(2); // 3.1 and 2.8 both fall in [2.5, 4.0)
  });

  // Test 26
  it('[26] separates unweighted/size-weighted/net-after-costs stats, flags >30% UTC concentration, and marks Trap N/A', () => {
    const baseTs = Date.UTC(2026, 11, 3, 14, 15, 0);
    const trades = [
      makeSignal({ id: '1', opened_at: baseTs, positionSize: 1.5, outcome: 'TP', final_pnl: 4, final_pnl_net_pct: 3.8, funding_accounting_status: 'NO_SETTLEMENT' }),
      makeSignal({ id: '2', opened_at: baseTs + 60_000, positionSize: 0.75, outcome: 'SL', final_pnl: -2, funding_pct: null, final_pnl_net_pct: null, funding_accounting_status: 'INCOMPLETE' }),
      makeSignal({ id: '3', opened_at: baseTs + 3_600_000, positionSize: 1.0, outcome: 'TP', final_pnl: 2, final_pnl_net_pct: 1.85, funding_accounting_status: 'COMPLETE' }),
    ];

    const weighted = getSizeWeightedPerformanceStats(trades);
    // Weighted sum: 4*1.5 + (-2)*0.75 + 2*1.0 = 6 - 1.5 + 2 = 6.5 (vs unweighted 4.0)
    expect(weighted.totalProfit).toBeCloseTo(6.5, 6);

    const net = getNetAfterCostsPerformanceStats(trades);
    expect(net.coveredTrades).toBe(2);
    expect(net.incompleteFundingTrades).toBe(1);
    expect(net.totalProfit).toBeCloseTo(5.65, 6);

    const utcWarn = analyzeUtcConcentration(trades);
    expect(utcWarn.triggered).toBe(true); // 2/3 = 66.7% in 2026-12-03T14:00Z
    expect(utcWarn.topBucket).toBe('2026-12-03T14:00Z');

    const pat = patternAnalysis(trades);
    expect(pat.implemented).toBe(false);
    expect(pat.status).toContain('N/A');
  });

  // Test 26b: Funding-only retro backfill + separate SIMULATED vs RETRO_ESTIMATE reporting
  it('[26b] tags funding-only backfilled legacy rows as RETRO_ESTIMATE without touching fees/slippage and separates analytics buckets', () => {
    const openedAt = Date.UTC(2026, 11, 3, 7, 30, 0);
    const b08 = Date.UTC(2026, 11, 3, 8, 0, 0);
    const closedAt = Date.UTC(2026, 11, 3, 9, 0, 0);

    const legacyIncomplete = makeSignal({
      id: 'LEG-RETRO-1',
      opened_at: openedAt,
      closed_at: closedAt,
      outcome: 'TP',
      final_pnl: 3.5,
      fees_pct: undefined,
      slippage_pct: undefined,
      funding_pct: null,
      final_pnl_net_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      initial_qty: 1,
    });

    const backfilled = applyRetroFundingBackfill(
      legacyIncomplete,
      [{ fundingTime: b08, fundingRate: 0.001 }], // +0.10% debit
      8
    );

    expect(backfilled.cost_accounting_source).toBe('RETRO_ESTIMATE');
    expect(backfilled.fees_pct).toBeUndefined();
    expect(backfilled.slippage_pct).toBeUndefined();
    expect(backfilled.final_pnl).toBe(3.5);
    expect(backfilled.funding_pct).toBeCloseTo(0.10, 6);
    expect(backfilled.final_pnl_net_pct).toBeCloseTo(3.40, 6);
    expect(backfilled.funding_accounting_status).toBe('COMPLETE');

    const simTrade = makeSignal({
      id: 'SIM-1',
      outcome: 'TP',
      final_pnl: 2.0,
      final_pnl_net_pct: 1.85,
      funding_accounting_status: 'COMPLETE',
      cost_accounting_source: 'SIMULATED',
    });

    const splitNet = getNetAfterCostsPerformanceStats([simTrade, backfilled]);
    expect(splitNet.coveredTrades).toBe(2);
    expect(splitNet.simulated.coveredTrades).toBe(1);
    expect(splitNet.simulated.totalProfit).toBeCloseTo(1.85, 6);
    expect(splitNet.retroEstimate.coveredTrades).toBe(1);
    expect(splitNet.retroEstimate.totalProfit).toBeCloseTo(3.40, 6);
  });

  // Test 27
  it('[27] exports legacy CSV columns identically and never substitutes currentPrice when exit_price is missing', () => {
    const legacyMissingExit = makeSignal({
      id: 'LEG-1',
      price: 1.5,
      entry_price: undefined,
      exit_price: undefined,
      currentPrice: 99.99, // MUST NEVER appear in ExitPrice
      outcome: 'SL',
      final_pnl: -4.0,
    });
    const phase1RecordedExit = makeSignal({
      id: 'PH1-1',
      price: 101.0,
      entry_price: 101.0,
      signal_reference_price: 100.0,
      exit_price: 105.0,
      funding_pct: null,
      final_pnl_net_pct: null,
      funding_accounting_status: 'INCOMPLETE',
      outcome: 'TP',
      final_pnl: 3.96,
    });

    const csv = buildPaperTradesCsv([legacyMissingExit, phase1RecordedExit]);
    const lines = csv.split('\n');
    const headers = lines[0].split(',');
    expect(headers.slice(0, PAPER_CSV_LEGACY_HEADERS.length)).toEqual([...PAPER_CSV_LEGACY_HEADERS]);

    const parseRow = (line: string) =>
      line.split('","').map((cell) => cell.replace(/^"|"$/g, ''));

    const row1 = parseRow(lines[1]);
    expect(row1[9]).toBe(''); // ExitPrice blank, NOT 99.99
    expect(row1[15]).toBe('MISSING_LEGACY'); // ExitPriceSource

    const row2 = parseRow(lines[2]);
    expect(row2[9]).toBe('105');
    expect(row2[15]).toBe('RECORDED');
  });

  // Test 28
  it('[28] produces canonical config_hash invariant to key order and distinct under flag/config edits', () => {
    const h1 = computeConfigHash({ a: 1, nested: { x: true, y: false } });
    const h2 = computeConfigHash({ nested: { y: false, x: true }, a: 1 });
    const h3 = computeConfigHash({ a: 1, nested: { x: true, y: true } });

    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);

    const cfgDefault = buildPhase1Config();
    const cfgScore = buildPhase1Config({ positionSizeMode: 'SCORE' });
    expect(computeConfigHash(cfgDefault)).not.toBe(computeConfigHash(cfgScore));

    const trade = simulateTrade(makeSignal(), 1_700_000_000_000);
    expect(trade.engine_version).toBe(PHASE1_CONFIG.engineVersion);
    expect(trade.config_hash).toHaveLength(16);
    expect(trade.active_flags).toEqual(PHASE1_CONFIG.phase2Flags);
  });

  // Test 29
  it('[29] keeps all Phase 2 flags OFF by default and preserves identical outputs across strategy engines', () => {
    expect(Object.values(PHASE1_CONFIG.phase2Flags).every((v) => v === false)).toBe(true);
    expect(classifySymbolLiquidity(49_999_999)).toBe('OTHER');
    expect(classifySymbolLiquidity(50_000_000)).toBe('LIQUID');

    const entry = longPullbackCandles();
    const sqzEntry = squeezeLongBreakoutCandles();
    const conf = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);
    const tkr = makeTicker('BTCUSDT', 100);

    const v7NoOpt = evaluateAlphaRadarV7('BTCUSDT', entry, conf, macro, tkr);
    const v7OffOpt = evaluateAlphaRadarV7('BTCUSDT', entry, conf, macro, tkr, { flags: PHASE1_CONFIG.phase2Flags });
    expect(v7OffOpt).toEqual(v7NoOpt);

    const sqzNoOpt = evaluateSqueezeBreakout('BTCUSDT', sqzEntry, conf, macro, tkr);
    const sqzOffOpt = evaluateSqueezeBreakout('BTCUSDT', sqzEntry, conf, macro, tkr, { flags: PHASE1_CONFIG.phase2Flags });
    expect(sqzOffOpt).toEqual(sqzNoOpt);

    const fundNoOpt = evaluateFundingSqueeze('BTCUSDT', entry, tkr, -0.0008, -0.0006, {
      klines1h: conf,
      klines4h: macro,
      basisPct: -0.06,
      minutesToSettlement: 45,
      oiVelocity: 0.045,
    });
    const fundOffOpt = evaluateFundingSqueeze('BTCUSDT', entry, tkr, -0.0008, -0.0006, {
      klines1h: conf,
      klines4h: macro,
      basisPct: -0.06,
      minutesToSettlement: 45,
      oiVelocity: 0.045,
      flags: PHASE1_CONFIG.phase2Flags,
    });
    expect(fundOffOpt).toEqual(fundNoOpt);
    expect(fundOffOpt.signal!.vci).toBeUndefined();
    expect(fundOffOpt.signal!.vol_mult).toBeGreaterThan(0);

    const amNull = evaluatePumpRejection('BTCUSDT', entry, { ...tkr, priceChangePercent: 5 });
    expect(amNull).toBeNull();
  });

  // Test 30
  it('[30] provides idempotent, backward-compatible migration SQL checking duplicates prior to partial unique index', () => {
    const sqlPath = path.join(process.cwd(), 'migrations', '2026-12-03_phase1_additive.sql');
    expect(fs.existsSync(sqlPath)).toBe(true);
    const sqlText = fs.readFileSync(sqlPath, 'utf8');

    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT \'OPEN\'');
    expect(sqlText).toContain("WHERE status = 'OPEN'");
    expect(sqlText).toContain('active_signals_open_symbol_uniq');
    expect(sqlText).toContain('HAVING COUNT(*) > 1');
    expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS rejected_signals');
    expect(sqlText).toContain('CREATE TABLE IF NOT EXISTS suppressed_signals');
    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS gross_pnl_pct');
    expect(sqlText).toContain('ADD COLUMN IF NOT EXISTS final_pnl_net_pct');
    expect(sqlText).not.toMatch(/UPDATE\s+signals\s+SET\s+final_pnl/i);
    expect(sqlText).toContain('ROLLBACK / CONTINGENCY SCRIPT');
  });

  // Test 31: NULL final_pnl is never treated as 0 across stats, drawdown, CSV, and cost finalization
  it('[31] never treats NULL/missing final_pnl as 0 in stats, drawdown, CSV export, or trade cost finalization', () => {
    const winTrade = makeSignal({
      id: 'WIN-1',
      closed_at: 1_000,
      outcome: 'TP',
      final_pnl: 4.0,
    });
    const nullTrade = makeSignal({
      id: 'NULL-1',
      closed_at: 2_000,
      outcome: 'SL',
      final_pnl: undefined,
      gross_pnl_pct: undefined,
      exit_price: undefined,
    });
    const lossTrade = makeSignal({
      id: 'LOSS-1',
      closed_at: 3_000,
      outcome: 'SL',
      final_pnl: -2.0,
    });
    const lossTrade2 = makeSignal({
      id: 'LOSS-2',
      closed_at: 4_000,
      outcome: 'SL',
      final_pnl: -1.5,
    });

    const stats = getPerformanceStats([winTrade, nullTrade, lossTrade, lossTrade2]);
    expect(stats.total).toBe(4); // Incomplete remains visible in total closed count
    expect(stats.finalizedTotal).toBe(3);
    expect(stats.nullPnlCount).toBe(1);
    expect(stats.winRate).toBeCloseTo((1 / 3) * 100, 6);
    expect(stats.totalProfit).toBeCloseTo(0.5, 6);
    expect(stats.avgLoss).toBeCloseTo(-1.75, 6);

    const weighted = getSizeWeightedPerformanceStats([winTrade, nullTrade, lossTrade, lossTrade2]);
    expect(weighted.total).toBe(4);
    expect(weighted.finalizedTotal).toBe(3);
    expect(weighted.nullPnlCount).toBe(1);

    const dd = analyzeDrawdown([winTrade, nullTrade, lossTrade, lossTrade2]);
    // NULL-1 is skipped (never becomes 0), so LOSS-1 & LOSS-2 form a consecutive 2-loss streak
    expect(dd.maxConsecutiveLosses).toBe(2);
    expect(dd.cumulativePnL).toBeCloseTo(0.5, 6);

    const csv = buildPaperTradesCsv([nullTrade]);
    const dataRow = csv.split('\n')[1].split('","').map((c) => c.replace(/^"|"$/g, ''));
    expect(dataRow[11]).toBe(''); // FinalPnLPct blank, NOT 0.0000

    const costedNull = finalizeClosedTradeCosts(nullTrade, []);
    expect(costedNull.final_pnl_net_pct).toBeNull();
    expect(costedNull.funding_accounting_status).toBe('INCOMPLETE');
  });

  // Test 32: Strict SIMULATED vs RETRO_ESTIMATE vs unassigned separation & coverage calculation
  it('[32] strictly separates SIMULATED, RETRO_ESTIMATE, INCOMPLETE, and unassigned net-cost populations', () => {
    const sim = makeSignal({
      id: 'SIM-STRICT',
      outcome: 'TP',
      final_pnl: 3.0,
      final_pnl_net_pct: 2.8,
      funding_accounting_status: 'COMPLETE',
      cost_accounting_source: 'SIMULATED',
    });
    const retro = makeSignal({
      id: 'RETRO-STRICT',
      outcome: 'TP',
      final_pnl: 4.0,
      final_pnl_net_pct: 3.9,
      funding_accounting_status: 'COMPLETE',
      cost_accounting_source: 'RETRO_ESTIMATE',
    });
    const legacyNoSource = makeSignal({
      id: 'UNASSIGNED-1',
      outcome: 'TP',
      final_pnl: 2.0,
      final_pnl_net_pct: 1.9,
      funding_accounting_status: 'COMPLETE',
      cost_accounting_source: undefined,
    });
    const incomplete = makeSignal({
      id: 'INCOMP-1',
      outcome: 'SL',
      final_pnl: -2.0,
      final_pnl_net_pct: null,
      funding_accounting_status: 'INCOMPLETE',
    });

    const net = getNetAfterCostsPerformanceStats([sim, retro, legacyNoSource, incomplete]);
    expect(net.totalClosed).toBe(4);
    expect(net.coveredTrades).toBe(3);
    expect(net.incompleteFundingTrades).toBe(1);
    expect(net.coveragePct).toBeCloseTo(75, 6);
    expect(net.simulated.coveredTrades).toBe(1); // legacyNoSource excluded from simulated!
    expect(net.simulated.totalProfit).toBeCloseTo(2.8, 6);
    expect(net.retroEstimate.coveredTrades).toBe(1);
    expect(net.retroEstimate.totalProfit).toBeCloseTo(3.9, 6);
    expect(net.unassigned.coveredTrades).toBe(1);
    expect(net.unassigned.totalProfit).toBeCloseTo(1.9, 6);
  });

  // Test 33: Planned vs actual risk metrics and realized R on live drifted entry (LONG & SHORT)
  it('[33] preserves signal_reference_price and planned risk while recomputing actual risk metrics from admitted entry_price', () => {
    const t0 = 1_700_000_000_000;
    const shortSig = makeSignal({
      id: 'DRIFT-SHORT-1',
      type: 'SHORT',
      price: 100,
      signal_reference_price: 100,
      risk: {
        stop_loss: 104,
        tp1: 94,
        tp2: 90,
        tp3: 84,
        risk_pct: 4.0,
        rr1: 1.5,
        rr2: 2.5,
        rr3: 4.0,
      },
    });

    // Admitted SHORT entry drifted adversely to 99.0 (adverseMove=1.0 <= 0.35 * 4 = 1.4 allowed):
    // Planned SL stays 104 (+4% from 100), actual risk from 99.0 is (104-99)/99 = 5.0505%
    const shortRealism = evaluateEntryRealism(shortSig, makeTicker('BTCUSDT', 99.0), t0, t0);
    expect(shortRealism.allowed).toBe(true);
    const openedShort = simulateTrade(shortSig, t0, {
      entryRealism: {
        signalReferencePrice: shortRealism.signalReferencePrice!,
        entryPrice: shortRealism.entryPrice!,
        entrySlippagePct: shortRealism.entrySlippagePct!,
        estimatedExecutionSlippagePct: shortRealism.estimatedExecutionSlippagePct!,
        liquidityTier: shortRealism.liquidityTier!,
      },
    });
    expect(openedShort.signal_reference_price).toBe(100);
    expect(openedShort.entry_price).toBe(99.0);
    expect(openedShort.risk?.stop_loss).toBe(104);
    expect(openedShort.risk?.initial_stop_loss).toBe(104);
    expect(openedShort.risk?.planned_risk_pct).toBeCloseTo(4.0, 2);
    expect(openedShort.risk?.planned_rr1).toBeCloseTo(1.5, 2);
    expect(openedShort.risk?.risk_pct).toBeCloseTo(((104 - 99) / 99) * 100, 2);
    expect(openedShort.risk?.rr1).toBeCloseTo((99 - 94) / (104 - 99), 2); // 1.0R

    // LONG symmetry: signal at 100, SL 96 (-4%), TP1 106 (+6%, 1.5R), admitted entry drifted up to 101
    const longSig = makeSignal({
      id: 'DRIFT-LONG-1',
      type: 'LONG',
      price: 100,
      signal_reference_price: 100,
      risk: {
        stop_loss: 96,
        tp1: 106,
        tp2: 110,
        tp3: 114,
        risk_pct: 4.0,
        rr1: 1.5,
        rr2: 2.5,
        rr3: 3.5,
      },
    });
    const longRealism = evaluateEntryRealism(longSig, makeTicker('BTCUSDT', 101.0), t0, t0);
    expect(longRealism.allowed).toBe(true);
    const openedLong = simulateTrade(longSig, t0, {
      entryRealism: {
        signalReferencePrice: longRealism.signalReferencePrice!,
        entryPrice: longRealism.entryPrice!,
        entrySlippagePct: longRealism.entrySlippagePct!,
        estimatedExecutionSlippagePct: longRealism.estimatedExecutionSlippagePct!,
        liquidityTier: longRealism.liquidityTier!,
      },
    });
    expect(openedLong.signal_reference_price).toBe(100);
    expect(openedLong.entry_price).toBe(101.0);
    expect(openedLong.risk?.planned_risk_pct).toBeCloseTo(4.0, 2);
    expect(openedLong.risk?.risk_pct).toBeCloseTo(((101 - 96) / 101) * 100, 2);
    expect(openedLong.risk?.rr1).toBeCloseTo((106 - 101) / (101 - 96), 2); // 1.0R

    // Even after trailing SL moves down to 96 on SHORT, display & realized R stay anchored to entry=99 & initSL=104
    const trailedShort: Signal = {
      ...openedShort,
      risk: {
        ...openedShort.risk!,
        stop_loss: 96,
        trailing_stop: 96,
        breakeven_set: true,
      },
      lifecycle: { status: 'TP1', tp1_hit_at: t0 + 60_000 },
    };
    const display = getRiskDisplaySummary(trailedShort);
    expect(display).not.toBeNull();
    expect(display!.entryPrice).toBe(99.0);
    expect(display!.initialStopLoss).toBe(104);
    expect(display!.initialRiskPct).toBeCloseTo(((104 - 99) / 99) * 100, 4);
    expect(display!.hasTrailed).toBe(true);

    const closedHitInitSl = { ...trailedShort, outcome: 'SL' as const, final_pnl: -((104 - 99) / 99) * 100 };
    const rStats = analyzeRMultiples([closedHitInitSl]);
    expect(rStats).not.toBeNull();
    expect(rStats!.avgR).toBeCloseTo(-1.0, 4);
  });

  // Test 34: Binance /fapi/v1/fundingInfo outage after cache TTL fails closed
  afterEach(() => {
    vi.restoreAllMocks();
    _resetFundingInfoCacheForTests();
  });

  it('[34] returns null funding interval (never stale 8h) when /fapi/v1/fundingInfo fails after cache expiry', async () => {
    _resetFundingInfoCacheForTests({
      succeeded: true,
      lastFetch: Date.now() - 2 * 3600 * 1000, // expired > 1h TTL
      entries: [['TRBUSDT', 4]],
    });

    vi.spyOn(axios, 'get').mockRejectedValueOnce(new Error('Binance 503 outage'));

    const interval = await fetchFundingIntervalHours('BTCUSDT');
    expect(interval).toBeNull();

    const fundingRes = computeFundingCost({
      side: 'LONG',
      openedAt: Date.UTC(2026, 11, 3, 7, 30, 0),
      closedAt: Date.UTC(2026, 11, 3, 9, 0, 0),
      initialQty: 1,
      historicalRates: [{ fundingTime: Date.UTC(2026, 11, 3, 8, 0, 0), fundingRate: 0.001 }],
      fundingIntervalHours: interval,
    });
    expect(fundingRes.funding_accounting_status).toBe('INCOMPLETE');
    expect(fundingRes.funding_pct).toBeNull();
  });

  // Test 35: DB safety guard refuses Cloud SQL and remote DBs while permitting local disposable DBs
  it('[35] refuses Cloud SQL unix sockets and remote hosts in assertSafeTestDatabase while permitting localhost', () => {
    expect(() => assertSafeTestDatabase('')).toThrow();
    expect(() =>
      assertSafeTestDatabase('postgresql://u:p@localhost:5432/db?host=/cloudsql/proj:us:inst')
    ).toThrow(/SECURITY REFUSAL/);
    expect(() =>
      assertSafeTestDatabase('postgresql://u:p@10.20.30.40:5432/testdb')
    ).toThrow(/SECURITY REFUSAL/);
    expect(() =>
      assertSafeTestDatabase('postgresql://postgres:postgres@127.0.0.1:5432/alpha_radar_test')
    ).not.toThrow();
    expect(() =>
      assertSafeTestDatabase('postgresql://postgres:postgres@localhost:5432/alpha_radar_test')
    ).not.toThrow();
  });

  // Test 36: Strictly read-only historical reconciliation identifies all key anomaly classes
  it('[36] runs strictly read-only historical reconciliation and classifies all accounting & risk anomalies without mutation', () => {
    const sqlStrings = Object.values(RECONCILE_READ_ONLY_SQL).join('\n');
    expect(sqlStrings).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE)\b/i);

    const closedFixture: Signal[] = [
      makeSignal({
        id: 'REC-NULL',
        symbol: 'AAAUSDT',
        opened_at: 1000,
        closed_at: 2000,
        outcome: 'SL',
        final_pnl: undefined,
        exit_price: undefined,
        funding_accounting_status: 'INCOMPLETE',
      }),
      makeSignal({
        id: 'REC-DBL-SLIP',
        symbol: 'BBBUSDT',
        opened_at: 1000,
        closed_at: 2000,
        outcome: 'SL',
        final_pnl: -5.0,
        exit_price: 95,
        liquidity_tier: 'OTHER',
        stop_slippage_pct: 1.1,
        fees_pct: 0.1,
        slippage_pct: 0.38,
        funding_pct: 0,
        final_pnl_net_pct: -5.48,
        funding_accounting_status: 'NO_SETTLEMENT',
        cost_accounting_source: 'SIMULATED',
      }),
      makeSignal({
        id: 'REC-RETRO-BAD',
        symbol: 'CCCUSDT',
        opened_at: 1000,
        closed_at: 2000,
        outcome: 'TP',
        final_pnl: 3.0,
        exit_price: 103,
        gross_pnl_pct: 3.0,
        fees_pct: 0.1,
        slippage_pct: 0.08,
        funding_pct: 0.05,
        final_pnl_net_pct: 3.5, // corrupted mismatch vs 3.0 - 0.1 - 0.08 - 0.05 = 2.77
        funding_accounting_status: 'COMPLETE',
        cost_accounting_source: 'RETRO_ESTIMATE',
      }),
      makeSignal({
        id: 'REC-NO-SOURCE',
        symbol: 'DDDUSDT',
        opened_at: 1000,
        closed_at: 2000,
        outcome: 'TP',
        final_pnl: 2.0,
        exit_price: 102,
        final_pnl_net_pct: 1.9,
        funding_accounting_status: 'COMPLETE',
        cost_accounting_source: undefined,
      }),
    ];

    const activeFixture: Signal[] = [
      makeSignal({
        id: 'ACT-DUP-1',
        symbol: 'EEEUSDT',
        entry_price: 99,
        signal_reference_price: 100,
        risk: { stop_loss: 96, initial_stop_loss: 96, risk_pct: 4.0, tp1: 105, tp2: 110 },
      }),
      makeSignal({
        id: 'ACT-DUP-2',
        symbol: 'EEEUSDT',
        risk: { stop_loss: 101, breakeven_set: true, initial_stop_loss: undefined, tp1: 105, tp2: 110 },
      }),
    ];

    const snapshot = JSON.stringify(closedFixture);
    const report = reconcileHistoricalRecords(closedFixture, activeFixture);

    expect(report.readOnly).toBe(true);
    expect(JSON.stringify(closedFixture)).toBe(snapshot); // Zero mutation
    expect(report.anomalyCounts.NULL_FINAL_PNL).toBe(1);
    expect(report.anomalyCounts.INCOMPLETE_FUNDING).toBe(1);
    expect(report.anomalyCounts.DOUBLE_COUNTED_STOP_SLIPPAGE).toBe(1);
    expect(report.anomalyCounts.RETRO_ESTIMATE_MISMATCH).toBe(1);
    expect(report.anomalyCounts.MISSING_COST_SOURCE).toBe(1);
    expect(report.anomalyCounts.MISSING_EXIT_PRICE).toBe(1);
    expect(report.anomalyCounts.MISSING_OR_INVERTED_INITIAL_SL).toBe(1);
    expect(report.anomalyCounts.STALE_ENTRY_RISK_METRICS).toBe(1);
    expect(report.anomalyCounts.DUPLICATE_OPEN_SYMBOLS).toBe(1);
  });

  it('[34] blocks same-bar re-admission when deterministic signal ID was already closed as TP', async () => {
    const sig = makeSignal({
      id: 'POWERUSDT-squeeze-breakout-v1-15m-1796875200000',
      symbol: 'POWERUSDT',
      strategy: 'squeeze-breakout-v1',
    });

    const closedTpTrade = makeSignal({
      id: `${sig.id}-paper`,
      sourceSignalId: sig.id,
      symbol: 'POWERUSDT',
      strategy: 'squeeze-breakout-v1',
      outcome: 'TP',
      exit_reason: 'TRAILING_TP',
      final_pnl: 5.39,
      closed_at: Date.now() - 60_000,
    });

    // 1) Driver using indexed hasClosedSignalId lookup
    const driverWithPkCheck: AdmissionTransactionDriver = {
      acquireLock: async () => {},
      getOpenSignals: async () => [],
      getRecentClosedSignals: async () => [],
      hasClosedSignalId: async (ids) => ids.includes(closedTpTrade.id),
      insertActiveSignal: async () => {
        throw new Error('should not insert duplicate closed signal');
      },
    };
    const resPk = await runAtomicAdmissionWithDriver(driverWithPkCheck, () => simulateTrade(sig), sig);
    expect(resPk.admitted).toBe(false);
    expect(resPk.reason).toBe('DUPLICATE_SIGNAL_ID');

    // 2) Fallback when driver does not implement hasClosedSignalId
    const driverFallback: AdmissionTransactionDriver = {
      acquireLock: async () => {},
      getOpenSignals: async () => [],
      getRecentClosedSignals: async () => [closedTpTrade],
      insertActiveSignal: async () => {
        throw new Error('should not insert duplicate closed signal');
      },
    };
    const resFallback = await runAtomicAdmissionWithDriver(driverFallback, () => simulateTrade(sig), sig);
    expect(resFallback.admitted).toBe(false);
    expect(resFallback.reason).toBe('DUPLICATE_SIGNAL_ID');
  });
});

describe('Audit follow-ups: stop-width guard, funding anomalies, rejection-log dedupe', () => {
  const conf = () => uptrendCandles(200, 60 * 60_000);
  const macro = () => uptrendCandles(200, 4 * 60 * 60_000);

  it('rejects squeeze-breakout setups whose natural ATR stop exceeds the cap, and accepts them under a wider cap', () => {
    const k = squeezeLongBreakoutCandles();
    const tkr = makeTicker('BTCUSDT', 100);
    const open = evaluateSqueezeBreakout('BTCUSDT', k, conf(), macro(), tkr, { maxNaturalStopPct: 0 });
    expect(open.status).toBe('SIGNAL');
    const stopPct = open.signal!.risk!.risk_pct;
    expect(stopPct).toBeGreaterThan(0);

    const tight = evaluateSqueezeBreakout('BTCUSDT', k, conf(), macro(), tkr, { maxNaturalStopPct: 0.5 });
    expect(tight.status).toBe('NO_SIGNAL');
    expect(tight.signal).toBeNull();
    expect(tight.reason).toContain('STOP_TOO_WIDE');

    const wide = evaluateSqueezeBreakout('BTCUSDT', k, conf(), macro(), tkr, { maxNaturalStopPct: 50 });
    expect(wide.status).toBe('SIGNAL');
  });

  it('resolves the stop cap: explicit override > env > default 4.0; invalid or blank falls back to default', () => {
    expect(resolveSqueezeMaxNaturalStopPct(undefined, {})).toBe(4.0);
    expect(resolveSqueezeMaxNaturalStopPct(undefined, { SQUEEZE_MAX_STOP_PCT: '' })).toBe(4.0);
    expect(resolveSqueezeMaxNaturalStopPct(undefined, { SQUEEZE_MAX_STOP_PCT: '   ' })).toBe(4.0);
    expect(resolveSqueezeMaxNaturalStopPct(undefined, { SQUEEZE_MAX_STOP_PCT: '3' })).toBe(3);
    expect(resolveSqueezeMaxNaturalStopPct(undefined, { SQUEEZE_MAX_STOP_PCT: '0' })).toBe(0);
    expect(resolveSqueezeMaxNaturalStopPct(undefined, { SQUEEZE_MAX_STOP_PCT: 'abc' })).toBe(4.0);
    expect(resolveSqueezeMaxNaturalStopPct(5, { SQUEEZE_MAX_STOP_PCT: '3' })).toBe(5);
  });

  it('funding anomaly detector flags big credits/debits but leaves normal funding alone', () => {
    const H8 = 8 * 3_600_000;
    const open = Date.UTC(2026, 11, 11, 20, 0);
    const close = open + 3 * H8 + 1;
    const rates = [1, 2, 3].map((i) => ({ fundingTime: Math.floor(open / H8) * H8 + i * H8, fundingRate: -0.02 }));
    const long = computeFundingCost({ side: 'LONG', openedAt: open, closedAt: close, initialQty: 1, historicalRates: rates });
    // LONG with negative rate receives funding: credit => negative funding_pct
    expect(long.funding_pct).toBeCloseTo(-6, 6);
    expect(findFundingAnomalies(long).map((a) => a.kind)).toEqual(['SETTLEMENT', 'SETTLEMENT', 'SETTLEMENT', 'TOTAL']);

    const short = computeFundingCost({ side: 'SHORT', openedAt: open, closedAt: close, initialQty: 1, historicalRates: rates });
    expect(short.funding_pct).toBeCloseTo(6, 6); // SHORT pays when rate is negative

    const calm = rates.map((r) => ({ ...r, fundingRate: 0.0001 }));
    const normal = computeFundingCost({ side: 'LONG', openedAt: open, closedAt: close, initialQty: 1, historicalRates: calm });
    expect(findFundingAnomalies(normal)).toEqual([]);
  });

  it('rejection log gate allows one line per key per window and re-arms after it', () => {
    const t0 = 1_800_000_000_000;
    expect(shouldLogRejection('CLOUSDT:no-climax', t0)).toBe(true);
    expect(shouldLogRejection('CLOUSDT:no-climax', t0 + 60_000)).toBe(false);
    expect(shouldLogRejection('CLOUSDT:no-climax', t0 + 14 * 60_000)).toBe(false);
    expect(shouldLogRejection('OTHERUSDT:no-climax', t0 + 60_000)).toBe(true);
    expect(shouldLogRejection('CLOUSDT:no-climax', t0 + 15 * 60_000)).toBe(true);
  });

  it('blocks altcoin squeeze-breakout LONG when BTC regime is SHORT, while allowing BTCUSDT or aligned BTC', () => {
    const k = squeezeLongBreakoutCandles();
    const altTkr = makeTicker('SOLUSDT', 100);
    const blocked = evaluateSqueezeBreakout('SOLUSDT', k, conf(), macro(), altTkr, {
      btcTrend: 'SHORT',
      maxNaturalStopPct: 0,
    });
    expect(blocked.status).toBe('NO_SIGNAL');
    expect(blocked.reason).toContain('opposing BTC regime');

    const aligned = evaluateSqueezeBreakout('SOLUSDT', k, conf(), macro(), altTkr, {
      btcTrend: 'LONG',
      maxNaturalStopPct: 0,
    });
    expect(aligned.status).toBe('SIGNAL');

    const lowLiq = evaluateSqueezeBreakout('TINYUSDT', k, conf(), macro(), { ...altTkr, quoteVolume: 10_000_000 });
    expect(lowLiq.status).toBe('LOW_LIQUIDITY');
  });

  it('resolves funding max stop cap safely (blank env falls back to 4.0) and blocks wide stops or falling knives', () => {
    expect(resolveFundingMaxNaturalStopPct(undefined, {})).toBe(4.0);
    expect(resolveFundingMaxNaturalStopPct(undefined, { FUNDING_MAX_STOP_PCT: '' })).toBe(4.0);
    expect(resolveFundingMaxNaturalStopPct(undefined, { FUNDING_MAX_STOP_PCT: '   ' })).toBe(4.0);
    expect(resolveFundingMaxNaturalStopPct(undefined, { FUNDING_MAX_STOP_PCT: '3.5' })).toBe(3.5);
    expect(resolveFundingMaxNaturalStopPct(undefined, { FUNDING_MAX_STOP_PCT: '0' })).toBe(0);

    const entry = longPullbackCandles();
    const tkr = makeTicker('SOLUSDT', 100);

    const wideRejected = evaluateFundingSqueeze('SOLUSDT', entry, tkr, -0.0009, -0.0007, {
      klines1h: conf(),
      klines4h: macro(),
      basisPct: -0.06,
      minutesToSettlement: 45,
      oiVelocity: 0.045,
      maxNaturalStopPct: 0.2,
    });
    expect(wideRejected.status).toBe('NO_SIGNAL');
    expect(wideRejected.gateStage).toBe('STOP_TOO_WIDE');

    const btcBlocked = evaluateFundingSqueeze('SOLUSDT', entry, tkr, -0.0009, -0.0007, {
      klines1h: conf(),
      klines4h: macro(),
      basisPct: -0.06,
      minutesToSettlement: 45,
      oiVelocity: 0.045,
      btcTrend: 'SHORT',
    });
    expect(btcBlocked.status).toBe('NO_SIGNAL');
    expect(btcBlocked.gateStage).toBe('BTC_REGIME');
  });

  it('pauses strategy admissions after 3 consecutive SLs and resumes after pause window or a win', async () => {
    const now = 1_800_000_000_000;
    const mkSl = (id: string, minsAgo: number) =>
      makeSignal({
        id,
        symbol: `${id}USDT`,
        strategy: 'squeeze-breakout-v1',
        outcome: 'SL',
        exit_reason: 'STOP_LOSS',
        closed_at: now - minsAgo * 60_000,
      });

    const threeSls = [mkSl('A', 90), mkSl('B', 60), mkSl('C', 20)];
    const paused = evaluateStrategyLossStreakPause('squeeze-breakout-v1', threeSls, now);
    expect(paused.paused).toBe(true);
    expect(paused.streak).toBe(3);

    // Other strategy is unaffected
    const otherStrat = evaluateStrategyLossStreakPause('funding-squeeze-v1', threeSls, now);
    expect(otherStrat.paused).toBe(false);

    // Resumes once a win breaks the streak
    const withWin = [
      ...threeSls,
      makeSignal({
        id: 'W',
        symbol: 'WUSDT',
        strategy: 'squeeze-breakout-v1',
        outcome: 'TP',
        exit_reason: 'TRAILING_TP',
        closed_at: now - 5 * 60_000,
      }),
    ];
    expect(evaluateStrategyLossStreakPause('squeeze-breakout-v1', withWin, now).paused).toBe(false);

    // Enforced inside runAtomicAdmissionWithDriver
    const candidate = makeSignal({ id: 'NEW-SIG', symbol: 'NEWUSDT', strategy: 'squeeze-breakout-v1' });
    const driver: AdmissionTransactionDriver = {
      acquireLock: async () => {},
      getOpenSignals: async () => [],
      getRecentClosedSignals: async () => threeSls,
      insertActiveSignal: async () => {
        throw new Error('should not admit while strategy is paused');
      },
    };
    const res = await runAtomicAdmissionWithDriver(driver, () => simulateTrade(candidate), candidate, { now });
    expect(res.admitted).toBe(false);
    expect(res.reason).toBe('STRATEGY_LOSS_STREAK_PAUSE');
  });
});
