import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Client as PgClient, type Client } from 'pg';
import { startEmbeddedPostgres, replayAllMigrations, type EmbeddedPgHandle } from './support/embeddedPg';

interface RestaurantFixture {
  id: string;
}

async function createRestaurant(client: Client, name = 'Tenant'): Promise<RestaurantFixture> {
  const { rows } = await client.query<{ id: string }>(
    'INSERT INTO public.restaurants (name) VALUES ($1) RETURNING id',
    [name],
  );
  return { id: rows[0].id };
}

async function setPayoutSettings(
  client: Client,
  restaurantId: string,
  patch: Partial<{
    rider_base_rate_per_km: number;
    return_pay_enabled: boolean;
    return_pay_per_km: number;
    peak_pay_enabled: boolean;
    peak_pay_start: string | null;
    peak_pay_end: string | null;
    peak_pay_amount: number;
  }> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO public.restaurant_settings_v2
       (restaurant_id, rider_base_rate_per_km, return_pay_enabled, return_pay_per_km,
        peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (restaurant_id) DO UPDATE SET
       rider_base_rate_per_km = EXCLUDED.rider_base_rate_per_km,
       return_pay_enabled = EXCLUDED.return_pay_enabled,
       return_pay_per_km = EXCLUDED.return_pay_per_km,
       peak_pay_enabled = EXCLUDED.peak_pay_enabled,
       peak_pay_start = EXCLUDED.peak_pay_start,
       peak_pay_end = EXCLUDED.peak_pay_end,
       peak_pay_amount = EXCLUDED.peak_pay_amount`,
    [
      restaurantId,
      patch.rider_base_rate_per_km ?? 12,
      patch.return_pay_enabled ?? false,
      patch.return_pay_per_km ?? 3,
      patch.peak_pay_enabled ?? false,
      patch.peak_pay_start ?? null,
      patch.peak_pay_end ?? null,
      patch.peak_pay_amount ?? 0,
    ],
  );
}

async function createRider(
  client: Client,
  restaurantId: string,
  opts: { membership?: boolean; status?: string } = {},
): Promise<{ id: string; phone: string }> {
  const suffix = randomUUID().slice(0, 8);
  const phone = `8${Math.floor(10_000_000_000 + Math.random() * 89_999_999_999)}`.slice(0, 12);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.riders
       (username, phone, password_hash, name, is_active, is_online, current_location, location_updated_at)
     VALUES ($1, $2, 'hash', 'Test Rider', true, true,
             jsonb_build_object('lat', 24.79, 'lng', 85.01),
             date_trunc('milliseconds', now()))
     RETURNING id`,
    [`rider_${suffix}`, phone],
  );
  if (opts.membership !== false) {
    await client.query(
      `INSERT INTO public.rider_memberships (rider_id, restaurant_id, status)
       VALUES ($1, $2, $3)`,
      [rows[0].id, restaurantId, opts.status ?? 'active'],
    );
  }
  return { id: rows[0].id, phone };
}

interface OrderSeed {
  restaurantId: string;
  riderId?: string | null;
  status?: string;
  lat?: number;
  lng?: number;
  distanceKm?: number;
  durationSeconds?: number;
  prepDeadline?: string;
  etaMinutes?: number;
  riderEarning?: number | null;
  riderBasePay?: number | null;
  riderReturnPay?: number | null;
  riderPeakPay?: number | null;
  pickupOtpVerifiedAt?: string | null;
  riderStartedAt?: string | null;
  batchId?: string | null;
  batchIndex?: number | null;
  pickupIssueAt?: string | null;
  foodReadyAt?: string | null;
  manualDispatch?: boolean | null;
  manualDispatchNote?: string | null;
}

