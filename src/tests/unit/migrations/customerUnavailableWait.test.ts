import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  startEmbeddedPostgres,
  replayAllMigrations,
  type EmbeddedPgHandle,
} from './support/embeddedPg';

/**
 * #214 embedded-Postgres replay: the migrations are applied for real and the
 * tenant-scoped RPCs/triggers are exercised through SQL, including DB-clock
 * arrival/wait proof, call-attempt ledger sequencing, auto-close, and A-vs-B
 * tenant isolation. No migration SQL is read or regex-matched here.
 */

const RESTAURANT_LAT = 12.9;
const RESTAURANT_LNG = 77.6;

async function seedRestaurant(client: Client): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "INSERT INTO public.restaurants (name) VALUES ('Customer Unavailable Test') RETURNING id",
  );
  return rows[0].id;
}

async function seedRider(client: Client, restaurantId: string): Promise<string> {
  const suffix = randomUUID().slice(0, 12);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.riders
       (username, phone, password_hash, name, is_active, current_location, location_updated_at,
        total_deliveries, total_earnings)
     VALUES ($1, $2, 'x', 'Test Rider', true,
             jsonb_build_object('lat', $3::double precision, 'lng', $4::double precision), now(),
             0, 0)
     RETURNING id`,
    [`u_${suffix}`, `p_${suffix}`, RESTAURANT_LAT, RESTAURANT_LNG],
  );
  const riderId = rows[0].id;
  await client.query(
    `INSERT INTO public.rider_memberships (rider_id, restaurant_id, status)
     VALUES ($1, $2, 'active')`,
    [riderId, restaurantId],
  );
  return riderId;
}

async function seedOrder(
  client: Client,
  opts: {
    restaurantId: string;
    riderId: string;
    orderStatus?: string;
    pickupVerified?: boolean;
    lat?: number | null;
    lng?: number | null;
    riderEarning?: number | null;
    customerPhone?: string;
  },
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.orders
       (id, restaurant_id, rider_id, customer_name, customer_phone, delivery_address, items,
        total_amount, payment_method, payment_status, order_status, pickup_otp_verified_at,
        rider_earning, delivery_fee, discount_amount, lat, lng, distance_km, delivery_code_required)
     VALUES ($1, $2, $3, 'Test Customer', $4, 'Test Address', '[]'::jsonb,
             550, 'online', 'paid', $5, CASE WHEN $6::boolean THEN now() ELSE NULL END,
             $7, 50, 0, $8, $9, 2, false)`,
    [
      id,
      opts.restaurantId,
      opts.riderId,
      opts.customerPhone ?? `9${Math.floor(Math.random() * 1e9)}`,
      opts.orderStatus ?? 'out_for_delivery',
      opts.pickupVerified ?? true,
      opts.riderEarning === undefined ? 50 : opts.riderEarning,
      opts.lat === undefined ? RESTAURANT_LAT : opts.lat,
      opts.lng === undefined ? RESTAURANT_LNG : opts.lng,
    ],
  );
  return id;
}

async function setRiderLocation(
  client: Client,
  riderId: string,
  lat: number,
  lng: number,
  ageSeconds: number,
): Promise<void> {
  await client.query(
    `UPDATE public.riders
        SET current_location = jsonb_build_object('lat', $2::double precision, 'lng', $3::double precision),
            location_updated_at = now() - ($4::text || ' seconds')::interval
      WHERE id = $1`,
    [riderId, lat, lng, String(ageSeconds)],
  );
}

async function arrival(client: Client, restaurantId: string, orderId: string, riderId: string) {
  const { rows } = await client.query(
    'SELECT * FROM public.record_customer_arrival($1, $2, $3)',
    [restaurantId, orderId, riderId],
  );
  return rows[0] as {
    result: string;
    reason: string | null;
    arrival_at: string | null;
    arrival_lat: number | null;
    arrival_lng: number | null;
  };
}

async function callAttempt(client: Client, restaurantId: string, orderId: string, riderId: string) {
  const { rows } = await client.query(
    'SELECT * FROM public.record_customer_call_attempt($1, $2, $3)',
    [restaurantId, orderId, riderId],
  );
  return rows[0] as {
    result: string;
    reason: string | null;
    attempt_id: string | null;
    sequence: number | null;
    attempted_at: string | null;
    attempt_count: number | null;
  };
}

