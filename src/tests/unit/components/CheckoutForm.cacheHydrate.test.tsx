import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import React from 'react';
import CheckoutForm from '@/components/CheckoutForm';
import { isValidCustomerCache, saveCustomerCache } from '@/lib/customerCache';

const CUSTOMER_CACHE_KEY = 'resto_customer_v1:tenant-a';
const LEGACY_PHONE_KEY = 'customer_phone';

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/script', () => ({
  default: () => null,
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: (_t: unknown, prop: string) =>
        prop === 'button'
          ? ({ children, ...p }: { children: React.ReactNode }) =>
              React.createElement('button', p, children)
          : prop === 'div'
          ? ({ children, ...p }: { children: React.ReactNode }) =>
              React.createElement('div', p, children)
          : ({ children }: { children: React.ReactNode }) => children,
    }
  ),
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

const mockClearCart = vi.fn();
vi.mock('@/hooks/useCart', () => ({
  useCart: () => ({
    items: [{ id: 'item-1', name: 'Butter Chicken', price: 450, quantity: 1 }],
    totalPrice: 450,
    clearCart: mockClearCart,
    mounted: true,
  }),
}));

const mockCreateOrder = vi.fn();
const mockGenerateRazorpayOrder = vi.fn();
const mockVerifyPaymentSignature = vi.fn();
const mockQuoteOrder = vi.fn();
const mockCancelOrder = vi.fn();

vi.mock('@/app/actions/orderActions', () => ({
  createOrder: (...args: unknown[]) => mockCreateOrder(...args),
  generateRazorpayOrder: (...args: unknown[]) => mockGenerateRazorpayOrder(...args),
  verifyPaymentSignature: (...args: unknown[]) => mockVerifyPaymentSignature(...args),
  quoteOrder: (...args: unknown[]) => mockQuoteOrder(...args),
  cancelOrder: (...args: unknown[]) => mockCancelOrder(...args),
}));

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
  getActiveOffers: vi.fn().mockResolvedValue({ success: true, data: [] }),
}));

vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: vi.fn().mockResolvedValue({ success: true, data: null }),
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
  return { ...actual, calculateDeliveryFee: () => 30 };
});

