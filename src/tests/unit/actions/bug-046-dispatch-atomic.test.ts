import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
  mockRevalidatePath: vi.fn(),
  mockEnsureRoute: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: mocks.mockEnsureRoute,
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.mockRevalidatePath,
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({ payments: { fetch: vi.fn() } })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
}));

vi.mock('@/lib/batchDissolution', () => ({
  dissolveBatchForOrder: vi.fn(async () => ({ success: true })),
  isInvalidPrePickupBatch: vi.fn(async () => false),
  soloMetricsForInvalidPrePickupBatch: vi.fn(async () => null),
}));

import { dispatchOrder } from '@/app/actions/ownerActions';

const ORDER_ID = '11111111-2222-3333-4444-555555555555';
const SIBLING_ID = '22222222-3333-4444-5555-666666666666';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const TENANT_ID = 'tenant-1';

vi.mock('@/lib/requestTenant', () => ({
  resolveOrderTenant: vi.fn(async () => ({ tenantId: TENANT_ID, source: 'path' })),
}));

describe('BUG-046 atomic per-parcel dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  function setupMocks(opts: {
    batched: boolean;
    rpcRows: Array<{ order_id: string; dispatched: boolean; reason?: string }>;
  }) {
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'riders') {
        return {
          select: () => ({
            eq: () => ({
              single: () => Promise.resolve({ data: { is_online: true, is_active: true }, error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'orders') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({
                  data: {
                    id: ORDER_ID,
                    order_status: 'ready',
                    rider_id: RIDER_ID,
                    batch_id: opts.batched ? 'batch-1' : null,
                    restaurant_id: TENANT_ID,
                  },
                  error: null,
                }),
              }),
            }),
          }),
        } as never;
      }
      if (table === 'order_pickup_codes') {
        const chain: Record<string, unknown> = {};
        chain['eq'] = () => chain;
        chain['is'] = () => chain;
        chain['maybeSingle'] = () => Promise.resolve({ data: { order_id: ORDER_ID }, error: null });
        return {
          select: () => chain,
          upsert: () => Promise.resolve({ error: null }),
        } as never;
      }
      return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }) } as never;
    });

    mocks.mockRpc.mockResolvedValueOnce({
      data: opts.rpcRows,
      error: null,
    });
  }

  it('dispatches only the selected parcel in one RPC call (atomic per parcel)', async () => {
    setupMocks({
      batched: true,
      rpcRows: [{ order_id: ORDER_ID, dispatched: true, reason: 'dispatched' }],
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(result.dispatchedVia).toBe('rider');
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_order_pickup', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_ID,
      p_dispatched_by: 'owner',
    });
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith(ORDER_ID);
    expect(mocks.mockEnsureRoute).not.toHaveBeenCalledWith(SIBLING_ID);
  });

  it('returns success:false when the RPC reports the selected parcel not dispatched', async () => {
    setupMocks({
      batched: true,
      rpcRows: [{ order_id: ORDER_ID, dispatched: false, reason: 'invalid_state' }],
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Order is not ready to dispatch');
  });

  it('returns success:false when the RPC returns zero rows', async () => {
    setupMocks({ batched: true, rpcRows: [] });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Order is not ready to dispatch');
  });

  it('solo dispatch uses the same single-parcel RPC', async () => {
    setupMocks({
      batched: false,
      rpcRows: [{ order_id: ORDER_ID, dispatched: true, reason: 'dispatched' }],
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(result.dispatchedVia).toBe('rider');
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_order_pickup', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_ID,
      p_dispatched_by: 'owner',
    });
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith(ORDER_ID);
  });
});
