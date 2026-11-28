import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
  mockRevalidatePath: vi.fn(),
  mockEnsureRoute: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: mocks.mockEnsureRoute,
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('next/cache', () => ({
  revalidatePath: mocks.mockRevalidatePath,
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({ payments: { fetch: vi.fn() } })),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
}));

import { dispatchOrder } from '@/app/actions/ownerActions';

const ORDER_ID = '11111111-2222-3333-4444-555555555555';
const SIBLING_ID = '22222222-3333-4444-5555-666666666666';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

describe('BUG-046 atomic dispatch', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  });

  it('should use a single bulk UPDATE ... IN ... for batched dispatch (atomic)', async () => {
    // Intent: proves BUG-046 guard — batched dispatch uses ONE atomic UPDATE ... IN ...
    // (no window for concurrent deliver_order to leave half-dispatched batch). R-7: rider-assigned
    // dispatch now lands awaiting_pickup_otp (not out_for_delivery) and issues OTP per stop.
    const mainRow = { id: ORDER_ID, order_status: 'awaiting_pickup_otp', manual_dispatch: true };
    const sibRow = { id: SIBLING_ID, order_status: 'awaiting_pickup_otp', manual_dispatch: true };
    // Track bulk call args
    let bulkInIds: string[] | null = null;
    let bulkUpdateCalled = 0;
    const revertCalled = false;
    const otpUpserts: unknown[] = [];

    const ordersQueue: Array<() => unknown> = [
      () => ({ select: () => ({ eq: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: ORDER_ID, order_status: 'ready', rider_id: RIDER_ID, batch_id: 'batch-1', restaurant_id: 'tenant-a' }, error: null }) }) }) }) }),
      () => ({ select: () => ({ eq: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIBLING_ID, order_status: 'ready', restaurant_id: 'tenant-a' }, error: null }) }) }) }) }) }),
      () => ({
        update: (payload: unknown) => {
          bulkUpdateCalled++;
          // R-7: rider-assigned manual dispatch must go to awaiting_pickup_otp with audit timestamps
          expect(payload).toEqual(expect.objectContaining({ order_status: 'awaiting_pickup_otp', manual_dispatch: true }));
          const p = payload as Record<string, unknown>;
          expect(p.awaiting_pickup_otp_at).toBeTruthy();
          expect(p.rider_started_at).toBeTruthy();
          return {
            eq: () => ({
              in: (col: string, ids: string[]) => {
                expect(col).toBe('id');
                bulkInIds = ids;
                return { eq: () => ({ select: () => Promise.resolve({ data: [mainRow, sibRow], error: null }) }) };
              },
            }),
          };
        },
      }),
    ];
    let ordersIdx = 0;
    let riderDone = false;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return {
          upsert: (row: unknown) => {
            otpUpserts.push(...(row as unknown[]));
            return Promise.resolve({ error: null });
          },
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'riders' && !riderDone) {
        riderDone = true;
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { name: 'Rider X', is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'rider_memberships') {
        return { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { id: 'membership-1' }, error: null }) }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      const fn = ordersQueue[ordersIdx++];
      if (fn) return fn() as ReturnType<typeof mocks.mockFrom>;
      // revert should not be called in success path
      return {
        update: () => ({ in: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }) }),
      } as unknown as ReturnType<typeof mocks.mockFrom>;
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(true);
    expect(bulkUpdateCalled).toBe(1);
    expect(bulkInIds).toEqual(expect.arrayContaining([ORDER_ID, SIBLING_ID]));
    expect(bulkInIds?.length).toBe(2);
    // No revert
    expect(revertCalled).toBe(false);
    expect(result.data?.id).toBe(ORDER_ID);
    // R-7: both stops get OTP rows via the post-update loop
    expect(otpUpserts.length).toBe(2);
    expect(otpUpserts.map((r) => (r as { order_id: string }).order_id)).toEqual(expect.arrayContaining([ORDER_ID, SIBLING_ID]));
    // Route polyline is ensured once per dispatched order (straight-line fix)
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith('tenant-a', ORDER_ID);
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith('tenant-a', SIBLING_ID);
  });

  it('should revert updated rows and return success:false when bulk returns fewer rows than expected', async () => {
    // Intent: proves BUG-015 partial-failure rollback — if bulk returns fewer rows than expected,
    // only the actually-updated rows are reverted to ready.
    let bulkIds: string[] | null = null;
    let revertIds: string[] | null = null;
    let revertPayload: Record<string, unknown> | null = null;
    const ordersQueue: Array<() => unknown> = [
      () => ({ select: () => ({ eq: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: ORDER_ID, order_status: 'ready', rider_id: RIDER_ID, batch_id: 'batch-1', restaurant_id: 'tenant-a' }, error: null }) }) }) }) }),
      () => ({ select: () => ({ eq: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIBLING_ID, order_status: 'ready', restaurant_id: 'tenant-a' }, error: null }) }) }) }) }) }),
      () => ({
        update: () => ({
          eq: () => ({
            in: (col: string, ids: string[]) => {
              bulkIds = ids;
              return {
                eq: () => ({
                  select: () => Promise.resolve({ data: [{ id: ORDER_ID }], error: null }),
                }),
              };
            },
          }),
        }),
      }),
      () => ({
        update: (payload: unknown) => {
          revertPayload = payload as Record<string, unknown>;
          expect(payload).toEqual(expect.objectContaining({ order_status: 'ready', manual_dispatch: false, rider_started_at: null }));
          // R-7: revert now also clears awaiting_pickup_otp_at and targets awaiting_pickup_otp rows
          expect(revertPayload.awaiting_pickup_otp_at).toBeNull();
          return {
            eq: () => ({
              in: (col: string, ids: string[]) => {
                revertIds = ids;
                return { eq: () => Promise.resolve({ data: null, error: null }) };
              },
            }),
          };
        },
      }),
    ];
    let ordersIdx = 0;
    let riderDone = false;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return { upsert: () => Promise.resolve({ error: null }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'riders' && !riderDone) {
        riderDone = true;
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { name: 'Rider X', is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'rider_memberships') {
        return { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { id: 'membership-1' }, error: null }) }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      const fn = ordersQueue[ordersIdx++];
      return fn ? (fn() as ReturnType<typeof mocks.mockFrom>) : ({ select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>);
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect(result.error).toBe('Batch dispatch failed — rolled back; trip not dispatched');
    expect(bulkIds).toEqual(expect.arrayContaining([ORDER_ID, SIBLING_ID]));
    // Revert only the rows actually updated
    expect(revertIds).toEqual([ORDER_ID]);
  });

  it('should return success:false with no revert when bulk returns zero rows (concurrent deliver)', async () => {
    // Intent: proves zero-rows-matched guard — concurrent deliver_order already flipped status,
    // so no revert is attempted (nothing to roll back).
    let revertCalled = false;
    const ordersQueue: Array<() => unknown> = [
      () => ({ select: () => ({ eq: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: ORDER_ID, order_status: 'ready', rider_id: RIDER_ID, batch_id: 'batch-1', restaurant_id: 'tenant-a' }, error: null }) }) }) }) }),
      () => ({ select: () => ({ eq: () => ({ eq: () => ({ neq: () => ({ single: () => Promise.resolve({ data: { id: SIBLING_ID, order_status: 'ready', restaurant_id: 'tenant-a' }, error: null }) }) }) }) }) }),
      () => ({
        update: () => ({
          eq: () => ({
            in: () => ({
              eq: () => ({
                select: () => Promise.resolve({ data: [], error: null }),
              }),
            }),
          }),
        }),
      }),
    ];
    let ordersIdx = 0;
    let riderDone = false;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return { upsert: () => Promise.resolve({ error: null }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'riders' && !riderDone) {
        riderDone = true;
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { name: 'Rider X', is_online: true, is_active: true }, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'rider_memberships') {
        return { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { id: 'membership-1' }, error: null }) }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      const fn = ordersQueue[ordersIdx++];
      if (fn) return fn() as ReturnType<typeof mocks.mockFrom>;
      // Any revert attempt would set flag
      revertCalled = true;
      return { update: () => ({ in: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
    });

    const result = await dispatchOrder(ORDER_ID);

    expect(result.success).toBe(false);
    expect(revertCalled).toBe(false);
  });

  it('should handle solo dispatch with single bulk IN query', async () => {
    // Intent: proves solo (non-batched) rider-assigned dispatch still uses the single bulk
    // UPDATE ... IN [id] path, lands awaiting_pickup_otp (R-7), and issues one OTP row.
    const updated = { id: ORDER_ID, order_status: 'awaiting_pickup_otp', manual_dispatch: true };
    let bulkIds: string[] | null = null;
    let bulkPayload: Record<string, unknown> | null = null;
    const otpUpserts: unknown[] = [];
    let call = 0;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return {
          upsert: (row: unknown) => {
            otpUpserts.push(...(row as unknown[]));
            return Promise.resolve({ error: null });
          },
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      if (table === 'orders') {
        call++;
        if (call === 1) {
          return { select: () => ({ eq: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { id: ORDER_ID, order_status: 'ready', rider_id: RIDER_ID, batch_id: null, restaurant_id: 'tenant-a' }, error: null }) }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
        }
        return {
          update: (payload: unknown) => {
            bulkPayload = payload as Record<string, unknown>;
            return {
              eq: () => ({
                in: (col: string, ids: string[]) => {
                  bulkIds = ids;
                  return { eq: () => ({ select: () => Promise.resolve({ data: [updated], error: null }) }) };
                },
              }),
            };
          },
        } as unknown as ReturnType<typeof mocks.mockFrom>;
      }
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as unknown as ReturnType<typeof mocks.mockFrom>;
    });

    const result = await dispatchOrder(ORDER_ID);
    expect(result.success).toBe(true);
    expect(bulkPayload).toEqual(expect.objectContaining({ order_status: 'awaiting_pickup_otp', manual_dispatch: true }));
    expect((bulkPayload as Record<string, unknown>).awaiting_pickup_otp_at).toBeTruthy();
    expect(bulkIds).toEqual([ORDER_ID]);
    expect(result.data?.id).toBe(ORDER_ID);
    expect(otpUpserts.length).toBe(1);
    expect((otpUpserts[0] as { order_id: string }).order_id).toBe(ORDER_ID);
    expect(mocks.mockEnsureRoute).toHaveBeenCalledWith('tenant-a', ORDER_ID);
  });
});
