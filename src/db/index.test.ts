import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDatabaseConfig } from './index.ts';

describe('resolveDatabaseConfig (AWS RDS & local PostgreSQL)', () => {
  it('resolves AWS ECS DB_* variables with RDS CA bundle SSL verification', () => {
    const tmpCa = path.join(os.tmpdir(), `rds-test-ca-${Date.now()}.pem`);
    fs.writeFileSync(tmpCa, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n', 'utf8');
    try {
      const cfg = resolveDatabaseConfig({
        DB_HOST: 'alpha-radar-v7-postgres.abc123.ap-southeast-2.rds.amazonaws.com',
        DB_PORT: '5432',
        DB_USER: 'radar_admin',
        DB_PASSWORD: 'secret-password',
        DB_NAME: 'alpharadar',
        DATABASE_SSL: 'true',
        RDS_CA_BUNDLE: tmpCa,
        DB_POOL_MAX: '12',
      });

      expect(cfg.host).toBe('alpha-radar-v7-postgres.abc123.ap-southeast-2.rds.amazonaws.com');
      expect(cfg.port).toBe(5432);
      expect(cfg.user).toBe('radar_admin');
      expect(cfg.password).toBe('secret-password');
      expect(cfg.database).toBe('alpharadar');
      expect(cfg.max).toBe(12);
      expect(cfg.ssl).toMatchObject({
        rejectUnauthorized: true,
      });
      expect((cfg.ssl as any).ca).toContain('BEGIN CERTIFICATE');
    } finally {
      fs.rmSync(tmpCa, { force: true });
    }
  });

  it('falls back to legacy SQL_* variables when DB_* are unset', () => {
    const cfg = resolveDatabaseConfig({
      SQL_HOST: '127.0.0.1',
      SQL_USER: 'postgres',
      SQL_PASSWORD: 'pw',
      SQL_DB_NAME: 'legacy_db',
      DATABASE_SSL: 'false',
    });

    expect(cfg.host).toBe('127.0.0.1');
    expect(cfg.port).toBe(5432);
    expect(cfg.user).toBe('postgres');
    expect(cfg.database).toBe('legacy_db');
    expect(cfg.ssl).toBe(false);
  });

  it('prefers DATABASE_URL when explicitly configured', () => {
    const cfg = resolveDatabaseConfig({
      DATABASE_URL: 'postgres://user:pass@db.example.com:5432/alpharadar?sslmode=require',
      DB_HOST: 'ignored-host',
    });

    expect(cfg.connectionString).toBe(
      'postgres://user:pass@db.example.com:5432/alpharadar?sslmode=require'
    );
    expect(cfg.ssl).toMatchObject({ rejectUnauthorized: true });
  });
});
