import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// --- authActions: config guard ---

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: () => ({ allowed: true }),
}));

const mockSign = vi.hoisted(() => vi.fn().mockResolvedValue('mock-jwt-token'));

vi.mock('jose', () => ({
  SignJWT: class SignJWT {
    setProtectedHeader() { return this; }
    setIssuedAt() { return this; }
    setIssuer() { return this; }
    setAudience() { return this; }
    setExpirationTime() { return this; }
    sign = mockSign;
  },
}));

const mockSet = vi.fn();
const mockDelete = vi.fn();
let mockHeadersGet = vi.fn();

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({
    set: mockSet,
    delete: mockDelete,
  }),
  headers: () => Promise.resolve({
    get: (...args: string[]) => mockHeadersGet(...args),
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    single: vi.fn().mockResolvedValue({ data: { token_version: 0 }, error: null }),
  };
  const rpc = vi
    .fn()
    .mockResolvedValue({ data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null });
  return { supabaseAdmin: { from: vi.fn(() => chain), rpc } };
});

vi.mock('@/lib/license', () => ({
  checkLicense: vi.fn().mockResolvedValue({ state: 'active' }),
}));

describe('Task 2 — authActions refuses login when unconfigured (#3)', () => {
  const ORIGINAL_ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
  const ORIGINAL_JWT_SECRET = process.env.JWT_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    mockHeadersGet = vi.fn().mockReturnValue('127.0.0.1');
  });

  afterEach(() => {
    process.env.ADMIN_PASSWORD = ORIGINAL_ADMIN_PASSWORD;
    process.env.JWT_SECRET = ORIGINAL_JWT_SECRET;
    vi.resetModules();
  });

  it('rejects login with a config error when ADMIN_PASSWORD is unset, instead of accepting a hardcoded fallback', async () => {
    delete process.env.ADMIN_PASSWORD;
    process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
    vi.resetModules();
    const { login } = await import('@/app/actions/authActions');

    const result = await login('legacy-fallback-probe'); // any password: unconfigured server must refuse
    expect(result.success).toBe(false);
    expect(result.error).toBe('Server configuration error');
    expect(mockSet).not.toHaveBeenCalled();
  });

  it('rejects login with a config error when JWT_SECRET is unset', async () => {
    process.env.ADMIN_PASSWORD = 'real-admin-password';
    delete process.env.JWT_SECRET;
    vi.resetModules();
    const { login } = await import('@/app/actions/authActions');

    const result = await login('real-admin-password');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Server configuration error');
  });

  it('still logs in successfully when both secrets are configured', async () => {
    process.env.ADMIN_PASSWORD = 'real-admin-password';
    process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-characters-long';
    vi.resetModules();
    const { login } = await import('@/app/actions/authActions');

    const result = await login('real-admin-password');
    expect(result.success).toBe(true);
    expect(mockSet).toHaveBeenCalledOnce();
  });
});

// --- orderActions / ownerActions: lazy Razorpay import (#22) ---

describe('Task 2 — orderActions and ownerActions import cleanly without Razorpay keys (#22)', () => {
  const ORIGINAL_KEY_ID = process.env.RAZORPAY_KEY_ID;
  const ORIGINAL_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;

  beforeEach(() => {
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
  });

  afterEach(() => {
    process.env.RAZORPAY_KEY_ID = ORIGINAL_KEY_ID;
    process.env.RAZORPAY_KEY_SECRET = ORIGINAL_KEY_SECRET;
    vi.resetModules();
  });

  it('imports orderActions without throwing when Razorpay keys are absent', async () => {
    vi.resetModules();
    await expect(import('@/app/actions/orderActions')).resolves.toBeDefined();
  });

  it('imports ownerActions without throwing when Razorpay keys are absent', async () => {
    vi.resetModules();
    await expect(import('@/app/actions/ownerActions')).resolves.toBeDefined();
  });
});
