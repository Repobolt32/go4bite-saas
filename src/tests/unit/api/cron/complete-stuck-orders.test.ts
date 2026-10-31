import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  mockRpc: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    rpc: mocks.mockRpc,
  },
}));

const heartbeatMocks = vi.hoisted(() => ({ recordCronHeartbeat: vi.fn(async () => undefined) }));
vi.mock('@/lib/cronHeartbeat', () => ({ recordCronHeartbeat: heartbeatMocks.recordCronHeartbeat }));

import { GET } from '@/app/api/cron/complete-stuck-orders/route';

function req(secret?: string) {
  const headers = new Map<string, string>();
  if (secret !== undefined) headers.set('x-cron-secret', secret);
  return { headers } as unknown as NextRequest;
}

describe('cron complete-stuck-orders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
  });

  it('rejects without the cron secret', async () => {
    const res = await GET(req('wrong'));
    expect(res.status).toBe(401);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('fails loudly with 503 (configuration error) when no secret is configured', async () => {
    delete process.env.CRON_SECRET;
    const res = await GET(req('anything'));
    const body = await res.json();
    expect(res.status).toBe(503);
    expect(body.error).toContain('CRON_SECRET');
  });

  it('calls auto_complete_stuck_orders and returns count when authorized', async () => {
    mocks.mockRpc.mockResolvedValue({ data: 3, error: null });
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.completed).toBe(3);
    expect(mocks.mockRpc).toHaveBeenCalledWith('auto_complete_stuck_orders');
  });

  it('returns 500 when the RPC fails', async () => {
    mocks.mockRpc.mockResolvedValue({ data: null, error: { message: 'DB connection error' } });
    const res = await GET(req('cron_test_secret'));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('RPC failed');
  });

  it('F10: cron route still passes the scoping through to the RPC (name unchanged)', async () => {
    mocks.mockRpc.mockResolvedValue({ data: 0, error: null });
    const res = await GET(req('cron_test_secret'));
    expect(res.status).toBe(200);
    expect(mocks.mockRpc).toHaveBeenCalledWith('auto_complete_stuck_orders');
  });
});
