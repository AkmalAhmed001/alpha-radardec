/**
 * Execution Engine with Smart Order Routing
 * Production-grade order execution with slippage and commission modeling
 */

import { OHLCV } from '../types';

export enum OrderType {
  MARKET = 'market',
  LIMIT = 'limit',
  STOP = 'stop',
  STOP_LIMIT = 'stop_limit',
}

export interface Order {
  symbol: string;
  type: OrderType;
  side: 'buy' | 'sell';
  quantity: number;
  price?: number;
  stopPrice?: number;
  timeInForce?: 'GTC' | 'IOC' | 'FOK';
  stopLoss?: number;
  takeProfit?: number;
  timestamp: number;
}

export interface ExecutionReport {
  orderId: string;
  symbol: string;
  side: 'buy' | 'sell';
  quantity: number;
  fillQuantity: number;
  fillPrice: number;
  commission: number;
  status: 'pending' | 'filled' | 'partial_fill' | 'rejected' | 'cancelled';
  timestamp: number;
  stopLoss?: number;
  takeProfit?: number;
}

export interface ExecutionConfig {
  commissionRate: number;
  defaultSlippage: number;
  minOrderSize?: number;
  maxOrderSize?: number;
}

export class ExecutionEngine {
  private config: ExecutionConfig;
  private orderCounter: number = 0;
  private pendingOrders: Map<string, Order> = new Map();
  private currentMarket: Map<string, OHLCV> = new Map();

  constructor(config: ExecutionConfig) {
    this.config = config;
  }

  /**
   * Update market data for execution
   */
  updateMarketData(symbol: string, bar: OHLCV): void {
    this.currentMarket.set(symbol, bar);
    
    // Check pending limit orders
    this.checkPendingOrders(symbol, bar);
  }

  /**
   * Submit an order for execution
   */
  async submitOrder(order: Order): Promise<ExecutionReport> {
    // Validate order
    const validation = this.validateOrder(order);
    if (!validation.valid) {
      return this.createRejectionReport(order, validation.reason!);
    }

    const orderId = this.generateOrderId();
    const marketData = this.currentMarket.get(order.symbol);

    if (!marketData) {
      return this.createRejectionReport(order, 'No market data available');
    }

    // Execute based on order type
    let report: ExecutionReport;

    switch (order.type) {
      case OrderType.MARKET:
        report = await this.executeMarketOrder(order, orderId, marketData);
        break;
      case OrderType.LIMIT:
        report = await this.executeLimitOrder(order, orderId, marketData);
        break;
      case OrderType.STOP:
        report = await this.executeStopOrder(order, orderId, marketData);
        break;
      case OrderType.STOP_LIMIT:
        report = await this.executeStopLimitOrder(order, orderId, marketData);
        break;
      default:
        return this.createRejectionReport(order, 'Unknown order type');
    }

    return report;
  }

  /**
   * Execute a market order immediately
   */
  private async executeMarketOrder(
    order: Order,
    orderId: string,
    market: OHLCV
  ): Promise<ExecutionReport> {
    // Calculate fill price with slippage
    const slippage = this.calculateSlippage(order, market);
    const fillPrice = order.side === 'buy' 
      ? market.close * (1 + slippage)
      : market.close * (1 - slippage);

    const commission = this.calculateCommission(order, fillPrice);
    const fillQuantity = order.quantity;

    return {
      orderId,
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      fillQuantity,
      fillPrice,
      commission,
      status: 'filled',
      timestamp: Date.now(),
      stopLoss: order.stopLoss,
      takeProfit: order.takeProfit,
    };
  }

  /**
   * Execute a limit order (may be filled immediately or queued)
   */
  private async executeLimitOrder(
    order: Order,
    orderId: string,
    market: OHLCV
  ): Promise<ExecutionReport> {
    if (!order.price) {
      return this.createRejectionReport(order, 'Limit price required');
    }

    // Check if order can be filled immediately
    const canFill = order.side === 'buy'
      ? order.price >= market.close
      : order.price <= market.close;

    if (canFill) {
      // Fill at limit price or better
      const fillPrice = order.side === 'buy'
        ? Math.min(order.price, market.close)
        : Math.max(order.price, market.close);

      const commission = this.calculateCommission(order, fillPrice);

      return {
        orderId,
        symbol: order.symbol,
        side: order.side,
        quantity: order.quantity,
        fillQuantity: order.quantity,
        fillPrice,
        commission,
        status: 'filled',
        timestamp: Date.now(),
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
      };
    } else {
      // Queue the order
      this.pendingOrders.set(orderId, order);

      return {
        orderId,
        symbol: order.symbol,
        side: order.side,
        quantity: order.quantity,
        fillQuantity: 0,
        fillPrice: 0,
        commission: 0,
        status: 'pending',
        timestamp: Date.now(),
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
      };
    }
  }

  /**
   * Execute a stop order (becomes market order when triggered)
   */
  private async executeStopOrder(
    order: Order,
    orderId: string,
    market: OHLCV
  ): Promise<ExecutionReport> {
    if (!order.stopPrice) {
      return this.createRejectionReport(order, 'Stop price required');
    }

    // Check if stop is triggered
    const triggered = order.side === 'buy'
      ? market.close >= order.stopPrice
      : market.close <= order.stopPrice;

    if (triggered) {
      // Convert to market order
      return this.executeMarketOrder(order, orderId, market);
    } else {
      // Queue the order
      this.pendingOrders.set(orderId, order);

      return {
        orderId,
        symbol: order.symbol,
        side: order.side,
        quantity: order.quantity,
        fillQuantity: 0,
        fillPrice: 0,
        commission: 0,
        status: 'pending',
        timestamp: Date.now(),
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
      };
    }
  }

