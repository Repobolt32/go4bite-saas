// @vitest-environment node
/**
 * S1-08 live VC: auto-cancel anchors on the owner bell, not on creation time.
 * An unaccepted confirmed order cancels at COALESCE(paid_at, created_at) +
 * 30 seconds + 5 minutes. The stored restaurant_settings_v2.auto_reject_minutes
 * is no longer read. Runs inside a transaction that is rolled back, so it can
 * exercise the real pg_cron function without touching live orders.
 */
import { describe, it, expect } from 'vitest';
import pg from 'pg';

const rawUrl = process.env.SUPABASE_DB_URL || '';
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const isDBConfigured = dbUrl.length > 0 && !dbUrl.includes('your-project');

describe.skipIf(!isDBConfigured)('S1-08 auto-cancel bell anchor (live SQL)', () => {
  it('cancels unaccepted confirmed orders past release plus five minutes, ignoring the stored window', async () => {
    const client = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      const slugBase = `zz-s108-${Date.now().toString(36)}`;
      const resA = await client.query(
        'SELECT public.provision_tenant($1, $2) AS id',
        [`${slugBase}-a`, 'Tenant A']
      );
      const resB = await client.query(
        'SELECT public.provision_tenant($1, $2) AS id',
        [`${slugBase}-b`, 'Tenant B']
      );
      const tenantA = resA.rows[0].id as string;
      const tenantB = resB.rows[0].id as string;

      // Both stored windows differ; neither must influence the sweep.
      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, auto_reject_minutes)
         VALUES ($1, 20), ($2, 60)
         ON CONFLICT (restaurant_id) DO UPDATE SET auto_reject_minutes = EXCLUDED.auto_reject_minutes`,
        [tenantA, tenantB]
      );

      const insert = async (
        tenantId: string,
        label: string,
        minutesAgo: number,
        extra: { acceptedAt?: string } = {}
      ) => {
        const res = await client.query(
          `INSERT INTO public.orders
             (restaurant_id, customer_name, customer_phone, delivery_address, payment_method,
              total_amount, items, order_status, created_at, accepted_at)
           VALUES ($1, $2, '9000000001', 'S1-08 VC address', 'cod', 100, '[]'::jsonb,
                   'confirmed', now() - ($3 || ' minutes')::interval, $4)
           RETURNING id`,
          [tenantId, `ZZ-S108-${label}`, String(minutesAgo), extra.acceptedAt ?? null]
        );
        return res.rows[0].id as string;
      };

      const overdueA = await insert(tenantA, 'overdue-a', 6);
      const freshA = await insert(tenantA, 'fresh-a', 4);
      const overdueB = await insert(tenantB, 'overdue-b', 6);
      const acceptedOld = await insert(tenantA, 'accepted-old', 10, {
        acceptedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      });

      await client.query('SELECT public.auto_reject_expired_orders()');

      const statuses = await client.query(
        'SELECT id, order_status, cancelled_by FROM public.orders WHERE id = ANY($1::uuid[])',
        [[overdueA, freshA, overdueB, acceptedOld]]
      );
      const byId = new Map(statuses.rows.map((r) => [r.id, r]));

      expect(byId.get(overdueA)).toMatchObject({ order_status: 'cancelled', cancelled_by: 'auto' });
      expect(byId.get(overdueB)).toMatchObject({ order_status: 'cancelled', cancelled_by: 'auto' });
      expect(byId.get(freshA)).toMatchObject({ order_status: 'confirmed' });
      expect(byId.get(acceptedOld)).toMatchObject({ order_status: 'confirmed' });
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    }
  }, 30000);

  it('anchors paid online orders on paid_at, not created_at', async () => {
    const client = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      const resA = await client.query(
        'SELECT public.provision_tenant($1, $2) AS id',
        [`zz-s108-paid-${Date.now().toString(36)}`, 'Tenant Paid']
      );
      const tenantA = resA.rows[0].id as string;

      const insert = async (label: string, createdMinutesAgo: number, paidMinutesAgo: number) => {
        const res = await client.query(
          `INSERT INTO public.orders
             (restaurant_id, customer_name, customer_phone, delivery_address, payment_method,
              payment_status, total_amount, items, order_status, created_at, paid_at)
           VALUES ($1, $2, '9000000003', 'S1-08 VC address', 'online', 'paid', 340,
                   '[]'::jsonb, 'confirmed',
                   now() - ($3 || ' minutes')::interval,
                   now() - ($4 || ' minutes')::interval)
           RETURNING id`,
          [tenantA, `ZZ-S108-${label}`, String(createdMinutesAgo), String(paidMinutesAgo)]
        );
        return res.rows[0].id as string;
      };

      const freshlyPaid = await insert('freshly-paid', 40, 2);
      const longPaid = await insert('long-paid', 40, 10);

      await client.query('SELECT public.auto_reject_expired_orders()');

      const rows = await client.query(
        `SELECT id, order_status, payment_status, cancelled_by, cancellation_stage, cancellation_refund_amount
         FROM public.orders WHERE id = ANY($1::uuid[])`,
        [[freshlyPaid, longPaid]]
      );
      const byId = new Map(rows.rows.map((r) => [r.id, r]));

      expect(byId.get(freshlyPaid)).toMatchObject({ order_status: 'confirmed', payment_status: 'paid' });
      expect(byId.get(longPaid)).toMatchObject({
        order_status: 'cancelled',
        payment_status: 'requires_refund',
        cancelled_by: 'auto',
        cancellation_stage: 0,
      });
      expect(Number(byId.get(longPaid)?.cancellation_refund_amount)).toBe(340);
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    }
  }, 30000);

  it('keeps auto_reject_minutes on the table for a future setting', async () => {
    const client = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await client.connect();
    try {
      const res = await client.query(
        `SELECT column_default FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'restaurant_settings_v2'
           AND column_name = 'auto_reject_minutes'`
      );
      expect(String(res.rows[0]?.column_default)).toContain('30');
    } finally {
      await client.end();
    }
  }, 30000);
});
