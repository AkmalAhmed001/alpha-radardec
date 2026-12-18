import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import path from 'path';
import rateLimit from 'express-rate-limit';
import { body, validationResult } from 'express-validator';
import cors from 'cors';
import compression from 'compression';
import {
  fetchKlines,
  fetchTickers,
  fetchExchangeInfo,
  fetchPremiumIndexMap,
  fetchSelectiveOpenInterestVelocity,
  fetchHistoricalFundingRates,
  fetchFundingIntervalHours,
} from './src/lib/binance';
import { evaluateAlphaRadarV7 } from './src/lib/strategies/engine_v7_mtf';
import { evaluatePumpRejection } from './src/lib/strategies/pump_rejection';
import {
  evaluateFundingSqueeze,
  FUNDING_PRESETS,
  DEFAULT_FUNDING_PRESET,
  FundingPresetId,
  FundingGateStage,
  isFundingPreScreenCandidate,
  resolveFundingPreset,
} from './src/lib/strategies/engine_funding';
import { computeEmaTrend, evaluateSqueezeBreakout } from './src/lib/strategies/engine_squeeze_breakout';
import {
  getSignalHistory,
  getSignalHistoryCount,
  saveScannerRun,
  getActiveSignals,
  saveActiveSignals,
  getRecentClosedSignals,
  getSymbolFreezes,
  saveSymbolFreezes,
  saveFundingPreset,
  getFundingPreset,
  getLatestScannerSignals,
  getLatestScanCycle,
  admitPaperTradeAtomically,
  closePaperTradeAtomically,
  recordRejectedSignal,
  recordSuppressedSignal,
  resetPhase1DbCapabilityCache,
  detectPhase1DbCapabilities,
} from './src/lib/persistence';
import { ensureDatabaseSchema } from './src/db/bootstrap.ts';
import { closePool } from './src/db/index.ts';
import {
  simulateTrade,
  markPaperTradeToMarket,
  evaluateAndAdvancePaperTrade,
  closePaperTradeManually,
  getPaperTradeKey,
  STOP_OUT_COOLDOWN_MS,
  SYMBOL_FREEZE_MS,
  evaluateEntryRealism,
  finalizeClosedTradeCosts,
  isStopLossClosure,
  pruneExpiredFreezes,
  syncSymbolFreezesFromTrades,
} from './src/lib/paper';
import { DEFAULT_CONFIG_HASH, PHASE1_CONFIG } from './src/config/phase1';
import { RiskManager } from './src/lib/risk/risk_manager';
import { Mutex } from 'async-mutex';
import { computeAnalytics, getNetAfterCostsPerformanceStats } from './src/lib/analytics';
import { getWatchlistApi, addToWatchlistApi, removeFromWatchlistApi } from './src/lib/db';
import { getNewsHealth } from './src/lib/news';
import { requireAuth, AuthRequest } from './src/middleware/auth.ts';
import { Signal, Ticker, Kline } from './src/types';

function pLimit(concurrency: number) {
  const queue: Array<{ fn: () => Promise<any>; resolve: (value: any) => void; reject: (err: any) => void }> = [];
  let activeCount = 0;

  const next = () => {
    if (activeCount < concurrency && queue.length > 0) {
      const { fn, resolve, reject } = queue.shift()!;
      activeCount++;
      fn().then(
        (val) => {
          activeCount--;
          resolve(val);
          next();
        },
        (err) => {
          activeCount--;
          reject(err);
          next();
        }
      );
    }
  };

  return function <T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
  };
}

let WATCHLIST: string[] = [];
const klineCache = new Map<string, { data: Kline[]; expires: number }>();
const SCAN_INTERVAL_MS = 60_000;
const PAPER_MONITOR_INTERVAL_MS = 15_000;
const REQUIRED_CANDLES = 200;
const MIN_QUOTE_VOLUME_USD = Number(process.env.MIN_QUOTE_VOLUME_USD) || 5_000_000;
// This deployment is intentionally scanner-only. No env var may enable order execution.
const SCANNER_ONLY = true;
// Rebuilt Funding Squeeze (funding-squeeze-v1) is enabled by default with $20M liquidity floor,
// 4% natural stop cap, BTC regime alignment, directional VWAP guard, and confirmed reversal turn.
// Set ENABLE_FUNDING_SQUEEZE=false to disable.
const ENABLE_FUNDING_SQUEEZE = process.env.ENABLE_FUNDING_SQUEEZE !== 'false';
const scanLimit = pLimit(8);
const klineFetchLimit = pLimit(6);
const paperSyncMutex = new Mutex();
const portfolioRiskManager = new RiskManager({
  maxOpenPositions: PHASE1_CONFIG.portfolioRisk.maxOpenPositions,
});
let latestScanSignals: Signal[] = [];
let latestScanSummary: any = null;
let isScanRunning = false;
let marketTickers: Ticker[] = [];
let allTickers: Ticker[] = [];
let lastScanTime: number = 0;
let lastMarketRefresh: number = 0;
let prevFundingRatesSnapshot: Map<string, number> = new Map();
const symbolFreezeMap = new Map<string, number>();
let freezesHydrated = false;
let activeFundingPreset: FundingPresetId = DEFAULT_FUNDING_PRESET;
let fundingPresetHydrated = false;

interface FundingExtremeCandidate {
  symbol: string;
  side: 'LONG' | 'SHORT' | 'NEUTRAL';
  fundingRate: number;
  basisPct: number;
  minutesToSettlement: number;
  oiVelocity: number | null;
  score?: number;
  gateStage: string;
  status: string;
  reason: string;
}

function emptyGateBreakdown(): Record<FundingGateStage, number> {
  return {
    LIQUIDITY: 0,
    DATA: 0,
    FUNDING_RATE: 0,
    SETTLEMENT_WINDOW: 0,
    BASIS_MISMATCH: 0,
    MTF_REGIME: 0,
    BTC_REGIME: 0,
    OI_CROWDING: 0,
    CANDLE_TRIGGER: 0,
    VWAP_DIST: 0,
    VOLUME: 0,
    CONFIDENCE: 0,
    STOP_TOO_WIDE: 0,
    QUALIFIED: 0,
  };
}

let latestFundingDiagnostics: {
  activePreset: FundingPresetId;
  evaluatedSymbols: number;
  extremeFundingCount: number;
  gateBreakdown: Record<FundingGateStage, number>;
  extremeCandidates: FundingExtremeCandidate[];
  lastUpdated: number;
} = {
  activePreset: DEFAULT_FUNDING_PRESET,
  evaluatedSymbols: 0,
  extremeFundingCount: 0,
  gateBreakdown: emptyGateBreakdown(),
  extremeCandidates: [],
  lastUpdated: 0,
};

async function ensureFundingPresetHydrated(): Promise<FundingPresetId> {
  if (!fundingPresetHydrated) {
    const saved = await getFundingPreset();
    if (saved && saved in FUNDING_PRESETS) {
      activeFundingPreset = saved as FundingPresetId;
      latestFundingDiagnostics.activePreset = activeFundingPreset;
    }
    fundingPresetHydrated = true;
  }
  return activeFundingPreset;
}

