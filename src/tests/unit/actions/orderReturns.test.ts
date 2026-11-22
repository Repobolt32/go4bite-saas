import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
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

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
    perKmRate: 12,
  }),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/riderPush', () => ({
  notifyRidersOfOrder: vi.fn().mockResolvedValue(undefined),
}));

import { updateOrderStatus } from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';

const orderRead = (data: Record<string, unknown>) => ({
  select: () => ({ eq: () => ({ single: () => Promise.resolve({ data, error: null }) }) }),
});

const profileRead = (data: Record<string, unknown>) => ({
  select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data, error: null }) }) }),
});

const guardedUpdate = (data: Record<string, unknown>) => ({
  update: () => ({
    eq: () => ({
      eq: () => ({
        select: () => ({ single: () => Promise.resolve({ data, error: null }) }),
      }),
    }),
  }),
});

const flagUpdate = () => ({
  update: () => ({
    eq: () => ({
      eq: () => Promise.resolve({ error: null }),
    }),
  }),
});

describe('stage-3 cancellation creates a return record (Part C)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    ownerMocks.mockInitiateRefund.mockResolvedValue({ success: true });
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

  it('inserts a pending order_returns row for a rider-assigned dispatched order', async () => {
    let inserted: Record<string, unknown> | null = null;
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'out_for_delivery',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: 'r1',
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: false, gst_rate: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'paid' }))
      .mockReturnValueOnce(flagUpdate())
      .mockReturnValueOnce({
        insert: (payload: Record<string, unknown>) => {
          inserted = payload;
          return Promise.resolve({ error: null });
        },
      });

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'customer refused');

    expect(result.success).toBe(true);
    expect(inserted).toEqual(
      expect.objectContaining({ order_id: VALID_ORDER, rider_id: 'r1', batch_id: null, status: 'pending' }),
    );
    expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-a');
    expect(mocks.mockFrom).toHaveBeenCalledWith('order_returns');
  });

  it('does not create a return record when no rider was assigned', async () => {
    mocks.mockFrom
      .mockReturnValueOnce(
        orderRead({
          order_status: 'out_for_delivery',
          payment_status: 'paid',
          payment_method: 'online',
          batch_id: null,
          rider_id: null,
          total_amount: 240,
          items: [{ price: 200, quantity: 1 }],
          delivery_fee: 40,
          discount_amount: 0,
          restaurant_id: 't1',
          distance_km: 3,
        }),
      )
      .mockReturnValueOnce(profileRead({ tax_enabled: false, gst_rate: 0 }))
      .mockReturnValueOnce(guardedUpdate({ id: VALID_ORDER, payment_status: 'paid' }))
      .mockReturnValueOnce(flagUpdate());

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'no rider');

    expect(result.success).toBe(true);
    expect(mocks.mockFrom).not.toHaveBeenCalledWith('order_returns');
  });
});
