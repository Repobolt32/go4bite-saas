import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { sealPaymentSecret } from '@/lib/paymentSecrets';

// S4-07: tenant payment secrets are sealed at rest; use a throwaway master key
// when the environment does not provide one.
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 9).toString('base64');

// Live-DB verification for restaurant_payment_settings (plan Task 11).
// Follows src/tests/integration/rls/anon.test.ts conventions:
//  - describe.skipIf(!isDBConfigured) env gate (real anon + service-role clients)
//  - TAG-prefixed state is not needed here (single row keyed by tenant), but we
//    snapshot/restore the tenant's row so the deployment's real keys are never lost.
//  - Service-role can read/write; anon must be denied (RLS with zero policies).
//  - Proves resolveRazorpayCredentials prefers DB over env, and action masking works.

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  unstable_cache: (fn: unknown) => fn,
}));
vi.mock('next/headers', () => ({
  headers: vi.fn().mockResolvedValue(new Headers()),
  cookies: vi.fn().mockResolvedValue({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }),
}));

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';
const isDBConfigured =
  supabaseUrl &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder' &&
  anonKey !== '' &&
  !anonKey.includes('your-anon-key');

const FAKE_KEY_ID = 'rzp_test_liveintegration123456';
const FAKE_SECRET = 'integration_secret_123456';
const FAKE_WEBHOOK = 'wh_integration_live_test';

