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

// Routing is not under test here — the offline/online COD gate is. Stub the
// Routes action at the module boundary (same pattern as
// license/trial-lifecycle.drill.test.ts) so the suite does not depend on a
// billable Google Routes key being enabled for the environment.
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
  getGoogleMapsRouteDataForAddress: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

describe('COD Integration: Offline Restaurant Rejection', () => {
  let testOrderId: string | null = null;
  let originalE2E: string | undefined;
  let testMenuItem: { id: string; name: string; price: number } | null = null;

  beforeAll(async () => {
    originalE2E = process.env.E2E_MODE;
    process.env.E2E_MODE = 'true';
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '9999999999' } });
    authMocks.signCustomerSession.mockResolvedValue('mock-token');

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the offline fixture');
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
    if (error || !menuItem) throw new Error(`No available menu item for offline test: ${error?.message}`);
    testMenuItem = { id: menuItem.id, name: menuItem.name, price: Number(menuItem.price) };
  });

  afterAll(async () => {
    process.env.E2E_MODE = originalE2E;
    if (testOrderId) {
      await supabase.from('order_items').delete().eq('order_id', testOrderId);
      await supabase.from('orders').delete().eq('id', testOrderId);
    }
    await supabase
      .from('app_settings')
      .update({ delivery_enabled: true })
      .eq('id', 'global');
    await supabase
      .from('restaurant_settings_v2')
      .upsert(
        { restaurant_id: tenantRef.id, delivery_enabled: true },
        { onConflict: 'restaurant_id' },
      );
  });

  it('should reject COD order when restaurant is offline', async () => {
    const { error: settingsError } = await supabase
      .from('restaurant_settings_v2')
      .upsert(
        { restaurant_id: tenantRef.id, delivery_enabled: false },
        { onConflict: 'restaurant_id' },
      );

    expect(settingsError).toBeNull();

    const { data: settings } = await supabase
      .from('restaurant_settings_v2')
      .select('delivery_enabled')
      .eq('restaurant_id', tenantRef.id)
      .single();

    expect(settings?.delivery_enabled).toBe(false);

    const item = testMenuItem!;
    const input = {
      customer_name: 'Offline Test',
      customer_phone: '9800000002',
      delivery_address: 'Offline Street',
      payment_method: 'cod' as const,
      items: [
        {
          id: item.id,
          name: item.name,
          price: item.price,
          category: 'Main Course' as Category,
          tags: [],
          is_available: true,
          quantity: 1,
        },
      ],
      total_amount: item.price,
      lat: 24.79,
      lng: 85.01,
    };

    const result = await createOrder(input);
    expect(result.success).toBe(false);
    expect(result.error).toContain('disabled');
  }, 15000);

  it('should allow COD order after restaurant comes back online', async () => {
    const { error: settingsError } = await supabase
      .from('restaurant_settings_v2')
      .upsert(
        { restaurant_id: tenantRef.id, delivery_enabled: true },
        { onConflict: 'restaurant_id' },
      );

    expect(settingsError).toBeNull();

    const item = testMenuItem!;
    const input = {
      customer_name: 'Online Test',
      customer_phone: '9800000003',
      delivery_address: 'Online Street',
      payment_method: 'cod' as const,
      items: [
        {
          id: item.id,
          name: item.name,
          price: item.price,
          category: 'Main Course' as Category,
          tags: [],
          is_available: true,
          quantity: 1,
        },
      ],
      total_amount: item.price,
      lat: 24.79,
      lng: 85.01,
    };

    const result = await createOrder(input);
    expect(result.success, JSON.stringify(result)).toBe(true);
    testOrderId = result.data?.id || null;
    expect(testOrderId).toBeTruthy();

    const { data: order } = await supabase
      .from('orders')
      .select('order_status')
      .eq('id', testOrderId as string)
      .single();

    expect(order?.order_status).toBe('confirmed');
  }, 15000);
});
