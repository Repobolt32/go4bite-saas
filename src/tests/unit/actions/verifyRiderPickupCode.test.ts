// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { RIDER, OTHER_RIDER, ORDER, TENANT } = vi.hoisted(() => ({
  RIDER: '11111111-1111-4111-8111-111111111111',
  OTHER_RIDER: '55555555-5555-4555-8555-555555555555',
  ORDER: '22222222-2222-4222-8222-222222222222',
  TENANT: '33333333-3333-4333-8333-333333333333',
}));

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: false, error: 'Unauthorized' })),
  verifyRiderToken: vi.fn(async (tok: string) =>
    tok === 'rider-tok'
      ? { success: true, session: { id: RIDER } }
      : { success: false, error: 'Unauthorized' },
  ),
  verifyRiderSession: vi.fn(async () => ({ success: false })),
  signRiderSession: vi.fn(async () => 'tok'),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: mocks.rateLimit }));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));
vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: () => true,
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
}));

import { verifyRiderPickupCode } from '@/app/actions/riderActions.server';
import { hashPickupOtp } from '@/lib/pickupOtp';
import { ensureOrderRoutePolyline } from '@/lib/orderRoute';

const CODE = '123456';

function orderChain(row: unknown) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  chain.single = vi.fn().mockResolvedValue({ data: row, error: null });
  return chain;
}

function codeChain(row: unknown) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.maybeSingle = vi.fn().mockResolvedValue({ data: row, error: null });
  return chain;
}

function riderChain(membership: unknown[] | null) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
  chain.single = vi.fn().mockResolvedValue({
    data: { id: RIDER, rider_memberships: membership },
    error: null,
  });
  return chain;
}

