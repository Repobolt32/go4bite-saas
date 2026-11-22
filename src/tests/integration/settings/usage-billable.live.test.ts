// @vitest-environment node
/**
 * P7 live VC: the usage meter must count only delivered orders that kept
 * their money. Cancelled and refunded orders are not billable.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import pg from 'pg';

const authMock = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const licenseMock = vi.hoisted(() => ({ getLicensePlanInfo: vi.fn() }));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMock.verifyAdminSession }));
vi.mock('@/lib/license', () => ({ getLicensePlanInfo: licenseMock.getLicensePlanInfo }));

import { getMonthlyUsage } from '@/app/actions/usageActions';

const rawUrl = process.env.SUPABASE_DB_URL || '';
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const isDBConfigured = dbUrl.length > 0 && !dbUrl.includes('your-project');
const TAG = `ZZ-P7-${Date.now()}`;

describe.skipIf(!isDBConfigured)('P7 usage counts only billable delivered orders', () => {
  beforeAll(() => {
    authMock.verifyAdminSession.mockResolvedValue({ success: true });
    licenseMock.getLicensePlanInfo.mockResolvedValue({
      state: 'active',
      planId: null,
      includedOrders: null,
      overageRateINR: 0,
      priceLocked: false,
      priceINR: null,
      planExpiry: null,
    });
  });

  it('excludes cancelled, refunded, and refund-pending rows from the count', async () => {
    const client = new pg.Client({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
    });
    await client.connect();

    const countBefore = await getMonthlyUsage();
    expect(countBefore.success).toBe(true);

    try {
      const tenantRes = await client.query(
        'SELECT id FROM public.restaurants WHERE restaurant_id = $1',
        [process.env.NEXT_PUBLIC_RESTO_ID]
      );
      const tenantId = tenantRes.rows[0]?.id as string;
      if (!tenantId) throw new Error('Deployment tenant not found');

      const insert = async (
        label: string,
        orderStatus: string,
        paymentStatus: string
      ) => {
        await client.query(
          `INSERT INTO public.orders
             (customer_name, customer_phone, delivery_address, payment_method,
              payment_status, total_amount, items, order_status, created_at, restaurant_id)
           VALUES ($1, '9000000007', 'P7 VC address', 'online', $2, 100,
                   '[]'::jsonb, $3, now(), $4)
           RETURNING id`,
          [`${TAG}-${label}`, paymentStatus, orderStatus, tenantId]
        );
      };

      await insert('billable', 'delivered', 'paid');
      await insert('refunded', 'delivered', 'refunded');
      await insert('refund-pending', 'delivered', 'requires_refund');
      await insert('cancelled', 'cancelled', 'paid');

      const after = await getMonthlyUsage();
      expect(after.success).toBe(true);
      expect(after.data!.ordersUsed - countBefore.data!.ordersUsed).toBe(1);
    } finally {
      try {
        await client.query('DELETE FROM public.orders WHERE customer_name LIKE $1', [
          `${TAG}%`,
        ]);
      } finally {
        await client.end();
      }
    }
  }, 30000);
});
