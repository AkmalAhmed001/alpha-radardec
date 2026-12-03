import { GoogleGenAI } from "@google/genai";
import { Signal, Ticker, Kline } from "../types";

/**
 * ALPHA RADAR v6.0 - Gemini AI Integration
 * 
 * Provides high-level reasoning and manual risk auditing for generated signals.
 */

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY || '',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    }
  }
});

const MODEL_PRIMARY = 'gemini-3.5-flash';
const MODEL_BACKUP = 'gemini-3.1-flash-lite';
const MAX_RETRIES = 3;

/**
 * Executes a resilient content generation task with automatic exponential backoff 
 * and automatic model fallback switching on 503/429 errors.
 */
async function generateResilientContent(prompt: string, jsonMode: boolean = false): Promise<string> {
  let currentModel = MODEL_PRIMARY;
  let delay = 1000;

  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: currentModel,
        contents: prompt,
        config: jsonMode ? { responseMimeType: "application/json" } : undefined
      });

      return response.text || '';
    } catch (error: any) {
      const status = error?.status || error?.error?.code;
      const errorMsg = error.message || '';
      const isTransient = status === 503 || status === 429 || status === 504 || status === 408 ||
                          errorMsg.includes('503') || 
                          errorMsg.includes('429') ||
                          errorMsg.includes('504') ||
                          errorMsg.includes('demand') ||
                          errorMsg.includes('UNAVAILABLE') ||
                          errorMsg.includes('DEADLINE_EXCEEDED') ||
                          errorMsg.includes('resource exhausted') ||
                          errorMsg.includes('quota');

      // On attempt 1, try fallback model for ANY error (to handle model sunset/unavailability gracefully)
      // On subsequent attempts, retry on transient errors
      if (attempt === 1 || isTransient || status === 404 || status === 400) {
        if (attempt === MAX_RETRIES) break;

        const failingModel = currentModel;
        if (attempt === 1) {
          currentModel = MODEL_BACKUP; 
          console.warn(`[GEMINI FAILOVER] Attempt 1 failed on ${failingModel}. Switching to backup model: ${currentModel}. Error: ${errorMsg}`);
        } else {
          console.warn(`[GEMINI RETRY] Attempt ${attempt} failed on ${failingModel}. Retrying in ${delay}ms... Error: ${errorMsg}`);
        }

        await new Promise(resolve => setTimeout(resolve, delay));
        delay *= 2; 
        continue;
      }
      throw error;
    }
  }
  throw new Error(`Gemini API exhausted all ${MAX_RETRIES} attempts.`);
}

export interface AIAuditResult {
  decision: 'PROCEED' | 'CAUTION' | 'ABORT';
  reasoning: string;
  confidence: number; // 0-100
  suggestedTP?: number;
  suggestedSL?: number;
}

/**
 * Performs an AI-based audit of a generated signal.
 * Uses market context, recent price action, and technical indicators.
 */
export async function auditSignal(signal: Signal, klines: Kline[]): Promise<AIAuditResult> {
  if (!process.env.GEMINI_API_KEY) {
    return { decision: 'PROCEED', reasoning: 'AI Audit skipped: No API Key', confidence: 100 };
  }

  try {
    const last10 = klines.slice(-10).map(k => ({
      o: k.open,
      h: k.high,
      l: k.low,
      c: k.close,
      v: k.volume
    }));

    const prompt = `
      As a professional crypto hedge fund analyst, audit this trade signal:
      
      SYMBOL: ${signal.symbol}
      TYPE: ${signal.type}
      STRATEGY: ${signal.strategy_name}
      SCORE: ${signal.score}/100
      ENTRY PRICE: ${signal.price}
      STOP LOSS: ${signal.risk.stop_loss}
      TAKE PROFIT: ${signal.risk.tp1}
      
      RECENT PRICE DATA (Last 10 candles):
      ${JSON.stringify(last10)}
      
      TECHNICALS:
      RSI: ${signal.indicators.rsi}
      VWAP DISTANCE: ${signal.indicators.vwap_dist}%
      VOLUME MULTIPLIER: ${signal.indicators.vol_mult}x
      
      Return JSON only:
      {
        "decision": "PROCEED" | "CAUTION" | "ABORT",
        "reasoning": "string (short concise explanation)",
        "confidence": number (0-100)
      }
    `;

    // Enforce structural limits on execution window (Timeout gate)
    const timeoutPromise = new Promise<never>((_, reject) => 
      setTimeout(() => reject(new Error("Timeout")), 30000)
    );

    const apiCall = generateResilientContent(prompt, true);
    const text: string = await Promise.race([apiCall, timeoutPromise]);
    const result = JSON.parse(text || '{}');

    return {
      decision: result.decision || 'PROCEED',
      reasoning: result.reasoning || 'No reasoning provided',
      confidence: result.confidence || 50,
      suggestedTP: result.suggestedTP,
      suggestedSL: result.suggestedSL
    };
  } catch (error) {
    console.error('[GEMINI CRITICAL SAFEGUARD] AI Layer unavailable. Bypassing check.', error);
    return { 
      decision: 'PROCEED', 
      reasoning: 'AI Audit failed/timeout, proceeding with technical logic.', 
      confidence: 100 
    };
  }
}

