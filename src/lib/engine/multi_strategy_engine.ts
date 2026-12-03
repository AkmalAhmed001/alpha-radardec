/**
 * Multi-Strategy Engine
 * Orchestrates multiple strategies with capital allocation and risk overlay
 */

import { OHLCV, StrategySignal, Position } from '../types';
import { RiskManager, RiskLimits } from '../risk/risk_manager';

export interface StrategyConfig {
  id: string;
  name: string;
  allocationPercent: number; // Percentage of total capital
  minCapital: number;
  maxCapital: number;
  enabled: boolean;
  riskMultiplier: number;
}

export interface StrategyState {
  config: StrategyConfig;
  currentCapital: number;
  allocatedCapital: number;
  currentPosition: Position | null;
  isActive: boolean;
  lastSignalTime: number;
  pnl: number;
  pnlPercent: number;
}

export interface PortfolioState {
  totalCapital: number;
  availableCapital: number;
  allocatedCapital: number;
  totalPnL: number;
  totalPnLPercent: number;
  strategies: Map<string, StrategyState>;
  activePositions: Position[];
}

export interface AllocationDecision {
  strategyId: string;
  action: 'increase' | 'decrease' | 'maintain' | 'suspend';
  newAllocation: number;
  reason: string;
  timestamp: number;
}

export class MultiStrategyEngine {
  private strategies: Map<string, StrategyConfig> = new Map();
  private strategyStates: Map<string, StrategyState> = new Map();
  private riskManager: RiskManager;
  private totalCapital: number;
  private rebalanceThreshold: number = 0.05; // 5% drift triggers rebalance
  private correlationLookback: number = 60;
  private lastRebalanceTime: number = 0;
  private rebalanceInterval: number = 86400000; // 24 hours

  constructor(totalCapital: number, riskLimits: RiskLimits) {
    this.totalCapital = totalCapital;
    this.riskManager = new RiskManager(riskLimits);
  }

  addStrategy(config: StrategyConfig): void {
    if (this.strategies.has(config.id)) {
      throw new Error(`Strategy ${config.id} already exists`);
    }

    this.strategies.set(config.id, config);
    
    const initialState: StrategyState = {
      config,
      currentCapital: 0,
      allocatedCapital: 0,
      currentPosition: null,
      isActive: config.enabled,
      lastSignalTime: 0,
      pnl: 0,
      pnlPercent: 0
    };

    this.strategyStates.set(config.id, initialState);
  }

  removeStrategy(strategyId: string): void {
    if (!this.strategies.has(strategyId)) {
      throw new Error(`Strategy ${strategyId} not found`);
    }

    const state = this.strategyStates.get(strategyId);
    if (state && state.currentPosition) {
      // Must close position before removing
      throw new Error(`Cannot remove strategy with open position`);
    }

    this.strategies.delete(strategyId);
    this.strategyStates.delete(strategyId);
  }

  getPortfolioState(): PortfolioState {
    let allocatedCapital = 0;
    let totalPnL = 0;
    const activePositions: Position[] = [];

    for (const [id, state] of this.strategyStates.entries()) {
      allocatedCapital += state.allocatedCapital;
      totalPnL += state.pnl;
      
      if (state.currentPosition) {
        activePositions.push(state.currentPosition);
      }
    }

    return {
      totalCapital: this.totalCapital,
      availableCapital: this.totalCapital - allocatedCapital,
      allocatedCapital,
      totalPnL,
      totalPnLPercent: totalPnL / this.totalCapital,
      strategies: this.strategyStates,
      activePositions
    };
  }

  processSignals(
    signals: Map<string, StrategySignal>,
    currentBar: OHLCV
  ): Map<string, StrategySignal> {
    const approvedSignals = new Map<string, StrategySignal>();
    const portfolioState = this.getPortfolioState();

    // Check if rebalancing is needed
    if (Date.now() - this.lastRebalanceTime > this.rebalanceInterval) {
      this.rebalanceAllocations();
    }

    for (const [strategyId, signal] of signals.entries()) {
      const state = this.strategyStates.get(strategyId);
      const config = this.strategies.get(strategyId);

      if (!state || !config || !state.isActive) {
        continue;
      }

      // Check strategy-level limits
      if (!this.checkStrategyLimits(strategyId, signal, state)) {
        continue;
      }

      // Apply risk overlay
      const adjustedSignal = this.applyRiskOverlay(signal, portfolioState, state);
      
      if (adjustedSignal) {
        approvedSignals.set(strategyId, adjustedSignal);
        
        // Update state
        state.lastSignalTime = currentBar.timestamp;
      }
    }

    return approvedSignals;
  }

  updateStrategyPnL(strategyId: string, pnl: number, currentPrice: number): void {
    const state = this.strategyStates.get(strategyId);
    if (!state) return;

    state.pnl = pnl;
    
    if (state.allocatedCapital > 0) {
      state.pnlPercent = pnl / state.allocatedCapital;
    }

    // Check for suspension triggers
    if (state.pnlPercent < -0.10) { // 10% loss at strategy level
      this.suspendStrategy(strategyId, 'Max loss threshold breached');
    }
  }

