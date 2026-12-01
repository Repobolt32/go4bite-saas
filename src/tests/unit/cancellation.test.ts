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
  it('stage 2 refunds full total when fee is 0 (no delivery fee kept)', () => {
    const r = computeCancellationRefund({ ...exclusiveBase, stage: 2 });
    expect(r.refundAmount).toBe(250);
    expect(r.keptDeliveryFee).toBe(0);
    expect(r.foodGst).toBe(10);
    expect(r.cancellationFee).toBe(0);
  });
  it('stage 3 keeps delivery fee and food GST (exclusive)', () => {
    const r = computeCancellationRefund({ ...exclusiveBase, stage: 3 });
    expect(r.refundAmount).toBe(200);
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
  it('stage 3 keeps delivery fee and food GST (inclusive)', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 3 }).refundAmount).toBe(190.48);
  });
  it('explicit taxMode inclusive matches default', () => {
    expect(computeCancellationRefund({ ...legacyBase, stage: 3, taxMode: 'inclusive' }).refundAmount).toBe(190.48);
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
    expect(refund(3)).toBe(95.24);
  });

  it('stage 2 keeps nothing; stage 3 keeps the delivery fee and food GST', () => {
    const base = { itemsSubtotal: 100, discountAmount: 0, deliveryFee: 30, totalAmount: 130, taxEnabled: true, gstRate: 5 };
    const s2 = computeCancellationRefund({ ...base, stage: 2 });
    expect(s2.keptDeliveryFee).toBe(0);
    expect(s2.refundAmount).toBe(130);
    const s3 = computeCancellationRefund({ ...base, stage: 3 });
    expect(s3.keptDeliveryFee).toBe(30);
    expect(s3.foodGst).toBe(4.76);
    expect(s3.refundAmount).toBe(95.24);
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
    expect(s3).toMatchObject({ refundAmount: 160.48, keptDeliveryFee: 40, cancellationFee: 30 });
  });
});
