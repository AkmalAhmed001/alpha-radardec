/**
 * Performance Analytics Module
 * Comprehensive performance measurement and attribution
 */

import { Trade } from '../types';

export interface PerformanceMetrics {
  // Returns
  totalReturn: number;
  annualizedReturn: number;
  cumulativeReturn: number;
  
  // Risk Metrics
  volatility: number;
  annualizedVolatility: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  maxDrawdown: number;
  maxDrawdownDuration: number;
  
  // VaR Metrics
  valueAtRisk95: number;
  conditionalVaR95: number;
  
  // Trading Statistics
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  profitFactor: number;
  averageWin: number;
  averageLoss: number;
  winLossRatio: number;
  averageTrade: number;
  averageWinnerDuration: number;
  averageLoserDuration: number;
  
  // Equity Curve Analysis
  equityCurve: number[];
  underwaterCurve: number[];
  rollingSharpe: number[];
  rollingSortino: number[];
}

export interface TradeAnalysis {
  trades: Trade[];
  tradeDistribution: {
    byMonth: Map<string, number>;
    byDayOfWeek: Map<number, number>;
    byHour: Map<number, number>;
  };
  consecutiveWins: number;
  consecutiveLosses: number;
  largestWin: number;
  largestLoss: number;
}

export interface PerformanceData {
  trades: Trade[];
  equityCurve: number[];
  timestamps: number[];
  initialCapital: number;
}

export class PerformanceAnalytics {
  private readonly TRADING_DAYS_PER_YEAR = 252;
  private readonly RISK_FREE_RATE = 0.02; // 2% annual

  /**
   * Calculate all performance metrics
   */
  calculateAllMetrics(data: PerformanceData): PerformanceMetrics {
    const { trades, equityCurve, timestamps, initialCapital } = data;
    
    // Calculate returns
    const returns = this.calculateReturns(equityCurve);
    const totalReturn = (equityCurve[equityCurve.length - 1] - initialCapital) / initialCapital;
    const daysElapsed = (timestamps[timestamps.length - 1] - timestamps[0]) / (1000 * 60 * 60 * 24);
    const yearsElapsed = daysElapsed / 365;
    const annualizedReturn = Math.pow(1 + totalReturn, 1 / yearsElapsed) - 1;

    // Risk metrics
    const volatility = this.standardDeviation(returns);
    const annualizedVolatility = volatility * Math.sqrt(this.TRADING_DAYS_PER_YEAR);
    const excessReturns = returns.map(r => r - this.RISK_FREE_RATE / this.TRADING_DAYS_PER_YEAR);
    const sharpeRatio = (annualizedReturn - this.RISK_FREE_RATE) / annualizedVolatility;
    const sortinoRatio = this.calculateSortinoRatio(returns, annualizedReturn);
    
    // Drawdown analysis
    const drawdowns = this.calculateDrawdowns(equityCurve);
    const maxDrawdown = Math.min(...drawdowns);
    const maxDrawdownDuration = this.calculateMaxDrawdownDuration(drawdowns);
    const calmarRatio = annualizedReturn / Math.abs(maxDrawdown);

    // VaR calculations
    const valueAtRisk95 = this.calculateVaR(returns, 0.95);
    const conditionalVaR95 = this.calculateCVaR(returns, 0.95);

    // Trading statistics
    const winningTrades = trades.filter(t => t.pnl > 0);
    const losingTrades = trades.filter(t => t.pnl <= 0);
    const winRate = trades.length > 0 ? winningTrades.length / trades.length : 0;
    
    const grossProfit = winningTrades.reduce((sum, t) => sum + t.pnl, 0);
    const grossLoss = Math.abs(losingTrades.reduce((sum, t) => sum + t.pnl, 0));
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : Infinity;
    
    const averageWin = winningTrades.length > 0 
      ? grossProfit / winningTrades.length 
      : 0;
    const averageLoss = losingTrades.length > 0 
      ? grossLoss / losingTrades.length 
      : 0;
    const winLossRatio = averageLoss > 0 ? averageWin / averageLoss : Infinity;
    
    const averageTrade = trades.length > 0 
      ? trades.reduce((sum, t) => sum + t.pnl, 0) / trades.length 
      : 0;

    // Duration analysis
    const winnerDurations = winningTrades.map(t => 
      (t.exitTimestamp - t.entryTimestamp) / (1000 * 60 * 60)
    ); // in hours
    const loserDurations = losingTrades.map(t => 
      (t.exitTimestamp - t.entryTimestamp) / (1000 * 60 * 60)
    );
    
    const averageWinnerDuration = winnerDurations.length > 0
      ? winnerDurations.reduce((a, b) => a + b, 0) / winnerDurations.length
      : 0;
    const averageLoserDuration = loserDurations.length > 0
      ? loserDurations.reduce((a, b) => a + b, 0) / loserDurations.length
      : 0;

    // Rolling metrics
    const rollingSharpe = this.calculateRollingMetric(returns, 20, (r) => {
      const mean = r.reduce((a, b) => a + b, 0) / r.length;
      const std = this.standardDeviation(r);
      return std > 0 ? (mean * 252 - this.RISK_FREE_RATE) / (std * Math.sqrt(252)) : 0;
    });

    const rollingSortino = this.calculateRollingMetric(returns, 20, (r) => {
      const mean = r.reduce((a, b) => a + b, 0) / r.length;
      const downside = r.filter(x => x < 0);
      const downsideDev = downside.length > 0 
        ? Math.sqrt(downside.reduce((a, b) => a + b * b, 0) / downside.length)
        : 0;
      return downsideDev > 0 ? (mean * 252 - this.RISK_FREE_RATE) / (downsideDev * Math.sqrt(252)) : 0;
    });

    return {
      totalReturn,
      annualizedReturn,
      cumulativeReturn: totalReturn,
      volatility,
      annualizedVolatility,
      sharpeRatio: isFinite(sharpeRatio) ? sharpeRatio : 0,
      sortinoRatio: isFinite(sortinoRatio) ? sortinoRatio : 0,
      calmarRatio: isFinite(calmarRatio) ? calmarRatio : 0,
      maxDrawdown,
      maxDrawdownDuration,
      valueAtRisk95,
      conditionalVaR95,
      totalTrades: trades.length,
      winningTrades: winningTrades.length,
      losingTrades: losingTrades.length,
      winRate,
      profitFactor: isFinite(profitFactor) ? profitFactor : Infinity,
      averageWin,
      averageLoss,
      winLossRatio: isFinite(winLossRatio) ? winLossRatio : Infinity,
      averageTrade,
      averageWinnerDuration,
      averageLoserDuration,
      equityCurve,
      underwaterCurve: drawdowns,
      rollingSharpe,
      rollingSortino,
    };
  }

