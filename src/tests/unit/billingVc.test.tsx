/* Verification Criteria harness. */
/* eslint-disable @typescript-eslint/no-require-imports */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, beforeEach, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore CJS module outside src
const { buildBill } = require('../../../electron/printer/bill.js');

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: db }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { getOrderForPrint } from '@/app/actions/printActions';
import BillDetails from '@/components/BillDetails';

function makePrinterStub() {
  const calls: string[] = [];
  return {
    calls,
    alignCenter: () => calls.push('alignCenter'),
    alignLeft: () => calls.push('alignLeft'),
    println: (t: string) => calls.push(`println:${t}`),
    bold: (v: boolean) => calls.push(`bold:${v}`),
    setTextDoubleHeight: () => calls.push('doubleHeight'),
    setTextNormal: () => calls.push('normal'),
    drawLine: () => calls.push('drawLine'),
    cut: () => calls.push('cut'),
  };
}

const dto = {
  orderNo: '#142', createdAt: '2026-10-09T12:31:00.000Z',
  customerName: 'Shubh Kumar', customerPhone: '9876543210', customerAddress: 'Ram Nagar Colony, Pune',
  items: [
    { name: 'Chicken Chilli Dry', price: 399, quantity: 1 },
    { name: 'Butter Naan', price: 40, quantity: 2 },
  ],
  itemsSubtotal: 479, discountAmount: 0, deliveryFee: 20, totalAmount: 522.95,
  taxAmount: 23.95, taxRate: 5,
  paymentMethod: 'online', paymentStatus: 'paid',
  restaurant: {
    name: 'Test Restaurant', address: '12 Test Street', city: 'Pune', state: 'Maharashtra',
    pincode: '411001', phone: '9876543210', gstin: '07ABCDE1234F1Z5',
    fssaiLicense: '12345678901234', gstRate: 5, taxEnabled: true, billFooter: 'Thanks & Visit Again !!!',
  },
};

function paymentLines(d: object): string[] {
  const p = makePrinterStub();
  buildBill(p, d);
  return p.calls.filter(
    (c) =>
      c === 'println:Pay on Delivery' ||
      c === 'println:Paid Online' ||
      c === 'println:Payment Pending' ||
      c === 'println:COD - COLLECT CASH' ||
      c === 'println:PAID' ||
      c === 'println:PAYMENT PENDING'
  );
}

const ORDER_ID = '00000000-0000-0000-0000-000000000001';
const TENANT = '00000000-0000-0000-0000-0000000000aa';
const orderRow = {
  id: ORDER_ID, friendly_id: '142', customer_name: 'Shubh Kumar', customer_phone: '9876543210',
  delivery_address: 'Ram Nagar Colony, Pune',
  items: [{ id: 'x', name: 'Chicken Chilli Dry', price: 399, quantity: 1 }],
  total_amount: 419, discount_amount: 0, delivery_fee: 20,
  payment_method: 'online', payment_status: 'paid', order_status: 'preparing',
  created_at: '2026-10-09T07:01:00.000Z',
};
const profileRow = {
  name: 'Test Restaurant', phone: '9876543210', address: '12 Test Street', city: 'Pune',
  state: 'Maharashtra', pincode: '411001', gstin: '07ABCDE1234F1Z5',
  fssai_license: '12345678901234', gst_rate: 5, bill_footer: 'Thanks', tax_enabled: true,
};

function mockTables(order: Partial<typeof orderRow> | null) {
  db.from.mockImplementation((table: string) => {
    const query = {
      eq: () => query,
      maybeSingle: async () => ({ data: table === 'orders' ? order : profileRow, error: null }),
    };
    return { select: () => query };
  });
}

beforeEach(() => {
  authMocks.verifyAdminSession.mockReset().mockResolvedValue({ success: true, session: { tenantId: TENANT } });
  db.rpc.mockReset().mockResolvedValue({ data: [{ invoice_number: 'INV/26-27/0001' }], error: null });
  db.from.mockReset();
});

