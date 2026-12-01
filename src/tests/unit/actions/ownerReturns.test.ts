import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
const refundMocks = vi.hoisted(() => ({
  executeRefund: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/lib/refundExecution', () => ({
  executeRefund: refundMocks.executeRefund,
  loadRazorpayClient: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));
vi.mock('@/lib/razorpay', () => ({ getRazorpayClient: vi.fn() }));
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: vi.fn() },
}));

import { confirmFoodReturn, forceCloseReturn } from '@/app/actions/ownerActions';

const ORDER = '22222222-2222-4222-8222-222222222222';

const readQuery = (data: unknown, error: unknown = null) => ({
  select: () => ({ eq: () => ({ single: async () => ({ data, error }) }) }),
});

function updateQuery(captured: Record<string, unknown>[]) {
  return {
    update: (payload: Record<string, unknown>) => {
      captured.push(payload);
      return { eq: () => ({ eq: async () => ({ error: null }) }) };
    },
  };
}

function ridersUpdateQuery(captured: Record<string, unknown>[]) {
  return {
    update: (payload: Record<string, unknown>) => {
      captured.push(payload);
      return { eq: async () => ({ error: null }) };
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  refundMocks.executeRefund.mockResolvedValue({ success: true });
});

describe('confirmFoodReturn (Part C)', () => {
  it('marks a pending return as returned by the owner', async () => {
    const captured: Record<string, unknown>[] = [];
    mocks.from
      .mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending' }))
      .mockReturnValueOnce(updateQuery(captured));

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    expect(captured[0]).toEqual(expect.objectContaining({ status: 'returned', confirmed_by: 'owner' }));
  });

  it('errors when no return exists for the order', async () => {
    mocks.from.mockReturnValueOnce(readQuery(null, { message: 'not found' }));

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(false);
    expect(res.error).toContain('No return found');
    expect(mocks.from).toHaveBeenCalledTimes(1);
  });

  it('triggers the deferred refund when the owner confirms the food return', async () => {
    const captured: Record<string, unknown>[] = [];
    mocks.from
      .mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending' }))
      .mockReturnValueOnce(updateQuery(captured));

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });

  it('does not refund when the return was already closed (no-op path)', async () => {
    mocks.from.mockReturnValueOnce(readQuery({ id: 'ret1', status: 'returned' }));

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
    expect(refundMocks.executeRefund).not.toHaveBeenCalled();
  });

  it('tolerates "no payment to refund" for COD orders', async () => {
    const captured: Record<string, unknown>[] = [];
    mocks.from
      .mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending' }))
      .mockReturnValueOnce(updateQuery(captured));
    refundMocks.executeRefund.mockResolvedValueOnce({ success: false, error: 'No payment to refund' });

    const res = await confirmFoodReturn(ORDER);

    expect(res.success).toBe(true);
  });
});

describe('forceCloseReturn (Part C)', () => {
  it('refuses to force-close before the timeout elapses', async () => {
    mocks.from.mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending', created_at: new Date().toISOString() }));

    const res = await forceCloseReturn(ORDER, { reason: 'Rider did not return food' });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/force-close after/i);
  });

  it('force-closes a stale pending return', async () => {
    const captured: Record<string, unknown>[] = [];
    const ridersCaptured: Record<string, unknown>[] = [];
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    mocks.from
      .mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending', created_at: oldIso, rider_id: 'rider-1' }))
      .mockReturnValueOnce(updateQuery(captured))
      .mockReturnValueOnce(readQuery({ penalty_count: 0 }))
      .mockReturnValueOnce(ridersUpdateQuery(ridersCaptured))
      .mockReturnValueOnce(readQuery({ penalty_count: 1 }));

    const res = await forceCloseReturn(ORDER, { reason: 'Rider did not return food' });

    expect(res.success).toBe(true);
    expect(captured[0]).toEqual(expect.objectContaining({ status: 'force_closed', confirmed_by: 'owner_force' }));
  });

  it('releases the deferred refund after force-closing a stale return', async () => {
    const captured: Record<string, unknown>[] = [];
    const ridersCaptured: Record<string, unknown>[] = [];
    const oldIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    mocks.from
      .mockReturnValueOnce(readQuery({ id: 'ret1', status: 'pending', created_at: oldIso, rider_id: 'rider-1' }))
      .mockReturnValueOnce(updateQuery(captured))
      .mockReturnValueOnce(readQuery({ penalty_count: 0 }))
      .mockReturnValueOnce(ridersUpdateQuery(ridersCaptured))
      .mockReturnValueOnce(readQuery({ penalty_count: 1 }));

    const res = await forceCloseReturn(ORDER, { reason: 'Rider did not return food' });

    expect(res.success).toBe(true);
    expect(refundMocks.executeRefund).toHaveBeenCalledWith(ORDER);
  });
});
