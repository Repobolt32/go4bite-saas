import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockEq: vi.fn(),
  mockIs: vi.fn(),
  mockIn: vi.fn(),
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockUpsert: vi.fn(),
  mockDelete: vi.fn(),
  mockOrder: vi.fn(),
  mockRpc: vi.fn(),
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

const ownerMocks = vi.hoisted(() => ({
  mockInitiateRefund: vi.fn().mockResolvedValue({ success: true }),
}));

const tenantMocks = vi.hoisted(() => {
  class TenantResolutionError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'TenantResolutionError';
    }
  }
  return {
    mockRequireTenant: vi.fn(),
    mockTenantDb: vi.fn(),
    mockTenantUpdate: vi.fn(),
    mockTenantEq: vi.fn(),
    TenantResolutionError,
  };
});

const pickupCodeMocks = vi.hoisted(() => ({
  mockMintPickupCode: vi.fn().mockResolvedValue({ success: true }),
  mockClosePickupCode: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/pickupCode', () => ({
  mintPickupCode: pickupCodeMocks.mockMintPickupCode,
  closePickupCode: pickupCodeMocks.mockClosePickupCode,
}));

vi.mock('@/app/actions/ownerActions', () => ({
  initiateRefund: ownerMocks.mockInitiateRefund,
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/tenant', () => ({
  requireTenant: tenantMocks.mockRequireTenant,
  TenantResolutionError: tenantMocks.TenantResolutionError,
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: tenantMocks.mockTenantDb,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    storage: {
      from: () => ({
        upload: vi.fn(() => Promise.resolve({ error: null })),
        getPublicUrl: () => ({ data: { publicUrl: 'https://example.com/dish.jpg' } }),
      }),
    },
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

import { revalidateTag } from 'next/cache';

import {
  updateOrderStatus,
  updatePaymentStatus,
  deleteOrder,
  toggleItemAvailability,
  updateItemPrice,
  addMenuItem,
  updateMenuItem,
  getCategories,
  toggleMenuItemFeatured,
  createCategory,
  updateCategory,
  reorderCategory,
  toggleCategoryActive,
  deleteCategory,
  deleteMenuItem,
  uploadDishImage,
} from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';
const VALID_ITEM = 'b1c2d3e4-f5a6-7890-1234-567890abcdef';

describe('adminActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    const chain: Record<string, unknown> = {
      select: mocks.mockSelect,
      insert: mocks.mockInsert,
      update: mocks.mockUpdate,
      upsert: mocks.mockUpsert,
      delete: mocks.mockDelete,
      eq: mocks.mockEq,
      is: mocks.mockIs,
      in: mocks.mockIn,
      order: mocks.mockOrder,
      single: mocks.mockSingle,
      maybeSingle: mocks.mockMaybeSingle,
      then: (resolve: (value: unknown) => void) => resolve({ data: null, error: null }),
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockEq.mockReturnValue(chain);
    mocks.mockIs.mockReturnValue(chain);
    mocks.mockIn.mockReturnValue(chain);
    mocks.mockUpsert.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);

    tenantMocks.mockRequireTenant.mockResolvedValue({
      id: 'tenant-a',
      slug: 'resto-a',
      name: 'A',
      status: 'active',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
    });
    tenantMocks.mockTenantEq.mockResolvedValue({ error: null });
    tenantMocks.mockTenantUpdate.mockReturnValue({ eq: tenantMocks.mockTenantEq });
    tenantMocks.mockTenantDb.mockReturnValue({ update: tenantMocks.mockTenantUpdate });

    mocks.mockSingle.mockResolvedValue({ data: null, error: null });
    mocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
  });

  describe('auth guards', () => {
    it('should reject updateOrderStatus without session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
      const result = await updateOrderStatus(VALID_ORDER, 'preparing');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject deleteOrder without session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject addMenuItem without session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
      const result = await addMenuItem({ name: 'Pizza', price: 200, category: 'Main', is_available: true });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });

    it('should reject uploadDishImage without session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
      const formData = new FormData();
      const file = new File(['test'], 'test.jpg', { type: 'image/jpeg' });
      formData.append('file', file);
      const result = await uploadDishImage(formData);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
    });
  });

  describe('updateOrderStatus', () => {
    // The stage-aware cancel path reads restaurant_profile (for GST settings)
    // before the guarded update. Admin cancels never charge a customer fee.
    const profileStub = () => ({
      select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { tax_enabled: false, gst_rate: 0 }, error: null }) }) }),
    });

    it('should update order status on valid transition', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'online' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) }) });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(true);
    });

    it('S1-07: stamps accepted_at when the dashboard moves an unaccepted order to preparing', async () => {
      let captured: Record<string, unknown> = {};
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'confirmed', payment_status: 'paid', payment_method: 'online', rider_id: null, accepted_at: null }, error: null }) }) }) })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            captured = payload;
            return { eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) };
          },
        });

      const result = await updateOrderStatus(VALID_ORDER, 'preparing');

      expect(result.success).toBe(true);
      expect(captured).toMatchObject({ order_status: 'preparing', accepted_at: expect.any(String) });
    });

    it('S1-07: preserves an accepted_at already stamped by the owner bell', async () => {
      let captured: Record<string, unknown> = {};
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'confirmed', payment_status: 'paid', payment_method: 'online', rider_id: null, accepted_at: '2026-12-11T09:00:00.000Z' }, error: null }) }) }) })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            captured = payload;
            return { eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) };
          },
        });

      const result = await updateOrderStatus(VALID_ORDER, 'preparing');

      expect(result.success).toBe(true);
      expect(captured).not.toHaveProperty('accepted_at');
    });

    it('VC-5.2: stamps pickup proof when an admin forces out_for_delivery', async () => {
      let captured: unknown;
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'ready', rider_id: null }, error: null }) }) }) })
        .mockReturnValueOnce({
          update: (payload: unknown) => {
            captured = payload;
            return { eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }) }) }) }) };
          },
        });
      const result = await updateOrderStatus(VALID_ORDER, 'out_for_delivery');
      expect(result.success).toBe(true);
      expect(captured).toEqual(expect.objectContaining({
        order_status: 'out_for_delivery',
        pickup_otp_verified_at: expect.any(String),
        manual_dispatch: true,
        manual_dispatch_note: 'Admin forced out-for-delivery: pickup verified in person',
      }));
    });

    it('settles a COD order when an admin marks it delivered', async () => {
      let captured: Record<string, unknown> = {};
      mocks.mockFrom
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({
              single: () => Promise.resolve({
                data: {
                  order_status: 'out_for_delivery',
                  payment_status: 'pending',
                  payment_method: 'cod',
                  batch_id: null,
                  rider_id: null,
                },
                error: null,
              }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            captured = payload;
            return {
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }),
                  }),
                }),
              }),
            };
          },
        });

      const result = await updateOrderStatus(VALID_ORDER, 'delivered');

      expect(result.success).toBe(true);
      expect(captured).toMatchObject({
        order_status: 'delivered',
        payment_status: 'paid',
      });
      expect(typeof captured.delivered_at).toBe('string');
    });

    it('BUG-011: refuses admin force-delivered when a rider is assigned', async () => {
      mocks.mockSingle.mockResolvedValueOnce({
        data: {
          order_status: 'out_for_delivery',
          payment_status: 'paid',
          payment_method: 'cod',
          batch_id: null,
          rider_id: 'rider-1',
        },
        error: null,
      });

      const result = await updateOrderStatus(VALID_ORDER, 'delivered');

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/rider completes delivery/i);
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('should return error on DB failure during update', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'online' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: null, error: { message: 'DB error' } }) }) }) }) }) });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });

    it('BUG-014 race: should fail when a concurrent update changed the order status (0-row guarded update)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'online' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) }) }) });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/refresh|changed/i);
    });

    it('BUG-014 race: refunds when payment landed between read and guarded cancel update', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'pending', payment_method: 'online', total_amount: 240, restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) }) });

      ownerMocks.mockInitiateRefund.mockResolvedValueOnce({ success: true });

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

      expect(result.success).toBe(true);
      expect(ownerMocks.mockInitiateRefund).toHaveBeenCalledWith(VALID_ORDER, 240);
    });

    it('should reject non-UUID orderId', async () => {
      const result = await updateOrderStatus('not-a-uuid', 'confirmed');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid order ID');
    });

    it('should reject invalid status values', async () => {
      const result = await updateOrderStatus(VALID_ORDER, 'hacked');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid status');
    });

    it('should skip update when status is unchanged', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'confirmed' }, error: null }) }) }),
      });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(true);
    });

    it('should reject delivered -> confirmed (backwards transition)', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'delivered' }, error: null }) }) }),
      });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
    });

    it('should reject created -> delivered (skipping steps)', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created' }, error: null }) }) }),
      });
      const result = await updateOrderStatus(VALID_ORDER, 'delivered');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
    });

    it('should allow created -> cancelled', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'pending', restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }) }) }) }) }) });
      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
      expect(result.success).toBe(true);
    });

    it('HUNT-001: admin cancel clears delivered_at', async () => {
      let captured: unknown;
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'pending', batch_id: null, restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({
          update: (payload: unknown) => {
            captured = payload;
            return { eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }) }) }) }) };
          },
        });
      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
      expect(result.success).toBe(true);
      expect(captured).toEqual(expect.objectContaining({ order_status: 'cancelled', delivered_at: null }));
    });

    it('should allow created -> cancelled and trigger refund when payment status is paid', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'online', total_amount: 240, restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) }) });

      ownerMocks.mockInitiateRefund.mockResolvedValueOnce({ success: true });

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

      expect(result.success).toBe(true);
      expect(ownerMocks.mockInitiateRefund).toHaveBeenCalledWith(VALID_ORDER, 240);
    });

    it('should return warning when created -> cancelled but refund fails', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'online', total_amount: 240, restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) }) });

      ownerMocks.mockInitiateRefund.mockResolvedValueOnce({ success: false, error: 'Razorpay error' });

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

      expect(result.success).toBe(true);
      expect(result.warning).toContain('Order cancelled and refund flagged for retry: Razorpay error.');
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund' });
      expect(mocks.mockUpdate).not.toHaveBeenCalledWith({ payment_status: 'paid' });
    });

    it('P11: provider fetch failure after cancel never leaves cancelled+paid', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'online', total_amount: 240, restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, order_status: 'cancelled', payment_status: 'paid' }, error: null }) }) }) }) }) });

      ownerMocks.mockInitiateRefund.mockResolvedValueOnce({ success: false, error: 'Failed to fetch payment details from Razorpay' });

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

      expect(result.success).toBe(true);
      expect(result.warning).toContain('refund flagged for retry');
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ payment_status: 'requires_refund' });
      expect(mocks.mockUpdate).not.toHaveBeenCalledWith({ payment_status: 'paid' });
    });

    it.each(['preparing', 'ready', 'out_for_delivery'])(
      'S1-06 regression guard: refuses a raw post-accept cancel from %s',
      async (status) => {
        mocks.mockFrom.mockReturnValueOnce({
          select: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({
                  data: { order_status: status, payment_status: 'paid', payment_method: 'online', rider_id: 'r1' },
                  error: null,
                }),
            }),
          }),
        });

        const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

        expect(result.success).toBe(false);
        expect(result.error).toContain('Cannot transition');
        expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
        expect(ownerMocks.mockInitiateRefund).not.toHaveBeenCalled();
      }
    );

    it('should reject delivered -> preparing (backwards from terminal)', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'delivered' }, error: null }) }) }),
      });
      const result = await updateOrderStatus(VALID_ORDER, 'preparing');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
    });

    it('should return error when order not found during status fetch', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: { message: 'not found' } }) }) }),
      });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });

    it('should restore batch survivor to solo earning when admin cancels a batched order', async () => {
      let capturedSurvivorUpdate: Record<string, unknown> | null = null;
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'confirmed', payment_status: 'pending', batch_id: 'batch-1', restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }) }) }) }) }) })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ neq: () => Promise.resolve({ data: [{ id: 'survivor-id', rider_base_pay: 40, rider_earning: 40, delivery_fee: 99, order_status: 'ready' }], error: null }) }) }) })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            capturedSurvivorUpdate = payload;
            return { eq: () => Promise.resolve({ error: null }) };
          },
        })
        .mockReturnValueOnce({ delete: () => ({ eq: () => Promise.resolve({ error: null }) }) });

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

      expect(result.success).toBe(true);
      expect(capturedSurvivorUpdate).toEqual({ batch_id: null, batch_index: null, rider_earning: 40 });
      expect(mocks.mockFrom).toHaveBeenCalledWith('batches');
    });

    it('should restore return pay on a batched survivor with distance_km when return pay is enabled', async () => {
      const { getRiderPayoutConfig } = await import('@/lib/riderPayoutConfig');
      vi.mocked(getRiderPayoutConfig).mockResolvedValueOnce({
        perKmRate: 12,
        returnPayEnabled: true,
        returnPayPerKm: 3,
      });
      let capturedSurvivorUpdate: Record<string, unknown> | null = null;
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'confirmed', payment_status: 'pending', batch_id: 'batch-1', restaurant_id: 'tenant-1' }, error: null }) }) }) })
        .mockReturnValueOnce(profileStub())
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }) }) }) }) }) })
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({
              neq: () =>
                Promise.resolve({
                  data: [{
                    id: 'survivor-id',
                    rider_base_pay: 36,
                    rider_return_pay: 0,
                    rider_peak_pay: 10,
                    rider_earning: 46,
                    distance_km: 3.4,
                    delivery_fee: 99,
                    order_status: 'ready',
                    restaurant_id: 'tenant-1',
                  }],
                  error: null,
                }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            capturedSurvivorUpdate = payload;
            return { eq: () => Promise.resolve({ error: null }) };
          },
        })
        .mockReturnValueOnce({ delete: () => ({ eq: () => Promise.resolve({ error: null }) }) });

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

      expect(result.success).toBe(true);
      expect(capturedSurvivorUpdate).toEqual({
        batch_id: null,
        batch_index: null,
        rider_base_pay: 36,
        rider_return_pay: 10,
        rider_earning: 56,
      });
    });

    it('keeps frozen base pay and zeroes return/peak pay on stage-3 cancel, and does not invent peak for null survivor', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-27T14:30:00.000Z')); // 20:00 IST
      try {
        const { getRiderPayoutConfig } = await import('@/lib/riderPayoutConfig');
        vi.mocked(getRiderPayoutConfig).mockResolvedValueOnce({
          perKmRate: 12,
          returnPayEnabled: true,
          returnPayPerKm: 3,
          peakPayEnabled: true,
          peakPayStart: '19:00',
          peakPayEnd: '22:00',
          peakPayAmount: 30,
        });
        let capturedSurvivorUpdate: Record<string, unknown> | null = null;
        mocks.mockFrom
          .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'confirmed', payment_status: 'pending', batch_id: 'batch-1', restaurant_id: 'tenant-1' }, error: null }) }) }) })
          .mockReturnValueOnce(profileStub())
          .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }) }) }) }) }) })
          .mockReturnValueOnce({
            select: () => ({
              eq: () => ({
                neq: () =>
                  Promise.resolve({
                    data: [{
                      id: 'survivor-id',
                      rider_base_pay: 36,
                      rider_return_pay: 0,
                      rider_peak_pay: null,
                      rider_earning: 36,
                      distance_km: 3.4,
                      delivery_fee: 99,
                      order_status: 'ready',
                      restaurant_id: 'tenant-1',
                    }],
                    error: null,
                  }),
              }),
            }),
          })
          .mockReturnValueOnce({
            update: (payload: Record<string, unknown>) => {
              capturedSurvivorUpdate = payload;
              return { eq: () => Promise.resolve({ error: null }) };
            },
          })
          .mockReturnValueOnce({ delete: () => ({ eq: () => Promise.resolve({ error: null }) }) });

        const result = await updateOrderStatus(VALID_ORDER, 'cancelled');

        expect(result.success).toBe(true);
        expect(capturedSurvivorUpdate).toEqual({
          batch_id: null,
          batch_index: null,
          rider_base_pay: 36,
          rider_return_pay: 10,
          rider_earning: 46,
        });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('updatePaymentStatus', () => {
    it('should update payment status on valid transition', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'pending', payment_method: 'cod' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER }, error: null }) }) }) }) }) });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(true);
    });

    it('should fail when a concurrent update changed the payment status (0-row guarded update)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'pending', payment_method: 'cod' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) }) }) });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/refresh|changed/i);
    });

    it('should reject non-UUID orderId', async () => {
      const result = await updatePaymentStatus('not-a-uuid', 'paid');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid order ID');
    });

    it('should reject invalid payment status values', async () => {
      const result = await updatePaymentStatus(VALID_ORDER, 'hacked');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid payment status');
    });

    it('should reject pending -> refunded (skipping steps)', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'pending' }, error: null }) }) }),
      });
      const result = await updatePaymentStatus(VALID_ORDER, 'refunded');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
    });

    it('should reject refunded -> paid (backwards from terminal)', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'refunded' }, error: null }) }) }),
      });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
    });

    it('should allow paid -> refund_processing', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'paid' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER }, error: null }) }) }) }) }) });
      const result = await updatePaymentStatus(VALID_ORDER, 'refund_processing');
      expect(result.success).toBe(true);
    });

    it('should skip update when payment status is unchanged', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'paid' }, error: null }) }) }),
      });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(true);
    });

    it('should return error when order not found', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: { message: 'not found' } }) }) }),
      });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Order not found');
    });
  });

  describe('deleteOrder', () => {
    it('should soft delete order by setting deleted_at if status is delivered', async () => {
      const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'delivered' }, error: null });
      const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

      const mockIs = vi.fn().mockResolvedValue({ error: null });
      const mockEqUpdate = vi.fn().mockReturnValue({ is: mockIs });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEqUpdate });

      mocks.mockFrom
        .mockReturnValueOnce({ select: mockSelect })
        .mockReturnValueOnce({ update: mockUpdate });

      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(true);
      expect(mockIs).toHaveBeenCalled();
    });

    it('should soft delete order by setting deleted_at if status is cancelled', async () => {
      const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'cancelled' }, error: null });
      const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

      const mockIs = vi.fn().mockResolvedValue({ error: null });
      const mockEqUpdate = vi.fn().mockReturnValue({ is: mockIs });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEqUpdate });

      mocks.mockFrom
        .mockReturnValueOnce({ select: mockSelect })
        .mockReturnValueOnce({ update: mockUpdate });

      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(true);
      expect(mockIs).toHaveBeenCalled();
    });

    it('should reject soft deletion if order status is active (preparing)', async () => {
      const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'preparing' }, error: null });
      const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

      mocks.mockFrom.mockReturnValueOnce({ select: mockSelect });

      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Only delivered or cancelled');
    });

    it('should reject soft deletion if order status is active (out_for_delivery)', async () => {
      const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'out_for_delivery' }, error: null });
      const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

      mocks.mockFrom.mockReturnValueOnce({ select: mockSelect });

      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Only delivered or cancelled');
    });

    it('should restore batch survivor when soft-deleting a batched cancelled order', async () => {
      let capturedSurvivorUpdate: Record<string, unknown> | null = null;
      const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'cancelled', batch_id: 'batch-9' }, error: null });
      const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

      const mockIs = vi.fn().mockResolvedValue({ error: null });
      const mockEqUpdate = vi.fn().mockReturnValue({ is: mockIs });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEqUpdate });

      mocks.mockFrom
        .mockReturnValueOnce({ select: mockSelect })
        .mockReturnValueOnce({ update: mockUpdate })
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ neq: () => Promise.resolve({ data: [{ id: 'survivor-id', rider_base_pay: 40, rider_earning: 40, delivery_fee: 99, order_status: 'ready' }], error: null }) }) }) })
        .mockReturnValueOnce({
          update: (payload: Record<string, unknown>) => {
            capturedSurvivorUpdate = payload;
            return { eq: () => Promise.resolve({ error: null }) };
          },
        })
        .mockReturnValueOnce({ delete: () => ({ eq: () => Promise.resolve({ error: null }) }) });

      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(true);
      expect(capturedSurvivorUpdate).toEqual({ batch_id: null, batch_index: null, rider_earning: 40 });
      expect(mocks.mockFrom).toHaveBeenCalledWith('batches');
    });

    it('propagates a resolved survivor-update failure to the caller (F23)', async () => {
      // survivor select OK with one active row; update chain resolves { error: { message: 'row locked' } }
      const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'cancelled', batch_id: 'batch-9' }, error: null });
      const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

      const mockIs = vi.fn().mockResolvedValue({ error: null });
      const mockEqUpdate = vi.fn().mockReturnValue({ is: mockIs });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEqUpdate });

      mocks.mockFrom
        .mockReturnValueOnce({ select: mockSelect })
        .mockReturnValueOnce({ update: mockUpdate })
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({
              neq: () =>
                Promise.resolve({
                  data: [{ id: 'survivor-id', rider_base_pay: 40, rider_earning: 40, delivery_fee: 99, order_status: 'ready' }],
                  error: null,
                }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: () => ({
            eq: () => Promise.resolve({ error: { message: 'row locked' } }),
          }),
        });

      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/batch cleanup failed/i);
    });

    it('still succeeds when the batch audit row was already absent', async () => {
      // delete chain resolves { error: null, count: 0 } ??? cleanup success (idempotent)
      const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'cancelled', batch_id: 'batch-9' }, error: null });
      const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

      const mockIs = vi.fn().mockResolvedValue({ error: null });
      const mockEqUpdate = vi.fn().mockReturnValue({ is: mockIs });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEqUpdate });

      mocks.mockFrom
        .mockReturnValueOnce({ select: mockSelect })
        .mockReturnValueOnce({ update: mockUpdate })
        .mockReturnValueOnce({
          select: () => ({
            eq: () => ({
              neq: () =>
                Promise.resolve({
                  data: [{ id: 'survivor-id', rider_base_pay: 40, rider_earning: 40, delivery_fee: 99, order_status: 'ready' }],
                  error: null,
                }),
            }),
          }),
        })
        .mockReturnValueOnce({
          update: () => ({
            eq: () => Promise.resolve({ error: null }),
          }),
        })
        .mockReturnValueOnce({
          delete: () => ({
            eq: () => Promise.resolve({ error: null, count: 0 }),
          }),
        });

      const result = await deleteOrder(VALID_ORDER);
      expect(result.success).toBe(true);
    });
  });

  describe('toggleItemAvailability', () => {
    it('should toggle menu item availability', async () => {
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      const result = await toggleItemAvailability(VALID_ITEM, false);
      expect(result.success).toBe(true);
    });

    it('should return error on DB failure', async () => {
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: { message: 'DB error' } }));
      const result = await toggleItemAvailability(VALID_ITEM, false);
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });
  });

  describe('updateItemPrice', () => {
    it('should update item price', async () => {
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      const result = await updateItemPrice(VALID_ITEM, 250);
      expect(result.success).toBe(true);
    });

    it('BUG-047: rejects Infinity price', async () => {
      const result = await updateItemPrice(VALID_ITEM, Infinity);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Price must be a valid number greater than zero.');
    });
  });

  describe('addMenuItem', () => {
    it('should add menu item successfully', async () => {
      const newItem = { name: 'Pizza', price: 200, category: 'Main Course', is_available: true };
      mocks.mockInsert.mockReturnValue({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ITEM, ...newItem }, error: null }) }) });
      const result = await addMenuItem(newItem);
      expect(result.success).toBe(true);
      expect(result.data?.id).toBe(VALID_ITEM);
    });

    it('BUG-047: rejects Infinity price', async () => {
      const result = await addMenuItem({ name: 'Pizza', price: Infinity, category: 'Main', is_available: true });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Price must be a valid number greater than zero.');
    });
  });

  describe('updateMenuItem', () => {
    it('should update existing menu item', async () => {
      mocks.mockEq.mockReturnValue({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ITEM, name: 'Updated Pizza' }, error: null }) }) });
      const result = await updateMenuItem(VALID_ITEM, { name: 'Updated Pizza' });
      expect(result.success).toBe(true);
    });

    it('BUG-047: rejects Infinity price', async () => {
      const result = await updateMenuItem(VALID_ITEM, { price: Infinity });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Price must be a valid number greater than zero.');
    });
  });

  describe('getCategories', () => {
    it('should fetch categories ordered by display_order', async () => {
      const mockData = [{ id: 'cat-1', name: 'Starters', display_order: 1 }];
      mocks.mockSelect.mockReturnValue({ order: () => Promise.resolve({ data: mockData, error: null }) });
      const result = await getCategories();
      expect(result.success).toBe(true);
      expect(result.data).toEqual(mockData);
    });
  });

  describe('toggleMenuItemFeatured', () => {
    const readRow = (tags: unknown) => ({
      select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { tags }, error: null }) }) }),
    });
    const writeRow = (data: unknown, error: unknown = null) => {
      mocks.mockUpdate.mockReturnValueOnce({
        eq: () => ({ select: () => ({ single: () => Promise.resolve({ data, error }) }) }),
      });
      return { update: mocks.mockUpdate };
    };

    it('adds the Most Ordered tag and preserves existing tags', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(readRow(['Recommended']))
        .mockReturnValueOnce(writeRow({ id: VALID_ITEM, tags: ['Recommended', 'Most Ordered'] }));
      const result = await toggleMenuItemFeatured(VALID_ITEM, true);
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ tags: ['Recommended', 'Most Ordered'] });
    });

    it('removes the Most Ordered tag', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(readRow(['Most Ordered', 'Recommended']))
        .mockReturnValueOnce(writeRow({ id: VALID_ITEM, tags: ['Recommended'] }));
      const result = await toggleMenuItemFeatured(VALID_ITEM, false);
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ tags: ['Recommended'] });
    });

    it('rejects an invalid id without touching the DB', async () => {
      const result = await toggleMenuItemFeatured('bad id!', true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid menu item ID');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('returns the DB error when the update fails', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(readRow([]))
        .mockReturnValueOnce(writeRow(null, { message: 'boom' }));
      const result = await toggleMenuItemFeatured(VALID_ITEM, true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('boom');
    });

    it('rejects without an admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await toggleMenuItemFeatured(VALID_ITEM, true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });

  const VALID_CAT = 'c1a2b3c4-d5e6-7890-1234-567890abcdef';

  describe('createCategory', () => {
    const readCats = (data: unknown, error: unknown = null) => ({ select: () => Promise.resolve({ data, error }) });
    const insertedRow = (row: unknown) => {
      mocks.mockInsert.mockReturnValueOnce({ select: () => ({ single: () => Promise.resolve({ data: row, error: null }) }) });
      return { insert: mocks.mockInsert };
    };

    it('creates a category with the next display_order', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(readCats([{ id: 'c1', name: 'Starters', display_order: 1 }, { id: 'c2', name: 'Main Course', display_order: 2 }]))
        .mockReturnValueOnce(insertedRow({ id: VALID_CAT, name: 'Desserts', display_order: 3, is_active: true }));
      const result = await createCategory('Desserts');
      expect(result.success).toBe(true);
      expect(result.data?.name).toBe('Desserts');
      expect(mocks.mockInsert).toHaveBeenCalledWith([{ name: 'Desserts', display_order: 3, is_active: true }]);
    });

    it('trims the name before insert', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(readCats([]))
        .mockReturnValueOnce(insertedRow({ id: VALID_CAT, name: 'Drinks', display_order: 1, is_active: true }));
      await createCategory('  Drinks  ');
      expect(mocks.mockInsert).toHaveBeenCalledWith([{ name: 'Drinks', display_order: 1, is_active: true }]);
    });

    it('rejects an empty name', async () => {
      const result = await createCategory('   ');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category name is required.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('rejects a name longer than 60 characters', async () => {
      const result = await createCategory('x'.repeat(61));
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category name must be 60 characters or fewer.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('rejects a case-insensitive duplicate', async () => {
      mocks.mockFrom.mockReturnValueOnce(readCats([{ id: 'c1', name: 'starters', display_order: 1 }]));
      const result = await createCategory('Starters');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category already exists.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('returns the read error when the categories query fails', async () => {
      mocks.mockFrom.mockReturnValueOnce(readCats(null, { message: 'boom' }));
      const result = await createCategory('Desserts');
      expect(result.success).toBe(false);
      expect(result.error).toBe('boom');
    });

    it('rejects without an admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await createCategory('Desserts');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });
  });

  describe('updateCategory', () => {
    const readCats = (data: unknown, error: unknown = null) => ({ select: () => Promise.resolve({ data, error }) });
    const updatedRow = (row: unknown) => {
      mocks.mockUpdate.mockReturnValueOnce({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: row, error: null }) }) }) });
      return { update: mocks.mockUpdate };
    };

    it('renames a category, excluding itself from the duplicate check', async () => {
      mocks.mockFrom
        .mockReturnValueOnce(readCats([{ id: VALID_CAT, name: 'Desserts', display_order: 3 }]))
        .mockReturnValueOnce(updatedRow({ id: VALID_CAT, name: 'Sweets', display_order: 3, is_active: true }));
      const result = await updateCategory(VALID_CAT, 'Sweets');
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ name: 'Sweets' });
    });

    it('rejects renaming to another category name', async () => {
      mocks.mockFrom.mockReturnValueOnce(readCats([{ id: 'other', name: 'Drinks', display_order: 1 }]));
      const result = await updateCategory(VALID_CAT, 'Drinks');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category already exists.');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('rejects an empty name', async () => {
      const result = await updateCategory(VALID_CAT, '  ');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category name is required.');
    });
  });

  describe('reorderCategory', () => {
    it('renormalizes 1..n via a single atomic upsert on up', async () => {
      mocks.mockSelect.mockReturnValue({
        order: () => Promise.resolve({
          data: [
            { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'A', display_order: 1 },
            { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'B', display_order: 2 },
          ], error: null
        })
      });
      mocks.mockUpsert.mockReturnValue({ select: () => Promise.resolve({ data: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'B', display_order: 1 }, { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'A', display_order: 2 }], error: null }) });
      const result = await reorderCategory('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'up');
      expect(result.success).toBe(true);
      expect(mocks.mockUpsert).toHaveBeenCalledWith(
        [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'B', display_order: 1 }, { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'A', display_order: 2 }],
        { onConflict: 'id' }
      );
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('is a no-op at the top', async () => {
      mocks.mockSelect.mockReturnValue({
        order: () => Promise.resolve({
          data: [
            { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'A', display_order: 1 },
            { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'B', display_order: 2 },
          ], error: null
        })
      });
      const result = await reorderCategory('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'up');
      expect(result.success).toBe(true);
      expect(mocks.mockUpsert).not.toHaveBeenCalled();
    });
  });

  describe('toggleCategoryActive', () => {
    it('writes through tenantDb scoped to the request tenant', async () => {
      const result = await toggleCategoryActive(VALID_CAT, false);
      expect(result.success).toBe(true);
      expect(tenantMocks.mockRequireTenant).toHaveBeenCalled();
      expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-a');
      expect(tenantMocks.mockTenantUpdate).toHaveBeenCalledWith('categories', { is_active: false });
      expect(tenantMocks.mockTenantEq).toHaveBeenCalledWith('id', VALID_CAT);
      expect(revalidateTag).toHaveBeenCalledWith('menu:tenant-a', { expire: 0 });
    });

    it('returns an error when the tenant cannot be resolved', async () => {
      tenantMocks.mockRequireTenant.mockRejectedValueOnce(
        new tenantMocks.TenantResolutionError('No tenant in request path')
      );
      const result = await toggleCategoryActive(VALID_CAT, false);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unknown restaurant');
    });

    it('propagates DB failures from the scoped write', async () => {
      tenantMocks.mockTenantEq.mockResolvedValueOnce({ error: { message: 'DB error' } });
      const result = await toggleCategoryActive(VALID_CAT, false);
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });
  });

  describe('deleteCategory', () => {
    it('hard deletes the category row', async () => {
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      const result = await deleteCategory(VALID_CAT);
      expect(result.success).toBe(true);
      expect(mocks.mockDelete).toHaveBeenCalled();
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });

  describe('deleteMenuItem', () => {
    it('hard deletes the menu item (no soft is_available write)', async () => {
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: null }));
      const result = await deleteMenuItem(VALID_ITEM);
      expect(result.success).toBe(true);
      expect(mocks.mockDelete).toHaveBeenCalled();
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('returns the DB error on failure', async () => {
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: { message: 'DB error' } }));
      const result = await deleteMenuItem(VALID_ITEM);
      expect(result.success).toBe(false);
      expect(result.error).toBe('DB error');
    });
  });

  describe('uploadDishImage', () => {
    it('should reject missing file', async () => {
      const formData = new FormData();
      const result = await uploadDishImage(formData);
      expect(result.success).toBe(false);
      expect(result.error).toBe('No file provided');
    });

    it('should reject invalid file type', async () => {
      const formData = new FormData();
      const file = new File(['test'], 'test.txt', { type: 'text/plain' });
      formData.append('file', file);
      const result = await uploadDishImage(formData);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid file type');
    });

    it('should reject oversized file (>10MB)', async () => {
      const formData = new FormData();
      const bigFile = new File([new ArrayBuffer(11 * 1024 * 1024)], 'test.jpg', { type: 'image/jpeg' });
      formData.append('file', bigFile);
      const result = await uploadDishImage(formData);
      expect(result.success).toBe(false);
      expect(result.error).toContain('Max size');
    });

    it('should accept valid image file', async () => {
      const formData = new FormData();
      // VC-6.4: a real JPEG signature is required; arbitrary bytes are rejected.
      const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
      const file = new File([jpegBytes], 'test.jpg', { type: 'image/jpeg' });
      formData.append('file', file);
      const result = await uploadDishImage(formData);
      expect(result.success).toBe(true);
      expect(result.url).toBeDefined();
    });
  });

  describe('edge cases: featured toggle', () => {
    const readRow = (tags: unknown) => ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { tags }, error: null }) }) }) });
    const writeRow = () => {
      mocks.mockUpdate.mockReturnValueOnce({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: {}, error: null }) }) }) });
      return { update: mocks.mockUpdate };
    };

    it('does not duplicate Most Ordered when starring an already-starred dish', async () => {
      mocks.mockFrom.mockReturnValueOnce(readRow(['Most Ordered'])).mockReturnValueOnce(writeRow());
      await toggleMenuItemFeatured(VALID_ITEM, true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ tags: ['Most Ordered'] });
    });

    it('treats non-array tags as empty', async () => {
      mocks.mockFrom.mockReturnValueOnce(readRow(null)).mockReturnValueOnce(writeRow());
      await toggleMenuItemFeatured(VALID_ITEM, true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ tags: ['Most Ordered'] });
    });
  });

  describe('edge cases: categories', () => {
    const readCats = (data: unknown) => ({ select: () => Promise.resolve({ data, error: null }) });
    const updatedRow = (row: unknown) => {
      mocks.mockUpdate.mockReturnValueOnce({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: row, error: null }) }) }) });
      return { update: mocks.mockUpdate };
    };
    const insertedRow = (row: unknown) => {
      mocks.mockInsert.mockReturnValueOnce({ select: () => ({ single: () => Promise.resolve({ data: row, error: null }) }) });
      return { insert: mocks.mockInsert };
    };

    it('allows renaming a category to its own name (case-insensitive self-exclusion)', async () => {
      mocks.mockFrom.mockReturnValueOnce(readCats([{ id: VALID_CAT, name: 'Desserts', display_order: 1 }])).mockReturnValueOnce(updatedRow({ id: VALID_CAT, name: 'desserts' }));
      const result = await updateCategory(VALID_CAT, 'desserts');
      expect(result.success).toBe(true);
    });

    it('rejects a 61-character rename', async () => {
      const result = await updateCategory(VALID_CAT, 'x'.repeat(61));
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category name must be 60 characters or fewer.');
    });

    it('accepts exactly 60 characters on create', async () => {
      mocks.mockFrom.mockReturnValueOnce(readCats([])).mockReturnValueOnce(insertedRow({ id: VALID_CAT, name: 'x'.repeat(60) }));
      const result = await createCategory('x'.repeat(60));
      expect(result.success).toBe(true);
    });

    it('reorder down at the bottom is a no-op', async () => {
      mocks.mockSelect.mockReturnValue({ order: () => Promise.resolve({ data: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_order: 1 }, { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', display_order: 2 }], error: null }) });
      const result = await reorderCategory('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'down');
      expect(result.success).toBe(true);
      expect(mocks.mockUpsert).not.toHaveBeenCalled();
    });

    it('reorder with an unknown id errors', async () => {
      mocks.mockSelect.mockReturnValue({ order: () => Promise.resolve({ data: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_order: 1 }], error: null }) });
      const result = await reorderCategory(VALID_CAT, 'up');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category not found');
    });

    it('repairs tied display_order values instead of silently no-oping', async () => {
      mocks.mockSelect.mockReturnValue({
        order: () => Promise.resolve({
          data: [
            { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'A', display_order: 5 },
            { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'B', display_order: 5 },
          ], error: null
        })
      });
      mocks.mockUpsert.mockReturnValue({ select: () => Promise.resolve({ data: [], error: null }) });
      const result = await reorderCategory('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'up');
      expect(result.success).toBe(true);
      expect(mocks.mockUpsert).toHaveBeenCalledWith(
        [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'B', display_order: 1 }, { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'A', display_order: 2 }],
        { onConflict: 'id' }
      );
    });

    it('surfaces upsert errors without partial writes', async () => {
      mocks.mockSelect.mockReturnValue({ order: () => Promise.resolve({ data: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', display_order: 1 }, { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', display_order: 2 }], error: null }) });
      mocks.mockUpsert.mockReturnValue({ select: () => Promise.resolve({ data: null, error: { message: 'upsert boom' } }) });
      const result = await reorderCategory('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'up');
      expect(result.success).toBe(false);
      expect(result.error).toBe('upsert boom');
    });

    it('rejects a non-UUID category id', async () => {
      const result = await reorderCategory('not-a-uuid', 'up');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid category ID');
    });

    it('deleteCategory surfaces DB errors', async () => {
      mocks.mockEq.mockReturnValue(Promise.resolve({ error: { message: 'fk' } }));
      const result = await deleteCategory(VALID_CAT);
      expect(result.success).toBe(false);
      expect(result.error).toBe('fk');
    });

    it('toggleCategoryActive surfaces DB errors', async () => {
      tenantMocks.mockTenantEq.mockResolvedValueOnce({ error: { message: 'nope' } });
      const result = await toggleCategoryActive(VALID_CAT, true);
      expect(result.success).toBe(false);
      expect(result.error).toBe('nope');
    });

    it('treats NFC/NFD unicode variants as duplicates', async () => {
      const nfdName = 'Cafe\u0301';
      mocks.mockFrom.mockReturnValueOnce(readCats([{ id: 'c1', name: 'Caf\u00e9', display_order: 1 }]));
      const result = await createCategory(nfdName);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category already exists.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });
  });

  describe('hardening: menu item writes', () => {
    it('addMenuItem rejects an empty name', async () => {
      const result = await addMenuItem({ name: '   ', price: 100, category: 'Main', is_available: true });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Dish name is required.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('addMenuItem sanitizes tags (non-strings dropped, trimmed, deduped)', async () => {
      mocks.mockInsert.mockReturnValue({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ITEM }, error: null }) }) });
      await addMenuItem({ name: 'Pizza', price: 100, category: 'Main', is_available: true, tags: ['Most Ordered', ' Most Ordered ', 42, null, ''] });
      expect(mocks.mockInsert).toHaveBeenCalledWith(expect.objectContaining({ tags: ['Most Ordered'] }));
    });

    it('addMenuItem rejects a non-UUID category_id', async () => {
      const result = await addMenuItem({ name: 'Pizza', price: 100, category: 'Main', category_id: 'not-a-uuid', is_available: true });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid category ID');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('updateMenuItem strips unknown/dangerous keys (id, created_at)', async () => {
      mocks.mockEq.mockReturnValue({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ITEM }, error: null }) }) });
      const hostile = { name: 'X', id: 'hacked', created_at: 'y' } as unknown as { name?: string };
      const result = await updateMenuItem(VALID_ITEM, hostile);
      expect(result.success).toBe(true);
      expect(mocks.mockUpdate).toHaveBeenCalledWith({ name: 'X' });
    });

    it('updateMenuItem rejects an empty name', async () => {
      const result = await updateMenuItem(VALID_ITEM, { name: '  ' });
      expect(result.success).toBe(false);
      expect(result.error).toBe('Dish name is required.');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });

    it('updateMenuItem rejects a non-boolean is_available', async () => {
      const hostile = { is_available: 'yes' } as unknown as { is_available?: boolean };
      const result = await updateMenuItem(VALID_ITEM, hostile);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid availability value.');
    });

    it('updateMenuItem rejects a non-UUID category_id', async () => {
      const hostile = { category_id: 'not-a-uuid' } as unknown as { category_id?: string };
      const result = await updateMenuItem(VALID_ITEM, hostile);
      expect(result.success).toBe(false);
      expect(result.error).toBe('Invalid category ID');
    });

    it('updateMenuItem with no valid fields errors instead of writing', async () => {
      const result = await updateMenuItem(VALID_ITEM, { category: 'Main' });
      expect(result.success).toBe(false);
      expect(result.error).toBe('No valid fields to update.');
      expect(mocks.mockUpdate).not.toHaveBeenCalled();
    });
  });
});
