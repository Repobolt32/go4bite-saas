// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SignJWT } from 'jose';
import { hkdfSync } from 'node:crypto';

const ORDER_ID = '11111111-1111-1111-1111-111111111111';
const VICTIM_PHONE = '9876543210';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  cookieStore: new Map<string, string>(),
  cookieOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: (name: string) => {
      const value = mocks.cookieStore.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string, options: Record<string, unknown>) => {
      mocks.cookieStore.set(name, value);
      mocks.cookieOptions.push(options);
    },
  }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/tenant', async () => {
  const actual = await vi.importActual<typeof import('@/lib/tenant')>('@/lib/tenant');
  return {
    ...actual,
    getTenantSlugFromHeaders: vi.fn().mockResolvedValue('test-slug'),
    requireTenant: vi.fn().mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      slug: 'test-slug',
      name: 'Test Restaurant',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    }),
  };
});

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2, durationSeconds: 300 }),
  getGoogleMapsRouteDataForAddress: vi.fn().mockResolvedValue({ distanceKm: 2, durationSeconds: 300 }),
}));

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn().mockReturnValue({ allowed: true }),
}));

import { createOrder, type OrderInput } from '@/app/actions/orderActions';
import { signCustomerSession, verifyCustomerSession } from '@/lib/auth';

function stubDb() {
  mocks.mockFrom.mockImplementation((table: string) => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.in = () => chain;
    chain.is = () => chain;
    chain.update = () => chain;
    chain.maybeSingle = () => {
      if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test', latitude: 12.9, longitude: 77.6 }, error: null });
      if (table === 'app_settings') {
        return Promise.resolve({
          data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    };
    chain.single = () => {
      if (table === 'restaurants') return Promise.resolve({ data: { id: 'resto-1', restaurant_id: 'test', latitude: 12.9, longitude: 77.6 }, error: null });
      if (table === 'restaurant_settings') {
        return Promise.resolve({
          data: { min_order_amount: 0, open_time: '00:00', close_time: '23:59' },
          error: null,
        });
      }
      if (table === 'app_settings') {
        return Promise.resolve({
          data: { delivery_enabled: true, max_delivery_radius: 10, resto_lat: 12.9, resto_lng: 77.6 },
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    };
    chain.then = (resolve: (val: unknown) => void) => {
      if (table === 'menu_items') {
        return Promise.resolve({
          data: [{ id: 'item-1', name: 'Meal', price: 200, is_available: true }],
          error: null,
        }).then(resolve);
      }
      return Promise.resolve({ data: [], error: null }).then(resolve);
    };
    return chain;
  });
}

function orderInput(phone: string): OrderInput {
  return {
    customer_name: 'Shopper',
    customer_phone: phone,
    delivery_address: '123 Street',
    payment_method: 'cod',
    items: [{ id: 'item-1', quantity: 1 }],
    lat: 12.91,
    lng: 77.61,
  };
}

/** Token shaped like the pre-hardening session (no phone_verified claim). */
async function legacyCustomerToken(phone: string, orderIds: string[]) {
  const encoder = new TextEncoder();
  // Mirror auth.ts getRoleSecret so the token passes VC-2.2 scoping but lacks
  // the VC-2.5 proof claim, exactly like cookies minted before this change.
  const roleSecret = new Uint8Array(
    hkdfSync(
      'sha256',
      encoder.encode(process.env.JWT_SECRET),
      encoder.encode('go4bite-jwt-v2'),
      encoder.encode('go4bite:customer'),
      32
    )
  );
  return new SignJWT({
    phone,
    orderIds,
    role: 'customer',
    // S4-05: the slug-routed verifier requires the token tenant to equal the
    // path tenant. The proof claim is what this legacy fixture omits.
    restaurant_id: '11111111-1111-4111-8111-111111111111',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('go4bite')
    .setAudience('go4bite:customer')
    .setExpirationTime('7d')
    .sign(roleSecret);
}

describe('VC-2.5: customer session must prove phone ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cookieStore.clear();
    mocks.cookieOptions.length = 0;
    process.env.JWT_SECRET = 'vc-2-5-test-secret-at-least-32-chars-long';
    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
    stubDb();
    mocks.mockRpc.mockResolvedValue({ data: ORDER_ID, error: null });
  });

  it('does not bind a session to an unproven phone when creating an order', async () => {
    const result = await createOrder(orderInput(VICTIM_PHONE));
    expect(result.success).toBe(true);

    const session = await verifyCustomerSession();
    expect(session.success).toBe(true);
    expect(session.session?.phone).not.toBe(VICTIM_PHONE);
    expect(session.session?.phone).toBe('');
    expect(session.session?.phoneVerified).toBe(false);
    expect(session.session?.orderIds).toContain(ORDER_ID);
  });

  it('does not extend an unverified session that claims the victim phone', async () => {
    mocks.cookieStore.set(
      'customer_session',
      await signCustomerSession(
        VICTIM_PHONE,
        ['99999999-9999-9999-9999-999999999999'],
        false,
        undefined,
        '11111111-1111-4111-8111-111111111111'
      )
    );

    const result = await createOrder(orderInput(VICTIM_PHONE));
    expect(result.success).toBe(true);

    const session = await verifyCustomerSession();
    expect(session.session?.phone).toBe('');
    expect(session.session?.phoneVerified).toBe(false);
    expect(session.session?.orderIds).not.toContain('99999999-9999-9999-9999-999999999999');
    expect(session.session?.orderIds).toContain(ORDER_ID);
  });

  it('keeps a previously proven session for the same phone', async () => {
    const existingOrder = '99999999-9999-9999-9999-999999999999';
    mocks.cookieStore.set(
      'customer_session',
      await signCustomerSession(
        VICTIM_PHONE,
        [existingOrder],
        true,
        undefined,
        '11111111-1111-4111-8111-111111111111'
      )
    );

    const result = await createOrder(orderInput(VICTIM_PHONE));
    expect(result.success).toBe(true);

    const session = await verifyCustomerSession();
    expect(session.session?.phone).toBe(VICTIM_PHONE);
    expect(session.session?.phoneVerified).toBe(true);
    expect(session.session?.orderIds).toContain(existingOrder);
    expect(session.session?.orderIds).toContain(ORDER_ID);
  });

  it('treats legacy sessions without a proof claim as unverified', async () => {
    mocks.cookieStore.set('customer_session', await legacyCustomerToken(VICTIM_PHONE, [ORDER_ID]));

    const session = await verifyCustomerSession();
    expect(session.success).toBe(true);
    expect(session.session?.phoneVerified).toBe(false);
    expect(session.session?.orderIds).toContain(ORDER_ID);
  });
});
