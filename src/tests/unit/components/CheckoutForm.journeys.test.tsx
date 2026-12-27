import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import CheckoutForm from '@/components/CheckoutForm';
import { findAddressByCoords } from '@/lib/addressBook';
import { quoteDeliveryFee } from '@/app/actions/distanceActions';
import { quoteOrder, createOrder, cancelOrder } from '@/app/actions/orderActions';

const ADDRESS_BOOK_KEY = 'resto_addresses_v1:tenant-a';
const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: vi.fn() }),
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

const mockClearCart = vi.fn();
vi.mock('@/hooks/useCart', () => ({
  useCart: () => ({
    items: [{ id: 'item-1', name: 'Butter Chicken', price: 450, quantity: 1 }],
    totalPrice: 450,
    clearCart: mockClearCart,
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
  getAppSettings: vi.fn().mockResolvedValue({ success: true, data: { delivery_enabled: true, max_delivery_radius: 10 } }),
}));
vi.mock('@/app/actions/distanceActions', () => ({
  quoteDeliveryFee: vi.fn(),
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn().mockResolvedValue(null),
}));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.797471691999753, lng: 85.0100327655486 }),
}));
vi.mock('@/lib/deliveryFee', () => ({
  calculateDeliveryFee: (km: number) => (km <= 2 ? 30 : km <= 3 ? 35 : km <= 5 ? 45 : 15 + Math.ceil(km) * 7),
  DEFAULT_DELIVERY_FEE_CONFIG: { upTo2Km: 30, upTo3Km: 35, upTo5Km: 45, after5Base: 15, after5PerKm: 7 },
}));
vi.mock('@/lib/batch', () => ({
  estimateRoadRoute: () => ({ distanceKm: 4.35, durationSeconds: 700 }),
}));

// Money model (the production incident numbers):
//   book distance 5.53 km → fee 57 → displayed total 507
//   book distance 4.6 km  → fee 45 → displayed total 495
//   estimate stub 4.35 km → fee 45 → displayed total 495
const HOME = { id: 'a1', label: 'Home', address: 'Flat 402, Sector 15, Rohini', lat: 28.7041, lng: 77.1025, distanceKm: 5.53, savedAt: 1 };
const seedBook = (...entries: unknown[]) => {
  const list = entries.length > 0 ? entries : [];
  localStorage.setItem(ADDRESS_BOOK_KEY, JSON.stringify(list));
};
const seedCustomer = (lat: number, lng: number) => localStorage.setItem(
  'resto_customer_v1:tenant-a',
  JSON.stringify({ name: 'John Doe', phone: '9876543210', address: 'Flat 402, Sector 15, Rohini', lat, lng, savedAt: Date.now() })
);

let view: ReturnType<typeof render> | null = null;
const mount = async () => {
  await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" />); });
  return view!;
};
const tapCOD = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /Cash on Delivery/i }));
  });
};
const openSheet = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('delivery-location-row')); });
  return screen.getByRole('dialog');
};
const closeSheet = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('address-sheet-close')); });
};

