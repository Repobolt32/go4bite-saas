import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockVerifyAdminSession: vi.fn(),
}));

const ownerMocks = vi.hoisted(() => ({
  mockInitiateRefund: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  initiateRefund: ownerMocks.mockInitiateRefund,
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    upTo2Km: 30,
    upTo3_5Km: 40,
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
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/riderPush', () => ({
  notifyRidersOfOrder: vi.fn().mockResolvedValue(undefined),
  scheduleRiderOrderPush: vi.fn(),
}));

import { updateOrderStatus } from '@/app/actions/adminActions';

const VALID_ORDER = 'a1b2c3d4-e5f6-7890-1234-567890abcdef';

const orderRead = (data: Record<string, unknown>) => ({
  select: () => ({ eq: () => ({ single: () => Promise.resolve({ data, error: null }) }) }),
});

describe('S1-06: post-accept cancels never reach the stage-3 return flow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    ownerMocks.mockInitiateRefund.mockResolvedValue({ success: true });
  });

  it.each(['preparing', 'ready', 'out_for_delivery'])(
    'refuses a raw cancel from %s and creates no return record',
    async (status) => {
      mocks.mockFrom.mockReturnValueOnce(
        orderRead({
          order_status: status,
          payment_status: 'paid',
          payment_method: 'online',
          rider_id: 'r1',
          restaurant_id: 't1',
        }),
      );

      const result = await updateOrderStatus(VALID_ORDER, 'cancelled', 'should be refused');

      expect(result.success).toBe(false);
      expect(result.error).toContain('Cannot transition');
      expect(mocks.mockFrom).not.toHaveBeenCalledWith('order_returns');
      expect(ownerMocks.mockInitiateRefund).not.toHaveBeenCalled();
    },
  );
});
