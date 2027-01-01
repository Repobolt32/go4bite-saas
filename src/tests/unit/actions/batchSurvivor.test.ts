import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
  dissolveBatchForOrder: vi.fn(),
  isInvalidPrePickupBatch: vi.fn(),
  soloMetricsForInvalidPrePickupBatch: vi.fn(),
}));

const ownerMocks = vi.hoisted(() => ({
  mockInitiateRefund: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  initiateRefund: ownerMocks.mockInitiateRefund,
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/pickupCode', () => ({
  closePickupCode: vi.fn().mockResolvedValue(undefined),
  mintPickupCode: vi.fn().mockResolvedValue('123456'),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('@/lib/batchDissolution', () => ({
  dissolveBatchForOrder: mocks.dissolveBatchForOrder,
  isInvalidPrePickupBatch: mocks.isInvalidPrePickupBatch,
  soloMetricsForInvalidPrePickupBatch: mocks.soloMetricsForInvalidPrePickupBatch,
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { updateOrderStatus, deleteOrder } from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';
const BATCH_ID = 'c3d4e5f6-a7b8-9012-3456-7890abcdef12';

// The stage-aware cancel path reads restaurant_profile (GST settings) between
// the order fetch and the guarded update.
const profileStub = {
  select: () => ({
    eq: () => ({ maybeSingle: () => Promise.resolve({ data: { tax_enabled: false, gst_rate: 0 }, error: null }) }),
  }),
};

function guardedUpdateChain(updatedRow: Record<string, unknown>) {
  return {
    update: () => ({
      eq: () => ({
        eq: () => ({
          select: (columns?: string) => {
            const projection = typeof columns === 'string' ? columns : '';
            const row: Record<string, unknown> = { ...updatedRow };
            if (!projection.split(',').map((c) => c.trim()).includes('batch_id')) {
              delete row.batch_id;
            }
            return {
              single: () => Promise.resolve({ data: row, error: null }),
            };
          },
        }),
      }),
    }),
  };
}

describe('admin cancel/delete batch-safe cleanup (#203)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin', tenantId: 'tenant-1' } });
    mocks.dissolveBatchForOrder.mockResolvedValue({ success: true });
  });

  function arrangeCancel(order: Record<string, unknown>, updatedRow?: Record<string, unknown>) {
    let ordersCall = 0;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'restaurant_profile') return profileStub;
      if (table === 'orders') {
        ordersCall += 1;
        if (ordersCall === 1) {
          return {
            select: () => ({
              eq: () => ({
                single: () => Promise.resolve({ data: order, error: null }),
              }),
            }),
          };
        }
        return guardedUpdateChain(updatedRow ?? { id: VALID_ORDER, payment_status: 'pending', batch_id: BATCH_ID });
      }
      throw new Error(`unexpected table ${table}`);
    });
  }

  it('cancel: delegates batch cleanup for the cancelled order tenant', async () => {
    arrangeCancel({
      order_status: 'confirmed',
      payment_status: 'pending',
      batch_id: BATCH_ID,
      restaurant_id: 'tenant-1',
    });

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
    expect(result.success).toBe(true);
    expect(mocks.dissolveBatchForOrder).toHaveBeenCalledWith(VALID_ORDER, BATCH_ID, 'tenant-1');
  });

  it('cancel: releases the batch attached by the guarded update when acceptance raced the cancel', async () => {
    arrangeCancel(
      {
        order_status: 'confirmed',
        payment_status: 'pending',
        payment_method: 'cod',
        batch_id: null,
        rider_id: null,
        restaurant_id: 'tenant-1',
      },
      { id: VALID_ORDER, payment_status: 'pending', batch_id: BATCH_ID },
    );

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
    expect(result.success).toBe(true);
    expect(mocks.dissolveBatchForOrder).toHaveBeenCalledWith(VALID_ORDER, BATCH_ID, 'tenant-1');
  });

  it('cancel: skips cleanup when the order is not in a batch', async () => {
    arrangeCancel({
      order_status: 'confirmed',
      payment_status: 'pending',
      batch_id: null,
      restaurant_id: 'tenant-1',
    }, { id: VALID_ORDER, payment_status: 'pending', batch_id: null });

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
    expect(result.success).toBe(true);
    expect(mocks.dissolveBatchForOrder).not.toHaveBeenCalled();
  });

  it('cancel: surfaces a batch cleanup failure as a warning while still cancelling', async () => {
    arrangeCancel({
      order_status: 'confirmed',
      payment_status: 'pending',
      batch_id: BATCH_ID,
      restaurant_id: 'tenant-1',
    });
    mocks.dissolveBatchForOrder.mockResolvedValue({ success: false, error: 'row locked' });

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
    expect(result.success).toBe(true);
    expect((result as { warning?: string }).warning).toMatch(/batch/i);
  });

  it('deleteOrder: soft-deletes and delegates batch cleanup for any batched order', async () => {
    const selectChain = {
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { order_status: 'cancelled', batch_id: BATCH_ID, restaurant_id: 'tenant-1' }, error: null }),
        }),
      }),
    };
    const isMock = vi.fn().mockResolvedValue({ error: null });
    const eqUpdate = vi.fn().mockReturnValue({ is: isMock });
    const updateChain = { update: () => ({ eq: eqUpdate }) };
    mocks.mockFrom.mockReturnValueOnce(selectChain).mockReturnValueOnce(updateChain);

    const result = await deleteOrder(VALID_ORDER);
    expect(result.success).toBe(true);
    expect(mocks.dissolveBatchForOrder).toHaveBeenCalledWith(VALID_ORDER, BATCH_ID, 'tenant-1');
  });

  it('deleteOrder: skips cleanup when the deleted order has no batch', async () => {
    const selectChain = {
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { order_status: 'delivered', batch_id: null, restaurant_id: 'tenant-1' }, error: null }),
        }),
      }),
    };
    const isMock = vi.fn().mockResolvedValue({ error: null });
    const eqUpdate = vi.fn().mockReturnValue({ is: isMock });
    const updateChain = { update: () => ({ eq: eqUpdate }) };
    mocks.mockFrom.mockReturnValueOnce(selectChain).mockReturnValueOnce(updateChain);

    const result = await deleteOrder(VALID_ORDER);
    expect(result.success).toBe(true);
    expect(mocks.dissolveBatchForOrder).not.toHaveBeenCalled();
  });

  it('deleteOrder: reports a failed batch cleanup without hiding the deletion', async () => {
    const selectChain = {
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { order_status: 'delivered', batch_id: BATCH_ID, restaurant_id: 'tenant-1' }, error: null }),
        }),
      }),
    };
    const isMock = vi.fn().mockResolvedValue({ error: null });
    const eqUpdate = vi.fn().mockReturnValue({ is: isMock });
    const updateChain = { update: () => ({ eq: eqUpdate }) };
    mocks.mockFrom.mockReturnValueOnce(selectChain).mockReturnValueOnce(updateChain);
    mocks.dissolveBatchForOrder.mockResolvedValue({ success: false, error: 'row locked' });

    const result = await deleteOrder(VALID_ORDER);
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/batch cleanup failed/i);
  });
});