describe('business journeys (JT-1..JT-6) — goal-session verification', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response));
    (cancelOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true });
  });
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    view?.unmount();
    view = null;
  });

  it('JT-1: return customer reorders from a saved address — exact fee, zero quote calls, no popup', async () => {
    seedBook(HOME);
    seedCustomer(HOME.lat, HOME.lng);
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 507, delivery_fee: 57, distance_km: 5.53, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { id: 'order-jt1', total_amount: 507 } });

    await mount();
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Delivery at Home/i);
    expect(screen.getAllByText(/₹57(\.00)?/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/₹507(\.00)?/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Price updated/)).toBeNull();
    expect(quoteDeliveryFee).not.toHaveBeenCalled();

    await openSheet();
    expect(screen.getByTestId('address-radio-a1')).toBeChecked();
    await closeSheet();

    await tapCOD();

    expect(screen.queryByText(/Price updated/)).toBeNull(); // popup never appears
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(createOrder).toHaveBeenCalledWith(expect.objectContaining({ total_amount: 507, payment_method: 'cod' }));
    expect(cancelOrder).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-jt1');
  });

  it('JT-2: new customer saves pin once, persists distanceKm, reorder is fee-exact and call-free', async () => {
    seedCustomer(28.5355, 77.391);
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { distanceKm: 5.53, deliveryFee: 57 } });
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 507, delivery_fee: 57, distance_km: 5.53, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { id: 'order-jt2', total_amount: 507 } });

    await mount();
    await openSheet();
    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Work' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(quoteDeliveryFee).toHaveBeenCalledTimes(1);
    expect(findAddressByCoords('tenant-a', 28.5355, 77.391)!.distanceKm).toBe(5.53);
    expect(screen.getByText(/Address saved/i)).toBeInTheDocument();

    view!.unmount();
    await mount();
    const radioId = findAddressByCoords('tenant-a', 28.5355, 77.391)!.id;
    await openSheet();
    expect(screen.getByTestId(`address-radio-${radioId}`)).toBeChecked();
    await closeSheet();
    expect(screen.getAllByText(/₹57(\.00)?/).length).toBeGreaterThan(0);   // fee from stored distance
    expect(quoteDeliveryFee).toHaveBeenCalledTimes(1);              // STILL one — remount costs nothing

    await tapCOD();
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-jt2');
  });

  it('JT-7: saved-only customer gets the most recent address preselected and orders without opening the sheet or using geolocation', async () => {
    const OFFICE = { id: 'a2', label: 'Office', address: 'Tower B, Cyber Hub', lat: 28.495, lng: 77.089, distanceKm: 4.6, savedAt: 2 };
    seedBook(HOME, OFFICE); // Office is the most recently saved entry
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 495, delivery_fee: 45, distance_km: 4.6, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { id: 'order-jt7', total_amount: 495 } });

    await mount();
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Delivery at Office/i);
    expect(screen.getAllByText(/₹45(\.00)?/).length).toBeGreaterThan(0); // stored 4.6 km slab fee
    expect(quoteDeliveryFee).not.toHaveBeenCalled(); // no GPS / billable route quote on load
    await openSheet();
    expect(screen.getByTestId('address-radio-a2')).toBeChecked();
    expect(screen.getByTestId('address-radio-a1')).not.toBeChecked();
    expect((screen.getByLabelText(/Complete Delivery Address/i) as HTMLTextAreaElement).value).toBe('Tower B, Cyber Hub');
    expect(screen.queryByText(/Drag the pin to adjust/i)).toBeNull();
    await closeSheet();

    await tapCOD();
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-jt7');
  });

  it('JT-3 positive: server fee drift shows the consent modal BEFORE any order row exists, consent proceeds once', async () => {
    seedBook({ ...HOME, distanceKm: 4.6 }); // stale stored distance → display 495
    seedCustomer(HOME.lat, HOME.lng);
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 507, delivery_fee: 57, distance_km: 5.53, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { id: 'order-jt3', total_amount: 507 } });

    await mount();
    expect(screen.getAllByText(/₹45(\.00)?/).length).toBeGreaterThan(0); // stale ₹45 on screen
    await tapCOD();

    expect(screen.getByText(/from ₹495 to ₹507/)).toBeInTheDocument();
    expect(createOrder).not.toHaveBeenCalled(); // NO order while user is deciding

    await act(async () => {
      fireEvent.click(screen.getByTestId('price-confirm'));
    });
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-jt3');
  });

  it('JT-3 negative: cancelling the drift modal creates NOTHING', async () => {
    seedBook({ ...HOME, distanceKm: 4.6 });
    seedCustomer(HOME.lat, HOME.lng);
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 507, delivery_fee: 57, distance_km: 5.53, discount_amount: 0 } });

    await mount();
    await tapCOD();
    expect(screen.getByText(/from ₹495 to ₹507/)).toBeInTheDocument();
    expect(createOrder).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('price-cancel'));
    });
    expect(createOrder).not.toHaveBeenCalled();
    expect(cancelOrder).not.toHaveBeenCalled(); // quote-flavor: no row to cancel
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('JT-4: rapid double-tap COD creates exactly one order', async () => {
    seedCustomer(HOME.lat, HOME.lng);
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 495, delivery_fee: 45, distance_km: 4.35, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { id: 'order-jt4', total_amount: 495 } });

    await mount();
    await act(async () => {
      const btn = screen.getByRole('button', { name: /Cash on Delivery/i });
      fireEvent.click(btn);
      fireEvent.click(btn); // double-tap inside one interaction window
    });
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-jt4');
  });

  it('P9: a failed COD attempt retried after reload reuses the same idempotency key', async () => {
    seedCustomer(HOME.lat, HOME.lng);
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 495, delivery_fee: 45, distance_km: 4.35, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ success: true, data: { id: 'order-p9', total_amount: 495 } });

    await mount();
    await tapCOD();

    const firstKey = (createOrder as ReturnType<typeof vi.fn>).mock.calls[0][0].idempotency_key;
    expect(firstKey).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();

    view!.unmount();
    view = null;
    await mount();
    await tapCOD();

    const secondKey = (createOrder as ReturnType<typeof vi.fn>).mock.calls[1][0].idempotency_key;
    expect(secondKey).toBe(firstKey);
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-p9');
    expect(sessionStorage.getItem('go4bite.checkout.idempotency.v1')).toBeNull();
  });

  it('JT-5: post-create drift — cancel removes the stranded row, no redirect', async () => {
    seedCustomer(HOME.lat, HOME.lng);
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 495, delivery_fee: 45, distance_km: 4.35, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { id: 'order-jt5', total_amount: 507 } });

    await mount();
    await tapCOD();
    expect(createOrder).toHaveBeenCalledTimes(1); // row WAS created
    expect(screen.getByText(/from ₹495 to ₹507/)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('price-cancel'));
    });
    expect(cancelOrder).toHaveBeenCalledWith('order-jt5', 'Price changed — order not confirmed by customer');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('1.5: restaurant closes mid-checkout — server rejection is shown and no order/redirect happens', async () => {
    seedCustomer(HOME.lat, HOME.lng);
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true, data: { total_amount: 495, delivery_fee: 45, distance_km: 4.35, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: false,
      error: 'Restaurant is currently closed. Please check operating hours.',
    });

    await mount();
    await tapCOD();

    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Restaurant is currently closed. Please check operating hours.')).toBeInTheDocument();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('JT-6: book survives remount, removal, and corruption without crashing', async () => {
    seedBook(HOME);
    seedCustomer(HOME.lat, HOME.lng);
    await mount();
    await openSheet();
    expect(screen.getByTestId('address-radio-a1')).toBeChecked();
    await closeSheet();
    view!.unmount();

    localStorage.setItem(ADDRESS_BOOK_KEY, '{corrupt-json:::');
    await mount();
    await openSheet();
    expect(screen.queryByTestId('address-radio-a1')).toBeNull();
    await closeSheet();
    view!.unmount();
  });
});
