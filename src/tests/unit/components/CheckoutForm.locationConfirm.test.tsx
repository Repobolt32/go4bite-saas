import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
    form: 'form',
    span: 'span',
    p: 'p',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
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
vi.mock('@/lib/pricing', () => ({ calculateDeliveryFee: () => 0 }));
vi.mock('@/lib/batch', () => ({ estimateRoadRoute: () => ({ distanceKm: 0 }) }));

vi.mock('@/app/actions/checkoutBootstrapActions', () => ({
  getCheckoutBootstrap: vi.fn().mockResolvedValue({
    success: true,
    data: {
      payment: { onlinePayEnabled: true, keyId: 'rzp_test_dummy' },
      codEnabled: true,
      tax: { taxEnabled: false, gstRate: 5 },
      offers: [],
    },
  }),
  getPhoneOrderEligibility: vi.fn().mockResolvedValue({
    success: true,
    data: { codEnabled: true, prepaidOnly: false, codAllowed: true },
  }),
}));

vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: () => Promise.resolve({ success: true, data: [] }),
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

vi.mock('next/script', () => ({ default: () => null }));

import CheckoutForm from '@/components/CheckoutForm';

function mockGeolocationDenied() {
  Object.defineProperty(window.navigator, 'geolocation', {
    value: {
      getCurrentPosition: (
        _success: unknown,
        error: (err: { code: number }) => void
      ) => error({ code: 1 }),
    },
    configurable: true,
  });
}

function fillContactDetails() {
  fireEvent.change(screen.getByPlaceholderText('John Doe'), {
    target: { value: 'Test User' },
  });
  fireEvent.change(screen.getByPlaceholderText('9876543210'), {
    target: { value: '9876543210' },
  });
  fireEvent.change(
    screen.getByPlaceholderText('Complete Address (Flat No, Street, Landmark)'),
    { target: { value: '123 Test Street' } }
  );
}

describe('CheckoutForm unconfirmed fallback location (biz-logic)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createOrderMock.mockResolvedValue({ success: true, data: { id: 'order-1' } });
    mockGeolocationDenied();
  });

  it('geo-denied fallback shows the map so the customer can drag the pin (no dead end)', async () => {
    render(<CheckoutForm tenantId="tenant-a" />);

    fireEvent.click(screen.getByRole('button', { name: 'Detect Location' }));

    await waitFor(() => {
      expect(
        screen.getByText(/manually drag the map pin/i)
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText(/drag the pin to adjust/i)
    ).toBeInTheDocument();
  });

  it('an unconfirmed fallback pin can never reach createOrder (no wrong-pin orders)', async () => {
    render(<CheckoutForm tenantId="tenant-a" />);

    fireEvent.click(screen.getByRole('button', { name: 'Detect Location' }));

    await waitFor(() => {
      expect(
        screen.getByText(/manually drag the map pin/i)
      ).toBeInTheDocument();
    });

    // Never-adopt-coords: fallback leaves lat/lng null, so the submit buttons
    // stay disabled until the user drags the pin (no wrong-pin orders and no
    // guard-message round-trip — the order path is unreachable, not rejected).
    fillContactDetails();
    const codButton = screen.getByRole('button', { name: /cash on delivery/i });
    expect(codButton).toBeDisabled();
    fireEvent.click(codButton);
    expect(createOrderMock).not.toHaveBeenCalled();
  });
});
