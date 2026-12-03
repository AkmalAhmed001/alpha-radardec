/**
 * Strategy Adapter
 * Unified interface for integrating different strategy types
 */

import { OHLCV, StrategySignal } from '../types';

export interface StrategyAdapter<TConfig = any, TState = any> {
  name: string;
  version: string;
  
  initialize(config: TConfig): Promise<void>;
  onBar(bar: OHLCV, state: TState): Promise<StrategySignal | null>;
  updateState(state: TState, bar: OHLCV, signal: StrategySignal | null): TState;
  getMetrics(): Record<string, number>;
  cleanup(): Promise<void>;
}

export interface AdaptiveStrategyConfig {
  lookbackPeriod: number;
  sensitivity: number; // 0-1 scale
  riskAdjustment: 'aggressive' | 'moderate' | 'conservative';
  enableRegimeDetection: boolean;
  enableVolatilityScaling: boolean;
}

export interface AdaptiveStrategyState {
  signals: number[];
  positions: number[];
  regime: 'trending_up' | 'trending_down' | 'mean_reverting' | 'choppy';
  volatility: number;
  lastTradeTime: number;
  consecutiveLosses: number;
  winRate: number;
}

export class AdaptiveStrategyAdapter implements StrategyAdapter<AdaptiveStrategyConfig, AdaptiveStrategyState> {
  readonly name = 'AdaptiveStrategy';
  readonly version = '1.0.0';

  private config: AdaptiveStrategyConfig | null = null;
  private state: AdaptiveStrategyState | null = null;
  private signalHistory: StrategySignal[] = [];
  private performanceMetrics: Record<string, number> = {};

  async initialize(config: AdaptiveStrategyConfig): Promise<void> {
    this.config = config;
    this.state = {
      signals: [],
      positions: [],
      regime: 'choppy',
      volatility: 0,
      lastTradeTime: 0,
      consecutiveLosses: 0,
      winRate: 0.5
    };
    
    console.log(`[${this.name}] Initialized with config:`, config);
  }

  async onBar(bar: OHLCV, state: AdaptiveStrategyState): Promise<StrategySignal | null> {
    if (!this.config || !state) {
      throw new Error('Strategy not initialized');
    }

    // Update regime detection
    if (this.config.enableRegimeDetection) {
      state.regime = this.detectRegime(bar, state);
    }

    // Calculate volatility
    if (this.config.enableVolatilityScaling) {
      state.volatility = this.calculateVolatility(bar, state);
    }

    // Generate base signal
    const baseSignal = this.generateBaseSignal(bar, state);

    if (!baseSignal) {
      return null;
    }

    // Apply adaptive adjustments
    const adjustedSignal = this.applyAdaptiveAdjustments(baseSignal, state);

    // Update signal history
    this.signalHistory.push(adjustedSignal);
    if (this.signalHistory.length > 100) {
      this.signalHistory.shift();
    }

    return adjustedSignal;
  }

  updateState(
    state: AdaptiveStrategyState,
    bar: OHLCV,
    signal: StrategySignal | null
  ): AdaptiveStrategyState {
    if (signal) {
      state.signals.push(signal.strength);
      if (state.signals.length > this.config?.lookbackPeriod || 20) {
        state.signals.shift();
      }

      state.lastTradeTime = bar.timestamp;
    }

    // Update win rate based on recent performance
    state.winRate = this.calculateRecentWinRate();

    // Update consecutive losses
    if (signal && signal.side === 'CLOSE') {
      // Check if last trade was a loss
      const recentPnL = this.estimateRecentPnL();
      if (recentPnL < 0) {
        state.consecutiveLosses++;
      } else {
        state.consecutiveLosses = 0;
      }
    }

    return state;
  }

  getMetrics(): Record<string, number> {
    if (!this.state) {
      return {};
    }

    return {
      regime_score: this.getRegimeScore(this.state.regime),
      volatility: this.state.volatility,
      win_rate: this.state.winRate,
      consecutive_losses: this.state.consecutiveLosses,
      signal_count: this.signalHistory.length,
      avg_signal_strength: this.calculateAvgSignalStrength()
    };
  }

  async cleanup(): Promise<void> {
    this.signalHistory = [];
    this.performanceMetrics = {};
    console.log(`[${this.name}] Cleanup complete`);
  }

