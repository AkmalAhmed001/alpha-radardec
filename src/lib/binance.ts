import axios from 'axios';
import { Kline, Ticker } from '../types';

const BINANCE_REST = 'https://fapi.binance.com';

// ---------------------------------------------------------------------------
// Rate Limit & Cooldown Coordinator
// Binance Futures IP limit is 2400 weight/min.
// ---------------------------------------------------------------------------
let lastRequestTime = 0;
let minRequestIntervalMs = 35; // Default pace: ~28 req/s across all concurrent workers
let rateLimitCooldownUntil = 0;
let lastCooldownWarnTime = 0;
let lastUsedWeight1m = 0;

// In-memory fallback cache so rate-limited cycles never suffer data loss
const klineFallbackCache = new Map<string, Kline[]>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function acquireRateLimitSlot(): Promise<boolean> {
  const now = Date.now();
  if (now < rateLimitCooldownUntil) {
    const remainingSec = Math.ceil((rateLimitCooldownUntil - now) / 1000);
    if (now - lastCooldownWarnTime > 15_000) {
      console.warn(`[BINANCE] Rate-limit cooldown active (${remainingSec}s remaining). Serving cached data.`);
      lastCooldownWarnTime = now;
    }
    return false; // Do not hit Binance during active cooldown
  }

  const elapsed = now - lastRequestTime;
  if (elapsed < minRequestIntervalMs) {
    await sleep(minRequestIntervalMs - elapsed);
  }
  lastRequestTime = Date.now();
  return true;
}

function handleResponseHeaders(headers: any) {
  if (!headers) return;
  const weight = parseInt(headers['x-mbx-used-weight-1m'] ?? '0', 10);
  if (weight > 0) {
    lastUsedWeight1m = weight;
    if (weight > 2000) {
      minRequestIntervalMs = 120; // Drastically slow down when near 2400 cap
    } else if (weight > 1600) {
      minRequestIntervalMs = 65;
    } else {
      minRequestIntervalMs = 35;
    }
  }
}

function handleRateLimitError(error: any): void {
  if (error?.response?.status === 429) {
    const retryAfter = parseInt(error.response.headers?.['retry-after'] ?? '30', 10);
    const cooldownSec = Math.max(15, Math.min(retryAfter, 120));
    rateLimitCooldownUntil = Date.now() + cooldownSec * 1000;
    const now = Date.now();
    if (now - lastCooldownWarnTime > 15_000) {
      console.warn(`[BINANCE] Rate limit 429 received. Cooldown engaged for ${cooldownSec}s.`);
      lastCooldownWarnTime = now;
    }
  }
}

export function getBinanceRateLimitStatus() {
  const now = Date.now();
  return {
    isCooldownActive: now < rateLimitCooldownUntil,
    cooldownRemainingSec: Math.max(0, Math.ceil((rateLimitCooldownUntil - now) / 1000)),
    lastUsedWeight1m,
    minRequestIntervalMs,
  };
}

