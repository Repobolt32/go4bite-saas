import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { checkCronAuth, getCronConfigStatus } from '@/lib/cronAuth';

const mocks = vi.hoisted(() => ({
  runRefundRecovery: vi.fn(),
  isRazorpayConfigured: vi.fn(async () => true),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  runRefundRecovery: mocks.runRefundRecovery,
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  isRazorpayConfigured: mocks.isRazorpayConfigured,
}));

const heartbeatMocks = vi.hoisted(() => ({ recordCronHeartbeat: vi.fn(async () => undefined) }));
vi.mock('@/lib/cronHeartbeat', () => ({ recordCronHeartbeat: heartbeatMocks.recordCronHeartbeat }));

import { GET as recoverRefunds } from '@/app/api/cron/recover-refunds/route';
import { GET as health } from '@/app/api/health/route';

function req(secret?: string) {
  const headers = new Map<string, string>();
  if (secret !== undefined) headers.set('x-cron-secret', secret);
  return { headers } as unknown as NextRequest;
}

function bearerReq(secret: string) {
  const headers = new Map<string, string>([['authorization', `Bearer ${secret}`]]);
  return { headers } as unknown as NextRequest;
}

describe('VC-3.6: missing CRON_SECRET alarms fail-closed instead of a silent 401 loop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isRazorpayConfigured.mockResolvedValue(true);
    process.env.RAZORPAY_KEY_ID = 'rzp_test_unit';
  });

  it('classifies an unconfigured secret as a 503 configuration error, not 401', () => {
    delete process.env.CRON_SECRET;
    const res = checkCronAuth(req('anything'));
    expect(res.ok).toBe(false);
    expect(res.status).toBe(503);
    expect(res.error).toContain('CRON_SECRET');
  });

  it('still returns 401 for a wrong secret when one IS configured', () => {
    process.env.CRON_SECRET = 'right';
    expect(checkCronAuth(req('wrong'))).toMatchObject({ ok: false, status: 401, error: 'Unauthorized' });
    expect(checkCronAuth(req())).toMatchObject({ ok: false, status: 401 });
    expect(checkCronAuth(req('right'))).toMatchObject({ ok: true, status: 200 });
  });

  it('P20: accepts the Vercel cron Authorization: Bearer header', () => {
    process.env.CRON_SECRET = 'right';
    expect(checkCronAuth(bearerReq('right'))).toMatchObject({ ok: true, status: 200 });
    expect(checkCronAuth(bearerReq('wrong'))).toMatchObject({ ok: false, status: 401 });
  });

  it('reports health as degraded when CRON_SECRET is unset', () => {
    delete process.env.CRON_SECRET;
    expect(getCronConfigStatus()).toMatchObject({ configured: false, degraded: true });
    process.env.CRON_SECRET = 'x';
    expect(getCronConfigStatus()).toMatchObject({ configured: true, degraded: false });
    delete process.env.CRON_SECRET;
  });

  it('GET /api/health surfaces the degraded cron config', async () => {
    delete process.env.CRON_SECRET;
    const res = await health();
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.checks.cron.configured).toBe(false);

    process.env.CRON_SECRET = 'x';
    const okRes = await health();
    const okBody = await okRes.json();
    expect(okRes.status).toBe(200);
    expect(okBody.status).toBe('ok');
  });

  it('fails the recover-refunds cron with a 503 configuration error when CRON_SECRET is unset', async () => {
    delete process.env.CRON_SECRET;
    const res = await recoverRefunds(req('anything'));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.error).toContain('CRON_SECRET');
    expect(mocks.runRefundRecovery).not.toHaveBeenCalled();
  });

  it('runs the refund sweep once the secret is configured', async () => {
    process.env.CRON_SECRET = 'cron_test_secret';
    mocks.runRefundRecovery.mockResolvedValue({ success: true, recovered: 1, reverted: 0, autoRefunded: 1 });
    const res = await recoverRefunds(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(mocks.runRefundRecovery).toHaveBeenCalledTimes(1);
  });
});
