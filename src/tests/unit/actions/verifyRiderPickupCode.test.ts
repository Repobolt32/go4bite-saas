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

const CODE = '123456';

function orderChain(row: unknown) {
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn().mockReturnValue(chain);
  chain.eq = vi.fn().mockReturnValue(chain);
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

  it('rejects an order that belongs to another tenant as not found', async () => {
    installDb(
      {
        rider_id: RIDER,
        restaurant_id: '44444444-4444-4444-8444-444444444444',
        order_status: 'ready',
        pickup_otp_verified_at: null,
      },
      null,
    );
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
    expect(mocks.rpc).not.toHaveBeenCalledWith('verify_pickup_code', expect.anything());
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
    expect(mocks.rpc).toHaveBeenCalledWith('verify_pickup_code', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_code_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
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
});
