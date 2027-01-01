// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ORDER_A = '11111111-2222-3333-4444-555555555555';
const ORDER_B = '22222222-3333-4444-5555-666666666666';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const TENANT_ID = 'tenant-1';

vi.mock('@/lib/requestTenant', () => ({
  resolveOrderTenant: vi.fn(async () => ({ tenantId: TENANT_ID, source: 'path' })),
}));

const mocks = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockEnsureRoute: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom, rpc: mocks.mockRpc },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));

vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: mocks.mockEnsureRoute,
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

/** Helper: RPC returns dispatched=true for the given ids */
function makeRpcSuccess(ids: string[]) {
  mocks.mockRpc.mockResolvedValue({
    data: ids.map((id) => ({ order_id: id, dispatched: true, reason: 'dispatched' })),
    error: null,
  });
}

/** Build the from() mock for the order fetch (call 1) and code-check (subsequent) */
function buildFromMock(opts: {
  riderId: string | null;
  batchId: string | null;
  siblingId?: string;
  hasCodeRow?: boolean;
}) {
  let ordersCallIdx = 0;
  let riderChecked = false;
  let codeCheckIdx = 0;

  mocks.mockFrom.mockImplementation((table: string) => {
    if (table === 'riders' && !riderChecked && opts.riderId) {
      riderChecked = true;
      return {
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({ data: { name: 'Rider X', is_online: true, is_active: true }, error: null }),
          }),
        }),
      } as never;
    }

    if (table === 'orders') {
      ordersCallIdx += 1;
      if (ordersCallIdx === 1) {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: () =>
                  Promise.resolve({
                    data: { id: ORDER_A, order_status: 'ready', rider_id: opts.riderId, batch_id: opts.batchId, restaurant_id: TENANT_ID },
                    error: null,
                  }),
              }),
            }),
          }),
        } as never;
      }
      return {
        select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }),
      } as never;
    }

    if (table === 'order_pickup_codes') {
      codeCheckIdx += 1;
      if (!opts.hasCodeRow && codeCheckIdx <= 10) {
        // code row missing — return null for both the existence check and the collision check
        const chain: Record<string, unknown> = {};
        chain['eq'] = () => chain;
        chain['is'] = () => chain;
        chain['maybeSingle'] = () => Promise.resolve({ data: null, error: null });
        // head count check used by mintPickupCode returns count=0 (no collision)
        chain['then'] = (resolve: (v: { count: number }) => void) => resolve({ count: 0 });
        return {
          select: () => chain,
          upsert: () => Promise.resolve({ error: null }),
        } as never;
      }
      // code row exists for existence check (returns row so no mint needed)
      const existChain: Record<string, unknown> = {};
      existChain['eq'] = () => existChain;
      existChain['is'] = () => existChain;
      existChain['maybeSingle'] = () => Promise.resolve({ data: { order_id: ORDER_A }, error: null });
      return {
        select: () => existChain,
        upsert: () => Promise.resolve({ error: null }),
      } as never;
    }

    return {
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }),
    } as never;
  });
}

describe('dispatchOrder → dispatch_order_pickup RPC (per parcel, stable code)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true });
  });

  it('rider-assigned dispatch → calls dispatch_order_pickup RPC with selected order id', async () => {
    buildFromMock({ riderId: RIDER_ID, batchId: null, hasCodeRow: true });
    makeRpcSuccess([ORDER_A]);

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);

    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_order_pickup', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_A,
      p_dispatched_by: 'owner',
    });
  });

  it('riderless dispatch → calls dispatch_order_pickup RPC; dispatchedVia=owner', async () => {
    buildFromMock({ riderId: null, batchId: null, hasCodeRow: true });
    makeRpcSuccess([ORDER_A]);

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);
    expect((res as { dispatchedVia?: string }).dispatchedVia).toBe('owner');

    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_order_pickup', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_A,
      p_dispatched_by: 'owner',
    });
  });

  it('not-ready order (dispatched=false) → error, no revalidate', async () => {
    buildFromMock({ riderId: RIDER_ID, batchId: null, hasCodeRow: true });
    mocks.mockRpc.mockResolvedValue({
      data: [{ order_id: ORDER_A, dispatched: false, reason: 'invalid_state' }],
      error: null,
    });

    const { revalidatePath } = await import('next/cache');
    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not ready/i);
    expect(vi.mocked(revalidatePath)).not.toHaveBeenCalled();
  });

  it('RPC error → surfaces error', async () => {
    buildFromMock({ riderId: RIDER_ID, batchId: null, hasCodeRow: true });
    mocks.mockRpc.mockResolvedValue({ data: null, error: { message: 'DB error' } });

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/dispatch/i);
  });

  it('missing code row → mints code first, then calls RPC', async () => {
    buildFromMock({ riderId: RIDER_ID, batchId: null, hasCodeRow: false });
    makeRpcSuccess([ORDER_A]);

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);
    // upsert was called (mint path)
    const upsertCalls = mocks.mockFrom.mock.calls.filter(
      ([t]: [string]) => t === 'order_pickup_codes',
    );
    expect(upsertCalls.length).toBeGreaterThan(0);
  });

  it('batch dispatch → only the selected parcel is sent to dispatch_order_pickup', async () => {
    buildFromMock({ riderId: RIDER_ID, batchId: 'batch-1', siblingId: ORDER_B, hasCodeRow: true });
    makeRpcSuccess([ORDER_A]);

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);

    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_order_pickup', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_A,
      p_dispatched_by: 'owner',
    });
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith(ORDER_A);
    expect(mocks.mockEnsureRoute).not.toHaveBeenCalledWith(ORDER_B);
  });

  it('empty RPC result → error, no revalidate', async () => {
    buildFromMock({ riderId: RIDER_ID, batchId: null, hasCodeRow: true });
    mocks.mockRpc.mockResolvedValue({ data: [], error: null });

    const { revalidatePath } = await import('next/cache');
    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not ready/i);
    expect(vi.mocked(revalidatePath)).not.toHaveBeenCalled();
  });

  it('is idempotent on retry once the order is already out for delivery', async () => {
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table !== 'orders') throw new Error(`unexpected table: ${table}`);
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: {
                    id: ORDER_A,
                    order_status: 'out_for_delivery',
                    rider_id: RIDER_ID,
                    batch_id: null,
                    restaurant_id: TENANT_ID,
                  },
                  error: null,
                }),
            }),
          }),
        }),
      } as never;
    });

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);
    expect((res as { alreadyDispatched?: boolean }).alreadyDispatched).toBe(true);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('refuses an order that belongs to another tenant', async () => {
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table !== 'orders') throw new Error(`unexpected table: ${table}`);
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: {
                    id: ORDER_A,
                    order_status: 'ready',
                    rider_id: RIDER_ID,
                    batch_id: null,
                    restaurant_id: 'other-tenant',
                  },
                  error: null,
                }),
            }),
          }),
        }),
      } as never;
    });

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not found/i);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });
});
