import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyAdminSession: vi.fn(),
  requireRiderMembership: vi.fn(),
  getRiderPayoutConfig: vi.fn(),
  isAutomaticBatchingEnabled: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock('next/headers', () => ({
  cookies: () => ({ get: () => undefined, set: vi.fn() }),
  headers: vi.fn(async () => ({ get: () => '127.0.0.1' })),
}));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom, rpc: mocks.mockRpc },
}));
vi.mock('@/lib/auth', () => ({
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: vi.fn(async () => ({ success: false })),
  signRiderSession: vi.fn(async () => 'token'),
  refreshRiderToken: vi.fn(async () => ({ success: false })),
  verifyAdminSession: mocks.verifyAdminSession,
  requireRiderMembership: mocks.requireRiderMembership,
}));
vi.mock('@/lib/validation', () => ({
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: (lat: unknown, lng: unknown) =>
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    typeof lng === 'number' &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180,
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
}));
vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: mocks.getRiderPayoutConfig,
}));
vi.mock('@/lib/batchingConfig', () => ({
  isAutomaticBatchingEnabled: mocks.isAutomaticBatchingEnabled,
}));
vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));
vi.mock('bcryptjs', () => ({ default: { compare: vi.fn() } }));

import {
  acceptSecondOrderOffer,
  getOffersForRider,
} from '@/app/actions/riderActions.server';
import {
  evaluateAutomaticBatch,
  resolveCachedOrEstimatedLeg,
  type SecondOrderOffer,
} from '@/lib/automaticBatch';
import {
  activeTripStartIso,
  toOrderSnapshot,
  type SecondOrderOrderRow,
} from '@/lib/secondOrderOffer';
import { clearTripRouteCaches } from '@/lib/tripRouteCache';

const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ACTIVE_ID = '33333333-3333-4333-8333-333333333333';
const CANDIDATE_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ID = '55555555-5555-4555-8555-555555555555';
const NOW_ISO = '2027-01-01T10:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const RESTAURANT = { lat: 24.79, lng: 85.01 };
const RIDER_LOCATION = { lat: 24.785, lng: 85.005, updatedAt: NOW_ISO };
const PAYOUT_CONFIG = {
  perKmRate: 12,
  returnPayEnabled: true,
  returnPayPerKm: 3,
  peakPayEnabled: false,
  peakPayStart: null,
  peakPayEnd: null,
  peakPayAmount: 0,
};

function orderRow(overrides: Partial<SecondOrderOrderRow> = {}): SecondOrderOrderRow {
  return {
    id: CANDIDATE_ID,
    order_status: 'ready',
    rider_id: null,
    restaurant_id: TENANT_A,
    batch_id: null,
    lat: 24.792,
    lng: 85.012,
    distance_km: 3,
    duration_seconds: 480,
    prep_deadline: '2027-01-02T10:20:00.000Z',
    accepted_at: '2027-01-01T09:50:00.000Z',
    rider_accepted_at: null,
    created_at: '2027-01-01T09:50:00.000Z',
    eta_minutes: 25,
    rider_earning: 40,
    rider_peak_pay: null,
    rapido_booked_at: null,
    pickup_otp_verified_at: null,
    rider_started_at: null,
    food_ready_at: null,
    ...overrides,
  };
}

function activeOrderRow(overrides: Partial<SecondOrderOrderRow> = {}): SecondOrderOrderRow {
  return orderRow({
    id: ACTIVE_ID,
    rider_id: RIDER_ID,
    lat: 24.795,
    lng: 85.015,
    distance_km: 3,
    duration_seconds: 500,
    prep_deadline: '2027-01-02T10:25:00.000Z',
    rider_accepted_at: '2027-01-01T09:55:00.000Z',
    rider_earning: 42,
    ...overrides,
  });
}

function riderRow(overrides: Record<string, unknown> = {}) {
  return {
    phone: '9999999999',
    is_online: true,
    is_active: true,
    order_returns: [],
    rider_memberships: [{ id: 'm1', restaurant_id: TENANT_A, status: 'active' }],
    current_location: { lat: RIDER_LOCATION.lat, lng: RIDER_LOCATION.lng },
    location_updated_at: NOW_ISO,
    ...overrides,
  };
}

