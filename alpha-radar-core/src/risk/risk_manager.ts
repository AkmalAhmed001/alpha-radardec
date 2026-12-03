/**
 * Risk Management System - Production Grade
 * Portfolio-level risk controls and position sizing
 */

import { Signal } from '../../types';

export interface RiskLimits {
  maxPortfolioRisk: number;        // Max % of capital at risk (e.g., 0.02 = 2%)
  maxPositionSize: number;         // Max % per position (e.g., 0.1 = 10%)
  maxCorrelation: number;          // Max portfolio correlation threshold
  maxDrawdown: number;             // Hard stop drawdown (e.g., 0.15 = 15%)
  maxDailyLoss: number;            // Daily loss limit
  maxSectorExposure: Map<string, number>; // Sector-specific limits
  maxOpenPositions: number;        // Maximum concurrent positions
}

export interface VaRResult {
  valueAtRisk: number;
  confidenceLevel: number;
  horizon: number;
  method: 'HISTORICAL' | 'PARAMETRIC' | 'MONTE_CARLO';
}

export interface DrawdownMetrics {
  currentDrawdown: number;
  maxDrawdown: number;
  drawdownDuration: number;
  peakValue: number;
  troughValue: number;
}

export interface PortfolioRiskReport {
  totalExposure: number;
  netExposure: number;
  grossExposure: number;
  concentrationRisk: number;
  correlationMatrix: number[][];
  var95: number;
  cvar95: number;
}

const DEFAULT_RISK_LIMITS: RiskLimits = {
  maxPortfolioRisk: 0.02,          // 2% total portfolio risk
  maxPositionSize: 0.1,            // 10% max per position
  maxCorrelation: 0.7,             // 70% max correlation
  maxDrawdown: 0.15,               // 15% max drawdown
  maxDailyLoss: 0.05,              // 5% daily loss limit
  maxSectorExposure: new Map([['DEFAULT', 0.3]]), // 30% default sector limit
  maxOpenPositions: 10             // Max 10 concurrent positions
};

export class RiskManager {
  private limits: RiskLimits;
  private equityCurve: number[];
  private peakEquity: number;
  private dailyStartEquity: number;
  private dailyStartDay: number;
  
  constructor(limits: Partial<RiskLimits> = {}) {
    this.limits = { ...DEFAULT_RISK_LIMITS, ...limits };
    this.equityCurve = [100000]; // Starting capital
    this.peakEquity = 100000;
    this.dailyStartEquity = 100000;
    this.dailyStartDay = Math.floor(Date.now() / 86400000);
  }

  /**
   * Calculate Value at Risk using historical simulation
   */
  calculateHistoricalVaR(returns: number[], confidenceLevel: number = 0.95, horizon: number = 1): VaRResult {
    if (returns.length < 30) {
      throw new Error('Insufficient data for VaR calculation (need at least 30 observations)');
    }

    const sortedReturns = [...returns].sort((a, b) => a - b);
    const index = Math.floor((1 - confidenceLevel) * sortedReturns.length);
    const varValue = sortedReturns[Math.max(0, index)];

    return {
      valueAtRisk: Math.abs(varValue),
      confidenceLevel,
      horizon,
      method: 'HISTORICAL'
    };
  }

  /**
   * Calculate VaR using parametric (variance-covariance) method
   * Assumes normal distribution of returns
   */
  calculateParametricVaR(returns: number[], confidenceLevel: number = 0.95, horizon: number = 1): VaRResult {
    const n = returns.length;
    if (n < 10) {
      throw new Error('Insufficient data for parametric VaR');
    }

    // Calculate mean and standard deviation
    const mean = returns.reduce((a, b) => a + b, 0) / n;
    const variance = returns.reduce((sum, r) => sum + (r - mean) ** 2, 0) / (n - 1);
    const stdDev = Math.sqrt(variance);

    // Z-score for confidence level
    const zScores: Record<number, number> = {
      0.90: 1.282,
      0.95: 1.645,
      0.99: 2.326
    };
    const zScore = zScores[confidenceLevel] || 1.645;

    // Scale expected return linearly and volatility by sqrt(time).
    const safeHorizon = Math.max(1, horizon);
    const varValue = mean * safeHorizon - stdDev * Math.sqrt(safeHorizon) * zScore;

    return {
      valueAtRisk: Math.abs(varValue),
      confidenceLevel,
      horizon,
      method: 'PARAMETRIC'
    };
  }

