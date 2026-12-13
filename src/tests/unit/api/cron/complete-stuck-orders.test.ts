import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    rpc: mocks.mockRpc,
    from: mocks.mockFrom,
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

interface ChainResult { data?: unknown; error?: unknown }

function chain(result: ChainResult) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'not', 'lt', 'gte', 'limit', 'order']) {
    q[method] = vi.fn(() => q);
  }
  (q as { then: (resolve: (value: ChainResult) => void) => void }).then = (resolve) =>
    resolve(result);
  return q;
}

function mockTenants(ids: string[]) {
  mocks.mockFrom.mockReturnValue(chain({ data: ids.map((id) => ({ id })), error: null }));
}

describe('cron complete-stuck-orders', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CRON_SECRET = 'cron_test_secret';
    mockTenants(['tenant-a', 'tenant-b']);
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

  it('calls auto_complete_stuck_orders once per active tenant and sums the counts', async () => {
    mocks.mockRpc
      .mockResolvedValueOnce({ data: 3, error: null })
      .mockResolvedValueOnce({ data: 2, error: null });
    const res = await GET(req('cron_test_secret'));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.completed).toBe(5);
    expect(mocks.mockRpc).toHaveBeenNthCalledWith(1, 'auto_complete_stuck_orders', {
      p_restaurant_id: 'tenant-a',
    });
    expect(mocks.mockRpc).toHaveBeenNthCalledWith(2, 'auto_complete_stuck_orders', {
      p_restaurant_id: 'tenant-b',
    });
  });

  it('enumerates only active tenants', async () => {
    mocks.mockRpc.mockResolvedValue({ data: 0, error: null });
    await GET(req('cron_test_secret'));
    const restaurantChain = mocks.mockFrom.mock.results[0]?.value as {
      eq: ReturnType<typeof vi.fn>;
    };
    expect(mocks.mockFrom).toHaveBeenCalledWith('restaurants');
    expect(restaurantChain.eq).toHaveBeenCalledWith('status', 'active');
  });

  it('returns 500 when the tenant read fails', async () => {
    mocks.mockFrom.mockReturnValue(chain({ data: null, error: { message: 'DB down' } }));
    const res = await GET(req('cron_test_secret'));
    expect(res.status).toBe(500);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('returns 500 when a tenant RPC fails', async () => {
    mocks.mockRpc.mockResolvedValue({ data: null, error: { message: 'DB connection error' } });
    const res = await GET(req('cron_test_secret'));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('RPC failed');
  });
});
