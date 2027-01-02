import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  purge: vi.fn(),
  recordCronHeartbeat: vi.fn(async () => undefined),
}));

vi.mock('@/lib/customerUnavailableRetention', () => ({
  purgeExpiredCustomerUnavailableEvidence: mocks.purge,
}));
vi.mock('@/lib/cronHeartbeat', () => ({ recordCronHeartbeat: mocks.recordCronHeartbeat }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { GET } from '@/app/api/cron/customer-unavailable-retention/route';

function req(secret?: string) {
  const headers = new Map<string, string>();
  if (secret === 'bearer') headers.set('authorization', 'Bearer bearer-secret');
  else if (secret !== undefined) headers.set('x-cron-secret', secret);
  return { headers } as unknown as NextRequest;
}

describe('cron customer-unavailable-retention', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
    mocks.purge.mockResolvedValue({ listed: 2, purged: 2, skipped: 0, failed: 0 });
  });

  it('rejects without the cron secret and does not purge', async () => {
    const res = await GET(req('wrong'));
    expect(res.status).toBe(401);
    expect(mocks.purge).not.toHaveBeenCalled();
    expect(mocks.recordCronHeartbeat).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req('anything'));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.error).toContain('CRON_SECRET');
    expect(mocks.purge).not.toHaveBeenCalled();
  });

  it('accepts the Vercel Authorization: Bearer header', async () => {
    process.env.CRON_SECRET = 'bearer-secret';
    const res = await GET(req('bearer'));
    expect(res.status).toBe(200);
    expect(mocks.purge).toHaveBeenCalledTimes(1);
  });

  it('purges and records an ok heartbeat with the summary', async () => {
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({ ok: true, listed: 2, purged: 2, skipped: 0, failed: 0 });
    expect(mocks.recordCronHeartbeat).toHaveBeenCalledWith(
      'customer-unavailable-retention',
      'ok',
      { listed: 2, purged: 2, skipped: 0, failed: 0 },
    );
  });

  it('returns 500 and records an error heartbeat when purge throws', async () => {
    mocks.purge.mockRejectedValue(new Error('db down'));
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(body.error).toBe('Customer-unavailable retention failed');
    expect(mocks.recordCronHeartbeat).toHaveBeenCalledWith(
      'customer-unavailable-retention',
      'error',
      'db down',
    );
  });
});
