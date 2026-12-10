import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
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

const tenantMock = vi.hoisted(() => ({
  requireTenant: vi.fn(async () => ({
    id: 'tenant-1',
    slug: 'demo',
    name: 'Demo',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  })),
}));

vi.mock('@/lib/tenant', () => ({
  requireTenant: tenantMock.requireTenant,
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  getDeploymentTenantId: vi.fn(async () => null),
  PaymentTenantError: class PaymentTenantError extends Error {},
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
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

vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: vi.fn().mockResolvedValue(null),
}));

import {
  getOrdersForOwner,
  dispatchOrder,
  getRiderInfoById,
} from '@/app/actions/ownerActions';
import { requireTenant, TenantResolutionError } from '@/lib/tenant';
import { buildOrderSearchOrClause } from '@/lib/orderSearch';

const ORDER_ID = '11111111-2222-3333-4444-555555555555';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const BATCH_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

// Awaitable + chainable list query fake:
// select -> eq -> is -> order -> limit -> [eq | lte | or].
function listTerminal(captured: { orClause?: string; eqArgs: unknown[][] }) {
  const terminal: Record<string, unknown> = {};
  terminal.select = () => terminal;
  terminal.eq = (...args: unknown[]) => {
    captured.eqArgs.push(args);
    return terminal;
  };
  terminal.is = () => terminal;
  terminal.order = () => terminal;
  terminal.limit = () => terminal;
  terminal.lte = () => terminal;
  terminal.or = (clause: string) => {
    captured.orClause = clause;
    return terminal;
  };
  terminal.then = (onFulfilled: (v: { data: never[]; error: null }) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(onFulfilled);
  return terminal;
}

function singleRow(data: unknown) {
  return {
    select: () => ({
      eq: () => ({ single: () => Promise.resolve({ data, error: null }) }),
    }),
  };
}

describe('getOrdersForOwner query filter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  it('should apply the sanitized .or() clause when a query is given', async () => {
    const captured: { orClause?: string; eqArgs: unknown[][] } = { eqArgs: [] };
    mocks.mockFrom.mockReturnValue(listTerminal(captured));

    const result = await getOrdersForOwner(undefined, '999 ,(744');

    expect(result.success).toBe(true);
    // Delimiters stripped before reaching PostgREST — the clause is intact.
    expect(captured.orClause).toBe(buildOrderSearchOrClause('999 744'));
    expect(captured.orClause).not.toContain('),');
  });

  it('should not add any .or() clause without a query', async () => {
    const captured: { orClause?: string; eqArgs: unknown[][] } = { eqArgs: [] };
    mocks.mockFrom.mockReturnValue(listTerminal(captured));

    await getOrdersForOwner();
    expect(captured.orClause).toBeUndefined();
  });

  it('should keep the status filter working alongside the query', async () => {
    const captured: { orClause?: string; eqArgs: unknown[][] } = { eqArgs: [] };
    mocks.mockFrom.mockReturnValue(listTerminal(captured));

    await getOrdersForOwner('ready', '999');
    expect(captured.eqArgs).toContainEqual(['order_status', 'ready']);
    expect(captured.orClause).toBe(buildOrderSearchOrClause('999'));
  });

  it('S1-02: scopes the owner order list to the path tenant', async () => {
    const captured: { orClause?: string; eqArgs: unknown[][] } = { eqArgs: [] };
    mocks.mockFrom.mockReturnValue(listTerminal(captured));

    const result = await getOrdersForOwner();

    expect(result.success).toBe(true);
    expect(captured.eqArgs).toContainEqual(['restaurant_id', 'tenant-1']);
  });

  it('S1-02: fails closed instead of listing every tenant when none resolves', async () => {
    vi.mocked(requireTenant).mockRejectedValueOnce(
      new TenantResolutionError('Unknown restaurant')
    );

    const result = await getOrdersForOwner();

    expect(result.success).toBe(false);
    expect(result.error).toBe('Unknown restaurant');
    expect(mocks.mockFrom).not.toHaveBeenCalled();
  });
});

describe('dispatchOrder offline refusal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  function mockOrderAndRider(orderRow: unknown, riderRow: unknown) {
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'riders') return singleRow(riderRow);
      return singleRow(orderRow);
    });
  }

  it('should refuse a batched trip for an offline rider with code RIDER_OFFLINE', async () => {
    mockOrderAndRider(
      { id: ORDER_ID, order_status: 'ready', rider_id: RIDER_ID, batch_id: BATCH_ID },
      { name: 'Rider X', is_online: false, is_active: true },
    );

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect((result as { code?: string }).code).toBe('RIDER_OFFLINE');
    expect((result as { riderName?: string | null }).riderName).toBe('Rider X');
    expect(result.error).toContain('offline');
  });

  it('should refuse a batched trip for an inactive rider with code RIDER_OFFLINE', async () => {
    mockOrderAndRider(
      { id: ORDER_ID, order_status: 'ready', rider_id: RIDER_ID, batch_id: BATCH_ID },
      { name: 'Rider Y', is_online: true, is_active: false },
    );

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect((result as { code?: string }).code).toBe('RIDER_OFFLINE');
  });

  it('should still allow a SOLO dispatch for an offline rider (documented asymmetry: E4 guards batched trips only)', async () => {
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'orders') {
        return {
          select: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    id: ORDER_ID,
                    order_status: 'ready',
                    rider_id: RIDER_ID,
                    batch_id: null,
                    restaurant_id: 'rest-1',
                  },
                  error: null,
                }),
            }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'order_pickup_codes') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: { order_id: ORDER_ID },
                  error: null,
                }),
            }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
    });

    mocks.mockRpc.mockResolvedValueOnce({
      data: [{ order_id: ORDER_ID, dispatched: true }],
      error: null,
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(result.dispatchedVia).toBe('rider');
    expect((result as { code?: string }).code).toBeUndefined();
    expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_pickup_order', {
      p_order_ids: [ORDER_ID],
      p_dispatched_by: 'owner',
    });
  });
});

describe('getRiderInfoById presence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  it('should return is_online alongside name and phone', async () => {
    mocks.mockFrom.mockReturnValue(
      singleRow({ name: 'Rider X', phone: '9990000000', is_online: false }),
    );

    const info = await getRiderInfoById(RIDER_ID);

    expect(info).toEqual({ name: 'Rider X', phone: '9990000000', is_online: false });
  });

  it('should surface a null presence when the column is missing', async () => {
    mocks.mockFrom.mockReturnValue(singleRow({ name: 'Rider X', phone: '9990000000' }));

    const info = await getRiderInfoById(RIDER_ID);

    expect(info?.is_online).toBeNull();
  });
});
