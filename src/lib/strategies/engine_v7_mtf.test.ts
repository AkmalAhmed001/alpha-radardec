import { describe, expect, it } from 'vitest';
import { calculateRSI } from '../indicators';
import { evaluateAlphaRadarV7, V7_CONFIG } from './engine_v7_mtf';
import { evaluateSqueezeBreakout } from './engine_squeeze_breakout';
import { evaluateFundingSqueeze } from './engine_funding';
import { optimizeTpSlLevels } from '../risk/tp_sl_optimizer';
import {
  simulateTrade,
  evaluateAndAdvancePaperTrade,
  closePaperTradeManually,
} from '../paper';
import type { Kline, Signal, Ticker } from '../../types';

function flatCandles(count: number, intervalMs = 15 * 60_000): Kline[] {
  return Array.from({ length: count }, (_, index) => ({
    time: Date.UTC(2026, 9, 28) + index * intervalMs,
    open: 100, high: 100, low: 100, close: 100, volume: 1000
  }));
}

function uptrendCandles(count: number, intervalMs: number): Kline[] {
  return Array.from({ length: count }, (_, index) => {
    // Rising swing highs/lows with the latest bars recovering from a local low.
    const cycle = Math.floor(index / 11);
    const phase = index % 11;
    const swing = phase <= 5 ? phase * 0.2 : (10 - phase) * 0.2;
    const close = 100 + cycle * 1.5 + swing;
    return {
      time: Date.UTC(2026, 9, 28) + index * intervalMs,
      open: close - 0.03,
      high: close + 0.2,
      low: close - 0.2,
      close,
      volume: 1000
    };
  });
}

function longPullbackCandles(): Kline[] {
  const count = 200;
  const closes = Array.from({ length: count }, (_, index) =>
    100 + index * 0.1 + Math.sin(index * 0.24) * 0.15
  );
  // An oversold pullback followed by a short rebound. The latest candle
  // remains below the session VWAP while momentum begins turning up.
  const offsets = [-2, -4.3, -6.6, -8.9, -11.2, -13.5, -15.8, -18.1, -17.2, -16.3, -15.4, -14.5, -13.6, -12.7];
  for (let i = 0; i < offsets.length; i++) closes[count - offsets.length + i] += offsets[i];
  return closes.map((close, index) => ({
    time: Date.UTC(2026, 9, 29, 23, 45) - (count - index - 1) * 15 * 60_000,
    open: close - 0.05,
    high: close + 0.2,
    low: close - 0.2,
    close,
    volume: index === count - 1 ? 5000 : 1000
  }));
}

function squeezeLongBreakoutCandles(): Kline[] {
  const count = 200;
  const start = Date.UTC(2026, 9, 29, 23, 45) - (count - 1) * 15 * 60_000;
  return Array.from({ length: count }, (_, i) => {
    const t = start + i * 15 * 60_000;
    if (i < count - 20) {
      // Earlier higher volatility swings so median Bollinger bandwidth is wide
      const close = 100 + Math.sin(i * 0.45) * 3.0;
      return { time: t, open: close - 0.2, high: close + 0.8, low: close - 0.8, close, volume: 1000 };
    }
    if (i < count - 1) {
      // Tight consolidation (Bollinger squeeze)
      const close = 100.5 + Math.sin(i * 0.5) * 0.08;
      return { time: t, open: close - 0.02, high: close + 0.12, low: close - 0.12, close, volume: 800 };
    }
    // Expansion breakout bar with high RVOL20
    return { time: t, open: 100.6, high: 102.6, low: 100.5, close: 102.4, volume: 4200 };
  });
}

const liquidTicker: Ticker = {
  symbol: 'TESTUSDT',
  price: 100,
  priceChangePercent: 999,
  quoteVolume: 10_000_000,
  volume: 100_000
};