  /**
   * Calculate Conditional VaR (Expected Shortfall)
   * Average loss beyond VaR threshold
   */
  calculateCVaR(returns: number[], confidenceLevel: number = 0.95): number {
    const varResult = this.calculateHistoricalVaR(returns, confidenceLevel);
    const varThreshold = -varResult.valueAtRisk;

    // Average of returns worse than VaR
    const tailReturns = returns.filter(r => r <= varThreshold);
    
    if (tailReturns.length === 0) {
      return varResult.valueAtRisk;
    }

    const cvar = tailReturns.reduce((a, b) => a + b, 0) / tailReturns.length;
    return Math.abs(cvar);
  }

  /**
   * Monitor real-time drawdown
   */
  recordEquity(currentEquity: number, timestamp: number = Date.now()): void {
    if (!Number.isFinite(currentEquity) || currentEquity <= 0) return;
    const day = Math.floor(timestamp / 86400000);
    if (day !== this.dailyStartDay) {
      this.dailyStartDay = day;
      this.dailyStartEquity = currentEquity;
    }
    this.equityCurve.push(currentEquity);
    if (currentEquity > this.peakEquity) this.peakEquity = currentEquity;
  }

  monitorDrawdown(currentEquity: number): DrawdownMetrics {
    // This is a read-only calculation. Call recordEquity when a new mark is
    // received; risk checks must not alter the equity history.
    const peakEquity = Math.max(this.peakEquity, currentEquity);

    // Current drawdown
    const currentDrawdown = (peakEquity - currentEquity) / peakEquity;

    // Maximum drawdown
    let maxDrawdown = 0;
    let peak = this.equityCurve[0];
    
    for (const equity of this.equityCurve) {
      if (equity > peak) {
        peak = equity;
      }
      const drawdown = (peak - equity) / peak;
      maxDrawdown = Math.max(maxDrawdown, drawdown);
    }

    // Drawdown duration (bars since peak)
    let drawdownDuration = 0;
    for (let i = this.equityCurve.length - 1; i >= 0; i--) {
      if (this.equityCurve[i] >= peakEquity) {
        break;
      }
      drawdownDuration++;
    }

    return {
      currentDrawdown,
      maxDrawdown,
      drawdownDuration,
      peakValue: peakEquity,
      troughValue: currentEquity
    };
  }

  /**
   * Check if adding a new position violates risk limits
   */
  canOpenPosition(
    signal: Signal, 
    currentCapital: number, 
    openPositions: number
  ): { allowed: boolean; reason?: string; maxSize: number } {
    // Check max open positions
    if (openPositions >= this.limits.maxOpenPositions) {
      return { 
        allowed: false, 
        reason: `Maximum open positions (${this.limits.maxOpenPositions}) reached`,
        maxSize: 0
      };
    }

    // Check daily loss limit against the opening equity for the UTC day.
    const currentEquity = currentCapital;
    const day = Math.floor(Date.now() / 86400000);
    if (day !== this.dailyStartDay) {
      this.dailyStartDay = day;
      this.dailyStartEquity = currentEquity;
    }
    const dailyReturn = this.dailyStartEquity > 0
      ? (currentEquity - this.dailyStartEquity) / this.dailyStartEquity
      : 0;
    
    if (dailyReturn < -this.limits.maxDailyLoss) {
      return {
        allowed: false,
        reason: `Daily loss limit (${(this.limits.maxDailyLoss * 100).toFixed(1)}%) exceeded`,
        maxSize: 0
      };
    }

    // Check maximum drawdown
    const drawdownMetrics = this.monitorDrawdown(currentEquity);
    if (drawdownMetrics.maxDrawdown >= this.limits.maxDrawdown) {
      return {
        allowed: false,
        reason: `Maximum drawdown (${(this.limits.maxDrawdown * 100).toFixed(1)}%) exceeded`,
        maxSize: 0
      };
    }

    // Calculate maximum allowed position size
    const maxPositionValue = currentCapital * this.limits.maxPositionSize;
    const riskAmount = currentCapital * this.limits.maxPortfolioRisk;
    
    // Position size based on stop loss distance
    const stopLossDistance = Math.abs(signal.price - signal.risk.stop_loss) / signal.price;
    const maxPositionByRisk = stopLossDistance > 0 ? riskAmount / stopLossDistance : maxPositionValue;

    const maxSize = Math.min(maxPositionValue, maxPositionByRisk);

    return {
      allowed: true,
      maxSize
    };
  }

