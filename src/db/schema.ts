import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  doublePrecision,
  index,
  integer,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  createdAt: timestamp('created_at').defaultNow(),
});

export const watchlist = pgTable(
  'watchlist',
  {
    id: serial('id').primaryKey(),
    userUid: text('user_uid')
      .references(() => users.uid)
      .notNull(),
    symbol: text('symbol').notNull(),
    addedAt: bigint('added_at', { mode: 'number' }).notNull(),
  },
  (table) => [uniqueIndex('watchlist_user_symbol_idx').on(table.userUid, table.symbol)]
);

export const activeSignals = pgTable(
  'active_signals',
  {
    id: text('id').primaryKey(),
    symbol: text('symbol').notNull(),
    metrics: text('metrics').notNull(),
    timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
    status: text('status').notNull().default('OPEN'),
    strategy: text('strategy'),
    side: text('side'),
    barCloseTime: bigint('bar_close_time', { mode: 'number' }),
    engineVersion: text('engine_version'),
    configHash: text('config_hash'),
    signalReferencePrice: doublePrecision('signal_reference_price'),
    entryPrice: doublePrecision('entry_price'),
    entrySlippagePct: doublePrecision('entry_slippage_pct'),
    estimatedExecutionSlippagePct: doublePrecision('estimated_execution_slippage_pct'),
    openPositionsAtEntry: integer('open_positions_at_entry'),
    sameDirectionOpenAtEntry: integer('same_direction_open_at_entry'),
    strategyOpenAtEntry: integer('strategy_open_at_entry'),
    scoreSizeMultiplier: doublePrecision('score_size_multiplier'),
    positionSizeMode: text('position_size_mode'),
    liquidityTier: text('liquidity_tier'),
    volMult: doublePrecision('vol_mult'),
  },
  (table) => [
    uniqueIndex('active_signals_open_symbol_uniq')
      .on(table.symbol)
      .where(sql`${table.status} = 'OPEN'`),
  ]
);

export const signals = pgTable('signals', {
  id: text('id').primaryKey(),
  symbol: text('symbol').notNull(),
  timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
  metrics: text('metrics').notNull(),
  outcome: text('outcome'),
  finalPnl: doublePrecision('final_pnl'),
  strategy: text('strategy'),
  side: text('side'),
  barCloseTime: bigint('bar_close_time', { mode: 'number' }),
  signalTimeframe: text('signal_timeframe'),
  engineVersion: text('engine_version'),
  configHash: text('config_hash'),
  volMult: doublePrecision('vol_mult'),
  openPositionsAtEntry: integer('open_positions_at_entry'),
  sameDirectionOpenAtEntry: integer('same_direction_open_at_entry'),
  strategyOpenAtEntry: integer('strategy_open_at_entry'),
  signalReferencePrice: doublePrecision('signal_reference_price'),
  entryPrice: doublePrecision('entry_price'),
  entrySlippagePct: doublePrecision('entry_slippage_pct'),
  estimatedExecutionSlippagePct: doublePrecision('estimated_execution_slippage_pct'),
  stopSlippagePct: doublePrecision('stop_slippage_pct'),
  liquidityTier: text('liquidity_tier'),
  scoreSizeMultiplier: doublePrecision('score_size_multiplier'),
  positionSizeMode: text('position_size_mode'),
  initialQty: doublePrecision('initial_qty'),
  remainingQty: doublePrecision('remaining_qty'),
  notionalUsd: doublePrecision('notional_usd'),
  grossPnlPct: doublePrecision('gross_pnl_pct'),
  feesPct: doublePrecision('fees_pct'),
  slippagePct: doublePrecision('slippage_pct'),
  fundingPct: doublePrecision('funding_pct'),
  finalPnlNetPct: doublePrecision('final_pnl_net_pct'),
  fundingAccountingStatus: text('funding_accounting_status'),
  costAccountingSource: text('cost_accounting_source'),
});

export const rejectedSignals = pgTable(
  'rejected_signals',
  {
    id: text('id').primaryKey(),
    ts: bigint('ts', { mode: 'number' }).notNull(),
    symbol: text('symbol').notNull(),
    strategy: text('strategy').notNull(),
    side: text('side').notNull(),
    score: doublePrecision('score'),
    reason: text('reason').notNull(),
    barCloseTime: bigint('bar_close_time', { mode: 'number' }),
    configHash: text('config_hash'),
    details: text('details'),
  },
  (table) => [
    index('rejected_signals_ts_idx').on(table.ts),
    index('rejected_signals_symbol_ts_idx').on(table.symbol, table.ts),
    index('rejected_signals_reason_ts_idx').on(table.reason, table.ts),
  ]
);

export const suppressedSignals = pgTable(
  'suppressed_signals',
  {
    id: text('id').primaryKey(),
    ts: bigint('ts', { mode: 'number' }).notNull(),
    symbol: text('symbol').notNull(),
    strategy: text('strategy').notNull(),
    side: text('side').notNull(),
    score: doublePrecision('score').notNull(),
    winningStrategy: text('winning_strategy').notNull(),
    winningScore: doublePrecision('winning_score').notNull(),
    reason: text('reason').notNull(),
    barCloseTime: bigint('bar_close_time', { mode: 'number' }).notNull(),
    configHash: text('config_hash'),
    signalJson: text('signal_json'),
  },
  (table) => [
    index('suppressed_signals_ts_idx').on(table.ts),
    index('suppressed_signals_symbol_bar_idx').on(table.symbol, table.barCloseTime),
  ]
);

export const stats = pgTable('stats', {
  id: text('id').primaryKey(),
  loss: doublePrecision('loss'),
  day: bigint('day', { mode: 'number' }),
  lastUpdate: bigint('last_update', { mode: 'number' }),
});

export const cache = pgTable('cache', {
  key: text('key').primaryKey(),
  metrics: text('metrics').notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
});

export const scannerResults = pgTable('scanner_results', {
  symbol: text('symbol').primaryKey(),
  scannedAt: bigint('scanned_at', { mode: 'number' }).notNull(),
  status: text('status').notNull(),
  score: doublePrecision('score'),
  side: text('side'),
  reason: text('reason'),
  signalJson: text('signal_json'),
});

export const scanCycles = pgTable('scan_cycles', {
  id: text('id').primaryKey(),
  startedAt: bigint('started_at', { mode: 'number' }).notNull(),
  finishedAt: bigint('finished_at', { mode: 'number' }).notNull(),
  symbolsTotal: integer('symbols_total').notNull(),
  symbolsScanned: integer('symbols_scanned').notNull(),
  eligibleSymbols: integer('eligible_symbols').notNull(),
  signalsFound: integer('signals_found').notNull(),
  errors: integer('errors').notNull(),
});

export const usersRelations = relations(users, ({ many }) => ({
  watchlist: many(watchlist),
}));

export const watchlistRelations = relations(watchlist, ({ one }) => ({
  user: one(users, {
    fields: [watchlist.userUid],
    references: [users.uid],
  }),
}));