async function createOrder(client: Client, seed: OrderSeed): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.orders
       (id, customer_name, customer_phone, delivery_address, items, total_amount,
        payment_method, payment_status, order_status, restaurant_id, rider_id,
        lat, lng, distance_km, duration_seconds, prep_deadline, eta_minutes,
        rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay,
        pickup_otp_verified_at, rider_started_at, batch_id, batch_index,
        pickup_issue_at, food_ready_at, manual_dispatch, manual_dispatch_note,
        created_at, accepted_at, rider_accepted_at)
     VALUES ($1, 'Customer', '9000000000', 'Addr', '[]'::jsonb, 100, 'cod', 'pending',
             $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
             $17, $18, $19, $20, $21, $22, '2031-01-01T09:20:00.000Z',
             '2031-01-01T09:25:00.000Z', '2031-01-01T09:30:00.000Z')`,
    [
      id,
      seed.status ?? 'ready',
      seed.restaurantId,
      seed.riderId ?? null,
      seed.lat ?? 24.79,
      seed.lng ?? 85.01,
      seed.distanceKm ?? 1.5,
      seed.durationSeconds ?? 240,
      seed.prepDeadline ?? '2031-01-01T10:30:00.000Z',
      seed.etaMinutes ?? 35,
      seed.riderEarning ?? null,
      seed.riderBasePay ?? null,
      seed.riderReturnPay ?? null,
      seed.riderPeakPay ?? null,
      seed.pickupOtpVerifiedAt ?? null,
      seed.riderStartedAt ?? null,
      seed.batchId ?? null,
      seed.batchIndex ?? null,
      seed.pickupIssueAt ?? null,
      seed.foodReadyAt ?? null,
      seed.manualDispatch ?? null,
      seed.manualDispatchNote ?? null,
    ],
  );
  return id;
}

async function createPickupCode(
  client: Client,
  orderId: string,
  restaurantId: string,
  opts: { closedAt?: string | null; closedReason?: string | null; closedBy?: string | null } = {},
): Promise<void> {
  await client.query(
    `INSERT INTO public.order_pickup_codes
       (order_id, restaurant_id, code_hash, code_enc, closed_at, closed_reason, closed_by)
     VALUES ($1, $2, 'hash', 'enc', $3, $4, $5)`,
    [
      orderId,
      restaurantId,
      opts.closedAt ?? null,
      opts.closedReason ?? null,
      opts.closedBy ?? null,
    ],
  );
}

async function fetchOrder(client: Client, id: string) {
  const { rows } = await client.query<{
    rider_id: string | null;
    rider_phone: string | null;
    rider_accepted_at: Date | null;
    order_status: string;
    batch_id: string | null;
    batch_index: number | null;
    rider_earning: string | null;
    rider_base_pay: string | null;
    rider_return_pay: string | null;
    rider_peak_pay: string | null;
    pickup_otp_verified_at: Date | null;
    rider_started_at: Date | null;
    pickup_issue_at: Date | null;
    food_ready_at: Date | null;
    manual_dispatch: boolean | null;
    manual_dispatch_by: string | null;
    manual_dispatch_note: string | null;
    distance_km: string | null;
    duration_seconds: number | null;
    lat: number | null;
    lng: number | null;
    prep_deadline: Date | null;
    eta_minutes: number | null;
  }>(
    `SELECT rider_id, rider_phone, rider_accepted_at, order_status, batch_id,
            batch_index, rider_earning, rider_base_pay, rider_return_pay,
            rider_peak_pay, pickup_otp_verified_at, rider_started_at,
            pickup_issue_at, food_ready_at, manual_dispatch, manual_dispatch_by,
            manual_dispatch_note, distance_km, duration_seconds, lat, lng,
            prep_deadline, eta_minutes
       FROM public.orders WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function fetchPickupCode(client: Client, orderId: string) {
  const { rows } = await client.query<{
    closed_at: Date | null;
    closed_reason: string | null;
    closed_by: string | null;
  }>(
    `SELECT closed_at, closed_reason, closed_by
       FROM public.order_pickup_codes WHERE order_id = $1`,
    [orderId],
  );
  return rows[0];
}

async function fetchBatchExists(client: Client, id: string): Promise<boolean> {
  const { rows } = await client.query('SELECT 1 FROM public.batches WHERE id = $1', [id]);
  return rows.length > 0;
}

interface SnapshotRow {
  id: string;
  order_status: string;
  distance_km: string | null;
  duration_seconds: number | null;
  lat: number | null;
  lng: number | null;
  prep_deadline: Date | null;
  eta_minutes: number | null;
  rider_earning: string | null;
  rider_base_pay: string | null;
  rider_return_pay: string | null;
  rider_peak_pay: string | null;
}

async function fetchSnapshot(client: Client, id: string): Promise<SnapshotRow> {
  const { rows } = await client.query<SnapshotRow>(
    `SELECT id, order_status, distance_km, duration_seconds, lat, lng,
            prep_deadline, eta_minutes, rider_earning, rider_base_pay,
            rider_return_pay, rider_peak_pay
       FROM public.orders WHERE id = $1`,
    [id],
  );
  return rows[0];
}

const PAYOUT_EXPECTED = {
  base_rate_per_km: 12,
  return_pay_enabled: false,
  return_pay_per_km: 3,
  peak_pay_enabled: false,
  peak_pay_start: null as string | null,
  peak_pay_end: null as string | null,
  peak_pay_amount: 0,
};

function payoutExpectedArgs(): unknown[] {
  return [
    PAYOUT_EXPECTED.base_rate_per_km,
    PAYOUT_EXPECTED.return_pay_enabled,
    PAYOUT_EXPECTED.return_pay_per_km,
    PAYOUT_EXPECTED.peak_pay_enabled,
    PAYOUT_EXPECTED.peak_pay_start,
    PAYOUT_EXPECTED.peak_pay_end,
    PAYOUT_EXPECTED.peak_pay_amount,
  ];
}

function snapshotArgs(row: SnapshotRow): unknown[] {
  return [
    row.id,
    row.order_status,
    row.distance_km,
    row.duration_seconds,
    row.lat,
    row.lng,
    row.prep_deadline,
    row.eta_minutes,
    row.rider_earning,
    row.rider_base_pay,
    row.rider_return_pay,
    row.rider_peak_pay,
  ];
}

