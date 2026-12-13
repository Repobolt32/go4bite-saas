import { describe, it, expect, vi, beforeEach } from 'vitest';
import AdminMenuPage from '@/app/admin/menu/page';

const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const navMocks = vi.hoisted(() => ({ redirect: vi.fn() }));
const anonMocks = vi.hoisted(() => ({ from: vi.fn() }));
const adminMocks = vi.hoisted(() => ({ from: vi.fn() }));
const ratingMocks = vi.hoisted(() => ({ getDishRatingBreakdown: vi.fn() }));

vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
vi.mock('@/lib/tenant', () => ({ getTenantSlugFromHeaders: async () => 'spice-garden' }));
vi.mock('@/lib/supabase', () => ({ supabase: { from: anonMocks.from } }));
vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: adminMocks.from } }));
vi.mock('@/app/actions/ratingActions', () => ({
  getDishRatingBreakdown: ratingMocks.getDishRatingBreakdown,
}));
vi.mock('@/components/admin/MenuManagementClient', () => ({ default: () => null }));
vi.mock('next/navigation', () => ({ redirect: navMocks.redirect }));

class RedirectError extends Error {
  constructor(public href: string) {
    super(`NEXT_REDIRECT:${href}`);
  }
}

function emptyQuery() {
  const builder: Record<string, unknown> = {};
  builder.select = () => builder;
  builder.order = () => builder;
  builder.eq = () => builder;
  builder.maybeSingle = () => Promise.resolve({ data: null, error: null });
  builder.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return builder;
}

describe('/admin/menu page auth', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    navMocks.redirect.mockImplementation((href: string) => {
      throw new RedirectError(href);
    });
    anonMocks.from.mockImplementation(() => emptyQuery());
    adminMocks.from.mockImplementation(() => emptyQuery());
    ratingMocks.getDishRatingBreakdown.mockResolvedValue({ success: true, data: [] });
  });

  it('redirects an unauthenticated visitor to login before any DB read', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });

    await expect(AdminMenuPage()).rejects.toThrow('NEXT_REDIRECT:/spice-garden/admin/login');

    expect(navMocks.redirect).toHaveBeenCalledWith('/spice-garden/admin/login');
    expect(anonMocks.from).not.toHaveBeenCalled();
    expect(adminMocks.from).not.toHaveBeenCalled();
  });

  it('redirects a non-admin session to login before any DB read', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'rider' } });

    await expect(AdminMenuPage()).rejects.toThrow('NEXT_REDIRECT:/spice-garden/admin/login');

    expect(navMocks.redirect).toHaveBeenCalledWith('/spice-garden/admin/login');
    expect(anonMocks.from).not.toHaveBeenCalled();
    expect(adminMocks.from).not.toHaveBeenCalled();
  });
});
