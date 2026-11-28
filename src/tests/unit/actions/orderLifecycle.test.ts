import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockNeq: vi.fn(),
  mockIs: vi.fn(),
  mockIn: vi.fn(),
  mockNot: vi.fn(),
  mockGte: vi.fn(),
  mockLte: vi.fn(),
  mockOrder: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockUpsert: vi.fn(),
  mockSingle: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
  mockVerifyCustomerSession: vi.fn(),
  mockVerifyRiderSession: vi.fn(),
}));

const distanceMocks = vi.hoisted(() => ({
  getGoogleMapsRouteData: vi.fn(),
  fetchRoutePolyline: vi.fn(),
}));

const cacheMocks = vi.hoisted(() => ({
  revalidatePath: vi.fn(),
}));

const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn(),
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
  verifyCustomerSession: mocks.mockVerifyCustomerSession,
  verifyRiderToken: mocks.mockVerifyRiderSession,
}));

vi.mock('@/lib/refundExecution', () => ({
  executeRefund: refundMocks.executeRefund,
  loadRazorpayClient: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  requireTenantId: vi.fn(),
  resolveRiderTenantId: vi.fn(),
  getTenantSlugFromHeaders: vi.fn(),
  resolveTenantBySlug: vi.fn(),
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: tenantMocks.requireTenantId,
  resolveRiderTenantId: tenantMocks.resolveRiderTenantId,
  getTenantSlugFromHeaders: tenantMocks.getTenantSlugFromHeaders,
  resolveTenantBySlug: tenantMocks.resolveTenantBySlug,
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/restoLocation', () => ({
  getTenantCoordinates: vi.fn(async () => ({ lat: 24.79, lng: 85.01 })),
  getRestoCoordinatesFromDb: vi.fn(async () => ({ lat: 24.79, lng: 85.01 })),
}));

// tenantDb prepends `.eq('restaurant_id', …)` to every tenant-table query. The
// per-test mock chains below are written without it, so swallow that first eq
// on the builder returned by select/update/delete.
const TENANT_TABLES_UNDER_TEST = new Set([
  'orders',
  'order_returns',
  'order_pickup_otps',
  'rider_memberships',
  'rider_offer_rejections',
  'rider_settlements',
  'payments',
  'batches',
]);

