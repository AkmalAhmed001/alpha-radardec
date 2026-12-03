import { evaluateSymbol } from '../src/lib/engine';
import { evaluatePumpRejection } from '../src/lib/strategies/pump_rejection';
import { Signal, Kline, Ticker } from '../src/types';
import fs from 'fs';
import path from 'path';

/**
 * ALPHA RADAR v3.0 - Local Backtesting Engine
 * 
 * Simulates market conditions using historical Klines to backtest both 
 * the 'Short Hunter' (engine.ts) and 'Alpha Mean' (pump_rejection.ts) strategies.
 */

// Define mock data interfaces
interface BacktestResult {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  totalPnL: number;
  maxDrawdown: number;
  winRate: number;
  signals: Signal[];
}

interface BacktestConfig {
  initialCapital: number;
  leverage: number;
  makerFee: number;
  takerFee: number;
  slippagePct: number;
}

const DEFAULT_CONFIG: BacktestConfig = {
  initialCapital: 1000,
  leverage: 3,
  makerFee: 0.0002, // 0.02%
  takerFee: 0.0005, // 0.05%
  slippagePct: 0.05 // 0.05% expected slippage
};

/**
 * Generates synthetic klines for testing if no historic CSV is provided
 */
function generateSyntheticKlines(numCandles: number, startPrice: number = 1.0): Kline[] {
  const klines: Kline[] = [];
  let currentPrice = startPrice;
  let timestamp = Date.now() - numCandles * 15 * 60 * 1000;

  for (let i = 0; i < numCandles; i++) {
    // Generate a parabolic pump pattern in the middle
    let volatility = 0.02; // 2% normal var
    
    // Pump behavior
    if (i > numCandles * 0.4 && i < numCandles * 0.5) {
      volatility = 0.15;
      currentPrice *= (1 + (Math.random() * 0.2)); // Aggressively increasing
    } else if (i >= numCandles * 0.5 && i < numCandles * 0.6) {
      // Reversal behavior
      volatility = 0.10;
      currentPrice *= (1 - (Math.random() * 0.15)); // Dumping
    } else {
      currentPrice *= (1 + (Math.random() * volatility * 2 - volatility));
    }

    const open = currentPrice;
    const high = currentPrice * (1 + Math.random() * volatility);
    const low = currentPrice * (1 - Math.random() * volatility);
    const close = (open + high + low) / 3;
    const volume = 1000000 + (Math.random() * 5000000) * (volatility * 10);
    const quoteVolume = volume * close;

    klines.push({
      time: timestamp,
      open, high, low, close, volume
    });

    currentPrice = close;
    timestamp += 15 * 60 * 1000;
  }

  return klines;
}

