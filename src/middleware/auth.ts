import { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { DecodedIdToken } from 'firebase-admin/auth';
import { getOrCreateUser } from '../db/users.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
}

let lastUserSyncWarnAt = 0;

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized: Missing token' });
  }

  const token = authHeader.split('Bearer ')[1];
  let decodedToken: DecodedIdToken;
  try {
    decodedToken = await adminAuth.verifyIdToken(token);
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    return res.status(401).json({ error: 'Unauthorized: Invalid token' });
  }

  req.user = decodedToken;

  try {
    await getOrCreateUser(decodedToken.uid, decodedToken.email || '');
  } catch (syncError: any) {
    const now = Date.now();
    if (now - lastUserSyncWarnAt > 60_000) {
      lastUserSyncWarnAt = now;
      const reason = syncError?.cause?.message || syncError?.message || 'database unavailable';
      console.warn(`[AUTH] Non-fatal user DB sync skipped (${reason}); proceeding with verified Firebase token.`);
    }
  }

  next();
};