async function ensureFreezesHydrated(now: number = Date.now()): Promise<void> {
  if (!freezesHydrated) {
    const stored = await getSymbolFreezes();
    for (const [symbol, until] of Object.entries(stored)) {
      if (typeof until === 'number' && Number.isFinite(until) && until > now) {
        symbolFreezeMap.set(symbol, until);
      }
    }
    freezesHydrated = true;
  }
  pruneExpiredFreezes(symbolFreezeMap, now);
}

function getFrozenSymbolsSnapshot(openTrades: Signal[], now: number = Date.now()) {
  return Array.from(symbolFreezeMap.entries())
    .filter(([, until]) => until > now)
    .map(([symbol, freezeUntil]) => ({
      symbol,
      freezeUntil,
      openCount: openTrades.filter((t) => t.symbol === symbol).length,
    }))
    .sort((a, b) => a.freezeUntil - b.freezeUntil);
}

async function syncPaperTradesState(
  providedTickers?: Ticker[],
  now: number = Date.now(),
  persistAlways: boolean = false,
  providedTickerTimestamp?: number
): Promise<{
  openTrades: Signal[];
  frozenSymbols: Array<{ symbol: string; freezeUntil: number; openCount: number }>;
  closedCount: number;
  openedCount: number;
}> {
  return paperSyncMutex.runExclusive(async () => {
    let tickersToUse = providedTickers && providedTickers.length > 0 ? providedTickers : marketTickers;
    let tickerObservedAt =
      providedTickers && providedTickers.length > 0
        ? (providedTickerTimestamp ?? lastMarketRefresh) || now
        : lastMarketRefresh;

    if (tickersToUse.length === 0 || now - tickerObservedAt >= 12_000) {
      try {
        const fresh = await fetchTickers();
        if (fresh.length > 0) {
          tickersToUse = fresh;
          marketTickers = fresh;
          allTickers = fresh;
          lastMarketRefresh = Date.now();
          tickerObservedAt = lastMarketRefresh;
        }
      } catch {
        // Keep existing cached tickers; entry realism explicitly checks ticker age before admitting new entries.
      }
    }

    const tickerMap = new Map(tickersToUse.map((t) => [t.symbol, t]));
    await ensureFreezesHydrated(now);

    const [openPaper, recentClosed] = await Promise.all([
      getActiveSignals(),
      getRecentClosedSignals(now - STOP_OUT_COOLDOWN_MS),
    ]);

    const remainingPaper: Signal[] = [];
    const newlyClosed: Signal[] = [];
    let stageOrSlChanged = false;

    for (const pos of openPaper) {
      const currentTicker = tickerMap.get(pos.symbol);
      const withKey = pos.paperTradeKey ? pos : { ...pos, paperTradeKey: getPaperTradeKey(pos) };
      if (!currentTicker) {
        remainingPaper.push({ ...withKey, mode: 'PAPER' });
        continue;
      }

      const evaluation = evaluateAndAdvancePaperTrade(withKey, currentTicker.price, now);
      if (evaluation.status === 'CLOSED') {
        let fundingRates: Awaited<ReturnType<typeof fetchHistoricalFundingRates>> | null = null;
        let fundingInterval: number | null | undefined = undefined;
        try {
          const openedAt = evaluation.trade.opened_at ?? evaluation.trade.timestamp ?? now;
          [fundingRates, fundingInterval] = await Promise.all([
            fetchHistoricalFundingRates(evaluation.trade.symbol, openedAt, now),
            fetchFundingIntervalHours(evaluation.trade.symbol),
          ]);
        } catch {
          fundingRates = null;
          fundingInterval = null;
        }

        const costedTrade = finalizeClosedTradeCosts(
          evaluation.trade,
          fundingRates,
          PHASE1_CONFIG.costModel,
          fundingInterval
        );

        const closeResult = await closePaperTradeAtomically(
          costedTrade,
          evaluation.outcome!,
          evaluation.pnlPct!,
          {
            exitPrice: evaluation.exitPrice,
            exitReason: evaluation.exitReason,
            peakPnl: costedTrade.peak_pnl,
            maxDrawdownPnl: costedTrade.max_drawdown_pnl,
            lifecycle: costedTrade.lifecycle,
            risk: costedTrade.risk,
            closedAt: now,
          }
        );

        if (closeResult.closed && closeResult.signal) {
          newlyClosed.push(closeResult.signal);
        }
      } else {
        if (evaluation.changed) stageOrSlChanged = true;
        remainingPaper.push(evaluation.trade);
      }
    }

    const mergedRecentClosed = [...newlyClosed, ...recentClosed];
    const openByKey = new Map<string, Signal>();
    for (const p of remainingPaper) {
      const key = p.paperTradeKey || getPaperTradeKey(p);
      p.paperTradeKey = key;
      openByKey.set(key, p);
    }

    let freezesChanged = syncSymbolFreezesFromTrades(
      remainingPaper,
      mergedRecentClosed,
      symbolFreezeMap,
      now,
      STOP_OUT_COOLDOWN_MS
    );

    let addedPaper = 0;
    let skippedRejections = 0;
    let workingOpenTrades = [...remainingPaper];

    for (const sig of latestScanSignals) {
      const key = getPaperTradeKey(sig);
      const existingSameSignal =
        openByKey.get(key) ||
        workingOpenTrades.find((p) => p.sourceSignalId === sig.id || p.id === `${sig.id}-paper`);
      if (existingSameSignal) {
        if (!existingSameSignal.paperTradeKey) {
          existingSameSignal.paperTradeKey = key;
        }
        continue;
      }

      const ticker = tickerMap.get(sig.symbol);
      const entryRealism = evaluateEntryRealism(sig, ticker, tickerObservedAt, now, PHASE1_CONFIG);
      if (!entryRealism.allowed) {
        skippedRejections++;
        await recordRejectedSignal({
          ts: now,
          symbol: sig.symbol,
          strategy: sig.strategy || sig.strategy_name || 'default',
          side: sig.type,
          score: sig.score,
          reason: entryRealism.reason || 'ENTRY_REALISM_REJECTED',
          barCloseTime: sig.signal_bar_close_time ?? sig.timestamp,
          configHash: DEFAULT_CONFIG_HASH,
          details: {
            detail: entryRealism.detail,
            signalReferencePrice: entryRealism.signalReferencePrice,
            livePrice: entryRealism.entryPrice,
            entrySlippagePct: entryRealism.entrySlippagePct,
          },
        });
        continue;
      }

      // Portfolio & risk-manager pre-check alongside atomic DB transaction admission
      const prePortfolioCheck = portfolioRiskManager.evaluatePortfolioAdmission(
        workingOpenTrades,
        sig,
        PHASE1_CONFIG.portfolioRisk
      );
      if (!prePortfolioCheck.allowed) {
        skippedRejections++;
        await recordRejectedSignal({
          ts: now,
          symbol: sig.symbol,
          strategy: sig.strategy || sig.strategy_name || 'default',
          side: sig.type,
          score: sig.score,
          reason: prePortfolioCheck.reason || 'PORTFOLIO_CAP_REACHED',
          barCloseTime: sig.signal_bar_close_time ?? sig.timestamp,
          configHash: DEFAULT_CONFIG_HASH,
          details: {
            detail: prePortfolioCheck.detail,
            snapshot: prePortfolioCheck.snapshot,
          },
        });
        continue;
      }

      const admission = await admitPaperTradeAtomically(
        sig,
        (snapshot) => {
          const opened = simulateTrade(sig, now, {
            config: PHASE1_CONFIG,
            admissionSnapshot: snapshot,
            entryRealism: {
              signalReferencePrice: entryRealism.signalReferencePrice!,
              entryPrice: entryRealism.entryPrice!,
              entrySlippagePct: entryRealism.entrySlippagePct!,
              estimatedExecutionSlippagePct: entryRealism.estimatedExecutionSlippagePct!,
              liquidityTier: entryRealism.liquidityTier!,
            },
          });
          return markPaperTradeToMarket(opened, entryRealism.entryPrice!, now);
        },
        {
          now,
          cooldownMs: STOP_OUT_COOLDOWN_MS,
          portfolioLimits: PHASE1_CONFIG.portfolioRisk,
        }
      );

      if (!admission.admitted || !admission.trade) {
        skippedRejections++;
        if (admission.reason !== 'DUPLICATE_SIGNAL_ID') {
          await recordRejectedSignal({
            ts: now,
            symbol: sig.symbol,
            strategy: sig.strategy || sig.strategy_name || 'default',
            side: sig.type,
            score: sig.score,
            reason: admission.reason || 'ADMISSION_REJECTED',
            barCloseTime: sig.signal_bar_close_time ?? sig.timestamp,
            configHash: DEFAULT_CONFIG_HASH,
            details: {
              detail: admission.detail,
              snapshot: admission.snapshot,
            },
          });
        }
        continue;
      }

      workingOpenTrades = admission.openTradesAfter ?? [...workingOpenTrades, admission.trade];
      openByKey.set(key, admission.trade);
      addedPaper++;
    }

    for (const closed of newlyClosed) {
      if (isStopLossClosure(closed)) {
        const until = (closed.closed_at ?? now) + STOP_OUT_COOLDOWN_MS;
        if (until > (symbolFreezeMap.get(closed.symbol) || 0)) {
          symbolFreezeMap.set(closed.symbol, until);
          freezesChanged = true;
        }
      }
    }

    const shouldPersistActive =
      persistAlways ||
      newlyClosed.length > 0 ||
      addedPaper > 0 ||
      stageOrSlChanged;

    if (shouldPersistActive && (workingOpenTrades.length > 0 || openPaper.length > 0)) {
      await saveActiveSignals(workingOpenTrades, true);
    } else if (workingOpenTrades.length > 0) {
      await saveActiveSignals(workingOpenTrades, false);
    }
    if (freezesChanged) {
      await saveSymbolFreezes(Object.fromEntries(symbolFreezeMap.entries()));
    }
    if (newlyClosed.length > 0 || addedPaper > 0 || stageOrSlChanged) {
      cachedDashboard = null;
      cachedDashboardKey = '';
    }
    if (addedPaper > 0 || newlyClosed.length > 0 || skippedRejections > 0) {
      console.log(
        `[PAPER] Opened=${addedPaper}, Closed=${newlyClosed.length}, Rejected=${skippedRejections}, Active=${workingOpenTrades.length}/${PHASE1_CONFIG.portfolioRisk.maxOpenPositions}.`
      );
    }

    return {
      openTrades: workingOpenTrades,
      frozenSymbols: getFrozenSymbolsSnapshot(workingOpenTrades, now),
      closedCount: newlyClosed.length,
      openedCount: addedPaper,
    };
  });
}

