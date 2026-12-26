/* eslint-disable react/display-name */
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { buildBill } = require('../../../../electron/printer/bill.js');

const mocks = vi.hoisted(() => ({
  mockGetCheckoutBootstrap: vi.fn(),
  mockGetPublicCheckoutConfig: vi.fn(),
  mockUseCart: vi.fn(() => ({
    items: [
      { id: 'item-1', name: 'Butter Chicken', price: 479, quantity: 1 },
    ],
    totalPrice: 479,
    clearCart: vi.fn(),
    mounted: true,
  })),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));

vi.mock('next/script', () => ({
  default: () => null,
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: (_target: unknown, prop: string) => {
        if (prop === 'button') {
          return ({ children, ...props }: { children: React.ReactNode; [key: string]: unknown }) => {
            const { whileTap: _whileTap, ...rest } = props as Record<string, unknown> & { whileTap?: unknown };
            void _whileTap;
            return React.createElement('button', rest as React.ButtonHTMLAttributes<HTMLButtonElement>, children);
          };
        }
        return ({ children, ...props }: { children: React.ReactNode; [key: string]: unknown }) =>
          React.createElement('div', props as React.HTMLAttributes<HTMLDivElement>, children);
      },
    }
  ),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@/hooks/useCart', () => ({
  useCart: () => mocks.mockUseCart(),
}));

vi.mock('@/app/actions/orderActions', () => ({
  createOrder: vi.fn(),
  generateRazorpayOrder: vi.fn(),
  verifyPaymentSignature: vi.fn(),
  quoteOrder: vi.fn(),
  cancelOrder: vi.fn(),
}));

vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));

vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: vi.fn().mockResolvedValue({
    success: true,
    data: { delivery_enabled: true, max_delivery_radius: 10 },
  }),
}));

vi.mock('@/app/actions/paymentSettingsActions', () => ({
  getPublicPaymentConfig: vi.fn().mockResolvedValue({
    onlinePayEnabled: true,
    keyId: 'rzp_test_123',
  }),
}));

vi.mock('@/app/actions/restaurantProfileActions', () => ({
  getPublicCheckoutConfig: () => mocks.mockGetPublicCheckoutConfig(),
}));

vi.mock('@/app/actions/checkoutBootstrapActions', () => ({
  getCheckoutBootstrap: () => mocks.mockGetCheckoutBootstrap(),
  getPhoneOrderEligibility: vi.fn().mockResolvedValue({
    success: true,
    data: { codEnabled: true, prepaidOnly: false, codAllowed: true },
  }),
}));

const TAX_FEE_CONFIG = { perKmRate: 12 };

function makePrinterStub() {
  const calls: string[] = [];
  return {
    calls,
    alignLeft: () => calls.push('alignLeft'),
    alignCenter: () => calls.push('alignCenter'),
    alignRight: () => calls.push('alignRight'),
    bold: (v: boolean) => calls.push(`bold:${v}`),
    setTextDoubleHeight: () => calls.push('setTextDoubleHeight'),
    setTextNormal: () => calls.push('setTextNormal'),
    drawLine: () => calls.push('drawLine'),
    println: (s: string) => calls.push(`println:${s}`),
    tableCustom: (data: unknown) => calls.push(`tableCustom:${JSON.stringify(data)}`),
    cut: () => calls.push('cut'),
  };
}

