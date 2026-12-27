import { describe, it, expect } from 'vitest';
import {
  cancellationPolicyCopy,
  computeCancellationFee,
  computeCancellationRefund,
  computeOrderCancellation,
  normalizeCancellationPolicy,
  resolveCancelStage,
  DEFAULT_CANCELLATION_POLICY,
} from '@/lib/cancellation';

describe('resolveCancelStage', () => {
  it('stage 0 while the order has never been accepted', () => {
    expect(resolveCancelStage({ orderStatus: 'confirmed', riderId: null, acceptedAt: null })).toBe(0);
  });
  it('stage 0 stays 0 no matter how old the order is before Accept', () => {
    expect(resolveCancelStage({ orderStatus: 'preparing', riderId: null, acceptedAt: null })).toBe(0);
  });
  it('stage 1 once the server recorded acceptance, no rider', () => {
    expect(resolveCancelStage({ orderStatus: 'preparing', riderId: null, acceptedAt: '2026-10-18T09:00:00Z' })).toBe(1);
  });
  it('stage 2 rider assigned pre-pickup', () => {
    expect(resolveCancelStage({ orderStatus: 'ready', riderId: 'r1', acceptedAt: '2026-10-18T09:00:00Z' })).toBe(2);
  });
  it('stage 3 picked up', () => {
    expect(resolveCancelStage({ orderStatus: 'out_for_delivery', riderId: 'r1', acceptedAt: '2026-10-18T09:00:00Z' })).toBe(3);
  });
});

describe('computeCancellationRefund exclusive', () => {
  const exclusiveBase = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 250, taxEnabled: true, gstRate: 5, taxMode: 'exclusive' as const };
  it('stage 0 refunds full total', () => {
    expect(computeCancellationRefund({ ...exclusiveBase, stage: 0 }).refundAmount).toBe(250);
  });
  it('stage 1 subtracts the fee', () => {
    expect(computeCancellationRefund({ ...exclusiveBase, stage: 1, fee: 30 }).refundAmount).toBe(220);
  });
  it('stage 2 refunds full total when fee is 0 (no delivery fee kept)', () => {
    const r = computeCancellationRefund({ ...exclusiveBase, stage: 2 });
    expect(r.refundAmount).toBe(250);
    expect(r.keptDeliveryFee).toBe(0);
    expect(r.foodGst).toBe(10);
    expect(r.cancellationFee).toBe(0);
  });
  it('stage 3 keeps the delivery fee and never subtracts food GST (exclusive)', () => {
    const r = computeCancellationRefund({ ...exclusiveBase, stage: 3 });
    // paid 250 - delivery 40; the ₹10 food GST is part of the refund, not a deduction.
    expect(r.refundAmount).toBe(210);
    expect(r.keptDeliveryFee).toBe(40);
    expect(r.foodGst).toBe(10);
    expect(r.cancellationFee).toBe(0);
  });
  it('tax disabled: zero tax in exclusive mode', () => {
    const base = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 240, taxEnabled: false, gstRate: 5, taxMode: 'exclusive' as const };
    expect(computeCancellationRefund({ ...base, stage: 2 }).refundAmount).toBe(240);
    expect(computeCancellationRefund({ ...base, stage: 3 }).refundAmount).toBe(200);
    expect(computeCancellationRefund({ ...base, stage: 2 }).foodGst).toBe(0);
  });
});

