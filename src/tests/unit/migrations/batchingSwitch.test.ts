import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  startEmbeddedPostgres,
  replayAllMigrations,
  type EmbeddedPgHandle,
} from './support/embeddedPg';

async function createRestaurant(client: Client, name = 'Tenant'): Promise<{ id: string }> {
  const { rows } = await client.query<{ id: string }>(
    'INSERT INTO public.restaurants (name) VALUES ($1) RETURNING id',
    [`${name}-${randomUUID().slice(0, 8)}`],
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
    batching_enabled: boolean;
  }> = {},
): Promise<void> {
  await client.query(
    `INSERT INTO public.restaurant_settings_v2
       (restaurant_id, rider_base_rate_per_km, return_pay_enabled, return_pay_per_km,
        peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount, batching_enabled)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9, true))
     ON CONFLICT (restaurant_id) DO UPDATE SET
       rider_base_rate_per_km = EXCLUDED.rider_base_rate_per_km,
       return_pay_enabled = EXCLUDED.return_pay_enabled,
       return_pay_per_km = EXCLUDED.return_pay_per_km,
       peak_pay_enabled = EXCLUDED.peak_pay_enabled,
       peak_pay_start = EXCLUDED.peak_pay_start,
       peak_pay_end = EXCLUDED.peak_pay_end,
       peak_pay_amount = EXCLUDED.peak_pay_amount,
       batching_enabled = EXCLUDED.batching_enabled`,
    [
      restaurantId,
      patch.rider_base_rate_per_km ?? 12,
      patch.return_pay_enabled ?? true,
      patch.return_pay_per_km ?? 3,
      patch.peak_pay_enabled ?? false,
      patch.peak_pay_start ?? null,
      patch.peak_pay_end ?? null,
      patch.peak_pay_amount ?? 0,
      patch.batching_enabled ?? true,
    ],
  );
}

async function setBatchingEnabled(
  client: Client,
  restaurantId: string,
  enabled: boolean,
): Promise<void> {
  await client.query(
    `INSERT INTO public.restaurant_settings_v2 (restaurant_id, batching_enabled)
     VALUES ($1, $2)
     ON CONFLICT (restaurant_id) DO UPDATE SET batching_enabled = EXCLUDED.batching_enabled`,
    [restaurantId, enabled],
  );
}

async function readBatchingEnabled(client: Client, restaurantId: string): Promise<boolean | null> {
  const { rows } = await client.query<{ batching_enabled: boolean }>(
    'SELECT batching_enabled FROM public.restaurant_settings_v2 WHERE restaurant_id = $1',
    [restaurantId],
  );
  return rows[0]?.batching_enabled ?? null;
}

async function createRider(
  client: Client,
  restaurantId: string,
  opts: { online?: boolean; active?: boolean; locationAgeSeconds?: number; membership?: boolean } = {},
): Promise<{ id: string; phone: string }> {
  const suffix = randomUUID().slice(0, 8);
  const phone = `9${Math.floor(10_000_000_000 + Math.random() * 89_999_999_999)}`.slice(0, 12);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.riders
       (username, phone, password_hash, name, is_active, is_online, current_location, location_updated_at)
     VALUES ($1, $2, 'hash', 'Test Rider', $3, $4,
             jsonb_build_object('lat', 24.79, 'lng', 85.01),
             date_trunc('milliseconds', now() - ($5 * interval '1 second')))
     RETURNING id`,
    [`rider_${suffix}`, phone, opts.active ?? true, opts.online ?? true, opts.locationAgeSeconds ?? 5],
  );
  if (opts.membership !== false) {
    await client.query(
      `INSERT INTO public.rider_memberships (rider_id, restaurant_id, status)
       VALUES ($1, $2, 'active')`,
      [rows[0].id, restaurantId],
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
  prepDeadline?: string | null;
  acceptedAt?: string | null;
  riderAcceptedAt?: string | null;
  createdAt?: string | null;
  etaMinutes?: number | null;
  riderEarning?: number | null;
  riderBasePay?: number | null;
  riderReturnPay?: number | null;
  riderPeakPay?: number | null;
  rapidoBookedAt?: string | null;
  pickupOtpVerifiedAt?: string | null;
  riderStartedAt?: string | null;
  batchId?: string | null;
}

async function createOrder(client: Client, seed: OrderSeed): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.orders
       (id, customer_name, customer_phone, delivery_address, items, total_amount,
        payment_method, payment_status, order_status, restaurant_id, rider_id,
        lat, lng, distance_km, duration_seconds, prep_deadline, accepted_at,
        rider_accepted_at, created_at, eta_minutes, rider_earning, rider_base_pay,
        rider_return_pay, rider_peak_pay, rapido_booked_at, pickup_otp_verified_at,
        rider_started_at, batch_id)
     VALUES ($1, 'Customer', '9000000000', 'Addr', '[]'::jsonb, 100, 'cod', 'pending',
             $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12, date_trunc('milliseconds', now())),
             $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
    [
      id,
      seed.status ?? 'ready',
      seed.restaurantId,
      seed.riderId ?? null,
      seed.lat ?? 24.79,
      seed.lng ?? 85.01,
      seed.distanceKm ?? 1.5,
      seed.durationSeconds ?? 240,
      seed.prepDeadline ?? new Date(Date.now() + 45 * 60_000).toISOString(),
      seed.acceptedAt ?? null,
      seed.riderAcceptedAt ?? null,
      seed.createdAt ?? null,
      seed.etaMinutes ?? 35,
      seed.riderEarning ?? null,
      seed.riderBasePay ?? null,
      seed.riderReturnPay ?? null,
      seed.riderPeakPay ?? null,
      seed.rapidoBookedAt ?? null,
      seed.pickupOtpVerifiedAt ?? null,
      seed.riderStartedAt ?? null,
      seed.batchId ?? null,
    ],
  );
  return id;
}

async function fetchOrder(client: Client, id: string) {
  const { rows } = await client.query<{
    rider_id: string | null;
    order_status: string;
    batch_id: string | null;
    batch_index: number | null;
    rider_earning: string | null;
    rider_base_pay: string | null;
    rider_return_pay: string | null;
    rider_peak_pay: string | null;
    rider_accepted_at: Date | null;
  }>(
    `SELECT rider_id, order_status, batch_id, batch_index, rider_earning,
            rider_base_pay, rider_return_pay, rider_peak_pay, rider_accepted_at
       FROM public.orders WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function countBatchesForRider(client: Client, riderId: string): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM public.batches WHERE rider_id = $1',
    [riderId],
  );
  return Number(rows[0].count);
}