function installDb(order: unknown, codeRow: unknown, membership?: unknown[] | null) {
  const activeMembership = membership === undefined
    ? [{ id: 'membership-1', restaurant_id: TENANT, status: 'active' }]
    : membership;
  mocks.from.mockImplementation((table: string) => {
    if (table === 'riders') return riderChain(activeMembership);
    if (table === 'orders') return orderChain(order);
    if (table === 'order_pickup_codes') return codeChain(codeRow);
    throw new Error(`unexpected table: ${table}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.PICKUP_OTP_SECRET = 'test_pickup_otp_secret_32_bytes_long!';
  mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  mocks.rpc.mockResolvedValue({
    data: [{ order_id: ORDER, dispatched: true }],
    error: null,
  });
});

describe('verifyRiderPickupCode', () => {
  it('rejects a session that does not match the rider', async () => {
    const res = await verifyRiderPickupCode('rider-tok', ORDER, OTHER_RIDER, CODE);
    expect(res.success).toBe(false);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('rejects a rider with no active membership at any tenant', async () => {
    installDb(null, null, []);
    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not an active rider/i);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects an order outside the rider tenant as not found', async () => {
    // tenantDb scopes every order read by restaurant_id, so an id from another
    // tenant is indistinguishable from a missing row.
    installDb(null, null);
    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not found/i);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects another rider\'s order', async () => {
    installDb({ rider_id: OTHER_RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null }, null);
    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not your order/i);
  });

  it('rejects a non-ready order', async () => {
    installDb({ rider_id: RIDER, restaurant_id: TENANT, order_status: 'preparing', pickup_otp_verified_at: null }, null);
    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/not ready/i);
  });

  it('rejects a cancelled/closed code row', async () => {
    installDb(
      { rider_id: RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null },
      {
        code_hash: hashPickupOtp(CODE, ORDER),
        closed_at: new Date().toISOString(),
        attempts: 0,
        locked_until: null,
      },
    );
    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/no longer active/i);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('increments attempts and reports the remaining count on a wrong code', async () => {
    installDb(
      { rider_id: RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null },
      { code_hash: hashPickupOtp('999999', ORDER), closed_at: null, attempts: 0, locked_until: null },
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{ attempts: 1, locked_until: null }],
      error: null,
    });

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/4 attempts left/i);
    expect(mocks.rpc).toHaveBeenCalledWith('record_pickup_code_failure', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_max_attempts: 5,
      p_lockout_seconds: 120,
    });
    expect(mocks.rpc).not.toHaveBeenCalledWith('verify_order_pickup_code', expect.anything());
  });

  it('refuses a correct code while the row is locked', async () => {
    installDb(
      { rider_id: RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null },
      {
        code_hash: hashPickupOtp(CODE, ORDER),
        closed_at: null,
        attempts: 5,
        locked_until: new Date(Date.now() + 60_000).toISOString(),
      },
    );

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/too many/i);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('verifies the correct code and returns the dispatched order ids', async () => {
    installDb(
      { rider_id: RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null },
      { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
    );

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(true);
    expect(res.data?.orderIds).toEqual([ORDER]);
    expect(mocks.rpc).toHaveBeenCalledWith('verify_order_pickup_code', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
    });
  });

  it('is idempotent when the order is already out for delivery', async () => {
    installDb(
      {
        rider_id: RIDER,
        restaurant_id: TENANT,
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: new Date().toISOString(),
      },
      null,
    );

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(true);
    expect(res.data?.orderIds).toEqual([ORDER]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('never returns the code in an error or success payload', async () => {
    installDb(
      { rider_id: RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null },
      { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
    );

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(JSON.stringify(res)).not.toContain(CODE);
  });

  it('fails when the per-parcel RPC refuses the selected parcel', async () => {
    installDb(
      { rider_id: RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null },
      { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{ order_id: ORDER, dispatched: false, reason: 'invalid_state' }],
      error: null,
    });

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(false);
    expect(res.error).toBe('Order is not ready to dispatch');
  });

  it('accepts an already_collected RPC race result as idempotent success', async () => {
    installDb(
      { rider_id: RIDER, restaurant_id: TENANT, order_status: 'ready', pickup_otp_verified_at: null },
      { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{ order_id: ORDER, dispatched: true, reason: 'already_collected' }],
      error: null,
    });

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(true);
    expect(res.data?.orderIds).toEqual([ORDER]);
  });

  it('skips polyline rebuild for the confirmed order when it already has one', async () => {
    installDb(
      {
        rider_id: RIDER,
        restaurant_id: TENANT,
        order_status: 'ready',
        pickup_otp_verified_at: null,
        route_polyline: 'encoded-polyline',
      },
      { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
    );

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(true);
    expect(ensureOrderRoutePolyline).not.toHaveBeenCalled();
  });

  it('rebuilds the polyline when the confirmed order has none', async () => {
    installDb(
      {
        rider_id: RIDER,
        restaurant_id: TENANT,
        order_status: 'ready',
        pickup_otp_verified_at: null,
        route_polyline: null,
      },
      { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
    );

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(true);
    expect(ensureOrderRoutePolyline).toHaveBeenCalledWith(ORDER);
  });

  it('still rebuilds polyline for other batch legs when confirmed leg already has one', async () => {
    const OTHER_ORDER = '66666666-6666-4666-8666-666666666666';
    mocks.rpc.mockResolvedValueOnce({
      data: [
        { order_id: ORDER, dispatched: true },
        { order_id: OTHER_ORDER, dispatched: true },
      ],
      error: null,
    });
    installDb(
      {
        rider_id: RIDER,
        restaurant_id: TENANT,
        order_status: 'ready',
        pickup_otp_verified_at: null,
        route_polyline: 'encoded-polyline',
      },
      { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
    );

    const res = await verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    expect(res.success).toBe(true);
    expect(res.data?.orderIds).toEqual([ORDER, OTHER_ORDER]);
    expect(ensureOrderRoutePolyline).toHaveBeenCalledTimes(1);
    expect(ensureOrderRoutePolyline).toHaveBeenCalledWith(OTHER_ORDER);
  });

  it('issues the order and pickup-code reads concurrently', async () => {
    let resolveOrder!: (value: unknown) => void;
    let resolveCode!: (value: unknown) => void;
    const orderPromise = new Promise((resolve) => {
      resolveOrder = resolve;
    });
    const codePromise = new Promise((resolve) => {
      resolveCode = resolve;
    });
    const chainFor = (terminal: 'single' | 'maybeSingle', result: Promise<unknown>) => {
      const chain: Record<string, unknown> = {};
      chain.select = vi.fn().mockReturnValue(chain);
      chain.eq = vi.fn().mockReturnValue(chain);
      chain[terminal] = () => result;
      return chain;
    };
    mocks.from.mockImplementation((table: string) => {
      if (table === 'riders') return riderChain([{ id: 'm', restaurant_id: TENANT, status: 'active' }]);
      if (table === 'orders') return chainFor('maybeSingle', orderPromise);
      if (table === 'order_pickup_codes') return chainFor('maybeSingle', codePromise);
      throw new Error(`unexpected table: ${table}`);
    });

    const pending = verifyRiderPickupCode('rider-tok', ORDER, RIDER, CODE);
    await new Promise((resolve) => setImmediate(resolve));

    const queried = mocks.from.mock.calls.map(([table]) => table);
    expect(queried).toContain('orders');
    expect(queried).toContain('order_pickup_codes');

    resolveOrder({
      data: {
        rider_id: RIDER,
        restaurant_id: TENANT,
        order_status: 'ready',
        pickup_otp_verified_at: null,
        route_polyline: 'encoded',
      },
      error: null,
    });
    resolveCode({
      data: { code_hash: hashPickupOtp(CODE, ORDER), closed_at: null, attempts: 0, locked_until: null },
      error: null,
    });

    const res = await pending;
    expect(res.success).toBe(true);
    expect(res.data?.orderIds).toEqual([ORDER]);
  });
});
