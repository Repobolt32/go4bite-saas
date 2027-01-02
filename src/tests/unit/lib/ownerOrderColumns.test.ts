import { describe, it, expect } from 'vitest';
import {
  OWNER_ORDER_COLUMN_LIST,
  OWNER_CURSOR_OVERLAP_MS,
  resolveOrdersCursor,
  mergeOwnerOrders,
} from '@/lib/ownerOrderColumns';
import { getPaymentBadge } from '@/lib/orderBadges';
import type { OrderRecord } from '@/types/orders';

function order(id: string, created_at: string, overrides: Partial<OrderRecord> = {}): OrderRecord {
  return { id, created_at, ...overrides } as OrderRecord;
}

describe('ownerOrderColumns', () => {
  it('includes release-window anchors and excludes heavy blobs', () => {
    expect(OWNER_ORDER_COLUMN_LIST).toContain('paid_at');
    expect(OWNER_ORDER_COLUMN_LIST).toContain('friendly_id');
    expect(OWNER_ORDER_COLUMN_LIST).not.toContain('route_polyline');
    expect(OWNER_ORDER_COLUMN_LIST).not.toContain('razorpay_payment_id');
  });

  it('resolves cursor from newest updated_at with overlap', () => {
    expect(resolveOrdersCursor([])).toBeUndefined();
    expect(resolveOrdersCursor([{ updated_at: null }])).toBeUndefined();
    expect(resolveOrdersCursor([{ updated_at: 'bad' }])).toBeUndefined();
    const out = resolveOrdersCursor([
      { updated_at: '2027-01-01T10:00:00.000Z' },
      { updated_at: '2027-01-01T10:01:00.000Z' },
    ]);
    expect(out).toBe(
      new Date(Date.parse('2027-01-01T10:01:00.000Z') - OWNER_CURSOR_OVERLAP_MS).toISOString(),
    );
  });

  it('merges incoming ahead of previous and caps at 50 newest', () => {
    const prev = [order('a', '2027-01-01T10:00:00.000Z')];
    expect(mergeOwnerOrders(prev, [])).toBe(prev);
    const merged = mergeOwnerOrders(prev, [
      order('b', '2027-01-01T11:00:00.000Z'),
      order('a', '2027-01-01T10:00:00.000Z', { total_amount: 99 }),
    ]);
    expect(merged.map((o) => o.id)).toEqual(['b', 'a']);
    expect(merged.find((o) => o.id === 'a')?.total_amount).toBe(99);

    const pending = new Set(['b']);
    expect(mergeOwnerOrders(prev, [order('b', '2027-01-01T11:00:00.000Z')], pending).map((o) => o.id)).toEqual(['a']);

    const many = Array.from({ length: 60 }, (_, i) =>
      order(`id-${String(i).padStart(2, '0')}`, `2027-01-01T10:${String(i).padStart(2, '0')}:00.000Z`),
    );
    expect(mergeOwnerOrders([], many)).toHaveLength(50);
    expect(mergeOwnerOrders([], many, undefined, 5)).toHaveLength(5);
  });
});

describe('getPaymentBadge', () => {
  it('labels COD, PAID, and UNPAID', () => {
    expect(getPaymentBadge('cod', 'pending').label).toBe('COD');
    expect(getPaymentBadge('razorpay', 'paid').label).toBe('PAID');
    expect(getPaymentBadge('razorpay', 'pending').label).toBe('UNPAID');
    expect(getPaymentBadge(null, null).label).toBe('UNPAID');
  });
});
