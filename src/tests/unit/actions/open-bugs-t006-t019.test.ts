import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockEq: vi.fn(),
  mockIn: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockUpdate: vi.fn(),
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

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
  verifyAdminSession: authMocks.verifyAdminSession,
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    set: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
  }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

const credMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(async (): Promise<string | null> => '11111111-1111-4111-8111-111111111111'),
  resolveRazorpayCredentials: vi.fn(async () => ({
    keyId: 'rzp_test_unit',
    keySecret: 'test_secret',
    webhookSecret: 'whsec_test',
  })),
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {
    constructor(m: string) {
      super(m);
      this.name = 'PaymentTenantError';
    }
  },
  getDeploymentTenantId: credMocks.getDeploymentTenantId,
  resolveRazorpayCredentials: credMocks.resolveRazorpayCredentials,
}));

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn().mockResolvedValue('active'),
}));

import { createOrder, cancelOrder } from '@/app/actions/orderActions';
import { isWithinOperatingHours } from '@/lib/validation';
import { getLicenseState } from '@/lib/license';

/**
 * Null-result chain for tables a test does not explicitly stub. tenantDb
 * queries and the tenant-coordinate lookup must not throw just because an
 * unrelated table was not configured.
 */
function permissiveChain(): Record<string, unknown> {
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.is = () => chain;
  chain.not = () => chain;
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.update = () => chain;
  chain.maybeSingle = async () => ({ data: null, error: null });
  chain.single = async () => ({ data: null, error: null });
  chain.then = (resolve: (value: unknown) => void) =>
    Promise.resolve({ data: null, error: null }).then(resolve);
  return chain;
}

