'use server';

import { verifyAdminSession } from '@/lib/auth';
import { getRequestTenant } from '@/lib/requestTenant';
import {
  computeMonthlyUsage,
  type MonthlyUsageData,
  type MonthlyUsageResult,
} from '@/lib/monthlyUsage';

export type { MonthlyUsageData, MonthlyUsageResult };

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

    const requestTenant = await getRequestTenant();
    if (requestTenant.kind === 'invalid') {
      return { success: false, error: 'Unknown restaurant' };
    }
    const tenantId = requestTenant.kind === 'path' ? requestTenant.tenant.id : null;
    return computeMonthlyUsage(tenantId);
  } catch {
    return { success: false, error: 'Usage unavailable' };
  }
}