describe('Alpha Radar V7.0 scanner safeguards', () => {
  it('calculates neutral RSI for a flat market', () => {
    const rsi = calculateRSI(Array(20).fill(100), 14);
    expect(rsi.slice(0, 14).every(Number.isNaN)).toBe(true);
    expect(rsi.slice(14).every(value => value === 50)).toBe(true);
  });

  it('applies the newest price change in Wilder RSI smoothing', () => {
    const closes = [...Array(15).fill(100), 101];
    const rsi = calculateRSI(closes, 14);
    expect(rsi[14]).toBe(50);
    expect(rsi[15]).toBe(100);
  });

  it('requires at least 200 candles on every required timeframe', () => {
    const tooShort = flatCandles(199);
    const full = flatCandles(200);
    const result = evaluateAlphaRadarV7('TESTUSDT', tooShort, full, full);
    expect(result.status).toBe('INSUFFICIENT_DATA');
    expect(result.signal).toBeNull();
    expect(V7_CONFIG.requiredCandles).toBe(200);
  });

  it('rejects flat markets with invalid/zero ATR data', () => {
    const flat = flatCandles(200);
    const result = evaluateAlphaRadarV7('FLATUSDT', flat, flat, flat);
    expect(result.signal).toBeNull();
    expect(result.status).toBe('INVALID_DATA');
  });

  it('uses quote volume for liquidity, not the 24h price-change percentage', () => {
    const series = uptrendCandles(200, 15 * 60_000);
    const tooIlliquid = { ...liquidTicker, quoteVolume: 4_999_999, priceChangePercent: -999 };
    const result = evaluateAlphaRadarV7('TESTUSDT', series, series, series, tooIlliquid);
    expect(result.status).toBe('LOW_LIQUIDITY');
    expect(result.reason).toContain('quote volume');
  });

  it('generates a V7.0 scanner signal from a qualifying multi-timeframe pullback and calculates directional risk levels', () => {
    const entry = longPullbackCandles();
    const confirmation = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);
    const result = evaluateAlphaRadarV7('TESTUSDT', entry, confirmation, macro, liquidTicker);

    expect(result.status, result.reason).toBe('SIGNAL');
    expect(result.signal).not.toBeNull();
    expect(result.side).toBe('LONG');

    const signal = result.signal!;
    expect(signal.risk.stop_loss).toBeLessThan(signal.price);
    expect(signal.risk.tp1).toBeGreaterThan(signal.price);
    expect(signal.risk.tp2).toBeGreaterThan(signal.risk.tp1);
    expect(signal.risk.tp3).toBeGreaterThan(signal.risk.tp2);
    expect((signal as any).timeframes).toEqual({ entry: '15m', confirmation: '1h', macro: '4h' });
    expect((signal as any).breakoutConfirmed).toBeDefined();
  });
});

describe('Alpha Radar Squeeze Breakout entry strategy', () => {
  it('rejects flat markets with zero ATR', () => {
    const flat = flatCandles(200);
    const result = evaluateSqueezeBreakout('FLATUSDT', flat, flat, flat, liquidTicker);
    expect(result.signal).toBeNull();
    expect(result.status).toBe('INVALID_DATA');
  });

  it('triggers a LONG breakout signal from Bollinger compression with aligned MTF trend', () => {
    const entry = squeezeLongBreakoutCandles();
    const confirmation = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);
    const result = evaluateSqueezeBreakout('SQZUSDT', entry, confirmation, macro, liquidTicker);

    expect(result.status, result.reason).toBe('SIGNAL');
    expect(result.side).toBe('LONG');
    expect(result.signal).not.toBeNull();
    expect(result.signal!.strategy).toBe('squeeze-breakout-v1');
    expect(result.signal!.risk.stop_loss).toBeLessThan(result.signal!.price);
    expect(result.signal!.risk.tp1).toBeGreaterThan(result.signal!.price);
    expect(result.signal!.risk.tp2).toBeGreaterThan(result.signal!.risk.tp1);
    expect(result.signal!.risk.tp3!).toBeGreaterThan(result.signal!.risk.tp2);
  });
});

