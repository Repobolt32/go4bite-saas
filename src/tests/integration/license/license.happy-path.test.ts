import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import {
  DRILL_ID,
  isCentralLicenseConfigured,
  tomorrow,
  yesterday,
  seedCentralRow,
  restoreTestRow,
  validCodInput,
  countOrdersThisMonth,
} from './license-helpers';
import { checkLicense, resetLicenseCache } from '@/lib/license';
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

if (!isCentralLicenseConfigured) {
  console.warn(
    '[integration] license happy path SKIPPED — set NEXT_PUBLIC_LICENSE_URL, NEXT_PUBLIC_LICENSE_ANON_KEY and CENTRAL_SUPABASE_SERVICE_ROLE_KEY to run it'
  );
}

describe.skipIf(!isCentralLicenseConfigured)('license happy path (live central DB)', () => {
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

  it('H1: paid + active → customer COD order succeeds', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow() });
    resetLicenseCache();
    const result = await createOrder(validCodInput);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data?.id).toBe('order-1');
  });

  it('H2: paid + active → owner can log in', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow() });
    resetLicenseCache();
    const result = await login(process.env.ADMIN_PASSWORD as string);
    expect(result.success).toBe(true);
    expect(mocks.cookieSet).toHaveBeenCalledWith('admin_session', expect.any(String), expect.objectContaining({ httpOnly: true }));
  });

  it('H3: over quota → order STILL succeeds (billing only)', async () => {
    const monthOrders = await countOrdersThisMonth();
    expect(monthOrders.all).toBeGreaterThan(0);
    await seedCentralRow({ active: true, plan_expiry: tomorrow(), included_orders: 0 });
    resetLicenseCache();
    try {
      const result = await createOrder(validCodInput);
      expect(result.success).toBe(true);
      if (result.success) expect(result.data?.id).toBe('order-1');
    } finally {
      await restoreTestRow();
      resetLicenseCache();
    }
  });

  it('H4: statement math = plan fee + extra orders × ₹2.50', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow(), included_orders: 1, overage_rate: 2.5 });
    resetLicenseCache();
    const res = await getMonthlyUsage();
    expect(res.success).toBe(true);
    const d = res.data!;
    expect(d.priceINR).toBe(999);
    expect(d.ordersUsed).toBe(liveMonthOrders);
    expect(d.includedOrders).toBe(1);
    expect(d.overageOrders).toBe(Math.max(0, liveMonthOrders - 1));
    expect(d.overageChargeINR).toBe(Math.round(Math.max(0, liveMonthOrders - 1) * 2.5 * 100) / 100);
    const statementTotal = (d.priceINR ?? 0) + d.overageChargeINR;
    expect(statementTotal).toBe(999 + d.overageChargeINR);
  });

  it('H5: expired within grace → customer order succeeds', async () => {
    await seedCentralRow({ active: true, plan_expiry: yesterday() });
    resetLicenseCache();
    const { state } = await checkLicense();
    expect(state).toBe('grace');
    const result = await createOrder(validCodInput);
    expect(result.success).toBe(true);
  });

  it('H6: renewed before expiry → nothing changes for customers', async () => {
    await seedCentralRow({ active: true, plan_expiry: tomorrow() });
    resetLicenseCache();
    const first = await createOrder(validCodInput);
    expect(first.success).toBe(true);

    await seedCentralRow({ active: true, plan_expiry: tomorrow() });
    resetLicenseCache();
    const renewal = await checkLicense();
    expect(renewal.state).toBe('active');
    const second = await createOrder(validCodInput);
    expect(second.success).toBe(true);
  });
});
