// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  ip: '203.0.113.7',
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn() }),
  headers: vi.fn(async () => ({
    get: (name: string) => (name === 'x-real-ip' ? mocks.ip : null),
  })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom, rpc: mocks.mockRpc },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn().mockResolvedValue({ success: true, session: { phone: '9876543210', orderIds: [] } }),
  signCustomerSession: vi.fn().mockResolvedValue('token'),
  verifyAdminSession: vi.fn().mockResolvedValue({ success: false }),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2, durationSeconds: 300 }),
  getGoogleMapsRouteDataForAddress: vi.fn(),
}));

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {},
  getDeploymentTenantId: vi.fn().mockResolvedValue('resto-1'),
  resolveRazorpayCredentials: vi.fn().mockResolvedValue({
    keyId: 'rzp_test_unit',
    keySecret: 'secret',
    webhookSecret: 'whsec',
  }),
}));

// Deliberately NOT mocking @/lib/rateLimit: this test proves the real limiter
// is wired into createOrder with the composite IP + phone keys.
import { createOrder, type OrderInput } from '@/app/actions/orderActions';

function stubDb() {
  mocks.mockFrom.mockImplementation(() => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.in = () => chain;
    chain.is = () => chain;
    chain.maybeSingle = () => Promise.resolve({ data: null, error: null });
    chain.single = () => Promise.resolve({ data: null, error: null });
    chain.then = (resolve: (val: unknown) => void) =>
      Promise.resolve({ data: [], error: null }).then(resolve);
    return chain;
  });
}

function orderInput(phone: string): OrderInput {
  return {
    customer_name: 'Burner',
    customer_phone: phone,
    delivery_address: '123 Street',
    payment_method: 'cod',
    items: [{ id: 'item-1', quantity: 1 }],
    lat: 12.93,
    lng: 77.63,
  };
}

describe('VC-5.4 composite IP + phone order rate limit', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    mocks.ip = '203.0.113.7';
    process.env.VERCEL = '1';
    process.env.NEXT_PUBLIC_ENABLE_COD = 'true';
    stubDb();
  });

  it('caps order creation per IP even when every call uses a different phone', async () => {
    for (let i = 0; i < 10; i++) {
      mocks.ip = '203.0.113.7';
      const res = await createOrder(orderInput(`90000000${10 + i}`));
      expect(res.error ?? '').not.toMatch(/too many/i);
    }

    mocks.ip = '203.0.113.7';
    const callsBefore = mocks.mockFrom.mock.calls.length;
    const blocked = await createOrder(orderInput('9111111111'));

    expect(blocked.success).toBe(false);
    expect(blocked.error).toMatch(/too many/i);
    // Blocked before any DB access → no order rows, items, or RPC writes.
    expect(mocks.mockFrom.mock.calls.length).toBe(callsBefore);
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('still lets a different IP order after another IP hit its cap', async () => {
    for (let i = 0; i < 11; i++) {
      mocks.ip = '203.0.113.7';
      await createOrder(orderInput(`90000000${10 + i}`));
    }

    mocks.ip = '198.51.100.9';
    const other = await createOrder(orderInput('9222222222'));

    expect(other.error ?? '').not.toMatch(/too many/i);
  });
});
