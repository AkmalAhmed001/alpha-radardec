/**
 * Multi-Strategy Orchestrator
 * Dynamically allocates capital across multiple strategies based on performance and regime
 */

import { OHLCV, StrategySignal, Position } from '../types';
import { PerformanceAnalytics, PerformanceMetrics } from '../analytics/performance';
import { RegimeState } from '../math/statistics';

export interface StrategyConfig {
  id: string;
  name: string;
  minCapital: number;
  maxCapital: number;
  targetAllocation: number; // 0-1
  enabled: boolean;
}

export interface StrategyInstance {
  config: StrategyConfig;
  allocateCapital: number;
  currentMetrics: PerformanceMetrics | null;
  activeSignals: StrategySignal[];
  positions: Map<string, Position>;
  signals: (bar: OHLCV, index: number, data: OHLCV[]) => StrategySignal | null;
}

export interface AllocationResult {
  strategyId: string;
  allocatedCapital: number;
  weight: number;
  confidence: number;
}

export interface OrchestratorConfig {
  totalCapital: number;
  rebalanceFrequency: number; // in bars
  minAllocationThreshold: number;
  performanceLookback: number;
}

export class MultiStrategyOrchestrator {
  private config: OrchestratorConfig;
  private strategies: Map<string, StrategyInstance> = new Map();
  private analytics: PerformanceAnalytics;
  private barCounter: number = 0;
  private lastRebalance: number = 0;
  
  // Performance tracking
  private strategyReturns: Map<string, number[]> = new Map();
  private strategyWeights: Map<string, number> = new Map();

  constructor(config: OrchestratorConfig) {
    this.config = config;
    this.analytics = new PerformanceAnalytics();
    
    // Initialize equal weights
    this.strategyWeights = new Map();
  }

  /**
   * Register a strategy with the orchestrator
   */
  registerStrategy(
    id: string,
    config: StrategyConfig,
    signalFunction: (bar: OHLCV, index: number, data: OHLCV[]) => StrategySignal | null
  ): void {
    const instance: StrategyInstance = {
      config,
      allocateCapital: config.targetAllocation * this.config.totalCapital,
      currentMetrics: null,
      activeSignals: [],
      positions: new Map(),
      signals: signalFunction,
    };

    this.strategies.set(id, instance);
    this.strategyReturns.set(id, []);
    this.strategyWeights.set(id, config.targetAllocation);
  }

  /**
   * Process a new bar and generate signals from all strategies
   */
  processBar(bar: OHLCV, index: number, data: OHLCV[]): Map<string, StrategySignal[]> {
    this.barCounter++;
    const allSignals = new Map<string, StrategySignal[]>();

    for (const [id, strategy] of this.strategies.entries()) {
      if (!strategy.config.enabled) continue;

      const signal = strategy.signals(bar, index, data);
      const signals = allSignals.get(id) || [];
      
      if (signal) {
        signals.push(signal);
        strategy.activeSignals.push(signal);
      }

      allSignals.set(id, signals);
    }

    // Check if rebalancing is needed
    if (this.barCounter - this.lastRebalance >= this.config.rebalanceFrequency) {
      this.rebalanceAllocations();
    }

    return allSignals;
  }

  /**
   * Rebalance capital allocations based on performance
   */
  private rebalanceAllocations(): void {
    this.lastRebalance = this.barCounter;

    const allocations: AllocationResult[] = [];
    let totalWeight = 0;

    for (const [id, strategy] of this.strategies.entries()) {
      if (!strategy.config.enabled) continue;

      const returns = this.strategyReturns.get(id) || [];
      const weight = this.calculateStrategyWeight(id, returns);
      
      const allocatedCapital = Math.max(
        strategy.config.minCapital,
        Math.min(
          strategy.config.maxCapital,
          weight * this.config.totalCapital
        )
      );

      allocations.push({
        strategyId: id,
        allocatedCapital,
        weight,
        confidence: this.calculateConfidence(returns),
      });

      totalWeight += weight;
    }

    // Normalize weights
    if (totalWeight > 0) {
      for (const allocation of allocations) {
        const normalizedWeight = allocation.weight / totalWeight;
        this.strategyWeights.set(allocation.strategyId, normalizedWeight);
        
        const strategy = this.strategies.get(allocation.strategyId);
        if (strategy) {
          strategy.allocateCapital = normalizedWeight * this.config.totalCapital;
        }
      }
    }
  }

