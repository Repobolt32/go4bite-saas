import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn().mockResolvedValue({ success: true }),
}));
const tenantMocks = vi.hoisted(() => ({
  requestTenant: { kind: 'path', tenant: { id: 'tenant-a', slug: 'a' } } as unknown,
}));

vi.mock('@/lib/refundExecution', () => ({
  executeRefund: refundMocks.executeRefund,
  loadRazorpayClient: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));
vi.mock('@/lib/razorpay', () => ({ getRazorpayClient: vi.fn() }));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: vi.fn() },
}));
vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => tenantMocks.requestTenant),
  resolveOrderTenant: vi.fn(async () => null),
  resolveReadTenant: vi.fn(async () => ({ ok: true, tenantId: 'tenant-a', source: 'path' })),
}));

import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';

const ORDER = '22222222-2222-4222-8222-222222222222';
const TENANT = 'tenant-a';

type Result = { data?: unknown; error?: unknown };

function chain(result: Result) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'not', 'lt', 'gte', 'limit', 'order']) {
    q[method] = vi.fn(() => q);
  }
  q.update = vi.fn(() => q);
  q.single = vi.fn(async () => result);
  q.maybeSingle = vi.fn(async () => result);
  (q as { then: (resolve: (value: Result) => void) => void }).then = (resolve) => resolve(result);
  return q;
}

function programDb(script: Record<string, Result[]>): void {
  const queues: Record<string, Result[]> = Object.fromEntries(
    Object.entries(script).map(([table, results]) => [table, [...results]]),
  );
  mocks.from.mockImplementation((table: string) => {
    const result = queues[table]?.shift() ?? { data: null, error: null };
    return chain(result);
  });
}

const orderRow = { id: ORDER, restaurant_id: TENANT, cancellation_refund_amount: 200 };
const pendingReturn = {
  id: 'ret1', status: 'pending', created_at: new Date().toISOString(),
  handed_back_at: null, rider_id: 'rider-1', penalty_amount: 0, restaurant_id: TENANT,
};
const resolvedReturn = { ...pendingReturn, status: 'returned' };

beforeEach(() => {
  vi.clearAllMocks();
  refundMocks.executeRefund.mockResolvedValue({ success: true });
  tenantMocks.requestTenant = { kind: 'path', tenant: { id: TENANT, slug: 'a' } };
});

describe('confirmFoodReturn (S2-07)', () => {
  it('marks a pending return as returned by the owner and releases the refund', async () => {
    programDb({
      orders: [{ data: orderRow, error: null }],
      order_returns: [{ data: pendingReturn, error: null }, { data: [{ id: 'ret1' }], error: null }],
    });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });

  it('errors when no return exists for the order', async () => {
    programDb({
      orders: [{ data: orderRow, error: null }],
      order_returns: [{ data: null, error: null }],
    });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(false);
    expect(res.error).toContain('No return found');
  });

  it('does not refund when the return was already closed (no-op path)', async () => {
    programDb({
      orders: [{ data: orderRow, error: null }],
      order_returns: [{ data: resolvedReturn, error: null }],
    });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    expect(refundMocks.executeRefund).not.toHaveBeenCalled();
  });

  it('tolerates "no payment to refund" for COD orders', async () => {
    programDb({
      orders: [{ data: orderRow, error: null }],
      order_returns: [{ data: pendingReturn, error: null }, { data: [{ id: 'ret1' }], error: null }],
    });
    refundMocks.executeRefund.mockResolvedValueOnce({ success: false, error: 'No payment to refund' });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
  });
});

describe('forceCloseReturn (S2-07)', () => {
  it('refuses to force-close before the two-hour window', async () => {
    programDb({
      orders: [{ data: orderRow, error: null }],
      order_returns: [{ data: pendingReturn, error: null }],
    });

    const res = await forceCloseReturn(ORDER, { reason: 'Rider did not return food' });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(new RegExp(`force-close after\\s*${RETURN_FORCE_CLOSE_MINUTES}`, 'i'));
  });

  it('force-closes a stale pending return without touching the rider penalty counter', async () => {
    const oldIso = new Date(Date.now() - (RETURN_FORCE_CLOSE_MINUTES + 5) * 60 * 1000).toISOString();
    programDb({
      orders: [{ data: orderRow, error: null }],
      order_returns: [
        { data: { ...pendingReturn, created_at: oldIso }, error: null },
        { data: [{ id: 'ret1' }], error: null },
      ],
    });

    const res = await forceCloseReturn(ORDER, { reason: 'Rider did not return food' });

    expect(res.success).toBe(true);
    expect(mocks.from).not.toHaveBeenCalledWith('riders');
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });
});
