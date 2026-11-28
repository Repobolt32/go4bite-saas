'use server';

import bcrypt from 'bcryptjs';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import {
  signRiderSession,
  verifyAdminSession,
  verifyRiderSession,
} from '@/lib/auth';
import { tenantDb } from '@/lib/tenantDb';
import { resolveRiderTenantId, requireTenantId } from '@/lib/tenant';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rateLimit';
import {
  JOIN_CODE_TTL_MS,
  generateRiderJoinCode,
  hashRiderJoinCode,
} from '@/lib/riderJoinCode';

const RIDER_COOKIE = 'rider_session';
const JOIN_CODE_WINDOW_MS = 10 * 60_000;
const JOIN_CODE_CREATE_WINDOW_MS = 60 * 60_000;

type MembershipRow = {
  id: string;
  rider_id: string;
  status: string;
  joined_at: string;
  ended_at: string | null;
};

function membershipError(error: { code?: string; message: string }): string {
  if (error.code === '23505') {
    return 'You are already active with another restaurant — disconnect there first';
  }
  if (error.message.includes('rider_join_code_expired')) {
    return 'This join code has expired. Ask the owner for a new one.';
  }
  if (error.message.includes('rider_join_code_invalid')) {
    return 'Invalid or already-used join code';
  }
  if (error.message.includes('rider_membership_has_active_orders')) {
    return 'Rider has an in-flight order. Reassign or complete it before disconnecting.';
  }
  if (error.message.includes('rider_membership_not_active')) {
    return 'Rider is not an active member of this restaurant';
  }
  return error.message;
}