  /**
   * Calculate optimal weight for a strategy based on performance
   */
  private calculateStrategyWeight(id: string, returns: number[]): number {
    if (returns.length < this.config.performanceLookback) {
      // Use default allocation if insufficient data
      const strategy = this.strategies.get(id);
      return strategy ? strategy.config.targetAllocation : 0.1;
    }

    const lookbackReturns = returns.slice(-this.config.performanceLookback);
    
    // Calculate metrics
    const avgReturn = lookbackReturns.reduce((a, b) => a + b, 0) / lookbackReturns.length;
    const volatility = this.standardDeviation(lookbackReturns);
    const sharpe = volatility > 0 ? avgReturn / volatility : 0;
    const winRate = lookbackReturns.filter(r => r > 0).length / lookbackReturns.length;
    
    // Composite score
    const score = (
      sharpe * 0.4 +           // Risk-adjusted returns
      avgReturn * 0.3 +        // Raw returns
      winRate * 0.3            // Consistency
    );

    // Apply sigmoid to normalize to 0-1 range
    const weight = 1 / (1 + Math.exp(-score));
    
    return Math.max(0.05, Math.min(0.5, weight)); // Cap between 5% and 50%
  }

  /**
   * Calculate confidence in strategy based on return consistency
   */
  private calculateConfidence(returns: number[]): number {
    if (returns.length < 10) {
      return 0.5; // Low confidence with limited data
    }

    const lookbackReturns = returns.slice(-20);
    const avgReturn = lookbackReturns.reduce((a, b) => a + b, 0) / lookbackReturns.length;
    const volatility = this.standardDeviation(lookbackReturns);
    
    // Information ratio as confidence measure
    const infoRatio = volatility > 0 ? avgReturn / volatility : 0;
    
    // Convert to 0-1 confidence
    return Math.min(1, Math.max(0, 0.5 + infoRatio * 0.2));
  }

  /**
   * Update strategy performance after trade closure
   */
  updateStrategyPerformance(strategyId: string, pnl: number, capital: number): void {
    const returns = this.strategyReturns.get(strategyId) || [];
    const periodReturn = pnl / capital;
    returns.push(periodReturn);
    this.strategyReturns.set(strategyId, returns);

    // Update strategy metrics
    const strategy = this.strategies.get(strategyId);
    if (strategy && returns.length > 20) {
      // Simplified metrics calculation
      const equityCurve = this.buildEquityCurve(returns);
      strategy.currentMetrics = this.analytics.calculateAllMetrics({
        trades: [], // Would need full trade data for complete metrics
        equityCurve,
        timestamps: Array.from({ length: equityCurve.length }, (_, i) => Date.now() - i * 3600000),
        initialCapital: capital,
      });
    }
  }

  /**
   * Build equity curve from returns
   */
  private buildEquityCurve(returns: number[]): number[] {
    const equity = [100000]; // Start with 100k
    for (const ret of returns) {
      equity.push(equity[equity.length - 1] * (1 + ret));
    }
    return equity;
  }

  /**
   * Get combined signals with proper position sizing
   */
  getCombinedSignals(symbol: string): StrategySignal[] {
    const combinedSignals: StrategySignal[] = [];

    for (const [id, strategy] of this.strategies.entries()) {
      if (!strategy.config.enabled) continue;

      const relevantSignals = strategy.activeSignals.filter(s => s.symbol === symbol);
      
      for (const signal of relevantSignals) {
        // Adjust position size based on allocation
        const allocationWeight = this.strategyWeights.get(id) || 0.1;
        const adjustedSize = signal.quantity * allocationWeight * 2; // Scale factor
        
        combinedSignals.push({
          ...signal,
          quantity: adjustedSize,
          metadata: {
            ...signal.metadata,
            strategyId: id,
            originalQuantity: signal.quantity,
            allocationWeight,
          },
        });
      }
    }

    // Aggregate signals by direction
    return this.aggregateSignals(combinedSignals);
  }