describe('Dynamic paper trade lifecycle & record tracking', () => {
  const baseSignal: Signal = {
    id: 'SIG-1',
    symbol: 'BTCUSDT',
    type: 'LONG',
    strategy: 'v7-mtf',
    strategy_name: 'V7.0 MTF',
    phase: 'EARLY',
    score: 92,
    price: 100,
    timestamp: 1_700_000_000_000,
    indicators: {
      rsi: 42,
      stoch_rsi: 30,
      bb_pos: 0.4,
      vwap_dist: -0.5,
      vol_mult: 1.8,
      candle_pct: 1.2,
      atr: 1.0,
    },
    risk: {
      stop_loss: 97,
      tp1: 102,
      tp2: 105,
      tp3: 108,
    },
    reason: 'Test signal',
    risk_ok: true,
  };

  it('promotes TP1 to breakeven+ trailing SL and closes profitably on trailing pullback', () => {
    const t0 = baseSignal.timestamp;
    const opened = simulateTrade(baseSignal, t0);
    expect(opened.positionSize).toBe(1.0);
    expect(opened.score_size_multiplier).toBe(1.5);
    expect(simulateTrade(baseSignal, t0, { positionSizeMode: 'SCORE' }).positionSize).toBe(1.5);
    expect(opened.risk?.initial_stop_loss).toBe(97);
    expect(opened.lifecycle?.status).toBe('OPEN');

    // Hit TP1 at 102.5 -> should promote to TP1 & lock breakeven+, NOT close
    const atTp1 = evaluateAndAdvancePaperTrade(opened, 102.5, t0 + 60_000);
    expect(atTp1.status).toBe('OPEN');
    expect(atTp1.changed).toBe(true);
    expect(atTp1.trade.lifecycle?.status).toBe('TP1');
    expect(atTp1.trade.risk?.breakeven_set).toBe(true);
    expect(atTp1.trade.risk!.stop_loss).toBeGreaterThan(100);

    // Pull back to the tightened stop -> should close as TP / TRAILING_TP
    const stopPrice = atTp1.trade.risk!.stop_loss;
    const closed = evaluateAndAdvancePaperTrade(atTp1.trade, stopPrice - 0.01, t0 + 120_000);
    expect(closed.status).toBe('CLOSED');
    expect(closed.outcome).toBe('TP');
    expect(closed.exitReason).toBe('TRAILING_TP');
    expect(closed.pnlPct!).toBeGreaterThan(0);
    expect(closed.trade.peak_pnl!).toBeGreaterThanOrEqual(2.5);
  });

  it('closes at TP3 target when full runner completes', () => {
    const t0 = baseSignal.timestamp;
    const opened = simulateTrade(baseSignal, t0);
    const atTp3 = evaluateAndAdvancePaperTrade(opened, 108.4, t0 + 300_000);
    expect(atTp3.status).toBe('CLOSED');
    expect(atTp3.outcome).toBe('TP');
    expect(atTp3.exitReason).toBe('TP3_TARGET');
    expect(atTp3.exitPrice).toBe(108);
  });

  it('expires open trades once time-stop elapses and supports manual paper close', () => {
    const t0 = baseSignal.timestamp;
    const opened = simulateTrade(
      { ...baseSignal, risk: { ...baseSignal.risk!, time_stop_ms: 60 * 60_000 } },
      t0
    );
    const expired = evaluateAndAdvancePaperTrade(opened, 100.8, t0 + 61 * 60_000);
    expect(expired.status).toBe('CLOSED');
    expect(expired.outcome).toBe('EXPIRED');
    expect(expired.exitReason).toBe('TIME_STOP');

    const manual = closePaperTradeManually(opened, 101.2, t0 + 120_000);
    expect(manual.trade.outcome).toBe('MANUAL');
    expect(manual.trade.exit_reason).toBe('MANUAL_CLOSE');
    expect(manual.pnlPct).toBeCloseTo(1.2, 4);
  });
});

