import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { resetLicenseCache } from '@/lib/license';
import type { OrderInput } from '@/app/actions/orderActions';
import dotenv from 'dotenv';
dotenv.config();

// NO vi.mock('@/lib/license') — real getLicenseState / getPublicLicenseState against central DB.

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
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

import { createOrder } from '@/app/actions/orderActions';
import { getPublicLicenseState } from '@/app/actions/licenseActions';

function daysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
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

/**
 * Trial lifecycle drill — exercises the full licensed → grace → locked → renewal cycle
 * against the real central license DB (test-drill-resto row only).
 *
 * Prereqs: NEXT_PUBLIC_LICENSE_URL + CENTRAL_SUPABASE_SERVICE_ROLE_KEY in env.
 * Skipped automatically when licensing envs are missing (CI without secrets) — the
 * drill is a manual/privileged check, not a gate for `npm run test`.
 *
 * Steps:
 *  1. Licensed (active=true, expiry +7d)  → order succeeds.
 *  2. Grace   (active=true, expiry -1d)   → order succeeds.
 *  3. Locked  (active=false, expiry -10d)  → order rejected (temporarily unavailable).
 *  4. Renewed (active=true, expiry +7d)    → order succeeds; getPublicLicenseState reports unlocked.
 */
const hasLiveLicenseEnv = Boolean(
  process.env.NEXT_PUBLIC_LICENSE_URL && process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY
);
const maybeDescribe = hasLiveLicenseEnv ? describe : describe.skip;

maybeDescribe('trial lifecycle drill (live central license)', () => {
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
    originalEnv.NEXT_PUBLIC_RESTO_LAT = process.env.NEXT_PUBLIC_RESTO_LAT;
    originalEnv.NEXT_PUBLIC_RESTO_LNG = process.env.NEXT_PUBLIC_RESTO_LNG;
    process.env.NEXT_PUBLIC_RESTO_ID = 'test-drill-resto';
    process.env.NEXT_PUBLIC_RESTO_LAT = '24.79';
    process.env.NEXT_PUBLIC_RESTO_LNG = '85.01';
    if (!process.env.NEXT_PUBLIC_LICENSE_URL) throw new Error('NEXT_PUBLIC_LICENSE_URL missing');
    if (!process.env.NEXT_PUBLIC_LICENSE_ANON_KEY) throw new Error('NEXT_PUBLIC_LICENSE_ANON_KEY missing');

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
    try {
      await seedCentralRow({ active: true, plan_expiry: daysFromNow(1) });
      resetLicenseCache();
    } catch {
      // best-effort restore
    }
  });

  it('step 1 — licensed (active, expiry +7d): order succeeds', async () => {
    await seedCentralRow({ active: true, plan_expiry: daysFromNow(7) });
    resetLicenseCache();
    const r = await createOrder(validCodInput);
    expect(r.success).toBe(true);
  });

  it('step 2 — grace (active, expiry -1d): order succeeds', async () => {
    await seedCentralRow({ active: true, plan_expiry: daysFromNow(-1) });
    resetLicenseCache();
    const r = await createOrder(validCodInput);
    expect(r.success).toBe(true);
  });

  it('step 3 — locked (inactive, expiry -10d): order rejected + public state reports locked', async () => {
    await seedCentralRow({ active: false, plan_expiry: daysFromNow(-10) });
    resetLicenseCache();
    const r = await createOrder(validCodInput);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error).toContain('temporarily unavailable');

    // Public license state should also be locked; cache TTL forced by reseed above.
    const pub = await getPublicLicenseState();
    expect(pub.locked).toBe(true);
  });

  it('step 4 — renewed (active, expiry +7d): order succeeds + public state reports unlocked', async () => {
    await seedCentralRow({ active: true, plan_expiry: daysFromNow(7) });
    resetLicenseCache();
    const r = await createOrder(validCodInput);
    expect(r.success).toBe(true);

    const pub = await getPublicLicenseState();
    expect(pub.locked).toBe(false);
  });
});
