import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { users } from './schema.ts';

const SYNC_CACHE_TTL_MS = 15 * 60_000;
const syncedUserCache = new Map<string, { email: string; syncedAt: number }>();

function getPgErrorCode(error: any): string | undefined {
  return error?.code ?? error?.cause?.code;
}

export async function getOrCreateUser(uid: string, email: string) {
  const cached = syncedUserCache.get(uid);
  const now = Date.now();
  if (cached && cached.email === email && now - cached.syncedAt < SYNC_CACHE_TTL_MS) {
    return { uid, email };
  }

  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
        },
      })
      .returning();

    syncedUserCache.set(uid, { email, syncedAt: now });
    return result[0];
  } catch (error: any) {
    // Fallback if legacy users table was created without UNIQUE(uid) constraint (42P10)
    if (getPgErrorCode(error) === '42P10') {
      try {
        const existing = await db
          .select()
          .from(users)
          .where(eq(users.uid, uid))
          .limit(1);

        if (existing[0]) {
          if (existing[0].email !== email) {
            const updated = await db
              .update(users)
              .set({ email })
              .where(eq(users.uid, uid))
              .returning();
            syncedUserCache.set(uid, { email, syncedAt: now });
            return updated[0] ?? existing[0];
          }
          syncedUserCache.set(uid, { email, syncedAt: now });
          return existing[0];
        }

        const inserted = await db
          .insert(users)
          .values({ uid, email })
          .returning();
        syncedUserCache.set(uid, { email, syncedAt: now });
        return inserted[0];
      } catch (fallbackError) {
        throw new Error('Failed to synchronize user account.', { cause: fallbackError });
      }
    }

    throw new Error('Failed to synchronize user account.', { cause: error });
  }
}
