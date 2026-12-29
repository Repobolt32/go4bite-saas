import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  verifyAdminSession: vi.fn(),
  verifyRiderToken: vi.fn(),
  verifyRiderSession: vi.fn(),
  signRiderSession: vi.fn(),
  refreshRiderToken: vi.fn(),
  from: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
  verifyRiderToken: mocks.verifyRiderToken,
  verifyRiderSession: mocks.verifyRiderSession,
  signRiderSession: mocks.signRiderSession,
  refreshRiderToken: mocks.refreshRiderToken,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: vi.fn().mockResolvedValue({
    perKmRate: 12,
  }),
}));

const TENANT = 'tenant-a';

vi.mock('@/lib/requestTenant', () => ({
  getRequestTenant: vi.fn(async () => ({
    kind: 'path',
    tenant: { id: TENANT, slug: 'tenant-a', name: 'Tenant A', status: 'active' },
  })),
  resolveOrderTenant: vi.fn(async () => ({ tenantId: TENANT, source: 'path' })),
  resolveReadTenant: vi.fn(async () => ({ ok: true, tenantId: TENANT, source: 'path' })),
}));

import { getRiderEarningHistory } from '@/app/actions/riderActions';
import { getWeeklyRiderPayouts } from '@/app/actions/ownerActions';
import { getCurrentWeekRange } from '@/lib/weekRange';

const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const ORDER_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
const { weekStart } = getCurrentWeekRange();
const weekIso = (offsetDays: number) =>
  new Date(
    new Date(`${weekStart}T00:00:00.000Z`).getTime() + offsetDays * 86_400_000,
  ).toISOString();

const nowIso = new Date().toISOString();
const futureIso = new Date(Date.now() + 86_400_000).toISOString();

type DbRow = Record<string, unknown>;

const delivered: DbRow[] = [
  {
    id: 'dddddddd-1111-2222-3333-000000000001',
    friendly_id: 'A11',
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'delivered',
    rider_earning: 167,
    rider_base_pay: 167,
    distance_km: 2.0,
    delivered_at: weekIso(1),
    batch_id: null,
    deleted_at: null,
  },
  // Soft-deleted: must be excluded by both surfaces' delivered query.
  {
    id: 'dddddddd-1111-2222-3333-000000000002',
    friendly_id: null,
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'delivered',
    rider_earning: 99,
    distance_km: 2.0,
    delivered_at: weekIso(1),
    batch_id: null,
    deleted_at: nowIso,
  },
  // Null rider_earning: both surfaces must pay the 4 km slab (₹48).
  {
    id: 'dddddddd-1111-2222-3333-000000000003',
    friendly_id: null,
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'delivered',
    rider_earning: null,
    distance_km: 4,
    delivered_at: weekIso(1),
    batch_id: null,
    deleted_at: null,
  },
];
const cancelled: DbRow[] = [
  // Stage 3 customer cancel: the delivery fee is paid once.
  {
    id: 'cccccccc-1111-2222-3333-000000000001',
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'cancelled',
    cancellation_stage: 3,
    utf_at: null,
    rider_earning: 49,
    updated_at: nowIso,
    deleted_at: null,
  },
  // Customer stage 2: must never be paid, even with a stored earning.
  {
    id: 'cccccccc-1111-2222-3333-000000000004',
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'cancelled',
    cancellation_stage: 2,
    utf_at: null,
    rider_earning: 77,
    updated_at: nowIso,
    deleted_at: null,
  },
  // Owner Unable-to-Fulfil at stage 2: paid at the delivery fee.
  {
    id: 'cccccccc-1111-2222-3333-000000000005',
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'cancelled',
    cancellation_stage: 2,
    utf_at: nowIso,
    rider_earning: 40,
    updated_at: nowIso,
    deleted_at: null,
  },
  // Future-dated: must be excluded by both surfaces' cancelled-leg upper bound.
  {
    id: 'cccccccc-1111-2222-3333-000000000002',
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'cancelled',
    cancellation_stage: 3,
    utf_at: null,
    rider_earning: 91,
    updated_at: futureIso,
    deleted_at: null,
  },
  // Soft-deleted cancelled order: must be excluded by both surfaces.
  {
    id: 'cccccccc-1111-2222-3333-000000000003',
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_status: 'cancelled',
    cancellation_stage: 3,
    utf_at: null,
    rider_earning: 140,
    updated_at: nowIso,
    deleted_at: nowIso,
  },
  // Another tenant's stage-3 line must never enter this settlement.
  {
    id: 'cccccccc-1111-2222-3333-000000000006',
    rider_id: RIDER_ID,
    restaurant_id: 'tenant-b',
    order_status: 'cancelled',
    cancellation_stage: 3,
    utf_at: null,
    rider_earning: 500,
    updated_at: nowIso,
    deleted_at: null,
  },
];
const returns = [
  {
    id: 'rrrrrrrr-1111-2222-3333-000000000001',
    rider_id: RIDER_ID,
    restaurant_id: TENANT,
    order_id: ORDER_ID,
    status: 'returned',
    return_leg_earning: 49,
    penalty_amount: 410,
    penalty_reason: '410',
    confirmed_at: weekIso(2),
    orders: { friendly_id: 'A12' },
  },
];
const settlement = {
  rider_id: RIDER_ID,
  restaurant_id: TENANT,
  week_start: weekStart,
  total_amount: 69,
  settled_at: weekIso(4),
  notes: 'cash',
};
const riders = [
  { id: RIDER_ID, name: 'Rider One', phone: '1', is_online: true, is_active: true },
];

interface Filter {
  op: 'eq' | 'is' | 'not' | 'gte' | 'lte' | 'lt' | 'in';
  column: string;
  value?: unknown;
}

