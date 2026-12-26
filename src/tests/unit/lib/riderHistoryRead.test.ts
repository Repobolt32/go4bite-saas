import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  tenantDb: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: hoisted.tenantDb,
}));

import { readRider24HHistory, type RiderHistoryRow } from '@/lib/riderHistoryRead';

const RIDER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

interface QueryResult {
  data: unknown;
  error: { message: string } | null;
}

interface ChainLog {
  methods: Array<[string, unknown[]]>;
}

function makeTenantDb(result: QueryResult): ChainLog {
  const log: ChainLog = { methods: [] };
  const record = (name: string, args: unknown[]) => {
    log.methods.push([name, args]);
    return chain;
  };
  const chain = {
    select: (table: string, columns: string) => record('select', [table, columns]),
    eq: (column: string, value: unknown) => record('eq', [column, value]),
    in: (column: string, values: unknown[]) => record('in', [column, values]),
    order: (column: string, options: unknown) => record('order', [column, options]),
    limit: (count: number) => {
      log.methods.push(['limit', [count]]);
      return Promise.resolve(result);
    },
  };
  hoisted.tenantDb.mockImplementation((tenantId: string) => {
    log.methods.push(['tenantDb', [tenantId]]);
    return { select: chain.select };
  });
  return log;
}

function row(overrides: Partial<RiderHistoryRow>): RiderHistoryRow {
  return {
    id: 'row-1',
    friendly_id: 'ORD-1',
    customer_name: 'Customer',
    delivery_address: 'Address',
    distance_km: 2,
    rider_earning: 40,
    delivered_at: null,
    updated_at: null,
    order_status: 'delivered',
    cancellation_stage: null,
    utf_at: null,
    ...overrides,
  };
}

describe('readRider24HHistory', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-19T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads through tenantDb with tenant scoping, 24h window filter columns, and 20-row cap', async () => {
    const log = makeTenantDb({ data: [], error: null });

    await readRider24HHistory(RIDER_ID, 'tenant-a');

    expect(hoisted.tenantDb).toHaveBeenCalledWith('tenant-a');
    const select = log.methods.find(([name]) => name === 'select');
    expect(select?.[1][0]).toBe('orders');
    expect(select?.[1][1]).toContain('cancellation_stage');
    expect(select?.[1][1]).toContain('utf_at');
    expect(log.methods).toContainEqual(['eq', ['rider_id', RIDER_ID]]);
    expect(log.methods).toContainEqual(['in', ['order_status', ['delivered', 'cancelled']]]);
    expect(log.methods).toContainEqual(['order', ['updated_at', { ascending: false }]]);
    expect(log.methods).toContainEqual(['limit', [50]]);
  });

  it('keeps delivered trips within 24h and payable cancelled trips within 24h, excluding unpaid/old rows', async () => {
    const recent = '2026-12-19T08:00:00.000Z';
    const old = '2026-12-17T08:00:00.000Z';
    const data: RiderHistoryRow[] = [
      row({ id: 'delivered-recent', delivered_at: recent, updated_at: recent }),
      row({ id: 'delivered-old', delivered_at: old, updated_at: old }),
      row({
        id: 'cancelled-stage3',
        order_status: 'cancelled',
        delivered_at: null,
        updated_at: recent,
        cancellation_stage: 3,
        rider_earning: 35,
      }),
      row({
        id: 'cancelled-owner-utf',
        order_status: 'cancelled',
        updated_at: recent,
        cancellation_stage: 2,
        utf_at: recent,
        rider_earning: 30,
      }),
      row({
        id: 'cancelled-stage2-unpaid',
        order_status: 'cancelled',
        updated_at: recent,
        cancellation_stage: 2,
        utf_at: null,
        rider_earning: 30,
      }),
      row({
        id: 'cancelled-zero-pay',
        order_status: 'cancelled',
        updated_at: recent,
        cancellation_stage: 3,
        rider_earning: 0,
      }),
      row({
        id: 'cancelled-stage3-old',
        order_status: 'cancelled',
        updated_at: old,
        cancellation_stage: 3,
        rider_earning: 35,
      }),
    ];
    makeTenantDb({ data, error: null });

    const rows = await readRider24HHistory(RIDER_ID, 'tenant-a');

    expect(rows.map((r) => r.id)).toEqual([
      'delivered-recent',
      'cancelled-stage3',
      'cancelled-owner-utf',
    ]);
  });

  it('caps the returned history at 20 rows', async () => {
    const recent = '2026-12-19T08:00:00.000Z';
    const data = Array.from({ length: 25 }, (_, index) =>
      row({ id: `row-${index}`, delivered_at: recent, updated_at: recent }),
    );
    makeTenantDb({ data, error: null });

    const rows = await readRider24HHistory(RIDER_ID, 'tenant-a');

    expect(rows).toHaveLength(20);
    expect(rows[0]?.id).toBe('row-0');
  });

  it('throws when the tenant-scoped query returns an error', async () => {
    makeTenantDb({ data: null, error: { message: 'connection lost' } });

    await expect(readRider24HHistory(RIDER_ID, 'tenant-a')).rejects.toThrow('connection lost');
  });
});