function normalizeMetrics(
  snapshot: SnapshotRow,
  metric: {
    earning: number;
    base_pay: number;
    return_pay: number;
    duration_seconds: number;
    eta_minutes: number;
  },
) {
  return {
    payout: {
      rider_base_rate_per_km: PAYOUT_EXPECTED.base_rate_per_km,
      return_pay_enabled: PAYOUT_EXPECTED.return_pay_enabled,
      return_pay_per_km: PAYOUT_EXPECTED.return_pay_per_km,
      peak_pay_enabled: PAYOUT_EXPECTED.peak_pay_enabled,
      peak_pay_start: PAYOUT_EXPECTED.peak_pay_start,
      peak_pay_end: PAYOUT_EXPECTED.peak_pay_end,
      peak_pay_amount: PAYOUT_EXPECTED.peak_pay_amount,
    },
    survivors: [
      {
        order_id: snapshot.id,
        earning: metric.earning,
        base_pay: metric.base_pay,
        return_pay: metric.return_pay,
        duration_seconds: metric.duration_seconds,
        eta_minutes: metric.eta_minutes,
        expected: {
          status: snapshot.order_status,
          distance_km: Number(snapshot.distance_km),
          duration_seconds: snapshot.duration_seconds,
          lat: snapshot.lat,
          lng: snapshot.lng,
          prep_deadline: snapshot.prep_deadline
            ? snapshot.prep_deadline.toISOString()
            : null,
          eta_minutes: snapshot.eta_minutes,
          rider_earning: snapshot.rider_earning === null ? null : Number(snapshot.rider_earning),
          rider_base_pay: snapshot.rider_base_pay === null ? null : Number(snapshot.rider_base_pay),
          rider_return_pay:
            snapshot.rider_return_pay === null ? null : Number(snapshot.rider_return_pay),
          rider_peak_pay: snapshot.rider_peak_pay === null ? null : Number(snapshot.rider_peak_pay),
        },
      },
    ],
  };
}

const REPORT_V2_PARAM_COUNT = 27;
const CANCEL_V2_PARAM_COUNT = 26;

async function callReportV2(
  client: Client,
  restaurantId: string,
  orderId: string,
  riderId: string,
  opts: {
    metrics?: { earning: number; base_pay: number; return_pay: number; duration_seconds: number; eta_minutes: number } | null;
    survivor?: SnapshotRow | null;
    payout?: unknown[] | null;
  } = {},
) {
  const m = opts.metrics ?? null;
  const s = opts.survivor ?? null;
  const args = [
    restaurantId,
    orderId,
    riderId,
    m?.earning ?? null,
    m?.base_pay ?? null,
    m?.return_pay ?? null,
    m?.duration_seconds ?? null,
    m?.eta_minutes ?? null,
    ...(s ? snapshotArgs(s) : [null, null, null, null, null, null, null, null, null, null, null, null]),
    ...(opts.payout ?? [null, null, null, null, null, null, null]),
  ];
  expect(args).toHaveLength(REPORT_V2_PARAM_COUNT);
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    ok: boolean;
    reason: string;
    released_order_id: string | null;
    survivor_order_id: string | null;
    batch_deleted: boolean;
  }>(`SELECT * FROM public.report_pickup_issue_v2(${placeholders})`, args);
  return rows[0];
}

async function callCancelV2(
  client: Client,
  restaurantId: string,
  orderId: string,
  opts: {
    metrics?: { earning: number; base_pay: number; return_pay: number; duration_seconds: number; eta_minutes: number } | null;
    survivor?: SnapshotRow | null;
    payout?: unknown[] | null;
  } = {},
) {
  const m = opts.metrics ?? null;
  const s = opts.survivor ?? null;
  const args = [
    restaurantId,
    orderId,
    m?.earning ?? null,
    m?.base_pay ?? null,
    m?.return_pay ?? null,
    m?.duration_seconds ?? null,
    m?.eta_minutes ?? null,
    ...(s ? snapshotArgs(s) : [null, null, null, null, null, null, null, null, null, null, null, null]),
    ...(opts.payout ?? [null, null, null, null, null, null, null]),
  ];
  expect(args).toHaveLength(CANCEL_V2_PARAM_COUNT);
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    ok: boolean;
    reason: string;
    survivor_order_id: string | null;
    batch_deleted: boolean;
  }>(`SELECT * FROM public.cancel_order_batch_cleanup_v2(${placeholders})`, args);
  return rows[0];
}

async function callVerifyV2(
  client: Client,
  restaurantId: string,
  orderId: string,
  riderId: string,
  metrics: unknown | null = null,
) {
  const { rows } = await client.query<{ order_id: string; dispatched: boolean; reason: string }>(
    `SELECT * FROM public.verify_order_pickup_code_v2($1, $2, $3, $4)`,
    [restaurantId, orderId, riderId, metrics === null ? null : JSON.stringify(metrics)],
  );
  return rows[0];
}

async function callDispatchV2(
  client: Client,
  restaurantId: string,
  orderId: string,
  opts: { by?: string; metrics?: unknown | null } = {},
) {
  const { rows } = await client.query<{ order_id: string; dispatched: boolean; reason: string }>(
    `SELECT * FROM public.dispatch_order_pickup_v2($1, $2, $3, $4)`,
    [
      restaurantId,
      orderId,
      opts.by ?? 'owner',
      opts.metrics == null ? null : JSON.stringify(opts.metrics),
    ],
  );
  return rows[0];
}