export async function fetchKlines(
  symbol: string,
  interval: string = '15m',
  limit: number = 200
): Promise<Kline[]> {
  const cacheKey = `${symbol}:${interval}`;

  const canRequest = await acquireRateLimitSlot();
  if (!canRequest) {
    return klineFallbackCache.get(cacheKey) || [];
  }

  try {
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/klines`, {
      params: { symbol, interval, limit },
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 8000,
    });

    handleResponseHeaders(response.headers);

    const parsed: Kline[] = response.data.map((k: any[]) => ({
      time: k[0],
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));

    if (parsed.length > 0) {
      klineFallbackCache.set(cacheKey, parsed);
    }

    return parsed;
  } catch (error: any) {
    handleRateLimitError(error);

    // If rate-limited or transient network error, fall back gracefully to last known klines
    const fallback = klineFallbackCache.get(cacheKey);
    if (fallback && fallback.length > 0) {
      return fallback;
    }

    if (error?.response?.status !== 429) {
      console.warn(`[BINANCE] Futures klines failed for ${symbol} ${interval}: ${error.message}`);
    }
    return [];
  }
}

let cachedExchangeInfo: string[] = [];
let lastExchangeInfoFetch = 0;
const EXCHANGE_INFO_TTL = 3600 * 1000; // 1 hour cache

export async function fetchExchangeInfo(): Promise<string[]> {
  if (cachedExchangeInfo.length > 0 && Date.now() - lastExchangeInfoFetch < EXCHANGE_INFO_TTL) {
    return cachedExchangeInfo;
  }
  try {
    const canRequest = await acquireRateLimitSlot();
    if (!canRequest && cachedExchangeInfo.length > 0) {
      return cachedExchangeInfo;
    }

    const response = await axios.get(`${BINANCE_REST}/fapi/v1/exchangeInfo`, { timeout: 10000 });
    handleResponseHeaders(response.headers);

    const result: string[] = response.data.symbols
      .filter(
        (contract: any) =>
          contract.status === 'TRADING' &&
          contract.contractType === 'PERPETUAL' &&
          contract.quoteAsset === 'USDT' &&
          typeof contract.symbol === 'string' &&
          contract.symbol.endsWith('USDT')
      )
      .map((contract: any) => contract.symbol);

    if (result.length > 0) {
      cachedExchangeInfo = result;
      lastExchangeInfoFetch = Date.now();
    }
    return result;
  } catch (error: any) {
    handleRateLimitError(error);
    console.error('[BINANCE] Futures exchange-info fetch failed:', error.message);
    return cachedExchangeInfo;
  }
}

let cachedTickers: Ticker[] = [];
let lastTickerFetch = 0;
const TICKER_CACHE_TTL = 10000; // 10 seconds cache

export async function fetchTickers(): Promise<Ticker[]> {
  if (cachedTickers.length > 0 && Date.now() - lastTickerFetch < TICKER_CACHE_TTL) {
    return cachedTickers;
  }

  try {
    const canRequest = await acquireRateLimitSlot();
    if (!canRequest && cachedTickers.length > 0) {
      return cachedTickers;
    }

    const response = await axios.get(`${BINANCE_REST}/fapi/v1/ticker/24hr`, { timeout: 10000 });
    handleResponseHeaders(response.headers);

    const result: Ticker[] = response.data
      .filter((ticker: any) => typeof ticker.symbol === 'string' && ticker.symbol.endsWith('USDT'))
      .map((ticker: any) => ({
        symbol: ticker.symbol,
        price: Number(ticker.lastPrice),
        priceChangePercent: Number(ticker.priceChangePercent),
        quoteVolume: Number(ticker.quoteVolume),
        volume: Number(ticker.volume),
      }))
      .filter(
        (ticker: Ticker) =>
          Number.isFinite(ticker.price) &&
          ticker.price > 0 &&
          Number.isFinite(ticker.quoteVolume)
      );

    if (result.length > 0) {
      cachedTickers = result;
      lastTickerFetch = Date.now();
    }
    return result;
  } catch (error: any) {
    handleRateLimitError(error);
    console.error('[BINANCE] Futures ticker fetch failed:', error.message);
    return cachedTickers;
  }
}

// ---------------------------------------------------------------------------
// Batch Funding Rates, Mark-Index Basis & Settlement Timing (single API call)
// ---------------------------------------------------------------------------
export interface PremiumIndexSnapshot {
  symbol: string;
  fundingRate: number;
  markPrice: number;
  indexPrice: number;
  basisPct: number;
  nextFundingTime: number;
  minutesToSettlement: number;
}

let cachedFundingRates: Map<string, number> = new Map();
let cachedPremiumIndex: Map<string, PremiumIndexSnapshot> = new Map();
let lastFundingFetch = 0;
const FUNDING_CACHE_TTL = 60_000; // 60 seconds

export async function fetchPremiumIndexMap(): Promise<Map<string, PremiumIndexSnapshot>> {
  const now = Date.now();
  if (cachedPremiumIndex.size > 0 && now - lastFundingFetch < FUNDING_CACHE_TTL) {
    return cachedPremiumIndex;
  }
  try {
    const canRequest = await acquireRateLimitSlot();
    if (!canRequest && cachedPremiumIndex.size > 0) {
      return cachedPremiumIndex;
    }

    const response = await axios.get(`${BINANCE_REST}/fapi/v1/premiumIndex`, {
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 10000,
    });
    handleResponseHeaders(response.headers);

    const rateMap = new Map<string, number>();
    const premiumMap = new Map<string, PremiumIndexSnapshot>();
    if (Array.isArray(response.data)) {
      for (const item of response.data) {
        const symbol = item.symbol;
        const rate = parseFloat(item.lastFundingRate ?? '0');
        const markPrice = parseFloat(item.markPrice ?? '0');
        const indexPrice = parseFloat(item.indexPrice ?? '0');
        const nextFundingTime = Number(item.nextFundingTime ?? 0);
        if (typeof symbol === 'string' && Number.isFinite(rate)) {
          rateMap.set(symbol, rate);
          const basisPct =
            Number.isFinite(markPrice) && Number.isFinite(indexPrice) && indexPrice > 0
              ? ((markPrice - indexPrice) / indexPrice) * 100
              : 0;
          const minutesToSettlement =
            Number.isFinite(nextFundingTime) && nextFundingTime > now
              ? Math.max(0, (nextFundingTime - now) / 60_000)
              : 0;
          premiumMap.set(symbol, {
            symbol,
            fundingRate: rate,
            markPrice: Number.isFinite(markPrice) ? markPrice : 0,
            indexPrice: Number.isFinite(indexPrice) ? indexPrice : 0,
            basisPct,
            nextFundingTime: Number.isFinite(nextFundingTime) ? nextFundingTime : 0,
            minutesToSettlement,
          });
        }
      }
    }
    if (rateMap.size > 0) {
      cachedFundingRates = rateMap;
      cachedPremiumIndex = premiumMap;
      lastFundingFetch = now;
    }
    return cachedPremiumIndex;
  } catch (error: any) {
    handleRateLimitError(error);
    console.error('[BINANCE] Batch premium-index fetch failed:', error.message);
    return cachedPremiumIndex; // Return stale cache on error
  }
}

export async function fetchFundingRates(): Promise<Map<string, number>> {
  await fetchPremiumIndexMap();
  return cachedFundingRates;
}

export interface OpenInterestVelocitySnapshot {
  symbol: string;
  oiVelocity4h: number;
  currentOiValue: number;
  fetchedAt: number;
}

const oiVelocityCache = new Map<string, OpenInterestVelocitySnapshot>();
const OI_CACHE_TTL = 300_000; // 5 minutes cache per symbol

export async function fetchSelectiveOpenInterestVelocity(
  symbol: string
): Promise<OpenInterestVelocitySnapshot | null> {
  const now = Date.now();
  const cached = oiVelocityCache.get(symbol);
  if (cached && now - cached.fetchedAt < OI_CACHE_TTL) {
    return cached;
  }

  const canRequest = await acquireRateLimitSlot();
  if (!canRequest) {
    return cached || null;
  }

  try {
    const response = await axios.get(`${BINANCE_REST}/futures/data/openInterestHist`, {
      params: { symbol, period: '1h', limit: 5 },
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 5000,
    });
    handleResponseHeaders(response.headers);

    const rows = Array.isArray(response.data) ? response.data : [];
    if (rows.length < 2) {
      return cached || null;
    }
    const pastOi = parseFloat(rows[0]?.sumOpenInterest ?? '0');
    const latestRow = rows[rows.length - 1];
    const currentOi = parseFloat(latestRow?.sumOpenInterest ?? '0');
    const currentOiValue = parseFloat(latestRow?.sumOpenInterestValue ?? '0');
    if (!Number.isFinite(pastOi) || pastOi <= 0 || !Number.isFinite(currentOi)) {
      return cached || null;
    }
    const snapshot: OpenInterestVelocitySnapshot = {
      symbol,
      oiVelocity4h: (currentOi - pastOi) / pastOi,
      currentOiValue: Number.isFinite(currentOiValue) ? currentOiValue : 0,
      fetchedAt: now,
    };
    oiVelocityCache.set(symbol, snapshot);
    return snapshot;
  } catch (error: any) {
    handleRateLimitError(error);
    return cached || null;
  }
}

export interface HistoricalFundingPoint {
  fundingTime: number;
  fundingRate: number;
}

export async function fetchHistoricalFundingRates(
  symbol: string,
  startTime: number,
  endTime: number
): Promise<HistoricalFundingPoint[] | null> {
  if (!symbol || !Number.isFinite(startTime) || !Number.isFinite(endTime) || endTime <= startTime) {
    return [];
  }
  const canRequest = await acquireRateLimitSlot();
  if (!canRequest) {
    return null;
  }
  try {
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/fundingRate`, {
      params: {
        symbol,
        startTime: Math.max(0, Math.floor(startTime - 5 * 60_000)),
        endTime: Math.floor(endTime + 5 * 60_000),
        limit: 1000,
      },
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 8000,
    });
    handleResponseHeaders(response.headers);

    if (!Array.isArray(response.data)) {
      return null;
    }
    return response.data
      .map((item: any) => ({
        fundingTime: Number(item?.fundingTime),
        fundingRate: parseFloat(String(item?.fundingRate ?? 'NaN')),
      }))
      .filter((pt) => Number.isFinite(pt.fundingTime) && Number.isFinite(pt.fundingRate));
  } catch (error: any) {
    handleRateLimitError(error);
    return null;
  }
}

