/**
 * Advanced Statistical Methods for Trading
 * Production-grade statistical analysis toolkit
 */

/**
 * Calculate the Hurst Exponent to determine if a time series is:
 * - H < 0.5: Mean-reverting (stationary)
 * - H = 0.5: Random walk (geometric Brownian motion)
 * - H > 0.5: Trending (persistent)
 * 
 * Uses Rescaled Range (R/S) analysis
 */
export function calculateHurstExponent(prices: number[], maxLag: number = 20): number {
  const n = prices.length;
  if (n < maxLag * 2) {
    throw new Error('Insufficient data for Hurst exponent calculation');
  }

  const lags = [];
  const rsValues = [];

  // Calculate R/S for different lag periods
  for (let lag = 10; lag <= maxLag; lag += 2) {
    const segmentCount = Math.floor(n / lag);
    if (segmentCount < 3) continue;

    let meanRS = 0;

    // Average R/S across multiple segments
    for (let seg = 0; seg < segmentCount; seg++) {
      const startIdx = seg * lag;
      const segment = prices.slice(startIdx, startIdx + lag);
      
      // Calculate mean
      const mean = segment.reduce((a, b) => a + b, 0) / lag;
      
      // Calculate cumulative deviation from mean
      const deviations = segment.map(p => p - mean);
      const cumulativeDeviations: number[] = [];
      let cumSum = 0;
      for (const dev of deviations) {
        cumSum += dev;
        cumulativeDeviations.push(cumSum);
      }
      
      // Range (R)
      const R = Math.max(...cumulativeDeviations) - Math.min(...cumulativeDeviations);
      
      // Standard deviation (S)
      const variance = deviations.reduce((sum, d) => sum + d * d, 0) / lag;
      const S = Math.sqrt(variance);
      
      // Rescaled range
      if (S > 0) {
        meanRS += R / S;
      }
    }

    meanRS /= segmentCount;
    if (meanRS > 0) {
      lags.push(lag);
      rsValues.push(meanRS);
    }
  }

  if (lags.length < 3) {
    return 0.5; // Default to random walk if insufficient data
  }

  // Linear regression on log-log scale to find slope (Hurst exponent)
  const logLags = lags.map(l => Math.log(l));
  const logRS = rsValues.map(rs => Math.log(rs));

  const slope = calculateLinearRegressionSlope(logLags, logRS);
  
  return Math.max(0, Math.min(1, slope)); // Clamp to [0, 1]
}

/**
 * Calculate half-life of mean reversion using Ornstein-Uhlenbeck process
 * Returns the expected time (in bars) for price to revert halfway to mean
 */
export function calculateMeanReversionHalfLife(prices: number[], maxLag: number = 50): number {
  const n = prices.length;
  if (n < maxLag + 1) {
    throw new Error('Insufficient data for half-life calculation');
  }

  // Calculate price differences (returns)
  const returns: number[] = [];
  for (let i = 1; i < n; i++) {
    returns.push(prices[i] - prices[i - 1]);
  }

  // Lagged prices (excluding last)
  const laggedPrices = prices.slice(0, -1);
  
  // Fit linear regression: ΔP_t = λ * P_{t-1} + ε
  // Half-life = -ln(2) / λ
  const lambda = calculateLinearRegressionSlope(laggedPrices, returns);
  
  if (lambda >= 0) {
    return Infinity; // Not mean-reverting
  }
  
  const halfLife = -Math.log(2) / lambda;
  return Math.max(1, halfLife);
}

/**
 * Simple linear regression slope calculation
 */
function calculateLinearRegressionSlope(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 2) return 0;

  const xSlice = x.slice(0, n);
  const ySlice = y.slice(0, n);

  const meanX = xSlice.reduce((a, b) => a + b, 0) / n;
  const meanY = ySlice.reduce((a, b) => a + b, 0) / n;

  let numerator = 0;
  let denominator = 0;

  for (let i = 0; i < n; i++) {
    const dx = xSlice[i] - meanX;
    const dy = ySlice[i] - meanY;
    numerator += dx * dy;
    denominator += dx * dx;
  }

  return denominator === 0 ? 0 : numerator / denominator;
}

/**
 * Augmented Dickey-Fuller test for stationarity
 * Returns test statistic and critical values
 */
export interface ADFResult {
  testStatistic: number;
  criticalValues: {
    '1%': number;
    '5%': number;
    '10%': number;
  };
  isStationary: boolean;
  pValue: number;
}

export function augmentedDickeyFullerTest(prices: number[], maxLag: number = 12): ADFResult {
  const n = prices.length;
  if (n < maxLag + 5) {
    throw new Error('Insufficient data for ADF test');
  }

  // First differences
  const diffPrices: number[] = [];
  for (let i = 1; i < n; i++) {
    diffPrices.push(prices[i] - prices[i - 1]);
  }

  // Lagged prices (excluding last)
  const laggedPrices = prices.slice(0, -1);

  // Simple ADF approximation using linear regression
  // ΔP_t = α + β * P_{t-1} + Σ γ_i * ΔP_{t-i} + ε_t
  const beta = calculateLinearRegressionSlope(laggedPrices, diffPrices);
  
  // Test statistic (approximation)
  const se = calculateStandardError(laggedPrices, diffPrices);
  const testStatistic = se > 0 ? beta / se : beta;

  // Critical values (approximate, for sample size > 500)
  const criticalValues = {
    '1%': -3.43,
    '5%': -2.86,
    '10%': -2.57
  };

  // Approximate p-value using normal distribution
  const pValue = approximatePValue(testStatistic);

  // Reject null hypothesis (unit root) if test statistic < critical value
  const isStationary = testStatistic < criticalValues['5%'];

  return {
    testStatistic,
    criticalValues,
    isStationary,
    pValue
  };
}

