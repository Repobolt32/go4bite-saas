'use server';

import { verifyAdminSession } from '@/lib/auth';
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
 * Advisory usage meter for the owner dashboard. NEVER gates order
 * placement — orderActions must never import this module (enforced by
 * src/tests/unit/actions/quota-no-gate.test.ts). Any failure returns
 * { success: false } so the UI renders nothing.
 */
export async function getMonthlyUsage(): Promise<MonthlyUsageResult> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error ?? 'Unauthorized' };

    // P7: only delivered orders that kept their money are billable. Counting
    // cancelled/failed/refunded attempts overstates the plan statement.
    const countPromise = supabaseAdmin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .is('deleted_at', null)
      .eq('order_status', 'delivered')
      .neq('payment_status', 'refunded')
      .neq('payment_status', 'requires_refund')
      .gte('created_at', getIstBillingMonthStart());
    const [info, countResult] = await Promise.all([getLicensePlanInfo(), countPromise]);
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
    logger.error('[usage] getMonthlyUsage failed', err);
    return { success: false, error: 'Usage unavailable' };
  }
}
