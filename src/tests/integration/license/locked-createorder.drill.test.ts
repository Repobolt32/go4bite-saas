import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { resetLicenseCache } from '@/lib/license';
import { getIstBillingMonthStart } from '@/lib/plans';
import type { OrderInput } from '@/app/actions/orderActions';
import dotenv from 'dotenv';
dotenv.config();

// NO vi.mock('@/lib/license') — real getLicenseState against central DB

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockEq: vi.fn(),
  mockNeq: vi.fn(),
  mockIn: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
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
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    set: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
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

function tenDaysAgo(): string {
  const d = new Date();
  d.setDate(d.getDate() - 10);
  return d.toISOString().slice(0, 10);
}

function yesterday(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().slice(0, 10);
}

function tomorrow(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

async function seedCentralRow(row: {
  plan_expiry: string;
  active: boolean;
  included_orders?: number;
}): Promise<void> {
  const urlBase = process.env.NEXT_PUBLIC_LICENSE_URL;
  const serviceKey = process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY;
  if (!urlBase || !serviceKey) throw new Error('Missing CENTRAL_SUPABASE_SERVICE_ROLE_KEY or NEXT_PUBLIC_LICENSE_URL for seed');
  const url = `${urlBase}/rest/v1/restaurants?restaurant_id=eq.test-drill-resto`;
  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`seedCentralRow PATCH failed ${res.status} ${txt}`);
  }
}

async function countOrdersThisMonth(): Promise<number> {
  const urlBase = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SECRET_KEY;
  if (!urlBase || !serviceKey) throw new Error('Missing Supabase env for order count');
  const since = getIstBillingMonthStart();
  const res = await fetch(
    `${urlBase}/rest/v1/orders?select=id&created_at=gte.${encodeURIComponent(since)}&deleted_at=is.null&limit=1`,
    { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, Prefer: 'count=exact' } }
  );
  if (!res.ok) throw new Error(`order count failed ${res.status}`);
  const total = (res.headers.get('content-range') ?? '').split('/')[1];
  return total ? parseInt(total, 10) : 0;
}

const validCodInput: OrderInput = {
  customer_name: 'Drill User',
  customer_phone: '9876543210',
  delivery_address: '123 Drill Street, Test City',
  payment_method: 'cod',
  items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 2 } as unknown as OrderInput['items'][number]],
  total_amount: 400,
  lat: 24.79,
  lng: 85.01,
} as unknown as OrderInput;

// The drill needs the live central license project; skip explicitly when the
// env is absent (same contract as trial-lifecycle.drill.test.ts).
const isCentralLicenseConfigured = Boolean(
  process.env.NEXT_PUBLIC_LICENSE_URL &&
    process.env.NEXT_PUBLIC_LICENSE_ANON_KEY &&
    process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY
);

if (!isCentralLicenseConfigured) {
  console.warn(
    '[integration] locked createOrder drill SKIPPED — set NEXT_PUBLIC_LICENSE_URL, NEXT_PUBLIC_LICENSE_ANON_KEY and CENTRAL_SUPABASE_SERVICE_ROLE_KEY to run it'
  );
}

describe.skipIf(!isCentralLicenseConfigured)('locked createOrder gate (live license drill)', () => {
  let currentTable = '';
  const originalEnv: Record<string, string | undefined> = {};
  const chain = {
    select: mocks.mockSelect,
    eq: mocks.mockEq,
    neq: mocks.mockNeq,
    in: mocks.mockIn,
    single: mocks.mockSingle,
  };

  beforeEach(() => {
    originalEnv.NEXT_PUBLIC_RESTO_ID = process.env.NEXT_PUBLIC_RESTO_ID;
    originalEnv.NEXT_PUBLIC_LICENSE_URL = process.env.NEXT_PUBLIC_LICENSE_URL;
    originalEnv.NEXT_PUBLIC_LICENSE_ANON_KEY = process.env.NEXT_PUBLIC_LICENSE_ANON_KEY;
    originalEnv.NEXT_PUBLIC_RESTO_LAT = process.env.NEXT_PUBLIC_RESTO_LAT;
    originalEnv.NEXT_PUBLIC_RESTO_LNG = process.env.NEXT_PUBLIC_RESTO_LNG;
    originalEnv.CENTRAL_SUPABASE_SERVICE_ROLE_KEY = process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY;
    // Use real central DB identity — do NOT dummy the license envs
    process.env.NEXT_PUBLIC_RESTO_ID = 'test-drill-resto';
    // NEXT_PUBLIC_LICENSE_URL and ANON already from .env (real); keep them
    if (!process.env.NEXT_PUBLIC_LICENSE_URL) throw new Error('NEXT_PUBLIC_LICENSE_URL missing in beforeEach');
    if (!process.env.NEXT_PUBLIC_LICENSE_ANON_KEY) throw new Error('NEXT_PUBLIC_LICENSE_ANON_KEY missing');
    process.env.NEXT_PUBLIC_RESTO_LAT = '24.79';
    process.env.NEXT_PUBLIC_RESTO_LNG = '85.01';

    resetLicenseCache();

    currentTable = '';
    mocks.mockFrom.mockReset();
    mocks.mockSelect.mockReset();
    mocks.mockSingle.mockReset();
    mocks.mockEq.mockReset();
    mocks.mockNeq.mockReset();
    mocks.mockIn.mockReset();
    mocks.mockRpc.mockReset();
    authMocks.verifyCustomerSession.mockReset();
    authMocks.signCustomerSession.mockReset();
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '9876543210', orderIds: [] } });
    authMocks.signCustomerSession.mockResolvedValue('mock-jwt');

    mocks.mockFrom.mockImplementation((table: string) => {
      currentTable = table;
      return chain as unknown as ReturnType<typeof mocks.mockFrom>;
    });
    mocks.mockSelect.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockSelect>);
    mocks.mockNeq.mockReturnValue(chain as unknown as ReturnType<typeof mocks.mockNeq>);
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
    // Leave test row in active+tomorrow state
    try {
      await seedCentralRow({ active: true, plan_expiry: tomorrow() });
      resetLicenseCache();
    } catch {
      // best-effort
    }
  });

  it('rejects COD createOrder when central row is locked', async () => {
    await seedCentralRow({ active: false, plan_expiry: tenDaysAgo() });
    resetLicenseCache();
    const result = await createOrder(validCodInput);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('temporarily unavailable');
    }
  });

  it('accepts COD createOrder during grace', async () => {
    await seedCentralRow({ active: true, plan_expiry: yesterday() });
    resetLicenseCache();
    const result = await createOrder(validCodInput);
    expect(result.success).toBe(true);
    expect(result.data?.id).toBe('order-1');
  });

  it('accepts COD createOrder while the restaurant is over its monthly quota', async () => {
    const monthOrders = await countOrdersThisMonth();
    expect(monthOrders).toBeGreaterThan(0);

    // included_orders = 0 while real orders exist → over quota. Quota is
    // billing-only (credit-system.md Rule 1) so the order must still succeed.
    await seedCentralRow({ active: true, plan_expiry: tomorrow(), included_orders: 0 });
    resetLicenseCache();
    try {
      const result = await createOrder(validCodInput);
      expect(result.success).toBe(true);
      expect(result.data?.id).toBe('order-1');
    } finally {
      await seedCentralRow({ active: true, plan_expiry: tomorrow(), included_orders: 1 });
      resetLicenseCache();
    }
  });
});