async function getCachedScannerKlines(symbol: string, interval: '15m' | '1h' | '4h'): Promise<Kline[]> {
  const key = `${symbol}:${interval}`;
  const now = Date.now();
  const intervalMs = interval === '15m' ? 15 * 60_000 : interval === '1h' ? 60 * 60_000 : 4 * 60 * 60_000;
  const ttl = interval === '15m' ? 50_000 : interval === '1h' ? 4 * 60_000 : 12 * 60_000;
  const cached = klineCache.get(key);
  if (cached && cached.expires > now && cached.data.length >= REQUIRED_CANDLES) {
    return cached.data;
  }

  const fetched = await klineFetchLimit(() => fetchKlines(symbol, interval, REQUIRED_CANDLES + 1));
  const closedCandles = fetched.filter(
    (candle) => Number.isFinite(candle.time) && candle.time + intervalMs <= Date.now() - 1_000
  );
  const candles = closedCandles.slice(-REQUIRED_CANDLES);

  if (candles.length >= REQUIRED_CANDLES) {
    klineCache.set(key, {
      data: candles,
      expires: Date.now() + ttl,
    });
    return candles;
  }

  // Stale-while-revalidate fallback: if fetch failed or rate-limited but existing cached candles are valid, retain them
  if (cached && cached.data.length >= REQUIRED_CANDLES) {
    cached.expires = Date.now() + 30_000;
    return cached.data;
  }

  klineCache.set(key, {
    data: candles,
    expires: Date.now() + 15_000,
  });
  return candles;
}

let marketSentimentVibe: string = 'Initializing...';

const sendError = (res: express.Response, status: number, message: string, details?: any) => {
  res.status(status).json({ error: message, details, timestamp: Date.now() });
};

const globalLimiter = rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false });
const strictLimiter = rateLimit({ windowMs: 60_000, max: 20, standardHeaders: true, legacyHeaders: false });

let cachedDashboard: any = null;
let cachedDashboardKey: string = '';
let lastDashboardFetch = 0;

let EMERGENCY_SYSTEM_HALT = false;

const dashboardLimiter = rateLimit({ windowMs: 60_000, max: 60, standardHeaders: true, legacyHeaders: false });

