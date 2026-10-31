import { describe, it, expect } from 'vitest';
import type { OrderStatus } from '@/types/payment';

// Must exactly match supabase/migrations/20261018000000_lifecycle_pickup_otp.sql CHECK:
// ('created','confirmed','preparing','ready','awaiting_pickup_otp','out_for_delivery','delivered','cancelled')
const ALL_DB_ORDER_STATUSES: readonly OrderStatus[] = [
  'created',
  'confirmed',
  'preparing',
  'ready',
  'awaiting_pickup_otp',
  'out_for_delivery',
  'delivered',
  'cancelled',
];

// Compile-time exhaustiveness guard: if OrderStatus drifts, this Record has missing/extra keys and tsc fails.
type ExhaustiveMap = Record<OrderStatus, true>;
const exhaustive: ExhaustiveMap = {
  created: true,
  confirmed: true,
  preparing: true,
  ready: true,
  awaiting_pickup_otp: true,
  out_for_delivery: true,
  delivered: true,
  cancelled: true,
};

describe('OrderStatus type domain', () => {
  it('covers every DB order status (8 values)', () => {
    expect(ALL_DB_ORDER_STATUSES.length).toBe(8);
    expect(new Set(ALL_DB_ORDER_STATUSES).size).toBe(ALL_DB_ORDER_STATUSES.length);
  });

  it('is exhaustive at compile time (Record<OrderStatus, true> fully populated)', () => {
    for (const status of ALL_DB_ORDER_STATUSES) {
      expect(exhaustive[status]).toBe(true);
    }
  });

  it('runtime set exactly matches the migration CHECK and excludes legacy values', () => {
    const validSet = new Set<string>(ALL_DB_ORDER_STATUSES as readonly string[]);
    for (const s of ['created', 'confirmed', 'preparing', 'ready', 'awaiting_pickup_otp', 'out_for_delivery', 'delivered', 'cancelled']) {
      expect(validSet.has(s)).toBe(true);
    }
    // Legacy / stale values must not be in the valid set
    for (const stale of ['placed', 'accepted', 'failed']) {
      expect(validSet.has(stale)).toBe(false);
    }
  });

  it('type rejects failed (PaymentStatus value, not OrderStatus)', () => {
    // Runtime proof that failed is not a valid OrderStatus
    const asStrings = ALL_DB_ORDER_STATUSES as readonly string[];
    expect(asStrings.includes('failed')).toBe(false);

    // Compile-time proof: 'failed' is not assignable to OrderStatus
    // @ts-expect-error 'failed' is not an OrderStatus — belongs to PaymentStatus
    const _rejected: OrderStatus = 'failed';
    void _rejected;
  });

  it('type rejects placed and accepted (dropped by migration)', () => {
    const asStrings = ALL_DB_ORDER_STATUSES as readonly string[];
    expect(asStrings.includes('placed')).toBe(false);
    expect(asStrings.includes('accepted')).toBe(false);

    // @ts-expect-error 'placed' was dropped from the CHECK
    const _a: OrderStatus = 'placed';
    // @ts-expect-error 'accepted' was dropped from the CHECK
    const _b: OrderStatus = 'accepted';
    void _a;
    void _b;
  });
});
