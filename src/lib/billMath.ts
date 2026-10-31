export interface BillMathInput {
  itemsSubtotal: number;
  discountAmount?: number;
  deliveryFee?: number;
  totalAmount?: number | null;
  taxEnabled: boolean;
  gstRate?: number;
}

export interface BillMath {
  taxable: number;
  base: number;
  cgst: number;
  sgst: number;
  taxTotal: number;
  total: number;
  roundOff: number;
}

export function round2(n: number): number {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

/**
 * Canonical rupee→paise conversion (VC-3.5). Money must have a single rounding
 * path: deriving paise from the same half-up value that `round2`/`NUMERIC(10,2)`
 * use. The raw `Math.round(rupees * 100)` truncates half-paise amounts because
 * the binary product lands just below the half (e.g. 1.005 * 100 = 100.4999…),
 * which desyncs the charged amount from the DB/webhook expectation.
 */
export function toPaise(rupees: number): number {
  const n = Number(rupees);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(round2(n) * 100);
}

/** Exact rupee value for an integer paise amount (paise/100, normalised to 2dp). */
export function fromPaise(paise: number): number {
  const p = Number(paise);
  if (!Number.isFinite(p)) return NaN;
  return Math.round(p) / 100;
}

export function computeBillMath(input: BillMathInput): BillMath {
  const subtotal = round2(input.itemsSubtotal);
  const discount = round2(input.discountAmount ?? 0);
  const delivery = round2(input.deliveryFee ?? 0);
  const taxable = round2(subtotal - discount);
  const rate = Number(input.gstRate) > 0 ? Number(input.gstRate) : 5;

  if (!input.taxEnabled) {
    const total = round2(taxable + delivery);
    const roundOff = input.totalAmount == null ? 0 : round2(round2(input.totalAmount) - total);
    return {
      taxable,
      base: taxable,
      cgst: 0,
      sgst: 0,
      taxTotal: 0,
      total,
      roundOff,
    };
  }

  const taxTotal = round2((taxable * rate) / 100);
  const cgst = round2(taxTotal / 2);
  const sgst = round2(taxTotal - cgst);
  const base = taxable;
  const total = round2(base + taxTotal + delivery);
  const roundOff = input.totalAmount == null ? 0 : round2(round2(input.totalAmount) - total);
  return { taxable, base, cgst, sgst, taxTotal, total, roundOff };
}