  /**
   * Analyze individual trades
   */
  analyzeTrades(trades: Trade[]): TradeAnalysis {
    if (trades.length === 0) {
      return {
        trades: [],
        tradeDistribution: {
          byMonth: new Map(),
          byDayOfWeek: new Map(),
          byHour: new Map(),
        },
        consecutiveWins: 0,
        consecutiveLosses: 0,
        largestWin: 0,
        largestLoss: 0,
      };
    }

    const byMonth = new Map<string, number>();
    const byDayOfWeek = new Map<number, number>();
    const byHour = new Map<number, number>();

    for (const trade of trades) {
      const date = new Date(trade.entryTimestamp);
      const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      const dayOfWeek = date.getDay();
      const hour = date.getHours();

      byMonth.set(monthKey, (byMonth.get(monthKey) || 0) + trade.pnl);
      byDayOfWeek.set(dayOfWeek, (byDayOfWeek.get(dayOfWeek) || 0) + trade.pnl);
      byHour.set(hour, (byHour.get(hour) || 0) + trade.pnl);
    }

    // Consecutive wins/losses
    let maxConsecutiveWins = 0;
    let maxConsecutiveLosses = 0;
    let currentWins = 0;
    let currentLosses = 0;

    for (const trade of trades) {
      if (trade.pnl > 0) {
        currentWins++;
        currentLosses = 0;
        maxConsecutiveWins = Math.max(maxConsecutiveWins, currentWins);
      } else {
        currentLosses++;
        currentWins = 0;
        maxConsecutiveLosses = Math.max(maxConsecutiveLosses, currentLosses);
      }
    }

    const pnls = trades.map(t => t.pnl);

    return {
      trades,
      tradeDistribution: {
        byMonth,
        byDayOfWeek,
        byHour,
      },
      consecutiveWins: maxConsecutiveWins,
      consecutiveLosses: maxConsecutiveLosses,
      largestWin: Math.max(0, ...pnls),
      largestLoss: Math.min(0, ...pnls),
    };
  }

  /**
   * Calculate simple returns from equity curve
   */
  private calculateReturns(equityCurve: number[]): number[] {
    const returns: number[] = [];
    for (let i = 1; i < equityCurve.length; i++) {
      returns.push((equityCurve[i] - equityCurve[i - 1]) / equityCurve[i - 1]);
    }
    return returns;
  }