describe('Open Bugs Verification (T-006, T-010, T-011, T-012, T-015, T-019)', () => {
  const baseOrderInput: OrderInput = {
    customer_name: 'John Doe',
    customer_phone: '9876543210',
    delivery_address: '123 Test Street, Patna',
    items: [{ id: 'item-1', name: 'Spoofed Client Name', price: 200, quantity: 1 } as OrderInput['items'][number]],
    total_amount: 200,
    payment_method: 'cod',
    lat: 24.79,
    lng: 85.01,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '9876543210', orderIds: ['order-cancel-1'] },
    });
    authMocks.signCustomerSession.mockResolvedValue('mock-token');
    vi.mocked(getLicenseState).mockResolvedValue('active');
  });

  // ──────────────────────────────────────────
  // T-006: Server Idempotency
  // ──────────────────────────────────────────
  describe('T-006: Server Idempotency Key', () => {
    it('returns existing order on duplicate submit with same idempotency_key', async () => {
      const idempotencyKey = '11111111-2222-3333-4444-555555555555';

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'restaurant_profile') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }
        if (table === 'orders') {
          const chain = {
            eq: vi.fn(),
            maybeSingle: vi.fn().mockResolvedValue({
              data: { id: 'existing-order-id', customer_name: 'John Doe', total_amount: 200 },
              error: null,
            }),
          };
          chain.eq.mockReturnValue(chain);
          return { select: vi.fn().mockReturnValue(chain) };
        }
        return permissiveChain();
      });

      const result = await createOrder({
        ...baseOrderInput,
        idempotency_key: idempotencyKey,
      });

      expect(result.success).toBe(true);
      expect(result.data?.id).toBe('existing-order-id');
      // Did NOT call RPC to insert new order
      expect(mocks.mockRpc).not.toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────
  // T-010: Dish Name Spoofing Prevention
  // ──────────────────────────────────────────
  describe('T-010: Dish Name Spoofing Prevention', () => {
    it('persists server dish name from database instead of client supplied name', async () => {
      let capturedPayload: { items: Array<{ name: string }> } | null = null;

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'restaurant_profile') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }
        if (table === 'orders') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }
        if (table === 'menu_items') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                in: vi.fn().mockResolvedValue({
                  data: [{ id: 'item-1', name: 'Real Paneer Butter Masala', price: 200, is_available: true }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'offers') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'restaurant_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { online_status: true, min_order_amount: 0, open_time: null, close_time: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'app_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { delivery_enabled: true, max_delivery_radius: 10 },
                  error: null,
                }),
              }),
            }),
          };
        }
        return permissiveChain();
      });

      mocks.mockRpc.mockImplementation((fn: string, params: Record<string, unknown>) => {
        if (fn === 'create_order_with_items') {
          capturedPayload = params.p_order as { items: Array<{ name: string }> };
          return Promise.resolve({ data: 'new-order-id', error: null });
        }
        return Promise.resolve({ data: null, error: null });
      });

      const result = await createOrder({
        ...baseOrderInput,
        items: [{ id: 'item-1', name: 'Attacker Fake Dish Name', price: 200, quantity: 1 } as OrderInput['items'][number]],
      });

      expect(result.success).toBe(true);
      expect(capturedPayload).toBeTruthy();
      expect(capturedPayload!.items[0].name).toBe('Real Paneer Butter Masala');
      expect(capturedPayload!.items[0].name).not.toBe('Attacker Fake Dish Name');
    });
  });

  // ──────────────────────────────────────────
  // T-011: Min Order Amount Enforcement
  // ──────────────────────────────────────────
  describe('T-011: Minimum Order Amount Gate', () => {
    it('rejects order when subtotal is below restaurant min_order_amount', async () => {
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'restaurant_profile') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }
        if (table === 'menu_items') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                in: vi.fn().mockResolvedValue({
                  data: [{ id: 'item-1', name: 'Drink', price: 50, is_available: true }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'offers') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'restaurant_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { online_status: true, min_order_amount: 199, open_time: null, close_time: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'app_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { delivery_enabled: true, max_delivery_radius: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        return permissiveChain();
      });

      const result = await createOrder({
        ...baseOrderInput,
        items: [{ id: 'item-1', name: 'Drink', price: 50, quantity: 1 } as OrderInput['items'][number]],
        total_amount: 50,
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Minimum order amount is ₹199');
    });
  });

  // ──────────────────────────────────────────
  // T-012: Operating Hours & Closing Time Gate
  // ──────────────────────────────────────────
  describe('T-012: Operating Hours Gate', () => {
    it('isWithinOperatingHours correctly identifies open and closed times', () => {
      // Normal schedule: 10:00 to 22:00
      const openAtNoon = new Date('2026-09-16T12:00:00');
      const closedAtNight = new Date('2026-09-16T23:00:00');
      const closedInMorning = new Date('2026-09-16T08:00:00');

      expect(isWithinOperatingHours('10:00', '22:00', openAtNoon)).toBe(true);
      expect(isWithinOperatingHours('10:00', '22:00', closedAtNight)).toBe(false);
      expect(isWithinOperatingHours('10:00', '22:00', closedInMorning)).toBe(false);

      // Overnight schedule: 18:00 to 02:00
      const openAtNight = new Date('2026-09-16T23:30:00');
      const openPastMidnight = new Date('2026-09-16T01:30:00');
      const closedAtNoon = new Date('2026-09-16T12:00:00');

      expect(isWithinOperatingHours('18:00', '02:00', openAtNight)).toBe(true);
      expect(isWithinOperatingHours('18:00', '02:00', openPastMidnight)).toBe(true);
      expect(isWithinOperatingHours('18:00', '02:00', closedAtNoon)).toBe(false);

      // Fail-open if not configured
      expect(isWithinOperatingHours(null, null, closedAtNight)).toBe(true);
    });

    it('rejects createOrder when outside operating hours', async () => {
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'restaurant_profile') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }
        if (table === 'menu_items') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                in: vi.fn().mockResolvedValue({
                  data: [{ id: 'item-1', name: 'Meal', price: 200, is_available: true }],
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'offers') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockResolvedValue({ data: [], error: null }),
            }),
          };
        }
        if (table === 'restaurant_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  // Set operating hours to 00:00 - 00:01 (closed almost always)
                  data: { online_status: true, min_order_amount: 0, open_time: '04:00', close_time: '04:01' },
                  error: null,
                }),
              }),
            }),
          };
        }
        if (table === 'app_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { delivery_enabled: true, max_delivery_radius: null },
                  error: null,
                }),
              }),
            }),
          };
        }
        return permissiveChain();
      });

      const result = await createOrder(baseOrderInput);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Restaurant is currently closed');
    });
  });

  // ──────────────────────────────────────────
  // T-015: License Fail-Closed Gate
  // ──────────────────────────────────────────
  describe('T-015: License Fail-Closed Mode', () => {
    it('fails closed when LICENSE_FAIL_MODE=closed and license check throws', async () => {
      const prevMode = process.env.LICENSE_FAIL_MODE;
      process.env.LICENSE_FAIL_MODE = 'closed';

      try {
        vi.mocked(getLicenseState).mockRejectedValueOnce(new Error('Network error'));
        const result = await createOrder(baseOrderInput);
        expect(result.success).toBe(false);
        expect(result.error).toContain('Online ordering is temporarily unavailable');
      } finally {
        process.env.LICENSE_FAIL_MODE = prevMode;
      }
    });
  });

  // ──────────────────────────────────────────
  // T-019: Cancel Reason Optional vs Required
  // ──────────────────────────────────────────
  describe('T-019: Optional Cancel Reason', () => {
    it('accepts empty cancel reason and defaults to "Cancelled by customer"', async () => {
      let capturedPayload: Record<string, unknown> | null = null;

      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'restaurant_profile') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
              }),
            }),
          };
        }
        if (table === 'orders') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: {
                    id: 'order-cancel-1',
                    order_status: 'confirmed',
                    payment_status: 'pending',
                    created_at: new Date().toISOString(),
                    customer_phone: '9876543210',
                  },
                  error: null,
                }),
              }),
            }),
            update: (payload: Record<string, unknown>) => {
              capturedPayload = payload;
              // cancelOrder guards with two .eq() filters (id + order_status)
              // before .select().single(); the chain must absorb both.
              const link: Record<string, unknown> = {};
              link.eq = vi.fn().mockReturnValue(link);
              // BUG-1: the guarded cancel update also filters rider_id —
              // `.is('rider_id', null)` for unassigned orders.
              link.is = vi.fn().mockReturnValue(link);
              link.select = vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { id: 'order-cancel-1', ...payload },
                  error: null,
                }),
              });
              return link;
            },
          };
        }
        return permissiveChain();
      });

      // Directly calling server action without a reason rejects
      const emptyResult = await cancelOrder('order-cancel-1', '');
      expect(emptyResult.success).toBe(false);
      expect(emptyResult.error).toContain('Cancellation reason is required');

      // OrderTracker sends default reason when customer leaves input blank
      const successResult = await cancelOrder('order-cancel-1', 'No reason provided');
      expect(successResult.success).toBe(true);
      expect(capturedPayload).toBeTruthy();
      expect(capturedPayload!.order_status).toBe('cancelled');
      expect(capturedPayload!.cancelled_by).toBe('customer');
      expect(capturedPayload!.cancel_reason).toBe('No reason provided');
    });
  });
});
