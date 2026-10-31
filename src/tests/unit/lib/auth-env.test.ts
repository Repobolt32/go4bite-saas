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
