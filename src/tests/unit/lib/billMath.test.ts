import { describe, it, expect } from 'vitest';
import { computeBillMath, round2, toPaise, fromPaise, type BillMathInput } from '@/lib/billMath';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const cjsBillMath = require('../../../../electron/printer/billMath.js');

describe('billMath (TS port)', () => {
  it('479 @ 5% with ₹20 delivery: exclusive GST 23.95', () => {
    const m = computeBillMath({
      itemsSubtotal: 479,
      discountAmount: 0,
      deliveryFee: 20,
      totalAmount: 522.95,
      taxEnabled: true,
      gstRate: 5,
    });
    expect(m.taxable).toBe(479);
    expect(m.base).toBe(479);
    expect(m.taxTotal).toBe(23.95);
    expect(m.cgst).toBe(11.98);
    expect(m.sgst).toBe(11.97);
    expect(m.total).toBe(522.95);
    expect(m.roundOff).toBe(0);
    expect(round2(m.cgst + m.sgst)).toBe(m.taxTotal);
    expect(m.total).toBe(round2(m.base + m.taxTotal + 20));
  });

  it('applies discount before tax: 399 - 49 = 350 @ 5% => tax 17.50', () => {
    const m = computeBillMath({
      itemsSubtotal: 399,
      discountAmount: 49,
      deliveryFee: 20,
      totalAmount: 387.5,
      taxEnabled: true,
      gstRate: 5,
    });
    expect(m.taxable).toBe(350);
    expect(m.base).toBe(350);
    expect(m.taxTotal).toBe(17.5);
    expect(m.cgst).toBe(8.75);
    expect(m.sgst).toBe(8.75);
    expect(m.total).toBe(387.5);
    expect(m.roundOff).toBe(0);
  });

  it('returns zero tax and total = taxable + delivery when disabled', () => {
    const m = computeBillMath({
      itemsSubtotal: 479,
      discountAmount: 0,
      deliveryFee: 20,
      totalAmount: 499,
      taxEnabled: false,
    });
    expect(m.taxable).toBe(479);
    expect(m.base).toBe(479);
    expect(m.cgst).toBe(0);
    expect(m.sgst).toBe(0);
    expect(m.taxTotal).toBe(0);
    expect(m.total).toBe(499);
    expect(m.roundOff).toBe(0);
  });

  it('112 @ 12% exclusive => tax 13.44 total 125.44', () => {
    const m = computeBillMath({
      itemsSubtotal: 112,
      discountAmount: 0,
      deliveryFee: 0,
      totalAmount: 125.44,
      taxEnabled: true,
      gstRate: 12,
    });
    expect(m.taxable).toBe(112);
    expect(m.base).toBe(112);
    expect(m.taxTotal).toBe(13.44);
    expect(m.cgst).toBe(6.72);
    expect(m.sgst).toBe(6.72);
    expect(m.total).toBe(125.44);
    expect(m.roundOff).toBe(0);
  });

  it('320 @ 5% + 45 delivery => tax 16 total 381', () => {
    const m = computeBillMath({
      itemsSubtotal: 320,
      discountAmount: 0,
      deliveryFee: 45,
      totalAmount: 381,
      taxEnabled: true,
      gstRate: 5,
    });
    expect(m.taxable).toBe(320);
    expect(m.base).toBe(320);
    expect(m.taxTotal).toBe(16);
    expect(m.cgst).toBe(8);
    expect(m.sgst).toBe(8);
    expect(m.total).toBe(381);
    expect(m.roundOff).toBe(0);
  });

  it('totalAmount omitted => roundOff 0 and total present', () => {
    const m = computeBillMath({
      itemsSubtotal: 320,
      discountAmount: 0,
      deliveryFee: 45,
      taxEnabled: true,
      gstRate: 5,
    });
    expect(m.total).toBe(381);
    expect(m.roundOff).toBe(0);
    expect(m.taxTotal).toBe(16);
  });

  it('roundOff reflects totalAmount - total', () => {
    const m = computeBillMath({
      itemsSubtotal: 100,
      discountAmount: 0,
      deliveryFee: 0,
      totalAmount: 105.5,
      taxEnabled: true,
      gstRate: 5,
    });
    expect(m.total).toBe(105);
    expect(m.roundOff).toBe(0.5);
  });

  it('matches electron/printer/billMath.js byte-for-byte across all vectors (VC-2)', () => {
    const vectors: BillMathInput[] = [
      { itemsSubtotal: 479, discountAmount: 0, deliveryFee: 20, totalAmount: 522.95, taxEnabled: true, gstRate: 5 },
      { itemsSubtotal: 399, discountAmount: 49, deliveryFee: 20, totalAmount: 387.5, taxEnabled: true, gstRate: 5 },
      { itemsSubtotal: 479, discountAmount: 0, deliveryFee: 20, totalAmount: 499, taxEnabled: false, gstRate: 5 },
      { itemsSubtotal: 112, discountAmount: 0, deliveryFee: 0, totalAmount: 125.44, taxEnabled: true, gstRate: 12 },
      { itemsSubtotal: 320, discountAmount: 0, deliveryFee: 45, totalAmount: 381, taxEnabled: true, gstRate: 5 },
      { itemsSubtotal: 320, discountAmount: 0, deliveryFee: 45, taxEnabled: true, gstRate: 5 },
    ];

    for (const v of vectors) {
      const tsResult = computeBillMath(v);
      const cjsResult = cjsBillMath.computeBillMath(v);
      expect(tsResult).toEqual(cjsResult);
      if (v.taxEnabled) {
        expect(round2(tsResult.cgst + tsResult.sgst)).toBe(tsResult.taxTotal);
        expect(tsResult.total).toBe(round2(tsResult.base + tsResult.taxTotal + round2(v.deliveryFee ?? 0)));
      } else {
        expect(tsResult.total).toBe(round2(tsResult.taxable + round2(v.deliveryFee ?? 0)));
      }
    }
  });

  it('toPaise/fromPaise remain canonical', () => {
    expect(round2(1.005)).toBe(1.01);
    expect(toPaise(1.005)).toBe(101);
    expect(fromPaise(101)).toBe(1.01);
    for (const v of [100.005, 99.995, 1.005, 0.005, 2.155, 250.5, 0.1 + 0.2]) {
      expect(fromPaise(toPaise(v))).toBe(round2(v));
    }
  });
});
