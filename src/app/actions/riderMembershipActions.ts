'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { verifyAdminSession, verifyRiderToken, reissueRiderSession } from '@/lib/auth';
import { resolveAuthTenant } from '@/lib/authTenant';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rateLimit';
import { tenantDb } from '@/lib/tenantDb';
import {
  RIDER_ALREADY_ACTIVE_ERROR,
  RIDER_HAS_ACTIVE_ORDER_ERROR,
  RIDER_JOIN_CODE_INVALID_ERROR,
  RIDER_NOT_MEMBER_ERROR,
  hashRiderJoinCode,
  isRiderJoinCodeFormat,
  mintRiderJoinCode,
  riderJoinCodeExpiresAt,
} from '@/lib/riderMembership';

type ActionResult<T = unknown> = { success: boolean; data?: T; error?: string };

type TenantResolution =
  | { ok: true; tenantId: string }
  | { ok: false; error: string };

/**
 * The request tenant is resolved server-side (proxy-set slug header). A slug
 * that cannot be resolved fails closed; it never falls back to another tenant.
 */
async function resolveActionTenant(): Promise<TenantResolution> {
  const resolved = await resolveAuthTenant();
  if (!resolved.ok) return { ok: false, error: resolved.error };
  if (!resolved.tenant) {
    return { ok: false, error: 'No restaurant context for this request' };
  }
  return { ok: true, tenantId: resolved.tenant.id };
}

function firstRow<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

const RIDER_SESSION_MAX_AGE_SECONDS = 7 * 24 * 3600;

/**
 * S4-04: after a membership change, re-mint the session with the new tenant
 * and membership epoch and persist it back into the httpOnly cookie. A failure
 * to re-mint must not hide a successful membership change; the caller simply
 * returns without a replacement token.
 */
async function reissueAndPersistRiderToken(
  session: Parameters<typeof reissueRiderSession>[0],
  tenantId: string,
  membershipEpoch: number | null
): Promise<string | undefined> {
  try {
    const token = await reissueRiderSession(session, tenantId, membershipEpoch);
    (await cookies()).set('rider_session', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: RIDER_SESSION_MAX_AGE_SECONDS,
    });
    return token;
  } catch (err) {
    logger.error('[riderMembership] session reissue failed:', err);
    return undefined;
  }
}

/**
 * Owner action: mint a six-digit join code for the path tenant. The plaintext
 * is returned exactly once; only its tenant-bound HMAC hash is persisted.
 */
export async function generateRiderJoinCode(): Promise<
  ActionResult<{ code: string; expiresAt: string }>
> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const tenant = await resolveActionTenant();
  if (!tenant.ok) return { success: false, error: tenant.error };

  const limit = rateLimit(`rider_join_code:${tenant.tenantId}`, 5);
  if (!limit.allowed) {
    return { success: false, error: 'Too many join codes requested. Try again in a minute.' };
  }

  try {
    const code = mintRiderJoinCode();
    const expiresAt = riderJoinCodeExpiresAt();
    const codeHash = hashRiderJoinCode(code, tenant.tenantId);

    // tenantDb injects p_restaurant_id from the resolved tenant.
    const { data, error } = await tenantDb(tenant.tenantId).rpc('create_rider_join_code', {
      p_code_hash: codeHash,
      p_expires_at: expiresAt,
      p_created_by: 'owner',
    });

    if (error) {
      logger.error('[generateRiderJoinCode] RPC failed:', error);
      return { success: false, error: 'Could not create a join code' };
    }

    const row = firstRow(data as { expires_at?: string }[] | { expires_at?: string } | null);
    revalidatePath('/admin/riders');
    // Return the plaintext once; it is never stored or logged.
    return { success: true, data: { code, expiresAt: row?.expires_at ?? expiresAt } };
  } catch (err) {
    logger.error('[generateRiderJoinCode] failed:', err);
    return { success: false, error: 'Could not create a join code' };
  }
}

/**
 * Rider action: redeem the current tenant's live join code. Redeeming is the
 * approval — an active membership is created immediately.
 */
export async function redeemRiderJoinCode(
  sessionToken: string,
  code: string
): Promise<
  ActionResult<{
    restaurantId: string;
    membershipId: string;
    membershipEpoch: number;
    status: 'joined' | 'already_member';
    token?: string;
  }>
