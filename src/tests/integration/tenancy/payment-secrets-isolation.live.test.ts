// @vitest-environment node
/**
 * S4-07 / S4-11 — tenant payment secrets are sealed at rest and unsealed only
 * per tenant (live, two tenants).
 *
 * Runs only against a throwaway Supabase configured through
 * NEXT_PUBLIC_SUPABASE_URL + a service key; skipped when no database is
 * configured. Both restaurants are provisioned through the S4 RPC, so the case
 * where neither is the deployment tenant is proven as well: a tenant without
 * its own keys fails closed instead of inheriting the deployment's env keys.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { sealPaymentSecret, unsealPaymentSecret } from '@/lib/paymentSecrets';
import {
  PaymentTenantError,
  resetRazorpayTenantCache,
  resolveRazorpayCredentials,
} from '@/lib/razorpayCredentials';
import { isDBConfigured, makeAdmin, provisionTenant, tenantTag } from './tenant-helpers';

// S4-07: production refuses payment secret I/O without APP_ENCRYPTION_KEY. The
// throwaway run supplies its own master key.
process.env.APP_ENCRYPTION_KEY ||= Buffer.alloc(32, 7).toString('base64');

const A_KEY_ID = 'rzp_test_s4_a_123456';
const A_KEY_SECRET = 's4_key_secret_tenant_a_plaintext';
const A_WEBHOOK = 'wh_s4_tenant_a_plaintext';
const B_KEY_ID = 'rzp_test_s4_b_654321';
const B_KEY_SECRET = 's4_key_secret_tenant_b_plaintext';
const B_WEBHOOK = 'wh_s4_tenant_b_plaintext';

describe.skipIf(!isDBConfigured)('S4 payment secret tenant isolation (live)', () => {
  const tag = tenantTag();
  const slugA = `zz-s4pay-a-${tag}`;
  const slugB = `zz-s4pay-b-${tag}`;

  let admin: SupabaseClient;
  let tenantA = '';
  let tenantB = '';

  async function upsertRow(
    tenantId: string,
    keyId: string,
    keySecret: string,
    webhookSecret: string,
  ): Promise<void> {
    const { error } = await admin.from('restaurant_payment_settings').upsert(
      {
        restaurant_id: tenantId,
        razorpay_key_id: keyId,
        razorpay_key_secret: keySecret,
        webhook_secret: webhookSecret,
        updated_at: new Date().toISOString(),
      } as never,
      { onConflict: 'restaurant_id' },
    );
    if (error) throw new Error(`payment row upsert failed: ${error.message}`);
  }

  async function expectPaymentError(
    promise: Promise<unknown>,
    code: 'not_configured' | 'unreadable',
  ): Promise<void> {
    let caught: unknown = null;
    try {
      await promise;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PaymentTenantError);
    expect((caught as PaymentTenantError).code).toBe(code);
  }

  async function readRow(tenantId: string) {
    const { data, error } = await admin
      .from('restaurant_payment_settings')
      .select('razorpay_key_id, razorpay_key_secret, webhook_secret')
      .eq('restaurant_id', tenantId)
      .maybeSingle();
    if (error) throw new Error(`payment row read failed: ${error.message}`);
    return data as {
      razorpay_key_id: string;
      razorpay_key_secret: string;
      webhook_secret: string;
    } | null;
  }

  beforeAll(async () => {
    admin = makeAdmin();
    tenantA = await provisionTenant(admin, slugA, `S4 Pay A ${tag}`);
    tenantB = await provisionTenant(admin, slugB, `S4 Pay B ${tag}`);
  }, 60_000);

  afterAll(async () => {
    if (!admin || !tenantA || !tenantB) return;
    await admin
      .from('restaurant_payment_settings')
      .delete()
      .in('restaurant_id', [tenantA, tenantB]);
    await admin.from('restaurants').delete().in('id', [tenantA, tenantB]);
  }, 60_000);

  beforeEach(() => {
    resetRazorpayTenantCache();
  });

  it('stores sealed envelopes for A and never exposes the plaintext in the row', async () => {
    await upsertRow(
      tenantA,
      A_KEY_ID,
      sealPaymentSecret(tenantA, 'key-secret', A_KEY_SECRET),
      sealPaymentSecret(tenantA, 'webhook-secret', A_WEBHOOK),
    );

    const row = await readRow(tenantA);
    expect(row?.razorpay_key_id).toBe(A_KEY_ID);
    expect(row?.razorpay_key_secret).toMatch(/^v1\./);
    expect(row?.webhook_secret).toMatch(/^v1\./);
    expect(row?.razorpay_key_secret).not.toContain(A_KEY_SECRET);
    expect(row?.webhook_secret).not.toContain(A_WEBHOOK);

    const creds = await resolveRazorpayCredentials(tenantA);
    expect(creds).toEqual({
      keyId: A_KEY_ID,
      keySecret: A_KEY_SECRET,
      webhookSecret: A_WEBHOOK,
    });
  });

  it('keeps B unconfigured while A has keys, then resolves each tenant independently', async () => {
    await upsertRow(
      tenantA,
      A_KEY_ID,
      sealPaymentSecret(tenantA, 'key-secret', A_KEY_SECRET),
      sealPaymentSecret(tenantA, 'webhook-secret', A_WEBHOOK),
    );

    resetRazorpayTenantCache();
    await expectPaymentError(resolveRazorpayCredentials(tenantB), 'not_configured');

    // Save B's own keys: both tenants now resolve their own secrets and no
    // other tenant's.
    await upsertRow(
      tenantB,
      B_KEY_ID,
      sealPaymentSecret(tenantB, 'key-secret', B_KEY_SECRET),
      sealPaymentSecret(tenantB, 'webhook-secret', B_WEBHOOK),
    );

    resetRazorpayTenantCache();
    const a = await resolveRazorpayCredentials(tenantA);
    const b = await resolveRazorpayCredentials(tenantB);
    expect(a).toEqual({ keyId: A_KEY_ID, keySecret: A_KEY_SECRET, webhookSecret: A_WEBHOOK });
    expect(b).toEqual({ keyId: B_KEY_ID, keySecret: B_KEY_SECRET, webhookSecret: B_WEBHOOK });
  });

  it('treats a tampered or cross-tenant envelope as not configured (unreadable)', async () => {
    await upsertRow(
      tenantA,
      A_KEY_ID,
      sealPaymentSecret(tenantA, 'key-secret', A_KEY_SECRET),
      sealPaymentSecret(tenantA, 'webhook-secret', A_WEBHOOK),
    );

    // Copy A's sealed key secret onto B's row: the tenant-bound purpose makes
    // it unopenable, so B must fail closed instead of using A's key.
    await upsertRow(
      tenantB,
      B_KEY_ID,
      sealPaymentSecret(tenantA, 'key-secret', A_KEY_SECRET),
      sealPaymentSecret(tenantB, 'webhook-secret', B_WEBHOOK),
    );
    resetRazorpayTenantCache();
    await expectPaymentError(resolveRazorpayCredentials(tenantB), 'unreadable');

    // Malformed ciphertext fails the same way.
    await upsertRow(tenantB, B_KEY_ID, 'v1.not-a-real-envelope', 'v1.not-a-real-envelope');
    resetRazorpayTenantCache();
    await expectPaymentError(resolveRazorpayCredentials(tenantB), 'unreadable');
  });

  it('fails closed when the encryption key is missing, and unseal never throws', async () => {
    const sealed = sealPaymentSecret(tenantA, 'key-secret', A_KEY_SECRET);
    await upsertRow(tenantA, A_KEY_ID, sealed, sealPaymentSecret(tenantA, 'webhook-secret', A_WEBHOOK));

    const saved = process.env.APP_ENCRYPTION_KEY;
    delete process.env.APP_ENCRYPTION_KEY;
    try {
      expect(unsealPaymentSecret(tenantA, 'key-secret', sealed)).toBeNull();
      resetRazorpayTenantCache();
      await expectPaymentError(resolveRazorpayCredentials(tenantA), 'unreadable');
    } finally {
      if (saved === undefined) delete process.env.APP_ENCRYPTION_KEY;
      else process.env.APP_ENCRYPTION_KEY = saved;
      resetRazorpayTenantCache();
    }
  });
});
