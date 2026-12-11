// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyAdminSession: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
  loggerLog: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: vi.fn().mockResolvedValue({ success: false }),
  verifyAdminSession: mocks.verifyAdminSession,
  signRiderSession: vi.fn().mockResolvedValue('token'),
  refreshRiderToken: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom, rpc: mocks.mockRpc },
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    log: mocks.loggerLog,
    warn: mocks.loggerWarn,
    error: mocks.loggerError,
  },
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: (lat: unknown, lng: unknown) =>
    typeof lat === 'number' && Number.isFinite(lat) && typeof lng === 'number' && Number.isFinite(lng),
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upto2km: 30,
    upto3km: 35,
    upto5km: 45,
    after5Base: 45,
    after5PerKm: 8,
  }),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
}));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })) }));
vi.mock('@/lib/riderLocationWrite', () => ({
  recordRiderLocation: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: vi.fn().mockResolvedValue(null),
}));

import { markOrderAsDeliveredRider } from '@/app/actions/riderActions.server';
import { hashDeliveryCode } from '@/lib/deliveryCode';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const RIDER_ID = '22222222-2222-4222-8222-222222222222';
const TENANT_ID = '33333333-3333-4333-8333-333333333333';
const DEST = { lat: 24.79, lng: 85.01 };
const FIXED_NOW = new Date('2026-11-27T10:00:00.000Z');

type Row = Record<string, unknown>;

function installPermissiveDb(overrides: {
  order?: Partial<Row>;
  riderLocation?: Partial<Row>;
} = {}) {
  const riderExistsRow = {
    id: RIDER_ID,
    rider_memberships: [{ id: 'membership-1', restaurant_id: TENANT_ID, status: 'active' }],
  };
  const riderGeoRow = {
    current_location: { lat: 24.7901, lng: 85.0101 },
    location_updated_at: new Date(FIXED_NOW.getTime() - 10_000).toISOString(),
    ...overrides.riderLocation,
  };
  const orderRow = {
    rider_id: RIDER_ID,
    order_status: 'out_for_delivery',
    rider_earning: 41,
    delivery_fee: 41,
    restaurant_id: TENANT_ID,
    distance_km: 2.5,
    batch_id: null,
    batch_index: null,
    lat: DEST.lat,
    lng: DEST.lng,
    pickup_otp_verified_at: '2026-11-27T09:45:00.000Z',
    delivery_code_required: true,
    delivery_code_verified_at: null,
    ...overrides.order,
  };

  const riderQueue = [riderExistsRow, riderGeoRow];
  const orderQueue = [orderRow];

  mocks.mockFrom.mockImplementation((table: string) => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.in = () => chain;
    chain.single = () =>
      Promise.resolve({
        data: table === 'riders' ? riderQueue.shift() ?? null : orderQueue.shift() ?? null,
        error: null,
      });
    return chain;
  });
}

describe('VC-4.2: rider path cannot bypass delivery handover code', () => {
  const prevEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
    process.env.DELIVERY_CODE_SECRET = 'vc42-delivery-code-secret-32chars!';
    mocks.verifyAdminSession.mockResolvedValue({ success: false });
    mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER_ID } });
    mocks.mockRpc.mockResolvedValue({ data: [{ status: 'ok', attempts_remaining: 0, locked_until: null }], error: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env = { ...prevEnv };
  });

  it('refuses a code-required order when no valid 6-digit code is given without calling any RPC', async () => {
    for (const badCode of [undefined, '', '123', '12345a', '1234567']) {
      vi.clearAllMocks();
      installPermissiveDb();

      const res = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID, badCode);

      expect(res.success).toBe(false);
      expect(res.error).toBe('Enter the 6-digit delivery code from the customer.');
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    }
  });

  it('sends the order-bound hash to verify_delivery_code and refuses without calling deliver_order on wrong code', async () => {
    installPermissiveDb();
    mocks.mockRpc.mockResolvedValueOnce({
      data: [{ status: 'invalid', attempts_remaining: 3, locked_until: null }],
      error: null,
    });

    const res = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID, '999999');

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/3 attempts remaining/i);
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('verify_delivery_code', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_ID,
      p_rider_id: RIDER_ID,
      p_code_hash: hashDeliveryCode('999999', ORDER_ID),
    });
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('deliver_order', expect.anything());
    expect(JSON.stringify(mocks.loggerWarn.mock.calls)).not.toContain('999999');
  });

  it('refuses locked or unavailable verification without calling deliver_order', async () => {
    installPermissiveDb();
    mocks.mockRpc.mockResolvedValueOnce({
      data: [{ status: 'locked', attempts_remaining: 0, locked_until: new Date(FIXED_NOW.getTime() + 15 * 60_000).toISOString() }],
      error: null,
    });

    const lockedRes = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID, '123456');
    expect(lockedRes.success).toBe(false);
    expect(lockedRes.error).toMatch(/15 minutes/i);
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('deliver_order', expect.anything());

    vi.clearAllMocks();
    installPermissiveDb();
    mocks.mockRpc.mockResolvedValueOnce({
      data: [{ status: 'not_available', attempts_remaining: 0, locked_until: null }],
      error: null,
    });

    const naRes = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID, '123456');
    expect(naRes.success).toBe(false);
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('deliver_order', expect.anything());
  });

  it('calls deliver_order once with the tenant after verify_delivery_code returns ok', async () => {
    installPermissiveDb();
    mocks.mockRpc
      .mockResolvedValueOnce({
        data: [{ status: 'ok', attempts_remaining: 0, locked_until: null }],
        error: null,
      })
      .mockResolvedValueOnce({ error: null });

    const res = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID, '246810');

    expect(res).toEqual({ success: true });
    expect(mocks.mockRpc).toHaveBeenNthCalledWith(1, 'verify_delivery_code', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_ID,
      p_rider_id: RIDER_ID,
      p_code_hash: hashDeliveryCode('246810', ORDER_ID),
    });
    expect(mocks.mockRpc).toHaveBeenNthCalledWith(2, 'deliver_order', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_ID,
      p_rider_id: RIDER_ID,
    });
  });

  it('does not consume a delivery-code attempt when rider location is stale or far, even with a valid code', async () => {
    // Stale (> 60s old)
    installPermissiveDb({
      riderLocation: {
        current_location: { lat: 24.7901, lng: 85.0101 },
        location_updated_at: new Date(FIXED_NOW.getTime() - 90_000).toISOString(),
      },
    });
    const staleRes = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID, '246810');
    expect(staleRes.success).toBe(false);
    expect(mocks.mockRpc).not.toHaveBeenCalled();

    // Far (> 200m)
    vi.clearAllMocks();
    installPermissiveDb({
      riderLocation: {
        current_location: { lat: 24.9, lng: 85.1 },
        location_updated_at: new Date(FIXED_NOW.getTime() - 5_000).toISOString(),
      },
    });
    const farRes = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID, '246810');
    expect(farRes.success).toBe(false);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('allows legacy orders with delivery_code_required=false without verification', async () => {
    installPermissiveDb({ order: { delivery_code_required: false } });
    mocks.mockRpc.mockResolvedValueOnce({ error: null });

    const res = await markOrderAsDeliveredRider('valid_token', ORDER_ID, RIDER_ID);

    expect(res).toEqual({ success: true });
    expect(mocks.mockRpc).toHaveBeenCalledTimes(1);
    expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
      p_restaurant_id: TENANT_ID,
      p_order_id: ORDER_ID,
      p_rider_id: RIDER_ID,
    });
  });
});

