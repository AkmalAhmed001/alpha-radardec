import { relations } from 'drizzle-orm';
import {
  bigint,
  doublePrecision,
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

export const activeSignals = pgTable('active_signals', {
  id: text('id').primaryKey(),
  symbol: text('symbol').notNull(),
  metrics: text('metrics').notNull(),
  timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
});

export const signals = pgTable('signals', {
  id: text('id').primaryKey(),
  symbol: text('symbol').notNull(),
  timestamp: bigint('timestamp', { mode: 'number' }).notNull(),
  metrics: text('metrics').notNull(),
  outcome: text('outcome'),
  finalPnl: doublePrecision('final_pnl'),
});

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