describe('A. Razorpay payment line', () => {
  it('VC-1 COD always reads Pay on Delivery', () => {
    expect(paymentLines({ ...dto, paymentMethod: 'cod', paymentStatus: 'pending' })).toEqual(['println:COD - COLLECT CASH', 'println:Pay on Delivery']);
  });

  it('VC-2 captured online payment reads Paid Online', () => {
    expect(paymentLines({ ...dto, paymentMethod: 'online', paymentStatus: 'paid' })).toEqual(['println:PAID', 'println:Paid Online']);
  });

  it('VC-3 unconfirmed online payment reads Payment Pending (core bug)', () => {
    const lines = paymentLines({ ...dto, paymentMethod: 'online', paymentStatus: 'pending' });
    expect(lines).toEqual(['println:PAYMENT PENDING', 'println:Payment Pending']);
    expect(lines).not.toContain('println:Paid Online');
  });

  it('VC-4 failed online payment reads Payment Pending', () => {
    const lines = paymentLines({ ...dto, paymentMethod: 'online', paymentStatus: 'failed' });
    expect(lines).toEqual(['println:PAYMENT PENDING', 'println:Payment Pending']);
    expect(lines).not.toContain('println:Paid Online');
  });

  it('VC-5 refunded / requires-refund never read Paid Online', () => {
    for (const s of ['requires_refund', 'refunded']) {
      const lines = paymentLines({ ...dto, paymentMethod: 'online', paymentStatus: s });
      expect(lines).toEqual(['println:PAYMENT PENDING', 'println:Payment Pending']);
      expect(lines).not.toContain('println:Paid Online');
    }
  });

  it('VC-6 missing / null / empty status fails safe to Payment Pending', () => {
    for (const s of [undefined, null, '']) {
      const lines = paymentLines({ ...dto, paymentMethod: 'online', paymentStatus: s });
      expect(lines).toEqual(['println:PAYMENT PENDING', 'println:Payment Pending']);
      expect(lines).not.toContain('println:Paid Online');
    }
  });

  it('VC-7 payment_status reaches the DTO from the DB', async () => {
    mockTables({ ...orderRow, payment_status: 'pending' });
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(true);
    expect(res.data?.paymentStatus).toBe('pending');
  });

  it('VC-8 full chain DB row -> DTO -> printed line', async () => {
    mockTables({ ...orderRow, payment_status: 'pending' });
    const pendingRes = await getOrderForPrint(ORDER_ID);
    expect(pendingRes.success).toBe(true);
    expect(paymentLines(pendingRes.data)).toEqual(['println:PAYMENT PENDING', 'println:Payment Pending']);

    mockTables({ ...orderRow, payment_status: 'paid' });
    const paidRes = await getOrderForPrint(ORDER_ID);
    expect(paidRes.success).toBe(true);
    expect(paymentLines(paidRes.data)).toEqual(['println:PAID', 'println:Paid Online']);
  });

  it('VC-9 no overstating artifacts', () => {
    const p = makePrinterStub();
    buildBill(p, { ...dto, paymentMethod: 'cod' });
    expect(p.calls.some((c) => c === 'println:PAID')).toBe(false);
    expect(p.calls.some((c) => c.includes('Cash on Delivery'))).toBe(false);
  });

  it('VC-10 money is untouched (grand total == total_amount)', () => {
    const p = makePrinterStub();
    buildBill(p, dto);
    expect(p.calls.some((c) => c.includes('GRAND TOTAL') && c.includes('Rs. 522.95'))).toBe(true);
  });

  it('VC-11 cancelled orders still refuse to print', async () => {
    mockTables({ ...orderRow, order_status: 'cancelled' });
    const res = await getOrderForPrint(ORDER_ID);
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/cancelled/i);
  });
});

describe('B. Checkout GST display', () => {
  it('VC-G1 taxes ON -> single merged GST line, no split on screen', () => {
    render(<BillDetails itemsSubtotal={479} discountAmount={0} deliveryFee={20} taxEnabled gstRate={5} />);
    expect(screen.getAllByText('GST (5%)')).toHaveLength(1);
    expect(screen.getByText('₹23.95')).toBeInTheDocument();
    expect(screen.queryByText(/CGST/)).toBeNull();
    expect(screen.queryByText(/SGST/)).toBeNull();
  });

  it('VC-G2 taxes OFF -> no tax lines, totals unchanged', () => {
    render(<BillDetails itemsSubtotal={479} discountAmount={0} deliveryFee={20} totalAmount={499} taxEnabled={false} gstRate={5} />);
    expect(screen.queryByText(/GST/)).toBeNull();
    expect(screen.queryByText('Taxable Value')).toBeNull();
    expect(screen.queryByText('Prices include GST')).toBeNull();
    expect(screen.getByText('Sub Total')).toBeInTheDocument();
    expect(screen.getByText('GRAND TOTAL')).toBeInTheDocument();
    expect(screen.getAllByText('₹499.00').length).toBeGreaterThanOrEqual(1);
  });

  it('VC-G3 screen total == paper bill grand total (parity)', () => {
    render(<BillDetails itemsSubtotal={479} discountAmount={0} deliveryFee={20} taxEnabled gstRate={5} />);
    const p = makePrinterStub();
    buildBill(p, dto);
    const billGrand = p.calls.find((c) => c.includes('GRAND TOTAL'));
    expect(billGrand).toContain('Rs. 522.95');
    expect(screen.getAllByText('₹522.95').length).toBeGreaterThanOrEqual(1);
  });

  it('VC-G4 paper bill keeps the statutory split', () => {
    const p = makePrinterStub();
    buildBill(p, dto);
    expect(p.calls.some((c) => c.includes('Taxable Value') && c.includes('479.00'))).toBe(true);
    expect(p.calls.some((c) => c.includes('CGST 2.5%') && c.includes('11.98'))).toBe(true);
    expect(p.calls.some((c) => c.includes('SGST 2.5%') && c.includes('11.97'))).toBe(true);
  });
});
