import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import {
  startEmbeddedPostgres,
  replayAllMigrations,
  type EmbeddedPgHandle,
} from './support/embeddedPg';

/**
 * #216 embedded-Postgres replay: the migration creates the private bucket,
 * evidence column and four tenant-scoped RPCs; this suite exercises them for
 * real (attach refusals, DB-clock wait, A-vs-B isolation, dispute reset and
 * retention eligibility/idempotency).
 */

async function seedRestaurant(client: Client): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "INSERT INTO public.restaurants (name) VALUES ('Evidence Test') RETURNING id",
  );
  return rows[0].id;
}

async function seedRider(client: Client, restaurantId: string): Promise<string> {
  const suffix = randomUUID().slice(0, 12);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.riders
       (username, phone, password_hash, name, is_active, current_location, location_updated_at,
        total_deliveries, total_earnings)
     VALUES ($1, $2, 'x', 'Test Rider', true, NULL, NULL, 0, 0)
     RETURNING id`,
    [`u_${suffix}`, `p_${suffix}`],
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
  opts: { restaurantId: string; riderId: string; orderStatus?: string },
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.orders
       (id, restaurant_id, rider_id, customer_name, customer_phone, delivery_address, items,
        total_amount, payment_method, payment_status, order_status, pickup_otp_verified_at,
        rider_earning, delivery_fee, discount_amount, distance_km, delivery_code_required,
        lat, lng)
     VALUES ($1, $2, $3, 'Test Customer', $4, 'Test Address', '[]'::jsonb,
             200, 'razorpay', 'paid', $5,
             CASE WHEN $5 = 'out_for_delivery' THEN now() ELSE NULL END,
             40, 20, 0, 2, false, 12.9, 77.6)`,
    [
      id,
      opts.restaurantId,
      opts.riderId,
      `9${Math.floor(Math.random() * 1e9)}`,
      opts.orderStatus ?? 'out_for_delivery',
    ],
  );
  return id;
}

