import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  tenants: [{ id: 'tenant-a' }, { id: 'tenant-b' }] as Array<{ id: string }>,
  reports: new Map<string, Array<Record<string, unknown>>>(),
  orders: new Map<string, Record<string, unknown>>(),
  updates: [] as Array<{ tenantId: string; table: string; patch: Record<string, unknown> }>,
  resolve: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: () => Promise.resolve({ data: mocks.tenants, error: null }),
    }),
  },
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: (tenantId: string) => ({
    select: (table: string) => {
      const chain: Record<string, unknown> = {};
      chain.eq = () => chain;
      chain.not = () => chain;
      chain.maybeSingle = () =>
        Promise.resolve({ data: mocks.orders.get(tenantId) ?? null, error: null });
      chain.then = (resolve: (v: unknown) => void) =>
        Promise.resolve({ data: mocks.reports.get(tenantId) ?? [], error: null }).then(resolve);
      void table;
      return chain;
    },
    update: (table: string, patch: Record<string, unknown>) => {
      mocks.updates.push({ tenantId, table, patch });
      const chain: Record<string, unknown> = {};
      chain.eq = () => chain;
      chain.select = () => Promise.resolve({ data: [{ id: 'closed-1' }], error: null });
      return chain;
    },
  }),
}));

vi.mock('@/lib/unreachableService', () => ({
  resolveCustomerUnreachable: mocks.resolve,
}));

import { sweepCustomerUnreachableReports } from '@/lib/unreachableSweep';

describe('S3 customer-unreachable deadline sweep', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updates = [];
    mocks.reports = new Map([
      [
        'tenant-a',
        [
          {
            id: 'report-due',
            order_id: 'order-due',
            rider_id: 'rider-1',
            report_kind: 'unreachable',
            cancel_due_at: '2026-12-12T09:55:00.000Z',
          },
        ],
      ],
      [
        'tenant-b',
        [
          {
            id: 'report-future',
            order_id: 'order-future',
            rider_id: 'rider-2',
            report_kind: 'unreachable',
            cancel_due_at: '2026-12-12T10:10:00.000Z',
          },
        ],
      ],
    ]);
    mocks.orders = new Map([
      ['tenant-a', { id: 'order-due', order_status: 'out_for_delivery', rider_id: 'rider-1' }],
      ['tenant-b', { id: 'order-future', order_status: 'out_for_delivery', rider_id: 'rider-2' }],
    ]);
    mocks.resolve.mockResolvedValue({ success: true, outcome: 'cancelled' });
  });

  it('never auto-cancels a due unreachable report — the 7-minute wait is only a declaration gate', async () => {
    const result = await sweepCustomerUnreachableReports({
      now: new Date('2026-12-12T10:00:00.000Z'),
    });

    expect(result.resolved).toBe(0);
    expect(result.closed).toBe(0);
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.updates).toHaveLength(0);
  });

  it('closes an open report whose order is already gone without money movement', async () => {
    mocks.orders = new Map([
      ['tenant-a', null],
      ['tenant-b', { id: 'order-future', order_status: 'out_for_delivery', rider_id: 'rider-2' }],
    ]);

    const result = await sweepCustomerUnreachableReports({
      now: new Date('2026-12-12T10:00:00.000Z'),
    });

    expect(result.closed).toBe(1);
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.updates).toHaveLength(1);
    expect(mocks.updates[0]).toMatchObject({
      tenantId: 'tenant-a',
      table: 'order_unreachable_reports',
      patch: { status: 'owner_resolved', resolved_by: 'system_stale' },
    });
  });

  it('closes a stale open report whose order already left out_for_delivery without money movement', async () => {
    mocks.orders = new Map([
      ['tenant-a', { id: 'order-due', order_status: 'delivered', rider_id: 'rider-1' }],
      ['tenant-b', { id: 'order-future', order_status: 'out_for_delivery', rider_id: 'rider-2' }],
    ]);

    const result = await sweepCustomerUnreachableReports({
      now: new Date('2026-12-12T10:00:00.000Z'),
    });

    expect(result.closed).toBe(1);
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.updates).toHaveLength(1);
    expect(mocks.updates[0]).toMatchObject({
      tenantId: 'tenant-a',
      table: 'order_unreachable_reports',
      patch: { status: 'owner_resolved', resolved_by: 'system_stale' },
    });
  });

  it('keeps an unreachable open report active even after its cancel_due_at has passed', async () => {
    mocks.reports = new Map([
      ['tenant-a', [{ id: 'report-old', order_id: 'order-old', rider_id: 'rider-1', report_kind: 'unreachable', cancel_due_at: '2026-12-12T09:00:00.000Z' }]],
      ['tenant-b', []],
    ]);
    mocks.orders = new Map([
      ['tenant-a', { id: 'order-old', order_status: 'out_for_delivery', rider_id: 'rider-1' }],
      ['tenant-b', null],
    ]);

    const result = await sweepCustomerUnreachableReports({
      now: new Date('2026-12-12T10:00:00.000Z'),
    });

    expect(result).toEqual({ resolved: 0, closed: 0, skipped: 0 });
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.updates).toHaveLength(0);
  });
});
