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

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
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

vi.mock('@/app/actions/distanceActions', () => ({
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
import { buildOrderSearchOrClause } from '@/lib/orderSearch';

const ORDER_ID = '11111111-2222-3333-4444-555555555555';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const BATCH_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

// Awaitable + chainable terminal for the list query
// (select -> is -> order -> limit -> [eq | lte | or]).
function listTerminal(captured: { orClause?: string; eqArgs: unknown[][] }) {
  const terminal = {
    eq: (...args: unknown[]) => {
      captured.eqArgs.push(args);
      return terminal;
    },
    lte: () => terminal,
    or: (clause: string) => {
      captured.orClause = clause;
      return Promise.resolve({ data: [], error: null });
    },
    then: (onFulfilled: (v: { data: never[]; error: null }) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(onFulfilled),
  };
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
    mocks.mockFrom.mockReturnValue({
      select: () => ({ is: () => ({ order: () => ({ limit: () => listTerminal(captured) }) }) }),
    });

    const result = await getOrdersForOwner(undefined, '999 ,(744');

    expect(result.success).toBe(true);
    // Delimiters stripped before reaching PostgREST — the clause is intact.
    expect(captured.orClause).toBe(buildOrderSearchOrClause('999 744'));
    expect(captured.orClause).not.toContain('),');
  });

  it('should not add any .or() clause without a query', async () => {
    const captured: { orClause?: string; eqArgs: unknown[][] } = { eqArgs: [] };
    mocks.mockFrom.mockReturnValue({
      select: () => ({ is: () => ({ order: () => ({ limit: () => listTerminal(captured) }) }) }),
    });

    await getOrdersForOwner();
    expect(captured.orClause).toBeUndefined();
  });

  it('should keep the status filter working alongside the query', async () => {
    const captured: { orClause?: string; eqArgs: unknown[][] } = { eqArgs: [] };
    mocks.mockFrom.mockReturnValue({
      select: () => ({ is: () => ({ order: () => ({ limit: () => listTerminal(captured) }) }) }),
    });

    await getOrdersForOwner('ready', '999');
    expect(captured.eqArgs).toContainEqual(['order_status', 'ready']);
    expect(captured.orClause).toBe(buildOrderSearchOrClause('999'));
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
    // R-7: solo rider-assigned dispatch now lands awaiting_pickup_otp and issues OTP; offline guard still skipped for solos
    const updated = { id: ORDER_ID, order_status: 'awaiting_pickup_otp', manual_dispatch: true };
    let bulkPayload: Record<string, unknown> | null = null;
    const otpUpserts: unknown[] = [];
    let orderCall = 0;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return {
          upsert: (row: unknown) => {
            otpUpserts.push(...(row as unknown[]));
            return Promise.resolve({ error: null });
          },
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'orders') {
        orderCall++;
        if (orderCall === 1) {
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
                      restaurant_id: 'tenant-a',
                    },
                    error: null,
                  }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return {
          update: (payload: unknown) => {
            bulkPayload = payload as Record<string, unknown>;
            return {
              in: () => ({
                eq: () => ({
                  select: () => Promise.resolve({ data: [updated], error: null }),
                }),
              }),
            };
          },
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect((result as { code?: string }).code).toBeUndefined();
    expect(bulkPayload).toEqual(expect.objectContaining({ order_status: 'awaiting_pickup_otp', manual_dispatch: true }));
    expect((bulkPayload as Record<string, unknown>).awaiting_pickup_otp_at).toBeTruthy();
    expect(otpUpserts.length).toBe(1);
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