describe('computeCancellationRefund legacy inclusive', () => {
  const legacyBase = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 240, taxEnabled: true, gstRate: 5 };
  it('stage 0 refunds everything (inclusive default)', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 0 }).refundAmount).toBe(240);
  });
  it('stage 1 subtracts the fee', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 1, fee: 30 }).refundAmount).toBe(210);
  });
  it('stage 2 refunds full total when fee is 0 (inclusive)', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 2 }).refundAmount).toBe(240);
  });
  it('stage 3 keeps the delivery fee and never subtracts food GST (inclusive)', () => {
    // paid 240 - delivery 40; GST is embedded in the total and is refunded.
    expect(computeCancellationRefund({ ...legacyBase, stage: 3 }).refundAmount).toBe(200);
  });
  it('explicit taxMode inclusive matches default', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 3, taxMode: 'inclusive' }).refundAmount).toBe(200);
  });
  it('tax disabled: zero tax in inclusive mode', () => {
    const base = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 240, taxEnabled: false, gstRate: 5 };
    expect(computeCancellationRefund({ ...base, stage: 2 }).refundAmount).toBe(240);
    expect(computeCancellationRefund({ ...base, stage: 3 }).refundAmount).toBe(200);
    expect(computeCancellationRefund({ ...base, stage: 2 }).foodGst).toBe(0);
  });
});

describe('cancellation refund matrix (locked)', () => {
  it('matches the SPEC table across stages (inclusive default)', () => {
    const base = { itemsSubtotal: 100, discountAmount: 0, deliveryFee: 30, totalAmount: 130, taxEnabled: true, gstRate: 5 };
    const refund = (stage: 0 | 1 | 2 | 3, fee = 0) => computeCancellationRefund({ ...base, stage, fee }).refundAmount;
    expect(refund(0)).toBe(130);
    expect(refund(1, 20)).toBe(110);
    expect(refund(2)).toBe(130);
    expect(refund(3)).toBe(100);
  });

  it('stage 2 keeps nothing; stage 3 keeps only the delivery fee (never food GST)', () => {
    const base = { itemsSubtotal: 100, discountAmount: 0, deliveryFee: 30, totalAmount: 130, taxEnabled: true, gstRate: 5 };
    const s2 = computeCancellationRefund({ ...base, stage: 2 });
    expect(s2.keptDeliveryFee).toBe(0);
    expect(s2.refundAmount).toBe(130);
    const s3 = computeCancellationRefund({ ...base, stage: 3 });
    expect(s3.keptDeliveryFee).toBe(30);
    expect(s3.foodGst).toBe(4.76);
    // paid 130 - delivery 30 = 100; the ₹4.76 GST is refunded, not subtracted.
    expect(s3.refundAmount).toBe(100);
  });

  it('retains the configured flat fee at stages 1-3 and reports it', () => {
    const base = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 240, taxEnabled: true, gstRate: 5 };
    const s0 = computeCancellationRefund({ ...base, stage: 0, fee: 30 });
    expect(s0).toMatchObject({ refundAmount: 240, keptDeliveryFee: 0, cancellationFee: 0 });
    const s1 = computeCancellationRefund({ ...base, stage: 1, fee: 30 });
    expect(s1).toMatchObject({ refundAmount: 210, keptDeliveryFee: 0, cancellationFee: 30 });
    const s2 = computeCancellationRefund({ ...base, stage: 2, fee: 30 });
    expect(s2).toMatchObject({ refundAmount: 210, keptDeliveryFee: 0, cancellationFee: 30 });
    const s3 = computeCancellationRefund({ ...base, stage: 3, fee: 30 });
    expect(s3).toMatchObject({ refundAmount: 170, keptDeliveryFee: 40, cancellationFee: 30 });
  });
});

