// @vitest-environment node
/**
 * P3 live VC: the auto-reject sweep must obey restaurant_settings_v2.auto_reject_minutes.
 * Runs inside a transaction that is rolled back, so it can exercise the real
 * pg_cron function without touching live orders.
 */
import { describe, it, expect } from 'vitest';
import pg from 'pg';

const rawUrl = process.env.SUPABASE_DB_URL || '';
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const isDBConfigured = dbUrl.length > 0 && !dbUrl.includes('your-project');

describe.skipIf(!isDBConfigured)('P3 auto-reject window honours the owner setting', () => {
  it('cancels confirmed orders older than the configured window, and only those', async () => {
    const client = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await client.connect();
    try {
      await client.query('BEGIN');
      const tenantRes = await client.query(
        'SELECT id FROM public.restaurants WHERE restaurant_id = $1',
        [process.env.NEXT_PUBLIC_RESTO_ID]
      );
      const tenantId = tenantRes.rows[0]?.id as string;
      if (!tenantId) throw new Error('Deployment tenant not found');

      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, auto_reject_minutes)
         VALUES ($1, $2)
         ON CONFLICT (restaurant_id)
         DO UPDATE SET auto_reject_minutes = EXCLUDED.auto_reject_minutes, updated_at = now()`,
        [tenantId, 30]
      );

      const insert = async (label: string, minutesAgo: number) => {
        const res = await client.query(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, payment_method,
              total_amount, items, order_status, created_at, restaurant_id)
           VALUES ($1, '9000000001', 'P3 VC address', 'cod', 100, '[]'::jsonb,
                   'confirmed', now() - ($2 || ' minutes')::interval, $3)
           RETURNING id`,
          [`ZZ-P3-${label}`, String(minutesAgo), tenantId]
        );
        return res.rows[0].id as string;
      };

      const staleId = await insert('stale', 45);
      const freshId = await insert('fresh', 10);

      await client.query('SELECT public.auto_reject_expired_orders($1)', [tenantId]);

      const statuses = await client.query(
        'SELECT id, order_status, cancelled_by FROM public.orders WHERE id = ANY($1::uuid[])',
        [[staleId, freshId]]
      );
      const byId = new Map(statuses.rows.map((r) => [r.id, r]));

      expect(byId.get(staleId)).toMatchObject({ order_status: 'cancelled', cancelled_by: 'auto' });
      expect(byId.get(freshId)).toMatchObject({ order_status: 'confirmed' });

      // Widening the owner setting to 90 minutes keeps a 60-minute-old order alive.
      await client.query(
        `INSERT INTO public.restaurant_settings_v2 (restaurant_id, auto_reject_minutes)
         VALUES ($1, $2)
         ON CONFLICT (restaurant_id)
         DO UPDATE SET auto_reject_minutes = EXCLUDED.auto_reject_minutes`,
        [tenantId, 90]
      );
      const survivorId = await insert('survivor', 60);
      await client.query('SELECT public.auto_reject_expired_orders($1)', [tenantId]);
      const survivor = await client.query(
        'SELECT order_status FROM public.orders WHERE id = $1',
        [survivorId]
      );
      expect(survivor.rows[0]).toMatchObject({ order_status: 'confirmed' });
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    }
  }, 30000);
});
