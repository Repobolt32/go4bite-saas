function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

function computeBillMath({ itemsSubtotal, discountAmount, deliveryFee, totalAmount, taxEnabled, gstRate }) {
  const subtotal = round2(itemsSubtotal);
  const discount = round2(discountAmount || 0);
  const delivery = round2(deliveryFee || 0);
  const taxable = round2(subtotal - discount);
  const rate = Number(gstRate) > 0 ? Number(gstRate) : 5;

  if (!taxEnabled) {
    const total = round2(taxable + delivery);
    const roundOff = totalAmount == null ? 0 : round2(round2(totalAmount) - total);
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
  const roundOff = totalAmount == null ? 0 : round2(round2(totalAmount) - total);
  return { taxable, base, cgst, sgst, taxTotal, total, roundOff };
}

module.exports = { computeBillMath, round2 };
