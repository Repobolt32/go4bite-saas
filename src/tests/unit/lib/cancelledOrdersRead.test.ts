// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest';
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
  CANCELLED_FETCH_CHUNK_SIZE,
  CANCELLED_SEARCH_PAGE_SIZE,
  createEmptyCancelledOrdersPage,
  isPendingReturn,
  isSettledCancelledOrder,
  isUnresolvedCancelledOrder,
  readCancelledFingerprintState,
  readCancelledOrders,
} from '@/lib/cancelledOrdersRead';

function row(overrides: Partial<FakeRow> = {}): FakeRow {
  return {
    id: 'order-1',
    restaurant_id: TENANT_A,
    friendly_id: 'ORD-0001',
    order_status: 'cancelled',
    created_at: '2027-01-01T09:00:00.000Z',
    updated_at: '2027-01-01T09:05:00.000Z',
    customer_name: 'Riya',
    customer_phone: '9876543210',
    delivery_address: { line: 'x' },
    items: [],
    total_amount: 100,
    delivery_fee: 0,
    payment_method: 'razorpay',
    payment_status: 'paid',
    refund_status: 'pending',
    refunded_amount: 0,
    cancelled_by: 'customer',
    cancel_reason: null,
    customer_help_message: null,
    cancellation_stage: 3,
    cancellation_refund_amount: 100,
    rider_id: null,
    rider_phone: null,
    deleted_at: null,
    ...overrides,
  };
}

function setDb(tables: Record<string, FakeRow[]>) {
  hoisted.db = createFakeSupabase(tables);
  return hoisted.db;
}

