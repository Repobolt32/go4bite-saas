import { describe, expect, it } from 'vitest';
import { resolveRefundAmountPaise } from '@/lib/refundAmount';

describe('resolveRefundAmountPaise', () => {
  // F1: null/undefined = "not recorded" → legacy full-residual path
  it('refunds the full residual when no cancellation amount is recorded (null)', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: null, paymentAmountPaise: 24000 })).toBe(24000);
  });

  it('refunds the full residual when no cancellation amount is recorded (undefined)', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: undefined, paymentAmountPaise: 24000 })).toBe(24000);
  });

  // F1: stored 0 = explicit zero entitlement → refund nothing (was a ship-blocker bug)
  it('refunds ZERO when the stored cancellation amount is exactly 0 (zero-entitlement order)', () => {
    // e.g. 99% discount on low subtotal — food cost is fully wiped, delivery fee is non-refundable
    expect(resolveRefundAmountPaise({ storedRefundRupees: 0, paymentAmountPaise: 5000, alreadyRefundedPaise: 0 })).toBe(0);
  });

  it('refunds ZERO for zero-entitlement even when payment is large', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: 0, paymentAmountPaise: 50000, alreadyRefundedPaise: 0 })).toBe(0);
  });

  it('refunds the recorded partial amount', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: 190.48, paymentAmountPaise: 24000 })).toBe(19048);
  });

  it('clamps the recorded amount to the captured residual', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: 500, paymentAmountPaise: 24000 })).toBe(24000);
  });

  it('subtracts amounts the provider already refunded from the entitlement', () => {
    expect(
      resolveRefundAmountPaise({
        storedRefundRupees: 190.48,
        paymentAmountPaise: 24000,
        alreadyRefundedPaise: 4000,
      }),
    ).toBe(15048);
  });

  it('never returns a negative or non-finite amount', () => {
    expect(
      resolveRefundAmountPaise({
        storedRefundRupees: 190.48,
        paymentAmountPaise: 24000,
        alreadyRefundedPaise: 24000,
      }),
    ).toBe(0);
    expect(resolveRefundAmountPaise({ storedRefundRupees: 190.48, paymentAmountPaise: NaN })).toBe(0);
  });

  it('treats negative stored amounts as zero (guard against bad data)', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: -50, paymentAmountPaise: 24000 })).toBe(0);
  });

  // Hardening backlog (bug report): malformed-input edge cases.
  it('treats NaN stored amounts as zero (guard against bad data)', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: NaN, paymentAmountPaise: 24000 })).toBe(0);
  });

  it('returns 0 for zero, negative, or non-finite captured amounts', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: null, paymentAmountPaise: 0 })).toBe(0);
    expect(resolveRefundAmountPaise({ storedRefundRupees: null, paymentAmountPaise: -24000 })).toBe(0);
    expect(resolveRefundAmountPaise({ storedRefundRupees: null, paymentAmountPaise: Infinity })).toBe(0);
  });

  it('returns 0 when alreadyRefundedPaise is non-finite', () => {
    expect(
      resolveRefundAmountPaise({ storedRefundRupees: null, paymentAmountPaise: 24000, alreadyRefundedPaise: NaN }),
    ).toBe(0);
    expect(
      resolveRefundAmountPaise({ storedRefundRupees: null, paymentAmountPaise: 24000, alreadyRefundedPaise: Infinity }),
    ).toBe(0);
  });

  it('returns 0 for over-refund data (already refunded exceeds the captured amount)', () => {
    expect(
      resolveRefundAmountPaise({ storedRefundRupees: null, paymentAmountPaise: 24000, alreadyRefundedPaise: 30000 }),
    ).toBe(0);
  });

  it('returns 0 for explicit zero entitlement even with a prior partial refund', () => {
    expect(
      resolveRefundAmountPaise({ storedRefundRupees: 0, paymentAmountPaise: 24000, alreadyRefundedPaise: 4000 }),
    ).toBe(0);
  });

  it('rounds sub-paise stored amounts to the paise boundary', () => {
    expect(resolveRefundAmountPaise({ storedRefundRupees: 0.01, paymentAmountPaise: 100 })).toBe(1);
  });
});

describe('S1-07: the gateway fee is never netted from the customer refund', () => {
  it('executes a stored stage-3 entitlement as-is instead of subtracting a provider fee', () => {
    expect(
      resolveRefundAmountPaise({ storedRefundRupees: 635, paymentAmountPaise: 63500 }),
    ).toBe(63500);
  });

  it('executes a stored partial refund as-is', () => {
    expect(
      resolveRefundAmountPaise({ storedRefundRupees: 190.48, paymentAmountPaise: 24000 }),
    ).toBe(19048);
  });
});