function clearRiderCookie(cookieStore: Awaited<ReturnType<typeof cookies>>): void {
  cookieStore.set(RIDER_COOKIE, '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}

export async function getAllRiders() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  try {
    const tenantId = await requireTenantId();
    const { data: memberships, error } = await tenantDb(tenantId)
      .select('rider_memberships', 'id, rider_id, status, joined_at, ended_at')
      .order('joined_at', { ascending: false });

    if (error) {
      logger.error('Failed to fetch rider memberships:', error);
      return { success: false, error: error.message };
    }

    const rows = (memberships ?? []) as MembershipRow[];
    if (rows.length === 0) return { success: true, data: [] };

    const { data: riders, error: riderError } = await supabaseAdmin
      .from('riders')
      .select('id, name, phone, username, is_active, total_deliveries, total_earnings, created_at')
      .in('id', rows.map((row) => row.rider_id));

    if (riderError) {
      logger.error('Failed to fetch rider identities:', riderError);
      return { success: false, error: riderError.message };
    }

    const byId = new Map((riders ?? []).map((rider) => [rider.id, rider]));
    const data = rows.flatMap((row) => {
      const rider = byId.get(row.rider_id);
      if (!rider) return [];
      return [{
        ...rider,
        membership_id: row.id,
        membership_status: row.status,
        joined_at: row.joined_at,
      }];
    });

    return { success: true, data };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected error in getAllRiders:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

export async function createRider(
  name: string,
  username: string,
  phone: string,
  password?: string
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const cleanName = name?.trim();
  const cleanUsername = username?.trim().toLowerCase();
  const cleanPhone = phone?.trim();
  const cleanPassword = password?.trim();

  if (!cleanName) {
    return { success: false, error: 'Name is required' };
  }
  if (!cleanUsername || cleanUsername.length < 3) {
    return { success: false, error: 'Username must be at least 3 characters' };
  }
  if (!cleanPhone || cleanPhone.length === 0) {
    return { success: false, error: 'Phone number is required' };
  }
  if (!cleanPassword || cleanPassword.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters' };
  }

  try {
    const tenantId = await requireTenantId();

    const { data: existingUser, error: checkUserError } = await supabaseAdmin
      .from('riders')
      .select('id')
      .eq('username', cleanUsername)
      .maybeSingle();

    if (checkUserError) {
      logger.error('Error checking duplicate username:', checkUserError);
      return { success: false, error: checkUserError.message };
    }

    if (existingUser) {
      return { success: false, error: 'Phone already registered — ask the rider to join with a code' };
    }

    const { data: existingPhone, error: checkPhoneError } = await supabaseAdmin
      .from('riders')
      .select('id')
      .eq('phone', cleanPhone)
      .maybeSingle();

    if (checkPhoneError) {
      logger.error('Error checking duplicate phone:', checkPhoneError);
      return { success: false, error: checkPhoneError.message };
    }

    if (existingPhone) {
      return { success: false, error: 'Phone already registered — ask the rider to join with a code' };
    }

    const hashedPassword = await bcrypt.hash(cleanPassword, 10);

    const { data, error } = await supabaseAdmin
      .from('riders')
      .insert({
        name: cleanName,
        username: cleanUsername,
        phone: cleanPhone,
        password_hash: hashedPassword,
        is_active: true,
        is_online: false,
        total_deliveries: 0,
        total_earnings: 0,
      })
      .select('id, name, phone, username, is_active, total_deliveries, total_earnings, created_at')
      .single();

    if (error) {
      logger.error('Failed to create rider:', error);
      return { success: false, error: error.message };
    }

    const { error: membershipError } = await tenantDb(tenantId).insert('rider_memberships', {
      restaurant_id: tenantId,
      rider_id: data.id,
      status: 'active',
    });

    if (membershipError) {
      logger.error('Failed to create rider membership:', membershipError);
      await supabaseAdmin.from('riders').delete().eq('id', data.id);
      return { success: false, error: membershipError.message };
    }

    revalidatePath('/admin/riders');
    return { success: true, data };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected error in createRider:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

export async function toggleRiderStatus(riderId: string, isActive: boolean) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider ID' };
  }

  try {
    const tenantId = await requireTenantId();
    const { data: membership, error: readError } = await tenantDb(tenantId)
      .select('rider_memberships', 'id, status')
      .eq('rider_id', riderId)
      .maybeSingle();

    if (readError) {
      logger.error('Failed to read rider membership:', readError);
      return { success: false, error: readError.message };
    }
    if (!membership) {
      return { success: false, error: 'Rider is not a member of this restaurant' };
    }

    if (isActive) {
      if (membership.status === 'active') return { success: true };

      const { error: activateError } = await tenantDb(tenantId)
        .update('rider_memberships', { status: 'active', ended_at: null })
        .eq('rider_id', riderId);

      if (activateError) {
        logger.error('Failed to reactivate rider membership:', activateError);
        return { success: false, error: membershipError(activateError) };
      }

      // Reactivation must not revive a token minted before the disconnect.
      const { error: bumpError } = await supabaseAdmin.rpc('bump_rider_membership_version', {
        p_restaurant_id: tenantId,
        p_rider_id: riderId,
      });
      if (bumpError) {
        logger.error('Failed to bump membership epoch on reactivation:', bumpError);
        return { success: false, error: bumpError.message };
      }
    } else {
      if (membership.status !== 'active') return { success: true };

      const { error: disconnectError } = await tenantDb(tenantId).rpc(
        'disconnect_rider_membership',
        { p_rider_id: riderId }
      );
      if (disconnectError) {
        logger.error('Failed to disconnect rider membership:', disconnectError);
        return { success: false, error: membershipError(disconnectError) };
      }
    }

    revalidatePath('/admin/riders');
    return { success: true };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected error in toggleRiderStatus:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

export async function resetRiderPassword(riderId: string, newPassword?: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider ID' };
  }

  const cleanPassword = newPassword?.trim();
  if (!cleanPassword || cleanPassword.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters' };
  }

  try {
    const tenantId = await requireTenantId();
    const { data: membership, error: membershipReadError } = await tenantDb(tenantId)
      .select('rider_memberships', 'id')
      .eq('rider_id', riderId)
      .maybeSingle();

    if (membershipReadError) {
      logger.error('Failed to read rider membership:', membershipReadError);
      return { success: false, error: membershipReadError.message };
    }
    if (!membership) {
      return { success: false, error: 'Rider is not a member of this restaurant' };
    }

    const hashedPassword = await bcrypt.hash(cleanPassword, 10);

    // Password reset is identity-level (D4): bump the global rider epoch first
    // so every tenant session dies even if the hash update fails afterwards.
    const { error: bumpError } = await supabaseAdmin.rpc('bump_rider_token_version', {
      p_rider_id: riderId,
    });
    if (bumpError) {
      logger.error('Failed to bump rider token version:', bumpError);
      return { success: false, error: bumpError.message };
    }

    const { error } = await supabaseAdmin
      .from('riders')
      .update({ password_hash: hashedPassword })
      .eq('id', riderId);

    if (error) {
      logger.error('Failed to reset rider password:', error);
      return { success: false, error: error.message };
    }

    revalidatePath('/admin/riders');
    return { success: true };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected error in resetRiderPassword:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

export async function createRiderJoinCode() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  try {
    const tenantId = await requireTenantId();

    const limit = rateLimit(`rider_join_code_create:t:${tenantId}`, 5, JOIN_CODE_CREATE_WINDOW_MS);
    if (!limit.allowed) {
      return { success: false, error: 'Too many join codes created. Try again later.' };
    }

    const { error: revokeError } = await tenantDb(tenantId)
      .update('rider_join_codes', { revoked_at: new Date().toISOString() })
      .is('consumed_at', null)
      .is('revoked_at', null);

    if (revokeError) {
      logger.error('Failed to revoke previous join code:', revokeError);
      return { success: false, error: revokeError.message };
    }

    const expiresAt = new Date(Date.now() + JOIN_CODE_TTL_MS).toISOString();

    for (let attempt = 0; attempt < 3; attempt++) {
      const code = generateRiderJoinCode();
      const { error } = await tenantDb(tenantId).insert('rider_join_codes', {
        restaurant_id: tenantId,
        code_hash: hashRiderJoinCode(tenantId, code),
        expires_at: expiresAt,
      });

      if (!error) return { success: true, code, expiresAt };
      if (error.code !== '23505') {
        logger.error('Failed to create rider join code:', error);
        return { success: false, error: error.message };
      }
    }

    return { success: false, error: 'Could not generate a unique join code. Try again.' };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected error in createRiderJoinCode:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

export async function redeemRiderJoinCode(code: string) {
  const session = await verifyRiderSession();
  if (!session.success || !session.session) {
    return { success: false, error: session.error || 'Unauthorized' };
  }

  const cleanCode = code?.trim();
  if (!cleanCode || !/^\d{6}$/.test(cleanCode)) {
    return { success: false, error: 'Enter the six-digit code' };
  }

  const riderId = session.session.id;

  if (session.session.restaurantId) {
    return {
      success: false,
      error: 'You are already active with another restaurant — disconnect there first',
    };
  }

  try {
    const tenantId = await requireTenantId();

    const riderLimit = rateLimit(
      `rider_join_redeem:t:${tenantId}:${riderId}`,
      5,
      JOIN_CODE_WINDOW_MS
    );
    const tenantLimit = rateLimit(
      `rider_join_redeem_tenant:t:${tenantId}`,
      5,
      JOIN_CODE_WINDOW_MS
    );
    if (!riderLimit.allowed || !tenantLimit.allowed) {
      return { success: false, error: 'Too many attempts. Try again in 10 minutes.' };
    }

    const { data, error } = await tenantDb(tenantId).rpc<{
      membership_id: string;
      token_version: number;
    }>('redeem_rider_join_code', {
      p_rider_id: riderId,
      p_code_hash: hashRiderJoinCode(tenantId, cleanCode),
    });

    if (error || !data) {
      return { success: false, error: membershipError(error ?? { message: 'Join failed' }) };
    }

    const token = await signRiderSession(
      {
        id: riderId,
        name: session.session.name,
        phone: session.session.phone,
        restaurantId: tenantId,
      },
      session.tokenVersion ?? 0,
      data.token_version
    );

    (await cookies()).set(RIDER_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 3600,
    });

    return { success: true, token, restaurantId: tenantId };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected error in redeemRiderJoinCode:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}

export async function disconnectRiderFromRestaurant(riderId: string) {
  if (!isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider ID' };
  }

  const admin = await verifyAdminSession();
  let tenantId: string;
  let selfDisconnect = false;

  try {
    if (admin.success) {
      tenantId = await requireTenantId();
    } else {
      const session = await verifyRiderSession();
      if (!session.success || !session.session || session.session.id !== riderId) {
        return { success: false, error: 'Unauthorized' };
      }
      tenantId = await resolveRiderTenantId(session.session.restaurantId);
      selfDisconnect = true;
    }
  } catch (err) {
    const error = err as Error;
    return { success: false, error: error.message || 'Unauthorized' };
  }

  try {
    const { error } = await tenantDb(tenantId).rpc('disconnect_rider_membership', {
      p_rider_id: riderId,
    });

    if (error) {
      logger.error('Failed to disconnect rider membership:', error);
      return { success: false, error: membershipError(error) };
    }

    if (selfDisconnect) clearRiderCookie(await cookies());

    revalidatePath('/admin/riders');
    return { success: true };
  } catch (err) {
    const error = err as Error;
    logger.error('Unexpected error in disconnectRiderFromRestaurant:', error);
    return { success: false, error: error.message || 'An unexpected error occurred' };
  }
}
