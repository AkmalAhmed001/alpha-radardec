/**
 * Risk Management System - Production Grade
 * Portfolio-level risk controls and position sizing
 */

import { Signal } from '../../types';
import { PHASE1_CONFIG, PortfolioRiskConfig } from '../../config/phase1';
import { normalizeStrategyId } from '../signal_id';

export type PortfolioAdmissionLimits = PortfolioRiskConfig;

export interface PortfolioAdmissionSnapshot {
  open_positions_at_entry: number;
  same_direction_open_at_entry: number;
  strategy_open_at_entry: number;
}

export interface PortfolioAdmissionResult {
  allowed: boolean;
  reason?: 'MAX_OPEN_POSITIONS' | 'MAX_SAME_DIRECTION' | 'MAX_PER_STRATEGY';
  detail?: string;
  snapshot: PortfolioAdmissionSnapshot;
}

export function evaluatePortfolioAdmission(
  openTrades: Signal[],
  candidate: Signal,
  limits: PortfolioAdmissionLimits = PHASE1_CONFIG.portfolioRisk
): PortfolioAdmissionResult {
  const candidateStrat = normalizeStrategyId(candidate.strategy || candidate.strategy_name || 'default');
  const openCount = openTrades.length;
  const sameDirectionCount = openTrades.filter((t) => t.type === candidate.type).length;
  const strategyCount = openTrades.filter(
    (t) => normalizeStrategyId(t.strategy || t.strategy_name || 'default') === candidateStrat
  ).length;

  const snapshot: PortfolioAdmissionSnapshot = {
    open_positions_at_entry: openCount,
    same_direction_open_at_entry: sameDirectionCount,
    strategy_open_at_entry: strategyCount,
  };

  if (openCount >= limits.maxOpenPositions) {
    return {
      allowed: false,
      reason: 'MAX_OPEN_POSITIONS',
      detail: `Open positions (${openCount}) reached portfolio cap (${limits.maxOpenPositions})`,
      snapshot,
    };
  }
  if (sameDirectionCount >= limits.maxSameDirection) {
    return {
      allowed: false,
      reason: 'MAX_SAME_DIRECTION',
      detail: `Same-direction ${candidate.type} open positions (${sameDirectionCount}) reached cap (${limits.maxSameDirection})`,
      snapshot,
    };
  }
  if (strategyCount >= limits.maxPerStrategy) {
    return {
      allowed: false,
      reason: 'MAX_PER_STRATEGY',
      detail: `Open positions for strategy ${candidateStrat} (${strategyCount}) reached cap (${limits.maxPerStrategy})`,
      snapshot,
    };
  }

  return { allowed: true, snapshot };
}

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
  
  constructor(limits: Partial<RiskLimits> = {}) {
    this.limits = { ...DEFAULT_RISK_LIMITS, ...limits };
    this.equityCurve = [100000]; // Starting capital
    this.peakEquity = 100000;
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

    // VaR = μ - σ * z
    const varValue = mean - stdDev * zScore;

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
  monitorDrawdown(currentEquity: number): DrawdownMetrics {
    this.equityCurve.push(currentEquity);
    
    // Update peak
    if (currentEquity > this.peakEquity) {
      this.peakEquity = currentEquity;
    }

    // Current drawdown
    const currentDrawdown = (this.peakEquity - currentEquity) / this.peakEquity;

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
      if (this.equityCurve[i] >= this.peakEquity) {
        break;
      }
      drawdownDuration++;
    }

    return {
      currentDrawdown,
      maxDrawdown,
      drawdownDuration,
      peakValue: this.peakEquity,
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

    // Check daily loss limit
    const todayStart = this.equityCurve[this.equityCurve.length - 1];
    const currentEquity = this.equityCurve[this.equityCurve.length - 1];
    const dailyReturn = (currentEquity - todayStart) / todayStart;
    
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
    currentPosition: any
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
    const approvedSize = Math.floor(approvedValue / price);
    
    // Pre-trade risk check
    const riskCheck = this.checkPreTradeRisk('SYMBOL', 1, capital);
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
  checkPreTradeRisk(symbol: string, direction: number, capital: number): { approved: boolean; reason?: string } {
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
    
    // Check open positions limit
    // (Would need position tracking for full implementation)
    
    return { approved: true };
  }

  /**
   * Phase 1 portfolio admission check enforcing concurrent open, direction, and strategy caps
   */
  evaluatePortfolioAdmission(
    openTrades: Signal[],
    candidate: Signal,
    limits: PortfolioAdmissionLimits = PHASE1_CONFIG.portfolioRisk
  ): PortfolioAdmissionResult {
    return evaluatePortfolioAdmission(openTrades, candidate, limits);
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
