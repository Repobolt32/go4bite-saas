'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { getRequestTenant } from '@/lib/requestTenant';

export interface DailyReport {
  today: {
    totalOrders: number;
    totalRevenue: number;
    ordersByStatus: Record<string, number>;
  };
  weekly: Array<{
    date: string;
    orderCount: number;
    revenue: number;
    riderPayout: number;
    netMargin: number;
  }>;
}

/**
 * Returns today's summary + last 7 days of daily sales.
 * Revenue counts only orders with payment_status === 'paid'.
 */
export async function getDailyReport(): Promise<{ success: boolean; data?: DailyReport; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { success: false, error: 'Unknown restaurant' };
  }
  const tenantId = requestTenant.kind === 'path' ? requestTenant.tenant.id : null;

  try {
    const now = new Date();
    // India is UTC + 5.5 hours
    const indiaTimeNow = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
    const yyyy = indiaTimeNow.getUTCFullYear();
    const mm = String(indiaTimeNow.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(indiaTimeNow.getUTCDate()).padStart(2, '0');

    // Midnight IST expressed as a UTC ISO string
    const startOfToday = new Date(`${yyyy}-${mm}-${dd}T00:00:00+05:30`).toISOString();
    const sevenDaysAgo = new Date(new Date(startOfToday).getTime() - 6 * 24 * 60 * 60 * 1000).toISOString();

    // Fetch today's orders and last 7 days orders concurrently after auth.
    // Owner reports are per tenant: slug routes only ever read their tenant.
    let todayQuery = supabaseAdmin
      .from('orders')
      .select('id, order_status, payment_status, total_amount, delivery_fee, created_at')
      .gte('created_at', startOfToday)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });
    if (tenantId) todayQuery = todayQuery.eq('restaurant_id', tenantId);

    let weekQuery = supabaseAdmin
      .from('orders')
      .select('id, order_status, payment_status, total_amount, delivery_fee, created_at, rider_id, rider_earning, batch_id, distance_km')
      .gte('created_at', sevenDaysAgo)
      .is('deleted_at', null)
      .order('created_at', { ascending: false });
    if (tenantId) weekQuery = weekQuery.eq('restaurant_id', tenantId);

    const todayPromise = Promise.resolve(todayQuery);
    const weekPromise = Promise.resolve(weekQuery);
    // The week query is already in flight; swallow its rejection only if we
    // return early on a today-query error so it never becomes unhandled.
    weekPromise.catch(() => undefined);

    const todayResult = await todayPromise;
    const { data: todayOrders, error: todayError } = todayResult;
    if (todayError) {
      return { success: false, error: todayError.message };
    }

    const weekResult = await weekPromise;
    const { data: weekOrders, error: weekError } = weekResult;
    if (weekError) {
      return { success: false, error: weekError.message };
    }

    // Process today's data
    const ordersByStatus: Record<string, number> = {};
    let totalRevenue = 0;

    for (const order of todayOrders || []) {
      const status = order.order_status || 'unknown';
      ordersByStatus[status] = (ordersByStatus[status] || 0) + 1;
      if (order.payment_status === 'paid' && order.order_status !== 'cancelled') {
        const netRevenue = (order.total_amount || 0) - (order.delivery_fee || 0);
        totalRevenue += netRevenue;
      }
    }

    // Process weekly data - group by date
    const dailyMap = new Map<string, { orderCount: number; revenue: number; grossRevenue: number; riderPayout: number }>();

    // Initialize all 7 days with zero counts in India Timezone
    for (let i = 6; i >= 0; i--) {
      const d = new Date(new Date(startOfToday).getTime() - i * 24 * 60 * 60 * 1000);
      const dIndia = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
      const dateKey = dIndia.toISOString().split('T')[0];
      dailyMap.set(dateKey, { orderCount: 0, revenue: 0, grossRevenue: 0, riderPayout: 0 });
    }

    for (const order of weekOrders || []) {
      if (!order.created_at) continue;
      const orderDate = new Date(order.created_at);
      const orderIndia = new Date(orderDate.getTime() + 5.5 * 60 * 60 * 1000);
      const dateKey = orderIndia.toISOString().split('T')[0];
      const existing = dailyMap.get(dateKey);
      if (existing) {
        existing.orderCount += 1;
        if (order.payment_status === 'paid' && order.order_status !== 'cancelled') {
          // Revenue calculation should exclude delivery fee since it goes to rider
          const netRevenue = (order.total_amount || 0) - (order.delivery_fee || 0);
          existing.revenue += netRevenue;
          // BUG-043: gross revenue (fee included) is what the rider payout is
          // deducted from — subtracting the fee here too double-counts it.
          existing.grossRevenue += order.total_amount || 0;
        }
        if (order.rider_id && order.order_status === 'delivered') {
          existing.riderPayout += order.rider_earning || 0;
        }
      }
    }

    const weekly = Array.from(dailyMap.entries())
      .map(([date, stats]) => ({
        date,
        orderCount: stats.orderCount,
        revenue: stats.revenue,
        riderPayout: stats.riderPayout,
        netMargin: stats.grossRevenue - stats.riderPayout,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return {
      success: true,
      data: {
        today: {
          totalOrders: (todayOrders || []).length,
          totalRevenue,
          ordersByStatus,
        },
        weekly,
      },
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
  }
}