async function setupBatchPair(
  client: Client,
  opts: {
    restaurantId?: string;
    riderId?: string;
    first?: Partial<OrderSeed>;
    second?: Partial<OrderSeed>;
    pickupCodes?: boolean;
    batchRow?: boolean;
  } = {},
) {
  const restaurantId =
    opts.restaurantId ?? (await createRestaurant(client)).id;
  await setPayoutSettings(client, restaurantId);
  const rider =
    opts.riderId !== undefined
      ? { id: opts.riderId, phone: '9000000000' }
      : await createRider(client, restaurantId);
  const batchId = opts.batchRow === false ? null : randomUUID();
  if (batchId) {
    await client.query(
      `INSERT INTO public.batches
         (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
       VALUES ($1, $2, '{}'::uuid[], '[]'::jsonb, 4.2, 0, 'automatic_batch', $3)`,
      [batchId, rider.id, restaurantId],
    );
  }
  const orderA = await createOrder(client, {
    restaurantId,
    riderId: rider.id,
    status: 'ready',
    distanceKm: 2,
    durationSeconds: 300,
    etaMinutes: 20,
    riderEarning: 52,
    riderBasePay: 36,
    riderReturnPay: 9,
    riderPeakPay: 7,
    batchId,
    batchIndex: 1,
    ...opts.first,
  });
  const orderB = await createOrder(client, {
    restaurantId,
    riderId: rider.id,
    status: 'ready',
    distanceKm: 1.5,
    durationSeconds: 240,
    etaMinutes: 35,
    riderEarning: 40,
    riderBasePay: 24,
    riderReturnPay: 5,
    riderPeakPay: 11,
    batchId,
    batchIndex: 2,
    ...opts.second,
  });
  if (batchId) {
    await client.query(
      `UPDATE public.batches SET order_ids = $2, stop_order = to_jsonb($2::uuid[]) WHERE id = $1`,
      [batchId, [orderA, orderB]],
    );
  }
  if (opts.pickupCodes !== false) {
    await createPickupCode(client, orderA, restaurantId);
    await createPickupCode(client, orderB, restaurantId);
  }
  return { restaurantId, riderId: rider.id, orderA, orderB, batchId };
}