async function countActiveOrders(client: Client, restaurantId: string, riderId: string): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `SELECT count(*)::text AS count FROM public.orders
      WHERE restaurant_id = $1 AND rider_id = $2
        AND order_status NOT IN ('delivered', 'cancelled')`,
    [restaurantId, riderId],
  );
  return Number(rows[0].count);
}

interface RpcArgs {
  restaurantId: string;
  riderId: string;
  activeId: string;
  candidateId: string;
  firstOrderId?: string;
  secondOrderId?: string;
  firstBasePay?: number;
  firstReturnPay?: number;
  secondBasePay?: number;
  secondReturnPay?: number;
  expected?: Record<string, unknown>;
}

async function buildArgs(client: Client, input: RpcArgs): Promise<unknown[]> {
  const { rows } = await client.query<Record<string, unknown>>(
    `SELECT o.id, o.order_status, o.distance_km, o.duration_seconds, o.lat, o.lng,
            o.prep_deadline, o.accepted_at, o.rider_accepted_at, o.created_at,
            o.eta_minutes, o.rider_earning, o.rider_peak_pay
       FROM public.orders o WHERE o.id = ANY($1::uuid[])`,
    [[input.activeId, input.candidateId]],
  );
  const active = rows.find((r) => r.id === input.activeId)!;
  const candidate = rows.find((r) => r.id === input.candidateId)!;
  const { rows: riderRows } = await client.query<{
    current_location: { lat: number; lng: number } | null;
    location_updated_at: Date | null;
  }>(
    `SELECT current_location, location_updated_at FROM public.riders WHERE id = $1`,
    [input.riderId],
  );
  const rider = riderRows[0];
  const { rows: settingsRows } = await client.query<{
    rider_base_rate_per_km: number;
    return_pay_enabled: boolean;
    return_pay_per_km: number;
    peak_pay_enabled: boolean;
    peak_pay_start: string | null;
    peak_pay_end: string | null;
    peak_pay_amount: number;
  }>(
    `SELECT rider_base_rate_per_km, return_pay_enabled, return_pay_per_km,
            peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount
       FROM public.restaurant_settings_v2 WHERE restaurant_id = $1`,
    [input.restaurantId],
  );
  const settings = settingsRows[0] ?? {
    rider_base_rate_per_km: 12,
    return_pay_enabled: false,
    return_pay_per_km: 3,
    peak_pay_enabled: false,
    peak_pay_start: null,
    peak_pay_end: null,
    peak_pay_amount: 0,
  };
  const expected = input.expected ?? {};
  const pick = <T>(key: string, fallback: T): T =>
    Object.prototype.hasOwnProperty.call(expected, key) ? (expected[key] as T) : fallback;
  return [
    input.restaurantId,
    input.riderId,
    input.activeId,
    input.candidateId,
    input.firstOrderId ?? input.activeId,
    input.secondOrderId ?? input.candidateId,
    input.firstBasePay ?? 24,
    input.firstReturnPay ?? 0,
    input.secondBasePay ?? 36,
    input.secondReturnPay ?? 9,
    pick('active_status', active.order_status),
    pick('active_distance', active.distance_km),
    pick('active_duration', active.duration_seconds),
    pick('active_lat', active.lat),
    pick('active_lng', active.lng),
    pick('active_prep_deadline', active.prep_deadline),
    pick('active_accepted_at', active.accepted_at),
    pick('active_rider_accepted_at', active.rider_accepted_at),
    pick('active_created_at', active.created_at),
    pick('active_eta', active.eta_minutes),
    pick('active_earning', active.rider_earning),
    pick('active_peak', active.rider_peak_pay),
    pick('candidate_status', candidate.order_status),
    pick('candidate_distance', candidate.distance_km),
    pick('candidate_duration', candidate.duration_seconds),
    pick('candidate_lat', candidate.lat),
    pick('candidate_lng', candidate.lng),
    pick('candidate_prep_deadline', candidate.prep_deadline),
    pick('candidate_accepted_at', candidate.accepted_at),
    pick('candidate_created_at', candidate.created_at),
    pick('candidate_eta', candidate.eta_minutes),
    pick('candidate_earning', candidate.rider_earning),
    pick('candidate_peak', candidate.rider_peak_pay),
    pick('rider_lat', rider.current_location?.lat ?? null),
    pick('rider_lng', rider.current_location?.lng ?? null),
    pick('rider_location_updated_at', rider.location_updated_at),
    pick('base_rate_per_km', settings.rider_base_rate_per_km),
    pick('return_pay_enabled', settings.return_pay_enabled),
    pick('return_pay_per_km', settings.return_pay_per_km),
    pick('peak_pay_enabled', settings.peak_pay_enabled),
    pick('peak_pay_start', settings.peak_pay_start),
    pick('peak_pay_end', settings.peak_pay_end),
    pick('peak_pay_amount', settings.peak_pay_amount),
    4.2,
  ];
}