export async function runBacktest(symbol: string, klines: Kline[], config: BacktestConfig = DEFAULT_CONFIG): Promise<BacktestResult> {
  console.log(`Starting backtest for ${symbol} with ${klines.length} candles`);
  
  let currentCapital = config.initialCapital;
  let maxCapital = config.initialCapital;
  let maxDrawdown = 0;
  
  let activeTrades: { signal: Signal, entryPrice: number, size: number }[] = [];
  const signals: Signal[] = [];
  let winningTrades = 0;
  let losingTrades = 0;
  
  // Create a synthetic ticker based on current close
  const buildTicker = (kline: Kline): Ticker => {
    return {
      symbol,
      price: kline.close,
      priceChangePercent: 45, // Simulate pump metadata
      volume: kline.volume,
      quoteVolume: kline.volume * kline.close
    };
  };

  // Step through time (at least 100 candles needed for moving averages initially)
  for (let i = 100; i < klines.length; i++) {
    const historicalSlice = klines.slice(0, i + 1);
    const currentKline = historicalSlice[historicalSlice.length - 1];
    const ticker = buildTicker(currentKline);
    
    // Evaluate taking new trades (skip if we already hold one to simplify)
    if (activeTrades.length === 0) {
      // Test Short Hunter (engine.ts)
      try {
        const signalShortHunter = evaluateSymbol(symbol, historicalSlice, ticker, undefined, 999, undefined, 'neutral', undefined, { rank: 1, volumeRank: 1, vci: 10, cluster: 'PUMP' });
        if (signalShortHunter) {
          signals.push(signalShortHunter);
          activeTrades.push({ signal: signalShortHunter, entryPrice: currentKline.close * (1 - config.slippagePct/100), size: (currentCapital * config.leverage * 0.1) / currentKline.close });
        } else {
          // If no Short Hunter, try Alpha Mean
          const signalAlphaMean = evaluatePumpRejection(symbol, historicalSlice, ticker);
          if (signalAlphaMean) {
            signals.push(signalAlphaMean);
            activeTrades.push({ signal: signalAlphaMean, entryPrice: currentKline.close * (1 + config.slippagePct/100), size: (currentCapital * config.leverage * 0.1) / currentKline.close });
          }
        }
      } catch (err) {
        console.error(`Error at index ${i}:`, err);
      }
    }

    // Process active trades (Stop Loss / Take Profit resolution)
    for (let t = activeTrades.length - 1; t >= 0; t--) {
      const trade = activeTrades[t];
      const risk = trade.signal.risk;
      let closed = false;
      let exitPrice = 0;

      // Simulated Hit TP/SL using High/Low of current candle.
      // CONSERVATIVE RULE: if both SL and TP are touchable on the same bar
      // (wick-through ambiguity), assume the STOP was hit first.
      const slHit = trade.signal.type === 'SHORT'
        ? currentKline.high >= risk.stop_loss
        : currentKline.low <= risk.stop_loss;
      const tpHit = trade.signal.type === 'SHORT'
        ? currentKline.low <= risk.tp1
        : currentKline.high >= risk.tp1;

      if (slHit) {
        exitPrice = risk.stop_loss;
        closed = true;
      } else if (tpHit) {
        exitPrice = risk.tp1;
        closed = true; // Assuming we close 100% on TP1 for simplicity in this backtest
      }

      if (closed) {
        const pnlPct = trade.signal.type === 'SHORT' ? 
          (trade.entryPrice - exitPrice) / trade.entryPrice : 
          (exitPrice - trade.entryPrice) / trade.entryPrice;
          
        const grossPnl = pnlPct * (trade.size * trade.entryPrice);
        const fees = (trade.size * trade.entryPrice * config.takerFee * 2); // Entry + Exit fee
        const netPnl = grossPnl - fees;
        
        currentCapital += netPnl;
        
        if (netPnl > 0) winningTrades++;
        if (netPnl <= 0) losingTrades++;
        
        maxCapital = Math.max(maxCapital, currentCapital);
        const drawdown = (maxCapital - currentCapital) / maxCapital;
        maxDrawdown = Math.max(maxDrawdown, drawdown);
        
        activeTrades.splice(t, 1);
      }
    }
  }

  const result = {
    totalTrades: winningTrades + losingTrades,
    winningTrades,
    losingTrades,
    totalPnL: currentCapital - config.initialCapital,
    maxDrawdown: maxDrawdown * 100,
    winRate: (winningTrades + losingTrades) > 0 ? (winningTrades / (winningTrades + losingTrades)) * 100 : 0,
    signals
  };

  return result;
}

// Automatically run execution for testing
(async () => {
  console.log("=========================================");
  console.log("   ALPHA RADAR 3.0 SYNTHETIC BACKTEST    ");
  console.log("=========================================");
  const klines = generateSyntheticKlines(1440, 0.5); // 15 days of 15m candles
  const report = await runBacktest("MEMECOINUSDT", klines);
  
  console.log("\n--- BACKTEST RESULTS ---");
  console.log(`Initial Capital : $1000.00`);
  console.log(`Ending Capital  : $${(1000 + report.totalPnL).toFixed(2)}`);
  console.log(`Net PnL         : $${report.totalPnL.toFixed(2)} (${((report.totalPnL) / 1000 * 100).toFixed(2)}%)`);
  console.log(`Total Trades    : ${report.totalTrades}`);
  console.log(`Win Rate        : ${report.winRate.toFixed(1)}%`);
  console.log(`Max Drawdown    : ${report.maxDrawdown.toFixed(2)}%`);
  
  if (report.signals.length > 0) {
    console.log("\nSample Signals Issued:");
    report.signals.slice(0, 3).forEach((s, idx) => {
      console.log(` [${idx+1}] ${s.type} ${s.symbol} @ $${s.price.toFixed(4)} | Score: ${s.score}/100 | Target: $${s.risk.tp1.toFixed(4)} | Stop: $${s.risk.stop_loss.toFixed(4)}`);
    });
  }
})();