describe('per-parcel batch lifecycle (#203)', () => {
  let pg: EmbeddedPgHandle;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'batch203-', portBase: 58400 });
    const { applied, total } = await replayAllMigrations(pg.client);
    expect(applied).toBe(total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
  });

  it('verifies only the requested parcel, leaves the sibling untouched, and is idempotent', async () => {
    const { restaurantId, riderId, orderA, orderB } = await setupBatchPair(pg.client);

    const first = await callVerifyV2(pg.client, restaurantId, orderA, riderId);
    expect(first).toEqual({ order_id: orderA, dispatched: true, reason: 'dispatched' });

    const a = await fetchOrder(pg.client, orderA);
    expect(a.order_status).toBe('out_for_delivery');
    expect(a.pickup_otp_verified_at).not.toBeNull();
    expect(a.rider_started_at).not.toBeNull();
    expect(a.manual_dispatch).toBe(false);
    expect((await fetchPickupCode(pg.client, orderA)).closed_reason).toBe('dispatched');

    const bBefore = await fetchOrder(pg.client, orderB);
    expect(bBefore.order_status).toBe('ready');
    expect(bBefore.pickup_otp_verified_at).toBeNull();
    expect(bBefore.rider_started_at).toBeNull();
    expect((await fetchPickupCode(pg.client, orderB)).closed_at).toBeNull();

    const repeat = await callVerifyV2(pg.client, restaurantId, orderA, riderId);
    expect(repeat).toEqual({ order_id: orderA, dispatched: true, reason: 'already_collected' });

    const second = await callVerifyV2(pg.client, restaurantId, orderB, riderId);
    expect(second).toEqual({ order_id: orderB, dispatched: true, reason: 'dispatched' });
    const b = await fetchOrder(pg.client, orderB);
    expect(b.order_status).toBe('out_for_delivery');
    expect(b.rider_started_at?.toISOString()).toBe(a.rider_started_at?.toISOString());

    const nonMemberRider = await createRider(pg.client, restaurantId, { membership: false });
    const refused = await callVerifyV2(pg.client, restaurantId, orderB, nonMemberRider.id);
    expect(refused.dispatched).toBe(false);
    expect(refused.reason).toBe('not_assigned');
  });

  it('owner dispatch moves only the selected parcel and stamps the audit actor', async () => {
    const { restaurantId, orderA, orderB } = await setupBatchPair(pg.client);

    const result = await callDispatchV2(pg.client, restaurantId, orderB, { by: 'owner' });
    expect(result).toEqual({ order_id: orderB, dispatched: true, reason: 'dispatched' });

    const b = await fetchOrder(pg.client, orderB);
    expect(b.order_status).toBe('out_for_delivery');
    expect(b.pickup_otp_verified_at).not.toBeNull();
    expect(b.manual_dispatch).toBe(true);
    expect(b.manual_dispatch_by).toBe('owner');
    expect(b.manual_dispatch_note).toBe('Owner dispatch: visual pickup code confirmed');

    const a = await fetchOrder(pg.client, orderA);
    expect(a.order_status).toBe('ready');
    expect(a.pickup_otp_verified_at).toBeNull();
    expect(a.manual_dispatch).toBeNull();
    expect((await fetchPickupCode(pg.client, orderA)).closed_at).toBeNull();

    const repeat = await callDispatchV2(pg.client, restaurantId, orderB);
    expect(repeat.reason).toBe('already_collected');
  });

  it('verify normalizes a stale invalid pre-pickup pair before dispatching', async () => {
    const restaurant = await createRestaurant(pg.client);
    await setPayoutSettings(pg.client, restaurant.id);
    const rider = await createRider(pg.client, restaurant.id);
    const batchId = randomUUID();
    await pg.client.query(
      `INSERT INTO public.batches
         (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
       VALUES ($1, $2, '{}'::uuid[], '[]'::jsonb, 4.2, 0, 'automatic_batch', $3)`,
      [batchId, rider.id, restaurant.id],
    );
    const cancelled = await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'cancelled',
      batchId,
      batchIndex: 2,
      distanceKm: 1.5,
      durationSeconds: 240,
      etaMinutes: 35,
      riderEarning: 40,
      riderBasePay: 24,
      riderReturnPay: 5,
      riderPeakPay: 11,
    });
    const survivor = await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'ready',
      batchId,
      batchIndex: 1,
      distanceKm: 2,
      durationSeconds: 300,
      etaMinutes: 20,
      riderEarning: 52,
      riderBasePay: 36,
      riderReturnPay: 9,
      riderPeakPay: 7,
    });
    await pg.client.query(
      `UPDATE public.batches SET order_ids = $2, stop_order = to_jsonb($2::uuid[]) WHERE id = $1`,
      [batchId, [survivor, cancelled]],
    );
    await createPickupCode(pg.client, survivor, restaurant.id);

    const snapshot = await fetchSnapshot(pg.client, survivor);
    const metrics = normalizeMetrics(snapshot, {
      earning: 27,
      base_pay: 24,
      return_pay: 3,
      duration_seconds: 420,
      eta_minutes: 22,
    });

    const result = await callVerifyV2(pg.client, restaurant.id, survivor, rider.id, metrics);
    expect(result).toEqual({ order_id: survivor, dispatched: true, reason: 'dispatched' });

    const after = await fetchOrder(pg.client, survivor);
    expect(after.order_status).toBe('out_for_delivery');
    expect(after.batch_id).toBeNull();
    expect(after.batch_index).toBeNull();
    expect(after.rider_base_pay).toBe('24.00');
    expect(after.rider_return_pay).toBe('3.00');
    expect(after.rider_earning).toBe('27.00');
    expect(after.duration_seconds).toBe(420);
    expect(after.eta_minutes).toBe(22);
    expect(after.rider_peak_pay).toBe('7.00');
    expect(await fetchBatchExists(pg.client, batchId)).toBe(false);

    const cancelledAfter = await fetchOrder(pg.client, cancelled);
    expect(cancelledAfter.batch_id).toBeNull();
    expect(cancelledAfter.order_status).toBe('cancelled');
    expect(cancelledAfter.rider_earning).toBe('40.00');
  });

  it('normalization refuses incomplete or stale metrics without mutating state', async () => {
    const restaurant = await createRestaurant(pg.client);
    await setPayoutSettings(pg.client, restaurant.id);
    const rider = await createRider(pg.client, restaurant.id);
    const batchId = randomUUID();
    await pg.client.query(
      `INSERT INTO public.batches
         (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
       VALUES ($1, $2, '{}'::uuid[], '[]'::jsonb, 4.2, 0, 'automatic_batch', $3)`,
      [batchId, rider.id, restaurant.id],
    );
    await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'cancelled',
      batchId,
      batchIndex: 2,
    });
    const survivor = await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'ready',
      batchId,
      batchIndex: 1,
    });
    await pg.client.query(
      `UPDATE public.batches SET order_ids = $2, stop_order = to_jsonb($2::uuid[]) WHERE id = $1`,
      [batchId, [survivor]],
    );
    await createPickupCode(pg.client, survivor, restaurant.id);

    const missing = await callVerifyV2(pg.client, restaurant.id, survivor, rider.id, null);
    expect(missing).toEqual({ order_id: survivor, dispatched: false, reason: 'invalid_payout' });

    const snapshot = await fetchSnapshot(pg.client, survivor);
    const staleMetrics = normalizeMetrics(snapshot, {
      earning: 27,
      base_pay: 24,
      return_pay: 3,
      duration_seconds: 420,
      eta_minutes: 22,
    });
    staleMetrics.survivors[0].expected.distance_km = 99;

    const stale = await callVerifyV2(pg.client, restaurant.id, survivor, rider.id, staleMetrics);
    expect(stale).toEqual({ order_id: survivor, dispatched: false, reason: 'stale_offer' });

    const after = await fetchOrder(pg.client, survivor);
    expect(after.order_status).toBe('ready');
    expect(after.batch_id).toBe(batchId);
    expect(after.duration_seconds).toBe(240);
    expect(await fetchBatchExists(pg.client, batchId)).toBe(true);
  });

  it('report_pickup_issue_v2 recovers a single parcel and preserves frozen peak/timestamps', async () => {
    const restaurant = await createRestaurant(pg.client);
    const rider = await createRider(pg.client, restaurant.id);
    const orderId = await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'ready',
      riderEarning: 30,
      riderBasePay: 24,
      riderReturnPay: 3,
      riderPeakPay: 3,
      foodReadyAt: '2031-01-01T09:55:00.000Z',
      manualDispatch: true,
      manualDispatchNote: 'old',
    });

    const result = await callReportV2(pg.client, restaurant.id, orderId, rider.id);
    expect(result).toEqual({
      ok: true,
      reason: 'recovered',
      released_order_id: orderId,
      survivor_order_id: null,
      batch_deleted: false,
    });

    const after = await fetchOrder(pg.client, orderId);
    expect(after.order_status).toBe('preparing');
    expect(after.pickup_issue_at).not.toBeNull();
    expect(after.rider_id).toBeNull();
    expect(after.rider_accepted_at).toBeNull();
    expect(after.rider_earning).toBeNull();
    expect(after.rider_base_pay).toBeNull();
    expect(after.rider_return_pay).toBeNull();
    expect(after.rider_peak_pay).toBe('3.00');
    expect(after.food_ready_at?.toISOString()).toBe('2031-01-01T09:55:00.000Z');
    expect(after.manual_dispatch).toBe(false);
    expect(after.manual_dispatch_note).toBeNull();
  });

  it('separates a pre-pickup pair and restores the survivor solo payout', async () => {
    const { restaurantId, riderId, orderA, orderB, batchId } = await setupBatchPair(pg.client);
    const survivorBefore = await fetchSnapshot(pg.client, orderB);

    const result = await callReportV2(pg.client, restaurantId, orderA, riderId, {
      metrics: {
        earning: 33,
        base_pay: 24,
        return_pay: 0,
        duration_seconds: 260,
        eta_minutes: 18,
      },
      survivor: survivorBefore,
      payout: payoutExpectedArgs(),
    });
    expect(result).toEqual({
      ok: true,
      reason: 'separated',
      released_order_id: orderA,
      survivor_order_id: orderB,
      batch_deleted: true,
    });

    const a = await fetchOrder(pg.client, orderA);
    expect(a.order_status).toBe('preparing');
    expect(a.pickup_issue_at).not.toBeNull();
    expect(a.rider_id).toBeNull();
    expect(a.batch_id).toBeNull();
    expect(a.rider_earning).toBeNull();
    expect(a.rider_base_pay).toBeNull();
    expect(a.rider_return_pay).toBeNull();
    expect(a.rider_peak_pay).toBe('7.00');

    const b = await fetchOrder(pg.client, orderB);
    expect(b.order_status).toBe('ready');
    expect(b.rider_id).toBe(riderId);
    expect(b.batch_id).toBeNull();
    expect(b.batch_index).toBeNull();
    expect(b.rider_base_pay).toBe('24.00');
    expect(b.rider_return_pay).toBe('0.00');
    expect(b.rider_earning).toBe('33.00');
    expect(b.rider_peak_pay).toBe('11.00');
    expect(b.duration_seconds).toBe(260);
    expect(b.eta_minutes).toBe(18);
    expect(await fetchBatchExists(pg.client, batchId)).toBe(false);
  });

  it('separates post-pickup while keeping the collected survivor deliverable', async () => {
    const restaurant = await createRestaurant(pg.client);
    await setPayoutSettings(pg.client, restaurant.id);
    const rider = await createRider(pg.client, restaurant.id);
    const batchId = randomUUID();
    await pg.client.query(
      `INSERT INTO public.batches
         (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
       VALUES ($1, $2, '{}'::uuid[], '[]'::jsonb, 4.2, 0, 'automatic_batch', $3)`,
      [batchId, rider.id, restaurant.id],
    );
    const collectedAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const collected = await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'out_for_delivery',
      pickupOtpVerifiedAt: collectedAt,
      riderStartedAt: collectedAt,
      batchId,
      batchIndex: 1,
      distanceKm: 2,
      durationSeconds: 300,
      etaMinutes: 20,
      riderEarning: 52,
      riderBasePay: 36,
      riderReturnPay: 9,
      riderPeakPay: 7,
    });
    const uncollected = await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'ready',
      batchId,
      batchIndex: 2,
      distanceKm: 1.5,
      durationSeconds: 240,
      etaMinutes: 35,
      riderEarning: 40,
      riderBasePay: 24,
      riderReturnPay: 5,
      riderPeakPay: 11,
    });
    await pg.client.query(
      `UPDATE public.batches SET order_ids = $2, stop_order = to_jsonb($2::uuid[]) WHERE id = $1`,
      [batchId, [collected, uncollected]],
    );
    await createPickupCode(pg.client, collected, restaurant.id, {
      closedAt: collectedAt,
      closedReason: 'dispatched',
      closedBy: 'rider',
    });
    await createPickupCode(pg.client, uncollected, restaurant.id);

    const survivorBefore = await fetchSnapshot(pg.client, collected);
    const result = await callReportV2(pg.client, restaurant.id, uncollected, rider.id, {
      metrics: {
        earning: 51,
        base_pay: 36,
        return_pay: 8,
        duration_seconds: 310,
        eta_minutes: 21,
      },
      survivor: survivorBefore,
      payout: payoutExpectedArgs(),
    });
    expect(result.ok).toBe(true);
    expect(result.reason).toBe('separated');
    expect(result.survivor_order_id).toBe(collected);
    expect(result.batch_deleted).toBe(true);

    const s = await fetchOrder(pg.client, collected);
    expect(s.order_status).toBe('out_for_delivery');
    expect(s.pickup_otp_verified_at?.toISOString()).toBe(collectedAt);
    expect(s.rider_started_at?.toISOString()).toBe(collectedAt);
    expect(s.rider_id).toBe(rider.id);
    expect(s.batch_id).toBeNull();
    expect(s.rider_base_pay).toBe('36.00');
    expect(s.rider_return_pay).toBe('8.00');
    expect(s.rider_earning).toBe('51.00');
    expect(s.rider_peak_pay).toBe('7.00');
    expect(s.duration_seconds).toBe(310);
    expect(s.eta_minutes).toBe(21);
    expect((await fetchPickupCode(pg.client, collected)).closed_reason).toBe('dispatched');

    const u = await fetchOrder(pg.client, uncollected);
    expect(u.order_status).toBe('preparing');
    expect(u.pickup_issue_at).not.toBeNull();
    expect(u.rider_id).toBeNull();
    expect(u.rider_earning).toBeNull();
    expect(u.rider_base_pay).toBeNull();
    expect(u.rider_return_pay).toBeNull();
    expect(u.rider_peak_pay).toBe('11.00');
    expect(await fetchBatchExists(pg.client, batchId)).toBe(false);
  });

  it('batch-safe cancellation restores the surviving parcel and never rewrites cancelled accounting', async () => {
    const { restaurantId, orderA, orderB, batchId } = await setupBatchPair(pg.client);
    await pg.client.query(
      `UPDATE public.orders
          SET order_status = 'cancelled', rider_earning = 40, rider_base_pay = 24,
              rider_return_pay = 5, rider_peak_pay = 11
        WHERE id = $1`,
      [orderB],
    );
    const survivorBefore = await fetchSnapshot(pg.client, orderA);

    const result = await callCancelV2(pg.client, restaurantId, orderB, {
      metrics: {
        earning: 29,
        base_pay: 24,
        return_pay: 0,
        duration_seconds: 280,
        eta_minutes: 19,
      },
      survivor: survivorBefore,
      payout: payoutExpectedArgs(),
    });
    expect(result).toEqual({
      ok: true,
      reason: 'separated',
      survivor_order_id: orderA,
      batch_deleted: true,
    });

    const a = await fetchOrder(pg.client, orderA);
    expect(a.order_status).toBe('ready');
    expect(a.batch_id).toBeNull();
    expect(a.rider_base_pay).toBe('24.00');
    expect(a.rider_return_pay).toBe('0.00');
    expect(a.rider_earning).toBe('29.00');
    expect(a.rider_peak_pay).toBe('7.00');

    const b = await fetchOrder(pg.client, orderB);
    expect(b.order_status).toBe('cancelled');
    expect(b.batch_id).toBeNull();
    expect(b.rider_earning).toBe('40.00');
    expect(b.rider_base_pay).toBe('24.00');
    expect(b.rider_return_pay).toBe('5.00');
    expect(b.rider_peak_pay).toBe('11.00');
    expect(await fetchBatchExists(pg.client, batchId)).toBe(false);

    const idempotent = await callCancelV2(pg.client, restaurantId, orderB);
    expect(idempotent).toEqual({
      ok: true,
      reason: 'already_separated',
      survivor_order_id: null,
      batch_deleted: false,
    });
  });

  it('batch-safe cancellation refuses active targets, stale snapshots, and malformed >2 batches', async () => {
    const { restaurantId, orderA, orderB, batchId } = await setupBatchPair(pg.client);

    const activeTarget = await callCancelV2(pg.client, restaurantId, orderB);
    expect(activeTarget).toEqual({
      ok: false,
      reason: 'invalid_state',
      survivor_order_id: null,
      batch_deleted: false,
    });

    const staleSurvivor = await fetchSnapshot(pg.client, orderA);
    staleSurvivor.order_status = 'preparing';
    await pg.client.query(`UPDATE public.orders SET order_status = 'cancelled' WHERE id = $1`, [orderB]);
    const stale = await callCancelV2(pg.client, restaurantId, orderB, {
      metrics: { earning: 24, base_pay: 24, return_pay: 0, duration_seconds: 300, eta_minutes: 20 },
      survivor: staleSurvivor,
      payout: payoutExpectedArgs(),
    });
    expect(stale.reason).toBe('stale_offer');
    expect((await fetchOrder(pg.client, orderB)).batch_id).toBe(batchId);

    // Malformed batch with three members.
    const extra = await createOrder(pg.client, {
      restaurantId,
      riderId: (await fetchOrder(pg.client, orderA)).rider_id,
      status: 'ready',
      batchId,
      batchIndex: 2,
    });
    const snapshot = await fetchSnapshot(pg.client, orderA);
    const malformed = await callCancelV2(pg.client, restaurantId, orderB, {
      metrics: { earning: 24, base_pay: 24, return_pay: 0, duration_seconds: 300, eta_minutes: 20 },
      survivor: snapshot,
      payout: payoutExpectedArgs(),
    });
    expect(malformed.reason).toBe('conflict');
    expect((await fetchOrder(pg.client, extra)).batch_id).toBe(batchId);
  });

  it('enforces tenant isolation across every new RPC', async () => {
    const tenantA = await createRestaurant(pg.client, 'Tenant A');
    const tenantB = await createRestaurant(pg.client, 'Tenant B');
    await setPayoutSettings(pg.client, tenantA.id);
    await setPayoutSettings(pg.client, tenantB.id);
    const riderA = await createRider(pg.client, tenantA.id);
    const batchId = randomUUID();
    await pg.client.query(
      `INSERT INTO public.batches
         (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
       VALUES ($1, $2, '{}'::uuid[], '[]'::jsonb, 4.2, 0, 'automatic_batch', $3)`,
      [batchId, riderA.id, tenantA.id],
    );
    const orderA = await createOrder(pg.client, {
      restaurantId: tenantA.id,
      riderId: riderA.id,
      status: 'ready',
      batchId,
      batchIndex: 1,
    });
    const orderB = await createOrder(pg.client, {
      restaurantId: tenantA.id,
      riderId: riderA.id,
      status: 'ready',
      batchId,
      batchIndex: 2,
    });
    await pg.client.query(
      `UPDATE public.batches SET order_ids = $2, stop_order = to_jsonb($2::uuid[]) WHERE id = $1`,
      [batchId, [orderA, orderB]],
    );
    await createPickupCode(pg.client, orderA, tenantA.id);

    const verifyWrongTenant = await callVerifyV2(pg.client, tenantB.id, orderA, riderA.id);
    expect(verifyWrongTenant.dispatched).toBe(false);
    expect(verifyWrongTenant.reason).toBe('not_assigned');

    const riderB = await createRider(pg.client, tenantB.id);
    const verifyOrderMissingInTenant = await callVerifyV2(pg.client, tenantB.id, orderA, riderB.id);
    expect(verifyOrderMissingInTenant.reason).toBe('not_found');

    const dispatchWrongTenant = await callDispatchV2(pg.client, tenantB.id, orderA);
    expect(dispatchWrongTenant).toEqual({ order_id: orderA, dispatched: false, reason: 'not_found' });

    const reportWrongTenant = await callReportV2(pg.client, tenantB.id, orderA, riderA.id);
    expect(reportWrongTenant.ok).toBe(false);
    expect(reportWrongTenant.reason).toBe('not_found');

    const cancelWrongTenant = await callCancelV2(pg.client, tenantB.id, orderA);
    expect(cancelWrongTenant.ok).toBe(false);
    expect(cancelWrongTenant.reason).toBe('not_found');

    const normalizeWrongTenant = await pg.client.query<{ ok: boolean; normalized: boolean; reason: string }>(
      `SELECT * FROM public.normalize_invalid_prepickup_batch_v2($1, $2, NULL, true)`,
      [tenantB.id, batchId],
    );
    expect(normalizeWrongTenant.rows[0]).toEqual({ ok: true, normalized: false, reason: 'empty' });

    const still = await fetchOrder(pg.client, orderA);
    expect(still.order_status).toBe('ready');
    expect(still.batch_id).toBe(batchId);
    expect(await fetchBatchExists(pg.client, batchId)).toBe(true);
  });

  it('normalization validates valid/protected/empty states and wrapper semantics', async () => {
    const valid = await setupBatchPair(pg.client);
    const validResult = await pg.client.query<{ ok: boolean; normalized: boolean; reason: string }>(
      `SELECT * FROM public.normalize_invalid_prepickup_batch_v2($1, $2, NULL, true)`,
      [valid.restaurantId, valid.batchId],
    );
    expect(validResult.rows[0]).toEqual({ ok: true, normalized: false, reason: 'valid' });

    const protectedPair = await setupBatchPair(pg.client);
    await pg.client.query(
      `UPDATE public.orders SET pickup_otp_verified_at = now() WHERE id = $1`,
      [protectedPair.orderB],
    );
    const protectedResult = await pg.client.query<{ ok: boolean; normalized: boolean; reason: string }>(
      `SELECT * FROM public.normalize_invalid_prepickup_batch_v2($1, $2, NULL, true)`,
      [protectedPair.restaurantId, protectedPair.batchId],
    );
    expect(protectedResult.rows[0]).toEqual({ ok: true, normalized: false, reason: 'protected' });

    const missing = await pg.client.query<{ ok: boolean; normalized: boolean; reason: string }>(
      `SELECT * FROM public.normalize_invalid_prepickup_batch_v2($1, NULL, NULL, true)`,
      [valid.restaurantId],
    );
    expect(missing.rows[0].reason).toBe('missing');

    const invalidPair = await setupBatchPair(pg.client);
    await pg.client.query(
      `UPDATE public.orders SET order_status = 'cancelled' WHERE id = $1`,
      [invalidPair.orderB],
    );
    const dryRun = await pg.client.query<{ normalize_invalid_prepickup_batch: boolean }>(
      `SELECT public.normalize_invalid_prepickup_batch($1, $2, NULL, false)`,
      [invalidPair.restaurantId, invalidPair.batchId],
    );
    expect(dryRun.rows[0].normalize_invalid_prepickup_batch).toBe(true);
    expect(await fetchBatchExists(pg.client, invalidPair.batchId)).toBe(true);

    const applyWithoutMetrics = await pg.client.query<{ normalize_invalid_prepickup_batch: boolean }>(
      `SELECT public.normalize_invalid_prepickup_batch($1, $2, NULL, true)`,
      [invalidPair.restaurantId, invalidPair.batchId],
    );
    expect(applyWithoutMetrics.rows[0].normalize_invalid_prepickup_batch).toBe(false);
    expect(await fetchBatchExists(pg.client, invalidPair.batchId)).toBe(true);
  });

  it('serializes concurrent pickup verification on the same parcel', async () => {
    const restaurant = await createRestaurant(pg.client);
    const rider = await createRider(pg.client, restaurant.id);
    const orderId = await createOrder(pg.client, {
      restaurantId: restaurant.id,
      riderId: rider.id,
      status: 'ready',
    });
    await createPickupCode(pg.client, orderId, restaurant.id);

    const second = new PgClient({
      host: '127.0.0.1',
      port: pg.port,
      user: 'postgres',
      password: 'postgres',
      database: 'postgres',
    });
    await second.connect();
    try {
      const [r1, r2] = await Promise.all([
        callVerifyV2(pg.client, restaurant.id, orderId, rider.id),
        callVerifyV2(second, restaurant.id, orderId, rider.id),
      ]);
      expect([r1.reason, r2.reason].sort()).toEqual(['already_collected', 'dispatched']);
      expect(r1.dispatched && r2.dispatched).toBe(true);
    } finally {
      await second.end();
    }
  });
});
