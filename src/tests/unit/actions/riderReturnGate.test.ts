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
vi.mock('@/lib/tenant', () => ({
  getTenantSlugFromHeaders: vi.fn(async () => 'test-resto'),
  resolveTenantBySlug: vi.fn(async () => ({ id: 'tenant-1' })),
  resolveRiderTenantId: vi.fn(async () => 'tenant-1'),
  requireTenantId: vi.fn(async () => 'tenant-1'),
}));
vi.mock('@/lib/restoLocation', () => ({
  getTenantCoordinates: vi.fn(async () => ({ lat: 24.79, lng: 79.35 })),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn() },
}));
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(async () => null),
  getGoogleMapsTripRouteData: vi.fn(async () => null),
}));

import { acceptOrder, getOffersForRider, getRiderPendingReturns } from '@/app/actions/riderActions.server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const in30min = new Date(Date.now() + 30 * 60 * 1000).toISOString();
const nowIso = new Date().toISOString();

interface QueryFinal { data?: unknown; count?: number; error?: unknown }

/** Chainable query whose every link returns itself and whose tail is awaitable. */
function chain(final: QueryFinal) {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'in', 'not', 'order', 'limit']) q[m] = vi.fn(() => q);
  q.update = vi.fn(() => q);
  q.single = vi.fn(async () => final);
  (q as { then: (r: (f: QueryFinal) => void) => void }).then = (resolve) => resolve(final);
  return q;
}

type ReturnRow = { id: string; order_id: string; created_at: string | null };

function programDb(opts: { pendingReturns: ReturnRow[]; ordersSeq?: QueryFinal[] }) {
  const ordersSeq = [...(opts.ordersSeq ?? [])];
  vi.mocked(supabaseAdmin.from).mockImplementation((table: string) => {
    if (table === 'riders') {
      // The gate reads pending returns from an `order_returns(id, status)` embed.
      return chain({
        data: {
          id: RIDER_ID,
          phone: '9999999999',
          is_online: true,
          is_active: true,
          order_returns: opts.pendingReturns.map((r) => ({ id: r.id, status: 'pending' })),
        },
        error: null,
      });
    }
    if (table === 'orders') {
      const next = ordersSeq.shift();
      if (!next) throw new Error('unexpected extra orders query');
      return chain(next);
    }
    if (table === 'order_returns') {
      return chain({ data: opts.pendingReturns, count: opts.pendingReturns.length, error: null });
    }
    throw new Error(`unexpected table: ${table}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('rider pending-return gate (Part C)', () => {
  it('blocks acceptOrder while a food-return handback is pending', async () => {
    programDb({
      pendingReturns: [{ id: 'ret1', order_id: ORDER_ID, created_at: nowIso }],
      ordersSeq: [
        { data: { rider_id: null, rapido_booked_at: null }, error: null },
        {
          data: {
            distance_km: 3, duration_seconds: 600, lat: 24.81, lng: 79.36,
            prep_deadline: in30min, created_at: nowIso, rider_earning: 100,
          },
          error: null,
        },
      ],
    });

    const res = await acceptOrder('session-token', ORDER_ID, RIDER_ID);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/returning/i);
  });

  it('getOffersForRider returns no offers while a return is pending', async () => {
    programDb({ pendingReturns: [{ id: 'ret1', order_id: ORDER_ID, created_at: nowIso }] });

    const res = await getOffersForRider('session-token');
    expect(res.success).toBe(true);
    expect(res.data).toEqual([]);
  });

  it('getRiderPendingReturns maps rows for the rider', async () => {
    programDb({ pendingReturns: [{ id: 'ret1', order_id: ORDER_ID, created_at: nowIso }] });

    const rows = await getRiderPendingReturns('session-token');
    expect(rows).toEqual([{ returnId: 'ret1', orderId: ORDER_ID, createdAt: nowIso }]);
  });

  it('getRiderPendingReturns is empty for an invalid session', async () => {
    programDb({ pendingReturns: [] });
    const { verifyRiderToken } = await import('@/lib/auth');
    vi.mocked(verifyRiderToken).mockResolvedValueOnce({ success: false });

    const rows = await getRiderPendingReturns('bad-token');
    expect(rows).toEqual([]);
  });
});
