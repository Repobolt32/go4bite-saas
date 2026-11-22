// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockUpdate: vi.fn(),
  mockSelect: vi.fn(),
  mockSingle: vi.fn(),
  mockEq: vi.fn(),
}));

const ownerMocks = vi.hoisted(() => ({
  initiateRefund: vi.fn(),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({
    get: vi.fn(),
    set: vi.fn(),
  }),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'tenant-a',
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn().mockResolvedValue({ success: true, session: { role: 'admin' } }),
}));

vi.mock('@/app/actions/ownerActions', () => ({
  initiateRefund: ownerMocks.initiateRefund,
}));

describe('VC-I3: Manual refund status integrity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes status="refunded" through initiateRefund for paid online orders and does not flip to refunded with 0 provider calls', async () => {
    const { updateRefundStatus } = await import('@/app/actions/orderActions');

    const orderRow = {
      id: 'order-uuid-1',
      order_status: 'cancelled',
      payment_status: 'paid',
      payment_method: 'online',
      razorpay_payment_id: 'pay_test_123',
    };

    const selectChain: Record<string, unknown> = {
      single: () => Promise.resolve({ data: orderRow, error: null }),
    };
    selectChain.eq = () => selectChain;
    mocks.mockFrom.mockReturnValue({
      select: () => selectChain,
      update: mocks.mockUpdate.mockReturnValue({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () => Promise.resolve({ data: { ...orderRow, payment_status: 'refunded', refund_status: 'refunded' }, error: null }),
              }),
            }),
          }),
        }),
      }),
    });

    ownerMocks.initiateRefund.mockResolvedValue({ success: true });

    const res = await updateRefundStatus('order-uuid-1', 'refunded');

    // Expected behavior: Must delegate to initiateRefund or verify provider state,
    // NEVER blindly update DB to 'refunded' without calling provider.
    expect(ownerMocks.initiateRefund).toHaveBeenCalledWith('order-uuid-1');
    expect(res.success).toBe(true);
  });

  it('fails and refuses to mark DB refunded when initiateRefund fails', async () => {
    const { updateRefundStatus } = await import('@/app/actions/orderActions');

    const orderRow = {
      id: 'order-uuid-2',
      order_status: 'cancelled',
      payment_status: 'paid',
      payment_method: 'online',
      razorpay_payment_id: 'pay_test_fail',
    };

    const failSelect: Record<string, unknown> = {
      single: () => Promise.resolve({ data: orderRow, error: null }),
    };
    failSelect.eq = () => failSelect;
    mocks.mockFrom.mockReturnValue({
      select: () => failSelect,
      update: mocks.mockUpdate,
    });

    ownerMocks.initiateRefund.mockResolvedValue({ success: false, error: 'Razorpay provider rejected refund' });

    const res = await updateRefundStatus('order-uuid-2', 'refunded');

    expect(ownerMocks.initiateRefund).toHaveBeenCalledWith('order-uuid-2');
    expect(res.success).toBe(false);
    expect(res.error).toBe('Razorpay provider rejected refund');
    // Ensure DB update was NOT called
    expect(mocks.mockUpdate).not.toHaveBeenCalled();
  });

  it('allows COD orders to update refund status without calling initiateRefund', async () => {
    const { updateRefundStatus } = await import('@/app/actions/orderActions');

    const orderRow = {
      id: 'order-uuid-3',
      order_status: 'cancelled',
      payment_status: 'pending',
      payment_method: 'cod',
    };

    const codSelect: Record<string, unknown> = {
      single: () => Promise.resolve({ data: orderRow, error: null }),
    };
    codSelect.eq = () => codSelect;
    mocks.mockFrom.mockReturnValue({
      select: () => codSelect,
      update: mocks.mockUpdate.mockReturnValue({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                single: () => Promise.resolve({ data: { ...orderRow, refund_status: 'refunded' }, error: null }),
              }),
            }),
          }),
        }),
      }),
    });

    const res = await updateRefundStatus('order-uuid-3', 'refunded');

    expect(ownerMocks.initiateRefund).not.toHaveBeenCalled();
    expect(res.success).toBe(true);
  });
});
