// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { signRiderSession, verifyRiderToken } from '@/lib/auth';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockSingle: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
  },
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(),
}));

// BUG-011: verifyRiderToken gains a DB epoch/is_active check — these tests use the
// REAL jose-backed sign/verify (no '@/lib/auth' mock) and mock only the riders lookup.
process.env.JWT_SECRET = 'test-secret-for-epoch-checks-0123456789abcdef';

const RIDER_ID = '11111111-2222-3333-4444-555555555555';

function riderLookup(result: { data: unknown; error: unknown }) {
  mocks.mockFrom.mockReturnValueOnce({
    select: () => ({ eq: () => ({ single: () => Promise.resolve(result) }) }),
  });
}

async function signedToken(tokenVersion?: number): Promise<string> {
  const payload = { id: RIDER_ID, name: 'Ravi', phone: '+911234567890' };
  // signRiderSession(payload, tokenVersion) — second arg embeds the epoch.
  return signRiderSession(payload as Parameters<typeof signRiderSession>[0], tokenVersion);
}

describe('verifyRiderToken — BUG-011 epoch/is_active checks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('accepts a token whose epoch matches the DB', async () => {
    const token = await signedToken(3);
    riderLookup({ data: { token_version: 3, is_active: true }, error: null });
    const result = await verifyRiderToken(token);
    expect(result.success).toBe(true);
    expect(result.session?.id).toBe(RIDER_ID);
  });

  it('rejects a stale token after logout/password reset bumped the epoch', async () => {
    const token = await signedToken(2);
    riderLookup({ data: { token_version: 3, is_active: true }, error: null });
    const result = await verifyRiderToken(token);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('rejects a token missing a version claim when the rider epoch > 0', async () => {
    const token = await signedToken();
    riderLookup({ data: { token_version: 1, is_active: true }, error: null });
    const result = await verifyRiderToken(token);
    expect(result.success).toBe(false);
  });

  it('rejects when the rider is deactivated', async () => {
    const token = await signedToken(0);
    riderLookup({ data: { token_version: 0, is_active: false }, error: null });
    const result = await verifyRiderToken(token);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });

  it('rejects when the rider row is missing', async () => {
    const token = await signedToken(0);
    riderLookup({ data: null, error: { code: 'PGRST116', message: 'not found' } });
    const result = await verifyRiderToken(token);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(result.unavailable).toBeUndefined();
  });

  it('marks a non-PGRST116 DB error as unavailable instead of invalid', async () => {
    const token = await signedToken(0);
    riderLookup({ data: null, error: { code: '08006', message: 'connection failure' } });
    const result = await verifyRiderToken(token);
    expect(result.success).toBe(false);
    expect(result.unavailable).toBe(true);
  });

  it('a bad signature stays invalid, not unavailable', async () => {
    const result = await verifyRiderToken('not-a-jwt');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(result.unavailable).toBeUndefined();
  });

  it('HUNT-H05: verifyRiderSession checks token_version in DB and rejects revoked sessions', async () => {
    const { verifyRiderSession } = await import('@/lib/auth');
    const token = await signedToken(1);
    
    // Stale session cookie: rider token_version bumped to 2 in DB
    const { cookies } = await import('next/headers');
    vi.mocked(cookies).mockResolvedValue({
      get: vi.fn().mockReturnValue({ value: token }),
      set: vi.fn(),
      delete: vi.fn(),
    } as unknown as Awaited<ReturnType<typeof cookies>>);

    riderLookup({ data: { token_version: 2, is_active: true }, error: null });

    const result = await verifyRiderSession();
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
  });
});
