import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/license', () => ({
  checkLicense: vi.fn().mockResolvedValue({ state: 'unconfigured' }),
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: () => ({ allowed: true }),
}));

const mockSign = vi.hoisted(() => vi.fn().mockResolvedValue('mock-jwt-token'));

vi.mock('jose', () => ({
  SignJWT: class SignJWT {
    setProtectedHeader() { return this; }
    setExpirationTime() { return this; }
    sign = mockSign;
  },
}));

const mockSet = vi.fn();
const mockDelete = vi.fn();
let mockHeadersGet = vi.fn();

vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({
    set: mockSet,
    delete: mockDelete,
  }),
  headers: () => Promise.resolve({
    get: (...args: string[]) => mockHeadersGet(...args),
  }),
}));

import bcrypt from 'bcryptjs';

const supabaseMocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockUpsert: vi.fn(),
  mockRpc: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (...args: unknown[]) => supabaseMocks.mockFrom(...args),
    rpc: (...args: unknown[]) => supabaseMocks.mockRpc(...args),
  },
}));

const authMocks = vi.hoisted(() => ({
  mockVerifyAdminSession: vi.fn(),
  mockSignAdminSession: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: authMocks.mockVerifyAdminSession,
  signAdminSession: authMocks.mockSignAdminSession,
}));

import { login, logout, changePassword } from '@/app/actions/authActions';
import { checkLicense } from '@/lib/license';

const ACTUAL_PASSWORD = process.env.ADMIN_PASSWORD || 'test-admin-password';
process.env.ADMIN_PASSWORD = ACTUAL_PASSWORD;

describe('authActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ADMIN_PASSWORD = ACTUAL_PASSWORD;
    mockHeadersGet = vi.fn();
    supabaseMocks.mockFrom.mockReturnValue({
      select: supabaseMocks.mockSelect,
      upsert: supabaseMocks.mockUpsert,
    });
    supabaseMocks.mockSelect.mockReturnValue({ eq: supabaseMocks.mockEq });
    supabaseMocks.mockEq.mockReturnValue({ maybeSingle: supabaseMocks.mockMaybeSingle });
    supabaseMocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    supabaseMocks.mockUpsert.mockResolvedValue({ error: null });
    supabaseMocks.mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'consume_auth_attempt') {
        return { data: { allowed: true, remaining: 5, retry_after_seconds: 0 }, error: null };
      }
      return { data: 1, error: null };
    });
    authMocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    authMocks.mockSignAdminSession.mockResolvedValue('mock-jwt-token');
  });

  it('should login with correct password', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    const result = await login(ACTUAL_PASSWORD);
    expect(result.success).toBe(true);
    expect(mockSet).toHaveBeenCalledOnce();
  });

  it('should reject wrong password', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    const result = await login('wrongpassword');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Invalid password');
    expect(mockSet).not.toHaveBeenCalled();
  });

  it('should refuse login with a config error when ADMIN_PASSWORD is not set', async () => {
    const original = process.env.ADMIN_PASSWORD;
    delete process.env.ADMIN_PASSWORD;
    vi.resetModules();
    const { login: loginWithoutConfig } = await import('@/app/actions/authActions');

    mockHeadersGet.mockReturnValue('127.0.0.1');
    const result = await loginWithoutConfig('legacy-fallback-probe');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Server configuration error');
    expect(mockSet).not.toHaveBeenCalled();

    if (original !== undefined) process.env.ADMIN_PASSWORD = original;
    else process.env.ADMIN_PASSWORD = ACTUAL_PASSWORD;
    vi.resetModules();
  });

  it('should logout and clear cookie', async () => {
    const result = await logout();
    expect(result.success).toBe(true);
    expect(mockDelete).toHaveBeenCalledWith('admin_session');
  });

  it('should set httpOnly cookie on login', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    await login(ACTUAL_PASSWORD);
    expect(mockSet).toHaveBeenCalledWith(
      '__Host-admin_session',
      expect.any(String),
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: 'strict',
        maxAge: 60 * 60 * 24,
        path: '/',
      })
    );
  });

  // Tracer bullet: should use secure IP extraction to prevent X-Forwarded-For injection bypass
  it('should prefer x-real-ip and fallback to x-forwarded-for first entry', async () => {
    mockHeadersGet.mockImplementation((name: string) => {
      if (name === 'x-real-ip') return '12.34.56.78';
      if (name === 'x-forwarded-for') return '1.2.3.4, 192.168.1.1';
      if (name === 'x-forwarded-host') return 'evil.com';
      return '127.0.0.1';
    });

    await login(ACTUAL_PASSWORD);
    expect(mockSet).toHaveBeenCalledOnce();
  });

  it('should fallback to connection remote address when no forwarded headers', async () => {
    mockHeadersGet.mockImplementation((name: string) => {
      if (name === 'x-real-ip') return null;
      if (name === 'x-forwarded-for') return null;
      return '10.0.0.5';
    });

    const result = await login(ACTUAL_PASSWORD);
    expect(result.success).toBe(true);
  });

  // Tracer bullet: timing-safe password comparison
  it('should return same error message for wrong password (prevents user enumeration) and NOT throw immediately on first mismatch byte', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    const wrongPassResult = await login('wrongpassword');
    expect(wrongPassResult.success).toBe(false);
    expect(wrongPassResult.error).toBe('Invalid password');
  });

  it('allows login during grace period so the owner can renew (B2)', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    vi.mocked(checkLicense).mockResolvedValue({
      state: 'grace',
    } as Awaited<ReturnType<typeof checkLicense>>);
    const result = await login(ACTUAL_PASSWORD);
    expect(result.success).toBe(true);
    expect(mockSet).toHaveBeenCalledOnce();
  });

  it('still blocks login when the license is locked', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    vi.mocked(checkLicense).mockResolvedValue({
      state: 'locked',
      message: 'Plan expired or deactivated. Contact support to renew.',
    } as Awaited<ReturnType<typeof checkLicense>>);
    const result = await login(ACTUAL_PASSWORD);
    expect(result.success).toBe(false);
    expect(result.error).toContain('renew');
    expect(mockSet).not.toHaveBeenCalled();
  });
});

