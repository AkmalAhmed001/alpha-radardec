import test from 'node:test';
import assert from 'node:assert/strict';
import { Signal } from '../../types';
import { evaluateAndAdvancePaperTrade, simulateTrade } from '../paper';
import { buildChartPriceLines, getRiskDisplaySummary } from './risk_display';

function makeShortRunnerSignal(): Signal {
  return {
    id: 'SHORTTEST-1',
    symbol: 'TESTUSDT',
    type: 'SHORT',
    strategy_name: 'Alpha Radar V7.0',
    phase: 'scanner',
    score: 88,
    price: 0.2942,
    timestamp: 1_700_000_000_000,
    indicators: {
      rsi: 68,
      stoch_rsi: 80,
      bb_pos: 0.9,
      vwap_dist: 2.1,
      vol_mult: 2.4,
      candle_pct: 5.2,
      atr: 0.005,
    },
    risk: {
      stop_loss: 0.2669, // Trailing profit-lock stop between TP2 and TP3
      initial_stop_loss: 0.306, // Original SL (+4.02% above SHORT entry)
      trailing_stop: 0.2669,
      breakeven_set: true,
      tp1: 0.2766,
      tp2: 0.2689,
      tp3: 0.2564,
      risk_pct: 4.02,
      rr1: 1.49,
      rr2: 2.14,
      rr3: 3.2,
    },
    lifecycle: {
      status: 'TP2',
      tp1_hit_at: 1_700_000_600_000,
      tp2_hit_at: 1_700_001_200_000,
    },
    reason: 'Test SHORT runner',
    risk_ok: true,
  };
}

test('separates initial SL above SHORT entry from profit-locking trailing SL between TP2 and TP3', () => {
  const signal = makeShortRunnerSignal();
  const summary = getRiskDisplaySummary(signal);
  assert.ok(summary);
  assert.equal(summary.hasTrailed, true);
  assert.equal(summary.isInitialSlValid, true);
  assert.equal(summary.initialStopLoss, 0.306);
  assert.equal(summary.activeStopLoss, 0.2669);
  assert.ok(summary.activeStopPnlPct > 9, 'trailing SL should report positive locked profit %');
  assert.equal(summary.activeStopMode, 'TRAILING_PROFIT');

  const lines = buildChartPriceLines(signal);
  const initSlLine = lines.find((l) => l.title === 'INIT SL');
  const trailSlLine = lines.find((l) => l.title === 'TRAIL SL');
  const redSlLine = lines.find((l) => l.title === 'SL');

  assert.equal(redSlLine, undefined, 'trailed trade must not show red SL between TPs');
  assert.ok(initSlLine);
  assert.equal(initSlLine.color, '#ef4444');
  assert.ok(initSlLine.price > signal.price, 'INIT SL for SHORT stays above entry');
  assert.ok(trailSlLine);
  assert.equal(trailSlLine.color, '#f59e0b');
  assert.equal(trailSlLine.price, 0.2669);
});

test('wider trailing stop lets winners survive normal 1.1x ATR pullbacks after TP2 and reach TP3', () => {
  const t0 = 1_700_000_000_000;
  const freshShort: Signal = {
    id: 'RUNNER-SHORT-1',
    symbol: 'RUNUSDT',
    type: 'SHORT',
    strategy_name: 'Alpha Radar V7.0',
    phase: 'scanner',
    score: 90,
    price: 0.2942,
    timestamp: t0,
    indicators: {
      rsi: 70,
      stoch_rsi: 80,
      bb_pos: 0.9,
      vwap_dist: 2.0,
      vol_mult: 2.2,
      candle_pct: 4.0,
      atr: 0.005,
    },
    risk: {
      stop_loss: 0.306,
      tp1: 0.2766,
      tp2: 0.2689,
      tp3: 0.2564,
      risk_pct: 4.02,
    },
    reason: 'Runner test',
    risk_ok: true,
  };

  const opened = simulateTrade(freshShort, t0);
  const atTp2 = evaluateAndAdvancePaperTrade(opened, 0.265, t0 + 60_000);
  assert.equal(atTp2.status, 'OPEN');
  assert.equal(atTp2.trade.lifecycle?.status, 'TP2');
  // Stop must be locked at least at TP1 (0.2766) and not choked tighter than 1.4x ATR above 0.265
  assert.ok(atTp2.trade.risk!.stop_loss <= 0.2766);
  assert.ok(atTp2.trade.risk!.stop_loss >= 0.272, 'TP2 runner stop leaves structural breathing room');

  // Normal 1.1x ATR bounce to 0.2705 (which previously stopped out at 0.2669!) stays OPEN
  const pullback = evaluateAndAdvancePaperTrade(atTp2.trade, 0.2705, t0 + 120_000);
  assert.equal(pullback.status, 'OPEN');

  // Continuation hits TP3 at 0.2564
  const atTp3 = evaluateAndAdvancePaperTrade(pullback.trade, 0.256, t0 + 180_000);
  assert.equal(atTp3.status, 'CLOSED');
  assert.equal(atTp3.exitReason, 'TP3_TARGET');
  assert.equal(atTp3.exitPrice, 0.2564);
});
