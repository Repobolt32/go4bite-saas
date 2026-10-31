// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SignJWT } from 'jose';

const cookieMap = new Map<string, string>();

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockImplementation(async () => ({
    get: (name: string) => (cookieMap.has(name) ? { value: cookieMap.get(name)! } : undefined),
    set: vi.fn(),
  })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: vi.fn().mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () => Promise.resolve({ data: { is_active: true, token_version: 0 }, error: null }),
        }),
      }),
    }),
  },
}));

describe('VC-2.3: Role confusion & algorithm pinning', () => {
  const secretKey = 'test-secret-that-is-at-least-32-chars-long-for-hs256';

  beforeEach(() => {
    process.env.JWT_SECRET = secretKey;
    cookieMap.clear();
    vi.clearAllMocks();
  });

  it('rejects rider JWT when presented as customer_session', async () => {
    const { signRiderSession, verifyCustomerSession } = await import('@/lib/auth');

    const riderToken = await signRiderSession({
      id: 'rider-123',
      name: 'Test Rider',
      phone: '9876543210',
    });

    cookieMap.set('customer_session', riderToken);

    const res = await verifyCustomerSession();
    expect(res.success).toBe(false);
  });

  it('rejects customer JWT when presented as rider_session', async () => {
    const { signCustomerSession, verifyRiderSession } = await import('@/lib/auth');

    const customerToken = await signCustomerSession('9876543210', ['ord-1']);
    cookieMap.set('rider_session', customerToken);

    const res = await verifyRiderSession();
    expect(res.success).toBe(false);
  });

  it('rejects tokens signed with algorithms other than HS256 (e.g. HS512)', async () => {
    const { verifyCustomerSession, verifyAdminSession } = await import('@/lib/auth');

    const key = new TextEncoder().encode(secretKey);
    const hs512Token = await new SignJWT({ role: 'admin' })
      .setProtectedHeader({ alg: 'HS512' })
      .setExpirationTime('1h')
      .sign(key);

    cookieMap.set('admin_session', hs512Token);
    const adminRes = await verifyAdminSession();
    expect(adminRes.success).toBe(false);

    cookieMap.set('customer_session', hs512Token);
    const customerRes = await verifyCustomerSession();
    expect(customerRes.success).toBe(false);
  });
});
