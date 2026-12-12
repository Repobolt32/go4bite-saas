// @vitest-environment node
/**
 * S3 — WhatsApp order recovery, tenant A-vs-B isolation (live).
 *
 * Runs only against a throwaway Supabase; skipped when no database is
 * configured. Both tenants hold orders for the same phone number, so a suite
 * that passes with only one tenant present cannot pass here.
 *
 * WhatsApp delivery is mocked at the module boundary: the test captures the
 * generated code instead of calling Meta.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import { requestRecoveryOtp, verifyRecoveryOtp } from '@/app/actions/recoveryActions';
import { verifyCustomerSession } from '@/lib/auth';
import {
  makeAdmin,
  isDBConfigured,
  tenantTag,
  provisionTenant,
} from '../tenancy/tenant-helpers';

const harness = vi.hoisted(() => ({
  slug: '',
  ip: '198.51.100.10',
  jar: new Map<string, { value: string; options?: Record<string, unknown> }>(),
  setLog: [] as Array<{ name: string; value: string; options?: Record<string, unknown> }>,
  sent: [] as Array<{ phoneE164: string; code: string }>,
}));

vi.mock('next/headers', () => ({
  headers: async () => {
    const h = new Headers({ 'x-real-ip': harness.ip });
    if (harness.slug) h.set('x-go4bite-tenant', harness.slug);
    return h;
  },
  cookies: async () => ({
    get: (name: string) => {
      const entry = harness.jar.get(name);
      return entry ? { name, value: entry.value } : undefined;
    },
    set: (name: string, value: string, options?: Record<string, unknown>) => {
      harness.jar.set(name, { value, options });
      harness.setLog.push({ name, value, options });
    },
    delete: (name: string) => harness.jar.delete(name),
  }),
}));

vi.mock('@/lib/whatsapp', () => ({
  sendWhatsAppOtp: async (phoneE164: string, code: string) => {
    harness.sent.push({ phoneE164, code });
    return { status: 'sent', messageId: `wamid.test.${harness.sent.length}` };
  },
}));

const ENV_KEYS = [
  'TRUST_PROXY',
  'RECOVERY_OTP_ENABLED',
  'RECOVERY_OTP_SECRET',
  'RECOVERY_PHONE_COUNTRY_CODE',
  'RECOVERY_OTP_TTL_SECONDS',
  'RECOVERY_OTP_MAX_ATTEMPTS',
  'RECOVERY_SESSION_TTL_SECONDS',
  'RECOVERY_LOOKBACK_ORDERS',
  'RECOVERY_LOOKBACK_DAYS',
] as const;

const TEST_OTP_SECRET = 'integration-test-recovery-otp-secret-32chars!';

describe.skipIf(!isDBConfigured)('S3 recovery tenant isolation (live)', () => {
  const tag = tenantTag();
  const slugA = `zz-rec-a-${tag}`;
  const slugB = `zz-rec-b-${tag}`;
  const phone = `9${Date.now().toString().slice(-9)}`;
  const otherPhone = `8${Date.now().toString().slice(-9)}`;

  let admin: SupabaseClient;
  let tenantA: string;
  let tenantB: string;
  let schemaReady = false;
  const orderIds: string[] = [];
  const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

  async function seedOrder(restaurantId: string, phoneLocal: string, label: string): Promise<string> {
    const { data, error } = await admin
      .from('orders')
      .insert({
        restaurant_id: restaurantId,
        customer_name: `${tag}-${label}`,
        customer_phone: phoneLocal,
        delivery_address: '100 Recovery Integration Lane, Test City',
        payment_method: 'cod',
        payment_status: 'pending',
        order_status: 'created',
        total_amount: 240,
        delivery_fee: 30,
        discount_amount: 0,
        rider_earning: 0,
        distance_km: 1.5,
        lat: 0,
        lng: 0,
        friendly_id: `${tag}-${label}`,
        items: [{ name: 'Recovery Test Meal', quantity: 1, price: 210 }],
      })
      .select('id')
      .single();

    if (error || !data) {
      throw new Error(`Failed to seed order (${label}): ${error?.message ?? 'unknown'}`);
    }
    orderIds.push(data.id);
    return data.id;
  }

  function resetCookies(): void {
    harness.jar.clear();
    harness.setLog.length = 0;
  }

  beforeAll(async () => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.TRUST_PROXY = '1';
    process.env.RECOVERY_OTP_ENABLED = 'true';
    process.env.RECOVERY_OTP_SECRET = TEST_OTP_SECRET;

    admin = makeAdmin();

    // The suite needs this migration applied. Probe before provisioning so a
    // database without it is skipped without writing any rows.
    const probe = await admin.from('recovery_otps').select('id').limit(1);
    schemaReady = !probe.error;
    if (!schemaReady) return;

    tenantA = await provisionTenant(admin, slugA, `Recovery A ${tag}`);
    tenantB = await provisionTenant(admin, slugB, `Recovery B ${tag}`);
  });

  afterAll(async () => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] !== undefined) process.env[key] = savedEnv[key];
      else delete process.env[key];
    }

    if (schemaReady && (tenantA || tenantB)) {
      if (orderIds.length > 0) {
        await admin.from('orders').delete().in('id', orderIds);
      }
      await admin
        .from('recovery_otps')
        .delete()
        .in('restaurant_id', [tenantA, tenantB].filter(Boolean));
    }
    if (tenantA) await admin.from('restaurants').delete().eq('id', tenantA);
    if (tenantB) await admin.from('restaurants').delete().eq('id', tenantB);
  });

  beforeEach(async () => {
    if (!schemaReady) return;
    resetCookies();
    harness.sent.length = 0;
    harness.ip = `198.51.100.${10 + Math.floor(Math.random() * 200)}`;
    // The rate limit is global per phone, so each test starts from a clean OTP
    // ledger instead of inheriting prior tests' issue counts.
    if (tenantA || tenantB) {
      await admin
        .from('recovery_otps')
        .delete()
        .in('restaurant_id', [tenantA, tenantB].filter(Boolean));
    }
  });

  async function issueCode(slug: string, phoneLocal: string): Promise<string> {
    harness.slug = slug;
    const res = await requestRecoveryOtp(phoneLocal);
    expect(res).toEqual({ success: true });
    const sent = harness.sent.at(-1);
    expect(sent).toBeDefined();
    return sent!.code;
  }

  it('A-issued code recovers only A orders, mints a verified session, and refuses replay', async (ctx) => {
    if (!schemaReady) { ctx.skip(); return; }
    const a1 = await seedOrder(tenantA, phone, 'A1');
    const a2 = await seedOrder(tenantA, phone, 'A2');
    const b1 = await seedOrder(tenantB, phone, 'B1');

    const code = await issueCode(slugA, phone);
    const verified = await verifyRecoveryOtp(phone, code);

    expect(verified.success).toBe(true);
    const ids = (verified.data ?? []).map((o) => o.id);
    expect(ids).toEqual(expect.arrayContaining([a1, a2]));
    expect(ids).not.toContain(b1);
    expect(ids).toHaveLength(2);

    expect(harness.setLog).toHaveLength(1);
    expect(harness.setLog[0]).toMatchObject({
      name: 'customer_session',
      options: { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 1800, path: '/' },
    });

    const session = await verifyCustomerSession();
    expect(session.success).toBe(true);
    expect(session.session?.phoneVerified).toBe(true);
    expect(session.session?.phone).toBe(phone);
    expect(session.session?.orderIds).toEqual(expect.arrayContaining([a1, a2]));
    expect(session.session?.orderIds).not.toContain(b1);

    const replay = await verifyRecoveryOtp(phone, code);
    expect(replay).toEqual({ success: false, error: 'Invalid or expired code.' });
    expect(harness.setLog).toHaveLength(1);
  });

  it('a code issued on A cannot be verified on B; a fresh B code returns only B orders', async (ctx) => {
    if (!schemaReady) { ctx.skip(); return; }
    const a1 = await seedOrder(tenantA, phone, 'A3');
    const b1 = await seedOrder(tenantB, phone, 'B2');

    const codeA = await issueCode(slugA, phone);
    harness.slug = slugB;
    const crossTenant = await verifyRecoveryOtp(phone, codeA);
    expect(crossTenant).toEqual({ success: false, error: 'Invalid or expired code.' });
    expect(harness.setLog).toHaveLength(0);

    const codeB = await issueCode(slugB, phone);
    const verifiedB = await verifyRecoveryOtp(phone, codeB);
    expect(verifiedB.success).toBe(true);
    const idsB = (verifiedB.data ?? []).map((o) => o.id);
    expect(idsB).toContain(b1);
    expect(idsB).not.toContain(a1);
    expect(idsB).toHaveLength(1);
  });

  it('locks the code after three wrong attempts and refuses the correct code', async (ctx) => {
    if (!schemaReady) { ctx.skip(); return; }
    await seedOrder(tenantA, phone, 'A4');
    const code = await issueCode(slugA, phone);
    const wrong = code === '000000' ? '111111' : '000000';

    for (let i = 0; i < 3; i += 1) {
      expect(await verifyRecoveryOtp(phone, wrong)).toEqual({
        success: false,
        error: 'Invalid or expired code.',
      });
    }
    expect(await verifyRecoveryOtp(phone, code)).toEqual({
      success: false,
      error: 'Invalid or expired code.',
    });
    expect(harness.setLog).toHaveLength(0);
  });

  it('allows exactly one of two parallel verifications to succeed', async (ctx) => {
    if (!schemaReady) { ctx.skip(); return; }
    await seedOrder(tenantA, phone, 'A5');
    const code = await issueCode(slugA, phone);

    const results = await Promise.all([
      verifyRecoveryOtp(phone, code),
      verifyRecoveryOtp(phone, code),
    ]);
    expect(results.filter((r) => r.success)).toHaveLength(1);
    expect(results.filter((r) => !r.success)).toHaveLength(1);
    expect(harness.setLog).toHaveLength(1);
  });

  it('returns an empty result and mints no session when the phone has no orders in this tenant', async (ctx) => {
    if (!schemaReady) { ctx.skip(); return; }
    const code = await issueCode(slugA, otherPhone);
    const res = await verifyRecoveryOtp(otherPhone, code);
    expect(res).toEqual({ success: true, data: [] });
    expect(harness.setLog).toHaveLength(0);
  });

  it('enforces the global 3-per-15-minutes phone rate limit', async (ctx) => {
    if (!schemaReady) { ctx.skip(); return; }
    for (let i = 0; i < 3; i += 1) {
      await issueCode(slugA, phone);
    }
    harness.slug = slugA;
    expect(await requestRecoveryOtp(phone)).toEqual({
      success: false,
      error: 'Too many attempts. Try again later.',
    });
  });
});
