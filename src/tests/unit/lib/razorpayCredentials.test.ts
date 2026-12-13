import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));

import {
  resolveRazorpayCredentials,
  getDeploymentTenantId,
  resetRazorpayTenantCache,
  isRazorpayConfigured,
  PaymentTenantError,
} from '@/lib/razorpayCredentials';
import { sealPaymentSecret } from '@/lib/paymentSecrets';

const ENV_KEYS = [
  'NEXT_PUBLIC_RESTO_ID',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'APP_ENCRYPTION_KEY',
] as const;
const saved: Record<string, string | undefined> = {};
const TEST_APP_KEY = Buffer.alloc(32, 7).toString('base64');

function selectRestaurantsRow(id: string | null): void {
  db.from.mockReturnValue({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => ({ data: id ? { id } : null, error: null }),
      }),
    }),
  });
}

function selectTenantWithCreds(
  tenantId: string | null,
  credsRow: {
    razorpay_key_id?: string | null;
    razorpay_key_secret?: string | null;
    webhook_secret?: string | null;
  } | null
): void {
  const sealedRow = credsRow && tenantId
    ? {
        razorpay_key_id: credsRow.razorpay_key_id ?? null,
        razorpay_key_secret: credsRow.razorpay_key_secret == null
          ? null
          : sealPaymentSecret(tenantId, 'key-secret', credsRow.razorpay_key_secret),
        webhook_secret:
          credsRow.webhook_secret == null || credsRow.webhook_secret === ''
            ? credsRow.webhook_secret ?? null
            : sealPaymentSecret(tenantId, 'webhook-secret', credsRow.webhook_secret),
      }
    : null;
  db.from.mockImplementation((table: string) => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => {
          if (table === 'restaurants') {
            return { data: tenantId ? { id: tenantId } : null, error: null };
          }
          return { data: sealedRow, error: null };
        },
      }),
    }),
  }));
}