describe.skipIf(!isDBConfigured)('payment-settings live: restaurant_payment_settings', () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let tenantId = '';
  let stashedRow: Record<string, unknown> | null = null;
  let originalRazorpayKeyId: string | undefined;

  /** Fixture row with both secrets sealed for this tenant (S4-07). */
  const sealedFixtureRow = () => ({
    restaurant_id: tenantId,
    razorpay_key_id: FAKE_KEY_ID,
    razorpay_key_secret: sealPaymentSecret(tenantId, 'key-secret', FAKE_SECRET),
    webhook_secret: sealPaymentSecret(tenantId, 'webhook-secret', FAKE_WEBHOOK),
    updated_at: new Date().toISOString(),
  });

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    anon = createClient(supabaseUrl, anonKey);

    // Resolve tenant like getDeploymentTenantId does (restaurants.restaurant_id = NEXT_PUBLIC_RESTO_ID)
    const restoId = process.env.NEXT_PUBLIC_RESTO_ID || 'go4bite';
    const { data: rest, error: restErr } = await admin
      .from('restaurants')
      .select('id')
      .eq('restaurant_id', restoId)
      .maybeSingle();
    if (restErr || !rest) throw new Error(`tenant lookup failed for ${restoId}: ${restErr?.message}`);
    tenantId = (rest as { id: string }).id;

    const { data: existing, error: selErr } = await admin
      .from('restaurant_payment_settings')
      .select('*')
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    if (selErr) throw new Error(`snapshot read failed: ${selErr.message}`);
    stashedRow = (existing as Record<string, unknown> | null) ?? null;

    originalRazorpayKeyId = process.env.RAZORPAY_KEY_ID;
  });

  afterAll(async () => {
    if (!isDBConfigured) return;
    try {
      if (stashedRow) {
        await admin.from('restaurant_payment_settings').upsert(stashedRow as never, { onConflict: 'restaurant_id' });
      } else if (tenantId) {
        await admin.from('restaurant_payment_settings').delete().eq('restaurant_id', tenantId);
      }
    } finally {
      const { resetRazorpayTenantCache } = await import('@/lib/razorpayCredentials');
      resetRazorpayTenantCache();
      if (originalRazorpayKeyId === undefined) delete process.env.RAZORPAY_KEY_ID;
      else process.env.RAZORPAY_KEY_ID = originalRazorpayKeyId;
      try {
        const { resetRazorpayClientCache } = await import('@/lib/razorpay');
        resetRazorpayClientCache();
      } catch {}
    }
  });

  it('service-role round-trip: upsert and read back sealed row', async () => {
    const fixture = sealedFixtureRow();
    const { error: upErr } = await admin.from('restaurant_payment_settings').upsert(
      fixture as never,
      { onConflict: 'restaurant_id' }
    );
    expect(upErr).toBeNull();

    const { data, error } = await admin
      .from('restaurant_payment_settings')
      .select('razorpay_key_id, razorpay_key_secret, webhook_secret')
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    expect(error).toBeNull();
    expect(data?.razorpay_key_id).toBe(FAKE_KEY_ID);
    // S4-07: the row carries sealed envelopes, never the plaintext secrets.
    expect((data as { razorpay_key_secret: string }).razorpay_key_secret).toBe(
      fixture.razorpay_key_secret
    );
    expect((data as { razorpay_key_secret: string }).razorpay_key_secret).toMatch(/^v1\./);
    expect((data as { razorpay_key_secret: string }).razorpay_key_secret).not.toContain(FAKE_SECRET);
    expect(data?.webhook_secret).toBe(fixture.webhook_secret);
    expect(data?.webhook_secret).not.toContain(FAKE_WEBHOOK);
  });

  it('resolveRazorpayCredentials returns DB row (real path, not mocked)', async () => {
    const { resetRazorpayTenantCache, resolveRazorpayCredentials } = await import('@/lib/razorpayCredentials');
    resetRazorpayTenantCache();
    const creds = await resolveRazorpayCredentials(tenantId);
    expect(creds.keyId).toBe(FAKE_KEY_ID);
    expect(creds.keySecret).toBe(FAKE_SECRET);
    expect(creds.webhookSecret).toBe(FAKE_WEBHOOK);
  });

  it('DB wins over env: resolver still returns DB key when env differs', async () => {
    process.env.RAZORPAY_KEY_ID = 'rzp_test_env_other_999999';
    const { resetRazorpayTenantCache, resolveRazorpayCredentials } = await import('@/lib/razorpayCredentials');
    resetRazorpayTenantCache();
    const creds = await resolveRazorpayCredentials(tenantId);
    expect(creds.keyId).toBe(FAKE_KEY_ID);
  });

  it('anon read denial (RLS): anon SELECT returns 0 rows or error', async () => {
    const { data, error } = await anon
      .from('restaurant_payment_settings')
      .select('razorpay_key_id')
      .eq('restaurant_id', tenantId);
    expect(error !== null || (data?.length ?? 0) === 0, `anon read: ${error?.message} rows=${data?.length}`).toBe(true);
  });

  it('anon write denial: anon INSERT returns error', async () => {
    const { error } = await anon.from('restaurant_payment_settings').insert({
      restaurant_id: tenantId,
      razorpay_key_id: 'rzp_test_anon',
      razorpay_key_secret: 'x',
    } as never);
    expect(error).not.toBeNull();
    // cleanup if RLS broken and row leaked under same tenant: restore fake row
    await admin.from('restaurant_payment_settings').upsert(
      sealedFixtureRow() as never,
      { onConflict: 'restaurant_id' }
    );
  });

  it('getPaymentSettings masking: keyIdMasked contains **** and never leaks secret', async () => {
    const { getPaymentSettings } = await import('@/app/actions/paymentSettingsActions');
    const res = await getPaymentSettings();
    expect(res.success).toBe(true);
    if (!res.success) return;
    const masked = (res.data as { keyIdMasked: string | null }).keyIdMasked;
    expect(masked).toContain('****');
    expect(masked).not.toBe(FAKE_KEY_ID);
    expect(JSON.stringify(res)).not.toContain(FAKE_SECRET);
  });

  it('save → clear lifecycle via real actions', async () => {
    const { savePaymentSettings, clearPaymentSettings, getPaymentSettings } = await import('@/app/actions/paymentSettingsActions');
    const saveRes = await savePaymentSettings({ keyId: FAKE_KEY_ID, keySecret: FAKE_SECRET, webhookSecret: FAKE_WEBHOOK });
    expect(saveRes.success).toBe(true);
    const { data: row } = await admin
      .from('restaurant_payment_settings')
      .select('razorpay_key_id')
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    expect((row as { razorpay_key_id: string } | null)?.razorpay_key_id).toBe(FAKE_KEY_ID);

    const clearRes = await clearPaymentSettings();
    expect(clearRes.success).toBe(true);
    const { data: afterClear } = await admin
      .from('restaurant_payment_settings')
      .select('razorpay_key_id')
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    expect(afterClear).toBeNull();

    // restore fake row for remaining tests and afterAll
    await admin.from('restaurant_payment_settings').upsert(
      sealedFixtureRow() as never,
      { onConflict: 'restaurant_id' }
    );
    const { resetRazorpayTenantCache } = await import('@/lib/razorpayCredentials');
    resetRazorpayTenantCache();
    // verify getPaymentSettings sees dashboard after restore
    const afterRestore = await getPaymentSettings();
    expect((afterRestore as { success: boolean; data?: { source: string } }).success).toBe(true);
  });

  it('isRazorpayConfigured true with DB row, false after clear when env absent', async () => {
    const { isRazorpayConfigured, resetRazorpayTenantCache } = await import('@/lib/razorpayCredentials');
    resetRazorpayTenantCache();
    // ensure env absent for this check
    const savedEnv = process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_ID;

    resetRazorpayTenantCache();
    expect(await isRazorpayConfigured()).toBe(true);

    // clear DB row
    await admin.from('restaurant_payment_settings').delete().eq('restaurant_id', tenantId);
    resetRazorpayTenantCache();
    expect(await isRazorpayConfigured()).toBe(false);

    // restore for afterAll
    await admin.from('restaurant_payment_settings').upsert(
      sealedFixtureRow() as never,
      { onConflict: 'restaurant_id' }
    );
    resetRazorpayTenantCache();
    if (savedEnv !== undefined) process.env.RAZORPAY_KEY_ID = savedEnv;
  });
});

// Optional live Razorpay API check: only when a REAL test key is configured.
// Skip the fallback fake key injected by src/tests/setup.ts (rzp_test_unit).
const razorKey = process.env.RAZORPAY_KEY_ID || '';
const isTestKey = razorKey.startsWith('rzp_test_') && razorKey !== 'rzp_test_unit';
describe.skipIf(!isDBConfigured || !isTestKey)('live Razorpay API (test-mode order)', () => {
  it('creates and fetches a ₹1 test order', async () => {
    const Razorpay = (await import('razorpay')).default;
    const rzp = new Razorpay({
      key_id: razorKey,
      key_secret: process.env.RAZORPAY_KEY_SECRET || 'test_secret',
    });
    const order = await rzp.orders.create({ amount: 100, currency: 'INR', receipt: `live_test_${Date.now()}` });
    expect(order.id).toBeTruthy();
    const fetched = await rzp.orders.fetch(order.id);
    expect(fetched.id).toBe(order.id);
  });
});
