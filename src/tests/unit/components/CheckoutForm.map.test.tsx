/* eslint-disable react/display-name */
import React from 'react';
import { render, act, waitFor, fireEvent, screen } from '@testing-library/react';
import CheckoutForm from '@/components/CheckoutForm';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/script', () => ({ default: () => null }));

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
  quoteDeliveryFee: vi.fn().mockResolvedValue({ success: true, data: { distanceKm: 2.5, deliveryFee: 40 } }),
}));
vi.mock('@/lib/distanceRoutes', () => ({
  getGoogleMapsRouteData: vi.fn(),
}));

vi.mock('@/lib/deliveryFee', async () => {
  const actual = await vi.importActual<typeof import('@/lib/deliveryFee')>('@/lib/deliveryFee');
  return { ...actual, calculateDeliveryFee: () => 0 };
});

vi.mock('@/lib/batch', () => ({ estimateRoadRoute: () => ({ distanceKm: 0 }) }));
vi.mock('@/lib/validation', () => ({ getRestoCoordinates: () => ({ lat: 28.6, lng: 77.2 }) }));

type DragHandler = () => void | Promise<void>;
type LatLng = { lat: number; lng: number };

class FakeMap {
  setCenter = vi.fn();
}

class FakeMarker {
  static instances: FakeMarker[] = [];
  handler: DragHandler | null = null;
  addListener = vi.fn((_event: string, cb: DragHandler) => {
    this.handler = cb;
    return { remove: vi.fn() };
  });
  setPosition = vi.fn();
  setMap = vi.fn();
  position: { lat: () => number; lng: () => number };

  constructor(opts: { position: LatLng }) {
    this.position = {
      lat: () => opts.position.lat,
      lng: () => opts.position.lng,
    };
    FakeMarker.instances.push(this);
  }

  getPosition = () => this.position;
}

let mapCtor: ReturnType<typeof vi.fn>;
let markerCtor: ReturnType<typeof vi.fn>;
let removeListener: ReturnType<typeof vi.fn>;

function dragTo(marker: FakeMarker, lat: number, lng: number): Promise<void> {
  marker.position = { lat: () => lat, lng: () => lng };
  return act(async () => {
    await marker.handler?.();
  });
}

describe('CheckoutForm map lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    FakeMarker.instances.length = 0;
    localStorage.clear();
    localStorage.setItem(
      'resto_customer_v1:tenant-a',
      JSON.stringify({
        name: 'John Doe',
        phone: '9876543210',
        address: '123 Test St',
        lat: 24.79,
        lng: 85.01,
        savedAt: Date.now(),
      })
    );
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_dummy';
    process.env.NEXT_PUBLIC_APP_BUILD_ID = 'test-build';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) } as unknown as Response));

    mapCtor = vi.fn(function () {
      return new FakeMap();
    });
    markerCtor = vi.fn(function (opts: { position: LatLng }) {
      return new FakeMarker(opts);
    });
    removeListener = vi.fn();
    (window as unknown as { google: unknown }).google = {
      maps: {
        Map: mapCtor,
        Marker: markerCtor,
        event: { removeListener },
      },
    };
  });

  afterEach(() => {
    delete (window as unknown as { google?: unknown }).google;
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it('constructs the map once and only recenters on pin moves', async () => {
    const { unmount } = render(<CheckoutForm tenantId="tenant-a" />);

    // The billable map only mounts after an explicit picker request inside the sheet.
    expect(mapCtor).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('delivery-location-row'));
    });
    expect(mapCtor).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(screen.getByTestId('open-map-picker'));
    });

    await waitFor(() => expect(mapCtor).toHaveBeenCalledTimes(1));
    const map = mapCtor.mock.results[0].value as FakeMap;
    const marker = FakeMarker.instances[0];
    expect(marker).toBeDefined();
    expect(marker.handler).not.toBeNull();

    await dragTo(marker, 24.8, 85.02);
    await waitFor(() => expect(map.setCenter).toHaveBeenCalledWith({ lat: 24.8, lng: 85.02 }));
    expect(marker.setPosition).toHaveBeenCalledWith({ lat: 24.8, lng: 85.02 });

    await dragTo(marker, 24.81, 85.03);
    await waitFor(() => expect(map.setCenter).toHaveBeenCalledWith({ lat: 24.81, lng: 85.03 }));

    expect(mapCtor).toHaveBeenCalledTimes(1);
    expect(markerCtor).toHaveBeenCalledTimes(1);

    unmount();
    expect(removeListener).toHaveBeenCalled();
    expect(marker.setMap).toHaveBeenCalledWith(null);
    expect(removeListener.mock.invocationCallOrder[0]).toBeLessThan(
      marker.setMap.mock.invocationCallOrder[0],
    );
  });

  it('does not log raw coordinates to the console while dragging the pin', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const { unmount } = render(<CheckoutForm tenantId="tenant-a" />);
      await act(async () => {
        fireEvent.click(screen.getByTestId('delivery-location-row'));
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId('open-map-picker'));
      });
      await waitFor(() => expect(mapCtor).toHaveBeenCalledTimes(1));

      const marker = FakeMarker.instances[0];
      await dragTo(marker, 24.8, 85.02);

      const rawCoordLogs = logSpy.mock.calls.filter((args) => {
        const text = JSON.stringify(args);
        return /Marker dragged/.test(text) || /"lat"|"lng"|lat=|lng=/.test(text);
      });
      expect(rawCoordLogs).toEqual([]);
      unmount();
    } finally {
      logSpy.mockRestore();
    }
  });
});