  /**
   * Kelly Criterion for optimal position sizing
   * Returns fraction of capital to allocate
   */
  calculateKellyPosition(winRate: number, payoffRatio: number, kellyFraction: number = 0.25): number {
    // Kelly formula: f* = (p * b - q) / b
    // where p = win probability, q = loss probability, b = payoff ratio
    const p = winRate;
    const q = 1 - winRate;
    const b = payoffRatio;

    const kelly = (p * b - q) / b;
    
    // Apply fractional Kelly (typically 25% for safety)
    const fractionalKelly = kelly * kellyFraction;

    // Clamp to reasonable range
    return Math.max(0, Math.min(0.25, fractionalKelly));
  }

  /**
   * Volatility-adjusted position sizing
   * Reduces position size in high volatility environments
   */
  calculateVolatilityAdjustedSize(
    baseSize: number,
    currentVolatility: number,
    targetVolatility: number = 0.02
  ): number {
    const volRatio = targetVolatility / currentVolatility;
    return baseSize * Math.max(0.5, Math.min(1.5, volRatio));
  }

  /**
   * Calculate portfolio correlation matrix
   */
  calculateCorrelationMatrix(returns: number[][]): number[][] {
    const nAssets = returns.length;
    if (nAssets === 0) return [];

    const nPeriods = returns[0].length;
    if (nPeriods < 10) {
      throw new Error('Insufficient data for correlation calculation');
    }

    // Calculate means
    const means = returns.map(asset => 
      asset.reduce((a, b) => a + b, 0) / nPeriods
    );

    // Calculate standard deviations
    const stdDevs = returns.map((asset, i) => {
      const variance = asset.reduce((sum, r) => sum + (r - means[i]) ** 2, 0) / (nPeriods - 1);
      return Math.sqrt(variance);
    });

    // Calculate correlation matrix
    const matrix: number[][] = [];
    for (let i = 0; i < nAssets; i++) {
      matrix[i] = [];
      for (let j = 0; j < nAssets; j++) {
        if (i === j) {
          matrix[i][j] = 1.0;
        } else {
          let covariance = 0;
          for (let t = 0; t < nPeriods; t++) {
            covariance += (returns[i][t] - means[i]) * (returns[j][t] - means[j]);
          }
          covariance /= (nPeriods - 1);
          
          const correlation = covariance / (stdDevs[i] * stdDevs[j]);
          matrix[i][j] = isNaN(correlation) ? 0 : correlation;
        }
      }
    }

    return matrix;
  }

  /**
   * Analyze overall portfolio risk
   */
  analyzePortfolioRisk(positions: Array<{ symbol: string; weight: number; returns: number[] }>): PortfolioRiskReport {
    if (positions.length === 0) {
      return {
        totalExposure: 0,
        netExposure: 0,
        grossExposure: 0,
        concentrationRisk: 0,
        correlationMatrix: [],
        var95: 0,
        cvar95: 0
      };
    }

    // Calculate exposures
    const longExposure = positions.filter(p => p.weight > 0).reduce((sum, p) => sum + p.weight, 0);
    const shortExposure = positions.filter(p => p.weight < 0).reduce((sum, p) => sum + Math.abs(p.weight), 0);
    
    const grossExposure = longExposure + shortExposure;
    const netExposure = longExposure - shortExposure;

    // Concentration risk (Herfindahl index)
    const concentrationRisk = positions.reduce((sum, p) => sum + p.weight ** 2, 0);

    // Correlation matrix
    const returnsMatrix = positions.map(p => p.returns);
    const correlationMatrix = this.calculateCorrelationMatrix(returnsMatrix);

    // Portfolio VaR and CVaR
    const portfolioReturns: number[] = [];
    for (let t = 0; t < positions[0].returns.length; t++) {
      let portReturn = 0;
      for (const position of positions) {
        portReturn += position.weight * position.returns[t];
      }
      portfolioReturns.push(portReturn);
    }

    const varResult = this.calculateHistoricalVaR(portfolioReturns, 0.95);
    const cvar = this.calculateCVaR(portfolioReturns, 0.95);

    return {
      totalExposure: grossExposure,
      netExposure,
      grossExposure,
      concentrationRisk,
      correlationMatrix,
      var95: varResult.valueAtRisk,
      cvar95: cvar
    };
  }

