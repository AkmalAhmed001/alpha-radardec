import crypto from 'node:crypto';

export type PositionSizeMode = 'FLAT' | 'SCORE';

export interface Phase2Flags {
  squeezeVwapCapPct: boolean;
  softBreakeven: boolean;
  btcRegimeFilter: boolean;
  fundingDirectionalVwap: boolean;
  v7Relax: boolean;
}

export interface PortfolioRiskConfig {
  maxOpenPositions: number;
  maxSameDirection: number;
  maxPerStrategy: number;
}

export interface EntryRealismConfig {
  maxAdverseMoveRiskRatio: number;
  maxTickerAgeMs: number;
}

export interface CostAssumptionsConfig {
  takerEntryBps: number;
  takerExitBps: number;
  makerTpBps: number;
  liquidEntryTimeSlippageBps: number;
  liquidStopSlippageBps: number;
  otherEntryTimeSlippageBps: number;
  otherStopSlippageBps: number;
  liquidMinQuoteVolumeUsd: number;
  baseNotionalUsd: number;
}

export interface Phase1Config {
  engineVersion: string;
  maxTradesPerSymbol: number;
  stopOutCooldownMs: number;
  portfolioRisk: PortfolioRiskConfig;
  entryRealism: EntryRealismConfig;
  costModel: CostAssumptionsConfig;
  positionSizeMode: PositionSizeMode;
  phase2Flags: Phase2Flags;
}

function envNum(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function envPosSizeMode(): PositionSizeMode {
  const raw = (process.env.PHASE1_POSITION_SIZE_MODE || 'FLAT').toUpperCase();
  return raw === 'SCORE' ? 'SCORE' : 'FLAT';
}

export function buildPhase1Config(overrides?: Partial<Phase1Config>): Phase1Config {
  const base: Phase1Config = {
    engineVersion: process.env.ALPHA_ENGINE_VERSION || 'v7-phase1',
    maxTradesPerSymbol: 1,
    stopOutCooldownMs: Math.max(0, envNum('PHASE1_STOP_COOLDOWN_MINS', 120)) * 60_000,
    portfolioRisk: {
      maxOpenPositions: Math.max(1, Math.trunc(envNum('PHASE1_MAX_OPEN_POSITIONS', 8))),
      maxSameDirection: Math.max(1, Math.trunc(envNum('PHASE1_MAX_SAME_DIRECTION', 3))),
      maxPerStrategy: Math.max(1, Math.trunc(envNum('PHASE1_MAX_PER_STRATEGY', 4))),
    },
    entryRealism: {
      maxAdverseMoveRiskRatio: Math.max(0, envNum('PHASE1_MAX_ADVERSE_RISK_RATIO', 0.35)),
      maxTickerAgeMs: Math.max(1_000, envNum('PHASE1_MAX_TICKER_AGE_MS', 30_000)),
    },
    costModel: {
      takerEntryBps: envNum('PHASE1_TAKER_ENTRY_BPS', 5),
      takerExitBps: envNum('PHASE1_TAKER_EXIT_BPS', 5),
      makerTpBps: envNum('PHASE1_MAKER_TP_BPS', 2),
      liquidEntryTimeSlippageBps: envNum('PHASE1_LIQUID_ENTRY_SLIP_BPS', 2),
      liquidStopSlippageBps: envNum('PHASE1_LIQUID_STOP_SLIP_BPS', 5),
      otherEntryTimeSlippageBps: envNum('PHASE1_OTHER_ENTRY_SLIP_BPS', 8),
      otherStopSlippageBps: envNum('PHASE1_OTHER_STOP_SLIP_BPS', 30),
      liquidMinQuoteVolumeUsd: envNum('PHASE1_LIQUID_MIN_QUOTE_VOL_USD', 50_000_000),
      baseNotionalUsd: envNum('PHASE1_BASE_NOTIONAL_USD', 100),
    },
    positionSizeMode: envPosSizeMode(),
    // Phase 2 experimental flags MUST remain OFF by default during Phase 1.
    phase2Flags: {
      squeezeVwapCapPct: false,
      softBreakeven: false,
      btcRegimeFilter: false,
      fundingDirectionalVwap: false,
      v7Relax: false,
    },
  };

  if (!overrides) return base;
  return {
    ...base,
    ...overrides,
    portfolioRisk: { ...base.portfolioRisk, ...(overrides.portfolioRisk || {}) },
    entryRealism: { ...base.entryRealism, ...(overrides.entryRealism || {}) },
    costModel: { ...base.costModel, ...(overrides.costModel || {}) },
    phase2Flags: { ...base.phase2Flags, ...(overrides.phase2Flags || {}) },
  };
}

export const PHASE1_CONFIG: Phase1Config = buildPhase1Config();

export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeValue(val);
      }
    }
    return sorted;
  }
  return value;
}

export function computeConfigHash(config: Record<string, unknown> | Phase1Config): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(config));
  return crypto.createHash('sha256').update(canonicalJson).digest('hex').slice(0, 16);
}

export const DEFAULT_CONFIG_HASH = computeConfigHash(PHASE1_CONFIG);

export type LiquidityTier = 'LIQUID' | 'OTHER';

export function classifySymbolLiquidity(
  quoteVolumeUsd: number | undefined,
  config: CostAssumptionsConfig = PHASE1_CONFIG.costModel
): LiquidityTier {
  if (typeof quoteVolumeUsd === 'number' && Number.isFinite(quoteVolumeUsd) && quoteVolumeUsd >= config.liquidMinQuoteVolumeUsd) {
    return 'LIQUID';
  }
  return 'OTHER';
}