function callsFor(table: string) {
  return hoisted.db.calls.filter((call) => call.table === table);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('cancelled order predicates', () => {
  it('detects pending returns and unresolved vs settled cancelled orders', () => {
    expect(isPendingReturn({ status: 'pending' })).toBe(true);
    expect(isPendingReturn({ status: 'returned' })).toBe(false);
    expect(isPendingReturn(null)).toBe(false);

    // Pending return makes any cancelled order unresolved, even COD.
    expect(
      isUnresolvedCancelledOrder(
        { order_status: 'cancelled', payment_method: 'cod' },
        { status: 'pending' },
      ),
    ).toBe(true);
    // COD with no pending return is settled.
    expect(isUnresolvedCancelledOrder({ order_status: 'cancelled', payment_method: 'cod' })).toBe(false);
    expect(isSettledCancelledOrder({ order_status: 'cancelled', payment_method: 'cod' })).toBe(true);

    // Outstanding online refund.
    expect(
      isUnresolvedCancelledOrder({
        order_status: 'cancelled',
        payment_method: 'razorpay',
        payment_status: 'paid',
        refund_status: null,
        cancellation_refund_amount: 50,
      }),
    ).toBe(true);
    // Settled refunds: status refunded or zero refundable amount.
    expect(
      isUnresolvedCancelledOrder({
        order_status: 'cancelled',
        payment_method: 'razorpay',
        payment_status: 'refunded',
        cancellation_refund_amount: 50,
      }),
    ).toBe(false);
    expect(
      isUnresolvedCancelledOrder({
        order_status: 'cancelled',
        payment_method: 'razorpay',
        payment_status: 'paid',
        refund_status: 'refunded',
        cancellation_refund_amount: 50,
      }),
    ).toBe(false);
    expect(
      isUnresolvedCancelledOrder({
        order_status: 'cancelled',
        payment_method: 'razorpay',
        payment_status: 'paid',
        cancellation_refund_amount: 0,
      }),
    ).toBe(false);
    // Online payment never captured: entitlement stays on the row for late
    // capture reconciliation, but no refund is owed so the row is settled.
    expect(
      isUnresolvedCancelledOrder({
        order_status: 'cancelled',
        payment_method: 'razorpay',
        payment_status: 'pending',
        cancellation_refund_amount: 100,
      }),
    ).toBe(false);
    expect(
      isUnresolvedCancelledOrder({
        order_status: 'cancelled',
        payment_method: 'razorpay',
        payment_status: 'failed',
        cancellation_refund_amount: 100,
      }),
    ).toBe(false);
    // An explicit pending refund state still keeps it unresolved.
    expect(
      isUnresolvedCancelledOrder({
        order_status: 'cancelled',
        payment_method: 'razorpay',
        payment_status: 'pending',
        refund_status: 'pending',
        cancellation_refund_amount: 100,
      }),
    ).toBe(true);

    // Non-cancelled and deleted are never unresolved.
    expect(
      isUnresolvedCancelledOrder(
        { order_status: 'delivered', payment_method: 'razorpay', cancellation_refund_amount: 50 },
        { status: 'pending' },
      ),
    ).toBe(false);
    expect(
      isSettledCancelledOrder({ order_status: 'cancelled', deleted_at: '2027-01-01', payment_method: 'cod' }),
    ).toBe(false);
    expect(
      isUnresolvedCancelledOrder({ payment_method: 'razorpay', payment_status: 'paid', cancellation_refund_amount: 10 }),
    ).toBe(true);
  });

  it('creates an empty default page', () => {
    expect(createEmptyCancelledOrdersPage('abc')).toEqual({
      orders: [],
      linkedOrder: null,
      highlightedId: null,
      returns: {},
      query: 'abc',
      page: 1,
      nextPage: null,
    });
  });
});

describe('readCancelledOrders — unresolved default view', () => {
  it('returns only tenant unresolved orders with riders, returns and normalized items', async () => {
    const db = setDb({
      orders: [
        row({ id: 'pending-ret', friendly_id: 'A-1', payment_method: 'cod', refund_status: null, cancellation_refund_amount: 0, created_at: '2027-01-01T09:10:00.000Z' }),
        row({ id: 'refund-owed', friendly_id: 'A-2', rider_id: 'rider-1', created_at: '2027-01-01T09:05:00.000Z' }),
        row({ id: 'settled', friendly_id: 'A-3', payment_status: 'refunded' }),
        row({ id: 'settled-cod', friendly_id: 'A-4', payment_method: 'cod', cancellation_refund_amount: 0 }),
        row({ id: 'deleted', friendly_id: 'A-5', deleted_at: '2027-01-01T09:00:00.000Z' }),
        row({ id: 'other-tenant', restaurant_id: TENANT_B, friendly_id: 'B-1' }),
        row({ id: 'delivered', order_status: 'delivered', friendly_id: 'A-6' }),
      ],
      order_returns: [
        { order_id: 'pending-ret', restaurant_id: TENANT_A, status: 'pending', created_at: '2027-01-01T09:01:00.000Z', confirmed_by: null, handed_back_at: null, force_closed_at: null, penalty_amount: 0, penalty_reason: null },
        { order_id: 'pending-ret-b', restaurant_id: TENANT_B, status: 'pending', created_at: '2027-01-01T09:01:00.000Z', confirmed_by: null, handed_back_at: null, force_closed_at: null, penalty_amount: 0, penalty_reason: null },
      ],
      riders: [{ id: 'rider-1', name: 'Ravi', phone: '9000000000' }],
    });

    const result = await readCancelledOrders(TENANT_A);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.orders.map((o) => o.id)).toEqual(['pending-ret', 'refund-owed']);
    expect(result.data.orders[0].items).toEqual([]);
    expect(result.data.orders[1].riders).toEqual({ name: 'Ravi', phone: '9000000000' });
    expect(result.data.returns['pending-ret']?.status).toBe('pending');
    expect(result.data.query).toBe('');
    expect(result.data.page).toBe(1);
    expect(result.data.nextPage).toBeNull();
    expect(result.data.linkedOrder).toBeNull();

    // Tenant filter is applied to orders, returns, riders.
    expect(db.calls.find((c) => c.table === 'orders')?.ops).toContainEqual({
      op: 'eq',
      args: ['restaurant_id', TENANT_A],
    });
    expect(db.calls.find((c) => c.table === 'order_returns')?.ops).toContainEqual({
      op: 'eq',
      args: ['restaurant_id', TENANT_A],
    });
    const ordersCall = db.calls.find((c) => c.table === 'orders');
    expect(ordersCall?.ops.some((op) => op.op === 'in' && op.args[0] === 'order_status')).toBe(false);
  });

  it('filters out non-active statuses at the query level (only cancelled)', async () => {
    setDb({ orders: [], order_returns: [], riders: [] });
    await readCancelledOrders(TENANT_A);
    expect(callsFor('orders')[0].ops).toContainEqual({
      op: 'eq',
      args: ['order_status', 'cancelled'],
    });
    expect(callsFor('orders')[0].ops).toContainEqual({
      op: 'is',
      args: ['deleted_at', null],
    });
  });

  it('chunks through all cancelled rows', async () => {
    const orders: FakeRow[] = [];
    for (let i = 0; i < CANCELLED_FETCH_CHUNK_SIZE; i += 1) {
      orders.push(row({ id: `settled-${i}`, payment_status: 'refunded', cancellation_refund_amount: 10 }));
    }
    orders.push(row({ id: 'unresolved-last', payment_status: 'paid', cancellation_refund_amount: 100 }));
    const db = setDb({ orders, order_returns: [] });

    const result = await readCancelledOrders(TENANT_A);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.orders.map((o) => o.id)).toEqual(['unresolved-last']);
    expect(callsFor('orders')[0].ops).toContainEqual({ op: 'range', args: [0, 199] });
    expect(callsFor('orders')[1].ops).toContainEqual({ op: 'range', args: [200, 399] });
    expect(db.calls.filter((c) => c.table === 'orders')).toHaveLength(2);
  });

  it('highlights a scanned settled order and links it separately', async () => {
    setDb({
      orders: [
        row({ id: 'unresolved', friendly_id: 'A-1' }),
        row({ id: 'settled', friendly_id: 'A-2', payment_status: 'refunded' }),
      ],
      order_returns: [
        { order_id: 'settled', restaurant_id: TENANT_A, status: 'returned', created_at: '2027-01-01T09:01:00.000Z', confirmed_by: 'owner', handed_back_at: null, force_closed_at: null, penalty_amount: 0, penalty_reason: null },
      ],
    });
    const result = await readCancelledOrders(TENANT_A, { order: 'A-2' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.orders.map((o) => o.id)).toEqual(['unresolved']);
    expect(result.data.linkedOrder?.id).toBe('settled');
    expect(result.data.highlightedId).toBe('settled');
    expect(result.data.returns['settled']?.status).toBe('returned');
  });

  it('highlights an unresolved scanned order without linking it', async () => {
    setDb({
      orders: [row({ id: 'unresolved', friendly_id: 'A-1' })],
      order_returns: [],
    });
    const result = await readCancelledOrders(TENANT_A, { order: 'A-1' });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.highlightedId).toBe('unresolved');
    expect(result.data.linkedOrder).toBeNull();
  });

  it('looks up a target outside the scanned rows with tenant scoping', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T20:00:00.000Z')); // 2027-01-02 IST
    setDb({
      orders: [
        row({ id: 'today-only', friendly_id: 'A-1', created_at: '2027-01-02T09:00:00.000Z' }),
        row({ id: 'older-target', friendly_id: 'A-OLD', created_at: '2026-12-20T09:00:00.000Z', payment_status: 'refunded' }),
        row({ id: 'other-tenant-target', restaurant_id: TENANT_B, friendly_id: 'B-OLD' }),
      ],
      order_returns: [
        { order_id: 'older-target', restaurant_id: TENANT_A, status: 'returned', created_at: '2026-12-20T09:01:00.000Z', confirmed_by: 'owner', handed_back_at: null, force_closed_at: null, penalty_amount: 0, penalty_reason: null },
      ],
    });

    const result = await readCancelledOrders(TENANT_A, { order: 'A-OLD', today: true });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.linkedOrder?.id).toBe('older-target');
    expect(result.data.highlightedId).toBe('older-target');
    expect(result.data.returns['older-target']?.status).toBe('returned');
    expect(result.data.orders.map((o) => o.id)).toEqual(['today-only']);

    const lookupCall = callsFor('orders').find((c) =>
      c.ops.some((op) => op.op === 'eq' && op.args[0] === 'friendly_id'),
    );
    expect(lookupCall?.ops).toContainEqual({ op: 'eq', args: ['restaurant_id', TENANT_A] });
    expect(lookupCall?.ops).toContainEqual({ op: 'eq', args: ['order_status', 'cancelled'] });
    expect(lookupCall?.ops).toContainEqual({ op: 'is', args: ['deleted_at', null] });

    const other = await readCancelledOrders(TENANT_A, { orderId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' });
    expect(other.success).toBe(true);
  });

  it('matches a linked order by UUID case-insensitively and ignores invalid UUIDs', async () => {
    setDb({
      orders: [
        row({ id: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA', friendly_id: 'A-1', created_at: '2026-12-20T09:00:00.000Z', payment_status: 'refunded' }),
      ],
      order_returns: [],
    });
    const result = await readCancelledOrders(TENANT_A, {
      orderId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      today: true,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.linkedOrder?.id).toBe('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA');

    const invalid = await readCancelledOrders(TENANT_A, { orderId: 'not-a-uuid', today: true });
    expect(invalid.success).toBe(true);
    if (!invalid.success) return;
    expect(invalid.data.highlightedId).toBeNull();
  });

  it('applies the IST today lower bound when today=true', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T20:00:00.000Z')); // 2027-01-02 IST
    setDb({ orders: [], order_returns: [] });
    await readCancelledOrders(TENANT_A, { today: true });
    expect(callsFor('orders')[0].ops).toContainEqual({
      op: 'gte',
      args: ['created_at', '2027-01-01T18:30:00.000Z'],
    });
  });

  it('returns failure when orders, returns, riders or lookup reads fail', async () => {
    let db = setDb({ orders: [row({ id: 'a' })], order_returns: [] });
    db.errors.orders = { message: 'orders down' };
    expect(await readCancelledOrders(TENANT_A)).toEqual({ success: false, error: 'Could not load cancelled orders' });

    db = setDb({ orders: [row({ id: 'a' })], order_returns: [] });
    db.errors.order_returns = { message: 'returns down' };
    expect(await readCancelledOrders(TENANT_A)).toEqual({ success: false, error: 'Could not load cancelled orders' });

    db = setDb({ orders: [row({ id: 'a', rider_id: 'r1' })], order_returns: [], riders: [] });
    db.errors.riders = { message: 'riders down' };
    expect(await readCancelledOrders(TENANT_A)).toEqual({ success: false, error: 'Could not load cancelled orders' });

    db = setDb({ orders: [], order_returns: [] });
    db.errors.orders = { message: 'lookup failed' };
    db.failWhen = (call) =>
      call.ops.some((op) => op.op === 'eq' && op.args[0] === 'friendly_id');
    expect(await readCancelledOrders(TENANT_A, { order: 'A-MISSING' })).toEqual({
      success: false,
      error: 'Could not load cancelled orders',
    });
  });
});

describe('readCancelledOrders — search across all cancelled orders', () => {
  it('paginates 15 per page across settled and unresolved cancelled orders', async () => {
    const orders: FakeRow[] = [];
    for (let i = 0; i < 20; i += 1) {
      orders.push(
        row({
          id: `order-${String(i).padStart(2, '0')}`,
          friendly_id: `ORD-${String(i).padStart(4, '0')}`,
          customer_name: 'Riya',
          created_at: `2027-01-01T09:${String(i).padStart(2, '0')}:00.000Z`,
          payment_status: i % 2 === 0 ? 'refunded' : 'paid',
        }),
      );
    }
    setDb({ orders, order_returns: [], riders: [] });
    expect(CANCELLED_SEARCH_PAGE_SIZE).toBe(15);

    const page1 = await readCancelledOrders(TENANT_A, { query: 'Riya' });
    expect(page1.success).toBe(true);
    if (!page1.success) return;
    expect(page1.data.orders).toHaveLength(15);
    expect(page1.data.page).toBe(1);
    expect(page1.data.nextPage).toBe(2);
    expect(page1.data.query).toBe('Riya');
    expect(page1.data.orders[0].id).toBe('order-19');
    const searchCall = callsFor('orders')[0];
    expect(searchCall.ops).toContainEqual({ op: 'range', args: [0, 15] });
    expect(searchCall.ops).toContainEqual({ op: 'eq', args: ['order_status', 'cancelled'] });
    expect(searchCall.ops).toContainEqual({ op: 'eq', args: ['restaurant_id', TENANT_A] });
    expect(searchCall.ops.some((op) => op.op === 'or')).toBe(true);

    const page2 = await readCancelledOrders(TENANT_A, { query: 'Riya', page: '2' });
    expect(page2.success).toBe(true);
    if (!page2.success) return;
    expect(page2.data.orders).toHaveLength(5);
    expect(page2.data.page).toBe(2);
    expect(page2.data.nextPage).toBeNull();
    expect(callsFor('orders')[1].ops).toContainEqual({ op: 'range', args: [15, 30] });
  });

  it('normalizes invalid page values and sanitizes the query', async () => {
    setDb({ orders: [row({ customer_name: 'ABC', id: 'o1' })], order_returns: [] });
    for (const page of [0, -2, 'abc', 1.5, '9999999999999']) {
      const res = await readCancelledOrders(TENANT_A, { query: '  A,B(C) ', page });
      expect(res.success).toBe(true);
      if (!res.success) continue;
      expect(res.data.page).toBe(1);
      expect(res.data.query).toBe('ABC');
    }
  });

  it('highlights a target on the page and looks up a target off the page', async () => {
    const orders: FakeRow[] = [];
    for (let i = 0; i < 18; i += 1) {
      orders.push(
        row({
          id: `order-${String(i).padStart(2, '0')}`,
          friendly_id: `F-${String(i).padStart(2, '0')}`,
          customer_name: 'Riya',
          created_at: `2027-01-01T09:${String(i).padStart(2, '0')}:00.000Z`,
        }),
      );
    }
    setDb({ orders, order_returns: [] });

    const onPage = await readCancelledOrders(TENANT_A, { query: 'Riya', order: 'F-17' });
    expect(onPage.success).toBe(true);
    if (!onPage.success) return;
    expect(onPage.data.highlightedId).toBe('order-17');
    expect(onPage.data.linkedOrder).toBeNull();

    const offPage = await readCancelledOrders(TENANT_A, { query: 'Riya', order: 'F-00' });
    expect(offPage.success).toBe(true);
    if (!offPage.success) return;
    expect(offPage.data.highlightedId).toBe('order-00');
    expect(offPage.data.linkedOrder?.id).toBe('order-00');
    expect(offPage.data.orders.map((o) => o.id)).not.toContain('order-00');
    const lookup = callsFor('orders').find((c) =>
      c.ops.some((op) => op.op === 'eq' && op.args[0] === 'friendly_id'),
    );
    expect(lookup?.ops).toContainEqual({ op: 'eq', args: ['restaurant_id', TENANT_A] });
  });

  it('filters only the requested tenant in search mode', async () => {
    setDb({
      orders: [
        row({ id: 'a', customer_name: 'Riya' }),
        row({ id: 'b', restaurant_id: TENANT_B, customer_name: 'Riya' }),
      ],
      order_returns: [],
    });
    const res = await readCancelledOrders(TENANT_A, { query: 'Riya' });
    expect(res.success).toBe(true);
    if (!res.success) return;
    expect(res.data.orders.map((o) => o.id)).toEqual(['a']);
  });

  it('returns failure on search, returns, riders or lookup errors', async () => {
    let db = setDb({ orders: [row({ customer_name: 'Riya' })] });
    db.errors.orders = { message: 'down' };
    expect(await readCancelledOrders(TENANT_A, { query: 'Riya' })).toEqual({
      success: false,
      error: 'Could not load cancelled orders',
    });

    db = setDb({ orders: [row({ customer_name: 'Riya' })], order_returns: [] });
    db.errors.order_returns = { message: 'down' };
    expect(await readCancelledOrders(TENANT_A, { query: 'Riya' })).toEqual({
      success: false,
      error: 'Could not load cancelled orders',
    });

    db = setDb({ orders: [row({ customer_name: 'Riya', rider_id: 'r1' })], order_returns: [], riders: [] });
    db.errors.riders = { message: 'down' };
    expect(await readCancelledOrders(TENANT_A, { query: 'Riya' })).toEqual({
      success: false,
      error: 'Could not load cancelled orders',
    });
  });
});

describe('readCancelledFingerprintState', () => {
  it('reads pending returns, pending-return orders, outstanding refund orders and their returns', async () => {
    const db = setDb({
      orders: [
        row({ id: 'pending-ret', friendly_id: 'A-1', payment_method: 'cod', refund_status: null, cancellation_refund_amount: 0 }),
        row({ id: 'refund-owed', friendly_id: 'A-2' }),
        row({ id: 'settled', friendly_id: 'A-3', payment_status: 'refunded' }),
        row({ id: 'other-tenant', restaurant_id: TENANT_B, friendly_id: 'B-1' }),
        row({ id: 'deleted', friendly_id: 'A-4', deleted_at: '2027-01-01T00:00:00.000Z' }),
      ],
      order_returns: [
        { order_id: 'pending-ret', restaurant_id: TENANT_A, status: 'pending', created_at: '2027-01-01T09:01:00.000Z', confirmed_by: null, handed_back_at: null, force_closed_at: null, penalty_amount: 0, penalty_reason: null },
        { order_id: 'settled', restaurant_id: TENANT_A, status: 'returned', created_at: '2027-01-01T09:01:00.000Z', confirmed_by: 'owner', handed_back_at: null, force_closed_at: null, penalty_amount: 0, penalty_reason: null },
        { order_id: 'missing-order', restaurant_id: TENANT_A, status: 'pending', created_at: '2027-01-01T09:01:00.000Z', confirmed_by: null, handed_back_at: null, force_closed_at: null, penalty_amount: 0, penalty_reason: null },
      ],
    });

    const result = await readCancelledFingerprintState(TENANT_A);
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.orders.map((o) => o.id).sort()).toEqual(['pending-ret', 'refund-owed']);
    expect(result.data.orders[0]).toEqual({
      id: 'pending-ret',
      updated_at: '2027-01-01T09:05:00.000Z',
      payment_method: 'cod',
      payment_status: 'paid',
      refund_status: null,
      refunded_amount: 0,
      cancellation_refund_amount: 0,
    });
    expect(Object.keys(result.data.returns).sort()).toEqual(['pending-ret']);

    const allCalls = db.calls;
    for (const call of allCalls) {
      if (call.table === 'orders' || call.table === 'order_returns') {
        expect(call.ops).toContainEqual({ op: 'eq', args: ['restaurant_id', TENANT_A] });
      }
    }
    expect(db.calls.some((c) => c.table === 'orders' && c.ops.some((o) => o.op === 'gt' && o.args[0] === 'cancellation_refund_amount'))).toBe(true);
  });

  it('returns failure when returns or orders reads fail', async () => {
    let db = setDb({ orders: [], order_returns: [] });
    db.errors.order_returns = { message: 'down' };
    expect(await readCancelledFingerprintState(TENANT_A)).toEqual({
      success: false,
      error: 'Could not load cancelled orders',
    });

    db = setDb({ orders: [], order_returns: [] });
    db.errors.orders = { message: 'down' };
    expect(await readCancelledFingerprintState(TENANT_A)).toEqual({
      success: false,
      error: 'Could not load cancelled orders',
    });
  });
});
