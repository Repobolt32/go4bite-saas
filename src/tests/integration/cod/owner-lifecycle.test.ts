import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createOrder } from '@/app/actions/orderActions';
import { acceptOrder, markFoodReady, dispatchOrder } from '@/app/actions/ownerActions';
import { acceptOrder as riderAcceptOrder, getRiderPickupOtp, verifyPickupOtpByOwner, markOrderAsDeliveredRider } from '@/app/actions/riderActions';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category } from '@/types/menu';
import bcrypt from 'bcryptjs';

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
  verifyRiderSession: vi.fn(),
  verifyRiderToken: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
  verifyAdminSession: authMocks.verifyAdminSession,
  verifyRiderSession: authMocks.verifyRiderSession,
  verifyRiderToken: authMocks.verifyRiderToken,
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
    get: vi.fn().mockImplementation((name: string) => {
      if (name === 'admin_session') return { value: 'mock-admin-token' };
      return undefined;
    }),
    delete: vi.fn(),
  }),
}));

// Routing is not under test here — the owner/rider lifecycle is. Stub the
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

describe('COD Integration: Owner Lifecycle', () => {
  let testOrderId: string | null = null;
  let testRiderId: string | null = null;
  let originalE2E: string | undefined;
  let testMenuItem: { id: string; name: string; price: number } | null = null;
  const TEST_PREFIX = 'INT_OWNER_LC';

  beforeAll(async () => {
    originalE2E = process.env.E2E_MODE;
    process.env.E2E_MODE = 'true';
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '9999999999' } });
    authMocks.signCustomerSession.mockResolvedValue('mock-token');
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const legacyTenantId = process.env.NEXT_PUBLIC_RESTO_ID;
    if (!legacyTenantId) throw new Error('NEXT_PUBLIC_RESTO_ID is required for the owner lifecycle fixture');
    const { data: tenant, error: tenantError } = await supabase
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', legacyTenantId)
      .single();
    if (tenantError || !tenant) {
      throw new Error(`Deployment tenant not found: ${tenantError?.message}`);
    }
    tenantRef.id = tenant.id as string;

    const { data: menuItem, error: menuError } = await supabase
      .from('menu_items')
      .select('id, name, price')
      .eq('restaurant_id', tenantRef.id)
      .eq('is_available', true)
      .limit(1)
      .single();
    if (menuError || !menuItem) throw new Error(`No available menu item for owner lifecycle: ${menuError?.message}`);
    testMenuItem = { id: menuItem.id, name: menuItem.name, price: Number(menuItem.price) };

    // Create a test rider for assignment
    const hashedPassword = await bcrypt.hash('testpass', 10);
    const { data: rider, error } = await supabase
      .from('riders')
      .insert({
        name: `${TEST_PREFIX}_Rider`,
        phone: `${TEST_PREFIX}_PHONE`,
        username: `${TEST_PREFIX}_user`,
        password_hash: hashedPassword,
        is_active: true,
        is_online: true,
      })
      .select()
      .single();

    if (error || !rider) throw new Error(`Failed to create test rider: ${error?.message}`);
    testRiderId = rider.id;

    // deliver_order/record_rider_location require an active tenant membership (P3).
    const { error: membershipError } = await supabase.from('rider_memberships').insert({
      restaurant_id: tenantRef.id,
      rider_id: testRiderId,
      status: 'active',
    });
    if (membershipError) throw new Error(`Failed to create rider membership: ${membershipError.message}`);

    authMocks.verifyRiderSession.mockResolvedValue({ success: true, session: { id: testRiderId, restaurantId: tenantRef.id } });
    authMocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: testRiderId, phone: `${TEST_PREFIX}_PHONE`, name: `${TEST_PREFIX}_Rider`, restaurantId: tenantRef.id } });
  });

  afterAll(async () => {
    process.env.E2E_MODE = originalE2E;
    if (testOrderId) {
      await supabase.from('order_items').delete().eq('order_id', testOrderId);
      await supabase.from('orders').delete().eq('id', testOrderId);
    }
    if (testRiderId) {
      await supabase.from('rider_settlements').delete().eq('rider_id', testRiderId);
      await supabase.from('rider_locations').delete().eq('rider_id', testRiderId);
      await supabase.from('riders').delete().eq('id', testRiderId);
    }
  });

  it('should flow confirmed -> preparing -> ready -> dispatch -> out_for_delivery -> delivered', async () => {
    const item = testMenuItem!;
    // 1. Create COD order (confirmed)
    const input = {
      customer_name: `${TEST_PREFIX}_Customer`,
      customer_phone: '9800000004',
      delivery_address: 'Lifecycle Street, Test City',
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

    const createResult = await createOrder(input);
    expect(createResult.success, JSON.stringify(createResult)).toBe(true);
    if (!createResult.success) {
      console.error('[owner-lifecycle.test.ts] createOrder failed:', createResult.error);
    }
    testOrderId = createResult.data?.id || null;
    expect(testOrderId).toBeTruthy();

    // Verify initial state: confirmed
    const { data: initialOrder } = await supabase
      .from('orders')
      .select('order_status, payment_method, payment_status')
      .eq('id', testOrderId as string)
      .single();

    expect(initialOrder?.order_status).toBe('confirmed');
    expect(initialOrder?.payment_method).toBe('cod');
    expect(initialOrder?.payment_status).toBe('pending');

    // 2. Owner accepts -> preparing
    const acceptResult = await acceptOrder(testOrderId as string);
    expect(acceptResult.success).toBe(true);

    const { data: preparingOrder } = await supabase
      .from('orders')
      .select('order_status, accepted_at, prep_deadline')
      .eq('id', testOrderId as string)
      .single();

    expect(preparingOrder?.order_status).toBe('preparing');
    expect(preparingOrder?.accepted_at).toBeTruthy();
    expect(preparingOrder?.prep_deadline).toBeTruthy();

    // 3. Rider accepts order (assigns rider_id)
    const riderAcceptResult = await riderAcceptOrder('mock-rider-token', testOrderId as string, testRiderId as string);
    expect(riderAcceptResult.success).toBe(true);

    const { data: riderAssignedOrder } = await supabase
      .from('orders')
      .select('rider_id, rider_phone, rider_accepted_at')
      .eq('id', testOrderId as string)
      .single();

    expect(riderAssignedOrder?.rider_id).toBe(testRiderId);
    expect(riderAssignedOrder?.rider_accepted_at).toBeTruthy();

    // 4. Owner marks food ready -> ready
    const readyResult = await markFoodReady(testOrderId as string);
    expect(readyResult.success).toBe(true);

    const { data: readyOrder } = await supabase
      .from('orders')
      .select('order_status, food_ready_at')
      .eq('id', testOrderId as string)
      .single();

    expect(readyOrder?.order_status).toBe('ready');
    expect(readyOrder?.food_ready_at).toBeTruthy();

    // 5. Owner dispatches -> manual_dispatch = true
    const dispatchResult = await dispatchOrder(testOrderId as string);
    expect(dispatchResult.success).toBe(true);

    const { data: dispatchedOrder } = await supabase
      .from('orders')
      .select('manual_dispatch, order_status')
      .eq('id', testOrderId as string)
      .single();

    expect(dispatchedOrder?.manual_dispatch).toBe(true);
    expect(dispatchedOrder?.order_status).toBe('awaiting_pickup_otp'); // OTP gate before delivery

    // 6. Owner verifies the code the rider shows -> out_for_delivery + proof
    const read = await getRiderPickupOtp('mock-rider-token', testOrderId as string, testRiderId as string);
    expect(read.success).toBe(true);
    const code = read.data?.otp as string;
    expect(code).toBeTruthy();

    const { data: beforeVerify } = await supabase
      .from('orders')
      .select('rider_started_at')
      .eq('id', testOrderId as string)
      .single();
    const riderStartedAtBefore = beforeVerify?.rider_started_at ?? null;
    expect(riderStartedAtBefore).toBeTruthy();

    const startResult = await verifyPickupOtpByOwner(testOrderId as string, code);
    expect(startResult.success).toBe(true);

    const { data: outForDeliveryOrder } = await supabase
      .from('orders')
      .select('order_status, rider_started_at, pickup_otp_verified_at')
      .eq('id', testOrderId as string)
      .single();

    expect(outForDeliveryOrder?.order_status).toBe('out_for_delivery');
    expect(outForDeliveryOrder?.pickup_otp_verified_at).toBeTruthy();
    // rider_started_at was written at dispatch; the owner verification must not touch it.
    expect(outForDeliveryOrder?.rider_started_at).toBe(riderStartedAtBefore);

    // deliver_order also requires the rider GPS at the drop location.
    await supabase.from('riders').update({ current_location: { lat: 24.79, lng: 85.01 } }).eq('id', testRiderId as string);

    // 7. Rider marks delivered -> delivered
    const deliverResult = await markOrderAsDeliveredRider('mock-rider-token', testOrderId as string, testRiderId as string);
    expect(deliverResult.success).toBe(true);

    const { data: deliveredOrder } = await supabase
      .from('orders')
      .select('order_status, delivered_at')
      .eq('id', testOrderId as string)
      .single();

    expect(deliveredOrder?.order_status).toBe('delivered');
    expect(deliveredOrder?.delivered_at).toBeTruthy();
  }, 30000);
});
