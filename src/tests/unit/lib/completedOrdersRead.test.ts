// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createFakeSupabase, type FakeRow, type FakeSupabase } from '../helpers/fakeSupabase';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

const hoisted = vi.hoisted(() => ({
  db: null as unknown as FakeSupabase,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (table: string) => hoisted.db.from(table),
  },
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import {
  ALL_ORDERS_PAGE_SIZE,
  createEmptyCompletedOrdersPage,
  readCompletedOrders,
} from '@/lib/completedOrdersRead';
import { getDefaultReportRange } from '@/lib/reportRange';

function setDb(tables: Record<string, FakeRow[]>) {
  hoisted.db = createFakeSupabase(tables);
  return hoisted.db;
}

function order(overrides: Partial<FakeRow> = {}): FakeRow {
  return {
    id: 'delivered-1',
    restaurant_id: TENANT_A,
    friendly_id: 'ORD-0001',
    order_status: 'delivered',
    created_at: '2027-01-01T09:00:00.000Z',
    delivered_at: '2027-01-01T09:30:00.000Z',
    auto_completed_at: null,
    customer_name: 'Riya',
    customer_phone: '9876543210',
    delivery_address: { line: 'x' },
    items: [],
    total_amount: 200,
    payment_method: 'razorpay',
    payment_status: 'paid',
    refund_status: null,
    refunded_amount: 0,
    cancelled_by: null,
    cancellation_refund_amount: 0,
    cancellation_stage: null,
    rider_id: null,
    rider_phone: null,
    manual_dispatch: false,
    delivery_override_at: null,
    deleted_at: null,
    ...overrides,
  };
}

function cancelled(overrides: Partial<FakeRow> = {}): FakeRow {
  return order({
    id: 'cancelled-1',
    friendly_id: 'ORD-0002',
    order_status: 'cancelled',
    delivered_at: null,
    payment_method: 'razorpay',
    payment_status: 'refunded',
    cancellation_refund_amount: 50,
    cancelled_by: 'customer',
    ...overrides,
  });
}

function callsFor(table: string) {
  return hoisted.db.calls.filter((call) => call.table === table);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-02T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('readCompletedOrders', () => {
  it('returns delivered orders and settled cancelled orders, newest first', async () => {
    const db = setDb({
      orders: [
        order({ id: 'delivered-new', created_at: '2027-01-01T10:00:00.000Z', rider_id: 'r1' }),
        order({ id: 'delivered-old', created_at: '2027-01-01T09:00:00.000Z' }),
        cancelled({ id: 'cancelled-settled', created_at: '2027-01-01T11:00:00.000Z' }),
        cancelled({
          id: 'cancelled-outstanding',
          created_at: '2027-01-01T12:00:00.000Z',
          payment_status: 'paid',
          cancellation_refund_amount: 100,
        }),
        cancelled({
          id: 'cancelled-pending-return',
          created_at: '2027-01-01T13:00:00.000Z',
          payment_status: 'refunded',
        }),
        order({ id: 'preparing', order_status: 'preparing', created_at: '2027-01-01T14:00:00.000Z' }),
        order({ id: 'deleted', deleted_at: '2027-01-01T10:00:00.000Z' }),
        order({ id: 'other-tenant', restaurant_id: TENANT_B, created_at: '2027-01-01T15:00:00.000Z' }),
      ],
      order_returns: [
        {
          order_id: 'cancelled-pending-return',
          restaurant_id: TENANT_A,
          status: 'pending',
          created_at: '2027-01-01T13:01:00.000Z',
          confirmed_by: null,
          handed_back_at: null,
          force_closed_at: null,
          penalty_amount: 0,
          penalty_reason: null,
        },
      ],
      riders: [{ id: 'r1', name: 'Ravi', phone: '9000000000' }],
    });

    const result = await readCompletedOrders(TENANT_A, {
      start: '2026-12-30',
      end: '2027-01-02',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.orders.map((o) => o.id)).toEqual([
      'cancelled-settled',
      'delivered-new',
      'delivered-old',
    ]);
    expect(result.data.orders[1].riders).toEqual({ name: 'Ravi', phone: '9000000000' });
    expect(result.data.orders[0].items).toEqual([]);
    expect(result.data.orders[0].refunded_amount).toBe(0);
    expect(result.data.start).toBe('2026-12-30');
    expect(result.data.end).toBe('2027-01-02');
    expect(result.data.nextPage).toBeNull();

    const query = callsFor('orders')[0];
    expect(query.ops).toContainEqual({ op: 'in', args: ['order_status', ['delivered', 'cancelled']] });
    expect(query.ops).toContainEqual({ op: 'is', args: ['deleted_at', null] });
    expect(query.ops).toContainEqual({ op: 'eq', args: ['restaurant_id', TENANT_A] });
    expect(query.ops).toContainEqual({
      op: 'gte',
      args: ['created_at', '2026-12-29T18:30:00.000Z'],
    });
    expect(query.ops).toContainEqual({
      op: 'lt',
      args: ['created_at', '2027-01-02T18:30:00.000Z'],
    });
    expect(db.calls.find((c) => c.table === 'riders')?.ops).toContainEqual({
      op: 'in',
      args: ['id', ['r1']],
    });
  });

  it('defaults to the last 7 IST days and portals when no range is given', async () => {
    setDb({ orders: [] });
    const result = await readCompletedOrders(TENANT_A);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect({ start: result.data.start, end: result.data.end }).toEqual(getDefaultReportRange());
  });

  it('swaps and validates the requested range and refuses invalid/future ranges', async () => {
    setDb({ orders: [] });
    const swapped = await readCompletedOrders(TENANT_A, { start: '2026-12-30', end: '2026-12-20' });
    expect(swapped.success).toBe(true);
    if (swapped.success) {
      expect({ start: swapped.data.start, end: swapped.data.end }).toEqual({
        start: '2026-12-20',
        end: '2026-12-30',
      });
    }

    const future = await readCompletedOrders(TENANT_A, {
      start: '2026-12-28',
      end: '2099-01-01',
    });
    expect(future.success).toBe(true);
    if (future.success) {
      expect({ start: future.data.start, end: future.data.end }).toEqual(getDefaultReportRange());
    }
  });

  it('searches across delivered and cancelled rows with the sanitized query', async () => {
    setDb({
      orders: [
        order({ id: 'a', customer_name: 'Riya' }),
        order({ id: 'b', customer_name: 'Other' }),
        cancelled({ id: 'c', customer_name: 'Riya', payment_status: 'refunded' }),
      ],
      order_returns: [],
    });
    const result = await readCompletedOrders(TENANT_A, {
      query: '  Ri,ya ',
      start: '2026-12-30',
      end: '2027-01-02',
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.query).toBe('Riya');
    expect(result.data.orders.map((o) => o.id).sort()).toEqual(['a', 'c']);
    const orOp = callsFor('orders')[0].ops.find((o) => o.op === 'or');
    expect(orOp?.args[0]).toContain('%Riya%');
  });

  it('paginates 15 rendered rows per page, skipping filtered cancelled rows', async () => {
    expect(ALL_ORDERS_PAGE_SIZE).toBe(15);
    const orders: FakeRow[] = [];
    // 20 raw rows; the newest 5 are unresolved cancelled and must not count.
    for (let i = 0; i < 5; i += 1) {
      orders.push(
        cancelled({
          id: `unresolved-${i}`,
          created_at: `2027-01-01T12:0${i}:00.000Z`,
          payment_status: 'paid',
          cancellation_refund_amount: 100,
        }),
      );
    }
    for (let i = 0; i < 20; i += 1) {
      orders.push(
        order({
          id: `delivered-${String(i).padStart(2, '0')}`,
          created_at: `2027-01-01T11:${String(i).padStart(2, '0')}:00.000Z`,
        }),
      );
    }
    setDb({ orders, order_returns: [] });

    const page1 = await readCompletedOrders(TENANT_A, {
      start: '2026-12-30',
      end: '2027-01-02',
    });
    expect(page1.success).toBe(true);
    if (!page1.success) return;
    expect(page1.data.orders).toHaveLength(15);
    expect(page1.data.page).toBe(1);
    expect(page1.data.nextPage).toBe(2);
    expect(page1.data.orders[0].id).toBe('delivered-19');
    expect(page1.data.orders.every((o) => o.order_status === 'delivered')).toBe(true);

    const page2 = await readCompletedOrders(TENANT_A, {
      start: '2026-12-30',
      end: '2027-01-02',
      page: 2,
    });
    expect(page2.success).toBe(true);
    if (!page2.success) return;
    expect(page2.data.orders.map((o) => o.id)).toEqual(['delivered-04', 'delivered-03', 'delivered-02', 'delivered-01', 'delivered-00']);
    expect(page2.data.nextPage).toBeNull();
  });

  it('normalizes invalid page numbers to 1', async () => {
    setDb({ orders: [order()] });
    for (const page of [0, -1, 'abc', 2.5]) {
      const res = await readCompletedOrders(TENANT_A, { page, start: '2026-12-30', end: '2027-01-02' });
      expect(res.success).toBe(true);
      if (res.success) expect(res.data.page).toBe(1);
    }
  });

  it('returns failure when orders, returns or riders reads fail', async () => {
    let db = setDb({ orders: [order()], order_returns: [] });
    db.errors.orders = { message: 'down' };
    expect(
      await readCompletedOrders(TENANT_A, { start: '2026-12-30', end: '2027-01-02' }),
    ).toEqual({ success: false, error: 'Could not load completed orders' });

    db = setDb({
      orders: [cancelled()],
      order_returns: [],
    });
    db.errors.order_returns = { message: 'down' };
    expect(
      await readCompletedOrders(TENANT_A, { start: '2026-12-30', end: '2027-01-02' }),
    ).toEqual({ success: false, error: 'Could not load completed orders' });

    db = setDb({ orders: [order({ rider_id: 'r1' })], riders: [] });
    db.errors.riders = { message: 'down' };
    expect(
      await readCompletedOrders(TENANT_A, { start: '2026-12-30', end: '2027-01-02' }),
    ).toEqual({ success: false, error: 'Could not load completed orders' });
  });

  it('creates an empty page with optional range fields', () => {
    expect(createEmptyCompletedOrdersPage('q')).toEqual({
      orders: [],
      query: 'q',
      page: 1,
      nextPage: null,
    });
    expect(createEmptyCompletedOrdersPage('', '2027-01-01', '2027-01-02')).toEqual({
      orders: [],
      query: '',
      page: 1,
      nextPage: null,
      start: '2027-01-01',
      end: '2027-01-02',
    });
  });
});
