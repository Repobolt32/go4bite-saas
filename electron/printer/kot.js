const { formatDateTime } = require('./format');

function buildKOT(printer, dto, width = 48) {
  printer.alignCenter();
  printer.println(`${formatDateTime(dto.createdAt)}  KOT ${dto.orderNo}`);
  printer.println('Delivery');
  printer.drawLine();
  printer.alignLeft();
  const qtyWidth = 4;
  const nameWidth = Math.max(1, width - qtyWidth);
  for (const item of dto.items) {
    const name = String(item.name || '').slice(0, nameWidth);
    const qty = String(item.quantity || 0).padStart(qtyWidth);
    printer.println(`${name.padEnd(nameWidth)}${qty}`);
  }
  printer.drawLine();
  if (dto.pickupCode) {
    printer.alignCenter();
    printer.bold(true);
    printer.setTextDoubleHeight();
    printer.println(`PICKUP CODE: ${dto.pickupCode}`);
    printer.setTextNormal();
    printer.bold(false);
  }
  printer.cut();
}

module.exports = { buildKOT };