async function runTasks() {
  if (EMERGENCY_SYSTEM_HALT) {
    console.warn('[SCANNER] Scanning is paused by the admin halt control.');
    return;
  }
  if (isScanRunning) {
    console.warn('[SCANNER] Previous cycle is still running; skipping overlapping invocation.');
    return;
  }

  isScanRunning = true;
  const startedAt = Date.now();
  console.log(`[SCANNER] Starting Alpha Radar V7.0 MTF cycle at ${new Date(startedAt).toISOString()}`);

  try {
    await ensureFundingPresetHydrated();
    const presetInUse = activeFundingPreset;
    const [symbols, tickers, premiumMap] = await Promise.all([
      fetchExchangeInfo(),
      fetchTickers(),
      fetchPremiumIndexMap(),
    ]);
    if (!symbols.length) throw new Error('Binance returned no active USDT perpetual symbols; keeping last scan data.');
    const tickerMap = new Map(tickers.map((ticker) => [ticker.symbol, ticker]));
    WATCHLIST = [...symbols];
    allTickers = tickers;
    marketTickers = tickers;
    lastMarketRefresh = Date.now();

    let eligibleSymbols = 0;
    let symbolsScanned = 0;
    let errors = 0;

    // Compute confirmed BTC higher-timeframe regime once per cycle (1h + 4h must agree)
    let btcTrend: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    try {
      const [btc1h, btc4h] = await Promise.all([
        getCachedScannerKlines('BTCUSDT', '1h'),
        getCachedScannerKlines('BTCUSDT', '4h'),
      ]);
      if (btc1h.length >= 50 && btc4h.length >= 50) {
        const t1h = computeEmaTrend(btc1h);
        const t4h = computeEmaTrend(btc4h);
        if (t1h !== 'NEUTRAL' && t1h === t4h) {
          btcTrend = t1h;
        }
      }
    } catch {
      btcTrend = 'NEUTRAL';
    }

    const evaluations = await Promise.all(
      symbols.map((symbol) => {
        const ticker = tickerMap.get(symbol);
        if (!ticker) {
          return Promise.resolve({
            record: { symbol, status: 'TICKER_MISSING', reason: 'No futures 24h ticker returned by Binance' },
            signal: null as Signal | null,
            fundingDiag: null as FundingExtremeCandidate | null,
          });
        }

        if (ticker.quoteVolume < MIN_QUOTE_VOLUME_USD) {
          return Promise.resolve({
            record: {
              symbol,
              status: 'LOW_LIQUIDITY',
              reason: `24h quote volume ${Math.round(ticker.quoteVolume)} below USD ${MIN_QUOTE_VOLUME_USD}`,
            },
            signal: null as Signal | null,
            fundingDiag: null as FundingExtremeCandidate | null,
          });
        }

        eligibleSymbols++;
        return scanLimit(async () => {
          try {
            const [klines15m, klines1h, klines4h] = await Promise.all([
              getCachedScannerKlines(symbol, '15m'),
              getCachedScannerKlines(symbol, '1h'),
              getCachedScannerKlines(symbol, '4h'),
            ]);
            if ([klines15m, klines1h, klines4h].some((series) => series.length < REQUIRED_CANDLES)) {
              errors++;
              return {
                record: {
                  symbol,
                  status: 'INSUFFICIENT_DATA',
                  reason: `Insufficient history: 15m=${klines15m.length}, 1h=${klines1h.length}, 4h=${klines4h.length}; each requires ${REQUIRED_CANDLES}`,
                },
                signal: null as Signal | null,
                fundingDiag: null as FundingExtremeCandidate | null,
              };
            }

            symbolsScanned++;

            const v7Result = evaluateAlphaRadarV7(symbol, klines15m, klines1h, klines4h, ticker);
            const squeezeBreakoutResult = evaluateSqueezeBreakout(symbol, klines15m, klines1h, klines4h, ticker, {
              btcTrend,
            });
            const meanReversalSignal = evaluatePumpRejection(symbol, klines15m, ticker);

            const premium = premiumMap.get(symbol);
            const prevRate = prevFundingRatesSnapshot.get(symbol);
            let oiVelocity: number | null | undefined = undefined;
            if (
              ENABLE_FUNDING_SQUEEZE &&
              premium &&
              isFundingPreScreenCandidate(premium.fundingRate, ticker, presetInUse)
            ) {
              const oiSnap = await fetchSelectiveOpenInterestVelocity(symbol);
              oiVelocity = oiSnap ? oiSnap.oiVelocity4h : null;
            }

            const fundingResult =
              ENABLE_FUNDING_SQUEEZE && premium
                ? evaluateFundingSqueeze(symbol, klines15m, ticker, premium.fundingRate, prevRate, {
                    klines1h,
                    klines4h,
                    markPrice: premium.markPrice,
                    indexPrice: premium.indexPrice,
                    basisPct: premium.basisPct,
                    minutesToSettlement: premium.minutesToSettlement,
                    oiVelocity,
                    preset: presetInUse,
                    btcTrend,
                  })
                : null;

            const fundingDiag: FundingExtremeCandidate | null =
              ENABLE_FUNDING_SQUEEZE && premium && fundingResult
                ? {
                    symbol,
                    side:
                      fundingResult.side ??
                      (premium.fundingRate < 0 ? 'LONG' : premium.fundingRate > 0 ? 'SHORT' : 'NEUTRAL'),
                    fundingRate: premium.fundingRate,
                    basisPct: premium.basisPct,
                    minutesToSettlement: premium.minutesToSettlement,
                    oiVelocity: oiVelocity ?? null,
                    score: fundingResult.score,
                    gateStage: fundingResult.gateStage,
                    status: fundingResult.status,
                    reason: fundingResult.reason,
                  }
                : null;

            const candidates: Signal[] = [];
            if (v7Result.signal) candidates.push(v7Result.signal);
            if (squeezeBreakoutResult.signal) candidates.push(squeezeBreakoutResult.signal);
            if (meanReversalSignal) candidates.push(meanReversalSignal);
            if (ENABLE_FUNDING_SQUEEZE && fundingResult?.signal) candidates.push(fundingResult.signal);
            candidates.sort((a, b) => b.score - a.score);
            const bestSignal = candidates[0] ?? null;
            const suppressedCandidates = candidates.slice(1);

            const primaryStatus = bestSignal
              ? 'SIGNAL'
              : v7Result.status === 'NO_SIGNAL'
                ? 'NO_SIGNAL'
                : v7Result.status;
            const primaryReason = bestSignal ? bestSignal.reason : v7Result.reason;

            return {
              record: {
                symbol,
                status: primaryStatus,
                score: bestSignal?.score,
                side: bestSignal?.type,
                reason: primaryReason,
                signal: bestSignal,
                engines: {
                  v7: v7Result.status,
                  squeezeBreakout: squeezeBreakoutResult.status,
                  meanReversal: meanReversalSignal ? 'SIGNAL' : 'NO_SIGNAL',
                  fundingSqueeze: ENABLE_FUNDING_SQUEEZE ? (fundingResult?.status ?? 'SKIPPED') : 'DISABLED',
                },
              },
              signal: bestSignal,
              suppressedCandidates,
              fundingDiag,
            };
          } catch (error: any) {
            errors++;
            return {
              record: { symbol, status: 'ERROR', reason: String(error?.message || error).slice(0, 500) },
              signal: null as Signal | null,
              fundingDiag: null as FundingExtremeCandidate | null,
            };
          }
        });
      })
    );

    prevFundingRatesSnapshot = new Map(
      Array.from(premiumMap.entries()).map(([sym, snap]) => [sym, snap.fundingRate])
    );

    const finishedAt = Date.now();
    const breakdown = emptyGateBreakdown();
    const diagCandidates: FundingExtremeCandidate[] = [];
    for (const ev of evaluations) {
      const fd = ev.fundingDiag;
      if (!fd) continue;
      if (fd.gateStage in breakdown) {
        breakdown[fd.gateStage as FundingGateStage]++;
      }
      diagCandidates.push(fd);
    }
    const presetCfg = resolveFundingPreset(presetInUse);
    const extremeFundingCount = diagCandidates.filter(
      (d) => Math.abs(d.fundingRate) >= presetCfg.minAbsFundingRate
    ).length;
    diagCandidates.sort((a, b) => Math.abs(b.fundingRate) - Math.abs(a.fundingRate));

    latestFundingDiagnostics = {
      activePreset: presetInUse,
      evaluatedSymbols: diagCandidates.length,
      extremeFundingCount,
      gateBreakdown: breakdown,
      extremeCandidates: diagCandidates.slice(0, 15),
      lastUpdated: finishedAt,
    };

    const records = evaluations.map((result) => result.record);
    latestScanSignals = evaluations
      .map((result) => result.signal)
      .filter((signal): signal is Signal => Boolean(signal))
      .sort((a, b) => b.score - a.score);
    lastScanTime = finishedAt;
    latestScanSummary = {
      id: `scan-${startedAt}`,
      startedAt,
      finishedAt,
      symbolsTotal: symbols.length,
      symbolsScanned,
      eligibleSymbols,
      signalsFound: latestScanSignals.length,
      errors,
    };

    try {
      await saveScannerRun(records as any, latestScanSummary);
    } catch (dbError: any) {
      console.error('[SCANNER] Failed to persist scan cycle:', dbError?.message || dbError);
    }

    // Record suppressed competing signals without altering bestSignal selection
    for (const ev of evaluations) {
      const best = ev.signal;
      const suppressedList = (ev as any).suppressedCandidates as Signal[] | undefined;
      if (!best || !suppressedList?.length) continue;
      for (const sup of suppressedList) {
        await recordSuppressedSignal({
          ts: finishedAt,
          signal: sup,
          winningStrategy: best.strategy || best.strategy_name || 'default',
          winningScore: best.score,
          configHash: DEFAULT_CONFIG_HASH,
        });
      }
    }

    // Paper-trading tracker (simulated only — never submits exchange orders)
    try {
      await syncPaperTradesState(tickers, finishedAt, true, lastMarketRefresh);
    } catch (paperErr: any) {
      console.error('[PAPER] Failed to update paper trades:', paperErr?.message || paperErr);
    }

    marketSentimentVibe = 'V7.0 multi-timeframe scanner only';
    cachedDashboard = null;
    cachedDashboardKey = '';
    console.log(
      `[SCANNER] Cycle complete: symbols=${symbols.length}, liquid=${eligibleSymbols}, ` +
        `evaluated=${symbolsScanned}, signals=${latestScanSignals.length}, skipped=${errors}, ` +
        `duration=${((finishedAt - startedAt) / 1000).toFixed(1)}s`
    );
  } catch (error: any) {
    console.error('[SCANNER] Cycle failed; no execution was attempted:', error?.message || error);
  } finally {
    isScanRunning = false;
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.set('trust proxy', 1);

  app.use(
    cors({
      origin: true,
      credentials: true,
      allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
    })
  );
  app.use(compression());
  app.use(express.json());
  app.use('/api/', globalLimiter);

  async function getEnrichedSignalsAndOpenTrades() {
    const { openTrades, frozenSymbols } = await syncPaperTradesState(marketTickers, Date.now(), false);

    const matchedTradeIds = new Set<string>();
    const findMatch = (sig: Signal): Signal | undefined => {
      const key = getPaperTradeKey(sig);
      const match = openTrades.find(
        (p) => p.paperTradeKey === key || p.sourceSignalId === sig.id || p.id === `${sig.id}-paper`
      );
      if (match) matchedTradeIds.add(match.id);
      return match;
    };

    const enrichedFromScan = latestScanSignals.map((sig) => {
      const match = findMatch(sig);
      if (!match) return sig;
      return {
        ...sig,
        mode: 'PAPER' as const,
        opened_at: match.opened_at ?? sig.opened_at,
        currentPrice: match.currentPrice ?? sig.price,
        pnl: match.pnl ?? 0,
        peak_pnl: match.peak_pnl,
        max_drawdown_pnl: match.max_drawdown_pnl,
        pnlHistory: match.pnlHistory,
        lifecycle: match.lifecycle || { status: 'OPEN' as const },
        risk: match.risk || sig.risk,
      };
    });

    // Ensure earlier open paper trades remain visible & live-updated in the UI feed even after newer scan cycles
    const carriedOpenTrades = openTrades.filter((t) => !matchedTradeIds.has(t.id));
    const signals = [...carriedOpenTrades, ...enrichedFromScan].sort((a, b) => {
      const aTime = a.opened_at ?? a.timestamp ?? 0;
      const bTime = b.opened_at ?? b.timestamp ?? 0;
      if (bTime !== aTime) return bTime - aTime;
      return (b.score ?? 0) - (a.score ?? 0);
    });

    return { signals, openTrades, frozenSymbols };
  }

  app.get('/api/health', (_req, res) => {
    res.status(200).json({ status: 'healthy', mode: 'SCANNER_ONLY', scannerOnly: true });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthRequest, res) => {
    res.json({
      uid: req.user?.uid,
      email: req.user?.email || '',
    });
  });

  app.get('/api/signals', requireAuth, async (req, res) => {
    const limitHistory = Math.min(parseInt(req.query.limit as string) || 50, 500);
    const offset = parseInt(req.query.offset as string) || 0;
    try {
      const [history, { signals, openTrades, frozenSymbols }] = await Promise.all([
        getSignalHistory(limitHistory, offset),
        getEnrichedSignalsAndOpenTrades(),
      ]);
      res.json({
        mode: 'SCANNER_ONLY',
        scannerOnly: SCANNER_ONLY,
        signals,
        openTrades,
        frozenSymbols,
        scanSummary: latestScanSummary,
        history,
        lastScanTime,
      });
    } catch (e) {
      sendError(res, 500, 'Failed to fetch signals');
    }
  });

  app.get('/api/paper-trades/records', requireAuth, async (req, res) => {
    const limitHistory = Math.min(parseInt(req.query.limit as string) || 2000, 5000);
    try {
      const [{ openTrades, frozenSymbols }, allHistory, totalClosedCount] = await Promise.all([
        syncPaperTradesState(marketTickers, Date.now(), false),
        getSignalHistory(limitHistory, 0),
        getSignalHistoryCount(),
      ]);

      const closedRecords = allHistory.filter((s) => Boolean(s.outcome));
      const validGrossRecords = closedRecords.filter(
        (s) => typeof s.final_pnl === 'number' && Number.isFinite(s.final_pnl)
      );
      const wins = validGrossRecords.filter((s) => s.final_pnl! > 0);
      const losses = validGrossRecords.filter((s) => s.final_pnl! < 0);
      const grossProfit = wins.reduce((sum, s) => sum + s.final_pnl!, 0);
      const grossLoss = Math.abs(losses.reduce((sum, s) => sum + s.final_pnl!, 0));
      const realizedPnL = validGrossRecords.reduce((sum, s) => sum + s.final_pnl!, 0);
      const unrealizedPnL = openTrades.reduce(
        (sum, t) => sum + (typeof t.pnl === 'number' && Number.isFinite(t.pnl) ? t.pnl : 0),
        0
      );
      const durations = closedRecords
        .map((s) => s.duration_mins)
        .filter((d): d is number => typeof d === 'number' && Number.isFinite(d));
      const avgHoldMins =
        durations.length > 0
          ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)
          : 0;
      const pnls = validGrossRecords.map((s) => s.final_pnl!);
      const netAfterCosts = getNetAfterCostsPerformanceStats(closedRecords);
      const provisionalCount = closedRecords.filter(
        (s) =>
          typeof s.final_pnl !== 'number' ||
          !Number.isFinite(s.final_pnl) ||
          s.funding_accounting_status === 'INCOMPLETE' ||
          typeof s.final_pnl_net_pct !== 'number' ||
          !Number.isFinite(s.final_pnl_net_pct)
      ).length;

      res.json({
        mode: 'SCANNER_ONLY',
        scannerOnly: SCANNER_ONLY,
        openTrades,
        closedRecords,
        totalClosedCount,
        frozenSymbols,
        summary: {
          openCount: openTrades.length,
          closedCount: closedRecords.length,
          finalizedGrossCount: validGrossRecords.length,
          provisionalCount,
          wins: validGrossRecords.filter((s) => s.outcome === 'TP').length,
          losses: validGrossRecords.filter((s) => s.outcome === 'SL').length,
          expired: validGrossRecords.filter((s) => s.outcome === 'EXPIRED').length,
          manual: validGrossRecords.filter((s) => s.outcome === 'MANUAL').length,
          winRate: validGrossRecords.length > 0
            ? (validGrossRecords.filter((s) => s.outcome === 'TP').length / validGrossRecords.length) * 100
            : null,
          realizedPnL,
          unrealizedPnL,
          combinedPnL: realizedPnL + unrealizedPnL,
          profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 999 : 0,
          avgHoldMins,
          bestTradePnl: pnls.length > 0 ? Math.max(...pnls) : 0,
          worstTradePnl: pnls.length > 0 ? Math.min(...pnls) : 0,
          tp1ReachedCount: closedRecords.filter((s) => Boolean(s.lifecycle?.tp1_hit_at)).length,
          tp2ReachedCount: closedRecords.filter((s) => Boolean(s.lifecycle?.tp2_hit_at)).length,
          netAfterCosts,
        },
        lastUpdated: Date.now(),
      });
    } catch (e: any) {
      sendError(res, 500, 'Failed to load paper trade records', e?.message);
    }
  });

  app.post('/api/paper-trades/:id/close', requireAuth, strictLimiter, async (req, res) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!targetId) {
        return sendError(res, 400, 'Missing paper trade ID');
      }

      const result = await paperSyncMutex.runExclusive(async () => {
        const now = Date.now();
        const openPaper = await getActiveSignals();
        const target = openPaper.find(
          (t) => t.id === targetId || t.sourceSignalId === targetId
        );
        if (!target) {
          return null;
        }

        let livePrice = target.currentPrice ?? target.price;
        try {
          const freshTickers = await fetchTickers();
          if (freshTickers.length > 0) {
            marketTickers = freshTickers;
            allTickers = freshTickers;
            lastMarketRefresh = now;
            const match = freshTickers.find((t) => t.symbol === target.symbol);
            if (match && Number.isFinite(match.price) && match.price > 0) {
              livePrice = match.price;
            }
          }
        } catch {
          // Use last marked price if Binance ticker fetch fails transiently
        }

        const { trade: closedTrade, exitPrice, pnlPct } = closePaperTradeManually(target, livePrice, now);
        let fundingRates: Awaited<ReturnType<typeof fetchHistoricalFundingRates>> | null = null;
        let fundingInterval: number | null | undefined = undefined;
        try {
          const openedAt = closedTrade.opened_at ?? closedTrade.timestamp ?? now;
          [fundingRates, fundingInterval] = await Promise.all([
            fetchHistoricalFundingRates(closedTrade.symbol, openedAt, now),
            fetchFundingIntervalHours(closedTrade.symbol),
          ]);
        } catch {
          fundingRates = null;
          fundingInterval = null;
        }
        const costedClosed = finalizeClosedTradeCosts(
          closedTrade,
          fundingRates,
          PHASE1_CONFIG.costModel,
          fundingInterval
        );

        const closeResult = await closePaperTradeAtomically(costedClosed, 'MANUAL', pnlPct, {
          exitPrice,
          exitReason: 'MANUAL_CLOSE',
          peakPnl: costedClosed.peak_pnl,
          maxDrawdownPnl: costedClosed.max_drawdown_pnl,
          lifecycle: costedClosed.lifecycle,
          risk: costedClosed.risk,
          closedAt: now,
        });

        const persistedClosed = closeResult.signal ?? costedClosed;
        await ensureFreezesHydrated(now);
        if (isStopLossClosure(persistedClosed)) {
          const until = (persistedClosed.closed_at ?? now) + STOP_OUT_COOLDOWN_MS;
          if (until > (symbolFreezeMap.get(persistedClosed.symbol) || 0)) {
            symbolFreezeMap.set(persistedClosed.symbol, until);
            await saveSymbolFreezes(Object.fromEntries(symbolFreezeMap.entries()));
          }
        }

        const remaining = await getActiveSignals();
        cachedDashboard = null;
        cachedDashboardKey = '';
        return { closedRecord: persistedClosed, openTrades: remaining };
      });

      if (!result) {
        return sendError(res, 404, 'Open simulated paper trade not found');
      }

      res.json({ success: true, scannerOnly: SCANNER_ONLY, ...result });
    } catch (e: any) {
      sendError(res, 500, 'Failed to close simulated paper trade', e?.message);
    }
  });

  app.get('/api/status', requireAuth, async (_req, res) => {
    let binanceOk = false;
    try {
      const tickers = await fetchTickers();
      binanceOk = tickers.length > 0;
    } catch {
      /* ignore */
    }

    res.status(200).json({
      status: EMERGENCY_SYSTEM_HALT ? 'HALTED' : 'OK',
      mode: 'SCANNER_ONLY',
      scannerOnly: SCANNER_ONLY,
      scanIntervalMs: SCAN_INTERVAL_MS,
      requiredCandlesPerTimeframe: REQUIRED_CANDLES,
      timeframes: { entry: '15m', confirmation: '1h', macro: '4h' },
      scanSummary: latestScanSummary,
      scanning: !EMERGENCY_SYSTEM_HALT,
      lastScanTime,
      watchlistCount: WATCHLIST.length,
      lastMarketRefresh,
      newsStatus: getNewsHealth() ? 'OK' : 'DEGRADED',
      marketVibe: marketSentimentVibe,
      binance: binanceOk ? 'connected' : 'error',
      timestamp: Date.now(),
    });
  });

  app.get('/api/strategies/funding/diagnostics', requireAuth, async (_req, res) => {
    try {
      const activeId = await ensureFundingPresetHydrated();
      let diagnostics = latestFundingDiagnostics;

      if (diagnostics.extremeCandidates.length === 0) {
        const premiumMap = await fetchPremiumIndexMap();
        const presetCfg = resolveFundingPreset(activeId);
        const liveList: FundingExtremeCandidate[] = Array.from(premiumMap.values())
          .sort((a, b) => Math.abs(b.fundingRate) - Math.abs(a.fundingRate))
          .slice(0, 15)
          .map((snap) => ({
            symbol: snap.symbol,
            side: snap.fundingRate < 0 ? 'LONG' : snap.fundingRate > 0 ? 'SHORT' : 'NEUTRAL',
            fundingRate: snap.fundingRate,
            basisPct: snap.basisPct,
            minutesToSettlement: snap.minutesToSettlement,
            oiVelocity: null,
            gateStage:
              Math.abs(snap.fundingRate) >= presetCfg.minAbsFundingRate ? 'PENDING_SCAN' : 'FUNDING_RATE',
            status: 'NO_SIGNAL',
            reason:
              Math.abs(snap.fundingRate) >= presetCfg.minAbsFundingRate
                ? 'Awaiting next 60s full multi-timeframe cycle'
                : `Funding rate |${(snap.fundingRate * 100).toFixed(4)}%| below threshold`,
          }));
        diagnostics = {
          ...diagnostics,
          activePreset: activeId,
          extremeFundingCount: Array.from(premiumMap.values()).filter(
            (s) => Math.abs(s.fundingRate) >= presetCfg.minAbsFundingRate
          ).length,
          extremeCandidates: liveList,
          lastUpdated: Date.now(),
        };
      }

      res.json({
        activePreset: activeId,
        presetConfig: resolveFundingPreset(activeId),
        presets: Object.values(FUNDING_PRESETS),
        diagnostics,
      });
    } catch (e: any) {
      sendError(res, 500, 'Failed to fetch funding diagnostics', e?.message);
    }
  });

  app.post(
    '/api/strategies/funding/preset',
    requireAuth,
    strictLimiter,
    [body('presetId').isString().isIn(['strict_sniper', 'balanced', 'pre_settlement'])],
    async (req, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ error: 'Invalid funding presetId', errors: errors.array() });
      }
      try {
        const presetId = req.body.presetId as FundingPresetId;
        activeFundingPreset = presetId;
        fundingPresetHydrated = true;
        latestFundingDiagnostics.activePreset = presetId;
        await saveFundingPreset(presetId);
        cachedDashboard = null;
        cachedDashboardKey = '';
        res.json({
          success: true,
          activePreset: presetId,
          presetConfig: resolveFundingPreset(presetId),
          presets: Object.values(FUNDING_PRESETS),
        });
      } catch (e: any) {
        sendError(res, 500, 'Failed to save funding preset', e?.message);
      }
    }
  );

  app.get('/api/analytics', requireAuth, async (req, res) => {
    try {
      const mode = req.query.mode as 'LIVE' | 'PAPER' | undefined;
      res.json(await computeAnalytics(mode));
    } catch {
      sendError(res, 500, 'Analytics failure');
    }
  });

  app.get('/api/dashboard-refresh', requireAuth, dashboardLimiter, async (req, res) => {
    try {
      const analyticsMode = (req.query.analyticsMode as 'LIVE' | 'PAPER' | 'ALL' | undefined) || 'ALL';
      const forceRefresh = req.query.force === '1';
      if (
        !forceRefresh &&
        cachedDashboard &&
        cachedDashboardKey === analyticsMode &&
        Date.now() - lastDashboardFetch < 5000
      ) {
        return res.json({ ...cachedDashboard, source: 'cache-immediate' });
      }

      const limitHistory = 500;

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 15000);

      const [history, analytics, paperState] = await Promise.allSettled([
        getSignalHistory(limitHistory, 0),
        computeAnalytics(analyticsMode === 'ALL' ? undefined : analyticsMode),
        getEnrichedSignalsAndOpenTrades(),
      ]);

      clearTimeout(timeoutId);

      const historyData = history.status === 'fulfilled' ? history.value : [];
      const analyticsData =
        analytics.status === 'fulfilled'
          ? analytics.value
          : ({ overview: { winRate: 0, totalPnL: 0 } } as any);
      const enrichedSignals = paperState.status === 'fulfilled' ? paperState.value.signals : latestScanSignals;
      const openTrades = paperState.status === 'fulfilled' ? paperState.value.openTrades : [];
      const frozenSymbols = paperState.status === 'fulfilled' ? paperState.value.frozenSymbols : [];

      const shortsBySymbol = new Map<string, {
        symbol: string;
        pump_pct: number;
        current_change: number;
        rotation_days: number;
        pump_timestamp: number;
        last_price: number;
        vci: number;
        vci_status: 'kill-zone' | 'weakening' | 'expansion';
      }>();
      for (const signal of enrichedSignals) {
        if (signal.type !== 'SHORT') continue;
        const candidate = {
          symbol: signal.symbol,
          pump_pct: signal.score,
          current_change: signal.indicators.candle_pct,
          rotation_days: 0,
          pump_timestamp: signal.timestamp,
          last_price: signal.price,
          vci: signal.vci || 0,
          vci_status:
            (signal.vci || 0) >= 80
              ? ('kill-zone' as const)
              : (signal.vci || 0) >= 65
                ? ('weakening' as const)
                : ('expansion' as const),
        };
        const existing = shortsBySymbol.get(signal.symbol);
        if (
          !existing ||
          candidate.pump_pct > existing.pump_pct ||
          (candidate.pump_pct === existing.pump_pct && candidate.pump_timestamp > existing.pump_timestamp)
        ) {
          shortsBySymbol.set(signal.symbol, candidate);
        }
      }
      const shorts = Array.from(shortsBySymbol.values());

      const response = {
        mode: 'SCANNER_ONLY',
        scannerOnly: SCANNER_ONLY,
        signals: enrichedSignals,
        openTrades,
        frozenSymbols,
        scanSummary: latestScanSummary,
        history: historyData,
        market: marketTickers,
        analytics: analyticsData,
        shorts,
        status: {
          status: EMERGENCY_SYSTEM_HALT ? 'HALTED' : 'OK',
          mode: 'SCANNER_ONLY',
          scannerOnly: SCANNER_ONLY,
          scanIntervalMs: SCAN_INTERVAL_MS,
          requiredCandlesPerTimeframe: REQUIRED_CANDLES,
          timeframes: { entry: '15m', confirmation: '1h', macro: '4h' },
          scanSummary: latestScanSummary,
          scanning: !EMERGENCY_SYSTEM_HALT,
          lastScanTime,
          watchlistCount: WATCHLIST.length,
          lastMarketRefresh,
          newsStatus: getNewsHealth() ? 'OK' : 'DEGRADED',
          marketVibe: marketSentimentVibe,
          binance: (allTickers || []).length > 0 ? 'connected' : 'error',
          timestamp: Date.now(),
        },
        lastScanTime,
      };

      cachedDashboard = response;
      cachedDashboardKey = analyticsMode;
      lastDashboardFetch = Date.now();
      res.json({ ...response, source: 'live' });
    } catch (e: any) {
      console.error('[API] Dashboard refresh failed:', e.message || e);
      if (cachedDashboard) {
        return res.json({ ...cachedDashboard, source: 'error-fallback', error: e.message });
      }
      sendError(res, 500, e.message || 'Dashboard refresh failure');
    }
  });

  app.get('/api/performance/weekly', requireAuth, async (_req, res) => {
    try {
      const perf = await (await import('./src/lib/performance')).getWeeklyPerformance();
      res.json(perf);
    } catch {
      sendError(res, 500, 'Failed to fetch weekly performance');
    }
  });

  app.get('/api/market', requireAuth, (_req, res) => {
    res.json(marketTickers);
  });

  app.get('/api/chart/:symbol', requireAuth, async (req, res) => {
    try {
      const klines = await fetchKlines(req.params.symbol, '15m', 150);
      res.json(klines);
    } catch {
      sendError(res, 500, 'Failed to fetch chart data');
    }
  });

  app.post('/api/webhook/test', requireAuth, (req, res) => {
    const payload = req.body;
    console.log('[WEBHOOK REACHED] Payload:', payload);
    res.json({ success: true, message: 'Webhook received' });
  });

  app.get('/api/short-candidates', requireAuth, (_req, res) => {
    const results = latestScanSignals
      .filter((signal) => signal.type === 'SHORT')
      .map((signal) => ({
        symbol: signal.symbol,
        pump_pct: signal.score,
        current_change: signal.indicators.candle_pct,
        rotation_days: 0,
        pump_timestamp: signal.timestamp,
        last_price: signal.price,
        vci: signal.vci || 0,
        vci_status:
          (signal.vci || 0) >= 80
            ? 'kill-zone'
            : (signal.vci || 0) >= 65
              ? 'weakening'
              : 'expansion',
      }));
    res.json(results);
  });

  app.get('/api/watchlist', requireAuth, async (req: AuthRequest, res) => {
    try {
      const userList = await getWatchlistApi(req.user!.uid);
      res.json(userList);
    } catch {
      sendError(res, 500, 'Failed to fetch watchlist');
    }
  });

  app.post(
    '/api/watchlist',
    requireAuth,
    strictLimiter,
    [body('symbol').isString().trim().notEmpty().isLength({ min: 5, max: 20 }).toUpperCase()],
    async (req: AuthRequest, res) => {
      const errors = validationResult(req);
      if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

      try {
        const { symbol } = req.body;
        await addToWatchlistApi(req.user!.uid, symbol);
        const userList = await getWatchlistApi(req.user!.uid);
        res.json({ success: true, watchlist: userList });
      } catch {
        sendError(res, 500, 'Failed to add to watchlist');
      }
    }
  );

  app.delete('/api/watchlist/:symbol', requireAuth, strictLimiter, async (req: AuthRequest, res) => {
    try {
      const symbol = String(req.params.symbol || '').toUpperCase();
      await removeFromWatchlistApi(req.user!.uid, symbol);
      const userList = await getWatchlistApi(req.user!.uid);
      res.json({ success: true, watchlist: userList });
    } catch {
      sendError(res, 500, 'Failed to remove from watchlist');
    }
  });

  app.post('/api/signals/:id/close', requireAuth, strictLimiter, (_req, res) => {
    res.status(409).json({ error: 'Scanner-only mode does not manage positions.', scannerOnly: true });
  });

  app.post('/api/panic-close', requireAuth, strictLimiter, async (_req, res) => {
    EMERGENCY_SYSTEM_HALT = true;
    console.warn('[SCANNER] Admin halt enabled; no exchange positions are managed.');
    res.json({ success: true, scannerOnly: true, message: 'Scanner paused. No exchange orders or positions were managed.' });
  });

  app.post('/api/admin/resume', requireAuth, strictLimiter, async (_req, res) => {
    EMERGENCY_SYSTEM_HALT = false;
    console.log('[ADMIN] Scanner resumed. No exchange trading is enabled.');
    res.json({ success: true, scannerOnly: true, message: 'V7.0 scanning resumed. Order execution remains disabled.' });
  });

  app.get('/api/admin/diagnostics', requireAuth, async (_req, res) => {
    res.json({
      mode: 'SCANNER_ONLY',
      exchangeOrderExecution: 'DISABLED',
      exchangePositionManagement: 'DISABLED',
      scanSummary: latestScanSummary,
    });
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const schemaBoot = await ensureDatabaseSchema();
  resetPhase1DbCapabilityCache();
  const dbCaps = await detectPhase1DbCapabilities();
  if (schemaBoot.ok) {
    console.log(
      `[BOOT] PostgreSQL schema verified/initialized (activePhase1=${dbCaps.activeHasPhase1Cols}, signalsPhase1=${dbCaps.signalsHasPhase1Cols}, costSource=${dbCaps.signalsHasCostSourceCol}, rejectedTable=${dbCaps.hasRejectedSignalsTable}, suppressedTable=${dbCaps.hasSuppressedSignalsTable}).`
    );
  } else {
    console.warn(
      `[BOOT] PostgreSQL schema partially initialized (${schemaBoot.error}); capabilities=(activePhase1=${dbCaps.activeHasPhase1Cols}, signalsPhase1=${dbCaps.signalsHasPhase1Cols}, costSource=${dbCaps.signalsHasCostSourceCol}, rejectedTable=${dbCaps.hasRejectedSignalsTable}, suppressedTable=${dbCaps.hasSuppressedSignalsTable}).`
    );
  }

  try {
    const [seededSignals, seededCycle] = await Promise.all([
      getLatestScannerSignals(100),
      getLatestScanCycle(),
    ]);
    if (seededSignals.length > 0) {
      latestScanSignals = seededSignals;
    }
    if (seededCycle) {
      latestScanSummary = seededCycle;
      lastScanTime = seededCycle.finishedAt || 0;
    }
  } catch (seedErr: any) {
    console.warn('[BOOT] Could not pre-hydrate scanner state from DB:', seedErr?.message || seedErr);
  }

  console.log('[SAFETY] SCANNER_ONLY is permanently enabled in this deployment; live orders are disabled.');
  let scanTimer: NodeJS.Timeout | undefined;
  let paperMonitorTimer: NodeJS.Timeout | undefined;
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
    void runTasks().catch((error) => console.error('[SCANNER] Initial scan failed:', error));
    scanTimer = setInterval(() => {
      void runTasks().catch((error) => console.error('[SCANNER] Scheduled scan failed:', error));
    }, SCAN_INTERVAL_MS);
    paperMonitorTimer = setInterval(() => {
      if (isScanRunning || EMERGENCY_SYSTEM_HALT) return;
      void syncPaperTradesState(undefined, Date.now(), false).catch((error) =>
        console.error('[PAPER] Background paper monitor failed:', error)
      );
    }, PAPER_MONITOR_INTERVAL_MS);
  });

  let shuttingDown = false;
  const shutdown = (signalName: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[SHUTDOWN] Received ${signalName}; stopping scanner timers and draining connections.`);
    if (scanTimer) clearInterval(scanTimer);
    if (paperMonitorTimer) clearInterval(paperMonitorTimer);

    const forceTimer = setTimeout(() => {
      console.warn('[SHUTDOWN] Graceful shutdown timed out; forcing exit.');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    server.close(async () => {
      try {
        await closePool();
        console.log('[SHUTDOWN] HTTP server and PostgreSQL pool closed cleanly.');
        process.exit(0);
      } catch (closeErr: any) {
        console.error('[SHUTDOWN] Error closing PostgreSQL pool:', closeErr?.message || closeErr);
        process.exit(1);
      }
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

startServer().catch((error: any) => {
  console.error('[BOOT] Fatal scanner startup failure:', error?.message || error);
  process.exit(1);
});