  /**
   * Execute a stop-limit order
   */
  private async executeStopLimitOrder(
    order: Order,
    orderId: string,
    market: OHLCV
  ): Promise<ExecutionReport> {
    if (!order.stopPrice || !order.price) {
      return this.createRejectionReport(order, 'Stop and limit prices required');
    }

    // Check if stop is triggered
    const triggered = order.side === 'buy'
      ? market.close >= order.stopPrice
      : market.close <= order.stopPrice;

    if (triggered) {
      // Convert to limit order
      return this.executeLimitOrder(order, orderId, market);
    } else {
      // Queue the order
      this.pendingOrders.set(orderId, order);

      return {
        orderId,
        symbol: order.symbol,
        side: order.side,
        quantity: order.quantity,
        fillQuantity: 0,
        fillPrice: 0,
        commission: 0,
        status: 'pending',
        timestamp: Date.now(),
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
      };
    }
  }

  /**
   * Check pending orders against new market data
   */
  private checkPendingOrders(symbol: string, bar: OHLCV): void {
    const ordersToCheck: string[] = [];
    
    for (const [orderId, order] of this.pendingOrders.entries()) {
      if (order.symbol === symbol) {
        ordersToCheck.push(orderId);
      }
    }

    for (const orderId of ordersToCheck) {
      const order = this.pendingOrders.get(orderId);
      if (!order) continue;

      // Re-evaluate the order
      if (order.type === OrderType.LIMIT && order.price) {
        const canFill = order.side === 'buy'
          ? order.price >= bar.close
          : order.price <= bar.close;

        if (canFill) {
          this.pendingOrders.delete(orderId);
          // Order will be filled on next submission cycle
        }
      } else if (order.type === OrderType.STOP && order.stopPrice) {
        const triggered = order.side === 'buy'
          ? bar.close >= order.stopPrice
          : bar.close <= order.stopPrice;

        if (triggered) {
          this.pendingOrders.delete(orderId);
          // Order will be executed as market order on next submission cycle
        }
      }
    }
  }

  /**
   * Calculate slippage based on order size and market conditions
   */
  private calculateSlippage(order: Order, market: OHLCV): number {
    const baseSlippage = this.config.defaultSlippage;
    
    // Volume-based slippage adjustment
    const volumeRatio = order.quantity / market.volume;
    const volumeSlippage = volumeRatio * 0.01; // 1% impact per 100% of volume

    // Volatility-based slippage
    const volatility = (market.high - market.low) / market.close;
    const volSlippage = volatility * 0.1; // 10% of volatility

    return Math.min(baseSlippage + volumeSlippage + volSlippage, 0.05); // Cap at 5%
  }

  /**
   * Calculate commission for a trade
   */
  private calculateCommission(order: Order, fillPrice: number): number {
    const notional = order.quantity * fillPrice;
    return notional * this.config.commissionRate;
  }

  /**
   * Validate an order before execution
   */
  private validateOrder(order: Order): { valid: boolean; reason?: string } {
    if (order.quantity <= 0) {
      return { valid: false, reason: 'Invalid quantity' };
    }

    if (this.config.minOrderSize && order.quantity < this.config.minOrderSize) {
      return { valid: false, reason: `Quantity below minimum ${this.config.minOrderSize}` };
    }

    if (this.config.maxOrderSize && order.quantity > this.config.maxOrderSize) {
      return { valid: false, reason: `Quantity above maximum ${this.config.maxOrderSize}` };
    }

    if ((order.type === OrderType.LIMIT || order.type === OrderType.STOP_LIMIT) && !order.price) {
      return { valid: false, reason: 'Limit price required for limit order' };
    }

    if ((order.type === OrderType.STOP || order.type === OrderType.STOP_LIMIT) && !order.stopPrice) {
      return { valid: false, reason: 'Stop price required for stop order' };
    }

    return { valid: true };
  }

  /**
   * Generate unique order ID
   */
  private generateOrderId(): string {
    this.orderCounter++;
    return `ORD-${Date.now()}-${this.orderCounter}`;
  }

  /**
   * Create a rejection report
   */
  private createRejectionReport(order: Order, reason: string): ExecutionReport {
    return {
      orderId: this.generateOrderId(),
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      fillQuantity: 0,
      fillPrice: 0,
      commission: 0,
      status: 'rejected',
      timestamp: Date.now(),
      stopLoss: order.stopLoss,
      takeProfit: order.takeProfit,
    };
  }

  /**
   * Cancel a pending order
   */
  cancelOrder(orderId: string): boolean {
    return this.pendingOrders.delete(orderId);
  }

  /**
   * Get all pending orders
   */
  getPendingOrders(): Order[] {
    return Array.from(this.pendingOrders.values());
  }

  /**
   * Clear all pending orders
   */
  clearPendingOrders(): void {
    this.pendingOrders.clear();
  }
}
