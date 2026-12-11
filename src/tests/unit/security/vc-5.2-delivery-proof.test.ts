// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyRiderSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: mocks.verifyRiderSession,
  verifyAdminSession: mocks.verifyAdminSession,
  signRiderSession: vi.fn().mockResolvedValue('token'),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom, rpc: mocks.mockRpc },
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: (lat: unknown, lng: unknown) =>
    typeof lat === 'number' && Number.isFinite(lat) && typeof lng === 'number' && Number.isFinite(lng),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })) }));
vi.mock('@/lib/riderLocationWrite', () => ({ recordRiderLocation: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn().mockResolvedValue(null) }));

import { markOrderAsDeliveredRider } from '@/app/actions/riderActions';

const ORDER_ID = '11111111-1111-1111-1111-111111111111';
const RIDER_ID = '22222222-2222-2222-2222-222222222222';
const TENANT_ID = '33333333-3333-3333-3333-333333333333';

type Row = Record<string, unknown>;

function queuedDb(rows: { riders?: Row[]; orders?: Row[] }) {
  const q = {
    riders: [...(rows.riders ?? [])],
    orders: [...(rows.orders ?? [])],
  } as Record<string, Row[]>;
  mocks.mockFrom.mockImplementation((table: string) => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.in = () => chain;
    chain.single = () => Promise.resolve({ data: (q[table] ?? []).shift() ?? null, error: null });
    chain.then = (resolve: (v: unknown) => void) => Promise.resolve({ data: [], error: null }).then(resolve);
    return chain;
  });
}

const RIDER_ROW = {
  id: RIDER_ID,
  rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_ID, status: 'active' }],
};
const DEST = { lat: 24.79, lng: 85.01 };

describe('VC-5.2: delivery requires arrival + pickup proof', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: false });
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER_ID } });
    mocks.mockRpc.mockResolvedValue({ error: null });
  });

  it('refuses to credit earnings when the rider is nowhere near the delivery address', async () => {
    queuedDb({
      riders: [RIDER_ROW, { current_location: { lat: 24.9, lng: 85.1 }, location_updated_at: new Date().toISOString() }],
      orders: [{
        rider_id: RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 41,
        delivery_fee: 41,
        restaurant_id: TENANT_ID,
        lat: DEST.lat,
        lng: DEST.lng,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }],
    });

    const res = await markOrderAsDeliveredRider('token', ORDER_ID, RIDER_ID);

    expect(res.success).toBe(false);
    expect(res.error ?? '').toMatch(/not at the delivery address|far from/i);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('refuses delivery when the pickup OTP was never verified', async () => {
    queuedDb({
      riders: [RIDER_ROW, { current_location: DEST, location_updated_at: new Date().toISOString() }],
      orders: [{
        rider_id: RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 41,
        delivery_fee: 41,
        restaurant_id: TENANT_ID,
        lat: DEST.lat,
        lng: DEST.lng,
        pickup_otp_verified_at: null,
      }],
    });

    const res = await markOrderAsDeliveredRider('token', ORDER_ID, RIDER_ID);

    expect(res.success).toBe(false);
    expect(res.error ?? '').toMatch(/pickup code|proof/i);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('treats an already-delivered order as success (retry after a lost response)', async () => {
    queuedDb({
      riders: [RIDER_ROW],
      orders: [{
        rider_id: RIDER_ID,
        order_status: 'delivered',
        rider_earning: 41,
        delivery_fee: 41,
        restaurant_id: TENANT_ID,
        lat: DEST.lat,
        lng: DEST.lng,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }],
    });

    const res = await markOrderAsDeliveredRider('token', ORDER_ID, RIDER_ID);

    expect(res.success).toBe(true);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('maps the untranslated deliver_order zero-row error to an actionable message', async () => {
    queuedDb({
      riders: [RIDER_ROW, { current_location: { lat: 24.7901, lng: 85.0101 }, location_updated_at: new Date().toISOString() }],
      orders: [{
        rider_id: RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 41,
        delivery_fee: 41,
        restaurant_id: TENANT_ID,
        lat: DEST.lat,
        lng: DEST.lng,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }],
    });
    mocks.mockRpc.mockResolvedValueOnce({ error: { message: 'Order not found or delivery proof missing' } });

    const res = await markOrderAsDeliveredRider('token', ORDER_ID, RIDER_ID);

    expect(res.success).toBe(false);
    expect(res.error).not.toBe('Order not found or delivery proof missing');
    expect(res.error).toMatch(/refresh and try again/i);
  });

  it('allows a genuine arrival (GPS within tolerance + verified pickup) to credit earnings', async () => {
    queuedDb({
      riders: [RIDER_ROW, { current_location: { lat: 24.7901, lng: 85.0101 }, location_updated_at: new Date().toISOString() }],
      orders: [{
        rider_id: RIDER_ID,
        order_status: 'out_for_delivery',
        rider_earning: 41,
        delivery_fee: 41,
        restaurant_id: TENANT_ID,
        lat: DEST.lat,
        lng: DEST.lng,
        pickup_otp_verified_at: '2026-10-19T10:00:00.000Z',
      }],
    });

    const res = await markOrderAsDeliveredRider('token', ORDER_ID, RIDER_ID);

    expect(res.success).toBe(true);
    expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_ID,
      p_rider_id: RIDER_ID,
    });
  });
});
