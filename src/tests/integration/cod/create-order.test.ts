import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createOrder } from '@/app/actions/orderActions';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category } from '@/types/menu';

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
}));

// Tenant identity is proxy-stamped in production; pin it to the deployment
// tenant so every converted action sees the tenant that owns the fixtures.
const tenantRef = vi.hoisted(() => ({ id: '' }));

vi.mock('@/lib/tenant', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/tenant')>();
  return { ...actual, requireTenantId: async () => tenantRef.id };
});

vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers()),
  cookies: vi.fn().mockResolvedValue({
    set: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
  }),
}));

// Routing is not under test here — the COD order DB flow is. Stub the Routes
// action at the module boundary (same pattern as
// license/trial-lifecycle.drill.test.ts) so the suite does not depend on a
// billable Google Routes key being enabled for the environment.
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
  getGoogleMapsRouteDataForAddress: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

describe('COD Integration: Create Order', () => {
  let testOrderId: string | null = null;
  const TEST_PHONE = '9800000001';
  let originalE2E: string | undefined;
  let testMenuItem: { id: string; name: string; price: number } | null = null;

  beforeAll(async () => {
    originalE2E = process.env.E2E_MODE;
    process.env.E2E_MODE = 'true';
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: TEST_PHONE } });
    authMocks.signCustomerSession.mockResolvedValue('mock-token');

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the COD fixture');
    const { data: tenant, error: tenantError } = await supabase
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) {
      throw new Error(`Deployment tenant not found: ${tenantError?.message}`);
    }
    tenantRef.id = tenant.id as string;

    const { data: menuItem, error } = await supabase
      .from('menu_items')
      .select('id, name, price')
      .eq('restaurant_id', tenantRef.id)
      .eq('is_available', true)
      .limit(1)
      .single();
    if (error || !menuItem) throw new Error(`No available menu item for COD test: ${error?.message}`);
    testMenuItem = { id: menuItem.id, name: menuItem.name, price: Number(menuItem.price) };
  });

  afterAll(async () => {
    process.env.E2E_MODE = originalE2E;
    if (testOrderId) {
      await supabase.from('order_items').delete().eq('order_id', testOrderId);
      await supabase.from('orders').delete().eq('id', testOrderId);
    }
  });

  it('should create a real COD order with status confirmed and persist items', async () => {
    const item = testMenuItem!;
    const input = {
      customer_name: 'COD Create Test',
      customer_phone: TEST_PHONE,
      delivery_address: '123 Integration Lane',
      payment_method: 'cod' as const,
      items: [
        {
          id: item.id,
          name: item.name,
          price: item.price,
          category: 'Main Course' as Category,
          tags: [],
          is_available: true,
          quantity: 2,
        },
      ],
      total_amount: item.price * 2,
      lat: 24.79,
      lng: 85.01,
    };

    const result = await createOrder(input);
    expect(result.success, JSON.stringify(result)).toBe(true);
    testOrderId = result.data?.id || null;
    expect(testOrderId).toBeTruthy();

    // Verify order record
    const { data: order, error: orderError } = await supabase
      .from('orders')
      .select('*')
      .eq('id', testOrderId as string)
      .single();

    expect(orderError).toBeNull();
    expect(order).not.toBeNull();
    expect(order!.order_status).toBe('confirmed');
    expect(order!.payment_method).toBe('cod');
    expect(order!.payment_status).toBe('pending');
    expect(order!.customer_name).toBe('COD Create Test');
    expect(order!.customer_phone).toBe(TEST_PHONE);

    // Verify order_items persisted
    const { data: items, error: itemsError } = await supabase
      .from('order_items')
      .select('*')
      .eq('order_id', testOrderId as string);

    expect(itemsError).toBeNull();
    expect(items).not.toBeNull();
    expect(items!).toHaveLength(1);
    expect(items![0].quantity).toBe(2);
    expect(Number(items![0].price_at_order)).toBe(item.price);
  }, 15000);
});