describe('S2-06 stage-3 refund: paid - fee - delivery, no food-GST subtraction', () => {
  it.each([
    ['inclusive', 545, 45, 23.81],
    ['exclusive', 570, 45, 25],
  ] as const)(
    'the %s tax mode refunds exactly paid - fee - delivery',
    (taxMode, totalAmount, deliveryFee, foodGst) => {
      const r = computeCancellationRefund({
        stage: 3,
        itemsSubtotal: 500,
        discountAmount: 0,
        deliveryFee,
        totalAmount,
        taxEnabled: true,
        gstRate: 5,
        taxMode,
        policy: { type: 'flat', value: 30 },
        cancelledBy: 'customer',
      });
      expect(r.foodGst).toBe(foodGst);
      expect(r.cancellationFee).toBe(30);
      expect(r.keptDeliveryFee).toBe(deliveryFee);
      expect(r.refundAmount).toBe(totalAmount - 30 - deliveryFee);
    },
  );

  it('preview and applied refund are the same computation', () => {
    const input = {
      stage: 3 as const,
      itemsSubtotal: 310,
      discountAmount: 10,
      deliveryFee: 40,
      totalAmount: 355,
      taxEnabled: true,
      gstRate: 5,
      taxMode: 'inclusive' as const,
      policy: { type: 'percentage' as const, value: 40 },
      cancelledBy: 'customer' as const,
    };
    const preview = computeCancellationRefund(input);
    const applied = computeOrderCancellation({
      orderStatus: 'out_for_delivery',
      riderId: 'rider-1',
      acceptedAt: '2026-12-11T09:00:00Z',
      items: [{ price: 310, quantity: 1 }],
      discountAmount: 10,
      deliveryFee: 40,
      totalAmount: 355,
      taxEnabled: true,
      gstRate: 5,
      taxMode: 'inclusive',
      policy: { type: 'percentage', value: 40 },
      cancelledBy: 'customer',
    });
    expect(applied.stage).toBe(3);
    expect(applied.refundAmount).toBe(preview.refundAmount);
    expect(applied.cancellationFee).toBe(preview.cancellationFee);
  });
});