interface AIState {
  activeRegime: string;
  pendingRegime: string;
  regimeTicks: number;
  lastWatchlistHash: string;
  lastTradeCount: number;
  lastExecutionTime: number;
  cooldownUntil: number;
  cachedSummary: string;
}

let aiState: AIState = {
  activeRegime: '',
  pendingRegime: '',
  regimeTicks: 0,
  lastWatchlistHash: '',
  lastTradeCount: 0,
  lastExecutionTime: 0,
  cooldownUntil: 0,
  cachedSummary: 'Initializing market sentiment...'
};

function updateAIState(
  currentRegime: string,
  watchlistHash: string,
  tradeCount: number,
  summary: string,
  vibe?: string
) {
  aiState.lastWatchlistHash = watchlistHash;
  aiState.lastTradeCount = tradeCount;
  aiState.lastExecutionTime = Date.now();
  aiState.cachedSummary = summary || vibe || 'Initializing market sentiment...';
  if (currentRegime) {
    aiState.activeRegime = currentRegime;
  }
}

function shouldTriggerAI(
  currentRegime: string,
  currentWatchlistAssets: Ticker[],
  currentTradeCount: number
): boolean {
  if (Date.now() <= aiState.cooldownUntil) {
    return false;
  }

  let regimeShiftConfirmed = false;
  if (currentRegime !== aiState.activeRegime) {
    if (currentRegime === aiState.pendingRegime) {
      aiState.regimeTicks++;
      if (aiState.regimeTicks >= 2) {
        regimeShiftConfirmed = true;
        aiState.activeRegime = currentRegime;
      }
    } else {
      aiState.pendingRegime = currentRegime;
      aiState.regimeTicks = 1;
    }
  } else {
    aiState.pendingRegime = '';
    aiState.regimeTicks = 0;
  }

  const currentWatchlistHash = currentWatchlistAssets.map(a => a.symbol).sort().join('|');
  const watchlistHashChanged = currentWatchlistHash !== aiState.lastWatchlistHash && currentWatchlistHash !== '';
  const tradeExecuted = currentTradeCount !== aiState.lastTradeCount;
  const timeExpired = Date.now() - aiState.lastExecutionTime > 3600000;

  return regimeShiftConfirmed || watchlistHashChanged || tradeExecuted || timeExpired;
}

let lastKnownVibe = "Market sentiment unavailable";

/**
 * Analyzes overall market sentiment based on top gainers/losers.
 */
export async function analyzeMarketVibe(
  tickers: Ticker[],
  currentRegime: string = '',
  currentTradeCount: number = 0
): Promise<string> {
  if (!process.env.GEMINI_API_KEY) return "Market data available (AI Sentiment disabled)";

  const validTickers = tickers.filter(t => t.symbol && t.priceChangePercent !== undefined);
  if (validTickers.length < 3) {
    console.log(`[AI VIBE] Insufficient validated tickers (${validTickers.length} < 3). Bypassing LLM call to preserve quota.`);
    return "Market sentiment stable / Insufficient data for AI sentiment estimation.";
  }

  const currentWatchlistHash = validTickers.map(a => a.symbol).sort().join('|');

  if (!shouldTriggerAI(currentRegime, validTickers, currentTradeCount)) {
    console.log('[AI VIBE] State unchanged. Serving cached summary.');
    return aiState.cachedSummary;
  }

  try {
    const tickerContext = validTickers.map(t => `${t.symbol}: ${t.priceChangePercent}%`);
    const prompt = `Based on these market leaders and movers: ${tickerContext.join(', ')}, what is the current market sentiment (Mania, Fear, Transition, or Neutral)? Provide a 1-sentence summary for a trading dashboard.`;

    const timeoutPromise = new Promise<never>((_, reject) => 
      setTimeout(() => reject(new Error("Timeout")), 45000)
    );

    const apiCall = generateResilientContent(prompt, false);
    const text: string = await Promise.race([apiCall, timeoutPromise]);
    
    if (text) {
      const parsedText = text.trim();
      updateAIState(currentRegime, currentWatchlistHash, currentTradeCount, parsedText, parsedText);
      lastKnownVibe = parsedText;
    }
    return aiState.cachedSummary;
  } catch (error: any) {
    const errorMsg = error?.message || String(error);
    const is429 = errorMsg.includes('429') || errorMsg.includes('quota') || errorMsg.includes('limit') || errorMsg.includes('exhausted');
    const isTimeout = errorMsg.toLowerCase().includes('timeout');

    if (is429 || isTimeout) {
      let retryDelay = 60000;
      const secMatch = errorMsg.match(/(\d+)\s*s/i) || errorMsg.match(/retry after (\d+)/i) || errorMsg.match(/(\d+)\s*sec/i);
      if (secMatch) {
        retryDelay = parseInt(secMatch[1], 10) * 1000;
      } else {
        const msMatch = errorMsg.match(/(\d+)\s*ms/i);
        if (msMatch) {
          retryDelay = parseInt(msMatch[1], 10);
        }
      }
      aiState.cooldownUntil = Date.now() + retryDelay;
      console.log(`[GEMINI 429] Rate limit hit. Locking AI for ${retryDelay/1000}s. Serving cache.`);
      return aiState.cachedSummary;
    }

    console.warn('[GEMINI VIBE SAFEGUARD] Sentiment failed. Using last known bias.', error);
    return aiState.cachedSummary;
  }
}
