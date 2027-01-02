// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { RIDER, OTHER_RIDER, ORDER, SURVIVOR, BATCH, TENANT } = vi.hoisted(() => ({
  RIDER: '11111111-1111-4111-8111-111111111111',
  OTHER_RIDER: '55555555-5555-4555-8555-555555555555',
  ORDER: '22222222-2222-4222-8222-222222222222',
  SURVIVOR: '33333333-3333-4333-8333-333333333333',
  BATCH: '44444444-4444-4444-8444-444444444444',
  TENANT: '66666666-6666-4666-8666-666666666666',
}));

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
  soloMetrics: vi.fn(),
  verifyRiderToken: vi.fn(),
  requireRiderMembership: vi.fn(),
  payoutConfig: {
    perKmRate: 12,
    returnPayEnabled: true,
    returnPayPerKm: 3,
    peakPayEnabled: false,
    peakPayStart: null,
    peakPayEnd: null,
    peakPayAmount: 0,
  },
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/headers', () => ({
  cookies: () => ({ get: () => undefined, set: vi.fn() }),
  headers: vi.fn(async () => ({ get: () => '127.0.0.1' })),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn(async () => ({ success: false, error: 'Unauthorized' })),
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: vi.fn(async () => ({ success: false })),
  signRiderSession: vi.fn(async () => 'tok'),
  requireRiderMembership: mocks.requireRiderMembership,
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
vi.mock('@/lib/batchDissolution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/batchDissolution')>();
  return { ...actual, soloMetrics: mocks.soloMetrics };
});
vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn(async () => mocks.payoutConfig),
}));

import { reportPickupIssue } from '@/app/actions/riderActions.server';


function installDb(order: unknown, members: unknown[] = [], codes: unknown[] = []) {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'orders') {
      const eqs: Array<[string, string]> = [];
      const chain: Record<string, unknown> = {};
      const resolve = () => {
        const isBatchMembers = eqs.some(([column, value]) => column === 'batch_id' && value === BATCH);
        return { data: isBatchMembers ? members : order, error: null };
      };
      chain.select = () => chain;
      chain.eq = (column: string, value: string) => {
        eqs.push([column, value]);
        return chain;
      };
      chain.maybeSingle = () => Promise.resolve(resolve());
      chain.then = (res: (value: unknown) => unknown) => Promise.resolve(resolve()).then(res);
      return chain;
    }
    if (table === 'order_pickup_codes') {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.eq = () => chain;
      chain.in = (_column: string, values: string[]) =>
        Promise.resolve({
          data: codes.filter((row) =>
            values.includes((row as { order_id: string }).order_id),
          ),
          error: null,
        });
      chain.then = (res: (value: unknown) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(res);
      return chain;
    }
    throw new Error(`unexpected table: ${table}`);
  });
}

const heldReadyOrder = {
  id: ORDER,
  rider_id: RIDER,
  order_status: 'ready',
  batch_id: null,
  pickup_issue_at: null,
  pickup_otp_verified_at: null,
  rider_started_at: null,
};

const EMPTY_SURVIVOR_SNAPSHOT = {
  p_expected_survivor_id: null,
  p_expected_survivor_status: null,
  p_expected_survivor_distance_km: null,
  p_expected_survivor_duration_seconds: null,
  p_expected_survivor_lat: null,
  p_expected_survivor_lng: null,
  p_expected_survivor_prep_deadline: null,
  p_expected_survivor_eta_minutes: null,
  p_expected_survivor_rider_earning: null,
  p_expected_survivor_rider_base_pay: null,
  p_expected_survivor_rider_return_pay: null,
  p_expected_survivor_rider_peak_pay: null,
};

const EMPTY_PAYOUT_SNAPSHOT = {
  p_expected_base_rate_per_km: null,
  p_expected_return_pay_enabled: null,
  p_expected_return_pay_per_km: null,
  p_expected_peak_pay_enabled: null,
  p_expected_peak_pay_start: null,
  p_expected_peak_pay_end: null,
  p_expected_peak_pay_amount: null,
};

const PAYOUT_SNAPSHOT = {
  p_expected_base_rate_per_km: 12,
  p_expected_return_pay_enabled: true,
  p_expected_return_pay_per_km: 3,
  p_expected_peak_pay_enabled: false,
  p_expected_peak_pay_start: null,
  p_expected_peak_pay_end: null,
  p_expected_peak_pay_amount: 0,
};

