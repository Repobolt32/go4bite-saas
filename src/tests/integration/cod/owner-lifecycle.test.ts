import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { createOrder } from '@/app/actions/orderActions';
import { acceptOrder, markFoodReady, getOrderPickupCode } from '@/app/actions/ownerActions';
import { acceptOrder as riderAcceptOrder, verifyRiderPickupCode, markOrderAsDeliveredRider } from '@/app/actions/riderActions';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { decryptDeliveryCode } from '@/lib/deliveryCode';
import { Category } from '@/types/menu';
import bcrypt from 'bcryptjs';
import { ensureRiderMembership, ensureTenantLocation, getDeploymentTenant } from '../tenancy/tenant-helpers';

const authMocks = vi.hoisted(() => ({
  verifyCustomerSession: vi.fn(),
  signCustomerSession: vi.fn(),
  verifyAdminSession: vi.fn(),
  verifyRiderSession: vi.fn(),
  verifyRiderToken: vi.fn(),
}));
const requestState = vi.hoisted(() => ({ slug: '' }));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
  verifyAdminSession: authMocks.verifyAdminSession,
  verifyRiderSession: authMocks.verifyRiderSession,
  verifyRiderToken: authMocks.verifyRiderToken,
}));

vi.mock('next/headers', () => ({
  headers: vi.fn().mockImplementation(async () => {
    const h = new Headers();
    if (requestState.slug) h.set('x-go4bite-tenant', requestState.slug);
    return h;
  }),
  cookies: vi.fn().mockResolvedValue({
    set: vi.fn(),
    get: vi.fn().mockImplementation((name: string) => {
      if (name === 'admin_session') return { value: 'mock-admin-token' };
      return undefined;
    }),
    delete: vi.fn(),
  }),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

describe('COD Integration: Owner Lifecycle', () => {
  let testOrderId: string | null = null;
  let testRiderId: string | null = null;
  let originalE2E: string | undefined;
  let testMenuItem: { id: string; name: string; price: number } | null = null;
  let tenantId = '';
  let restoreLocation: (() => Promise<void>) | null = null;
  const TEST_PREFIX = 'INT_OWNER_LC';

  beforeAll(async () => {
    originalE2E = process.env.E2E_MODE;
    process.env.E2E_MODE = 'true';
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '9999999999' } });
    authMocks.signCustomerSession.mockResolvedValue('mock-token');
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const deployment = await getDeploymentTenant(supabase);
    tenantId = deployment.id;
    requestState.slug = deployment.slug;
    restoreLocation = await ensureTenantLocation(supabase, tenantId);

    const { data: menuItem, error: menuError } = await supabase
      .from('menu_items')
      .select('id, name, price')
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
    await ensureRiderMembership(supabase, testRiderId, tenantId);

    authMocks.verifyRiderSession.mockResolvedValue({ success: true, session: { id: testRiderId } });
    authMocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: testRiderId, phone: `${TEST_PREFIX}_PHONE`, name: `${TEST_PREFIX}_Rider` } });
  });

  afterAll(async () => {
    process.env.E2E_MODE = originalE2E;
    if (restoreLocation) await restoreLocation();
    requestState.slug = '';
    if (testOrderId) {
      await supabase.from('order_items').delete().eq('order_id', testOrderId);
      await supabase.from('orders').delete().eq('id', testOrderId);
    }
    if (testRiderId) {
      await supabase.from('rider_memberships').delete().eq('rider_id', testRiderId);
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
    expect(createResult.success).toBe(true);
    if (!createResult.success) {
      console.error('[owner-lifecycle.test.ts] createOrder failed:', createResult.error);
    }
    testOrderId = createResult.data?.id || null;
    expect(testOrderId).toBeTruthy();
    // The owner bell opens 30s after placement; simulate that elapsed window.
    await supabase
      .from('orders')
      .update({ created_at: new Date(Date.now() - 60_000).toISOString() })
      .eq('id', testOrderId as string);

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

    // 5. Owner reads the stable pickup code minted at accept
    const read = await getOrderPickupCode(testOrderId as string);
    expect(read.success).toBe(true);
    const code = read.data?.code as string;
    expect(code).toMatch(/^[0-9]{6}$/);

    // 6. Rider enters the code -> out_for_delivery + proof + code closed
    const verifyResult = await verifyRiderPickupCode(
      'mock-rider-token',
      testOrderId as string,
      testRiderId as string,
      code
    );
    expect(verifyResult.success).toBe(true);

    const { data: outForDeliveryOrder } = await supabase
      .from('orders')
      .select('order_status, rider_started_at, pickup_otp_verified_at, manual_dispatch')
      .eq('id', testOrderId as string)
      .single();

    expect(outForDeliveryOrder?.order_status).toBe('out_for_delivery');
    expect(outForDeliveryOrder?.pickup_otp_verified_at).toBeTruthy();
    expect(outForDeliveryOrder?.manual_dispatch).toBe(false);
    expect(outForDeliveryOrder?.rider_started_at).toBeTruthy();

    const { data: codeRow } = await supabase
      .from('order_pickup_codes')
      .select('closed_at, closed_reason')
      .eq('order_id', testOrderId as string)
      .single();
    expect(codeRow?.closed_at).toBeTruthy();
    expect(codeRow?.closed_reason).toBe('dispatched');

    // deliver_order also requires fresh rider GPS at the drop location and the
    // customer's 6-digit handover code (VC-5.2).
    await supabase
      .from('riders')
      .update({
        current_location: { lat: 24.79, lng: 85.01 },
        location_updated_at: new Date().toISOString(),
      })
      .eq('id', testRiderId as string);

    const { data: codeBundle } = await supabase
      .from('orders')
      .select('delivery_code_encrypted')
      .eq('id', testOrderId as string)
      .single();
    const deliveryCode = decryptDeliveryCode(codeBundle?.delivery_code_encrypted);
    expect(deliveryCode).toMatch(/^[0-9]{6}$/);

    // 7. Rider marks delivered -> delivered
    const deliverResult = await markOrderAsDeliveredRider(
      'mock-rider-token',
      testOrderId as string,
      testRiderId as string,
      deliveryCode as string
    );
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
