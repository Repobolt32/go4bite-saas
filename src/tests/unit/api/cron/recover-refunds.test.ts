import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  runRefundRecovery: vi.fn(),
  mockIsConfigured: vi.fn(async () => false),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  runRefundRecovery: mocks.runRefundRecovery,
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  isRazorpayConfigured: mocks.mockIsConfigured,
}));

const heartbeatMocks = vi.hoisted(() => ({ recordCronHeartbeat: vi.fn(async () => undefined) }));
vi.mock('@/lib/cronHeartbeat', () => ({ recordCronHeartbeat: heartbeatMocks.recordCronHeartbeat }));

import { GET } from '@/app/api/cron/recover-refunds/route';

function req(secret?: string) {
  const headers = new Map<string, string>();
  if (secret !== undefined) headers.set('x-cron-secret', secret);
  return { headers } as unknown as NextRequest;
}

describe('cron recover-refunds (HUNT-015a)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
    process.env.RAZORPAY_KEY_SECRET = 'test_secret';
  });

  it('rejects without the cron secret', async () => {
    const res = await GET(req('wrong'));
    expect(res.status).toBe(401);
    expect(mocks.runRefundRecovery).not.toHaveBeenCalled();
  });

  it('fails loudly with 503 (configuration error) when no secret is configured', async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req('anything'));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.error).toContain('CRON_SECRET');
  });

  it('runs the sweep and returns counts when authorized', async () => {
    mocks.runRefundRecovery.mockResolvedValue({ success: true, recovered: 2, reverted: 0, autoRefunded: 1 });
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.recovered).toBe(2);
    expect(body.autoRefunded).toBe(1);
  });

  it('returns 500 when the sweep fails', async () => {
    mocks.runRefundRecovery.mockResolvedValue({ success: false, error: 'boom' });
    const res = await GET(req('cron_test_secret'));
    expect(res.status).toBe(500);
  });

  it('returns 200 with skipped: razorpay-not-configured when RAZORPAY_KEY_ID is missing', async () => {
    delete process.env.RAZORPAY_KEY_ID;
    mocks.mockIsConfigured.mockResolvedValueOnce(false);
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, skipped: 'razorpay-not-configured' });
    expect(mocks.mockIsConfigured).toHaveBeenCalled();
    expect(mocks.runRefundRecovery).not.toHaveBeenCalled();
  });

  it('runs the sweep when only KEY_SECRET is missing (deployment gate is KEY_ID-only)', async () => {
    delete process.env.RAZORPAY_KEY_SECRET;
    mocks.runRefundRecovery.mockResolvedValue({
      success: true,
      recovered: 0,
      reverted: 0,
      autoRefunded: 0,
    });
    const res = await GET(req('cron_test_secret'));
    expect(res.status).toBe(200);
    expect(mocks.runRefundRecovery).toHaveBeenCalled();
  });

  it('returns 200 with skipped: razorpay-not-configured when runRefundRecovery returns Payment provider is not configured', async () => {
    mocks.runRefundRecovery.mockResolvedValue({ success: false, error: 'Payment provider is not configured' });
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, skipped: 'razorpay-not-configured' });
  });
});
