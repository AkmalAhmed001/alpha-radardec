/**
 * Event-Driven Backtesting Engine
 * Production-grade backtester with realistic simulation
 */

import { OHLCV, StrategySignal, SignalType, Position, Trade } from '../types';
import { RiskManager, RiskLimits } from '../risk/risk_manager';
import { ExecutionEngine, ExecutionReport, OrderType } from '../execution/execution_engine';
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

export interface BacktestState {
  capital: number;
  positions: Map<string, Position>;
  trades: Trade[];
  equity: number;
  equityCurve: number[];
  timestamps: number[];
}

export class EventBacktester {
  private config: BacktestConfig;
  private riskManager: RiskManager;
  private executionEngine: ExecutionEngine;
  private analytics: PerformanceAnalytics;
  
  private state: BacktestState;
  private eventQueue: BacktestEvent[] = [];
  private signals: StrategySignal[] = [];
  
  constructor(config: BacktestConfig) {
    this.config = config;
    this.riskManager = new RiskManager(config.riskLimits);
    this.executionEngine = new ExecutionEngine({
      commissionRate: config.commissionRate,
      defaultSlippage: config.slippageValue,
    });
    this.analytics = new PerformanceAnalytics();
    
    this.state = {
      capital: config.initialCapital,
      positions: new Map(),
      trades: [],
      equity: config.initialCapital,
      equityCurve: [config.initialCapital],
      timestamps: [],
    };
  }

  /**
   * Run backtest on historical data
   */
  async runBacktest(
    data: OHLCV[],
    strategy: (bar: OHLCV, index: number, data: OHLCV[]) => StrategySignal | null
  ): Promise<PerformanceMetrics> {
    this.reset();
    
    for (let i = 0; i < data.length; i++) {
      const bar = data[i];
      
      // Generate signal
      const signal = strategy(bar, i, data);
      if (signal) {
        this.signals.push(signal);
        this.eventQueue.push({
          type: 'signal',
          timestamp: bar.timestamp,
          data: signal,
        });
      }
      
      // Process bar event
      this.eventQueue.push({
        type: 'bar',
        timestamp: bar.timestamp,
        data: bar,
      });
      
      // Process all events
      await this.processEvents();
      
      // Update equity
      this.updateEquity(bar);
    }
    
    // Final metrics calculation
    return this.calculateMetrics();
  }

  /**
   * Process all pending events
   */
  private async processEvents(): Promise<void> {
    while (this.eventQueue.length > 0) {
      const event = this.eventQueue.shift()!;
      
      switch (event.type) {
        case 'signal':
          await this.handleSignal(event.data as StrategySignal);
          break;
        case 'bar':
          await this.handleBar(event.data as OHLCV);
          break;
        case 'order':
          await this.handleOrder(event.data);
          break;
        case 'fill':
          await this.handleFill(event.data as ExecutionReport);
          break;
      }
    }
  }

  /**
   * Handle trading signal
   */
  private async handleSignal(signal: StrategySignal): Promise<void> {
    // Check risk limits before acting on signal
    const riskCheck = this.riskManager.checkPreTradeRisk(
      signal.symbol,
      signal.direction === 'long' ? 1 : -1,
      this.state.equity
    );
    
    if (!riskCheck.approved) {
      console.warn(`Signal rejected by risk manager: ${riskCheck.reason}`);
      return;
    }
    
    // Calculate position size
    const positionSize = this.riskManager.calculatePositionSize(
      signal.symbol,
      this.state.equity,
      signal.stopLoss ? Math.abs(signal.entry - signal.stopLoss) : undefined
    );
    
    if (positionSize <= 0) {
      console.warn('Invalid position size calculated');
      return;
    }
    
    // Create order
    const orderType = signal.market ? OrderType.MARKET : OrderType.LIMIT;
    const order = {
      symbol: signal.symbol,
      type: orderType,
      side: signal.direction === 'long' ? 'buy' : 'sell',
      quantity: positionSize,
      price: signal.entry,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      timestamp: Date.now(),
    };
    
    this.eventQueue.push({
      type: 'order',
      timestamp: Date.now(),
      data: order,
    });
  }

  /**
   * Handle bar update
   */
  private async handleBar(bar: OHLCV): Promise<void> {
    // Check stop losses and take profits for existing positions
    for (const [symbol, position] of this.state.positions.entries()) {
      if (position.quantity === 0) continue;
      
      const unrealizedPnL = (bar.close - position.entryPrice) * position.quantity * (position.side === 'long' ? 1 : -1);
      
      // Check stop loss
      if (position.stopLoss && position.side === 'long' && bar.close <= position.stopLoss) {
        await this.closePosition(symbol, bar.close, 'stop_loss');
      } else if (position.stopLoss && position.side === 'short' && bar.close >= position.stopLoss) {
        await this.closePosition(symbol, bar.close, 'stop_loss');
      }
      
      // Check take profit
      if (position.takeProfit && position.side === 'long' && bar.close >= position.takeProfit) {
        await this.closePosition(symbol, bar.close, 'take_profit');
      } else if (position.takeProfit && position.side === 'short' && bar.close <= position.takeProfit) {
        await this.closePosition(symbol, bar.close, 'take_profit');
      }
    }
  }

