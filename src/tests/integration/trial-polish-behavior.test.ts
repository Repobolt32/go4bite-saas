import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { createOrder, quoteOrder } from '@/app/actions/orderActions';
import { updateOperatingHours, ownerConfirmDelivery, getOrderPickupCode } from '@/app/actions/ownerActions';
import { verifyRiderPickupCode } from '@/app/actions/riderActions';
import { mintPickupCode } from '@/lib/pickupCode';
import { calculateDeliveryFee } from '@/lib/deliveryFee';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category } from '@/types/menu';
import bcrypt from 'bcryptjs';
import { ensureRiderMembership, ensureTenantLocation, getDeploymentTenant } from './tenancy/tenant-helpers';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const isDBConfigured =
  supabaseUrl !== '' &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder' &&
  serviceKey !== 'test-secret-key';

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

const TAG = `TP18_${Date.now().toString(36).toUpperCase()}`;
const RIDER_TOKEN = 'mock-rider-token';

type SeedOrderOptions = {
  rider_id: string | null;
  distance_km?: number;
  withPickupProof?: boolean;
  outForDelivery?: boolean;
};

describe.skipIf(!isDBConfigured)('Trial polish behavior evidence (real DB)', () => {
  let seedItem: { id: string; name: string; price: number };
  let seedCoords = { lat: 24.7975, lng: 85.01 };
  let tenantId = '';
  let originalSettings: {
    delivery_rate_per_km: number | null;
    open_time: string | null;
    close_time: string | null;
  } = { delivery_rate_per_km: null, open_time: null, close_time: null };
  const orderIds: string[] = [];
  const riderIds: string[] = [];
  let restoreLocation: (() => Promise<void>) | null = null;

  /** Restore the deployment tenant's settings row to its pre-test values. */
  const restoreTenantSettings = async () => {
    const { error } = await supabase
      .from('restaurant_settings_v2')
      .update(originalSettings)
      .eq('restaurant_id', tenantId);
    if (error) throw new Error(`restoreTenantSettings: ${error.message}`);
  };

  async function seedTestRider(): Promise<string> {
    const suffix = riderIds.length + 1;
    const { data, error } = await supabase
      .from('riders')
      .insert({
        name: `${TAG}_Rider_${suffix}`,
        phone: `9997${TAG.slice(-6)}${suffix}`.slice(0, 15),
        username: `${TAG}_rider_${suffix}`.toLowerCase(),
        password_hash: await bcrypt.hash('testpass', 10),
        is_active: true,
        is_online: true,
        total_deliveries: 0,
        total_earnings: 0,
      })
      .select('id')
      .single();
    if (error || !data) throw new Error(`seedTestRider: ${error?.message}`);
    riderIds.push(data.id as string);
    await ensureRiderMembership(supabase, data.id as string, tenantId);
    return data.id as string;
  }

  async function seedCodOrder(opts: SeedOrderOptions): Promise<string> {
    const status = opts.outForDelivery ? 'out_for_delivery' : 'ready';
    const row: Record<string, unknown> = {
      restaurant_id: tenantId,
      customer_name: `${TAG}_Customer`,
      customer_phone: '9800000018',
      delivery_address: 'Trial polish evidence address, Test City',
      items: [{ id: seedItem.id, name: seedItem.name, price: 100, quantity: 1 }],
      total_amount: 150,
      delivery_fee: 50,
      discount_amount: 0,
      payment_method: 'cod',
      payment_status: 'pending',
      order_status: status,
      lat: seedCoords.lat + 0.0225,
      lng: seedCoords.lng,
      distance_km: opts.distance_km ?? 4,
      rider_id: opts.rider_id,
      created_at: new Date().toISOString(),
    };
    if (status === 'out_for_delivery' || opts.withPickupProof) {
      row.pickup_otp_verified_at = new Date().toISOString();
    }
    const { data, error } = await supabase.from('orders').insert(row).select('id').single();
    if (error || !data) throw new Error(`seedCodOrder: ${error?.message}`);
    orderIds.push(data.id as string);
    return data.id as string;
  }

  function cartItem(): { id: string; name: string; price: number; quantity: number; category: Category; tags: string[]; is_available: boolean } {
    return {
      id: seedItem.id,
      name: seedItem.name,
      price: 100,
      quantity: 1,
      category: 'Main Course' as Category,
      tags: [],
      is_available: true,
    };
  }

  beforeAll(async () => {
    authMocks.verifyCustomerSession.mockResolvedValue({ success: true, session: { phone: '9800000018' } });
    authMocks.signCustomerSession.mockResolvedValue('mock-token');
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });

    const deployment = await getDeploymentTenant(supabase);
    tenantId = deployment.id;
    requestState.slug = deployment.slug;
    restoreLocation = await ensureTenantLocation(supabase, tenantId);

    const [{ data: menuItem, error: menuError }, { data: settingsRow }] = await Promise.all([
      supabase
        .from('menu_items')
        .select('id, name, price')
        .eq('restaurant_id', tenantId)
        .eq('is_available', true)
        .order('price', { ascending: true })
        .limit(1)
        .single(),
      supabase
        .from('restaurant_settings_v2')
        .select('delivery_rate_per_km, open_time, close_time')
        .eq('restaurant_id', tenantId)
        .maybeSingle(),
    ]);
    if (menuError || !menuItem) throw new Error(`No available menu item: ${menuError?.message}`);
    seedItem = { id: menuItem.id, name: menuItem.name, price: Number(menuItem.price) };
    originalSettings = {
      delivery_rate_per_km: (settingsRow?.delivery_rate_per_km as number | null) ?? null,
      open_time: (settingsRow?.open_time as string | null) ?? null,
      close_time: (settingsRow?.close_time as string | null) ?? null,
    };

    const { data: resto } = await supabase
      .from('restaurants')
      .select('latitude, longitude')
      .eq('id', tenantId)
      .maybeSingle();
    const lat = Number(resto?.latitude);
    const lng = Number(resto?.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) {
      seedCoords = { lat, lng };
    }

    await restoreTenantSettings();
  });

  afterEach(async () => {
    await restoreTenantSettings();
  });

  afterAll(async () => {
    await restoreTenantSettings();
    if (restoreLocation) await restoreLocation();
    requestState.slug = '';
    if (orderIds.length > 0) {
      await supabase.from('order_pickup_codes').delete().in('order_id', orderIds);
      await supabase.from('order_pickup_otps').delete().in('order_id', orderIds);
      await supabase.from('order_items').delete().in('order_id', orderIds);
      await supabase.from('orders').delete().in('id', orderIds);
    }
    if (riderIds.length > 0) {
      await supabase.from('rider_memberships').delete().in('rider_id', riderIds);
      await supabase.from('rider_settlements').delete().in('rider_id', riderIds);
      await supabase.from('rider_locations').delete().in('rider_id', riderIds);
      await supabase.from('riders').delete().in('id', riderIds);
    }
  });

  describe('VC-1 owner-set fees reach the real charge', () => {
    const OWNER_RATE = 17;

    it('quoteOrder prices the actual route at the DB-configured per-km rate, not the default', async () => {
      const seeded = await supabase
        .from('restaurant_settings_v2')
        .update({ delivery_rate_per_km: OWNER_RATE })
        .eq('restaurant_id', tenantId);
      expect(seeded.error).toBeNull();

      const quote = await quoteOrder({
        customer_name: 'VC-1 Customer',
        items: [cartItem()],
        total_amount: 999,
        lat: seedCoords.lat + 0.0225,
        lng: seedCoords.lng,
        delivery_address: 'VC-1 test address',
        customer_phone: '9800000001',
        payment_method: 'cod',
      });

      expect(quote.success, quote.success ? '' : quote.error).toBe(true);
      if (quote.success) {
        expect(quote.data.delivery_fee).toBe(
          calculateDeliveryFee(quote.data.distance_km, { perKmRate: OWNER_RATE }),
        );
      }
    });

    it('restores the tenant rate afterwards', async () => {
      await restoreTenantSettings();
      const { data } = await supabase
        .from('restaurant_settings_v2')
        .select('delivery_rate_per_km')
        .eq('restaurant_id', tenantId)
        .maybeSingle();
      expect(Number(data?.delivery_rate_per_km)).toBe(Number(originalSettings.delivery_rate_per_km));
    });
  });

  describe('VC-2 hours gate on a real order', () => {
    it('writes hours, blocks createOrder with the exact closed message, restores null', async () => {
      const fmt = (m: number) =>
        `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String((m % 1440) % 60).padStart(2, '0')}`;
      const nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      const open = fmt(nowMin + 10);
      const close = fmt(nowMin + 20);
      expect(open).not.toBe(close);

      const identical = await updateOperatingHours('12:15', '12:15');
      expect(identical.success).toBe(false);

      const write = await updateOperatingHours(open, close);
      expect(write.success).toBe(true);
      const { data: saved } = await supabase
        .from('restaurant_settings_v2')
        .select('open_time, close_time')
        .eq('restaurant_id', tenantId)
        .single();
      expect(saved?.open_time?.slice(0, 5)).toBe(open);
      expect(saved?.close_time?.slice(0, 5)).toBe(close);

      const refused = await createOrder({
        customer_name: 'VC-2 Customer',
        items: [cartItem()],
        total_amount: 999,
        lat: seedCoords.lat + 0.0225,
        lng: seedCoords.lng,
        delivery_address: 'VC-2 address',
        customer_phone: '9800000002',
        payment_method: 'cod',
      });
      expect(refused.success).toBe(false);
      expect((refused as { error?: string }).error).toBe(
        'Restaurant is currently closed. Please check operating hours.',
      );

      const restored = await updateOperatingHours(null, null);
      expect(restored.success).toBe(true);
      const { data: restore } = await supabase
        .from('restaurant_settings_v2')
        .select('open_time, close_time')
        .eq('restaurant_id', tenantId)
        .single();
      expect(restore).toMatchObject({ open_time: null, close_time: null });
    }, 45000);
  });

  describe('VC-3 audited override credits exactly once', () => {
    it('settles, stamps, moves rider aggregates once, and is idempotent on retry with refusals intact (proof-less action refusal is unit-covered)', async () => {
      const riderId = await seedTestRider();
      const orderId = await seedCodOrder({ rider_id: riderId, distance_km: 4, outForDelivery: true });
      await supabase
        .from('riders')
        .update({ current_location: { lat: seedCoords.lat + 1.0, lng: seedCoords.lng + 1.0 } })
        .eq('id', riderId);

      const beforeRider = (await supabase.from('riders').select('*').eq('id', riderId).single()).data;

      const first = await ownerConfirmDelivery(orderId, 'rider at door — GPS stale, DB override test');
      expect(first.success).toBe(true);

      const afterOrder = (await supabase.from('orders').select('*').eq('id', orderId).single()).data;
      expect(afterOrder?.order_status).toBe('delivered');
      expect(afterOrder?.delivery_override_at).toBeTruthy();
      expect(afterOrder?.delivery_override_reason).toMatch(/gps stale/i);
      expect(afterOrder?.delivery_override_by).toBe('owner');
      expect(Number(afterOrder?.rider_earning ?? 0)).toBeGreaterThan(0);
      expect(afterOrder?.pickup_otp_verified_at).toBeTruthy();

      const afterRider = (await supabase.from('riders').select('*').eq('id', riderId).single()).data;
      expect(Number(afterRider?.total_deliveries ?? 0)).toBe(Number(beforeRider?.total_deliveries ?? 0) + 1);

      const retry = await ownerConfirmDelivery(orderId, 'double tap');
      expect(retry.success).toBe(true);
      const retryOlder = (await supabase.from('orders').select('*').eq('id', orderId).single()).data;
      expect(retryOlder?.delivery_override_reason).toBe('rider at door — GPS stale, DB override test');
      const retryRider = (await supabase.from('riders').select('*').eq('id', riderId).single()).data;
      expect(retryRider).toEqual(afterRider);

      const wrongStatus = await seedCodOrder({ rider_id: riderId, distance_km: 3 });
      expect((await ownerConfirmDelivery(wrongStatus, 'wrong status order')).error).toBe(
        'Only out-for-delivery orders can be overridden',
      );

      const riderless = await seedCodOrder({ rider_id: null, distance_km: 3, outForDelivery: true });
      expect((await ownerConfirmDelivery(riderless, 'no rider order')).error).toBe(
        'Order has no rider — use the standard delivered button',
      );

      expect((await ownerConfirmDelivery(orderId, 'x')).error).toMatch(/reason/i);

      // The action-level "pickup code was not verified" refusal is unit-covered
      // (src/tests/unit/actions/ownerActions.test.ts). It cannot be seeded here:
      // the DB CHECK rejects a proof-less out_for_delivery row, so this test only
      // proves that invariant holds at the real-DB boundary.
      const proofless = await supabase
        .from('orders')
        .insert({
          restaurant_id: tenantId,
          customer_name: `${TAG}_Proofless`,
          customer_phone: '9800000018',
          delivery_address: 'Proofless address, Test City',
          items: [{ id: seedItem.id, name: seedItem.name, price: 100, quantity: 1 }],
          total_amount: 150,
          delivery_fee: 50,
          discount_amount: 0,
          payment_method: 'cod',
          payment_status: 'pending',
          order_status: 'out_for_delivery',
          pickup_otp_verified_at: null,
          lat: seedCoords.lat + 0.0225,
          lng: seedCoords.lng,
          distance_km: 3,
          rider_id: riderId,
        })
        .select('id')
        .single();
      expect(proofless.error?.message ?? '').toMatch(
        /orders_out_for_delivery_requires_proof|check constraint/i,
      );
    }, 60000);
  });

  describe('Rider-entered pickup code: owner displays -> rider verifies', () => {
    it('mints on accept -> owner reads -> rider verify sets out_for_delivery + proof and closes code', async () => {
      const riderId = await seedTestRider();
      const orderId = await seedCodOrder({ rider_id: riderId });
      authMocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: riderId } });

      const mint = await mintPickupCode(orderId, tenantId);
      expect(mint.success).toBe(true);

      const read = await getOrderPickupCode(orderId);
      expect(read.success).toBe(true);
      const code = read.data?.code as string;
      expect(code).toMatch(/^[0-9]{6}$/);

      const { data: codeRow } = await supabase
        .from('order_pickup_codes')
        .select('code_hash, closed_at')
        .eq('order_id', orderId)
        .single();
      expect(codeRow?.code_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(codeRow?.closed_at).toBeNull();

      const verify = await verifyRiderPickupCode(RIDER_TOKEN, orderId, riderId, code);
      expect(verify.success).toBe(true);

      const { data: order } = await supabase
        .from('orders')
        .select('order_status, rider_started_at, pickup_otp_verified_at, manual_dispatch')
        .eq('id', orderId)
        .single();
      expect(order?.order_status).toBe('out_for_delivery');
      expect(order?.pickup_otp_verified_at).toBeTruthy();
      expect(order?.manual_dispatch).toBe(false);

      const { data: closedCodeRow } = await supabase
        .from('order_pickup_codes')
        .select('closed_at, closed_reason')
        .eq('order_id', orderId)
        .single();
      expect(closedCodeRow?.closed_at).toBeTruthy();
      expect(closedCodeRow?.closed_reason).toBe('dispatched');

      // Idempotent: the order is already dispatched with proof, so a retry
      // succeeds without a second RPC dispatch.
      const verifyAgain = await verifyRiderPickupCode(RIDER_TOKEN, orderId, riderId, code);
      expect(verifyAgain.success).toBe(true);
      expect(verifyAgain.data?.alreadyDispatched).toBe(true);
    }, 60000);
  });
});
