import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CheckoutForm from '@/components/CheckoutForm';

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
          ? ({ children, ...p }: { children: React.ReactNode }) => React.createElement('button', p, children)
          : ({ children, ...p }: { children: React.ReactNode }) => React.createElement('div', p, children),
    }
  ),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('@/hooks/useCart', () => ({
  useCart: () => ({
    items: [
      {
        id: '1',
        name: 'Burger',
        price: 100,
        category: 'Main Course',
        tags: [],
        is_available: true,
        quantity: 1,
      },
    ],
    totalPrice: 100,
    clearCart: vi.fn(),
    mounted: true,
  }),
}));

const createOrderMock = vi.fn();
const quoteOrderMock = vi.fn();

vi.mock('@/app/actions/orderActions', () => ({
  createOrder: (...args: unknown[]) => createOrderMock(...args),
  generateRazorpayOrder: vi.fn(),
  verifyPaymentSignature: vi.fn(),
  quoteOrder: (...args: unknown[]) => quoteOrderMock(...args),
  cancelOrder: vi.fn(),
}));

vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: () => Promise.resolve({ success: true, data: [] }),
}));

vi.mock('@/app/actions/checkoutBootstrapActions', () => ({
  getCheckoutBootstrap: () =>
    Promise.resolve({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_123' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    }),
  getPhoneOrderEligibility: () =>
    Promise.resolve({
      success: true,
      data: { codEnabled: true, prepaidOnly: false, codAllowed: true },
    }),
}));

vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: () =>
    Promise.resolve({
      success: true,
      data: { delivery_enabled: true, max_delivery_radius: 10 },
    }),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  quoteDeliveryFee: vi.fn().mockResolvedValue({ success: false, error: 'route_unavailable' }),
}));

vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: () => Promise.resolve(null),
}));

vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.8, lng: 85.0 }),
}));

vi.mock('@/lib/deliveryFee', () => ({
  calculateDeliveryFee: () => 0,
  DEFAULT_DELIVERY_FEE_CONFIG: { upTo2Km: 30, upTo3Km: 35, upTo5Km: 45, after5Base: 15, after5PerKm: 7 },
}));

vi.mock('@/lib/batch', () => ({
  estimateRoadRoute: () => ({ distanceKm: 0, durationSeconds: 0 }),
}));

// Full-suite parallel load can exceed the 5s default on the first jsdom render.
describe('Task 3.2 (component): CheckoutForm WhatsApp consent checkbox', { timeout: 15000 }, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('renders opt-in checkbox and is unchecked by default with default label', () => {
    render(<CheckoutForm tenantId="tenant-a" />);

    const checkbox = screen.getByRole('checkbox', { name: /send order updates & tracking link via whatsapp/i });
    expect(checkbox).toBeInTheDocument();
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toHaveAttribute('id', 'whatsapp-opt-in');

    const label = screen.getByText('Send order updates & tracking link via WhatsApp');
    expect(label).toBeInTheDocument();
    expect(label).toHaveAttribute('for', 'whatsapp-opt-in');
  });

  it('updates the label dynamically with the customer phone number', () => {
    render(<CheckoutForm tenantId="tenant-a" />);

    const phoneInput = screen.getByPlaceholderText('9876543210');
    fireEvent.change(phoneInput, { target: { value: '9876543210' } });

    expect(
      screen.getByText('Send order updates & tracking link via WhatsApp to 9876543210')
    ).toBeInTheDocument();

    const checkbox = screen.getByRole('checkbox', { name: /send order updates & tracking link via whatsapp to 9876543210/i });
    expect(checkbox).toBeInTheDocument();

    fireEvent.change(phoneInput, { target: { value: '' } });
    expect(
      screen.getByText('Send order updates & tracking link via WhatsApp')
    ).toBeInTheDocument();
  });

  it('clicking checkbox toggles checked state', () => {
    render(<CheckoutForm tenantId="tenant-a" />);

    const checkbox = screen.getByRole('checkbox', { name: /send order updates & tracking link via whatsapp/i });
    expect(checkbox).not.toBeChecked();

    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    fireEvent.click(checkbox);
    expect(checkbox).not.toBeChecked();
  });

  it('associates the label with the checkbox via htmlFor / id so clicking label toggles checkbox', () => {
    render(<CheckoutForm tenantId="tenant-a" />);

    const checkbox = screen.getByRole('checkbox', { name: /send order updates & tracking link via whatsapp/i });
    const label = screen.getByText('Send order updates & tracking link via WhatsApp');

    expect(checkbox).toHaveAttribute('id', 'whatsapp-opt-in');
    expect(label).toHaveAttribute('for', 'whatsapp-opt-in');

    fireEvent.click(label);
    expect(checkbox).toBeChecked();

    fireEvent.click(label);
    expect(checkbox).not.toBeChecked();
  });
});
