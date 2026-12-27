import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';
import HeaderLocationChip from '@/components/HeaderLocationChip';
import CheckoutForm from '@/components/CheckoutForm';
import { findAddressByCoords } from '@/lib/addressBook';
import { readCustomerCache } from '@/lib/customerCache';
import { quoteDeliveryFee } from '@/app/actions/distanceActions';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const addressBookKey = (tenantId: string) => `resto_addresses_v1:${tenantId}`;
const customerCacheKey = (tenantId: string) => `resto_customer_v1:${tenantId}`;

const renderedScriptIds = vi.hoisted(() => [] as string[]);

vi.mock('next/script', () => ({
  default: ({ id }: { id?: string }) => {
    if (id) renderedScriptIds.push(id);
    return null;
  },
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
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

vi.mock('@/hooks/useCart', () => ({
  useCart: () => ({
    items: [{ id: 'item-1', name: 'Butter Chicken', price: 450, quantity: 1 }],
    totalPrice: 450,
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
  address = HOME.address,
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

const openChipSheet = async () => {
  await act(async () => {
    fireEvent.click(screen.getByTestId('header-location-chip'));
  });
  return screen.getByTestId('add-address-sheet');
};

describe('Header location chip (#141)', () => {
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
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response));
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.unstubAllGlobals();
    delete (window as unknown as { google?: unknown }).google;
  });

  it('returns null when tenantId is null and ignores legacy global keys', () => {
    localStorage.setItem('resto_addresses_v1', JSON.stringify([HOME]));
    localStorage.setItem(
      'resto_customer_v1',
      JSON.stringify({ name: 'Legacy', phone: '9999999999', address: HOME.address, lat: HOME.lat, lng: HOME.lng, savedAt: Date.now() }),
    );
    const { container } = render(<HeaderLocationChip tenantId={null} variant="dark" />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByTestId('header-location-chip')).toBeNull();
  });

  it('shows Choose location when empty, then saved label or cached address on hydration without reading another tenant', () => {
    seedBookFor(TENANT_B, TENANT_B_HOME);
    seedCustomer(TENANT_B_HOME.lat, TENANT_B_HOME.lng, TENANT_B_HOME.address, TENANT_B);

    const first = render(<HeaderLocationChip tenantId={TENANT_A} variant="dark" />);
    const chip = screen.getByTestId('header-location-chip');
    expect(chip).toHaveTextContent('Choose location');
    expect(chip.className).toContain('text-white');
    first.unmount();

    seedCustomer(28.5355, 77.391, '221B Baker Street', TENANT_A);
    const second = render(<HeaderLocationChip tenantId={TENANT_A} variant="light" />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at 221B Baker Street');
    expect(screen.getByTestId('header-location-chip').className).toContain('text-gray-900');
    second.unmount();

    seedBook(HOME);
    const third = render(<HeaderLocationChip tenantId={TENANT_A} variant="dark" />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at Home');

    // Switching tenantId reads the target tenant's storage or resets when empty
    third.rerender(<HeaderLocationChip tenantId={TENANT_B} variant="dark" />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at Villa');

    third.rerender(<HeaderLocationChip tenantId="tenant-c" variant="dark" />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Choose location');
  });

  it('ignores an invalid cached address during hydration and falls back to saved book or Choose location', () => {
    seedCustomer(28.5355, 77.391, 'A', TENANT_A);
    const first = render(<HeaderLocationChip tenantId={TENANT_A} variant="dark" />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Choose location');
    first.unmount();

    seedBook(HOME);
    render(<HeaderLocationChip tenantId={TENANT_A} variant="dark" />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at Home');
  });

  it('opens the shared Add Address sheet without prompting geolocation or loading Google Maps until an explicit action', async () => {
    installGoogleMaps();
    const getCurrentPosition = vi.fn((success: (p: unknown) => void) => {
      success({ coords: { latitude: 28.5355, longitude: 77.391 } });
    });
    installGeolocation(getCurrentPosition);

    render(<HeaderLocationChip tenantId={TENANT_A} variant="light" />);
    const dialog = await openChipSheet();

    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('heading', { name: /Add Address/i })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /Use current location/i })).toBeInTheDocument();
    expect(getCurrentPosition).not.toHaveBeenCalled();
    expect(renderedScriptIds).not.toContain('google-maps-js');
    expect(mapCtor).not.toHaveBeenCalled();
    expect(screen.queryByTestId('delivery-map')).toBeNull();

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: /Use current location/i }));
    });

    await waitFor(() => {
      expect(getCurrentPosition).toHaveBeenCalled();
      expect(renderedScriptIds).toContain('google-maps-js');
    });
    expect(mapCtor).toHaveBeenCalledTimes(1);
  });

  it('portals the sheet backdrop and dialog to document.body outside the header stacking context', async () => {
    render(
      <header data-testid="header-container" className="absolute z-50">
        <HeaderLocationChip tenantId={TENANT_A} variant="light" />
      </header>,
    );
    await openChipSheet();

    const dialog = screen.getByTestId('add-address-sheet');
    const backdrop = screen.getByTestId('address-sheet-backdrop');
    const header = screen.getByTestId('header-container');
    expect(header.contains(dialog)).toBe(false);
    expect(header.contains(backdrop)).toBe(false);
    expect(dialog.closest('[data-testid="header-container"]')).toBeNull();
    expect(backdrop.parentElement).toBe(document.body);
    expect(dialog.parentElement).toBe(backdrop);
    expect(document.body.contains(dialog)).toBe(true);
  });

  it('ignores a partial typed address after confirming a pin and persists once a valid address is entered', async () => {
    installGoogleMaps();
    installGeolocation((success) => {
      success({ coords: { latitude: 28.5355, longitude: 77.391 } });
    });

    render(<HeaderLocationChip tenantId={TENANT_A} variant="dark" />);
    await openChipSheet();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Use current location/i }));
    });
    await waitFor(() => {
      expect(screen.getByText('Location Verified (In Range)')).toBeInTheDocument();
    });
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Choose location');
    expect(readCustomerCache(TENANT_A)).toBeNull();

    const textarea = screen.getByLabelText(/Complete Delivery Address/i);
    fireEvent.change(textarea, { target: { value: 'A' } });
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Choose location');
    expect(readCustomerCache(TENANT_A)).toBeNull();

    fireEvent.change(textarea, { target: { value: '221B Baker Street' } });
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at 221B Baker Street');
    expect(readCustomerCache(TENANT_A)).toMatchObject({
      address: '221B Baker Street',
      lat: 28.5355,
      lng: 77.391,
    });
    expect(readCustomerCache(TENANT_B)).toBeNull();
  });

  it('selecting a saved address persists it to tenant cache so checkout hydrates it without a new quote or map load', async () => {
    seedBook(HOME, OFFICE);
    seedCustomer(OFFICE.lat, OFFICE.lng, OFFICE.address, TENANT_A);

    render(<HeaderLocationChip tenantId={TENANT_A} variant="dark" feeConfig={{ perKmRate: 12 }} />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at Office');

    await openChipSheet();
    await act(async () => {
      fireEvent.click(screen.getByTestId(`address-radio-${HOME.id}`));
    });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('add-address-sheet')).not.toBeVisible();
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at Home');
    expect(readCustomerCache(TENANT_A)).toMatchObject({
      name: 'John Doe',
      phone: '9876543210',
      address: HOME.address,
      lat: HOME.lat,
      lng: HOME.lng,
    });
    expect(readCustomerCache(TENANT_B)).toBeNull();
    expect(quoteDeliveryFee).not.toHaveBeenCalled();
    expect(renderedScriptIds).not.toContain('google-maps-js');

    renderedScriptIds.length = 0;
    await act(async () => {
      render(<CheckoutForm tenantId={TENANT_A} feeConfig={{ perKmRate: 12 }} />);
    });

    const row = screen.getByTestId('delivery-location-row');
    expect(row).toHaveTextContent(/Delivery at Home/i);
    expect(row).toHaveTextContent(HOME.address);
    expect(screen.getByText(/fee is exact/i)).toBeInTheDocument();
    expect(screen.getAllByText(/₹60(\.00)?/).length).toBeGreaterThan(0);
    expect(quoteDeliveryFee).not.toHaveBeenCalled();
    expect(renderedScriptIds).not.toContain('google-maps-js');
  });

  it('saving a new address from the chip persists it to tenant storage so checkout starts with it and does not quote again', async () => {
    installGoogleMaps();

    render(<HeaderLocationChip tenantId={TENANT_A} variant="dark" feeConfig={{ perKmRate: 12 }} />);
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Choose location');

    await openChipSheet();
    fireEvent.change(screen.getByLabelText(/Complete Delivery Address/i), {
      target: { value: '221B Baker Street' },
    });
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

    fireEvent.click(screen.getByRole('button', { name: 'Work' }));
    await act(async () => {
      fireEvent.click(screen.getByTestId('save-address-row'));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByTestId('add-address-sheet')).not.toBeVisible();
    });

    const saved = findAddressByCoords(TENANT_A, 28.5355, 77.391);
    expect(saved).not.toBeNull();
    expect(saved!.label).toBe('Work');
    expect(saved!.distanceKm).toBe(5.53);
    expect(findAddressByCoords(TENANT_B, 28.5355, 77.391)).toBeNull();
    expect(screen.getByTestId('header-location-chip')).toHaveTextContent('Delivery at Work');
    expect(readCustomerCache(TENANT_A)).toMatchObject({
      address: '221B Baker Street',
      lat: 28.5355,
      lng: 77.391,
    });
    expect(readCustomerCache(TENANT_B)).toBeNull();

    const callsAfterSave = (quoteDeliveryFee as ReturnType<typeof vi.fn>).mock.calls.length;
    renderedScriptIds.length = 0;
    await act(async () => {
      render(<CheckoutForm tenantId={TENANT_A} feeConfig={{ perKmRate: 12 }} />);
    });

    expect(screen.getByTestId('delivery-location-row')).toHaveTextContent(/Delivery at Work/i);
    expect(screen.getByText(/fee is exact/i)).toBeInTheDocument();
    expect(quoteDeliveryFee).toHaveBeenCalledTimes(callsAfterSave);
    expect(renderedScriptIds).not.toContain('google-maps-js');
  });
});
