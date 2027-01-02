// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from, rpc: mocks.rpc },
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import { readOwnerOrders } from '@/lib/ownerOrdersRead';

interface Row {
  id: string;
  restaurant_id: string;
  order_status: string;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  payment_method: string;
  payment_status: string;
  paid_at: string | null;
  customer_name: string;
  customer_phone: string;
  friendly_id: string;
  [key: string]: unknown;
}

const DB_NOW = '2027-01-01T10:00:00.000Z';

function makeRow(overrides: Partial<Row> & { id: string }): Row {
  return {
    restaurant_id: TENANT_A,
    order_status: 'confirmed',
    deleted_at: null,
    created_at: '2027-01-01T09:59:00.000Z',
    updated_at: '2027-01-01T09:59:00.000Z',
    payment_method: 'cod',
    payment_status: 'pending',
    paid_at: null,
    customer_name: 'Riya',
    customer_phone: '9876543210',
    friendly_id: 'ORD-0001',
    ...overrides,
  };
}

function makeBuilder(ops: Array<{ op: string; args: unknown[] }>, rows: Row[], error: unknown = null) {
  const builder: Record<string, unknown> = {};
  const record = (op: string) => (...args: unknown[]) => {
    ops.push({ op, args });
    return builder;
  };
  builder.select = record('select');
  builder.in = record('in');
  builder.is = record('is');
  builder.eq = record('eq');
  builder.gte = record('gte');
  builder.or = record('or');
  builder.order = record('order');
  builder.limit = record('limit');
  builder.then = (resolve: (value: unknown) => void) => {
    if (error) {
      return Promise.resolve({ data: null, error }).then(resolve);
    }
    let filtered = [...rows];
    for (const { op, args } of ops) {
      if (op === 'in') {
        const [col, vals] = args as [string, unknown[]];
        filtered = filtered.filter((r) => vals.includes(r[col]));
      } else if (op === 'is') {
        const [col, val] = args as [string, unknown];
        filtered = filtered.filter((r) => r[col] === val);
      } else if (op === 'eq') {
        const [col, val] = args as [string, unknown];
        filtered = filtered.filter((r) => r[col] === val);
      } else if (op === 'gte') {
        const [col, val] = args as [string, string];
        filtered = filtered.filter((r) => String(r[col]) >= val);
      } else if (op === 'or') {
        const [clause] = args as [string];
        const term = /%([^%]*)%/.exec(clause)?.[1]?.toLowerCase() ?? '';
        filtered = filtered.filter((r) =>
          ['customer_phone', 'customer_name', 'friendly_id'].some((col) =>
            String(r[col] ?? '').toLowerCase().includes(term),
          ),
        );
      }
    }
    const limitOp = ops.find((o) => o.op === 'limit');
    if (limitOp) filtered = filtered.slice(0, Number(limitOp.args[0]));
    return Promise.resolve({ data: filtered, error: null }).then(resolve);
  };
  return builder;
}

let capturedOps: Array<{ op: string; args: unknown[] }>;