  /**
   * Calculate drawdowns from equity curve
   */
  private calculateDrawdowns(equityCurve: number[]): number[] {
    const drawdowns: number[] = [];
    let peak = equityCurve[0];

    for (const equity of equityCurve) {
      if (equity > peak) {
        peak = equity;
      }
      drawdowns.push((equity - peak) / peak);
    }

    return drawdowns;
  }

  /**
   * Calculate maximum drawdown duration
   */
  private calculateMaxDrawdownDuration(drawdowns: number[]): number {
    let maxDuration = 0;
    let currentDuration = 0;
    let inDrawdown = false;

    for (const dd of drawdowns) {
      if (dd < 0) {
        if (!inDrawdown) {
          inDrawdown = true;
        }
        currentDuration++;
      } else {
        if (inDrawdown) {
          maxDuration = Math.max(maxDuration, currentDuration);
          currentDuration = 0;
          inDrawdown = false;
        }
      }
    }

    // Check if still in drawdown
    if (inDrawdown) {
      maxDuration = Math.max(maxDuration, currentDuration);
    }

    return maxDuration;
  }

  /**
   * Calculate Value at Risk
   */
  private calculateVaR(returns: number[], confidence: number): number {
    const sorted = [...returns].sort((a, b) => a - b);
    const index = Math.floor((1 - confidence) * sorted.length);
    return sorted[Math.max(0, index)];
  }

  /**
   * Calculate Conditional VaR (Expected Shortfall)
   */
  private calculateCVaR(returns: number[], confidence: number): number {
    const varValue = this.calculateVaR(returns, confidence);
    const tailReturns = returns.filter(r => r <= varValue);
    
    if (tailReturns.length === 0) {
      return varValue;
    }
    
    return tailReturns.reduce((a, b) => a + b, 0) / tailReturns.length;
  }

  /**
   * Calculate Sortino Ratio
   */
  private calculateSortinoRatio(returns: number[], annualizedReturn: number): number {
    const downsideReturns = returns.filter(r => r < 0);
    
    if (downsideReturns.length === 0) {
      return Infinity;
    }
    
    const downsideDeviation = Math.sqrt(
      downsideReturns.reduce((sum, r) => sum + r * r, 0) / returns.length
    );
    
    const annualizedDownsideDev = downsideDeviation * Math.sqrt(this.TRADING_DAYS_PER_YEAR);
    
    return annualizedDownsideDev > 0 
      ? (annualizedReturn - this.RISK_FREE_RATE) / annualizedDownsideDev 
      : Infinity;
  }

  /**
   * Calculate rolling metric over a window
   */
  private calculateRollingMetric(
    values: number[],
    windowSize: number,
    calculator: (window: number[]) => number
  ): number[] {
    const result: number[] = [];
    
    for (let i = windowSize; i <= values.length; i++) {
      const window = values.slice(i - windowSize, i);
      result.push(calculator(window));
    }
    
    return result;
  }

  /**
   * Calculate standard deviation
   */
  private standardDeviation(values: number[]): number {
    if (values.length === 0) return 0;
    
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const squaredDiffs = values.map(v => Math.pow(v - mean, 2));
    const variance = squaredDiffs.reduce((a, b) => a + b, 0) / values.length;
    
    return Math.sqrt(variance);
  }

  /**
   * Generate performance report summary
   */
  generateReport(metrics: PerformanceMetrics): string {
    const lines = [
      '=== PERFORMANCE REPORT ===',
      '',
      'RETURNS:',
      `  Total Return: ${(metrics.totalReturn * 100).toFixed(2)}%`,
      `  Annualized Return: ${(metrics.annualizedReturn * 100).toFixed(2)}%`,
      '',
      'RISK METRICS:',
      `  Volatility (Ann.): ${(metrics.annualizedVolatility * 100).toFixed(2)}%`,
      `  Sharpe Ratio: ${metrics.sharpeRatio.toFixed(2)}`,
      `  Sortino Ratio: ${metrics.sortinoRatio.toFixed(2)}`,
      `  Calmar Ratio: ${metrics.calmarRatio.toFixed(2)}`,
      `  Max Drawdown: ${(metrics.maxDrawdown * 100).toFixed(2)}%`,
      `  Max DD Duration: ${metrics.maxDrawdownDuration} days`,
      '',
      'TAIL RISK:',
      `  VaR (95%): ${(metrics.valueAtRisk95 * 100).toFixed(2)}%`,
      `  CVaR (95%): ${(metrics.conditionalVaR95 * 100).toFixed(2)}%`,
      '',
      'TRADING STATISTICS:',
      `  Total Trades: ${metrics.totalTrades}`,
      `  Win Rate: ${(metrics.winRate * 100).toFixed(2)}%`,
      `  Profit Factor: ${metrics.profitFactor.toFixed(2)}`,
      `  Avg Win: $${metrics.averageWin.toFixed(2)}`,
      `  Avg Loss: $${metrics.averageLoss.toFixed(2)}`,
      `  Win/Loss Ratio: ${metrics.winLossRatio.toFixed(2)}`,
      `  Avg Trade: $${metrics.averageTrade.toFixed(2)}`,
      '',
      '=========================',
    ];

    return lines.join('\n');
  }