  /**
   * Handle order submission
   */
  private async handleOrder(order: any): Promise<void> {
    const report = await this.executionEngine.submitOrder(order);
    
    if (report.status === 'filled' || report.status === 'partial_fill') {
      this.eventQueue.push({
        type: 'fill',
        timestamp: report.timestamp,
        data: report,
      });
    }
  }

  /**
   * Handle fill report
   */
  private async handleFill(report: ExecutionReport): Promise<void> {
    const { symbol, side, quantity, fillPrice } = report;
    
    const existingPosition = this.state.positions.get(symbol);
    
    if (!existingPosition || existingPosition.quantity === 0) {
      // Open new position
      const newPosition: Position = {
        symbol,
        side: side as 'long' | 'short',
        quantity: Math.abs(quantity),
        entryPrice: fillPrice,
        currentPrice: fillPrice,
        unrealizedPnL: 0,
        realizedPnL: 0,
        openTimestamp: report.timestamp,
        stopLoss: report.stopLoss,
        takeProfit: report.takeProfit,
      };
      this.state.positions.set(symbol, newPosition);
    } else {
      // Update or close existing position
      if ((side === 'buy' && existingPosition.side === 'long') ||
          (side === 'sell' && existingPosition.side === 'short')) {
        // Add to position
        const totalCost = (existingPosition.quantity * existingPosition.entryPrice) + 
                         (quantity * fillPrice);
        const totalQty = existingPosition.quantity + Math.abs(quantity);
        existingPosition.entryPrice = totalCost / totalQty;
        existingPosition.quantity = totalQty;
      } else {
        // Reduce or close position
        const closeQty = Math.min(Math.abs(quantity), existingPosition.quantity);
        const pnl = (fillPrice - existingPosition.entryPrice) * closeQty * 
                   (existingPosition.side === 'long' ? 1 : -1);
        
        existingPosition.realizedPnL += pnl;
        existingPosition.quantity -= closeQty;
        
        const trade: Trade = {
          symbol,
          side: existingPosition.side,
          entryPrice: existingPosition.entryPrice,
          exitPrice: fillPrice,
          quantity: closeQty,
          pnl,
          entryTimestamp: existingPosition.openTimestamp,
          exitTimestamp: report.timestamp,
          exitReason: 'market',
        };
        this.state.trades.push(trade);
        this.state.capital += pnl;
      }
      
      if (existingPosition.quantity === 0) {
        this.state.positions.delete(symbol);
      }
    }
  }

  /**
   * Close a position
   */
  private async closePosition(symbol: string, price: number, reason: string): Promise<void> {
    const position = this.state.positions.get(symbol);
    if (!position || position.quantity === 0) return;
    
    const side = position.side === 'long' ? 'sell' : 'buy';
    const order = {
      symbol,
      type: OrderType.MARKET,
      side,
      quantity: position.quantity,
      price,
      timestamp: Date.now(),
    };
    
    const report = await this.executionEngine.submitOrder(order);
    if (report.status === 'filled' || report.status === 'partial_fill') {
      await this.handleFill({
        ...report,
        fillPrice: price,
      });
      
      // Update last trade with exit reason
      const lastTrade = this.state.trades[this.state.trades.length - 1];
      if (lastTrade && lastTrade.symbol === symbol) {
        lastTrade.exitReason = reason;
      }
    }
  }

  /**
   * Update equity based on current prices
   */
  private updateEquity(bar: OHLCV): void {
    let unrealizedPnL = 0;
    
    for (const position of this.state.positions.values()) {
      position.currentPrice = bar.close;
      unrealizedPnL += (bar.close - position.entryPrice) * position.quantity * 
                      (position.side === 'long' ? 1 : -1);
    }
    
    this.state.equity = this.state.capital + unrealizedPnL;
    this.state.equityCurve.push(this.state.equity);
    this.state.timestamps.push(bar.timestamp);
  }

  /**
   * Calculate final performance metrics
   */
  private calculateMetrics(): PerformanceMetrics {
    const trades = this.state.trades;
    const equityCurve = this.state.equityCurve;
    
    return this.analytics.calculateAllMetrics({
      trades,
      equityCurve,
      timestamps: this.state.timestamps,
      initialCapital: this.config.initialCapital,
    });
  }

  /**
   * Reset backtest state
   */
  private reset(): void {
    this.state = {
      capital: this.config.initialCapital,
      positions: new Map(),
      trades: [],
      equity: this.config.initialCapital,
      equityCurve: [this.config.initialCapital],
      timestamps: [],
    };
    this.eventQueue = [];
    this.signals = [];
  }

  /**
   * Get current state
   */
  getState(): BacktestState {
    return { ...this.state };
  }

  /**
   * Get all trades
   */
  getTrades(): Trade[] {
    return [...this.state.trades];
  }
}
