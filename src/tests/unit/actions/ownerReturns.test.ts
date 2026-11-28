import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));
vi.mock('@/lib/razorpay', () => ({ getRazorpayClient: vi.fn() }));
vi.mock('@/lib/tenant', () => ({
  requireTenantId: vi.fn(async () => '33333333-3333-4333-8333-333333333333'),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: vi.fn() },
}));

import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';

const ORDER = '22222222-2222-4222-8222-222222222222';

interface ReadChain {
  eq: () => ReadChain;
  single: () => Promise<{ data: unknown; error: unknown }>;
}

const readQuery = (data: unknown, error: unknown = null) => {
  // tenantDb consumes the first .eq('restaurant_id', …).
  const chain: ReadChain = {
    eq: () => chain,
    single: async () => ({ data, error }),
  };
  return { select: () => chain };
};

interface UpdateChain {
  eq: () => UpdateChain;
  then: (resolve: (value: { error: null }) => void) => void;
}

function updateQuery(captured: Record<string, unknown>[]) {
  return {
    update: (payload: Record<string, unknown>) => {
      captured.push(payload);
      const chain: UpdateChain = {
        eq: () => chain,
        then: (resolve) => resolve({ error: null }),
      };
      return chain;
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('confirmFoodReturn (Part C)', () => {
  it('marks a pending return as returned by the owner', async () => {
    const captured: Record<string, unknown>[] = [];
    mocks.from
      .mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending' }))
      .mockReturnValueOnce(updateQuery(captured));

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    expect(captured[0]).toEqual(expect.objectContaining({ status: 'returned', confirmed_by: 'owner' }));
  });

  it('errors when no return exists for the order', async () => {
    mocks.from.mockReturnValueOnce(readQuery(null, { message: 'not found' }));

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(false);
    expect(res.error).toContain('No return found');
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });
});

describe('forceCloseReturn (Part C)', () => {
  it('refuses to force-close before the timeout elapses', async () => {
    mocks.from.mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending', created_at: new Date().toISOString() }));

    const res = await forceCloseReturn(ORDER);

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/force-close after/i);
  });

  it('force-closes a stale pending return', async () => {
    const captured: Record<string, unknown>[] = [];
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    mocks.from
      .mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending', created_at: oldIso }))
      .mockReturnValueOnce(updateQuery(captured));

    const res = await forceCloseReturn(ORDER);

    expect(res.success).toBe(true);
    expect(captured[0]).toEqual(expect.objectContaining({ status: 'force_closed', confirmed_by: 'owner_force' }));
  });
});
