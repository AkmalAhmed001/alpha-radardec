import { TRADING_CONFIG } from '../config/trading';
import { simulateTrade } from './paper';
import { executeLiveTrade } from './live';
import { Signal, Kline } from '../types';
import { saveDailyStats, getDailyStats } from './persistence';
import { auditSignal } from './gemini';

let dailyLoss = 0;
// Store an absolute UTC day number so month/year boundaries reset correctly.
let lastResetDate = Math.floor(Date.now() / 86400000);
let activeTradesCount = 0;
let isStatsInitialized = false;

const MAX_CONCURRENT_TRADES = 10;

export function canOpenNewTrade(): boolean {
  return activeTradesCount < MAX_CONCURRENT_TRADES;
}

async function checkReset() {
  if (!isStatsInitialized) {
    const saved = await getDailyStats();
    if (saved) {
      dailyLoss = saved.loss;
      lastResetDate = saved.day;
    }
    isStatsInitialized = true;
  }

  const now = Math.floor(Date.now() / 86400000);
  if (now !== lastResetDate) {
    dailyLoss = 0;
    lastResetDate = now;
    await saveDailyStats(0, now);
    console.log("[EXECUTOR] Daily loss limit reset for the new day.");
  }
}

export function syncActiveTradesCount(count: number) {
  activeTradesCount = count;
  console.log(`[EXECUTOR] Synced active trades count: ${activeTradesCount}`);
}

function logEntryDetails(signal: Signal) {
  // Approximate Distance from High/Low
  // If we don't have exact High/Low, we can use bbPos which roughly indicates placement between bands.
  // We'll log the requested metrics precisely.
  
  const bbPos = signal.indicators?.bb_pos ?? 0.5; // Default to middle if undefined
  const distanceHigh = ((1 - bbPos) * 100).toFixed(2);
  const distanceLow = (bbPos * 100).toFixed(2);

  console.log(`
    === ENTRY EXECUTED ===
    Strategy: ${signal.strategy_name || 'Legacy Engine'}
    Symbol: ${signal.symbol} | Type: ${signal.type}
    Leverage: ${signal.leverage || 'Default'}x
    Signal Score: ${signal.score}
    24h Change: ${signal.indicators?.candle_pct?.toFixed(2) || 'N/A'}%
    Entry Price: ${signal.price}
    Est. Distance from High (BB Top): ${distanceHigh}%
    Est. Distance from Low (BB Bot): ${distanceLow}%
    Volume Multiplier: ${signal.indicators?.vol_mult?.toFixed(2) || 'N/A'}x
    RSI: ${signal.indicators?.rsi?.toFixed(2) || 'N/A'}
    VCI: ${signal.vci?.toFixed(2) || 'N/A'}
    Price-Vol Corr: ${signal.indicators?.price_vol_corr?.toFixed(2) || 'N/A'}
    Hard Stop Trigger: ${signal.risk?.stop_loss || 'Dynamic'}
    Target TPs: [${signal.risk?.tp1 || 'Dynamic'}, ${signal.risk?.tp2 || 'Dynamic'}]
    ${signal.risk?.dca_target ? `⚠️ DCA Enabled at: ${signal.risk.dca_target}` : ''}
    ====================
  `);
}

export async function executeSignal(signal: Signal, klines?: Kline[]): Promise<Signal[]> {
  await checkReset();
  const executedSignals: Signal[] = [];

  // 1. Technical/Risk Filters (The "Math")
  const entryQuality = signal.entryQuality || 0;
  if (entryQuality < TRADING_CONFIG.minEntryQuality) return [];
  if (signal.type === 'LONG' && !TRADING_CONFIG.allowLongs) return [];
  if (!canOpenNewTrade()) return [];

  // 2. AI Audit Guardrail (Optional but enabled)
  if (klines && klines.length > 0) {
    console.log(`[AI AUDIT] Auditing ${signal.symbol} before execution...`);
    const audit = await auditSignal(signal, klines);
    
    // Store audit in signal for visibility
    signal.aiAudit = {
      decision: audit.decision,
      reasoning: audit.reasoning,
      confidence: audit.confidence
    };

    if (audit.decision === 'ABORT') {
      console.log(`[AI AUDIT] 🛑 ABORT decision for ${signal.symbol}: ${audit.reasoning}`);
      return [];
    }
    
    if (audit.decision === 'CAUTION') {
      console.log(`[AI AUDIT] ⚠️ CAUTION for ${signal.symbol}: ${audit.reasoning}. Reducing risk 50%.`);
      signal.positionSize = (signal.positionSize || 1.0) * 0.5;
    } else {
      console.log(`[AI AUDIT] ✅ PROCEED for ${signal.symbol}: ${audit.reasoning} (${audit.confidence}% confidence)`);
    }
  }

  // 🛑 Kill switch
  if (TRADING_CONFIG.killSwitch.enabled &&
      dailyLoss >= TRADING_CONFIG.killSwitch.maxDailyLoss) {
    console.log("🛑 Trading stopped");
    return [];
  }

  // ⚠️ IMPORTANT SAFETY RULE
  const liveEnabled = TRADING_CONFIG.liveEnabled;

  // ⚠️ Slippage Filter Pattern
  // This calculates historical avg. slippage, if it exceeds threshold we reject the trade.
  // Assuming tracking logic would be calculated here.
  let avgSlippage = 0; // Replace with getAvgSlippageForAsset(signal.symbol)
  if (avgSlippage > 0.5) {
     console.warn(`[FILTER] Skipping ${signal.symbol} due to excessive historical slippage (${avgSlippage}%)`);
     return [];
  }

  // 🎯 EXECUTION MODES
  const isIsolatedMode = 
    signal.strategy_name === 'Pump Rejection' || 
    signal.strategy_name?.includes('Alpha Radar') || 
    signal.strategy_name === 'ALPHA MEAN';
  
  if (TRADING_CONFIG.mode === 'paper' || isIsolatedMode) {
    if (isIsolatedMode && TRADING_CONFIG.mode === 'live') {
      console.log(`[STRATEGY OVERRIDE] Strategy "${signal.strategy_name}" is currently locked to PAPER TRADING ONLY.`);
    }
    executedSignals.push(simulateTrade(signal));
  } else if (TRADING_CONFIG.mode === 'live') {
    if (liveEnabled) {
      const liveSig = await executeLiveTrade(signal);
      executedSignals.push(liveSig);
    } else {
      console.warn("[EXECUTOR] Live mode selected but liveEnabled is false. Falling back to Paper.");
      executedSignals.push(simulateTrade(signal));
    }
  }

  if (executedSignals.length > 0) {
    activeTradesCount += executedSignals.length;
    executedSignals.forEach(logEntryDetails);
  }

  return executedSignals;
}

export async function updateDailyLoss(lossAmount: number) {
  dailyLoss += lossAmount;
  await saveDailyStats(dailyLoss, lastResetDate);
}

export function decrementActiveTrades() {
  if (activeTradesCount > 0) activeTradesCount--;
}
