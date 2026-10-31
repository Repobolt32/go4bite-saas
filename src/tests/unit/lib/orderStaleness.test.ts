import { describe, it, expect } from 'vitest';
import { isOrderStale, ORDER_STALE_GRACE_MINUTES } from '@/lib/orderStaleness';

describe('GAP-7 — orderStaleness helper', () => {
  it('defines ORDER_STALE_GRACE_MINUTES as 15', () => {
    expect(ORDER_STALE_GRACE_MINUTES).toBe(15);
  });

  it('returns false for order with future prep_deadline', () => {
    const now = 1700000000000;
    const order = {
      prep_deadline: new Date(now + 10 * 60 * 1000).toISOString(),
    };
    expect(isOrderStale(order, now)).toBe(false);
  });

  it('returns false for order past prep_deadline within grace period', () => {
    const now = 1700000000000;
    const order = {
      prep_deadline: new Date(now - 10 * 60 * 1000).toISOString(), // 10 min past deadline, < 15 min grace
    };
    expect(isOrderStale(order, now)).toBe(false);
  });

  it('returns true for order past prep_deadline beyond grace period', () => {
    const now = 1700000000000;
    const order = {
      prep_deadline: new Date(now - 16 * 60 * 1000).toISOString(), // 16 min past deadline, > 15 min grace
    };
    expect(isOrderStale(order, now)).toBe(true);
  });

  it('handles null prep_deadline fallback using created_at + 45 min', () => {
    const now = 1700000000000;
    const freshOrder = {
      prep_deadline: null,
      created_at: new Date(now - 40 * 60 * 1000).toISOString(), // 40 min ago < 45 min
    };
    expect(isOrderStale(freshOrder, now)).toBe(false);

    const staleOrder = {
      prep_deadline: null,
      created_at: new Date(now - 46 * 60 * 1000).toISOString(), // 46 min ago > 45 min
    };
    expect(isOrderStale(staleOrder, now)).toBe(true);
  });

  it('returns false safely when dates are missing or invalid', () => {
    expect(isOrderStale({}, Date.now())).toBe(false);
    expect(isOrderStale({ prep_deadline: 'invalid-date', created_at: 'bad-date' }, Date.now())).toBe(false);
  });
});
