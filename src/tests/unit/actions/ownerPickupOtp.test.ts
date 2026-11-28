// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/auth', () => ({ verifyAdminSession: vi.fn(async () => ({ success: true })) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/validation', () => ({
  getRestoCoordinates: () => ({ lat: 24.79, lng: 85.01 }),
  isValidUUID: (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),
}));
vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
  getGoogleMapsRouteMatrixData: vi.fn(),
}));
vi.mock('@/lib/orderRoute', () => ({ ensureOrderRoutePolyline: vi.fn() }));
vi.mock('@/lib/razorpay', () => ({ getRazorpayClient: vi.fn() }));
vi.mock('@/lib/tenant', () => ({
  requireTenantId: vi.fn(async () => '33333333-3333-4333-8333-333333333333'),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));

const single = vi.fn();
const select = vi.fn();
vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: () => ({
      select: (columns: string) => {
        select(columns);
        // tenantDb consumes the first .eq('restaurant_id', …).
        interface Chain {
          eq: () => Chain;
          single: typeof single;
        }
        const chain: Chain = { eq: () => chain, single };
        return chain;
      },
    }),
    rpc: vi.fn(),
  },
}));

import { getOrderPickupOtp } from '@/app/actions/ownerActions';

const ORDER = '22222222-2222-4222-8222-222222222222';

beforeEach(() => vi.clearAllMocks());

describe('getOrderPickupOtp', () => {
  it('returns metadata with no code when no OTP exists', async () => {
    single.mockResolvedValue({ data: null, error: { code: 'PGRST116' } });
    const res = await getOrderPickupOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.expiresAt).toBeNull();
    expect(res.data?.attempts).toBe(0);
    expect(res.data).not.toHaveProperty('otp');
  });

  it('returns the attempt count and expiry when present', async () => {
    single.mockResolvedValue({
      data: { expires_at: '2026-10-18T10:05:00.000Z', attempts: 1, locked_until: null },
      error: null,
    });
    const res = await getOrderPickupOtp(ORDER);
    expect(res.success).toBe(true);
    expect(res.data?.expiresAt).toBe('2026-10-18T10:05:00.000Z');
    expect(res.data?.attempts).toBe(1);
    expect(res.data).not.toHaveProperty('otp');
  });

  it('never selects the stored code columns', async () => {
    single.mockResolvedValue({ data: null, error: { code: 'PGRST116' } });
    await getOrderPickupOtp(ORDER);
    expect(select).toHaveBeenCalled();
    expect(select.mock.calls[0][0]).not.toMatch(/otp_code/);
  });
});