describe('GAP-4 [C4.1 - C4.4]: CheckoutForm Customer Address Cache & Hydration', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it('validates customer cache payload correctly', () => {
    const valid = {
      name: 'John Doe',
      phone: '9876543210',
      address: 'Connaught Place, New Delhi',
      lat: 28.6139,
      lng: 77.2090,
      savedAt: Date.now(),
    };
    expect(isValidCustomerCache(valid)).toBe(true);

    // null coords valid
    expect(isValidCustomerCache({ ...valid, lat: null, lng: null })).toBe(true);

    // out-of-bounds lat
    expect(isValidCustomerCache({ ...valid, lat: 91 })).toBe(false);
    expect(isValidCustomerCache({ ...valid, lat: -91 })).toBe(false);

    // out-of-bounds lng
    expect(isValidCustomerCache({ ...valid, lng: 181 })).toBe(false);
    expect(isValidCustomerCache({ ...valid, lng: -181 })).toBe(false);

    // mismatched coords
    expect(isValidCustomerCache({ ...valid, lat: 28.6, lng: null })).toBe(false);
    expect(isValidCustomerCache({ ...valid, lat: null, lng: 77.2 })).toBe(false);

    // bad types
    expect(isValidCustomerCache({ ...valid, name: 123 })).toBe(false);
    expect(isValidCustomerCache({ ...valid, phone: null })).toBe(false);
    expect(isValidCustomerCache({ ...valid, address: {} })).toBe(false);
    expect(isValidCustomerCache({ ...valid, lat: '28.6' })).toBe(false);
    expect(isValidCustomerCache('string')).toBe(false);
    expect(isValidCustomerCache(null)).toBe(false);
    expect(isValidCustomerCache([])).toBe(false);
  });

  const openSheet = async () => {
    await act(async () => { fireEvent.click(screen.getByTestId('delivery-location-row')); });
  };
  const closeSheet = async () => {
    await act(async () => { fireEvent.click(screen.getByTestId('address-sheet-close')); });
  };

  it('mounts with valid cache: prefills fields, estimates the delivery fee, and keeps the billable map closed', async () => {
    const cached = {
      name: 'Kailash Prasad',
      phone: '9876543210',
      address: 'Flat 402, Sector 15, Rohini',
      lat: 28.7041,
      lng: 77.1025,
      savedAt: Date.now(),
    };
    localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify(cached));
    localStorage.setItem(LEGACY_PHONE_KEY, 'old_phone_to_keep');

    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId="tenant-a" />);
    });

    // Check prefilled inputs: contact fields on the page, address on the location row.
    const nameInput = screen.getByLabelText(/Full Name/i) as HTMLInputElement;
    const phoneInput = screen.getByLabelText(/Phone Number/i) as HTMLInputElement;
    const row = screen.getByTestId('delivery-location-row');

    expect(nameInput.value).toBe('Kailash Prasad');
    expect(phoneInput.value).toBe('9876543210');
    expect(row).toHaveTextContent('Flat 402, Sector 15, Rohini');

    // Check amber info locationStatus
    expect(screen.getByText(/Using your last delivery location — tap the delivery location to adjust the pin/i)).toBeInTheDocument();

    expect(screen.getAllByText(/₹30(\.00)?/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Will be calculated at checkout/i)).toBeNull();

    // The hydrated location is confirmed, but the billable map waits for an
    // explicit request inside the Add Address sheet.
    await openSheet();
    const addressInput = screen.getByLabelText(/Complete Delivery Address/i) as HTMLTextAreaElement;
    expect(addressInput.value).toBe('Flat 402, Sector 15, Rohini');
    expect(screen.queryByText(/Drag the pin to adjust your exact location/i)).toBeNull();
    await closeSheet();

    // Tenant-scoped hydration leaves the legacy key alone
    expect(localStorage.getItem(LEGACY_PHONE_KEY)).toBe('old_phone_to_keep');

    view!.unmount();
  });

  it('leaves contact and address blank when only legacy or another tenant’s cache exists', async () => {
    localStorage.setItem(LEGACY_PHONE_KEY, '9123456789');
    localStorage.setItem('resto_customer_v1', JSON.stringify({
      name: 'Legacy Customer', phone: '9123456789', address: '102 Main Street', lat: null, lng: null, savedAt: 1,
    }));
    localStorage.setItem('resto_customer_v1:tenant-b', JSON.stringify({
      name: 'Other Customer', phone: '9876543210', address: '404 Main Street', lat: null, lng: null, savedAt: 1,
    }));

    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId="tenant-a" />);
    });

    const phoneInput = screen.getByLabelText(/Phone Number/i) as HTMLInputElement;
    const nameInput = screen.getByLabelText(/Full Name/i) as HTMLInputElement;

    expect(phoneInput.value).toBe('');
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Choose delivery location/i);
    await openSheet();
    expect(screen.getByLabelText(/Complete Delivery Address/i)).toHaveValue('');
    await closeSheet();
    expect(nameInput.value).toBe('');
    expect(localStorage.getItem(LEGACY_PHONE_KEY)).toBe('9123456789');

    view!.unmount();
  });

  it('mounts with corrupt JSON cache: discards and removes key, form stays empty, no crash', async () => {
    localStorage.setItem(CUSTOMER_CACHE_KEY, '{invalid-json-content:::');

    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId="tenant-a" />);
    });

    expect(localStorage.getItem(CUSTOMER_CACHE_KEY)).toBeNull();

    const nameInput = screen.getByLabelText(/Full Name/i) as HTMLInputElement;
    const phoneInput = screen.getByLabelText(/Phone Number/i) as HTMLInputElement;
    expect(nameInput.value).toBe('');
    expect(phoneInput.value).toBe('');

    view!.unmount();
  });

  it('mounts with out-of-bounds coordinates: discards and removes key, form stays empty, no crash', async () => {
    const invalidCoords = {
      name: 'Corrupt Coords User',
      phone: '9876543210',
      address: 'Nowhere',
      lat: 99.999, // > 90
      lng: 77.1025,
      savedAt: Date.now(),
    };
    localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify(invalidCoords));

    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId="tenant-a" />);
    });

    expect(localStorage.getItem(CUSTOMER_CACHE_KEY)).toBeNull();

    const nameInput = screen.getByLabelText(/Full Name/i) as HTMLInputElement;
    expect(nameInput.value).toBe('');

    view!.unmount();
  });

  it('writes cache on successful COD order: saves payload, excludes payment data and leaves the legacy phone alone', async () => {
    mockCreateOrder.mockResolvedValueOnce({
      success: true,
      data: { id: 'order-cod-test-1' },
    });

    // Seed initial cache with coords so submit button is enabled
    const initial = {
      name: 'Aman Verma',
      phone: '9876543210',
      address: '22 Park Lane',
      lat: 28.5355,
      lng: 77.3910,
      savedAt: Date.now(),
    };
    localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify(initial));
    localStorage.setItem(LEGACY_PHONE_KEY, 'old-legacy-999');

    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId="tenant-a" />);
    });

    // Update name and address (address lives inside the Add Address sheet)
    const nameInput = screen.getByLabelText(/Full Name/i);
    fireEvent.change(nameInput, { target: { value: 'Aman Updated' } });
    await openSheet();
    const addressInput = screen.getByLabelText(/Complete Delivery Address/i);
    fireEvent.change(addressInput, { target: { value: '99 MG Road, Gurgaon' } });
    await closeSheet();

    mockQuoteOrder.mockResolvedValueOnce({ success: true, data: { total_amount: 480, delivery_fee: 30, distance_km: 0, discount_amount: 0 } });
    const codButton = screen.getByRole('button', { name: /Cash on Delivery/i });
    await act(async () => {
      fireEvent.click(codButton);
    });

    expect(mockCreateOrder).toHaveBeenCalledWith(expect.objectContaining({
      customer_name: 'Aman Updated',
      delivery_address: '99 MG Road, Gurgaon',
      payment_method: 'cod',
    }));

    // Verify localStorage payload
    const savedRaw = localStorage.getItem(CUSTOMER_CACHE_KEY);
    expect(savedRaw).not.toBeNull();
    const saved = JSON.parse(savedRaw!);
    expect(saved.name).toBe('Aman Updated');
    expect(saved.phone).toBe('9876543210');
    expect(saved.address).toBe('99 MG Road, Gurgaon');
    expect(saved.lat).toBe(28.5355);
    expect(saved.lng).toBe(77.3910);
    expect(typeof saved.savedAt).toBe('number');

    // Verify payment fields NOT stored
    expect(saved.paymentMethod).toBeUndefined();
    expect(saved.payment_method).toBeUndefined();
    expect(saved.amount).toBeUndefined();

    expect(localStorage.getItem(LEGACY_PHONE_KEY)).toBe('old-legacy-999');

    view!.unmount();
  });

  it('saveCustomerCache does not write when phone or address is empty', () => {
    localStorage.clear();
    saveCustomerCache('tenant-a', {
      name: 'No Phone',
      phone: '',
      address: 'Valid Address',
      lat: 28.5,
      lng: 77.3,
    });
    expect(localStorage.getItem(CUSTOMER_CACHE_KEY)).toBeNull();

    saveCustomerCache('tenant-a', {
      name: 'No Address',
      phone: '9876543210',
      address: '   ',
      lat: 28.5,
      lng: 77.3,
    });
    expect(localStorage.getItem(CUSTOMER_CACHE_KEY)).toBeNull();
  });

  it('writes cache on successful online payment signature verification', async () => {
    mockCreateOrder.mockResolvedValueOnce({
      success: true,
      data: { id: 'order-online-test-1' },
    });
    mockQuoteOrder.mockResolvedValueOnce({ success: true, data: { total_amount: 480, delivery_fee: 30, distance_km: 0, discount_amount: 0 } });
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_123456';
    mockGenerateRazorpayOrder.mockResolvedValueOnce({
      success: true,
      razorpayOrderId: 'rzp_order_test_1',
      amount: 48000,
      currency: 'INR',
    });
    mockVerifyPaymentSignature.mockResolvedValueOnce({
      success: true,
      data: { orderId: 'order-online-test-1' },
    });

    let razorpayOptions: Record<string, unknown> & { handler: (res: unknown) => Promise<void> } | null = null;
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn().mockImplementation(function (options: typeof razorpayOptions) {
      razorpayOptions = options;
      return {
        open: vi.fn(),
        on: vi.fn(),
      };
    });

    const initial = {
      name: 'Priya Sharma',
      phone: '9876543210',
      address: '45 Lake View Road',
      lat: 28.5355,
      lng: 77.3910,
      savedAt: Date.now(),
    };
    localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify(initial));

    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId="tenant-a" />);
    });

    const form = screen.getByRole('button', { name: /Place Order/i }).closest('form')!;
    await act(async () => {
      fireEvent.submit(form);
    });

    expect(mockCreateOrder).toHaveBeenCalled();
    expect(mockGenerateRazorpayOrder).toHaveBeenCalled();
    expect(razorpayOptions).not.toBeNull();

    await act(async () => {
      await razorpayOptions!.handler({
        razorpay_payment_id: 'pay_test_123',
        razorpay_order_id: 'rzp_order_test_1',
        razorpay_signature: 'sig_test_123',
      });
    });

    expect(mockVerifyPaymentSignature).toHaveBeenCalled();

    const savedRaw = localStorage.getItem(CUSTOMER_CACHE_KEY);
    expect(savedRaw).not.toBeNull();
    const saved = JSON.parse(savedRaw!);
    expect(saved.name).toBe('Priya Sharma');
    expect(saved.phone).toBe('9876543210');
    expect(saved.address).toBe('45 Lake View Road');
    expect(saved.lat).toBe(28.5355);
    expect(saved.lng).toBe(77.3910);
    expect(typeof saved.savedAt).toBe('number');

    view!.unmount();
  });

  it('does not navigate when the server reports the payment is being refunded', async () => {
    mockCreateOrder.mockResolvedValueOnce({
      success: true,
      data: { id: 'order-online-refund-1' },
    });
    mockQuoteOrder.mockResolvedValueOnce({
      success: true,
      data: { total_amount: 480, delivery_fee: 30, distance_km: 0, discount_amount: 0 },
    });
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_123456';
    mockGenerateRazorpayOrder.mockResolvedValueOnce({
      success: true,
      razorpayOrderId: 'rzp_order_refund_1',
      amount: 48000,
      currency: 'INR',
    });
    mockVerifyPaymentSignature.mockResolvedValueOnce({
      success: true,
      message: 'Cancelled order — flagged requires_refund',
      data: { outcome: 'refund_pending' },
    });

    let razorpayOptions: Record<string, unknown> & { handler: (res: unknown) => Promise<void> } | null = null;
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn().mockImplementation(function (options: typeof razorpayOptions) {
      razorpayOptions = options;
      return { open: vi.fn(), on: vi.fn() };
    });

    localStorage.setItem(
      CUSTOMER_CACHE_KEY,
      JSON.stringify({
        name: 'Priya Sharma',
        phone: '9876543210',
        address: '45 Lake View Road',
        lat: 28.5355,
        lng: 77.3910,
        savedAt: Date.now(),
      }),
    );

    let view: ReturnType<typeof render>;
    await act(async () => {
      view = render(<CheckoutForm tenantId="tenant-a" />);
    });

    const form = screen.getByRole('button', { name: /Place Order/i }).closest('form')!;
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(razorpayOptions).not.toBeNull();

    await act(async () => {
      await razorpayOptions!.handler({
        razorpay_payment_id: 'pay_refund_1',
        razorpay_order_id: 'rzp_order_refund_1',
        razorpay_signature: 'sig_refund_1',
      });
    });

    expect(screen.getByText(/refund is being processed automatically/i)).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
    view!.unmount();
  });
});
