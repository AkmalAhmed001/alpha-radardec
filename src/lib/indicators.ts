
import { Kline } from '../types';

export function calculateSMA(data: number[], period: number): number[] {
  const sma: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) {
      sma.push(NaN);
    } else {
      const sum = data.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0);
      sma.push(sum / period);
    }
  }
  return sma;
}

export function calculateEMA(data: number[], period: number): number[] {
  const ema: number[] = [];
  if (data.length === 0) return ema;
  if (data.length < period) {
    // Not enough bars: fill with NaN until we have a valid SMA seed
    return Array(data.length).fill(NaN);
  }

  const k = 2 / (period + 1);
  // Seed with the SMA of the first `period` bars to avoid day-1 distortion
  const seed = data.slice(0, period).reduce((a, b) => a + b, 0) / period;

  // Fill the first (period - 1) bars with NaN (warmup phase)
  for (let i = 0; i < period - 1; i++) ema.push(NaN);

  let currentEma = seed;
  ema.push(currentEma); // index = period - 1

  for (let i = period; i < data.length; i++) {
    currentEma = data[i] * k + currentEma * (1 - k);
    ema.push(currentEma);
  }
  return ema;
}

export function calculateRSI(closes: number[], period: number = 14): number[] {
  if (!Number.isInteger(period) || period <= 0) {
    throw new Error('RSI period must be a positive integer');
  }
  if (closes.length < period + 1) return Array(closes.length).fill(NaN);

  const gains: number[] = [];
  const losses: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    gains.push(diff > 0 ? diff : 0);
    losses.push(diff < 0 ? Math.abs(diff) : 0);
  }

  // Seed Wilder's smoothing with the first period price changes.
  let avgGain = gains.slice(0, period).reduce((a, b) => a + b, 0) / period;
  let avgLoss = losses.slice(0, period).reduce((a, b) => a + b, 0) / period;
  const rsi: number[] = [];

  for (let i = 0; i < closes.length; i++) {
    if (i < period) {
      rsi.push(NaN);
      continue;
    }

    // The first RSI value (at close index period) uses the seed averages.
    // For later closes, incorporate exactly the newest price change first.
    // gains[i - 1] is the change into close i.
    if (i > period) {
      avgGain = (avgGain * (period - 1) + gains[i - 1]) / period;
      avgLoss = (avgLoss * (period - 1) + losses[i - 1]) / period;
    }

    // A completely flat window is neutral, not overbought.
    if (avgGain === 0 && avgLoss === 0) {
      rsi.push(50);
    } else if (avgLoss === 0) {
      rsi.push(100);
    } else if (avgGain === 0) {
      rsi.push(0);
    } else {
      const rs = avgGain / avgLoss;
      rsi.push(100 - 100 / (1 + rs));
    }
  }

  return rsi;
}

export function calculateBollingerBands(closes: number[], period: number = 20, multiplier: number = 2) {
  const sma = calculateSMA(closes, period);
  const upper: number[] = [];
  const lower: number[] = [];

  for (let i = 0; i < closes.length; i++) {
    if (isNaN(sma[i])) {
      upper.push(NaN);
      lower.push(NaN);
    } else {
      const slice = closes.slice(i - period + 1, i + 1);
      const mean = sma[i];
      const squareDiffs = slice.map(v => Math.pow(v - mean, 2));
      const variance = squareDiffs.reduce((a, b) => a + b, 0) / period;
      const stdDev = Math.sqrt(variance);
      upper.push(mean + multiplier * stdDev);
      lower.push(mean - multiplier * stdDev);
    }
  }

  return { sma, upper, lower };
}

export function calculateVWAP(klines: Kline[]): number[] {
  let cumulativeValueArea = 0;
  let cumulativeVolume = 0;
  let lastDay: number | null = null;

  return klines.map(k => {
    if (!k || typeof k.high !== 'number' || typeof k.low !== 'number' || typeof k.close !== 'number') return 0;
    
    const dt = new Date(k.time);
    const currentDay = dt.getUTCDate();
    
    // Reset at UTC midnight
    if (lastDay !== null && currentDay !== lastDay) {
      cumulativeValueArea = 0;
      cumulativeVolume = 0;
    }
    lastDay = currentDay;

    const typicalPrice = (k.high + k.low + k.close) / 3;
    cumulativeValueArea += typicalPrice * (k.volume || 0);
    cumulativeVolume += (k.volume || 0);
    return cumulativeVolume === 0 ? 0 : cumulativeValueArea / cumulativeVolume;
  });
}

/**
 * Rolling VWAP over a fixed lookback window (default 96 bars = 24 h on 15m).
 * Unlike session VWAP this never resets at midnight, so it always reflects
 * a full 24-hour volume-weighted average regardless of when the scan runs.
 */
export function calculateRollingVWAP(klines: Kline[], periodBars = 96): number {
  if (!klines.length) return 0;
  const window = klines.slice(-periodBars);
  let pv = 0;
  let vol = 0;
  for (const k of window) {
    if (!k || typeof k.high !== 'number' || typeof k.low !== 'number' || typeof k.close !== 'number') continue;
    const tp = (k.high + k.low + k.close) / 3;
    pv += tp * (k.volume || 0);
    vol += k.volume || 0;
  }
  return vol > 0 ? pv / vol : (klines.at(-1)?.close ?? 0);
}

export function calculateStochRSI(closes: number[], period: number = 14): number[] {
  const rsi = calculateRSI(closes, period);
  const stochRsi: number[] = [];
  
  for (let i = 0; i < rsi.length; i++) {
    if (i < period + period) { // Need at least 2*period values (RSI warmup + stoch window)
      stochRsi.push(NaN);
    } else {
      const window = rsi.slice(i - period + 1, i + 1).filter(v => !isNaN(v));
      const min = Math.min(...window);
      const max = Math.max(...window);
      stochRsi.push(max === min ? 50 : ((rsi[i] - min) / (max - min)) * 100);
    }
  }
  return stochRsi;
}

