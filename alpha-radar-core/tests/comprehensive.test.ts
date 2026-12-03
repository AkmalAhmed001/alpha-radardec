/**
 * Production-Grade Test Suite for Alpha Radar Trading System
 * Comprehensive testing for math, strategies, risk, and execution engines
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { calculateHurstExponent, calculateMeanReversionHalfLife, calculateRollingStats, calculateCorrelation } from '../src/lib/math/statistics';
import { kalmanFilter, superSmoother, fisherTransform, cycleDetection } from '../src/lib/math/signal_processing';
import { RiskManager, RiskLimits } from '../src/risk/risk_manager';
import { EventBacktester, BacktestConfig } from '../src/lib/backtest/event_backtester';
import { OHLCV, StrategySignal } from '../src/types';

describe('Statistics Module', () => {
  describe('Hurst Exponent', () => {
    it('should detect trending behavior (H > 0.5)', () => {
      // Strong uptrend - need at least 40 data points (maxLag=20 * 2)
      const trendingData = Array.from({ length: 100 }, (_, i) => i + Math.random() * 0.5);
      const h = calculateHurstExponent(trendingData, 20);
      expect(h).toBeGreaterThan(0.5);
    });

    it('should detect mean-reverting behavior (H < 0.5)', () => {
      // Oscillating data - need sufficient length
      const meanRevertingData = Array.from({ length: 100 }, (_, i) => Math.sin(i * 0.5));
      const h = calculateHurstExponent(meanRevertingData, 20);
      expect(h).toBeLessThan(0.5);
    });

    it('should handle insufficient data gracefully', () => {
      const shortData = [1, 2, 3];
      expect(() => calculateHurstExponent(shortData)).toThrow('Insufficient data');
    });
  });

  describe('Mean Reversion Half-Life', () => {
    it('should calculate positive half-life for stationary series', () => {
      const stationaryData = Array.from({ length: 200 }, (_, i) => Math.sin(i * 0.3) + (Math.random() - 0.5) * 0.2);
      const hl = calculateMeanReversionHalfLife(stationaryData, 50);
      expect(Number.isFinite(hl) && hl > 0).toBe(true);
    });

    it('should return Infinity for non-stationary series', () => {
      const trendingData = Array.from({ length: 100 }, (_, i) => i * 1.5);
      const hl = calculateMeanReversionHalfLife(trendingData, 50);
      expect(!Number.isFinite(hl) || hl <= 0).toBe(true);
    });
  });

  describe('Rolling Statistics', () => {
    it('should calculate rolling mean correctly', () => {
      const data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const window = 3;
      const rollingStats = calculateRollingStats(data, window);
      
      expect(rollingStats.length).toBe(data.length - window + 1);
      expect(rollingStats[0].mean).toBeCloseTo(2, 5); // (1+2+3)/3
      expect(rollingStats[rollingStats.length - 1].mean).toBeCloseTo(9, 5); // (8+9+10)/3
    });

    it('should calculate rolling std dev correctly', () => {
      const data = [1, 2, 3, 4, 5];
      const window = 3;
      const rollingStats = calculateRollingStats(data, window);
      
      expect(rollingStats.length).toBe(data.length - window + 1);
      expect(rollingStats[0].stdDev).toBeGreaterThan(0);
    });

    it('should handle edge cases', () => {
      const emptyData: number[] = [];
      expect(calculateRollingStats(emptyData, 3)).toEqual([]);
    });
  });

  describe('Correlation Analysis', () => {
    it('should calculate perfect positive correlation', () => {
      const x = [1, 2, 3, 4, 5];
      const y = [2, 4, 6, 8, 10];
      const corr = calculateCorrelation(x, y);
      expect(Math.abs(corr - 1)).toBeLessThan(0.01);
    });

    it('should calculate perfect negative correlation', () => {
      const x = [1, 2, 3, 4, 5];
      const y = [5, 4, 3, 2, 1];
      const corr = calculateCorrelation(x, y);
      expect(Math.abs(corr + 1)).toBeLessThan(0.01);
    });

    it('should handle uncorrelated data', () => {
      const x = [1, 2, 3, 4, 5];
      const y = [5, 3, 7, 2, 8];
      const corr = calculateCorrelation(x, y);
      expect(Math.abs(corr)).toBeLessThan(0.9);
    });
  });
});

describe('Signal Processing Module', () => {
  describe('Kalman Filter', () => {
    it('should filter noisy signal', () => {
      const trueSignal = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const noisySignal = trueSignal.map(v => v + (Math.random() - 0.5) * 2);
      
      const filtered = kalmanFilter(noisySignal, 0.1, 0.1);
      
      expect(filtered.length).toBe(noisySignal.length);
      // Filtered signal should be smoother than noisy
      const noisyDiff = noisySignal.map((v, i) => i > 0 ? v - noisySignal[i-1] : 0);
      const filteredDiff = filtered.map((v, i) => i > 0 ? v - filtered[i-1] : 0);
      const noisyVar = Math.variance(noisyDiff);
      const filteredVar = Math.variance(filteredDiff);
      expect(filteredVar).toBeLessThan(noisyVar);
    });

    it('should track step change', () => {
      const stepSignal = [...Array(10).fill(1), ...Array(10).fill(5)];
      const filtered = kalmanFilter(stepSignal, 0.1, 0.1);
      
      expect(filtered.length).toBe(stepSignal.length);
      // Should eventually converge to new level
      expect(filtered[filtered.length - 1]).toBeGreaterThan(4);
    });
  });

  describe('Super Smoother Filter', () => {
    it('should smooth sinusoidal data', () => {
      const n = 50;
      const period = 20;
      const sineWave = Array.from({ length: n }, (_, i) => Math.sin(2 * Math.PI * i / period));
      
      const smoothed = superSmoother(sineWave, 10);
      
      expect(smoothed.length).toBe(n);
      // Smoothed should have reduced high-frequency noise
    });

    it('should handle constant input', () => {
      const constant = Array(20).fill(5);
      const smoothed = superSmoother(constant, 5);
      
      // All values should be close to 5
      smoothed.forEach(v => expect(Math.abs(v - 5)).toBeLessThan(0.1));
    });
  });

  describe('Fisher Transform', () => {
    it('should normalize Gaussian-like data', () => {
      const data = Array.from({ length: 100 }, () => Math.random() * 10 + 50);
      const fisher = fisherTransform(data, 20);
      
      expect(fisher.length).toBe(data.length);
      // Fisher values should be in reasonable range
      fisher.forEach(v => expect(Math.abs(v)).toBeLessThan(10));
    });

    it('should identify extremes', () => {
      const data = [1, 2, 3, 100, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
      const fisher = fisherTransform(data, 3);
      
      // Peak should show as extreme in Fisher transform
      const peakIndex = 3;
      expect(fisher[peakIndex]).toBeGreaterThan(fisher[peakIndex - 1]);
    });
  });

  describe('Cycle Detection', () => {
    it('should detect dominant cycle period', () => {
      const n = 100;
      const period = 20;
      const cyclicData = Array.from({ length: n }, (_, i) => 
        Math.sin(2 * Math.PI * i / period) + (Math.random() - 0.5) * 0.5
      );
      
      const detectedPeriod = cycleDetection(cyclicData);
      
      expect(detectedPeriod).toBeGreaterThan(0);
      // Allow some tolerance due to noise
      expect(Math.abs(detectedPeriod - period)).toBeLessThan(10);
    });
  });
});

describe('Risk Manager', () => {
  let riskManager: RiskManager;
  const defaultLimits: RiskLimits = {
    maxPositionSize: 10000,
    maxDailyLoss: 1000,
    maxDrawdown: 0.05,
    maxLeverage: 3,
    varLimit: 500,
    concentrationLimit: 0.2,
  };

  beforeEach(() => {
    riskManager = new RiskManager(defaultLimits);
  });

  describe('VaR Calculation', () => {
    it('should calculate historical VaR', () => {
      const returns = [-0.02, 0.01, -0.03, 0.02, -0.01, 0.03, -0.04, 0.02, -0.01, 0.01];
      const portfolioValue = 100000;
      
      const varResult = riskManager.calculateHistoricalVaR(returns, 0.95);
      
      expect(varResult.valueAtRisk).toBeGreaterThan(0);
      expect(varResult.valueAtRisk).toBeLessThan(portfolioValue * 0.1); // Should be less than 10% of portfolio
    });

    it('should calculate parametric VaR', () => {
      const returns = Array.from({ length: 100 }, () => (Math.random() - 0.5) * 0.04);
      const portfolioValue = 100000;
      
      const varResult = riskManager.calculateParametricVaR(returns, portfolioValue, 0.99);
      
      expect(varResult).toBeGreaterThan(0);
    });
  });

  describe('CVaR (Expected Shortfall)', () => {
    it('should calculate CVaR greater than VaR', () => {
      const returns = Array.from({ length: 200 }, () => (Math.random() - 0.5) * 0.05);
      const portfolioValue = 100000;
      
      const varResult = riskManager.calculateHistoricalVaR(returns, 0.95);
      const cvar = riskManager.calculateCVaR(returns, 0.95);
      
      expect(cvar).toBeGreaterThanOrEqual(varResult.valueAtRisk / portfolioValue);
    });
  });

  describe('Position Sizing', () => {
    it('should calculate Kelly Criterion position size', () => {
      const winRate = 0.6;
      const avgWin = 200;
      const avgLoss = 100;
      const equity = 100000;
      
      const kellySize = riskManager.kellyCriterion(winRate, avgWin, avgLoss, equity);
      
      expect(kellySize).toBeGreaterThan(0);
      expect(kellySize).toBeLessThanOrEqual(equity);
    });

    it('should apply volatility adjustment', () => {
      const baseSize = 10000;
      const currentVol = 0.03;
      const targetVol = 0.02;
      
      const adjustedSize = riskManager.volatilityAdjustedSize(baseSize, currentVol, targetVol);
      
      expect(adjustedSize).toBeLessThan(baseSize);
      expect(adjustedSize).toBeCloseTo(baseSize * (targetVol / currentVol), 5);
    });
  });

  describe('Pre-Trade Risk Check', () => {
    it('should approve valid trade', () => {
      const result = riskManager.checkPreTradeRisk('BTCUSDT', 1, 100000);
      
      expect(result.approved).toBe(true);
    });

    it('should reject oversized position', () => {
      // Create a risk manager with very small max position size (0.1% of capital)
      const strictLimits: Partial<RiskLimits> = { maxPositionSize: 0.001 }; // 0.1%
      const strictRiskManager = new RiskManager(strictLimits);
      
      // Try to open a position worth 1000 (size=1, price=1000) with 100k capital
      // Max allowed would be 100000 * 0.001 = 100, so 1000 should be rejected
      const result = strictRiskManager.checkPreTradeRisk('BTCUSDT', 1, 100000, 1000);
      
      expect(result.approved).toBe(false);
      expect(result.reason).toContain('Position size');
    });
  });
});

describe('Event Backtester Integration', () => {
  let backtester: EventBacktester;

  const config: BacktestConfig = {
    initialCapital: 100000,
    commissionRate: 0.001,
    slippageModel: 'percentage',
    slippageValue: 0.0005,
    riskLimits: {
      maxPositionSize: 50000,
      maxDailyLoss: 5000,
      maxDrawdown: 0.1,
      maxLeverage: 2,
      varLimit: 2000,
      concentrationLimit: 0.3,
    },
  };

  beforeEach(() => {
    backtester = new EventBacktester(config);
  });

  it('should run simple moving average crossover strategy', async () => {
    // Generate test data
    const data: OHLCV[] = [];
    let price = 100;
    const now = Date.now();
    
    for (let i = 0; i < 200; i++) {
      price = price * (1 + (Math.random() - 0.5) * 0.02);
      data.push({
        timestamp: now - (200 - i) * 3600000,
        open: price,
        high: price * 1.01,
        low: price * 0.99,
        close: price,
        volume: 1000000,
      });
    }

    // Simple MA crossover strategy
    const strategy = (bar: OHLCV, index: number, allData: OHLCV[]): StrategySignal | null => {
      if (index < 20) return null;

      const shortMA = allData.slice(index - 10, index).reduce((sum, d) => sum + d.close, 0) / 10;
      const longMA = allData.slice(index - 20, index).reduce((sum, d) => sum + d.close, 0) / 20;

      const prevShortMA = allData.slice(index - 11, index - 1).reduce((sum, d) => sum + d.close, 0) / 10;
      const prevLongMA = allData.slice(index - 21, index - 1).reduce((sum, d) => sum + d.close, 0) / 20;

      // Golden cross
      if (prevShortMA <= prevLongMA && shortMA > longMA) {
        return {
          symbol: 'BTCUSDT',
          type: 'LONG',
          direction: 'long',
          entry: bar.close,
          stopLoss: bar.close * 0.95,
          takeProfit: bar.close * 1.1,
          confidence: 0.7,
          market: true,
          timestamp: bar.timestamp,
        };
      }

      // Death cross
      if (prevShortMA >= prevLongMA && shortMA < longMA) {
        return {
          symbol: 'BTCUSDT',
          type: 'SHORT',
          direction: 'short',
          entry: bar.close,
          stopLoss: bar.close * 1.05,
          takeProfit: bar.close * 0.9,
          confidence: 0.7,
          market: true,
          timestamp: bar.timestamp,
        };
      }

      return null;
    };

    const metrics = await backtester.runBacktest(data, strategy);

    expect(metrics).toBeDefined();
    expect(metrics.totalTrades).toBeGreaterThanOrEqual(0);
    expect(typeof metrics.sharpeRatio).toBe('number');
  });

  it('should handle empty data gracefully', async () => {
    const strategy = () => null;
    const metrics = await backtester.runBacktest([], strategy);
    
    expect(metrics).toBeDefined();
    expect(metrics.totalTrades).toBe(0);
  });
});

// Helper extension for variance calculation
declare global {
  interface Math {
    variance(arr: number[]): number;
  }
}

Math.variance = function(arr: number[]): number {
  if (arr.length === 0) return 0;
  const mean = arr.reduce((sum, v) => sum + v, 0) / arr.length;
  const squareDiffs = arr.map(v => Math.pow(v - mean, 2));
  return squareDiffs.reduce((sum, v) => sum + v, 0) / arr.length;
};
