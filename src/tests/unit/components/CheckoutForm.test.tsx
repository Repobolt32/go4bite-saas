/* eslint-disable react/display-name */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import CheckoutForm from '@/components/CheckoutForm';
import { expect, it, describe, vi, beforeEach, afterEach } from 'vitest';

const { mockGetActiveOffers, mockGetCheckoutBootstrap, mockGetPhoneEligibility } = vi.hoisted(() => ({
  mockGetActiveOffers: vi.fn(),
  mockGetCheckoutBootstrap: vi.fn(),
  mockGetPhoneEligibility: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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
vi.mock('@/app/actions/checkoutBootstrapActions', () => ({
  getCheckoutBootstrap: () => mockGetCheckoutBootstrap(),
  getPhoneOrderEligibility: () => mockGetPhoneEligibility(),
}));

vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: mockGetActiveOffers,
}));

vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: vi.fn().mockResolvedValue({ success: true, data: { delivery_enabled: true, max_delivery_radius: 10 } }),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  quoteDeliveryFee: vi.fn().mockResolvedValue({ success: false, error: 'route_unavailable' }),
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 }),
}));

vi.mock('@/lib/deliveryFee', async () => {
  const actual = await vi.importActual<typeof import('@/lib/deliveryFee')>('@/lib/deliveryFee');
  return { ...actual, calculateDeliveryFee: () => 0 };
});
vi.mock('@/lib/batch', () => ({ estimateRoadRoute: () => ({ distanceKm: 0 }) }));
vi.mock('@/lib/validation', () => ({ getRestoCoordinates: () => ({ lat: 28.6, lng: 77.2 }) }));

import { createOrder, generateRazorpayOrder, quoteOrder, cancelOrder } from '@/app/actions/orderActions';

describe('CheckoutForm offers badge (BUG-029)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response));
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_dummy';
    process.env.NEXT_PUBLIC_APP_BUILD_ID = 'test-build';
    function RazorpayBeforeEach() {
      return { open: vi.fn(), on: vi.fn() };
    }
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn(RazorpayBeforeEach) as unknown as typeof window.Razorpay;
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 500, delivery_fee: 0, distance_km: 0, discount_amount: 0 } });
    (cancelOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true });
    mockGetActiveOffers.mockResolvedValue({
      success: true,
      data: [
        { id: 'd1', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: null, end_time: null },
        { id: 'f1', type: 'free_delivery', config: { threshold: 1000 }, active: true, start_time: null, end_time: null },
      ],
    });
    mockGetCheckoutBootstrap.mockResolvedValue({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_dummy' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [
          { id: 'd1', type: 'discount_percent', config: { percent: 10 } },
          { id: 'f1', type: 'free_delivery', config: { threshold: 1000 } },
        ],
      },
    });
    mockGetPhoneEligibility.mockResolvedValue({
      success: true,
      data: { codEnabled: true, prepaidOnly: false, codAllowed: true },
    });
  });
  it('counts only applied offers, not every active offer in the window', async () => {
    mockGetActiveOffers.mockResolvedValue({
      success: true,
      data: [
        { id: 'd1', type: 'discount_percent', config: { percent: 10 }, active: true, start_time: null, end_time: null },
        { id: 'f1', type: 'free_delivery', config: { threshold: 1000 }, active: true, start_time: null, end_time: null },
      ],
    });

    render(<CheckoutForm tenantId="tenant-a" />);

    await screen.findByText(/1 offer applied/);
    expect(screen.queryByText(/2 offers applied/)).toBeNull();
  });
});