describe('Optimized multi-factor Funding Squeeze strategy', () => {
  it('qualifies a high-conviction LONG short squeeze when basis, OI velocity, settlement timing, and MTF align', () => {
    const entry = longPullbackCandles();
    const confirmation = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);

    const res = evaluateFundingSqueeze('FUNDUSDT', entry, liquidTicker, -0.0008, -0.0006, {
      klines1h: confirmation,
      klines4h: macro,
      basisPct: -0.06,
      minutesToSettlement: 45,
      oiVelocity: 0.045,
      preset: 'strict_sniper',
    });

    expect(res.status, res.reason).toBe('SIGNAL');
    expect(res.gateStage).toBe('QUALIFIED');
    expect(res.side).toBe('LONG');
    expect(res.signal).not.toBeNull();
    expect(res.signal!.score).toBeGreaterThanOrEqual(72);
    expect(res.signal!.indicators.basis_pct).toBe(-0.06);
    expect(res.signal!.indicators.oi_velocity).toBe(0.045);
    expect(res.signal!.indicators.settlement_mins).toBe(45);
    expect(res.signal!.reason).not.toContain('RSI=');
  });

  it('blocks signals failing Mark-Index basis alignment or Open Interest crowding gates', () => {
    const entry = longPullbackCandles();
    const confirmation = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);

    const badBasis = evaluateFundingSqueeze('FUNDUSDT', entry, liquidTicker, -0.0008, -0.0006, {
      klines1h: confirmation,
      klines4h: macro,
      basisPct: 0.04, // positive basis mismatches short-squeeze LONG
      minutesToSettlement: 45,
      oiVelocity: 0.045,
      preset: 'strict_sniper',
    });
    expect(badBasis.status).toBe('NO_SIGNAL');
    expect(badBasis.gateStage).toBe('BASIS_MISMATCH');

    const badOi = evaluateFundingSqueeze('FUNDUSDT', entry, liquidTicker, -0.0008, -0.0006, {
      klines1h: confirmation,
      klines4h: macro,
      basisPct: -0.06,
      minutesToSettlement: 45,
      oiVelocity: -0.03, // OI unwinding
      preset: 'strict_sniper',
    });
    expect(badOi.status).toBe('NO_SIGNAL');
    expect(badOi.gateStage).toBe('OI_CROWDING');
  });

  it('enforces settlement countdown window in Pre-Settlement Burst preset and blocks runaway 4h trends', () => {
    const entry = longPullbackCandles();
    const confirmation = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);

    const outsideWindow = evaluateFundingSqueeze('FUNDUSDT', entry, liquidTicker, -0.0008, -0.0006, {
      klines1h: confirmation,
      klines4h: macro,
      basisPct: -0.06,
      minutesToSettlement: 240,
      oiVelocity: 0.03,
      preset: 'pre_settlement',
    });
    expect(outsideWindow.status).toBe('NO_SIGNAL');
    expect(outsideWindow.gateStage).toBe('SETTLEMENT_WINDOW');

    // Runaway 4h downtrend + 1h bearish acceleration should block LONG squeeze
    const fallingMacro: Kline[] = Array.from({ length: 200 }, (_, i) => {
      const close = 300 - i * 1.1;
      return {
        time: Date.UTC(2026, 9, 28) + i * 4 * 60 * 60_000,
        open: close + 0.4,
        high: close + 0.6,
        low: close - 0.6,
        close,
        volume: 1500,
      };
    });
    const falling1h: Kline[] = Array.from({ length: 200 }, (_, i) => {
      const close = 200 - i * 0.7;
      return {
        time: Date.UTC(2026, 9, 28) + i * 60 * 60_000,
        open: close + 0.3,
        high: close + 0.5,
        low: close - 0.5,
        close,
        volume: 1500,
      };
    });

    const mtfBlocked = evaluateFundingSqueeze('FUNDUSDT', entry, liquidTicker, -0.0009, -0.0007, {
      klines1h: falling1h,
      klines4h: fallingMacro,
      basisPct: -0.08,
      minutesToSettlement: 30,
      oiVelocity: 0.05,
      preset: 'strict_sniper',
    });
    expect(mtfBlocked.status).toBe('NO_SIGNAL');
    expect(mtfBlocked.gateStage).toBe('MTF_REGIME');
  });
});

