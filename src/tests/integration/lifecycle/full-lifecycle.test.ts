import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createOrder } from '@/app/actions/orderActions';
import { acceptOrder as ownerAcceptOrder, markFoodReady, dispatchOrder } from '@/app/actions/ownerActions';
import { updateOrderStatus } from '@/app/actions/adminActions';
import {
  loginRider,
  acceptOrder as riderAcceptOrder,
  startRiding,
  markOrderAsDeliveredRider,
  getRiderPickupOtp,
  verifyPickupOtpByOwner,
} from '@/app/actions/riderActions';
import { getOrdersByPhone } from '@/app/actions/trackActions';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category } from '@/types/menu';
import bcrypt from 'bcryptjs';

// Mock only the cookie/session gates. Rider JWT helpers pass through for real
// so loginRider -> acceptOrder -> startRiding -> delivered runs the real auth chain.
const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    verifyCustomerSession: authMocks.verifyCustomerSession,
    verifyAdminSession: authMocks.verifyAdminSession,
  };
});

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
    get: vi.fn().mockImplementation((name: string) => {
      if (name === 'admin_session') return { value: 'mock-admin-token' };
      return undefined;
    }),
    delete: vi.fn(),
  }),
}));

// Routing is not under test here — the end-to-end order lifecycle is. Stub the
// Routes action at the module boundary (same pattern as
// license/trial-lifecycle.drill.test.ts) so the suite does not depend on a
// billable Google Routes key being enabled for the environment.
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
  getGoogleMapsRouteDataForAddress: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

const TAG = `life${Date.now().toString(36)}`;
const TEST_PHONE = String(9800000000 + (Date.now() % 100000000));
const RIDER_A_PHONE = `LIFE-A-${TAG}`;
const RIDER_B_PHONE = `LIFE-B-${TAG}`;
const RIDER_PASSWORD = 'life-test-pass-123';