type Result = { data: unknown; error: unknown };

function chain(result: Result | (() => Result)) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is', 'in', 'not', 'order', 'limit', 'upsert', 'update', 'delete']) {
    q[method] = vi.fn(() => q);
  }
  const resolveResult = () => (typeof result === 'function' ? result() : result);
  q.single = vi.fn(async () => resolveResult());
  q.maybeSingle = vi.fn(async () => resolveResult());
  (q as { then: (resolve: (v: Result) => void) => void }).then = (resolve) => resolve(resolveResult());
  return q;
}

interface DbScript {
  riders?: Result | Result[] | (() => Result);
  orders?: Array<Result | (() => Result)>;
  restaurants?: Result;
  restaurant_settings_v2?: Result;
  rider_offer_rejections?: Result;
  order_pickup_codes?: Result;
  [table: string]: unknown;
}

function programDb(script: DbScript) {
  const orders = [...(script.orders ?? [])];
  mocks.mockFrom.mockImplementation((table: string) => {
    if (table === 'orders') {
      const next = orders.shift();
      if (!next) throw new Error('unexpected extra orders query');
      return chain(next);
    }
    const entry = script[table];
    if (Array.isArray(entry)) {
      const next = entry[0] as Result;
      entry.shift();
      return chain(next);
    }
    if (typeof entry === 'function') {
      return chain(entry as () => Result);
    }
    if (entry) return chain(entry as Result);
    throw new Error(`unexpected table: ${table}`);
  });
}

function mockRpc() {
  mocks.mockRpc.mockImplementation(async (name: string) => {
    if (name === 'db_now') return { data: NOW_ISO, error: null };
    if (name === 'accept_second_order_batch_v2') {
      return {
        data: [{
          accepted: true,
          batch_id: 'batch-1',
          order_ids: [ACTIVE_ID, CANDIDATE_ID],
          stop_order: [ACTIVE_ID, CANDIDATE_ID],
          reason: null,
        }],
        error: null,
      };
    }
    return { data: null, error: null };
  });
}

function validOffer(
  active: SecondOrderOrderRow = activeOrderRow(),
  candidate: SecondOrderOrderRow = orderRow(),
): SecondOrderOffer {
  const evaluation = evaluateAutomaticBatch({
    activeOrder: toOrderSnapshot(active),
    candidateOrder: toOrderSnapshot(candidate),
    riderLocation: RIDER_LOCATION,
    restaurant: RESTAURANT,
    nowMs: NOW_MS,
    payoutConfig: PAYOUT_CONFIG,
    resolveLeg: resolveCachedOrEstimatedLeg,
  });
  if (!evaluation.compatible) throw new Error('test offer not compatible: ' + evaluation.reason);
  return evaluation.offer;
}