async function startWait(client: Client, restaurantId: string, orderId: string, riderId: string) {
  const { rows } = await client.query(
    'SELECT * FROM public.start_customer_unavailable_wait($1, $2, $3)',
    [restaurantId, orderId, riderId],
  );
  return rows[0] as {
    result: string;
    reason: string | null;
    case_id: string | null;
    status: string | null;
    outcome: string | null;
    wait_started_at: string | null;
    wait_expires_at: string | null;
    declared_at: string | null;
    resolved_at: string | null;
    alert_outbox_id: string | null;
    alert_status: string | null;
  };
}

async function getCase(client: Client, restaurantId: string, orderId: string) {
  const { rows } = await client.query(
    'SELECT * FROM public.get_customer_unavailable_case($1, $2)',
    [restaurantId, orderId],
  );
  return rows[0] as
    | {
        report_id: string;
        status: string;
        outcome: string | null;
        wait_started_at: string;
        wait_expires_at: string;
        alert_status: string | null;
        attempt_count: number;
        last_attempt_at: string | null;
      }
    | undefined;
}

describe('customer-unavailable wait journey (#214 migrations)', () => {
  let pg: EmbeddedPgHandle;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'cu214-full-', portBase: 57300 });
    const { applied, total } = await replayAllMigrations(pg.client);
    expect(applied).toBe(total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
  });

  it('records arrival only for the assigned pickup-verified out-for-delivery rider with a fresh <=200m DB-clock fix', async () => {
    const client = pg.client;
    const restaurantId = await seedRestaurant(client);
    const riderId = await seedRider(client, restaurantId);
    const otherRiderId = await seedRider(client, restaurantId);

    const wrongRiderOrder = await seedOrder(client, { restaurantId, riderId });
    const otherOrder = await seedOrder(client, { restaurantId, riderId: otherRiderId });
    expect((await arrival(client, restaurantId, wrongRiderOrder, otherRiderId))).toMatchObject({
      result: 'refused',
      reason: 'not_assigned',
    });

    const rNotOfd = await seedRider(client, restaurantId);
    const notOfd = await seedOrder(client, { restaurantId, riderId: rNotOfd, orderStatus: 'ready', pickupVerified: false });
    expect((await arrival(client, restaurantId, notOfd, rNotOfd))).toMatchObject({
      result: 'refused',
      reason: 'not_out_for_delivery',
    });

    const rStale = await seedRider(client, restaurantId);
    const staleOrder = await seedOrder(client, { restaurantId, riderId: rStale });
    await setRiderLocation(client, rStale, RESTAURANT_LAT, RESTAURANT_LNG, 120);
    expect((await arrival(client, restaurantId, staleOrder, rStale))).toMatchObject({
      result: 'refused',
      reason: 'stale_location',
    });

    const rFar = await seedRider(client, restaurantId);
    const farOrder = await seedOrder(client, { restaurantId, riderId: rFar });
    await setRiderLocation(client, rFar, RESTAURANT_LAT + 0.01, RESTAURANT_LNG + 0.01, 5);
    expect((await arrival(client, restaurantId, farOrder, rFar))).toMatchObject({
      result: 'refused',
      reason: 'outside_tolerance',
    });

    const rGood = await seedRider(client, restaurantId);
    const goodOrder = await seedOrder(client, { restaurantId, riderId: rGood });
    await setRiderLocation(client, rGood, RESTAURANT_LAT + 0.0005, RESTAURANT_LNG, 5);
    const first = await arrival(client, restaurantId, goodOrder, rGood);
    expect(first.result).toBe('ok');
    expect(first.arrival_at).toBeTruthy();
    expect(first.arrival_lat).toBeCloseTo(RESTAURANT_LAT + 0.0005, 5);

    const stored = await client.query<{ customer_arrival_at: string | null }>(
      'SELECT customer_arrival_at FROM public.orders WHERE id = $1',
      [goodOrder],
    );
    expect(stored.rows[0].customer_arrival_at).toBeTruthy();
    void otherOrder;

    // Idempotent: even after the rider moves, the original arrival proof stands.
    await setRiderLocation(client, rGood, RESTAURANT_LAT + 5, RESTAURANT_LNG + 5, 0);
    const repeat = await arrival(client, restaurantId, goodOrder, rGood);
    expect(repeat.result).toBe('ok');
    expect(new Date(repeat.arrival_at as string).getTime()).toBe(
      new Date(first.arrival_at as string).getTime(),
    );
    expect(repeat.arrival_lat).toBeCloseTo(first.arrival_lat as number, 5);
  });

  it('never lets tenant A record arrival on tenant B order (A-vs-B isolation)', async () => {
    const client = pg.client;
    const tenantA = await seedRestaurant(client);
    const tenantB = await seedRestaurant(client);
    const riderA = await seedRider(client, tenantA);
    const riderB = await seedRider(client, tenantB);
    const orderB = await seedOrder(client, { restaurantId: tenantB, riderId: riderB });

    expect((await arrival(client, tenantA, orderB, riderA))).toMatchObject({
      result: 'refused',
      reason: 'not_found',
    });
    // Passing the wrong tenant with the real rider still fails.
    expect((await arrival(client, tenantA, orderB, riderB))).toMatchObject({
      result: 'refused',
      reason: 'not_found',
    });
    expect((await startWait(client, tenantA, orderB, riderB))).toMatchObject({
      result: 'refused',
      reason: 'not_found',
    });
    expect((await callAttempt(client, tenantA, orderB, riderA))).toMatchObject({
      result: 'refused',
      reason: 'not_found',
    });

    const untouched = await client.query<{ customer_arrival_at: string | null }>(
      'SELECT customer_arrival_at FROM public.orders WHERE id = $1',
      [orderB],
    );
    expect(untouched.rows[0].customer_arrival_at).toBeNull();
    const ledger = await client.query('SELECT * FROM public.order_unreachable_call_attempts WHERE order_id = $1', [orderB]);
    expect(ledger.rows).toHaveLength(0);
  });

  it('records call attempts in a per-order sequence and mirrors the legacy report timestamps', async () => {
    const client = pg.client;
    const restaurantId = await seedRestaurant(client);
    const riderId = await seedRider(client, restaurantId);
    const orderId = await seedOrder(client, { restaurantId, riderId });

    const one = await callAttempt(client, restaurantId, orderId, riderId);
    expect(one).toMatchObject({ result: 'recorded', sequence: 1, attempt_count: 1 });
    expect(one.attempt_id).toBeTruthy();
    const two = await callAttempt(client, restaurantId, orderId, riderId);
    expect(two).toMatchObject({ result: 'recorded', sequence: 2, attempt_count: 2 });

    const ledger = await client.query(
      `SELECT sequence, rider_id, restaurant_id, attempted_at
         FROM public.order_unreachable_call_attempts
        WHERE order_id = $1 ORDER BY sequence`,
      [orderId],
    );
    expect(ledger.rows.map((r) => r.sequence)).toEqual([1, 2]);
    expect(ledger.rows.every((r) => r.rider_id === riderId && r.restaurant_id === restaurantId)).toBe(true);

    const report = await client.query(
      `SELECT id, status, report_kind, first_call_at, retry_call_at
         FROM public.order_unreachable_reports WHERE order_id = $1`,
      [orderId],
    );
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].status).toBe('open');
    expect(report.rows[0].first_call_at).toBeTruthy();
    expect(report.rows[0].retry_call_at).toBeTruthy();
  });

  it('starts exactly one DB-clocked 7-minute wait, gated by arrival + >=1 attempt, and enqueues one urgent alert', async () => {
    const client = pg.client;
    const restaurantId = await seedRestaurant(client);
    const riderId = await seedRider(client, restaurantId);

    // No arrival yet.
    const rNoArrival = await seedRider(client, restaurantId);
    const noArrival = await seedOrder(client, { restaurantId, riderId: rNoArrival });
    expect((await startWait(client, restaurantId, noArrival, rNoArrival))).toMatchObject({
      result: 'refused',
      reason: 'arrival_required',
    });

    // Arrival but no call attempt.
    const rNoAttempt = await seedRider(client, restaurantId);
    const noAttempt = await seedOrder(client, { restaurantId, riderId: rNoAttempt });
    expect((await arrival(client, restaurantId, noAttempt, rNoAttempt)).result).toBe('ok');
    expect((await startWait(client, restaurantId, noAttempt, rNoAttempt))).toMatchObject({
      result: 'refused',
      reason: 'attempt_required',
    });

    const rMain = await seedRider(client, restaurantId);
    const orderId = await seedOrder(client, { restaurantId, riderId: rMain });
    await arrival(client, restaurantId, orderId, rMain);
    await callAttempt(client, restaurantId, orderId, rMain);

    const started = await startWait(client, restaurantId, orderId, rMain);
    expect(started.result).toBe('started');
    expect(started.status).toBe('active');
    expect(started.case_id).toBeTruthy();
    expect(started.alert_status).toBe('pending');
    expect(started.alert_outbox_id).toBeTruthy();

    const delta = await client.query<{ seconds: string }>(
      `SELECT EXTRACT(EPOCH FROM (wait_expires_at - wait_started_at))::text AS seconds
         FROM public.order_unreachable_reports WHERE id = $1`,
      [started.case_id],
    );
    expect(Number(delta.rows[0].seconds)).toBe(7 * 60);

    const alertRows = await client.query<{ restaurant_id: string; event_type: string; status: string }>(
      `SELECT restaurant_id, event_type, status FROM public.whatsapp_outbox WHERE order_id = $1`,
      [orderId],
    );
    expect(alertRows.rows).toEqual([
      { restaurant_id: restaurantId, event_type: 'customer_unavailable_alert', status: 'pending' },
    ]);

    // Repeat is idempotent: same case/window, no restart, no second alert row.
    const repeat = await startWait(client, restaurantId, orderId, rMain);
    expect(repeat.result).toBe('existing');
    expect(repeat.case_id).toBe(started.case_id);
    expect(new Date(repeat.wait_started_at as string).getTime()).toBe(
      new Date(started.wait_started_at as string).getTime(),
    );
    expect(new Date(repeat.wait_expires_at as string).getTime()).toBe(
      new Date(started.wait_expires_at as string).getTime(),
    );
    const count = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM public.whatsapp_outbox WHERE order_id = $1',
      [orderId],
    );
    expect(Number(count.rows[0].n)).toBe(1);

    // The DB CHECK rejects a window that is not exactly 7 minutes.
    await expect(
      client.query(
        `UPDATE public.order_unreachable_reports
            SET wait_expires_at = wait_started_at + interval '5 minutes'
          WHERE id = $1`,
        [started.case_id],
      ),
    ).rejects.toThrow(/wait_window_check|check constraint/i);

    const summary = await getCase(client, restaurantId, orderId);
    expect(summary).toMatchObject({
      status: 'active',
      alert_status: 'pending',
      attempt_count: 1,
    });
    // Tenant B cannot read tenant A's case.
    const otherTenant = await seedRestaurant(client);
    expect(await getCase(client, otherTenant, orderId)).toBeUndefined();
  });

  it('auto-closes an open case on delivery or customer/admin cancellation without money movement', async () => {
    const client = pg.client;
    const restaurantId = await seedRestaurant(client);
    const riderId = await seedRider(client, restaurantId);

    const rDelivered = await seedRider(client, restaurantId);
    const deliveredOrder = await seedOrder(client, { restaurantId, riderId: rDelivered });
    await arrival(client, restaurantId, deliveredOrder, rDelivered);
    await callAttempt(client, restaurantId, deliveredOrder, rDelivered);
    const started = await startWait(client, restaurantId, deliveredOrder, rDelivered);
    await client.query("UPDATE public.orders SET order_status = 'delivered' WHERE id = $1", [deliveredOrder]);
    const closed = await client.query(
      'SELECT status, outcome, resolved_at, resolved_by, resolution_note FROM public.order_unreachable_reports WHERE id = $1',
      [started.case_id],
    );
    expect(closed.rows[0]).toMatchObject({
      status: 'owner_resolved',
      outcome: 'delivered',
      resolved_by: 'system',
      resolution_note: 'order_delivered',
    });
    expect(closed.rows[0].resolved_at).toBeTruthy();
    const deliveredSummary = await getCase(client, restaurantId, deliveredOrder);
    expect(deliveredSummary).toMatchObject({ status: 'resolved', outcome: 'delivered' });

    const rCancelled = await seedRider(client, restaurantId);
    const cancelledOrder = await seedOrder(client, { restaurantId, riderId: rCancelled });
    await arrival(client, restaurantId, cancelledOrder, rCancelled);
    await callAttempt(client, restaurantId, cancelledOrder, rCancelled);
    const cancelledCase = await startWait(client, restaurantId, cancelledOrder, rCancelled);
    await client.query("UPDATE public.orders SET order_status = 'cancelled' WHERE id = $1", [cancelledOrder]);
    const cancelledReport = await client.query(
      'SELECT status, outcome FROM public.order_unreachable_reports WHERE id = $1',
      [cancelledCase.case_id],
    );
    expect(cancelledReport.rows[0]).toMatchObject({ status: 'owner_resolved', outcome: 'cancelled' });

    // Starting again on the closed case returns it as existing, never a fresh wait.
    const afterClose = await startWait(client, restaurantId, cancelledOrder, rCancelled);
    expect(afterClose.result).toBe('existing');
    expect(afterClose.status).toBe('resolved');
    expect(new Date(afterClose.wait_expires_at as string).getTime()).toBe(
      new Date(cancelledCase.wait_expires_at as string).getTime(),
    );
  });

  it('legacy open_unreachable_report now anchors a 7-minute wait (5 -> 7)', async () => {
    const client = pg.client;
    const restaurantId = await seedRestaurant(client);
    const riderId = await seedRider(client, restaurantId);
    const orderId = await seedOrder(client, { restaurantId, riderId });

    const call = await client.query<{ status: string; first_call_at: string }>(
      'SELECT status, first_call_at FROM public.record_customer_call($1, $2, $3, $4, $5, false)',
      [restaurantId, orderId, riderId, RESTAURANT_LAT, RESTAURANT_LNG],
    );
    expect(call.rows[0].status).toBe('ok');

    const opened = await client.query<{ status: string; first_call_at: string; cancel_due_at: string }>(
      'SELECT status, first_call_at, cancel_due_at FROM public.open_unreachable_report($1, $2, $3, $4, $5, $6)',
      [restaurantId, orderId, riderId, 'unreachable', RESTAURANT_LAT, RESTAURANT_LNG],
    );
    expect(opened.rows[0].status).toBe('ok');
    const waitSeconds =
      (new Date(opened.rows[0].cancel_due_at).getTime() -
        new Date(opened.rows[0].first_call_at).getTime()) /
      1000;
    expect(waitSeconds).toBe(7 * 60);
  });

  it('enforces DB-clock 60s/200m delivery proof in deliver_order unless an audited override is supplied', async () => {
    const client = pg.client;
    const restaurantId = await seedRestaurant(client);
    const riderId = await seedRider(client, restaurantId);

    const rStale = await seedRider(client, restaurantId);
    const staleOrder = await seedOrder(client, { restaurantId, riderId: rStale });
    await setRiderLocation(client, rStale, RESTAURANT_LAT, RESTAURANT_LNG, 120);
    await expect(
      client.query('SELECT public.deliver_order($1::uuid, $2::uuid, $3::uuid)', [restaurantId, staleOrder, rStale]),
    ).rejects.toThrow(/rider location unavailable/i);

    const rFar = await seedRider(client, restaurantId);
    const farOrder = await seedOrder(client, { restaurantId, riderId: rFar });
    await setRiderLocation(client, rFar, RESTAURANT_LAT + 0.01, RESTAURANT_LNG + 0.01, 5);
    await expect(
      client.query('SELECT public.deliver_order($1::uuid, $2::uuid, $3::uuid)', [restaurantId, farOrder, rFar]),
    ).rejects.toThrow(/not at the delivery address/i);

    // Delivery also auto-closes an active wait case.
    const rGood = await seedRider(client, restaurantId);
    const goodOrder = await seedOrder(client, { restaurantId, riderId: rGood });
    await setRiderLocation(client, rGood, RESTAURANT_LAT, RESTAURANT_LNG, 5);
    await arrival(client, restaurantId, goodOrder, rGood);
    await callAttempt(client, restaurantId, goodOrder, rGood);
    const started = await startWait(client, restaurantId, goodOrder, rGood);
    await client.query('SELECT public.deliver_order($1::uuid, $2::uuid, $3::uuid)', [restaurantId, goodOrder, rGood]);
    const report = await client.query(
      'SELECT status, outcome FROM public.order_unreachable_reports WHERE id = $1',
      [started.case_id],
    );
    expect(report.rows[0]).toMatchObject({ status: 'owner_resolved', outcome: 'delivered' });

    // An audited owner override bypasses the GPS proof.
    const rOverride = await seedRider(client, restaurantId);
    const overrideOrder = await seedOrder(client, { restaurantId, riderId: rOverride });
    await setRiderLocation(client, rOverride, RESTAURANT_LAT + 1, RESTAURANT_LNG + 1, 5000);
    await client.query(
      'SELECT public.deliver_order($1::uuid, $2::uuid, $3::uuid, $4::text, $5::text)',
      [restaurantId, overrideOrder, rOverride, 'owner verified handover', 'owner'],
    );
    const overrideRow = await client.query<{ order_status: string; delivery_override_by: string }>(
      'SELECT order_status, delivery_override_by FROM public.orders WHERE id = $1',
      [overrideOrder],
    );
    expect(overrideRow.rows[0]).toMatchObject({
      order_status: 'delivered',
      delivery_override_by: 'owner',
    });
  });
});
