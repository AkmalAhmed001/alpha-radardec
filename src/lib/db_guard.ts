/**
 * Validates that TEST_DATABASE_URL does not target the production database.
 * Refuses execution immediately if host, database, or credentials match production.
 */
export function assertSafeTestDatabase(testUrlStr: string): void {
  if (!testUrlStr || typeof testUrlStr !== 'string') {
    throw new Error('TEST_DATABASE_URL is missing or empty.');
  }

  const raw = testUrlStr.trim().toLowerCase();
  if (raw.includes('/cloudsql/')) {
    throw new Error('SECURITY REFUSAL: TEST_DATABASE_URL cannot target a Cloud SQL unix socket.');
  }

  const prodHost = (process.env.DB_HOST || process.env.SQL_HOST || '').trim().toLowerCase();
  const prodDb = (process.env.DB_NAME || process.env.SQL_DB_NAME || '').trim().toLowerCase();
  const prodUser = (process.env.DB_USER || process.env.SQL_USER || '').trim().toLowerCase();

  // Guard 1: Direct substring match against production host/socket
  if (prodHost && raw.includes(prodHost)) {
    throw new Error(
      `SECURITY REFUSAL: TEST_DATABASE_URL points to production database host (${prodHost})!`
    );
  }

  // Guard 2: Production Cloud SQL instance name match
  if (prodHost && prodHost.includes(':')) {
    const parts = prodHost.split(':');
    for (const part of parts) {
      if (part.length > 5 && raw.includes(part)) {
        throw new Error(
          `SECURITY REFUSAL: TEST_DATABASE_URL contains production Cloud SQL instance identifier (${part})!`
        );
      }
    }
  }

  // Guard 3: Combination of production database and production user
  if (prodDb && raw.includes(prodDb) && prodUser && raw.includes(prodUser)) {
    throw new Error(
      `SECURITY REFUSAL: TEST_DATABASE_URL contains production database (${prodDb}) and user (${prodUser})!`
    );
  }

  // Guard 4: Parse structured URL and enforce local disposable host by default
  try {
    const parsed = new URL(testUrlStr);
    const testHost = parsed.hostname.toLowerCase();
    const testDb = parsed.pathname.replace(/^\//, '').toLowerCase();

    if (prodHost && testHost === prodHost) {
      throw new Error(`SECURITY REFUSAL: TEST_DATABASE_URL matches production host (${testHost})!`);
    }

    if (prodDb && testDb === prodDb && testHost !== 'localhost' && testHost !== '127.0.0.1') {
      throw new Error(
        `SECURITY REFUSAL: TEST_DATABASE_URL database name (${testDb}) matches production database on remote host!`
      );
    }

    const isLoopback = testHost === 'localhost' || testHost === '127.0.0.1' || testHost === '::1' || testHost === '[::1]';
    if (!isLoopback && process.env.ALLOW_REMOTE_TEST_DB !== 'true') {
      throw new Error(
        `SECURITY REFUSAL: TEST_DATABASE_URL host (${testHost}) is not a local loopback address (set ALLOW_REMOTE_TEST_DB=true for disposable staging DB).`
      );
    }
  } catch (err: any) {
    if (err?.message?.startsWith('SECURITY REFUSAL:')) {
      throw err;
    }
  }
}
