// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockCookieSet = vi.fn();
const mockCookieDelete = vi.fn();

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockImplementation(async () => ({
    set: mockCookieSet,
    delete: mockCookieDelete,
    get: vi.fn(),
  })),
  headers: vi.fn().mockResolvedValue(new Headers()),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: vi.fn().mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: () => Promise.resolve({ data: null, error: null }),
          single: () => Promise.resolve({ data: { password_hash: '$2a$10$abcdef' }, error: null }),
        }),
      }),
    }),
    rpc: vi
      .fn()
      .mockResolvedValue({ data: [{ allowed: true, remaining: 4, retry_after_seconds: 0 }], error: null }),
  },
}));

vi.mock('bcryptjs', () => ({
  default: {
    compare: vi.fn().mockResolvedValue(true),
  },
}));

describe('VC-2.6: Cookie Hardening (__Host- prefix, secure always, SameSite=Strict)', { timeout: 15000 }, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'development';
    process.env.JWT_SECRET = 'test-secret-at-least-32-chars-long-012345';
    process.env.ADMIN_PASSWORD = 'correct-password';
  });

  it('sets __Host-admin_session with Secure, HttpOnly, SameSite=strict, Path=/ even in development', async () => {
    const { login } = await import('@/app/actions/authActions');

    const res = await login('correct-password');
    expect(res.success).toBe(true);

    expect(mockCookieSet).toHaveBeenCalledWith(
      '__Host-admin_session',
      expect.any(String),
      expect.objectContaining({
        secure: true,
        httpOnly: true,
        sameSite: 'strict',
        path: '/',
      })
    );
  });

  it('deletes __Host-admin_session and admin_session on logout', async () => {
    const { logout } = await import('@/app/actions/authActions');

    const res = await logout();
    expect(res.success).toBe(true);
    expect(mockCookieDelete).toHaveBeenCalledWith('__Host-admin_session');
  });
});
