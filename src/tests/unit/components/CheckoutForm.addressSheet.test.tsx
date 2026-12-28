import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';
import CheckoutForm from '@/components/CheckoutForm';
import { findAddressByCoords, readAddressBook } from '@/lib/addressBook';
import { readCustomerCache } from '@/lib/customerCache';
import { quoteDeliveryFee } from '@/app/actions/distanceActions';
import { cancelOrder, createOrder, generateRazorpayOrder, quoteOrder } from '@/app/actions/orderActions';
import { getCheckoutBootstrap } from '@/app/actions/checkoutBootstrapActions';
import { getAppSettings } from '@/app/actions/settingsActions';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const addressBookKey = (tenantId: string) => `resto_addresses_v1:${tenantId}`;
const customerCacheKey = (tenantId: string) => `resto_customer_v1:${tenantId}`;

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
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
vi.mock('@/app/actions/offerActions', () => ({
  getActiveOffers: vi.fn().mockResolvedValue({ success: true, data: [] }),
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
  getRestoCoordinates: () => ({ lat: 28.6, lng: 77.2 }),
}));
vi.mock('@/lib/batch', () => ({
  estimateRoadRoute: vi.fn(() => ({ distanceKm: 4.35, durationSeconds: 700 })),
}));

const HOME = { id: 'a1', label: 'Home', address: 'Flat 402, Sector 15, Rohini', lat: 28.7041, lng: 77.1025, distanceKm: 4.6, savedAt: 1 };
const OFFICE = { id: 'a2', label: 'Office', address: 'Tower B, Cyber Hub', lat: 28.495, lng: 77.089, distanceKm: 6.2, savedAt: 2 };
const TENANT_B_HOME = { id: 'b1', label: 'Villa', address: '99 Lake Road, Tenant B', lat: 28.51, lng: 77.12, distanceKm: 3.1, savedAt: 5 };

const seedBookFor = (tenantId: string, ...entries: unknown[]) =>
  localStorage.setItem(addressBookKey(tenantId), JSON.stringify(entries));
const seedBook = (...entries: unknown[]) => seedBookFor(TENANT_A, ...entries);
const seedCustomer = (
  lat: number,
  lng: number,
  address = 'Flat 402, Sector 15, Rohini',
  tenantId = TENANT_A,
) =>
  localStorage.setItem(
    customerCacheKey(tenantId),
    JSON.stringify({ name: 'John Doe', phone: '9876543210', address, lat, lng, savedAt: Date.now() }),
  );

