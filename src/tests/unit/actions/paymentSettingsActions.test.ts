import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));
const authMocks = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));
const credsMocks = vi.hoisted(() => ({
  getDeploymentTenantId: vi.fn(),
  resolveRazorpayCredentials: vi.fn(),
  resetRazorpayTenantCache: vi.fn(),
}));

const tenantMocks = vi.hoisted(() => ({
  resolveAuthTenant: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: authMocks.verifyAdminSession }));
vi.mock('@/lib/authTenant', () => tenantMocks);
vi.mock('@/lib/razorpayCredentials', () => credsMocks);
vi.mock('@/lib/razorpay', () => ({
  resetRazorpayClientCache: vi.fn(),
  getRazorpayClient: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => ({ get: () => '127.0.0.1' })) }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));
vi.mock('@/lib/clientIp', () => ({ getClientIp: vi.fn(() => '127.0.0.1') }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import {
  getPaymentSettings,
  savePaymentSettings,
  clearPaymentSettings,
  getPublicPaymentConfig,
} from '@/app/actions/paymentSettingsActions';
import { rateLimit } from '@/lib/rateLimit';
import {
  sealPaymentSecret,
  unsealPaymentSecret,
} from '@/lib/paymentSecrets';

const ENV_KEYS = [
  'NEXT_PUBLIC_RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_ID',
  'APP_ENCRYPTION_KEY',
] as const;
const saved: Record<string, string | undefined> = {};
const TEST_APP_KEY = Buffer.alloc(32, 7).toString('base64');

beforeEach(() => {
  authMocks.verifyAdminSession.mockReset();
  authMocks.verifyAdminSession.mockResolvedValue({ success: true });
  credsMocks.getDeploymentTenantId.mockReset();
  credsMocks.getDeploymentTenantId.mockResolvedValue('tenant-1');
  credsMocks.resolveRazorpayCredentials.mockReset();
  credsMocks.resetRazorpayTenantCache.mockReset();
  tenantMocks.resolveAuthTenant.mockReset();
  tenantMocks.resolveAuthTenant.mockResolvedValue({
    ok: true,
    tenant: { id: 'tenant-1' },
  });
  db.from.mockReset();
  vi.mocked(rateLimit).mockReset();
  vi.mocked(rateLimit).mockReturnValue({ allowed: true } as ReturnType<typeof rateLimit>);
  for (const k of ENV_KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  process.env.APP_ENCRYPTION_KEY = TEST_APP_KEY;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('auth gate', () => {
  it('rejects every action without a valid admin session', async () => {
    authMocks.verifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    expect(await getPaymentSettings()).toEqual({ success: false, error: 'Unauthorized' });
    expect(await savePaymentSettings({ keyId: 'rzp_test_abc123456', keySecret: 'supersecret99' })).toEqual({
      success: false,
      error: 'Unauthorized',
    });
    expect(await clearPaymentSettings()).toEqual({ success: false, error: 'Unauthorized' });
    expect(db.from).not.toHaveBeenCalled();
  });
});

describe('savePaymentSettings', () => {
  it('rejects a malformed Key ID without touching the DB', async () => {
    const res = await savePaymentSettings({ keyId: 'not-a-key', keySecret: 'supersecret99' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/rzp_test/);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('rejects a short Key Secret without touching the DB', async () => {
    const res = await savePaymentSettings({ keyId: 'rzp_test_abc123456', keySecret: 'short' });
    expect(res.success).toBe(false);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('upserts sealed envelopes and never returns the secret', async () => {
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert });

    const res = await savePaymentSettings({
      keyId: 'rzp_test_abc123456',
      keySecret: 'supersecret99',
      webhookSecret: 'whsec_1234',
    });

    expect(res.success).toBe(true);
    expect(upsert).toHaveBeenCalledTimes(1);
    const [row, opts] = upsert.mock.calls[0] as [Record<string, unknown>, Record<string, unknown>];
    expect(row.restaurant_id).toBe('tenant-1');
    expect(row.razorpay_key_id).toBe('rzp_test_abc123456');
    // S4-07: the row stores a sealed envelope, not the plaintext secret.
    expect(row.razorpay_key_secret).not.toBe('supersecret99');
    expect(String(row.razorpay_key_secret)).toMatch(/^v1\./);
    expect(String(row.razorpay_key_secret)).not.toContain('supersecret99');
    expect(String(row.webhook_secret)).toMatch(/^v1\./);
    expect(String(row.webhook_secret)).not.toContain('whsec_1234');
    expect(unsealPaymentSecret('tenant-1', 'key-secret', row.razorpay_key_secret as string)).toBe(
      'supersecret99'
    );
    expect(
      unsealPaymentSecret('tenant-1', 'webhook-secret', row.webhook_secret as string)
    ).toBe('whsec_1234');
    expect(opts).toEqual({ onConflict: 'restaurant_id' });
    expect(credsMocks.resetRazorpayTenantCache).toHaveBeenCalled();
    expect(JSON.stringify(res)).not.toContain('supersecret99');
  });

  it('refuses to save plaintext when APP_ENCRYPTION_KEY is missing', async () => {
    delete process.env.APP_ENCRYPTION_KEY;
    const upsert = vi.fn(async () => ({ error: null }));
    db.from.mockReturnValue({ upsert });

    const res = await savePaymentSettings({
      keyId: 'rzp_test_abc123456',
      keySecret: 'supersecret99',
    });

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/APP_ENCRYPTION_KEY/);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('returns { success: false } when the upsert fails', async () => {
    db.from.mockReturnValue({ upsert: vi.fn(async () => ({ error: { message: 'boom' } })) });
    const res = await savePaymentSettings({ keyId: 'rzp_test_abc123456', keySecret: 'supersecret99' });
    expect(res).toEqual({ success: false, error: 'boom' });
  });
});

describe('getPaymentSettings', () => {
  it('returns a masked key id and source=dashboard for a saved row', async () => {
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              razorpay_key_id: 'rzp_test_abcdefghijkl',
              webhook_secret: sealPaymentSecret('tenant-1', 'webhook-secret', 'wh_saved'),
              updated_at: '2026-10-04T00:00:00Z',
            },
            error: null,
          }),
        }),
      }),
    });

    const res = await getPaymentSettings();
    expect(res.success).toBe(true);
    expect(res.data?.source).toBe('dashboard');
    expect(res.data?.keyIdMasked).toContain('****');
    expect(res.data?.keyIdMasked).not.toBe('rzp_test_abcdefghijkl');
    expect(res.data?.hasWebhookSecret).toBe(true);
  });

  it('reports hasWebhookSecret=false for a tampered webhook envelope', async () => {
    // Non-deployment tenant: no env webhook-secret fallback can mask the torn row.
    credsMocks.getDeploymentTenantId.mockResolvedValue('some-other-tenant');
    const sealed = sealPaymentSecret('tenant-1', 'webhook-secret', 'wh_saved');
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              razorpay_key_id: 'rzp_test_abcdefghijkl',
              webhook_secret: `${sealed.slice(0, -2)}AA`,
              updated_at: '2026-10-04T00:00:00Z',
            },
            error: null,
          }),
        }),
      }),
    });

    const res = await getPaymentSettings();
    expect(res.success).toBe(true);
    expect(res.data?.hasWebhookSecret).toBe(false);
  });

  it('reports source=environment when only env keys exist', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_envkey0009';
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      }),
    });

    const res = await getPaymentSettings();
    expect(res.success).toBe(true);
    expect(res.data?.source).toBe('environment');
    expect(res.data?.keyIdMasked).toContain('****');
  });

  it('reports source=none when nothing is configured', async () => {
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }),
      }),
    });

    const res = await getPaymentSettings();
    expect(res.success).toBe(true);
    expect(res.data?.source).toBe('none');
    expect(res.data?.keyIdMasked).toBeNull();
  });
});

