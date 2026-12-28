import React from 'react';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCheckoutBootstrap: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock('next/script', () => ({ default: () => null }));
vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: (_t: unknown, prop: string) =>
        prop === 'button'
          ? ({ children, ...p }: { children: React.ReactNode; [key: string]: unknown }) => {
              const { whileTap: _whileTap, ...rest } = p as Record<string, unknown> & { whileTap?: unknown };
              void _whileTap;
              return React.createElement('button', rest as React.ButtonHTMLAttributes<HTMLButtonElement>, children);
            }
          : ({ children, ...p }: { children: React.ReactNode; [key: string]: unknown }) =>
              React.createElement('div', p as React.HTMLAttributes<HTMLDivElement>, children),
    },
  ),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@/hooks/useCart', () => ({
  useCart: () => ({
    items: [{ id: 'item-1', name: 'Pizza', price: 500, quantity: 1 }],
    totalPrice: 500,
    clearCart: vi.fn(),
    mounted: true,
  }),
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
vi.mock('@/app/actions/checkoutBootstrapActions', () => ({
  getCheckoutBootstrap: () => mocks.getCheckoutBootstrap(),
  getPhoneOrderEligibility: vi.fn().mockResolvedValue({
    success: true,
    data: { codEnabled: true, prepaidOnly: false, codAllowed: true },
  }),
}));
vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: vi.fn().mockResolvedValue({
    success: true,
    data: { delivery_enabled: true, max_delivery_radius: 10 },
  }),
}));
vi.mock('@/app/actions/distanceActions', () => ({
  quoteDeliveryFee: vi.fn().mockResolvedValue({ success: false, error: 'route_unavailable' }),
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 28.6, lng: 77.2 }),
}));

import CheckoutForm from '@/components/CheckoutForm';

describe('CheckoutForm cancellation policy display (#143)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders server-provided cancellation policy above payment buttons without hardcoded 30s', async () => {
    mocks.getCheckoutBootstrap.mockResolvedValue({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_123' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
        cancellationPolicy: {
          freeWindowSeconds: 45,
          feeType: 'flat',
          feeValue: 60,
        },
      },
    });

    render(<CheckoutForm tenantId="tenant-a" feeConfig={{ perKmRate: 12 }} />);

    const policyEl = await screen.findByTestId('cancellation-policy');
    await waitFor(() => {
      expect(policyEl.textContent).toContain('45 seconds');
      expect(policyEl.textContent).toContain('₹60');
      expect(policyEl.textContent?.toLowerCase()).toContain('out for delivery');
      expect(policyEl.textContent?.toLowerCase()).not.toContain('rider is assigned');
    });
    expect(policyEl.textContent).not.toContain('30');

    const actionsEl = await screen.findByTestId('online-payment-actions');
    expect(
      Boolean(policyEl.compareDocumentPosition(actionsEl) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
  });

  it('renders distinct policy text for two tenants with different server policies', async () => {
    mocks.getCheckoutBootstrap.mockResolvedValueOnce({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_a' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
        cancellationPolicy: {
          freeWindowSeconds: 0,
          feeType: 'percentage',
          feeValue: 25,
        },
      },
    });

    const first = render(<CheckoutForm tenantId="tenant-a" feeConfig={{ perKmRate: 12 }} />);
    await waitFor(() => {
      const textA = screen.getByTestId('cancellation-policy').textContent ?? '';
      expect(textA).toContain('25%');
      expect(textA.toLowerCase()).not.toContain('seconds');
    });
    const textA = screen.getByTestId('cancellation-policy').textContent ?? '';
    first.unmount();

    mocks.getCheckoutBootstrap.mockResolvedValueOnce({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_b' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
        cancellationPolicy: {
          freeWindowSeconds: 20,
          feeType: 'flat',
          feeValue: 0,
        },
      },
    });

    render(<CheckoutForm tenantId="tenant-b" feeConfig={{ perKmRate: 12 }} />);
    await waitFor(() => {
      const textB = screen.getByTestId('cancellation-policy').textContent ?? '';
      expect(textB).toContain('20 seconds');
      expect(textB.toLowerCase()).toContain('no cancellation fee');
      expect(textB).not.toBe(textA);
    });
  });

  it('falls back safely when a bootstrap payload omits cancellationPolicy', async () => {
    mocks.getCheckoutBootstrap.mockResolvedValue({
      success: true,
      data: {
        payment: { onlinePayEnabled: false, keyId: null },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    });

    render(<CheckoutForm tenantId="tenant-a" feeConfig={{ perKmRate: 12 }} />);

    const policyEl = await screen.findByTestId('cancellation-policy');
    await waitFor(() => {
      expect(policyEl.textContent).toContain('40%');
    });
  });
});