beforeEach(() => {
  resetRazorpayTenantCache();
  db.from.mockReset();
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

describe('resolveRazorpayCredentials', () => {
  it('throws PaymentTenantError when tenantId is null', async () => {
    await expect(resolveRazorpayCredentials(null)).rejects.toThrow(PaymentTenantError);
    await expect(resolveRazorpayCredentials(null)).rejects.toThrow(/Payment tenant not configured/);
  });

  it('throws when tenantId is empty or whitespace', async () => {
    await expect(resolveRazorpayCredentials('')).rejects.toThrow(/Payment tenant not configured/);
    await expect(resolveRazorpayCredentials('   ')).rejects.toThrow(/Payment tenant not configured/);
  });

  it('validates the tenant BEFORE reading credentials env (VC-1 ordering)', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow('tenant-A');
    // RAZORPAY_KEY_ID/SECRET intentionally absent: a tenant error (not a key
    // error) proves tenant validation runs first.
    await expect(resolveRazorpayCredentials('tenant-B')).rejects.toThrow(/not configured/i);
  });

  it('resolves tenant B credentials even when B is not the deployment tenant', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    db.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            table === 'restaurants'
              ? { data: { id: 'tenant-A' }, error: null }
              : {
                  data: {
                    razorpay_key_id: 'rzp_test_tenant_b',
                    razorpay_key_secret: sealPaymentSecret(
                      'tenant-B',
                      'key-secret',
                      'tenant_b_secret'
                    ),
                    webhook_secret: sealPaymentSecret(
                      'tenant-B',
                      'webhook-secret',
                      'wh_tenant_b'
                    ),
                  },
                  error: null,
                },
        }),
      }),
    }));

    const creds = await resolveRazorpayCredentials('tenant-B');
    expect(creds).toEqual({
      keyId: 'rzp_test_tenant_b',
      keySecret: 'tenant_b_secret',
      webhookSecret: 'wh_tenant_b',
    });
  });

  it('never authorizes a non-deployment tenant with the deployment env keys', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_envonly';
    process.env.RAZORPAY_KEY_SECRET = 'env_secret_only';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'wh_env_only';
    db.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            table === 'restaurants'
              ? { data: { id: 'tenant-A' }, error: null }
              : { data: null, error: null },
        }),
      }),
    }));

    await expect(resolveRazorpayCredentials('tenant-B')).rejects.toThrow(/not configured/i);
  });

  it('caches credentials per tenant instead of reusing one entry across tenants', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    let settingsReads = 0;
    db.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'restaurants') return { data: { id: 'tenant-A' }, error: null };
            settingsReads += 1;
            return {
              data:
                settingsReads === 1
                  ? {
                      razorpay_key_id: 'rzp_test_a',
                      razorpay_key_secret: sealPaymentSecret('tenant-A', 'key-secret', 'secret_a'),
                      webhook_secret: '',
                    }
                  : {
                      razorpay_key_id: 'rzp_test_b',
                      razorpay_key_secret: sealPaymentSecret('tenant-B', 'key-secret', 'secret_b'),
                      webhook_secret: '',
                    },
              error: null,
            };
          },
        }),
      }),
    }));

    expect((await resolveRazorpayCredentials('tenant-A')).keyId).toBe('rzp_test_a');
    expect((await resolveRazorpayCredentials('tenant-B')).keyId).toBe('rzp_test_b');
    // Cached A must not have been replaced by B.
    expect((await resolveRazorpayCredentials('tenant-A')).keyId).toBe('rzp_test_a');
    expect(settingsReads).toBe(2);
  });

  it('throws when RAZORPAY_KEY_ID is missing', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow('tenant-A');
    process.env.RAZORPAY_KEY_SECRET = 'sk_test';
    await expect(resolveRazorpayCredentials('tenant-A')).rejects.toThrow(/RAZORPAY_KEY_ID/);
  });

  it('throws when RAZORPAY_KEY_SECRET is missing', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow('tenant-A');
    process.env.RAZORPAY_KEY_ID = 'rzp_test_x';
    await expect(resolveRazorpayCredentials('tenant-A')).rejects.toThrow(/RAZORPAY_KEY_SECRET/);
  });

  it('returns env credentials after tenant validation passes', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow('tenant-A');
    process.env.RAZORPAY_KEY_ID = 'rzp_test_x';
    process.env.RAZORPAY_KEY_SECRET = 'sk_test';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'whsec_test';
    const creds = await resolveRazorpayCredentials('tenant-A');
    expect(creds).toEqual({ keyId: 'rzp_test_x', keySecret: 'sk_test', webhookSecret: 'whsec_test' });
  });

  it('returns empty webhookSecret when env var unset (never throws on it)', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow('tenant-A');
    process.env.RAZORPAY_KEY_ID = 'rzp_test_x';
    process.env.RAZORPAY_KEY_SECRET = 'sk_test';
    const creds = await resolveRazorpayCredentials('tenant-A');
    expect(creds.webhookSecret).toBe('');
  });

  it('never returns a default tenant: every invalid input rejects (VC-6)', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_x';
    process.env.RAZORPAY_KEY_SECRET = 'sk_test';
    for (const t of [null, '', 'unknown-tenant']) {
      await expect(resolveRazorpayCredentials(t)).rejects.toBeInstanceOf(PaymentTenantError);
    }
  });
});

