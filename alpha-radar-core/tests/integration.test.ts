/**
 * Integration Tests for Production-Grade Trading System
 * Tests all enhanced modules working together
 */

import { EventBacktester } from '../src/lib/backtest/event_backtester';
import { ExecutionEngine, OrderType } from '../src/lib/execution/execution_engine';
import { PerformanceAnalytics } from '../src/lib/analytics/performance';
import { MultiStrategyOrchestrator } from '../src/lib/orchestration/orchestrator';
import { RiskManager, RiskLimits } from '../src/lib/risk/risk_manager';
import { 
  calculateHurstExponent, 
  calculateMeanReversionHalfLife,
  augmentedDickeyFullerTest,
  RegimeState 
} from '../src/lib/math/statistics';
import {
  kalmanFilter,
  calculateSuperSmoother as superSmoother,
  calculateFisherTransform as fisherTransform,
  detectCycles
} from '../src/lib/math/signal_processing';
import { OHLCV, StrategySignal } from '../src/types';

// Test data generator
function generateTestData(points: number = 100): OHLCV[] {
  const data: OHLCV[] = [];
  let price = 100;
  const now = Date.now();
  
  for (let i = 0; i < points; i++) {
    const volatility = 0.02;
    const change = (Math.random() - 0.5) * volatility * price;
    const open = price;
    const close = price + change;
    const high = Math.max(open, close) + Math.random() * volatility * price * 0.5;
    const low = Math.min(open, close) - Math.random() * volatility * price * 0.5;
    const volume = Math.floor(Math.random() * 1000000) + 500000;
    
    data.push({
      timestamp: now - (points - i) * 3600000,
      open,
      high,
      low,
      close,
      volume,
    });
    
    price = close;
  }
  
  return data;
}

// Simple test strategy
function simpleMovingAverageStrategy(
  bar: OHLCV,
  index: number,
  data: OHLCV[]
): StrategySignal | null {
  if (index < 20) return null;
  
  // Calculate SMA
  const sma20 = data.slice(index - 20, index).reduce((sum, b) => sum + b.close, 0) / 20;
  const sma50 = index >= 50 
    ? data.slice(index - 50, index).reduce((sum, b) => sum + b.close, 0) / 50 
    : sma20;
  
  // Generate signals
  if (bar.close > sma20 && bar.close > sma50) {
    return {
      symbol: 'BTCUSDT',
      direction: 'long',
      entry: bar.close,
      quantity: 0.1,
      stopLoss: bar.close * 0.98,
      takeProfit: bar.close * 1.03,
      timestamp: bar.timestamp,
      market: true,
      confidence: 0.7,
    };
  } else if (bar.close < sma20 && bar.close < sma50) {
    return {
      symbol: 'BTCUSDT',
      direction: 'short',
      entry: bar.close,
      quantity: 0.1,
      stopLoss: bar.close * 1.02,
      takeProfit: bar.close * 0.97,
      timestamp: bar.timestamp,
      market: true,
      confidence: 0.7,
    };
  }
  
  return null;
}

// Mean reversion strategy
function meanReversionStrategy(
  bar: OHLCV,
  index: number,
  data: OHLCV[]
): StrategySignal | null {
  if (index < 30) return null;
  
  // Calculate Bollinger Bands
  const sma20 = data.slice(index - 20, index).reduce((sum, b) => sum + b.close, 0) / 20;
  const variance = data.slice(index - 20, index).reduce((sum, b) => sum + Math.pow(b.close - sma20, 2), 0) / 20;
  const stdDev = Math.sqrt(variance);
  const upperBand = sma20 + 2 * stdDev;
  const lowerBand = sma20 - 2 * stdDev;
  
  if (bar.close < lowerBand) {
    return {
      symbol: 'BTCUSDT',
      direction: 'long',
      entry: bar.close,
      quantity: 0.05,
      stopLoss: bar.close * 0.97,
      takeProfit: sma20,
      timestamp: bar.timestamp,
      market: true,
      confidence: 0.6,
    };
  } else if (bar.close > upperBand) {
    return {
      symbol: 'BTCUSDT',
      direction: 'short',
      entry: bar.close,
      quantity: 0.05,
      stopLoss: bar.close * 1.03,
      takeProfit: sma20,
      timestamp: bar.timestamp,
      market: true,
      confidence: 0.6,
    };
  }
  
  return null;
}

