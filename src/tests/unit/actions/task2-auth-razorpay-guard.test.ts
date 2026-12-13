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
const mockHeadersGet = vi.fn();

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
