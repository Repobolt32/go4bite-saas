import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockEq: vi.fn(),
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockInsert: vi.fn(),
  mockUpdate: vi.fn(),
  mockDelete: vi.fn(),
  mockOrder: vi.fn(),
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

const ownerMocks = vi.hoisted(() => ({
  mockInitiateRefund: vi.fn().mockResolvedValue({ success: true }),
}));

const tenantMocks = vi.hoisted(() => ({
  mockRequireTenantId: vi.fn(),
  mockTenantDb: vi.fn(),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  initiateRefund: ownerMocks.mockInitiateRefund,
}));

// Real tenantDb just delegates to supabaseAdmin with an extra restaurant_id
// filter; the pass-through keeps the per-table chains and proves the call site
// passes the request tenant.
vi.mock('@/lib/tenant', () => ({
  requireTenantId: tenantMocks.mockRequireTenantId,
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: tenantMocks.mockTenantDb,
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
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
}));

import { updateOrderStatus, updatePaymentStatus } from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';

describe('HUNT-009 / HUNT-010 payment coupling', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    const chain = {
      select: mocks.mockSelect,
      insert: mocks.mockInsert,
      update: mocks.mockUpdate,
      delete: mocks.mockDelete,
      eq: mocks.mockEq,
      order: mocks.mockOrder,
      single: mocks.mockSingle,
    };
    mocks.mockFrom.mockReturnValue(chain);
    mocks.mockSelect.mockReturnValue(chain);
    mocks.mockInsert.mockReturnValue(chain);
    mocks.mockUpdate.mockReturnValue(chain);
    mocks.mockDelete.mockReturnValue(chain);
    tenantMocks.mockRequireTenantId.mockResolvedValue('tenant-a');
    tenantMocks.mockTenantDb.mockImplementation((_tenantId: string) => ({
      select: (table: string, columns = '*') => mocks.mockFrom(table).select(columns),
      insert: (table: string, rows: unknown) => mocks.mockFrom(table).insert(rows),
      update: (table: string, patch: unknown) => mocks.mockFrom(table).update(patch),
      upsert: (table: string, rows: unknown, onConflict: string) =>
        mocks.mockFrom(table).upsert(rows, { onConflict }),
      delete: (table: string) => mocks.mockFrom(table).delete(),
    }));
  });

  describe('HUNT-009 failed recovery', () => {
    it('failed->pending succeeds (retry)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'failed', payment_method: 'online' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER }, error: null }) }) }) }) }) });
      const result = await updatePaymentStatus(VALID_ORDER, 'pending');
      expect(result.success).toBe(true);
    });

    it('failed->paid rejected (must go via pending)', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'failed', payment_method: 'online' }, error: null }) }) }),
      });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
    });

    it('failed->refunded rejected', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'failed', payment_method: 'online' }, error: null }) }) }),
      });
      const result = await updatePaymentStatus(VALID_ORDER, 'refunded');
      expect(result.success).toBe(false);
    });
  });

  describe('HUNT-010 coupling guards', () => {
    it('pending-online->paid via generic writer rejected with no DB change', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'pending', payment_method: 'online' }, error: null }) }) }),
      });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/verified provider|webhook/i);
      expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
    });

    it('confirm pending online order rejected with no DB change', async () => {
      mocks.mockFrom.mockReturnValueOnce({
        select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'pending', payment_method: 'online', batch_id: null }, error: null }) }) }),
      });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Cannot confirm online order until payment is paid/i);
      expect(mocks.mockFrom).toHaveBeenCalledTimes(1);
    });

    it('confirm paid online order succeeds', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'online', batch_id: null }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) }) });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(true);
    });

    it('COD confirm succeeds without paid (pending allowed)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'pending', payment_method: 'cod', batch_id: null }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }) }) }) }) }) });
      const result = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(result.success).toBe(true);
    });

    it('COD pending->paid via generic writer succeeds', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'pending', payment_method: 'cod' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER }, error: null }) }) }) }) }) });
      const result = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(result.success).toBe(true);
    });

    it('COD pending->paid then confirmed flow remains usable (COD lifecycle unaffected)', async () => {
      // step 1: pending->paid for cod succeeds
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'pending', payment_method: 'cod' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER }, error: null }) }) }) }) }) });
      const r1 = await updatePaymentStatus(VALID_ORDER, 'paid');
      expect(r1.success).toBe(true);

      // step 2: created->confirmed for cod with pending should still succeed (but now paid)
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { order_status: 'created', payment_status: 'paid', payment_method: 'cod', batch_id: null }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'paid' }, error: null }) }) }) }) }) });
      const r2 = await updateOrderStatus(VALID_ORDER, 'confirmed');
      expect(r2.success).toBe(true);
    });

    it('paid->requires_refund still allowed for online (non pending gate only)', async () => {
      mocks.mockFrom
        .mockReturnValueOnce({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { payment_status: 'paid', payment_method: 'online' }, error: null }) }) }) })
        .mockReturnValueOnce({ update: () => ({ eq: () => ({ eq: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: VALID_ORDER }, error: null }) }) }) }) }) });
      const result = await updatePaymentStatus(VALID_ORDER, 'requires_refund');
      expect(result.success).toBe(true);
    });
  });
});