> {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session?.id) {
    return { success: false, error: session.error || 'Unauthorized' };
  }

  const normalized = typeof code === 'string' ? code.trim() : '';
  if (!isRiderJoinCodeFormat(normalized)) {
    return { success: false, error: RIDER_JOIN_CODE_INVALID_ERROR };
  }

  const tenant = await resolveActionTenant();
  if (!tenant.ok) return { success: false, error: tenant.error };

  // A token minted at another restaurant cannot redeem this restaurant's code.
  if (session.session.tenantId && session.session.tenantId !== tenant.tenantId) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    const codeHash = hashRiderJoinCode(normalized, tenant.tenantId);

    // tenantDb injects p_restaurant_id from the resolved tenant.
    const { data, error } = await tenantDb(tenant.tenantId).rpc('redeem_rider_join_code', {
      p_rider_id: session.session.id,
      p_code_hash: codeHash,
    });

    if (error) {
      logger.error('[redeemRiderJoinCode] RPC failed:', error);
      return { success: false, error: 'Could not redeem the join code' };
    }

    const row = firstRow(
      data as
        | { outcome?: string; membership_id?: string | null; epoch?: number | null }[]
        | { outcome?: string; membership_id?: string | null; epoch?: number | null }
        | null
    );

    switch (row?.outcome) {
      case 'joined':
      case 'already_member': {
        if (!row.membership_id || typeof row.epoch !== 'number') {
          return { success: false, error: 'Could not redeem the join code' };
        }
        // Redeeming is a membership change, so the old token's `mtv` is stale.
        const token = await reissueAndPersistRiderToken(
          session.session,
          tenant.tenantId,
          row.epoch
        );
        revalidatePath('/admin/riders');
        revalidatePath('/rider/dashboard');
        return {
          success: true,
          data: {
            restaurantId: tenant.tenantId,
            membershipId: row.membership_id,
            membershipEpoch: row.epoch,
            status: row.outcome,
            token,
          },
        };
      }
      case 'active_elsewhere':
        return { success: false, error: RIDER_ALREADY_ACTIVE_ERROR };
      case 'invalid_code':
        return { success: false, error: RIDER_JOIN_CODE_INVALID_ERROR };
      default:
        return { success: false, error: 'Could not redeem the join code' };
    }
  } catch (err) {
    logger.error('[redeemRiderJoinCode] failed:', err);
    return { success: false, error: 'Could not redeem the join code' };
  }
}

/**
 * Rider action: disconnect from the current tenant. Refused while an active
 * order is held. Only the membership epoch changes — never the rider identity
 * or its token epoch.
 */
export async function disconnectRiderMembership(
  sessionToken: string
): Promise<ActionResult<{ membershipEpoch: number; token?: string }>> {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session?.id) {
    return { success: false, error: session.error || 'Unauthorized' };
  }

  const tenant = await resolveActionTenant();
  if (!tenant.ok) return { success: false, error: tenant.error };

  // A token minted at another restaurant cannot disconnect this membership.
  if (session.session.tenantId && session.session.tenantId !== tenant.tenantId) {
    return { success: false, error: 'Unauthorized' };
  }

  try {
    // tenantDb injects p_restaurant_id from the resolved tenant.
    const { data, error } = await tenantDb(tenant.tenantId).rpc(
      'disconnect_rider_membership',
      { p_rider_id: session.session.id }
    );

    if (error) {
      logger.error('[disconnectRiderMembership] RPC failed:', error);
      return { success: false, error: 'Could not disconnect from this restaurant' };
    }

    const row = firstRow(
      data as
        | { outcome?: string; epoch?: number | null }[]
        | { outcome?: string; epoch?: number | null }
        | null
    );

    switch (row?.outcome) {
      case 'disconnected': {
        // Keep the rider signed in as an identity, but without a membership
        // epoch they cannot perform delivery, location, or settlement actions.
        const token = await reissueAndPersistRiderToken(session.session, tenant.tenantId, null);
        revalidatePath('/admin/riders');
        revalidatePath('/rider/dashboard');
        return {
          success: true,
          data: {
            membershipEpoch: typeof row.epoch === 'number' ? row.epoch : 0,
            token,
          },
        };
      }
      case 'has_active_order':
        return { success: false, error: RIDER_HAS_ACTIVE_ORDER_ERROR };
      case 'not_member':
        return { success: false, error: RIDER_NOT_MEMBER_ERROR };
      default:
        return { success: false, error: 'Could not disconnect from this restaurant' };
    }
  } catch (err) {
    logger.error('[disconnectRiderMembership] failed:', err);
    return { success: false, error: 'Could not disconnect from this restaurant' };
  }
}
