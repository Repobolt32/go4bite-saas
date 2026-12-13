'use server';

import bcrypt from 'bcryptjs';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { rateLimit } from '@/lib/rateLimit';
import { revalidatePath } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import {
  consumeAuthAttempt,
  clearAuthAttempts,
  getHashedPhoneThrottleKey,
  tenantScopedThrottleKey,
  RIDER_LOGIN_PHONE_POLICY,
  RIDER_LOGIN_IP_POLICY,
  RIDER_LOGIN_GLOBAL_POLICY,
} from '@/lib/authThrottle';
import { resolveAuthTenant } from '@/lib/authTenant';
import { verifyRiderToken, verifyRiderSession, signRiderSession, refreshRiderToken as _refreshRiderToken, verifyAdminSession, requireRiderMembership } from '@/lib/auth';

import { calculateRiderPayout, computeSettlementBreakdown, type RiderPayoutConfig } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { getRestoCoordinates, isValidUUID, isValidLatLng } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { estimateRoadRoute, haversineKm } from '@/lib/batch';
import {
  RIDER_ACTIVE_ORDER_LIMIT_ERROR,
  RIDER_NOT_MEMBER_ERROR,
  pickActiveRiderMembership,
  type ActiveRiderMembership,
} from '@/lib/riderMembership';
import { isOrderStale } from '@/lib/orderStaleness';
import { recordRiderLocation } from '@/lib/riderLocationWrite';
import { tenantDb } from '@/lib/tenantDb';
import { resolveOrderTenant } from '@/lib/requestTenant';
import { pickupOtpMatches, hashPickupOtp } from '@/lib/pickupOtp';
import { hashDeliveryCode, isDeliveryCodeFormat } from '@/lib/deliveryCode';
import {
  canUseLeaveAtDoor,
  isUnreachableReportKind,
  normalizeReportKind,
  validatePinProof,
} from '@/lib/unreachable';
import { resolveCustomerUnreachable } from '@/lib/unreachableService';
import { PICKUP_CODE_LENGTH, PICKUP_CODE_MAX_ATTEMPTS, PICKUP_CODE_LOCKOUT_SECONDS } from '@/lib/pickupCode';
import { ensureOrderRoutePolyline } from '@/lib/orderRoute';
import { withTimeout } from '@/lib/withTimeout';
import { getCurrentMonthRange, getCurrentWeekRange } from '@/lib/weekRange';
import type { OrderRecord } from '@/types/orders';

const OFFER_REJECT_COOLDOWN_SECONDS = 40;
const RIDER_DB_TIMEOUT_MS = 6_000;

// VC-5.2: a delivery is only payable when the rider is physically at the
// delivery address (self-reported GPS is corroborated by the velocity cap in
// VC-5.3) and the pickup code was verified at handover.
const DELIVERY_ARRIVAL_TOLERANCE_KM = 0.2;

// A stored fix is only delivery proof if it is recent. Background tracking
// writes every 10 s; 60 s tolerates a few missed writes while rejecting a
// GPS-denied fallback to an old fix. Owner override is the audited escape hatch.
const DELIVERY_LOCATION_MAX_AGE_MS = 60_000;


export async function verifyRiderExists(
  riderId: string,
  sessionToken?: string
): Promise<{ success: boolean; error?: string; membership?: ActiveRiderMembership | null }> {
  let riderSession: Awaited<ReturnType<typeof verifyRiderToken>>['session'] = undefined;
  let adminAuthorized = false;
  try {
    const adminAuth = await verifyAdminSession();
    adminAuthorized = adminAuth.success;
    if (!adminAuth.success) {
      const riderAuth = sessionToken ? await verifyRiderToken(sessionToken) : await verifyRiderSession();
      if (!riderAuth.success || !riderAuth.session || riderAuth.session.id !== riderId) {
        return { success: false, error: 'Unauthorized' };
      }
      riderSession = riderAuth.session;
    }
  } catch {
    return { success: false, error: 'Unauthorized' };
  }

  if (!isValidUUID(riderId)) return { success: false, error: 'Invalid rider ID' };

  // S4-04: a tenant-bound rider token is checked against its own membership
  // epoch. A stale epoch (disconnect/logout), a disconnected membership, or a
  // token presented on another restaurant's path is refused here, so every
  // delivery/location action built on this helper inherits the gate.
  if (!adminAuthorized && riderSession?.tenantId) {
    const token = sessionToken ?? (await cookies()).get('rider_session')?.value ?? '';
    const gate = await requireRiderMembership(token);
    if (!gate.success) {
      return { success: false, error: gate.error ?? 'Unauthorized' };
    }
    return {
      success: true,
      membership: {
        id: gate.membership.id,
        restaurantId: gate.membership.restaurantId,
      },
    };
  }

  // Admin sessions fall back to the rider's active membership. In production a
  // rider token without a restaurant claim is refused outright: every login
  // binds a tenant (path tenant, or the rider's active membership at the apex
  // app), so an unbound token can only be a pre-cutover leftover.
  if (!adminAuthorized && !riderSession?.tenantId && process.env.NODE_ENV === 'production') {
    return { success: false, error: 'Unauthorized' };
  }

  const { data, error } = await supabaseAdmin
    .from('riders')
    .select('id, rider_memberships(id, restaurant_id, status)')
    .eq('id', riderId)
    .eq('is_active', true)
    .single();
  if (error || !data) return { success: false, error: 'Rider not found' };
  const membership = pickActiveRiderMembership(
    (data as { rider_memberships?: unknown }).rider_memberships
  );
  return { success: true, membership };
}

/**
 * S2-07: a pending food-return blocks new offers/accepts only for the tenant
 * that holds it. The rider's active membership is the tenant boundary, so a
 * return at a previous restaurant cannot idle a rider who has moved on.
 *
 * The returns arrive through the rider row embed (already fetched by the
 * caller); filtering by `restaurant_id` here is a tenant assertion, not a
 * trust of the embed alone.
 */
function riderHasPendingReturnAtTenant(rider: unknown, tenantId: string): boolean {
  const returns = (rider as {
    order_returns?: { status?: string | null; restaurant_id?: string | null }[] | null;
  } | null)?.order_returns;
  return (
    Array.isArray(returns) &&
    returns.some((r) => r?.status === 'pending' && r?.restaurant_id === tenantId)
  );
}

/** The rider's active membership decides which tenant's returns are theirs. */
async function riderActiveTenantId(riderId: string): Promise<string | null> {
  const { data, error } = await supabaseAdmin
    .from('riders')
    .select('rider_memberships(id, restaurant_id, status)')
    .eq('id', riderId)
    .single();
  if (error || !data) return null;
  return pickActiveRiderMembership(
    (data as { rider_memberships?: unknown }).rider_memberships
  )?.restaurantId ?? null;
}

/** Part C: pending return legs assigned to the rider (for the return UI). */
export async function getRiderPendingReturns(
  sessionToken: string
): Promise<{ returnId: string; orderId: string; createdAt: string | null }[]> {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session?.id) return [];
  try {
    return await fetchPendingReturns(session.session.id);
  } catch (err) {
    logger.error('[RiderActions] getRiderPendingReturns fallback:', err);
    return [];
  }
}

/** Post-auth read of pending returns (extracted so the dashboard verifies once). */
async function fetchPendingReturns(
  riderId: string
): Promise<{ returnId: string; orderId: string; createdAt: string | null }[]> {
  const tenantId = await riderActiveTenantId(riderId);
  if (!tenantId) return [];

  const { data, error } = await supabaseAdmin
    .from('order_returns')
    .select('id, order_id, created_at')
    .eq('rider_id', riderId)
    .eq('restaurant_id', tenantId)
    .eq('status', 'pending');
  if (error) {
    logger.error('Failed to fetch rider pending returns:', error);
    throw new Error(`rider pending returns read failed: ${error.message}`);
  }
  if (!data) return [];
  return data.map((r) => ({ returnId: r.id, orderId: r.order_id, createdAt: r.created_at }));
}

export async function getRiderByPhone(sessionToken: string, phone: string) {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session || session.session.phone !== phone) {
    return null;
  }
  const { data, error } = await supabaseAdmin
    .from('riders')
    .select('id, name, phone, is_active, vehicle_number, total_deliveries, total_earnings, is_online, current_location')
    .eq('phone', phone)
    .single();
  if (error) return null;
  return data;
}