export interface SymbolFundingInfo {
  symbol: string;
  fundingIntervalHours: number;
  adjustedFundingRateCap?: number;
  adjustedFundingRateFloor?: number;
}

const cachedFundingIntervals = new Map<string, number>();
let lastFundingIntervalsFetch = 0;
let lastFundingInfoSucceeded = false;
const FUNDING_INFO_CACHE_TTL = 3600 * 1000; // 1 hour cache

export function getFundingIntervalHoursFromInfo(
  symbol: string,
  fundingInfo: SymbolFundingInfo[] | null | undefined
): number | null {
  if (!Array.isArray(fundingInfo)) {
    return null;
  }
  const normSym = symbol.toUpperCase().trim();
  const match = fundingInfo.find((entry) => entry.symbol.toUpperCase().trim() === normSym);
  if (match && Number.isFinite(match.fundingIntervalHours) && match.fundingIntervalHours > 0) {
    return match.fundingIntervalHours;
  }
  // Binance /fapi/v1/fundingInfo omits standard 8h contracts; any absent symbol uses 8h.
  return 8;
}

export function _resetFundingInfoCacheForTests(options?: {
  succeeded?: boolean;
  lastFetch?: number;
  entries?: Array<[string, number]>;
}): void {
  cachedFundingIntervals.clear();
  if (options?.entries) {
    for (const [k, v] of options.entries) {
      cachedFundingIntervals.set(k.toUpperCase().trim(), v);
    }
  }
  lastFundingInfoSucceeded = options?.succeeded ?? false;
  lastFundingIntervalsFetch = options?.lastFetch ?? 0;
}

