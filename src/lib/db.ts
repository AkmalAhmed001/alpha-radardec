import { and, eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { watchlist } from '../db/schema.ts';

export async function getWatchlistApi(userUid: string): Promise<string[]> {
  try {
    const rows = await db
      .select({ symbol: watchlist.symbol })
      .from(watchlist)
      .where(eq(watchlist.userUid, userUid));
    return rows.map((row) => row.symbol);
  } catch (error) {
    console.error('Database query failed (getWatchlistApi):', error);
    throw new Error('Failed to load watchlist.', { cause: error });
  }
}

export async function addToWatchlistApi(userUid: string, symbol: string): Promise<void> {
  try {
    await db
      .insert(watchlist)
      .values({
        userUid,
        symbol,
        addedAt: Date.now(),
      })
      .onConflictDoUpdate({
        target: [watchlist.userUid, watchlist.symbol],
        set: {
          addedAt: Date.now(),
        },
      });
  } catch (error) {
    console.error('Database query failed (addToWatchlistApi):', error);
    throw new Error('Failed to add symbol to watchlist.', { cause: error });
  }
}

export async function removeFromWatchlistApi(userUid: string, symbol: string): Promise<void> {
  try {
    await db
      .delete(watchlist)
      .where(and(eq(watchlist.userUid, userUid), eq(watchlist.symbol, symbol)));
  } catch (error) {
    console.error('Database query failed (removeFromWatchlistApi):', error);
    throw new Error('Failed to remove symbol from watchlist.', { cause: error });
  }
}
