// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';

const rawUrl = process.env.SUPABASE_DB_URL || '';
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const isDBConfigured = dbUrl.length > 0 && !dbUrl.includes('your-project');

describe.skipIf(!isDBConfigured)('auto-cancel writes cancellation stage + amount', () => {
  let client: pg.Client;

  beforeAll(async () => {
    client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
    await client.connect();
  });

  afterAll(async () => {
    if (client) {
      await client.end();
    }
  });

  it('a paid stale confirmed order is stamped stage 0 with a full-refund amount', async () => {
    await client.query('BEGIN');
    try {
      const tenantRes = await client.query<{ id: string }>(
        `SELECT public.provision_tenant($1, $2, 24.79, 85.01) AS id`,
        [`zz-acr0-${Date.now().toString(36)}`, 'ZZ AutoCancel Stage0']
      );
      const tenantId = tenantRes.rows[0].id;
      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, auto_reject_minutes, cancellation_fee)
         VALUES ($1, $2, $3)
         ON CONFLICT (restaurant_id) DO UPDATE
           SET auto_reject_minutes = EXCLUDED.auto_reject_minutes,
               cancellation_fee = EXCLUDED.cancellation_fee,
               updated_at = now()`,
        [tenantId, 5, 30]
      );
      const inserted = await client.query(
        `INSERT INTO public.orders
           (restaurant_id, customer_name, customer_phone, delivery_address, payment_method, payment_status,
            total_amount, items, order_status, created_at, paid_at)
         VALUES ($1, 'ZZ-AUTO-STAGE0', '9000000011', 'Test Address', 'online', 'paid',
                 340, '[]'::jsonb, 'confirmed', now() - INTERVAL '30 minutes', now() - INTERVAL '30 minutes')
         RETURNING id, total_amount`,
        [tenantId]
      );
      const orderId = inserted.rows[0].id as string;
      const total = Number(inserted.rows[0].total_amount);

      await client.query('SELECT public.auto_reject_expired_orders()');

      const res = await client.query(
        `SELECT order_status, payment_status, cancelled_by, cancellation_stage, cancellation_refund_amount
         FROM public.orders WHERE id = $1`,
        [orderId]
      );
      expect(res.rows[0]).toMatchObject({
        order_status: 'cancelled',
        payment_status: 'requires_refund',
        cancelled_by: 'auto',
        cancellation_stage: 0,
      });
      expect(Number(res.rows[0].cancellation_refund_amount)).toBe(total);
    } finally {
      await client.query('ROLLBACK');
    }
  }, 30000);

  it('a paid stale preparing order is stamped stage 1 with a full refund and no fee', async () => {
    await client.query('BEGIN');
    try {
      const tenantRes = await client.query<{ id: string }>(
        `SELECT public.provision_tenant($1, $2, 24.79, 85.01) AS id`,
        [`zz-acr1-${Date.now().toString(36)}`, 'ZZ AutoCancel Stage1']
      );
      const tenantId = tenantRes.rows[0].id;
      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, auto_reject_minutes, cancellation_fee)
         VALUES ($1, $2, $3)
         ON CONFLICT (restaurant_id) DO UPDATE
           SET auto_reject_minutes = EXCLUDED.auto_reject_minutes,
               cancellation_fee = EXCLUDED.cancellation_fee,
               updated_at = now()`,
        [tenantId, 30, 30]
      );
      const normalInserted = await client.query(
        `INSERT INTO public.orders
           (restaurant_id, customer_name, customer_phone, delivery_address, payment_method, payment_status,
            total_amount, items, order_status, rider_id, created_at, prep_deadline)
         VALUES ($1, 'ZZ-AUTO-STAGE1', '9000000012', 'Test Address', 'online', 'paid',
                 340, '[]'::jsonb, 'preparing', NULL, now() - INTERVAL '60 minutes', now() - INTERVAL '30 minutes')
         RETURNING id`,
        [tenantId]
      );
      const clampedInserted = await client.query(
        `INSERT INTO public.orders
           (restaurant_id, customer_name, customer_phone, delivery_address, payment_method, payment_status,
            total_amount, items, order_status, rider_id, created_at, prep_deadline)
         VALUES ($1, 'ZZ-AUTO-STAGE1-CLAMP', '9000000013', 'Test Address', 'online', 'paid',
                 20, '[]'::jsonb, 'ready', NULL, now() - INTERVAL '60 minutes', now() - INTERVAL '30 minutes')
         RETURNING id`,
        [tenantId]
      );
      const normalId = normalInserted.rows[0].id as string;
      const clampedId = clampedInserted.rows[0].id as string;

      await client.query('SELECT public.auto_reject_expired_orders()');

      const res = await client.query(
        `SELECT id, order_status, payment_status, cancelled_by, cancellation_stage,
                cancellation_fee_amount, cancellation_refund_amount
         FROM public.orders WHERE id = ANY($1::uuid[])`,
        [[normalId, clampedId]]
      );
      const byId = new Map(res.rows.map((r) => [r.id, r]));

      expect(byId.get(normalId)).toMatchObject({
        order_status: 'cancelled',
        payment_status: 'requires_refund',
        cancelled_by: 'auto',
        cancellation_stage: 1,
      });
      // Auto-cancel is owner-caused: full refund, no fee (ticket 08 owns tiers).
      expect(Number(byId.get(normalId)?.cancellation_fee_amount)).toBe(0);
      expect(Number(byId.get(normalId)?.cancellation_refund_amount)).toBe(340);

      expect(byId.get(clampedId)).toMatchObject({
        order_status: 'cancelled',
        payment_status: 'requires_refund',
        cancelled_by: 'auto',
        cancellation_stage: 1,
      });
      expect(Number(byId.get(clampedId)?.cancellation_fee_amount)).toBe(0);
      expect(Number(byId.get(clampedId)?.cancellation_refund_amount)).toBe(20);
    } finally {
      await client.query('ROLLBACK');
    }
  }, 30000);
});

