import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore CJS module consumed from electron/ (outside src)
import billMath from '../../../../electron/printer/billMath.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import kot from '../../../../electron/printer/kot.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import bill from '../../../../electron/printer/bill.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore CJS module; `electron` require yields no `app` under vitest, which the
// service tolerates (loadPrintConfig catches) — only non-printing branches are tested.
import printService from '../../../../electron/printer/printReceipt.js';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore CJS module consumed from electron/ (outside src)
import format from '../../../../electron/printer/format.js';

const { computeBillMath } = billMath;
const { buildKOT } = kot;
const { buildBill } = bill;
const { testPrint, validateIp } = printService;
const { row } = format;

function makePrinterStub() {
  const calls: string[] = [];
  return {
    calls,
    alignCenter: () => calls.push('alignCenter'),
    alignLeft: () => calls.push('alignLeft'),
    println: (text: string) => calls.push(`println:${text}`),
    bold: (on: boolean) => calls.push(`bold:${on}`),
    setTextDoubleHeight: () => calls.push('doubleHeight'),
    setTextNormal: () => calls.push('normal'),
    drawLine: () => calls.push('drawLine'),
    cut: () => calls.push('cut'),
  };
}

const dto = {
  orderNo: '#142',
  createdAt: '2026-10-09T12:31:00.000Z',
  customerName: 'Shubh Kumar',
  customerPhone: '9876543210',
  customerAddress: 'Ram Nagar Colony, Pune',
  items: [
    { name: 'Chicken Chilli Dry', price: 399, quantity: 1 },
    { name: 'Butter Naan', price: 40, quantity: 2 },
  ],
  itemsSubtotal: 479,
  discountAmount: 0,
  deliveryFee: 20,
  totalAmount: 522.95,
  taxAmount: 23.95,
  taxRate: 5,
  paymentMethod: 'online',
  paymentStatus: 'paid',
  restaurant: {
    name: 'Test Restaurant', address: '12 Test Street', city: 'Pune',
    state: 'Maharashtra', pincode: '411001', phone: '9876543210',
    gstin: '07ABCDE1234F1Z5', fssaiLicense: '12345678901234',
    gstRate: 5, taxEnabled: true, billFooter: 'Thanks & Visit Again !!!',
  },
};

describe('computeBillMath (exclusive GST)', () => {
  it('adds 5% tax to 479 taxable -> tax 23.95 (cgst 11.98 / sgst 11.97), total 522.95', () => {
    const m = computeBillMath({ itemsSubtotal: 479, discountAmount: 0, deliveryFee: 20, totalAmount: 522.95, taxEnabled: true });
    expect(m.taxTotal).toBe(23.95);
    expect(m.cgst).toBe(11.98);
    expect(m.sgst).toBe(11.97);
    expect(m.base).toBe(479);
    expect(m.total).toBe(522.95);
    expect(m.roundOff).toBe(0);
  });

  it('applies discount before tax (350 after discount: tax 17.50)', () => {
    const m = computeBillMath({ itemsSubtotal: 399, discountAmount: 49, deliveryFee: 20, totalAmount: 387.5, taxEnabled: true });
    expect(m.taxable).toBe(350);
    expect(m.taxTotal).toBe(17.5);
    expect(m.total).toBe(387.5);
    expect(m.roundOff).toBe(0);
  });

  it('returns zero tax and reconciliation roundOff when disabled', () => {
    const m = computeBillMath({ itemsSubtotal: 479, discountAmount: 0, deliveryFee: 20, totalAmount: 499, taxEnabled: false });
    expect(m.taxTotal).toBe(0);
    expect(m.base).toBe(479);
    expect(m.total).toBe(499);
    expect(m.roundOff).toBe(0);
  });

  it('calculates exclusive tax at a custom rate (12% -> 112 = 13.44 tax)', () => {
    const m = computeBillMath({ itemsSubtotal: 112, discountAmount: 0, deliveryFee: 0, totalAmount: 125.44, taxEnabled: true, gstRate: 12 });
    expect(m.taxTotal).toBe(13.44);
    expect(m.cgst).toBe(6.72);
    expect(m.sgst).toBe(6.72);
    expect(m.base).toBe(112);
    expect(m.total).toBe(125.44);
  });
});

describe('buildKOT', () => {
  it('prints order number, delivery type, items with qty, no prices, and cuts', () => {
    const p = makePrinterStub();
    buildKOT(p, dto);
    expect(p.calls.some((c) => c.includes('KOT #142'))).toBe(true);
    expect(p.calls).toContain('println:Delivery');
    expect(p.calls.some((c) => c.includes('Chicken Chilli Dry'))).toBe(true);
    expect(p.calls.some((c) => c.includes('Butter Naan'))).toBe(true);
    expect(p.calls.some((c) => c.includes('399'))).toBe(false);
    expect(p.calls.filter((c) => c === 'drawLine').length).toBe(2);
    expect(p.calls).toContain('cut');
  });
});

