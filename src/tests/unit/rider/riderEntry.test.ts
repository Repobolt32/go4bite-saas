import { describe, it, expect, vi, beforeEach } from 'vitest';

const navMocks = vi.hoisted(() => ({ redirect: vi.fn() }));
const riderActionMocks = vi.hoisted(() => ({ getRiderSession: vi.fn() }));

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    navMocks.redirect(url);
    const err = new Error('NEXT_REDIRECT');
    (err as unknown as { digest: string; url: string }).digest = `NEXT_REDIRECT;replace;${url};307;`;
    (err as unknown as { url: string }).url = url;
    throw err;
  },
}));

vi.mock('@/app/actions/riderActions.server', () => ({
  getRiderSession: () => riderActionMocks.getRiderSession(),
}));

import RiderIndexPage from '@/app/rider/page';

describe('RiderIndexPage session-aware entry', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('redirects to /rider/login when no rider session exists', async () => {
    riderActionMocks.getRiderSession.mockResolvedValue({ success: false });

    await expect(RiderIndexPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(navMocks.redirect).toHaveBeenCalledWith('/rider/login');
  });

  it('redirects directly to /rider/dashboard when authenticated rider session exists', async () => {
    riderActionMocks.getRiderSession.mockResolvedValue({
      success: true,
      rider: {
        id: 'rider-123',
        name: 'Rider Dave',
        phone: '9876543210',
      },
    });

    await expect(RiderIndexPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(navMocks.redirect).toHaveBeenCalledWith('/rider/dashboard');
  });
});