function offerScript(
  active: SecondOrderOrderRow = activeOrderRow(),
  candidates: SecondOrderOrderRow[] = [orderRow()],
) {
  return {
    riders: { data: riderRow(), error: null },
    orders: [
      { data: [active], error: null },
      { data: candidates, error: null },
    ],
    rider_offer_rejections: { data: [], error: null },
    order_pickup_codes: { data: [], error: null },
    restaurants: { data: { latitude: RESTAURANT.lat, longitude: RESTAURANT.lng }, error: null },
    restaurant_settings_v2: { data: null, error: null },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Fixtures share NOW_ISO with the mocked db_now RPC; isOrderStale falls back
  // to Date.now(), so pin the wall clock too (without faking async timers).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
  clearTripRouteCaches();
  mocks.verifyAdminSession.mockResolvedValue({ success: false });
  mocks.verifyRiderToken.mockResolvedValue({
    success: true,
    session: { id: RIDER_ID, tenantId: TENANT_A, phone: '9999999999', name: 'Rider' },
  });
  mocks.requireRiderMembership.mockResolvedValue({
    success: true,
    membership: { id: 'm1', restaurantId: TENANT_A },
  });
  mocks.getRiderPayoutConfig.mockResolvedValue(PAYOUT_CONFIG);
  mocks.isAutomaticBatchingEnabled.mockResolvedValue(true);
  mockRpc();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getOffersForRider automatic second-order offer', () => {
  it('returns a second-order offer for one ready active order and a compatible tenant candidate', async () => {
    programDb(offerScript());

    const result = await getOffersForRider('token');

    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
    expect(result.secondOrderOffer).not.toBeNull();
    expect(result.secondOrderOffer?.activeOrderId).toBe(ACTIVE_ID);
    expect(result.secondOrderOffer?.candidateOrderId).toBe(CANDIDATE_ID);
    expect(result.secondOrderOffer?.combinedPayout).toBeGreaterThan(0);
    expect(result.secondOrderOffer?.additionalEarning).toBeGreaterThan(0);
    expect(mocks.isAutomaticBatchingEnabled).toHaveBeenCalledWith(TENANT_A);
  });

  it('withholds second-order offers when the tenant switch is off and re-reads it fresh on the next poll', async () => {
    mocks.isAutomaticBatchingEnabled.mockResolvedValueOnce(false);
    programDb(offerScript());

    const offResult = await getOffersForRider('token');
    expect(offResult.success).toBe(true);
    expect(offResult.data).toEqual([]);
    expect(offResult.secondOrderOffer).toBeNull();
    expect(mocks.isAutomaticBatchingEnabled).toHaveBeenCalledWith(TENANT_A);

    // Next poll after the owner switches batching back on must see the fresh value.
    programDb(offerScript());
    const onResult = await getOffersForRider('token');
    expect(onResult.success).toBe(true);
    expect(onResult.secondOrderOffer?.activeOrderId).toBe(ACTIVE_ID);
    expect(mocks.isAutomaticBatchingEnabled).toHaveBeenCalledTimes(2);
  });

  it('still returns first-order solo offers when batching is off', async () => {
    mocks.isAutomaticBatchingEnabled.mockResolvedValueOnce(false);
    programDb({
      riders: { data: riderRow(), error: null },
      orders: [
        { data: [], error: null },
        {
          data: [
            orderRow({
              prep_deadline: '2031-01-01T10:20:00.000Z',
              created_at: '2031-01-01T09:50:00.000Z',
            }),
          ],
          error: null,
        },
      ],
      rider_offer_rejections: { data: [], error: null },
    });

    const result = await getOffersForRider('token');

    expect(result.success).toBe(true);
    expect(result.secondOrderOffer).toBeNull();
    expect(result.data).toHaveLength(1);
    expect(result.data?.[0]?.id).toBe(CANDIDATE_ID);
    expect(mocks.isAutomaticBatchingEnabled).toHaveBeenCalledWith(TENANT_A);
  });

  it('excludes candidates from another tenant even if returned by the query', async () => {
    programDb(offerScript(activeOrderRow(), [
      orderRow({ id: OTHER_ID, restaurant_id: TENANT_B }),
    ]));

    const result = await getOffersForRider('token');

    expect(result.success).toBe(true);
    expect(result.secondOrderOffer).toBeNull();
  });

  it('does not offer a second order when the active order is not ready', async () => {
    programDb({
      riders: { data: riderRow(), error: null },
      orders: [{ data: [activeOrderRow({ order_status: 'out_for_delivery' })], error: null }],
    });

    const result = await getOffersForRider('token');

    expect(result.success).toBe(true);
    expect(result.data).toEqual([]);
    expect(result.secondOrderOffer).toBeNull();
    expect(mocks.mockFrom).not.toHaveBeenCalledWith('order_pickup_codes');
  });

  it('does not offer when rider location is older than 60 seconds (DB clock)', async () => {
    const stale = new Date(NOW_MS - 61_000).toISOString();
    programDb({
      riders: {
        data: riderRow({ location_updated_at: stale }),
        error: null,
      },
      orders: [{ data: [activeOrderRow()], error: null }],
    });

    const result = await getOffersForRider('token');

    expect(result.success).toBe(true);
    expect(result.secondOrderOffer).toBeNull();
  });

  it('suppresses a candidate rejected after the current trip started', async () => {
    const active = activeOrderRow();
    const script = offerScript(active, [orderRow()]);
    script.rider_offer_rejections = {
      data: [{ order_id: CANDIDATE_ID, rejected_at: new Date(NOW_MS + 1000).toISOString() }],
      error: null,
    };
    programDb(script);

    const result = await getOffersForRider('token');

    expect(result.success).toBe(true);
    expect(result.secondOrderOffer).toBeNull();
    expect(activeTripStartIso(active)).toBe(active.rider_accepted_at);
  });

  it('does not offer when the active pickup code is already closed', async () => {
    const script = offerScript();
    script.order_pickup_codes = {
      data: [{ order_id: ACTIVE_ID, closed_at: NOW_ISO }],
      error: null,
    };
    programDb(script);

    const result = await getOffersForRider('token');

    expect(result.success).toBe(true);
    expect(result.secondOrderOffer).toBeNull();
  });

  it('blocks offers only for a pending return at the active tenant', async () => {
    programDb({
      riders: {
        data: riderRow({
          order_returns: [{ id: 'ret-b', status: 'pending', restaurant_id: TENANT_B }],
        }),
        error: null,
      },
      orders: [
        { data: [activeOrderRow()], error: null },
        { data: [orderRow()], error: null },
      ],
      rider_offer_rejections: { data: [], error: null },
      order_pickup_codes: { data: [], error: null },
      restaurants: { data: { latitude: RESTAURANT.lat, longitude: RESTAURANT.lng }, error: null },
    });

    const otherTenantReturn = await getOffersForRider('token');
    expect(otherTenantReturn.success).toBe(true);
    expect(otherTenantReturn.secondOrderOffer).not.toBeNull();

    programDb({
      riders: {
        data: riderRow({
          order_returns: [{ id: 'ret-a', status: 'pending', restaurant_id: TENANT_A }],
        }),
        error: null,
      },
    });
    const ownTenantReturn = await getOffersForRider('token');
    expect(ownTenantReturn.success).toBe(true);
    expect(ownTenantReturn.secondOrderOffer).toBeNull();
    expect(ownTenantReturn.data).toEqual([]);
  });

  it('scopes active, candidate, rejection and pickup-code queries to the membership tenant', async () => {
    const eqCalls: Array<[string, string, unknown]> = [];
    const script = offerScript();
    const orders = [
      chain({ data: [activeOrderRow()], error: null }),
      chain({ data: [orderRow()], error: null }),
    ];
    mocks.mockFrom.mockImplementation((table: string) => {
      let q: Record<string, unknown>;
      if (table === 'orders') {
        q = orders.shift()!;
      } else if (table === 'riders') {
        q = chain({ data: riderRow(), error: null });
      } else {
        q = chain((script[table] as Result) ?? { data: null, error: null });
      }
      const eq = q.eq as ReturnType<typeof vi.fn>;
      eq.mockImplementation((col: string, val: unknown) => {
        eqCalls.push([table, col, val]);
        return q;
      });
      return q;
    });

    await getOffersForRider('token');

    const ordersTenantEq = eqCalls.filter(([t, c]) => t === 'orders' && c === 'restaurant_id');
    expect(ordersTenantEq.length).toBeGreaterThanOrEqual(2);
    expect(ordersTenantEq.every(([, , v]) => v === TENANT_A)).toBe(true);
    expect(eqCalls).toContainEqual(['rider_offer_rejections', 'restaurant_id', TENANT_A]);
    expect(eqCalls).toContainEqual(['order_pickup_codes', 'restaurant_id', TENANT_A]);
  });
});

