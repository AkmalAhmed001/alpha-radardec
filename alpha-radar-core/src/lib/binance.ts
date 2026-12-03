
import axios from 'axios';
import { Kline, RawKline, Ticker } from '../types';

const BINANCE_REST = 'https://fapi.binance.com';
const BINANCE_SPOT = 'https://api.binance.com';

export async function fetchKlines(symbol: string, interval: string = '15m', limit: number = 100): Promise<Kline[]> {
  try {
    const response = await axios.get(`${BINANCE_REST}/fapi/v1/klines`, {
      params: { symbol, interval, limit },
      headers: { 'User-Agent': 'AlphaRadar/1.0' }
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
    if (error.response?.status === 400) {
      // Try spot if futures fails
      try {
        const spotRes = await axios.get(`${BINANCE_SPOT}/api/v3/klines`, {
          params: { symbol, interval, limit }
        });
        return spotRes.data.map((k: any[]) => ({
          time: k[0],
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
          volume: parseFloat(k[5]),
        }));
      } catch (e) {
        return [];
      }
    }
    console.error(`Error fetching klines for ${symbol}:`, error.message);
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
    const [fRes, sRes] = await Promise.all([
      axios.get(`${BINANCE_REST}/fapi/v1/exchangeInfo`),
      axios.get(`${BINANCE_SPOT}/api/v3/exchangeInfo`)
    ]);
    const fSymbols = fRes.data.symbols
      .map((s: any) => s.symbol)
      .filter((sym: string) => sym.endsWith('USDT'));
    const sSymbols = sRes.data.symbols
      .map((s: any) => s.symbol)
      .filter((sym: string) => sym.endsWith('USDT'));
    const result = Array.from(new Set([...fSymbols, ...sSymbols]));
    if (result.length > 0) {
      cachedExchangeInfo = result;
      lastExchangeInfoFetch = Date.now();
    }
    return result;
  } catch (error) {
    console.error('Error fetching exchange info:', error);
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

  const fTickers: Ticker[] = [];
  const sTickers: Ticker[] = [];

  // Fetch Futures
  try {
    const fRes = await axios.get(`${BINANCE_REST}/fapi/v1/ticker/24hr`, { timeout: 5000 });
    fRes.data.forEach((t: any) => {
      if (t.symbol.endsWith('USDT')) {
        fTickers.push({
          symbol: t.symbol,
          price: parseFloat(t.lastPrice),
          priceChangePercent: parseFloat(t.priceChangePercent),
          quoteVolume: parseFloat(t.quoteVolume),
          volume: parseFloat(t.volume),
          avgVolume: parseFloat(t.quoteVolume) / 100, // Dummy avg for VCI if not available
        });
      }
    });
  } catch (error) {
    console.warn('Futures ticker fetch failed, using spot only');
  }

  // Fetch Spot
  try {
    const sRes = await axios.get(`${BINANCE_SPOT}/api/v3/ticker/24hr`, { timeout: 5000 });
    sRes.data.forEach((t: any) => {
      if (t.symbol.endsWith('USDT')) {
        sTickers.push({
          symbol: t.symbol,
          price: parseFloat(t.lastPrice),
          priceChangePercent: parseFloat(t.priceChangePercent),
          quoteVolume: parseFloat(t.quoteVolume),
          volume: parseFloat(t.volume),
          avgVolume: parseFloat(t.quoteVolume) / 100,
        });
      }
    });
  } catch (error) {
    console.warn('Spot ticker fetch failed');
  }

  const tickerMap = new Map<string, Ticker>();
  // Futures takes precedence
  fTickers.forEach(t => tickerMap.set(t.symbol, t));
  // Spot fills the gaps
  sTickers.forEach(t => {
    if (!tickerMap.has(t.symbol)) {
      tickerMap.set(t.symbol, t);
    }
  });

  const result = Array.from(tickerMap.values());
  if (result.length > 0) {
    cachedTickers = result;
    lastTickerFetch = Date.now();
  }
  return result;
}