describe('TP/SL structure and volatility optimizer', () => {
  it('clamps ultra-tight ATR stops to the noise floor and preserves monotonic R-multiple targets', () => {
    const flatish = flatCandles(50);
    const res = optimizeTpSlLevels({
      side: 'LONG',
      entryPrice: 100,
      atr: 0.05, // 0.05% ATR -> 2x ATR = 0.1%, well below 0.8% floor
      klines15m: flatish,
      baseSlAtrMult: 2.0,
      tp1AtrMult: 2.5,
      tp2AtrMult: 4.0,
      tp3AtrMult: 6.0,
      minSlPct: 0.008,
      maxSlPct: 0.08,
      minTp1R: 1.25,
      minTp2R: 2.2,
      minTp3R: 3.4,
    });

    expect(res.sl_source).toBe('GUARDRAIL_CLAMPED');
    expect(res.risk_pct).toBeCloseTo(0.8, 3);
    expect(res.stop_loss).toBeCloseTo(99.2, 3);
    expect(res.rr1).toBeGreaterThanOrEqual(1.25);
    expect(res.rr2).toBeGreaterThanOrEqual(2.2);
    expect(res.rr3).toBeGreaterThanOrEqual(3.4);
    expect(res.tp1).toBeGreaterThan(100);
    expect(res.tp2).toBeGreaterThan(res.tp1);
    expect(res.tp3).toBeGreaterThan(res.tp2);
  });

  it('caps extreme ATR stops at maxSlPct and maintains SHORT directional ordering', () => {
    const flatish = flatCandles(50);
    const res = optimizeTpSlLevels({
      side: 'SHORT',
      entryPrice: 100,
      atr: 10, // 2x ATR = 20% -> capped at 8%
      klines15m: flatish,
      baseSlAtrMult: 2.0,
      tp1AtrMult: 2.5,
      tp2AtrMult: 4.0,
      tp3AtrMult: 6.0,
      minSlPct: 0.008,
      maxSlPct: 0.08,
      minTp1R: 1.25,
      minTp2R: 2.2,
      minTp3R: 3.4,
    });

    expect(res.sl_source).toBe('GUARDRAIL_CLAMPED');
    expect(res.risk_pct).toBeCloseTo(8.0, 3);
    expect(res.stop_loss).toBeCloseTo(108, 3);
    expect(res.tp1).toBeLessThan(100);
    expect(res.tp2).toBeLessThan(res.tp1);
    expect(res.tp3).toBeLessThan(res.tp2);
    expect(res.rr1).toBeGreaterThanOrEqual(1.25);
    expect(res.rr2).toBeGreaterThanOrEqual(2.2);
    expect(res.rr3).toBeGreaterThanOrEqual(3.4);
  });

  it('places SL beyond protective swing structure and snaps TP2 ahead of nearby swing liquidity', () => {
    const count = 40;
    const start = Date.UTC(2026, 9, 28);
    const klines: Kline[] = Array.from({ length: count }, (_, i) => {
      let high = 100.5;
      let low = 99.5;
      let close = 100.0;
      if (i === 18) {
        // Swing low at 98.2 -> with atr=1.0 and 0.25*atr buffer, SL sits at 97.95 (dist 2.05 within [1.4, 2.9])
        low = 98.2;
        close = 99.0;
      }
      if (i === 28) {
        // Swing high at 105.0 -> magnet 105 * 0.9985 = 104.8425 (dist 4.8425)
        high = 105.0;
        close = 104.0;
      }
      return {
        time: start + i * 15 * 60_000,
        open: close - 0.1,
        high,
        low,
        close,
        volume: 1000,
      };
    });

    const res = optimizeTpSlLevels({
      side: 'LONG',
      entryPrice: 100,
      atr: 1.0,
      klines15m: klines,
      baseSlAtrMult: 2.0,
      tp1AtrMult: 2.5,
      tp2AtrMult: 4.8,
      tp3AtrMult: 7.0,
    });

    expect(res.sl_source).toBe('STRUCTURE_SWING');
    expect(res.stop_loss).toBeCloseTo(97.95, 2);
    expect(res.tp_source).toBe('LIQUIDITY_SNAPPED');
    expect(res.tp2).toBeLessThan(105.0);
    expect(res.tp2).toBeGreaterThan(res.tp1);
    expect(res.tp3).toBeGreaterThan(res.tp2);
  });

  it('ignores wrong-side vwapTarget and populates optimizer R:R metadata across active strategies', () => {
    const entry = longPullbackCandles();
    const confirmation = uptrendCandles(200, 60 * 60_000);
    const macro = uptrendCandles(200, 4 * 60 * 60_000);

    // Wrong-side mean target (above SHORT entry) must be ignored in favor of >= minTp1R
    const pumpParams = optimizeTpSlLevels({
      side: 'SHORT',
      entryPrice: 120,
      atr: 3.0,
      klines15m: entry,
      baseSlAtrMult: 2.5,
      tp1AtrMult: 2.5,
      tp2AtrMult: 4.0,
      tp3AtrMult: 5.8,
      minSlPct: 0.01,
      maxSlPct: 0.08,
      minTp1R: 1.15,
      minTp2R: 2.0,
      minTp3R: 3.1,
      vwapTarget: 126, // wrong side for SHORT
    });
    expect(pumpParams.stop_loss).toBeGreaterThan(120);
    expect(pumpParams.tp1).toBeLessThan(120);
    expect(pumpParams.tp2).toBeLessThan(pumpParams.tp1);
    expect(pumpParams.tp3).toBeLessThan(pumpParams.tp2);
    expect(pumpParams.rr1).toBeGreaterThanOrEqual(1.15);

    const v7 = evaluateAlphaRadarV7('V7OPTUSDT', entry, confirmation, macro, liquidTicker);
    expect(v7.signal).not.toBeNull();
    expect(v7.signal!.risk.risk_pct).toBeGreaterThanOrEqual(0.8);
    expect(v7.signal!.risk.rr1).toBeGreaterThanOrEqual(1.25);
    expect(v7.signal!.risk.rr2).toBeGreaterThan(v7.signal!.risk.rr1!);
    expect(v7.signal!.risk.rr3).toBeGreaterThan(v7.signal!.risk.rr2!);
    expect(v7.signal!.risk.sl_source).toBeDefined();
    expect(v7.signal!.risk.tp_source).toBeDefined();

    const fund = evaluateFundingSqueeze('FUNDOPTUSDT', entry, liquidTicker, -0.0008, -0.0006, {
      klines1h: confirmation,
      klines4h: macro,
      basisPct: -0.06,
      minutesToSettlement: 45,
      oiVelocity: 0.045,
      preset: 'strict_sniper',
    });
    expect(fund.signal).not.toBeNull();
    expect(fund.signal!.risk.risk_pct).toBeGreaterThanOrEqual(0.9);
    expect(fund.signal!.risk.rr1).toBeGreaterThanOrEqual(1.2);
    expect(fund.signal!.risk.rr3).toBeGreaterThan(fund.signal!.risk.rr2!);
  });
});
