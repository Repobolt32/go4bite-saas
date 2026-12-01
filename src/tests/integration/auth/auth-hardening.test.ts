import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * VC-3.1 (DB half): durable auth throttling, lock expiry, clear,
 * singleton owner TOTP step anti-replay, single-use recovery codes,
 * and RLS / privilege boundaries.
 *
 * All synthetic records are tagged with TAG and cleaned up in afterAll.
 */
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const anonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
  '';
const isDBConfigured =
  Boolean(supabaseUrl) &&
  !supabaseUrl.includes('your-project') &&
  serviceKey !== '' &&
  serviceKey !== 'placeholder';

const TAG = `VC31-${Date.now().toString(36)}`;

describe.skipIf(!isDBConfigured)('VC-3.1: auth hardening migration proof (DB)', () => {
  let admin: SupabaseClient;
  let anon: SupabaseClient;
  let tenantAId = '';
  let tenantBId = '';

  beforeAll(async () => {
    admin = createClient(supabaseUrl, serviceKey);
    anon = createClient(supabaseUrl, anonKey || serviceKey);

    const slugA = `${TAG.toLowerCase()}-a`;
    const slugB = `${TAG.toLowerCase()}-b`;
    const { data: idA, error: errA } = await admin.rpc('provision_tenant', {
      p_slug: slugA,
      p_name: `${TAG} A`,
    });
    if (errA || !idA) throw new Error(`provision_tenant A: ${errA?.message}`);
    tenantAId = idA as string;

    const { data: idB, error: errB } = await admin.rpc('provision_tenant', {
      p_slug: slugB,
      p_name: `${TAG} B`,
    });
    if (errB || !idB) throw new Error(`provision_tenant B: ${errB?.message}`);
    tenantBId = idB as string;
  });

  afterAll(async () => {
    // 1. Clean up throttle rows created by this test run
    await admin.from('auth_throttle').delete().like('key', `${TAG}:%`);

    // 2. Clean up recovery codes and owner_totp via tenant cleanup
    if (tenantAId || tenantBId) {
      const ids = [tenantAId, tenantBId].filter(Boolean);
      await admin.from('owner_recovery_codes').delete().in('restaurant_id', ids);
      await admin.from('owner_totp').delete().in('restaurant_id', ids);
      await admin.from('restaurants').delete().in('id', ids);
    }
  });

  describe('consume_auth_attempt & clear_auth_attempts', () => {
    it('concurrent calls never exceed limit (serialized via row locking)', async () => {
      const key = `${TAG}:throttle:concurrent`;
      const limit = 5;
      const windowSeconds = 60;
      const lockSeconds = 60;

      // Simulate 10 concurrent requests
      const calls = Array.from({ length: 10 }, () =>
        admin
          .rpc('consume_auth_attempt', {
            p_key: key,
            p_limit: limit,
            p_window_seconds: windowSeconds,
            p_lock_seconds: lockSeconds,
          })
          .single()
      );

      const results = await Promise.all(calls);

      // Verify no errors occurred
      for (const res of results) {
        expect(res.error).toBeNull();
      }

      const allowed = results.filter((r) => r.data?.allowed === true);
      const denied = results.filter((r) => r.data?.allowed === false);

      // With limit 5, attempts 1..4 succeed, the 5th hits the limit and triggers lock.
      // Thus exactly 4 succeed, and exactly 6 are denied.
      expect(allowed).toHaveLength(4);
      expect(denied).toHaveLength(6);

      // Remaining counts on allowed attempts are strictly within [1, 4]
      const remainingCounts = allowed.map((r) => r.data.remaining).sort((a, b) => a - b);
      expect(remainingCounts).toEqual([1, 2, 3, 4]);

      // All denied attempts have 0 remaining and retry_after_seconds > 0
      for (const d of denied) {
        expect(d.data.remaining).toBe(0);
        expect(d.data.retry_after_seconds).toBeGreaterThan(0);
      }

      await admin.rpc('clear_auth_attempts', { p_key: key });
    });

    it('sequential calls: attempts 1..4 allowed, 5th attempt locks, subsequent calls denied', async () => {
      const key = `${TAG}:throttle:sequential`;
      const limit = 5;
      const windowSeconds = 60;
      const lockSeconds = 60;

      // Attempts 1..4: allowed = true, remaining = 4..1, retry_after_seconds = 0
      for (let attempt = 1; attempt <= 4; attempt++) {
        const { data, error } = await admin
          .rpc('consume_auth_attempt', {
            p_key: key,
            p_limit: limit,
            p_window_seconds: windowSeconds,
            p_lock_seconds: lockSeconds,
          })
          .single();

        expect(error).toBeNull();
        expect(data?.allowed).toBe(true);
        expect(data?.remaining).toBe(limit - attempt);
        expect(data?.retry_after_seconds).toBe(0);
      }

      // 5th attempt: hits limit -> allowed = false, remaining = 0, retry_after_seconds > 0
      const fifth = await admin
        .rpc('consume_auth_attempt', {
          p_key: key,
          p_limit: limit,
          p_window_seconds: windowSeconds,
          p_lock_seconds: lockSeconds,
        })
        .single();

      expect(fifth.error).toBeNull();
      expect(fifth.data?.allowed).toBe(false);
      expect(fifth.data?.remaining).toBe(0);
      expect(fifth.data?.retry_after_seconds).toBe(lockSeconds);

      // Subsequent attempt while locked: allowed = false, remaining = 0, retry_after_seconds > 0
      const locked = await admin
        .rpc('consume_auth_attempt', {
          p_key: key,
          p_limit: limit,
          p_window_seconds: windowSeconds,
          p_lock_seconds: lockSeconds,
        })
        .single();

      expect(locked.error).toBeNull();
      expect(locked.data?.allowed).toBe(false);
      expect(locked.data?.remaining).toBe(0);
      expect(locked.data?.retry_after_seconds).toBeGreaterThan(0);

      await admin.rpc('clear_auth_attempts', { p_key: key });
    });

    it('lock expiry: updating locked_until to the past resets the window and allows next attempt', async () => {
      const key = `${TAG}:throttle:expiry`;
      const limit = 5;
      const windowSeconds = 60;
      const lockSeconds = 60;

      // Exhaust attempts to trigger lock
      for (let i = 0; i < 5; i++) {
        await admin.rpc('consume_auth_attempt', {
          p_key: key,
          p_limit: limit,
          p_window_seconds: windowSeconds,
          p_lock_seconds: lockSeconds,
        });
      }

      // Confirm row is currently locked
      const { data: rowBefore } = await admin
        .from('auth_throttle')
        .select('failures, locked_until')
        .eq('key', key)
        .single();
      expect(rowBefore?.failures).toBe(5);
      expect(rowBefore?.locked_until).toBeTruthy();

      // Update locked_until to past now() (1 hour in the past to avoid any clock skew)
      const pastTime = new Date(Date.now() - 3600_000).toISOString();
      const { error: updErr } = await admin
        .from('auth_throttle')
        .update({ locked_until: pastTime })
        .eq('key', key);
      expect(updErr).toBeNull();

      // Next call resets window and allows attempt
      const nextCall = await admin
        .rpc('consume_auth_attempt', {
          p_key: key,
          p_limit: limit,
          p_window_seconds: windowSeconds,
          p_lock_seconds: lockSeconds,
        })
        .single();

      expect(nextCall.error).toBeNull();
      expect(nextCall.data?.allowed).toBe(true);
      expect(nextCall.data?.remaining).toBe(limit - 1);
      expect(nextCall.data?.retry_after_seconds).toBe(0);

      // Verify row state was reset in database
      const { data: rowAfter } = await admin
        .from('auth_throttle')
        .select('failures, locked_until')
        .eq('key', key)
        .single();
      expect(rowAfter?.failures).toBe(1);
      expect(rowAfter?.locked_until).toBeNull();

      await admin.rpc('clear_auth_attempts', { p_key: key });
    });

    it('clear_auth_attempts deletes the throttle row for that key', async () => {
      const key = `${TAG}:throttle:clear`;

      // Seed a throttle row
      await admin.rpc('consume_auth_attempt', {
        p_key: key,
        p_limit: 5,
        p_window_seconds: 60,
        p_lock_seconds: 60,
      });

      const { data: beforeClear } = await admin
        .from('auth_throttle')
        .select('key')
        .eq('key', key);
      expect(beforeClear).toHaveLength(1);

      // Clear
      const { error: clearErr } = await admin.rpc('clear_auth_attempts', { p_key: key });
      expect(clearErr).toBeNull();

      const { data: afterClear } = await admin
        .from('auth_throttle')
        .select('key')
        .eq('key', key);
      expect(afterClear).toHaveLength(0);
    });
  });

  describe('owner_totp & consume_totp_step', () => {
    it('manages per-tenant owner_totp step tracking independently and denies replayed/past steps', async () => {
      // 1. Seed owner_totp for tenant A and tenant B independently (even identical secrets)
      const { error: upsertErrA } = await admin.from('owner_totp').upsert({
        restaurant_id: tenantAId,
        secret_encrypted: `${TAG}-sealed-secret`,
        confirmed_at: new Date().toISOString(),
        last_used_step: 100,
        updated_at: new Date().toISOString(),
      });
      expect(upsertErrA).toBeNull();

      const { error: upsertErrB } = await admin.from('owner_totp').upsert({
        restaurant_id: tenantBId,
        secret_encrypted: `${TAG}-sealed-secret`,
        confirmed_at: new Date().toISOString(),
        last_used_step: 50,
        updated_at: new Date().toISOString(),
      });
      expect(upsertErrB).toBeNull();

      // 2. Calling consume_totp_step(tenantAId, 101) returns true without affecting tenant B
      const step101 = await admin.rpc('consume_totp_step', {
        p_restaurant_id: tenantAId,
        p_step: 101,
      });
      expect(step101.error).toBeNull();
      expect(step101.data).toBe(true);

      const { data: rowA } = await admin
        .from('owner_totp')
        .select('last_used_step')
        .eq('restaurant_id', tenantAId)
        .single();
      expect(Number(rowA?.last_used_step)).toBe(101);

      const { data: rowB } = await admin
        .from('owner_totp')
        .select('last_used_step')
        .eq('restaurant_id', tenantBId)
        .single();
      expect(Number(rowB?.last_used_step)).toBe(50);

      // 3. Calling consume_totp_step(tenantAId, 101) again returns false (replay denied)
      const replay101 = await admin.rpc('consume_totp_step', {
        p_restaurant_id: tenantAId,
        p_step: 101,
      });
      expect(replay101.error).toBeNull();
      expect(replay101.data).toBe(false);

      // 4. Calling consume_totp_step(tenantAId, 100) returns false (past step denied)
      const past100 = await admin.rpc('consume_totp_step', {
        p_restaurant_id: tenantAId,
        p_step: 100,
      });
      expect(past100.error).toBeNull();
      expect(past100.data).toBe(false);

      // 5. When confirmed_at IS NULL, calling consume_totp_step(tenantAId, 102) returns false
      const { error: unconfirmErr } = await admin
        .from('owner_totp')
        .update({ confirmed_at: null })
        .eq('restaurant_id', tenantAId);
      expect(unconfirmErr).toBeNull();

      const unconfirmed102 = await admin.rpc('consume_totp_step', {
        p_restaurant_id: tenantAId,
        p_step: 102,
      });
      expect(unconfirmed102.error).toBeNull();
      expect(unconfirmed102.data).toBe(false);
    });
  });

  describe('owner_recovery_codes', () => {
    it('enforces single-use and tenant isolation via consume_owner_recovery_code RPC', async () => {
      const codeHash = `${TAG}-recovery-hash-single-use`;

      // 1. Insert test recovery code row for tenant A
      const { data: inserted, error: insErr } = await admin
        .from('owner_recovery_codes')
        .insert({ restaurant_id: tenantAId, code_hash: codeHash })
        .select('id')
        .single();
      expect(insErr).toBeNull();
      expect(inserted?.id).toBeTruthy();

      // 2. Tenant B cannot consume Tenant A's recovery code
      const crossConsume = await admin.rpc('consume_owner_recovery_code', {
        p_restaurant_id: tenantBId,
        p_code_hash: codeHash,
      });
      expect(crossConsume.error).toBeNull();
      expect(crossConsume.data).toBe(false);

      // 3. First consumption for Tenant A succeeds
      const firstConsume = await admin.rpc('consume_owner_recovery_code', {
        p_restaurant_id: tenantAId,
        p_code_hash: codeHash,
      });
      expect(firstConsume.error).toBeNull();
      expect(firstConsume.data).toBe(true);

      // 4. Repeating the same consumption returns false
      const secondConsume = await admin.rpc('consume_owner_recovery_code', {
        p_restaurant_id: tenantAId,
        p_code_hash: codeHash,
      });
      expect(secondConsume.error).toBeNull();
      expect(secondConsume.data).toBe(false);
    });
  });

  describe('RLS & privilege boundaries', () => {
    it('denies anon client access (select, rpc) to auth_throttle, owner_totp, and owner_recovery_codes', async () => {
      const denialPattern = /denied|not found|permission|unauthorized|forbidden|could not find/i;

      // Table SELECTs denied
      const anonThrottleSelect = await anon.from('auth_throttle').select('*');
      expect(anonThrottleSelect.error).not.toBeNull();
      expect(
        `${anonThrottleSelect.error?.message} ${anonThrottleSelect.error?.details ?? ''}`
      ).toMatch(denialPattern);

      const anonTotpSelect = await anon.from('owner_totp').select('*');
      expect(anonTotpSelect.error).not.toBeNull();
      expect(
        `${anonTotpSelect.error?.message} ${anonTotpSelect.error?.details ?? ''}`
      ).toMatch(denialPattern);

      const anonRecoverySelect = await anon.from('owner_recovery_codes').select('*');
      expect(anonRecoverySelect.error).not.toBeNull();
      expect(
        `${anonRecoverySelect.error?.message} ${anonRecoverySelect.error?.details ?? ''}`
      ).toMatch(denialPattern);

      // RPC execution denied
      const anonConsumeAuth = await anon.rpc('consume_auth_attempt', {
        p_key: `${TAG}:anon-probe`,
        p_limit: 5,
        p_window_seconds: 60,
        p_lock_seconds: 60,
      });
      expect(anonConsumeAuth.error).not.toBeNull();
      expect(
        `${anonConsumeAuth.error?.message} ${anonConsumeAuth.error?.details ?? ''}`
      ).toMatch(denialPattern);

      const anonClearAuth = await anon.rpc('clear_auth_attempts', {
        p_key: `${TAG}:anon-probe`,
      });
      expect(anonClearAuth.error).not.toBeNull();
      expect(
        `${anonClearAuth.error?.message} ${anonClearAuth.error?.details ?? ''}`
      ).toMatch(denialPattern);

      const anonConsumeTotp = await anon.rpc('consume_totp_step', {
        p_restaurant_id: tenantAId,
        p_step: 100,
      });
      expect(anonConsumeTotp.error).not.toBeNull();
      expect(
        `${anonConsumeTotp.error?.message} ${anonConsumeTotp.error?.details ?? ''}`
      ).toMatch(denialPattern);

      const anonConsumeRecovery = await anon.rpc('consume_owner_recovery_code', {
        p_restaurant_id: tenantAId,
        p_code_hash: 'anon-probe',
      });
      expect(anonConsumeRecovery.error).not.toBeNull();
      expect(
        `${anonConsumeRecovery.error?.message} ${anonConsumeRecovery.error?.details ?? ''}`
      ).toMatch(denialPattern);
    });
  });
});
