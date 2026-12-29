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

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: auth.verifyAdminSession,
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({ kind: 'apex' })),
  resolveOrderTenant: vi.fn(async () => null),
  resolveReadTenant: vi.fn(async () => ({
    ok: true,
    tenantId: 'tenant-1',
    source: 'path',
  })),
}));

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
      data: { id: VALID_UUID, payment_status: 'paid', razorpay_payment_id: 'pay_config_missing', restaurant_id: 'tenant-1' },
      error: null,
    });
    const orderQuery = { eq: vi.fn(), single };
    orderQuery.eq.mockReturnValue(orderQuery);
    const eqFinal = vi.fn().mockReturnValue({ error: null });
    const eqRestaurant = vi.fn().mockReturnValue({ eq: eqFinal });
    const eqId = vi.fn().mockReturnValue({ eq: eqRestaurant });
    const update = vi.fn().mockImplementation((payload: Record<string, unknown>) => {
      flagCaptured.push(payload);
      return { eq: eqId };
    });
    const settingsQuery = {
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        }),
      }),
    };
    let ordersCalls = 0;
    db.from.mockImplementation((table: string) => {
      if (table === 'restaurant_payment_settings') return settingsQuery;
      ordersCalls += 1;
      if (ordersCalls === 1) return { select: vi.fn().mockReturnValue(orderQuery) };
      return { update };
    });

    const result = await initiateRefund(VALID_UUID);

    expect(result.success).toBe(false);
    expect(flagCaptured).toHaveLength(1);
    expect(flagCaptured[0]).toMatchObject({ payment_status: 'requires_refund' });
  });
});
