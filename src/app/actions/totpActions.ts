'use server';

import { cookies, headers } from 'next/headers';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { signAdminSession, verifyAdminSession, type AdminSession } from '@/lib/auth';
import { getClientIp } from '@/lib/clientIp';
import { logger } from '@/lib/logger';
import {
  consumeAuthAttempt,
  clearAuthAttempts,
  tenantScopedThrottleKey,
  ADMIN_TOTP_IP_POLICY,
  ADMIN_TOTP_GLOBAL_POLICY,
  ADMIN_TOTP_ENROLL_IP_POLICY,
} from '@/lib/authThrottle';
import { requireTenant, TenantResolutionError } from '@/lib/tenant';
import {
  generateTotpSecret,
  buildTotpUri,
  validateTotpToken,
  generateRecoveryCodes,
  hashRecoveryCode,
  sealTotpSecret,
  unsealTotpSecret,
} from '@/lib/totp';
import { verifyTotpChallenge } from '@/lib/totpChallenge';
import { verifyAccountPassword } from '@/app/actions/authActions';

async function setAdminSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set('__Host-admin_session', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: 60 * 60 * 24, // 24 hours
    path: '/',
  });
}

/**
 * S4-02: a TOTP change must revoke only this restaurant's sessions. Bump the
 * membership epoch (never the retired global admin epoch) and re-mint the
 * account-bound token at the new epoch.
 */
async function rotateMembershipEpochForSession(session: AdminSession): Promise<string | null> {
  const { data: memberData, error: readError } = await tenantDb(session.tenantId)
    .select('restaurant_members', 'token_version')
    .eq('account_id', session.accountId)
    .maybeSingle();
  const member = memberData as { token_version?: number } | null;
  if (readError || !member) {
    logger.error('[totp] Failed to read membership epoch');
    return null;
  }

  const nextMembershipEpoch = (member.token_version ?? 0) + 1;
  const { error: bumpError } = await tenantDb(session.tenantId)
    .update('restaurant_members', { token_version: nextMembershipEpoch })
    .eq('account_id', session.accountId);
  if (bumpError) {
    logger.error('[totp] Failed to bump membership epoch:', bumpError);
    return null;
  }

  const { data: account } = await supabaseAdmin
    .from('accounts')
    .select('token_version')
    .eq('id', session.accountId)
    .maybeSingle();

  return signAdminSession({
    accountId: session.accountId,
    tenantId: session.tenantId,
    membershipTokenVersion: nextMembershipEpoch,
    accountTokenVersion: account?.token_version ?? 0,
  });
}

async function requireResolvedTotpTenant() {
  // Strict path tenant: TOTP is tenant-keyed and never falls back to the
  // deployment bridge.
  try {
    return { ok: true as const, tenant: await requireTenant() };
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { ok: false as const, error: 'Unknown restaurant' };
    }
    throw err;
  }
}