async function callAccept(client: Client, args: unknown[]) {
  const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
  const { rows } = await client.query<{
    accepted: boolean;
    batch_id: string | null;
    order_ids: string[] | null;
    stop_order: string[] | null;
    reason: string;
  }>(
    `SELECT * FROM public.accept_second_order_batch_v2(${placeholders})`,
    args,
  );
  return rows[0];
}

async function setupPair(
  client: Client,
  options: {
    active?: Partial<OrderSeed>;
    candidate?: Partial<OrderSeed>;
    rider?: { online?: boolean; active?: boolean; locationAgeSeconds?: number; membership?: boolean };
    batching?: boolean;
  } = {},
) {
  const restaurant = await createRestaurant(client);
  await setPayoutSettings(client, restaurant.id, { batching_enabled: options.batching ?? true });
  const rider = await createRider(client, restaurant.id, options.rider);
  const activeId = await createOrder(client, {
    restaurantId: restaurant.id,
    riderId: rider.id,
    status: 'ready',
    lat: 24.79,
    lng: 85.01,
    distanceKm: 3,
    durationSeconds: 600,
    prepDeadline: '2031-01-01T10:30:00.000Z',
    acceptedAt: '2031-01-01T09:30:00.000Z',
    riderAcceptedAt: '2031-01-01T09:45:00.000Z',
    createdAt: '2031-01-01T09:20:00.000Z',
    etaMinutes: 30,
    riderEarning: 52,
    riderBasePay: 36,
    riderReturnPay: 9,
    riderPeakPay: 7,
    ...options.active,
  });
  const candidateId = await createOrder(client, {
    restaurantId: restaurant.id,
    riderId: null,
    status: 'ready',
    lat: 24.795,
    lng: 85.01,
    distanceKm: 1.5,
    durationSeconds: 240,
    prepDeadline: '2031-01-01T10:32:00.000Z',
    createdAt: '2031-01-01T09:25:00.000Z',
    etaMinutes: 35,
    riderEarning: null,
    riderPeakPay: 11,
    ...options.candidate,
  });
  return { restaurant, rider, activeId, candidateId };
}

async function connectClient(port: number): Promise<Client> {
  const { Client: PgClient } = await import('pg');
  const c = new PgClient({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: 'postgres',
    database: 'postgres',
  });
  await c.connect();
  return c;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function lockWaiterCount(client: Client): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM pg_locks WHERE NOT granted',
  );
  return Number(rows[0].count);
}

async function waitForLockWaiters(client: Client, minWaiters: number): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if ((await lockWaiterCount(client)) >= minWaiters) return;
    await sleep(20);
  }
  throw new Error(`timed out waiting for ${minWaiters} lock waiter(s)`);
}