function installDb(rows: Row[], error: unknown = null) {
  mocks.from.mockImplementation(() => {
    capturedOps = [];
    return makeBuilder(capturedOps, rows, error);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rpc.mockResolvedValue({ data: DB_NOW, error: null });
  installDb([]);
});

describe('readOwnerOrders', () => {
  it('queries only active non-deleted orders for the tenant, newest first, capped at 50', async () => {
    const result = await readOwnerOrders(TENANT_A, { statusFilter: 'ready' });
    expect(result.success).toBe(true);
    const inOp = capturedOps.find((o) => o.op === 'in');
    expect(inOp?.args).toEqual([
      'order_status',
      ['confirmed', 'preparing', 'ready', 'out_for_delivery'],
    ]);
    expect(capturedOps).toContainEqual({ op: 'is', args: ['deleted_at', null] });
    expect(capturedOps).toContainEqual({ op: 'eq', args: ['restaurant_id', TENANT_A] });
    expect(capturedOps).toContainEqual({ op: 'eq', args: ['order_status', 'ready'] });
    expect(capturedOps).toContainEqual({ op: 'limit', args: [50] });
    expect(capturedOps.find((o) => o.op === 'order')?.args[0]).toBe('created_at');
    expect(mocks.rpc).toHaveBeenCalledWith('db_now');
  });

  it('ignores non-active status filters instead of widening or breaking the query', async () => {
    await readOwnerOrders(TENANT_A, { statusFilter: 'delivered' });
    expect(capturedOps.filter((o) => o.op === 'eq')).toEqual([
      { op: 'eq', args: ['restaurant_id', TENANT_A] },
    ]);
    await readOwnerOrders(TENANT_A, { statusFilter: 'cancelled' });
    expect(capturedOps.filter((o) => o.op === 'eq')).toEqual([
      { op: 'eq', args: ['restaurant_id', TENANT_A] },
    ]);
  });

  it('applies valid updatedSince and ignores invalid timestamps', async () => {
    await readOwnerOrders(TENANT_A, { updatedSince: '2027-01-01T09:00:00.000Z' });
    expect(capturedOps).toContainEqual({
      op: 'gte',
      args: ['updated_at', '2027-01-01T09:00:00.000Z'],
    });
    await readOwnerOrders(TENANT_A, { updatedSince: 'not-a-date' });
    expect(capturedOps.some((o) => o.op === 'gte')).toBe(false);
  });

  it('sanitizes the search query and builds the shared OR clause', async () => {
    await readOwnerOrders(TENANT_A, { query: '  Ri,ya(name) ' });
    const orOp = capturedOps.find((o) => o.op === 'or');
    expect(orOp?.args[0]).toContain('customer_phone.ilike.%Riyaname%');
    expect(orOp?.args[0]).not.toContain('(');
  });

  it('never includes orders from another tenant', async () => {
    installDb([
      makeRow({ id: 'a', restaurant_id: TENANT_A }),
      makeRow({ id: 'b', restaurant_id: TENANT_B }),
    ]);
    const result = await readOwnerOrders(TENANT_A);
    expect(result.data?.map((r) => r.id)).toEqual(['a']);
  });

  it('passes null tenant without a tenant predicate (apex bridge)', async () => {
    installDb([
      makeRow({ id: 'a', restaurant_id: TENANT_A }),
      makeRow({ id: 'b', restaurant_id: TENANT_B }),
    ]);
    const result = await readOwnerOrders(null);
    expect(result.data?.map((r) => r.id)).toEqual(['a', 'b']);
    expect(capturedOps.some((o) => o.op === 'eq' && o.args[0] === 'restaurant_id')).toBe(false);
  });

  it('filters confirmed orders through the shared release window on the DB clock', async () => {
    installDb([
      // COD released: created 30s before DB_NOW
      makeRow({ id: 'cod-released', order_status: 'confirmed', created_at: '2027-01-01T09:59:30.000Z' }),
      // COD inside window
      makeRow({ id: 'cod-inside', order_status: 'confirmed', created_at: '2027-01-01T09:59:40.000Z' }),
      // Online: old created_at but paid_at inside window -> hidden
      makeRow({
        id: 'online-paid-inside',
        order_status: 'confirmed',
        payment_method: 'razorpay',
        created_at: '2027-01-01T09:00:00.000Z',
        paid_at: '2027-01-01T09:59:45.000Z',
      }),
      // Online: paid_at exactly at boundary -> released
      makeRow({
        id: 'online-paid-boundary',
        order_status: 'confirmed',
        payment_method: 'razorpay',
        created_at: '2027-01-01T09:00:00.000Z',
        paid_at: '2027-01-01T09:59:30.000Z',
      }),
      // Non-confirmed statuses are not release-filtered
      makeRow({ id: 'preparing-inside', order_status: 'preparing', created_at: '2027-01-01T09:59:59.000Z' }),
    ]);

    const result = await readOwnerOrders(TENANT_A);
    expect(result.data?.map((r) => r.id)).toEqual([
      'cod-released',
      'online-paid-boundary',
      'preparing-inside',
    ]);
  });

  it('falls back to the app clock when db_now is unavailable', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'no function' } });
    installDb([
      makeRow({ id: 'old', created_at: new Date(Date.now() - 120_000).toISOString() }),
      makeRow({ id: 'new', created_at: new Date(Date.now() + 120_000).toISOString() }),
    ]);
    const result = await readOwnerOrders(TENANT_A);
    expect(result.data?.map((r) => r.id)).toEqual(['old']);
  });

  it('returns a failure result on database error', async () => {
    installDb([], { message: 'boom' });
    const result = await readOwnerOrders(TENANT_A);
    expect(result).toEqual({ success: false, error: 'boom' });
  });
});
