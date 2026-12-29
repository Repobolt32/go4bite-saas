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
  mockDelete: vi.fn(),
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

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/tenant', () => ({
  TenantResolutionError: class TenantResolutionError extends Error {},
  requireTenant: vi.fn(async () => ({
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'test',
    name: 'Test',
    status: 'active',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
  })),
}));

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({ kind: 'apex' })),
  resolveOrderTenant: vi.fn(async () => ({
    tenantId: '11111111-1111-4111-8111-111111111111',
    source: 'path',
  })),
  resolveReadTenant: vi.fn(async () => ({
    ok: true,
    tenantId: '11111111-1111-4111-8111-111111111111',
    source: 'path',
  })),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: distanceMocks.getGoogleMapsRouteData,
}));

vi.mock('@/lib/routePolyline', () => ({
  fetchRoutePolyline: distanceMocks.fetchRoutePolyline,
}));

vi.mock('next/cache', () => ({
  revalidatePath: cacheMocks.revalidatePath,
  unstable_cache: (fn: unknown) => fn,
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
  const TENANT_ID = '11111111-1111-4111-8111-111111111111';

  const mockRiderQuery = {
    select: () => ({
      eq: () => ({
        eq: () => ({
          single: () => Promise.resolve({
            data: {
              id: VALID_RIDER_ID,
              rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_ID, status: 'active' }],
            },
            error: null,
          })
        })
      })
    })
  };

  // VC-5.2: delivery requires the rider's last known position at the drop.
  const mockRiderLocationQuery = {
    select: () => ({
      eq: () => ({
        single: () => Promise.resolve({
          data: {
            current_location: { lat: 24.79, lng: 85.01 },
            location_updated_at: new Date().toISOString(),
          },
          error: null,
        })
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

  // S2-05 delivery order reads chain id + restaurant_id before .single.
  function orderFetch(data: unknown, error: unknown = null) {
    const node: Record<string, unknown> = {
      single: () => Promise.resolve({ data, error }),
    };
    node.eq = () => node;
    return { select: () => node };
  }

  const chain = {
    select: mocks.mockSelect,
    insert: mocks.mockInsert,
    update: mocks.mockUpdate,
    delete: mocks.mockDelete,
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
    mocks.mockRpc.mockReset();
    refundMocks.executeRefund.mockResolvedValue({ success: true, data: { status: 'refunded' } });
    distanceMocks.fetchRoutePolyline.mockReset();
    distanceMocks.fetchRoutePolyline.mockResolvedValue(null);

    // Default admin session is valid
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    mocks.mockVerifyCustomerSession.mockResolvedValue({ success: true, session: { phone: CUSTOMER_PHONE, orderIds: [VALID_ORDER_ID] } });
    mocks.mockVerifyRiderSession.mockResolvedValue({
      success: true,
      session: { id: VALID_RIDER_ID, name: 'Test Rider', phone: '9999999999' },
    });

    // Setup default chain return values
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);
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
            rider_base_pay: 40,
            rider_earning: 40,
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
            accepted_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            rider_base_pay: 40,
            rider_earning: 40,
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
        data: { cancellation_fee_type: 'flat', cancellation_fee: 0 },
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
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(VALID_ORDER_ID, 240);
    });

    it('subtracts configured cancellation fee on customer stage-1 cancel', async () => {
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
            accepted_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            rider_base_pay: 40,
            rider_earning: 40,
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
        data: { cancellation_fee_type: 'flat', cancellation_fee: 30 },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Taking too long');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 1,
          cancellation_fee_amount: 30,
          cancellation_refund_amount: 210,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(VALID_ORDER_ID, 210);
      expect(result.data).toMatchObject({
        cancellation_stage: 1,
        cancellation_fee_amount: 30,
        cancellation_refund_amount: 210,
      });
    });

    it('COD cancel stores no fee and no refund so the two audit fields agree', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'preparing',
            payment_status: 'pending',
            payment_method: 'cod',
            customer_phone: CUSTOMER_PHONE,
            rider_id: null,
            created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            accepted_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            rider_base_pay: 40,
            rider_earning: 40,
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
            payment_status: 'pending',
            cancelled_by: 'customer',
          },
          error: null,
        });
      mocks.mockMaybeSingle.mockResolvedValueOnce({
        data: { cancellation_fee_type: 'percentage', cancellation_fee: 40 },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Changed my mind');

      expect(result.success).toBe(true);
      // Nothing was captured: both audit fields must be 0, not fee 0 + refund 240.
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 1,
          cancellation_fee_amount: 0,
          cancellation_refund_amount: 0,
        }),
      );
      expect(refundMocks.executeRefund).not.toHaveBeenCalled();
      expect(result.data).toMatchObject({
        cancellation_fee_amount: 0,
        cancellation_refund_amount: 0,
      });
    });

    it('applies the percentage policy to the discounted food subtotal and stores the same fee', async () => {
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
            accepted_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 230,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            discount_amount: 20,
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
      // Default 40% of discounted food (200 - 20 = 180) = 72.
      mocks.mockMaybeSingle.mockResolvedValueOnce({
        data: { cancellation_fee_type: 'percentage', cancellation_fee: 40 },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Taking too long');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 1,
          cancellation_fee_amount: 72,
          cancellation_refund_amount: 158,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(VALID_ORDER_ID, 158);
    });

    it('preview and cancel agree: the same order and policy produce the same fee and refund', async () => {
      // Mirror of trackActions.cancelPreview.test.ts "preview applies the tenant
      // percentage policy to the ex-GST food subtotal" (food 500 incl. 5% GST
      // => 190.48 fee, 545 total => 354.52 refund).
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'preparing',
            payment_status: 'paid',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: VALID_RIDER_ID,
            created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 545,
            items: [{ price: 500, quantity: 1 }],
            delivery_fee: 45,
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
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({
          data: { cancellation_fee_type: 'percentage', cancellation_fee: 40 },
          error: null,
        })
        .mockResolvedValueOnce({
          data: { tax_enabled: true, gst_rate: 5 },
          error: null,
        });

      const result = await cancelOrder(VALID_ORDER_ID, 'Taking too long');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 2,
          cancellation_fee_amount: 190.48,
          cancellation_refund_amount: 354.52,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(VALID_ORDER_ID, 354.52);
      expect(result.data).toMatchObject({
        cancellation_fee_amount: 190.48,
        cancellation_refund_amount: 354.52,
      });
      // S2-06: a stage-2 cancel creates no return and clears the earning accept
      // stored, so the rider is paid nothing by settlement.
      expect(mocks.mockInsert).not.toHaveBeenCalled();
      expect(mocks.mockUpdate.mock.calls[0][0]).toHaveProperty('rider_earning', 0);
    });

    it('S2-10: a pre-dispatch (stage-2) cancel dissolves the batch and restores the survivor solo pay + ETA', async () => {
      const SURVIVOR_ID = '99999999-8888-4777-8666-555555555555';
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'preparing',
            payment_status: 'pending',
            payment_method: 'cod',
            customer_phone: CUSTOMER_PHONE,
            rider_id: VALID_RIDER_ID,
            created_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 36,
            discount_amount: 0,
            restaurant_id: TENANT_ID,
            distance_km: 3,
            batch_id: 'batch-1',
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: { id: VALID_ORDER_ID, order_status: 'cancelled', payment_status: 'pending', cancelled_by: 'customer' },
          error: null,
        });
      // Cancellation policy, then restaurant profile (GST), then the batch
      // audit row carrying the pre-batch solo ETA for the later stop.
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({
          data: {
            solo_eta_snapshot: {
              [SURVIVOR_ID]: { duration_seconds: 480, eta_minutes: 12 },
            },
          },
          error: null,
        });
      // The surviving stop still carries its own delivery fee.
      mocks.mockNeq.mockResolvedValueOnce({
        data: [{ id: SURVIVOR_ID, order_status: 'preparing', rider_base_pay: '36', rider_earning: '36', delivery_fee: '99' }],
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Changed my mind');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({
        batch_id: null,
        batch_index: null,
        rider_earning: 36,
        duration_seconds: 480,
        eta_minutes: 12,
      });
      expect(mocks.mockDelete).toHaveBeenCalledWith();
      // The stage-2 cancel itself pays the rider nothing.
      expect(mocks.mockUpdate.mock.calls[0][0]).toHaveProperty('rider_earning', 0);
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('S2-10: a post-dispatch (stage-3) cancel is a no-op for the batch survivor', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'out_for_delivery',
            payment_status: 'pending',
            payment_method: 'cod',
            customer_phone: CUSTOMER_PHONE,
            rider_id: VALID_RIDER_ID,
            created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            rider_base_pay: 40,
            rider_earning: 40,
            discount_amount: 0,
            restaurant_id: TENANT_ID,
            distance_km: 3,
            batch_id: 'batch-1',
          },
          error: null,
        })
        .mockResolvedValueOnce({
          data: { id: VALID_ORDER_ID, order_status: 'cancelled', payment_status: 'pending', cancelled_by: 'customer' },
          error: null,
        });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      // No survivor lookup/update and no batch delete on a committed trip.
      expect(mocks.mockDelete).not.toHaveBeenCalled();
      expect(mocks.mockNeq).not.toHaveBeenCalled();
      expect(mocks.mockUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.mockUpdate.mock.calls[0][0]).not.toHaveProperty('batch_id', null);
    });

    it('allows customer cancel from out_for_delivery, creates a stage-3 return record, and defers refund', async () => {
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
            rider_base_pay: 40,
            rider_earning: 40,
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
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({ data: { cancellation_fee_type: 'flat', cancellation_fee: 0 }, error: null })
        .mockResolvedValueOnce({ data: { tax_enabled: true, gst_rate: 5 }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 3,
          // paid 240 - delivery 40; GST is never subtracted at stage 3.
          cancellation_refund_amount: 200,
          // The delivery fee is the rider's settlement line, paid once.
          rider_earning: 40,
        }),
      );
      expect(refundMocks.executeRefund).not.toHaveBeenCalled();
      expect(mocks.mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          order_id: VALID_ORDER_ID,
          rider_id: VALID_RIDER_ID,
          status: 'pending',
          return_leg_earning: 0,
        }),
      );
    });

    it('GST-22: allows customer cancel from out_for_delivery on exclusive order and defers stage-3 refund (210)', async () => {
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
            rider_base_pay: 40,
            rider_earning: 40,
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
      mocks.mockMaybeSingle.mockResolvedValueOnce({
        data: { cancellation_fee_type: 'flat', cancellation_fee: 0 },
        error: null,
      });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 3,
          // paid 250 (200 food + 10 GST + 40 delivery) - delivery 40 = 210.
          cancellation_refund_amount: 210,
          rider_earning: 40,
        }),
      );
      expect(refundMocks.executeRefund).not.toHaveBeenCalled();
      expect(mocks.mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          order_id: VALID_ORDER_ID,
          rider_id: VALID_RIDER_ID,
          status: 'pending',
          return_leg_earning: 0,
        }),
      );
    });

    it('allows customer cancel from out_for_delivery with no rider (owner delivery) and refunds immediately', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'out_for_delivery',
            payment_status: 'paid',
            payment_method: 'online',
            customer_phone: CUSTOMER_PHONE,
            rider_id: null,
            created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            rider_base_pay: 40,
            rider_earning: 40,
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
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({ data: { cancellation_fee_type: 'flat', cancellation_fee: 0 }, error: null })
        .mockResolvedValueOnce({ data: { tax_enabled: true, gst_rate: 5 }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Owner delivery delayed');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 3,
          // No rider assigned (owner delivery): still paid - delivery, no GST.
          cancellation_refund_amount: 200,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(VALID_ORDER_ID, 200);
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('COD stage 3: no fee, no refund, but still creates the return obligation', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({
          data: {
            id: VALID_ORDER_ID,
            order_status: 'out_for_delivery',
            payment_status: 'pending',
            payment_method: 'cod',
            customer_phone: CUSTOMER_PHONE,
            rider_id: VALID_RIDER_ID,
            created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
            total_amount: 240,
            items: [{ price: 200, quantity: 1 }],
            delivery_fee: 40,
            rider_base_pay: 40,
            rider_earning: 40,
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
            payment_status: 'pending',
            cancelled_by: 'customer',
          },
          error: null,
        });
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({ data: { cancellation_fee_type: 'flat', cancellation_fee: 30 }, error: null })
        .mockResolvedValueOnce({ data: { tax_enabled: false, gst_rate: 0 }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          cancellation_stage: 3,
          cancellation_fee_amount: 0,
          cancellation_refund_amount: 0,
          // The delivery fee stays the rider's settlement line.
          rider_earning: 40,
        }),
      );
      // COD collects nothing, so no fee and no provider refund.
      expect(refundMocks.executeRefund).not.toHaveBeenCalled();
      expect(mocks.mockUpdate.mock.calls[0][0]).not.toHaveProperty('payment_status');
      expect(mocks.mockInsert).toHaveBeenCalledWith(
        expect.objectContaining({
          order_id: VALID_ORDER_ID,
          rider_id: VALID_RIDER_ID,
          status: 'pending',
          return_leg_earning: 0,
        }),
      );
    });

    it('stage 3 preserves a legacy rider earning when delivery_fee is null', async () => {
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
            // Legacy rows can carry an earning but no stored delivery fee.
            delivery_fee: null,
            rider_earning: 48,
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
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({ data: { cancellation_fee_type: 'flat', cancellation_fee: 0 }, error: null })
        .mockResolvedValueOnce({ data: { tax_enabled: false, gst_rate: 0 }, error: null });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      const payload = mocks.mockUpdate.mock.calls[0][0] as Record<string, unknown>;
      // Preserves known ₹48 legacy earning and strips return/peak pay.
      expect(payload.rider_earning).toBe(48);
      expect(payload.rider_return_pay).toBe(0);
      expect(payload.rider_peak_pay).toBe(0);
      expect(payload.cancellation_refund_amount).toBe(240);
    });

    it('holds stage-3 refund with a warning when order_returns insert fails', async () => {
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
            rider_base_pay: 40,
            rider_earning: 40,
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
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({ data: { cancellation_fee_type: 'flat', cancellation_fee: 0 }, error: null })
        .mockResolvedValueOnce({ data: { tax_enabled: true, gst_rate: 5 }, error: null });
      mocks.mockInsert.mockResolvedValueOnce({ error: { message: 'insert failed', code: 'XX000' } });

      const result = await cancelOrder(VALID_ORDER_ID, 'Rider too far');

      expect(result.success).toBe(true);
      expect(refundMocks.executeRefund).not.toHaveBeenCalled();
      expect(result.warning).toMatch(/return record failed: insert failed/i);
      expect(result.warning).toMatch(/refund is held/i);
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
            rider_base_pay: 40,
            rider_earning: 40,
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
          cancellation_fee_amount: 0,
          cancellation_refund_amount: 240,
        }),
      );
      expect(refundMocks.executeRefund).toHaveBeenCalledWith(VALID_ORDER_ID, 240);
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
            rider_base_pay: 40,
            rider_earning: 40,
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
    const releasedOrder = {
      id: VALID_ORDER_ID,
      order_status: 'confirmed',
      payment_method: 'cod',
      payment_status: 'pending',
      paid_at: null,
      created_at: new Date(Date.now() - 60_000).toISOString(),
    };

    it('should transition confirmed → preparing', async () => {
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({
          data: { ...releasedOrder, lat: 24.79, lng: 85.01, total_amount: 400 },
          error: null,
        })
        .mockResolvedValueOnce({ data: { prep_time_minutes: 30 }, error: null }); // tenant settings
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'preparing' },
        error: null,
      }); // UPDATE result

      distanceMocks.getGoogleMapsRouteData.mockResolvedValueOnce({ distanceKm: 5.0, durationSeconds: 900 });

      const result = await ownerAcceptOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.data?.order_status).toBe('preparing');
      // Prep time comes from the path tenant's settings row, not the legacy singleton.
      expect(mocks.mockFrom).toHaveBeenCalledWith('restaurant_settings_v2');
      expect(mocks.mockFrom).not.toHaveBeenCalledWith('restaurant_settings');
      expect(mocks.mockEq).toHaveBeenCalledWith('restaurant_id', TENANT_ID);
    });

    it('should reject if not confirmed', async () => {
      mocks.mockMaybeSingle.mockResolvedValueOnce({
        data: { ...releasedOrder, order_status: 'created', lat: null, lng: null, total_amount: 400 },
        error: null,
      });

      const result = await ownerAcceptOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Only confirmed orders can be accepted or rejected.');
    });

    it('should reject if order not found', async () => {
      mocks.mockMaybeSingle.mockResolvedValueOnce({ data: null, error: { message: 'Not found' } });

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
      mocks.mockMaybeSingle
        .mockResolvedValueOnce({
          data: {
            ...releasedOrder,
            lat: 24.79,
            lng: 85.01,
            total_amount: 400,
            distance_km: null,
            duration_seconds: null,
          },
          error: null,
        })
        .mockResolvedValueOnce({ data: { prep_time_minutes: 20 }, error: null }); // tenant settings
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'preparing' },
        error: null,
      }); // UPDATE result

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
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') {
          return {
            select: () => ({
              eq: () => ({
                single: () => Promise.resolve({
                  data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: null, restaurant_id: '11111111-1111-4111-8111-111111111111' },
                  error: null,
                }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'order_pickup_codes') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: { order_id: VALID_ORDER_ID }, error: null }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      mocks.mockRpc.mockResolvedValueOnce({
        data: [{ order_id: VALID_ORDER_ID, dispatched: true }],
        error: null,
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.dispatchedVia).toBe('rider');
      expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_pickup_order', {
        p_restaurant_id: '11111111-1111-4111-8111-111111111111',
        p_order_ids: [VALID_ORDER_ID],
        p_dispatched_by: 'owner',
      });
    });

    it('should reject if not ready', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: { id: VALID_ORDER_ID, order_status: 'preparing', rider_id: VALID_RIDER_ID, restaurant_id: '11111111-1111-4111-8111-111111111111' },
        error: null,
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Can only dispatch ready orders');
    });

    it('should dispatch riderless ready order via owner branch', async () => {
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'orders') {
          return {
            select: () => ({
              eq: () => ({
                single: () => Promise.resolve({
                  data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: null, batch_id: null, restaurant_id: '11111111-1111-4111-8111-111111111111' },
                  error: null,
                }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'order_pickup_codes') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: { order_id: VALID_ORDER_ID }, error: null }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      mocks.mockRpc.mockResolvedValueOnce({
        data: [{ order_id: VALID_ORDER_ID, dispatched: true }],
        error: null,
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
      const SIBLING_ID = '33333333-4444-5555-6666-777777777777';
      let ordersCall = 0;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders') {
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'orders') {
          ordersCall++;
          if (ordersCall === 1) {
            return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
          if (ordersCall === 2) {
            return { select: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIBLING_ID, order_status: 'ready', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
        }
        if (table === 'order_pickup_codes') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: { order_id: VALID_ORDER_ID }, error: null }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      mocks.mockRpc.mockResolvedValueOnce({
        data: [
          { order_id: VALID_ORDER_ID, dispatched: true },
          { order_id: SIBLING_ID, dispatched: true },
        ],
        error: null,
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(true);
      expect(result.dispatchedVia).toBe('rider');
      expect(mocks.mockRpc).toHaveBeenCalledWith('dispatch_pickup_order', {
        p_restaurant_id: '11111111-1111-4111-8111-111111111111',
        p_order_ids: [VALID_ORDER_ID, SIBLING_ID],
        p_dispatched_by: 'owner',
      });
    });

    it('BUG-015: fails dispatch when the dispatch_pickup_order RPC fails', async () => {
      const SIB_ID = '22222222-3333-4444-5555-666666666666';
      let ordersCall = 0;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders') {
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'orders') {
          ordersCall++;
          if (ordersCall === 1) {
            return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
          if (ordersCall === 2) {
            return { select: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIB_ID, order_status: 'ready', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
        }
        if (table === 'order_pickup_codes') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: { order_id: VALID_ORDER_ID }, error: null }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      mocks.mockRpc.mockResolvedValueOnce({
        data: null,
        error: { message: 'RPC failure' },
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Could not dispatch order');
    });

    it('BUG-015: fails dispatch when the sibling stop is not ready to dispatch in RPC', async () => {
      const SIB_ID = '22222222-3333-4444-5555-666666666666';
      let ordersCall = 0;
      mocks.mockFrom.mockImplementation((table: string) => {
        if (table === 'riders') {
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        if (table === 'orders') {
          ordersCall++;
          if (ordersCall === 1) {
            return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
          if (ordersCall === 2) {
            return { select: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIB_ID, order_status: 'ready', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
          }
        }
        if (table === 'order_pickup_codes') {
          return {
            select: () => ({
              eq: () => ({
                maybeSingle: () => Promise.resolve({ data: { order_id: VALID_ORDER_ID }, error: null }),
              }),
            }),
          } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      });

      mocks.mockRpc.mockResolvedValueOnce({
        data: [
          { order_id: VALID_ORDER_ID, dispatched: true },
          { order_id: SIB_ID, dispatched: false },
        ],
        error: null,
      });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order is not ready to dispatch');
    });

    it('should block batch dispatch when the sibling stop is not ready', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null })
        .mockResolvedValueOnce({ data: { is_online: true, is_active: true }, error: null })
        .mockResolvedValueOnce({ data: { id: 'sibling', order_status: 'preparing', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null });

      const result = await dispatchOrder(VALID_ORDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Batch sibling is not ready — trip not dispatched');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('should block batch dispatch when the rider is offline', async () => {
      mocks.mockSingle
        .mockResolvedValueOnce({ data: { id: VALID_ORDER_ID, order_status: 'ready', rider_id: VALID_RIDER_ID, batch_id: 'batch-1', restaurant_id: '11111111-1111-4111-8111-111111111111' }, error: null })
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
      const mockOrder = { distance_km: 5.2, duration_seconds: 600, lat: 24.79, lng: 85.01, rider_earning: 63, delivery_fee: 63 };
      const mockRider = { phone: '8888888888' };
      const mockUpdatedRows = [{ id: VALID_ORDER_ID }];

      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: null, restaurant_id: TENANT_ID }, error: null }) }) }) }) // early tenant check
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockOrder, error: null }) }) }) }) // order details
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: mockRider, error: null }) }) }) }) // rider phone
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ eq: () => ({ not: () => ({ limit: () => Promise.resolve({ data: null, error: null }) }) }) }) }) }) // active orders check
        .mockReturnValueOnce({ // FCFS update
          update: () => ({
            eq: () => ({
              is: () => ({
                is: () => ({
                  in: () => ({
                    eq: () => ({
                      select: () => Promise.resolve({ data: mockUpdatedRows, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        });

      const result = await riderAcceptOrder('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(true);
      // S2-02: earning is the order's stored delivery fee.
      expect((result as { earning: number }).earning).toBe(63);
    });

    it('should reject if order already taken (no rows updated)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: 'other-rider', restaurant_id: TENANT_ID }, error: null }) }) }) }); // early check: taken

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
              single: () => Promise.resolve({
                data: {
                  id: RIDER_2_ID,
                  rider_memberships: [{ id: 'membership-a', restaurant_id: TENANT_ID, status: 'active' }],
                },
                error: null,
              }),
            }),
          }),
        }),
      };
      mocks.mockFrom
        .mockReturnValueOnce(mockRider2Query) // verifyRiderExists for RIDER_2
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { rider_id: VALID_RIDER_ID, restaurant_id: TENANT_ID }, error: null }) }) }) }); // early check: order already has rider_id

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
        .mockReturnValueOnce(orderFetch({ rider_id: VALID_RIDER_ID, order_status: 'out_for_delivery', rider_earning: 150, delivery_fee: 150, restaurant_id: TENANT_ID, lat: 24.79, lng: 85.01, pickup_otp_verified_at: '2026-10-19T10:00:00.000Z' })) // order select
        .mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_restaurant_id: TENANT_ID,
        p_order_id: VALID_ORDER_ID,
        p_rider_id: VALID_RIDER_ID,
      });
    });

    it('should reject if not out_for_delivery', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce(orderFetch({ rider_id: VALID_RIDER_ID, order_status: 'ready', rider_earning: 150, restaurant_id: TENANT_ID }));

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order must be out for delivery');
    });

    it('should reject if order belongs to a different rider', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce(orderFetch({ rider_id: 'other-rider', order_status: 'out_for_delivery', rider_earning: 150, restaurant_id: TENANT_ID }));

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Not your order');
    });

    it('should preserve rider_earning on transition', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(mockRiderQuery) // verifyRiderExists
        .mockReturnValueOnce(orderFetch({ rider_id: VALID_RIDER_ID, order_status: 'out_for_delivery', rider_earning: 450, delivery_fee: 450, restaurant_id: TENANT_ID, lat: 24.79, lng: 85.01, pickup_otp_verified_at: '2026-10-19T10:00:00.000Z' })) // order select
        .mockReturnValueOnce(mockRiderLocationQuery);

      mocks.mockRpc.mockResolvedValueOnce({ error: null });

      const result = await markOrderAsDeliveredRider('valid_token', VALID_ORDER_ID, VALID_RIDER_ID);
      expect(result.success).toBe(true);
      expect(mocks.mockRpc).toHaveBeenCalledWith('deliver_order', {
        p_restaurant_id: TENANT_ID,
        p_order_id: VALID_ORDER_ID,
        p_rider_id: VALID_RIDER_ID,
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