describe('buildKOT pickup code', () => {
  it('prints the pickup code prominently before the cut', () => {
    const p = makePrinterStub();
    buildKOT(p, { ...dto, pickupCode: '482913' });
    expect(p.calls).toContain('println:PICKUP CODE: 482913');
    const code = p.calls.indexOf('println:PICKUP CODE: 482913');
    const before = p.calls.slice(0, code);
    expect(before.lastIndexOf('alignCenter')).toBeGreaterThan(before.lastIndexOf('alignLeft'));
    expect(before).toContain('bold:true');
    expect(before).toContain('doubleHeight');
    expect(p.calls.indexOf('normal')).toBeGreaterThan(code);
    expect(p.calls.indexOf('bold:false')).toBeGreaterThan(code);
    expect(p.calls.indexOf('cut')).toBeGreaterThan(code);
    expect(p.calls.filter((c) => c === 'drawLine').length).toBe(2);
  });

  it('prints no code line when the order has no active code', () => {
    const p = makePrinterStub();
    buildKOT(p, dto);
    expect(p.calls.some((c) => c.includes('PICKUP CODE'))).toBe(false);
    expect(p.calls.some((c) => c === 'bold:true')).toBe(false);
  });
});

describe('buildBill pickup code', () => {
  it('prints the pickup code between the payment line and the footer', () => {
    const p = makePrinterStub();
    buildBill(p, { ...dto, pickupCode: '482913' });
    expect(p.calls).toContain('println:PICKUP CODE: 482913');
    const pay = p.calls.indexOf('println:Paid Online');
    const code = p.calls.indexOf('println:PICKUP CODE: 482913');
    const before = p.calls.slice(0, code);
    expect(before.lastIndexOf('alignCenter')).toBeGreaterThan(before.lastIndexOf('alignLeft'));
    expect(before.lastIndexOf('bold:true')).toBeGreaterThan(before.lastIndexOf('bold:false'));
    expect(before.lastIndexOf('doubleHeight')).toBeGreaterThan(before.lastIndexOf('normal'));
    const backLeft = p.calls.indexOf('alignLeft', code);
    const footer = p.calls.findIndex((c) => c.includes('Thanks & Visit Again'));
    expect(pay).toBeGreaterThan(-1);
    expect(code).toBeGreaterThan(pay);
    expect(p.calls.indexOf('normal', code)).toBeGreaterThan(code);
    expect(p.calls.indexOf('bold:false', code)).toBeGreaterThan(code);
    expect(backLeft).toBeGreaterThan(code);
    expect(footer).toBeGreaterThan(backLeft);
    expect(p.calls).toContain('cut');
  });

  it('prints no code line when the order has no active code', () => {
    const p = makePrinterStub();
    buildBill(p, dto);
    expect(p.calls.some((c) => c.includes('PICKUP CODE'))).toBe(false);
  });
});

