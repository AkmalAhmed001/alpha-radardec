/**
 * Event-Driven Backtesting Engine
 * Production-grade backtesting with realistic simulation
 */

import { OHLCV, StrategySignal, SignalType, Position, Trade } from '../types';
import { RiskManager, RiskLimits } from '../risk/risk_manager';
import { PerformanceAnalytics, PerformanceMetrics } from '../analytics/performance';

export interface BacktestConfig {
  initialCapital: number;
  commissionRate: number; // e.g., 0.001 for 0.1%
  slippageModel: 'fixed' | 'percentage' | 'volume';
  slippageValue: number;
  riskLimits: RiskLimits;
}

export interface BacktestEvent {
  type: 'tick' | 'bar' | 'signal' | 'order' | 'fill' | 'position_update';
  timestamp: number;
  data?: any;
}

export interface BacktestResult {
  metrics: PerformanceMetrics;
  trades: Trade[];
  equityCurve: number[];
  drawdownCurve: number[];
  events: BacktestEvent[];
}

export class EventDrivenBacktester {
  private config: BacktestConfig;
  private capital: number;
  private position: Position | null = null;
  private trades: Trade[] = [];
  private equityCurve: number[] = [];
  private drawdownCurve: number[] = [];
  private events: BacktestEvent[] = [];
  private peakEquity: number = 0;

  constructor(
    config: BacktestConfig,
    private riskManager: RiskManager,
    private analytics: PerformanceAnalytics
  ) {
    this.config = config;
    this.capital = config.initialCapital;
    this.peakEquity = config.initialCapital;
  }

  async run(
    data: OHLCV[],
    strategy: {
      name: string;
      onBar: (bar: OHLCV, indicators: any) => StrategySignal | null;
      initIndicators: () => any;
      updateIndicators: (indicators: any, bar: OHLCV) => any;
    }
  ): Promise<BacktestResult> {
    let indicators = strategy.initIndicators();

    for (let i = 0; i < data.length; i++) {
      const bar = data[i];
      
      // Emit bar event
      this.emitEvent({
        type: 'bar',
        timestamp: bar.timestamp,
        data: bar
      });

      // Evaluate protective exits before accepting a new signal for this bar.
      this.evaluateProtectiveExit(bar);

      // Update indicators
      indicators = strategy.updateIndicators(indicators, bar);

      // Get signal from strategy
      const signal = strategy.onBar(bar, indicators);
      
      if (signal) {
        this.emitEvent({
          type: 'signal',
          timestamp: bar.timestamp,
          data: signal
        });

        // Process signal through risk manager
        const approvedSize = this.riskManager.approvePositionSize(
          signal.quantity,
          bar.close,
          this.capital,
          this.position,
          signal.symbol
        );

        if (approvedSize > 0) {
          this.executeSignal(signal, bar, approvedSize);
        }
      }

      // Update equity curve
      const currentEquity = this.calculateEquity(bar.close);
      this.riskManager.recordEquity(currentEquity, bar.timestamp);
      this.equityCurve.push(currentEquity);
      
      if (currentEquity > this.peakEquity) {
        this.peakEquity = currentEquity;
      }
      
      const drawdown = (this.peakEquity - currentEquity) / this.peakEquity;
      this.drawdownCurve.push(drawdown);
    }

    // Close any open position at the end
    if (this.position) {
      const lastBar = data[data.length - 1];
      this.closePosition(lastBar, 'backtest_end');
    }

    const metrics = this.analytics.calculate(this.trades, this.config.initialCapital);

    return {
      metrics,
      trades: this.trades,
      equityCurve: this.equityCurve,
      drawdownCurve: this.drawdownCurve,
      events: this.events
    };
  }

  private executeSignal(signal: StrategySignal, bar: OHLCV, size: number): void {
    if (size <= 0) return;

    const side: 'LONG' | 'SHORT' = signal.direction === 'long' ? 'LONG' : 'SHORT';
    const entryPrice = this.applySlippage(bar.close, side);

    if (this.position && this.position.side !== side) {
      this.closePosition(bar, 'reverse');
    }

    if (!this.position || this.position.side !== side) {
      this.openPosition(signal, bar, size, entryPrice, entryPrice * size * this.config.commissionRate);
    } else {
      this.addToPosition(signal, bar, size, entryPrice, entryPrice * size * this.config.commissionRate);
    }
  }