describe('clearPaymentSettings', () => {
  it('deletes the row, resets caches and revalidates', async () => {
    const del = vi.fn(() => ({ eq: vi.fn(async () => ({ error: null })) }));
    db.from.mockReturnValue({ delete: del });

    const res = await clearPaymentSettings();
    expect(res.success).toBe(true);
    expect(del).toHaveBeenCalledTimes(1);
    expect(credsMocks.resetRazorpayTenantCache).toHaveBeenCalled();
  });
});

describe('migration not applied', () => {
  const missingTableError = { message: 'relation "public.restaurant_payment_settings" does not exist' };

  it('savePaymentSettings returns actionable hint when table is missing', async () => {
    db.from.mockReturnValue({ upsert: vi.fn(async () => ({ error: missingTableError })) });
    const res = await savePaymentSettings({ keyId: 'rzp_test_abc123456', keySecret: 'supersecret99' });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabase db push/);
  });

  it('getPaymentSettings returns actionable hint when table is missing', async () => {
    db.from.mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: null, error: missingTableError }),
        }),
      }),
    });
    const res = await getPaymentSettings();
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabase db push/);
  });

  it('clearPaymentSettings returns actionable hint when table is missing', async () => {
    db.from.mockReturnValue({
      delete: () => ({ eq: vi.fn(async () => ({ error: missingTableError })) }),
    });
    const res = await clearPaymentSettings();
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabase db push/);
  });

  it('uses exact actionable error string for save (42P01 variant)', async () => {
    const err42p01 = { message: '42P01 restaurant_payment_settings missing' };
    db.from.mockReturnValue({ upsert: vi.fn(async () => ({ error: err42p01 })) });
    const res = await savePaymentSettings({ keyId: 'rzp_test_abc123456', keySecret: 'supersecret99' });
    expect(res).toEqual({
      success: false,
      error: 'Payment settings table missing \u2014 run `npx supabase db push` on this clone, then retry.',
    });
  });
});