describe('buildBill', () => {
  it('prints the allocated invoice number in the bill header', () => {
    const p = makePrinterStub();
    buildBill(p, { ...dto, invoiceNo: 'INV/26-27/0001' });
    expect(p.calls).toContain('println:Invoice No: INV/26-27/0001');
    expect(p.calls.some((c) => c.startsWith('println:Bill No:'))).toBe(false);
  });

  it('prints a TAX INVOICE with FSSAI, GSTIN, GST split and grand total', () => {
    const p = makePrinterStub();
    buildBill(p, dto);
    expect(p.calls).toContain('println:TAX INVOICE');
    expect(p.calls.some((c) => c.includes('FSSAI: 12345678901234'))).toBe(true);
    expect(p.calls.some((c) => c.includes('GSTIN: 07ABCDE1234F1Z5'))).toBe(true);
    expect(p.calls.some((c) => c.includes('1 x Chicken Chilli Dry'))).toBe(true);
    expect(p.calls.some((c) => c.includes('2 x Butter Naan'))).toBe(true);
    expect(p.calls.some((c) => c.includes('Taxable Value') && c.includes('479.00'))).toBe(true);
    expect(p.calls.some((c) => c.includes('CGST 2.5%') && c.includes('11.98'))).toBe(true);
    expect(p.calls.some((c) => c.includes('SGST 2.5%') && c.includes('11.97'))).toBe(true);
    expect(p.calls.some((c) => c.includes('GRAND TOTAL') && c.includes('Rs. 522.95'))).toBe(true);
    expect(p.calls).toContain('println:Paid Online');
    expect(p.calls.some((c) => c.includes('Thanks & Visit Again'))).toBe(true);
    expect(p.calls).toContain('cut');
  });

  it('prints Pay on Delivery for cod and Paid Online only when paid; never a standalone PAID stamp', () => {
    const cod = makePrinterStub();
    buildBill(cod, { ...dto, paymentMethod: 'cod' });
    expect(cod.calls).toContain('println:Pay on Delivery');
    expect(cod.calls).not.toContain('println:Paid Online');
    expect(cod.calls.some((c) => c === 'println:PAID')).toBe(false);

    const online = makePrinterStub();
    buildBill(online, { ...dto, paymentMethod: 'online', paymentStatus: 'paid' });
    expect(online.calls).toContain('println:Paid Online');

    const pending = makePrinterStub();
    buildBill(pending, { ...dto, paymentMethod: 'online', paymentStatus: 'pending' });
    expect(pending.calls).toContain('println:Payment Pending');
    expect(pending.calls).not.toContain('println:Paid Online');
  });

  it('prints a plain RECEIPT with no tax rows when taxEnabled is false', () => {
    const p = makePrinterStub();
    buildBill(p, { ...dto, taxAmount: undefined, restaurant: { ...dto.restaurant, taxEnabled: false } });
    expect(p.calls.some((c) => c.startsWith('println:Bill No: #142   Date: '))).toBe(true);
    expect(p.calls).toContain('println:RECEIPT');
    expect(p.calls.some((c) => c.includes('CGST'))).toBe(false);
    expect(p.calls.some((c) => c.includes('Taxable Value'))).toBe(false);
  });

  it('prints a plain RECEIPT with no tax rows for legacy orders with taxAmount = 0 even if profile taxEnabled is true (GST-19)', () => {
    const p = makePrinterStub();
    buildBill(p, { ...dto, taxAmount: 0, taxRate: 0, totalAmount: 499 });
    expect(p.calls).toContain('println:RECEIPT');
    expect(p.calls.some((c) => c.includes('CGST'))).toBe(false);
    expect(p.calls.some((c) => c.includes('Taxable Value'))).toBe(false);
    expect(p.calls.some((c) => c.includes('GRAND TOTAL') && c.includes('Rs. 499.00'))).toBe(true);
  });

  it('uses stored taxRate instead of profile rate if admin changed rate later (GST-25)', () => {
    const p = makePrinterStub();
    buildBill(p, {
      ...dto,
      taxAmount: 23.95,
      taxRate: 5,
      restaurant: { ...dto.restaurant, gstRate: 18 },
    });
    expect(p.calls.some((c) => c.includes('CGST 2.5%') && c.includes('11.98'))).toBe(true);
    expect(p.calls.some((c) => c.includes('SGST 2.5%') && c.includes('11.97'))).toBe(true);
  });

  it('uses the profile footer and omits GSTIN/FSSAI lines when empty', () => {
    const p = makePrinterStub();
    buildBill(p, {
      ...dto,
      restaurant: { ...dto.restaurant, billFooter: 'Visit Soon', gstin: '', fssaiLicense: '' },
    });
    expect(p.calls.some((c) => c.includes('Visit Soon'))).toBe(true);
    expect(p.calls.some((c) => c.includes('GSTIN'))).toBe(false);
    expect(p.calls.some((c) => c.includes('FSSAI'))).toBe(false);
  });
});

describe('width-aware layout', () => {
  it('pads label/value rows to the configured width', () => {
    expect(row('Sub Total', '479.00', 48)).toHaveLength(48);
    expect(row('Sub Total', '479.00', 32)).toHaveLength(32);
    expect(row('GRAND TOTAL', 'Rs. 522.95', 42)).toHaveLength(42);
  });

  it('keeps KOT item lines within 32 characters', () => {
    const p = makePrinterStub();
    buildKOT(p, dto, 32);
    const item = p.calls.find((c) => c.includes('Chicken Chilli Dry'));
    expect(item).toBeDefined();
    expect(item!.replace('println:', '')).toHaveLength(32);
  });

  it('keeps bill item and total rows within 32 characters', () => {
    const p = makePrinterStub();
    buildBill(p, dto, 32);
    const item = p.calls.find((c) => c.includes('1 x Chicken Chilli'));
    const total = p.calls.find((c) => c.includes('GRAND TOTAL'));
    expect(item!.replace('println:', '')).toHaveLength(32);
    expect(total!.replace('println:', '')).toHaveLength(32);
  });
});

describe('printReceipt service — testPrint(ip) handling', () => {
  it('validateIp trims and accepts a valid IPv4', () => {
    expect(validateIp(' 192.168.1.50 ')).toBe('192.168.1.50');
  });

  it('testPrint rejects an invalid IP without touching the printer', async () => {
    const res = await testPrint('not-an-ip');
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/valid printer IP/);
  });

  it('testPrint reports not configured when nothing is saved and no IP is passed', async () => {
    const res = await testPrint();
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/not configured/);
  });
});