describe('acceptSecondOrderOffer', () => {
  function acceptScript(active = activeOrderRow(), candidate = orderRow()) {
    return {
      riders: { data: riderRow(), error: null },
      orders: [
        { data: [active], error: null }, // active list
        { data: candidate, error: null }, // candidate by id
      ],
      rider_offer_rejections: { data: [], error: null },
      order_pickup_codes: { data: [], error: null },
      restaurants: { data: { latitude: RESTAURANT.lat, longitude: RESTAURANT.lng }, error: null },
    };
  }

  it('fast-fails with batching_disabled before any write or RPC when the tenant switch is off', async () => {
    const offer = validOffer();
    mocks.isAutomaticBatchingEnabled.mockResolvedValueOnce(false);
    programDb(acceptScript());

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result).toMatchObject({
      success: false,
      code: 'STALE_OFFER',
      reason: 'batching_disabled',
      refresh: true,
    });
    expect(mocks.isAutomaticBatchingEnabled).toHaveBeenCalledWith(TENANT_A);
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('accept_second_order_batch_v2', expect.anything());
  });

  it('checks the switch for the rider membership tenant, not another tenant', async () => {
    const offer = validOffer();
    mocks.requireRiderMembership.mockResolvedValueOnce({
      success: true,
      membership: { id: 'm2', restaurantId: TENANT_B },
    });
    mocks.isAutomaticBatchingEnabled.mockResolvedValueOnce(false);
    programDb(acceptScript());

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result).toMatchObject({
      success: false,
      code: 'STALE_OFFER',
      reason: 'batching_disabled',
      refresh: true,
    });
    expect(mocks.isAutomaticBatchingEnabled).toHaveBeenCalledWith(TENANT_B);
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('accept_second_order_batch_v2', expect.anything());
  });

  it('maps an RPC batching_disabled refusal to a refreshable stale offer with reason batching_disabled', async () => {
    const active = activeOrderRow();
    const candidate = orderRow();
    const offer = validOffer(active, candidate);
    programDb(acceptScript(active, candidate));
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'db_now') return { data: NOW_ISO, error: null };
      if (name === 'accept_second_order_batch_v2') {
        return {
          data: [{
            accepted: false,
            batch_id: null,
            order_ids: [],
            stop_order: [],
            reason: 'batching_disabled',
          }],
          error: null,
        };
      }
      return { data: null, error: null };
    });

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result).toMatchObject({
      success: false,
      code: 'STALE_OFFER',
      reason: 'batching_disabled',
      refresh: true,
    });
  });

  it('rejects invalid request payloads before touching the database', async () => {
    const result = await acceptSecondOrderOffer('token', RIDER_ID, {} as unknown as SecondOrderOffer);

    expect(result).toMatchObject({ success: false, code: 'INVALID_REQUEST', refresh: false });
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('rejects a stale offer when route/version changes before accepting (no RPC)', async () => {
    const offer = validOffer();
    programDb(acceptScript());
    const tampered = { ...offer, version: 'stale-version' };

    const result = await acceptSecondOrderOffer('token', RIDER_ID, tampered);

    expect(result).toMatchObject({ success: false, code: 'STALE_OFFER', refresh: true });
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('accept_second_order_batch_v2', expect.anything());
  });

  it('returns CHANGED_PAYOUT when the recomputed quote differs from the offered quote', async () => {
    const offer = validOffer();
    const changed = { ...offer, additionalEarning: offer.additionalEarning + 1 };
    programDb(acceptScript());

    const result = await acceptSecondOrderOffer('token', RIDER_ID, changed);

    expect(result).toMatchObject({ success: false, code: 'CHANGED_PAYOUT', refresh: true });
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('accept_second_order_batch_v2', expect.anything());
  });

  it('calls the tenant-scoped RPC with the recomputed snapshot and injected tenant id', async () => {
    const active = activeOrderRow();
    const candidate = orderRow();
    const offer = validOffer(active, candidate);
    programDb(acceptScript(active, candidate));

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result.success).toBe(true);
    expect(result.data?.batchId).toBe('batch-1');
    const rpcCall = mocks.mockRpc.mock.calls.find(
      ([name]) => name === 'accept_second_order_batch_v2',
    );
    expect(rpcCall).toBeDefined();
    const args = rpcCall![1] as Record<string, unknown>;
    expect(args.p_restaurant_id).toBe(TENANT_A);
    expect(args.p_rider_id).toBe(RIDER_ID);
    expect(args.p_active_order_id).toBe(ACTIVE_ID);
    expect(args.p_candidate_order_id).toBe(CANDIDATE_ID);
    expect(args.p_first_order_id).toBe(offer.firstOrderId);
    expect(args.p_second_order_id).toBe(offer.secondOrderId);
    expect(args.p_first_base_pay).toBe(offer.firstStopPayout.basePay);
    expect(args.p_second_return_pay).toBe(offer.secondStopPayout.returnPay);
    expect(args.p_expected_base_rate_per_km).toBe(PAYOUT_CONFIG.perKmRate);
    expect(args.p_expected_return_pay_per_km).toBe(PAYOUT_CONFIG.returnPayPerKm);
    expect(args.p_expected_peak_pay_amount).toBe(PAYOUT_CONFIG.peakPayAmount);
    expect(args.p_expected_active_rider_earning).toBe(active.rider_earning);
    expect(args.p_expected_candidate_rider_earning).toBe(candidate.rider_earning);
    expect(mocks.revalidatePath).toHaveBeenCalledWith(`/track/order/${ACTIVE_ID}`);
  });

  it('refuses a candidate owned by another tenant without calling the RPC', async () => {
    const active = activeOrderRow();
    const offer = validOffer(active, orderRow());
    programDb(acceptScript(active, orderRow({ restaurant_id: TENANT_B })));

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result).toMatchObject({ success: false, code: 'STALE_OFFER', refresh: true });
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('accept_second_order_batch_v2', expect.anything());
  });

  it('blocks acceptance for a pending return at this tenant but not at another tenant', async () => {
    const active = activeOrderRow();
    const candidate = orderRow();
    const offer = validOffer(active, candidate);

    programDb({
      ...acceptScript(active, candidate),
      riders: {
        data: riderRow({
          order_returns: [{ id: 'ret-a', status: 'pending', restaurant_id: TENANT_A }],
        }),
        error: null,
      },
    });
    const blocked = await acceptSecondOrderOffer('token', RIDER_ID, offer);
    expect(blocked).toMatchObject({ success: false, code: 'REFUSED', reason: 'rider_ineligible' });
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('accept_second_order_batch_v2', expect.anything());

    programDb({
      ...acceptScript(active, candidate),
      riders: {
        data: riderRow({
          order_returns: [{ id: 'ret-b', status: 'pending', restaurant_id: TENANT_B }],
        }),
        error: null,
      },
    });
    const allowed = await acceptSecondOrderOffer('token', RIDER_ID, offer);
    expect(allowed.success).toBe(true);
  });

  it('maps tenant-scoped RPC refusals to stable failure codes', async () => {
    const active = activeOrderRow();
    const candidate = orderRow();
    const offer = validOffer(active, candidate);
    programDb(acceptScript(active, candidate));
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'db_now') return { data: NOW_ISO, error: null };
      return {
        data: [{ accepted: false, batch_id: null, order_ids: null, stop_order: null, reason: 'suppressed' }],
        error: null,
      };
    });

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result).toMatchObject({
      success: false,
      code: 'REFUSED',
      reason: 'suppressed',
      refresh: true,
    });
  });

  it('refuses a rider whose membership tenant does not match the session claim', async () => {
    mocks.requireRiderMembership.mockResolvedValueOnce({ success: false, error: 'Wrong restaurant' });
    const offer = validOffer();
    programDb(acceptScript());

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result.success).toBe(false);
    expect(result.code).toBe('INVALID_REQUEST');
    expect(mocks.mockFrom).not.toHaveBeenCalled();
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('refuses a candidate rejected during the current trip before calling the RPC', async () => {
    const active = activeOrderRow();
    const candidate = orderRow();
    const offer = validOffer(active, candidate);
    programDb({
      ...acceptScript(active, candidate),
      rider_offer_rejections: {
        data: [{ order_id: CANDIDATE_ID, rejected_at: new Date(NOW_MS + 1000).toISOString() }],
        error: null,
      },
    });

    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'db_now') return { data: NOW_ISO, error: null };
      return {
        data: [{ accepted: true, batch_id: 'batch-b', order_ids: [ACTIVE_ID, CANDIDATE_ID], stop_order: [ACTIVE_ID, CANDIDATE_ID], reason: null }],
        error: null,
      };
    });

    const result = await acceptSecondOrderOffer('token', RIDER_ID, offer);

    expect(result).toMatchObject({ success: false, code: 'REFUSED', reason: 'suppressed' });
    expect(mocks.mockRpc).not.toHaveBeenCalledWith('accept_second_order_batch_v2', expect.anything());
  });
});
