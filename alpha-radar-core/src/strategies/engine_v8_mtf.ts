/**
 * Strategy V8: Multi-Timeframe Direction & Statistical Math
 * Enhanced with Regime Detection V2
 * 
 * TIMEFRAME HIERARCHY:
 * 1. 24h (Daily)  -> Major Trend Bias (The "River")
 * 2. 4h           -> Momentum Confirmation + Regime Detection (The "Current")
 * 3. 1h           -> Structural Value (VWAP Position)
 * 4. 15m          -> Precision Entry Trigger (The "Splash")
 * 
 * MATH GATES:
 * - Z-Score Normalization for overextended moves
 * - Linear Regression Slope for trend strength
 * - Volatility-Adjusted Stops (ATR)
 * - Regime-Adaptive Parameters (dynamic thresholds based on market state)
 */

import { Kline, Signal } from '../../types';
import { calculateEMA, calculateRSI, calculateATR, calculateVWAP, calculateZScore } from '../indicators';
import { 
  detectMarketRegime, 
  detectMTFRegimeConfluence,
  getAdaptiveParams,
  isDirectionAllowed,
  getPositionSizeMultiplier,
  calculateDynamicStopLoss,
  calculateDynamicTakeProfit,
  MarketRegime
} from './regime_v2';

export interface StrategySignal {
  symbol: string;
  type: 'BUY' | 'SELL';
  entry: number;
  stopLoss: number;
  takeProfit: number;
  confidence: number;
  strategy: string;
  timeframe: string;
  reason: string;
  regime?: MarketRegime;
  confluenceScore?: number;
  positionSizeMultiplier?: number;
}

export interface V8Config {
  lookbackPeriods: {
    daily: number;   // 24h data points needed
    fourH: number;   // 4h data points needed
    oneH: number;    // 1h data points needed
    fifteenM: number;// 15m data points needed
  };
  thresholds: {
    dailyTrendEMA: number; // EMA period for daily trend
    rsiMomentumMin: number; // Min RSI on 4h for longs
    rsiMomentumMax: number; // Max RSI on 4h for shorts
    entryZScore: number;   // Std devs away from mean for entry
    stopLossATRMult: number;
    takeProfitRR: number;
  };
  useRegimeAdaptive: boolean; // Enable regime-adaptive parameters
  useMTFConfluence: boolean;  // Enable multi-timeframe regime confluence
}

export interface RegimeData {
  state: 'TRENDING_UP' | 'TRENDING_DOWN' | 'RANGING_LOW_VOL' | 'RANGING_HIGH_VOL';
  adx: number;
  plusDi: number;
  minusDi: number;
  atrRatio: number;
  confidence: number;
}

const DEFAULT_V8_CONFIG: V8Config = {
  lookbackPeriods: {
    daily: 30,    // Need 30 days of history
    fourH: 50,    // ~8 days of 4h candles
    oneH: 100,    // ~4 days of 1h candles
    fifteenM: 50  // ~12 hours of 15m candles
  },
  thresholds: {
    dailyTrendEMA: 50,
    rsiMomentumMin: 45,
    rsiMomentumMax: 55,
    entryZScore: 1.5,
    stopLossATRMult: 2.0,
    takeProfitRR: 2.0
  },
  useRegimeAdaptive: true,  // Enable regime-adaptive parameters by default
  useMTFConfluence: true    // Enable MTF confluence by default
};

export class StrategyV8 {
  private config: V8Config;

  constructor(config: Partial<V8Config> = {}) {
    this.config = { ...DEFAULT_V8_CONFIG, ...config };
  }