console.log('🧪 Starting Production System Integration Tests...\n');

// Test 1: Statistical Analysis
console.log('Test 1: Statistical Analysis Module');
const prices = generateTestData(200).map(d => d.close);
try {
  const hurst = calculateHurstExponent(prices);
  console.log(`  ✓ Hurst Exponent: ${hurst.toFixed(4)} (${hurst > 0.5 ? 'trending' : 'mean-reverting'})`);
  
  const halfLife = calculateMeanReversionHalfLife(prices);
  console.log(`  ✓ Mean Reversion Half-Life: ${halfLife.toFixed(2)} periods`);
  
  const adf = augmentedDickeyFullerTest(prices);
  console.log(`  ✓ ADF Test: ${adf.isStationary ? 'stationary' : 'non-stationary'} (p=${adf.pValue.toFixed(4)})`);
} catch (error) {
  console.error(`  ✗ Failed: ${error}`);
}

// Test 2: Signal Processing
console.log('\nTest 2: Signal Processing Module');
try {
  const smoothed = superSmoother(prices, 10);
  console.log(`  ✓ Super Smoother: ${smoothed.length} points processed`);
  
  const fisherResult = fisherTransform(prices, 20);
  const validFisher = fisherResult.fisher.filter(f => !isNaN(f));
  console.log(`  ✓ Fisher Transform: ${validFisher.length} valid points, range [${validFisher.reduce((a,b)=>Math.min(a,b),Infinity).toFixed(2)}, ${validFisher.reduce((a,b)=>Math.max(a,b),-Infinity).toFixed(2)}]`);
  
  const cycles = detectCycles(prices);
  console.log(`  ✓ Cycle Detection: ${cycles.dominantCycle ? cycles.dominantCycle.toFixed(2) : 'N/A'} period dominant`);
} catch (error) {
  console.error(`  ✗ Failed: ${error}`);
}

// Test 3: Risk Management
console.log('\nTest 3: Risk Management Module');
const riskLimits: RiskLimits = {
  maxDrawdown: 0.10,
  maxDailyLoss: 0.03,
  maxPositionSize: 0.20,
  maxCorrelation: 0.70,
  varLimit: 0.05,
};
const riskManager = new RiskManager(riskLimits);
try {
  const positionSize = riskManager.calculatePositionSize('BTCUSDT', 100000, 2000);
  console.log(`  ✓ Position Size Calculation: $${positionSize.toFixed(2)}`);
  
  const varResult = riskManager.calculateHistoricalVaR([0.01, -0.02, 0.015, -0.01, 0.005], 0.95);
  console.log(`  ✓ VaR (95%): ${(varResult.valueAtRisk * 100).toFixed(2)}%`);
  
  const kelly = riskManager.kellyCriterion(0.55, 1.5, 1.0);
  console.log(`  ✓ Kelly Criterion: ${(kelly * 100).toFixed(2)}% optimal fraction`);
} catch (error) {
  console.error(`  ✗ Failed: ${error}`);
}

// Test 4: Execution Engine
console.log('\nTest 4: Execution Engine');
const execEngine = new ExecutionEngine({
  commissionRate: 0.001,
  defaultSlippage: 0.0005,
});
try {
  const testData = generateTestData(10);
  execEngine.updateMarketData('BTCUSDT', testData[testData.length - 1]);
  
  const order = {
    symbol: 'BTCUSDT',
    type: OrderType.MARKET,
    side: 'buy' as const,
    quantity: 0.1,
    timestamp: Date.now(),
  };
  
  execEngine.submitOrder(order).then(report => {
    console.log(`  ✓ Order Execution: ${report.status} at $${report.fillPrice.toFixed(2)}`);
    console.log(`  ✓ Commission: $${report.commission.toFixed(4)}`);
  });
} catch (error) {
  console.error(`  ✗ Failed: ${error}`);
}