describe('S1-05 cancellation policy', () => {
  it('fails open to percentage 40 on a missing or invalid policy', () => {
    expect(normalizeCancellationPolicy(undefined)).toEqual(DEFAULT_CANCELLATION_POLICY);
    expect(normalizeCancellationPolicy(null)).toEqual(DEFAULT_CANCELLATION_POLICY);
    expect(normalizeCancellationPolicy({ type: 'bogus', value: 25 })).toEqual(
      DEFAULT_CANCELLATION_POLICY,
    );
    expect(normalizeCancellationPolicy({ type: 'flat', value: -1 })).toEqual(
      DEFAULT_CANCELLATION_POLICY,
    );
    expect(normalizeCancellationPolicy({ type: 'percentage', value: 'bad' })).toEqual(
      DEFAULT_CANCELLATION_POLICY,
    );
  });

  it('fails open to percentage 40 when the stored fee value is NULL or blank', () => {
    // Number(null) === 0, so a nullable column must be rejected explicitly —
    // otherwise a NULL row silently undercharges to 0 instead of the default.
    expect(normalizeCancellationPolicy({ type: 'percentage', value: null })).toEqual(
      DEFAULT_CANCELLATION_POLICY,
    );
    expect(normalizeCancellationPolicy({ type: 'flat', value: null })).toEqual(
      DEFAULT_CANCELLATION_POLICY,
    );
    expect(normalizeCancellationPolicy({ type: 'flat', value: '' })).toEqual(
      DEFAULT_CANCELLATION_POLICY,
    );
    expect(normalizeCancellationPolicy({ type: 'flat', value: '   ' })).toEqual(
      DEFAULT_CANCELLATION_POLICY,
    );
  });

  it('default policy charges 40% of the discounted food subtotal (ex-GST)', () => {
    // Food 200 - discount 20 = 180; 40% = 72.
    const fee = computeCancellationFee({
      policy: DEFAULT_CANCELLATION_POLICY,
      stage: 1,
      itemsSubtotal: 200,
      discountAmount: 20,
      totalAmount: 230,
    });
    expect(fee).toBe(72);
  });

  it('applies the percentage to the discounted food subtotal and caps at it, never delivery/total', () => {
    // 100% of discounted food 150 = 150, even though the order total is 230.
    const fee = computeCancellationFee({
      policy: { type: 'percentage', value: 100 },
      stage: 1,
      itemsSubtotal: 200,
      discountAmount: 50,
      totalAmount: 230,
    });
    expect(fee).toBe(150);
  });

  it('caps an over-100 percentage at the food subtotal', () => {
    const fee = computeCancellationFee({
      policy: { type: 'percentage', value: 150 },
      stage: 2,
      itemsSubtotal: 200,
      discountAmount: 0,
      totalAmount: 240,
    });
    expect(fee).toBe(200);
  });

  it('caps a flat fee at the order total', () => {
    const fee = computeCancellationFee({
      policy: { type: 'flat', value: 500 },
      stage: 1,
      itemsSubtotal: 200,
      discountAmount: 0,
      totalAmount: 240,
    });
    expect(fee).toBe(240);
  });

  it('never charges at stage 0', () => {
    const base = {
      itemsSubtotal: 200,
      discountAmount: 0,
      deliveryFee: 40,
      totalAmount: 240,
      taxEnabled: true,
      gstRate: 5,
    };
    expect(
      computeCancellationFee({
        policy: { type: 'percentage', value: 100 },
        stage: 0,
        itemsSubtotal: 200,
        discountAmount: 0,
        totalAmount: 240,
      }),
    ).toBe(0);
    expect(
      computeCancellationRefund({
        ...base,
        stage: 0,
        policy: { type: 'percentage', value: 100 },
        cancelledBy: 'customer',
      }),
    ).toMatchObject({ refundAmount: 240, cancellationFee: 0 });
  });

  it('applies the percentage to the ex-GST food value for tax-inclusive orders', () => {
    // Food 500 includes 5% GST (GST = 23.81), so the ex-GST food value is
    // 476.19; 40% = 190.48. The delivery fee (45) is never in the base.
    const refund = computeCancellationRefund({
      stage: 2,
      itemsSubtotal: 500,
      discountAmount: 0,
      deliveryFee: 45,
      totalAmount: 545,
      taxEnabled: true,
      gstRate: 5,
      taxMode: 'inclusive',
      policy: { type: 'percentage', value: 40 },
      cancelledBy: 'customer',
    });
    expect(refund).toMatchObject({
      cancellationFee: 190.48,
      refundAmount: 354.52,
      foodGst: 23.81,
    });
  });

  it('does not subtract GST when the order stores tax exclusively', () => {
    // Exclusive item prices are already ex-GST, so the whole food subtotal is
    // the base: 40% of 500 = 200, never 40% of (500 - 25).
    const refund = computeCancellationRefund({
      stage: 2,
      itemsSubtotal: 500,
      discountAmount: 0,
      deliveryFee: 45,
      totalAmount: 570,
      taxEnabled: true,
      gstRate: 5,
      taxMode: 'exclusive',
      policy: { type: 'percentage', value: 40 },
      cancelledBy: 'customer',
    });
    expect(refund).toMatchObject({ cancellationFee: 200, refundAmount: 370 });
  });

  it('charges the policy fee only when the actor is the customer', () => {
    const base = {
      stage: 1 as const,
      itemsSubtotal: 200,
      discountAmount: 0,
      deliveryFee: 40,
      totalAmount: 240,
      taxEnabled: false,
      policy: { type: 'percentage' as const, value: 40 },
    };
    const customer = computeCancellationRefund({ ...base, cancelledBy: 'customer' });
    expect(customer).toMatchObject({ cancellationFee: 80, refundAmount: 160 });

    const actors = ['owner', 'admin', 'auto'] as const;
    for (const cancelledBy of actors) {
      const other = computeCancellationRefund({ ...base, cancelledBy });
      expect(other).toMatchObject({ cancellationFee: 0, refundAmount: 240 });
    }
  });

  it('computeOrderCancellation returns the same fee it deducts', () => {
    const result = computeOrderCancellation({
      orderStatus: 'preparing',
      riderId: null,
      acceptedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      items: [{ price: 200, quantity: 1 }],
      discountAmount: 20,
      deliveryFee: 40,
      totalAmount: 230,
      taxEnabled: false,
      policy: { type: 'percentage', value: 40 },
      cancelledBy: 'customer',
    });
    expect(result.stage).toBe(1);
    expect(result.cancellationFee).toBe(72);
    expect(result.refundAmount).toBe(158);
  });

  it('S1-09 actor matrix: only a customer cancel after Accept pays the policy fee', () => {
    const input = {
      orderStatus: 'preparing',
      riderId: null,
      acceptedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
      items: [{ price: 200, quantity: 1 }],
      discountAmount: 0,
      deliveryFee: 40,
      totalAmount: 240,
      taxEnabled: false,
      policy: { type: 'percentage' as const, value: 40 },
    };

    expect(computeOrderCancellation({ ...input, cancelledBy: 'customer' })).toMatchObject({
      stage: 1,
      cancellationFee: 80,
      refundAmount: 160,
    });

    for (const cancelledBy of ['owner', 'admin', 'auto'] as const) {
      expect(computeOrderCancellation({ ...input, cancelledBy })).toMatchObject({
        stage: 1,
        cancellationFee: 0,
        refundAmount: 240,
      });
    }
  });
});

