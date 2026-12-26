import { getLicensePlanInfo, type LicenseState } from '@/lib/license';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import {
  resolvePlan,
  computeOverage,
  getIstBillingMonthStart,
  getIstDayOfMonth,
  daysUntilPlanExpiry,
} from '@/lib/plans';

export interface MonthlyUsageData {
  ordersUsed: number;
  planId: string | null;
  planName: string;
  priceINR: number | null;
  includedOrders: number | null;
  unlimited: boolean;
  overageOrders: number;
  overageChargeINR: number;
  priceLocked: boolean;
  planExpiry: string | null;
  licenseState: LicenseState;
  daysUntilExpiry: number | null;
  istDay: number;
  istDaysInMonth: number;
}

export interface MonthlyUsageResult {
  success: boolean;
  data?: MonthlyUsageData;
  error?: string;
}

/**
 * Reads the license plan and monthly order count for the advisory usage
 * meter. Callers own authentication and tenant resolution so the dashboard
 * snapshot can reuse this after its single admin session check.
 * `tenantId === null` is the apex deployment bridge.
 */
export async function computeMonthlyUsage(
  tenantId: string | null = null,
): Promise<MonthlyUsageResult> {
  try {
    // P7: only delivered orders that kept their money are billable. Counting
    // cancelled/failed/refunded attempts overstates the plan statement.
    let countQuery = supabaseAdmin
      .from('orders')
      .select('id', { count: 'exact', head: true });
    if (tenantId) countQuery = countQuery.eq('restaurant_id', tenantId);
    countQuery = countQuery
      .is('deleted_at', null)
      .eq('order_status', 'delivered')
      .neq('payment_status', 'refunded')
      .neq('payment_status', 'requires_refund')
      .gte('created_at', getIstBillingMonthStart());

    const [info, countResult] = await Promise.all([getLicensePlanInfo(), countQuery]);
    if (!info) return { success: false, error: 'License unconfigured' };
    const { count, error } = countResult;
    if (error || count === null) {
      logger.warn('[usage] monthly order count failed', { error });
      return { success: false, error: error?.message ?? 'Count unavailable' };
    }

    const plan = resolvePlan(info.planId);
    if (!plan && info.includedOrders === null) {
      logger.warn(
        '[usage] License row has no plan columns (legacy) — running unlimited. Run the plan-columns backfill for this clone (S16).'
      );
    }
    const includedOrders = info.includedOrders ?? plan?.includedOrders ?? null;
    const { overageOrders, chargeINR } = computeOverage(count, includedOrders, info.overageRateINR);
    const { day, daysInMonth } = getIstDayOfMonth();

    return {
      success: true,
      data: {
        ordersUsed: count,
        planId: info.planId,
        planName: plan?.name ?? 'Legacy',
        priceINR: info.priceINR ?? plan?.priceINR ?? null,
        includedOrders,
        unlimited: includedOrders === null,
        overageOrders,
        overageChargeINR: chargeINR,
        priceLocked: info.priceLocked,
        planExpiry: info.planExpiry,
        licenseState: info.state,
        daysUntilExpiry: daysUntilPlanExpiry(info.planExpiry),
        istDay: day,
        istDaysInMonth: daysInMonth,
      },
    };
  } catch (err) {
    logger.error('[usage] computeMonthlyUsage failed', err);
    return { success: false, error: 'Usage unavailable' };
  }
}