function calculateStandardError(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 3) return 0;

  const slope = calculateLinearRegressionSlope(x, y);
  const meanX = x.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const meanY = y.slice(0, n).reduce((a, b) => a + b, 0) / n;

  // Calculate residuals
  let sumSquaredResiduals = 0;
  for (let i = 0; i < n; i++) {
    const predicted = meanY + slope * (x[i] - meanX);
    const residual = y[i] - predicted;
    sumSquaredResiduals += residual * residual;
  }

  const variance = sumSquaredResiduals / (n - 2);
  const sumSquaredX = x.slice(0, n).reduce((sum, val) => sum + (val - meanX) ** 2, 0);

  return Math.sqrt(variance / sumSquaredX);
}

function approximatePValue(testStatistic: number): number {
  // Approximation using standard normal CDF
  // This is a simplification; proper ADF uses specialized distributions
  const z = Math.abs(testStatistic);
  const pValue = 1 - (0.5 * (1 + erf(z / Math.sqrt(2))));
  return Math.max(0, Math.min(1, pValue));
}

// Error function approximation
function erf(x: number): number {
  const sign = x >= 0 ? 1 : -1;
  x = Math.abs(x);
  
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const t = 1.0 / (1.0 + p * x);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  
  return sign * y;
}

/**
 * Calculate correlation coefficient between two time series
 */
export function calculateCorrelation(series1: number[], series2: number[]): number {
  const n = Math.min(series1.length, series2.length);
  if (n < 2) return 0;

  const s1 = series1.slice(0, n);
  const s2 = series2.slice(0, n);

  const mean1 = s1.reduce((a, b) => a + b, 0) / n;
  const mean2 = s2.reduce((a, b) => a + b, 0) / n;

  let covariance = 0;
  let var1 = 0;
  let var2 = 0;

  for (let i = 0; i < n; i++) {
    const d1 = s1[i] - mean1;
    const d2 = s2[i] - mean2;
    covariance += d1 * d2;
    var1 += d1 * d1;
    var2 += d2 * d2;
  }

  const denominator = Math.sqrt(var1 * var2);
  return denominator === 0 ? 0 : covariance / denominator;
}

/**
 * Rolling window statistics
 */
export interface RollingStats {
  mean: number;
  stdDev: number;
  min: number;
  max: number;
  skewness: number;
  kurtosis: number;
}

export function calculateRollingStats(data: number[], window: number): RollingStats[] {
  const result: RollingStats[] = [];
  
  for (let i = 0; i < data.length; i++) {
    if (i < window - 1) {
      result.push({ mean: NaN, stdDev: NaN, min: NaN, max: NaN, skewness: NaN, kurtosis: NaN });
      continue;
    }

    const slice = data.slice(i - window + 1, i + 1);
    const n = slice.length;
    
    // Mean
    const mean = slice.reduce((a, b) => a + b, 0) / n;
    
    // Standard deviation
    const variance = slice.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n;
    const stdDev = Math.sqrt(variance);
    
    // Min/Max
    const min = Math.min(...slice);
    const max = Math.max(...slice);
    
    // Skewness
    let skewness = 0;
    if (stdDev > 0) {
      skewness = slice.reduce((sum, v) => sum + ((v - mean) / stdDev) ** 3, 0) / n;
    }
    
    // Kurtosis (excess)
    let kurtosis = 0;
    if (stdDev > 0) {
      kurtosis = slice.reduce((sum, v) => sum + ((v - mean) / stdDev) ** 4, 0) / n - 3;
    }
    
    result.push({ mean, stdDev, min, max, skewness, kurtosis });
  }
  
  return result;
}

/**
 * Z-Score calculation with rolling window
 */
export function calculateRollingZScore(data: number[], window: number): number[] {
  const stats = calculateRollingStats(data, window);
  return stats.map((s, index) => {
    if (!Number.isFinite(s.stdDev) || s.stdDev === 0 || !Number.isFinite(data[index])) return 0;
    return (data[index] - s.mean) / s.stdDev;
  });
}

/**
 * Proper rolling Z-Score using current value
 */
export function calculateZScoreRolling(data: number[], window: number): number[] {
  const result: number[] = [];
  
  for (let i = 0; i < data.length; i++) {
    if (i < window - 1) {
      result.push(NaN);
      continue;
    }

    const slice = data.slice(i - window + 1, i + 1);
    const n = slice.length;
    const mean = slice.reduce((a, b) => a + b, 0) / n;
    const variance = slice.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n;
    const stdDev = Math.sqrt(variance);
    
    result.push(stdDev === 0 ? 0 : (data[i] - mean) / stdDev);
  }
  
  return result;
}
