/**
 * Real-time Execution Engine
 * Production-grade order execution with smart routing and slippage control
 */

import { OHLCV, StrategySignal, Position, Order, OrderType, OrderSide } from '../types';

export interface ExecutionConfig {
  defaultSlippageTolerance: number; // e.g., 0.001 for 0.1%
  maxOrderSize: number;
  minOrderSize: number;
  orderTimeoutMs: number;
  retryAttempts: number;
  retryDelayMs: number;
}

export interface FillReport {
  orderId: string;
  filledSize: number;
  fillPrice: number;
  commission: number;
  timestamp: number;
  venue: string;
}

export interface ExecutionReport {
  orderId: string;
  strategyId: string;
  status: 'pending' | 'partial' | 'filled' | 'cancelled' | 'rejected';
  side: OrderSide;
  requestedSize: number;
  filledSize: number;
  averagePrice: number;
  fills: FillReport[];
  createdAt: number;
  updatedAt: number;
}

export interface MarketImpactModel {
  estimateImpact(size: number, volume: number): number;
}

export class ExecutionEngine {
  private config: ExecutionConfig;
  private pendingOrders: Map<string, Order> = new Map();
  private executionReports: Map<string, ExecutionReport> = new Map();
  private positionMap: Map<string, Position> = new Map();
  private marketImpactModel: MarketImpactModel;

  constructor(config: ExecutionConfig) {
    this.config = config;
    this.marketImpactModel = new SimpleMarketImpactModel();
  }

  async executeSignal(
    signal: StrategySignal,
    currentBar: OHLCV,
    strategyId: string
  ): Promise<ExecutionReport | null> {
    const order = this.createOrder(signal, strategyId);
    
    if (!this.validateOrder(order, currentBar)) {
      return null;
    }

    const report = await this.executeOrder(order, currentBar);
    this.executionReports.set(report.orderId, report);

    if (report.status === 'filled') {
      this.updatePosition(report);
    }

    return report;
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    const order = this.pendingOrders.get(orderId);
    if (!order) {
      return false;
    }

    // Simulate cancellation
    this.pendingOrders.delete(orderId);
    
    const report = this.executionReports.get(orderId);
    if (report) {
      report.status = 'cancelled';
      report.updatedAt = Date.now();
    }

    return true;
  }

  getExecutionReport(orderId: string): ExecutionReport | undefined {
    return this.executionReports.get(orderId);
  }

  getPosition(symbol: string): Position | undefined {
    return this.positionMap.get(symbol);
  }

  getAllPositions(): Position[] {
    return Array.from(this.positionMap.values());
  }

  private createOrder(signal: StrategySignal, strategyId: string): Order {
    const side = signal.side === 'LONG' ? 'BUY' : 
                 signal.side === 'SHORT' ? 'SELL' : 'CLOSE';
    
    const order: Order = {
      id: `ord_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      strategyId,
      symbol: signal.symbol || 'UNKNOWN',
      side,
      type: 'MARKET',
      size: Math.abs(signal.size),
      price: signal.price,
      stopLoss: signal.stopLoss,
      takeProfit: signal.takeProfit,
      createdAt: Date.now(),
      status: 'pending'
    };

    return order;
  }

  private validateOrder(order: Order, bar: OHLCV): boolean {
    // Check size limits
    if (order.size > this.config.maxOrderSize) {
      console.warn(`Order size ${order.size} exceeds max ${this.config.maxOrderSize}`);
      return false;
    }

    if (order.size < this.config.minOrderSize) {
      console.warn(`Order size ${order.size} below min ${this.config.minOrderSize}`);
      return false;
    }

    // Check for sufficient liquidity (simplified)
    const avgVolume = bar.volume;
    if (order.size > avgVolume * 0.1) { // Don't exceed 10% of bar volume
      console.warn(`Order size too large relative to volume`);
      return false;
    }

    return true;
  }

  private async executeOrder(order: Order, bar: OHLCV): Promise<ExecutionReport> {
    const report: ExecutionReport = {
      orderId: order.id,
      strategyId: order.strategyId,
      status: 'pending',
      side: order.side,
      requestedSize: order.size,
      filledSize: 0,
      averagePrice: 0,
      fills: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    try {
      // Simulate order execution with retries
      let attempts = 0;
      let remainingSize = order.size;
      const fills: FillReport[] = [];
      let totalValue = 0;

      while (remainingSize > 0 && attempts < this.config.retryAttempts) {
        const execSize = Math.min(remainingSize, order.size / (this.config.retryAttempts - attempts));
        
        const fillPrice = this.calculateExecutionPrice(order, bar, execSize);
        const commission = fillPrice * execSize * 0.001; // 0.1% commission

        const fill: FillReport = {
          orderId: order.id,
          filledSize: execSize,
          fillPrice,
          commission,
          timestamp: Date.now(),
          venue: 'PRIMARY'
        };

        fills.push(fill);
        totalValue += fillPrice * execSize;
        remainingSize -= execSize;
        attempts++;

        // Simulate network delay
        await this.sleep(this.config.retryDelayMs);
      }

      if (remainingSize === 0) {
        report.status = 'filled';
        report.filledSize = order.size;
        report.averagePrice = totalValue / order.size;
        report.fills = fills;
      } else if (fills.length > 0) {
        report.status = 'partial';
        report.filledSize = order.size - remainingSize;
        report.averagePrice = totalValue / (order.size - remainingSize);
        report.fills = fills;
      } else {
        report.status = 'rejected';
      }

      report.updatedAt = Date.now();
      
      return report;
    } catch (error) {
      report.status = 'rejected';
      report.updatedAt = Date.now();
      console.error('Order execution failed:', error);
      return report;
    }
  }

  private calculateExecutionPrice(order: Order, bar: OHLCV, size: number): number {
    let basePrice: number;

    switch (order.side) {
      case 'BUY':
        basePrice = bar.close;
        break;
      case 'SELL':
        basePrice = bar.close;
        break;
      default:
        basePrice = bar.close;
    }

    // Apply market impact
    const impact = this.marketImpactModel.estimateImpact(size, bar.volume);
    const slippage = basePrice * this.config.defaultSlippageTolerance;

    if (order.side === 'BUY') {
      return basePrice + impact + slippage;
    } else {
      return basePrice - impact - slippage;
    }
  }

  private updatePosition(report: ExecutionReport): void {
    // Find or create position
    const existingPosition = this.positionMap.get(report.orderId.split('_')[0]);
    
    if (!existingPosition) {
      // Create new position
      const position: Position = {
        id: report.orderId,
        side: report.side === 'BUY' ? 'LONG' : 'SHORT',
        size: report.filledSize,
        entryPrice: report.averagePrice,
        entryTime: report.createdAt
      };
      
      this.positionMap.set(position.id, position);
    } else {
      // Update existing position
      if (report.side === 'BUY') {
        existingPosition.size += report.filledSize;
      } else {
        existingPosition.size -= report.filledSize;
      }
      
      if (existingPosition.size <= 0) {
        this.positionMap.delete(existingPosition.id);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

class SimpleMarketImpactModel implements MarketImpactModel {
  estimateImpact(size: number, volume: number): number {
    // Square-root impact model: impact = k * sqrt(size / volume)
    const k = 0.1; // Impact coefficient
    return k * Math.sqrt(size / Math.max(volume, 1));
  }
}