export async function loginRider(phone: string, password: string) {
  try {
    const cleanPhone = phone.trim();
    const cleanPassword = password.trim();

    const tenantRes = await resolveAuthTenant();
    if (!tenantRes.ok) {
      return { success: false, error: tenantRes.error };
    }
    let tenantId = tenantRes.tenant?.id ?? null;

    const limitResult = rateLimit(`rider_login_${cleanPhone}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again in 1 minute.' };
    }

    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const phoneKey = getHashedPhoneThrottleKey('rider:login:phone', cleanPhone, tenantId);
    const ipKey = tenantScopedThrottleKey(tenantId, `rider:login:ip:${ip}`);
    const globalKey = tenantScopedThrottleKey(tenantId, 'rider:login:global');

    const phoneThrottle = await consumeAuthAttempt(phoneKey, RIDER_LOGIN_PHONE_POLICY);
    if (!phoneThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }

    const ipThrottle = await consumeAuthAttempt(ipKey, RIDER_LOGIN_IP_POLICY);
    if (!ipThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }

    const globalThrottle = await consumeAuthAttempt(globalKey, RIDER_LOGIN_GLOBAL_POLICY);
    if (!globalThrottle.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again later.' };
    }

    const { data: rider, error } = await supabaseAdmin
      .from('riders')
      .select('*')
      .eq('phone', cleanPhone)
      .single();

    if (error || !rider) {
      return { success: false, error: 'Invalid phone or password' };
    }

    if (rider.is_active === false) {
      return { success: false, error: 'Rider account is deactivated' };
    }

    if (!rider.password_hash) {
      return { success: false, error: 'Invalid phone or password' };
    }

    const valid = await bcrypt.compare(cleanPassword, rider.password_hash);
    if (!valid) {
      return { success: false, error: 'Invalid phone or password' };
    }

    await clearAuthAttempts([phoneKey, ipKey]);

    // S4-04: bind the session to the path tenant and, when the rider already
    // holds an active membership there, its epoch. A rider without a
    // membership still gets an identity token (enough to redeem a join code).
    let membershipEpoch: number | null = null;
    if (!tenantId) {
      // Universal apex rider app: there is no slug, so bind to the rider's
      // active membership. Tenant identity still comes from the server (the
      // session/rider record), never from client input.
      try {
        const { data: riderMemberships, error: membershipError } = await supabaseAdmin
          .from('riders')
          .select('rider_memberships(restaurant_id, status, membership_epoch)')
          .eq('id', rider.id)
          .single();
        if (membershipError) {
          logger.error('[loginRider] active membership read failed:', membershipError);
        } else {
          const rows = (riderMemberships as { rider_memberships?: unknown } | null)
            ?.rider_memberships;
          const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
          const active = list.find(
            (row) =>
              row &&
              (row as { status?: string }).status === 'active' &&
              typeof (row as { restaurant_id?: unknown }).restaurant_id === 'string'
          ) as { restaurant_id: string; membership_epoch?: unknown } | undefined;
          if (active) {
            tenantId = active.restaurant_id;
            membershipEpoch =
              typeof active.membership_epoch === 'number' ? active.membership_epoch : 0;
          }
        }
      } catch (err) {
        logger.error('[loginRider] active membership read failed:', err);
      }
    }
    if (tenantId && membershipEpoch === null) {
      try {
        const { data: membershipRow, error: membershipError } = await tenantDb(tenantId)
          .select('rider_memberships', 'status, membership_epoch')
          .eq('rider_id', rider.id)
          .maybeSingle();
        if (membershipError) {
          logger.error('[loginRider] membership read failed:', membershipError);
        } else {
          const row = membershipRow as { status?: string; membership_epoch?: number } | null;
          if (row?.status === 'active' && typeof row.membership_epoch === 'number') {
            membershipEpoch = row.membership_epoch;
          }
        }
      } catch (err) {
        // Fail safe: an unreadable membership yields an identity-only token.
        logger.error('[loginRider] membership read failed:', err);
      }
    }

    const token = await signRiderSession(
      tenantId
        ? {
            id: rider.id,
            name: rider.name || '',
            phone: rider.phone || '',
            tenantId,
            membershipEpoch,
          }
        : {
            id: rider.id,
            name: rider.name || '',
            phone: rider.phone || '',
          },
      rider.token_version ?? 0
    );

    // BUG-011 (c): the JWT lives ONLY in an httpOnly cookie — never
    // localStorage. The client keeps the token in memory for the Bearer
    // actions; the cookie is the persistence + rehydration source.
    (await cookies()).set('rider_session', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 3600,
    });

    const safeRider = { ...rider } as Record<string, unknown>;
    delete safeRider.password_hash;
    return { success: true, rider: safeRider, token };
  } catch (err) {
    logger.error('Error logging in rider:', err);
    return { success: false, error: 'Invalid phone or password' };
  }
}

/**
 * S4-04: logout/disconnect revokes only the addressed membership epoch, never
 * the global rider identity epoch. A rider's sessions at other restaurants
 * therefore survive a shift change at this one.
 */
async function bumpRiderMembershipEpoch(riderId: string, tenantId: string): Promise<boolean> {
  const { data, error } = await tenantDb(tenantId)
    .select('rider_memberships', 'membership_epoch')
    .eq('rider_id', riderId)
    .maybeSingle();
  if (error) {
    logger.error('[bumpRiderMembershipEpoch] membership read failed:', error);
    return false;
  }
  const row = data as { membership_epoch?: unknown } | null;
  if (!row) return true;
  const current = typeof row.membership_epoch === 'number' ? row.membership_epoch : 0;
  const { error: updateError } = await tenantDb(tenantId)
    .update('rider_memberships', {
      membership_epoch: current + 1,
      updated_at: new Date().toISOString(),
    })
    .eq('rider_id', riderId);
  if (updateError) {
    logger.error('[bumpRiderMembershipEpoch] membership update failed:', updateError);
    return false;
  }
  return true;
}

export async function logoutRider(riderId: string, sessionToken?: string) {
  // BUG-011: logout must invalidate server-side. S4-04 scopes the revocation to
  // the rider's membership at this restaurant; the global rider epoch is
  // reserved for password reset and deactivation.
  if (!isValidUUID(riderId)) return { success: false, error: 'Invalid rider ID' };
  // BUG-035: authenticate before bumping the epoch. The httpOnly cookie is the
  // persistence source; callers may also pass the in-memory Bearer token.
  const token = sessionToken ?? (await cookies()).get('rider_session')?.value ?? '';
  const session = await verifyRiderToken(token);
  if (!session.success || !session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized' };
  }

  const tenantRes = await resolveAuthTenant();
  const pathTenantId = tenantRes.ok ? tenantRes.tenant?.id ?? null : null;
  // At the apex rider app there is no slug; revoke the rider's active
  // membership instead of the global identity.
  const membershipTenantId = pathTenantId ?? (await riderActiveTenantId(riderId));
  if (membershipTenantId) {
    const bumped = await bumpRiderMembershipEpoch(riderId, membershipTenantId);
    if (!bumped) {
      return { success: false, error: 'Could not sign out' };
    }
  }

  const { error } = await supabaseAdmin
    .from('riders')
    .update({ is_online: false })
    .eq('id', riderId);
  if (error) {
    logger.error('Failed to clear rider presence on logout:', error);
    return { success: false, error: error.message };
  }

  // BUG-011 (c): clear the httpOnly cookie session.
  (await cookies()).set('rider_session', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });

  return { success: true };
}

/**
 * BUG-011 (c): rehydrate the rider session from the httpOnly cookie.
 * Returns the rider profile + in-memory Bearer token (for the token-based
 * rider actions); never reads or writes localStorage. Fails closed when the
 * cookie is missing, stale (epoch bumped by reset/deactivate/logout), or the
 * rider was deactivated.
 */
export async function getRiderSession(): Promise<{
  success: boolean;
  rider?: {
    id: string;
    name: string;
    phone: string;
    is_online: boolean;
    /** S2-11: the rider's active tenant, used for tenant-scoped caches. */
    restaurantId: string | null;
  };
  token?: string;
  error?: string;
}> {
  const session = await verifyRiderSession();
  if (!session.success || !session.session) {
    return { success: false, error: session.error || 'Unauthorized' };
  }

  const cookieStore = await cookies();
  const token = cookieStore.get('rider_session')?.value ?? '';
  const tokenCheck = await verifyRiderToken(token);
  if (!tokenCheck.success || !tokenCheck.session) {
    return { success: false, error: tokenCheck.error || 'Unauthorized' };
  }

  const { data: presence } = await supabaseAdmin
    .from('riders')
    .select('is_online, rider_memberships(id, restaurant_id, status)')
    .eq('id', tokenCheck.session.id)
    .maybeSingle();

  const presenceRow = presence as {
    is_online?: boolean | null;
    rider_memberships?: unknown;
  } | null;

  return {
    success: true,
    rider: {
      ...tokenCheck.session,
      is_online: presenceRow?.is_online === true,
      restaurantId: pickActiveRiderMembership(presenceRow?.rider_memberships)?.restaurantId ?? null,
    },
    token,
  };
}

/**
 * Silently re-sign the rider JWT for another 7 days and persist it back into
 * the httpOnly cookie (sliding window — a rider active once a week is never
 * logged out). Returns the new token on success, null on failure (caller
 * should redirect to login).
 */
export async function refreshRiderSessionToken(oldToken: string): Promise<{ success: boolean; token?: string }> {
  const newToken = await _refreshRiderToken(oldToken);
  if (!newToken) return { success: false };

  // BUG-011 (c): write the re-minted token back so the httpOnly cookie is the
  // sliding persistence source — the in-memory Bearer token alone would leave
  // the cookie on its original 7-day clock and log the rider out.
  (await cookies()).set('rider_session', newToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 3600,
  });

  return { success: true, token: newToken };
}


export async function acceptOrder(sessionToken: string, orderId: string, riderId: string) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;

  // S2-03: the tenant comes from the rider's active membership, never from the
  // request. A rider with no active restaurant cannot take any order.
  const membership = riderCheck.membership;
  if (!membership) {
    return { success: false, error: RIDER_NOT_MEMBER_ERROR };
  }
  const tenantId = membership.restaurantId;

  // Early race condition check: fetch order first to verify rider_id is null,
  // not booked for Rapido, and owned by the rider's tenant. A cross-tenant id
  // is indistinguishable from a missing one.
  const { data: existingOrder, error: existingError } = await supabaseAdmin
    .from('orders')
    .select('rider_id, rapido_booked_at, restaurant_id')
    .eq('id', orderId)
    .single();

  if (
    existingError ||
    !existingOrder ||
    (existingOrder as { restaurant_id?: string | null }).restaurant_id !== tenantId
  ) {
    return { success: false, error: 'Order not found' };
  }
  if (
    existingOrder.rider_id !== null ||
    (existingOrder as { rapido_booked_at?: string | null }).rapido_booked_at != null
  ) {
    return { success: false, error: 'Order already taken or no longer available' };
  }

  let distanceKm: number | null = null;
  let durationSeconds: number | null = null;
  let earning: number | null = null;

  const { data: order, error: orderError } = await supabaseAdmin
    .from('orders')
    .select('distance_km, duration_seconds, lat, lng, prep_deadline, created_at, rider_earning, delivery_fee')
    .eq('id', orderId)
    .single();

  if (orderError || !order) {
    // F22: a transient fetch failure must not proceed to the destructive
    // update with nulls — fail the accept so the rider retries.
    logger.warn(`[acceptOrder] Order fetch failed for ${orderId}:`, orderError);
    return { success: false, error: 'Order temporarily unavailable. Try again.' };
  }

  if (isOrderStale(order)) {
    return { success: false, error: 'Order is stale and can no longer be accepted' };
  }

  if (order.distance_km != null && order.duration_seconds != null) {
    distanceKm = order.distance_km;
    durationSeconds = order.duration_seconds;
  } else if (order.lat != null && order.lng != null) {
    // BUG-060: estimate, never a blocking Google call.
    const { lat: restoLat, lng: restoLng } = getRestoCoordinates();
    const est = estimateRoadRoute({ lat: restoLat, lng: restoLng }, { lat: order.lat, lng: order.lng });
    distanceKm = est.distanceKm;
    durationSeconds = est.durationSeconds;
  }

  // S2-02: the rider's earning is the delivery fee checkout already stored on
  // the order. There is no separate payout formula to recompute here.
  const storedFee = Number(order.delivery_fee);
  if (order.delivery_fee != null && Number.isFinite(storedFee)) {
    earning = storedFee;
  } else if (order.rider_earning != null && Number.isFinite(Number(order.rider_earning))) {
    earning = Number(order.rider_earning);
  }

  if (earning === null) {
    // P18: no stored fee and no prior earning means pay cannot be derived. Do
    // not invent a flat amount — refuse the accept so dispatch can fix the
    // order instead of silently mispaying the rider.
    return { success: false, error: 'Delivery pay unavailable — ask the owner to re-dispatch this order' };
  }

  const { data: rider } = await supabaseAdmin
    .from('riders')
    .select('phone, is_online, order_returns(id, status, restaurant_id)')
    .eq('id', riderId)
    .single();

  if (rider?.is_online === false) {
    return { success: false, error: 'Rider is offline' };
  }

  // S2-07: block new accepts while this tenant's food-return handback is pending.
  if (riderHasPendingReturnAtTenant(rider, tenantId)) {
    return { success: false, error: 'Returning an order - finish the handback first' };
  }

  // Solo-only FCFS: a rider holds at most one active order. Only the owner's
  // combine path may attach a second order; the rider feed no longer offers
  // batching candidates.
  const { data: activeOrders, error: activeError } = await supabaseAdmin
    .from('orders')
    .select('id')
    .eq('rider_id', riderId)
    .eq('restaurant_id', tenantId)
    .not('order_status', 'in', '("delivered","cancelled")')
    .limit(1);

  if (activeError) {
    return { success: false, error: 'Order temporarily unavailable. Try again.' };
  }
  if ((activeOrders?.length ?? 0) > 0) {
    return { success: false, error: RIDER_ACTIVE_ORDER_LIMIT_ERROR };
  }

  const updateData: {
    rider_id: string;
    rider_accepted_at: string;
    rider_phone: string | null;
    distance_km?: number;
    duration_seconds?: number;
    rider_earning?: number;
  } = {
    rider_id: riderId,
    rider_accepted_at: new Date().toISOString(),
    rider_phone: rider?.phone || null,
  };

  if (distanceKm != null && durationSeconds != null) {
    // F22: only publish computed route truth; never null-out stored values.
    // duration_seconds is INTEGER in orders — haversine estimates are floats,
    // so round here or PostgREST rejects the cast ("invalid input syntax").
    updateData.distance_km = distanceKm;
    updateData.duration_seconds = Math.round(durationSeconds);
    updateData.rider_earning = earning;
  } else {
    // No computable distance: preserve the prior earning resolved above.
    updateData.rider_earning = earning;
  }

  // Final FCFS update: tenant + membership eligibility + order state in one
  // conditional write. Exactly one concurrent rider can match all predicates.
  const { data: updatedRows, error } = await supabaseAdmin
    .from('orders')
    .update(updateData)
    .eq('id', orderId)
    .is('rider_id', null)
    .is('rapido_booked_at', null)
    .in('order_status', ['preparing', 'ready'])
    .eq('restaurant_id', tenantId)
    .select();

  if (error) return { success: false, error: error.message };
  if (!updatedRows || updatedRows.length === 0) {
    return { success: false, error: 'Order already taken or no longer available' };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true, distanceKm, durationSeconds, earning, error: undefined };
}

export async function startRiding(sessionToken: string, orderId: string, riderId: string, _latitude?: number, _longitude?: number) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;

  const { data: order } = await supabaseAdmin
    .from('orders')
    .select('rider_id, order_status')
    .eq('id', orderId)
    .single();

  if (order?.rider_id !== riderId) {
    return { success: false, error: 'Not your order' };
  }
  if (order?.order_status === 'out_for_delivery') {
    return { success: true };
  }

  // Out for delivery is reached when owner dispatches.
  return {
    success: false,
    error: 'Enter the pickup code shown at the restaurant to start delivery.',
  };
}

export async function verifyRiderPickupCode(
  sessionToken: string,
  orderId: string,
  riderId: string,
  code: string,
) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }

  const normalized = code.trim();
  const codePattern = new RegExp(`^\\d{${PICKUP_CODE_LENGTH}}$`);
  if (!codePattern.test(normalized)) {
    return { success: false, error: `Enter the ${PICKUP_CODE_LENGTH}-digit pickup code` };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  // S2-04: the tenant comes from the rider's active membership, never from the
  // request. A rider without an active restaurant cannot dispatch any order.
  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) {
    return { success: false, error: riderCheck.error ?? 'Unauthorized' };
  }
  const membership = riderCheck.membership;
  if (!membership) {
    return { success: false, error: RIDER_NOT_MEMBER_ERROR };
  }
  const tenantId = membership.restaurantId;

  const orderLimit = rateLimit(`pickup_code_order_${orderId}`, 10);
  const riderLimit = rateLimit(`pickup_code_rider_${riderId}`, 10);
  if (!orderLimit.allowed || !riderLimit.allowed) {
    return { success: false, error: 'Too many attempts. Try again shortly.' };
  }

  try {
    const { data: order, error: orderErr } = await supabaseAdmin
      .from('orders')
      .select('id, rider_id, order_status, pickup_otp_verified_at, restaurant_id')
      .eq('id', orderId)
      .single();

    // A cross-tenant id is indistinguishable from a missing one.
    if (
      orderErr ||
      !order ||
      (order as { restaurant_id?: string | null }).restaurant_id !== tenantId
    ) {
      return { success: false, error: 'Order not found' };
    }
    if (order.rider_id !== riderId) return { success: false, error: 'Not your order' };

    if (order.order_status === 'out_for_delivery' && order.pickup_otp_verified_at) {
      // Idempotent retry: the first verification already dispatched the batch.
      // The UI only needs success; the entry order id is enough here.
      return { success: true, data: { orderIds: [orderId], alreadyDispatched: true } };
    }
    if (order.order_status !== 'ready') {
      return { success: false, error: 'Order is not ready for pickup yet' };
    }

    const { data: codeRow, error: codeErr } = await supabaseAdmin
      .from('order_pickup_codes')
      .select('code_hash, closed_at, attempts, locked_until')
      .eq('order_id', orderId)
      .maybeSingle();

    if (codeErr) {
      logger.error('[verifyRiderPickupCode] code read failed:', codeErr);
      return { success: false, error: 'Could not verify pickup code' };
    }
    if (!codeRow) {
      return { success: false, error: 'Pickup code is not ready — ask the restaurant to refresh' };
    }
    if (codeRow.closed_at) {
      return { success: false, error: 'Pickup code is no longer active' };
    }
    if (codeRow.locked_until && new Date(codeRow.locked_until).getTime() > Date.now()) {
      return { success: false, error: 'Too many wrong attempts. Try again in a few minutes.' };
    }

    if (!pickupOtpMatches(normalized, codeRow.code_hash, orderId)) {
      const { data: failure, error: failErr } = await supabaseAdmin.rpc(
        'record_pickup_code_failure',
        {
          p_restaurant_id: tenantId,
          p_order_id: orderId,
          p_max_attempts: PICKUP_CODE_MAX_ATTEMPTS,
          p_lockout_seconds: PICKUP_CODE_LOCKOUT_SECONDS,
        },
      );

      if (failErr) {
        logger.error('[verifyRiderPickupCode] failure RPC failed:', failErr);
        return { success: false, error: 'Incorrect pickup code' };
      }

      const attemptRow = Array.isArray(failure) ? failure[0] : failure;
      if (attemptRow?.locked_until) {
        return { success: false, error: 'Too many wrong attempts. Try again in a few minutes.' };
      }

      const attempts = attemptRow?.attempts ?? (codeRow.attempts ?? 0) + 1;
      const remaining = Math.max(0, PICKUP_CODE_MAX_ATTEMPTS - attempts);
      return {
        success: false,
        error: `Incorrect pickup code. ${remaining} attempt${remaining === 1 ? '' : 's'} left.`,
      };
    }

    // The hash is verified again inside the RPC, in the same transaction that
    // moves the order and closes the code. Never send the plaintext code.
    const submittedHash = hashPickupOtp(normalized, orderId);
    const { data: dispatched, error: verifyErr } = await supabaseAdmin.rpc(
      'verify_pickup_code',
      {
        p_restaurant_id: tenantId,
        p_order_id: orderId,
        p_rider_id: riderId,
        p_code_hash: submittedHash,
      },
    );

    if (verifyErr) {
      logger.error('[verifyRiderPickupCode] verify RPC failed:', verifyErr);
      return { success: false, error: 'Could not confirm pickup' };
    }

    const rows = (dispatched ?? []) as { order_id: string; dispatched: boolean }[];
    if (rows.length === 0 || rows.some((row) => !row.dispatched)) {
      return { success: false, error: 'Order is not ready to dispatch' };
    }

    const orderIds = rows.filter((row) => row.dispatched).map((row) => row.order_id);
    for (const id of orderIds) {
      revalidatePath(`/track/order/${id}`);
      await ensureOrderRoutePolyline(id);
    }
    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    revalidatePath('/rider/dashboard');

    return { success: true, data: { orderIds } };
  } catch (err) {
    logger.error('[verifyRiderPickupCode] failed:', err);
    return { success: false, error: 'Could not confirm pickup' };
  }
}

export async function markOrderAsDeliveredRider(
  sessionToken: string,
  orderId: string,
  riderId: string,
  deliveryCode?: string,
) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;

  // S2-05: the tenant comes from the rider's active membership, never from the
  // request. A rider without an active restaurant cannot deliver any order.
  const membership = riderCheck.membership;
  if (!membership) {
    return { success: false, error: RIDER_NOT_MEMBER_ERROR };
  }
  const tenantId = membership.restaurantId;

  // tenantDb adds the restaurant_id predicate structurally, so a future edit
  // cannot accidentally read another tenant's order.
  type DeliveryOrderRow = {
    rider_id: string | null;
    order_status: string;
    rider_earning: number | null;
    delivery_fee: number | null;
    distance_km: number | null;
    batch_id: string | null;
    batch_index: number | null;
    lat: number | null;
    lng: number | null;
    pickup_otp_verified_at: string | null;
    delivery_code_required: boolean;
    delivery_code_verified_at: string | null;
    restaurant_id: string | null;
  };
  const { data: orderData, error: orderError } = await tenantDb(tenantId)
    .select(
      'orders',
      'rider_id, order_status, rider_earning, delivery_fee, distance_km, batch_id, batch_index, lat, lng, pickup_otp_verified_at, delivery_code_required, delivery_code_verified_at, restaurant_id',
    )
    .eq('id', orderId)
    .single();
  const order = orderData as unknown as DeliveryOrderRow | null;

  // A cross-tenant id is indistinguishable from a missing one.
  if (
    orderError ||
    !order ||
    (order as { restaurant_id?: string | null }).restaurant_id !== tenantId
  ) {
    return { success: false, error: 'Order not found' };
  }

  if (order.rider_id !== riderId) {
    return { success: false, error: 'Not your order' };
  }
  // Retry-safe: a repeat tap after a lost success response must not look like
  // a failure. deliver_order is status-guarded, so nothing is credited twice.
  if (order?.order_status === 'delivered') {
    return { success: true };
  }
  if (order?.order_status !== 'out_for_delivery') {
    return { success: false, error: 'Order must be out for delivery' };
  }

  // VC-5.2: earnings require proof of delivery. Reaching out_for_delivery
  // means the pickup code was verified — require that recorded proof so a
  // forged status alone can't credit the rider.
  if (!order.pickup_otp_verified_at) {
    logger.warn('[markOrderAsDeliveredRider] refused: pickup code not verified', { orderId, riderId });
    return { success: false, error: 'Delivery proof missing: pickup code was not verified' };
  }

  // VC-5.2: require the rider's last known position to be at the delivery
  // address. Missing/implausible GPS is treated as no proof (fail closed).
  const { data: rider } = await supabaseAdmin
    .from('riders')
    .select('current_location, location_updated_at')
    .eq('id', riderId)
    .single();

  const locationUpdatedAt = rider?.location_updated_at;
  const locationAgeMs = typeof locationUpdatedAt === 'string'
    ? Date.now() - new Date(locationUpdatedAt).getTime()
    : Number.NaN;
  if (!Number.isFinite(locationAgeMs) || locationAgeMs > DELIVERY_LOCATION_MAX_AGE_MS) {
    logger.warn('[markOrderAsDeliveredRider] refused: rider location stale', {
      orderId,
      riderId,
      locationUpdatedAt,
      locationAgeMs,
    });
    return { success: false, error: 'Delivery proof missing: rider location unavailable' };
  }

  const loc = rider?.current_location as { lat?: unknown; lng?: unknown } | null;
  const riderLat = loc?.lat;
  const riderLng = loc?.lng;
  if (
    typeof riderLat !== 'number' || typeof riderLng !== 'number' ||
    !isValidLatLng(riderLat, riderLng) ||
    typeof order.lat !== 'number' || typeof order.lng !== 'number'
  ) {
    logger.warn('[markOrderAsDeliveredRider] refused: rider location unavailable', { orderId, riderId });
    return { success: false, error: 'Delivery proof missing: rider location unavailable' };
  }
  const distanceToDeliveryKm = haversineKm(
    { lat: riderLat, lng: riderLng },
    { lat: order.lat, lng: order.lng },
  );
  if (distanceToDeliveryKm > DELIVERY_ARRIVAL_TOLERANCE_KM) {
    logger.warn('[markOrderAsDeliveredRider] refused: rider far from delivery address', {
      orderId, riderId, distanceToDeliveryKm,
    });
    return { success: false, error: 'You are not at the delivery address' };
  }

  if (order && order.batch_id && order.batch_index === 2) {
    try {
      const { data: firstStopData } = await tenantDb(tenantId)
        .select('orders', 'order_status')
        .eq('batch_id', order.batch_id)
        .eq('batch_index', 1)
        .single();
      const firstStop = firstStopData as unknown as { order_status: string } | null;
      if (!firstStop || firstStop.order_status !== 'delivered') {
        // S3 narrow exception: stop 2 may proceed while stop 1 has an open,
        // formally reported customer-unreachable report in the same batch.
        const { data: unreachable } = await tenantDb(tenantId)
          .select('order_unreachable_reports', 'id')
          .eq('batch_id', order.batch_id)
          .eq('status', 'open')
          .not('reported_at', 'is', null)
          .limit(1);
        if (!unreachable || (unreachable as unknown[]).length === 0) {
          return { success: false, error: 'Batch: deliver stop 1 first' };
        }
      }
    } catch (err) {
      logger.error('Batch order guard failed:', err);
      return { success: false, error: 'Batch: deliver stop 1 first' };
    }
  }

  // S2-05: pay is the order's stored delivery fee, exactly what the customer
  // was charged. Only a legacy row whose fee is null falls back to its stored
  // earning. The RPC recomputes this same rule; the action refuses early so the
  // rider sees an actionable message instead of an opaque RPC failure.
  const storedFee = order.delivery_fee != null ? Number(order.delivery_fee) : null;
  const storedEarning = order.rider_earning != null ? Number(order.rider_earning) : null;
  const deliveryEarning = storedFee != null && Number.isFinite(storedFee) && storedFee > 0
    ? storedFee
    : (storedEarning != null && Number.isFinite(storedEarning) && storedEarning > 0 ? storedEarning : null);
  if (deliveryEarning == null) {
    return { success: false, error: 'Delivery pay unavailable — ask the owner to re-dispatch this order' };
  }

  if (order.delivery_code_required && !order.delivery_code_verified_at) {
    const trimmedCode = typeof deliveryCode === 'string' ? deliveryCode.trim() : '';
    if (!isDeliveryCodeFormat(trimmedCode)) {
      return { success: false, error: 'Enter the 6-digit delivery code from the customer.' };
    }

    let codeHash: string;
    try {
      codeHash = hashDeliveryCode(trimmedCode, orderId);
    } catch (err) {
      logger.error('[markOrderAsDeliveredRider] delivery code secret misconfigured:', err);
      return { success: false, error: 'Server configuration error' };
    }

    const { data: verifyData, error: verifyError } = await tenantDb(tenantId).rpc('verify_delivery_code', {
      p_order_id: orderId,
      p_rider_id: riderId,
      p_code_hash: codeHash,
    });

    if (verifyError) {
      logger.error('[markOrderAsDeliveredRider] verify_delivery_code failed:', {
        orderId,
        riderId,
        message: verifyError.message,
      });
      return { success: false, error: 'Could not verify delivery code. Please try again.' };
    }

    const verifyRow = (Array.isArray(verifyData) ? verifyData[0] : verifyData) as
      | { status?: string; attempts_remaining?: number | null; locked_until?: string | null }
      | null
      | undefined;

    if (!verifyRow || !verifyRow.status) {
      return { success: false, error: 'Could not verify delivery code. Please try again.' };
    }

    if (verifyRow.status === 'invalid') {
      const rem = typeof verifyRow.attempts_remaining === 'number' ? verifyRow.attempts_remaining : 0;
      return {
        success: false,
        error: `Incorrect delivery code. ${rem} attempt${rem === 1 ? '' : 's'} remaining.`,
      };
    }

    if (verifyRow.status === 'locked') {
      const lockMs = verifyRow.locked_until
        ? new Date(verifyRow.locked_until).getTime() - Date.now()
        : 15 * 60_000;
      const minutes = Number.isFinite(lockMs) ? Math.max(1, Math.ceil(lockMs / 60_000)) : 15;
      return {
        success: false,
        error: `Too many wrong delivery codes. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
      };
    }

    if (
      verifyRow.status !== 'ok' &&
      verifyRow.status !== 'already_verified' &&
      verifyRow.status !== 'not_required'
    ) {
      return { success: false, error: 'Delivery verification unavailable. Refresh and try again.' };
    }
  }

  const { error } = await tenantDb(tenantId).rpc('deliver_order', {
    p_order_id: orderId,
    p_rider_id: riderId,
  });

  if (error) {
    // deliver_order reports every guard failure (wrong tenant/rider/status/
    // proof) as one opaque message. Surface an actionable retry instead.
    if (error.message === 'Order not found or delivery proof missing') {
      return {
        success: false,
        error: 'Delivery not recorded — order state or delivery proof changed. Refresh and try again.',
      };
    }
    if (error.message === 'Delivery pay unavailable') {
      return {
        success: false,
        error: 'Delivery pay unavailable — ask the owner to re-dispatch this order',
      };
    }
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true };
}

