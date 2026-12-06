import fs from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, PoolConfig } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

function resolveSslConfig(env: NodeJS.ProcessEnv): PoolConfig['ssl'] {
  const rawSsl = (env.DATABASE_SSL || '').trim().toLowerCase();
  if (rawSsl === 'false' || rawSsl === '0' || rawSsl === 'disable') {
    return false;
  }

  const connectionString = (env.DATABASE_URL || '').trim();
  const urlRequiresSsl = /sslmode=(require|verify-ca|verify-full)/i.test(connectionString);
  const sslRequested =
    rawSsl === 'true' ||
    rawSsl === '1' ||
    rawSsl === 'require' ||
    Boolean(env.RDS_CA_BUNDLE?.trim()) ||
    urlRequiresSsl;

  if (!sslRequested) {
    return undefined;
  }

  const candidateCaPaths = [
    env.RDS_CA_BUNDLE?.trim(),
    '/app/rds-global-bundle.pem',
    path.join(process.cwd(), 'rds-global-bundle.pem'),
  ].filter((p): p is string => Boolean(p));

  for (const caPath of candidateCaPaths) {
    if (fs.existsSync(caPath)) {
      return {
        ca: fs.readFileSync(caPath, 'utf8'),
        rejectUnauthorized: true,
      };
    }
  }

  return { rejectUnauthorized: true };
}

export function resolveDatabaseConfig(env: NodeJS.ProcessEnv = process.env): PoolConfig {
  const parsedPoolMax = Number(env.DB_POOL_MAX);
  const max = Number.isFinite(parsedPoolMax) && parsedPoolMax > 0 ? Math.min(Math.floor(parsedPoolMax), 50) : 10;
  const ssl = resolveSslConfig(env);
  const connectionString = env.DATABASE_URL?.trim();

  if (connectionString) {
    return {
      connectionString,
      max,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
      ...(ssl !== undefined ? { ssl } : {}),
    };
  }

  const host = env.DB_HOST?.trim() || env.SQL_HOST?.trim();
  const parsedPort = Number(env.DB_PORT || env.SQL_PORT || 5432);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 5432;
  const user = env.DB_USER?.trim() || env.SQL_USER?.trim();
  const password = env.DB_PASSWORD ?? env.SQL_PASSWORD;
  const database = env.DB_NAME?.trim() || env.SQL_DB_NAME?.trim();

  return {
    host,
    port,
    user,
    password,
    database,
    max,
    connectionTimeoutMillis: 15000,
    idleTimeoutMillis: 30000,
    ...(ssl !== undefined ? { ssl } : {}),
  };
}

export const createPool = () => {
  if (!global._postgresPool) {
    global._postgresPool = new Pool(resolveDatabaseConfig(process.env));

    global._postgresPool.on('error', (err: any) => {
      if (
        err?.message &&
        (err.message.includes('Connection terminated unexpectedly') ||
          err.message.includes('terminating connection'))
      ) {
        return;
      }
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

export async function closePool(): Promise<void> {
  if (global._postgresPool) {
    const poolToClose = global._postgresPool;
    global._postgresPool = undefined;
    await poolToClose.end();
  }
}

const pool = createPool();

export const db = drizzle(pool, { schema });