describe('getPublicPaymentConfig', () => {
  it('returns enabled config from resolved credentials', async () => {
    credsMocks.resolveRazorpayCredentials.mockResolvedValue({
      keyId: 'rzp_live_xyz1234',
      keySecret: 'shh',
      webhookSecret: '',
    });
    const cfg = await getPublicPaymentConfig();
    expect(cfg).toEqual({ onlinePayEnabled: true, keyId: 'rzp_live_xyz1234' });
  });

  it('falls back to the env key when resolution fails', async () => {
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_envpub1234';
    credsMocks.getDeploymentTenantId.mockRejectedValue(new Error('no tenant'));
    const cfg = await getPublicPaymentConfig();
    expect(cfg).toEqual({ onlinePayEnabled: true, keyId: 'rzp_test_envpub1234' });
  });

  it('reports disabled when resolution fails and no env key exists', async () => {
    credsMocks.getDeploymentTenantId.mockRejectedValue(new Error('no tenant'));
    const cfg = await getPublicPaymentConfig();
    expect(cfg).toEqual({ onlinePayEnabled: false, keyId: null });
  });

  it('reports disabled for an unreadable saved secret instead of falling back to env', async () => {
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = 'rzp_test_envpub1234';
    const unreadable = Object.assign(new Error('saved credentials unreadable'), {
      code: 'unreadable',
    });
    credsMocks.resolveRazorpayCredentials.mockRejectedValue(unreadable);

    const cfg = await getPublicPaymentConfig();
    expect(cfg).toEqual({ onlinePayEnabled: false, keyId: null });
  });

  it('rate-limited requests return the env fallback without resolving', async () => {
    vi.mocked(rateLimit).mockReturnValue({ allowed: false } as ReturnType<typeof rateLimit>);
    const cfg = await getPublicPaymentConfig();
    expect(cfg).toEqual({ onlinePayEnabled: false, keyId: null });
    expect(credsMocks.getDeploymentTenantId).not.toHaveBeenCalled();
  });
});