export async function fetchFundingInfo(): Promise<SymbolFundingInfo[]> {
  const now = Date.now();
  const cacheFresh = lastFundingInfoSucceeded && now - lastFundingIntervalsFetch < FUNDING_INFO_CACHE_TTL;
  const canRequest = await acquireRateLimitSlot();
  if (!canRequest) {
    if (cacheFresh) {
      return Array.from(cachedFundingIntervals.entries()).map(([symbol, fundingIntervalHours]) => ({
        symbol,
        fundingIntervalHours,
      }));
    }
    lastFundingInfoSucceeded = false;
    return [];
  }

  try {
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/fundingInfo`, {
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 8000,
    });
    handleResponseHeaders(response.headers);

    if (Array.isArray(response.data)) {
      const parsed: SymbolFundingInfo[] = [];
      cachedFundingIntervals.clear();
      for (const item of response.data) {
        const symbol = String(item?.symbol || '').toUpperCase().trim();
        const interval = Number(item?.fundingIntervalHours);
        if (symbol && Number.isFinite(interval) && interval > 0) {
          cachedFundingIntervals.set(symbol, interval);
          parsed.push({
            symbol,
            fundingIntervalHours: interval,
            adjustedFundingRateCap: Number(item.adjustedFundingRateCap) || undefined,
            adjustedFundingRateFloor: Number(item.adjustedFundingRateFloor) || undefined,
          });
        }
      }
      lastFundingInfoSucceeded = true;
      lastFundingIntervalsFetch = Date.now();
      return parsed;
    }
    lastFundingInfoSucceeded = false;
  } catch (error: any) {
    handleRateLimitError(error);
    lastFundingInfoSucceeded = false;
  }

  return [];
}

export async function fetchFundingIntervalHours(symbol: string): Promise<number | null> {
  const normSym = symbol.toUpperCase().trim();
  if (lastFundingInfoSucceeded && Date.now() - lastFundingIntervalsFetch < FUNDING_INFO_CACHE_TTL) {
    return cachedFundingIntervals.get(normSym) ?? 8;
  }
  await fetchFundingInfo();
  if (!lastFundingInfoSucceeded) {
    return null;
  }
  return cachedFundingIntervals.get(normSym) ?? 8;
}