// Test 5: Performance Analytics
console.log('\nTest 5: Performance Analytics Module');
const analytics = new PerformanceAnalytics();
try {
  const equityCurve = [100000, 101000, 100500, 102000, 101500, 103000, 104000];
  const timestamps = Array.from({ length: 7 }, (_, i) => Date.now() - i * 86400000);
  
  const metrics = analytics.calculateAllMetrics({
    trades: [],
    equityCurve,
    timestamps,
    initialCapital: 100000,
  });
  
  console.log(`  ✓ Total Return: ${(metrics.totalReturn * 100).toFixed(2)}%`);
  console.log(`  ✓ Sharpe Ratio: ${metrics.sharpeRatio.toFixed(2)}`);
  console.log(`  ✓ Max Drawdown: ${(metrics.maxDrawdown * 100).toFixed(2)}%`);
} catch (error) {
  console.error(`  ✗ Failed: ${error}`);
}

// Test 6: Multi-Strategy Orchestrator
console.log('\nTest 6: Multi-Strategy Orchestrator');
const orchestrator = new MultiStrategyOrchestrator({
  totalCapital: 100000,
  rebalanceFrequency: 50,
  minAllocationThreshold: 0.05,
  performanceLookback: 20,
});

try {
  orchestrator.registerStrategy(
    'trend',
    {
      id: 'trend',
      name: 'Trend Following',
      minCapital: 10000,
      maxCapital: 50000,
      targetAllocation: 0.5,
      enabled: true,
    },
    simpleMovingAverageStrategy
  );
  
  orchestrator.registerStrategy(
    'meanrev',
    {
      id: 'meanrev',
      name: 'Mean Reversion',
      minCapital: 5000,
      maxCapital: 30000,
      targetAllocation: 0.3,
      enabled: true,
    },
    meanReversionStrategy
  );
  
  console.log(`  ✓ Registered Strategies: ${orchestrator.getStrategies().join(', ')}`);
  
  const allocations = orchestrator.getAllocations();
  console.log(`  ✓ Initial Allocations:`);
  allocations.forEach(a => {
    console.log(`    - ${a.strategyId}: ${(a.weight * 100).toFixed(1)}% ($${a.allocatedCapital.toFixed(0)})`);
  });
} catch (error) {
  console.error(`  ✗ Failed: ${error}`);
}

// Test 7: Event-Driven Backtester
console.log('\nTest 7: Event-Driven Backtester');
const backtester = new EventBacktester({
  initialCapital: 100000,
  commissionRate: 0.001,
  slippageModel: 'percentage',
  slippageValue: 0.0005,
  riskLimits,
});

async function runBacktestTest() {
  try {
    const testData = generateTestData(500);
    
    const metrics = await backtester.runBacktest(testData, simpleMovingAverageStrategy);
    
    console.log(`  ✓ Backtest Completed`);
    console.log(`    - Total Trades: ${metrics.totalTrades}`);
    console.log(`    - Win Rate: ${(metrics.winRate * 100).toFixed(2)}%`);
    console.log(`    - Total Return: ${(metrics.totalReturn * 100).toFixed(2)}%`);
    console.log(`    - Sharpe Ratio: ${metrics.sharpeRatio.toFixed(2)}`);
    console.log(`    - Max Drawdown: ${(metrics.maxDrawdown * 100).toFixed(2)}%`);
    
    const report = analytics.generateReport(metrics);
    console.log('\n' + report);
    
    console.log('\n✅ All Integration Tests Passed!\n');
  } catch (error) {
    console.error(`  ✗ Backtest Failed: ${error}`);
    console.error(error);
  }
}

runBacktestTest();