  /**
   * Main Analysis Function
   * Requires klines for all 4 timeframes
   * Enhanced with regime detection and adaptive parameters
   */
  analyze(
    symbol: string,
    klines: {
      '1d': Kline[];
      '4h': Kline[];
      '1h': Kline[];
      '15m': Kline[];
    },
    currentPrice: number
  ): StrategySignal | null {
    const { '1d': daily, '4h': h4, '1h': h1, '15m': m15 } = klines;

    // 1. Validate Data Depth
    if (
      daily.length < this.config.lookbackPeriods.daily ||
      h4.length < this.config.lookbackPeriods.fourH ||
      h1.length < this.config.lookbackPeriods.oneH ||
      m15.length < this.config.lookbackPeriods.fifteenM
    ) {
      return null; // Not enough data for reliable MTF analysis
    }

    // --- GATE 0: REGIME DETECTION (4h timeframe) ---
    // Convert Kline to Candle format for regime detection
    const h4Candles: import('../../types').Candle[] = h4.map(k => ({
      timestamp: k.time,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
      volume: k.volume
    }));
    
    const h1Candles: import('../../types').Candle[] = h1.map(k => ({
      timestamp: k.time,
      open: k.open,
      high: k.high,
      low: k.low,
      close: k.close,
      volume: k.volume
    }));

    let regimeData = detectMarketRegime(h4Candles);
    let confluenceScore = 1.0;
    
    // Use MTF confluence if enabled
    if (this.config.useMTFConfluence && h1Candles.length >= 50) {
      const mtfRegime = detectMTFRegimeConfluence(h4Candles, h1Candles);
      regimeData = mtfRegime;
      confluenceScore = mtfRegime.confluenceScore;
    }

    // Skip trading in RANGING_HIGH_VOL regime
    if (regimeData.regime === 'RANGING_HIGH_VOL') {
      return null; // Avoid choppy whipsaw markets
    }

    // Get adaptive parameters based on regime
    const adaptiveParams = this.config.useRegimeAdaptive 
      ? getAdaptiveParams(regimeData.regime, {
          zScoreThreshold: this.config.thresholds.entryZScore,
          stopLossMult: this.config.thresholds.stopLossATRMult,
          takeProfitRR: this.config.thresholds.takeProfitRR,
          rsiOversold: 35,
          rsiOverbought: 65
        })
      : {
          zScoreThreshold: this.config.thresholds.entryZScore,
          stopLossMult: this.config.thresholds.stopLossATRMult,
          takeProfitRR: this.config.thresholds.takeProfitRR,
          rsiOversold: 35,
          rsiOverbought: 65,
          enabled: true
        };

    // Skip if regime disables trading
    if (!adaptiveParams.enabled) {
      return null;
    }

    // --- GATE 1: 24h TREND BIAS (The River) ---
    const dailyCloses = daily.map(c => c.close);
    const dailyEMA = calculateEMA(dailyCloses, this.config.thresholds.dailyTrendEMA);
    const lastDailyClose = daily[daily.length - 1].close;
    
    let trendBias: 'LONG' | 'SHORT' | 'NEUTRAL' = 'NEUTRAL';
    if (lastDailyClose > dailyEMA[dailyEMA.length - 1]) trendBias = 'LONG';
    else if (lastDailyClose < dailyEMA[dailyEMA.length - 1]) trendBias = 'SHORT';

    if (trendBias === 'NEUTRAL') return null; // No clear major trend

    // --- GATE 2: 4h MOMENTUM CONFIRMATION (The Current) ---
    const h4Closes = h4.map(c => c.close);
    const h4RSI = calculateRSI(h4Closes, 14);
    const lastH4RSI = h4RSI[h4RSI.length - 1];

    // Use adaptive RSI thresholds based on regime
    if (trendBias === 'LONG' && lastH4RSI < adaptiveParams.rsiOversold) return null;
    if (trendBias === 'SHORT' && lastH4RSI > adaptiveParams.rsiOverbought) return null;

    // --- GATE 3: 1h STRUCTURE (VWAP Position) ---
    const h1VWAP = calculateVWAP(h1);
    const lastH1VWAP = h1VWAP[h1VWAP.length - 1];

    if (trendBias === 'LONG' && currentPrice < lastH1VWAP) return null; // Buy only above value
    if (trendBias === 'SHORT' && currentPrice > lastH1VWAP) return null; // Sell only below value

    // --- GATE 4: 15m ENTRY TRIGGER (Statistical Mean Reversion) ---
    const m15Closes = m15.map(c => c.close);
    const m15ZScore = calculateZScore(m15Closes, 20); // 20-period lookback
    const lastZScore = m15ZScore[m15ZScore.length - 1];
    
    const m15RSI = calculateRSI(m15Closes, 14);
    const lastM15RSI = m15RSI[m15RSI.length - 1];

    const m15ATR = calculateATR(m15, 14);

    let signalType: 'BUY' | 'SELL' | null = null;

    // LONG SETUP: Trend Up + Pullback on 15m (Negative Z-Score, Oversold RSI)
    if (trendBias === 'LONG') {
      if (lastZScore <= -adaptiveParams.zScoreThreshold && lastM15RSI < adaptiveParams.rsiOversold) {
        signalType = 'BUY';
      }
    }
    
    // SHORT SETUP: Trend Down + Rally on 15m (Positive Z-Score, Overbought RSI)
    if (trendBias === 'SHORT') {
      if (lastZScore >= adaptiveParams.zScoreThreshold && lastM15RSI > adaptiveParams.rsiOverbought) {
        signalType = 'SELL';
      }
    }

    if (!signalType) return null;

    // --- MATH: RISK CALCULATION (Regime-Adjusted) ---
    const entryPrice = currentPrice;
    
    // Calculate dynamic stop loss and take profit based on regime
    const signalDirection: 'LONG' | 'SHORT' = signalType === 'BUY' ? 'LONG' : 'SHORT';
    
    const stopLoss = calculateDynamicStopLoss(
      entryPrice,
      signalDirection,
      m15ATR,
      regimeData.regime,
      this.config.thresholds.stopLossATRMult
    );
    
    const takeProfit = calculateDynamicTakeProfit(
      entryPrice,
      stopLoss,
      signalDirection,
      regimeData.regime,
      this.config.thresholds.takeProfitRR
    );

    // Calculate position size multiplier based on regime quality
    const positionSizeMultiplier = getPositionSizeMultiplier(regimeData.regime, regimeData.confidence);

    // Confidence Score based on Z-Score, momentum, regime clarity, and confluence
    const momentumFactor = trendBias === 'LONG' ? (lastH4RSI - 50) : (50 - lastH4RSI);
    const regimeConfidence = regimeData.confidence * 20;
    const baseConfidence = Math.abs(lastZScore) * 25 + momentumFactor * 0.5;
    const confidence = Math.min(100, Math.max(10, (baseConfidence + regimeConfidence) * confluenceScore));

    return {
      symbol,
      type: signalType,
      entry: entryPrice,
      stopLoss,
      takeProfit,
      confidence: Math.max(10, Math.floor(confidence)),
      strategy: 'V8_MTF_REGIME',
      timeframe: '15m',
      reason: `Regime:${regimeData.regime}(ADX:${regimeData.adx.toFixed(0)}), 24h:${trendBias}, 4h RSI:${lastH4RSI.toFixed(1)}, 15m Z-Score:${lastZScore.toFixed(2)}`,
      regime: regimeData.regime,
      confluenceScore: this.config.useMTFConfluence ? confluenceScore : undefined,
      positionSizeMultiplier: this.config.useRegimeAdaptive ? positionSizeMultiplier : undefined
    };
  }
}

export default new StrategyV8();
