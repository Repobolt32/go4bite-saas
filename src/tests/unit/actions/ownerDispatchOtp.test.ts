// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const ORDER_A = '11111111-2222-3333-4444-555555555555';
const ORDER_B = '22222222-3333-4444-5555-666666666666';
const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const mocks = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockFrom: vi.fn(),
  mockEnsureRoute: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.mockVerifyAdminSession,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom, rpc: vi.fn() },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: vi.fn().mockReturnValue({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));

vi.mock('@/lib/orderRoute', () => ({
  ensureOrderRoutePolyline: mocks.mockEnsureRoute,
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({ payments: { fetch: vi.fn() } })),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
}));

import { dispatchOrder } from '@/app/actions/ownerActions';

describe('dispatchOrder OTP handshake (R-7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true });
  });

  it('rider-assigned manual dispatch → awaiting_pickup_otp + OTP row + pickup_otp_verified_at stays null', async () => {
    let capturedUpdate: Record<string, unknown> | null = null;
    const otpUpserts: unknown[] = [];

    let callIdx = 0;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return {
          upsert: (row: unknown) => {
            otpUpserts.push(...(row as unknown[]));
            return Promise.resolve({ error: null });
          },
        } as never;
      }
      if (table === 'orders') {
        callIdx += 1;
        if (callIdx === 1) {
          // order fetch
          return {
            select: () => ({
              eq: () => ({
                single: () =>
                  Promise.resolve({
                    data: { id: ORDER_A, order_status: 'ready', rider_id: RIDER_ID, batch_id: null, restaurant_id: 'tenant-a' },
                    error: null,
                  }),
              }),
            }),
          } as never;
        }
        // bulk dispatch update
        return {
          update: (payload: unknown) => {
            capturedUpdate = payload as Record<string, unknown>;
            return {
              in: (_col: string, _ids: string[]) => ({
                eq: () => ({
                  select: () =>
                    Promise.resolve({
                      data: [{ id: ORDER_A, ...capturedUpdate }],
                      error: null,
                    }),
                }),
              }),
            };
          },
        } as never;
      }
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as never;
    });

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);

    // D2-4 rider branch: awaiting_pickup_otp, never out_for_delivery, never verified
    expect(capturedUpdate).toBeTruthy();
    expect(capturedUpdate!.order_status).toBe('awaiting_pickup_otp');
    expect(capturedUpdate!.manual_dispatch).toBe(true);
    expect(capturedUpdate!.awaiting_pickup_otp_at).toBeTruthy();
    expect(capturedUpdate!.rider_started_at).toBeTruthy();
    expect(capturedUpdate!.pickup_otp_verified_at).toBeUndefined();
    expect(capturedUpdate!.manual_dispatch_note).toBeUndefined();

    // OTP row issued for the dispatched order
    expect(otpUpserts.length).toBe(1);
    const otpRow = otpUpserts[0] as { order_id: string; otp_code: string; otp_code_enc: string };
    expect(otpRow.order_id).toBe(ORDER_A);
    expect(otpRow.otp_code).toMatch(/^[0-9a-f]{64}$/);
    expect(otpRow.otp_code_enc).toMatch(/^v1\./);
  });

  it('riderless manual dispatch → out_for_delivery + pickup_otp_verified_at + audit note', async () => {
    let capturedUpdate: Record<string, unknown> | null = null;
    const otpUpserts: unknown[] = [];

    let callIdx = 0;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return {
          upsert: (row: unknown) => {
            otpUpserts.push(...(row as unknown[]));
            return Promise.resolve({ error: null });
          },
        } as never;
      }
      if (table === 'orders') {
        callIdx += 1;
        if (callIdx === 1) {
          return {
            select: () => ({
              eq: () => ({
                single: () =>
                  Promise.resolve({
                    data: { id: ORDER_A, order_status: 'ready', rider_id: null, batch_id: null, restaurant_id: 'tenant-a' },
                    error: null,
                  }),
              }),
            }),
          } as never;
        }
        // riderless update uses eq+is+select
        return {
          update: (payload: unknown) => {
            capturedUpdate = payload as Record<string, unknown>;
            return {
              eq: () => ({
                eq: () => ({
                  is: () => ({
                    select: () =>
                      Promise.resolve({ data: [{ id: ORDER_A, ...capturedUpdate }], error: null }),
                  }),
                }),
              }),
            };
          },
        } as never;
      }
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as never;
    });

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);

    expect(capturedUpdate).toBeTruthy();
    expect(capturedUpdate!.order_status).toBe('out_for_delivery');
    expect(capturedUpdate!.manual_dispatch).toBe(true);
    expect(capturedUpdate!.pickup_otp_verified_at).toBeTruthy();
    expect(typeof capturedUpdate!.pickup_otp_verified_at).toBe('string');
    expect(capturedUpdate!.manual_dispatch_note).toBe('Owner dispatch: pickup verified in person by owner');
    expect(capturedUpdate!.rider_started_at).toBeTruthy();

    // Riderless path must NOT issue a pickup OTP
    expect(otpUpserts.length).toBe(0);
  });

  it('batch dispatch (rider branch) → both stops get OTP rows', async () => {
    let capturedUpdate: Record<string, unknown> | null = null;
    let capturedIds: string[] | null = null;
    const otpUpserts: unknown[] = [];

    let ordersCallIdx = 0;
    let riderChecked = false;
    mocks.mockFrom.mockImplementation((table: string) => {
      if (table === 'order_pickup_otps') {
        return {
          upsert: (row: unknown) => {
            otpUpserts.push(...(row as unknown[]));
            return Promise.resolve({ error: null });
          },
        } as never;
      }
      if (table === 'riders' && !riderChecked) {
        riderChecked = true;
        return {
          select: () => ({
            eq: () => ({
              single: () =>
                Promise.resolve({ data: { name: 'Rider X', is_online: true, is_active: true }, error: null }),
            }),
          }),
        } as never;
      }
      if (table === 'orders') {
        ordersCallIdx += 1;
        if (ordersCallIdx === 1) {
          // order fetch
          return {
            select: () => ({
              eq: () => ({
                single: () =>
                  Promise.resolve({
                    data: { id: ORDER_A, order_status: 'ready', rider_id: RIDER_ID, batch_id: 'batch-1', restaurant_id: 'tenant-a' },
                    error: null,
                  }),
              }),
            }),
          } as never;
        }
        if (ordersCallIdx === 2) {
          // sibling fetch
          return {
            select: () => ({
              eq: () => ({
                neq: () => ({
                  single: () =>
                    Promise.resolve({ data: { id: ORDER_B, order_status: 'ready', restaurant_id: 'tenant-a' }, error: null }),
                }),
              }),
            }),
          } as never;
        }
        // bulk dispatch
        return {
          update: (payload: unknown) => {
            capturedUpdate = payload as Record<string, unknown>;
            return {
              in: (_col: string, ids: string[]) => {
                capturedIds = ids;
                return {
                  eq: () => ({
                    select: () =>
                      Promise.resolve({
                        data: [
                          { id: ORDER_A, ...capturedUpdate },
                          { id: ORDER_B, ...capturedUpdate },
                        ],
                        error: null,
                      }),
                  }),
                };
              },
            };
          },
        } as never;
      }
      return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: null, error: null }) }) }) } as never;
    });

    const res = await dispatchOrder(ORDER_A);
    expect(res.success).toBe(true);

    expect(capturedIds).toEqual(expect.arrayContaining([ORDER_A, ORDER_B]));
    expect(capturedUpdate!.order_status).toBe('awaiting_pickup_otp');
    expect(capturedUpdate!.pickup_otp_verified_at).toBeUndefined();

    // Both stops get OTP rows
    expect(otpUpserts.length).toBe(2);
    const ids = otpUpserts.map((r) => (r as { order_id: string }).order_id);
    expect(ids).toEqual(expect.arrayContaining([ORDER_A, ORDER_B]));
  });
});
