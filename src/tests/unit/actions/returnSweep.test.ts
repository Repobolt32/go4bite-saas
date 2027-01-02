import { describe, it, expect, vi, beforeEach } from 'vitest';

const supabaseMocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const tenantMocks = vi.hoisted(() => ({
  queries: new Map<string, Array<{ data?: unknown; error?: unknown }>>(),
  updates: [] as Array<{ tenantId: string; patch: Record<string, unknown> }>,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: supabaseMocks.from, rpc: supabaseMocks.rpc },
}));

interface ChainResult { data?: unknown; error?: unknown }

function chain(result: ChainResult) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'not', 'lt', 'gte', 'limit', 'order']) {
    q[method] = vi.fn(() => q);
  }
  (q as { then: (resolve: (value: ChainResult) => void) => void }).then = (resolve) => resolve(result);
  return q;
}

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: (tenantId: string) => {
    const next = (): ChainResult => tenantMocks.queries.get(tenantId)?.shift() ?? { data: null, error: null };
    const builder = () => {
      const q: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'in', 'is', 'not', 'lt', 'gte', 'limit', 'order']) {
        q[method] = vi.fn(() => q);
      }
      (q as { then: (resolve: (value: ChainResult) => void) => void }).then = (resolve) => resolve(next());
      return q;
    };
    return {
      select: vi.fn(() => builder()),
      update: vi.fn((_table: string, patch: Record<string, unknown>) => {
        tenantMocks.updates.push({ tenantId, patch });
        return builder();
      }),
    };
  },
}));

import { sweepStaleReturns } from '@/lib/returnSweep';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

beforeEach(() => {
  vi.clearAllMocks();
  tenantMocks.queries.clear();
  tenantMocks.updates.length = 0;
  supabaseMocks.from.mockImplementation((table: string) => {
    if (table === 'restaurants') {
      return chain({ data: [{ id: 'tenant-a' }, { id: 'tenant-b' }], error: null });
    }
    return chain({ data: null, error: null });
  });
  supabaseMocks.rpc.mockResolvedValue({ data: 1, error: null });
});

describe('sweepStaleReturns (S2-07)', () => {
  it('uses the shared env-defaulted 20-minute window', () => {
    expect(RETURN_FORCE_CLOSE_MINUTES).toBe(20);
  });

  it('resolves a handed-back return as returned, never force-closed or penalized', async () => {
    tenantMocks.queries.set('tenant-a', [
      { data: [{ id: 'ret-handback' }], error: null },
      { data: [{ id: 'ret-handback' }], error: null },
    ]);
    tenantMocks.queries.set('tenant-b', [
      { data: [], error: null },
    ]);

    const result = await sweepStaleReturns({ now: new Date('2026-12-12T12:00:00Z') });

    expect(result).toEqual({ returned: 1, forceClosed: 2 });
    expect(tenantMocks.updates).toHaveLength(1);
    expect(tenantMocks.updates[0]).toEqual({
      tenantId: 'tenant-a',
      patch: {
        status: 'returned',
        confirmed_by: 'system_auto_close',
        confirmed_at: '2026-12-12T12:00:00.000Z',
      },
    });
    expect(tenantMocks.updates[0].patch.penalty_amount).toBeUndefined();
    expect(supabaseMocks.rpc).toHaveBeenCalledWith('force_close_stale_returns', {
      p_restaurant_id: 'tenant-a',
      p_timeout_minutes: RETURN_FORCE_CLOSE_MINUTES,
    });
    expect(supabaseMocks.rpc).toHaveBeenCalledWith('force_close_stale_returns', {
      p_restaurant_id: 'tenant-b',
      p_timeout_minutes: RETURN_FORCE_CLOSE_MINUTES,
    });
  });

  it('force-closes only the returns without handback proof', async () => {
    tenantMocks.queries.set('tenant-a', [{ data: [], error: null }]);
    tenantMocks.queries.set('tenant-b', [{ data: [], error: null }]);

    const result = await sweepStaleReturns();

    expect(result).toEqual({ returned: 0, forceClosed: 2 });
    expect(tenantMocks.updates).toHaveLength(0);
    expect(supabaseMocks.rpc).toHaveBeenNthCalledWith(1, 'force_close_stale_returns', {
      p_restaurant_id: 'tenant-a',
      p_timeout_minutes: RETURN_FORCE_CLOSE_MINUTES,
    });
    expect(supabaseMocks.rpc).toHaveBeenNthCalledWith(2, 'force_close_stale_returns', {
      p_restaurant_id: 'tenant-b',
      p_timeout_minutes: RETURN_FORCE_CLOSE_MINUTES,
    });
  });

  it('only enumerates active tenants', async () => {
    tenantMocks.queries.set('tenant-a', [{ data: [], error: null }]);
    tenantMocks.queries.set('tenant-b', [{ data: [], error: null }]);

    await sweepStaleReturns();

    const restaurantChain = supabaseMocks.from.mock.results[0]?.value as {
      eq: ReturnType<typeof vi.fn>;
    };
    expect(restaurantChain.eq).toHaveBeenCalledWith('status', 'active');
  });

  it('surfaces a sweep failure instead of reporting success', async () => {
    supabaseMocks.rpc.mockResolvedValue({ data: null, error: { message: 'DB down' } });
    await expect(sweepStaleReturns()).rejects.toThrow('DB down');
  });
});