async function seedCase(
  client: Client,
  opts: {
    restaurantId: string;
    orderId: string;
    riderId: string;
    waitElapsed?: boolean;
    declared?: boolean;
  },
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.order_unreachable_reports
       (id, restaurant_id, order_id, rider_id, report_kind, status, first_call_at, reported_at,
        wait_started_at, wait_expires_at, cancel_due_at,
        declared_at, outcome, resolved_at, resolved_by, resolution_note, dispute_status)
     VALUES ($1, $2, $3, $4, 'unreachable', 'open', now() - interval '8 minutes', now() - interval '8 minutes',
        now() - interval '8 minutes', now() - interval '1 minute', now() - interval '1 minute',
        CASE WHEN $5::boolean THEN now() - interval '7 minutes' ELSE NULL END,
        CASE WHEN $5::boolean THEN 'customer_unavailable' ELSE NULL END,
        NULL, NULL, NULL, 'none')`,
    [id, opts.restaurantId, opts.orderId, opts.riderId, opts.declared === true],
  );
  if (opts.waitElapsed === false) {
    await client.query(
      `UPDATE public.order_unreachable_reports
          SET wait_started_at = now(), wait_expires_at = now() + interval '7 minutes',
              cancel_due_at = now() + interval '7 minutes'
        WHERE id = $1`,
      [id],
    );
  }
  return id;
}

interface AttachRow {
  result: string;
  reason: string | null;
  case_id: string | null;
  evidence_object_path: string | null;
  evidence_content_type: string | null;
  evidence_size_bytes: number | null;
  evidence_uploaded_at: string | null;
  wait_expires_at: string | null;
}

async function attach(
  client: Client,
  args: {
    restaurantId: string | null;
    orderId: string;
    riderId: string;
    path: string | null;
    contentType: string | null;
    size: number | null;
  },
): Promise<AttachRow> {
  const { rows } = await client.query(
    'SELECT * FROM public.attach_customer_unavailable_evidence($1, $2, $3, $4, $5, $6)',
    [args.restaurantId, args.orderId, args.riderId, args.path, args.contentType, args.size],
  );
  return rows[0] as AttachRow;
}

interface ExpiredRow {
  case_id: string;
  order_id: string;
  evidence_object_path: string;
  resolved_at: string;
  dispute_closed_at: string | null;
}

async function listExpired(
  client: Client,
  restaurantId: string | null,
  limit = 50,
): Promise<ExpiredRow[]> {
  const { rows } = await client.query(
    'SELECT * FROM public.list_expired_customer_unavailable_evidence($1, $2)',
    [restaurantId, limit],
  );
  return rows as ExpiredRow[];
}

async function markPurged(
  client: Client,
  restaurantId: string | null,
  caseId: string,
  expectedPath: string,
): Promise<boolean> {
  const { rows } = await client.query(
    'SELECT * FROM public.mark_customer_unavailable_evidence_purged($1, $2, $3)',
    [restaurantId, caseId, expectedPath],
  );
  return Boolean((rows[0] as { purged: boolean }).purged);
}

interface DisputeRow {
  result: string;
  reason: string | null;
  case_id: string | null;
  dispute_status: string | null;
  dispute_opened_at: string | null;
  dispute_closed_at: string | null;
}

async function setDispute(
  client: Client,
  restaurantId: string,
  orderId: string,
  open: boolean,
): Promise<DisputeRow> {
  const { rows } = await client.query(
    'SELECT * FROM public.set_customer_unavailable_dispute($1, $2, $3)',
    [restaurantId, orderId, open],
  );
  return rows[0] as DisputeRow;
}

async function resolveCase(
  client: Client,
  caseId: string,
  resolvedAgo = '8 days',
): Promise<void> {
  await client.query(
    `UPDATE public.order_unreachable_reports
        SET status = 'owner_resolved',
            outcome = 'customer_unavailable',
            declared_at = now() - $2::interval,
            resolved_at = now() - $2::interval,
            resolved_by = 'system'
      WHERE id = $1`,
    [caseId, resolvedAgo],
  );
}

function validPath(restaurantId: string, orderId: string, caseId: string, name = 'evidence-tok.png') {
  return `${restaurantId}/customer-unavailable/${orderId}/${caseId}/${name}`;
}

describe('customer-unavailable evidence, dispute and retention (#216 migration)', () => {
  let pg: EmbeddedPgHandle;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'cu216-full-', portBase: 57340 });
    const { applied, total } = await replayAllMigrations(pg.client);
    expect(applied).toBe(total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
  });

  it('creates a private evidence bucket and no public storage policy for it', async () => {
    const { rows } = await pg.client.query<{ id: string; public: boolean }>(
      "SELECT id, public FROM storage.buckets WHERE id = 'customer-unavailable-evidence'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].public).toBe(false);
    const policies = await pg.client.query(
      `SELECT policyname FROM pg_policies
        WHERE schemaname = 'storage' AND tablename = 'objects'
          AND (policyname ILIKE '%unavailable%' OR qual ILIKE '%customer-unavailable-evidence%')`,
    );
    expect(policies.rows).toHaveLength(0);
  });

  it('attaches evidence only to the owning rider active case after DB-clock wait, with tenant/path checks', async () => {
    const client = pg.client;
    const restaurantA = await seedRestaurant(client);
    const restaurantB = await seedRestaurant(client);
    const riderA = await seedRider(client, restaurantA);
    const otherRider = await seedRider(client, restaurantA);
    const riderB = await seedRider(client, restaurantB);

    const orderId = await seedOrder(client, { restaurantId: restaurantA, riderId: riderA });
    const caseId = await seedCase(client, {
      restaurantId: restaurantA,
      orderId,
      riderId: riderA,
    });
    const p = validPath(restaurantA, orderId, caseId);

    // Cross-tenant call with the right order id is refused.
    expect(
      await attach(client, {
        restaurantId: restaurantB,
        orderId,
        riderId: riderB,
        path: validPath(restaurantB, orderId, caseId),
        contentType: 'image/png',
        size: 123,
      }),
    ).toMatchObject({ result: 'refused', reason: 'not_found' });

    // Another rider at the same tenant cannot attach.
    expect(
      await attach(client, {
        restaurantId: restaurantA,
        orderId,
        riderId: otherRider,
        path: p,
        contentType: 'image/png',
        size: 123,
      }),
    ).toMatchObject({ result: 'refused', reason: 'not_assigned' });

    // Path must be tenant/order/case prefixed and well-formed.
    for (const badPath of [
      validPath(restaurantB, orderId, caseId),
      validPath(restaurantA, randomUUID(), caseId),
      validPath(restaurantA, orderId, randomUUID()),
      `${restaurantA}/customer-unavailable/${orderId}/${caseId}/../x/evidence.png`,
      `${restaurantA}/customer-unavailable/${orderId}/${caseId}/evidence-tok.svg`,
      `${restaurantA}/customer-unavailable/${orderId}/${caseId}/nested/evidence-tok.png`,
    ]) {
      expect(
        await attach(client, {
          restaurantId: restaurantA,
          orderId,
          riderId: riderA,
          path: badPath,
          contentType: 'image/png',
          size: 123,
        }),
      ).toMatchObject({ result: 'refused', reason: 'invalid_path' });
    }

    for (const contentType of ['image/svg+xml', 'text/html', null]) {
      expect(
        await attach(client, {
          restaurantId: restaurantA,
          orderId,
          riderId: riderA,
          path: p,
          contentType,
          size: 123,
        }),
      ).toMatchObject({ result: 'refused', reason: 'invalid_type' });
    }

    for (const size of [0, -1, 10485761, null]) {
      expect(
        await attach(client, {
          restaurantId: restaurantA,
          orderId,
          riderId: riderA,
          path: p,
          contentType: 'image/png',
          size,
        }),
      ).toMatchObject({ result: 'refused', reason: 'invalid_size' });
    }

    // Refusals left no metadata.
    const before = await client.query(
      'SELECT evidence_object_path, evidence_uploaded_at FROM public.order_unreachable_reports WHERE id = $1',
      [caseId],
    );
    expect(before.rows[0]).toEqual({ evidence_object_path: null, evidence_uploaded_at: null });

    // Valid attach succeeds and stamps the rider as uploader.
    const ok = await attach(client, {
      restaurantId: restaurantA,
      orderId,
      riderId: riderA,
      path: p,
      contentType: 'image/png',
      size: 123,
    });
    expect(ok.result).toBe('attached');
    expect(ok.case_id).toBe(caseId);
    expect(ok.evidence_object_path).toBe(p);
    expect(ok.evidence_content_type).toBe('image/png');
    expect(String(ok.evidence_size_bytes)).toBe('123');
    expect(ok.evidence_uploaded_at).toBeTruthy();
    const stored = await client.query(
      `SELECT evidence_object_path, evidence_content_type, evidence_size_bytes,
              evidence_uploaded_by, evidence_purged_at
         FROM public.order_unreachable_reports WHERE id = $1`,
      [caseId],
    );
    expect(stored.rows[0]).toMatchObject({
      evidence_object_path: p,
      evidence_content_type: 'image/png',
      evidence_size_bytes: '123',
      evidence_uploaded_by: riderA,
      evidence_purged_at: null,
    });

    // Order no longer out for delivery → order_not_active.
    const closedOrder = await seedOrder(client, {
      restaurantId: restaurantA,
      riderId: riderA,
      orderStatus: 'ready',
    });
    const closedCase = await seedCase(client, {
      restaurantId: restaurantA,
      orderId: closedOrder,
      riderId: riderA,
    });
    expect(
      await attach(client, {
        restaurantId: restaurantA,
        orderId: closedOrder,
        riderId: riderA,
        path: validPath(restaurantA, closedOrder, closedCase),
        contentType: 'image/png',
        size: 123,
      }),
    ).toMatchObject({ result: 'refused', reason: 'order_not_active' });
  });

  it('refuses attach before the wait elapses and on closed/declared cases', async () => {
    const client = pg.client;
    const restaurantId = await seedRestaurant(client);
    const waitRider = await seedRider(client, restaurantId);
    const waitOrder = await seedOrder(client, { restaurantId, riderId: waitRider });
    const waitCase = await seedCase(client, {
      restaurantId,
      orderId: waitOrder,
      riderId: waitRider,
      waitElapsed: false,
    });
    expect(
      await attach(client, {
        restaurantId,
        orderId: waitOrder,
        riderId: waitRider,
        path: validPath(restaurantId, waitOrder, waitCase),
        contentType: 'image/png',
        size: 123,
      }),
    ).toMatchObject({ result: 'refused', reason: 'wait_not_elapsed' });

    const declaredRider = await seedRider(client, restaurantId);
    const declaredOrder = await seedOrder(client, { restaurantId, riderId: declaredRider });
    const declaredCase = await seedCase(client, {
      restaurantId,
      orderId: declaredOrder,
      riderId: declaredRider,
      declared: true,
    });
    expect(
      await attach(client, {
        restaurantId,
        orderId: declaredOrder,
        riderId: declaredRider,
        path: validPath(restaurantId, declaredOrder, declaredCase),
        contentType: 'image/png',
        size: 123,
      }),
    ).toMatchObject({ result: 'refused', reason: 'case_not_active' });

    const closedRider = await seedRider(client, restaurantId);
    const closedOrder = await seedOrder(client, { restaurantId, riderId: closedRider });
    const closedCase = await seedCase(client, {
      restaurantId,
      orderId: closedOrder,
      riderId: closedRider,
    });
    await resolveCase(client, closedCase);
    expect(
      await attach(client, {
        restaurantId,
        orderId: closedOrder,
        riderId: closedRider,
        path: validPath(restaurantId, closedOrder, closedCase),
        contentType: 'image/png',
        size: 123,
      }),
    ).toMatchObject({ result: 'refused', reason: 'case_not_active' });

    // A case that does not exist yet.
    const noCaseRider = await seedRider(client, restaurantId);
    const noCaseOrder = await seedOrder(client, { restaurantId, riderId: noCaseRider });
    expect(
      await attach(client, {
        restaurantId,
        orderId: noCaseOrder,
        riderId: noCaseRider,
        path: validPath(restaurantId, noCaseOrder, randomUUID()),
        contentType: 'image/png',
        size: 123,
      }),
    ).toMatchObject({ result: 'refused', reason: 'no_case' });
  });

  it('enforces 7-day post-resolution retention, open-dispute pause, dispute-close clock reset and idempotent purge', async () => {
    const client = pg.client;
    const restaurantA = await seedRestaurant(client);
    const restaurantB = await seedRestaurant(client);
    const riderA = await seedRider(client, restaurantA);
    const orderId = await seedOrder(client, { restaurantId: restaurantA, riderId: riderA });
    const caseId = await seedCase(client, { restaurantId: restaurantA, orderId, riderId: riderA });
    const path = validPath(restaurantA, orderId, caseId);
    expect(
      (
        await attach(client, {
          restaurantId: restaurantA,
          orderId,
          riderId: riderA,
          path,
          contentType: 'image/jpeg',
          size: 456,
        })
      ).result,
    ).toBe('attached');

    // Open case is never listed even with an old wait.
    expect(await listExpired(client, restaurantA)).toHaveLength(0);

    // Resolved only 6 days ago → not yet eligible.
    await resolveCase(client, caseId, '6 days');
    expect(await listExpired(client, restaurantA)).toHaveLength(0);
    expect(await markPurged(client, restaurantA, caseId, path)).toBe(false);

    // Resolved 8 days ago → eligible, but another tenant never sees it.
    await resolveCase(client, caseId, '8 days');
    expect(await listExpired(client, restaurantB)).toHaveLength(0);
    const listed = await listExpired(client, restaurantA);
    expect(listed.map((r) => r.case_id)).toContain(caseId);
    const row = listed.find((r) => r.case_id === caseId)!;
    expect(row.order_id).toBe(orderId);
    expect(row.evidence_object_path).toBe(path);

    // Limit clamps to at least 1; null tenant raises.
    expect((await listExpired(client, restaurantA, 0)).length).toBeGreaterThanOrEqual(1);
    await expect(listExpired(client, null)).rejects.toThrow(/p_restaurant_id/);

    // Owner opens a dispute → paused; open is idempotent preserving opened_at.
    const opened = await setDispute(client, restaurantA, orderId, true);
    expect(opened).toMatchObject({
      result: 'opened',
      reason: null,
      case_id: caseId,
      dispute_status: 'open',
      dispute_closed_at: null,
    });
    expect(opened.dispute_opened_at).toBeTruthy();
    const openedAgain = await setDispute(client, restaurantA, orderId, true);
    expect(openedAgain.result).toBe('existing');
    expect(new Date(openedAgain.dispute_opened_at!).getTime()).toBe(
      new Date(opened.dispute_opened_at!).getTime(),
    );
    expect(await listExpired(client, restaurantA)).toHaveLength(0);
    expect(await markPurged(client, restaurantA, caseId, path)).toBe(false);

    // Wrong tenant / wrong path cannot mark purged.
    expect(await markPurged(client, restaurantB, caseId, path)).toBe(false);
    expect(await markPurged(client, restaurantA, caseId, `${path}.other`)).toBe(false);

    // Close dispute: clock restarts at close, so an 8-day-old resolution is not eligible.
    const closed = await setDispute(client, restaurantA, orderId, false);
    expect(closed).toMatchObject({
      result: 'closed',
      dispute_status: 'closed',
    });
    expect(closed.dispute_closed_at).toBeTruthy();
    expect(new Date(closed.dispute_opened_at!).getTime()).toBe(
      new Date(opened.dispute_opened_at!).getTime(),
    );
    expect(await listExpired(client, restaurantA)).toHaveLength(0);
    expect(await markPurged(client, restaurantA, caseId, path)).toBe(false);
    const closedAgain = await setDispute(client, restaurantA, orderId, false);
    expect(closedAgain.result).toBe('existing');

    // Age the dispute close past 7 days → eligible again.
    await client.query(
      `UPDATE public.order_unreachable_reports
          SET dispute_closed_at = now() - interval '8 days'
        WHERE id = $1`,
      [caseId],
    );
    expect((await listExpired(client, restaurantA)).map((r) => r.case_id)).toContain(caseId);

    // Mark purged clears the path and stamps purged_at; repeat is a no-op.
    expect(await markPurged(client, restaurantA, caseId, path)).toBe(true);
    const purgedRow = await client.query(
      'SELECT evidence_object_path, evidence_purged_at FROM public.order_unreachable_reports WHERE id = $1',
      [caseId],
    );
    expect(purgedRow.rows[0].evidence_object_path).toBeNull();
    expect(purgedRow.rows[0].evidence_purged_at).toBeTruthy();
    expect(await markPurged(client, restaurantA, caseId, path)).toBe(false);
    expect((await listExpired(client, restaurantA)).map((r) => r.case_id)).not.toContain(caseId);

    // Reopening a closed dispute resets the clock again (fresh opened_at, no closed_at).
    await client.query(
      `UPDATE public.order_unreachable_reports
          SET dispute_opened_at = now() - interval '10 days'
        WHERE id = $1`,
      [caseId],
    );
    const reopened = await setDispute(client, restaurantA, orderId, true);
    expect(reopened.result).toBe('opened');
    expect(reopened.dispute_status).toBe('open');
    expect(new Date(reopened.dispute_opened_at!).getTime()).toBeGreaterThan(
      Date.now() - 60_000,
    );
    expect(reopened.dispute_closed_at).toBeNull();
  });

  it('dispute RPC is tenant-scoped and refuses closing when no dispute is open', async () => {
    const client = pg.client;
    const restaurantA = await seedRestaurant(client);
    const restaurantB = await seedRestaurant(client);
    const riderA = await seedRider(client, restaurantA);
    const riderB = await seedRider(client, restaurantB);
    const orderA = await seedOrder(client, { restaurantId: restaurantA, riderId: riderA });
    const caseA = await seedCase(client, { restaurantId: restaurantA, orderId: orderA, riderId: riderA });

    // Another tenant cannot touch order A's case.
    expect(await setDispute(client, restaurantB, orderA, true)).toMatchObject({
      result: 'refused',
      reason: 'not_found',
    });
    const untouched = await client.query(
      'SELECT dispute_status FROM public.order_unreachable_reports WHERE id = $1',
      [caseA],
    );
    expect(untouched.rows[0].dispute_status).toBe('none');

    // Closing when no dispute is open is refused.
    expect(await setDispute(client, restaurantA, orderA, false)).toMatchObject({
      result: 'refused',
      reason: 'dispute_not_open',
    });

    // Unknown order id at the right tenant.
    expect(await setDispute(client, restaurantB, randomUUID(), true)).toMatchObject({
      result: 'refused',
      reason: 'not_found',
    });
    void riderB;
  });
});
