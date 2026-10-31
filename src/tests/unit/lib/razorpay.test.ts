import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/lib/razorpayCredentials', () => {
  class PaymentTenantError extends Error {
    constructor(m: string) {
      super(m);
      this.name = 'PaymentTenantError';
    }
  }
  return {
    PaymentTenantError,
    getDeploymentTenantId: vi.fn(async () => 'tenant-1'),
    resolveRazorpayCredentials: vi.fn(async (t: string | null) => {
      if (!t) throw new PaymentTenantError('Payment tenant not configured');
      return { keyId: 'rzp_test_unit', keySecret: 'test_secret', webhookSecret: '' };
    }),
  };
});

describe('razorpay factory (tenant-scoped)', () => {
  const ORIGINAL_KEY_ID = process.env.RAZORPAY_KEY_ID;
  const ORIGINAL_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET;

  beforeEach(() => {
    vi.resetModules();
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;
  });

  afterEach(() => {
    if (ORIGINAL_KEY_ID === undefined) delete process.env.RAZORPAY_KEY_ID;
    else process.env.RAZORPAY_KEY_ID = ORIGINAL_KEY_ID;
    if (ORIGINAL_KEY_SECRET === undefined) delete process.env.RAZORPAY_KEY_SECRET;
    else process.env.RAZORPAY_KEY_SECRET = ORIGINAL_KEY_SECRET;
  });

  it('imports without env keys — no module-scope throw (VC-2)', async () => {
    await expect(import('@/lib/razorpay')).resolves.toBeDefined();
  });

  it('exports getRazorpayClient and no razorpay singleton (VC-2)', async () => {
    const mod = await import('@/lib/razorpay');
    expect(typeof mod.getRazorpayClient).toBe('function');
    expect('razorpay' in mod).toBe(false);
  });

  it('returns the same SDK instance for the same tenant', async () => {
    const { getRazorpayClient } = await import('@/lib/razorpay');
    const a = await getRazorpayClient('tenant-1');
    const b = await getRazorpayClient('tenant-1');
    expect(a).toBe(b);
  });

  it('returns distinct SDK instances for distinct tenants', async () => {
    const { getRazorpayClient } = await import('@/lib/razorpay');
    const a = await getRazorpayClient('tenant-1');
    const b = await getRazorpayClient('tenant-2');
    expect(a).not.toBe(b);
  });

  it('rejects when the tenant is null (resolver fail-closed)', async () => {
    const { getRazorpayClient } = await import('@/lib/razorpay');
    await expect(getRazorpayClient(null)).rejects.toThrow(/Payment tenant not configured/);
  });
});
