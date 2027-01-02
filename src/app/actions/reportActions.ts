'use server';

import { verifyAdminSession } from '@/lib/auth';
import { getDeploymentTenantId } from '@/lib/razorpayCredentials';
import { getRequestTenant } from '@/lib/requestTenant';
import {
  enumerateReportDates,
  getIstDayBoundsUtc,
  getTodayIstDate,
  resolveReportRange,
} from '@/lib/reportRange';
import { tenantDb } from '@/lib/tenantDb';

export interface DailyReportDay {
  date: string;
  orderCount: number;
  revenue: number;
  riderPayout: number;
  netMargin: number;
}

export interface DailyReport {
  range: {
    start: string;
    end: string;
  };
  totals: {
    totalOrders: number;
    totalRevenue: number;
    ordersByStatus: Record<string, number>;
  };
  days: DailyReportDay[];
}

interface OrderReportRow {
  id: string;
  order_status: string | null;
  payment_status: string | null;
  total_amount: number | null;
  delivery_fee: number | null;
  created_at: string | null;
  rider_id: string | null;
  rider_earning: number | null;
}

const PAGE_SIZE = 1000;
const ORDER_REPORT_COLUMNS =
  'id, order_status, payment_status, total_amount, delivery_fee, created_at, rider_id, rider_earning';
const RESTAURANT_NOT_CONFIGURED_MESSAGE =
  'Restaurant is not configured. Set NEXT_PUBLIC_RESTO_ID and run docs/clone-config.sql step 3.';

/**
 * Resolves the tenant whose orders this report may read.
 * - slug request: the path tenant only;
 * - invalid slug: fail closed (never borrow the deployment tenant);
 * - apex request: deployment-tenant bridge only (never an unfiltered global scan).
 */
async function resolveReportTenantId(): Promise<
  { ok: true; tenantId: string } | { ok: false; error: string }
> {
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { ok: false, error: requestTenant.error || 'Unknown restaurant' };
  }
  if (requestTenant.kind === 'path') {
    return { ok: true, tenantId: requestTenant.tenant.id };
  }

  try {
    const tenantId = await getDeploymentTenantId();
    if (!tenantId) return { ok: false, error: RESTAURANT_NOT_CONFIGURED_MESSAGE };
    return { ok: true, tenantId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Failed to resolve tenant' };
  }
}

/**
 * Returns range-scoped daily report totals and zero-filled per-day metrics (IST).
 * Defaults to the last 7 days (today - 6 through today, IST) when called with no arguments.
 * Revenue counts only paid, non-cancelled orders (total_amount - delivery_fee).
 * All order reads are tenant-scoped through tenantDb.
 */
export async function getDailyReport(
  input?: { start?: string; end?: string },
): Promise<{ success: boolean; data?: DailyReport; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const tenant = await resolveReportTenantId();
  if (!tenant.ok) return { success: false, error: tenant.error };

  try {
    const range = resolveReportRange(input);
    const { startIso, endExclusiveIso } = getIstDayBoundsUtc(range.start, range.end);

    const allOrders: OrderReportRow[] = [];
    let offset = 0;

    while (true) {
      const { data: pageOrders, error } = await tenantDb(tenant.tenantId)
        .select('orders', ORDER_REPORT_COLUMNS)
        .gte('created_at', startIso)
        .lt('created_at', endExclusiveIso)
        .is('deleted_at', null)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(offset, offset + PAGE_SIZE - 1);

      if (error) {
        return { success: false, error: (error as { message: string }).message };
      }

      const rows = (pageOrders ?? []) as unknown as OrderReportRow[];
      allOrders.push(...rows);
      if (rows.length < PAGE_SIZE) {
        break;
      }
      offset += PAGE_SIZE;
    }

    const dailyMap = new Map<
      string,
      { orderCount: number; revenue: number; grossRevenue: number; riderPayout: number }
    >();

    for (const dateKey of enumerateReportDates(range.start, range.end)) {
      dailyMap.set(dateKey, { orderCount: 0, revenue: 0, grossRevenue: 0, riderPayout: 0 });
    }

    const ordersByStatus: Record<string, number> = {};
    let totalOrders = 0;
    let totalRevenue = 0;

    for (const order of allOrders) {
      if (!order.created_at) continue;
      const orderDate = new Date(order.created_at);
      if (Number.isNaN(orderDate.getTime())) continue;

      const dateKey = getTodayIstDate(orderDate);
      const dayStats = dailyMap.get(dateKey);
      if (!dayStats) continue;

      totalOrders += 1;
      dayStats.orderCount += 1;

      const status = order.order_status || 'unknown';
      ordersByStatus[status] = (ordersByStatus[status] || 0) + 1;

      if (order.payment_status === 'paid' && order.order_status !== 'cancelled') {
        const netRevenue = (order.total_amount || 0) - (order.delivery_fee || 0);
        totalRevenue += netRevenue;
        dayStats.revenue += netRevenue;
        // BUG-043: gross revenue (fee included) is what the rider payout is
        // deducted from — subtracting the fee here too double-counts it.
        dayStats.grossRevenue += order.total_amount || 0;
      }

      if (order.rider_id && order.order_status === 'delivered') {
        dayStats.riderPayout += order.rider_earning || 0;
      }
    }

    const days: DailyReportDay[] = Array.from(dailyMap.entries())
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
        range,
        totals: {
          totalOrders,
          totalRevenue,
          ordersByStatus,
        },
        days,
      },
    };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
  }
}
