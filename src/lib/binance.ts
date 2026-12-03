
import axios from 'axios';
import { Kline, RawKline, Ticker } from '../types';

const BINANCE_REST = 'https://fapi.binance.com';

export async function fetchKlines(symbol: string, interval: string = '15m', limit: number = 200): Promise<Kline[]> {
  try {
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/klines`, {
      params: { symbol, interval, limit },
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 10000
    });

    return response.data.map((k: any[]) => ({
      time: k[0],
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));
  } catch (error: any) {
    console.error(`[BINANCE] Futures klines failed for ${symbol} ${interval}: ${error.message}`);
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
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/exchangeInfo`, { timeout: 10000 });
    const result: string[] = response.data.symbols
      .filter((contract: any) =>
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
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/ticker/24hr`, { timeout: 10000 });
    const result: Ticker[] = response.data
      .filter((ticker: any) => typeof ticker.symbol === 'string' && ticker.symbol.endsWith('USDT'))
      .map((ticker: any) => ({
        symbol: ticker.symbol,
        price: Number(ticker.lastPrice),
        priceChangePercent: Number(ticker.priceChangePercent),
        quoteVolume: Number(ticker.quoteVolume),
        volume: Number(ticker.volume)
      }))
      .filter((ticker: Ticker) =>
        Number.isFinite(ticker.price) && ticker.price > 0 &&
        Number.isFinite(ticker.quoteVolume)
      );

    if (result.length > 0) {
      cachedTickers = result;
      lastTickerFetch = Date.now();
    }
    return result;
  } catch (error: any) {
    console.error('[BINANCE] Futures ticker fetch failed:', error.message);
    return cachedTickers;
  }
}

// ---------------------------------------------------------------------------
// Batch Funding Rates, Mark-Index Basis & Settlement Timing (single API call)
// /fapi/v1/premiumIndex with no symbol returns ALL perpetuals at once.
// Cache for 60 s — funding rates update every 8 h, intermediate quotes every minute.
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
    // No symbol param → all perpetuals returned in one call (Binance weight: 10)
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/premiumIndex`, {
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 10000
    });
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
const OI_CACHE_TTL = 180_000; // 3 minutes cache per symbol

export async function fetchSelectiveOpenInterestVelocity(
  symbol: string
): Promise<OpenInterestVelocitySnapshot | null> {
  const now = Date.now();
  const cached = oiVelocityCache.get(symbol);
  if (cached && now - cached.fetchedAt < OI_CACHE_TTL) {
    return cached;
  }

  try {
    const response = await axios.get(`${BINANCE_REST}/futures/data/openInterestHist`, {
      params: { symbol, period: '1h', limit: 5 },
      headers: { 'User-Agent': 'AlphaRadar/1.0' },
      timeout: 5000,
    });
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
  } catch {
    return cached || null;
  }
}
