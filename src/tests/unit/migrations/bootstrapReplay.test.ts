import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { startEmbeddedPostgres, replayAllMigrations } from './support/embeddedPg';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');

function readMigration(name: string): string {
  return readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
}

describe('HUNT-021 — fresh-DB bootstrap', () => {
  it('earliest stub creates every column it alters (status)', () => {
    const sql = readMigration('20260417205730_rider_phone_routing.sql');
    const createBlock = /CREATE TABLE[\s\S]*?\([\s\S]*?\);/i.exec(sql)?.[0] ?? '';
    expect(createBlock).toMatch(/status/i);
  });

  it('bootstrap migration creates the base tables before first ALTER', () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const bootstrap = names.find((n) => /bootstrap_base_tables/i.test(n));
    expect(bootstrap).toBeTruthy();
    // go4bite clone model: 00000000000000_baseline.sql always applies first;
    // bootstrap must be the first migration after it.
    const nonBaseline = names.filter((n) => !n.startsWith('00000000000000'));
    expect(nonBaseline.indexOf(bootstrap!)).toBe(0);
    const sql = readMigration(bootstrap!);
    for (const table of ['orders', 'menu_items', 'categories', 'customers', 'app_settings']) {
      expect(sql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${table}`, 'i'));
    }
  });

  it('from-zero replay of all migrations completes with 0 failures', async () => {
    const pg = await startEmbeddedPostgres({ prefix: 'parity-replay-test-' });
    const { client } = pg;
    const { Client } = await import('pg');
    const port = pg.port;
    try {
      const { applied, total } = await replayAllMigrations(client);
      expect(total).toBeGreaterThan(50);
      expect(applied).toBe(total);

      // P14: a table created after all migrations must be deny-by-default for
      // the public client roles. The old default ACL granted anon SELECT to
      // every future table, so this canary was world-readable without RLS.
      await client.query('CREATE TABLE public.vc_canary (id integer primary key, secret text)');
      await client.query("INSERT INTO public.vc_canary (id, secret) VALUES (1, 'pii')");
      await client.query('CREATE SEQUENCE public.vc_canary_seq');

      await client.query('SET ROLE anon');
      try {
        await expect(
          client.query('SELECT secret FROM public.vc_canary'),
        ).rejects.toThrow(/permission denied/i);
        await expect(
          client.query("SELECT nextval('public.vc_canary_seq')"),
        ).rejects.toThrow(/permission denied/i);
      } finally {
        await client.query('RESET ROLE');
      }

      const defaultAcl = await client.query<{ count: string }>(`
        SELECT count(*)::text AS count
          FROM pg_default_acl d
          JOIN pg_namespace n ON n.oid = d.defaclnamespace
         WHERE n.nspname = 'public'
           AND d.defaclobjtype IN ('r', 'S')
           AND EXISTS (
             SELECT 1
               FROM aclexplode(d.defaclacl) e
               JOIN pg_roles r ON r.oid = e.grantee
              WHERE r.rolname IN ('anon', 'authenticated')
           )
      `);
      expect(defaultAcl.rows[0]?.count).toBe('0');

      // V2.9 & V3.10 runtime SQL verification against replayed schema
      const tA = (
        await client.query<{ id: string }>(
          "SELECT public.provision_tenant('v-guard-a', 'Guard A', 24.79, 85.01) AS id",
        )
      ).rows[0].id;
      const tB = (
        await client.query<{ id: string }>(
          "SELECT public.provision_tenant('v-guard-b', 'Guard B', 24.80, 85.02) AS id",
        )
      ).rows[0].id;

      const riderId = (
        await client.query<{ id: string }>(
          "INSERT INTO public.riders (username, phone, password_hash, name, is_active, is_online) VALUES ('vguardrider', '9999900001', 'hash', 'Guard Rider', true, true) RETURNING id",
        )
      ).rows[0].id;

      // V3.10: order_items blocks UPDATE and direct DELETE while parent order exists,
      // but still allows ON DELETE CASCADE cleanup when parent order is deleted.
      const guardOrderId = (
        await client.query<{ id: string }>(
          `SELECT public.create_order_with_items(
             $1::jsonb,
             $2::jsonb,
             $3::uuid
           ) AS id`,
          [
            JSON.stringify({
              customer_name: 'Guard Test',
              customer_phone: '9000000001',
              delivery_address: '123 Guard Lane',
              items: [{ name: 'Item', price: 100, quantity: 1 }],
              total_amount: 100,
              payment_method: 'cod',
              payment_status: 'pending',
              order_status: 'confirmed',
              lat: 24.79,
              lng: 85.01,
              delivery_fee: 0,
              discount_amount: 0,
            }),
            JSON.stringify([{ menu_item_id: null, price_at_order: 100, quantity: 1 }]),
            tA,
          ],
        )
      ).rows[0].id;

      await expect(
        client.query('UPDATE public.order_items SET quantity = 5 WHERE order_id = $1', [guardOrderId]),
      ).rejects.toThrow(/cannot modify snapshotted order items/i);

      await expect(
        client.query('DELETE FROM public.order_items WHERE order_id = $1', [guardOrderId]),
      ).rejects.toThrow(/cannot delete snapshotted order items/i);

      await client.query('DELETE FROM public.orders WHERE id = $1', [guardOrderId]);
      const remItems = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.order_items WHERE order_id = $1',
        [guardOrderId],
      );
      expect(remItems.rows[0]?.count).toBe('0');

      // V2.9: join_batch and join_batch_held_pair reject cross-tenant pairs and stamp batches.restaurant_id
      const oA = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, lat, lng, distance_km, restaurant_id)
           VALUES ('A', '9000000011', 'Addr A', '[]'::jsonb, 100, 'cod', 'ready', $1, 24.80, 85.02, 1.5, $2) RETURNING id`,
          [riderId, tA],
        )
      ).rows[0].id;
      const oB = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, lat, lng, distance_km, restaurant_id)
           VALUES ('B', '9000000012', 'Addr B', '[]'::jsonb, 100, 'cod', 'ready', NULL, 24.805, 85.025, 2.0, $1) RETURNING id`,
          [tB],
        )
      ).rows[0].id;

      await expect(
        client.query(
          `SELECT public.join_batch(gen_random_uuid(), $1, $2, $3, '9999900001', $4::jsonb, 40, 40, 2.5, 10, 8, 18, 0, 'admin')`,
          [oA, oB, riderId, JSON.stringify([oA, oB])],
        ),
      ).rejects.toThrow(/different restaurants/i);

      const oBHeld = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, lat, lng, distance_km, restaurant_id)
           VALUES ('BH', '9000000013', 'Addr BH', '[]'::jsonb, 100, 'cod', 'ready', $1, 24.805, 85.025, 2.0, $2) RETURNING id`,
          [riderId, tB],
        )
      ).rows[0].id;

      await expect(
        client.query(
          `SELECT public.join_batch_held_pair(gen_random_uuid(), $1, $2, $3, '9999900001', $4::jsonb, 40, 40, 2.5, 10, 8, 18, 0, 'admin')`,
          [oA, oBHeld, riderId, JSON.stringify([oA, oBHeld])],
        ),
      ).rejects.toThrow(/different restaurants/i);

      const oASame = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders (customer_name, customer_phone, delivery_address, items, total_amount, payment_method, order_status, rider_id, lat, lng, distance_km, restaurant_id)
           VALUES ('BSame', '9000000014', 'Addr BSame', '[]'::jsonb, 100, 'cod', 'ready', NULL, 24.805, 85.025, 2.0, $1) RETURNING id`,
          [tA],
        )
      ).rows[0].id;
      const sameBatchId = '44444444-4444-4444-4444-444444444444';
      await client.query('UPDATE public.orders SET rider_id = NULL WHERE id = $1', [oBHeld]);

      // S2-10: same-tenant is not enough — the rider must be an ACTIVE member.
      await expect(
        client.query(
          `SELECT public.join_batch($1, $2, $3, $4, '9999900001', $5::jsonb, 40, 40, 2.5, 10, 8, 18, 0, 'admin')`,
          ['55555555-5555-4555-8555-555555555555', oA, oASame, riderId, JSON.stringify([oA, oASame])],
        ),
      ).rejects.toThrow(/not an active member/i);

      await client.query(
        `INSERT INTO public.rider_memberships (rider_id, restaurant_id, status)
         VALUES ($1, $2, 'active')`,
        [riderId, tA],
      );
      await client.query(
        `SELECT public.join_batch($1, $2, $3, $4, '9999900001', $5::jsonb, 40, 40, 2.5, 10, 8, 18, 0, 'admin')`,
        [sameBatchId, oA, oASame, riderId, JSON.stringify([oA, oASame])],
      );
      const batchRow = await client.query<{ restaurant_id: string }>(
        'SELECT restaurant_id FROM public.batches WHERE id = $1',
        [sameBatchId],
      );
      expect(batchRow.rows[0]?.restaurant_id).toBe(tA);

      // -------------------------------------------------------------------
      // S1-01: tenant-owned order graph.
      // -------------------------------------------------------------------
      const orderPayload = (overrides: Record<string, unknown>) => ({
        customer_name: 'S1 Guard',
        customer_phone: '9000001001',
        delivery_address: '1 Tenant Lane',
        items: [{ name: 'Item', price: 100, quantity: 1 }],
        total_amount: 100,
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'confirmed',
        lat: 24.79,
        lng: 85.01,
        delivery_fee: 0,
        discount_amount: 0,
        ...overrides,
      });
      const orderLines = JSON.stringify([{ menu_item_id: null, price_at_order: 100, quantity: 1 }]);
      const createOrderForTenant = (tenantId: string, overrides: Record<string, unknown> = {}) =>
        client.query<{ id: string }>(
          'SELECT public.create_order_with_items($1::jsonb, $2::jsonb, $3::uuid) AS id',
          [JSON.stringify(orderPayload(overrides)), orderLines, tenantId],
        );

      // Without a server tenant the RPC refuses, including the legacy 2-arg call.
      await expect(
        client.query('SELECT public.create_order_with_items($1::jsonb, $2::jsonb)', [
          JSON.stringify(orderPayload({})),
          orderLines,
        ]),
      ).rejects.toThrow(/p_restaurant_id is required/i);
      await expect(
        client.query('SELECT public.create_order_with_items($1::jsonb, $2::jsonb, NULL::uuid)', [
          JSON.stringify(orderPayload({})),
          orderLines,
        ]),
      ).rejects.toThrow(/p_restaurant_id is required/i);

      // A payload tenant that disagrees with the request tenant is refused.
      await expect(
        createOrderForTenant(tA, { restaurant_id: tB }),
      ).rejects.toThrow(/does not match request tenant/i);

      // Same idempotency key + same phone at two tenants -> one order each.
      const sharedKey = 's1-shared-idempotency-key';
      const sharedPhone = '9000001001';
      const orderA = (await createOrderForTenant(tA, { idempotency_key: sharedKey })).rows[0].id;
      const orderB = (await createOrderForTenant(tB, { idempotency_key: sharedKey })).rows[0].id;
      expect(orderA).not.toBe(orderB);

      const stamped = await client.query<{ id: string; restaurant_id: string }>(
        'SELECT id, restaurant_id FROM public.orders WHERE id = ANY($1::uuid[]) ORDER BY restaurant_id',
        [[orderA, orderB]],
      );
      expect(stamped.rows).toHaveLength(2);
      expect(stamped.rows.map((r) => r.restaurant_id).sort()).toEqual([tA, tB].sort());

      const itemsStamped = await client.query<{ order_id: string; restaurant_id: string }>(
        'SELECT order_id, restaurant_id FROM public.order_items WHERE order_id = ANY($1::uuid[]) ORDER BY restaurant_id',
        [[orderA, orderB]],
      );
      expect(itemsStamped.rows).toHaveLength(2);
      expect(itemsStamped.rows.map((r) => r.restaurant_id).sort()).toEqual([tA, tB].sort());

      // Replay inside A returns A's order; replay inside B returns B's order.
      const replayA = await createOrderForTenant(tA, { idempotency_key: sharedKey });
      expect(replayA.rows[0].id).toBe(orderA);
      const replayB = await createOrderForTenant(tB, { idempotency_key: sharedKey });
      expect(replayB.rows[0].id).toBe(orderB);

      // S1-02: online orders start without a capture time; the DB stamps
      // paid_at only when payment_status transitions to paid. The trigger is
      // the single server-side write path for callback, webhook and recovery.
      const pendingPaidAt = await client.query<{ paid_at: Date | null }>(
        'SELECT paid_at FROM public.orders WHERE id = $1',
        [orderA],
      );
      expect(pendingPaidAt.rows[0]?.paid_at).toBeNull();

      await client.query(
        "UPDATE public.orders SET payment_status = 'paid', order_status = 'confirmed' WHERE id = $1",
        [orderA],
      );
      const capturedPaidAt = await client.query<{ paid_at: Date | null }>(
        'SELECT paid_at FROM public.orders WHERE id = $1',
        [orderA],
      );
      expect(capturedPaidAt.rows[0]?.paid_at).not.toBeNull();

      // Tenant B's order is untouched by tenant A's capture.
      const otherTenantPaidAt = await client.query<{ paid_at: Date | null }>(
        'SELECT paid_at FROM public.orders WHERE id = $1',
        [orderB],
      );
      expect(otherTenantPaidAt.rows[0]?.paid_at).toBeNull();

      // Re-stating `paid` is idempotent: the original capture time is kept.
      await client.query("UPDATE public.orders SET payment_status = 'paid' WHERE id = $1", [
        orderA,
      ]);
      const restatedPaidAt = await client.query<{ paid_at: Date | null }>(
        'SELECT paid_at FROM public.orders WHERE id = $1',
        [orderA],
      );
      expect(restatedPaidAt.rows[0]?.paid_at?.getTime()).toBe(
        capturedPaidAt.rows[0]?.paid_at?.getTime(),
      );

      // Same phone at two tenants -> two customer rows, one per tenant.
      const customers = await client.query<{
        restaurant_id: string;
        total_orders: number;
      }>(
        'SELECT restaurant_id, total_orders FROM public.customers WHERE phone = $1 ORDER BY restaurant_id',
        [sharedPhone],
      );
      expect(customers.rows).toHaveLength(2);
      expect(customers.rows.map((r) => r.restaurant_id).sort()).toEqual([tA, tB].sort());

      // A second order at A for the same phone updates A's customer row only.
      await createOrderForTenant(tA, {
        customer_phone: sharedPhone,
        idempotency_key: 's1-second-key-at-a',
      });
      const afterSecond = await client.query<{
        restaurant_id: string;
        total_orders: number;
      }>(
        'SELECT restaurant_id, total_orders FROM public.customers WHERE phone = $1 ORDER BY restaurant_id',
        [sharedPhone],
      );
      expect(afterSecond.rows).toHaveLength(2);
      const ordersByTenant = new Map(
        afterSecond.rows.map((r) => [r.restaurant_id, Number(r.total_orders)]),
      );
      expect(ordersByTenant.get(tA)).toBe(2);
      expect(ordersByTenant.get(tB)).toBe(1);

      // Child rows cannot be stamped with a tenant that differs from the parent.
      await expect(
        client.query(
          `INSERT INTO public.order_items (order_id, restaurant_id, price_at_order, quantity)
           VALUES ($1, $2, 10, 1)`,
          [orderA, tB],
        ),
      ).rejects.toThrow(/order_items_order_restaurant_fkey|foreign key/i);

      // The global idempotency unique is gone; the per-tenant one still bites.
      await client.query(
        `INSERT INTO public.orders
           (customer_name, customer_phone, delivery_address, items, total_amount,
            payment_method, order_status, restaurant_id, idempotency_key)
         VALUES ('S1 direct', '9000001999', 'Addr', '[]'::jsonb, 10, 'cod', 'confirmed', $1, 's1-direct-key')`,
        [tA],
      );
      await expect(
        client.query(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount,
              payment_method, order_status, restaurant_id, idempotency_key)
           VALUES ('S1 direct dup', '9000001998', 'Addr', '[]'::jsonb, 10, 'cod', 'confirmed', $1, 's1-direct-key')`,
          [tA],
        ),
      ).rejects.toThrow(/duplicate key|unique/i);

      // S1-01 deliberately leaves NOT NULL to S6.
      const nullable = await client.query<{ is_nullable: string }>(
        `SELECT is_nullable FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'restaurant_id'`,
      );
      expect(nullable.rows[0]?.is_nullable).toBe('YES');

      // payments inherit the order tenant and cannot be stamped with another.
      await client.query(
        `INSERT INTO public.payments (order_id, restaurant_id, amount, method)
         VALUES ($1, $2, 10, 'cod')`,
        [orderB, tB],
      );
      await expect(
        client.query(
          `INSERT INTO public.payments (order_id, restaurant_id, amount, method)
           VALUES ($1, $2, 10, 'cod')`,
          [orderB, tA],
        ),
      ).rejects.toThrow(/payments_order_restaurant_fkey|foreign key/i);
      await client.query('DELETE FROM public.orders WHERE id = $1', [orderB]);
      const paymentsAfterDelete = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.payments WHERE order_id = $1',
        [orderB],
      );
      expect(paymentsAfterDelete.rows[0]?.count).toBe('0');

      // -------------------------------------------------------------------
      // S2-01: rider membership and join codes.
      // -------------------------------------------------------------------
      const membershipRiderA = (
        await client.query<{ id: string; token_version: number }>(
          "INSERT INTO public.riders (username, phone, password_hash, name, is_active, is_online) VALUES ('s2ridera', '9999900101', 'hash', 'S2 Rider A', true, false) RETURNING id, token_version",
        )
      ).rows[0];
      const membershipRiderB = (
        await client.query<{ id: string }>(
          "INSERT INTO public.riders (username, phone, password_hash, name, is_active, is_online) VALUES ('s2riderb', '9999900102', 'hash', 'S2 Rider B', true, false) RETURNING id",
        )
      ).rows[0].id;

      const hashFor = (label: string): string => label.padEnd(64, '0').slice(0, 64);
      const tenMinutesAhead = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const createJoinCode = (tenantId: string, hash: string, expiresAt = tenMinutesAhead) =>
        client.query('SELECT * FROM public.create_rider_join_code($1, $2, $3, $4)', [
          tenantId,
          hash,
          expiresAt,
          'test',
        ]);
      const redeemJoinCode = (tenantId: string, riderId: string, hash: string) =>
        client.query<{ outcome: string; membership_id: string | null; epoch: number | null }>(
          'SELECT * FROM public.redeem_rider_join_code($1, $2, $3)',
          [tenantId, riderId, hash],
        );
      const disconnectMembership = (tenantId: string, riderId: string) =>
        client.query<{ outcome: string; epoch: number | null }>(
          'SELECT * FROM public.disconnect_rider_membership($1, $2)',
          [tenantId, riderId],
        );

      // The plaintext code has no column to live in: only the hash is stored.
      const joinCodeColumns = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'rider_join_codes'
          ORDER BY column_name`,
      );
      expect(joinCodeColumns.rows.map((r) => r.column_name)).toEqual([
        'code_hash',
        'consumed_at',
        'created_at',
        'created_by',
        'expires_at',
        'id',
        'restaurant_id',
        'revoked_at',
      ]);

      // Generation keeps exactly one live code per tenant and revokes the old.
      await createJoinCode(tA, hashFor('a1'));
      await createJoinCode(tA, hashFor('a2'));
      const liveCodesA = await client.query<{ code_hash: string; count: string }>(
        `SELECT code_hash, count(*) OVER ()::text AS count
           FROM public.rider_join_codes
          WHERE restaurant_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL`,
        [tA],
      );
      expect(liveCodesA.rows).toHaveLength(1);
      expect(liveCodesA.rows[0]?.code_hash).toBe(hashFor('a2'));
      const revokedA1 = await client.query<{ revoked_at: Date | null }>(
        'SELECT revoked_at FROM public.rider_join_codes WHERE restaurant_id = $1 AND code_hash = $2',
        [tA, hashFor('a1')],
      );
      expect(revokedA1.rows[0]?.revoked_at).not.toBeNull();

      // A revoked code and another tenant's hash are both invalid.
      const staleA = await redeemJoinCode(tA, membershipRiderA.id, hashFor('a1'));
      expect(staleA.rows[0]?.outcome).toBe('invalid_code');

      await createJoinCode(tB, hashFor('b1'));
      const crossTenant = await redeemJoinCode(tA, membershipRiderA.id, hashFor('b1'));
      expect(crossTenant.rows[0]?.outcome).toBe('invalid_code');

      // Redeeming the live code joins immediately and consumes it.
      const joinedA = await redeemJoinCode(tA, membershipRiderA.id, hashFor('a2'));
      expect(joinedA.rows[0]?.outcome).toBe('joined');
      expect(joinedA.rows[0]?.epoch).toBe(1);
      const consumedA2 = await client.query<{ consumed_at: Date | null }>(
        'SELECT consumed_at FROM public.rider_join_codes WHERE restaurant_id = $1 AND code_hash = $2',
        [tA, hashFor('a2')],
      );
      expect(consumedA2.rows[0]?.consumed_at).not.toBeNull();

      const activeMembershipA = await client.query<{ status: string; restaurant_id: string }>(
        'SELECT status, restaurant_id FROM public.rider_memberships WHERE rider_id = $1',
        [membershipRiderA.id],
      );
      expect(activeMembershipA.rows).toEqual([{ status: 'active', restaurant_id: tA }]);

      // Re-redeeming while already a member is idempotent success.
      const alreadyMember = await redeemJoinCode(tA, membershipRiderA.id, hashFor('a2'));
      expect(alreadyMember.rows[0]?.outcome).toBe('already_member');

      // A rider active at A is refused at B with the stable outcome.
      await createJoinCode(tB, hashFor('b2'));
      const refusedB = await redeemJoinCode(tB, membershipRiderA.id, hashFor('b2'));
      expect(refusedB.rows[0]?.outcome).toBe('active_elsewhere');

      // The one-active partial index is the final guard, independent of the
      // pre-check: a direct second active row at B is rejected by the DB.
      await expect(
        client.query(
          `INSERT INTO public.rider_memberships (rider_id, restaurant_id, status)
           VALUES ($1, $2, 'active')`,
          [membershipRiderA.id, tB],
        ),
      ).rejects.toThrow(/duplicate key|unique/i);

      // Disconnect with no active order succeeds and bumps only the membership
      // epoch — the global rider identity is untouched.
      const disconnectedA = await disconnectMembership(tA, membershipRiderA.id);
      expect(disconnectedA.rows[0]?.outcome).toBe('disconnected');
      expect(disconnectedA.rows[0]?.epoch).toBe(2);
      const afterDisconnect = await client.query<{
        status: string;
        ended_at: Date | null;
        membership_epoch: number;
      }>(
        'SELECT status, ended_at, membership_epoch FROM public.rider_memberships WHERE rider_id = $1 AND restaurant_id = $2',
        [membershipRiderA.id, tA],
      );
      expect(afterDisconnect.rows[0]).toMatchObject({ status: 'disconnected', membership_epoch: 2 });
      expect(afterDisconnect.rows[0]?.ended_at).not.toBeNull();
      const riderTokenVersion = await client.query<{ token_version: number }>(
        'SELECT token_version FROM public.riders WHERE id = $1',
        [membershipRiderA.id],
      );
      expect(riderTokenVersion.rows[0]?.token_version).toBe(membershipRiderA.token_version);

      // Rejoining after disconnect works (and bumps the membership epoch).
      await createJoinCode(tA, hashFor('a3'));
      const rejoinedA = await redeemJoinCode(tA, membershipRiderA.id, hashFor('a3'));
      expect(rejoinedA.rows[0]?.outcome).toBe('joined');
      expect(rejoinedA.rows[0]?.epoch).toBe(3);

      // Disconnect is refused while the rider holds an active order there.
      await client.query(
        `INSERT INTO public.orders
           (customer_name, customer_phone, delivery_address, items, total_amount,
            payment_method, payment_status, order_status, rider_id, restaurant_id)
         VALUES ('S2 held', '9000002001', 'Addr', '[]'::jsonb, 100, 'cod', 'pending', 'ready', $1, $2)`,
        [membershipRiderA.id, tA],
      );
      const blockedDisconnect = await disconnectMembership(tA, membershipRiderA.id);
      expect(blockedDisconnect.rows[0]?.outcome).toBe('has_active_order');
      expect(blockedDisconnect.rows[0]?.epoch).toBe(3);
      const stillActive = await client.query<{ status: string }>(
        'SELECT status FROM public.rider_memberships WHERE rider_id = $1 AND restaurant_id = $2',
        [membershipRiderA.id, tA],
      );
      expect(stillActive.rows[0]?.status).toBe('active');

      // An active order at B does not block disconnecting from A.
      await client.query(
        `INSERT INTO public.orders
           (customer_name, customer_phone, delivery_address, items, total_amount,
            payment_method, payment_status, order_status, rider_id, restaurant_id)
         VALUES ('S2 other', '9000002002', 'Addr', '[]'::jsonb, 100, 'cod', 'pending', 'ready', $1, $2)`,
        [membershipRiderA.id, tB],
      );
      const stillBlocked = await disconnectMembership(tA, membershipRiderA.id);
      expect(stillBlocked.rows[0]?.outcome).toBe('has_active_order');

      // Completing the tenant's order unlocks disconnect; only the epoch moves.
      await client.query(
        "UPDATE public.orders SET order_status = 'delivered' WHERE restaurant_id = $1 AND rider_id = $2",
        [tA, membershipRiderA.id],
      );
      const unlockedDisconnect = await disconnectMembership(tA, membershipRiderA.id);
      expect(unlockedDisconnect.rows[0]?.outcome).toBe('disconnected');
      expect(unlockedDisconnect.rows[0]?.epoch).toBe(4);

      // An expired code cannot be redeemed.
      await client.query(
        'UPDATE public.rider_join_codes SET revoked_at = now() WHERE restaurant_id = $1 AND consumed_at IS NULL AND revoked_at IS NULL',
        [tB],
      );
      await client.query(
        `INSERT INTO public.rider_join_codes (restaurant_id, code_hash, expires_at)
         VALUES ($1, $2, now() - interval '1 minute')`,
        [tB, hashFor('b-expired')],
      );
      const expiredB = await redeemJoinCode(tB, membershipRiderB, hashFor('b-expired'));
      expect(expiredB.rows[0]?.outcome).toBe('invalid_code');

      // Rider B can then join B, and the one-live index still bites a second
      // live row for the same tenant.
      await createJoinCode(tB, hashFor('b3'));
      const joinedB = await redeemJoinCode(tB, membershipRiderB, hashFor('b3'));
      expect(joinedB.rows[0]?.outcome).toBe('joined');
      await createJoinCode(tB, hashFor('b4'));
      await expect(
        client.query(
          `INSERT INTO public.rider_join_codes (restaurant_id, code_hash, expires_at)
           VALUES ($1, $2, now() + interval '10 minutes')`,
          [tB, hashFor('b5')],
        ),
      ).rejects.toThrow(/duplicate key|unique/i);

      // -------------------------------------------------------------------
      // S3: customer-unreachable protocol RPCs execute against the schema.
      // -------------------------------------------------------------------
      const s3Rider = (
        await client.query<{ id: string }>(
          "INSERT INTO public.riders (username, phone, password_hash, name, is_active, is_online) VALUES ('s3rider', '9999900201', 'hash', 'S3 Rider', true, true) RETURNING id",
        )
      ).rows[0].id;
      await client.query(
        `INSERT INTO public.rider_memberships (rider_id, restaurant_id, status) VALUES ($1, $2, 'active')`,
        [s3Rider, tA],
      );
      const s3Order = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              discount_amount, payment_method, payment_status, order_status, rider_id,
              rider_earning, lat, lng, restaurant_id, pickup_otp_verified_at, delivery_code_required)
           VALUES ('S3', '9000003001', 'Addr', $1::jsonb, 550, 50, 0, 'online', 'paid',
                   'out_for_delivery', $2, 50, 24.79, 85.01, $3, now(), false)
           RETURNING id`,
          [JSON.stringify([{ name: 'Item', price: 500, quantity: 1 }]), s3Rider, tA],
        )
      ).rows[0].id;

      const call = await client.query<{ status: string; report_id: string }>(
        'SELECT status, report_id FROM public.record_customer_call($1,$2,$3,24.79,85.01,false)',
        [tA, s3Order, s3Rider],
      );
      expect(call.rows[0]?.status).toBe('ok');

      const reported = await client.query<{
        status: string;
        report_kind: string;
        cancel_due_at: Date | null;
      }>(
        "SELECT status, report_kind, cancel_due_at FROM public.open_unreachable_report($1,$2,$3,'unreachable',24.79,85.01)",
        [tA, s3Order, s3Rider],
      );
      expect(reported.rows[0]).toMatchObject({ status: 'ok', report_kind: 'unreachable' });
      expect(reported.rows[0]?.cancel_due_at).not.toBeNull();

      // A cross-tenant resolve is not found and writes nothing.
      const crossResolve = await client.query<{ outcome: string }>(
        `SELECT outcome FROM public.resolve_customer_unreachable(
           $1,$2,$3,'owner','cancelled','unreachable','x',300,200,now(),false,true)`,
        [tB, s3Order, s3Rider],
      );
      expect(crossResolve.rows[0]?.outcome).toBe('not_found');

      const resolved = await client.query<{
        outcome: string;
        refund_amount: string;
        rider_earning: string;
      }>(
        `SELECT outcome, refund_amount, rider_earning FROM public.resolve_customer_unreachable(
           $1,$2,$3,'system','cancelled','unreachable','customer_unreachable',300,200,now(),false,true)`,
        [tA, s3Order, s3Rider],
      );
      expect(resolved.rows[0]?.outcome).toBe('cancelled');
      expect(Number(resolved.rows[0]?.refund_amount)).toBe(300);
      expect(Number(resolved.rows[0]?.rider_earning)).toBe(50);

      const s3Cancelled = await client.query<{
        order_status: string;
        cancelled_by: string;
        cancellation_stage: number;
        cancellation_fee_amount: string;
        cancellation_refund_amount: string;
        rider_earning: string;
        payment_status: string;
      }>(
        `SELECT order_status, cancelled_by, cancellation_stage, cancellation_fee_amount,
                cancellation_refund_amount, rider_earning, payment_status
           FROM public.orders WHERE id = $1`,
        [s3Order],
      );
      expect(s3Cancelled.rows[0]).toMatchObject({
        order_status: 'cancelled',
        cancelled_by: 'customer_unreachable',
        cancellation_stage: 3,
        payment_status: 'requires_refund',
      });
      expect(Number(s3Cancelled.rows[0]?.cancellation_fee_amount)).toBe(200);
      expect(Number(s3Cancelled.rows[0]?.cancellation_refund_amount)).toBe(300);

      const s3Return = await client.query<{ status: string; clock_started_at: Date | null }>(
        'SELECT status, clock_started_at FROM public.order_returns WHERE order_id = $1',
        [s3Order],
      );
      expect(s3Return.rows[0]?.status).toBe('pending');
      expect(s3Return.rows[0]?.clock_started_at).not.toBeNull();

      const s3Report = await client.query<{ status: string; resolved_by: string }>(
        'SELECT status, resolved_by FROM public.order_unreachable_reports WHERE order_id = $1',
        [s3Order],
      );
      expect(s3Report.rows[0]).toMatchObject({ status: 'cancelled', resolved_by: 'system' });

      // COD unreachable sets the tenant prepaid flag and refunds nothing.
      await client.query(
        `UPDATE public.restaurant_settings_v2 SET cod_enabled = true WHERE restaurant_id = $1`,
        [tA],
      );
      const codOrder = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              payment_method, payment_status, order_status, rider_id, rider_earning, lat, lng,
              restaurant_id, pickup_otp_verified_at, delivery_code_required)
           VALUES ('S3 COD', '9000003002', 'Addr', '[]'::jsonb, 550, 50, 'cod', 'pending',
                   'out_for_delivery', $1, 50, 24.79, 85.01, $2, now(), false)
           RETURNING id`,
          [s3Rider, tA],
        )
      ).rows[0].id;
      await client.query(
        'SELECT public.record_customer_call($1,$2,$3,24.79,85.01,false)',
        [tA, codOrder, s3Rider],
      );
      await client.query(
        "SELECT public.open_unreachable_report($1,$2,$3,'unreachable',24.79,85.01)",
        [tA, codOrder, s3Rider],
      );
      const codResolved = await client.query<{ outcome: string }>(
        `SELECT outcome FROM public.resolve_customer_unreachable(
           $1,$2,$3,'system','cancelled','unreachable','customer_unreachable',300,200,now(),true,true)`,
        [tA, codOrder, s3Rider],
      );
      expect(codResolved.rows[0]?.outcome).toBe('cancelled');
      const codRow = await client.query<{
        cancellation_refund_amount: string;
        cancellation_fee_amount: string;
        payment_status: string;
      }>(
        'SELECT cancellation_refund_amount, cancellation_fee_amount, payment_status FROM public.orders WHERE id = $1',
        [codOrder],
      );
      expect(Number(codRow.rows[0]?.cancellation_refund_amount)).toBe(0);
      expect(Number(codRow.rows[0]?.cancellation_fee_amount)).toBe(0);
      expect(codRow.rows[0]?.payment_status).not.toBe('requires_refund');
      const flagged = await client.query<{ prepaid_only: boolean }>(
        'SELECT prepaid_only FROM public.customers WHERE restaurant_id = $1 AND phone = $2',
        [tA, '9000003002'],
      );
      expect(flagged.rows[0]?.prepaid_only).toBe(true);

      // Leave-at-door closes a prepaid order with proof; COD is refused.
      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, cod_enabled, leave_at_door_enabled)
         VALUES ($1, true, true)
         ON CONFLICT (restaurant_id) DO UPDATE
           SET cod_enabled = true, leave_at_door_enabled = true`,
        [tA],
      );
      const leaveOrder = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              payment_method, payment_status, order_status, rider_id, rider_earning, lat, lng,
              restaurant_id, pickup_otp_verified_at, delivery_code_required)
           VALUES ('S3 Leave', '9000003003', 'Addr', '[]'::jsonb, 550, 50, 'online', 'paid',
                   'out_for_delivery', $1, 50, 24.79, 85.01, $2, now(), false)
           RETURNING id`,
          [s3Rider, tA],
        )
      ).rows[0].id;
      await client.query(
        'SELECT public.deliver_order_leave_at_door($1,$2,$3,24.79,85.01)',
        [tA, leaveOrder, s3Rider],
      );
      const leaveRow = await client.query<{
        order_status: string;
        leave_at_door_lat: string;
        rider_earning: string;
      }>(
        'SELECT order_status, leave_at_door_lat, rider_earning FROM public.orders WHERE id = $1',
        [leaveOrder],
      );
      expect(leaveRow.rows[0]?.order_status).toBe('delivered');
      expect(Number(leaveRow.rows[0]?.leave_at_door_lat)).toBeCloseTo(24.79);
      expect(Number(leaveRow.rows[0]?.rider_earning)).toBe(50);

      const codLeaveOrder = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              payment_method, payment_status, order_status, rider_id, rider_earning, lat, lng,
              restaurant_id, pickup_otp_verified_at, delivery_code_required)
           VALUES ('S3 COD leave', '9000003004', 'Addr', '[]'::jsonb, 550, 50, 'cod', 'pending',
                   'out_for_delivery', $1, 50, 24.79, 85.01, $2, now(), false)
           RETURNING id`,
          [s3Rider, tA],
        )
      ).rows[0].id;
      await expect(
        client.query('SELECT public.deliver_order_leave_at_door($1,$2,$3,24.79,85.01)', [
          tA,
          codLeaveOrder,
          s3Rider,
        ]),
      ).rejects.toThrow(/prepaid only/i);

      // -------------------------------------------------------------------
      // S4-01 / M6: accounts, memberships, platform admins, and atomic
      // credential-free tenant provisioning.
      // -------------------------------------------------------------------
      const s4Provision = (
        slug: string,
        name: string,
        email: string,
        hash: string | null,
        settings: Record<string, unknown> = {},
        menu: unknown[] = [],
      ) =>
        client.query<{
          result: {
            restaurant_id: string;
            account_id: string;
            account_created: boolean;
          };
        }>(
          'SELECT public.provision_tenant($1,$2,$3,$4,$5::jsonb,$6::jsonb) AS result',
          [slug, name, email, hash, JSON.stringify(settings), JSON.stringify(menu)],
        );

      // Shape: the three M6 tables carry the specified columns.
      const s4Columns = await client.query<{ table_name: string; column_name: string }>(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name IN ('accounts', 'restaurant_members', 'platform_admins')`,
      );
      const s4ColumnSet = new Set(s4Columns.rows.map((r) => `${r.table_name}.${r.column_name}`));
      for (const required of [
        'accounts.id',
        'accounts.email',
        'accounts.password_hash',
        'accounts.token_version',
        'accounts.status',
        'restaurant_members.restaurant_id',
        'restaurant_members.account_id',
        'restaurant_members.role',
        'restaurant_members.status',
        'restaurant_members.token_version',
        'platform_admins.account_id',
        'platform_admins.token_version',
      ]) {
        expect(s4ColumnSet.has(required), `missing ${required}`).toBe(true);
      }

      // restaurant_members is primary-keyed by (restaurant_id, account_id).
      const s4MemberPk = await client.query<{ columns: string }>(
        `SELECT array_to_string(array_agg(a.attname ORDER BY k.ord), ',') AS columns
           FROM pg_constraint c
           JOIN unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
          WHERE c.conrelid = 'public.restaurant_members'::regclass
            AND c.contype = 'p'`,
      );
      expect(s4MemberPk.rows[0]?.columns).toBe('restaurant_id,account_id');

      // The provisioning signature accepts only slug/name/email/hash/settings/menu.
      const s4ProvisionArgs = await client.query<{ args: string }>(
        `SELECT pg_get_function_arguments(
           'public.provision_tenant(text,text,text,text,jsonb,jsonb)'::regprocedure
         ) AS args`,
      );
      expect(s4ProvisionArgs.rows[0]?.args).not.toMatch(/url|service_key|publishable|secret/i);
      expect(s4ProvisionArgs.rows[0]?.args.match(/,/g)).toHaveLength(5);

      // The legacy four-argument overload is still callable.
      const s4Legacy = await client.query<{ id: string }>(
        "SELECT public.provision_tenant('s4-legacy', 'S4 Legacy', 24.7, 85.0) AS id",
      );
      expect(s4Legacy.rows[0]?.id).toBeTruthy();
      const s4LegacyRow = await client.query<{ slug: string; name: string }>(
        'SELECT slug, name FROM public.restaurants WHERE id = $1',
        [s4Legacy.rows[0]?.id],
      );
      expect(s4LegacyRow.rows[0]).toEqual({ slug: 's4-legacy', name: 'S4 Legacy' });

      // Atomic creation: restaurant + settings + profile + payment placeholder
      // + owner account + owner membership + starter menu in one call.
      const s4Settings = {
        delivery_enabled: false,
        max_delivery_radius: 12,
        prep_time_minutes: 35,
        auto_reject_minutes: 9,
        min_order_amount: 250,
        open_time: '09:00',
        close_time: '23:30',
        rating_display_threshold: 4,
      };
      const s4Menu = [
        {
          name: 'S4 Starters',
          display_order: 2,
          items: [
            { name: 'S4 Corn', price: 120, is_veg: true, description: 'Crisp' },
            { name: 'S4 Chicken', price: 280, is_veg: false },
          ],
        },
        { name: 'S4 Drinks', items: [{ name: 'S4 Lime', price: 60, tags: ['cold'] }] },
      ];
      const s4a = (
        await s4Provision(
          's4-tenant-a',
          'S4 Tenant A',
          '  Owner@Example.Test ',
          'hash-a',
          s4Settings,
          s4Menu,
        )
      ).rows[0]?.result;
      expect(s4a?.account_created).toBe(true);
      expect(s4a?.restaurant_id).toBeTruthy();
      expect(s4a?.account_id).toBeTruthy();

      const s4aRestaurant = await client.query<{ name: string; slug: string }>(
        'SELECT name, slug FROM public.restaurants WHERE id = $1',
        [s4a?.restaurant_id],
      );
      expect(s4aRestaurant.rows[0]).toEqual({ name: 'S4 Tenant A', slug: 's4-tenant-a' });

      const s4aSettingsRow = await client.query<Record<string, unknown>>(
        `SELECT delivery_enabled, max_delivery_radius, prep_time_minutes,
                auto_reject_minutes, min_order_amount, open_time, close_time,
                rating_display_threshold
           FROM public.restaurant_settings_v2 WHERE restaurant_id = $1`,
        [s4a?.restaurant_id],
      );
      expect(Number(s4aSettingsRow.rows[0]?.max_delivery_radius)).toBe(12);
      expect(s4aSettingsRow.rows[0]?.delivery_enabled).toBe(false);
      expect(Number(s4aSettingsRow.rows[0]?.prep_time_minutes)).toBe(35);
      expect(Number(s4aSettingsRow.rows[0]?.auto_reject_minutes)).toBe(9);
      expect(Number(s4aSettingsRow.rows[0]?.min_order_amount)).toBe(250);
      expect(Number(s4aSettingsRow.rows[0]?.rating_display_threshold)).toBe(4);

      const s4aProfile = await client.query<{ name: string }>(
        'SELECT name FROM public.restaurant_profile WHERE restaurant_id = $1',
        [s4a?.restaurant_id],
      );
      expect(s4aProfile.rows[0]?.name).toBe('S4 Tenant A');
      const s4aPayment = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.restaurant_payment_settings WHERE restaurant_id = $1',
        [s4a?.restaurant_id],
      );
      expect(s4aPayment.rows[0]?.count).toBe('1');

      const s4aAccount = await client.query<{
        email: string;
        password_hash: string;
        status: string;
        token_version: number;
      }>(
        'SELECT email, password_hash, status, token_version FROM public.accounts WHERE id = $1',
        [s4a?.account_id],
      );
      expect(s4aAccount.rows[0]).toMatchObject({
        email: 'owner@example.test',
        password_hash: 'hash-a',
        status: 'active',
        token_version: 0,
      });

      const s4aMembers = await client.query<{
        role: string;
        status: string;
        token_version: number;
      }>(
        'SELECT role, status, token_version FROM public.restaurant_members WHERE restaurant_id = $1 AND account_id = $2',
        [s4a?.restaurant_id, s4a?.account_id],
      );
      expect(s4aMembers.rows).toEqual([{ role: 'owner', status: 'active', token_version: 0 }]);

      const s4aCategories = await client.query<{ name: string; display_order: number }>(
        'SELECT name, display_order FROM public.categories WHERE restaurant_id = $1 ORDER BY display_order',
        [s4a?.restaurant_id],
      );
      expect(s4aCategories.rows).toEqual([
        { name: 'S4 Drinks', display_order: 1 },
        { name: 'S4 Starters', display_order: 2 },
      ]);
      const s4aItems = await client.query<{
        name: string;
        price: string;
        is_veg: boolean;
      }>(
        'SELECT name, price, is_veg FROM public.menu_items WHERE restaurant_id = $1 ORDER BY name',
        [s4a?.restaurant_id],
      );
      expect(s4aItems.rows.map((r) => r.name)).toEqual(['S4 Chicken', 'S4 Corn', 'S4 Lime']);
      expect(s4aItems.rows.find((r) => r.name === 'S4 Chicken')?.is_veg).toBe(false);
      expect(Number(s4aItems.rows.find((r) => r.name === 'S4 Lime')?.price)).toBe(60);

      // Account reuse: the same normalized email at a second restaurant keeps
      // the original hash and reports account_created = false.
      const s4b = (
        await s4Provision('s4-tenant-b', 'S4 Tenant B', 'OWNER@example.test', 'hash-b')
      ).rows[0]?.result;
      expect(s4b?.account_created).toBe(false);
      expect(s4b?.account_id).toBe(s4a?.account_id);
      expect(s4b?.restaurant_id).not.toBe(s4a?.restaurant_id);

      const s4ReusedAccount = await client.query<{ password_hash: string }>(
        'SELECT password_hash FROM public.accounts WHERE id = $1',
        [s4a?.account_id],
      );
      expect(s4ReusedAccount.rows[0]?.password_hash).toBe('hash-a');

      const s4Memberships = await client.query<{ restaurant_id: string; role: string }>(
        'SELECT restaurant_id, role FROM public.restaurant_members WHERE account_id = $1 ORDER BY restaurant_id',
        [s4a?.account_id],
      );
      expect(s4Memberships.rows).toHaveLength(2);
      expect(s4Memberships.rows.every((r) => r.role === 'owner')).toBe(true);

      // The second tenant got its own settings row with defaults.
      const s4bSettings = await client.query<{ delivery_enabled: boolean; prep_time_minutes: number }>(
        'SELECT delivery_enabled, prep_time_minutes FROM public.restaurant_settings_v2 WHERE restaurant_id = $1',
        [s4b?.restaurant_id],
      );
      expect(s4bSettings.rows[0]).toMatchObject({ delivery_enabled: true, prep_time_minutes: 20 });

      // Duplicate slug fails and creates no account for the attempted owner.
      await expect(
        s4Provision('s4-tenant-a', 'S4 Duplicate', 'other-s4@example.test', 'hash-c'),
      ).rejects.toThrow(/already exists/i);
      const dupSlugCount = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM public.restaurants WHERE slug = 's4-tenant-a'",
      );
      expect(dupSlugCount.rows[0]?.count).toBe('1');
      const dupAccount = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM public.accounts WHERE lower(btrim(email)) = 'other-s4@example.test'",
      );
      expect(dupAccount.rows[0]?.count).toBe('0');

      // Atomicity: a bad menu item aborts the whole transaction, leaving no
      // restaurant, account, settings, profile, payment, category, or menu row.
      await expect(
        s4Provision('s4-rollback', 'S4 Rollback', 'rollback-s4@example.test', 'hash-r', {}, [
          { name: 'Rollback', items: [{ name: 'No Price' }] },
        ]),
      ).rejects.toThrow(/requires a price/i);
      const rollbackRestaurant = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM public.restaurants WHERE slug = 's4-rollback'",
      );
      expect(rollbackRestaurant.rows[0]?.count).toBe('0');
      const rollbackAccount = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM public.accounts WHERE lower(btrim(email)) = 'rollback-s4@example.test'",
      );
      expect(rollbackAccount.rows[0]?.count).toBe('0');

      // Status and role checks reject anything outside the contract.
      await expect(
        client.query("INSERT INTO public.accounts (email, password_hash, status) VALUES ('bad-status@example.test', 'h', 'pending')"),
      ).rejects.toThrow(/accounts_status_check/i);
      await expect(
        client.query(
          `INSERT INTO public.restaurant_members (restaurant_id, account_id, role)
           VALUES ($1, $2, 'admin')`,
          [s4a?.restaurant_id, s4a?.account_id],
        ),
      ).rejects.toThrow(/restaurant_members_role_check/i);

      // The normalized email unique index bites a duplicate account directly.
      await expect(
        client.query(
          "INSERT INTO public.accounts (email, password_hash) VALUES ('  OWNER@example.test  ', 'h')",
        ),
      ).rejects.toThrow(/duplicate key|unique/i);

      // The membership composite primary key refuses a duplicate row.
      await expect(
        client.query(
          `INSERT INTO public.restaurant_members (restaurant_id, account_id, role)
           VALUES ($1, $2, 'staff')`,
          [s4a?.restaurant_id, s4a?.account_id],
        ),
      ).rejects.toThrow(/duplicate key|unique/i);

      // Cascading foreign keys: deleting a restaurant removes its membership
      // and menu rows but keeps the shared account; deleting an account removes
      // its memberships and platform-admin row.
      await client.query('DELETE FROM public.restaurants WHERE id = $1', [s4b?.restaurant_id]);
      const membersAfterRestaurantDelete = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.restaurant_members WHERE restaurant_id = $1',
        [s4b?.restaurant_id],
      );
      expect(membersAfterRestaurantDelete.rows[0]?.count).toBe('0');
      const accountAfterRestaurantDelete = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.accounts WHERE id = $1',
        [s4a?.account_id],
      );
      expect(accountAfterRestaurantDelete.rows[0]?.count).toBe('1');

      const cascadeAccount = (
        await client.query<{ id: string }>(
          "INSERT INTO public.accounts (email, password_hash) VALUES ('cascade-s4@example.test', 'h') RETURNING id",
        )
      ).rows[0].id;
      await client.query('INSERT INTO public.platform_admins (account_id) VALUES ($1)', [
        cascadeAccount,
      ]);
      await client.query(
        `INSERT INTO public.restaurant_members (restaurant_id, account_id, role)
         VALUES ($1, $2, 'staff')`,
        [s4a?.restaurant_id, cascadeAccount],
      );
      await client.query('DELETE FROM public.accounts WHERE id = $1', [cascadeAccount]);
      const platformAfterAccountDelete = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.platform_admins WHERE account_id = $1',
        [cascadeAccount],
      );
      expect(platformAfterAccountDelete.rows[0]?.count).toBe('0');
      const membersAfterAccountDelete = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.restaurant_members WHERE account_id = $1',
        [cascadeAccount],
      );
      expect(membersAfterAccountDelete.rows[0]?.count).toBe('0');

      // Deny-all: anon and authenticated cannot read any M6 table; only
      // service_role holds a grant.
      for (const role of ['anon', 'authenticated']) {
        await client.query(`SET ROLE ${role}`);
        try {
          for (const table of ['accounts', 'restaurant_members', 'platform_admins']) {
            await expect(
              client.query(`SELECT * FROM public.${table} LIMIT 1`),
            ).rejects.toThrow(/permission denied/i);
          }
        } finally {
          await client.query('RESET ROLE');
        }
      }
      const s4TablePrivileges = await client.query<{ table_name: string; grantee: string }>(
        `SELECT table_name, grantee FROM information_schema.role_table_grants
          WHERE table_schema = 'public'
            AND table_name IN ('accounts', 'restaurant_members', 'platform_admins')
            AND grantee IN ('anon', 'authenticated')`,
      );
      expect(s4TablePrivileges.rows).toEqual([]);

      // -------------------------------------------------------------------
      // S4-09: the remaining M7 singleton RPCs are tenant-parameterized.
      // -------------------------------------------------------------------
      const s4Rider = (
        await client.query<{ id: string }>(
          "INSERT INTO public.riders (username, phone, password_hash, name, is_active, is_online) VALUES ('s4rider', '9999900401', 'hash', 'S4 Rider', true, true) RETURNING id",
        )
      ).rows[0].id;

      const insertActiveOrder = (tenantId: string, status = 'out_for_delivery') =>
        client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount,
              payment_method, payment_status, order_status, rider_id, restaurant_id,
              pickup_otp_verified_at)
           VALUES ('S4 cap', '9000004001', 'Addr', '[]'::jsonb, 100, 'cod', 'pending', $1, $2, $3, now())
           RETURNING id`,
          [status, s4Rider, tenantId],
        );

      // Two active orders at A fill A's cap; a third at A is rejected.
      const capA1 = (await insertActiveOrder(tA)).rows[0].id;
      const capA2 = (await insertActiveOrder(tA)).rows[0].id;
      await expect(insertActiveOrder(tA)).rejects.toThrow(
        /already has 2 active orders/i,
      );

      // The same rider is free to hold an active order at B: the cap is per
      // restaurant, not per global rider identity.
      const capB1 = (await insertActiveOrder(tB)).rows[0].id;
      expect(capB1).not.toBe(capA1);
      expect(capB1).not.toBe(capA2);

      const insertStaleRapidoOrder = (tenantId: string) =>
        client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount,
              payment_method, payment_status, order_status, rider_id, restaurant_id,
              rapido_booked_at, rider_started_at, pickup_otp_verified_at)
           VALUES ('S4 rapido', '9000004002', 'Addr', '[]'::jsonb, 100, 'cod', 'pending',
                   'out_for_delivery', NULL, $1, now(), now() - interval '3 hours',
                   now() - interval '3 hours')
           RETURNING id`,
          [tenantId],
        );

      const stuckA = (await insertStaleRapidoOrder(tA)).rows[0].id;
      const stuckB = (await insertStaleRapidoOrder(tB)).rows[0].id;

      // Tenant A's sweep closes only A's stuck order.
      const completedA = await client.query<{ count: number }>(
        'SELECT public.auto_complete_stuck_orders($1) AS count',
        [tA],
      );
      expect(Number(completedA.rows[0]?.count)).toBe(1);

      const stuckAfterA = await client.query<{ id: string; order_status: string }>(
        'SELECT id, order_status FROM public.orders WHERE id = ANY($1::uuid[]) ORDER BY id',
        [[stuckA, stuckB]],
      );
      const stuckStatus = new Map(stuckAfterA.rows.map((r) => [r.id, r.order_status]));
      expect(stuckStatus.get(stuckA)).toBe('delivered');
      expect(stuckStatus.get(stuckB)).toBe('out_for_delivery');

      // Tenant B's sweep closes B's order.
      const completedB = await client.query<{ count: number }>(
        'SELECT public.auto_complete_stuck_orders($1) AS count',
        [tB],
      );
      expect(Number(completedB.rows[0]?.count)).toBe(1);
      const stuckBAfter = await client.query<{ order_status: string }>(
        'SELECT order_status FROM public.orders WHERE id = $1',
        [stuckB],
      );
      expect(stuckBAfter.rows[0]?.order_status).toBe('delivered');

      // The zero-tenant overloads are gone, so no caller can run a global sweep.
      const sweepOverloads = await client.query<{ name: string; pronargs: number }>(
        `SELECT p.proname AS name, p.pronargs
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN ('auto_complete_stuck_orders', 'force_close_stale_returns')
          ORDER BY p.proname, p.pronargs`,
      );
      expect(
        sweepOverloads.rows.filter((r) => r.name === 'auto_complete_stuck_orders'),
      ).toEqual([{ name: 'auto_complete_stuck_orders', pronargs: 1 }]);
      expect(
        sweepOverloads.rows.filter((r) => r.name === 'force_close_stale_returns'),
      ).toEqual([{ name: 'force_close_stale_returns', pronargs: 2 }]);
      await expect(
        client.query('SELECT public.auto_complete_stuck_orders()'),
      ).rejects.toThrow(/does not exist/i);
      await expect(
        client.query('SELECT public.force_close_stale_returns(20)'),
      ).rejects.toThrow(/does not exist/i);

      // Per-tenant stale-return force-close. Only A's return is due.
      const insertCancelledOrder = (tenantId: string) =>
        client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount,
              payment_method, payment_status, order_status, rider_id, restaurant_id)
           VALUES ('S4 return', '9000004003', 'Addr', '[]'::jsonb, 100, 'cod', 'pending',
                   'cancelled', $1, $2)
           RETURNING id`,
          [s4Rider, tenantId],
        );
      const returnOrderA = (await insertCancelledOrder(tA)).rows[0].id;
      const returnOrderB = (await insertCancelledOrder(tB)).rows[0].id;

      const insertStaleReturn = (orderId: string, tenantId: string) =>
        client.query(
          `INSERT INTO public.order_returns
             (order_id, rider_id, status, return_leg_earning, restaurant_id, clock_started_at)
           VALUES ($1, $2, 'pending', 0, $3, now() - interval '3 hours')`,
          [orderId, s4Rider, tenantId],
        );
      await insertStaleReturn(returnOrderA, tA);
      await insertStaleReturn(returnOrderB, tB);

      const closedA = await client.query<{ count: number }>(
        'SELECT public.force_close_stale_returns($1, 20) AS count',
        [tA],
      );
      expect(Number(closedA.rows[0]?.count)).toBe(1);

      const returnsAfterA = await client.query<{ order_id: string; status: string }>(
        'SELECT order_id, status FROM public.order_returns WHERE order_id = ANY($1::uuid[])',
        [[returnOrderA, returnOrderB]],
      );
      const returnStatus = new Map(returnsAfterA.rows.map((r) => [r.order_id, r.status]));
      expect(returnStatus.get(returnOrderA)).toBe('force_closed');
      expect(returnStatus.get(returnOrderB)).toBe('pending');

      const closedB = await client.query<{ count: number }>(
        'SELECT public.force_close_stale_returns($1, 20) AS count',
        [tB],
      );
      expect(Number(closedB.rows[0]?.count)).toBe(1);
      const returnBAfter = await client.query<{ status: string }>(
        'SELECT status FROM public.order_returns WHERE order_id = $1',
        [returnOrderB],
      );
      expect(returnBAfter.rows[0]?.status).toBe('force_closed');

      // D1: Invoice serials are isolated by tenant and Indian financial year.
      const invoiceOrder = async (tenantId: string, status = 'confirmed') => (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount,
              payment_method, payment_status, order_status, restaurant_id)
           VALUES ('Invoice Test', '9000000137', 'Invoice Lane', '[]'::jsonb, 100,
                   'cod', 'pending', $2, $1)
           RETURNING id`,
          [tenantId, status],
        )
      ).rows[0].id;

      const invoiceA = await invoiceOrder(tA);
      const invoiceB = await invoiceOrder(tB);
      const cancelledInvoice = await invoiceOrder(tA, 'cancelled');
      const allocateSql = 'SELECT * FROM public.allocate_order_invoice_number($1, $2)';

      for (const role of ['anon', 'authenticated']) {
        await client.query(`SET ROLE ${role}`);
        try {
          await expect(client.query(allocateSql, [tA, invoiceA])).rejects.toThrow(/permission denied/i);
          await expect(client.query('SELECT * FROM public.invoice_fy_counters')).rejects.toThrow(/permission denied/i);
        } finally {
          await client.query('RESET ROLE');
        }
      }

      await client.query('SET ROLE service_role');
      try {
        await expect(client.query(allocateSql, [tA, invoiceB])).rejects.toThrow(/order not found/i);
        await expect(client.query(allocateSql, [tA, cancelledInvoice])).rejects.toThrow(/cancelled/i);
      } finally {
        await client.query('RESET ROLE');
      }

      // Freeze now() in the disposable replay database so the allocator itself
      // runs across midnight IST while UTC is still March 31.
      await client.query(`
        CREATE SCHEMA invoice_test_clock;
        CREATE FUNCTION invoice_test_clock.now() RETURNS timestamptz LANGUAGE sql STABLE
          AS $$ SELECT current_setting('invoice_test.now')::timestamptz $$;
        ALTER FUNCTION public.allocate_order_invoice_number(uuid, uuid)
          SET search_path = invoice_test_clock, public, pg_catalog, pg_temp;
      `);
      const concurrent = new Client({ host: '127.0.0.1', port, user: 'postgres', password: 'postgres', database: 'postgres' });
      await concurrent.connect();
      try {
        const setInvoiceTime = (connection: InstanceType<typeof Client>, time: string) =>
          connection.query("SELECT set_config('invoice_test.now', $1, false)", [time]);
        await setInvoiceTime(client, '2027-03-31T18:29:59Z');
        await setInvoiceTime(concurrent, '2027-03-31T18:29:59Z');

        const issued = { invoice_number: 'INV/26-27/0001', invoice_fy: '26-27' };
        const first = await Promise.all([
          client.query(allocateSql, [tA, invoiceA]),
          concurrent.query(allocateSql, [tA, invoiceA]),
        ]);
        expect(first.map((result) => result.rows[0])).toEqual([issued, issued]);
        expect((await client.query(allocateSql, [tB, invoiceB])).rows).toEqual([issued]);

        const invoiceA2 = await invoiceOrder(tA);
        const invoiceA3 = await invoiceOrder(tA);
        const distinct = await Promise.all([
          client.query(allocateSql, [tA, invoiceA2]),
          concurrent.query(allocateSql, [tA, invoiceA3]),
        ]);
        expect(distinct.map((result) => result.rows[0].invoice_number).sort())
          .toEqual(['INV/26-27/0002', 'INV/26-27/0003']);

        await setInvoiceTime(client, '2027-03-31T18:30:00Z');
        const aprilInvoice = await invoiceOrder(tA);
        expect((await client.query(allocateSql, [tA, aprilInvoice])).rows).toEqual([
          { invoice_number: 'INV/27-28/0001', invoice_fy: '27-28' },
        ]);
        expect((await client.query(allocateSql, [tA, invoiceA])).rows).toEqual([issued]);
        const original = await client.query(
          'SELECT invoice_issued_at FROM public.orders WHERE id = $1',
          [invoiceA],
        );
        expect(original.rows[0].invoice_issued_at.toISOString()).toBe('2027-03-31T18:29:59.000Z');

        await client.query(
          "UPDATE public.invoice_fy_counters SET last_serial = 9999 WHERE restaurant_id = $1 AND invoice_fy = '27-28'",
          [tA],
        );
        expect((await client.query(allocateSql, [tA, await invoiceOrder(tA)])).rows).toEqual([
          { invoice_number: 'INV/27-28/10000', invoice_fy: '27-28' },
        ]);
      } finally {
        await concurrent.end();
        await client.query(`
          ALTER FUNCTION public.allocate_order_invoice_number(uuid, uuid) SET search_path = public, pg_temp;
          DROP SCHEMA invoice_test_clock CASCADE;
        `);
      }

      // The legacy settlement increment is documented as legacy-only.
      const settlementDescription = await client.query<{ description: string | null }>(
        `SELECT obj_description(p.oid, 'pg_proc') AS description
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = 'increment_rider_settlement'
            AND p.pronargs = 2`,
      );
      expect(settlementDescription.rows[0]?.description).toMatch(/LEGACY-ONLY/i);

      // -------------------------------------------------------------------
      // #148 (B1): Tenant rider base pay split, frozen at placement
      // -------------------------------------------------------------------
      // 1. restaurant_settings_v2.rider_base_rate_per_km exists, defaults 12,
      //    enforces CHECK (1..1000), and backfilled from delivery_rate_per_km.
      const settingsCols = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'restaurant_settings_v2'
            AND column_name = 'rider_base_rate_per_km'`,
      );
      expect(settingsCols.rows).toHaveLength(1);

      const settlementCols = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'rider_settlements'
            AND column_name IN ('delivered_base_pay', 'delivered_return_pay', 'delivered_peak_pay')`,
      );
      expect(settlementCols.rows.map((r) => r.column_name).sort()).toEqual([
        'delivered_base_pay',
        'delivered_peak_pay',
        'delivered_return_pay',
      ]);

      await expect(
        client.query(
          `UPDATE public.restaurant_settings_v2 SET rider_base_rate_per_km = 0 WHERE restaurant_id = $1`,
          [tA],
        ),
      ).rejects.toThrow(/check/i);
      await expect(
        client.query(
          `UPDATE public.restaurant_settings_v2 SET rider_base_rate_per_km = 1001 WHERE restaurant_id = $1`,
          [tA],
        ),
      ).rejects.toThrow(/check/i);

      // 2. create_order_with_items persists rider_earning and rider_base_pay independently of delivery_fee.
      const b1OrderId = (
        await client.query<{ id: string }>(
          'SELECT public.create_order_with_items($1::jsonb, $2::jsonb, $3::uuid) AS id',
          [
            JSON.stringify({
              customer_name: 'B1 Customer',
              customer_phone: '9000004001',
              delivery_address: 'B1 Lane',
              items: [{ name: 'Idli', price: 100, quantity: 1 }],
              total_amount: 148,
              delivery_fee: 48,
              rider_earning: 36,
              rider_base_pay: 36,
              payment_method: 'online',
              payment_status: 'paid',
              order_status: 'created',
              lat: 24.79,
              lng: 85.01,
              distance_km: 3,
            }),
            JSON.stringify([{ price_at_order: 100, quantity: 1 }]),
            tA,
          ],
        )
      ).rows[0].id;

      const b1Created = await client.query<{
        delivery_fee: string;
        rider_earning: string;
        rider_base_pay: string;
      }>(
        'SELECT delivery_fee, rider_earning, rider_base_pay FROM public.orders WHERE id = $1',
        [b1OrderId],
      );
      expect(Number(b1Created.rows[0].delivery_fee)).toBe(48);
      expect(Number(b1Created.rows[0].rider_earning)).toBe(36);
      expect(Number(b1Created.rows[0].rider_base_pay)).toBe(36);

      // 3. deliver_order prefers frozen rider_earning (36) over delivery_fee (48).
      const b1Rider = (
        await client.query<{ id: string }>(
          "INSERT INTO public.riders (username, phone, password_hash, name, is_active, is_online, total_earnings) VALUES ('b1rider881', '9999900881', 'hash', 'B1 Rider', true, true, 0) RETURNING id",
        )
      ).rows[0].id;
      await client.query(
        `INSERT INTO public.rider_memberships (rider_id, restaurant_id, status) VALUES ($1, $2, 'active')`,
        [b1Rider, tA],
      );
      await client.query(
        `UPDATE public.riders
            SET current_location = '{"lat": 24.79, "lng": 85.01}'::jsonb, location_updated_at = now()
          WHERE id = $1`,
        [b1Rider],
      );
      await client.query(
        `UPDATE public.orders
            SET rider_id = $2, order_status = 'out_for_delivery', pickup_otp_verified_at = now(), delivery_code_required = false
          WHERE id = $1`,
        [b1OrderId, b1Rider],
      );
      await client.query(
        'SELECT public.deliver_order($1::uuid, $2::uuid, $3::uuid, NULL::text, NULL::text)',
        [tA, b1OrderId, b1Rider],
      );

      const riderAfterDeliver = await client.query<{ total_earnings: string }>(
        'SELECT total_earnings FROM public.riders WHERE id = $1',
        [b1Rider],
      );
      expect(Number(riderAfterDeliver.rows[0].total_earnings)).toBe(36);

      // 4. deliver_order_leave_at_door prefers frozen rider_earning (30) over delivery_fee (55).
      const b1LeaveOrderId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              payment_method, payment_status, order_status, rider_id, rider_earning, rider_base_pay,
              lat, lng, restaurant_id, pickup_otp_verified_at, delivery_code_required)
           VALUES ('B1 Leave', '9000004002', 'Addr', '[]'::jsonb, 555, 55, 'online', 'paid',
                   'out_for_delivery', $1, 30, 30, 24.79, 85.01, $2, now(), false)
           RETURNING id`,
          [b1Rider, tA],
        )
      ).rows[0].id;
      await client.query('SELECT public.deliver_order_leave_at_door($1, $2, $3, 24.79, 85.01)', [
        tA,
        b1LeaveOrderId,
        b1Rider,
      ]);
      const riderAfterLeave = await client.query<{ total_earnings: string }>(
        'SELECT total_earnings FROM public.riders WHERE id = $1',
        [b1Rider],
      );
      expect(Number(riderAfterLeave.rows[0].total_earnings)).toBe(66);

      // 5. resolve_customer_unreachable prefers rider_base_pay (28) over delivery_fee (60).
      const b1UnreachOrderId = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              payment_method, payment_status, order_status, rider_id, rider_earning, rider_base_pay,
              lat, lng, restaurant_id, pickup_otp_verified_at, delivery_code_required)
           VALUES ('B1 Unreach', '9000004003', 'Addr', '[]'::jsonb, 560, 60, 'online', 'paid',
                   'out_for_delivery', $1, 28, 28, 24.79, 85.01, $2, now(), false)
           RETURNING id`,
          [b1Rider, tA],
        )
      ).rows[0].id;
      const b1UnreachRes = await client.query<{ outcome: string; rider_earning: string }>(
        `SELECT outcome, rider_earning FROM public.resolve_customer_unreachable(
           $1, $2, $3, 'owner', 'owner_resolved', 'unreachable', 'no answer', 560, 0, now(), false, false
         )`,
        [tA, b1UnreachOrderId, b1Rider],
      );
      expect(b1UnreachRes.rows[0]?.outcome).toBe('cancelled');
      expect(Number(b1UnreachRes.rows[0]?.rider_earning)).toBe(28);
      const b1UnreachRow = await client.query<{ rider_earning: string }>(
        'SELECT rider_earning FROM public.orders WHERE id = $1',
        [b1UnreachOrderId],
      );
      expect(Number(b1UnreachRow.rows[0]?.rider_earning)).toBe(28);

      // -------------------------------------------------------------------
      // #149 (B2): Weekly settlement component snapshots via 12-arg RPC
      // -------------------------------------------------------------------
      // 1. Only the 12-arg settle_rider_week is callable; the 9-arg signature is dropped
      //    and any legacy 8-arg signature remains revoked from all roles.
      const settleProcs = await client.query<{ pronargs: number }>(
        `SELECT p.pronargs
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname = 'settle_rider_week'
          ORDER BY p.pronargs`,
      );
      expect(settleProcs.rows.map((r) => Number(r.pronargs))).toEqual([8, 12]);

      for (const role of ['anon', 'authenticated', 'service_role']) {
        const legacyPriv = await client.query<{ allowed: boolean }>(
          `SELECT has_function_privilege($1, 'public.settle_rider_week(uuid, date, date, integer, numeric, numeric, numeric, text)', 'EXECUTE') AS allowed`,
          [role],
        );
        expect(legacyPriv.rows[0]?.allowed).toBe(false);
      }

      const settleSql =
        'SELECT public.settle_rider_week($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) AS delta';

      // 2. anon and authenticated are revoked; service_role can execute.
      for (const role of ['anon', 'authenticated']) {
        await client.query(`SET ROLE ${role}`);
        try {
          await expect(
            client.query(settleSql, [
              tA,
              b1Rider,
              '2026-12-21',
              '2026-12-27',
              1,
              36,
              0,
              36,
              'unauth',
              36,
              0,
              0,
            ]),
          ).rejects.toThrow(/permission denied/i);
        } finally {
          await client.query('RESET ROLE');
        }
      }

      // 3. service_role persists delivered_base_pay, delivered_return_pay, delivered_peak_pay
      //    and clamps negative component params to 0 while allowing negative total_amount.
      await client.query('SET ROLE service_role');
      try {
        const firstDelta = await client.query<{ delta: string }>(settleSql, [
          tA,
          b1Rider,
          '2026-12-21',
          '2026-12-27',
          2,
          66,
          0,
          66,
          'week 1',
          66,
          0,
          0,
        ]);
        expect(Number(firstDelta.rows[0]?.delta)).toBe(66);
      } finally {
        await client.query('RESET ROLE');
      }

      const settledRowA = await client.query<{
        delivered_base_pay: string | null;
        delivered_return_pay: string | null;
        delivered_peak_pay: string | null;
        total_amount: string;
      }>(
        `SELECT delivered_base_pay, delivered_return_pay, delivered_peak_pay, total_amount
           FROM public.rider_settlements
          WHERE restaurant_id = $1 AND rider_id = $2 AND week_start = '2026-12-21'`,
        [tA, b1Rider],
      );
      expect(Number(settledRowA.rows[0]?.delivered_base_pay)).toBe(66);
      expect(Number(settledRowA.rows[0]?.delivered_return_pay)).toBe(0);
      expect(Number(settledRowA.rows[0]?.delivered_peak_pay)).toBe(0);
      expect(Number(settledRowA.rows[0]?.total_amount)).toBe(66);

      // 4. Re-settling the same (tenant, rider, week_start) updates snapshots & applies cash delta only,
      //    clamping negative component arguments to 0; negative net carries as debt instead of cash.
      await client.query('SET ROLE service_role');
      try {
        const secondDelta = await client.query<{ delta: string }>(settleSql, [
          tA,
          b1Rider,
          '2026-12-21',
          '2026-12-27',
          3,
          -10,
          0,
          -10,
          'week 1 penalty',
          80,
          -5,
          null,
        ]);
        expect(Number(secondDelta.rows[0]?.delta)).toBe(-66);
      } finally {
        await client.query('RESET ROLE');
      }

      const updatedRowA = await client.query<{
        delivered_base_pay: string | null;
        delivered_return_pay: string | null;
        delivered_peak_pay: string | null;
        total_amount: string;
      }>(
        `SELECT delivered_base_pay, delivered_return_pay, delivered_peak_pay, total_amount
           FROM public.rider_settlements
          WHERE restaurant_id = $1 AND rider_id = $2 AND week_start = '2026-12-21'`,
        [tA, b1Rider],
      );
      expect(Number(updatedRowA.rows[0]?.delivered_base_pay)).toBe(80);
      expect(Number(updatedRowA.rows[0]?.delivered_return_pay)).toBe(0);
      expect(Number(updatedRowA.rows[0]?.delivered_peak_pay)).toBe(0);
      expect(Number(updatedRowA.rows[0]?.total_amount)).toBe(0); // cash paid never negative; penalty/debt carry-forward covered in penaltyCarryForward.test.ts

      // 5. Same rider+week at tenant B stays isolated and credits riders.total_settled cleanly.
      await client.query('SET ROLE service_role');
      try {
        const deltaB = await client.query<{ delta: string }>(settleSql, [
          tB,
          b1Rider,
          '2026-12-21',
          '2026-12-27',
          1,
          50,
          0,
          50,
          'tenant b',
          30,
          10,
          10,
        ]);
        expect(Number(deltaB.rows[0]?.delta)).toBe(50);
      } finally {
        await client.query('RESET ROLE');
      }

      const riderSettledTotal = await client.query<{ total_settled: string }>(
        'SELECT total_settled FROM public.riders WHERE id = $1',
        [b1Rider],
      );
      expect(Number(riderSettledTotal.rows[0]?.total_settled)).toBe(50); // 66 cash - 66 cash + 50 cash; penalty carried as debt

      // 6. Legacy settlement rows with NULL components stay NULL (no historical backfill).
      await client.query(
        `INSERT INTO public.rider_settlements
           (restaurant_id, rider_id, week_start, week_end, total_deliveries, total_earnings, total_bonus, total_amount)
         VALUES ($1, $2, '2026-11-30', '2026-12-06', 2, 100, 0, 100)`,
        [tA, b1Rider],
      );
      const legacySettlement = await client.query<{
        delivered_base_pay: string | null;
        delivered_return_pay: string | null;
        delivered_peak_pay: string | null;
      }>(
        `SELECT delivered_base_pay, delivered_return_pay, delivered_peak_pay
           FROM public.rider_settlements
          WHERE restaurant_id = $1 AND rider_id = $2 AND week_start = '2026-11-30'`,
        [tA, b1Rider],
      );
      expect(legacySettlement.rows[0]?.delivered_base_pay).toBeNull();
      expect(legacySettlement.rows[0]?.delivered_return_pay).toBeNull();
      expect(legacySettlement.rows[0]?.delivered_peak_pay).toBeNull();

      // -------------------------------------------------------------------
      // #150 (B3): Return pay + peak pay schema, freeze, unreachable, batch
      // -------------------------------------------------------------------
      // 1. restaurant_settings_v2 defaults and CHECK constraints
      const b3Defaults = await client.query<{
        return_pay_enabled: boolean;
        return_pay_per_km: number;
        peak_pay_enabled: boolean;
        peak_pay_start: string | null;
        peak_pay_end: string | null;
        peak_pay_amount: number;
      }>(
        `SELECT return_pay_enabled, return_pay_per_km, peak_pay_enabled,
                peak_pay_start, peak_pay_end, peak_pay_amount
           FROM public.restaurant_settings_v2
          WHERE restaurant_id = $1`,
        [tA],
      );
      expect(b3Defaults.rows[0]).toEqual({
        return_pay_enabled: false,
        return_pay_per_km: 3,
        peak_pay_enabled: false,
        peak_pay_start: null,
        peak_pay_end: null,
        peak_pay_amount: 0,
      });

      await expect(
        client.query(
          `UPDATE public.restaurant_settings_v2 SET return_pay_per_km = 0 WHERE restaurant_id = $1`,
          [tA],
        ),
      ).rejects.toThrow(/check/i);
      await expect(
        client.query(
          `UPDATE public.restaurant_settings_v2 SET return_pay_per_km = 1001 WHERE restaurant_id = $1`,
          [tA],
        ),
      ).rejects.toThrow(/check/i);
      // Disabled peak pay cannot keep non-zero amount
      await expect(
        client.query(
          `UPDATE public.restaurant_settings_v2 SET peak_pay_enabled = false, peak_pay_amount = 20 WHERE restaurant_id = $1`,
          [tA],
        ),
      ).rejects.toThrow(/check/i);
      // Enabled peak pay requires amount >= 1 and valid start < end
      await expect(
        client.query(
          `UPDATE public.restaurant_settings_v2
              SET peak_pay_enabled = true, peak_pay_amount = 0, peak_pay_start = '19:00', peak_pay_end = '22:00'
            WHERE restaurant_id = $1`,
          [tA],
        ),
      ).rejects.toThrow(/check/i);
      await expect(
        client.query(
          `UPDATE public.restaurant_settings_v2
              SET peak_pay_enabled = true, peak_pay_amount = 20, peak_pay_start = '22:00', peak_pay_end = '19:00'
            WHERE restaurant_id = $1`,
          [tA],
        ),
      ).rejects.toThrow(/check/i);
      // Valid enabled peak pay succeeds, and toggling off with preserved window + 0 amount succeeds
      await client.query(
        `UPDATE public.restaurant_settings_v2
            SET peak_pay_enabled = true, peak_pay_amount = 20, peak_pay_start = '19:00', peak_pay_end = '22:00'
          WHERE restaurant_id = $1`,
        [tA],
      );
      await client.query(
        `UPDATE public.restaurant_settings_v2
            SET peak_pay_enabled = false, peak_pay_amount = 0
          WHERE restaurant_id = $1`,
        [tA],
      );

      // 2. create_order_with_items persists rider_return_pay and rider_peak_pay
      const b3OrderId = (
        await client.query<{ id: string }>(
          'SELECT public.create_order_with_items($1::jsonb, $2::jsonb, $3::uuid) AS id',
          [
            JSON.stringify({
              customer_name: 'B3 Customer',
              customer_phone: '9000005001',
              delivery_address: 'B3 Lane',
              items: [{ name: 'Idli', price: 100, quantity: 1 }],
              total_amount: 148,
              delivery_fee: 48,
              rider_earning: 58,
              rider_base_pay: 36,
              rider_return_pay: 12,
              rider_peak_pay: 10,
              payment_method: 'online',
              payment_status: 'paid',
              order_status: 'created',
              lat: 24.79,
              lng: 85.01,
              distance_km: 3,
            }),
            JSON.stringify([{ price_at_order: 100, quantity: 1 }]),
            tA,
          ],
        )
      ).rows[0].id;

      const b3Created = await client.query<{
        rider_earning: string;
        rider_base_pay: string;
        rider_return_pay: string | null;
        rider_peak_pay: string | null;
      }>(
        'SELECT rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay FROM public.orders WHERE id = $1',
        [b3OrderId],
      );
      expect(Number(b3Created.rows[0].rider_earning)).toBe(58);
      expect(Number(b3Created.rows[0].rider_base_pay)).toBe(36);
      expect(Number(b3Created.rows[0].rider_return_pay)).toBe(12);
      expect(Number(b3Created.rows[0].rider_peak_pay)).toBe(10);

      // 3. resolve_customer_unreachable zeroes rider_return_pay and rider_peak_pay while keeping rider_base_pay
      await client.query(
        `UPDATE public.orders
            SET rider_id = $2, order_status = 'out_for_delivery', pickup_otp_verified_at = now(), delivery_code_required = false
          WHERE id = $1`,
        [b3OrderId, b1Rider],
      );
      const b3UnreachRes = await client.query<{ outcome: string; rider_earning: string }>(
        `SELECT outcome, rider_earning FROM public.resolve_customer_unreachable(
           $1, $2, $3, 'owner', 'owner_resolved', 'unreachable', 'no answer', 148, 0, now(), false, false
         )`,
        [tA, b3OrderId, b1Rider],
      );
      expect(b3UnreachRes.rows[0]?.outcome).toBe('cancelled');
      expect(Number(b3UnreachRes.rows[0]?.rider_earning)).toBe(36);
      const b3AfterUnreach = await client.query<{
        rider_earning: string;
        rider_base_pay: string;
        rider_return_pay: string;
        rider_peak_pay: string;
      }>(
        'SELECT rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay FROM public.orders WHERE id = $1',
        [b3OrderId],
      );
      expect(Number(b3AfterUnreach.rows[0].rider_earning)).toBe(36);
      expect(Number(b3AfterUnreach.rows[0].rider_base_pay)).toBe(36);
      expect(Number(b3AfterUnreach.rows[0].rider_return_pay)).toBe(0);
      expect(Number(b3AfterUnreach.rows[0].rider_peak_pay)).toBe(0);

      // 4. join_batch & join_batch_held_pair only exist with 18 args (14-arg dropped),
      //    are restricted to service_role, update base/return pay, and preserve rider_peak_pay.
      const batchProcs = await client.query<{ proname: string; pronargs: number }>(
        `SELECT p.proname, p.pronargs
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname IN ('join_batch', 'join_batch_held_pair')
          ORDER BY p.proname, p.pronargs`,
      );
      expect(batchProcs.rows.map((r) => [r.proname, Number(r.pronargs)])).toEqual([
        ['join_batch', 18],
        ['join_batch_held_pair', 18],
      ]);

      const b3StopA = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              payment_method, payment_status, order_status, rider_id,
              rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay,
              lat, lng, distance_km, restaurant_id)
           VALUES ('Stop A', '9000005010', 'Addr A', '[]'::jsonb, 124, 24, 'online', 'paid',
                   'ready', $1, 49, 24, 10, 15, 24.80, 85.02, 1.5, $2)
           RETURNING id`,
          [b1Rider, tA],
        )
      ).rows[0].id;
      const b3StopB = (
        await client.query<{ id: string }>(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, items, total_amount, delivery_fee,
              payment_method, payment_status, order_status, rider_id,
              rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay,
              lat, lng, distance_km, restaurant_id)
           VALUES ('Stop B', '9000005011', 'Addr B', '[]'::jsonb, 136, 36, 'online', 'paid',
                   'ready', NULL, 66, 36, 12, 18, 24.806, 85.026, 3.0, $1)
           RETURNING id`,
          [tA],
        )
      ).rows[0].id;

      const batchId1 = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
      await client.query('SET ROLE service_role');
      try {
        await client.query(
          `SELECT public.join_batch(
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, '9999900881', $5::jsonb,
             39::numeric, 66::numeric, 3.2::numeric, 10::numeric, 8::numeric, 18::numeric, 0::numeric, 'admin',
             24::numeric, 0::numeric, 36::numeric, 12::numeric
           )`,
          [batchId1, b3StopA, b3StopB, b1Rider, JSON.stringify([b3StopA, b3StopB])],
        );
      } finally {
        await client.query('RESET ROLE');
      }

      const batchedRows = await client.query<{
        id: string;
        batch_index: number;
        rider_earning: string;
        rider_base_pay: string;
        rider_return_pay: string;
        rider_peak_pay: string;
      }>(
        `SELECT id, batch_index, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay
           FROM public.orders
          WHERE id IN ($1, $2)
          ORDER BY batch_index`,
        [b3StopA, b3StopB],
      );
      expect(Number(batchedRows.rows[0].rider_earning)).toBe(39);
      expect(Number(batchedRows.rows[0].rider_base_pay)).toBe(24);
      expect(Number(batchedRows.rows[0].rider_return_pay)).toBe(0);
      expect(Number(batchedRows.rows[0].rider_peak_pay)).toBe(15); // preserved!
      expect(Number(batchedRows.rows[1].rider_earning)).toBe(66);
      expect(Number(batchedRows.rows[1].rider_base_pay)).toBe(36);
      expect(Number(batchedRows.rows[1].rider_return_pay)).toBe(12);
      expect(Number(batchedRows.rows[1].rider_peak_pay)).toBe(18); // preserved!

      // Cleanup active batch orders before test finishes
      await client.query(`UPDATE public.orders SET order_status = 'delivered', delivered_at = now() WHERE id IN ($1, $2)`, [b3StopA, b3StopB]);
    } finally {
      await pg.stop();
    }
  }, 300000);
});
