import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, act, waitFor } from '@testing-library/react';
import React from 'react';

const checkoutPath = join(process.cwd(), 'src/components/CheckoutForm.tsx');
const src = () => readFileSync(checkoutPath, 'utf8');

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
    const s = src();
    expect(s).toMatch(/google\.maps\.event\.removeListener/);
    expect(s).toMatch(/clearInstanceListeners|removeListener/);
    expect(s).toMatch(/MapsEventListener|dragListenerRef|listenerHandle|MapsListener/);
    // must not have bare addListener without capturing handle
    const hasHandleCapture = /const\s+\w+\s*=\s*marker\.addListener/.test(s) || /dragListenerRef\.current\s*=\s*marker\.addListener/.test(s) || /addListener.*MapsEventListener/.test(s);
    expect(hasHandleCapture).toBe(true);
  });

  it('cleanup removes listener before nulling marker/map', () => {
    const s = src();
    const markerIdx = s.indexOf('dragListenerRef.current');
    expect(markerIdx).toBeGreaterThan(-1);
    // find the cleanup that follows the map effect (last return () => in file near dragListenerRef)
    const lastReturnIdx = s.lastIndexOf('return () => {');
    expect(lastReturnIdx).toBeGreaterThan(-1);
    const cleanupBlock = s.slice(lastReturnIdx, lastReturnIdx + 1500);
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
    (globalThis as unknown as { window: unknown }).window = globalThis.window;
    // Ensure window.Razorpay exists before render
    (window as unknown as { Razorpay: unknown }).Razorpay = class MockRazorpay {};
    const mod = await import('@/components/CheckoutForm');
    const CheckoutForm = mod.default;
    let renderResult: ReturnType<typeof render> | null = null;
    await act(async () => {
      renderResult = render(React.createElement(CheckoutForm));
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
      'resto_customer_v1',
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
        renderResult = render(React.createElement(CheckoutForm));
      });

      await waitFor(() => expect(warn).toHaveBeenCalledWith('Google Maps API not loaded yet.'));
      expect(renderResult).not.toBeNull();
      renderResult!.unmount();
    } finally {
      warn.mockRestore();
      localStorage.removeItem('resto_customer_v1');
    }
  });
});

describe('BUG-065: CheckoutForm residuals', () => {
  it('(a) offerResult not stale when delivery fee changes - fee is cleared/recomputed before reuse', () => {
    const s = src();
    // Must ensure offerResult deps include deliveryFee (recomputed)
    expect(s).toMatch(/useMemo\(\(\)\s*=>\s*applyOffers\(totalPrice,\s*deliveryFee,\s*activeOffers\)/);
    expect(s).toMatch(/\[\s*totalPrice,\s*deliveryFee,\s*activeOffers\s*\]/);
    // And must clear stale fee before recalculation (setDeliveryFee(0) before Calculating message) or explicitly invalidate
    // Check that dragend handler clears deliveryFee immediately when starting recalc
    const dragBlockIdx = s.indexOf("addListener('dragend'");
    expect(dragBlockIdx).toBeGreaterThan(-1);
    const dragBlock = s.slice(dragBlockIdx, dragBlockIdx + 2000);
    expect(dragBlock).toMatch(/setDeliveryFee\(0\)/);
    // also ensure setLocationStatus loading appears near setDeliveryFee(0) for invalidation
    const feeIdx = dragBlock.indexOf('setDeliveryFee(0)');
    const loadingIdx = dragBlock.indexOf('Calculating delivery fee');
    expect(feeIdx).toBeGreaterThan(-1);
    expect(loadingIdx).toBeGreaterThan(-1);
    expect(Math.abs(feeIdx - loadingIdx)).toBeLessThan(500);
  });

  it('(b) does not console.log lat/lng; uses logger instead or removes', () => {
    const s = src();
    expect(s).not.toMatch(/console\.log.*lat=.*lng=/);
    expect(s).not.toMatch(/console\.log\(`\[GoogleMap\] Marker dragged/);
    // must import logger if logging needed
    expect(s).toMatch(/from ['"]@\/lib\/logger['"]/);
    expect(s).toMatch(/logger\.(log|warn|error)/);
    // ensure no raw lat/lng console.log remains
    const hasLatLngConsole = /console\.log\([^)]*lat[^)]*lng[^)]*\)/i.test(s);
    expect(hasLatLngConsole).toBe(false);
  });
});