describe('price-rise consent (F3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    // preset customer cache so formData has lat/lng and fields prefilled
    localStorage.setItem(
      'resto_customer_v1:tenant-a',
      JSON.stringify({ name: 'John Doe', phone: '9876543210', address: '123 Test St', lat: 24.79, lng: 85.01, savedAt: Date.now() })
    );
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response));
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_dummy';
    process.env.NEXT_PUBLIC_APP_BUILD_ID = 'test-build';
    function RazorpayBeforeEach() {
      return { open: vi.fn(), on: vi.fn() };
    }
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn(RazorpayBeforeEach) as unknown as typeof window.Razorpay;
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 500, delivery_fee: 0, distance_km: 0, discount_amount: 0 } });
    (cancelOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true });
    mockGetCheckoutBootstrap.mockResolvedValue({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_dummy' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    });
    mockGetPhoneEligibility.mockResolvedValue({
      success: true,
      data: { codEnabled: true, prepaidOnly: false, codAllowed: true },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('shows the price-confirmation dialog when the server total exceeds the displayed total', async () => {
    mockGetActiveOffers.mockResolvedValue({ success: true, data: [] });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      data: { id: 'order-1', total_amount: 600 },
    });
    (generateRazorpayOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      razorpayOrderId: 'rzp_123',
      amount: 60000,
      currency: 'INR',
    });
    // window.Razorpay stub per brief inside test body that reaches STEP2
    function RazorpayMock2() {
      return { open: vi.fn(), on: vi.fn() };
    }
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn(RazorpayMock2) as unknown as typeof window.Razorpay;

    render(<CheckoutForm tenantId="tenant-a" />);

    // wait for form to hydrate customer cache
    await waitFor(() => expect(screen.getByDisplayValue('John Doe')).toBeInTheDocument());

    // ensure fields are filled (hydrated) and submit
    // fill fallback if not hydrated
    const nameInput = screen.getByLabelText(/Full Name/i);
    const phoneInput = screen.getByLabelText(/Phone Number/i);
    fireEvent.change(nameInput, { target: { value: 'John Doe' } });
    fireEvent.change(phoneInput, { target: { value: '9876543210' } });
    fireEvent.click(screen.getByTestId('delivery-location-row'));
    fireEvent.change(screen.getByPlaceholderText(/Complete Address/i), { target: { value: '123 Test St' } });
    fireEvent.click(screen.getByTestId('address-sheet-close'));

    const payButton = screen.getByRole('button', { name: /Place Order/i });
    fireEvent.click(payButton);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Pay ₹600/)).toBeInTheDocument();
  });

  it('proceeds to Razorpay only after consent', async () => {
    mockGetActiveOffers.mockResolvedValue({ success: true, data: [] });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      data: { id: 'order-1', total_amount: 600 },
    });
    (generateRazorpayOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      razorpayOrderId: 'rzp_123',
      amount: 60000,
      currency: 'INR',
    });
    const openMock = vi.fn();
    const onMock = vi.fn();
    function RazorpayMock() {
      return { open: openMock, on: onMock };
    }
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn(RazorpayMock) as unknown as typeof window.Razorpay;

    render(<CheckoutForm tenantId="tenant-a" />);
    await waitFor(() => expect(screen.getByDisplayValue('John Doe')).toBeInTheDocument());
    const nameInput = screen.getByLabelText(/Full Name/i);
    const phoneInput = screen.getByLabelText(/Phone Number/i);
    fireEvent.change(nameInput, { target: { value: 'John Doe' } });
    fireEvent.change(phoneInput, { target: { value: '9876543210' } });
    fireEvent.click(screen.getByTestId('delivery-location-row'));
    fireEvent.change(screen.getByPlaceholderText(/Complete Address/i), { target: { value: '123 Test St' } });
    fireEvent.click(screen.getByTestId('address-sheet-close'));

    fireEvent.click(screen.getByRole('button', { name: /Place Order/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    // before consent, should not have called Razorpay yet
    expect(generateRazorpayOrder as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();

    const payConfirm = screen.getByTestId('price-confirm');
    fireEvent.click(payConfirm);

    await waitFor(() => expect(generateRazorpayOrder as ReturnType<typeof vi.fn>).toHaveBeenCalledWith('order-1'));
  });

  it('dismiss closes the dialog and does not initialize payment', async () => {
    mockGetActiveOffers.mockResolvedValue({ success: true, data: [] });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      data: { id: 'order-1', total_amount: 600 },
    });
    (generateRazorpayOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      razorpayOrderId: 'rzp_123',
      amount: 60000,
      currency: 'INR',
    });
    function RazorpayMock2() {
      return { open: vi.fn(), on: vi.fn() };
    }
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn(RazorpayMock2) as unknown as typeof window.Razorpay;

    render(<CheckoutForm tenantId="tenant-a" />);
    await waitFor(() => expect(screen.getByDisplayValue('John Doe')).toBeInTheDocument());
    const nameInput = screen.getByLabelText(/Full Name/i);
    const phoneInput = screen.getByLabelText(/Phone Number/i);
    fireEvent.change(nameInput, { target: { value: 'John Doe' } });
    fireEvent.change(phoneInput, { target: { value: '9876543210' } });
    fireEvent.click(screen.getByTestId('delivery-location-row'));
    fireEvent.change(screen.getByPlaceholderText(/Complete Address/i), { target: { value: '123 Test St' } });
    fireEvent.click(screen.getByTestId('address-sheet-close'));

    fireEvent.click(screen.getByRole('button', { name: /Place Order/i }));
    await screen.findByRole('dialog');

    const cancelBtn = screen.getByTestId('price-cancel');
    fireEvent.click(cancelBtn);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(generateRazorpayOrder as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it('cod: price mismatch shows the dialog BEFORE any order is created', async () => {
    mockGetActiveOffers.mockResolvedValue({ success: true, data: [] });
    (quoteOrder as ReturnType<typeof vi.fn>).mockClear();
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 600, delivery_fee: 0, distance_km: 0, discount_amount: 0 } });
    render(<CheckoutForm tenantId="tenant-a" />);
    await waitFor(() => expect(screen.getByDisplayValue('John Doe')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Cash on Delivery/i }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText(/Continue ₹600/)).toBeInTheDocument();
    expect(createOrder as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(generateRazorpayOrder as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it('cod: cancelling a quote-mismatch dialog places no order and cancels nothing', async () => {
    mockGetActiveOffers.mockResolvedValue({ success: true, data: [] });
    (quoteOrder as ReturnType<typeof vi.fn>).mockClear();
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 600, delivery_fee: 0, distance_km: 0, discount_amount: 0 } });
    render(<CheckoutForm tenantId="tenant-a" />);
    await waitFor(() => expect(screen.getByDisplayValue('John Doe')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Cash on Delivery/i }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByTestId('price-cancel'));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(createOrder as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(cancelOrder as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it('cod: dismissing after order creation cancels the stranded order', async () => {
    mockGetActiveOffers.mockResolvedValue({ success: true, data: [] });
    // quote matches displayed (500) → consent not needed → order IS created…
    (quoteOrder as ReturnType<typeof vi.fn>).mockClear();
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 500, delivery_fee: 0, distance_km: 0, discount_amount: 0 } });
    // …but creation-level check finds a different total → modal with real id
    (createOrder as ReturnType<typeof vi.fn>).mockClear();
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { id: 'order-1', total_amount: 600 } });
    render(<CheckoutForm tenantId="tenant-a" />);
    await waitFor(() => expect(screen.getByDisplayValue('John Doe')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /Cash on Delivery/i }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByTestId('price-cancel'));

    await waitFor(() =>
      expect(cancelOrder as ReturnType<typeof vi.fn>).toHaveBeenCalledWith('order-1', 'Price changed — order not confirmed by customer')
    );
    expect(generateRazorpayOrder as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });
});
