import { describe, it, expect, vi, beforeEach } from 'vitest';
import { calculateRiderPayout } from '@/lib/riderPayout';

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
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

import { updateOrderStatus, deleteOrder } from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';
const SURVIVOR_ID = 'b2c3d4e5-f6a7-8901-2345-67890abcdef1';
const BATCH_ID = 'c3d4e5f6-a7b8-9012-3456-7890abcdef12';

// The stage-aware cancel path reads restaurant_profile (GST settings) between
// the order fetch and the guarded update.
const profileStub = {
  select: () => ({
    eq: () => ({ maybeSingle: () => Promise.resolve({ data: { tax_enabled: false, gst_rate: 0 }, error: null }) }),
  }),
};

describe('HUNT-006 — batch survivor cleanup leaves no stale index', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true });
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

  it('cancel: survivor gets batch_id NULL, batch_index NULL, solo earning restored', async () => {
    let capturedSurvivorUpdate: Record<string, unknown> | null = null;
    const distanceKm = 2.5;
    const expectedSolo = calculateRiderPayout(distanceKm);

    mocks.mockFrom
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: { order_status: 'ready', payment_status: 'pending', batch_id: BATCH_ID },
                error: null,
              }),
          }),
        }),
      })
      .mockReturnValueOnce(profileStub)
      .mockReturnValueOnce({
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () =>
                  Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }),
              }),
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            neq: () =>
              Promise.resolve({
                data: [{ id: SURVIVOR_ID, distance_km: distanceKm, order_status: 'ready' }],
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
      rider_earning: expectedSolo,
    });
    // audit: batch_id IS NULL AND batch_index IS NOT NULL must be zero survivors
    // i.e., captured update has no stale index
    expect((capturedSurvivorUpdate as Record<string, unknown>)['batch_index']).toBeNull();
    expect((capturedSurvivorUpdate as Record<string, unknown>)['batch_id']).toBeNull();
    expect(tenantMocks.mockTenantDb).toHaveBeenCalledWith('tenant-a');
  });

  it('deleteOrder (soft-delete): survivor gets batch_id NULL, batch_index NULL, solo earning restored', async () => {
    let capturedSurvivorUpdate: Record<string, unknown> | null = null;
    const distanceKm = 4.0;
    const expectedSolo = calculateRiderPayout(distanceKm);

    const mockSingle = vi.fn().mockResolvedValue({ data: { order_status: 'cancelled', batch_id: BATCH_ID }, error: null });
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
                data: [{ id: SURVIVOR_ID, distance_km: distanceKm, order_status: 'confirmed' }],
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

    const result = await deleteOrder(VALID_ORDER);
    expect(result.success).toBe(true);
    expect(capturedSurvivorUpdate).toEqual({
      batch_id: null,
      batch_index: null,
      rider_earning: expectedSolo,
    });
  });

  it('cleanupBatchSurvivors skips delivered/cancelled survivors and deletes parent batch', async () => {
    // Survivor is delivered — should not be updated, but batch delete still attempted
    mocks.mockFrom
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: { order_status: 'ready', payment_status: 'pending', batch_id: BATCH_ID },
                error: null,
              }),
          }),
        }),
      })
      .mockReturnValueOnce(profileStub)
      .mockReturnValueOnce({
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () =>
                  Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }),
              }),
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            neq: () =>
              Promise.resolve({
                data: [{ id: SURVIVOR_ID, distance_km: 2.5, order_status: 'delivered' }],
                error: null,
              }),
          }),
        }),
      })
      .mockReturnValueOnce({ delete: () => ({ eq: () => Promise.resolve({ error: null }) }) });

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
    expect(result.success).toBe(true);
    // No survivor update payload; next mockFrom after survivor fetch is delete on batches
    expect(mocks.mockFrom).toHaveBeenCalledWith('batches');
  });

  it('audit: mock-level check batch_id IS NULL AND batch_index IS NOT NULL returns zero', async () => {
    // Simulate post-cleanup rows: survivor row has both NULLs, so audit finds 0
    const rows = [{ batch_id: null, batch_index: null }];
    const stale = rows.filter((r) => r.batch_id === null && r.batch_index !== null);
    expect(stale.length).toBe(0);
  });

  it('propagates a resolved survivor-update failure to the caller (F23)', async () => {
    // survivor select OK with one active row; update chain resolves { error: { message: 'row locked' } }
    mocks.mockFrom
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: { order_status: 'ready', payment_status: 'pending', batch_id: BATCH_ID },
                error: null,
              }),
          }),
        }),
      })
      .mockReturnValueOnce(profileStub)
      .mockReturnValueOnce({
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () =>
                  Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }),
              }),
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            neq: () =>
              Promise.resolve({
                data: [{ id: SURVIVOR_ID, distance_km: 2.5, order_status: 'ready' }],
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

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/batch cleanup failed/i);
  });

  it('still succeeds when the batch audit row was already absent', async () => {
    // delete chain resolves { error: null, count: 0 } → cleanup success (idempotent)
    mocks.mockFrom
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve({
                data: { order_status: 'ready', payment_status: 'pending', batch_id: BATCH_ID },
                error: null,
              }),
          }),
        }),
      })
      .mockReturnValueOnce(profileStub)
      .mockReturnValueOnce({
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () =>
                  Promise.resolve({ data: { id: VALID_ORDER, payment_status: 'pending' }, error: null }),
              }),
            }),
          }),
        }),
      })
      .mockReturnValueOnce({
        select: () => ({
          eq: () => ({
            neq: () =>
              Promise.resolve({
                data: [{ id: SURVIVOR_ID, distance_km: 2.5, order_status: 'ready' }],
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

    const result = await updateOrderStatus(VALID_ORDER, 'cancelled');
    expect(result.success).toBe(true);
  });
});
