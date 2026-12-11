import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { OrderInput } from '@/app/actions/orderActions';

const svc = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
const dist = vi.hoisted(() => ({ getGoogleMapsRouteData: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: svc.from, rpc: svc.rpc } }));
vi.mock('@/lib/distanceRoutes', () => ({ getGoogleMapsRouteData: dist.getGoogleMapsRouteData }));
const licenseMock = vi.hoisted(() => ({ getLicenseState: vi.fn() }));
const rateLimitMock = vi.hoisted(() => ({ rateLimit: vi.fn() }));

vi.mock('@/lib/license', () => ({ getLicenseState: licenseMock.getLicenseState }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: rateLimitMock.rateLimit }));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => ({ get: (name: string) => (name === 'x-real-ip' ? '203.0.113.9' : null) })),
}));
vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {
    constructor(m: string) {
      super(m);
      this.name = 'PaymentTenantError';
    }
  },
  getDeploymentTenantId: vi.fn(async () => 'tenant-A'),
  resolveRazorpayCredentials: vi.fn(async () => ({ keyId: 'rzp_test_unit', keySecret: 'test_secret', webhookSecret: 'whsec_test' })),
}));

import { calculateDeliveryFee } from '@/lib/deliveryFee';
import { clearTripRouteCaches } from '@/lib/tripRouteCache';
import { quoteOrder } from '@/app/actions/orderActions';

const validInput: OrderInput = {
  customer_name: 'Test User',
  customer_phone: '1234567890',
  delivery_address: '123 Test St',
  items: [{ id: 'item1', name: 'Pizza', price: 200, quantity: 2 }],
  total_amount: 499,
  payment_method: 'cod',
  lat: 24.79,
  lng: 85.01,
};

const chainFor = (table: string) => {
  if (table === 'menu_items')
    return { select: () => ({ eq: () => ({ in: async () => ({ data: [{ id: 'item1', price: 200, name: 'Pizza' }], error: null }) }) }) };
  if (table === 'offers') return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
  if (table === 'restaurant_settings') return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
  if (table === 'restaurant_settings_v2' || table === 'restaurant_profile')
    return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) };
  if (table === 'restaurants')
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { latitude: 24.79, longitude: 85.01 }, error: null }),
        }),
      }),
    };
  if (table === 'app_settings') return { select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }) };
  throw new Error(`quote test: unexpected table ${table}`);
};

