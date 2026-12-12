import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  order: null as Record<string, unknown> | null,
  ordersSelectCount: 0,
  survivorStatus: 'out_for_delivery' as string | null,
  profile: { tax_enabled: false, gst_rate: 0 } as Record<string, unknown> | null,
  rpc: vi.fn(),
  policy: { type: 'percentage', value: 40 } as { type: 'percentage' | 'flat'; value: number },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: vi.fn(() => ({
    select: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.eq = () => chain;
      chain.maybeSingle = () => {
        if (table === 'orders') {
          mocks.ordersSelectCount += 1;
          if (mocks.ordersSelectCount === 1) {
            return Promise.resolve({ data: mocks.order, error: null });
          }
          return Promise.resolve({
            data: mocks.survivorStatus == null ? null : { order_status: mocks.survivorStatus },
            error: null,
          });
        }
        if (table === 'restaurant_profile') return Promise.resolve({ data: mocks.profile, error: null });
        return Promise.resolve({ data: null, error: null });
      };
      return chain;
    },
    rpc: mocks.rpc,
  })),
}));

vi.mock('@/lib/orderSettings', () => ({
  loadCancellationPolicy: vi.fn(async () => mocks.policy),
}));

import { resolveCustomerUnreachable } from '@/lib/unreachableService';

const baseOrder = {
  id: 'order-1',
  restaurant_id: 'tenant-a',
  order_status: 'out_for_delivery',
  payment_method: 'online',
  payment_status: 'paid',
  rider_id: 'rider-1',
  batch_id: null,
  batch_index: null,
  items: [{ price: 500, quantity: 1 }],
  discount_amount: 0,
  delivery_fee: 50,
  total_amount: 550,
  tax_amount: 0,
  tax_rate: 0,
};

function rpcCancelled(overrides: Record<string, unknown> = {}) {
  return {
    data: [
      {
        outcome: 'cancelled',
        report_id: 'report-1',
        return_id: 'return-1',
        refund_amount: 300,
        rider_earning: 50,
        payment_method: 'online',
        ...overrides,
      },
    ],
    error: null,
  };
}

describe('S3 resolveCustomerUnreachable service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.order = { ...baseOrder };
    mocks.ordersSelectCount = 0;
    mocks.survivorStatus = 'out_for_delivery';
    mocks.profile = { tax_enabled: false, gst_rate: 0 };
    mocks.policy = { type: 'percentage', value: 40 };
    mocks.rpc.mockResolvedValue(rpcCancelled());
  });

  it('applies the stage-3 prepaid money, rider pay, return clock, and report guard atomically', async () => {
    const result = await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: 'rider-1',
      actor: 'system',
      resolution: 'cancelled',
      reportKind: 'unreachable',
      note: 'customer_unreachable',
      requireReport: true,
      now: new Date('2026-12-12T10:00:00.000Z'),
    });

    expect(result.success).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'resolve_customer_unreachable',
      expect.objectContaining({
        p_order_id: 'order-1',
        p_rider_id: 'rider-1',
        p_actor: 'system',
        p_resolution: 'cancelled',
        p_report_kind: 'unreachable',
        p_refund_amount: 300,
        p_cancellation_fee: 200,
        p_set_prepaid_only: false,
        p_require_report: true,
        p_clock_started_at: '2026-12-12T10:00:00.000Z',
      }),
    );
    expect(result.data).toMatchObject({ refundAmount: 300, riderEarning: 50 });
  });

  it('forces COD to zero fee/refund and sets the tenant prepaid-only flag', async () => {
    mocks.order = { ...baseOrder, payment_method: 'cod', payment_status: 'pending' };
    mocks.rpc.mockResolvedValue(
      rpcCancelled({ refund_amount: 0, rider_earning: 50, payment_method: 'cod' }),
    );

    const result = await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: 'rider-1',
      actor: 'system',
      resolution: 'cancelled',
      reportKind: 'refused',
      requireReport: true,
    });

    expect(result.success).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith(
      'resolve_customer_unreachable',
      expect.objectContaining({
        p_refund_amount: 0,
        p_cancellation_fee: 0,
        p_set_prepaid_only: true,
        p_report_kind: 'refused',
      }),
    );
  });

  it('defers the return clock when a batch stop 1 survivor is still out for delivery', async () => {
    mocks.order = { ...baseOrder, batch_id: 'batch-1', batch_index: 1 };
    mocks.survivorStatus = 'out_for_delivery';

    await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: 'rider-1',
      actor: 'rider',
      resolution: 'cancelled',
      reportKind: 'unreachable',
      requireReport: true,
      now: new Date('2026-12-12T10:00:00.000Z'),
    });

    expect(mocks.rpc).toHaveBeenCalledWith(
      'resolve_customer_unreachable',
      expect.objectContaining({ p_clock_started_at: null }),
    );
  });

  it('starts the return clock immediately once the batch survivor is delivered', async () => {
    mocks.order = { ...baseOrder, batch_id: 'batch-1', batch_index: 1 };
    mocks.survivorStatus = 'delivered';

    await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: 'rider-1',
      actor: 'rider',
      resolution: 'cancelled',
      reportKind: 'unreachable',
      requireReport: true,
      now: new Date('2026-12-12T10:00:00.000Z'),
    });

    expect(mocks.rpc).toHaveBeenCalledWith(
      'resolve_customer_unreachable',
      expect.objectContaining({ p_clock_started_at: '2026-12-12T10:00:00.000Z' }),
    );
  });

  it('refuses a cross-tenant or non-delivery order without writing', async () => {
    mocks.order = { ...baseOrder, restaurant_id: 'tenant-b' };
    const crossTenant = await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: 'rider-1',
      actor: 'system',
      resolution: 'cancelled',
      reportKind: 'unreachable',
      requireReport: true,
    });
    expect(crossTenant.success).toBe(false);
    expect(crossTenant.outcome).toBe('not_found');
    expect(mocks.rpc).not.toHaveBeenCalled();

    mocks.order = { ...baseOrder, order_status: 'delivered' };
    mocks.ordersSelectCount = 0;
    const delivered = await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: 'rider-1',
      actor: 'system',
      resolution: 'cancelled',
      reportKind: 'unreachable',
      requireReport: true,
    });
    expect(delivered.success).toBe(false);
    expect(delivered.outcome).toBe('stale');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('surfaces the no-report and stale outcomes from the RPC', async () => {
    mocks.rpc.mockResolvedValueOnce({
      data: [{ outcome: 'no_report' }],
      error: null,
    });
    const noReport = await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: 'rider-1',
      actor: 'rider',
      resolution: 'cancelled',
      reportKind: 'unreachable',
      requireReport: true,
    });
    expect(noReport.success).toBe(false);
    expect(noReport.outcome).toBe('no_report');
    expect(noReport.error).toMatch(/no open unreachable report/i);

    mocks.ordersSelectCount = 0;
    mocks.rpc.mockResolvedValueOnce({ data: [{ outcome: 'stale' }], error: null });
    const stale = await resolveCustomerUnreachable({
      tenantId: 'tenant-a',
      orderId: 'order-1',
      riderId: null,
      actor: 'owner',
      resolution: 'owner_resolved',
      reportKind: 'unreachable',
      requireReport: true,
    });
    expect(stale.outcome).toBe('stale');
  });
});
