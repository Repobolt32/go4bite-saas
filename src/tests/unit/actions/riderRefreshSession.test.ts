import { describe, it, expect, vi, beforeEach } from 'vitest';

const cookieSet = vi.hoisted(() => vi.fn());

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ set: cookieSet, get: vi.fn(), delete: vi.fn() }),
  headers: vi.fn().mockResolvedValue({ get: vi.fn() }),
}));

vi.mock('next/cache', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  revalidatePath: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn(), rpc: vi.fn() },
}));

vi.mock('@/lib/rateLimit', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 9 })),
}));

vi.mock('@/app/actions/distanceActions', () => ({
  getGoogleMapsRouteData: vi.fn(),
  getGoogleMapsTripRouteData: vi.fn(),
}));

const auth = vi.hoisted(() => ({ refreshRiderToken: vi.fn() }));
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  refreshRiderToken: auth.refreshRiderToken,
}));

import { refreshRiderSessionToken } from '@/app/actions/riderActions';

describe('refreshRiderSessionToken — sliding rider_session cookie (VC5)', () => {
  beforeEach(() => {
    auth.refreshRiderToken.mockReset();
    cookieSet.mockClear();
  });

  it('persists the re-minted JWT back into the httpOnly rider_session cookie', async () => {
    auth.refreshRiderToken.mockResolvedValue('new-token-123');

    const res = await refreshRiderSessionToken('old-token');

    expect(res).toEqual({ success: true, token: 'new-token-123' });
    expect(cookieSet).toHaveBeenCalledWith(
      'rider_session',
      'new-token-123',
      expect.objectContaining({
        httpOnly: true,
        sameSite: 'lax',
        path: '/',
        maxAge: 7 * 24 * 3600,
      }),
    );
  });

  it('does not write a cookie when the token cannot be refreshed', async () => {
    auth.refreshRiderToken.mockResolvedValue(null);

    const res = await refreshRiderSessionToken('expired-token');

    expect(res).toEqual({ success: false });
    expect(cookieSet).not.toHaveBeenCalled();
  });
});
