'use server';

import bcrypt from 'bcryptjs';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { resolveAuthTenant } from '@/lib/authTenant';
import { tenantDb } from '@/lib/tenantDb';
import { revalidatePath } from 'next/cache';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { validatePasswordPolicy } from '@/lib/passwordPolicy';
import { checkBreachedPassword } from '@/lib/breachedPassword';

interface RiderIdentityRow {
  id: string;
  name: string;
  phone: string;
  username: string;
  is_active: boolean | null;
  total_deliveries: number | null;
  total_earnings: number | null;
  created_at: string;
}

interface RiderMembershipRow {
  id: string;
  status: string;
  membership_epoch: number;
  joined_at: string;
  ended_at: string | null;
  riders: RiderIdentityRow | RiderIdentityRow[] | null;
}

function joinedRider(value: RiderMembershipRow['riders']): RiderIdentityRow | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value;
}

/**
 * S2-01: the owner's rider list is the path tenant's ACTIVE membership list,
 * never the global riders table. A rider who belongs to another restaurant is
 * invisible here.
 */
export async function getAllRiders() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const resolved = await resolveAuthTenant();
  if (!resolved.ok) return { success: false, error: resolved.error };
  if (!resolved.tenant) {
    return { success: false, error: 'No restaurant context for this request' };
  }

  try {
    const { data, error } = await tenantDb(resolved.tenant.id)
      .select(
        'rider_memberships',
        'id, status, membership_epoch, joined_at, ended_at, riders(id, name, phone, username, is_active, total_deliveries, total_earnings, created_at)'
      )
      .eq('status', 'active')
      .order('joined_at', { ascending: false });

    if (error) {
      logger.error('Failed to fetch riders:', error);
      return { success: false, error: error.message };
    }

    const rows = ((data ?? []) as unknown as RiderMembershipRow[])
      .map((membership) => {
        const rider = joinedRider(membership.riders);
        if (!rider) return null;
        return {
          id: rider.id,
          name: rider.name,
          phone: rider.phone,
          username: rider.username,
          is_active: rider.is_active,
          total_deliveries: rider.total_deliveries,
          total_earnings: rider.total_earnings,
          created_at: rider.created_at,
          membership_id: membership.id,
          membership_status: membership.status,
          membership_epoch: membership.membership_epoch,
          joined_at: membership.joined_at,
          ended_at: membership.ended_at,
        };
      })
      .filter((row): row is NonNullable<typeof row> => row !== null);

    return { success: true, data: rows };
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
  if (!cleanPassword) {
    return { success: false, error: 'Password is required' };
  }

  const policyResult = validatePasswordPolicy(cleanPassword, {
    identifiers: [cleanName, cleanUsername, cleanPhone],
  });
  if (!policyResult.valid) {
    return { success: false, error: policyResult.error };
  }

  const breach = await checkBreachedPassword(cleanPassword);
  if (breach === 'breached') {
    return {
      success: false,
      error: 'This password has appeared in a data breach. Choose a stronger password.',
    };
  }
  if (breach === 'unavailable') {
    logger.warn('[createRider] Breached password check unavailable, proceeding');
  }

  try {
    // Check for duplicate username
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
      return { success: false, error: 'Username already registered' };
    }

    // Check for duplicate phone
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
      return { success: false, error: 'Phone number already registered' };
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
    const updates: { is_active: boolean; is_online?: boolean; token_version?: number } = {
      is_active: isActive,
    };

    // If deactivating, also set is_online to false
    if (!isActive) {
      updates.is_online = false;
      // BUG-011: bump the token epoch so outstanding 7-day JWTs die immediately.
      updates.token_version = Math.floor(Date.now() / 1000);
    }

    const { error } = await supabaseAdmin
      .from('riders')
      .update(updates)
      .eq('id', riderId);

    if (error) {
      logger.error('Failed to toggle rider status:', error);
      return { success: false, error: error.message };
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
  if (!cleanPassword) {
    return { success: false, error: 'Password is required' };
  }

  try {
    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('name, username, phone')
      .eq('id', riderId)
      .single();

    const identifiers = [rider?.name, rider?.username, rider?.phone].filter(Boolean) as string[];
    const policyResult = validatePasswordPolicy(cleanPassword, {
      identifiers,
    });
    if (!policyResult.valid) {
      return { success: false, error: policyResult.error };
    }

    const breach = await checkBreachedPassword(cleanPassword);
    if (breach === 'breached') {
      return {
        success: false,
        error: 'This password has appeared in a data breach. Choose a stronger password.',
      };
    }
    if (breach === 'unavailable') {
      logger.warn('[resetRiderPassword] Breached password check unavailable, proceeding');
    }

    const hashedPassword = await bcrypt.hash(cleanPassword, 10);

    const { error } = await supabaseAdmin
      .from('riders')
      // BUG-011: bump the token epoch so outstanding sessions die immediately.
      .update({ password_hash: hashedPassword, token_version: Math.floor(Date.now() / 1000) })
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
