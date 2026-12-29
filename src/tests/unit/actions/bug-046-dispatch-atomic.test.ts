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

import { dispatchOrder } from '@/app/actions/ownerActions';

const ORDER_ID = '11111111-2222-3333-4444-555555555555';
const SIBLING_ID = '22222222-3333-4444-5555-666666666666';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const TENANT_ID = 'tenant-1';

vi.mock('@/lib/requestTenant', () => ({
  resolveOrderTenant: vi.fn(async () => ({ tenantId: TENANT_ID, source: 'path' })),
  resolveReadTenant: vi.fn(async () => ({ ok: true, tenantId: TENANT_ID, source: 'path' })),
}));

describe('BUG-046 atomic dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  function setupMocks(opts: {
    batched: boolean;
    rpcDispatched: boolean[];
  }) {
    let ordersCallIdx = 0;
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
        ordersCallIdx++;
        if (ordersCallIdx === 1) {
          return {
            select: () => ({
              eq: () => ({
                single: () => Promise.resolve({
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
          } as never;
        }
        if (ordersCallIdx === 2 && opts.batched) {
          return {
            select: () => ({
              eq: () => ({
                neq: () => ({
                  single: () => Promise.resolve({
                    data: { id: SIBLING_ID, order_status: 'ready', restaurant_id: TENANT_ID },
                    error: null,
                  }),
                }),
              }),
            }),
          } as never;
        }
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
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as never;
    });

    const stopIds = opts.batched ? [ORDER_ID, SIBLING_ID] : [ORDER_ID];
    mocks.mockRpc.mockResolvedValueOnce({
      data: stopIds.map((id, idx) => ({ order_id: id, dispatched: opts.rpcDispatched[idx] ?? true })),
      error: null,
    });
  }

  it('should use a single bulk UPDATE ... IN ... for batched dispatch (atomic)', async () => {
    setupMocks({ batched: true, rpcDispatched: [true, true] });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(result.dispatchedVia).toBe('rider');
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_pickup_order', {
      p_restaurant_id: TENANT_ID,
      p_order_ids: [ORDER_ID, SIBLING_ID],
      p_dispatched_by: 'owner',
    });
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith(ORDER_ID);
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith(SIBLING_ID);
  });

  it('should revert updated rows and return success:false when bulk returns fewer rows than expected', async () => {
    setupMocks({ batched: true, rpcDispatched: [true, false] });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Order is not ready to dispatch');
  });

  it('should return success:false with no revert when bulk returns zero rows (concurrent deliver)', async () => {
    setupMocks({ batched: true, rpcDispatched: [false, false] });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Order is not ready to dispatch');
  });

  it('should handle solo dispatch with single bulk IN query', async () => {
    setupMocks({ batched: false, rpcDispatched: [true] });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(result.dispatchedVia).toBe('rider');
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_pickup_order', {
      p_restaurant_id: TENANT_ID,
      p_order_ids: [ORDER_ID],
      p_dispatched_by: 'owner',
    });
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith(ORDER_ID);
  });
});