  private detectRegime(
    bar: OHLCV,
    state: AdaptiveStrategyState
  ): 'trending_up' | 'trending_down' | 'mean_reverting' | 'choppy' {
    // Simplified regime detection
    // In production, use Hurst exponent, ADX, or other advanced indicators
    
    const priceChange = bar.close - bar.open;
    const range = bar.high - bar.low;
    const normalizedChange = range > 0 ? priceChange / range : 0;

    if (normalizedChange > 0.6) {
      return 'trending_up';
    } else if (normalizedChange < -0.6) {
      return 'trending_down';
    } else if (Math.abs(normalizedChange) < 0.3) {
      return 'mean_reverting';
    } else {
      return 'choppy';
    }
  }

  private calculateVolatility(bar: OHLCV, state: AdaptiveStrategyState): number {
    // Use Parkinson's volatility estimator
    const highLowRatio = Math.log(bar.high / bar.low);
    const variance = highLowRatio * highLowRatio;
    
    // Smooth with previous volatility
    const alpha = 0.2; // Smoothing factor
    return alpha * variance + (1 - alpha) * state.volatility;
  }

  private generateBaseSignal(bar: OHLCV, state: AdaptiveStrategyState): StrategySignal | null {
    // Simple momentum-based signal as example
    // In production, this would be the actual strategy logic
    
    const momentum = (bar.close - bar.open) / bar.open;
    
    if (Math.abs(momentum) < 0.001) {
      return null; // No signal
    }

    const side = momentum > 0 ? 'LONG' : 'SHORT';
    const strength = Math.min(Math.abs(momentum) * 100, 1.0);

    return {
      side,
      strength,
      size: 1, // Will be scaled by risk management
      timestamp: bar.timestamp
    };
  }

  private applyAdaptiveAdjustments(
    signal: StrategySignal,
    state: AdaptiveStrategyState
  ): StrategySignal {
    if (!this.config) {
      return signal;
    }

    let adjustedSize = signal.size;
    let adjustedStrength = signal.strength;

    // Regime-based adjustment
    if (state.regime === 'choppy') {
      // Reduce exposure in choppy markets
      adjustedSize *= 0.5;
      adjustedStrength *= 0.7;
    } else if (state.regime === 'mean_reverting') {
      // Increase mean reversion strategies
      adjustedSize *= 1.2;
    }

    // Volatility scaling
    if (this.config.enableVolatilityScaling && state.volatility > 0) {
      const targetVol = 0.02; // 2% daily volatility target
      const volScale = targetVol / Math.sqrt(state.volatility);
      adjustedSize *= Math.max(0.5, Math.min(2.0, volScale));
    }

    // Loss streak protection
    if (state.consecutiveLosses >= 3) {
      adjustedSize *= 0.5;
    }
    if (state.consecutiveLosses >= 5) {
      adjustedSize *= 0.25;
    }

    // Win rate adjustment
    if (state.winRate < 0.4) {
      adjustedSize *= 0.7;
    } else if (state.winRate > 0.6) {
      adjustedSize *= 1.2;
    }

    return {
      ...signal,
      size: adjustedSize,
      strength: adjustedStrength
    };
  }

  private getRegimeScore(regime: string): number {
    const scores: Record<string, number> = {
      trending_up: 1.0,
      trending_down: -1.0,
      mean_reverting: 0.0,
      choppy: -0.5
    };
    return scores[regime] || 0;
  }

  private calculateAvgSignalStrength(): number {
    if (this.signalHistory.length === 0) {
      return 0;
    }
    const sum = this.signalHistory.reduce((acc, s) => acc + s.strength, 0);
    return sum / this.signalHistory.length;
  }

  private calculateRecentWinRate(): number {
    // Simplified - in production, track actual trade outcomes
    return 0.5 + (Math.random() - 0.5) * 0.2;
  }

  private estimateRecentPnL(): number {
    // Simplified - in production, calculate from actual trades
    return (Math.random() - 0.5) * 100;
  }
}

// Factory for creating strategy adapters
export function createStrategyAdapter(
  type: 'adaptive' | 'momentum' | 'mean_reversion' | 'custom'
): StrategyAdapter {
  switch (type) {
    case 'adaptive':
      return new AdaptiveStrategyAdapter();
    default:
      return new AdaptiveStrategyAdapter();
  }
}