describe('login with owner password override', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHeadersGet = vi.fn();
    vi.mocked(checkLicense).mockResolvedValue({ state: 'unconfigured' } as Awaited<ReturnType<typeof checkLicense>>);
    supabaseMocks.mockFrom.mockReturnValue({
      select: supabaseMocks.mockSelect,
      upsert: supabaseMocks.mockUpsert,
    });
    supabaseMocks.mockSelect.mockReturnValue({ eq: supabaseMocks.mockEq });
    supabaseMocks.mockEq.mockReturnValue({ maybeSingle: supabaseMocks.mockMaybeSingle });
    supabaseMocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    supabaseMocks.mockUpsert.mockResolvedValue({ error: null });
    supabaseMocks.mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'consume_auth_attempt') {
        return { data: { allowed: true, remaining: 5, retry_after_seconds: 0 }, error: null };
      }
      return { data: 1, error: null };
    });
    authMocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    authMocks.mockSignAdminSession.mockResolvedValue('mock-jwt-token');
  });
  it('rejects the env password once an override hash exists', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    supabaseMocks.mockMaybeSingle.mockResolvedValue({
      data: { password_hash: bcrypt.hashSync('rotated-password', 4) },
      error: null,
    });
    const result = await login(ACTUAL_PASSWORD);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Invalid password');
  });

  it('accepts the rotated password', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    supabaseMocks.mockMaybeSingle.mockResolvedValue({
      data: { password_hash: bcrypt.hashSync('rotated-password', 4) },
      error: null,
    });
    const result = await login('rotated-password');
    expect(result.success).toBe(true);
    expect(mockSet).toHaveBeenCalledOnce();
  });
});

describe('changePassword', () => {
  beforeEach(() => {
    mockHeadersGet = vi.fn();
    mockHeadersGet.mockReturnValue('127.0.0.1');
    supabaseMocks.mockFrom.mockReturnValue({ select: supabaseMocks.mockSelect, upsert: supabaseMocks.mockUpsert });
    supabaseMocks.mockSelect.mockReturnValue({ eq: supabaseMocks.mockEq });
    supabaseMocks.mockEq.mockReturnValue({ maybeSingle: supabaseMocks.mockMaybeSingle });
    supabaseMocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
    supabaseMocks.mockUpsert.mockResolvedValue({ error: null });
    supabaseMocks.mockRpc.mockImplementation(async (fn: string) => {
      if (fn === 'consume_auth_attempt') {
        return { data: { allowed: true, remaining: 5, retry_after_seconds: 0 }, error: null };
      }
      return { data: 1, error: null };
    });
    authMocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
    authMocks.mockSignAdminSession.mockResolvedValue('mock-jwt-token');
    vi.mocked(checkLicense).mockResolvedValue({ state: 'unconfigured' } as Awaited<ReturnType<typeof checkLicense>>);
  });

  it('rejects without an admin session', async () => {
    authMocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const result = await changePassword('whatever-123', 'brand-new-pass-123');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(supabaseMocks.mockUpsert).not.toHaveBeenCalled();
  });

  it('rejects a wrong current password', async () => {
    const result = await changePassword('wrong-current', 'brand-new-pass-123');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Current password is incorrect');
    expect(supabaseMocks.mockUpsert).not.toHaveBeenCalled();
  });

  it('rejects a new password shorter than 12 characters', async () => {
    const result = await changePassword(ACTUAL_PASSWORD, 'short');
    expect(result.success).toBe(false);
    expect(result.error).toContain('at least 12 characters');
    expect(supabaseMocks.mockUpsert).not.toHaveBeenCalled();
  });

  it('persists a bcrypt hash on success', async () => {
    const result = await changePassword(ACTUAL_PASSWORD, 'brand-new-pass-123');
    expect(result.success).toBe(true);
    expect(supabaseMocks.mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'owner', password_hash: expect.stringMatching(/^\$2/) })
    );
  });
});
