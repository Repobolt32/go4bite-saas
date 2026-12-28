import { describe, it, expect } from 'vitest';
import { assertIntegrationEnv } from '../../integration/support/env';

const VALID = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://abcd1234.supabase.co',
  SUPABASE_SECRET_KEY: 'sb_secret_realish',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_realish',
  SUPABASE_DB_URL: 'postgresql://postgres:pw@db.abcd1234.supabase.co:5432/postgres',
  JWT_SECRET: 'real-jwt-secret-value',
  NEXT_PUBLIC_RESTO_ID: '1',
};

describe('assertIntegrationEnv', () => {
  it('returns resolved values when all real env vars are present', () => {
    const env = assertIntegrationEnv(VALID);
    expect(env.supabaseUrl).toBe(VALID.NEXT_PUBLIC_SUPABASE_URL);
    expect(env.serviceKey).toBe(VALID.SUPABASE_SECRET_KEY);
    expect(env.anonKey).toBe(VALID.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    expect(env.dbUrl).toBe(VALID.SUPABASE_DB_URL);
    expect(env.jwtSecret).toBe(VALID.JWT_SECRET);
    expect(env.restoId).toBe(VALID.NEXT_PUBLIC_RESTO_ID);
  });

  it('accepts alias env names', () => {
    const env = assertIntegrationEnv({
      ...VALID,
      SUPABASE_SECRET_KEY: undefined,
      SUPABASE_SERVICE_ROLE_KEY: 'service-real',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'publishable-real',
    });
    expect(env.serviceKey).toBe('service-real');
    expect(env.anonKey).toBe('publishable-real');
  });

  it('fails fast naming every missing variable', () => {
    expect(() => assertIntegrationEnv({})).toThrowError(/missing:.*NEXT_PUBLIC_SUPABASE_URL/);
    expect(() => assertIntegrationEnv({})).toThrowError(/SUPABASE_DB_URL/);
    expect(() => assertIntegrationEnv({})).toThrowError(/NEXT_PUBLIC_RESTO_ID/);
  });

  it('rejects envBootstrap-style placeholders instead of running against them', () => {
    expect(() =>
      assertIntegrationEnv({
        ...VALID,
        NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co',
        SUPABASE_SECRET_KEY: 'test-secret-key',
        JWT_SECRET: 'test-jwt-secret',
      }),
    ).toThrowError(/placeholder/);
  });

  it('treats whitespace-only values as missing', () => {
    expect(() => assertIntegrationEnv({ ...VALID, JWT_SECRET: '   ' })).toThrowError(/missing:.*JWT_SECRET/);
  });
});