  /**
   * Simplified calculate method for backtester integration
   */
  calculate(trades: Trade[], initialCapital: number): PerformanceMetrics {
    if (trades.length === 0) return this.getEmptyMetrics();

    const equityCurve = [initialCapital];
    let cumulativePnl = 0;
    for (const trade of trades) {
      cumulativePnl += trade.pnl;
      equityCurve.push(initialCapital + cumulativePnl);
    }

    const returns = this.calculateReturns(equityCurve);
    const totalReturn = (equityCurve[equityCurve.length - 1] - initialCapital) / initialCapital;
    const yearsElapsed = Math.max(trades.length / (this.TRADING_DAYS_PER_YEAR * 365), 0.001);
    const annualizedReturn = Math.pow(1 + totalReturn, 1 / yearsElapsed) - 1;
    const volatility = this.standardDeviation(returns);
    const annualizedVolatility = volatility * Math.sqrt(this.TRADING_DAYS_PER_YEAR);
    const sharpeRatio = volatility > 0 ? (annualizedReturn - this.RISK_FREE_RATE) / annualizedVolatility : 0;
    const sortinoRatio = this.calculateSortinoRatio(returns, annualizedReturn);
    const drawdowns = this.calculateDrawdowns(equityCurve);
    const maxDrawdown = Math.min(...drawdowns, 0);
    const maxDrawdownDuration = this.calculateMaxDrawdownDuration(drawdowns);
    const calmarRatio = maxDrawdown !== 0 ? annualizedReturn / Math.abs(maxDrawdown) : 0;
    const valueAtRisk95 = this.calculateVaR(returns, 0.95);
    const conditionalVaR95 = this.calculateCVaR(returns, 0.95);
    const winningTrades = trades.filter(t => t.pnl > 0);
    const losingTrades = trades.filter(t => t.pnl <= 0);
    const winRate = winningTrades.length / trades.length;
    const totalProfit = winningTrades.reduce((sum, t) => sum + t.pnl, 0);
    const totalLoss = Math.abs(losingTrades.reduce((sum, t) => sum + t.pnl, 0));
    const profitFactor = totalLoss > 0 ? totalProfit / totalLoss : Infinity;
    const averageWin = winningTrades.length > 0 ? totalProfit / winningTrades.length : 0;
    const averageLoss = losingTrades.length > 0 ? totalLoss / losingTrades.length : 0;
    const winLossRatio = averageLoss > 0 ? averageWin / averageLoss : Infinity;
    const averageTrade = trades.reduce((sum, t) => sum + t.pnl, 0) / trades.length;

    return {
      totalReturn, annualizedReturn, cumulativeReturn: totalReturn,
      volatility, annualizedVolatility, sharpeRatio, sortinoRatio,
      calmarRatio, maxDrawdown: Math.abs(maxDrawdown), maxDrawdownDuration,
      valueAtRisk95, conditionalVaR95,
      totalTrades: trades.length, winningTrades: winningTrades.length,
      losingTrades: losingTrades.length, winRate, profitFactor,
      averageWin, averageLoss, winLossRatio, averageTrade,
      averageWinnerDuration: 0, averageLoserDuration: 0,
      equityCurve, underwaterCurve: drawdowns, rollingSharpe: [], rollingSortino: []
    };
  }

  private getEmptyMetrics(): PerformanceMetrics {
    return {
      totalReturn: 0, annualizedReturn: 0, cumulativeReturn: 0,
      volatility: 0, annualizedVolatility: 0, sharpeRatio: 0, sortinoRatio: 0,
      calmarRatio: 0, maxDrawdown: 0, maxDrawdownDuration: 0,
      valueAtRisk95: 0, conditionalVaR95: 0,
      totalTrades: 0, winningTrades: 0, losingTrades: 0, winRate: 0,
      profitFactor: 0, averageWin: 0, averageLoss: 0, winLossRatio: 0,
      averageTrade: 0, averageWinnerDuration: 0, averageLoserDuration: 0,
      equityCurve: [], underwaterCurve: [], rollingSharpe: [], rollingSortino: []
    };
  }
}