// ─── S3: customer-unreachable protocol ──────────────────────────────────────
//
// A rider's call tap, unreachable/refused report, reached marker, batch retry,
// and leave-at-door completion all resolve the tenant from the rider's active
// membership and assert order ownership at the tenant boundary. A cross-tenant
// or non-owned order is "not found".

interface UnreachableOrderContext {
  tenantId: string;
  orderId: string;
  riderId: string;
  order: {
    id: string;
    order_status: string;
    rider_id: string | null;
    batch_id: string | null;
    batch_index: number | null;
    payment_method: string | null;
    lat: number | null;
    lng: number | null;
  };
  lat: number;
  lng: number;
}

type UnreachableContextResult =
  | { ok: true; ctx: UnreachableOrderContext }
  | { ok: false; error: string };

async function loadUnreachableContext(
  sessionToken: string,
  orderId: string,
  riderId: string,
): Promise<UnreachableContextResult> {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { ok: false, error: 'Invalid order or rider ID' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { ok: false, error: session.error ?? 'Unauthorized' };
  if (!session.session || session.session.id !== riderId) {
    return { ok: false, error: 'Unauthorized: rider session does not match' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return { ok: false, error: riderCheck.error ?? 'Unauthorized' };
  const membership = riderCheck.membership;
  if (!membership) return { ok: false, error: RIDER_NOT_MEMBER_ERROR };
  const tenantId = membership.restaurantId;

  const { data, error } = await tenantDb(tenantId)
    .select(
      'orders',
      'id, order_status, rider_id, batch_id, batch_index, payment_method, lat, lng',
    )
    .eq('id', orderId)
    .maybeSingle();

  const order = data as unknown as UnreachableOrderContext['order'] | null;
  if (error || !order) return { ok: false, error: 'Order not found' };
  if (order.rider_id !== riderId) return { ok: false, error: 'Not your order' };
  if (order.order_status !== 'out_for_delivery') {
    return { ok: false, error: 'Order must be out for delivery' };
  }

  const { data: rider } = await supabaseAdmin
    .from('riders')
    .select('current_location, location_updated_at')
    .eq('id', riderId)
    .single();
  const loc = rider?.current_location as { lat?: unknown; lng?: unknown } | null;

  const proof = validatePinProof({
    riderLat: typeof loc?.lat === 'number' ? loc.lat : null,
    riderLng: typeof loc?.lng === 'number' ? loc.lng : null,
    fixUpdatedAt: rider?.location_updated_at ?? null,
    orderLat: order.lat,
    orderLng: order.lng,
    distanceKm: haversineKm,
  });
  if (!proof.ok) return { ok: false, error: proof.error };

  return { ok: true, ctx: { tenantId, orderId, riderId, order, lat: proof.lat, lng: proof.lng } };
}

type UnreachableRpcRow = {
  status?: string | null;
  report_id?: string | null;
  report_kind?: string | null;
  first_call_at?: string | null;
  reported_at?: string | null;
  retry_call_at?: string | null;
  cancel_due_at?: string | null;
};

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T) ?? null;
  return (data as T) ?? null;
}

/** Records the audited call tap at the delivery pin. */
export async function recordCustomerCall(
  sessionToken: string,
  orderId: string,
  riderId: string,
  opts: { retry?: boolean } = {},
) {
  const loaded = await loadUnreachableContext(sessionToken, orderId, riderId);
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { ctx } = loaded;

  const { data, error } = await tenantDb(ctx.tenantId).rpc('record_customer_call', {
    p_order_id: orderId,
    p_rider_id: riderId,
    p_lat: ctx.lat,
    p_lng: ctx.lng,
    p_is_retry: opts.retry === true,
  });
  if (error) {
    logger.error('[recordCustomerCall] RPC failed:', error);
    return { success: false, error: 'Could not record the call. Please try again.' };
  }

  const row = firstRow<UnreachableRpcRow>(data);
  if (!row || !row.status || row.status === 'not_found') {
    return { success: false, error: 'Order not found' };
  }
  if (row.status === 'no_report') {
    return { success: false, error: 'Open the unreachable report first' };
  }

  return {
    success: true,
    data: {
      reportId: row.report_id ?? null,
      firstCallAt: row.first_call_at ?? null,
      retryCallAt: row.retry_call_at ?? null,
      cancelDueAt: row.cancel_due_at ?? null,
    },
  };
}

/** Opens the unreachable or refused report (separate from the call tap). */
export async function reportCustomerUnreachable(
  sessionToken: string,
  orderId: string,
  riderId: string,
  kind: 'unreachable' | 'refused',
) {
  if (!isUnreachableReportKind(kind)) {
    return { success: false, error: 'Invalid report kind' };
  }
  const loaded = await loadUnreachableContext(sessionToken, orderId, riderId);
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { ctx } = loaded;

  const { data, error } = await tenantDb(ctx.tenantId).rpc('open_unreachable_report', {
    p_order_id: orderId,
    p_rider_id: riderId,
    p_kind: kind,
    p_lat: ctx.lat,
    p_lng: ctx.lng,
  });
  if (error) {
    logger.error('[reportCustomerUnreachable] RPC failed:', error);
    return { success: false, error: 'Could not open the report. Please try again.' };
  }

  const row = firstRow<UnreachableRpcRow>(data);
  if (!row || !row.status) {
    return { success: false, error: 'Could not open the report. Please try again.' };
  }
  if (row.status === 'not_found') return { success: false, error: 'Order not found' };
  if (row.status === 'invalid_kind') return { success: false, error: 'Invalid report kind' };
  if (row.status === 'no_call') {
    return { success: false, error: 'Record a call attempt first.' };
  }
  // `already_open` is retry-safe: the same report is returned without a write.
  if (row.status !== 'ok' && row.status !== 'already_open') {
    return { success: false, error: 'Could not open the report. Please try again.' };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin');
  return {
    success: true,
    data: {
      reportId: row.report_id ?? null,
      reportKind: row.report_kind ?? kind,
      firstCallAt: row.first_call_at ?? null,
      reportedAt: row.reported_at ?? null,
      cancelDueAt: row.cancel_due_at ?? null,
    },
  };
}

/** Aborts the protocol when the customer calls back. */
export async function markCustomerReachedByRider(
  sessionToken: string,
  orderId: string,
  riderId: string,
) {
  const loaded = await loadUnreachableContext(sessionToken, orderId, riderId);
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { ctx } = loaded;

  const { data, error } = await tenantDb(ctx.tenantId).rpc('mark_customer_reached', {
    p_order_id: orderId,
    p_rider_id: riderId,
    p_actor: 'rider',
  });
  if (error) {
    logger.error('[markCustomerReachedByRider] RPC failed:', error);
    return { success: false, error: 'Could not mark the customer reached. Please try again.' };
  }

  const row = firstRow<UnreachableRpcRow>(data);
  if (!row || row.status === 'not_found') return { success: false, error: 'Order not found' };
  if (row.status === 'no_report') return { success: false, error: 'No open report' };
  if (row.status !== 'ok') {
    return { success: false, error: 'Could not mark the customer reached.' };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin');
  return { success: true, data: { reportId: row.report_id ?? null } };
}

/**
 * After stop 2 is delivered, retry stop 1. Reached delivers normally; still
 * unreachable finalizes the cancellation immediately (no second wait).
 */
export async function recordUnreachableRetry(
  sessionToken: string,
  orderId: string,
  riderId: string,
  reached: boolean,
) {
  const loaded = await loadUnreachableContext(sessionToken, orderId, riderId);
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { ctx } = loaded;

  const { data, error } = await tenantDb(ctx.tenantId).rpc('record_unreachable_retry', {
    p_order_id: orderId,
    p_rider_id: riderId,
    p_reached: reached,
    p_lat: ctx.lat,
    p_lng: ctx.lng,
    p_actor: 'rider',
  });
  if (error) {
    logger.error('[recordUnreachableRetry] RPC failed:', error);
    return { success: false, error: 'Could not record the retry. Please try again.' };
  }

  const row = firstRow<UnreachableRpcRow>(data);
  if (!row || !row.status) {
    return { success: false, error: 'Could not record the retry. Please try again.' };
  }
  if (row.status === 'not_found') return { success: false, error: 'Order not found' };
  if (row.status === 'stop2_not_delivered') {
    return { success: false, error: 'Deliver stop 2 before retrying stop 1' };
  }
  if (row.status === 'no_report') return { success: false, error: 'No open report' };
  if (row.status === 'reached') {
    revalidatePath('/admin/orders');
    return { success: true, data: { outcome: 'reached' as const } };
  }
  if (row.status !== 'unreachable') {
    return { success: false, error: 'Could not record the retry. Please try again.' };
  }

  const resolved = await resolveCustomerUnreachable({
    tenantId: ctx.tenantId,
    orderId,
    riderId,
    actor: 'rider',
    resolution: 'cancelled',
    reportKind: normalizeReportKind(row.report_kind ?? 'unreachable'),
    note: 'customer_unreachable',
    requireReport: true,
  });
  if (!resolved.success) {
    return {
      success: false,
      error:
        resolved.outcome === 'stale'
          ? 'Order is no longer out for delivery'
          : resolved.error ?? 'Could not finalize the unreachable cancellation',
    };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true, data: { outcome: 'cancelled' as const, ...resolved.data } };
}

/** Completes a prepaid delivery at the pin without the customer code. */
export async function deliverLeaveAtDoor(
  sessionToken: string,
  orderId: string,
  riderId: string,
) {
  const loaded = await loadUnreachableContext(sessionToken, orderId, riderId);
  if (!loaded.ok) return { success: false, error: loaded.error };
  const { ctx } = loaded;

  const [settingsRes, reportRes] = await Promise.all([
    tenantDb(ctx.tenantId)
      .select('restaurant_settings_v2', 'leave_at_door_enabled')
      .maybeSingle(),
    tenantDb(ctx.tenantId)
      .select(
        'order_unreachable_reports',
        'id, leave_at_door_authorized_at',
      )
      .eq('order_id', orderId)
      .eq('status', 'open')
      .maybeSingle(),
  ]);
  const tenantEnabled = Boolean(
    (settingsRes.data as { leave_at_door_enabled?: boolean | null } | null)
      ?.leave_at_door_enabled,
  );
  const ownerAuthorized = Boolean(
    (reportRes.data as { leave_at_door_authorized_at?: string | null } | null)
      ?.leave_at_door_authorized_at,
  );

  const allowed = canUseLeaveAtDoor({
    tenantEnabled,
    ownerAuthorized,
    paymentMethod: ctx.order.payment_method,
    orderStatus: ctx.order.order_status,
  });
  if (!allowed.allowed) {
    return { success: false, error: allowed.error ?? 'Leave at door is not available.' };
  }

  const { error } = await tenantDb(ctx.tenantId).rpc('deliver_order_leave_at_door', {
    p_order_id: orderId,
    p_rider_id: riderId,
    p_lat: ctx.lat,
    p_lng: ctx.lng,
  });

  if (error) {
    logger.error('[deliverLeaveAtDoor] RPC failed:', error);
    if (error.message === 'Leave at door is prepaid only') {
      return { success: false, error: 'Leave at door is prepaid only.' };
    }
    if (error.message === 'Leave at door is not available') {
      return { success: false, error: 'Leave at door is not enabled for this restaurant.' };
    }
    if (error.message === 'Batch: deliver stop 1 first') {
      return { success: false, error: 'Batch: deliver stop 1 first' };
    }
    if (error.message === 'Delivery pay unavailable') {
      return {
        success: false,
        error: 'Delivery pay unavailable — ask the owner to re-dispatch this order',
      };
    }
    return {
      success: false,
      error: 'Leave at door not recorded — order state or proof changed. Refresh and try again.',
    };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true };
}

export async function updateLocation(sessionToken: string, riderId: string, lat: number, lng: number) {
  if (!isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider ID' };
  }
  if (!isValidLatLng(lat, lng)) {
    return { success: false, error: 'Invalid coordinates' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  const limitResult = rateLimit(`rider_location_${riderId}`, 12);
  if (!limitResult.allowed) {
    return { success: false, error: 'Location updates are throttled. Max 12 updates per minute.' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;

  // S2-11: location is written for the rider's active tenant only.
  const membership = riderCheck.membership;
  if (!membership) {
    return { success: false, error: 'No active restaurant membership' };
  }

  const writeResult = await recordRiderLocation(riderId, lat, lng, membership.restaurantId);
  if (!writeResult.success) {
    return { success: false, error: writeResult.error || 'Location write failed' };
  }

  return { success: true };
}

export async function setRiderOnline(sessionToken: string, riderId: string, isOnline: boolean) {
  if (!isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider ID' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;

  const { error } = await supabaseAdmin
    .from('riders')
    .update({ is_online: isOnline })
    .eq('id', riderId);

  if (error) {
    logger.error('Failed to update rider online status:', error);
    return { success: false, error: error.message };
  }
  return { success: true };
}

export async function getRiderStats(riderId: string, sessionToken?: string) {
  if (!isValidUUID(riderId) || !sessionToken) {
    return {
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0,
      todayDistanceKm: 0, weekDeliveries: 0, weekEarnings: 0,
    };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return {
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0,
      todayDistanceKm: 0, weekDeliveries: 0, weekEarnings: 0,
    };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) {
    return {
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0,
      todayDistanceKm: 0, weekDeliveries: 0, weekEarnings: 0,
    };
  }

  const tenantId = riderCheck.membership?.restaurantId;
  if (!tenantId) {
    return {
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0,
      todayDistanceKm: 0, weekDeliveries: 0, weekEarnings: 0,
    };
  }

  try {
    return await computeRiderStats(riderId, tenantId);
  } catch (err) {
    logger.error('[RiderActions] getRiderStats fallback:', err);
    return {
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0,
      todayDistanceKm: 0, weekDeliveries: 0, weekEarnings: 0,
    };
  }
}

/** Post-auth stats computation (extracted so getRiderDashboardData can reuse it). */
async function computeRiderStats(riderId: string, tenantId: string) {
  const { data: rider, error: riderError } = await supabaseAdmin
    .from('riders')
    .select('total_deliveries, total_earnings')
    .eq('id', riderId)
    .single();

  if (riderError) {
    throw new Error(`rider stats: riders read failed: ${riderError.message}`);
  }

  // IST midnight boundary
  const now = new Date();
  const indiaTime = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = indiaTime.getUTCFullYear();
  const mm = String(indiaTime.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(indiaTime.getUTCDate()).padStart(2, '0');
  const todayIso = new Date(`${yyyy}-${mm}-${dd}T00:00:00+05:30`).toISOString();
  const todayStartMs = new Date(todayIso).getTime();

  const { weekStart } = getCurrentWeekRange();
  const weekStartIso = new Date(`${weekStart}T00:00:00+05:30`).toISOString();

  // One read for the current week; today is a subset of the same rows.
  // Replaces the previous count + aggregate pair (2 reads → 1).
  const { data: weekOrders, error: weekError } = await supabaseAdmin
    .from('orders')
    .select('rider_earning, distance_km, delivered_at')
    .is('deleted_at', null)
    .eq('rider_id', riderId)
    .eq('restaurant_id', tenantId)
    .eq('order_status', 'delivered')
    .gte('delivered_at', weekStartIso);

  if (weekError) {
    throw new Error(`rider stats: week orders read failed: ${weekError.message}`);
  }

  const weekRows = weekOrders || [];
  const needsPayoutFallback = weekRows.some(
    (o) => o.rider_earning == null && o.distance_km != null,
  );
  const payoutConfig = needsPayoutFallback ? await getRiderPayoutConfig() : null;

  let todayDeliveries = 0;
  let todayEarnings = 0;
  let todayDistance = 0;
  let weekDeliveries = 0;
  let weekEarnings = 0;

  for (const o of weekRows) {
    const earning =
      o.rider_earning ??
      (o.distance_km != null && payoutConfig
        ? calculateRiderPayout(o.distance_km, payoutConfig)
        : 0);

    weekDeliveries += 1;
    weekEarnings += earning;

    if (o.delivered_at && new Date(o.delivered_at).getTime() >= todayStartMs) {
      todayDeliveries += 1;
      todayEarnings += earning;
      todayDistance += o.distance_km || 0;
    }
  }

  return {
    totalDeliveries: rider?.total_deliveries || 0,
    totalEarnings: rider?.total_earnings || 0,
    todayDeliveries,
    todayEarnings,
    todayDistanceKm: Math.round(todayDistance * 10) / 10,
    weekDeliveries,
    weekEarnings,
  };
}

const RIDER_ACTIVE_ORDER_COLUMNS =
  'id, friendly_id, order_status, customer_name, customer_phone, delivery_address, distance_km, rider_earning, lat, lng, manual_dispatch, batch_id, batch_index, rider_accepted_at, rider_id, delivery_code_required, payment_method';

const RIDER_ACTIVE_ORDER_KEYS = [
  'id',
  'friendly_id',
  'order_status',
  'customer_name',
  'customer_phone',
  'delivery_address',
  'distance_km',
  'rider_earning',
  'lat',
  'lng',
  'manual_dispatch',
  'batch_id',
  'batch_index',
  'rider_accepted_at',
  'rider_id',
  'delivery_code_required',
  'payment_method',
  'unreachable_report',
  'leave_at_door_enabled',
] as const;

function sanitizeRiderActiveOrder(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of RIDER_ACTIVE_ORDER_KEYS) {
    if (key in row && row[key] !== undefined) {
      out[key] = row[key];
    }
  }
  return out;
}

async function fetchActiveOrders(riderId: string, tenantId: string): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabaseAdmin
    .from('orders')
    .select(RIDER_ACTIVE_ORDER_COLUMNS)
    .eq('rider_id', riderId)
    .eq('restaurant_id', tenantId)
    .not('order_status', 'in', '("delivered","cancelled")')
    .order('rider_accepted_at', { ascending: true })
    .limit(2);

  if (error) {
    logger.error('Failed to fetch rider active orders:', error);
    throw new Error(`rider active orders read failed: ${error.message}`);
  }

  const rows = ((data || []) as unknown as Record<string, unknown>[]).map(
    sanitizeRiderActiveOrder,
  );

  // S3: one round trip carries the open report state and the tenant
  // leave-at-door flag so the dashboard can render the countdown and the
  // allowed actions without a second call.
  let leaveAtDoorEnabled = false;
  let reportsByOrder = new Map<string, Record<string, unknown>>();
  try {
    const [settingsRes, reportsRes] = await Promise.all([
      tenantDb(tenantId)
        .select('restaurant_settings_v2', 'leave_at_door_enabled')
        .maybeSingle(),
      rows.length > 0
        ? tenantDb(tenantId)
            .select(
              'order_unreachable_reports',
              'id, order_id, report_kind, status, first_call_at, reported_at, retry_call_at, cancel_due_at, leave_at_door_authorized_at',
            )
            .in('order_id', rows.map((r) => r.id as string))
            .eq('status', 'open')
        : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    ]);
    leaveAtDoorEnabled = Boolean(
      (settingsRes.data as { leave_at_door_enabled?: boolean | null } | null)
        ?.leave_at_door_enabled,
    );
    reportsByOrder = new Map(
      ((reportsRes.data ?? []) as unknown as Record<string, unknown>[]).map((row) => [
        String(row.order_id),
        row,
      ]),
    );
  } catch (err) {
    logger.warn('[RiderActions] unreachable report enrichment failed:', err);
  }

  return rows.map((row) => ({
    ...row,
    leave_at_door_enabled: leaveAtDoorEnabled,
    unreachable_report: reportsByOrder.get(String(row.id)) ?? null,
  }));
}

export async function getRiderActiveOrders(riderId: string, sessionToken?: string): Promise<{ data: Record<string, unknown>[]; authExpired?: boolean }> {
  if (!isValidUUID(riderId) || !sessionToken) return { data: [], authExpired: false };

  const session = await verifyRiderToken(sessionToken);
  if (session.unavailable) {
    return { data: [], authExpired: false };
  }
  if (!session.success || session.session?.id !== riderId) {
    return { data: [], authExpired: true };
  }

  // BUG-011: every rider-authenticated read enforces is_active (deactivated
  // riders must not read operational data).
  const active = await verifyRiderExists(riderId, sessionToken);
  if (!active.success) return { data: [], authExpired: true };

  const tenantId = active.membership?.restaurantId;
  if (!tenantId) return { data: [], authExpired: false };

  try {
    return { data: await fetchActiveOrders(riderId, tenantId) };
  } catch (err) {
    logger.error('[RiderActions] getRiderActiveOrders fallback:', err);
    return { data: [] };
  }
}

/**
 * One round trip for the dashboard 10s poll: single token verify
 * (verifyRiderToken already enforces token_version + is_active) then the
 * data reads in parallel. Every read is capped so a stalled connection can
 * not block the rider action queue.
 *
 * A timed-out section is omitted from the response. The client keeps its
 * last rendered value instead of clearing a live order card.
 */
export async function getRiderDashboardData(sessionToken: string, riderId: string): Promise<{
  success: boolean;
  stats?: Awaited<ReturnType<typeof computeRiderStats>>;
  activeOrders?: Record<string, unknown>[];
  pendingReturns?: { returnId: string; orderId: string; createdAt: string | null }[];
  penaltyNotice?: { count: number; total: number } | null;
  authExpired?: boolean;
  error?: string;
}> {
  if (!isValidUUID(riderId) || !sessionToken) {
    return { success: false, authExpired: true };
  }

  let session: Awaited<ReturnType<typeof verifyRiderToken>>;
  try {
    session = await withTimeout(
      verifyRiderToken(sessionToken),
      RIDER_DB_TIMEOUT_MS,
      'rider token verify',
    );
  } catch (err) {
    logger.error('[RiderActions] dashboard token verification failed or timed out', err);
    return { success: false, authExpired: false, error: 'Dashboard refresh timed out' };
  }

  if (session.unavailable) {
    return { success: false, authExpired: false, error: 'Dashboard refresh temporarily unavailable' };
  }

  if (!session.success || session.session?.id !== riderId) {
    return { success: false, authExpired: true };
  }

  // S2-11: dashboard stats/orders are scoped to the rider's active tenant so a
  // switch can never count the previous restaurant's deliveries.
  const tenantId = await riderActiveTenantId(riderId);
  if (!tenantId) {
    return {
      success: true,
      authExpired: false,
      stats: {
        totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0,
        todayDistanceKm: 0, weekDeliveries: 0, weekEarnings: 0,
      },
      activeOrders: [],
      pendingReturns: [],
      penaltyNotice: null,
    };
  }

  const [statsResult, activeOrdersResult, pendingReturnsResult, weekReturnsResult] =
    await Promise.allSettled([
      withTimeout(computeRiderStats(riderId, tenantId), RIDER_DB_TIMEOUT_MS, 'rider stats'),
      withTimeout(fetchActiveOrders(riderId, tenantId), RIDER_DB_TIMEOUT_MS, 'rider active orders'),
      withTimeout(fetchPendingReturns(riderId), RIDER_DB_TIMEOUT_MS, 'rider pending returns'),
      withTimeout(
        fetchRiderWeekReturns(riderId, currentWeekStartIso()),
        RIDER_DB_TIMEOUT_MS,
        'rider week returns',
      ),
    ]);

  if (weekReturnsResult.status === 'rejected') {
    logger.error('[RiderActions] dashboard week returns timed out', weekReturnsResult.reason);
  } else if (weekReturnsResult.value.error) {
    logger.error('[RiderActions] dashboard week returns query failed', weekReturnsResult.value.error);
  }

  const weekReturnsOk =
    weekReturnsResult.status === 'fulfilled' && !weekReturnsResult.value.error;
  const returnRows = weekReturnsOk ? weekReturnsResult.value.rows : [];
  const penalized = returnRows.filter((r) => Number(r.penalty_amount ?? 0) > 0);

  return {
    success: true,
    authExpired: false,
    stats: statsResult.status === 'fulfilled' ? statsResult.value : undefined,
    activeOrders:
      activeOrdersResult.status === 'fulfilled' ? activeOrdersResult.value : undefined,
    pendingReturns:
      pendingReturnsResult.status === 'fulfilled' ? pendingReturnsResult.value : undefined,
    penaltyNotice: weekReturnsOk
      ? penalized.length > 0
        ? {
            count: penalized.length,
            total: penalized.reduce((sum, r) => sum + Number(r.penalty_amount ?? 0), 0),
          }
        : null
      : undefined,
  };
}

export async function getRiderActiveOrder(riderId: string, sessionToken?: string) {
  if (!isValidUUID(riderId) || !sessionToken) return null;

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) return null;

  // BUG-011: every rider-authenticated read enforces is_active.
  const active = await verifyRiderExists(riderId, sessionToken);
  if (!active.success) return null;

  const tenantId = active.membership?.restaurantId;
  if (!tenantId) return null;

  const { data } = await supabaseAdmin
    .from('orders')
    .select(RIDER_ACTIVE_ORDER_COLUMNS)
    .eq('rider_id', riderId)
    .eq('restaurant_id', tenantId)
    .not('order_status', 'in', '("delivered","cancelled")')
    .limit(2);
  // If batch mode is removed or frontend expects a single active order,
  // return the first one. For multiple active orders, frontend must be updated.
  return data && data.length > 0
    ? sanitizeRiderActiveOrder(data[0] as unknown as Record<string, unknown>)
    : null;
}

export async function getOffersForRider(
  sessionToken: string
): Promise<{ success: boolean; data?: OrderRecord[]; error?: string }> {
  try {
    const session = await verifyRiderToken(sessionToken);
    if (!session.success || !session.session?.id) {
      return { success: false, error: 'Invalid session' };
    }
    const riderId = session.session.id;

    const { data: riderRow, error: riderErr } = await (supabaseAdmin as unknown as {
      from: (t: string) => {
        select: (cols: string) => { eq: (c: string, v: string) => { single: () => Promise<{ data: {
          is_online?: boolean | null;
          order_returns?: { status?: string | null; restaurant_id?: string | null }[] | null;
          rider_memberships?: { id?: unknown; restaurant_id?: unknown; status?: unknown }[] | null;
        } | null; error: unknown }> } };
      };
    })
      .from('riders')
      .select('is_online, order_returns(id, status, restaurant_id), rider_memberships(id, restaurant_id, status)')
      .eq('id', riderId)
      .single();

    if (riderErr || !riderRow) {
      logger.error('getOffersForRider rider fetch failed:', riderErr);
      return { success: false, error: 'Invalid session' };
    }

    if (riderRow.is_online === false) {
      return { success: true, data: [] };
    }

    // S2-03: offers are scoped to the rider's active membership tenant. No
    // membership means no safe tenant, so the feed is empty.
    const membership = pickActiveRiderMembership(riderRow.rider_memberships);
    if (!membership) {
      return { success: true, data: [] };
    }
    const tenantId = membership.restaurantId;

    // S2-07: no new offers while this tenant's food-return handback is pending.
    if (riderHasPendingReturnAtTenant(riderRow, tenantId)) {
      return { success: true, data: [] };
    }

    // Solo accept: while the rider holds an order they get no new offers.
    // Only an owner-combined second order may be attached.
    const { data: activeOrders, error: activeErr } = await supabaseAdmin
      .from('orders')
      .select('id')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantId)
      .not('order_status', 'in', '("delivered","cancelled")')
      .limit(1);

    if (activeErr) {
      logger.error('getOffersForRider active orders failed:', activeErr);
      return { success: false, error: activeErr.message };
    }

    if ((activeOrders?.length ?? 0) > 0) {
      return { success: true, data: [] };
    }

    const { data: candidatesRaw, error: candErr } = await supabaseAdmin
      .from('orders')
      .select('id, lat, lng, distance_km, duration_seconds, prep_deadline, order_status, created_at, rapido_booked_at')
      .eq('restaurant_id', tenantId)
      .is('rider_id', null)
      .is('rapido_booked_at', null)
      .in('order_status', ['preparing', 'ready'])
      .order('created_at', { ascending: true });

    if (candErr) {
      logger.error('getOffersForRider candidate fetch failed:', candErr);
      return { success: false, error: candErr.message };
    }

    const projectOfferForRider = (order: Record<string, unknown>) => {
      const proj: Record<string, unknown> = {
        id: order.id,
        order_status: order.order_status,
        rider_id: null,
        lat: order.lat ?? null,
        lng: order.lng ?? null,
        created_at: order.created_at ?? '',
        prep_deadline: order.prep_deadline ?? null,
      };
      if (order.distance_km !== undefined) proj.distance_km = order.distance_km;
      if (order.duration_seconds !== undefined) proj.duration_seconds = order.duration_seconds;
      if (order.pickup_area !== undefined) proj.pickup_area = order.pickup_area;
      return proj;
    };

    let candidates = ((candidatesRaw as unknown as OrderRecord[]) || []).filter(o => !isOrderStale(o as unknown as { prep_deadline?: string | null; created_at?: string | null }));
    candidates = candidates.filter(o => (o as unknown as { lat: number | null; lng: number | null }).lat != null && (o as unknown as { lat: number | null; lng: number | null }).lng != null);
    candidates = candidates.filter(o => (o as unknown as { rapido_booked_at?: string | null }).rapido_booked_at == null);

    // tenantDb adds the restaurant_id predicate; the rider id narrows it to
    // this rider's own rejections at the active tenant.
    const { data: rejections } = await tenantDb(tenantId)
      .select('rider_offer_rejections', 'order_id, rejected_at')
      .eq('rider_id', riderId);

    if (rejections && Array.isArray(rejections) && rejections.length > 0) {
      const nowMs = Date.now();
      const cooldownMs = OFFER_REJECT_COOLDOWN_SECONDS * 1000;
      const rejectedSet = new Set<string>();
      for (const r of rejections as unknown as { order_id: string; rejected_at: string }[]) {
        const ts = new Date(r.rejected_at).getTime();
        if (!Number.isNaN(ts) && nowMs - ts < cooldownMs) {
          rejectedSet.add(r.order_id);
        }
      }
      if (rejectedSet.size > 0) {
        candidates = candidates.filter(c => !rejectedSet.has(c.id));
      }
    }

    return {
      success: true,
      data: candidates.map((c) =>
        projectOfferForRider(c as unknown as Record<string, unknown>)
      ) as unknown as OrderRecord[],
    };
  } catch (err) {
    logger.error('getOffersForRider unexpected error:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Failed to fetch offers' };
  }
}

export async function getUnassignedOrders(sessionToken: string) {
  const res = await getOffersForRider(sessionToken);
  if (!res.success || !res.data) return [];
  return res.data;
}

export async function rejectOffer(sessionToken: string, orderId: string): Promise<{ success: boolean; error?: string }> {
  try {
    const session = await verifyRiderToken(sessionToken);
    if (!session.success || !session.session?.id) {
      return { success: false, error: 'Invalid session' };
    }
    if (!isValidUUID(orderId)) {
      return { success: false, error: 'Invalid order ID' };
    }
    const riderId = session.session.id;

    // S2-11: a rejection row carries the rider's active tenant, and the order
    // must belong to that tenant. No membership means no tenant to record.
    const tenantId = await riderActiveTenantId(riderId);
    if (!tenantId) {
      return { success: false, error: 'No active restaurant membership' };
    }

    const { data: order } = await tenantDb(tenantId).selectById('orders', orderId, 'id');
    if (!order) {
      return { success: false, error: 'Order not found' };
    }

    const nowIso = new Date().toISOString();
    const { error: upsertError } = await tenantDb(tenantId).upsert(
      'rider_offer_rejections',
      { rider_id: riderId, order_id: orderId, rejected_at: nowIso },
      'rider_id,order_id',
    );

    if (upsertError) {
      return { success: false, error: upsertError.message };
    }

    try {
      // Global retention sweep: cooldown rows are only bookkeeping, and a
      // tenant-scoped delete would leave inactive tenants' rows forever.
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { error: purgeError } = await supabaseAdmin.rpc('purge_rider_offer_rejections', {
        p_cutoff: cutoff,
      });
      if (purgeError) logger.warn('purge_rider_offer_rejections failed:', purgeError.message);
    } catch {
      // best-effort
    }

    return { success: true };
  } catch (err) {
    logger.error('rejectOffer unexpected error:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Failed to reject offer' };
  }
}

export interface EarningsBucket {
  deliveredEarnings: number;
  cancelledEarnings: number;
  otherEarnings: number;
  penaltyTotal: number;
  netTotal: number;
  deliveries: number;
}

export interface EarningsDay extends EarningsBucket {
  date: string;
}

export interface EarningsWeek extends EarningsBucket {
  startDate: string;
  endDate: string;
  label: string;
}

export interface PenaltyItem {
  id: string;
  orderId: string;
  reference: string | null;
  at: string;
  amount: number;
  reason: string | null;
}

export interface ActivityOrder {
  orderId: string;
  reference: string | null;
  at: string;
  amount: number;
}

export interface RiderEarningsSettlement {
  settledAmount: number;
  settledAt: string | null;
  notes: string | null;
}

export interface RiderEarningsSummary {
  weekDays: EarningsDay[];
  monthWeeks: EarningsWeek[];
  penalties: PenaltyItem[];
  recentOrders: ActivityOrder[];
  settlement: RiderEarningsSettlement | null;
}

export type RiderEarningsResponse =
  | { success: true; data: RiderEarningsSummary }
  | { success: false; error: string };

interface RiderDeliveredRow {
  id: string;
  friendly_id: string | null;
  rider_earning: number | null;
  distance_km: number | null;
  delivered_at: string | null;
}

interface RiderCancelledRow {
  id: string;
  rider_earning: number | null;
  updated_at: string;
  cancellation_stage: number | null;
  utf_at: string | null;
}

interface RiderReturnRow {
  id: string;
  order_id: string;
  status: string;
  penalty_amount: number | null;
  penalty_reason: string | null;
  confirmed_at: string | null;
  orders: { friendly_id: string | null } | { friendly_id: string | null }[] | null;
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function istDateKey(iso: string): string {
  return new Date(new Date(iso).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function eachDate(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  const cursor = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  while (cursor <= end) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

function emptyEarningsBucket(): EarningsBucket {
  return {
    deliveredEarnings: 0,
    cancelledEarnings: 0,
    otherEarnings: 0,
    penaltyTotal: 0,
    netTotal: 0,
    deliveries: 0,
  };
}

function addBuckets(target: EarningsBucket, source: EarningsBucket): void {
  target.deliveredEarnings += source.deliveredEarnings;
  target.cancelledEarnings += source.cancelledEarnings;
  target.otherEarnings += source.otherEarnings;
  target.penaltyTotal += source.penaltyTotal;
  target.netTotal += source.netTotal;
  target.deliveries += source.deliveries;
}

interface EarningsDayRows {
  delivered: RiderDeliveredRow[];
  cancelled: RiderCancelledRow[];
  returns: RiderReturnRow[];
}

function bucketForDay(rows: EarningsDayRows, payoutConfig: RiderPayoutConfig): EarningsBucket {
  const breakdown = computeSettlementBreakdown(
    rows.delivered,
    rows.cancelled,
    rows.returns,
    payoutConfig,
  );
  return {
    deliveredEarnings: breakdown.deliveredEarnings,
    cancelledEarnings: breakdown.cancelledLegEarnings,
    // Return legs are never paid (ADR-0003/0005); penalties are the only
    // return-related line and they are deducted below.
    otherEarnings: 0,
    penaltyTotal: breakdown.penaltyTotal,
    netTotal: breakdown.netTotal,
    deliveries: rows.delivered.length,
  };
}

interface ReturnsReadResult {
  rows: RiderReturnRow[];
  error: { message: string } | null;
}

async function fetchRiderReturns(
  riderId: string,
  windowStartIso: string,
  tenantId: string,
): Promise<ReturnsReadResult> {
  const { data, error } = await tenantDb(tenantId)
    .select('order_returns', 'id, order_id, status, penalty_amount, penalty_reason, confirmed_at, orders(friendly_id)')
    .eq('rider_id', riderId)
    .in('status', ['returned', 'force_closed'])
    .gte('confirmed_at', windowStartIso)
    .order('confirmed_at', { ascending: false });

  if (error) return { rows: [], error };
  return { rows: (data ?? []) as unknown as RiderReturnRow[], error: null };
}

function joinedFriendlyId(joined: RiderReturnRow['orders']): string | null {
  if (Array.isArray(joined)) return joined[0]?.friendly_id ?? null;
  return joined?.friendly_id ?? null;
}

/** Monday 00:00 IST of the current week, as an ISO instant. */
function currentWeekStartIso(): string {
  const { weekStart } = getCurrentWeekRange();
  return new Date(`${weekStart}T00:00:00+05:30`).toISOString();
}

async function fetchRiderWeekReturns(
  riderId: string,
  weekStartIso: string,
): Promise<ReturnsReadResult> {
  // Dashboard penalty notice. A rider's active membership is the tenant
  // boundary, so a penalty from a previous restaurant never appears here.
  const tenantId = await riderActiveTenantId(riderId);
  if (!tenantId) return { rows: [], error: null };
  return fetchRiderReturns(riderId, weekStartIso, tenantId);
}

export async function getRiderEarningHistory(
  riderId: string,
  sessionToken?: string,
): Promise<RiderEarningsResponse> {
  if (!isValidUUID(riderId) || !sessionToken) {
    return { success: false, error: 'Invalid rider session' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) {
    return { success: false, error: riderCheck.error ?? 'Rider not found' };
  }

  // S2-09: earnings are tenant money. A slug request is authoritative; an
  // apex request uses the deployment bridge for a legacy single-tenant
  // deployment, then the rider's active membership. A rider can never see
  // another restaurant's settlement or order lines.
  let tenantId: string | null = null;
  try {
    const ctx = await resolveOrderTenant();
    if (ctx?.source === 'path') {
      tenantId = ctx.tenantId;
    } else {
      tenantId = riderCheck.membership?.restaurantId ?? ctx?.tenantId ?? null;
    }
  } catch (err) {
    logger.error('getRiderEarningHistory: tenant resolution failed', err);
    return { success: false, error: 'Unknown restaurant' };
  }

  const { weekStart, weekEnd } = getCurrentWeekRange();
  const { monthStart, monthEnd } = getCurrentMonthRange();
  const windowStartDate = weekStart < monthStart ? weekStart : monthStart;
  const windowStartIso = new Date(`${windowStartDate}T00:00:00+05:30`).toISOString();
  const nowIso = new Date().toISOString();

  const db = tenantId ? tenantDb(tenantId) : null;
  let deliveredRes: { data: unknown; error: unknown };
  let returnsRes: ReturnsReadResult;
  let cancelledRes: { data: unknown; error: unknown };
  let settlementRes: { data: unknown; error: unknown };

  if (db && tenantId) {
    [deliveredRes, returnsRes, cancelledRes, settlementRes] = await Promise.all([
      db
        .select('orders', 'id, friendly_id, rider_earning, distance_km, delivered_at')
        .is('deleted_at', null)
        .eq('rider_id', riderId)
        .eq('order_status', 'delivered')
        .gte('delivered_at', windowStartIso)
        .order('delivered_at', { ascending: false }),
      fetchRiderReturns(riderId, windowStartIso, tenantId),
      db
        .select('orders', 'id, rider_earning, updated_at, cancellation_stage, utf_at')
        .is('deleted_at', null)
        .eq('rider_id', riderId)
        .eq('order_status', 'cancelled')
        .not('cancellation_stage', 'is', null)
        .gte('updated_at', windowStartIso)
        .lte('updated_at', nowIso),
      db
        .select('rider_settlements', 'total_amount, settled_at, notes')
        .eq('rider_id', riderId)
        .eq('week_start', weekStart)
        .maybeSingle(),
    ]);
  } else {
    // No tenant can own this rider's money (apex with no deployment bridge and
    // no membership): show an empty history rather than cross-tenant data.
    deliveredRes = { data: [], error: null };
    returnsRes = { rows: [], error: null };
    cancelledRes = { data: [], error: null };
    settlementRes = { data: null, error: null };
  }

  if (deliveredRes.error) {
    logger.error('getRiderEarningHistory: delivered read failed', deliveredRes.error);
    return { success: false, error: 'Could not load earnings' };
  }
  if (returnsRes.error) {
    logger.error('getRiderEarningHistory: returns read failed', returnsRes.error);
    return { success: false, error: 'Could not load earnings' };
  }
  if (cancelledRes.error) {
    logger.error('getRiderEarningHistory: cancelled read failed', cancelledRes.error);
    return { success: false, error: 'Could not load earnings' };
  }
  if (settlementRes.error) {
    logger.error('getRiderEarningHistory: settlement read failed', settlementRes.error);
    return { success: false, error: 'Could not load earnings' };
  }

  const delivered = (deliveredRes.data ?? []) as unknown as RiderDeliveredRow[];
  const cancelled = (cancelledRes.data ?? []) as unknown as RiderCancelledRow[];
  const returns = returnsRes.rows;
  const settlementRow = settlementRes.data as {
    total_amount: number | null;
    settled_at: string | null;
    notes: string | null;
  } | null;

  const payoutConfig = await getRiderPayoutConfig();

  const deliveredByDate = new Map<string, RiderDeliveredRow[]>();
  for (const row of delivered) {
    if (!row.delivered_at) continue;
    const key = istDateKey(row.delivered_at);
    const list = deliveredByDate.get(key);
    if (list) list.push(row);
    else deliveredByDate.set(key, [row]);
  }

  const cancelledByDate = new Map<string, RiderCancelledRow[]>();
  for (const row of cancelled) {
    const key = istDateKey(row.updated_at);
    const list = cancelledByDate.get(key);
    if (list) list.push(row);
    else cancelledByDate.set(key, [row]);
  }

  const returnsByDate = new Map<string, RiderReturnRow[]>();
  for (const row of returns) {
    if (!row.confirmed_at) continue;
    const key = istDateKey(row.confirmed_at);
    const list = returnsByDate.get(key);
    if (list) list.push(row);
    else returnsByDate.set(key, [row]);
  }

  const dayBuckets = new Map<string, EarningsBucket>();
  for (const date of eachDate(windowStartDate, monthEnd)) {
    dayBuckets.set(
      date,
      bucketForDay(
        {
          delivered: deliveredByDate.get(date) ?? [],
          cancelled: cancelledByDate.get(date) ?? [],
          returns: returnsByDate.get(date) ?? [],
        },
        payoutConfig,
      ),
    );
  }

  const weekDays: EarningsDay[] = eachDate(weekStart, weekEnd).map((date) => ({
    date,
    ...(dayBuckets.get(date) ?? emptyEarningsBucket()),
  }));

  const monthWeekMap = new Map<string, EarningsWeek>();
  for (const date of eachDate(monthStart, monthEnd)) {
    const day = new Date(`${date}T00:00:00Z`);
    const dayOfWeek = day.getUTCDay();
    const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const monday = new Date(day);
    monday.setUTCDate(day.getUTCDate() - mondayOffset);
    const weekKey = monday.toISOString().slice(0, 10);
    const bucket = dayBuckets.get(date) ?? emptyEarningsBucket();
    const existing = monthWeekMap.get(weekKey);

    if (existing) {
      existing.endDate = date;
      addBuckets(existing, bucket);
    } else {
      monthWeekMap.set(weekKey, {
        startDate: date,
        endDate: date,
        label: '',
        ...bucket,
      });
    }
  }

  const monthWeeks: EarningsWeek[] = Array.from(monthWeekMap.values())
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map((week, index) => ({ ...week, label: `W${index + 1}` }));

  const penalties: PenaltyItem[] = returns
    .filter((row) => row.confirmed_at != null && Number(row.penalty_amount ?? 0) > 0)
    .sort((a, b) => (b.confirmed_at ?? '').localeCompare(a.confirmed_at ?? ''))
    .slice(0, 50)
    .map((row) => ({
      id: row.id,
      orderId: row.order_id,
      reference: joinedFriendlyId(row.orders),
      at: row.confirmed_at as string,
      amount: Number(row.penalty_amount ?? 0),
      reason: row.penalty_reason,
    }));

  const recentOrders: ActivityOrder[] = delivered
    .filter((row) => row.delivered_at != null)
    .sort((a, b) => (b.delivered_at ?? '').localeCompare(a.delivered_at ?? ''))
    .slice(0, 20)
    .map((row) => ({
      orderId: row.id,
      reference: row.friendly_id,
      at: row.delivered_at as string,
      amount:
        row.rider_earning ??
        (row.distance_km != null ? calculateRiderPayout(row.distance_km, payoutConfig) : 0),
    }));

  const settlement: RiderEarningsSettlement | null = settlementRow
    ? {
        settledAmount: Number(settlementRow.total_amount ?? 0),
        settledAt: settlementRow.settled_at,
        notes: settlementRow.notes,
      }
    : null;

  return {
    success: true,
    data: { weekDays, monthWeeks, penalties, recentOrders, settlement },
  };
}

export async function getRider24HHistory(sessionToken: string, riderId: string) {
  if (!isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider ID', data: [] };
  }

  try {
    return await withTimeout(
      loadRider24HHistory(sessionToken, riderId),
      RIDER_DB_TIMEOUT_MS,
      'rider 24h history',
    );
  } catch (err) {
    logger.error('[RiderActions] 24h history failed or timed out', err);
    return { success: false, error: 'History request timed out', data: [] };
  }
}

async function loadRider24HHistory(sessionToken: string, riderId: string) {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error, data: [] };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match', data: [] };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return { success: false, error: riderCheck.error, data: [] };

  const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await supabaseAdmin
    .from('orders')
    .select('id, friendly_id, customer_name, delivery_address, distance_km, rider_earning, delivered_at')
    .eq('rider_id', riderId)
    .eq('order_status', 'delivered')
    .gte('delivered_at', twentyFourHoursAgo)
    .order('delivered_at', { ascending: false })
    .limit(20);

  if (error) {
    return { success: false, error: error.message, data: [] };
  }

  return { success: true, data: data || [] };
}
