import { describe, it, expect } from 'vitest';
import { resolveCancelStage, computeCancellationRefund } from '@/lib/cancellation';

describe('resolveCancelStage', () => {
  const now = Date.parse('2026-10-18T10:00:00Z');
  it('stage 0 inside the free window', () => {
    expect(resolveCancelStage({ orderStatus: 'confirmed', riderId: null, createdAt: '2026-10-18T09:59:45Z' }, now)).toBe(0);
  });
  it('stage 1 after the window, no rider', () => {
    expect(resolveCancelStage({ orderStatus: 'preparing', riderId: null, createdAt: '2026-10-18T09:00:00Z' }, now)).toBe(1);
  });
  it('stage 2 rider assigned pre-pickup', () => {
    expect(resolveCancelStage({ orderStatus: 'ready', riderId: 'r1', createdAt: '2026-10-18T09:00:00Z' }, now)).toBe(2);
  });
  it('stage 3 picked up', () => {
    expect(resolveCancelStage({ orderStatus: 'out_for_delivery', riderId: 'r1', createdAt: '2026-10-18T09:00:00Z' }, now)).toBe(3);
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
  it('stage 2 refunds food incl GST (taxable + taxTotal)', () => {
    const r = computeCancellationRefund({ ...exclusiveBase, stage: 2 });
    expect(r.refundAmount).toBe(210);
    expect(r.keptDeliveryFee).toBe(40);
    expect(r.foodGst).toBe(10);
  });
  it('stage 3 refunds food excl GST (taxable)', () => {
    const r = computeCancellationRefund({ ...exclusiveBase, stage: 3 });
    expect(r.refundAmount).toBe(200);
    expect(r.keptDeliveryFee).toBe(40);
    expect(r.foodGst).toBe(10);
  });
  it('tax disabled: zero tax in exclusive mode', () => {
    const base = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 240, taxEnabled: false, gstRate: 5, taxMode: 'exclusive' as const };
    expect(computeCancellationRefund({ ...base, stage: 2 }).refundAmount).toBe(200);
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
  it('stage 2 refunds food incl embedded GST = taxable = 200', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 2 }).refundAmount).toBe(200);
  });
  it('stage 3 refunds food excl GST = 190.48 (inclusive extract)', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 3 }).refundAmount).toBeCloseTo(190.48, 2);
  });
  it('explicit taxMode inclusive matches default', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 3, taxMode: 'inclusive' }).refundAmount).toBeCloseTo(190.48, 2);
  });
  it('tax disabled: zero tax in inclusive mode', () => {
    const base = { itemsSubtotal: 200, discountAmount: 0, deliveryFee: 40, totalAmount: 240, taxEnabled: false, gstRate: 5 };
    expect(computeCancellationRefund({ ...base, stage: 2 }).refundAmount).toBe(200);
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
    expect(refund(2)).toBe(100);
    expect(refund(3)).toBeCloseTo(95.24, 2);
  });

  it('stages 2-3 keep the delivery fee and refund less than the total', () => {
    const base = { itemsSubtotal: 100, discountAmount: 0, deliveryFee: 30, totalAmount: 130, taxEnabled: true, gstRate: 5 };
    for (const stage of [2, 3] as const) {
      const r = computeCancellationRefund({ ...base, stage });
      expect(r.keptDeliveryFee).toBe(30);
      expect(r.refundAmount).toBeLessThan(base.totalAmount);
    }
  });
});