const READY_SURVIVOR_SNAPSHOT = {
  ...EMPTY_SURVIVOR_SNAPSHOT,
  p_expected_survivor_id: SURVIVOR,
  p_expected_survivor_status: 'ready',
  p_expected_survivor_distance_km: 2.5,
  p_expected_survivor_lat: 24.8,
  p_expected_survivor_lng: 85.02,
  p_expected_survivor_rider_peak_pay: 15,
};

const COLLECTED_SURVIVOR_SNAPSHOT = {
  ...EMPTY_SURVIVOR_SNAPSHOT,
  p_expected_survivor_id: SURVIVOR,
  p_expected_survivor_status: 'out_for_delivery',
  p_expected_survivor_distance_km: 5,
  p_expected_survivor_lat: 24.8,
  p_expected_survivor_lng: 85.02,
  p_expected_survivor_rider_peak_pay: 15,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
  mocks.verifyRiderToken.mockImplementation(async (tok: string) =>
    tok === 'rider-tok'
      ? { success: true, session: { id: RIDER, tenantId: TENANT } }
      : { success: false, error: 'Unauthorized' },
  );
  mocks.requireRiderMembership.mockResolvedValue({
    success: true,
    membership: { id: 'm1', restaurantId: TENANT },
  });
  mocks.soloMetrics.mockResolvedValue({
    earning: 45,
    basePay: 20,
    returnPay: 5,
    durationSeconds: 480,
    etaMinutes: 8,
  });
  mocks.rpc.mockResolvedValue({
    data: [{
      ok: true,
      reason: 'recovered',
      released_order_id: ORDER,
      survivor_order_id: null,
      batch_deleted: false,
    }],
    error: null,
  });
});