  private openPosition(
    signal: StrategySignal,
    bar: OHLCV,
    size: number,
    entryPrice: number,
    commission: number
  ): void {
    const cost = entryPrice * size + commission;
    
    if (cost > this.capital) {
      return; // Insufficient capital
    }

    this.capital -= cost;
    
    this.position = {
      id: `pos_${Date.now()}`,
      side: signal.direction === 'long' ? 'LONG' : 'SHORT',
      size: size,
      entryPrice: entryPrice,
      entryTime: bar.timestamp,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit
    };

    this.emitEvent({
      type: 'position_update',
      timestamp: bar.timestamp,
      data: this.position
    });
  }

  private addToPosition(
    signal: StrategySignal,
    bar: OHLCV,
    size: number,
    entryPrice: number,
    commission: number
  ): void {
    if (!this.position) return;

    const cost = entryPrice * size + commission;
    
    if (cost > this.capital) {
      return;
    }

    this.capital -= cost;
    
    // Calculate weighted average entry price
    const totalSize = this.position.size + size;
    const avgEntryPrice = (this.position.entryPrice * this.position.size + entryPrice * size) / totalSize;
    
    this.position.size = totalSize;
    this.position.entryPrice = avgEntryPrice;
  }

  private closePosition(bar: OHLCV, reason: string, referencePrice: number = bar.close): void {
    if (!this.position) return;

    const exitPrice = this.applySlippage(referencePrice, this.position.side === 'LONG' ? 'SELL' : 'BUY');
    const commission = exitPrice * this.position.size * this.config.commissionRate;
    
    let pnl: number;
    if (this.position.side === 'LONG') {
      pnl = (exitPrice - this.position.entryPrice) * this.position.size;
    } else {
      pnl = (this.position.entryPrice - exitPrice) * this.position.size;
    }
    
    pnl -= commission;
    
    const trade: Trade = {
      id: `trade_${this.trades.length + 1}`,
      positionId: this.position.id,
      entryTime: this.position.entryTime,
      exitTime: bar.timestamp,
      side: this.position.side,
      size: this.position.size,
      entryPrice: this.position.entryPrice,
      exitPrice: exitPrice,
      pnl: pnl,
      pnlPercent: pnl / (this.position.entryPrice * this.position.size),
      exitReason: reason
    };

    this.trades.push(trade);
    
    // Return posted notional plus net PnL. Adding exit proceeds and PnL
    // double-counts profitable trades because proceeds already contain the gain.
    this.capital += this.position.entryPrice * this.position.size + pnl;
    
    this.position = null;

    this.emitEvent({
      type: 'fill',
      timestamp: bar.timestamp,
      data: trade
    });
  }

  private evaluateProtectiveExit(bar: OHLCV): void {
    if (!this.position) return;

    const { side, stopLoss, takeProfit } = this.position;
    const stopHit = side === 'LONG' ? bar.low <= stopLoss : bar.high >= stopLoss;
    const targetHit = side === 'LONG' ? bar.high >= takeProfit : bar.low <= takeProfit;

    // OHLCV bars do not reveal intrabar order. If both levels are touched,
    // use the conservative assumption that the stop occurred first.
    if (stopHit) {
      this.closePosition(bar, 'stop_loss', stopLoss);
    } else if (targetHit) {
      this.closePosition(bar, 'take_profit', takeProfit);
    }
  }

  private applySlippage(price: number, side: 'BUY' | 'SELL' | 'LONG' | 'SHORT'): number {
    let slippage: number;
    
    switch (this.config.slippageModel) {
      case 'fixed':
        slippage = this.config.slippageValue;
        break;
      case 'percentage':
        slippage = price * this.config.slippageValue;
        break;
      case 'volume':
        slippage = price * (this.config.slippageValue / 100);
        break;
      default:
        slippage = 0;
    }

    if (side === 'BUY' || side === 'LONG') {
      return price + slippage;
    } else {
      return price - slippage;
    }
  }

  private calculateEquity(currentPrice: number): number {
    let positionValue = 0;
    
    if (this.position) {
      if (this.position.side === 'LONG') {
        positionValue = (currentPrice - this.position.entryPrice) * this.position.size;
      } else {
        positionValue = (this.position.entryPrice - currentPrice) * this.position.size;
      }
    }

    // Capital excludes the posted notional while a position is open.
    const postedNotional = this.position ? this.position.entryPrice * this.position.size : 0;
    return this.capital + postedNotional + positionValue;
  }

  private emitEvent(event: BacktestEvent): void {
    this.events.push(event);
  }
}