  /**
   * Aggregate conflicting signals
   */
  private aggregateSignals(signals: StrategySignal[]): StrategySignal[] {
    const bySymbol = new Map<string, { long: number; short: number; signals: StrategySignal[] }>();

    for (const signal of signals) {
      if (!bySymbol.has(signal.symbol)) {
        bySymbol.set(signal.symbol, { long: 0, short: 0, signals: [] });
      }
      
      const agg = bySymbol.get(signal.symbol)!;
      agg.signals.push(signal);
      
      if (signal.direction === 'long') {
        agg.long += signal.quantity;
      } else {
        agg.short += signal.quantity;
      }
    }

    const result: StrategySignal[] = [];
    
    for (const [symbol, agg] of bySymbol.entries()) {
      const netQuantity = agg.long - agg.short;
      
      if (Math.abs(netQuantity) < 0.01) {
        continue; // Skip near-zero positions
      }

      const direction = netQuantity > 0 ? 'long' : 'short';
      const avgEntry = agg.signals.reduce((sum, s) => sum + s.entry, 0) / agg.signals.length;
      const avgStopLoss = agg.signals.reduce((sum, s) => sum + (s.stopLoss || 0), 0) / agg.signals.length;
      const avgTakeProfit = agg.signals.reduce((sum, s) => sum + (s.takeProfit || 0), 0) / agg.signals.length;

      result.push({
        symbol,
        direction,
        entry: avgEntry,
        quantity: Math.abs(netQuantity),
        stopLoss: avgStopLoss > 0 ? avgStopLoss : undefined,
        takeProfit: avgTakeProfit > 0 ? avgTakeProfit : undefined,
        timestamp: Date.now(),
        market: true,
        metadata: {
          aggregatedFrom: agg.signals.map(s => s.metadata?.strategyId || 'unknown'),
          longExposure: agg.long,
          shortExposure: agg.short,
        },
      });
    }

    return result;
  }

  /**
   * Enable or disable a strategy
   */
  setStrategyEnabled(id: string, enabled: boolean): void {
    const strategy = this.strategies.get(id);
    if (strategy) {
      strategy.config.enabled = enabled;
      
      if (!enabled) {
        // Clear active signals when disabled
        strategy.activeSignals = [];
      }
    }
  }

  /**
   * Get current allocations
   */
  getAllocations(): AllocationResult[] {
    const results: AllocationResult[] = [];

    for (const [id, strategy] of this.strategies.entries()) {
      const weight = this.strategyWeights.get(id) || 0;
      results.push({
        strategyId: id,
        allocatedCapital: strategy.allocateCapital,
        weight,
        confidence: this.calculateConfidence(this.strategyReturns.get(id) || []),
      });
    }

    return results;
  }

  /**
   * Get strategy metrics
   */
  getStrategyMetrics(id: string): PerformanceMetrics | null {
    const strategy = this.strategies.get(id);
    return strategy ? strategy.currentMetrics : null;
  }

  /**
   * Get all registered strategies
   */
  getStrategies(): string[] {
    return Array.from(this.strategies.keys());
  }

  /**
   * Remove a strategy
   */
  removeStrategy(id: string): boolean {
    const removed = this.strategies.delete(id);
    this.strategyReturns.delete(id);
    this.strategyWeights.delete(id);
    return removed;
  }

  /**
   * Reset all performance tracking
   */
  resetPerformance(): void {
    for (const id of this.strategies.keys()) {
      this.strategyReturns.set(id, []);
      const strategy = this.strategies.get(id);
      if (strategy) {
        strategy.currentMetrics = null;
        strategy.activeSignals = [];
      }
    }
    this.lastRebalance = 0;
    this.barCounter = 0;
  }

  /**
   * Standard deviation helper
   */
  private standardDeviation(values: number[]): number {
    if (values.length === 0) return 0;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const squaredDiffs = values.map(v => Math.pow(v - mean, 2));
    return Math.sqrt(squaredDiffs.reduce((a, b) => a + b, 0) / values.length);
  }
}
