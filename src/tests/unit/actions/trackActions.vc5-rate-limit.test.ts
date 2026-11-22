import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { _store } from '@/lib/rateLimit';

const mockFrom = vi.fn();

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: async () => ({
    success: true,
    session: {
      phone: '',
      orderIds: ['22222222-2222-2222-2222-222222222222'],
      phoneVerified: false,
    },
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

vi.mock('@/lib/tenant', () => ({
  requireTenantId: async () => 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}));

import { getRiderLocationForOrder } from '@/app/actions/trackActions';

describe('VC5 — Reader is rate-limited, single tab unaffected (covers P5)', () => {
  const ORDER_ID = '22222222-2222-2222-2222-222222222222';

  beforeEach(() => {
    vi.useFakeTimers();
    _store.clear();
    mockFrom.mockClear();

    const singleResults: Record<string, unknown> = {
      orders: { rider_id: 'r1' },
      riders: {
        current_location: { lat: 24.78, lng: 85.01 },
        location_updated_at: '2026-10-12T12:00:00Z',
      },
    };

    mockFrom.mockImplementation((table: string) => {
      const b: Record<string, unknown> = {};
      b.select = vi.fn().mockReturnValue(b);
      b.eq = vi.fn().mockReturnValue(b);
      b.single = vi.fn().mockResolvedValue({ data: singleResults[table], error: null });
      return b;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    _store.clear();
  });

  it('rate limits call 21 within 60s and bounds DB queries to <= 60', async () => {
    // 20 rapid calls within the same minute
    for (let i = 0; i < 20; i++) {
      const res = await getRiderLocationForOrder(ORDER_ID);
      expect(res).not.toBeNull();
      expect(res?.success).toBe(true);
    }

    // Call 21 within 60s must return { success: false }
    const call21 = await getRiderLocationForOrder(ORDER_ID);
    expect(call21).toEqual(expect.objectContaining({ success: false }));

    // DB query spy total must be <= 60 (e.g. 20 calls * 2 queries = 40 <= 60, call 21 blocked before DB)
    expect(mockFrom.mock.calls.length).toBeLessThanOrEqual(60);
  });

  it('allows calls spaced >= 6s apart for 10+ minutes without rate limiting', async () => {
    // 10 minutes = 600 seconds = 100 calls spaced 6s apart
    for (let i = 0; i < 100; i++) {
      const res = await getRiderLocationForOrder(ORDER_ID);
      expect(res).not.toBeNull();
      expect(res?.success).toBe(true);
      vi.advanceTimersByTime(6000);
    }
  });
});