describe('cancellationPolicyCopy', () => {
  it('renders tenant percentage fee and server free window without hardcoded 30s', () => {
    const copy = cancellationPolicyCopy({
      freeWindowSeconds: 45,
      feeType: 'percentage',
      feeValue: 40,
    });
    expect(copy).toContain('45 seconds');
    expect(copy).not.toContain('30');
    expect(copy).toContain('40%');
    expect(copy.toLowerCase()).toContain('delivery fee');
    expect(copy.toLowerCase()).toContain('out for delivery');
    expect(copy.toLowerCase()).not.toContain('rider is assigned');
    expect(copy.toLowerCase()).toContain('owner');
    expect(copy.toLowerCase()).toContain('admin');
    expect(copy.toLowerCase()).not.toContain('unreachable');
  });

  it('renders flat rupee fee accurately', () => {
    const copy = cancellationPolicyCopy({
      freeWindowSeconds: 30,
      feeType: 'flat',
      feeValue: 50,
    });
    expect(copy).toContain('30 seconds');
    expect(copy).toContain('₹50');
    expect(copy.toLowerCase()).toContain('delivery fee');
  });

  it('states no cancellation fee when feeValue is 0 while noting delivery fee retention', () => {
    const copy = cancellationPolicyCopy({
      freeWindowSeconds: 20,
      feeType: 'flat',
      feeValue: 0,
    });
    expect(copy).toContain('20 seconds');
    expect(copy.toLowerCase()).toContain('no cancellation fee');
    expect(copy.toLowerCase()).toContain('delivery fee');
    expect(copy.toLowerCase()).toContain('out for delivery');
    expect(copy.toLowerCase()).not.toContain('rider is assigned');
    expect(copy).not.toContain('₹0');
    expect(copy).not.toContain('0%');
  });

  it('omits seconds claim when freeWindowSeconds is 0 or negative', () => {
    for (const freeWindowSeconds of [0, -10]) {
      const copy = cancellationPolicyCopy({
        freeWindowSeconds,
        feeType: 'percentage',
        feeValue: 25,
      });
      expect(copy.toLowerCase()).not.toContain('seconds');
      expect(copy.toLowerCase()).toContain('before the restaurant accepts');
      expect(copy).toContain('25%');
    }
  });

  it('produces distinct copy for two tenants with different fee settings', () => {
    const tenantACopy = cancellationPolicyCopy({
      freeWindowSeconds: 30,
      feeType: 'flat',
      feeValue: 60,
    });
    const tenantBCopy = cancellationPolicyCopy({
      freeWindowSeconds: 30,
      feeType: 'percentage',
      feeValue: 15,
    });
    expect(tenantACopy).not.toBe(tenantBCopy);
    expect(tenantACopy).toContain('₹60');
    expect(tenantBCopy).toContain('15%');
  });
});
