import { describe, it, expect, vi, afterEach } from 'vitest';

const originalEnv = process.env.JWT_SECRET;

describe('auth.ts - JWT_SECRET validation', () => {
  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.JWT_SECRET = originalEnv;
    } else {
      delete process.env.JWT_SECRET;
    }
    vi.resetModules();
  });

  it('should NOT throw at startup if JWT_SECRET is not set (build-time safety)', async () => {
    vi.resetModules();
    delete process.env.JWT_SECRET;
    
    // Importing should succeed without throwing
    const authModule = await import('@/lib/auth');
    expect(authModule).toBeDefined();
  });

  it('should throw at request time when signing if JWT_SECRET is not set', async () => {
    vi.resetModules();
    delete process.env.JWT_SECRET;

    const { signCustomerSession } = await import('@/lib/auth');
    await expect(signCustomerSession('1234567890', [])).rejects.toThrow('JWT_SECRET');
  });
});

describe('jwtSecrets.ts - production secret strength guard', () => {
  const originalEnv = process.env.JWT_SECRET;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.JWT_SECRET = originalEnv;
    } else {
      delete process.env.JWT_SECRET;
    }
    if (originalNodeEnv !== undefined) {
      process.env.NODE_ENV = originalNodeEnv;
    } else {
      delete process.env.NODE_ENV;
    }
    vi.resetModules();
  });

  async function importGetJwtSecret() {
    vi.resetModules();
    const { getJwtSecret } = await import('@/lib/jwtSecrets');
    return getJwtSecret;
  }

  it('rejects short secrets in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'too-short';
    const getJwtSecret = await importGetJwtSecret();
    expect(() => getJwtSecret()).toThrow(/too weak/);
  });

  it('rejects known placeholder secrets in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'ci-build-placeholder-jwt-secret-key-must-be-long-enough';
    const getJwtSecret = await importGetJwtSecret();
    expect(() => getJwtSecret()).toThrow(/placeholder/);
  });

  it('rejects the example placeholder even when short enough to pass length', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'your-super-secret-jwt-key';
    const getJwtSecret = await importGetJwtSecret();
    expect(() => getJwtSecret()).toThrow(/too weak|placeholder/);
  });

  it('accepts a 32+ char unique secret in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'x'.repeat(32);
    const getJwtSecret = await importGetJwtSecret();
    expect(getJwtSecret().length).toBeGreaterThan(0);
  });

  it('exempt from the guard outside production (dev/E2E/CI keep working)', async () => {
    process.env.NODE_ENV = 'development';
    process.env.JWT_SECRET = 'too-short';
    const getJwtSecret = await importGetJwtSecret();
    expect(getJwtSecret().length).toBeGreaterThan(0);
  });
});