describe('resolveRazorpayCredentials — dashboard (DB) credentials', () => {
  it('returns DB credentials when env vars are absent', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectTenantWithCreds('tenant-A', {
      razorpay_key_id: 'rzp_test_dashboard0001',
      razorpay_key_secret: 'dashboard_secret_123',
      webhook_secret: 'wh_dashboard',
    });
    const creds = await resolveRazorpayCredentials('tenant-A');
    expect(creds).toEqual({
      keyId: 'rzp_test_dashboard0001',
      keySecret: 'dashboard_secret_123',
      webhookSecret: 'wh_dashboard',
    });
  });

  it('dashboard credentials win over env vars', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_envkey0001';
    process.env.RAZORPAY_KEY_SECRET = 'env_secret_123';
    selectTenantWithCreds('tenant-A', {
      razorpay_key_id: 'rzp_test_dashboard0002',
      razorpay_key_secret: 'dashboard_secret_456',
      webhook_secret: '',
    });
    const creds = await resolveRazorpayCredentials('tenant-A');
    expect(creds.keyId).toBe('rzp_test_dashboard0002');
    expect(creds.keySecret).toBe('dashboard_secret_456');
  });

  it('falls back to the env webhook secret when the DB row has none', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    process.env.RAZORPAY_WEBHOOK_SECRET = 'wh_env';
    selectTenantWithCreds('tenant-A', {
      razorpay_key_id: 'rzp_test_dashboard0003',
      razorpay_key_secret: 'dashboard_secret_789',
      webhook_secret: null,
    });
    const creds = await resolveRazorpayCredentials('tenant-A');
    expect(creds.webhookSecret).toBe('wh_env');
  });

  it('falls back to env credentials when the payment_settings row is missing', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_envkey0002';
    process.env.RAZORPAY_KEY_SECRET = 'env_secret_456';
    selectTenantWithCreds('tenant-A', null);
    const creds = await resolveRazorpayCredentials('tenant-A');
    expect(creds.keyId).toBe('rzp_test_envkey0002');
    expect(creds.keySecret).toBe('env_secret_456');
  });

  it('still throws the RAZORPAY_KEY_ID error when neither DB nor env has keys', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectTenantWithCreds('tenant-A', null);
    await expect(resolveRazorpayCredentials('tenant-A')).rejects.toThrow(/RAZORPAY_KEY_ID/);
  });

  it('caches credentials — payment_settings read exactly once until reset', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectTenantWithCreds('tenant-A', {
      razorpay_key_id: 'rzp_test_dashboard0004',
      razorpay_key_secret: 'dashboard_secret_abc',
      webhook_secret: '',
    });
    await resolveRazorpayCredentials('tenant-A');
    await resolveRazorpayCredentials('tenant-A');
    const settingsReads = db.from.mock.calls.filter((c) => c[0] === 'restaurant_payment_settings');
    expect(settingsReads).toHaveLength(1);

    resetRazorpayTenantCache();
    await resolveRazorpayCredentials('tenant-A');
    expect(
      db.from.mock.calls.filter((c) => c[0] === 'restaurant_payment_settings')
    ).toHaveLength(2);
  });
});

describe('resolveRazorpayCredentials — sealed secrets fail closed', () => {
  function selectRawCredsRow(row: Record<string, unknown> | null): void {
    db.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            table === 'restaurants'
              ? { data: { id: 'tenant-A' }, error: null }
              : { data: row, error: null },
        }),
      }),
    }));
  }

  it('rejects a tenant whose stored key secret was tampered with', async () => {
    const sealed = sealPaymentSecret('tenant-A', 'key-secret', 'real-secret');
    selectRawCredsRow({
      razorpay_key_id: 'rzp_test_tampered',
      razorpay_key_secret: `${sealed.slice(0, -2)}AA`,
      webhook_secret: null,
    });

    const err = await resolveRazorpayCredentials('tenant-A').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentTenantError);
    expect((err as PaymentTenantError).message).toMatch(/not configured/i);
    expect((err as PaymentTenantError).message).toMatch(/unreadable/i);
    expect((err as PaymentTenantError).code).toBe('unreadable');
  });

  it('rejects a tenant whose stored webhook secret was tampered with', async () => {
    const sealedWebhook = sealPaymentSecret('tenant-A', 'webhook-secret', 'wh-real');
    selectRawCredsRow({
      razorpay_key_id: 'rzp_test_tampered_hook',
      razorpay_key_secret: sealPaymentSecret('tenant-A', 'key-secret', 'real-secret'),
      webhook_secret: `${sealedWebhook.slice(0, -2)}AA`,
    });

    await expect(resolveRazorpayCredentials('tenant-A')).rejects.toThrow(/not configured/i);
  });

  it('does not fall back to deployment env keys when the saved row is unreadable', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    process.env.RAZORPAY_KEY_ID = 'rzp_test_deployment_env';
    process.env.RAZORPAY_KEY_SECRET = 'deployment_env_secret';
    selectRawCredsRow({
      razorpay_key_id: 'rzp_test_tenant_a',
      razorpay_key_secret: 'plaintext-left-over',
      webhook_secret: null,
    });

    await expect(resolveRazorpayCredentials('tenant-A')).rejects.toThrow(/not configured/i);
  });

  it('rejects tenant A ciphertext copied into tenant B\'s row', async () => {
    selectRawCredsRow({
      razorpay_key_id: 'rzp_test_somebody_else',
      razorpay_key_secret: sealPaymentSecret('tenant-A', 'key-secret', 'a-secret'),
      webhook_secret: null,
    });

    await expect(resolveRazorpayCredentials('tenant-B')).rejects.toThrow(/not configured/i);
  });

  it('fails closed when APP_ENCRYPTION_KEY is missing', async () => {
    selectTenantWithCreds('tenant-A', {
      razorpay_key_id: 'rzp_test_needs_master_key',
      razorpay_key_secret: 'sealed-earlier',
    });
    delete process.env.APP_ENCRYPTION_KEY;

    await expect(resolveRazorpayCredentials('tenant-A')).rejects.toThrow(/not configured/i);
  });

  it('serves each tenant its own sealed keys, unaffected by the other tenant', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'spice-garden';
    const rows = new Map<string, Record<string, unknown>>([
      [
        'spice-garden',
        {
          razorpay_key_id: 'rzp_test_spice',
          razorpay_key_secret: sealPaymentSecret('spice-garden', 'key-secret', 'spice_secret'),
          webhook_secret: sealPaymentSecret('spice-garden', 'webhook-secret', 'wh_spice'),
        },
      ],
      [
        'pizza-place',
        {
          razorpay_key_id: 'rzp_test_pizza',
          razorpay_key_secret: sealPaymentSecret('pizza-place', 'key-secret', 'pizza_secret'),
          webhook_secret: sealPaymentSecret('pizza-place', 'webhook-secret', 'wh_pizza'),
        },
      ],
    ]);
    db.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: (_column: string, tenant: string) => ({
          maybeSingle: async () =>
            table === 'restaurants'
              ? { data: { id: 'spice-garden' }, error: null }
              : { data: rows.get(tenant) ?? null, error: null },
        }),
      }),
    }));

    expect(await resolveRazorpayCredentials('spice-garden')).toEqual({
      keyId: 'rzp_test_spice',
      keySecret: 'spice_secret',
      webhookSecret: 'wh_spice',
    });
    expect(await resolveRazorpayCredentials('pizza-place')).toEqual({
      keyId: 'rzp_test_pizza',
      keySecret: 'pizza_secret',
      webhookSecret: 'wh_pizza',
    });

    // Tampering with pizza-place must not leak or break spice-garden.
    const pizza = rows.get('pizza-place') as Record<string, unknown>;
    rows.set('pizza-place', {
      ...pizza,
      razorpay_key_secret: `${String(pizza.razorpay_key_secret).slice(0, -2)}AA`,
    });
    resetRazorpayTenantCache();

    expect((await resolveRazorpayCredentials('spice-garden')).keyId).toBe('rzp_test_spice');
    await expect(resolveRazorpayCredentials('pizza-place')).rejects.toThrow(/not configured/i);
  });
});