describe('Full Lifecycle: customer -> owner -> rider -> delivered', () => {
  let orderId: string | null = null;
  let riderAId: string | null = null;
  let riderBId: string | null = null;
  let riderAToken: string | null = null;
  let menuItemId: string | null = null;
  let menuPrice = 0;
  let baseDeliveries = 0;
  let baseEarnings = 0;
  let originalE2E: string | undefined;

  beforeAll(async () => {
    originalE2E = process.env.E2E_MODE;
    process.env.E2E_MODE = 'true';
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: TEST_PHONE, orderIds: [] } });
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the lifecycle fixture');
    const { data: deploymentTenant, error: tenantError } = await supabase
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !deploymentTenant) {
      throw new Error(`Deployment tenant not found: ${tenantError?.message}`);
    }
    tenantRef.id = deploymentTenant.id;

    // Cheapest available menu item drives the COD fixture (price tamper-proof).
    const { data: menuItem, error: menuError } = await supabase
      .from('menu_items')
      .select('id, price')
      .eq('restaurant_id', tenantRef.id)
      .eq('is_available', true)
      .order('price', { ascending: true })
      .limit(1)
      .single();
    if (menuError || !menuItem) throw new Error(`No available menu item: ${menuError?.message}`);
    menuItemId = menuItem.id;
    menuPrice = Number(menuItem.price);

    const hashedPassword = await bcrypt.hash(RIDER_PASSWORD, 10);
    const { data: riders, error: riderError } = await supabase
      .from('riders')
      .insert([
        { name: `LIFE-A-${TAG}`, phone: RIDER_A_PHONE, username: `life_a_${TAG}`.toLowerCase(), password_hash: hashedPassword, is_active: true, is_online: true },
        { name: `LIFE-B-${TAG}`, phone: RIDER_B_PHONE, username: `life_b_${TAG}`.toLowerCase(), password_hash: hashedPassword, is_active: true, is_online: true },
      ])
      .select('id, phone, total_deliveries, total_earnings');
    if (riderError || !riders || riders.length !== 2) throw new Error(`Failed to mint temp riders: ${riderError?.message}`);
    riderAId = riders.find((r) => r.phone === RIDER_A_PHONE)!.id;
    riderBId = riders.find((r) => r.phone === RIDER_B_PHONE)!.id;
    baseDeliveries = Number(riders.find((r) => r.phone === RIDER_A_PHONE)!.total_deliveries || 0);
    baseEarnings = Number(riders.find((r) => r.phone === RIDER_A_PHONE)!.total_earnings || 0);

    const { error: membershipError } = await supabase.from('rider_memberships').insert(
      ([riderAId, riderBId].filter(Boolean) as string[]).map((riderId) => ({
        restaurant_id: tenantRef.id,
        rider_id: riderId,
        status: 'active',
      })),
    );
    if (membershipError) throw new Error(`Failed to create rider memberships: ${membershipError.message}`);
  });

  afterAll(async () => {
    process.env.E2E_MODE = originalE2E;
    if (orderId) {
      await supabase.from('order_items').delete().eq('order_id', orderId);
      await supabase.from('orders').delete().eq('id', orderId);
    }
    if (riderAId || riderBId) {
      const ids = [riderAId, riderBId].filter(Boolean) as string[];
      await supabase.from('rider_settlements').delete().in('rider_id', ids);
      await supabase.from('rider_locations').delete().in('rider_id', ids);
      await supabase.from('riders').delete().in('id', ids);
    }
  });

  it('customer places COD order -> confirmed, server-side price wins', async () => {
    const { data: menuItem } = await supabase
      .from('menu_items')
      .select('id')
      .eq('restaurant_id', tenantRef.id)
      .eq('is_available', true)
      .order('price', { ascending: true })
      .limit(1)
      .single();

    const result = await createOrder({
      customer_name: `LIFE Customer ${TAG}`,
      customer_phone: TEST_PHONE,
      delivery_address: 'Lifecycle Street, Test City',
      payment_method: 'cod',
      items: [{ id: menuItem!.id, name: 'Lifecycle Item', price: 1, category: 'Main Course' as Category, tags: [], is_available: true, quantity: 1 }],
      total_amount: 1,
      lat: 24.79,
      lng: 85.01,
    });
    expect(result.success, JSON.stringify(result)).toBe(true);
    orderId = (result as { success: true; data: { id: string } }).data?.id || null;
    expect(orderId).toBeTruthy();

    const { data: order } = await supabase.from('orders').select('order_status, payment_method, payment_status').eq('id', orderId as string).single();
    expect(order?.order_status).toBe('confirmed');
    expect(order?.payment_method).toBe('cod');
    expect(order?.payment_status).toBe('pending');

    // Client sent price 1 — DB must hold the real menu price (anti-tamper).
    const { data: items } = await supabase.from('order_items').select('price_at_order, quantity').eq('order_id', orderId as string);
    expect(items).toHaveLength(1);
    expect(Number(items![0].price_at_order)).toBe(menuPrice);
  }, 60000);

  it('illegal jump confirmed -> ready is rejected', async () => {
    const result = await updateOrderStatus(orderId as string, 'ready');
    expect(result.success).toBe(false);
  }, 30000);

  it('owner accepts -> preparing with deadline', async () => {
    const result = await ownerAcceptOrder(orderId as string);
    expect(result.success).toBe(true);

    const { data: order } = await supabase.from('orders').select('order_status, accepted_at, prep_deadline').eq('id', orderId as string).single();
    expect(order?.order_status).toBe('preparing');
    expect(order?.accepted_at).toBeTruthy();
    expect(order?.prep_deadline).toBeTruthy();
  }, 60000);

  it('owner marks food ready -> ready', async () => {
    const result = await markFoodReady(orderId as string);
    expect(result.success).toBe(true);

    const { data: order } = await supabase.from('orders').select('order_status, food_ready_at').eq('id', orderId as string).single();
    expect(order?.order_status).toBe('ready');
    expect(order?.food_ready_at).toBeTruthy();
  }, 30000);

  it('dispatch without a rider succeeds via the owner path (Gap 1 rev.)', async () => {
    // Separate fixture: the lifecycle order below stays on the rider path.
    const created = await createOrder({
      customer_name: `LIFE Riderless ${TAG}`,
      customer_phone: TEST_PHONE,
      delivery_address: 'Riderless Street, Test City',
      payment_method: 'cod',
      items: [{ id: menuItemId as string, name: 'Lifecycle Item', price: 1, category: 'Main Course' as Category, tags: [], is_available: true, quantity: 1 }],
      total_amount: 1,
      lat: 24.79,
      lng: 85.01,
    });
    expect(created.success).toBe(true);
    const fixtureId = (created as { success: true; data: { id: string } }).data?.id || null;
    expect(fixtureId).toBeTruthy();

    expect((await ownerAcceptOrder(fixtureId as string)).success).toBe(true);
    expect((await markFoodReady(fixtureId as string)).success).toBe(true);

    const result = await dispatchOrder(fixtureId as string);
    expect(result.success).toBe(true);
    expect((result as { dispatchedVia?: string }).dispatchedVia).toBe('owner');

    const { data: row } = await supabase
      .from('orders')
      .select('order_status, manual_dispatch, rider_id, rider_started_at')
      .eq('id', fixtureId as string)
      .single();
    expect(row?.order_status).toBe('out_for_delivery');
    expect(row?.manual_dispatch).toBe(true);
    expect(row?.rider_id).toBeNull();
    expect(row?.rider_started_at).toBeTruthy();

    await supabase.from('order_items').delete().eq('order_id', fixtureId as string);
    await supabase.from('orders').delete().eq('id', fixtureId as string);
  }, 60000);

  it('rider logs in for real (bcrypt + JWT)', async () => {
    const result = await loginRider(RIDER_A_PHONE, RIDER_PASSWORD);
    expect(result.success).toBe(true);
    riderAToken = (result as { success: true; token: string }).token;
    expect(typeof riderAToken).toBe('string');
  }, 30000);

  it('rider accepts with real token -> assigned + earning', async () => {
    const result = await riderAcceptOrder(riderAToken as string, orderId as string, riderAId as string);
    expect(result.success).toBe(true);

    const { data: order } = await supabase.from('orders').select('rider_id, rider_accepted_at, rider_earning').eq('id', orderId as string).single();
    expect(order?.rider_id).toBe(riderAId);
    expect(order?.rider_accepted_at).toBeTruthy();
    expect(Number(order?.rider_earning)).toBeGreaterThan(0);
  }, 60000);

  it('second rider double-accept is rejected (FCFS atomic gate)', async () => {
    const loginB = await loginRider(RIDER_B_PHONE, RIDER_PASSWORD);
    expect(loginB.success).toBe(true);
    const tokenB = (loginB as { success: true; token: string }).token;
    const result = await riderAcceptOrder(tokenB, orderId as string, riderBId as string);
    expect(result.success).toBe(false);
  }, 60000);

  it('owner dispatches -> awaiting_pickup_otp + manual_dispatch', async () => {
    const result = await dispatchOrder(orderId as string);
    expect(result.success).toBe(true);

    const { data: order } = await supabase.from('orders').select('order_status, manual_dispatch').eq('id', orderId as string).single();
    expect(order?.order_status).toBe('awaiting_pickup_otp');
    expect(order?.manual_dispatch).toBe(true);
  }, 30000);

  it('owner verifies the rider-shown code -> out_for_delivery + proof (flip)', async () => {
    const { data: otpRow } = await supabase
      .from('order_pickup_otps')
      .select('otp_code, otp_code_enc')
      .eq('order_id', orderId as string)
      .single();
    const read = await getRiderPickupOtp(riderAToken as string, orderId as string, riderAId as string);
    expect(read.success).toBe(true);
    const code = read.data?.otp as string;
    expect(code).toBeTruthy();
    expect(otpRow?.otp_code).toMatch(/^[0-9a-f]{64}$/); // VC-2.4a: DB remains hash-only
    // A SHA-256 hex digest can legitimately start with a digit, so `/^\d/` was
    // flaky (it failed whenever the hash began 0-9). Assert the stored value is
    // not the plaintext OTP the rider received instead.
    expect(otpRow?.otp_code).not.toBe(code);

    const { data: beforeVerify } = await supabase
      .from('orders')
      .select('rider_started_at')
      .eq('id', orderId as string)
      .single();
    const riderStartedAtBefore = beforeVerify?.rider_started_at ?? null;
    expect(riderStartedAtBefore).toBeTruthy();

    const verify = await verifyPickupOtpByOwner(orderId as string, code);
    expect(verify.success).toBe(true);

    const { data: order } = await supabase.from('orders').select('order_status, rider_started_at, pickup_otp_verified_at').eq('id', orderId as string).single();
    expect(order?.order_status).toBe('out_for_delivery');
    expect(order?.pickup_otp_verified_at).toBeTruthy();
    // rider_started_at was written at dispatch; the owner verification must not touch it.
    expect(order?.rider_started_at).toBe(riderStartedAtBefore);

    // deliver_order also requires the rider GPS at the drop location.
    await supabase.from('riders').update({ current_location: { lat: 24.79, lng: 85.01 } }).eq('id', riderAId as string);
  }, 45000);

  it('startRiding stays idempotent once out_for_delivery', async () => {
    const result = await startRiding(riderAToken as string, orderId as string, riderAId as string, 24.7975, 85.01);
    expect(result.success).toBe(true);
  }, 30000);

  it('rider delivers -> delivered, stats settled', async () => {
    const result = await markOrderAsDeliveredRider(riderAToken as string, orderId as string, riderAId as string);
    expect(result.success).toBe(true);

    const { data: order } = await supabase.from('orders').select('order_status, delivered_at').eq('id', orderId as string).single();
    expect(order?.order_status).toBe('delivered');
    expect(order?.delivered_at).toBeTruthy();

    const { data: rider } = await supabase.from('riders').select('total_deliveries, total_earnings').eq('id', riderAId as string).single();
    expect(Number(rider?.total_deliveries)).toBe(baseDeliveries + 1);
    expect(Number(rider?.total_earnings)).toBeGreaterThan(baseEarnings);
  }, 60000);

  it('customer tracking shows the delivered order', async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: TEST_PHONE, orderIds: [orderId as string] },
    });
    const orders = await getOrdersByPhone(TEST_PHONE);
    const found = orders.find((o) => o.id === orderId);
    expect(found).toBeTruthy();
    expect(found?.order_status).toBe('delivered');
  }, 30000);
});
