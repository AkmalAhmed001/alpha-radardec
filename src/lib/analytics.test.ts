import test from 'node:test';
import assert from 'node:assert/strict';
import { getPerformanceStats, analyzeScoreTiers, analyzeDrawdown } from './analytics';
import type { Signal } from '../types';

function makeClosedSignal(index: number, outcome: 'TP' | 'SL' | 'EXPIRED' | 'MANUAL', finalPnl: number): Signal {
  return {
    id: `sig-${index}`,
    symbol: `COIN${index % 10}USDT`,
    type: index % 2 === 0 ? 'LONG' : 'SHORT',
    price: 100,
    score: index % 3 === 0 ? 92 : 82,
    entryQuality: 85,
    vci: 4.5,
    timestamp: 1_700_000_000_000 + index * 60_000,
    opened_at: 1_700_000_000_000 + index * 60_000,
    closed_at: 1_700_000_000_000 + index * 60_000 + 300_000,
    mode: 'PAPER',
    outcome,
    final_pnl: finalPnl,
    indicators: {
      rsi: 50,
      stoch_rsi: 50,
      adx: 25,
      rvol: 1.5,
      atr: 1,
      candle_pct: 1,
      vwap: 99,
      ema20: 99,
      ema50: 98,
    },
    risk: {
      stop_loss: 95,
      tp1: 105,
      tp2: 110,
      tp3: 115,
      risk_pct: 5,
      rr1: 1,
      rr2: 2,
      rr3: 3,
      trailing_stop: false,
      be_moved: false,
      strategy_type: 'ATR Adaptive',
    },
  };
}

test('getPerformanceStats counts all closed trades beyond 50 across TP, SL, EXPIRED, and MANUAL', () => {
  const trades: Signal[] = [];
  for (let i = 0; i < 60; i++) trades.push(makeClosedSignal(i, 'TP', 2.5));
  for (let i = 60; i < 90; i++) trades.push(makeClosedSignal(i, 'SL', -1.5));
  for (let i = 90; i < 105; i++) trades.push(makeClosedSignal(i, 'EXPIRED', 0.4));
  for (let i = 105; i < 120; i++) trades.push(makeClosedSignal(i, 'MANUAL', -0.5));

  const stats = getPerformanceStats(trades);
  assert.equal(stats.total, 120);
  assert.equal(stats.winRate, 50); // 60 TP wins out of 120 closed trades
  // grossProfit = 60*2.5 + 15*0.4 = 150 + 6 = 156
  // grossLoss = |30*-1.5 + 15*-0.5| = 45 + 7.5 = 52.5
  assert.ok(Math.abs(stats.totalProfit - 103.5) < 1e-9);
  assert.ok(Math.abs(stats.profitFactor - 156 / 52.5) < 1e-9);
  assert.ok(Math.abs(stats.avgWin - 156 / 75) < 1e-9);
  assert.ok(Math.abs(stats.avgLoss - -52.5 / 45) < 1e-9);
});

test('analyzeScoreTiers and analyzeDrawdown aggregate full >50 trade history consistently', () => {
  const trades: Signal[] = [];
  for (let i = 0; i < 90; i++) {
    trades.push(makeClosedSignal(i, i % 3 === 0 ? 'SL' : 'TP', i % 3 === 0 ? -1.0 : 2.0));
  }
  const tiers = analyzeScoreTiers(trades);
  const drawdown = analyzeDrawdown(trades);

  assert.equal((tiers['90+']?.total ?? 0) + (tiers['80-89']?.total ?? 0), 90);
  assert.equal(drawdown.cumulativePnL, 90);
  assert.equal(drawdown.maxConsecutiveLosses, 1);
});
