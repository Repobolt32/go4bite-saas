import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sweepMocks = vi.hoisted(() => ({
  sweepStaleReturns: vi.fn(),
}));

vi.mock('@/lib/returnSweep', () => ({
  sweepStaleReturns: sweepMocks.sweepStaleReturns,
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

describe('cron returns-sla (S2-07)', () => {
  const origCronSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
    sweepMocks.sweepStaleReturns.mockResolvedValue({ returned: 2, forceClosed: 1 });
  });

  afterEach(() => {
    if (origCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = origCronSecret;
  });

  it('returns 401 when no Authorization header is present (CRON_SECRET set)', async () => {
    const res = await GET(emptyReq());
    expect(res.status).toBe(401);
    const body = await res.json() as { error: string };
    expect(body.error).toBe('Unauthorized');
    expect(sweepMocks.sweepStaleReturns).not.toHaveBeenCalled();
  });

  it('runs the fixed 120-minute sweep and reports returned + force-closed totals', async () => {
    const res = await GET(bearerReq('cron_test_secret'));
    expect(sweepMocks.sweepStaleReturns).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    const body = await res.json() as {
      ok: boolean; closed: number; returned: number; forceClosed: number;
    };
    expect(body).toEqual({ ok: true, closed: 3, returned: 2, forceClosed: 1 });
    expect(heartbeatMocks.recordCronHeartbeat).toHaveBeenCalledWith(
      'returns-sla',
      'ok',
      { returned: 2, forceClosed: 1 },
    );
  });

  it('returns 500 when the sweep throws', async () => {
    sweepMocks.sweepStaleReturns.mockRejectedValueOnce(new Error('DB down'));
    const res = await GET(bearerReq('cron_test_secret'));
    expect(res.status).toBe(500);
    const body = await res.json() as { error: string };
    expect(body.error).toBe('Returns SLA sweep failed');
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
      expect(sweepMocks.sweepStaleReturns).not.toHaveBeenCalled();
    } finally {
      if (saved !== undefined) process.env.CRON_SECRET = saved;
    }
  });

  it('the returns sweep is scheduled every minute', () => {
    const vercel = JSON.parse(readFileSync(resolve('vercel.json'), 'utf8')) as {
      crons: Array<{ path: string; schedule: string }>;
    };
    const entry = vercel.crons.find((c) => c.path === '/api/cron/returns-sla');
    expect(entry?.schedule).toBe('* * * * *');
  });
});