export async function getTotpStatus() {
  const auth = await verifyAdminSession();
  if (!auth.success || !auth.session) {
    return { success: false, error: auth.error ?? 'Unauthorized' };
  }

  const tenantRes = await requireResolvedTotpTenant();
  if (!tenantRes.ok) {
    return { success: false, error: tenantRes.error };
  }

  try {
    const { data, error } = await supabaseAdmin
      .from('owner_totp')
      .select('confirmed_at')
      .eq('restaurant_id', tenantRes.tenant.id)
      .maybeSingle();

    if (error) {
      logger.error('[getTotpStatus] Failed to query owner_totp:', error);
      return { success: false, error: 'Failed to query 2FA status' };
    }

    return {
      success: true,
      data: {
        enabled: Boolean(data?.confirmed_at),
        confirmedAt: data?.confirmed_at ?? null,
      },
    };
  } catch (err) {
    logger.error('[getTotpStatus] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

export async function startTotpEnrollment(password: string) {
  const auth = await verifyAdminSession();
  if (!auth.success || !auth.session) {
    return { success: false, error: auth.error ?? 'Unauthorized' };
  }

  const tenantRes = await requireResolvedTotpTenant();
  if (!tenantRes.ok) {
    return { success: false, error: tenantRes.error };
  }
  const tenant = tenantRes.tenant;

  const clientHeaders = await headers();
  const ip = getClientIp(clientHeaders);
  const ipKey = tenantScopedThrottleKey(tenant.id, `admin:totp:enroll:ip:${ip}`);
  const ipThrottle = await consumeAuthAttempt(ipKey, ADMIN_TOTP_ENROLL_IP_POLICY);
  if (!ipThrottle.allowed) {
    return { success: false, error: 'Too many attempts. Please try again later.' };
  }

  if (typeof password !== 'string' || password.length === 0) {
    return { success: false, error: 'Password is required' };
  }

  const passwordOk = await verifyAccountPassword(auth.session.accountId, password);
  if (passwordOk === null) {
    logger.error('[startTotpEnrollment] Refusing enrollment: no password verifier configured');
    return { success: false, error: 'Server configuration error' };
  }
  if (!passwordOk) {
    return { success: false, error: 'Invalid password' };
  }

  try {
    const secret = generateTotpSecret();
    const sealed = sealTotpSecret(secret);

    const { error: upsertError } = await supabaseAdmin
      .from('owner_totp')
      .upsert(
        {
          restaurant_id: tenant.id,
          secret_encrypted: sealed,
          confirmed_at: null,
          last_used_step: -1,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'restaurant_id' }
      );

    if (upsertError) {
      logger.error('[startTotpEnrollment] Failed to upsert owner_totp:', upsertError);
      return { success: false, error: 'Failed to start enrollment' };
    }

    return {
      success: true,
      data: {
        secret,
        uri: buildTotpUri(secret, tenant.name),
      },
    };
  } catch (err) {
    logger.error('[startTotpEnrollment] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

export async function confirmTotpEnrollment(password: string, code: string) {
  const auth = await verifyAdminSession();
  if (!auth.success || !auth.session) {
    return { success: false, error: auth.error ?? 'Unauthorized' };
  }

  const tenantRes = await requireResolvedTotpTenant();
  if (!tenantRes.ok) {
    return { success: false, error: tenantRes.error };
  }
  const tenant = tenantRes.tenant;

  if (typeof password !== 'string' || password.length === 0) {
    return { success: false, error: 'Password is required' };
  }

  const passwordOk = await verifyAccountPassword(auth.session.accountId, password);
  if (passwordOk === null) {
    logger.error('[confirmTotpEnrollment] Refusing confirmation: no password verifier configured');
    return { success: false, error: 'Server configuration error' };
  }
  if (!passwordOk) {
    return { success: false, error: 'Invalid password' };
  }

  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
    return { success: false, error: 'Invalid verification code' };
  }

  try {
    const { data: row, error: fetchError } = await supabaseAdmin
      .from('owner_totp')
      .select('secret_encrypted, confirmed_at')
      .eq('restaurant_id', tenant.id)
      .maybeSingle();

    if (fetchError || !row) {
      return { success: false, error: 'No enrollment in progress' };
    }
    if (row.confirmed_at !== null) {
      return { success: false, error: 'TOTP is already confirmed' };
    }

    const unsealed = unsealTotpSecret(row.secret_encrypted);
    if (!unsealed) {
      logger.error('[confirmTotpEnrollment] Failed to unseal enrollment secret');
      return { success: false, error: 'Failed to decrypt enrollment secret' };
    }

    const result = validateTotpToken(unsealed, code.trim(), -1, tenant.name);
    if (!result.valid || typeof result.step !== 'number') {
      return { success: false, error: 'Invalid verification code' };
    }

    const { error: updateError } = await supabaseAdmin
      .from('owner_totp')
      .update({
        confirmed_at: new Date().toISOString(),
        last_used_step: result.step,
        updated_at: new Date().toISOString(),
      })
      .eq('restaurant_id', tenant.id);

    if (updateError) {
      logger.error('[confirmTotpEnrollment] Failed to confirm owner_totp:', updateError);
      return { success: false, error: 'Failed to confirm enrollment' };
    }

    const recoveryCodes = generateRecoveryCodes(8);
    const codeRows = recoveryCodes.map((rc) => ({
      restaurant_id: tenant.id,
      code_hash: hashRecoveryCode(rc),
    }));

    await supabaseAdmin
      .from('owner_recovery_codes')
      .delete()
      .eq('restaurant_id', tenant.id);
    const { error: insertError } = await supabaseAdmin.from('owner_recovery_codes').insert(codeRows);
    if (insertError) {
      logger.error('[confirmTotpEnrollment] Failed to insert recovery codes:', insertError);
      return { success: false, error: 'Failed to save recovery codes' };
    }

    const token = await rotateMembershipEpochForSession(auth.session);
    if (!token) {
      return { success: false, error: 'Failed to refresh session' };
    }
    await setAdminSessionCookie(token);

    return {
      success: true,
      data: { recoveryCodes },
    };
  } catch (err) {
    logger.error('[confirmTotpEnrollment] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

export async function disableTotp(password: string, codeOrRecovery: string) {
  const auth = await verifyAdminSession();
  if (!auth.success || !auth.session) {
    return { success: false, error: auth.error ?? 'Unauthorized' };
  }

  const tenantRes = await requireResolvedTotpTenant();
  if (!tenantRes.ok) {
    return { success: false, error: tenantRes.error };
  }
  const tenant = tenantRes.tenant;

  if (typeof password !== 'string' || password.length === 0) {
    return { success: false, error: 'Password is required' };
  }

  const passwordOk = await verifyAccountPassword(auth.session.accountId, password);
  if (passwordOk === null) {
    return { success: false, error: 'Server configuration error' };
  }
  if (!passwordOk) {
    return { success: false, error: 'Invalid password' };
  }

  try {
    const { data: row, error: fetchError } = await supabaseAdmin
      .from('owner_totp')
      .select('secret_encrypted, confirmed_at, last_used_step')
      .eq('restaurant_id', tenant.id)
      .maybeSingle();

    if (fetchError || !row || !row.confirmed_at) {
      return { success: false, error: '2FA is not enabled' };
    }

    const cleanInput = (codeOrRecovery || '').trim();
    let codeValid = false;

    if (/^\d{6}$/.test(cleanInput)) {
      const unsealed = unsealTotpSecret(row.secret_encrypted);
      if (unsealed) {
        const result = validateTotpToken(unsealed, cleanInput, row.last_used_step ?? -1, tenant.name);
        if (result.valid && typeof result.step === 'number') {
          const { data: stepOk, error: stepError } = await supabaseAdmin.rpc('consume_totp_step', {
            p_restaurant_id: tenant.id,
            p_step: result.step,
          });
          if (!stepError && stepOk === true) {
            codeValid = true;
          }
        }
      }
    }

    if (!codeValid) {
      const hash = hashRecoveryCode(cleanInput);
      const { data: recOk, error: recError } = await supabaseAdmin.rpc('consume_owner_recovery_code', {
        p_restaurant_id: tenant.id,
        p_code_hash: hash,
      });

      if (!recError && recOk === true) {
        codeValid = true;
      }
    }

    if (!codeValid) {
      return { success: false, error: 'Invalid authentication code' };
    }

    await supabaseAdmin.from('owner_totp').delete().eq('restaurant_id', tenant.id);
    await supabaseAdmin.from('owner_recovery_codes').delete().eq('restaurant_id', tenant.id);

    const token = await rotateMembershipEpochForSession(auth.session);
    if (!token) {
      return { success: false, error: 'Failed to refresh session' };
    }
    await setAdminSessionCookie(token);

    return { success: true };
  } catch (err) {
    logger.error('[disableTotp] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

export async function regenerateRecoveryCodes(password: string, code: string) {
  const auth = await verifyAdminSession();
  if (!auth.success || !auth.session) {
    return { success: false, error: auth.error ?? 'Unauthorized' };
  }

  const tenantRes = await requireResolvedTotpTenant();
  if (!tenantRes.ok) {
    return { success: false, error: tenantRes.error };
  }
  const tenant = tenantRes.tenant;

  if (typeof password !== 'string' || password.length === 0) {
    return { success: false, error: 'Password is required' };
  }

  const passwordOk = await verifyAccountPassword(auth.session.accountId, password);
  if (passwordOk === null) {
    return { success: false, error: 'Server configuration error' };
  }
  if (!passwordOk) {
    return { success: false, error: 'Invalid password' };
  }

  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) {
    return { success: false, error: 'Invalid verification code' };
  }

  try {
    const { data: row, error: fetchError } = await supabaseAdmin
      .from('owner_totp')
      .select('secret_encrypted, confirmed_at, last_used_step')
      .eq('restaurant_id', tenant.id)
      .maybeSingle();

    if (fetchError || !row || !row.confirmed_at) {
      return { success: false, error: '2FA is not enabled' };
    }

    const unsealed = unsealTotpSecret(row.secret_encrypted);
    if (!unsealed) {
      return { success: false, error: 'Failed to decrypt 2FA secret' };
    }

    const result = validateTotpToken(unsealed, code.trim(), row.last_used_step ?? -1, tenant.name);
    if (!result.valid || typeof result.step !== 'number') {
      return { success: false, error: 'Invalid verification code' };
    }

    const { data: stepConsumed } = await supabaseAdmin.rpc('consume_totp_step', {
      p_restaurant_id: tenant.id,
      p_step: result.step,
    });
    if (!stepConsumed) {
      return { success: false, error: 'Code has already been used' };
    }

    const recoveryCodes = generateRecoveryCodes(8);
    const codeRows = recoveryCodes.map((rc) => ({
      restaurant_id: tenant.id,
      code_hash: hashRecoveryCode(rc),
    }));

    await supabaseAdmin
      .from('owner_recovery_codes')
      .delete()
      .eq('restaurant_id', tenant.id);
    const { error: insertError } = await supabaseAdmin.from('owner_recovery_codes').insert(codeRows);
    if (insertError) {
      logger.error('[regenerateRecoveryCodes] Failed to insert recovery codes:', insertError);
      return { success: false, error: 'Failed to save recovery codes' };
    }

    return {
      success: true,
      data: { recoveryCodes },
    };
  } catch (err) {
    logger.error('[regenerateRecoveryCodes] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}

export async function verifyAdminSecondFactor(challengeToken: string, codeOrRecovery: string) {
  const challenge = await verifyTotpChallenge(challengeToken);
  if (!challenge.valid || !challenge.restaurantId || !challenge.accountId) {
    return { success: false, error: challenge.error ?? 'Invalid or expired challenge' };
  }

  // The challenge is bound to both the restaurant and the account; using it on
  // another restaurant's path fails closed.
  const tenantRes = await requireResolvedTotpTenant();
  if (!tenantRes.ok || tenantRes.tenant.id !== challenge.restaurantId) {
    return { success: false, error: 'Invalid or expired challenge' };
  }
  const tenant = tenantRes.tenant;

  // Re-check the live account and membership statuses before completing the
  // login: a disabled account or membership is never granted a session.
  const { data: challengeAccountData } = await supabaseAdmin
    .from('accounts')
    .select('status, token_version')
    .eq('id', challenge.accountId)
    .maybeSingle();
  const challengeAccount = challengeAccountData as {
    status: string;
    token_version: number;
  } | null;
  if (!challengeAccount || challengeAccount.status !== 'active') {
    return { success: false, error: 'Invalid or expired challenge' };
  }
  const { data: challengeMemberData } = await tenantDb(tenant.id)
    .select('restaurant_members', 'role, status, token_version')
    .eq('account_id', challenge.accountId)
    .maybeSingle();
  const challengeMember = challengeMemberData as {
    role: string;
    status: string;
    token_version: number;
  } | null;
  if (!challengeMember || challengeMember.status !== 'active') {
    return { success: false, error: 'Invalid or expired challenge' };
  }

  const clientHeaders = await headers();
  const ip = getClientIp(clientHeaders);
  const ipKey = tenantScopedThrottleKey(tenant.id, `admin:totp:ip:${ip}`);
  const globalKey = tenantScopedThrottleKey(tenant.id, 'admin:totp:global');

  const ipThrottle = await consumeAuthAttempt(ipKey, ADMIN_TOTP_IP_POLICY);
  if (!ipThrottle.allowed) {
    return { success: false, error: 'Too many attempts. Please try again later.' };
  }

  const globalThrottle = await consumeAuthAttempt(globalKey, ADMIN_TOTP_GLOBAL_POLICY);
  if (!globalThrottle.allowed) {
    return { success: false, error: 'Too many attempts. Please try again later.' };
  }

  try {
    const { data: totpRow, error: totpError } = await supabaseAdmin
      .from('owner_totp')
      .select('secret_encrypted, confirmed_at, last_used_step')
      .eq('restaurant_id', tenant.id)
      .maybeSingle();

    if (totpError || !totpRow || !totpRow.confirmed_at) {
      return { success: false, error: 'Two-factor authentication is not active' };
    }

    const cleanInput = (codeOrRecovery || '').trim();
    let verified = false;

    if (/^\d{6}$/.test(cleanInput)) {
      const unsealed = unsealTotpSecret(totpRow.secret_encrypted);
      if (unsealed) {
        const result = validateTotpToken(unsealed, cleanInput, totpRow.last_used_step ?? -1, tenant.name);
        if (result.valid && typeof result.step === 'number') {
          const { data: stepOk, error: stepError } = await supabaseAdmin.rpc('consume_totp_step', {
            p_restaurant_id: tenant.id,
            p_step: result.step,
          });
          if (!stepError && stepOk === true) {
            verified = true;
          }
        }
      }
    } else {
      const hash = hashRecoveryCode(cleanInput);
      const { data: recOk, error: recError } = await supabaseAdmin.rpc('consume_owner_recovery_code', {
        p_restaurant_id: tenant.id,
        p_code_hash: hash,
      });

      if (!recError && recOk === true) {
        verified = true;
      }
    }

    if (!verified) {
      return { success: false, error: 'Invalid authentication code' };
    }

    await clearAuthAttempts(ipKey);

    const token = await signAdminSession({
      accountId: challenge.accountId,
      tenantId: tenant.id,
      membershipTokenVersion: challengeMember.token_version ?? 0,
      accountTokenVersion: challengeAccount.token_version ?? 0,
    });
    await setAdminSessionCookie(token);

    return { success: true };
  } catch (err) {
    logger.error('[verifyAdminSecondFactor] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}
