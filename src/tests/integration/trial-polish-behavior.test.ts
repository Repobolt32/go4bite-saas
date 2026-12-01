import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import { createOrder, quoteOrder } from '@/app/actions/orderActions';
import { updateOperatingHours, ownerConfirmDelivery, getOrderPickupCode } from '@/app/actions/ownerActions';
import { verifyRiderPickupCode } from '@/app/actions/riderActions';
import { mintPickupCode } from '@/lib/pickupCode';
import { calculateDeliveryFee } from '@/lib/deliveryFee';
import { supabaseAdmin as supabase } from '@/lib/supabaseAdmin';
import { Category } from '@/types/menu';
import bcrypt from 'bcryptjs';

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

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: authMocks.verifyCustomerSession,
  signCustomerSession: authMocks.signCustomerSession,
  verifyAdminSession: authMocks.verifyAdminSession,
  verifyRiderSession: authMocks.verifyRiderSession,
  verifyRiderToken: authMocks.verifyRiderToken,
}));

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

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));

const DEFAULT_FEES = {
  delivery_fee_upto_2_km: '30',
  delivery_fee_upto_3_km: '35',
  delivery_fee_upto_5_km: '45',
  delivery_fee_after_5_base: '15',
  delivery_fee_after_5_per_km: '7',
};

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
  const orderIds: string[] = [];
  const riderIds: string[] = [];

  const restoreFees = async () => {
    await supabase.from('app_settings').update(DEFAULT_FEES).eq('id', 'global');
  };

  const restoreHours = async () => {
    await supabase
      .from('restaurant_settings')
      .update({ open_time: null, close_time: null })
      .eq('id', 1);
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
    return data.id as string;
  }

  async function seedCodOrder(opts: SeedOrderOptions): Promise<string> {
    const status = opts.outForDelivery ? 'out_for_delivery' : 'ready';
    const row: Record<string, unknown> = {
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

    const [{ data: menuItem, error: menuError }, { data: appRow }] = await Promise.all([
      supabase.from('menu_items').select('id, name, price').eq('is_available', true).limit(1).single(),
      supabase.from('app_settings').select('resto_lat, resto_lng').eq('id', '1').maybeSingle(),
    ]);
    if (menuError || !menuItem) throw new Error(`No available menu item: ${menuError?.message}`);
    seedItem = { id: menuItem.id, name: menuItem.name, price: Number(menuItem.price) };
    const lat = Number(appRow?.resto_lat);
    const lng = Number(appRow?.resto_lng);
    if (Number.isFinite(lat) && Number.isFinite(lng)) seedCoords = { lat, lng };

    await restoreHours();
    await restoreFees();
  });

  afterEach(async () => {
    await restoreHours();
    await restoreFees();
  });

  afterAll(async () => {
    await restoreHours();
    await restoreFees();
    if (orderIds.length > 0) {
      await supabase.from('order_pickup_otps').delete().in('order_id', orderIds);
      await supabase.from('order_items').delete().in('order_id', orderIds);
      await supabase.from('orders').delete().in('id', orderIds);
    }
    if (riderIds.length > 0) {
      await supabase.from('rider_settlements').delete().in('rider_id', riderIds);
      await supabase.from('rider_locations').delete().in('rider_id', riderIds);
      await supabase.from('riders').delete().in('id', riderIds);
    }
  });

  describe('VC-1 owner-set fees reach the real charge', () => {
    it('quoteOrder prices the actual route at the DB-configured slab, not the default', async () => {
      const seeded = await supabase
        .from('app_settings')
        .update({
          delivery_fee_upto_2_km: '40',
          delivery_fee_upto_3_km: '50',
          delivery_fee_upto_5_km: '60',
          delivery_fee_after_5_base: '20',
          delivery_fee_after_5_per_km: '9',
        })
        .eq('id', 'global');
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
        const seededConfig = {
          upTo2Km: 40,
          upTo3Km: 50,
          upTo5Km: 60,
          after5Base: 20,
          after5PerKm: 9,
        };
        expect(quote.data.delivery_fee).toBe(
          calculateDeliveryFee(quote.data.distance_km, seededConfig),
        );
      }
    });

    it('restores the defaults afterwards', async () => {
      await restoreFees();
      const { data } = await supabase
        .from('app_settings')
        .select('delivery_fee_upto_3_km')
        .eq('id', 'global')
        .single();
      expect(Number(data?.delivery_fee_upto_3_km)).toBe(35);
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
        .from('restaurant_settings')
        .select('open_time, close_time')
        .eq('id', 1)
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

      const { data: restore } = await supabase
        .from('restaurant_settings')
        .update({ open_time: null, close_time: null })
        .eq('id', 1)
        .select()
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

      const mint = await mintPickupCode(orderId, null);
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
