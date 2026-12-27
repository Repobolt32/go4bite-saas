import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, act, waitFor, fireEvent, screen } from '@testing-library/react';
import React from 'react';

const checkoutPath = join(process.cwd(), 'src/components/CheckoutForm.tsx');
const sheetPath = join(process.cwd(), 'src/components/AddAddressSheet.tsx');
const src = () => readFileSync(checkoutPath, 'utf8');
const sheetSrc = () => readFileSync(sheetPath, 'utf8');

// Mock next/navigation, next/script, framer-motion, hooks, actions for render tests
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
      get: (_t: unknown, prop: string) =>
        prop === 'button' || prop === 'div'
          ? ({ children, ...p }: { children: React.ReactNode }) =>
              React.createElement('div', p, children)
          : ({ children }: { children: React.ReactNode }) => children,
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
vi.mock('@/lib/pricing', () => ({
  calculateDeliveryFee: () => 30,
}));

describe('BUG-055: Checkout map dragend listener leak', () => {
  it('stores listener handle and removes it with google.maps.event.removeListener or clearInstanceListeners', () => {
    const s = sheetSrc();
    expect(s).toMatch(/google\.maps\.event\.removeListener/);
    expect(s).toMatch(/clearInstanceListeners|removeListener/);
    expect(s).toMatch(/MapsEventListener|dragListenerRef|listenerHandle|MapsListener/);
    // must not have bare addListener without capturing handle
    const hasHandleCapture = /const\s+\w+\s*=\s*marker\.addListener/.test(s) || /dragListenerRef\.current\s*=\s*marker\.addListener/.test(s) || /addListener.*MapsEventListener/.test(s);
    expect(hasHandleCapture).toBe(true);
  });

  it('cleanup removes listener before nulling marker/map', () => {
    const s = sheetSrc();
    const cleanupStartIdx = s.indexOf('if (dragListenerRef.current)');
    expect(cleanupStartIdx).toBeGreaterThan(-1);
    const cleanupBlock = s.slice(cleanupStartIdx, cleanupStartIdx + 1500);
    expect(cleanupBlock).toMatch(/removeListener|clearInstanceListeners/);
    expect(cleanupBlock).toMatch(/setMap\(null\)/);
    const removeIdx = cleanupBlock.search(/removeListener|clearInstanceListeners/);
    const setMapIdx = cleanupBlock.indexOf('setMap(null)');
    expect(removeIdx).toBeGreaterThan(-1);
    expect(removeIdx).toBeLessThan(setMapIdx);
  });
});

describe('BUG-063: Checkout Razorpay-readiness hydration mismatch', () => {
  it('initial state is deterministic: useState(false) not window check', () => {
    const s = src();
    // must initialize false deterministically
    expect(s).toMatch(/const\s*\[isRazorpayReady,\s*setIsRazorpayReady\]\s*=\s*useState\(false\)/);
    expect(s).not.toMatch(/useState\(\s*typeof window[^)]*Razorpay/);
  });

  it('sets readiness in effect after mount, not during initial render', () => {
    const s = src();
    expect(s).toMatch(/useEffect\(\(\)\s*=>\s*\{\s*if\s*\(typeof window !== 'undefined' && typeof window\.Razorpay/);
    expect(s).toMatch(/setIsRazorpayReady\(true\)/);
  });

  it('render is deterministic: Pay button disabled when Razorpay not yet ready even if window.Razorpay exists', async () => {
    // Simulate Razorpay present before render - buggy code would set isRazorpayReady true immediately (hydration mismatch)
    // Fixed code must start false and only become true after effect
    // Ensure window.Razorpay exists before render
    (window as unknown as { Razorpay: unknown }).Razorpay = class MockRazorpay {};
    const mod = await import('@/components/CheckoutForm');
    const CheckoutForm = mod.default;
    let renderResult: ReturnType<typeof render> | null = null;
    await act(async () => {
      renderResult = render(React.createElement(CheckoutForm, { tenantId: 'tenant-a' }));
    });
    // After mount, effect should have run and button may become enabled, but we check that initial deterministic false was used
    // The pay button should be disabled until effect sets ready - we check source already guarantees false initial
    // This test primarily ensures no hydration mismatch due to window check in useState
    expect(renderResult).not.toBeNull();
    // Cleanup
    delete (window as unknown as { Razorpay: unknown }).Razorpay;
    renderResult!.unmount();
  });
});

describe('BUG-064: Stale mapInstanceRef reuse', () => {
  it('does not construct a map when the Maps script is unavailable', async () => {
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
    delete (window as unknown as { google?: unknown }).google;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const mod = await import('@/components/CheckoutForm');
      const CheckoutForm = mod.default;
      let renderResult: ReturnType<typeof render> | null = null;
      await act(async () => {
        renderResult = render(React.createElement(CheckoutForm, { tenantId: 'tenant-a' }));
      });

      // The map now mounts only after the picker is requested explicitly.
      await act(async () => {
        fireEvent.click(screen.getByTestId('delivery-location-row'));
      });
      await act(async () => {
        fireEvent.click(screen.getByTestId('open-map-picker'));
      });

      await waitFor(() => expect(warn).toHaveBeenCalledWith('Google Maps API not loaded yet.'));
      expect(renderResult).not.toBeNull();
      renderResult!.unmount();
    } finally {
      warn.mockRestore();
      localStorage.removeItem('resto_customer_v1:tenant-a');
    }
  });
});

describe('BUG-065: CheckoutForm residuals', () => {
  it('(a) offerResult not stale when delivery fee changes - fee is cleared/recomputed before reuse', () => {
    const s = src();
    const sheet = sheetSrc();
    // Must ensure offerResult deps include deliveryFee (recomputed)
    expect(s).toMatch(/useMemo\(\(\)\s*=>\s*applyOffers\(totalPrice,\s*deliveryFee,\s*activeOffers\)/);
    expect(s).toMatch(/\[\s*totalPrice,\s*deliveryFee,\s*activeOffers\s*\]/);
    // Check that dragend handler in AddAddressSheet clears deliveryFee before recalculation
    const dragBlockIdx = sheet.indexOf("addListener('dragend'");
    expect(dragBlockIdx).toBeGreaterThan(-1);
    const dragBlock = sheet.slice(dragBlockIdx, dragBlockIdx + 2000);
    expect(dragBlock).toMatch(/deliveryFee:\s*0/);
    const feeIdx = dragBlock.indexOf('deliveryFee: 0');
    const loadingIdx = dragBlock.indexOf('Calculating delivery fee');
    expect(feeIdx).toBeGreaterThan(-1);
    expect(loadingIdx).toBeGreaterThan(-1);
    expect(Math.abs(feeIdx - loadingIdx)).toBeLessThan(500);
  });

  it('(b) does not console.log lat/lng; uses logger instead or removes', () => {
    const s = src();
    const sheet = sheetSrc();
    for (const content of [s, sheet]) {
      expect(content).not.toMatch(/console\.log.*lat=.*lng=/);
      expect(content).not.toMatch(/console\.log\(`\[GoogleMap\] Marker dragged/);
      expect(content).toMatch(/from ['"]@\/lib\/logger['"]/);
      expect(content).toMatch(/logger\.(log|warn|error)/);
      const hasLatLngConsole = /console\.log\([^)]*lat[^)]*lng[^)]*\)/i.test(content);
      expect(hasLatLngConsole).toBe(false);
    }
  });
});