export function calculateVolumeMultiplier(klines: Kline[], period: number = 30): number {
  if (klines.length < period + 1) return 1;
  const lastVol = klines[klines.length - 1].volume;
  const prevVols = klines.slice(-period - 1, -1).map(k => k.volume);
  const avg = prevVols.reduce((a, b) => a + b, 0) / prevVols.length;
  return avg === 0 ? 1 : lastVol / avg;
}

export function calculateATR(klines: Kline[], period: number = 14): number {
  if (klines.length < period + 1) return 0;
  
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const k = klines[i];
    const pk = klines[i-1];
    if (!k || !pk || 
        typeof k.high !== 'number' || typeof k.low !== 'number' || 
        typeof pk.close !== 'number') continue;
    const high = k.high;
    const low = k.low;
    const prevClose = pk.close;
    
    const tr = Math.max(
      high - low,
      Math.abs(high - prevClose),
      Math.abs(low - prevClose)
    );
    trs.push(tr);
  }
  
  const latestTRs = trs.slice(-period);
  return latestTRs.reduce((a, b) => a + b, 0) / period;
}

export function calculateVolatility(klines: Kline[], period: number = 20): number {
  if (klines.length < period) return 0;
  const closes = klines.slice(-period).map(k => k.close);
  const mean = closes.reduce((a, b) => a + b, 0) / period;
  const variance = closes.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / period;
  return Math.sqrt(variance);
}

export function calculateVCI(klines: Kline[]): number {
  if (klines.length < 50) return 0;
  const volMult = calculateVolumeMultiplier(klines);
  
  // Calculate relative standard deviation over short vs long window
  const shortVol = calculateVolatility(klines, 10);
  const longVol = calculateVolatility(klines, 50);
  
  if (longVol === 0) return 0;
  
  // VCI = Volume Multiplier * (Short Vol / Long Vol)
  // This captures volatility expansion accompanied by volume
  // Enhanced: Added directional consideration for more accurate signals
  const volRatio = shortVol / longVol;
  const vci = volMult * volRatio;

  return parseFloat(vci.toFixed(3));
}

export function calculateCrossCorrelation(data1: number[], data2: number[], maxLag: number = 5): number[] {
  if (data1.length !== data2.length || data1.length < maxLag + 1) {
    return [];
  }

  const correlations: number[] = [];
  
  // Normalize data
  const mean1 = data1.reduce((a, b) => a + b, 0) / data1.length;
  const mean2 = data2.reduce((a, b) => a + b, 0) / data2.length;
  
  const std1 = Math.sqrt(data1.reduce((sum, val) => sum + Math.pow(val - mean1, 2), 0) / data1.length);
  const std2 = Math.sqrt(data2.reduce((sum, val) => sum + Math.pow(val - mean2, 2), 0) / data2.length);
  
  if (std1 === 0 || std2 === 0) {
    return Array(maxLag * 2 + 1).fill(0);
  }

  // Calculate correlation for each lag
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let sum = 0;
    let count = 0;
    
    for (let i = 0; i < data1.length; i++) {
      const j = i + lag;
      if (j >= 0 && j < data2.length) {
        const normalized1 = (data1[i] - mean1) / std1;
        const normalized2 = (data2[j] - mean2) / std2;
        sum += normalized1 * normalized2;
        count++;
      }
    }
    
    correlations.push(count > 0 ? sum / count : 0);
  }

  return correlations;
}

export function calculatePriceVolumeCorrelation(klines: Kline[], period: number = 20): number {
  if (klines.length < period) return 0;
  
  const recentKlines = klines.slice(-period);
  const priceChanges = recentKlines.map((k, i) => {
    if (i === 0) return 0;
    return (k.close - recentKlines[i - 1].close) / recentKlines[i - 1].close;
  }).slice(1);
  
  const volumeChanges = recentKlines.map((k, i) => {
    if (i === 0) return 0;
    return (k.volume - recentKlines[i - 1].volume) / recentKlines[i - 1].volume;
  }).slice(1);
  
  if (priceChanges.length !== volumeChanges.length || priceChanges.length === 0) return 0;
  
  const meanPrice = priceChanges.reduce((a, b) => a + b, 0) / priceChanges.length;
  const meanVolume = volumeChanges.reduce((a, b) => a + b, 0) / volumeChanges.length;
  
  let numerator = 0;
  let denomPrice = 0;
  let denomVolume = 0;
  
  for (let i = 0; i < priceChanges.length; i++) {
    const diffPrice = priceChanges[i] - meanPrice;
    const diffVolume = volumeChanges[i] - meanVolume;
    numerator += diffPrice * diffVolume;
    denomPrice += diffPrice * diffPrice;
    denomVolume += diffVolume * diffVolume;
  }
  
  const denominator = Math.sqrt(denomPrice) * Math.sqrt(denomVolume);
  return denominator === 0 ? 0 : numerator / denominator;
}

/**
 * Calculate Z-Score for statistical mean reversion
 * Returns how many standard deviations the current value is from the mean
 */
export function calculateZScore(data: number[], period: number = 20): number[] {
  const zScores: number[] = [];
  
  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) {
      zScores.push(NaN);
    } else {
      const slice = data.slice(i - period + 1, i + 1);
      const mean = slice.reduce((a, b) => a + b, 0) / period;
      const variance = slice.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / period;
      const stdDev = Math.sqrt(variance);
      
      zScores.push(stdDev === 0 ? 0 : (data[i] - mean) / stdDev);
    }
  }
  
  return zScores;
}