const tables: Record<string, DbRow[]> = {
  orders: [...delivered, ...cancelled],
  order_returns: returns,
  rider_settlements: [settlement],
  riders,
};

function matchesFilter(row: DbRow, filter: Filter): boolean {
  const value = row[filter.column];
  switch (filter.op) {
    case 'eq':
      return value === filter.value;
    case 'is':
      return filter.value === null ? value == null : value === filter.value;
    case 'not':
      return filter.value === null ? value != null : value !== filter.value;
    case 'gte':
      return typeof value === 'string' && value >= String(filter.value);
    case 'lte':
      return typeof value === 'string' && value <= String(filter.value);
    case 'lt':
      return typeof value === 'string' && value < String(filter.value);
    case 'in':
      return (filter.value as unknown[]).includes(value);
  }
}

function makeChain(table: string) {
  const filters: Filter[] = [];
  let orderBy: { column: string; ascending: boolean } | null = null;
  const chain: Record<string, unknown> = {};

  const materialize = () => {
    let rows = (tables[table] ?? []).filter((row) =>
      filters.every((filter) => matchesFilter(row, filter)),
    );
    if (orderBy) {
      const { column, ascending } = orderBy;
      rows = [...rows].sort((a, b) => {
        const av = String(a[column] ?? '');
        const bv = String(b[column] ?? '');
        if (av === bv) return 0;
        return (av < bv ? -1 : 1) * (ascending ? 1 : -1);
      });
    }
    return rows;
  };

  chain.select = () => chain;
  chain.eq = (column: string, value: unknown) => {
    filters.push({ op: 'eq', column, value });
    return chain;
  };
  chain.is = (column: string, value: unknown) => {
    filters.push({ op: 'is', column, value });
    return chain;
  };
  chain.not = (column: string, _operator: string, value: unknown) => {
    filters.push({ op: 'not', column, value });
    return chain;
  };
  chain.gte = (column: string, value: unknown) => {
    filters.push({ op: 'gte', column, value });
    return chain;
  };
  chain.lte = (column: string, value: unknown) => {
    filters.push({ op: 'lte', column, value });
    return chain;
  };
  chain.lt = (column: string, value: unknown) => {
    filters.push({ op: 'lt', column, value });
    return chain;
  };
  chain.in = (column: string, value: unknown[]) => {
    filters.push({ op: 'in', column, value });
    return chain;
  };
  chain.order = (column: string, options?: { ascending?: boolean }) => {
    orderBy = { column, ascending: options?.ascending ?? true };
    return chain;
  };
  chain.limit = () => chain;

  chain.single = () => Promise.resolve({ data: materialize()[0] ?? null, error: null });
  chain.maybeSingle = () => Promise.resolve({ data: materialize()[0] ?? null, error: null });
  chain.then = (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve({ data: materialize(), error: null }).then(resolve, reject);

  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  mocks.verifyRiderToken.mockResolvedValue({ success: true, session: { id: RIDER_ID } });
  mocks.from.mockImplementation((table: string) => makeChain(table));
});

describe('rider/owner settlement parity', () => {
  it('returns the same net, paid, and balance on both surfaces', async () => {
    const riderResponse = await getRiderEarningHistory(RIDER_ID, 'valid_token');
    expect(riderResponse.success).toBe(true);
    const riderResult = riderResponse.data!;
    const ownerResult = await getWeeklyRiderPayouts();
    const ownerRow = ownerResult.data!.find((row) => row.riderId === RIDER_ID)!;

    const expectedNet = 167 + 48 + 49 + 40 - 410;

    const week = riderResult.weekDays.reduce(
      (total, day) => ({
        deliveries: total.deliveries + day.deliveries,
        deliveredEarnings: total.deliveredEarnings + day.deliveredEarnings,
        cancelledEarnings: total.cancelledEarnings + day.cancelledEarnings,
        otherEarnings: total.otherEarnings + day.otherEarnings,
        penaltyTotal: total.penaltyTotal + day.penaltyTotal,
        netTotal: total.netTotal + day.netTotal,
      }),
      {
        deliveries: 0,
        deliveredEarnings: 0,
        cancelledEarnings: 0,
        otherEarnings: 0,
        penaltyTotal: 0,
        netTotal: 0,
      },
    );

    expect(week.deliveries).toBe(2);
    expect(week.deliveredEarnings).toBe(215);
    expect(week.cancelledEarnings).toBe(89);
    // A return leg is never paid.
    expect(week.otherEarnings).toBe(0);
    expect(week.penaltyTotal).toBe(410);
    expect(week.netTotal).toBe(expectedNet);

    expect(ownerRow.weekDeliveries).toBe(2);
    expect(ownerRow.weekDeliveryFees).toBe(215);
    expect(ownerRow.deliveredEarnings).toBe(215);
    expect(ownerRow.deliveredBasePay).toBe(215);
    expect(ownerRow.deliveredReturnPay).toBe(0);
    expect(ownerRow.deliveredPeakPay).toBe(0);
    expect(ownerRow.cancelledLegEarnings).toBe(89);
    expect(ownerRow.penaltyTotal).toBe(410);
    expect(ownerRow.weekTotalDue).toBe(expectedNet);
    expect(ownerRow.hasPayableActivity).toBe(true);

    expect(ownerRow.settledAmount).toBe(69);
    expect(ownerRow.settledAt).toBe(settlement.settled_at);
    expect(riderResult.settlement?.settledAmount).toBe(69);

    const riderBalance = week.netTotal - (riderResult.settlement?.settledAmount ?? 0);
    expect(riderBalance).toBe(expectedNet - 69);
    expect(ownerRow.balance).toBe(expectedNet - 69);
    expect(ownerRow.balance).toBe(riderBalance);
  });
});
