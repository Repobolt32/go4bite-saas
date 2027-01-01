import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const scheduleRiderOrderPush = vi.fn();
vi.mock('@/lib/riderPush', () => ({ scheduleRiderOrderPush: (...a: unknown[]) => scheduleRiderOrderPush(...(a as [])) }));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: true, session: { role: 'admin', tenantId: '11111111-1111-4111-8111-111111111111' } })),
}));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: vi.fn() } }));
vi.mock('@/lib/tenant', () => ({
  TenantResolutionError: class TenantResolutionError extends Error {},
  requireTenant: vi.fn(async () => ({
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'test',
    name: 'Test',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  })),
}));
vi.mock('@/lib/validation', () => ({
  isValidUUID: (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s),
  getRestoCoordinates: () => ({ lat: 24.79, lng: 79.35 }),
  isValidLatLng: () => false,
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(async () => null),
  getGoogleMapsTripRouteData: vi.fn(async () => null),
}));
vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn(async () => ({ perKmRate: 12 })),
}));
vi.mock('@/app/actions/ownerActions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/app/actions/ownerActions')>();
  return {
    ...actual,
    initiateRefund: vi.fn(async () => ({ success: true })),
  };
});
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), info: vi.fn() } }));

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { acceptOrder, markFoodReady } from '@/app/actions/ownerActions';
import { updateOrderStatus } from '@/app/actions/adminActions';

const fromMock = vi.mocked(supabaseAdmin.from);
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

function makeQuery(outcome: { data?: unknown; error?: unknown }) {
  const q = {
    select: vi.fn(() => q),
    eq: vi.fn(() => q),
    update: vi.fn(() => q),
    single: vi.fn(async () => outcome),
    maybeSingle: vi.fn(async () => outcome),
  };
  return q;
}

beforeEach(() => {
  scheduleRiderOrderPush.mockClear();
  fromMock.mockReset();
});

describe('acceptOrder triggers rider push', () => {
  it('notifies after a successful transition to preparing', async () => {
    const settingsQ = makeQuery({ data: { prep_time_minutes: 20 } });
    const orderQ = makeQuery({ data: { id: ORDER_ID, order_status: 'confirmed', lat: 24.81, lng: 79.36, distance_km: 3.9, duration_seconds: 600, payment_method: 'cod', payment_status: 'pending', paid_at: null, created_at: new Date(Date.now() - 60000).toISOString() } });
    const updateQ = makeQuery({ data: { id: ORDER_ID, order_status: 'preparing' } });
    let call = 0;
    fromMock.mockImplementation(() => (call++ === 0 ? orderQ : call === 1 ? settingsQ : updateQ) as never);

    const res = await acceptOrder(ORDER_ID);
    expect(res.success).toBe(true);
    expect(scheduleRiderOrderPush).toHaveBeenCalledWith(ORDER_ID);
    expect(scheduleRiderOrderPush).toHaveBeenCalledTimes(1);
  });

  it('does not notify when the accept write fails', async () => {
    const settingsQ = makeQuery({ data: { prep_time_minutes: 20 } });
    const orderQ = makeQuery({ data: { id: ORDER_ID, order_status: 'confirmed', lat: 24.81, lng: 79.36, distance_km: 3.9, duration_seconds: 600, payment_method: 'cod', payment_status: 'pending', paid_at: null, created_at: new Date(Date.now() - 60000).toISOString() } });
    const updateQ = makeQuery({ data: null });
    let call = 0;
    fromMock.mockImplementation(() => (call++ === 0 ? orderQ : call === 1 ? settingsQ : updateQ) as never);

    const res = await acceptOrder(ORDER_ID);
    expect(res.success).toBe(false);
    expect(scheduleRiderOrderPush).not.toHaveBeenCalled();
  });
});

describe('markFoodReady triggers rider push', () => {
  it('notifies after a successful transition to ready', async () => {
    const fetchQ = makeQuery({ data: { id: ORDER_ID, order_status: 'preparing' } });
    const updateQ = makeQuery({ data: { id: ORDER_ID, order_status: 'ready' } });
    let call = 0;
    fromMock.mockImplementation(() => (call++ === 0 ? fetchQ : updateQ) as never);

    const res = await markFoodReady(ORDER_ID);
    expect(res.success).toBe(true);
    expect(scheduleRiderOrderPush).toHaveBeenCalledWith(ORDER_ID);
  });

  it('does not notify when the order is not preparing', async () => {
    const fetchQ = makeQuery({ data: { id: ORDER_ID, order_status: 'confirmed' } });
    fromMock.mockImplementation(() => fetchQ as never);

    const res = await markFoodReady(ORDER_ID);
    expect(res.success).toBe(false);
    expect(scheduleRiderOrderPush).not.toHaveBeenCalled();
  });
});

describe('updateOrderStatus (admin) triggers rider push', () => {
  it('notifies when an admin moves confirmed → preparing', async () => {
    const fetchQ = makeQuery({ data: { order_status: 'confirmed', payment_status: 'paid', payment_method: 'cod', batch_id: null } });
    const updateQ = makeQuery({ data: { id: ORDER_ID, payment_status: 'paid' } });
    let call = 0;
    fromMock.mockImplementation(() => (call++ === 0 ? fetchQ : updateQ) as never);

    const res = await updateOrderStatus(ORDER_ID, 'preparing');
    expect(res.success).toBe(true);
    expect(scheduleRiderOrderPush).toHaveBeenCalledWith(ORDER_ID);
  });

  it('does not notify for delivered transitions', async () => {
    const fetchQ = makeQuery({ data: { order_status: 'out_for_delivery', payment_status: 'paid', payment_method: 'cod', batch_id: null } });
    const updateQ = makeQuery({ data: { id: ORDER_ID, payment_status: 'paid' } });
    let call = 0;
    fromMock.mockImplementation(() => (call++ === 0 ? fetchQ : updateQ) as never);

    const res = await updateOrderStatus(ORDER_ID, 'delivered');
    expect(res.success).toBe(true);
    expect(scheduleRiderOrderPush).not.toHaveBeenCalled();
  });
});