  updatePosition(strategyId: string, position: Position | null): void {
    const state = this.strategyStates.get(strategyId);
    if (!state) return;

    state.currentPosition = position;
    
    if (position) {
      state.allocatedCapital = position.size * position.entryPrice;
    } else {
      state.allocatedCapital = 0;
    }
  }

  suspendStrategy(strategyId: string, reason: string): void {
    const state = this.strategyStates.get(strategyId);
    if (!state) return;

    console.log(`Suspending strategy ${strategyId}: ${reason}`);
    state.isActive = false;
    
    // Log event for monitoring
    this.logEvent('STRATEGY_SUSPEND', { strategyId, reason, timestamp: Date.now() });
  }

  resumeStrategy(strategyId: string): void {
    const state = this.strategyStates.get(strategyId);
    const config = this.strategies.get(strategyId);
    
    if (!state || !config) return;

    state.isActive = config.enabled;
    
    this.logEvent('STRATEGY_RESUME', { strategyId, timestamp: Date.now() });
  }

  private rebalanceAllocations(): void {
    const portfolioState = this.getPortfolioState();
    const decisions: AllocationDecision[] = [];

    for (const [strategyId, state] of this.strategyStates.entries()) {
      const config = this.strategies.get(strategyId);
      if (!config || !state.isActive) continue;

      const targetAllocation = this.totalCapital * config.allocationPercent;
      const currentAllocation = state.allocatedCapital;
      const drift = Math.abs(targetAllocation - currentAllocation) / targetAllocation;

      if (drift > this.rebalanceThreshold) {
        let action: 'increase' | 'decrease' | 'maintain' | 'suspend';
        let reason = '';

        // Performance-based allocation adjustment
        if (state.pnlPercent < -0.15) {
          action = 'suspend';
          reason = 'Performance below threshold (-15%)';
        } else if (state.pnlPercent < -0.05) {
          action = 'decrease';
          reason = 'Performance degradation (-5%)';
        } else if (state.pnlPercent > 0.20) {
          action = 'increase';
          reason = 'Strong performance (+20%)';
        } else {
          action = 'maintain';
          reason = 'Within normal range';
        }

        decisions.push({
          strategyId,
          action,
          newAllocation: targetAllocation,
          reason,
          timestamp: Date.now()
        });

        if (action === 'suspend') {
          this.suspendStrategy(strategyId, reason);
        }
      }
    }

    this.lastRebalanceTime = Date.now();
    
    if (decisions.length > 0) {
      this.logEvent('REBALANCE', { decisions, timestamp: Date.now() });
    }
  }

  private checkStrategyLimits(
    strategyId: string,
    signal: StrategySignal,
    state: StrategyState
  ): boolean {
    const config = state.config;

    // Check minimum/maximum capital constraints
    const requiredCapital = signal.size * (signal.price || 0);
    
    if (requiredCapital < config.minCapital) {
      return false;
    }

    if (requiredCapital > config.maxCapital) {
      return false;
    }

    // Check if strategy is suspended due to poor performance
    if (!state.isActive) {
      return false;
    }

    return true;
  }

  private applyRiskOverlay(
    signal: StrategySignal,
    portfolio: PortfolioState,
    strategyState: StrategyState
  ): StrategySignal | null {
    const config = strategyState.config;
    
    // Apply strategy-specific risk multiplier
    const adjustedSize = signal.size * config.riskMultiplier;

    // Check portfolio-level risk limits
    const portfolioRisk = this.calculatePortfolioRisk(portfolio);
    
    if (portfolioRisk > 0.95) { // 95% of risk limit utilized
      // Reduce size or reject signal
      if (signal.side === 'CLOSE') {
        return signal; // Always allow closes
      }
      
      // Scale down size
      const scaleFactor = 0.5;
      return {
        ...signal,
        size: adjustedSize * scaleFactor
      };
    }

    return {
      ...signal,
      size: adjustedSize
    };
  }

  private calculatePortfolioRisk(portfolio: PortfolioState): number {
    // Simplified risk calculation
    // In production, this would use covariance matrix and VaR
    
    const totalExposure = portfolio.allocatedCapital;
    const maxExposure = this.totalCapital * this.riskManager.limits.maxPositionSize;
    
    return totalExposure / maxExposure;
  }

  private logEvent(eventType: string, data: any): void {
    // In production, this would write to a monitoring system
    console.log(`[MultiStrategyEngine] ${eventType}:`, JSON.stringify(data));
  }

  getStrategyStats(strategyId: string): StrategyState | undefined {
    return this.strategyStates.get(strategyId);
  }

  getAllStrategiesStatus(): Array<{ id: string; name: string; isActive: boolean; pnl: number }> {
    const result: Array<{ id: string; name: string; isActive: boolean; pnl: number }> = [];
    
    for (const [id, state] of this.strategyStates.entries()) {
      result.push({
        id,
        name: state.config.name,
        isActive: state.isActive,
        pnl: state.pnl
      });
    }
    
    return result;
  }
}
