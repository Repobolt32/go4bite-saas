// @vitest-environment node
/**
 * S3 — WhatsApp order recovery, tenant A-vs-B isolation and abuse (live).
 *
 * Requires a throwaway Supabase; skipped when no database is configured, so a
 * run without one writes nothing. Both tenants hold orders for the same phone
 * in every isolation case, so a query that ignored the tenant would fail.
 *
 * WhatsApp delivery is mocked at the module boundary: the test captures the
 * generated code instead of calling Meta. No test logs a phone number, code,
 * or hash.
 */
import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { requestRecoveryOtp, verifyRecoveryOtp } from '@/app/actions/recoveryActions';
import { verifyCustomerSession } from '@/lib/auth';
import { hashRecoveryOtp } from '@/lib/recoveryOtp';
import {
  makeAdmin,
  isDBConfigured,
  tenantTag,
  provisionTenant,
  supabaseUrl,
} from './tenant-helpers';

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
const INVALID_CODE = { success: false, error: 'Invalid or expired code.' };
const RATE_LIMITED = { success: false, error: 'Too many attempts. Try again later.' };
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';

describe.skipIf(!isDBConfigured)(
  'S3 recovery tenant isolation and abuse (live — requires NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY)',
  () => {
    const tag = tenantTag();
    const slugA = `zz-rec-a-${tag}`;
    const slugB = `zz-rec-b-${tag}`;
    const phone = `9${Date.now().toString().slice(-9)}`;
    const emptyPhone = `8${Date.now().toString().slice(-9)}`;
    const ratePhone = `7${Date.now().toString().slice(-9)}`;
    const ipPhoneBase = (Number(Date.now().toString().slice(-8)) + 1_000) % 1_000_000_000;

    let admin: SupabaseClient;
    let anonClient: SupabaseClient | null = null;
    let authClient: SupabaseClient | null = null;
    let authUserId = '';
    let tenantA = '';
    let tenantB = '';
    let schemaReady = false;
    const seededOrderIds: string[] = [];
    const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};

    async function seedOrder(
      restaurantId: string,
      phoneLocal: string,
      label: string
    ): Promise<string> {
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
      seededOrderIds.push(data.id);
      return data.id;
    }

    async function seedPair(label: string): Promise<{ aId: string; bId: string }> {
      const aId = await seedOrder(tenantA, phone, `${label}A`);
      const bId = await seedOrder(tenantB, phone, `${label}B`);
      return { aId, bId };
    }

    function resetCookies(): void {
      harness.jar.clear();
      harness.setLog.length = 0;
    }

    async function issueCode(slug: string, phoneLocal: string): Promise<string> {
      harness.slug = slug;
      const res = await requestRecoveryOtp(phoneLocal);
      expect(res).toEqual({ success: true });
      const sent = harness.sent.at(-1);
      expect(sent).toBeDefined();
      return sent!.code;
    }

    /** The single OTP row this suite left for a tenant + phone. */
    async function otpRow(
      restaurantId: string,
      phoneLocal: string
    ): Promise<{ attempts: number; consumed_at: string | null }> {
      const { data, error } = await admin
        .from('recovery_otps')
        .select('attempts, consumed_at')
        .eq('restaurant_id', restaurantId)
        .eq('phone_local', phoneLocal)
        .order('created_at', { ascending: false })
        .limit(1)
        .single();
      if (error || !data) {
        throw new Error(`Failed to read recovery OTP row: ${error?.message ?? 'not found'}`);
      }
      return data as { attempts: number; consumed_at: string | null };
    }

    async function issueExpiredRow(phoneLocal: string, code: string): Promise<string> {
      const id = randomUUID();
      const { data, error } = await admin.rpc('issue_recovery_otp', {
        p_restaurant_id: tenantA,
        p_id: id,
        p_phone_local: phoneLocal,
        p_phone_e164: `+91${phoneLocal}`,
        p_code_hash: hashRecoveryOtp(id, phoneLocal, code),
        p_request_ip: harness.ip,
        // Negative TTL makes Postgres stamp expires_at in the past using the
        // database clock, independent of when the test's clock runs.
        p_ttl_seconds: -60,
        p_max_attempts: 3,
      });
      expect(error).toBeNull();
      expect(data).toBe('ok');
      return id;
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

      // A real `authenticated` role client for the direct-table denial case.
      if (anonKey) {
        anonClient = createClient(supabaseUrl, anonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const email = `zz-rec-${tag}@example.test`;
        const password = `zz-rec-${tag}-password`;
        const created = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
        });
        if (created.error || !created.data.user) {
          throw new Error(
            `Supabase auth user setup failed: ${created.error?.message ?? 'no user returned'}`
          );
        }
        authUserId = created.data.user.id;
        authClient = createClient(supabaseUrl, anonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const signedIn = await authClient.auth.signInWithPassword({ email, password });
        if (signedIn.error) {
          throw new Error(`Supabase auth sign-in failed: ${signedIn.error.message}`);
        }
      }
    });

    afterAll(async () => {
      for (const key of ENV_KEYS) {
        if (savedEnv[key] !== undefined) process.env[key] = savedEnv[key];
        else delete process.env[key];
      }

      if (schemaReady) {
        if (seededOrderIds.length > 0) {
          await admin.from('orders').delete().in('id', seededOrderIds.splice(0));
        }
        await admin
          .from('recovery_otps')
          .delete()
          .in('restaurant_id', [tenantA, tenantB].filter(Boolean));
        if (authUserId) await admin.auth.admin.deleteUser(authUserId);
      }
      if (tenantA) await admin.from('restaurants').delete().eq('id', tenantA);
      if (tenantB) await admin.from('restaurants').delete().eq('id', tenantB);
    });

    beforeEach(async () => {
      if (!schemaReady) return;
      resetCookies();
      harness.sent.length = 0;
      harness.slug = '';
      harness.ip = `198.51.100.${10 + Math.floor(Math.random() * 200)}`;
      // Each test owns its order graph and OTP ledger: the phone rate limit is
      // global, so a clean ledger per test keeps cases independent.
      if (seededOrderIds.length > 0) {
        await admin.from('orders').delete().in('id', seededOrderIds.splice(0));
      }
      if (tenantA || tenantB) {
        await admin
          .from('recovery_otps')
          .delete()
          .in('restaurant_id', [tenantA, tenantB].filter(Boolean));
      }
    });

    it('A-issued code recovers only A orders, mints a verified session, and refuses replay', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      const a1 = await seedOrder(tenantA, phone, 'A1');
      const a2 = await seedOrder(tenantA, phone, 'A2');
      const b1 = await seedOrder(tenantB, phone, 'B1');
      const expected = [a1, a2].sort();

      const code = await issueCode(slugA, phone);
      const verified = await verifyRecoveryOtp(phone, code);

      expect(verified.success).toBe(true);
      const ids = (verified.data ?? []).map((o) => o.id).sort();
      expect(ids).toEqual(expected);
      expect(ids).not.toContain(b1);

      expect(harness.setLog).toHaveLength(1);
      expect(harness.setLog[0]).toMatchObject({
        name: 'customer_session',
        options: { httpOnly: true, secure: true, sameSite: 'lax', maxAge: 1800, path: '/' },
      });

      const session = await verifyCustomerSession();
      expect(session.success).toBe(true);
      expect(session.session?.phoneVerified).toBe(true);
      expect([...(session.session?.orderIds ?? [])].sort()).toEqual(expected);
      expect(session.session?.orderIds).not.toContain(b1);

      // Replay yields no session, no order data, and no second cookie.
      const replay = await verifyRecoveryOtp(phone, code);
      expect(replay).toEqual(INVALID_CODE);
      expect(harness.setLog).toHaveLength(1);
    });

    it('a code issued on A cannot be verified on B; a fresh B code returns only B orders', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      const { aId, bId } = await seedPair('X');

      const codeA = await issueCode(slugA, phone);
      harness.slug = slugB;
      const crossTenant = await verifyRecoveryOtp(phone, codeA);
      expect(crossTenant).toEqual(INVALID_CODE);
      expect(harness.setLog).toHaveLength(0);

      const codeB = await issueCode(slugB, phone);
      const verifiedB = await verifyRecoveryOtp(phone, codeB);
      expect(verifiedB.success).toBe(true);
      const idsB = (verifiedB.data ?? []).map((o) => o.id);
      expect(idsB).toEqual([bId]);
      expect(idsB).not.toContain(aId);
    });

    it('locks the code after three wrong attempts and refuses the correct code', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      await seedPair('L');

      const code = await issueCode(slugA, phone);
      const wrong = code === '000000' ? '111111' : '000000';

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        expect(await verifyRecoveryOtp(phone, wrong)).toEqual(INVALID_CODE);
        const row = await otpRow(tenantA, phone);
        expect(row.attempts).toBe(attempt);
        if (attempt < 3) expect(row.consumed_at).toBeNull();
        else expect(row.consumed_at).not.toBeNull();
      }

      expect(await verifyRecoveryOtp(phone, code)).toEqual(INVALID_CODE);
      expect(harness.setLog).toHaveLength(0);
    });

    it('allows exactly one of two parallel verifications to succeed', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      const { aId, bId } = await seedPair('P');
      const code = await issueCode(slugA, phone);

      const results = await Promise.all([
        verifyRecoveryOtp(phone, code),
        verifyRecoveryOtp(phone, code),
      ]);
      const winners = results.filter((r) => r.success);
      expect(winners).toHaveLength(1);
      expect(results.filter((r) => !r.success)).toHaveLength(1);
      expect(harness.setLog).toHaveLength(1);

      expect((winners[0].data ?? []).map((o) => o.id)).toEqual([aId]);
      expect((winners[0].data ?? []).map((o) => o.id)).not.toContain(bId);

      const row = await otpRow(tenantA, phone);
      expect(row.consumed_at).not.toBeNull();
    });

    it('returns an empty result and mints no session when the phone has no orders in this tenant', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      const { count } = await admin
        .from('orders')
        .select('id', { count: 'exact', head: true })
        .eq('customer_phone', emptyPhone);
      expect(count).toBe(0);

      const code = await issueCode(slugA, emptyPhone);
      const res = await verifyRecoveryOtp(emptyPhone, code);
      expect(res).toEqual({ success: true, data: [] });
      expect(harness.setLog).toHaveLength(0);
    });

    it('enforces the global 3-per-15-minutes phone rate limit without calling the provider', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      for (let i = 0; i < 3; i += 1) {
        await issueCode(slugA, ratePhone);
      }
      harness.slug = slugA;
      expect(await requestRecoveryOtp(ratePhone)).toEqual(RATE_LIMITED);
      expect(harness.sent).toHaveLength(3);
    });

    it('refuses a code expired by the database clock without a session, order data, or cookie', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      const a1 = await seedOrder(tenantA, phone, 'AE');
      const b1 = await seedOrder(tenantB, phone, 'BE');
      const code = '246813';
      const rowId = await issueExpiredRow(phone, code);

      // The database itself refuses to consume the expired row, even via the
      // service role with the correct id: expiry is measured by its clock.
      const consumed = await admin.rpc('consume_recovery_otp', {
        p_restaurant_id: tenantA,
        p_id: rowId,
      });
      expect(consumed.error).toBeNull();
      expect(consumed.data).toBe(false);

      harness.slug = slugA;
      const res = await verifyRecoveryOtp(phone, code);
      expect(res).toEqual(INVALID_CODE);
      expect(harness.setLog).toHaveLength(0);

      // The phone still has orders at both tenants, so the refusal is expiry,
      // not an empty result.
      const oracle = await admin.from('orders').select('id').in('id', [a1, b1]);
      expect(oracle.error).toBeNull();
      expect(oracle.data).toHaveLength(2);
    });

    it('refuses the 11th request from one IP in an hour without calling the provider', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      harness.ip = '203.0.113.77';
      // Distinct phones so the 3-per-phone limit cannot mask the IP limit.
      const phones = Array.from({ length: 11 }, (_, i) =>
        `6${String(ipPhoneBase + i).padStart(9, '0').slice(-9)}`
      );

      for (const phoneLocal of phones.slice(0, 10)) {
        await issueCode(slugA, phoneLocal);
      }
      expect(harness.sent).toHaveLength(10);

      harness.slug = slugA;
      expect(await requestRecoveryOtp(phones[10])).toEqual(RATE_LIMITED);
      // Refused before any provider call.
      expect(harness.sent).toHaveLength(10);

      const ledger = await admin
        .from('recovery_otps')
        .select('phone_local')
        .eq('request_ip', '203.0.113.77');
      expect(ledger.error).toBeNull();
      expect(ledger.data).toHaveLength(10);
      const distinct = new Set(
        (ledger.data ?? []).map((r) => (r as { phone_local: string }).phone_local)
      );
      expect(distinct.size).toBe(10);
    });

    it('denies anon and authenticated direct table access while the service role reads and writes', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      expect(anonKey).not.toBe('');
      expect(anonClient).not.toBeNull();
      expect(authClient).not.toBeNull();
      const anon = anonClient as SupabaseClient;
      const authed = authClient as SupabaseClient;

      const rowId = randomUUID();
      const code = '135790';
      const issued = await admin.rpc('issue_recovery_otp', {
        p_restaurant_id: tenantA,
        p_id: rowId,
        p_phone_local: phone,
        p_phone_e164: `+91${phone}`,
        p_code_hash: hashRecoveryOtp(rowId, phone, code),
        p_request_ip: harness.ip,
        p_ttl_seconds: 300,
        p_max_attempts: 3,
      });
      expect(issued.error).toBeNull();
      expect(issued.data).toBe('ok');

      // Service-role oracle: the row exists and is readable.
      const oracle = await admin.from('recovery_otps').select('id').eq('id', rowId);
      expect(oracle.error).toBeNull();
      expect(oracle.data).toHaveLength(1);

      // Read denial is either grant-level (error) or RLS-empty (zero rows).
      const anonSelect = await anon.from('recovery_otps').select('id').eq('id', rowId);
      expect(anonSelect.error !== null || (anonSelect.data?.length ?? 0) === 0).toBe(true);
      expect(anonSelect.data?.length ?? 0).toBe(0);

      const authedSelect = await authed.from('recovery_otps').select('id').eq('id', rowId);
      expect(authedSelect.error !== null || (authedSelect.data?.length ?? 0) === 0).toBe(true);
      expect(authedSelect.data?.length ?? 0).toBe(0);

      // Write denial. Clean up first in case RLS is broken, then assert.
      const anonInsertId = randomUUID();
      const anonInsert = await anon.from('recovery_otps').insert({
        id: anonInsertId,
        restaurant_id: tenantA,
        phone_local: emptyPhone,
        phone_e164: `+91${emptyPhone}`,
        code_hash: hashRecoveryOtp(anonInsertId, emptyPhone, code),
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      });
      await admin.from('recovery_otps').delete().eq('id', anonInsertId);
      expect(anonInsert.error).not.toBeNull();

      const authedUpdate = await authed
        .from('recovery_otps')
        .update({ attempts: 99 })
        .eq('id', rowId);
      expect(authedUpdate.error !== null || (authedUpdate.data?.length ?? 0) === 0).toBe(true);

      const authedDelete = await authed.from('recovery_otps').delete().eq('id', rowId);
      expect(authedDelete.error !== null || (authedDelete.data?.length ?? 0) === 0).toBe(true);

      const after = await admin
        .from('recovery_otps')
        .select('attempts')
        .eq('id', rowId)
        .single();
      expect(after.error).toBeNull();
      expect((after.data as { attempts: number }).attempts).toBe(0);

      // The service role retains full access.
      const serviceDelete = await admin
        .from('recovery_otps')
        .delete()
        .eq('id', rowId)
        .select('id');
      expect(serviceDelete.error).toBeNull();
      expect(serviceDelete.data).toHaveLength(1);
    });

    it('never writes a phone number, code, or hash to the test output', async (ctx) => {
      if (!schemaReady) { ctx.skip(); return; }
      await seedPair('O');

      const captured: unknown[][] = [];
      const spies = (['log', 'warn', 'error'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
          captured.push(args);
        })
      );

      let code = '';
      try {
        harness.slug = slugA;
        expect(await requestRecoveryOtp(phone)).toEqual({ success: true });
        const sent = harness.sent.at(-1);
        expect(sent).toBeDefined();
        code = sent!.code;
        expect((await verifyRecoveryOtp(phone, code)).success).toBe(true);
      } finally {
        for (const spy of spies) spy.mockRestore();
      }

      const { data } = await admin
        .from('recovery_otps')
        .select('code_hash')
        .eq('restaurant_id', tenantA)
        .eq('phone_local', phone);
      const hash = (data?.[0] as { code_hash?: string } | undefined)?.code_hash ?? '';
      expect(hash).not.toBe('');

      const output = JSON.stringify(captured);
      expect(output).not.toContain(phone);
      expect(output).not.toContain(`+91${phone}`);
      expect(output).not.toContain(code);
      expect(output).not.toContain(hash);
    });
  }
);