describe('isRazorpayConfigured', () => {
  it('returns true from env without any DB hit', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_envkey0003';
    expect(await isRazorpayConfigured()).toBe(true);
    expect(db.from).not.toHaveBeenCalled();
  });

  it('returns true from dashboard credentials when env is unset', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectTenantWithCreds('tenant-A', {
      razorpay_key_id: 'rzp_test_dashboard0005',
      razorpay_key_secret: 'dashboard_secret_xyz',
    });
    expect(await isRazorpayConfigured()).toBe(true);
  });

  it('returns false when neither env nor dashboard credentials exist', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectTenantWithCreds('tenant-A', null);
    expect(await isRazorpayConfigured()).toBe(false);
  });

  it('returns false when resolution throws (no tenant configured)', async () => {
    expect(await isRazorpayConfigured()).toBe(false);
  });
});

describe('getDeploymentTenantId', () => {
  it('returns null when NEXT_PUBLIC_RESTO_ID is unset — no DB hit', async () => {
    expect(await getDeploymentTenantId()).toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });

  it('throws an actionable error when env set but no restaurants row exists', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-x';
    selectRestaurantsRow(null);
    await expect(getDeploymentTenantId()).rejects.toThrow(/clone-config\.sql step 3/);
  });

  it('resolves the env value to restaurants.id', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow('tenant-A');
    expect(await getDeploymentTenantId()).toBe('tenant-A');
  });

  it('caches the resolved tenant — DB hit exactly once (VC-6e)', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow('tenant-A');
    expect(await getDeploymentTenantId()).toBe('tenant-A');
    expect(await getDeploymentTenantId()).toBe('tenant-A');
    expect(db.from).toHaveBeenCalledTimes(1);
  });

  it('does not cache errors', async () => {
    process.env.NEXT_PUBLIC_RESTO_ID = 'resto-a';
    selectRestaurantsRow(null);
    await expect(getDeploymentTenantId()).rejects.toThrow();
    selectRestaurantsRow('tenant-A');
    expect(await getDeploymentTenantId()).toBe('tenant-A');
  });
});