describe('reportPickupIssue', () => {
  it('rejects invalid ids and mismatched rider sessions before touching the DB', async () => {
    const invalid = await reportPickupIssue('rider-tok', 'bad-id', RIDER);
    expect(invalid.success).toBe(false);
    expect(mocks.from).not.toHaveBeenCalled();

    const unauthorized = await reportPickupIssue('rider-tok', ORDER, OTHER_RIDER);
    expect(unauthorized.success).toBe(false);
    expect(unauthorized.error).toMatch(/Unauthorized/i);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('respects the rate limit before touching the DB', async () => {
    mocks.rateLimit.mockReturnValueOnce({ allowed: false, remaining: 0 });
    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/Too many attempts/i);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it('recovers a single held ready parcel through the atomic RPC', async () => {
    installDb(heldReadyOrder);

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(true);
    expect(res.data).toEqual({
      releasedOrderId: ORDER,
      survivorOrderId: null,
      batchDeleted: false,
      reason: 'recovered',
    });
    expect(mocks.soloMetrics).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('report_pickup_issue_v2', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_survivor_earning: null,
      p_survivor_base_pay: null,
      p_survivor_return_pay: null,
      p_survivor_duration_seconds: null,
      p_survivor_eta_minutes: null,
      ...EMPTY_SURVIVOR_SNAPSHOT,
      ...EMPTY_PAYOUT_SNAPSHOT,
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/track/order/${ORDER}`);
  });

  it('computes solo survivor metrics from the surviving batch member before the RPC', async () => {
    installDb(
      { ...heldReadyOrder, batch_id: BATCH },
      [
        { id: SURVIVOR, order_status: 'ready', distance_km: 2.5, lat: 24.8, lng: 85.02, rider_peak_pay: 15, pickup_otp_verified_at: null, rider_started_at: null },
        { id: ORDER, order_status: 'ready', distance_km: 1.5, lat: 24.79, lng: 85.01, rider_peak_pay: 10, pickup_otp_verified_at: null, rider_started_at: null },
      ],
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{
        ok: true,
        reason: 'separated',
        released_order_id: ORDER,
        survivor_order_id: SURVIVOR,
        batch_deleted: true,
      }],
      error: null,
    });

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(true);
    expect(mocks.soloMetrics).toHaveBeenCalledWith(
      expect.objectContaining({ id: SURVIVOR, rider_peak_pay: 15 }),
      TENANT,
      mocks.payoutConfig,
    );
    expect(mocks.rpc).toHaveBeenCalledWith('report_pickup_issue_v2', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_survivor_earning: 45,
      p_survivor_base_pay: 20,
      p_survivor_return_pay: 5,
      p_survivor_duration_seconds: 480,
      p_survivor_eta_minutes: 8,
      ...READY_SURVIVOR_SNAPSHOT,
      ...PAYOUT_SNAPSHOT,
    });
    expect(res.data).toMatchObject({ survivorOrderId: SURVIVOR, batchDeleted: true });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/track/order/${SURVIVOR}`);
  });

  it('computes solo survival metrics from the collected sibling during post-pickup separation and ignores its closed pickup code', async () => {
    installDb(
      { ...heldReadyOrder, batch_id: BATCH },
      [
        {
          id: SURVIVOR,
          order_status: 'out_for_delivery',
          distance_km: 5,
          lat: 24.8,
          lng: 85.02,
          rider_peak_pay: 15,
          pickup_otp_verified_at: '2026-12-28T10:05:00.000Z',
          rider_started_at: '2026-12-28T10:05:00.000Z',
        },
        {
          id: ORDER,
          order_status: 'ready',
          distance_km: 1.5,
          lat: 24.79,
          lng: 85.01,
          rider_peak_pay: 10,
          pickup_otp_verified_at: null,
          rider_started_at: null,
        },
      ],
      [{ order_id: SURVIVOR, closed_at: '2026-12-28T10:05:00.000Z' }],
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{
        ok: true,
        reason: 'separated',
        released_order_id: ORDER,
        survivor_order_id: SURVIVOR,
        batch_deleted: true,
      }],
      error: null,
    });

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(true);
    expect(mocks.soloMetrics).toHaveBeenCalledWith(
      expect.objectContaining({
        id: SURVIVOR,
        order_status: 'out_for_delivery',
        rider_peak_pay: 15,
      }),
      TENANT,
      mocks.payoutConfig,
    );
    expect(mocks.rpc).toHaveBeenCalledWith('report_pickup_issue_v2', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_survivor_earning: 45,
      p_survivor_base_pay: 20,
      p_survivor_return_pay: 5,
      p_survivor_duration_seconds: 480,
      p_survivor_eta_minutes: 8,
      ...COLLECTED_SURVIVOR_SNAPSHOT,
      ...PAYOUT_SNAPSHOT,
    });
    expect(res.data).toMatchObject({
      releasedOrderId: ORDER,
      survivorOrderId: SURVIVOR,
      batchDeleted: true,
      reason: 'separated',
    });
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/track/order/${SURVIVOR}`);
  });

  it('does not compute survivor metrics when a non-collected sibling has uncertain pickup progress', async () => {
    installDb(
      { ...heldReadyOrder, batch_id: BATCH },
      [
        {
          id: SURVIVOR,
          order_status: 'ready',
          distance_km: 5,
          lat: 24.8,
          lng: 85.02,
          rider_peak_pay: 15,
          pickup_otp_verified_at: '2026-12-28T10:05:00.000Z',
          rider_started_at: null,
        },
        {
          id: ORDER,
          order_status: 'ready',
          distance_km: 1.5,
          lat: 24.79,
          lng: 85.01,
          rider_peak_pay: 10,
          pickup_otp_verified_at: null,
          rider_started_at: null,
        },
      ],
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{ ok: false, reason: 'pickup_started', released_order_id: null, survivor_order_id: null, batch_deleted: false }],
      error: null,
    });

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(false);
    expect(res.refresh).toBe(true);
    expect(mocks.soloMetrics).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('report_pickup_issue_v2', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_survivor_earning: null,
      p_survivor_base_pay: null,
      p_survivor_return_pay: null,
      p_survivor_duration_seconds: null,
      p_survivor_eta_minutes: null,
      ...EMPTY_SURVIVOR_SNAPSHOT,
      ...EMPTY_PAYOUT_SNAPSHOT,
    });
  });

  it('does not compute survivor metrics when the reported parcel has a closed pickup code', async () => {
    installDb(
      { ...heldReadyOrder, batch_id: BATCH },
      [
        {
          id: SURVIVOR,
          order_status: 'out_for_delivery',
          distance_km: 5,
          lat: 24.8,
          lng: 85.02,
          rider_peak_pay: 15,
          pickup_otp_verified_at: '2026-12-28T10:05:00.000Z',
          rider_started_at: '2026-12-28T10:05:00.000Z',
        },
        {
          id: ORDER,
          order_status: 'ready',
          distance_km: 1.5,
          lat: 24.79,
          lng: 85.01,
          rider_peak_pay: 10,
          pickup_otp_verified_at: null,
          rider_started_at: null,
        },
      ],
      [{ order_id: ORDER, closed_at: '2026-12-28T10:05:00.000Z' }],
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{ ok: false, reason: 'pickup_started', released_order_id: null, survivor_order_id: null, batch_deleted: false }],
      error: null,
    });

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(false);
    expect(res.refresh).toBe(true);
    expect(mocks.soloMetrics).not.toHaveBeenCalled();
  });

  it('does not compute survivor metrics when more than one sibling is already collected', async () => {
    installDb(
      { ...heldReadyOrder, batch_id: BATCH },
      [
        {
          id: SURVIVOR,
          order_status: 'out_for_delivery',
          distance_km: 5,
          lat: 24.8,
          lng: 85.02,
          rider_peak_pay: 15,
          pickup_otp_verified_at: '2026-12-28T10:05:00.000Z',
          rider_started_at: '2026-12-28T10:05:00.000Z',
        },
        {
          id: OTHER_RIDER,
          order_status: 'out_for_delivery',
          distance_km: 4,
          lat: 24.81,
          lng: 85.03,
          rider_peak_pay: 5,
          pickup_otp_verified_at: '2026-12-28T10:06:00.000Z',
          rider_started_at: '2026-12-28T10:06:00.000Z',
        },
        {
          id: ORDER,
          order_status: 'ready',
          distance_km: 1.5,
          lat: 24.79,
          lng: 85.01,
          rider_peak_pay: 10,
          pickup_otp_verified_at: null,
          rider_started_at: null,
        },
      ],
    );
    mocks.rpc.mockResolvedValueOnce({
      data: [{ ok: false, reason: 'conflict', released_order_id: null, survivor_order_id: null, batch_deleted: false }],
      error: null,
    });

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(false);
    expect(res.refresh).toBe(true);
    expect(mocks.soloMetrics).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledWith('report_pickup_issue_v2', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_survivor_earning: null,
      p_survivor_base_pay: null,
      p_survivor_return_pay: null,
      p_survivor_duration_seconds: null,
      p_survivor_eta_minutes: null,
      ...EMPTY_SURVIVOR_SNAPSHOT,
      ...EMPTY_PAYOUT_SNAPSHOT,
    });
  });

  it.each([
    ['already_collected', /already collected|out for delivery/i],
    ['pickup_started', /pickup has already started/i],
    ['not_assigned', /no longer assigned/i],
    ['invalid_state', /not ready|not.*report/i],
    ['conflict', /trip state changed/i],
    ['not_found', /not found/i],
    ['stale_offer', /pricing|changed|refresh/i],
    ['invalid_payout', /payout|restore/i],
  ])('maps refusal %s to a refresh-required failure', async (reason, pattern) => {
    installDb(heldReadyOrder);
    mocks.rpc.mockResolvedValueOnce({
      data: [{ ok: false, reason, released_order_id: null, survivor_order_id: null, batch_deleted: false }],
      error: null,
    });

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(false);
    expect(res.refresh).toBe(true);
    expect(res.error).toMatch(pattern);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it('sends the survivor snapshot and config with null metrics when solo quote cannot be computed', async () => {
    installDb(
      { ...heldReadyOrder, batch_id: BATCH },
      [
        { id: SURVIVOR, order_status: 'ready', distance_km: 2.5, lat: 24.8, lng: 85.02, rider_peak_pay: 15, pickup_otp_verified_at: null, rider_started_at: null },
        { id: ORDER, order_status: 'ready', distance_km: 1.5, lat: 24.79, lng: 85.01, rider_peak_pay: 10, pickup_otp_verified_at: null, rider_started_at: null },
      ],
    );
    mocks.soloMetrics.mockResolvedValueOnce({
      earning: null,
      basePay: null,
      returnPay: null,
      durationSeconds: null,
      etaMinutes: null,
    });

    const res = await reportPickupIssue('rider-tok', ORDER, RIDER);

    expect(res.success).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith('report_pickup_issue_v2', {
      p_restaurant_id: TENANT,
      p_order_id: ORDER,
      p_rider_id: RIDER,
      p_survivor_earning: null,
      p_survivor_base_pay: null,
      p_survivor_return_pay: null,
      p_survivor_duration_seconds: null,
      p_survivor_eta_minutes: null,
      ...READY_SURVIVOR_SNAPSHOT,
      ...PAYOUT_SNAPSHOT,
    });
  });
});
