import { describe, it, expect, vi, beforeEach } from 'vitest';
import AdminCancelledOrdersPage from '@/app/admin/cancelled-orders/page';

const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const navMocks = vi.hoisted(() => ({ redirect: vi.fn() }));
const db = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
vi.mock('@/lib/tenant', () => ({ getTenantSlugFromHeaders: async () => 'spice-garden' }));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('next/navigation', () => ({ redirect: navMocks.redirect }));

class RedirectError extends Error {
  constructor(public href: string) {
    super(`NEXT_REDIRECT:${href}`);
  }
}

describe('/admin/cancelled-orders page auth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navMocks.redirect.mockImplementation((href: string) => {
      throw new RedirectError(href);
    });
  });

  it('redirects an unauthenticated visitor to login before any DB read', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    await expect(AdminCancelledOrdersPage()).rejects.toThrow('NEXT_REDIRECT:/spice-garden/admin/login');

    expect(navMocks.redirect).toHaveBeenCalledWith('/spice-garden/admin/login');
    expect(db.from).not.toHaveBeenCalled();
  });

  it('redirects a non-admin session to login before any DB read', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'rider' } });

    await expect(AdminCancelledOrdersPage()).rejects.toThrow('NEXT_REDIRECT:/spice-garden/admin/login');

    expect(navMocks.redirect).toHaveBeenCalledWith('/spice-garden/admin/login');
    expect(db.from).not.toHaveBeenCalled();
  });
});