describe('quoteOrder (price preview — no DB write)', () => {
  beforeEach(() => {
    clearTripRouteCaches();
    licenseMock.getLicenseState.mockReset();
    licenseMock.getLicenseState.mockResolvedValue('active');
    rateLimitMock.rateLimit.mockReset();
    rateLimitMock.rateLimit.mockReturnValue({ allowed: true, remaining: 9 });
    svc.from.mockReset();
    svc.rpc.mockReset();
    svc.rpc.mockImplementation(() => {
      throw new Error('quoteOrder must never write: rpc() called');
    });
    svc.from.mockImplementation((table: string) => chainFor(table));
    dist.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 2.5, durationSeconds: 300 });
  });

  it('returns success:false without any DB hit when validation fails', async () => {
    const result = await quoteOrder({ ...validInput, customer_name: '' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBe('Name must be at least 2 characters.');
    expect(svc.from).not.toHaveBeenCalled();
    expect(svc.rpc).not.toHaveBeenCalled();
  });

  it('returns the server-computed total (items + real-route fee − offers) and never writes', async () => {
    const result = await quoteOrder(validInput);
    expect(result.success).toBe(true);
    if (result.success) {
      const expected = 200 * 2 + calculateDeliveryFee(2.5);
      expect(result.data.total_amount).toBe(expected);
      expect(result.data.delivery_fee).toBe(calculateDeliveryFee(2.5));
      expect(result.data.distance_km).toBe(2.5);
      expect(result.data.discount_amount).toBe(0);
    }
    expect(svc.rpc).not.toHaveBeenCalled();
  });

  it('P6: a locked license blocks the quote before any DB or Google call', async () => {
    licenseMock.getLicenseState.mockResolvedValue('locked');
    const result = await quoteOrder(validInput);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toContain('temporarily unavailable');
    expect(svc.from).not.toHaveBeenCalled();
    expect(dist.getGoogleMapsRouteData).not.toHaveBeenCalled();
  });

  it('P6: quotes are budgeted per client network', async () => {
    rateLimitMock.rateLimit.mockReturnValue({ allowed: false, remaining: 0 });
    const previous = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      const result = await quoteOrder(validInput);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toContain('Too many price checks');
      expect(rateLimitMock.rateLimit).toHaveBeenCalledWith('quote_order_ip_203.0.113.9', 10);
      expect(svc.from).not.toHaveBeenCalled();
      expect(dist.getGoogleMapsRouteData).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = previous;
    }
  });

  it('P6: 100 quote attempts from one network reach Google at most 10 times', async () => {
    let attempts = 0;
    rateLimitMock.rateLimit.mockImplementation(() => {
      attempts++;
      return { allowed: attempts <= 10, remaining: Math.max(0, 10 - attempts) };
    });
    let googleCalls = 0;
    dist.getGoogleMapsRouteData.mockImplementation(async () => {
      googleCalls++;
      return { distanceKm: 2.5, durationSeconds: 300 };
    });
    const previous = process.env.VERCEL;
    process.env.VERCEL = '1';
    try {
      for (let i = 0; i < 100; i++) {
        await quoteOrder({ ...validInput, lat: 25 + i * 0.001 });
      }
      expect(attempts).toBe(100);
      expect(googleCalls).toBe(10);
    } finally {
      if (previous === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = previous;
    }
  });

  it('P6: the license gate fails closed in production when the license lookup throws', async () => {
    licenseMock.getLicenseState.mockRejectedValue(new Error('license service down'));
    const previous = process.env.NODE_ENV;
    // @ts-expect-error NODE_ENV is writable in tests
    process.env.NODE_ENV = 'production';
    try {
      const result = await quoteOrder(validInput);
      expect(result.success).toBe(false);
      expect(svc.from).not.toHaveBeenCalled();
    } finally {
      // @ts-expect-error NODE_ENV is writable in tests
      process.env.NODE_ENV = previous;
    }
  });

  it('fails closed when restaurant_settings reports a closed window, before any route or Google call', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T03:00:00Z'));
    try {
      const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
      let openMinutes = nowMinutes + 60;
      let closeMinutes = nowMinutes + 120;
      if (closeMinutes >= 24 * 60) {
        openMinutes -= 180;
        closeMinutes -= 180;
      }
      const formatHours = (minutes: number) =>
        `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
      const openTime = formatHours(openMinutes);
      const closeTime = formatHours(closeMinutes);
      svc.from.mockImplementation((table: string) =>
        table === 'restaurant_settings'
          ? { select: () => ({ eq: () => ({ single: async () => ({ data: { open_time: openTime, close_time: closeTime }, error: null }) }) }) }
          : chainFor(table)
      );
      const result = await quoteOrder(validInput);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe('Restaurant is currently closed. Please check operating hours.');
      expect(svc.rpc).not.toHaveBeenCalled();
      expect(dist.getGoogleMapsRouteData).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails with the same menu-unavailable error as createOrder', async () => {
    svc.from.mockImplementation((table: string) =>
      table === 'menu_items'
        ? { select: () => ({ eq: () => ({ in: async () => ({ data: [], error: null }) }) }) }
        : chainFor(table)
    );
    const result = await quoteOrder(validInput);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).toBe('Invalid menu items: Pizza');
  });

  it('S2-02: the tenant delivery_rate_per_km prices the quote (4 km -> 80 at ₹20/km)', async () => {
    const row = {
      delivery_enabled: true,
      max_delivery_radius: 50,
      delivery_rate_per_km: '20',
    };
    svc.from.mockImplementation((table: string) => {
      if (table === 'restaurant_settings_v2')
        return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) };
      if (table === 'app_settings')
        return { select: () => ({ eq: () => ({ single: async () => ({ data: { delivery_enabled: true, max_delivery_radius: 50 }, error: null }) }) }) };
      return chainFor(table);
    });
    dist.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 4, durationSeconds: 600 });
    const result = await quoteOrder(validInput);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.distance_km).toBe(4);
      expect(result.data.delivery_fee).toBe(80);
    }
  });

  it('S2-02: the retired global slab columns cannot change the fee', async () => {
    const globalRow = {
      delivery_enabled: true,
      max_delivery_radius: 50,
      delivery_fee_upto_2_km: '999', delivery_fee_upto_3_km: '999',
      delivery_fee_upto_5_km: '999', delivery_fee_after_5_base: '999',
      delivery_fee_after_5_per_km: '999',
    };
    svc.from.mockImplementation((table: string) => {
      if (table === 'app_settings')
        return { select: () => ({ eq: () => ({ single: async () => ({ data: globalRow, error: null }) }) }) };
      return chainFor(table);
    });
    dist.getGoogleMapsRouteData.mockResolvedValue({ distanceKm: 4, durationSeconds: 600 });
    const result = await quoteOrder(validInput);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.delivery_fee).toBe(calculateDeliveryFee(4));
    }
  });
});
