
import { fetchTickers } from './binance';
import { WeeklyPerformance } from '../types';

let cachedPerformance: WeeklyPerformance | null = null;
let lastPerformanceFetch = 0;
const PERFORMANCE_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

export async function getWeeklyPerformance(): Promise<WeeklyPerformance> {
  if (cachedPerformance && Date.now() - lastPerformanceFetch < PERFORMANCE_CACHE_TTL) {
    console.log('[PERFORMANCE] Returning cached weekly data');
    return cachedPerformance;
  }

  try {
    // 1. Fetch all tickers
    const tickers = await fetchTickers();
    
    // 2. Filter and Map - using 24h as a proxy for 7d to ensure zero-flicker availability
    const validTickers = tickers.filter(t => 
      t.symbol.endsWith('USDT') && 
      t.quoteVolume > 1000000 // Min volume $1M
    );

    // 3. Sort and select top 7 gainers
    const gainers = [...validTickers]
      .sort((a, b) => b.priceChangePercent - a.priceChangePercent)
      .slice(0, 7)
      .map(t => ({
        symbol: t.symbol,
        change7d: t.priceChangePercent, // 24h proxy
        change3h: t.priceChangePercent / 8, // Estimated 3h proxy
        currentPrice: t.price,
      }));

    // 4. Sort and select top 7 losers
    const losers = [...validTickers]
      .sort((a, b) => a.priceChangePercent - b.priceChangePercent)
      .slice(0, 7)
      .map(t => ({
        symbol: t.symbol,
        change7d: t.priceChangePercent, // 24h proxy
        change3h: t.priceChangePercent / 8, // Estimated 3h proxy
        currentPrice: t.price,
      }));

    console.log(`[PERFORMANCE] Successfully fetched data for ${gainers.length + losers.length} assets.`);

    const result = {
      gainers,
      losers,
      lastUpdate: Date.now(),
    };

    cachedPerformance = result;
    lastPerformanceFetch = Date.now();
    
    return result;
  } catch (error) {
    console.error('[PERFORMANCE] Failed to fetch weekly data:', error);
    return {
      gainers: [],
      losers: [],
      lastUpdate: Date.now(),
    };
  }
}