function swallowTenantEq<T>(result: T): T {
  if (result instanceof Promise) {
    const proxy: unknown = new Proxy(result, {
      get(target, prop) {
        if (prop === 'eq') return () => proxy;
        const value = Reflect.get(target, prop, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return proxy as T;
  }
  if (!result || typeof result !== 'object') return result;
  let swallowed = false;
  const proxy: unknown = new Proxy(result as object, {
    get(target, prop) {
      if (prop === 'eq' && !swallowed) {
        swallowed = true;
        return () => proxy;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return proxy as T;
}

function tenantAwareFrom(table: string) {
  const query = mocks.mockFrom(table);
  if (!TENANT_TABLES_UNDER_TEST.has(table) || !query || typeof query !== 'object') {
    return query;
  }
  return new Proxy(query, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (['select', 'update', 'delete'].includes(String(prop))) {
        return (...args: unknown[]) => swallowTenantEq(value.apply(target, args));
      }
      return value.bind(target);
    },
  });
}

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: tenantAwareFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: distanceMocks.getGoogleMapsRouteData,
  fetchRoutePolyline: distanceMocks.fetchRoutePolyline,
}));

vi.mock('next/cache', () => ({
  revalidatePath: cacheMocks.revalidatePath,
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
  isValidLatLng: (lat: unknown, lng: unknown) =>
    typeof lat === 'number' && Number.isFinite(lat) && typeof lng === 'number' && Number.isFinite(lng),
}));

import { cancelOrder } from '@/app/actions/orderActions';
import { acceptOrder as ownerAcceptOrder, markFoodReady, dispatchOrder } from '@/app/actions/ownerActions';
import { acceptOrder as riderAcceptOrder, startRiding, markOrderAsDeliveredRider } from '@/app/actions/riderActions';

describe('Order Lifecycle State Machine Tests', () => {
  const VALID_RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const VALID_ORDER_ID = '11111111-2222-3333-4444-555555555555';
  const CUSTOMER_PHONE = '9999999999';
  const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

  const mockRiderQuery = {
    select: () => ({
      eq: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { id: VALID_RIDER_ID }, error: null })
        })
      })
    })
  };

  // VC-5.2: delivery requires the rider's last known position at the drop.
  const mockRiderLocationQuery = {
    select: () => ({
      eq: () => ({
        single: () => Promise.resolve({ data: { current_location: { lat: 24.79, lng: 85.01 } }, error: null })
      })
    })
  };

  const mockRiderNotFoundQuery = {
    select: () => ({
      eq: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: null, error: { message: 'Not found' } })
        })
      })
    })
  };

  const chain = {
    select: mocks.mockSelect,
    insert: mocks.mockInsert,
    update: mocks.mockUpdate,
    upsert: mocks.mockUpsert,
    eq: mocks.mockEq,
    neq: mocks.mockNeq,
    is: mocks.mockIs,
    in: mocks.mockIn,
    not: mocks.mockNot,
    gte: mocks.mockGte,
    lte: mocks.mockLte,
    order: mocks.mockOrder,
    single: mocks.mockSingle,
    maybeSingle: mocks.mockMaybeSingle,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    refundMocks.executeRefund.mockResolvedValue({ success: true, data: { status: 'refunded' } });
    tenantMocks.requireTenantId.mockResolvedValue(TENANT);
    tenantMocks.resolveRiderTenantId.mockResolvedValue(TENANT);
    tenantMocks.getTenantSlugFromHeaders.mockResolvedValue(null);
    tenantMocks.resolveTenantBySlug.mockResolvedValue(null);
    distanceMocks.fetchRoutePolyline.mockReset();
    distanceMocks.fetchRoutePolyline.mockResolvedValue(null);

    // Default admin session is valid
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: true, session: { phone: CUSTOMER_PHONE, orderIds: [VALID_ORDER_ID] } });
    mocks.mockVerifyRiderSession.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999', restaurantId: TENANT },
    });

    // Setup default chain return values
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockUpsert.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockNeq.mockReturnValue(chain);
    mocks.mockIs.mockReturnValue(chain);
    mocks.mockIn.mockReturnValue(chain);
    mocks.mockNot.mockReturnValue(chain);
    mocks.mockGte.mockReturnValue(chain);
    mocks.mockLte.mockReturnValue(chain);
    mocks.mockOrder.mockReturnValue(chain);

    // Default single resolves
    mocks.mockSingle.mockResolvedValue({ data: { id: VALID_ORDER_ID, customer_phone: CUSTOMER_PHONE, order_status: 'created' }, error: null });
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
  });

  // ─── 1. cancelOrder transitions ────────────────────────────────────
  describe('cancelOrder', () => {
    it('should allow cancel from created', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'created', customer_phone: CUSTOMER_PHONE }, error: null }) // SELECT lookup
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'cancelled', cancelled_by: 'customer' }, error: null }); // UPDATE result

      const result = await cancelOrder(VALID_ORDER_ID, 'Not hungry');
      expect(result.success).toBe(true);
      expect(result.data?.order_status).toBe('cancelled');
    });

    it('HUNT-001: cancel clears delivered_at so no cancelled order keeps a delivery stamp', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'created', customer_phone: CUSTOMER_PHONE }, error: null })
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'cancelled', cancelled_by: 'customer' }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Not hungry');
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          order_status: 'cancelled',
          delivered_at: null,
        })
      );
    });
    it('HUNT-C01: should transition payment_status to requires_refund when cancelling a paid order (refund owed)', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'created',
            payment_status: 'paid',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: null,
            created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            discount_amount: 0,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder(VALID_ORDER_ID, 'Cancel online order');
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          order_status: 'cancelled',
          cancelled_by: 'customer',
          payment_status: 'requires_refund',
        })
      );
    });

    it('should allow cancel from confirmed', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'confirmed', customer_phone: CUSTOMER_PHONE, created_at: new Date().toISOString() }, error: null })
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'cancelled', cancelled_by: 'customer' }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Change of mind');
      expect(result.success).toBe(true);
      expect(result.data?.order_status).toBe('cancelled');
    });

    it('should refuse cancel when the read order_status is null (cannot guard)', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: null, customer_phone: CUSTOMER_PHONE },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Mystery state');

      expect(result.success).toBe(false);
      expect(result.error ?? '').toMatch(/status|refresh/i);
    });

    it('BUG-014 race: should fail when a concurrent update changed the status (0-row guarded update)', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'created', payment_status: 'pending', customer_phone: CUSTOMER_PHONE }, error: null })
        .mockResolvedValueOnce({ data: null, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Too slow');

      expect(result.success).toBe(false);
      expect(result.error ?? '').toMatch(/concurrent|changed|refresh/i);
    });

    it('BUG-014 race: flags requires_refund when payment lands between read and guarded cancel update', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'created', payment_status: 'pending', payment_method: 'online', customer_phone: CUSTOMER_PHONE, rider_id: null, created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(), total_amount: 240, items: [{ price: 200, quantity: 1 }], delivery_fee: 40, discount_amount: 0 }, error: null })
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'cancelled', payment_status: 'paid', cancelled_by: 'customer' }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Captured mid-cancel');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund' });
    });

    it('allows customer cancel from preparing and refunds the stage-1 total immediately', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'preparing',
            payment_status: 'paid',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: null,
            created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            discount_amount: 0,
            restaurant_id: 't1',
            distance_km: 3,
            batch_id: null,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder(VALID_ORDER_ID, 'Taking too long');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 1,
          cancellation_refund_amount: 240,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(TENANT, VALID_ORDER_ID, 240);
    });

    it('allows customer cancel from out_for_delivery and creates a stage-3 return record', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'out_for_delivery',
            payment_status: 'paid',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: VALID_RIDER_ID,
            created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            discount_amount: 0,
            restaurant_id: 't1',
            distance_km: 3,
            batch_id: null,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });
      mocks.mockMaybeSingle.mockResolvedValueOnce({
        data: { tax_enabled: true, gst_rate: 5 },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 3,
          cancellation_refund_amount: 190.48,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(TENANT, VALID_ORDER_ID, 190.48);
      expect(mocks.mockInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          order_id: VALID_ORDER_ID,
          rider_id: VALID_RIDER_ID,
          status: 'pending',
          restaurant_id: TENANT,
        }),
      ]);
    });

    it('GST-22: allows customer cancel from out_for_delivery on exclusive order and refunds food base amount (200)', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'out_for_delivery',
            payment_status: 'paid',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: VALID_RIDER_ID,
            created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
            total_amount: 250,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            discount_amount: 0,
            restaurant_id: 't1',
            distance_km: 3,
            batch_id: null,
            tax_amount: 10,
            tax_rate: 5,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'cancelled',
            payment_status: 'requires_refund',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 3,
          cancellation_refund_amount: 200,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(TENANT, VALID_ORDER_ID, 200);
      expect(mocks.mockInsert).toHaveBeenCalledWith([
        expect.objectContaining({
          order_id: VALID_ORDER_ID,
          rider_id: VALID_RIDER_ID,
          status: 'pending',
          restaurant_id: TENANT,
        }),
      ]);
    });

    it('stores the stage-computed amount even when payment lands after the read', async () => {
      const createdAt = new Date().toISOString();

      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'confirmed',
            payment_status: 'pending',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: null,
            created_at: createdAt,
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            discount_amount: 0,
            restaurant_id: 't1',
            distance_km: 3,
            batch_id: null,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'cancelled',
            payment_status: 'paid',
            cancelled_by: 'customer',
          },
          error: null,
        });

      const result = await cancelOrder(VALID_ORDER_ID, 'Captured mid-cancel');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          cancellation_stage: 0,
          cancellation_refund_amount: 240,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(TENANT, VALID_ORDER_ID, 240);
    });

    it('reports a concurrent status change when the guarded update matches no row', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'confirmed',
            payment_status: 'paid',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: null,
            created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            discount_amount: 0,
            restaurant_id: 't1',
            distance_km: 3,
            batch_id: null,
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: null,
          error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' },
        });

      const result = await cancelOrder(VALID_ORDER_ID, 'Race');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/refresh/i);
      expect(refundMocks.executeRefund).not.toHaveBeenCalled();
    });

    it('should reject cancel from delivered', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'delivered', customer_phone: CUSTOMER_PHONE },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Too late');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/contact the restaurant/i);
    });

    it('should reject cancel from cancelled (idempotent)', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'cancelled', customer_phone: CUSTOMER_PHONE },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Already cancelled');
      expect(result.success).toBe(true);
      expect(result.message).toBe('Order is already cancelled');
    });

    it('should reject cancel if customer phone does not match', async () => {
      mocks.mockVerifyCustomerSession.mockResolvedValueOnce({ success: true, session: { phone: '8888888888', orderIds: [VALID_ORDER_ID], phoneVerified: true } });
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'created', customer_phone: CUSTOMER_PHONE },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Not authorized');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Not authorized to cancel this order');
    });

    it('should reject cancel if order id is not in the session, even with matching phone', async () => {
      mocks.mockVerifyCustomerSession.mockResolvedValueOnce({ success: true, session: { phone: CUSTOMER_PHONE, orderIds: ['some-other-order'] } });
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'created', customer_phone: CUSTOMER_PHONE },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Different device');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Not authorized to cancel this order');
    });

    it('scenario 2.6: should reject cancel if customer session is expired or invalid', async () => {
      mocks.mockVerifyCustomerSession.mockResolvedValueOnce({ success: false, error: 'Session expired' });

      const result = await cancelOrder(VALID_ORDER_ID, 'Expired session attempt');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Not authorized to cancel this order');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('should allow cancel with reason and phone verification', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'created', customer_phone: CUSTOMER_PHONE }, error: null })
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'cancelled', cancelled_by: 'customer', cancel_reason: 'Mistake' }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Mistake');
      expect(result.success).toBe(true);
      expect(result.data?.order_status).toBe('cancelled');
    });
  });

  // ─── 2. ownerAcceptOrder transitions ──────────────────────────────
  describe('ownerAcceptOrder', () => {
    it('should transition confirmed → preparing', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'confirmed', lat: 24.79, lng: 85.01, total_amount: 400 }, error: null }) // SELECT lookup
        .mockResolvedValueOnce({ data: { prep_time_minutes: 20 }, error: null }) // settings lookup
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'preparing' }, error: null }); // UPDATE result

      distanceMocks.getGoogleMapsRouteData.mockResolvedValueOnce({ distanceKm: 5.0, durationSeconds: 900 });

      const result = await ownerAcceptOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.data?.order_status).toBe('preparing');
    });

    it('should reject if not confirmed', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'created', lat: null, lng: null, total_amount: 400 },
        error: null,
      });

      const result = await ownerAcceptOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Can only accept confirmed orders');
    });

    it('should reject if order not found', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'Not found' } });

      const result = await ownerAcceptOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });

    it('should reject if unauthorized', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await ownerAcceptOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('BUG-031/BUG-060: missing stored distance accepts via haversine estimate — zero Google calls', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'confirmed',
            lat: 24.79,
            lng: 85.01,
            total_amount: 400,
            distance_km: null,
            duration_seconds: null,
          },
          error: null,
        }) // SELECT lookup
        .mockResolvedValueOnce({ data: { prep_time_minutes: 20 }, error: null }) // settings lookup
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'preparing' }, error: null }); // UPDATE result

      // Drain any leaked once-values queued by earlier tests, then arm a poison
      // value: the accept path must NOT call Google at all (BUG-060 contract).
      distanceMocks.getGoogleMapsRouteData.mockReset();
      distanceMocks.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 99, durationSeconds: 9000 });

      const result = await ownerAcceptOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(distanceMocks.getGoogleMapsRouteData).not.toHaveBeenCalled();
    });
  });

  // ─── 3. markFoodReady transitions ──────────────────────────────────
  describe('markFoodReady', () => {
    it('should transition preparing → ready', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'preparing' }, error: null })
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'ready' }, error: null });

      const result = await markFoodReady(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.data?.order_status).toBe('ready');
    });

    it('should reject if not preparing', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'confirmed' },
        error: null,
      });

      const result = await markFoodReady(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Can only mark preparing orders as ready');
    });

    it('should reject if order not found', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'Not found' } });

      const result = await markFoodReady(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });

    it('should reject if unauthorized', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await markFoodReady(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });
  });

  // ─── 4. dispatchOrder transitions ──────────────────────────────────
  describe('dispatchOrder', () => {
    it('should set manual_dispatch to true and order_status to out_for_delivery when ready', async () => {
      // R-7: rider-assigned solo dispatch now lands awaiting_pickup_otp (not out_for_delivery) and issues OTP
      const orderRow = { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: null, duration_seconds: 900, restaurant_id: TENANT };
      const updatedRow = { id: VALID_ORDER_ID, order_status: 'awaiting_pickup_otp', manual_dispatch: true };
      let bulkPayload: Record<string, unknown> | null = null;
      let bulkIds: string[] | null = null;
      const otpUpserts: unknown[] = [];
      let orderCall = 0;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'order_pickup_otps') {
          return {
            upsert: (row: unknown) => {
              otpUpserts.push((row as unknown[])[0]);
              return Promise.resolve({ error: null });
            },
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'orders') {
          orderCall++;
          if (orderCall === 1) {
            return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: orderRow, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
          return {
            select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { lat: null, lng: null, route_polyline: null }, error: null }) }) }),
            update: (payload: unknown) => {
              const p = payload as Record<string, unknown>;
              if (p && p.order_status === 'awaiting_pickup_otp') {
                bulkPayload = p;
                return {
                  in: (_col: string, ids: string[]) => {
                    bulkIds = ids;
                    return {
                      eq: () => ({
                        select: () => Promise.resolve({ data: [updatedRow], error: null }),
                      }),
                    };
                  },
                  eq: () => Promise.resolve({ error: null }),
                } as unknown as ReturnType<typeof mocks.mockFrom>;
              }
              return { eq: () => Promise.resolve({ error: null }), in: () => ({ eq: () => Promise.resolve({ error: null }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
            },
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.data?.manual_dispatch).toBe(true);
      expect(result.data?.order_status).toBe('awaiting_pickup_otp');
      expect(bulkPayload).toEqual(expect.objectContaining({ order_status: 'awaiting_pickup_otp', manual_dispatch: true }));
      expect((bulkPayload as Record<string, unknown>).awaiting_pickup_otp_at).toBeTruthy();
      expect((bulkPayload as Record<string, unknown>).rider_started_at).toBeTruthy();
      expect((bulkPayload as Record<string, unknown>).pickup_otp_verified_at).toBeUndefined();
      expect(bulkIds).toEqual([VALID_ORDER_ID]);
      expect(otpUpserts.length).toBe(1);
      expect((otpUpserts[0] as { order_id: string }).order_id).toBe(VALID_ORDER_ID);
    });

    it('should reject if not ready', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'preparing', rider_id: VALID_RIDER_ID },
        error: null,
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Can only dispatch ready orders');
    });

    it('should dispatch riderless ready order via owner branch', async () => {
      const orderRow = { id: VALID_ORDER_ID, order_status: 'ready', rider_id: null };
      let call = 0;
      mocks.mockFrom.mockImplementation(() => {
        call++;
        if (call === 1) {
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: orderRow, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return {
          update: () => ({
            eq: () => ({
              eq: () => ({
                is: () => ({
                  select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null }),
                }),
              }),
            }),
          }),
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.dispatchedVia).toBe('owner');
    });

    it('should reject if order not found', async () => {
      mocks.mockSingle.mockResolvedValueOnce({ data: null, error: { message: 'Not found' } });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });

    it('should reject if unauthorized', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should dispatch both stops together when the order is batched', async () => {
      // R-7: batched dispatch now lands awaiting_pickup_otp and issues OTP per stop
      const SIBLING_ID = '33333333-4444-5555-6666-777777777777';
      const siblingRow = { id: SIBLING_ID, order_status: 'ready' };
      const mainRow = { id: VALID_ORDER_ID, order_status: 'awaiting_pickup_otp', manual_dispatch: true };
      const sibRow = { id: SIBLING_ID, order_status: 'awaiting_pickup_otp', manual_dispatch: true };
      let bulkInIds: string[] | null = null;
      let bulkPayload: Record<string, unknown> | null = null;
      let bulkUpdateCalled = 0;
      const otpUpserts: unknown[] = [];
      let orderCall = 0;
      let riderDone = false;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'order_pickup_otps') {
          return {
            upsert: (row: unknown) => {
              otpUpserts.push((row as unknown[])[0]);
              return Promise.resolve({ error: null });
            },
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'riders' && !riderDone) {
          riderDone = true;
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'rider_memberships') {
          return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { id: 'membership-1' }, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'orders') {
          orderCall++;
          if (orderCall === 1) {
            return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1', restaurant_id: TENANT }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
          if (orderCall === 2) {
            return { select: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: siblingRow, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
          return {
            select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { lat: null, lng: null, route_polyline: null }, error: null }) }) }),
            update: (payload: unknown) => {
              const p = payload as Record<string, unknown>;
              if (p && p.order_status === 'awaiting_pickup_otp') {
                bulkUpdateCalled++;
                bulkPayload = p;
                return {
                  in: (col: string, ids: string[]) => {
                    bulkInIds = ids;
                    return {
                      eq: () => ({
                        select: () => Promise.resolve({ data: [mainRow, sibRow], error: null }),
                      }),
                    };
                  },
                  eq: () => Promise.resolve({ error: null }),
                } as unknown as ReturnType<typeof mocks.mockFrom>;
              }
              return { eq: () => Promise.resolve({ error: null }), in: () => ({ eq: () => Promise.resolve({ error: null }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
            },
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(bulkUpdateCalled).toBe(1);
      expect(bulkPayload).toEqual(expect.objectContaining({ order_status: 'awaiting_pickup_otp', manual_dispatch: true }));
      expect((bulkPayload as Record<string, unknown>).awaiting_pickup_otp_at).toBeTruthy();
      expect((bulkPayload as Record<string, unknown>).rider_started_at).toBeTruthy();
      expect(bulkInIds).toEqual(expect.arrayContaining([VALID_ORDER_ID, SIBLING_ID]));
      expect(bulkInIds?.length).toBe(2);
      expect(otpUpserts.length).toBe(2);
      expect(otpUpserts.map((r) => (r as { order_id: string }).order_id)).toEqual(expect.arrayContaining([VALID_ORDER_ID, SIBLING_ID]));
    });

    it('BUG-015: rolls back the main order when the sibling update fails', async () => {
      const SIB_ID = '22222222-3333-4444-5555-666666666666';
      const ordersQueue: Array<() => unknown> = [
        () => ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1' }, error: null }) }) }) }),
        () => ({ select: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIB_ID, order_status: 'ready' }, error: null }) }) }) }) }),
        () => ({
          update: () => ({
            in: () => ({
              eq: () => ({
                select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: null } as unknown as { data: unknown; error: unknown }),
              }),
            }),
          }),
        }),
        () => ({
          update: (payload: unknown) => {
            expect(payload).toEqual(expect.objectContaining({ order_status: 'ready', manual_dispatch: false, rider_started_at: null }));
            return { in: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }) };
          },
        }),
      ];
      let ordersIdx = 0;
      let riderDone = false;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders' && !riderDone) {
          riderDone = true;
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'rider_memberships') {
          return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { id: 'membership-1' }, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        const fn = ordersQueue[ordersIdx++];
        return fn ? (fn() as ReturnType<typeof mocks.mockFrom>) : ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>);
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toContain('rolled back');
    });

    it('BUG-015: rolls back when the sibling update matched zero rows', async () => {
      const SIB_ID = '22222222-3333-4444-5555-666666666666';
      const ordersQueue: Array<() => unknown> = [
        () => ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1' }, error: null }) }) }) }),
        () => ({ select: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIB_ID, order_status: 'ready' }, error: null }) }) }) }) }),
        () => ({
          update: () => ({
            in: () => ({
              eq: () => ({
                select: () => Promise.resolve({ data: [{ id: VALID_ORDER_ID }], error: { code: 'PGRST116', message: 'zero rows' } } as unknown as { data: unknown; error: unknown }),
              }),
            }),
          }),
        }),
        () => ({
          update: (payload: unknown) => {
            expect(payload).toEqual(expect.objectContaining({ order_status: 'ready', manual_dispatch: false, rider_started_at: null }));
            return { in: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }) };
          },
        }),
      ];
      let ordersIdx = 0;
      let riderDone = false;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders' && !riderDone) {
          riderDone = true;
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'rider_memberships') {
          return { select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { id: 'membership-1' }, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        const fn = ordersQueue[ordersIdx++];
        return fn ? (fn() as ReturnType<typeof mocks.mockFrom>) : ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>);
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toContain('rolled back');
    });

    it('should block batch dispatch when the sibling stop is not ready', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1' }, error: null })
        .mockResolvedValueOnce({ data: { is_online: true, is_active: true }, error: null })
        .mockResolvedValueOnce({ data: { id: 'sibling', order_status: 'preparing' }, error: null });
      mocks.mockMaybeSingle.mockResolvedValueOnce({ data: { id: 'membership-1' }, error: null });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Batch sibling is not ready — trip not dispatched');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('should block batch dispatch when the rider is offline', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1' }, error: null })
        .mockResolvedValueOnce({ data: { is_online: false, is_active: true }, error: null });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider is offline or inactive — trip not dispatched');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });

  // ─── 5. riderAcceptOrder transitions ──────────────────────────────
  describe('riderAcceptOrder', () => {
    it('should assign rider to order when order is preparing or ready', async () => {
      const mockOrder = { distance_km: 5.2, duration_seconds: 600, lat: 24.79, lng: 85.01 };
      const mockRider = { phone: '8888888888' };
      const mockUpdatedRows = [{ id: VALID_ORDER_ID }];

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null }, error: null }) }) }) }) // early rider_id check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }) }) }) // no pending returns
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                  in: () => ({
                    select: () => Promise.resolve({ data: mockUpdatedRows, error: null }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await riderAcceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(true);
      // payout slab for 5.2 km = ceil(12 × 5.2) = 63
      expect((result as { earning: number }).earning).toBe(63);
    });

    it('should reject if order already taken (no rows updated)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: 'other-rider' }, error: null }) }) }) }); // early check: taken

      const result = await riderAcceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order already taken or no longer available');
    });

    it('should reject if rider does not exist', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderNotFoundQuery); // verifyRiderExists fails

      const result = await riderAcceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider not found');
    });

    it('scenario 6.1: should preserve original rider assignment when rider goes offline and reject second rider accept', async () => {
      const RIDER_2_ID = '22222222-3333-4444-5555-666666666666';
      mocks.mockVerifyRiderSession.mockResolvedValueOnce({
        success: true,
        session: { id: RIDER_2_ID, name: 'Second Rider', phone: '8888888888' },
      });
      const mockRider2Query = {
        select: () => ({
          eq: () => ({
            eq: () => ({
              single: () => Promise.resolve({ data: { id: RIDER_2_ID }, error: null }),
            }),
          }),
        }),
      };
      mocks.mockFrom
        .mockReturnValueOnce(mockRider2Query) // verifyRiderExists for RIDER_2
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID }, error: null }) }) }) }); // early check: order already has rider_id

      const result = await riderAcceptOrder('mock-token-2', VALID_ORDER_ID, RIDER_2_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order already taken or no longer available');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });

  // ─── 6. startRiding transitions ───────────────────────────────────
  describe('startRiding', () => {
    it('VC-5.2: never transitions ready → out_for_delivery without a verified pickup code', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID, order_status: 'ready', manual_dispatch: true }, error: null }) }) }) }); // order select

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/pickup code/i);
    });

    it('should return the pickup-gate error while manual_dispatch is false/null', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID, order_status: 'ready', manual_dispatch: false }, error: null }) }) }) });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/pickup code/i);
    });

    it('should return the pickup-gate error for any other non-delivered status', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID, order_status: 'created' }, error: null }) }) }) });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/pickup code/i);
    });

    it('should reject if order belongs to a different rider', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: 'other-rider', order_status: 'ready' }, error: null }) }) }) });

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Not your order');
    });

    it('should reject if rider does not exist', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderNotFoundQuery); // verifyRiderExists fails

      const result = await startRiding('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider not found');
    });
  });

  // ─── 7. markOrderAsDeliveredRider transitions ───────────────────────
  describe('markOrderAsDeliveredRider', () => {
    it('should transition out_for_delivery → delivered', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID, order_status: 'out_for_delivery', rider_earning: 150, lat: 24.79, lng: 85.01, pickup_otp_verified_at: '2026-10-19T10:00:00.000Z' }, error: null }) }) }) }) // order select
        .mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_order_id: VALID_ORDER_ID,
        p_rider_id: VALID_RIDER_ID,
        p_rider_earning: 150,
        p_restaurant_id: TENANT,
      });
    });

    it('should reject if not out_for_delivery', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID, order_status: 'ready', rider_earning: 150 }, error: null }) }) }) });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order must be out for delivery');
    });

    it('should reject if order belongs to a different rider', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: 'other-rider', order_status: 'out_for_delivery', rider_earning: 150 }, error: null }) }) }) });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Not your order');
    });

    it('should preserve rider_earning on transition', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID, order_status: 'out_for_delivery', rider_earning: 450, lat: 24.79, lng: 85.01, pickup_otp_verified_at: '2026-10-19T10:00:00.000Z' }, error: null }) }) }) }) // order select
        .mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_order_id: VALID_ORDER_ID,
        p_rider_id: VALID_RIDER_ID,
        p_rider_earning: 450, // earning preserved perfectly
        p_restaurant_id: TENANT,
      });
    });

    it('should reject if rider does not exist', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderNotFoundQuery); // verifyRiderExists fails

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Rider not found');
    });
  });
});