const mapCtor = vi.fn(function () {
  return { setCenter: vi.fn() };
});
let markerPosition = { lat: 28.5355, lng: 77.391 };
let dragEndHandler: (() => Promise<void>) | null = null;
const installGoogleMaps = () => {
  markerPosition = { lat: 28.5355, lng: 77.391 };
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

const geoMock = { getCurrentPosition: vi.fn() };
const installGeolocation = (
  impl: (success: (p: unknown) => void, error: (e: unknown) => void, opts?: { enableHighAccuracy?: boolean }) => void,
) => {
  geoMock.getCurrentPosition.mockImplementation(impl);
  Object.defineProperty(window.navigator, 'geolocation', {
    value: geoMock,
    configurable: true,
  });
};

let view: ReturnType<typeof render> | null = null;
const mount = async (tenantId: string | null = TENANT_A) => {
  await act(async () => {
    view = render(<CheckoutForm tenantId={tenantId} feeConfig={{ perKmRate: 12 }} />);
  });
  return view!;
};
const openSheet = async () => {
  await act(async () => { fireEvent.click(screen.getByTestId('delivery-location-row')); });
  return screen.getByRole('dialog');
};
const codButton = () => screen.getByRole('button', { name: /Cash on Delivery/i });
const latInputValue = () => (document.querySelector('input[name="lat"]') as HTMLInputElement | null)?.value ?? null;

describe('Checkout Add Address sheet (#140)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.clearAllMocks();
    renderedScriptIds.length = 0;
    geoMock.getCurrentPosition = vi.fn();
    delete (window as unknown as { google?: unknown }).google;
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
      data: { id: 'order-sheet-1', total_amount: 522 },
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

  it('replaces the inline map/address form with a compact location row that opens the sheet', async () => {
    seedBook(HOME);
    await mount();

    const row = screen.getByTestId('delivery-location-row');
    expect(row).toHaveTextContent(/Delivery at Home/i);
    expect(row).toHaveTextContent(HOME.address);
    expect(row).toHaveTextContent(/Change/i);
    expect(screen.queryByTestId('delivery-map-picker')).toBeNull();
    expect(screen.queryByLabelText(/Complete Delivery Address/i)).toBeNull();

    const dialog = await openSheet();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('heading', { name: /Add Address/i })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Use current location/i })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Complete Delivery Address/i)).toBeInTheDocument();
    expect(within(dialog).queryByRole('searchbox')).toBeNull();
    expect(within(dialog).queryByPlaceholderText(/search/i)).toBeNull();
  });

  it('shows Choose delivery location when no address is selected', async () => {
    await mount();
    const row = screen.getByTestId('delivery-location-row');
    expect(row).toHaveTextContent(/Choose delivery location/i);
    expect(row).toHaveTextContent(/Change/i);
  });

  it('opening the sheet neither prompts for geolocation nor loads Google Maps', async () => {
    installGoogleMaps();
    const getCurrentPosition = vi.fn();
    installGeolocation(getCurrentPosition);
    await mount();

    await openSheet();

    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();
    expect(screen.queryByTestId('delivery-map')).toBeNull();
  });

  it('Use current location asks only on tap, tries high accuracy then low accuracy, and resolves the pin/fee via server quote', async () => {
    installGoogleMaps();
    const accuracies: Array<boolean | undefined> = [];
    installGeolocation((success, error, opts) => {
      accuracies.push(opts?.enableHighAccuracy);
      if (opts?.enableHighAccuracy) {
        error({ code: 3 });
      } else {
        success({ coords: { latitude: 28.5355, longitude: 77.391 } });
      }
    });
    await mount();
    await openSheet();
    expect(accuracies).toHaveLength(0);
    expect(quoteDeliveryFee).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Use current location/i }));
    });

    await waitFor(() => {
      expect(screen.getByText('Location Verified (In Range)')).toBeInTheDocument();
    });
    expect(accuracies).toEqual([true, false]);
    expect(quoteDeliveryFee).toHaveBeenCalledWith(28.5355, 77.391);
    expect(screen.getByTestId('delivery-map')).toBeInTheDocument();
    expect(renderedScriptIds).toContain('google-maps-js');
    expect(latInputValue()).toBe('28.5355');
    expect(screen.getAllByText(/₹72(\.00)?/).length).toBeGreaterThan(0);
  });

  it('denied geolocation shows the blocked message and centres the picker on the restaurant without confirming the fallback', async () => {
    installGoogleMaps();
    const accuracies: Array<boolean | undefined> = [];
    installGeolocation((_success, error, opts) => {
      accuracies.push(opts?.enableHighAccuracy);
      error({ code: 1 });
    });
    await mount();
    await openSheet();

    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), { target: { value: '123 Test Street' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Use current location/i }));
    });

    await waitFor(() => {
      expect(screen.getByText(/Location blocked — drag the pin to your delivery address/i)).toBeInTheDocument();
    });
    expect(accuracies).toEqual([true, false]);
    expect(screen.getByTestId('delivery-map')).toBeInTheDocument();
    expect(mapCtor).toHaveBeenCalledTimes(1);
    expect(mapCtor.mock.calls[0][1]).toEqual(expect.objectContaining({
      center: { lat: 28.6, lng: 77.2 },
    }));
    expect(screen.getByText(/Drag the pin to adjust your exact location/i)).toBeInTheDocument();
    expect(latInputValue()).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(codButton()).toBeDisabled();
    expect(createOrder).not.toHaveBeenCalled();
  });

  it('selecting a saved address applies address/coords/exact fee, updates tenant customer cache, confirms location without a server call, and closes the sheet', async () => {
    seedBook(HOME, OFFICE);
    await mount();
    await openSheet();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`address-radio-${HOME.id}`));
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Delivery at Home/i);
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(HOME.address);
    expect(screen.getByText(/fee is exact/i)).toBeInTheDocument();
    expect(screen.getAllByText(/₹60(\.00)?/).length).toBeGreaterThan(0); // ceil(4.6)*12 = 60
    expect(quoteDeliveryFee).not.toHaveBeenCalled();
    expect(readCustomerCache(TENANT_A)).toMatchObject({
      address: HOME.address,
      lat: HOME.lat,
      lng: HOME.lng,
    });
    expect(codButton()).toBeEnabled();
  });

  it('removes a saved address from the tenant sheet without removing the others', async () => {
    seedBook(HOME, OFFICE);
    await mount();
    await openSheet();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`address-remove-${HOME.id}`));
    });

    expect(screen.queryByTestId(`address-radio-${HOME.id}`)).toBeNull();
    expect(screen.getByTestId(`address-radio-${OFFICE.id}`)).toBeInTheDocument();
    expect(readAddressBook(TENANT_A).map((a) => a.id)).toEqual([OFFICE.id]);
  });

  it('manual address: map script loads lazily on picker open, save requires a confirmed pin and valid address, and persists to tenant book via quote', async () => {
    installGoogleMaps();
    await mount();
    await openSheet();

    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), { target: { value: '221B Baker Street' } });
    expect(screen.queryByTestId('save-address-row')).toBeNull();
    expect(screen.queryByTestId('delivery-map')).toBeNull();
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(mapCtor).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('delivery-map')).toBeInTheDocument();
    expect(renderedScriptIds).toContain('google-maps-js');

    await waitFor(() => expect(dragEndHandler).not.toBeNull());
    markerPosition = { lat: 28.5355, lng: 77.391 };
    await act(async () => { await dragEndHandler!(); });
    await waitFor(() => {
      expect(screen.getByText(/Location Verified & Fee Updated/i)).toBeInTheDocument();
    });
    expect(screen.getByTestId('save-address-row')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Work' }));
    expect((screen.getByLabelText(/Save this pin as/i) as HTMLInputElement).value).toBe('Work');

    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const saved = findAddressByCoords(TENANT_A, 28.5355, 77.391);
    expect(saved).not.toBeNull();
    expect(saved!.label).toBe('Work');
    expect(saved!.address).toBe('221B Baker Street');
    expect(saved!.distanceKm).toBe(5.53);
    expect(findAddressByCoords(TENANT_B, 28.5355, 77.391)).toBeNull();
    expect(screen.getByText(/Address saved/i)).toBeInTheDocument();
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Delivery at Work/i);
    expect(codButton()).toBeEnabled();
  });

  it('manual save falls back to the route estimate when the server quote fails', async () => {
    seedCustomer(28.5355, 77.391, '221B Baker Street');
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('route_unavailable'));
    await mount();
    await openSheet();

    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Home' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    const saved = findAddressByCoords(TENANT_A, 28.5355, 77.391);
    expect(saved).not.toBeNull();
    expect(saved!.distanceKm).toBe(4.35);
  });

  it('acts as an accessible dialog: Escape, backdrop and close button close it and focus is trapped', async () => {
    await mount();
    const dialog = await openSheet();
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    );
    expect(focusables.length).toBeGreaterThan(0);
    expect(dialog.contains(document.activeElement)).toBe(true);

    const last = focusables[focusables.length - 1];
    last.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(focusables[0]);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();

    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-backdrop'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('works under React StrictMode: Use current location still resolves and confirms', async () => {
    installGoogleMaps();
    installGeolocation((success) => {
      success({ coords: { latitude: 28.5355, longitude: 77.391 } });
    });
    let strictView: ReturnType<typeof render>;
    await act(async () => {
      strictView = render(
        <React.StrictMode>
          <CheckoutForm tenantId={TENANT_A} feeConfig={{ perKmRate: 12 }} />
        </React.StrictMode>,
      );
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('delivery-location-row'));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Use current location/i }));
    });
    await waitFor(() => {
      expect(screen.getByText('Location Verified (In Range)')).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), {
      target: { value: '123 Test Street' },
    });
    expect(codButton()).toBeEnabled();
    strictView!.unmount();
  });

  it('closing the sheet while a dragged pin quote is pending keeps the previous confirmed location', async () => {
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

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => {
      resolveQuote({ success: true, data: { distanceKm: 5.53, deliveryFee: 72 } });
      await dragPromise;
    });

    const row = screen.getByTestId('delivery-location-row');
    expect(row).toHaveTextContent(/Delivery at Home/i);
    expect(row).toHaveTextContent(HOME.address);
    expect(screen.getAllByText(/₹60(\.00)?/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Location Verified & Fee Updated/i)).toBeNull();
    expect(codButton()).toBeEnabled();
  });

  it('ignores close requests while saving an address and completes the save', async () => {
    seedCustomer(28.5355, 77.391, '221B Baker Street');
    await mount();
    await openSheet();
    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Home' } });

    let resolveQuote!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      resolveQuote = resolve;
    });
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending);

    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });
    expect(screen.getByTestId('address-sheet-close')).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-backdrop'));
    });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeInTheDocument();

    await act(async () => {
      resolveQuote({ success: true, data: { distanceKm: 5.53, deliveryFee: 72 } });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    const saved = findAddressByCoords(TENANT_A, 28.5355, 77.391);
    expect(saved).not.toBeNull();
    expect(saved!.label).toBe('Home');
    expect(screen.getByText(/Address saved/i)).toBeInTheDocument();
    expect(codButton()).toBeEnabled();
  });

  it('reuses a single Google Maps instance and map element across close and reopen', async () => {
    installGoogleMaps();
    await mount();
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(mapCtor).toHaveBeenCalledTimes(1));
    const firstMapEl = screen.getByTestId('delivery-map');

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    expect(screen.getByTestId('delivery-map')).toBe(firstMapEl);
    expect(screen.getByTestId('delivery-map')).toBeVisible();
    expect(mapCtor).toHaveBeenCalledTimes(1);
  });

  it('reopening resets the draft to the current confirmed location and reloads saved addresses', async () => {
    seedBook(HOME, OFFICE);
    await mount();
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId(`address-radio-${HOME.id}`));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    const GYM = { id: 'a3', label: 'Gym', address: '9 Fit Road', lat: 28.6, lng: 77.1, distanceKm: 1.5, savedAt: 3 };
    seedBook(HOME, OFFICE, GYM);

    const reopened = await openSheet();
    expect((within(reopened).getByLabelText(/Complete Delivery Address/i) as HTMLTextAreaElement).value).toBe(HOME.address);
    expect(within(reopened).getByTestId(`address-radio-${HOME.id}`)).toBeChecked();
    expect(within(reopened).getByTestId(`address-radio-${GYM.id}`)).toBeInTheDocument();
  });

  it('publishes an out-of-range drag failure to the parent while the sheet stays open', async () => {
    installGoogleMaps();
    seedCustomer(28.5355, 77.391, '221B Baker Street');
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: true,
      data: { distanceKm: 12, deliveryFee: 0 },
    });
    await mount();
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());

    markerPosition = { lat: 28.8, lng: 77.6 };
    await act(async () => {
      await dragEndHandler!();
    });
    await waitFor(() => {
      expect(screen.getByText(/Sorry, we don't deliver in this area/i)).toBeInTheDocument();
    });
    expect(screen.queryByRole('dialog')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/Sorry, we don't deliver in this area/i)).toBeInTheDocument();
    expect(codButton()).toBeDisabled();
  });

  it('only offers saving when the address is 5..500 characters after trimming', async () => {
    seedCustomer(28.5355, 77.391, '221B Baker Street');
    await mount();
    await openSheet();

    const textarea = screen.getByLabelText(/Complete Delivery Address/i) as HTMLTextAreaElement;
    expect(textarea).toHaveAttribute('maxLength', '500');
    expect(screen.getByTestId('save-address-row')).toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: 'abcd' } });
    expect(screen.queryByTestId('save-address-row')).toBeNull();

    fireEvent.change(textarea, { target: { value: 'a'.repeat(501) } });
    expect(screen.queryByTestId('save-address-row')).toBeNull();

    fireEvent.change(textarea, { target: { value: '  abcde  ' } });
    expect(screen.getByTestId('save-address-row')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Home' }));
    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const saved = findAddressByCoords(TENANT_A, 28.5355, 77.391);
    expect(saved).not.toBeNull();
    expect(saved!.address).toBe('abcde');
  });

  it('resolves out-of-order pin quotes so an older drag cannot overwrite the newer one', async () => {
    installGoogleMaps();
    await mount();
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());

    let resolveA!: (value: unknown) => void;
    let resolveB!: (value: unknown) => void;
    (quoteDeliveryFee as ReturnType<typeof vi.fn>)
      .mockReturnValueOnce(new Promise((resolve) => { resolveA = resolve; }))
      .mockReturnValueOnce(new Promise((resolve) => { resolveB = resolve; }));

    markerPosition = { lat: 28.5355, lng: 77.391 };
    let dragA!: Promise<void>;
    await act(async () => {
      dragA = dragEndHandler!();
    });
    await waitFor(() => expect(quoteDeliveryFee).toHaveBeenCalledWith(28.5355, 77.391));

    markerPosition = { lat: 28.6, lng: 77.2 };
    let dragB!: Promise<void>;
    await act(async () => {
      dragB = dragEndHandler!();
    });
    await waitFor(() => expect(quoteDeliveryFee).toHaveBeenCalledWith(28.6, 77.2));

    await act(async () => {
      resolveB({ success: true, data: { distanceKm: 7, deliveryFee: 84 } });
      await dragB;
    });
    await waitFor(() => {
      expect(screen.getByText(/Location Verified & Fee Updated/i)).toBeInTheDocument();
    });
    expect(latInputValue()).toBe('28.6');

    await act(async () => {
      resolveA({ success: true, data: { distanceKm: 3, deliveryFee: 36 } });
      await dragA;
    });
    expect(latInputValue()).toBe('28.6');
    expect(screen.getByText(/Location Verified & Fee Updated/i)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(screen.getAllByText(/₹84(\.00)?/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/₹36(\.00)?/)).toBeNull();
  });

  it('does not quote an abandoned dragged pin when the sheet closes during settings load', async () => {
    installGoogleMaps();
    await mount();
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());

    let resolveSettings!: (value: unknown) => void;
    (getAppSettings as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      new Promise((resolve) => { resolveSettings = resolve; }),
    );

    markerPosition = { lat: 28.5355, lng: 77.391 };
    let dragPromise!: Promise<void>;
    await act(async () => {
      dragPromise = dragEndHandler!();
    });
    expect(screen.getByText(/Calculating delivery fee for adjusted pin/i)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => {
      resolveSettings({ success: true, data: { delivery_enabled: true, max_delivery_radius: 10 } });
      await dragPromise;
    });
    expect(quoteDeliveryFee).not.toHaveBeenCalled();
  });

  it('aborts a pending save when the selection changes before the quote resolves', async () => {
    seedBook(HOME);
    seedCustomer(HOME.lat, HOME.lng, HOME.address);
    await mount();
    await openSheet();

    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), {
      target: { value: '99 New Park Avenue' },
    });
    fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Work' } });

    let resolveQuote!: (value: unknown) => void;
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockReturnValueOnce(
      new Promise((resolve) => { resolveQuote = resolve; }),
    );

    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });
    expect(screen.getByTestId('address-sheet-close')).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByTestId(`address-radio-${HOME.id}`));
    });
    expect(screen.getByTestId(`address-radio-${HOME.id}`)).toBeChecked();

    await act(async () => {
      resolveQuote({ success: true, data: { distanceKm: 3, deliveryFee: 36 } });
    });

    await waitFor(() => {
      expect(screen.getByTestId('address-sheet-close')).toBeEnabled();
    });
    expect(readAddressBook(TENANT_A).map((a) => a.label)).toEqual(['Home']);
    expect(findAddressByCoords(TENANT_A, HOME.lat, HOME.lng)!.label).toBe('Home');
    expect(screen.getByTestId(`address-radio-${HOME.id}`)).toBeChecked();
    expect(screen.getByLabelText(/Complete Delivery Address/i)).toHaveValue(HOME.address);
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Delivery at Home/i);
  });

  it('isolates saved addresses by tenantId and refuses to expose or save entries when tenantId is null', async () => {
    seedBookFor(TENANT_A, HOME);
    seedBookFor(TENANT_B, TENANT_B_HOME);
    await mount(TENANT_A);

    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Delivery at Home/i);
    expect(screen.queryByText(/Villa/i)).toBeNull();
    const dialogA = await openSheet();
    expect(within(dialogA).getByTestId(`address-radio-${HOME.id}`)).toBeInTheDocument();
    expect(within(dialogA).queryByTestId(`address-radio-${TENANT_B_HOME.id}`)).toBeNull();
    view!.unmount();

    seedCustomer(28.5355, 77.391, '221B Baker Street', TENANT_A);
    await mount(null);
    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Choose delivery location/i);
    const dialogNull = await openSheet();
    expect(within(dialogNull).queryAllByTestId(/address-radio-/)).toHaveLength(0);
    fireEvent.change(within(dialogNull).getByLabelText(/Complete Delivery Address/i), {
      target: { value: '221B Baker Street' },
    });
    expect(within(dialogNull).queryByTestId('save-address-row')).toBeNull();
  });

  it('cancels a stranded pending order when delivery details change after dismissing Razorpay', async () => {
    seedBook(HOME, OFFICE);
    (getCheckoutBootstrap as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: true,
      data: {
        payment: { onlinePayEnabled: true, keyId: 'rzp_test_dummy' },
        codEnabled: true,
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    });
    (quoteOrder as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ success: true, data: { total_amount: 534, delivery_fee: 84, distance_km: 6.2, discount_amount: 0 } })
      .mockResolvedValueOnce({ success: true, data: { total_amount: 510, delivery_fee: 60, distance_km: 4.6, discount_amount: 0 } });
    (createOrder as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ success: true, data: { id: 'order-first', total_amount: 534 } })
      .mockResolvedValueOnce({ success: true, data: { id: 'order-second', total_amount: 510 } });
    (generateRazorpayOrder as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce({ success: true, razorpayOrderId: 'rzp_1', amount: 53400, currency: 'INR', keyId: 'rzp_test_dummy' })
      .mockResolvedValueOnce({ success: true, razorpayOrderId: 'rzp_2', amount: 51000, currency: 'INR', keyId: 'rzp_test_dummy' });
    (cancelOrder as ReturnType<typeof vi.fn>).mockResolvedValue({ success: true });

    let ondismiss: (() => void) | undefined;
    (window as unknown as { Razorpay: unknown }).Razorpay = vi.fn(function (opts: { modal?: { ondismiss?: () => void } }) {
      ondismiss = opts.modal?.ondismiss;
      return { open: vi.fn(), on: vi.fn() };
    });

    await mount(TENANT_A);
    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'John Doe' } });
    fireEvent.change(screen.getByLabelText(/Phone Number/i), { target: { value: '9876543210' } });

    await act(async () => {
      fireEvent.submit(document.querySelector('form')!);
    });
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(ondismiss).toBeDefined();

    await act(async () => {
      ondismiss!();
    });

    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId(`address-radio-${HOME.id}`));
    });
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => {
      fireEvent.submit(document.querySelector('form')!);
    });

    expect(cancelOrder).toHaveBeenCalledWith(
      'order-first',
      'Delivery details changed — order not confirmed by customer',
    );
    expect(createOrder).toHaveBeenCalledTimes(2);
    delete (window as unknown as { Razorpay?: unknown }).Razorpay;
  });

  it('does not fall back to estimateRoadRoute when quoteDeliveryFee returns outside_delivery_area, unconfirming and blocking save', async () => {
    const { estimateRoadRoute } = await import('@/lib/batch');
    installGoogleMaps();
    seedCustomer(28.5355, 77.391, '221B Baker Street');
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: false,
      error: 'outside_delivery_area',
    });

    await mount();
    await openSheet();
    expect(screen.getByTestId('save-address-row')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());

    const estimateCallsBeforeDrag = (estimateRoadRoute as ReturnType<typeof vi.fn>).mock.calls.length;
    markerPosition = { lat: 28.9, lng: 77.9 };
    await act(async () => {
      await dragEndHandler!();
    });

    await waitFor(() => {
      expect(screen.getByTestId('location-status')).toHaveTextContent("Sorry, we don't deliver in this area.");
    });
    expect((estimateRoadRoute as ReturnType<typeof vi.fn>).mock.calls.length).toBe(estimateCallsBeforeDrag);
    expect(latInputValue()).toBeNull();
    expect(screen.queryByTestId('save-address-row')).toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByTestId('address-sheet-close'));
    });
    expect(codButton()).toBeDisabled();
  });

  it('still falls back to estimateRoadRoute when quoteDeliveryFee returns route_unavailable', async () => {
    const { estimateRoadRoute } = await import('@/lib/batch');
    installGoogleMaps();
    (quoteDeliveryFee as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: false,
      error: 'route_unavailable',
    });

    await mount();
    await openSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });
    await waitFor(() => expect(dragEndHandler).not.toBeNull());

    markerPosition = { lat: 28.5355, lng: 77.391 };
    await act(async () => {
      await dragEndHandler!();
    });

    await waitFor(() => {
      expect(screen.getByText(/Location Verified & Fee Updated/i)).toBeInTheDocument();
    });
    expect(estimateRoadRoute).toHaveBeenCalled();
    expect(latInputValue()).toBe('28.5355');
  });
});
