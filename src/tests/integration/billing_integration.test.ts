import { createOrder } from '@/app/actions/orderActions';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category, CartItem } from '@/types/menu';
import { vi } from 'vitest';

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: vi.fn().mockResolvedValue({ success: true, session: { phone: '9800000001' } }),
  signCustomerSession: vi.fn().mockResolvedValue('mock-token'),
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

// Routing is not under test here — the order/payment DB flow is. Stub the
// Routes action at the module boundary (same pattern as
// license/trial-lifecycle.drill.test.ts) so the suite does not depend on a
// billable Google Routes key being enabled for the environment.
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
  getGoogleMapsRouteDataForAddress: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

const isDBConfigured = 
  process.env.NEXT_PUBLIC_SUPABASE_URL && 
  !process.env.NEXT_PUBLIC_SUPABASE_URL.includes('your-project') &&
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY &&
  !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY.includes('your-anon-key');

describe.skipIf(!isDBConfigured)('Billing Infrastructure Integration', () => {
  let createdOrderId: string | null = null;
  const TEST_PHONE = '9800000001';

  it('should capture correct item prices on order creation', async () => {
    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the billing fixture');
    const { data: tenant, error: tenantError } = await supabase
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) {
      throw new Error(`Deployment tenant not found: ${tenantError?.message}`);
    }
    tenantRef.id = tenant.id as string;

    // 1. Arrange: Get a real menu item to ensure trigger has something to look up
    const { data: menuItem, error: menuError } = await supabase
      .from('menu_items')
      .select('*')
      .eq('restaurant_id', tenantRef.id)
      .limit(1)
      .single();
    
    expect(menuError).toBeNull();
    if (!menuItem) throw new Error('No menu items found for test');

    const input = {
      customer_name: 'Test Billing User',
      customer_phone: TEST_PHONE,
      delivery_address: '123 Integration Lane',
      payment_method: 'online' as const,
      lat: 24.79,
      lng: 85.01,
      items: [
        { 
          id: menuItem.id,
          name: menuItem.name,
          price: Number(menuItem.price),
          category: (menuItem.category || 'Other') as Category,
          category_id: menuItem.category_id || undefined,
          tags: Array.isArray(menuItem.tags) ? (menuItem.tags as string[]) : [],
          is_available: !!menuItem.is_available,
          quantity: 2
        } as CartItem
      ],
      total_amount: (Number(menuItem.price) || 0) * 2
    };

    // 2. Act: Create the order
    const result = await createOrder(input);
    expect(result.success, JSON.stringify(result)).toBe(true);
    createdOrderId = result.data?.id || null;
    if (!createdOrderId) throw new Error('Order creation failed to return ID');

    // 3. Assert: Verify the audit-proof records in the database
    // A. Verify the Order record
    const { data: order, error: fetchOrderError } = await supabase
      .from('orders')
      .select('*')
      .eq('id', createdOrderId as string)
      .single();
    
    expect(fetchOrderError).toBeNull();
    if (!order) throw new Error('Order not found after creation');
    // friendly_id is optional on the template schema (no generator migration);
    // the UI falls back to an id slice when null. Assert shape only when set.
    const friendlyId = order.friendly_id as string | null;
    expect(friendlyId === null || typeof friendlyId === 'string').toBe(true);
    console.log(`[Test] Friendly ID: ${friendlyId ?? '(null -> UI fallback)'}`);

    // B. Verify the Order Items (Relational)
    const { data: items, error: fetchItemsError } = await supabase
      .from('order_items')
      .select('*')
      .eq('order_id', createdOrderId as string);
    
    expect(fetchItemsError).toBeNull();
    expect(items).not.toBeNull();
    expect(items!).toHaveLength(1);
    
    const capturedItem = items![0];
    expect(capturedItem.menu_item_id).toBe(menuItem.id);
    expect(capturedItem.quantity).toBe(2);
    
    // THE MOST IMPORTANT ASSERTION: Price must match menu price at insertion
    // (Handled by the tr_capture_price_at_order trigger)
    expect(Number(capturedItem.price_at_order)).toBe(Number(menuItem.price));
    console.log(`[Test] Captured Price at Order: ${capturedItem.price_at_order} (Menu Price: ${menuItem.price})`);

  }, 15000); // Allow for network/DB latency

  afterAll(async () => {
    if (createdOrderId) {
      console.log(`Cleaning up test order ${createdOrderId}...`);
      await supabase.from('order_items').delete().eq('order_id', createdOrderId);
      await supabase.from('orders').delete().eq('id', createdOrderId);
    }
  });
});
