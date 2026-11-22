import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * 4.2b repro (OpenBug.md MONEY): initiateRefund must flag requires_refund
 * when the payment provider is not configured.
 *
 * Separated from money-failure-repros.test.ts because it needs the payment
 * module GENUINELY unconfigured (env keys deleted + module registry reset,
 * the razorpay.test.ts pattern) — incompatible with that file's constructor
 * mock, and concurrent dynamic imports race in the vitest module runner.
 *
 * Encodes the FIXED contract and MUST FAIL pre-fix.
 */

const db = vi.hoisted(() => ({ from: vi.fn() }));
const auth = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: auth.verifyAdminSession,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { initiateRefund } from '@/app/actions/ownerActions';

const VALID_UUID = '22222222-2222-4222-8222-222222222222';
const SAVED_ENV = {
  keyId: process.env.RAZORPAY_KEY_ID,
  keySecret: process.env.RAZORPAY_KEY_SECRET,
};

beforeEach(() => {
  vi.clearAllMocks();
  db.from.mockReset();
  auth.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
});

afterEach(() => {
  process.env.RAZORPAY_KEY_ID = SAVED_ENV.keyId;
  process.env.RAZORPAY_KEY_SECRET = SAVED_ENV.keySecret;
  vi.resetModules();
});

describe('4.2b initiateRefund with provider unconfigured', () => {
  it('flags requires_refund instead of dropping the money trail', async () => {
    // Genuinely unconfigured provider: fresh registry + no keys.
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
    vi.resetModules();

    const flagCaptured: Record<string, unknown>[] = [];
    const single = vi.fn().mockResolvedValue({
      data: { id: VALID_UUID, payment_status: 'paid', razorpay_payment_id: 'pay_config_missing' },
      error: null,
    });
    const eqInner = vi.fn().mockReturnValue({ error: null });
    const eqOuter = vi.fn().mockReturnValue({ eq: eqInner });
    const update = vi.fn().mockImplementation((payload: Record<string, unknown>) => {
      flagCaptured.push(payload);
      return { eq: eqOuter };
    });
    const selectChain: Record<string, unknown> = { single };
    selectChain.eq = () => selectChain;
    db.from.mockReturnValue({ select: vi.fn().mockReturnValue(selectChain), update });

    const result = await initiateRefund(VALID_UUID);

    expect(result.success).toBe(false);
    expect(flagCaptured).toHaveLength(1);
    expect(flagCaptured[0]).toMatchObject({ payment_status: 'requires_refund' });
  });
});
