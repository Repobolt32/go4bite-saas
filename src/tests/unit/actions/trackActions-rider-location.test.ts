import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFrom = vi.fn();

vi.mock('@/lib/auth', () => ({
  verifyCustomerSession: async () => ({
    success: true,
    session: {
      phone: '',
      orderIds: ['ce829371-28e3-4095-be54-7cbd25aa3ce7'],
      phoneVerified: false,
    },
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => mockFrom(...args),
  },
}));

import { getRiderLocationForOrder } from '@/app/actions/trackActions';

describe('getRiderLocationForOrder — locationTs (BUG-064)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns location and locationTs from the riders row', async () => {
    const singleResults: Record<string, unknown> = {
      orders: { rider_id: 'r1' },
      riders: {
        current_location: { lat: 24.7, lng: 85.0 },
        location_updated_at: '2026-10-12T11:00:00Z',
      },
    };

    mockFrom.mockImplementation((table: string) => {
      const b: Record<string, unknown> = {};
      b.select = vi.fn().mockReturnValue(b);
      b.eq = vi.fn().mockReturnValue(b);
      b.single = vi.fn().mockResolvedValue({ data: singleResults[table], error: null });
      return b;
    });

    const res = await getRiderLocationForOrder('ce829371-28e3-4095-be54-7cbd25aa3ce7');
    expect(res).toEqual({
      success: true,
      riderId: 'r1',
      location: { lat: 24.7, lng: 85.0 },
      locationTs: new Date('2026-10-12T11:00:00Z').toISOString(),
    });

    const locCalls = mockFrom.mock.calls.filter((c) => c[0] === 'rider_locations').length;
    expect(locCalls).toBe(0);
  });

  it('returns locationTs null when location_updated_at is null', async () => {
    const singleResults: Record<string, unknown> = {
      orders: { rider_id: 'r2' },
      riders: { current_location: null, location_updated_at: null },
    };

    mockFrom.mockImplementation((table: string) => {
      const b: Record<string, unknown> = {};
      b.select = vi.fn().mockReturnValue(b);
      b.eq = vi.fn().mockReturnValue(b);
      b.single = vi.fn().mockResolvedValue({ data: singleResults[table], error: null });
      return b;
    });

    const res = await getRiderLocationForOrder('ce829371-28e3-4095-be54-7cbd25aa3ce7');
    expect(res?.locationTs ?? null).toBeNull();
  });

  it('returns null for an invalid uuid', async () => {
    expect(await getRiderLocationForOrder('not-a-uuid')).toBeNull();
  });

  it.each(['delivered', 'cancelled'])('returns null for %s orders', async (status) => {
    const singleResults: Record<string, unknown> = {
      orders: { rider_id: 'r1', order_status: status },
      riders: { current_location: { lat: 24.7, lng: 85.0 }, location_updated_at: '2026-10-12T11:00:00Z' },
    };
    mockFrom.mockImplementation((table: string) => {
      const b: Record<string, unknown> = {};
      b.select = vi.fn().mockReturnValue(b);
      b.eq = vi.fn().mockReturnValue(b);
      b.single = vi.fn().mockResolvedValue({ data: singleResults[table], error: null });
      return b;
    });

    const res = await getRiderLocationForOrder('ce829371-28e3-4095-be54-7cbd25aa3ce7');
    expect(res).toBeNull();
    expect(mockFrom.mock.calls.filter((c) => c[0] === 'riders').length).toBe(0);
  });
});
