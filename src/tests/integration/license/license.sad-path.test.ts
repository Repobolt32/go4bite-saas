import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import {
  DRILL_ID,
  isCentralLicenseConfigured,
  tomorrow,
  yesterday,
  tenDaysAgo,
  seedCentralRow,
  restoreTestRow,
  readTestRow,
  anonCentralFetch,
  validCodInput,
  countOrdersThisMonth,
} from './license-helpers';
import { checkLicense, parsePlanExpiryMs, resetLicenseCache } from '@/lib/license';
import { logger } from '@/lib/logger';
import dotenv from 'dotenv';
dotenv.config();

// Real license layer against the central DB; mocks only for the clone DB,
// auth session, headers and rate limit — same pattern as the drill test.

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockEq: vi.fn(),
  mockNeq: vi.fn(),
  mockIn: vi.fn(),
  mockIs: vi.fn(),
  mockGte: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  cookieSet: vi.fn(),
  headerGet: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/razorpayCredentials', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/razorpayCredentials')>();
  return {
    ...actual,
    getDeploymentTenantId: vi.fn().mockResolvedValue('test-tenant-uuid'),
    resetRazorpayTenantCache: vi.fn(),
  };
});

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
  verifyAdminSession: authMocks.verifyAdminSession,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    set: mocks.cookieSet,
    get: vi.fn(),
    delete: vi.fn(),
  }),
  headers: vi.fn().mockResolvedValue({
    get: mocks.headerGet,
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

import { createOrder } from '@/app/actions/orderActions';
import { login } from '@/app/actions/authActions';
import { getMonthlyUsage } from '@/app/actions/usageActions';

function alertCalls(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls
    .map((c) => c.map(String).join(' '))
    .filter((line) => line.includes('[license][ALERT]'));
}

if (!isCentralLicenseConfigured) {
  console.warn(
    '[integration] license sad path SKIPPED — set NEXT_PUBLIC_LICENSE_URL, NEXT_PUBLIC_LICENSE_ANON_KEY and CENTRAL_SUPABASE_SERVICE_ROLE_KEY to run it'
  );
}

describe.skipIf(!isCentralLicenseConfigured)('license sad path (live central DB)', () => {
  let currentTable = '';
  const originalEnv: Record<string, string | undefined> = {};
  let liveMonthOrders = 0;
  const chain = {
    select: mocks.mockSelect,
    eq: mocks.mockEq,
    neq: mocks.mockNeq,
    in: mocks.mockIn,
    is: mocks.mockIs,
    gte: mocks.mockGte,
    single: mocks.mockSingle,
  };

  beforeEach(async () => {
    for (const key of [
      'NEXT_PUBLIC_RESTO_ID',
      'NEXT_PUBLIC_LICENSE_URL',
      'NEXT_PUBLIC_LICENSE_ANON_KEY',
      'NEXT_PUBLIC_RESTO_LAT',
      'NEXT_PUBLIC_RESTO_LNG',
      'LICENSE_FAIL_MODE',
    ]) {
      originalEnv[key] = process.env[key];
    }
    process.env.NEXT_PUBLIC_RESTO_ID = DRILL_ID;
    if (!process.env.NEXT_PUBLIC_LICENSE_URL) throw new Error('NEXT_PUBLIC_LICENSE_URL missing in beforeEach');
    if (!process.env.NEXT_PUBLIC_LICENSE_ANON_KEY) throw new Error('NEXT_PUBLIC_LICENSE_ANON_KEY missing');
    process.env.NEXT_PUBLIC_RESTO_LAT = '24.79';
    process.env.NEXT_PUBLIC_RESTO_LNG = '85.01';
    delete process.env.LICENSE_FAIL_MODE;

    resetLicenseCache();
    liveMonthOrders = (await countOrdersThisMonth()).all;

    currentTable = '';
    mocks.mockFrom.mockReset();
    mocks.mockSelect.mockReset();
    mocks.mockSingle.mockReset();
    mocks.mockEq.mockReset();
    mocks.mockNeq.mockReset();
    mocks.mockIn.mockReset();
    mocks.mockIs.mockReset();
    mocks.mockGte.mockReset();
    mocks.mockRpc.mockReset();
    mocks.cookieSet.mockReset();
    mocks.headerGet.mockReset();
    authMocks.verifyCustomerSession.mockReset();
    authMocks.signCustomerSession.mockReset();
    authMocks.verifyAdminSession.mockReset();
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '9876543210', orderIds: [] } });
    authMocks.signCustomerSession.mockResolvedValue('mock-jwt');
    authMocks.verifyAdminSession.mockResolvedValue({ success: true });
    mocks.headerGet.mockReturnValue('127.0.0.1');

    mocks.mockFrom.mockImplementation((table: string) => {
      currentTable = table;
      return chain as unknown as ReturnType<typeof mocks.mockFrom>;
    });
    mocks.mockSelect.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockSelect>);
    mocks.mockNeq.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockNeq>);
    mocks.mockIs.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockIs>);
    mocks.mockGte.mockResolvedValue({ count: liveMonthOrders, error: null });
    mocks.mockEq.mockImplementation(() => {
      if (currentTable === 'offers') {
        return Promise.resolve({ data: [], error: null }) as unknown as ReturnType<typeof mocks.mockEq>;
      }
      return chain as unknown as ReturnType<typeof mocks.mockEq>;
    });
    mocks.mockIn.mockImplementation(() => {
      if (currentTable === 'menu_items') {
        return Promise.resolve({ data: [{ id: 'item1', price: 200 }], error: null }) as unknown as ReturnType<typeof mocks.mockIn>;
      }
      return chain as unknown as ReturnType<typeof mocks.mockIn>;
    });
    mocks.mockSingle.mockResolvedValue({
      data: { id: 'order-1', online_status: true, payment_status: 'pending', total_amount: 400, razorpay_order_id: null, customer_phone: '9876543210', order_status: 'confirmed' },
      error: null,
    });
    mocks.mockRpc.mockResolvedValue({ data: 'order-1', error: null });
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(originalEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    resetLicenseCache();
  });

  afterAll(async () => {
    try {
      await restoreTestRow();
      resetLicenseCache();
    } catch {
      // best-effort
    }
  });

  it('S1: expired + locked → order blocked with "temporarily unavailable"', async () => {
    await seedCentralRow({ active: false, plan_expiry: tenDaysAgo() });
    resetLicenseCache();
    const result = await createOrder(validCodInput);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('temporarily unavailable');
  });

  it('S2: grace → owner login is allowed after the B2 fix', async () => {
    await seedCentralRow({ active: true, plan_expiry: yesterday() });
    resetLicenseCache();
    const { state } = await checkLicense();
    expect(state).toBe('grace');
    const result = await login(process.env.ADMIN_PASSWORD as string);
    expect(result.success).toBe(true);
    expect(mocks.cookieSet).toHaveBeenCalled();
  });

  it('S3: just-renewed (was locked) → order succeeds immediately, not after 6h (B1)', async () => {
    await seedCentralRow({ active: false, plan_expiry: tenDaysAgo() });
    resetLicenseCache();
    const blocked = await createOrder(validCodInput);
    expect(blocked.success).toBe(false);

    // No resetLicenseCache here — that is the point of the regression.
    await seedCentralRow({ active: true, plan_expiry: tomorrow() });
    const renewed = await createOrder(validCodInput);
    expect(renewed.success).toBe(true);
  });

  it('S4: license URL unreachable → order allowed (fail-open) and an alert fires (A1)', async () => {
    process.env.NEXT_PUBLIC_LICENSE_URL = 'https://dead-license-host.invalid';
    resetLicenseCache();
    const errSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const result = await createOrder(validCodInput);
      expect(result.success).toBe(true);
      const alerts = alertCalls(errSpy);
      expect(alerts.some((a) => a.includes('fail_open'))).toBe(true);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('S5: RESTO_ID with no central row → locked blackout + alert (B3)', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'no-such-resto-id-drill';
    resetLicenseCache();
    const errSpy = vi.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      const result = await createOrder(validCodInput);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toContain('temporarily unavailable');
      const alerts = alertCalls(errSpy);
      expect(alerts.some((a) => a.includes('locked'))).toBe(true);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('S6: plan_expiry = NULL → fail_open (orders flow) — flagged free-forever loophole', async () => {
    await seedCentralRow({ active: true, plan_expiry: null });
    resetLicenseCache();
    try {
      const { state } = await checkLicense();
      expect(state).toBe('fail_open');
      const result = await createOrder(validCodInput);
      expect(result.success).toBe(true);
    } finally {
      await restoreTestRow();
      resetLicenseCache();
    }
  });

  it('S7: garbage expiry string → fail_open', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify([{ plan_expiry: 'garbage', active: true }]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    try {
      const { state } = await checkLicense();
      expect(state).toBe('fail_open');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('S8: anon key cannot UPDATE the license table (0-row probe) (C2)', async () => {
    const res = await anonCentralFetch('restaurants?restaurant_id=eq.no-such-row', {
      method: 'PATCH',
      body: JSON.stringify({ active: false }),
    });
    expect([401, 403]).toContain(res.status);
  });

  it('S9: anon key SELECT is accepted (decision: server-side read only) (C1)', async () => {
    const res = await anonCentralFetch(`restaurants?restaurant_id=eq.${DRILL_ID}&select=*`);
    expect(res.status).toBe(200);
    const rows = (await res.json()) as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveProperty('plan_expiry');
    expect(rows[0]).toHaveProperty('active');
  });

  it('S10: cancelled orders COUNT toward the monthly quota (decision #1)', async () => {
    const counts = await countOrdersThisMonth();
    const res = await getMonthlyUsage();
    expect(res.success).toBe(true);
    expect(res.data!.ordersUsed).toBe(counts.all);
    // Decision #1 is about the query shape, not today's data: the only filter
    // is `deleted_at IS NULL`; any status filter would exclude cancelled
    // orders from the quota. Asserted here so the guard is non-vacuous even
    // when the drill month has zero cancelled orders.
    expect(mocks.mockIs).toHaveBeenCalledWith('deleted_at', null);
    const statusFilters = mocks.mockEq.mock.calls.filter((c) => String(c[0]).includes('order_status'));
    expect(statusFilters).toEqual([]);
  });

  it('S11: mid-month downgrade → row included_orders wins, overage uses it (decision #9)', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow(), plan_id: 'growth', included_orders: 250, overage_rate: 2.5 });
    resetLicenseCache();
    try {
      const res = await getMonthlyUsage();
      expect(res.success).toBe(true);
      const d = res.data!;
      expect(d.planName).toBe('Growth');
      expect(d.includedOrders).toBe(250);
      expect(d.overageOrders).toBe(Math.max(0, liveMonthOrders - 250));
      expect(d.overageChargeINR).toBe(Math.round(Math.max(0, liveMonthOrders - 250) * 2.5 * 100) / 100);
    } finally {
      await restoreTestRow();
      resetLicenseCache();
    }
  });

  it('S12: price_locked=true → statement marks locked and falls back to code price (no stored column yet)', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow(), price_locked: true });
    resetLicenseCache();
    try {
      const res = await getMonthlyUsage();
      expect(res.success).toBe(true);
      expect(res.data!.priceLocked).toBe(true);
      expect(res.data!.priceINR).toBe(999);
    } finally {
      await seedCentralRow({ active: true, plan_expiry: tomorrow(), price_locked: false });
      resetLicenseCache();
    }
  });

  it('S13: lock moment is 23:59:59 IST regardless of server TZ (B4)', () => {
    expect(new Date(parsePlanExpiryMs('2026-09-28')).toISOString()).toBe('2026-09-28T18:29:59.000Z');
  });

  it('S14: LICENSE_FAIL_MODE=closed + dead license host → fail-open still wins (documented footgun, B5)', async () => {
    process.env.LICENSE_FAIL_MODE = 'closed';
    process.env.NEXT_PUBLIC_LICENSE_URL = 'https://dead-license-host.invalid';
    resetLicenseCache();
    const result = await createOrder(validCodInput);
    // getLicenseState never rejects (it fails open internally), so the
    // LICENSE_FAIL_MODE=closed branch in orderActions is unreachable today.
    expect(result.success).toBe(true);
  });

  it('S15: row included_orders wins over plan_id definition (decision #9)', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow(), plan_id: 'pro', included_orders: 5, overage_rate: 2.5 });
    resetLicenseCache();
    try {
      const res = await getMonthlyUsage();
      expect(res.success).toBe(true);
      const d = res.data!;
      expect(d.planId).toBe('pro');
      expect(d.includedOrders).toBe(5);
      expect(d.unlimited).toBe(false);
    } finally {
      await restoreTestRow();
      resetLicenseCache();
    }
  });

  it('S16: plan columns missing → legacy/unlimited and a warning is logged (A4)', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow(), plan_id: null, included_orders: null, overage_rate: null });
    resetLicenseCache();
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      const res = await getMonthlyUsage();
      expect(res.success).toBe(true);
      expect(res.data!.planName).toBe('Legacy');
      expect(res.data!.unlimited).toBe(true);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('plan columns'));
    } finally {
      warnSpy.mockRestore();
      await restoreTestRow();
      resetLicenseCache();
    }
  });

  it('S17: clone provisioning checklist → row exists, expiry set, plan set', async () => {
    const row = await readTestRow();
    expect(row).not.toBeNull();
    expect(row!.plan_expiry).toBeTruthy();
    expect(row!.plan_id).toBeTruthy();
    expect(row!.included_orders).not.toBeNull();
  });
});
