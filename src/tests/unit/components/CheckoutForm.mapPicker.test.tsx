import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import CheckoutForm from '@/components/CheckoutForm';
import { quoteDeliveryFee } from '@/app/actions/distanceActions';
import { createOrder, quoteOrder } from '@/app/actions/orderActions';

const ADDRESS_BOOK_KEY = 'resto_addresses_v1:tenant-a';
const CUSTOMER_CACHE_KEY = 'resto_customer_v1:tenant-a';

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: vi.fn() }),
}));

const renderedScriptIds = vi.hoisted(() => [] as string[]);
vi.mock('next/script', () => ({
  default: ({ id }: { id?: string }) => {
    if (id) renderedScriptIds.push(id);
    return null;
  },
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: (_t: unknown, prop: string) =>
        prop === 'button'
          ? ({ children, ...p }: { children: React.ReactNode }) => React.createElement('button', p, children)
          : ({ children, ...p }: { children: React.ReactNode }) => React.createElement('div', p, children),
    },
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
      payment: { onlinePayEnabled: false, keyId: null },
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
  getAppSettings: vi.fn().mockResolvedValue({
    success: true,
    data: { delivery_enabled: true, max_delivery_radius: 10 },
  }),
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
vi.mock('@/lib/batch', () => ({
  estimateRoadRoute: () => ({ distanceKm: 4.35, durationSeconds: 700 }),
}));

const HOME = { id: 'a1', label: 'Home', address: 'Flat 402, Sector 15, Rohini', lat: 28.7041, lng: 77.1025, distanceKm: 4.6, savedAt: 1 };
const OFFICE = { id: 'a2', label: 'Office', address: 'Tower B, Cyber Hub', lat: 28.495, lng: 77.089, distanceKm: 6.2, savedAt: 2 };
const seedBook = (...entries: unknown[]) => localStorage.setItem(ADDRESS_BOOK_KEY, JSON.stringify(entries));

const mapCtor = vi.fn(function () {
  return { setCenter: vi.fn() };
});
let dragEndHandler: (() => Promise<void>) | null = null;
let markerPosition = { lat: 28.7041, lng: 77.1025 };
const installGoogleMaps = () => {
  dragEndHandler = null;
  (window as unknown as { google: unknown }).google = {
    maps: {
      Map: mapCtor,
      Marker: vi.fn(function () {
        return {
          addListener: vi.fn((event: string, cb: () => Promise<void>) => {
            if (event === 'dragend') dragEndHandler = cb;
            return { remove: vi.fn() };
          }),
          getPosition: () => ({ lat: () => markerPosition.lat, lng: () => markerPosition.lng }),
          setMap: vi.fn(),
          setPosition: vi.fn(),
        };
      }),
      event: { removeListener: vi.fn() },
    },
  };
};

const mockGeolocationSuccess = (lat: number, lng: number) => {
  Object.defineProperty(window.navigator, 'geolocation', {
    value: {
      getCurrentPosition: (success: (pos: { coords: { latitude: number; longitude: number } }) => void) =>
        success({ coords: { latitude: lat, longitude: lng } }),
    },
    configurable: true,
  });
};

let view: ReturnType<typeof render> | null = null;
const mount = async () => {
  await act(async () => { view = render(<CheckoutForm tenantId="tenant-a" feeConfig={{ perKmRate: 12 }} />); });
  return view!;
};

const latInputValue = () => (document.querySelector('input[name="lat"]') as HTMLInputElement | null)?.value ?? null;
const codButton = () => screen.getByRole('button', { name: /Cash on Delivery/i });

describe('checkout add-address sheet map picker', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    renderedScriptIds.length = 0;
    markerPosition = { lat: 28.7041, lng: 77.1025 };
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      data: { distanceKm: 5.53, deliveryFee: 72 },
    });
    (quoteOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      data: { total_amount: 522, delivery_fee: 72, distance_km: 5.53, discount_amount: 0 },
    });
    (createOrder as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true,
      data: { id: 'order-map-picker', total_amount: 522 },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response));
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    delete (window as unknown as { google?: unknown }).google;
    view?.unmount();
    view = null;
  });

  const openSheet = async () => {
    await act(async () => { fireEvent.click(screen.getByTestId('delivery-location-row')); });
    return screen.getByRole('dialog');
  };
  const closeSheet = async () => {
    await act(async () => { fireEvent.click(screen.getByTestId('address-sheet-close')); });
  };

  it('renders the delivery row, opens the sheet without loading the map, and reveals the picker on request', async () => {
    seedBook(HOME);
    installGoogleMaps();
    const geoSpy = vi.fn();
    Object.defineProperty(window.navigator, 'geolocation', {
      value: { getCurrentPosition: geoSpy },
      configurable: true,
    });
    await mount();

    const row = screen.getByTestId('delivery-location-row');
    expect(row).toHaveTextContent(/Delivery at Home/i);
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();

    await openSheet();
    expect(screen.getByTestId(`address-radio-${HOME.id}`)).toBeInTheDocument();
    expect(screen.getByTestId('open-map-picker')).toBeInTheDocument();
    expect(geoSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId('delivery-map')).toBeNull();
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();

    await act(async () => { fireEvent.click(screen.getByTestId('open-map-picker')); });
    expect(screen.getByTestId('delivery-map')).toBeInTheDocument();
    expect(renderedScriptIds).toContain('google-maps-js');
    expect(mapCtor).toHaveBeenCalledTimes(1);
  });

  it('keeps Use current location available with its exact label and button role, and it opens the picker', async () => {
    installGoogleMaps();
    mockGeolocationSuccess(28.5355, 77.391);
    await mount();
    await openSheet();

    const detectButton = screen.getByRole('button', { name: 'Use current location' });
    expect(detectButton).toBeEnabled();
    expect(renderedScriptIds).not.toContain('google-maps-js');

    await act(async () => { fireEvent.click(detectButton); });

    await waitFor(() => {
      expect(screen.getByText(/Location Verified \(In Range\)/)).toBeInTheDocument();
    });
    expect(latInputValue()).toBe('28.5355');
    expect(latInputValue()).not.toBeNull();
    expect(screen.getByTestId('delivery-map')).toBeInTheDocument();
    expect(renderedScriptIds).toContain('google-maps-js');
    expect(screen.getAllByText(/₹72(\.00)?/).length).toBeGreaterThan(0);
  });

  it('a deliberate pin drop sets coordinates and fee, and unblocks submit with the typed address', async () => {
    installGoogleMaps();
    await mount();

    fireEvent.change(screen.getByPlaceholderText('John Doe'), { target: { value: 'Pin Customer' } });
    fireEvent.change(screen.getByPlaceholderText('9876543210'), { target: { value: '9876543210' } });
    await openSheet();
    fireEvent.change(
      screen.getByPlaceholderText('Complete Address (Flat No, Street, Landmark)'),
      { target: { value: '123 Pin Street' } },
    );
    expect(codButton()).toBeDisabled();

    await act(async () => { fireEvent.click(screen.getByTestId('open-map-picker')); });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());

    markerPosition = { lat: 28.5355, lng: 77.391 };
    await act(async () => { await dragEndHandler!(); });

    await waitFor(() => {
      expect(screen.getByText(/Location Verified & Fee Updated/)).toBeInTheDocument();
    });
    expect(latInputValue()).toBe('28.5355');
    expect(screen.getAllByText(/₹72(\.00)?/).length).toBeGreaterThan(0);
    expect(
      (screen.getByLabelText(/Complete Delivery Address/i) as HTMLTextAreaElement).value,
    ).toBe('123 Pin Street');
    await closeSheet();
    expect(codButton()).toBeEnabled();

    await act(async () => { fireEvent.click(codButton()); });

    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(createOrder).toHaveBeenCalledWith(expect.objectContaining({
      customer_name: 'Pin Customer',
      customer_phone: '9876543210',
      delivery_address: '123 Pin Street',
      lat: 28.5355,
      lng: 77.391,
      total_amount: 522,
      payment_method: 'cod',
    }));
    expect(mockPush).toHaveBeenCalledWith('/checkout/success?order_id=order-map-picker');
  });

  it('selecting a saved address card never loads the map; only Pick on map does', async () => {
    seedBook(HOME, OFFICE);
    installGoogleMaps();
    await mount();

    await openSheet();
    fireEvent.click(screen.getByTestId(`address-radio-${HOME.id}`));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/fee is exact/i)).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-map')).toBeNull();
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();

    await openSheet();
    await act(async () => { fireEvent.click(screen.getByTestId('open-map-picker')); });

    expect(renderedScriptIds).toContain('google-maps-js');
    expect(screen.getByTestId('delivery-map')).toBeInTheDocument();
  });

  it('a cached last-used location does not preload the map either', async () => {
    localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify({
      name: 'Cached Customer',
      phone: '9876543210',
      address: 'Cached Address',
      lat: 28.5355,
      lng: 77.391,
      savedAt: Date.now(),
    }));
    installGoogleMaps();
    await mount();

    expect(screen.getByText(/Using your last delivery location/i)).toBeInTheDocument();
    expect(screen.queryByTestId('delivery-map')).toBeNull();
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();

    await openSheet();
    expect(screen.queryByTestId('delivery-map')).toBeNull();
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByTestId('open-map-picker')); });

    expect(screen.getByTestId('delivery-map')).toBeInTheDocument();
    expect(renderedScriptIds).toContain('google-maps-js');
  });

  it('a dragged pin shows a loading state and only updates the fee once the quote resolves', async () => {
    seedBook(HOME);
    installGoogleMaps();
    await mount();
    expect(screen.getAllByText(/₹60(\.00)?/).length).toBeGreaterThan(0);

    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());

    let resolveQuote!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      resolveQuote = resolve;
    });
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending);

    markerPosition = { lat: 28.5355, lng: 77.391 };
    let dragPromise!: Promise<void>;
    await act(async () => {
      dragPromise = dragEndHandler!();
    });

    expect(screen.getByText(/Calculating delivery fee for adjusted pin/i)).toBeInTheDocument();
    expect(screen.getAllByText(/₹60(\.00)?/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/₹0(\.00)?/)).toBeNull();

    await act(async () => {
      resolveQuote({ success: true, data: { distanceKm: 5.53, deliveryFee: 72 } });
      await dragPromise;
    });
    await waitFor(() => {
      expect(screen.getByText(/Location Verified & Fee Updated/i)).toBeInTheDocument();
    });
    expect(screen.queryByText(/₹0(\.00)?/)).toBeNull();

    await closeSheet();
    expect(screen.getAllByText(/₹72(\.00)?/).length).toBeGreaterThan(0);
  });

  it('rejects outside_delivery_area from quoteDeliveryFee without falling back to estimateRoadRoute (dragend & detectLocation)', async () => {
    installGoogleMaps();
    mockGeolocationSuccess(28.9, 77.9);
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: false,
      error: 'outside_delivery_area',
    });

    await mount();
    await openSheet();
    fireEvent.change(
      screen.getByPlaceholderText('Complete Address (Flat No, Street, Landmark)'),
      { target: { value: '999 Far Away Road' } },
    );

    // 1. Geolocation detectLocation receives outside_delivery_area
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Use current location' }));
    });
    await waitFor(() => {
      expect(screen.getByTestId('location-status')).toHaveTextContent("Sorry, we don't deliver in this area.");
    });
    expect(latInputValue()).toBeNull();
    expect(screen.queryByTestId('save-address-row')).toBeNull();

    // 2. Pin dragend receives outside_delivery_area (even though estimateRoadRoute returns 4.35km)
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());
    markerPosition = { lat: 28.95, lng: 77.95 };
    await act(async () => {
      await dragEndHandler!();
    });

    await waitFor(() => {
      expect(screen.getByTestId('location-status')).toHaveTextContent("Sorry, we don't deliver in this area.");
    });
    expect(latInputValue()).toBeNull();
    expect(screen.queryByTestId('save-address-row')).toBeNull();

    await closeSheet();
    expect(codButton()).toBeDisabled();
  });
});
