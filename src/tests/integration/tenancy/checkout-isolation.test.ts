/**
 * S1-02 (live database seam): two tenants price and create orders only from
 * their own catalog/settings/location. The same phone and the same idempotency
 * key at A and B produce two orders and two customer rows. Customer reads under
 * A treat B's order id as not found, and owner reads list only A's orders.
 *
 * Skips when no throwaway Supabase is configured (the CI unit job has none).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  makeAdmin,
  isDBConfigured,
  tenantTag,
  provisionTenant,
  seedCatalog,
} from './tenant-helpers';

const headerState = vi.hoisted(() => ({
  tenant: null as string | null,
  cookieSet: vi.fn(),
}));

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => {
    const headers = new Headers();
    if (headerState.tenant) headers.set('x-go4bite-tenant', headerState.tenant);
    return headers;
  }),
  cookies: vi.fn(async () => ({
    set: headerState.cookieSet,
    get: vi.fn(),
    delete: vi.fn(),
  })),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
  verifyAdminSession: authMocks.verifyAdminSession,
}));

vi.mock('@/lib/license', () => ({
  getLicenseState: vi.fn(async () => 'active'),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(async () => ({
    distanceKm: 2.5,
    durationSeconds: 300,
    polyline: null,
  })),
  getGoogleMapsRouteDataForAddress: vi.fn(async () => null),
}));

import { createOrder, type OrderInput } from '@/app/actions/orderActions';
import { getCancelPreview, getOrdersByPhone, getOrderTrackingData } from '@/app/actions/trackActions';
import { getOrdersForOwner } from '@/app/actions/ownerActions';

const tag = tenantTag();
const slugA = `zz-co-a-${tag}`;
const slugB = `zz-co-b-${tag}`;
const PHONE = '9000002001';
const SHARED_KEY = `co-shared-${tag}`;

describe.skipIf(!isDBConfigured)('S1-02: two-tenant checkout isolation (live)', () => {
  let admin: SupabaseClient;
  let tenantA = '';
  let tenantB = '';
  let itemA = '';
  let itemB = '';
  let orderA = '';
  let orderB = '';
  const createdTenants: string[] = [];

  beforeAll(async () => {
    admin = makeAdmin();

    tenantA = await provisionTenant(admin, slugA, `${tag} A`);
    tenantB = await provisionTenant(admin, slugB, `${tag} B`);
    createdTenants.push(tenantA, tenantB);

    const seededA = await seedCatalog(admin, tenantA, `${tag} A`);
    const seededB = await seedCatalog(admin, tenantB, `${tag} B`);
    itemA = seededA.itemId;
    itemB = seededB.itemId;

    // Distinct locations per tenant: pricing must use the order tenant's own.
    await admin.from('restaurants').update({ latitude: 24.79, longitude: 85.01 }).eq('id', tenantA);
    await admin.from('restaurants').update({ latitude: 19.07, longitude: 72.87 }).eq('id', tenantB);

    await admin.from('restaurant_settings_v2').insert([
      {
        restaurant_id: tenantA,
        min_order_amount: 0,
        delivery_enabled: true,
        max_delivery_radius: 50,
      },
      {
        restaurant_id: tenantB,
        min_order_amount: 0,
        delivery_enabled: true,
        max_delivery_radius: 50,
      },
    ]);

    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '', orderIds: [], phoneVerified: false },
    });
    authMocks.signCustomerSession.mockResolvedValue('signed-customer-jwt');
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    vi.stubEnv('NEXT_PUBLIC_ENABLE_COD', 'true');
  });

  afterAll(async () => {
    if (!isDBConfigured || createdTenants.length === 0) return;
    await admin.from('orders').delete().in('restaurant_id', createdTenants);
    await admin.from('restaurant_settings_v2').delete().in('restaurant_id', createdTenants);
    await admin.from('offers').delete().in('restaurant_id', createdTenants);
    await admin.from('restaurants').delete().in('id', createdTenants);
    vi.unstubAllEnvs();
  });

  const orderInput = (itemId: string): OrderInput => ({
    customer_name: 'Isolation Customer',
    customer_phone: PHONE,
    delivery_address: '42 Tenant Lane, Test City',
    items: [
      {
        id: itemId,
        name: 'Dish',
        price: 111,
        category: 'Main Course',
        tags: [],
        is_available: true,
        quantity: 1,
      },
    ],
    total_amount: 111,
    payment_method: 'cod',
    lat: 24.81,
    lng: 85.01,
    idempotency_key: SHARED_KEY,
  });

  it('creates one order per tenant for the same phone and idempotency key', async () => {
    headerState.tenant = slugA;
    const resA = await createOrder(orderInput(itemA));
    expect(resA.success).toBe(true);
    orderA = String(resA.data?.id ?? '');
    expect(orderA).toBeTruthy();

    headerState.tenant = slugB;
    const resB = await createOrder(orderInput(itemB));
    expect(resB.success).toBe(true);
    orderB = String(resB.data?.id ?? '');
    expect(orderB).toBeTruthy();

    expect(orderA).not.toBe(orderB);

    const { data: rows, error } = await admin
      .from('orders')
      .select('id, restaurant_id, order_status, customer_phone, payment_method')
      .in('id', [orderA, orderB]);
    expect(error).toBeNull();
    expect(rows).toHaveLength(2);
    const byTenant = new Map((rows ?? []).map((row) => [row.restaurant_id, row]));
    expect(byTenant.get(tenantA)?.order_status).toBe('confirmed');
    expect(byTenant.get(tenantB)?.order_status).toBe('confirmed');
    expect(byTenant.get(tenantA)?.customer_phone).toBe(PHONE);
    expect(byTenant.get(tenantB)?.customer_phone).toBe(PHONE);

    // Child rows inherit the parent tenant.
    const { data: items } = await admin
      .from('order_items')
      .select('order_id, restaurant_id')
      .in('order_id', [orderA, orderB]);
    expect(items).toHaveLength(2);
    expect(new Set((items ?? []).map((row) => row.restaurant_id))).toEqual(
      new Set([tenantA, tenantB])
    );
  });

  it('creates two per-tenant customer rows for the same phone', async () => {
    const { data: customers, error } = await admin
      .from('customers')
      .select('restaurant_id, phone')
      .eq('phone', PHONE)
      .in('restaurant_id', [tenantA, tenantB]);
    expect(error).toBeNull();
    expect(customers).toHaveLength(2);
    expect(new Set((customers ?? []).map((row) => row.restaurant_id))).toEqual(
      new Set([tenantA, tenantB])
    );
  });

  it('replays the same key inside a tenant and keeps tenants independent', async () => {
    headerState.tenant = slugA;
    const replayA = await createOrder(orderInput(itemA));
    expect(replayA.success).toBe(true);
    expect(replayA.data?.id).toBe(orderA);

    headerState.tenant = slugB;
    const replayB = await createOrder(orderInput(itemB));
    expect(replayB.success).toBe(true);
    expect(replayB.data?.id).toBe(orderB);
  });

  it("rejects tenant B's menu item at tenant A without pricing it", async () => {
    headerState.tenant = slugA;
    const res = await createOrder({
      ...orderInput(itemB),
      idempotency_key: `cross-item-${tag}`,
    });

    expect(res.success).toBe(false);
    expect(res.error).toContain('Invalid menu items');

    const { count } = await admin
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('idempotency_key', `cross-item-${tag}`);
    expect(count ?? 0).toBe(0);
  });

  it("treats tenant B's order id as not found on tenant A read paths", async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '', orderIds: [orderA, orderB], phoneVerified: false },
    });

    headerState.tenant = slugA;

    const previewB = await getCancelPreview(orderB);
    expect(previewB.success).toBe(false);

    const trackingB = await getOrderTrackingData(orderB);
    expect(trackingB.success).toBe(false);
    if (!trackingB.success) expect(trackingB.reason).toBe('not_found');

    const phoneListA = await getOrdersByPhone(PHONE);
    expect(phoneListA.map((order) => order.id)).toEqual([orderA]);

    const trackingA = await getOrderTrackingData(orderA);
    expect(trackingA.success).toBe(true);
  });

  it('owner order reads list only the path tenant orders', async () => {
    headerState.tenant = slugA;

    const res = await getOrdersForOwner();
    expect(res.success).toBe(true);
    const ids = ((res.data ?? []) as Array<{ id: string }>).map((row) => row.id);
    expect(ids).toContain(orderA);
    expect(ids).not.toContain(orderB);
  });
});