async function assignOrderToRider(
  client: Client,
  orderId: string,
  riderId: string,
): Promise<string | null> {
  try {
    await client.query('UPDATE public.orders SET rider_id = $1 WHERE id = $2', [riderId, orderId]);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

describe('batching switch and active-order cap (#205)', () => {
  let pg: EmbeddedPgHandle;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'batching-switch-', portBase: 57900 });
    const { applied, total } = await replayAllMigrations(pg.client);
    expect(applied).toBe(total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
  });

  describe('restaurant_settings_v2.batching_enabled column', () => {
    it('is a NOT NULL boolean defaulting to true and can be switched per tenant', async () => {
      const { rows } = await pg.client.query<{
        data_type: string;
        is_nullable: string;
        column_default: string | null;
      }>(
        `SELECT data_type, is_nullable, column_default
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'restaurant_settings_v2'
            AND column_name = 'batching_enabled'`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].data_type).toBe('boolean');
      expect(rows[0].is_nullable).toBe('NO');
      expect(rows[0].column_default).toMatch(/true/i);

      const restaurant = await createRestaurant(pg.client);
      await pg.client.query(
        'INSERT INTO public.restaurant_settings_v2 (restaurant_id) VALUES ($1)',
        [restaurant.id],
      );
      expect(await readBatchingEnabled(pg.client, restaurant.id)).toBe(true);

      await setBatchingEnabled(pg.client, restaurant.id, false);
      expect(await readBatchingEnabled(pg.client, restaurant.id)).toBe(false);
    });
  });

  describe('accept_second_order_batch_v2 switch gate', () => {
    it('refuses with batching_disabled before any write when off, and accepts again when turned back on', async () => {
      const { restaurant, rider, activeId, candidateId } = await setupPair(pg.client, {
        batching: false,
      });
      const args = await buildArgs(pg.client, {
        restaurantId: restaurant.id,
        riderId: rider.id,
        activeId,
        candidateId,
      });

      const refused = await callAccept(pg.client, args);
      expect(refused.accepted).toBe(false);
      expect(refused.reason).toBe('batching_disabled');
      expect(refused.batch_id).toBeNull();
      expect(refused.order_ids ?? []).toEqual([]);

      const activeAfter = await fetchOrder(pg.client, activeId);
      const candidateAfter = await fetchOrder(pg.client, candidateId);
      expect(activeAfter.batch_id).toBeNull();
      expect(activeAfter.rider_earning).toBe('52.00');
      expect(candidateAfter.rider_id).toBeNull();
      expect(candidateAfter.batch_id).toBeNull();
      expect(await countBatchesForRider(pg.client, rider.id)).toBe(0);

      await setBatchingEnabled(pg.client, restaurant.id, true);
      const accepted = await callAccept(pg.client, args);
      expect(accepted.accepted, accepted.reason).toBe(true);
      expect(accepted.batch_id).toBeTruthy();
      const activeAccepted = await fetchOrder(pg.client, activeId);
      const candidateAccepted = await fetchOrder(pg.client, candidateId);
      expect(activeAccepted.batch_id).toBe(accepted.batch_id);
      expect(candidateAccepted.batch_id).toBe(accepted.batch_id);
      expect(candidateAccepted.rider_id).toBe(rider.id);
      expect(await countBatchesForRider(pg.client, rider.id)).toBe(1);
    });

    it('treats a missing restaurant_settings_v2 row as enabled', async () => {
      const restaurant = await createRestaurant(pg.client);
      const rider = await createRider(pg.client, restaurant.id);
      const activeId = await createOrder(pg.client, {
        restaurantId: restaurant.id,
        riderId: rider.id,
        status: 'ready',
        distanceKm: 3,
        durationSeconds: 600,
        riderEarning: 52,
        riderPeakPay: 7,
        prepDeadline: '2031-01-01T10:30:00.000Z',
        riderAcceptedAt: '2031-01-01T09:45:00.000Z',
        createdAt: '2031-01-01T09:20:00.000Z',
        etaMinutes: 30,
      });
      const candidateId = await createOrder(pg.client, {
        restaurantId: restaurant.id,
        riderId: null,
        status: 'ready',
        distanceKm: 1.5,
        durationSeconds: 240,
        riderPeakPay: 11,
        prepDeadline: '2031-01-01T10:32:00.000Z',
        createdAt: '2031-01-01T09:25:00.000Z',
        etaMinutes: 35,
      });
      const args = await buildArgs(pg.client, {
        restaurantId: restaurant.id,
        riderId: rider.id,
        activeId,
        candidateId,
      });

      const result = await callAccept(pg.client, args);
      expect(result.accepted, result.reason).toBe(true);
      expect(result.batch_id).toBeTruthy();
      expect((await fetchOrder(pg.client, candidateId)).rider_id).toBe(rider.id);
    });

    it('keeps the switch isolated per tenant: A off refuses while B on accepts', async () => {
      const tenantA = await createRestaurant(pg.client, 'A');
      const tenantB = await createRestaurant(pg.client, 'B');
      await setPayoutSettings(pg.client, tenantA.id, { batching_enabled: false });
      await setPayoutSettings(pg.client, tenantB.id, { batching_enabled: true });
      // saas allows one active membership per rider, so each tenant has its own
      // rider; the switch must still stay per tenant.
      const riderA = await createRider(pg.client, tenantA.id);
      const riderB = await createRider(pg.client, tenantB.id);

      const activeA = await createOrder(pg.client, {
        restaurantId: tenantA.id,
        riderId: riderA.id,
        status: 'ready',
        distanceKm: 3,
        durationSeconds: 600,
        prepDeadline: '2031-01-01T10:30:00.000Z',
        riderAcceptedAt: '2031-01-01T09:45:00.000Z',
        createdAt: '2031-01-01T09:20:00.000Z',
        etaMinutes: 30,
        riderEarning: 52,
        riderPeakPay: 7,
      });
      const candidateA = await createOrder(pg.client, {
        restaurantId: tenantA.id,
        riderId: null,
        status: 'ready',
        distanceKm: 1.5,
        durationSeconds: 240,
        prepDeadline: '2031-01-01T10:32:00.000Z',
        createdAt: '2031-01-01T09:25:00.000Z',
        etaMinutes: 35,
        riderPeakPay: 11,
      });
      const activeB = await createOrder(pg.client, {
        restaurantId: tenantB.id,
        riderId: riderB.id,
        status: 'ready',
        distanceKm: 3,
        durationSeconds: 600,
        prepDeadline: '2031-01-01T10:30:00.000Z',
        riderAcceptedAt: '2031-01-01T09:45:00.000Z',
        createdAt: '2031-01-01T09:20:00.000Z',
        etaMinutes: 30,
        riderEarning: 52,
        riderPeakPay: 7,
      });
      const candidateB = await createOrder(pg.client, {
        restaurantId: tenantB.id,
        riderId: null,
        status: 'ready',
        distanceKm: 1.5,
        durationSeconds: 240,
        prepDeadline: '2031-01-01T10:32:00.000Z',
        createdAt: '2031-01-01T09:25:00.000Z',
        etaMinutes: 35,
        riderPeakPay: 11,
      });

      const argsA = await buildArgs(pg.client, {
        restaurantId: tenantA.id,
        riderId: riderA.id,
        activeId: activeA,
        candidateId: candidateA,
      });
      const argsB = await buildArgs(pg.client, {
        restaurantId: tenantB.id,
        riderId: riderB.id,
        activeId: activeB,
        candidateId: candidateB,
      });

      const refusedA = await callAccept(pg.client, argsA);
      expect(refusedA.accepted).toBe(false);
      expect(refusedA.reason).toBe('batching_disabled');
      expect((await fetchOrder(pg.client, candidateA)).rider_id).toBeNull();

      const acceptedB = await callAccept(pg.client, argsB);
      expect(acceptedB.accepted, acceptedB.reason).toBe(true);
      expect((await fetchOrder(pg.client, candidateB)).rider_id).toBe(riderB.id);

      // Tenant B's acceptance never touched tenant A's switch or orders.
      expect(await readBatchingEnabled(pg.client, tenantA.id)).toBe(false);
      expect(await readBatchingEnabled(pg.client, tenantB.id)).toBe(true);
      expect(await countBatchesForRider(pg.client, riderA.id)).toBe(0);
      expect(await countBatchesForRider(pg.client, riderB.id)).toBe(1);
    });

    it('blocks acceptance on the settings row lock while a switch-off save commits first', async () => {
      const { restaurant, rider, activeId, candidateId } = await setupPair(pg.client);
      const args = await buildArgs(pg.client, {
        restaurantId: restaurant.id,
        riderId: rider.id,
        activeId,
        candidateId,
      });

      const saveClient = await connectClient(pg.port);
      const acceptClient = await connectClient(pg.port);
      let acceptPromise: Promise<Awaited<ReturnType<typeof callAccept>>> | null = null;
      try {
        await saveClient.query('BEGIN');
        await saveClient.query(
          'UPDATE public.restaurant_settings_v2 SET batching_enabled = false WHERE restaurant_id = $1',
          [restaurant.id],
        );

        const waitersBefore = await lockWaiterCount(pg.client);
        acceptPromise = callAccept(acceptClient, args);
        await waitForLockWaiters(pg.client, waitersBefore + 1);

        let settled = false;
        void acceptPromise.then(
          () => { settled = true; },
          () => { settled = true; },
        );
        await sleep(100);
        expect(settled).toBe(false);

        await saveClient.query('COMMIT');
        const row = await acceptPromise;
        expect(row.accepted).toBe(false);
        expect(row.reason).toBe('batching_disabled');
        expect(await readBatchingEnabled(pg.client, restaurant.id)).toBe(false);
        expect(await countBatchesForRider(pg.client, rider.id)).toBe(0);
        expect((await fetchOrder(pg.client, activeId)).batch_id).toBeNull();
        expect((await fetchOrder(pg.client, candidateId)).rider_id).toBeNull();
      } finally {
        await saveClient.query('ROLLBACK').catch(() => undefined);
        await saveClient.end().catch(() => undefined);
        await acceptClient.end().catch(() => undefined);
        await acceptPromise?.catch(() => undefined);
      }
    });

    it('holds the settings share lock during in-flight acceptance so a switch-off save waits and the accepted batch stands', async () => {
      const { restaurant, rider, activeId, candidateId } = await setupPair(pg.client);
      const args = await buildArgs(pg.client, {
        restaurantId: restaurant.id,
        riderId: rider.id,
        activeId,
        candidateId,
      });

      const lockClient = await connectClient(pg.port);
      const acceptClient = await connectClient(pg.port);
      const toggleClient = await connectClient(pg.port);
      let acceptPromise: Promise<Awaited<ReturnType<typeof callAccept>>> | null = null;
      let togglePromise: Promise<unknown> | null = null;
      try {
        await lockClient.query('BEGIN');
        await lockClient.query('LOCK TABLE public.batches IN SHARE ROW EXCLUSIVE MODE');

        const waitersBeforeAccept = await lockWaiterCount(pg.client);
        acceptPromise = callAccept(acceptClient, args);
        await waitForLockWaiters(pg.client, waitersBeforeAccept + 1);

        const waitersBeforeSave = await lockWaiterCount(pg.client);
        togglePromise = toggleClient.query(
          'UPDATE public.restaurant_settings_v2 SET batching_enabled = false WHERE restaurant_id = $1',
          [restaurant.id],
        );
        await waitForLockWaiters(pg.client, waitersBeforeSave + 1);

        let toggleSettled = false;
        void togglePromise.then(
          () => { toggleSettled = true; },
          () => { toggleSettled = true; },
        );
        await sleep(100);
        expect(toggleSettled).toBe(false);

        await lockClient.query('ROLLBACK');
        const [row] = await Promise.all([acceptPromise, togglePromise]);
        expect(row.accepted, row.reason).toBe(true);
        expect(row.batch_id).toBeTruthy();
        expect(await readBatchingEnabled(pg.client, restaurant.id)).toBe(false);
        const activeAfter = await fetchOrder(pg.client, activeId);
        const candidateAfter = await fetchOrder(pg.client, candidateId);
        expect(activeAfter.batch_id).toBe(row.batch_id);
        expect(candidateAfter.batch_id).toBe(row.batch_id);
        expect(candidateAfter.rider_id).toBe(rider.id);
        expect(await countBatchesForRider(pg.client, rider.id)).toBe(1);
      } finally {
        await lockClient.query('ROLLBACK').catch(() => undefined);
        await lockClient.end().catch(() => undefined);
        await acceptClient.end().catch(() => undefined);
        await toggleClient.end().catch(() => undefined);
        await acceptPromise?.catch(() => undefined);
        await togglePromise?.catch(() => undefined);
      }
    });
  });

  describe('enforce_rider_active_cap switch-aware cap', () => {
    it('caps new assignments at one when off and two when on (UPDATE and INSERT)', async () => {
      const restaurant = await createRestaurant(pg.client);
      await setPayoutSettings(pg.client, restaurant.id, { batching_enabled: false });
      const rider = await createRider(pg.client, restaurant.id);
      const orderA = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });
      const orderB = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });
      const orderC = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });

      expect(await assignOrderToRider(pg.client, orderA, rider.id)).toBeNull();
      expect((await fetchOrder(pg.client, orderA)).rider_id).toBe(rider.id);
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(1);

      const rejectedUpdate = await assignOrderToRider(pg.client, orderB, rider.id);
      expect(rejectedUpdate).toMatch(/already has 1 active order/i);
      expect((await fetchOrder(pg.client, orderB)).rider_id).toBeNull();
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(1);

      await expect(
        createOrder(pg.client, { restaurantId: restaurant.id, riderId: rider.id, status: 'preparing' }),
      ).rejects.toThrow(/already has 1 active order/i);
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(1);

      await setBatchingEnabled(pg.client, restaurant.id, true);
      expect(await assignOrderToRider(pg.client, orderB, rider.id)).toBeNull();
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(2);

      const rejectedThird = await assignOrderToRider(pg.client, orderC, rider.id);
      expect(rejectedThird).toMatch(/already has 2 active orders/i);
      expect((await fetchOrder(pg.client, orderC)).rider_id).toBeNull();
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(2);
    });

    it('treats a missing settings row as enabled (cap two)', async () => {
      const restaurant = await createRestaurant(pg.client);
      const rider = await createRider(pg.client, restaurant.id);
      const orderA = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });
      const orderB = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });
      const orderC = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });

      expect(await assignOrderToRider(pg.client, orderA, rider.id)).toBeNull();
      expect(await assignOrderToRider(pg.client, orderB, rider.id)).toBeNull();
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(2);

      const rejected = await assignOrderToRider(pg.client, orderC, rider.id);
      expect(rejected).toMatch(/already has 2 active orders/i);
    });

    it('counts only the same restaurant for the cap and isolates switches between tenants', async () => {
      const tenantA = await createRestaurant(pg.client, 'A');
      const tenantB = await createRestaurant(pg.client, 'B');
      await setPayoutSettings(pg.client, tenantA.id, { batching_enabled: false });
      await setPayoutSettings(pg.client, tenantB.id, { batching_enabled: true });
      // The cap trigger is keyed on the order row's restaurant, not on
      // membership rows, so one rider identity can hold orders at two tenants.
      const rider = await createRider(pg.client, tenantA.id);

      const a1 = await createOrder(pg.client, { restaurantId: tenantA.id, status: 'preparing' });
      const a2 = await createOrder(pg.client, { restaurantId: tenantA.id, status: 'preparing' });
      const b1 = await createOrder(pg.client, { restaurantId: tenantB.id, status: 'preparing' });
      const b2 = await createOrder(pg.client, { restaurantId: tenantB.id, status: 'preparing' });
      const b3 = await createOrder(pg.client, { restaurantId: tenantB.id, status: 'preparing' });

      expect(await assignOrderToRider(pg.client, a1, rider.id)).toBeNull();
      expect(await assignOrderToRider(pg.client, a2, rider.id)).toMatch(/already has 1 active order/i);

      // Orders at tenant A do not consume tenant B's cap (and vice versa).
      expect(await assignOrderToRider(pg.client, b1, rider.id)).toBeNull();
      expect(await assignOrderToRider(pg.client, b2, rider.id)).toBeNull();
      expect(await assignOrderToRider(pg.client, b3, rider.id)).toMatch(/already has 2 active orders/i);

      expect(await countActiveOrders(pg.client, tenantA.id, rider.id)).toBe(1);
      expect(await countActiveOrders(pg.client, tenantB.id, rider.id)).toBe(2);

      // Switching tenant B off leaves tenant A untouched.
      await setBatchingEnabled(pg.client, tenantB.id, false);
      expect(await readBatchingEnabled(pg.client, tenantA.id)).toBe(false);
      await setBatchingEnabled(pg.client, tenantA.id, true);
      expect(await assignOrderToRider(pg.client, a2, rider.id)).toBeNull();
      expect(await countActiveOrders(pg.client, tenantA.id, rider.id)).toBe(2);
    });

    it('leaves grandfathered pairs intact when off and allows status-only updates', async () => {
      const restaurant = await createRestaurant(pg.client);
      await setPayoutSettings(pg.client, restaurant.id, { batching_enabled: true });
      const rider = await createRider(pg.client, restaurant.id);
      const first = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'ready' });
      const second = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'ready' });

      expect(await assignOrderToRider(pg.client, first, rider.id)).toBeNull();
      expect(await assignOrderToRider(pg.client, second, rider.id)).toBeNull();
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(2);

      await setBatchingEnabled(pg.client, restaurant.id, false);
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(2);

      await pg.client.query(
        `UPDATE public.orders SET order_status = 'out_for_delivery', pickup_otp_verified_at = now()
          WHERE id = $1`,
        [first],
      );
      await pg.client.query(
        `UPDATE public.orders SET order_status = 'out_for_delivery', pickup_otp_verified_at = now()
          WHERE id = $1`,
        [second],
      );
      await pg.client.query(
        `UPDATE public.orders SET order_status = 'delivered' WHERE id = $1`,
        [first],
      );
      await pg.client.query(
        `UPDATE public.orders SET order_status = 'cancelled' WHERE id = $1`,
        [second],
      );

      expect((await fetchOrder(pg.client, first)).order_status).toBe('delivered');
      expect((await fetchOrder(pg.client, second)).order_status).toBe('cancelled');
      expect(await countActiveOrders(pg.client, restaurant.id, rider.id)).toBe(0);
      expect(await readBatchingEnabled(pg.client, restaurant.id)).toBe(false);
    });

    it('serializes concurrent assignments per rider: one wins when off, two allowed when on', async () => {
      const restaurant = await createRestaurant(pg.client);
      await setPayoutSettings(pg.client, restaurant.id, { batching_enabled: false });
      const offRider = await createRider(pg.client, restaurant.id);
      const offA = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });
      const offB = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });

      const offClientA = await connectClient(pg.port);
      const offClientB = await connectClient(pg.port);
      try {
        const results = await Promise.all([
          assignOrderToRider(offClientA, offA, offRider.id),
          assignOrderToRider(offClientB, offB, offRider.id),
        ]);
        expect(results.filter((r) => r === null)).toHaveLength(1);
        expect(results.find((r) => r !== null)).toMatch(/already has 1 active order/i);
      } finally {
        await offClientA.end().catch(() => undefined);
        await offClientB.end().catch(() => undefined);
      }
      expect(await countActiveOrders(pg.client, restaurant.id, offRider.id)).toBe(1);

      await setBatchingEnabled(pg.client, restaurant.id, true);
      const onRider = await createRider(pg.client, restaurant.id);
      const onA = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });
      const onB = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });
      const onC = await createOrder(pg.client, { restaurantId: restaurant.id, status: 'preparing' });

      const onClientA = await connectClient(pg.port);
      const onClientB = await connectClient(pg.port);
      try {
        const results = await Promise.all([
          assignOrderToRider(onClientA, onA, onRider.id),
          assignOrderToRider(onClientB, onB, onRider.id),
        ]);
        expect(results).toEqual([null, null]);
      } finally {
        await onClientA.end().catch(() => undefined);
        await onClientB.end().catch(() => undefined);
      }
      expect(await countActiveOrders(pg.client, restaurant.id, onRider.id)).toBe(2);
      expect(await assignOrderToRider(pg.client, onC, onRider.id)).toMatch(/already has 2 active orders/i);
    });

    it('serializes a switch-off save against an assignment: save first caps at one, assignment first stands', async () => {
      // Save first: the in-flight assignment waits on the settings row lock and
      // then sees batching off, refusing the second active order.
      const saveFirstRestaurant = await createRestaurant(pg.client);
      await setPayoutSettings(pg.client, saveFirstRestaurant.id, { batching_enabled: true });
      const saveFirstRider = await createRider(pg.client, saveFirstRestaurant.id);
      const first = await createOrder(pg.client, { restaurantId: saveFirstRestaurant.id, status: 'preparing' });
      const second = await createOrder(pg.client, { restaurantId: saveFirstRestaurant.id, status: 'preparing' });
      expect(await assignOrderToRider(pg.client, first, saveFirstRider.id)).toBeNull();

      const saveClient = await connectClient(pg.port);
      const assignClient = await connectClient(pg.port);
      let assignmentPromise: Promise<string | null> | null = null;
      try {
        await saveClient.query('BEGIN');
        await saveClient.query(
          'UPDATE public.restaurant_settings_v2 SET batching_enabled = false WHERE restaurant_id = $1',
          [saveFirstRestaurant.id],
        );
        const waitersBefore = await lockWaiterCount(pg.client);
        assignmentPromise = assignOrderToRider(assignClient, second, saveFirstRider.id);
        await waitForLockWaiters(pg.client, waitersBefore + 1);

        let settled = false;
        void assignmentPromise.then(
          () => { settled = true; },
          () => { settled = true; },
        );
        await sleep(100);
        expect(settled).toBe(false);

        await saveClient.query('COMMIT');
        expect(await assignmentPromise).toMatch(/already has 1 active order/i);
        expect((await fetchOrder(pg.client, second)).rider_id).toBeNull();
        expect(await countActiveOrders(pg.client, saveFirstRestaurant.id, saveFirstRider.id)).toBe(1);
        expect(await readBatchingEnabled(pg.client, saveFirstRestaurant.id)).toBe(false);
      } finally {
        await saveClient.query('ROLLBACK').catch(() => undefined);
        await saveClient.end().catch(() => undefined);
        await assignClient.end().catch(() => undefined);
        await assignmentPromise?.catch(() => undefined);
      }

      // Assignment first: the switch-off save waits for the in-flight
      // assignment's settings share lock, then applies; the assignment stands.
      const assignFirstRestaurant = await createRestaurant(pg.client);
      await setPayoutSettings(pg.client, assignFirstRestaurant.id, { batching_enabled: true });
      const assignFirstRider = await createRider(pg.client, assignFirstRestaurant.id);
      const standing = await createOrder(pg.client, { restaurantId: assignFirstRestaurant.id, status: 'preparing' });
      const blocked = await createOrder(pg.client, { restaurantId: assignFirstRestaurant.id, status: 'preparing' });

      const txClient = await connectClient(pg.port);
      const toggleClient = await connectClient(pg.port);
      let togglePromise: Promise<unknown> | null = null;
      try {
        await txClient.query('BEGIN');
        await txClient.query(
          'UPDATE public.orders SET rider_id = $1 WHERE id = $2',
          [assignFirstRider.id, standing],
        );

        const waitersBeforeSave = await lockWaiterCount(pg.client);
        togglePromise = toggleClient.query(
          'UPDATE public.restaurant_settings_v2 SET batching_enabled = false WHERE restaurant_id = $1',
          [assignFirstRestaurant.id],
        );
        await waitForLockWaiters(pg.client, waitersBeforeSave + 1);

        let toggleSettled = false;
        void togglePromise.then(
          () => { toggleSettled = true; },
          () => { toggleSettled = true; },
        );
        await sleep(100);
        expect(toggleSettled).toBe(false);

        await txClient.query('COMMIT');
        await togglePromise;
        expect(await readBatchingEnabled(pg.client, assignFirstRestaurant.id)).toBe(false);
        expect((await fetchOrder(pg.client, standing)).rider_id).toBe(assignFirstRider.id);
        expect(await countActiveOrders(pg.client, assignFirstRestaurant.id, assignFirstRider.id)).toBe(1);
        expect(await assignOrderToRider(pg.client, blocked, assignFirstRider.id)).toMatch(
          /already has 1 active order/i,
        );
      } finally {
        await txClient.query('ROLLBACK').catch(() => undefined);
        await txClient.end().catch(() => undefined);
        await toggleClient.end().catch(() => undefined);
        await togglePromise?.catch(() => undefined);
      }
    });

    it('keeps enforce_rider_active_cap SECURITY INVOKER with a pinned search_path', async () => {
      const { rows } = await pg.client.query<{
        prosecdef: boolean;
        proconfig: string[] | null;
      }>(
        `SELECT p.prosecdef, p.proconfig
           FROM pg_proc p
          WHERE p.pronamespace = 'public'::regnamespace
            AND p.proname = 'enforce_rider_active_cap'`,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].prosecdef).toBe(false);
      expect((rows[0].proconfig ?? []).join(',')).toMatch(/search_path=public/);
    });
  });
});
