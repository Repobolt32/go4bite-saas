// @vitest-environment node
/**
 * P3 live VC: the auto-reject sweep must obey per-tenant
 * restaurant_settings_v2.auto_reject_minutes (default 30, floor 10).
 * Runs inside a transaction that is rolled back, so it can exercise the real
 * pg_cron function without touching live orders.
 */
import { describe, it, expect } from 'vitest';
import pg from 'pg';

const rawUrl = process.env.SUPABASE_DB_URL || '';
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const isDBConfigured = dbUrl.length > 0 && !dbUrl.includes('your-project');

describe.skipIf(!isDBConfigured)('P3 auto-reject window honours per-tenant v2 settings (V3.11)', () => {
  it('cancels confirmed orders older than each tenant configured window independently', async () => {
    const client = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      const slugBase = `zz-p3-${Date.now().toString(36)}`;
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

      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, auto_reject_minutes)
         VALUES ($1, 20), ($2, 60)
         ON CONFLICT (restaurant_id) DO UPDATE SET auto_reject_minutes = EXCLUDED.auto_reject_minutes`,
        [tenantA, tenantB]
      );

      const insert = async (tenantId: string, label: string, minutesAgo: number) => {
        const res = await client.query(
          `INSERT INTO public.orders
             (restaurant_id, customer_name, customer_phone, delivery_address, payment_method,
              total_amount, items, order_status, created_at)
           VALUES ($1, $2, '9000000001', 'P3 VC address', 'cod', 100, '[]'::jsonb,
                   'confirmed', now() - ($3 || ' minutes')::interval)
           RETURNING id`,
          [tenantId, `ZZ-P3-${label}`, String(minutesAgo)]
        );
        return res.rows[0].id as string;
      };

      const staleA = await insert(tenantA, 'stale-a', 35);
      const freshA = await insert(tenantA, 'fresh-a', 10);
      const aliveB = await insert(tenantB, 'alive-b', 35);

      await client.query('SELECT public.auto_reject_expired_orders()');

      const statuses = await client.query(
        'SELECT id, order_status, cancelled_by FROM public.orders WHERE id = ANY($1::uuid[])',
        [[staleA, freshA, aliveB]]
      );
      const byId = new Map(statuses.rows.map((r) => [r.id, r]));

      expect(byId.get(staleA)).toMatchObject({ order_status: 'cancelled', cancelled_by: 'auto' });
      expect(byId.get(freshA)).toMatchObject({ order_status: 'confirmed' });
      expect(byId.get(aliveB)).toMatchObject({ order_status: 'confirmed' });
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    }
  }, 30000);

  it('defaults restaurant_settings_v2.auto_reject_minutes to 30 minutes', async () => {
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

  it('keeps a 10-minute-old COD order alive even if the stored v2 window is below the floor', async () => {
    const client = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      const resA = await client.query(
        'SELECT public.provision_tenant($1, $2) AS id',
        [`zz-floor-${Date.now().toString(36)}`, 'Tenant Floor']
      );
      const tenantA = resA.rows[0].id as string;

      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, auto_reject_minutes)
         VALUES ($1, 5)
         ON CONFLICT (restaurant_id) DO UPDATE SET auto_reject_minutes = 5`,
        [tenantA]
      );
      const inserted = await client.query(
        `INSERT INTO public.orders
           (restaurant_id, customer_name, customer_phone, delivery_address, payment_method,
            total_amount, items, order_status, created_at)
         VALUES ($1, 'ZZ-FLOOR', '9000000002', 'P3 VC address', 'cod', 100, '[]'::jsonb,
                 'confirmed', now() - INTERVAL '10 minutes')
         RETURNING id`,
        [tenantA]
      );
      await client.query('SELECT public.auto_reject_expired_orders()');
      const status = await client.query(
        'SELECT order_status FROM public.orders WHERE id = $1',
        [inserted.rows[0].id]
      );
      expect(status.rows[0]).toMatchObject({ order_status: 'confirmed' });
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    }
  }, 30000);
});
