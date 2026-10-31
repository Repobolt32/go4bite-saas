import { describe, it, expect } from 'vitest';
import type { PaymentStatus } from '@/types/payment';

// The DB column holds the full refund lifecycle (webhook, auto-cancel cron, refund flow).
// Exhaustiveness: any switch/mapping over PaymentStatus must cover every state.
const ALL_DB_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'pending',
  'paid',
  'failed',
  'requires_refund',
  'refund_processing',
  'refunded',
];

// Compile-time exhaustiveness guard: if PaymentStatus omits a DB state,
// this Record has missing keys and tsc fails.
type ExhaustiveMap = Record<PaymentStatus, true>;
const exhaustive: ExhaustiveMap = {
  pending: true,
  paid: true,
  failed: true,
  requires_refund: true,
  refund_processing: true,
  refunded: true,
};

describe('PaymentStatus type domain', () => {
  it('covers every DB payment status including the refund lifecycle', () => {
    expect(ALL_DB_PAYMENT_STATUSES.length).toBe(6);
    expect(new Set(ALL_DB_PAYMENT_STATUSES).size).toBe(ALL_DB_PAYMENT_STATUSES.length);
  });

  it('is exhaustive at compile time (Record<PaymentStatus, true> fully populated)', () => {
    for (const status of ALL_DB_PAYMENT_STATUSES) {
      expect(exhaustive[status]).toBe(true);
    }
  });
});
