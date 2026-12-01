import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  mockRpc: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { rpc: mocks.mockRpc },
}));

const heartbeatMocks = vi.hoisted(() => ({
  recordCronHeartbeat: vi.fn(async () => undefined),
}));
vi.mock('@/lib/cronHeartbeat', () => ({
  recordCronHeartbeat: heartbeatMocks.recordCronHeartbeat,
}));

import { GET } from '@/app/api/cron/returns-sla/route';

function bearerReq(secret?: string): NextRequest {
  const headers = new Headers();
  if (secret !== undefined) headers.set('authorization', `Bearer ${secret}`);
  return { headers } as unknown as NextRequest;
}

function emptyReq(): NextRequest {
  return { headers: new Headers() } as unknown as NextRequest;
}

describe('cron returns-sla (R-6)', () => {
  const origCronSecret = process.env.CRON_SECRET;
  const origReturnMinutes = process.env.RETURN_FORCE_CLOSE_MINUTES;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
    delete process.env.RETURN_FORCE_CLOSE_MINUTES;
  });

  afterEach(() => {
    if (origCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = origCronSecret;
    if (origReturnMinutes === undefined) delete process.env.RETURN_FORCE_CLOSE_MINUTES;
    else process.env.RETURN_FORCE_CLOSE_MINUTES = origReturnMinutes;
    // Clear per-test override for test 2
    if (process.env.RETURN_FORCE_CLOSE_MINUTES === '25' && origReturnMinutes !== '25') {
      delete process.env.RETURN_FORCE_CLOSE_MINUTES;
      if (origReturnMinutes !== undefined) process.env.RETURN_FORCE_CLOSE_MINUTES = origReturnMinutes;
    }
    vi.clearAllMocks();
  });

  it('returns 401 when no Authorization header is present (CRON_SECRET set)', async () => {
    const res = await GET(emptyReq());
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe('Unauthorized');
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('authorized bearer calls rpc with p_timeout_minutes from env and returns 200 { ok: true, closed: N }', async () => {
    process.env.RETURN_FORCE_CLOSE_MINUTES = '25';
    mocks.mockRpc.mockResolvedValue({ data: 2, error: null });
    const res = await GET(bearerReq('cron_test_secret'));
    expect(mocks.mockRpc).toHaveBeenCalledWith('force_close_stale_returns', { p_timeout_minutes: 25 });
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; closed: number };
    expect(body).toEqual({ ok: true, closed: 2 });
  });

  it('returns 500 when rpc reports an error', async () => {
    mocks.mockRpc.mockResolvedValue({ data: null, error: { message: 'DB down' } });
    const res = await GET(bearerReq('cron_test_secret'));
    expect(res.status).toBe(500);
    const body = await res.json() as { error: string };
    expect(body.error).toBe('DB down');
    expect(heartbeatMocks.recordCronHeartbeat).toHaveBeenCalledWith('returns-sla', 'error', 'DB down');
  });

  it('returns 503 when CRON_SECRET is not configured', async () => {
    const saved = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    try {
      const res = await GET(bearerReq('anything'));
      expect(res.status).toBe(503);
      const body = await res.json() as { error: string };
      expect(body.error).toContain('CRON_SECRET');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    } finally {
      if (saved !== undefined) process.env.CRON_SECRET = saved;
    }
  });
});
