import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true })),
  verifyRiderToken: vi.fn(async () => ({
    success: true,
    session: { id: '22222222-2222-4222-8222-222222222222', phone: '9999999999', name: 'Rider' },
  })),
  verifyRiderSession: vi.fn(async () => ({ success: true })),
  signRiderSession: vi.fn(async () => 'token'),
}));
vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: () => true,
  getRestoCoordinates: () => ({ lat: 24.79, lng: 79.35 }),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn() },
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(async () => null),
  getGoogleMapsTripRouteData: vi.fn(async () => null),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));

import { acceptOrder, getOffersForRider, getRiderPendingReturns } from '@/app/actions/riderActions.server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '44444444-4444-4444-8444-444444444444';
const in30min = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const nowIso = new Date().toISOString();

interface QueryResult { data?: unknown; count?: number; error?: unknown }

function chain(result: QueryResult) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'in', 'not', 'order', 'limit']) {
    q[method] = vi.fn(() => q);
  }
  q.update = vi.fn(() => q);
  q.single = vi.fn(async () => result);
  q.maybeSingle = vi.fn(async () => result);
  (q as { then: (resolve: (value: QueryResult) => void) => void }).then = (resolve) => resolve(result);
  return q;
}

function programDb(script: Record<string, QueryResult[]>): void {
  const queues: Record<string, QueryResult[]> = Object.fromEntries(
    Object.entries(script).map(([table, results]) => [table, [...results]]),
  );
  vi.mocked(supabaseAdmin.from).mockImplementation((table: string) => {
    const result = queues[table]?.shift() ?? { data: null, error: null };
    return chain(result) as unknown as ReturnType<typeof supabaseAdmin.from>;
  });
}

function pendingReturn(tenantId: string) {
  return { id: 'ret1', status: 'pending', restaurant_id: tenantId };
}

function riderRow(opts: {
  tenantId: string;
  returns?: Array<{ id: string; status: string; restaurant_id: string }>;
  isOnline?: boolean;
}) {
  return {
    data: {
      id: RIDER_ID,
      phone: '9999999999',
      is_online: opts.isOnline ?? true,
      rider_memberships: [{ id: 'm1', restaurant_id: opts.tenantId, status: 'active' }],
      order_returns: opts.returns ?? [],
    },
    error: null,
  };
}

function membershipOnly(tenantId: string) {
  return {
    data: { id: RIDER_ID, rider_memberships: [{ id: 'm1', restaurant_id: tenantId, status: 'active' }] },
    error: null,
  };
}

function acceptScript(opts: {
  tenantId: string;
  pendingReturns?: Array<{ id: string; status: string; restaurant_id: string }>;
}): Record<string, QueryResult[]> {
  return {
    riders: [
      membershipOnly(opts.tenantId),
      riderRow({ tenantId: opts.tenantId, returns: opts.pendingReturns }),
    ],
    orders: [
      { data: { rider_id: null, rapido_booked_at: null, restaurant_id: opts.tenantId }, error: null },
      {
        data: {
          distance_km: 3, duration_seconds: 600, lat: 24.81, lng: 79.36,
          prep_deadline: in30min, created_at: nowIso, rider_earning: 100, delivery_fee: 100,
        },
        error: null,
      },
      { data: [], error: null },
      { data: [{ id: ORDER_ID }], error: null },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('rider pending-return gate (S2-07)', () => {
  it('blocks acceptOrder while this tenant has a pending handback', async () => {
    programDb(acceptScript({
      tenantId: TENANT_A,
      pendingReturns: [pendingReturn(TENANT_A)],
    }));

    const res = await acceptOrder('session-token', ORDER_ID, RIDER_ID);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/returning/i);
  });

  it('a pending return at another tenant does not block accept at the active tenant', async () => {
    programDb(acceptScript({
      tenantId: TENANT_A,
      pendingReturns: [pendingReturn(TENANT_B)],
    }));

    const res = await acceptOrder('session-token', ORDER_ID, RIDER_ID);
    expect(res.success).toBe(true);
  });

  it('getOffersForRider returns no offers while this tenant has a pending return', async () => {
    programDb({
      riders: [riderRow({ tenantId: TENANT_A, returns: [pendingReturn(TENANT_A)] })],
    });

    const res = await getOffersForRider('session-token');
    expect(res.success).toBe(true);
    expect(res.data).toEqual([]);
  });

  it('getOffersForRider ignores a pending return at another tenant', async () => {
    programDb({
      riders: [riderRow({ tenantId: TENANT_A, returns: [pendingReturn(TENANT_B)] })],
      orders: [
        { data: [], error: null },
        {
          data: [{
            id: ORDER_ID, lat: 24.81, lng: 79.36, distance_km: 3, duration_seconds: 600,
            prep_deadline: in30min, order_status: 'preparing', created_at: nowIso,
            rapido_booked_at: null,
          }],
          error: null,
        },
      ],
      rider_offer_rejections: [{ data: [], error: null }],
    });

    const res = await getOffersForRider('session-token');
    expect(res.success).toBe(true);
    expect(res.data?.map((o) => o.id)).toEqual([ORDER_ID]);
  });

  it('getRiderPendingReturns maps rows scoped to the rider active tenant', async () => {
    const captured: Array<Record<string, unknown>> = [];
    const queues: Record<string, QueryResult[]> = {
      riders: [membershipOnly(TENANT_A)],
      order_returns: [{
        data: [{ id: 'ret1', order_id: ORDER_ID, created_at: nowIso }],
        error: null,
      }],
    };
    vi.mocked(supabaseAdmin.from).mockImplementation((table: string) => {
      const result = queues[table]?.shift() ?? { data: null, error: null };
      const q = chain(result);
      captured.push(q);
      return q as unknown as ReturnType<typeof supabaseAdmin.from>;
    });

    const rows = await getRiderPendingReturns('session-token');
    expect(rows).toEqual([{ returnId: 'ret1', orderId: ORDER_ID, createdAt: nowIso }]);

    const gate = captured.find((q) => {
      const eq = q.eq as unknown as { mock: { calls: Array<[string, unknown]> } };
      return eq.mock.calls.some(([column]) => column === 'status');
    });
    expect(gate).toBeDefined();
    const eqCalls = (gate!.eq as unknown as { mock: { calls: Array<[string, unknown]> } }).mock.calls;
    expect(eqCalls).toContainEqual(['restaurant_id', TENANT_A]);
    expect(eqCalls).toContainEqual(['status', 'pending']);
  });

  it('getRiderPendingReturns is empty for an invalid session', async () => {
    programDb({ riders: [membershipOnly(TENANT_A)] });
    const { verifyRiderToken } = await import('@/lib/auth');
    vi.mocked(verifyRiderToken).mockResolvedValueOnce({ success: false });

    const rows = await getRiderPendingReturns('bad-token');
    expect(rows).toEqual([]);
  });

  it('getRiderPendingReturns is empty without an active membership', async () => {
    programDb({ riders: [{ data: { id: RIDER_ID, rider_memberships: [] }, error: null }] });

    const rows = await getRiderPendingReturns('session-token');
    expect(rows).toEqual([]);
    expect(vi.mocked(supabaseAdmin.from)).not.toHaveBeenCalledWith('order_returns');
  });
});
