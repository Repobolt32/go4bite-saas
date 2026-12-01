import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { _store } from '@/lib/rateLimit';

const mockFrom = vi.fn();
const mockRpc = vi.fn();
const mockHeaders = vi.fn();
const mockAuth = vi.hoisted(() => ({ verifyCustomerSession: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockFrom(...args),
    rpc: (...args: unknown[]) => mockRpc(...args),
  },
}));

vi.mock('next/headers', () => ({
  headers: () => mockHeaders(),
  cookies: async () => ({ get: () => undefined }),
}));

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: mockAuth.verifyCustomerSession,
}));

import { getOrderTrackingData, getRiderLocationForOrder } from '@/app/actions/trackActions';

// BUG-064 follow-up — ideal behavior for the unified tracking reader:
//  1. Rate limiting is per (client, order), so independent viewers never starve.
//  2. The unified reader and the legacy reader do not share one bucket.
//  3. serverNow is sourced from the DB clock (same clock as location_updated_at).
//  4. A malformed timestamp is nulled, not thrown.
describe('BUG-064 — tracking reader ideal behavior', () => {
  const ORDER = '33333333-3333-3333-3333-333333333333';
  const NOW_ISO = '2026-10-12T12:00:00.000Z';

  function installTables(riderTs: string | null = NOW_ISO) {
    mockFrom.mockImplementation((table: string) => {
      const b: Record<string, unknown> = {};
      b.select = vi.fn().mockReturnValue(b);
      b.eq = vi.fn().mockReturnValue(b);
      b.single = vi.fn().mockResolvedValue({
        data:
          table === 'orders'
            ? { id: ORDER, rider_id: 'r1', order_status: 'out_for_delivery', items: [] }
            : { current_location: { lat: 24.78, lng: 85.01 }, location_updated_at: riderTs },
        error: null,
      });
      return b;
    });
  }

  beforeEach(() => {
    // trackActions.clientKey uses the trusted-IP helper (getClientIp); distinct
    // mocked x-real-ip values only map to distinct buckets when a proxy is trusted.
    process.env.TRUST_PROXY = '1';
    _store.clear();
    mockAuth.verifyCustomerSession.mockResolvedValue({
      success: true,
      session: { phone: '', orderIds: [ORDER], phoneVerified: false },
    });
    mockFrom.mockReset();
    mockRpc.mockReset();
    mockHeaders.mockReset();
    mockHeaders.mockResolvedValue({ get: () => '1.1.1.1' });
    mockRpc.mockResolvedValue({ data: NOW_ISO, error: null });
    installTables();
  });

  afterEach(() => {
    delete process.env.TRUST_PROXY;
    _store.clear();
  });

  it('two different clients do NOT share one budget', async () => {
    let ip = '1.1.1.1';
    mockHeaders.mockImplementation(async () => ({ get: () => ip }));

    // Client A burns a large burst (would exhaust a 20/min per-order bucket).
    for (let i = 0; i < 25; i++) {
      expect((await getOrderTrackingData(ORDER)).success).toBe(true);
    }

    // Client B is a fresh viewer of the SAME order: must still be admitted.
    ip = '2.2.2.2';
    const fresh = await getOrderTrackingData(ORDER);
    expect(fresh.success).toBe(true);
  });

  it('unified reader and legacy reader do not share a bucket', async () => {
    for (let i = 0; i < 30; i++) {
      expect((await getOrderTrackingData(ORDER)).success).toBe(true);
    }
    // Legacy reader has its own key; it must still be admitted.
    const legacy = await getRiderLocationForOrder(ORDER);
    expect(legacy).not.toBeNull();
    expect(legacy?.success).toBe(true);
  });

  it('serverNow is sourced from the DB clock (rpc db_now)', async () => {
    const r = await getOrderTrackingData(ORDER);
    expect(mockRpc).toHaveBeenCalledWith('db_now');
    expect(r.success).toBe(true);
    if (r.success) expect(r.serverNow).toBe(NOW_ISO);
  });

  it('falls back to the app clock when db_now is unavailable (never breaks tracking)', async () => {
    mockRpc.mockResolvedValue({ data: null, error: { message: 'function db_now does not exist' } });
    const r = await getOrderTrackingData(ORDER);
    expect(r.success).toBe(true);
  });

  it('malformed location_updated_at yields locationTs=null instead of throwing', async () => {
    installTables('not-a-date');
    const r = await getRiderLocationForOrder(ORDER);
    expect(r).not.toBeNull();
    expect(r?.success).toBe(true);
    expect(r?.locationTs).toBeNull();
  });

  it('works without a request scope (headers() unavailable) using a per-order fallback', async () => {
    mockHeaders.mockRejectedValue(new Error('headers() called outside a request scope'));
    const r = await getOrderTrackingData(ORDER);
    expect(r.success).toBe(true);
  });
});
