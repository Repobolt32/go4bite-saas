import React from 'react';
import { render, screen, fireEvent, waitFor, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { RazorpayOptions } from '@/types/payment';

const mockPush = vi.hoisted(() => vi.fn());
const cart = vi.hoisted(() => ({
  items: [{ id: 'item-1', name: 'Pizza', price: 500, quantity: 1 }] as Array<{
    id: string;
    name: string;
    price: number;
    quantity: number;
  }>,
  totalPrice: 500,
}));
const bootstrap = vi.hoisted(() => ({
  onlineEnabled: true,
  keyId: 'rzp_test_123' as string | null,
  codEnabled: true,
}));
const phoneEligibility = vi.hoisted(() => ({
  success: true,
  codAllowed: true,
  prepaidOnly: false,
}));
const orderActions = vi.hoisted(() => ({
  createOrder: vi.fn(),
  generateRazorpayOrder: vi.fn(),
  verifyPaymentSignature: vi.fn(),
  quoteOrder: vi.fn(),
  cancelOrder: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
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
    items: cart.items,
    totalPrice: cart.totalPrice,
    clearCart: vi.fn(),
    mounted: true,
  }),
}));
vi.mock('@/app/actions/orderActions', () => orderActions);
vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));
vi.mock('@/app/actions/checkoutBootstrapActions', () => ({
  getCheckoutBootstrap: () =>
    Promise.resolve({
      success: true,
      data: {
        payment: { onlinePayEnabled: bootstrap.onlineEnabled, keyId: bootstrap.keyId },
        codEnabled: bootstrap.codEnabled,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    }),
  getPhoneOrderEligibility: () =>
    Promise.resolve(
      phoneEligibility.success
        ? {
            success: true,
            data: {
              codEnabled: bootstrap.codEnabled,
              prepaidOnly: phoneEligibility.prepaidOnly,
              codAllowed: phoneEligibility.codAllowed,
            },
          }
        : { success: false, error: 'eligibility_error' },
    ),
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
vi.mock('@/lib/deliveryFee', async () => {
  const actual = await vi.importActual<typeof import('@/lib/deliveryFee')>('@/lib/deliveryFee');
  return { ...actual, calculateDeliveryFee: () => 0 };
});
vi.mock('@/lib/batch', () => ({
  estimateRoadRoute: () => ({ distanceKm: 0, durationSeconds: 0 }),
}));

import CheckoutForm from '@/components/CheckoutForm';

const TENANT_ID = 'tenant-a';
const CUSTOMER_CACHE_KEY = `resto_customer_v1:${TENANT_ID}`;

const seedCustomer = (lat = 28.5355, lng = 77.391, address = '45 Lake View Road') =>
  localStorage.setItem(
    CUSTOMER_CACHE_KEY,
    JSON.stringify({
      name: 'Priya Sharma',
      phone: '9876543210',
      address,
      lat,
      lng,
      savedAt: Date.now(),
    }),
  );

interface CapturedRazorpay {
  options: RazorpayOptions;
  open: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
}

const installRazorpay = () => {
  const captured: CapturedRazorpay[] = [];
  const ctor = vi.fn().mockImplementation(function (options: RazorpayOptions) {
    const instance = { open: vi.fn(), on: vi.fn() };
    captured.push({ options, ...instance });
    return instance;
  });
  (window as unknown as { Razorpay: unknown }).Razorpay = ctor;
  return { ctor, captured };
};

const removeRazorpay = () => {
  delete (window as unknown as { Razorpay?: unknown }).Razorpay;
};

const upiButton = () => screen.getByRole('button', { name: /Pay using PhonePe UPI/i });
const placeOrderButton = () => screen.getByRole('button', { name: /Place Order/i });

const renderOnlineReady = async () => {
  seedCustomer();
  const razorpay = installRazorpay();
  let view: ReturnType<typeof render>;
  await act(async () => {
    view = render(<CheckoutForm tenantId={TENANT_ID} />);
  });
  await waitFor(() => expect(placeOrderButton()).toBeEnabled());
  return { view: view!, razorpay };
};

describe('CheckoutForm payment buttons on tenant payment config (#142)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    cart.items = [{ id: 'item-1', name: 'Pizza', price: 500, quantity: 1 }];
    cart.totalPrice = 500;
    bootstrap.onlineEnabled = true;
    bootstrap.keyId = 'rzp_test_123';
    bootstrap.codEnabled = true;
    phoneEligibility.success = true;
    phoneEligibility.codAllowed = true;
    phoneEligibility.prepaidOnly = false;
    process.env.NEXT_PUBLIC_APP_BUILD_ID = 'test-build';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response));
    orderActions.quoteOrder.mockResolvedValue({
      success: true,
      data: { total_amount: 500, delivery_fee: 0, distance_km: 0, discount_amount: 0 },
    });
    orderActions.createOrder.mockResolvedValue({ success: true, data: { id: 'order-1', total_amount: 500 } });
    orderActions.generateRazorpayOrder.mockResolvedValue({
      success: true,
      razorpayOrderId: 'rzp_order_1',
      amount: 50000,
      currency: 'INR',
    });
    orderActions.verifyPaymentSignature.mockResolvedValue({ success: true });
    orderActions.cancelOrder.mockResolvedValue({ success: true });
    installRazorpay();
  });

  afterEach(() => {
    cleanup();
    removeRazorpay();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('renders the two-button primary row with exact labels and total', async () => {
    await renderOnlineReady();

    const upi = upiButton();
    const place = placeOrderButton();
    expect(upi).toBeInTheDocument();
    expect(place).toBeInTheDocument();
    expect(place).toHaveTextContent('₹500 TOTAL');
    expect(place).toHaveTextContent('Place Order');
    expect(upi.parentElement).toBe(place.parentElement);
    expect(screen.queryByRole('button', { name: /Pay & Order/i })).toBeNull();
  });

  it('drives online payment visibility strictly from tenant bootstrap, ignoring NEXT_PUBLIC_RAZORPAY_KEY_ID', async () => {
    const prevEnvKey = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_env_should_not_enable_ui';
    bootstrap.onlineEnabled = false;
    bootstrap.keyId = null;
    seedCustomer();

    try {
      let view: ReturnType<typeof render>;
      await act(async () => {
        view = render(<CheckoutForm tenantId={TENANT_ID} />);
      });
      await waitFor(() => expect(screen.getByText('Online payment is disabled')).toBeInTheDocument());
      expect(screen.queryByRole('button', { name: /Pay using PhonePe UPI/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /Place Order/i })).toBeNull();
      expect(screen.queryByText('Sandbox Mode')).toBeNull();
      view!.unmount();
    } finally {
      if (prevEnvKey === undefined) delete process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID;
      else process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = prevEnvKey;
    }
  });

  it('UPI button opens Razorpay Standard Checkout restricted to UPI only with tenant test key', async () => {
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(upiButton());
    });

    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    const options = razorpay.captured[0].options;
    expect(options.key).toBe('rzp_test_123');
    expect(options.method).toEqual({
      upi: true,
      card: false,
      netbanking: false,
      wallet: false,
      emi: false,
      paylater: false,
    });
    expect(Object.keys(options.config?.display?.blocks ?? {})).toEqual(['upi']);
    expect(options.config?.display?.blocks?.upi?.instruments).toEqual([
      {
        method: 'upi',
        protocols: ['vpa'],
        apps: ['google_pay', 'phonepe', 'paytm'],
      },
    ]);
    expect(options.config?.display?.sequence).toEqual(['block.upi']);
    expect(options.config?.display?.preferences?.show_default_blocks).toBe(false);
    expect(screen.getByText('Sandbox Mode')).toBeInTheDocument();
    expect(razorpay.captured[0].open).toHaveBeenCalledTimes(1);
    expect(orderActions.quoteOrder).toHaveBeenCalledTimes(1);
    expect(orderActions.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ payment_method: 'online', idempotency_key: expect.any(String) }),
    );
    expect(orderActions.generateRazorpayOrder).toHaveBeenCalledWith('order-1');
  });

  it('live key hides Sandbox Mode and keeps UPI apps in UPI-only mode', async () => {
    bootstrap.keyId = 'rzp_live_tenant_key';
    const { razorpay } = await renderOnlineReady();

    expect(screen.queryByText('Sandbox Mode')).toBeNull();
    await act(async () => {
      fireEvent.click(upiButton());
    });

    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    const options = razorpay.captured[0].options;
    expect(options.key).toBe('rzp_live_tenant_key');
    expect(options.config?.display?.blocks?.upi?.name).toBe('Pay via UPI');
    expect(options.config?.display?.blocks?.upi?.instruments).toEqual([
      {
        method: 'upi',
        apps: ['google_pay', 'phonepe', 'paytm'],
      },
    ]);
    expect(options.config?.display?.preferences?.show_default_blocks).toBe(false);
  });

  it('Place Order opens the full Razorpay options (not UPI-only)', async () => {
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(placeOrderButton());
    });

    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    const options = razorpay.captured[0].options;
    expect(options.method).toBeUndefined();
    expect(options.config?.display?.preferences?.show_default_blocks).toBe(true);
    expect(orderActions.createOrder).toHaveBeenCalledWith(
      expect.objectContaining({ payment_method: 'online', idempotency_key: expect.any(String) }),
    );
  });

  it('both online buttons are disabled when the cart is empty', async () => {
    cart.items = [];
    cart.totalPrice = 0;
    seedCustomer();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });
    await waitFor(() => expect(upiButton()).toBeInTheDocument());
    expect(upiButton()).toBeDisabled();
    expect(placeOrderButton()).toBeDisabled();
    view!.unmount();
  });

  it('both online buttons are disabled when the location is missing/unconfirmed', async () => {
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });
    await waitFor(() => expect(upiButton()).toBeInTheDocument());
    expect(upiButton()).toBeDisabled();
    expect(placeOrderButton()).toBeDisabled();
    view!.unmount();
  });

  it('both online buttons are disabled until Razorpay SDK is ready', async () => {
    removeRazorpay();
    seedCustomer();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });
    await waitFor(() => expect(upiButton()).toBeInTheDocument());
    expect(upiButton()).toBeDisabled();
    expect(placeOrderButton()).toBeDisabled();
    view!.unmount();
  });

  it('keeps COD as a smaller secondary option below the online primary row', async () => {
    await renderOnlineReady();

    const cod = screen.getByRole('button', { name: /Cash on Delivery/i });
    const row = upiButton().parentElement!;
    expect(cod).toBeEnabled();
    expect(row.compareDocumentPosition(cod) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(placeOrderButton().className).toContain('bg-primary');
    expect(upiButton().className).toContain('border-primary');
    expect(upiButton().className).not.toContain('bg-primary');
    expect(cod.className).toContain('bg-white');
    expect(cod.className).toContain('border-slate-200');
  });

  it('hides COD when tenant codEnabled is false', async () => {
    bootstrap.codEnabled = false;
    await renderOnlineReady();

    expect(screen.queryByRole('button', { name: /Cash on Delivery/i })).toBeNull();
  });

  it('disables COD and shows restriction status when phone eligibility disallows COD', async () => {
    phoneEligibility.codAllowed = false;
    phoneEligibility.prepaidOnly = true;
    await renderOnlineReady();

    await waitFor(() =>
      expect(
        screen.getByText(/Cash on Delivery is unavailable for this phone at this restaurant/i),
      ).toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: /Cash on Delivery/i })).toBeDisabled();
    expect(placeOrderButton()).toBeEnabled();
  });

  it('preserves the online-disabled message and COD availability', async () => {
    bootstrap.onlineEnabled = false;
    bootstrap.keyId = null;
    seedCustomer();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });

    await waitFor(() => expect(screen.getByText('Online payment is disabled')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Pay using PhonePe UPI/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Place Order/i })).toBeNull();
    expect(
      screen.getByText('Online payment is not configured for this restaurant. Pay with Cash on Delivery.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Cash on Delivery/i })).toBeEnabled();
    view!.unmount();
  });

  it('shows ordering-unavailable banner when neither online payment nor COD is available', async () => {
    bootstrap.onlineEnabled = false;
    bootstrap.keyId = null;
    bootstrap.codEnabled = false;
    seedCustomer();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });

    await waitFor(() =>
      expect(screen.getByText('Online ordering is currently unavailable.')).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: /Pay using PhonePe UPI/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Place Order/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Cash on Delivery/i })).toBeNull();
    view!.unmount();
  });

  it('dismissed UPI popup retries through Place Order reusing the created order', async () => {
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(upiButton());
    });
    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    expect(razorpay.captured[0].options.method?.upi).toBe(true);

    await act(async () => {
      razorpay.captured[0].options.modal?.ondismiss?.();
    });

    await waitFor(() => expect(placeOrderButton()).toBeEnabled());
    await act(async () => {
      fireEvent.click(placeOrderButton());
    });
    await waitFor(() => expect(razorpay.captured).toHaveLength(2));

    expect(orderActions.quoteOrder).toHaveBeenCalledTimes(1);
    expect(orderActions.createOrder).toHaveBeenCalledTimes(1);
    expect(orderActions.generateRazorpayOrder).toHaveBeenCalledTimes(2);
    expect(razorpay.captured[1].options.order_id).toBe('rzp_order_1');
    expect(razorpay.captured[1].options.method).toBeUndefined();
  });

  it('retry after a failed order creation reuses the same idempotency key', async () => {
    orderActions.createOrder
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ success: true, data: { id: 'order-1', total_amount: 500 } });
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(upiButton());
    });
    await waitFor(() => expect(orderActions.createOrder).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(placeOrderButton()).toBeEnabled());

    await act(async () => {
      fireEvent.click(placeOrderButton());
    });
    await waitFor(() => expect(orderActions.createOrder).toHaveBeenCalledTimes(2));

    const firstKey = orderActions.createOrder.mock.calls[0][0].idempotency_key;
    const secondKey = orderActions.createOrder.mock.calls[1][0].idempotency_key;
    expect(firstKey).toBeTruthy();
    expect(secondKey).toBe(firstKey);
    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
  });

  it('UPI payment uses the existing signature verification flow and redirects on success', async () => {
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(upiButton());
    });
    await waitFor(() => expect(razorpay.captured).toHaveLength(1));

    const response = {
      razorpay_payment_id: 'pay_1',
      razorpay_order_id: 'rzp_order_1',
      razorpay_signature: 'sig_1',
    };
    await act(async () => {
      await razorpay.captured[0].options.handler(response);
    });

    expect(orderActions.verifyPaymentSignature).toHaveBeenCalledWith(response);
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-1');
  });

  it('price-confirmation consent remembers the UPI flow and reopens UPI-only checkout', async () => {
    orderActions.quoteOrder.mockResolvedValue({
      success: true,
      data: { total_amount: 600, delivery_fee: 0, distance_km: 0, discount_amount: 0 },
    });
    orderActions.createOrder.mockResolvedValue({
      success: true,
      data: { id: 'order-1', total_amount: 600 },
    });
    orderActions.generateRazorpayOrder.mockResolvedValue({
      success: true,
      razorpayOrderId: 'rzp_order_600',
      amount: 60000,
      currency: 'INR',
    });
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(upiButton());
    });

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(orderActions.generateRazorpayOrder).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('price-confirm'));
    });

    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    expect(razorpay.captured[0].options.method?.upi).toBe(true);
    expect(razorpay.captured[0].options.config?.display?.preferences?.show_default_blocks).toBe(false);
  });

  it('price-confirmation consent remembers the full flow and reopens full checkout', async () => {
    orderActions.quoteOrder.mockResolvedValue({
      success: true,
      data: { total_amount: 600, delivery_fee: 0, distance_km: 0, discount_amount: 0 },
    });
    orderActions.createOrder.mockResolvedValue({
      success: true,
      data: { id: 'order-1', total_amount: 600 },
    });
    orderActions.generateRazorpayOrder.mockResolvedValue({
      success: true,
      razorpayOrderId: 'rzp_order_600',
      amount: 60000,
      currency: 'INR',
    });
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(placeOrderButton());
    });

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('price-confirm'));
    });

    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    expect(razorpay.captured[0].options.method).toBeUndefined();
    expect(razorpay.captured[0].options.config?.display?.preferences?.show_default_blocks).toBe(true);
  });

  it('submitting the form opens Razorpay in full mode, not UPI-only', async () => {
    const { razorpay } = await renderOnlineReady();
    expect(placeOrderButton()).toHaveAttribute('type', 'submit');
    expect(upiButton()).toHaveAttribute('type', 'button');

    const form = placeOrderButton().closest('form');
    expect(form).not.toBeNull();
    await act(async () => {
      fireEvent.submit(form!);
    });

    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    const options = razorpay.captured[0].options;
    expect(options.method).toBeUndefined();
    expect(options.config?.display?.preferences?.show_default_blocks).toBe(true);
    expect(orderActions.quoteOrder).toHaveBeenCalledTimes(1);
    expect(orderActions.createOrder).toHaveBeenCalledTimes(1);
  });

  it('changing the delivery address after a dismissed popup creates a fresh order', async () => {
    orderActions.createOrder
      .mockResolvedValueOnce({ success: true, data: { id: 'order-1', total_amount: 500 } })
      .mockResolvedValueOnce({ success: true, data: { id: 'order-2', total_amount: 500 } });
    orderActions.generateRazorpayOrder.mockImplementation((orderId: string) =>
      Promise.resolve({
        success: true,
        razorpayOrderId: `rzp_${orderId}`,
        amount: 50000,
        currency: 'INR',
      }),
    );
    const { razorpay } = await renderOnlineReady();

    await act(async () => {
      fireEvent.click(upiButton());
    });
    await waitFor(() => expect(razorpay.captured).toHaveLength(1));
    await act(async () => {
      razorpay.captured[0].options.modal?.ondismiss?.();
    });
    await waitFor(() => expect(placeOrderButton()).toBeEnabled());

    await act(async () => {
      fireEvent.click(screen.getByTestId('delivery-location-row'));
    });
    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), {
      target: { value: '99 New Park Avenue' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => {
      fireEvent.click(placeOrderButton());
    });
    await waitFor(() => expect(razorpay.captured).toHaveLength(2));

    expect(orderActions.quoteOrder).toHaveBeenCalledTimes(2);
    expect(orderActions.createOrder).toHaveBeenCalledTimes(2);
    expect(orderActions.generateRazorpayOrder).toHaveBeenNthCalledWith(1, 'order-1');
    expect(orderActions.generateRazorpayOrder).toHaveBeenNthCalledWith(2, 'order-2');
    expect(orderActions.createOrder.mock.calls[1][0]).toEqual(
      expect.objectContaining({ delivery_address: '99 New Park Avenue' }),
    );
    expect(orderActions.cancelOrder).toHaveBeenCalledWith(
      'order-1',
      expect.stringContaining('Delivery details changed'),
    );
    const firstKey = orderActions.createOrder.mock.calls[0][0].idempotency_key;
    const secondKey = orderActions.createOrder.mock.calls[1][0].idempotency_key;
    expect(secondKey).toBeTruthy();
    expect(secondKey).not.toBe(firstKey);
  });

  it('accepts finite lat/lng of 0 as a valid confirmed location', async () => {
    seedCustomer(0, 0, 'Prime Meridian Road');
    installRazorpay();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });
    await waitFor(() => expect(screen.getByTestId('delivery-location-row')).toHaveTextContent('Prime Meridian Road'));

    const cod = screen.getByRole('button', { name: /Cash on Delivery/i });
    expect(cod).toBeEnabled();
    await act(async () => {
      fireEvent.click(cod);
    });
    await waitFor(() =>
      expect(orderActions.createOrder).toHaveBeenCalledWith(expect.objectContaining({ lat: 0, lng: 0 })),
    );
    view!.unmount();
  });

  it('requires a valid delivery address (5–500 chars) before enabling payment buttons', async () => {
    seedCustomer(28.5355, 77.391, 'No');
    installRazorpay();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });
    await waitFor(() => expect(upiButton()).toBeInTheDocument());

    expect(placeOrderButton()).toBeDisabled();
    expect(upiButton()).toBeDisabled();
    expect(screen.getByRole('button', { name: /Cash on Delivery/i })).toBeDisabled();
    view!.unmount();
  });

  it('blocks form submission with an invalid delivery address before any quote or order call', async () => {
    seedCustomer(28.5355, 77.391, 'No');
    installRazorpay();
    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId={TENANT_ID} />);
    });
    await waitFor(() => expect(placeOrderButton()).toBeInTheDocument());

    const form = placeOrderButton().closest('form')!;
    await act(async () => {
      fireEvent.submit(form);
    });

    expect(
      await screen.findByText('Please enter your complete delivery address (5–500 characters).'),
    ).toBeInTheDocument();
    expect(orderActions.quoteOrder).not.toHaveBeenCalled();
    expect(orderActions.createOrder).not.toHaveBeenCalled();
    expect(orderActions.generateRazorpayOrder).not.toHaveBeenCalled();
    view!.unmount();
  });
});
