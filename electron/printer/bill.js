const { formatDateTime, money, row } = require('./format');
const { computeBillMath } = require('./billMath');

function itemLine(item, width = 48) {
  const amountWidth = 11;
  const leftWidth = Math.max(1, width - amountWidth);
  const qty = String(item.quantity || 0);
  const name = String(item.name || '');
  const left = `${qty} x ${name}`.slice(0, leftWidth);
  const amount = money(Number(item.price || 0) * Number(item.quantity || 0)).padStart(amountWidth);
  return left.padEnd(leftWidth) + amount;
}

function paymentLine(dto) {
  if (dto.paymentMethod === 'cod') return 'Pay on Delivery';
  return dto.paymentStatus === 'paid' ? 'Paid Online' : 'Payment Pending';
}

function topPaymentStamp(dto) {
  if (dto.paymentMethod === 'cod') return 'COD - COLLECT CASH';
  return dto.paymentStatus === 'paid' ? 'PAID' : 'PAYMENT PENDING';
}

function buildBill(printer, dto, width = 48) {
  const r = dto.restaurant || {};
  const items = Array.isArray(dto.items) ? dto.items : [];
  const taxed =
    dto.taxAmount !== undefined && dto.taxAmount !== null
      ? Number(dto.taxAmount) > 0
      : !!r.taxEnabled;
  const rate =
    dto.taxRate !== undefined && dto.taxRate !== null && Number(dto.taxRate) > 0
      ? Number(dto.taxRate)
      : Number(r.gstRate) > 0
        ? Number(r.gstRate)
        : 5;
  const math = computeBillMath({
    itemsSubtotal: dto.itemsSubtotal,
    discountAmount: dto.discountAmount,
    deliveryFee: dto.deliveryFee,
    totalAmount: dto.totalAmount,
    taxEnabled: taxed,
    gstRate: rate,
  });
  const discount = Number(dto.discountAmount || 0);
  const totalQty = items.reduce((sum, it) => sum + Number(it.quantity || 0), 0);

  printer.alignCenter();
  printer.bold(true);
  printer.println(topPaymentStamp(dto));
  printer.bold(false);
  printer.setTextDoubleHeight();
  printer.println(r.name || 'Restaurant');
  printer.setTextNormal();
  if (r.address) printer.println(r.address);
  const cityLine = [r.city, r.pincode].filter(Boolean).join(' - ');
  if (cityLine) printer.println(cityLine);
  if (r.phone) printer.println(`Ph: ${r.phone}`);
  if (r.gstin) printer.println(`GSTIN: ${r.gstin}`);
  if (r.fssaiLicense) printer.println(`FSSAI: ${r.fssaiLicense}`);
  printer.println(taxed ? 'TAX INVOICE' : 'RECEIPT');
  printer.drawLine();

  if (dto.invoiceNo) {
    printer.println(`Invoice No: ${dto.invoiceNo}`);
    printer.bold(true);
    printer.println(`Order: ${dto.orderNo}   Date: ${formatDateTime(dto.createdAt)}`);
    printer.bold(false);
  } else {
    printer.bold(true);
    printer.println(`Bill No: ${dto.orderNo}   Date: ${formatDateTime(dto.createdAt)}`);
    printer.bold(false);
  }
  if (dto.pickupCode) {
    printer.bold(true);
    printer.setTextDoubleHeight();
    printer.println(`PICKUP CODE: ${dto.pickupCode}`);
    printer.setTextNormal();
    printer.bold(false);
  }
  if (dto.customerName) printer.println(`Customer: ${dto.customerName}`);
  if (dto.customerAddress) printer.println(`Addr: ${dto.customerAddress}`);
  printer.drawLine();

  printer.alignLeft();
  const amountWidth = 11;
  const leftWidth = Math.max(1, width - amountWidth);
  printer.println(`${'Qty Item'.padEnd(leftWidth)}${'Amount'.padStart(amountWidth)}`);
  for (const item of items) printer.println(itemLine(item, width));
  printer.drawLine();

  printer.println(row('Total Qty', String(totalQty), width));
  printer.println(row('Sub Total', money(dto.itemsSubtotal), width));
  if (discount > 0) printer.println(row('Discount', `-${money(discount)}`, width));
  if (taxed) {
    printer.println(row('Taxable Value', money(math.taxable), width));
    if (math.taxTotal > 0) {
      printer.println(row(`CGST ${rate / 2}%`, money(math.cgst), width));
      printer.println(row(`SGST ${rate / 2}%`, money(math.sgst), width));
    }
  }
  if (Number(dto.deliveryFee) > 0) printer.println(row('Delivery Fee', money(dto.deliveryFee), width));
  if (math.roundOff !== 0) {
    printer.println(row('Round off', `${math.roundOff > 0 ? '+' : ''}${money(math.roundOff)}`, width));
  }
  printer.bold(true);
  printer.setTextDoubleHeight();
  printer.println(row('GRAND TOTAL', `Rs. ${money(dto.totalAmount)}`, width));
  printer.setTextNormal();
  printer.bold(false);
  printer.drawLine();
  printer.println(paymentLine(dto));
  printer.println(r.billFooter || 'Thanks & Visit Again !!!');
  printer.drawLine();
  printer.cut();
}

module.exports = { buildBill, itemLine };
