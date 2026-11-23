import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import dotenv from 'dotenv';
dotenv.config();

// Live DB test: license fetch + order count + overage math run against the real
// central Supabase project. Only the admin session cookie check is mocked —
// everything else (getLicensePlanInfo, supabaseAdmin orders count, plans math)
// executes for real.

const authMocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: authMocks.verifyAdminSession,
}));

import { getMonthlyUsage } from '@/app/actions/usageActions';
import { getLicensePlanInfo, checkLicense, resetLicenseCache } from '@/lib/license';
import { supabaseAdmin } from '@/lib/supabaseAdmin';

const DRILL_ID = 'test-drill-resto';

// Live central-license suite: needs the real license project + its service key
// (the drill row must be readable/seeded). Skip explicitly when absent, same
// contract as trial-lifecycle.drill.test.ts.
const isCentralLicenseConfigured = Boolean(
  process.env.NEXT_PUBLIC_LICENSE_URL &&
    process.env.NEXT_PUBLIC_LICENSE_ANON_KEY &&
    process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY
);

if (!isCentralLicenseConfigured) {
  console.warn(
    '[integration] live credit-system suite SKIPPED — set NEXT_PUBLIC_LICENSE_URL, NEXT_PUBLIC_LICENSE_ANON_KEY and CENTRAL_SUPABASE_SERVICE_ROLE_KEY to run it'
  );
}

describe.skipIf(!isCentralLicenseConfigured)('live credit system core logic (real central DB)', () => {
  const originalRestoId = process.env.NEXT_PUBLIC_RESTO_ID;

  beforeEach(() => {
    process.env.NEXT_PUBLIC_RESTO_ID = DRILL_ID;
    resetLicenseCache();
    authMocks.verifyAdminSession.mockReset();
    authMocks.verifyAdminSession.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    if (originalRestoId === undefined) delete process.env.NEXT_PUBLIC_RESTO_ID;
    else process.env.NEXT_PUBLIC_RESTO_ID = originalRestoId;
    resetLicenseCache();
  });

  it('reads plan/quota fields from the real license row', async () => {
    const info = await getLicensePlanInfo();
    expect(info).not.toBeNull();
    expect(info!.state).toBe('active');
    expect(info!.planId).toBe('starter');
    expect(info!.includedOrders).toBe(1);
    expect(info!.overageRateINR).toBe(2.5);
    expect(info!.priceLocked).toBe(false);
    expect(info!.planExpiry).toBeTruthy();
  });

  it('checkLicense returns live active state (uncached)', async () => {
    const { state } = await checkLicense();
    expect(state).toBe('active');
  });

  it('getMonthlyUsage counts real IST-month orders and computes overage', async () => {
    const res = await getMonthlyUsage();
    expect(res.success).toBe(true);
    const d = res.data!;

    expect(d.planName).toBe('Starter');
    expect(d.priceINR).toBe(999);
    expect(d.includedOrders).toBe(1);
    expect(d.unlimited).toBe(false);
    expect(d.ordersUsed).toBeGreaterThanOrEqual(2);
    expect(d.overageOrders).toBe(d.ordersUsed - 1);
    expect(d.overageChargeINR).toBe(Math.round((d.ordersUsed - 1) * 2.5 * 100) / 100);
    expect(d.licenseState).toBe('active');
    expect(d.priceLocked).toBe(false);
    expect(d.daysUntilExpiry).toBeGreaterThan(0);
    expect(d.istDay).toBeGreaterThanOrEqual(1);
    expect(d.istDay).toBeLessThanOrEqual(d.istDaysInMonth);
  });

  it('falls back to unlimited when plan fields are NULL (legacy license)', async () => {
    const { error: setErr } = await supabaseAdmin
      .from('restaurants')
      .update({ plan_id: null, included_orders: null, overage_rate: null })
      .eq('restaurant_id', DRILL_ID);
    expect(setErr).toBeNull();

    try {
      resetLicenseCache();
      const res = await getMonthlyUsage();
      expect(res.success).toBe(true);
      expect(res.data!.planName).toBe('Legacy');
      expect(res.data!.unlimited).toBe(true);
      expect(res.data!.overageOrders).toBe(0);
      expect(res.data!.overageChargeINR).toBe(0);
    } finally {
      await supabaseAdmin
        .from('restaurants')
        .update({ plan_id: 'starter', included_orders: 1, overage_rate: 2.5 })
        .eq('restaurant_id', DRILL_ID);
      resetLicenseCache();
    }
  });

  it('rejects usage fetch for non-admin sessions', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const res = await getMonthlyUsage();
    expect(res.success).toBe(false);
    expect(res.data).toBeUndefined();
  });
});
