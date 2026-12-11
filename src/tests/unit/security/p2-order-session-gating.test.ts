// @vitest-environment node
/**
 * P2: a leaked order UUID must not be a bearer credential. The same calls
 * that a customer makes are exercised with real signed customer sessions:
 * no cookie / wrong-order cookie / forged cookie are denied with zero PII,
 * while the order-scoped session still gets order data and rider location.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  cookieStore: {} as Record<string, string>,
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from, rpc: db.rpc },
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      db.cookieStore[name] ? { value: db.cookieStore[name] } : undefined,
  }),
  headers: async () => ({ get: () => '203.0.113.20' }),
}));

import { signCustomerSession } from '@/lib/auth';
import {
  getOrderById,
  getOrderTrackingData,
  getRiderLocationForOrder,
} from '@/app/actions/trackActions';

const ORDER = '11111111-1111-1111-1111-111111111111';
const OTHER_ORDER = '22222222-2222-2222-2222-222222222222';
const PII = {
  id: ORDER,
  friendly_id: 'F-100',
  customer_name: 'ZZ-P2 Customer',
  customer_phone: '9876543210',
  delivery_address: 'ZZ-P2 secret address',
  items: [],
  total_amount: 500,
  payment_method: 'cod',
  payment_status: 'pending',
  order_status: 'preparing',
  rider_id: 'rider-1',
  rider_phone: '9999999999',
  route_polyline: 'secret-route',
};

function chainFor(table: string, orderOverride?: Record<string, unknown>) {
  const result =
    table === 'orders'
      ? { data: orderOverride ?? PII, error: null }
      : { data: { current_location: { lat: 24.8, lng: 85.0 }, location_updated_at: null }, error: null };
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn(() => chain);
  chain.eq = vi.fn(() => chain);
  chain.single = vi.fn(async () => result);
  return chain;
}

beforeEach(() => {
  db.from.mockReset();
  db.from.mockImplementation(chainFor);
  db.rpc.mockReset();
  db.rpc.mockResolvedValue({ data: '2026-10-19T00:00:00.000Z', error: null });
  db.cookieStore = {};
});

describe('P2 order lookup requires the signed customer session', () => {
  it('denies order PII and rider location with no session', async () => {
    await expect(getOrderById(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    await expect(getOrderTrackingData(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    await expect(getRiderLocationForOrder(ORDER)).resolves.toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('denies a session scoped to a different order', async () => {
    db.cookieStore.customer_session = await signCustomerSession('', [OTHER_ORDER]);

    await expect(getOrderById(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    await expect(getOrderTrackingData(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    await expect(getRiderLocationForOrder(ORDER)).resolves.toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('denies a forged customer cookie', async () => {
    db.cookieStore.customer_session = 'not-a-valid-jwt';

    await expect(getOrderById(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    await expect(getOrderTrackingData(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    expect(db.from).not.toHaveBeenCalled();
  });

  it('allows the legitimate order-scoped session', async () => {
    db.cookieStore.customer_session = await signCustomerSession('', [ORDER]);

    await expect(getOrderById(ORDER)).resolves.toMatchObject({
      success: true,
      order: { id: ORDER, customer_name: 'ZZ-P2 Customer' },
    });
    await expect(getOrderTrackingData(ORDER)).resolves.toMatchObject({
      success: true,
      order: { id: ORDER },
      riderLocation: { success: true, riderId: 'rider-1' },
    });
    await expect(getRiderLocationForOrder(ORDER)).resolves.toMatchObject({
      success: true,
      riderId: 'rider-1',
    });
  });

  it('denies a phone-verified session whose proven phone does not match the order', async () => {
    db.cookieStore.customer_session = await signCustomerSession('9000000000', [ORDER], true);

    await expect(getOrderById(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    await expect(getOrderTrackingData(ORDER)).resolves.toEqual({ success: false, reason: 'not_found' });
    await expect(getRiderLocationForOrder(ORDER)).resolves.toBeNull();
  });

  it.each(['delivered', 'cancelled'])('hides rider location for %s orders', async (status) => {
    db.cookieStore.customer_session = await signCustomerSession('', [ORDER]);
    db.from.mockImplementation((table: string) => chainFor(table, { ...PII, order_status: status }));

    await expect(getOrderTrackingData(ORDER)).resolves.toMatchObject({ success: true, riderLocation: null });
    await expect(getRiderLocationForOrder(ORDER)).resolves.toBeNull();
  });

  it('returns the stored cancellation fee + refund for a cancelled order', async () => {
    db.cookieStore.customer_session = await signCustomerSession('', [ORDER]);
    let selectedOrderColumns = '';
    db.from.mockImplementation((table: string) => {
      const chain = chainFor(table, {
        ...PII,
        order_status: 'cancelled',
        cancelled_by: 'customer',
        payment_method: 'online',
        payment_status: 'refunded',
        cancellation_stage: 1,
        cancellation_fee_amount: 45,
        cancellation_refund_amount: 500,
      });
      if (table === 'orders') {
        const baseSelect = chain.select as (columns: string) => unknown;
        chain.select = vi.fn((columns: string) => {
          selectedOrderColumns = columns;
          return baseSelect(columns);
        });
      }
      return chain;
    });

    const result = await getOrderTrackingData(ORDER);

    expect(selectedOrderColumns).toContain('cancellation_fee_amount');
    expect(result).toMatchObject({
      success: true,
      order: { cancellation_fee_amount: 45, cancellation_refund_amount: 500 },
    });
  });
});