  /**
   * Kelly Criterion for optimal position sizing
   */
  kellyCriterion(winRate: number, avgWin: number, avgLoss: number): number {
    const b = avgWin / Math.abs(avgLoss); // Win/loss ratio
    const kelly = (winRate * b - (1 - winRate)) / b;
    return Math.max(0, Math.min(0.25, kelly)); // Cap at 25%
  }

  /**
   * Approve position size with risk checks
   */
  approvePositionSize(
    requestedSize: number,
    price: number,
    capital: number,
    currentPosition: any,
    symbol: string = 'UNKNOWN'
  ): number {
    const maxPositionValue = capital * this.limits.maxPositionSize;
    const requestedValue = requestedSize * price;
    
    // If there's an existing position, reduce available capacity
    let availableCapacity = maxPositionValue;
    if (currentPosition) {
      const currentValue = currentPosition.size * currentPosition.entryPrice;
      availableCapacity -= currentValue;
    }
    
    // Check against available capacity
    const approvedValue = Math.min(requestedValue, availableCapacity);
    const approvedSize = approvedValue / price;
    
    // Pre-trade risk check must receive the real symbol, price, and requested size.
    const riskCheck = this.checkPreTradeRisk(symbol, requestedSize, capital, price);
    if (!riskCheck.approved) {
      return 0;
    }
    
    return Math.max(0, approvedSize);
  }

  /**
   * Calculate position size based on risk parameters
   */
  calculatePositionSize(symbol: string, capital: number, stopLossDistance?: number): number {
    const maxRiskAmount = capital * this.limits.maxPortfolioRisk;
    
    if (stopLossDistance && stopLossDistance > 0) {
      // Size based on stop loss distance
      const riskPerUnit = stopLossDistance;
      const positionValue = maxRiskAmount / riskPerUnit;
      
      // Apply position size limit
      const maxPositionValue = capital * this.limits.maxPositionSize;
      return Math.min(positionValue, maxPositionValue);
    }
    
    // Default: use percentage of capital
    return capital * this.limits.maxPositionSize;
  }

  /**
   * Pre-trade risk check
   */
  checkPreTradeRisk(symbol: string, size: number, capital: number, price?: number): { approved: boolean; reason?: string } {
    // Check daily loss limit
    const currentEquity = this.equityCurve[this.equityCurve.length - 1];
    const dailyPnL = currentEquity - this.equityCurve[Math.max(0, this.equityCurve.length - 24)]; // Approx 24 bars
    
    if (dailyPnL < -capital * this.limits.maxDailyLoss) {
      return { approved: false, reason: 'Daily loss limit exceeded' };
    }
    
    // Check drawdown limit
    const currentDrawdown = (this.peakEquity - currentEquity) / this.peakEquity;
    if (currentDrawdown > this.limits.maxDrawdown) {
      return { approved: false, reason: 'Maximum drawdown exceeded' };
    }
    
    // Check position size limit if price is provided
    if (price !== undefined && price > 0) {
      const positionValue = size * price;
      const maxPositionValue = capital * this.limits.maxPositionSize;
      
      if (positionValue > maxPositionValue) {
        return { approved: false, reason: `Position size ${positionValue.toFixed(2)} exceeds maximum ${maxPositionValue.toFixed(2)}` };
      }
    }
    
    return { approved: true };
  }

  /**
   * Volatility-adjusted position sizing
   * Reduces position size when volatility is high
   */
  volatilityAdjustedSize(baseSize: number, currentVolatility: number, targetVolatility: number = 0.02): number {
    if (currentVolatility <= 0 || targetVolatility <= 0) {
      return baseSize;
    }
    
    const volRatio = targetVolatility / currentVolatility;
    const adjustedSize = Math.floor(baseSize * volRatio);
    
    return Math.max(0, adjustedSize);
  }

  /**
   * Reset risk manager state
   */
  reset(initialCapital: number = 100000): void {
    this.equityCurve = [initialCapital];
    this.peakEquity = initialCapital;
  }
}

export default RiskManager;
