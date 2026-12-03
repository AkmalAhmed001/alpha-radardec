import { evaluateSymbol, overrideConfig, CONFIG } from '../src/lib/engine';
import { Signal, Kline, Ticker } from '../src/types';

interface BacktestConfig {
  id: string;
  name: string;
  minVolumeMult: number;
  minVCI: number;
  minRSIShort: number;
  minVWAPDist: number;
  scoreThreshold: number;
  atrMultSL: number;
  atrMultTP1: number;
  atrMultTP2: number;
  atrMultTP3: number;
}

interface BacktestResult {
  configId: string;
  configName: string;
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  totalPnL: number;
  maxDrawdown: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;
  sharpeRatio: number;
  signals: Signal[];
}

interface SimulationContext {
  initialCapital: number;
  leverage: number;
  makerFee: number;
  takerFee: number;
  slippagePct: number;
}

const DEFAULT_CONTEXT: SimulationContext = {
  initialCapital: 1000,
  leverage: 3,
  makerFee: 0.0002,
  takerFee: 0.0005,
  slippagePct: 0.05
};

// Parameter grid for testing
const PARAMETER_GRID: BacktestConfig[] = [
  // Conservative configurations
  {
    id: 'conservative_v1',
    name: 'Conservative - High Thresholds',
    minVolumeMult: 4.0,
    minVCI: 2.0,
    minRSIShort: 70,
    minVWAPDist: 6.0,
    scoreThreshold: 75,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  {
    id: 'conservative_v2',
    name: 'Conservative - Moderate Thresholds',
    minVolumeMult: 3.5,
    minVCI: 1.5,
    minRSIShort: 65,
    minVWAPDist: 5.0,
    scoreThreshold: 70,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  // Balanced configurations
  {
    id: 'balanced_v1',
    name: 'Balanced - Standard Settings',
    minVolumeMult: 3.0,
    minVCI: 1.0,
    minRSIShort: 60,
    minVWAPDist: 4.0,
    scoreThreshold: 65,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  {
    id: 'balanced_v2',
    name: 'Balanced - Lower Thresholds',
    minVolumeMult: 2.5,
    minVCI: 0.8,
    minRSIShort: 55,
    minVWAPDist: 3.5,
    scoreThreshold: 60,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  // Aggressive configurations
  {
    id: 'aggressive_v1',
    name: 'Aggressive - Low Thresholds',
    minVolumeMult: 2.0,
    minVCI: 0.5,
    minRSIShort: 50,
    minVWAPDist: 3.0,
    scoreThreshold: 55,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  {
    id: 'aggressive_v2',
    name: 'Aggressive - Very Low Thresholds',
    minVolumeMult: 1.5,
    minVCI: 0.3,
    minRSIShort: 45,
    minVWAPDist: 2.5,
    scoreThreshold: 50,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  // Risk-focused configurations
  {
    id: 'risk_tight',
    name: 'Risk Focus - Tight Stops',
    minVolumeMult: 3.0,
    minVCI: 1.0,
    minRSIShort: 60,
    minVWAPDist: 4.0,
    scoreThreshold: 65,
    atrMultSL: 1.5,
    atrMultTP1: 1.0,
    atrMultTP2: 2.0,
    atrMultTP3: 3.0
  },
  {
    id: 'risk_wide',
    name: 'Risk Focus - Wide Stops',
    minVolumeMult: 3.0,
    minVCI: 1.0,
    minRSIShort: 60,
    minVWAPDist: 4.0,
    scoreThreshold: 65,
    atrMultSL: 3.0,
    atrMultTP1: 2.0,
    atrMultTP2: 4.0,
    atrMultTP3: 6.0
  },
  // RSI-focused configurations
  {
    id: 'rsi_strict',
    name: 'RSI Focus - Strict Overbought',
    minVolumeMult: 3.0,
    minVCI: 1.0,
    minRSIShort: 75,
    minVWAPDist: 4.0,
    scoreThreshold: 65,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  {
    id: 'rsi_loose',
    name: 'RSI Focus - Loose Overbought',
    minVolumeMult: 3.0,
    minVCI: 1.0,
    minRSIShort: 55,
    minVWAPDist: 4.0,
    scoreThreshold: 65,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  // Volume-focused configurations
  {
    id: 'volume_high',
    name: 'Volume Focus - High Volume Req',
    minVolumeMult: 5.0,
    minVCI: 1.0,
    minRSIShort: 60,
    minVWAPDist: 4.0,
    scoreThreshold: 65,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  },
  {
    id: 'volume_low',
    name: 'Volume Focus - Low Volume Req',
    minVolumeMult: 2.0,
    minVCI: 1.0,
    minRSIShort: 60,
    minVWAPDist: 4.0,
    scoreThreshold: 65,
    atrMultSL: 2.0,
    atrMultTP1: 1.5,
    atrMultTP2: 3.0,
    atrMultTP3: 5.0
  }
];

function generateSyntheticKlines(numCandles: number, startPrice: number = 1.0): Kline[] {
  const klines: Kline[] = [];
  let currentPrice = startPrice;
  let timestamp = Date.now() - numCandles * 15 * 60 * 1000;

  for (let i = 0; i < numCandles; i++) {
    // Generate varied market conditions
    let volatility = 0.02;
    
    // Add multiple pump/dump cycles
    const cyclePhase = i % 200;
    if (cyclePhase >= 80 && cyclePhase < 100) {
      volatility = 0.15; // Pump phase
      currentPrice *= (1 + (Math.random() * 0.15)); 
    } else if (cyclePhase >= 100 && cyclePhase < 120) {
      volatility = 0.12; // Dump phase
      currentPrice *= (1 - (Math.random() * 0.12));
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

function calculateATR(klines: Kline[], period: number = 14): number {
  if (klines.length < period + 1) return 0;
  
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const k = klines[i];
    const pk = klines[i-1];
    if (!k || !pk || 
        typeof k.high !== 'number' || typeof k.low !== 'number' || 
        typeof pk.close !== 'number') continue;
    const high = k.high;
    const low = k.low;
    const prevClose = pk.close;
    
    const tr = Math.max(
      high - low,
      Math.abs(high - prevClose),
      Math.abs(low - prevClose)
    );
    trs.push(tr);
  }
  
  const latestTRs = trs.slice(-period);
  return latestTRs.reduce((a, b) => a + b, 0) / period;
}

async function runParameterizedBacktest(
  symbol: string, 
  klines: Kline[], 
  config: BacktestConfig,
  context: SimulationContext = DEFAULT_CONTEXT
): Promise<BacktestResult> {
  let currentCapital = context.initialCapital;
  let maxCapital = context.initialCapital;
  let maxDrawdown = 0;
  
  let activeTrades: { signal: Signal, entryPrice: number, size: number }[] = [];
  const signals: Signal[] = [];
  let winningTrades = 0;
  let losingTrades = 0;
  const pnlHistory: number[] = [];
  
  // Create ticker with 45% change (simulating pump)
  const buildTicker = (kline: Kline): Ticker => {
    return {
      symbol,
      price: kline.close,
      priceChangePercent: 45,
      volume: kline.volume,
      quoteVolume: kline.volume * kline.close
    };
  };

  // Step through time
  for (let i = 100; i < klines.length; i++) {
    const historicalSlice = klines.slice(0, i + 1);
    const currentKline = historicalSlice[historicalSlice.length - 1];
    const ticker = buildTicker(currentKline);
    
    // Evaluate with custom configuration
    if (activeTrades.length === 0) {
      try {
        // Override config for this test
        overrideConfig({
          MIN_VOLUME_MULT: config.minVolumeMult,
          MIN_VCI: config.minVCI,
          MIN_RSI_SHORT: config.minRSIShort,
          MIN_VWAP_DIST: config.minVWAPDist,
          SCORE_THRESHOLD: config.scoreThreshold,
          ATR_MULT_SL: config.atrMultSL,
          ATR_MULT_TP1: config.atrMultTP1,
          ATR_MULT_TP2: config.atrMultTP2,
          ATR_MULT_TP3: config.atrMultTP3
        });
        
        const signal = evaluateSymbol(
          symbol, 
          historicalSlice, 
          ticker, 
          undefined, 
          999, 
          undefined, 
          'neutral', 
          undefined, 
          { 
            rank: 1, 
            volumeRank: 1, 
            vci: config.minVCI, 
            cluster: 'PUMP',
            sizeMultiplier: 1.0
          }
        );
        
        if (signal) {
          signals.push(signal);
          activeTrades.push({ 
            signal: signal, 
            entryPrice: currentKline.close * (1 - context.slippagePct/100), 
            size: (currentCapital * context.leverage * 0.1) / currentKline.close 
          });
        }
      } catch (err) {
        console.error(`Error at index ${i} for config ${config.id}:`, err);
      }
    }

    // Process active trades
    for (let t = activeTrades.length - 1; t >= 0; t--) {
      const trade = activeTrades[t];
      const risk = trade.signal.risk;
      let closed = false;
      let exitPrice = 0;

      if (trade.signal.type === 'SHORT') {
        if (currentKline.high >= risk.stop_loss) {
          exitPrice = risk.stop_loss;
          closed = true;
        } else if (currentKline.low <= risk.tp1) {
          exitPrice = risk.tp1;
          closed = true;
        }
      } else {
        if (currentKline.low <= risk.stop_loss) {
          exitPrice = risk.stop_loss;
          closed = true;
        } else if (currentKline.high >= risk.tp1) {
          exitPrice = risk.tp1;
          closed = true;
        }
      }

      if (closed) {
        const pnlPct = trade.signal.type === 'SHORT' ? 
          (trade.entryPrice - exitPrice) / trade.entryPrice : 
          (exitPrice - trade.entryPrice) / trade.entryPrice;
          
        const grossPnl = pnlPct * (trade.size * trade.entryPrice);
        const fees = (trade.size * trade.entryPrice * context.takerFee * 2);
        const netPnl = grossPnl - fees;
        
        currentCapital += netPnl;
        pnlHistory.push(netPnl);
        
        if (netPnl > 0) winningTrades++;
        if (netPnl <= 0) losingTrades++;
        
        maxCapital = Math.max(maxCapital, currentCapital);
        const drawdown = (maxCapital - currentCapital) / maxCapital;
        maxDrawdown = Math.max(maxDrawdown, drawdown);
        
        activeTrades.splice(t, 1);
      }
    }
  }

  // Calculate advanced metrics
  const totalTrades = winningTrades + losingTrades;
  const winRate = totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0;
  const totalPnL = currentCapital - context.initialCapital;
  
  const wins = pnlHistory.filter(p => p > 0);
  const losses = pnlHistory.filter(p => p <= 0);
  const avgWin = wins.length > 0 ? wins.reduce((a, b) => a + b, 0) / wins.length : 0;
  const avgLoss = losses.length > 0 ? losses.reduce((a, b) => a + b, 0) / losses.length : 0;
  
  const totalWins = wins.reduce((a, b) => a + b, 0);
  const totalLosses = Math.abs(losses.reduce((a, b) => a + b, 0));
  const profitFactor = totalLosses > 0 ? totalWins / totalLosses : 0;
  
  // Calculate Sharpe Ratio (simplified)
  const avgPnl = pnlHistory.length > 0 ? pnlHistory.reduce((a, b) => a + b, 0) / pnlHistory.length : 0;
  const stdPnl = pnlHistory.length > 0 ? Math.sqrt(pnlHistory.reduce((sum, val) => sum + Math.pow(val - avgPnl, 2), 0) / pnlHistory.length) : 0;
  const sharpeRatio = stdPnl > 0 ? (avgPnl / stdPnl) * Math.sqrt(252) : 0; // Annualized

  return {
    configId: config.id,
    configName: config.name,
    totalTrades,
    winningTrades,
    losingTrades,
    totalPnL,
    maxDrawdown: maxDrawdown * 100,
    winRate,
    avgWin,
    avgLoss,
    profitFactor,
    sharpeRatio,
    signals
  };
}

function compareResults(results: BacktestResult[]): void {
  console.log('\n' + '='.repeat(80));
  console.log('PARAMETER OPTIMIZATION RESULTS');
  console.log('='.repeat(80));
  
  console.log('\n📊 PERFORMANCE COMPARISON:');
  console.log('Config'.padEnd(25) + 'Trades'.padEnd(8) + 'Win Rate'.padEnd(10) + 'Total PnL'.padEnd(12) + 'Max DD'.padEnd(10) + 'Sharpe'.padEnd(10) + 'Profit Factor');
  console.log('-'.repeat(95));
  
  results.forEach(result => {
    const configName = result.configName.substring(0, 24);
    const trades = result.totalTrades.toString().padEnd(8);
    const winRate = result.winRate.toFixed(1) + '%'.padEnd(10);
    const pnl = result.totalPnL.toFixed(2) + '%'.padEnd(12);
    const dd = result.maxDrawdown.toFixed(1) + '%'.padEnd(10);
    const sharpe = result.sharpeRatio.toFixed(2).padEnd(10);
    const pf = result.profitFactor.toFixed(2).padEnd(12);
    
    console.log(`${configName} ${trades} ${winRate} ${pnl} ${dd} ${sharpe} ${pf}`);
  });
  
  // Find best performers
  const sortedByWinRate = [...results].sort((a, b) => b.winRate - a.winRate);
  const sortedByPnL = [...results].sort((a, b) => b.totalPnL - a.totalPnL);
  const sortedBySharpe = [...results].sort((a, b) => b.sharpeRatio - a.sharpeRatio);
  const sortedByProfitFactor = [...results].sort((a, b) => b.profitFactor - b.profitFactor);
  
  console.log('\n🏆 TOP PERFORMERS:');
  console.log(`Best Win Rate: ${sortedByWinRate[0].configName} (${sortedByWinRate[0].winRate.toFixed(1)}%)`);
  console.log(`Best PnL: ${sortedByPnL[0].configName} (${sortedByPnL[0].totalPnL.toFixed(2)}%)`);
  console.log(`Best Sharpe: ${sortedBySharpe[0].configName} (${sortedBySharpe[0].sharpeRatio.toFixed(2)})`);
  console.log(`Best Profit Factor: ${sortedByProfitFactor[0].configName} (${sortedByProfitFactor[0].profitFactor.toFixed(2)})`);
  
  // Composite score (improved formula)
  console.log('\n🎯 COMPOSITE SCORE (Win Rate 40% + PnL 30% + Sharpe 20% + Profit Factor 10%):');
  const scoredResults = results.filter(r => r.totalTrades > 0).map(result => {
    const normalizedWinRate = result.winRate / 100;
    const normalizedPnL = Math.min(Math.max(result.totalPnL / 100, 0), 1); // Normalize around 100% baseline
    const normalizedSharpe = Math.min(Math.max(result.sharpeRatio / 5, 0), 1); // Normalize around 5 baseline
    const normalizedPF = Math.min(Math.max(result.profitFactor / 3, 0), 1); // Normalize around 3 baseline
    
    const compositeScore = (normalizedWinRate * 0.4) + (normalizedPnL * 0.3) + (normalizedSharpe * 0.2) + (normalizedPF * 0.1);
    
    return { ...result, compositeScore };
  }).sort((a, b) => b.compositeScore - a.compositeScore);
  
  scoredResults.forEach((result, idx) => {
    console.log(`${idx + 1}. ${result.configName}: ${result.compositeScore.toFixed(3)}`);
  });
  
  console.log('\n📈 RECOMMENDED CONFIGURATION:');
  console.log(`Based on composite score: ${scoredResults[0].configName}`);
  console.log(`Configuration: ${JSON.stringify(PARAMETER_GRID.find(c => c.id === scoredResults[0].configId), null, 2)}`);
}

async function runAllParameterTests() {
  console.log('Starting parameterized backtesting...');
  console.log(`Testing ${PARAMETER_GRID.length} different configurations`);
  console.log(`Using 1440 synthetic candles (15 days of 15m data)`);
  
  const klines = generateSyntheticKlines(1440, 0.5);
  const results: BacktestResult[] = [];
  
  for (const config of PARAMETER_GRID) {
    console.log(`\nTesting configuration: ${config.name} (${config.id})`);
    try {
      const result = await runParameterizedBacktest('TESTCOINUSDT', klines, config);
      results.push(result);
      console.log(`✅ Complete: ${result.totalTrades} trades, ${result.winRate.toFixed(1)}% win rate, ${result.totalPnL.toFixed(2)}% PnL`);
    } catch (error) {
      console.error(`❌ Failed for ${config.id}:`, error);
    }
  }
  
  compareResults(results);
  
  // Save results to file
  const fs = await import('fs');
  await fs.promises.writeFile(
    'parameter_backtest_results.json',
    JSON.stringify(results, null, 2)
  );
  console.log('\n💾 Results saved to parameter_backtest_results.json');
}

// Run the parameter optimization
runAllParameterTests().catch(console.error);