describe('CheckoutForm Tax & Parity (VC-3, VC-4, VC-5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    mocks.mockGetCheckoutBootstrap.mockImplementation(async () => {
      const taxRes = await mocks.mockGetPublicCheckoutConfig();
      return {
        success: true,
        data: {
          payment: { onlinePayEnabled: true, keyId: 'rzp_test_123' },
          tax: taxRes?.data ?? { taxEnabled: false, gstRate: 5 },
          offers: [],
        },
      };
    });
  });

  it('VC-3 (on): renders tax rows and GST microcopy when tax_enabled is true', async () => {
    mocks.mockGetPublicCheckoutConfig.mockResolvedValue({
      success: true,
      data: { taxEnabled: true, gstRate: 5 },
    });

    const { default: CheckoutForm } = await import('@/components/CheckoutForm');
    render(<CheckoutForm tenantId="tenant-a" feeConfig={TAX_FEE_CONFIG} />);

    await waitFor(() => {
      expect(screen.getByText('GST (5%)')).toBeInTheDocument();
    });

    expect(screen.getByText('₹23.95')).toBeInTheDocument();
    expect(screen.getByText('GRAND TOTAL')).toBeInTheDocument();
    expect(screen.getByText('GST is added at checkout')).toBeInTheDocument();
    expect(screen.queryByText('Prices include GST')).toBeNull();
  });

  it('VC-3 (off): omits tax rows and GST microcopy when tax_enabled is false', async () => {
    mocks.mockGetPublicCheckoutConfig.mockResolvedValue({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });

    const { default: CheckoutForm } = await import('@/components/CheckoutForm');
    render(<CheckoutForm tenantId="tenant-a" feeConfig={TAX_FEE_CONFIG} />);

    await waitFor(() => {
      expect(screen.getByText('Bill Details')).toBeInTheDocument();
    });

    expect(screen.queryByText(/GST/)).toBeNull();
    expect(screen.queryByText('Prices include GST')).toBeNull();
    expect(screen.queryByText('GST is added at checkout')).toBeNull();
    expect(screen.getByText('GRAND TOTAL')).toBeInTheDocument();
  });

  it('VC-4: screen total equals the printer grand-total line (end-to-end parity)', async () => {
    mocks.mockGetPublicCheckoutConfig.mockResolvedValue({
      success: true,
      data: { taxEnabled: true, gstRate: 5 },
    });

    localStorage.setItem(
      'resto_customer_v1:tenant-a',
      JSON.stringify({
        name: 'Test Customer',
        phone: '9876543210',
        address: '123 Street',
        lat: 24.81,
        lng: 85.01,
        savedAt: Date.now(),
      })
    );
    localStorage.setItem(
      'resto_addresses_v1:tenant-a',
      JSON.stringify([
        {
          id: 'addr-1',
          label: 'Home',
          address: '123 Street',
          lat: 24.81,
          lng: 85.01,
          distanceKm: 1.5,
          createdAt: Date.now(),
        },
      ])
    );

    const { default: CheckoutForm } = await import('@/components/CheckoutForm');
    render(<CheckoutForm tenantId="tenant-a" feeConfig={TAX_FEE_CONFIG} />);

    await waitFor(() => {
      expect(screen.getByText('GRAND TOTAL')).toBeInTheDocument();
    });

    // Printer output for the identical order vector
    const printer = makePrinterStub();
    buildBill(printer, {
      orderId: 'order-1',
      dailySerial: 1,
      createdAt: new Date().toISOString(),
      orderType: 'delivery',
      customerName: 'Test Customer',
      customerPhone: '9876543210',
      address: '123 Street',
      items: [{ name: 'Butter Chicken', quantity: 1, price: 479 }],
      itemsSubtotal: 479,
      discountAmount: 0,
      deliveryFee: 24,
      totalAmount: 526.95,
      taxAmount: 23.95,
      taxRate: 5,
      paymentMethod: 'online',
      paymentStatus: 'paid',
      restaurant: {
        name: 'Resto',
        phone: '1234567890',
        address: 'Resto Address',
        gstin: '07ABCDE1234F1Z5',
        fssai: '12345678901234',
        taxEnabled: true,
        gstRate: 5,
        billFooter: 'Thanks & Visit Again !!!',
      },
    });

    const billGrandTotalLine = printer.calls.find((c) => c.includes('GRAND TOTAL'));
    expect(billGrandTotalLine).toBeDefined();
    expect(billGrandTotalLine).toContain('Rs. 526.95');

    // On-screen total check (both summary header and grand total row display ₹526.95)
    await waitFor(() => {
      const screenTotals = screen.getAllByText('₹526.95');
      expect(screenTotals.length).toBeGreaterThanOrEqual(1);
    });
  });

  it('S3: hides COD when the tenant bootstrap disables it', async () => {
    mocks.mockGetPublicCheckoutConfig.mockResolvedValue({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
    mocks.mockGetCheckoutBootstrap.mockResolvedValue({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_cod_off' },
        codEnabled: false,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    });

    vi.resetModules();
    const { default: CheckoutFormUnset } = await import('@/components/CheckoutForm');
    render(<CheckoutFormUnset tenantId="tenant-a" feeConfig={TAX_FEE_CONFIG} />);

    await waitFor(() => {
      expect(mocks.mockGetCheckoutBootstrap).toHaveBeenCalled();
      expect(screen.queryByText('Cash on Delivery')).toBeNull();
    });
  });

  it('S3: shows COD when the tenant bootstrap enables it', async () => {
    mocks.mockGetPublicCheckoutConfig.mockResolvedValue({
      success: true,
      data: { taxEnabled: false, gstRate: 5 },
    });
    mocks.mockGetCheckoutBootstrap.mockResolvedValue({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_cod_on' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    });

    vi.resetModules();
    const { default: CheckoutFormSet } = await import('@/components/CheckoutForm');
    render(<CheckoutFormSet tenantId="tenant-a" feeConfig={TAX_FEE_CONFIG} />);
    await screen.findByText('Cash on Delivery');
  });

  it('T4.3: CheckoutForm mount triggers exactly 1 bootstrap action and derives rendered bill from payload', async () => {
    vi.resetModules();
    mocks.mockGetCheckoutBootstrap.mockResolvedValue({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_custom_bootstrap' },
        tax: { taxEnabled: true, gstRate: 5 },
        offers: [],
      },
    });

    const { default: CheckoutForm } = await import('@/components/CheckoutForm');
    render(<CheckoutForm tenantId="tenant-a" feeConfig={TAX_FEE_CONFIG} />);

    await waitFor(() => {
      expect(screen.getByText('GST (5%)')).toBeInTheDocument();
    });

    expect(mocks.mockGetCheckoutBootstrap).toHaveBeenCalledTimes(1);
    expect(screen.getByText('₹23.95')).toBeInTheDocument();
    expect(screen.getByText('GRAND TOTAL')).toBeInTheDocument();
  });
});
