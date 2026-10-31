const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export interface Plan {
  id: 'starter' | 'growth' | 'pro' | 'enterprise';
  name: string;
  priceINR: number | null;
  includedOrders: number | null;
  overageRateINR: number;
}

export const PLANS: Record<Plan['id'], Plan> = {
  starter: { id: 'starter', name: 'Starter', priceINR: 999, includedOrders: 250, overageRateINR: 2.5 },
  growth: { id: 'growth', name: 'Growth', priceINR: 2999, includedOrders: 1000, overageRateINR: 2.5 },
  pro: { id: 'pro', name: 'Pro', priceINR: 6999, includedOrders: null, overageRateINR: 0 },
  enterprise: { id: 'enterprise', name: 'Enterprise', priceINR: null, includedOrders: null, overageRateINR: 0 },
};

/** null planId / unknown id = legacy license (pre-plan) → unlimited. */
export function resolvePlan(planId: string | null | undefined): Plan | null {
  if (!planId) return null;
  return PLANS[planId as Plan['id']] ?? null;
}

export function computeOverage(
  ordersUsed: number,
  includedOrders: number | null,
  overageRateINR: number
): { overageOrders: number; chargeINR: number } {
  if (includedOrders === null) return { overageOrders: 0, chargeINR: 0 };
  const overageOrders = Math.max(0, ordersUsed - includedOrders);
  return { overageOrders, chargeINR: Math.round(overageOrders * overageRateINR * 100) / 100 };
}

/** ISO UTC instant of the 1st day 00:00 IST of the billing month containing nowMs. */
export function getIstBillingMonthStart(nowMs: number = Date.now()): string {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - IST_OFFSET_MS).toISOString();
}

export function getIstDayOfMonth(nowMs: number = Date.now()): { day: number; daysInMonth: number } {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  return {
    day: ist.getUTCDate(),
    daysInMonth: new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + 1, 0)).getUTCDate(),
  };
}

export function getIstBillingMonthLabel(nowMs: number = Date.now()): string {
  const ist = new Date(nowMs + IST_OFFSET_MS);
  return `${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`;
}

/** Whole days until 23:59:59 IST on planDate (ceil). null when unknown/invalid. */
export function daysUntilPlanExpiry(
  planDate: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!planDate) return null;
  const expiry = new Date(`${planDate}T23:59:59+05:30`);
  if (Number.isNaN(expiry.getTime())) return null;
  return Math.ceil((expiry.getTime() - nowMs) / (24 * 60 * 60 * 1000));
}
