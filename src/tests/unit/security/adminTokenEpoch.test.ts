// @vitest-environment node
/**
 * P15: admin JWTs must die when the owner logs out or changes the password.
 * A valid cookie replayed after either event must be rejected by
 * verifyAdminSession, without waiting out the 24h TTL.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const db = vi.hoisted(() => ({
  version: 0,
  upsert: vi.fn(),
  rpc: vi.fn(),
  cookieStore: {} as Record<string, string>,
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (db.cookieStore[name] ? { value: db.cookieStore[name] } : undefined),
    set: (name: string, value: string) => {
      db.cookieStore[name] = value;
    },
    delete: (name: string) => {
      delete db.cookieStore[name];
    },
  }),
  headers: async () => ({
    get: (name: string) => (name === 'x-forwarded-for' ? '203.0.113.15' : null),
  }),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === 'admin_session_state') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: { token_version: db.version }, error: null }),
            }),
          }),
        };
      }
      if (table === 'owner_credentials') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: null, error: null }),
            }),
          }),
          upsert: db.upsert,
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    rpc: db.rpc,
  },
}));

import { signAdminSession, verifyAdminSession } from '@/lib/auth';
import { changePassword, logout } from '@/app/actions/authActions';

beforeEach(() => {
  db.version = 0;
  db.cookieStore = {};
  db.upsert.mockReset().mockResolvedValue({ error: null });
  db.rpc.mockReset().mockImplementation(async (name: string) => {
    if (name !== 'bump_admin_session_version') return { error: null };
    db.version += 1;
    return { data: db.version, error: null };
  });
});

describe('P15 admin token epoch', () => {
  it('rejects a replayed admin cookie after logout', async () => {
    const token = await signAdminSession(0);
    db.cookieStore['__Host-admin_session'] = token;
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: true });

    await logout();
    expect(db.version).toBe(1);
    expect(db.cookieStore['__Host-admin_session']).toBeUndefined();

    db.cookieStore['__Host-admin_session'] = token;
    await expect(verifyAdminSession()).resolves.toEqual({
      success: false,
      error: 'Unauthorized',
    });
  });

  it('rejects a replayed admin cookie after a password change', async () => {
    const token = await signAdminSession(0);
    db.cookieStore['__Host-admin_session'] = token;

    const result = await changePassword(process.env.ADMIN_PASSWORD || 'test-admin-password', 'brand-new-pass-123');
    expect(result.success).toBe(true);
    expect(db.version).toBe(1);
    expect(db.upsert).toHaveBeenCalledOnce();

    db.cookieStore['__Host-admin_session'] = token;
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: false });
  });

  it('accepts a token minted at the current epoch', async () => {
    db.version = 4;
    db.cookieStore['__Host-admin_session'] = await signAdminSession(4);
    await expect(verifyAdminSession()).resolves.toMatchObject({ success: true });
  });
});
