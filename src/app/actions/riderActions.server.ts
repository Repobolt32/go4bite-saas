'use server';

import bcrypt from 'bcryptjs';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { rateLimit } from '@/lib/rateLimit';
import { revalidatePath } from 'next/cache';
import { resolveBatchGate, estimateOnlyMatrixFetch, type GatePair } from '@/lib/batchMatrix';
import { cookies } from 'next/headers';
import { verifyRiderToken, verifyRiderSession, signRiderSession, refreshRiderToken as _refreshRiderToken, verifyAdminSession } from '@/lib/auth';
import { getTenantSlugFromHeaders, resolveTenantBySlug, resolveRiderTenantId } from '@/lib/tenant';

import { calculateRiderPayout } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { getRestoCoordinates, isValidUUID, isValidLatLng } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { estimateRoadRoute, estimateTripRoute, isDelayBatchable, prepRemainingMinutes, PROMISE_BUFFER_MIN, suggestStops, haversineKm } from '@/lib/batch';
import { isOrderStale } from '@/lib/orderStaleness';
import { recordRiderLocation } from '@/lib/riderLocationWrite';
import { ensureOrderRoutePolyline } from '@/lib/orderRoute';
import {
  generateOtpCode, otpExpiresAt, isLockedOut, isOtpExpired, lockoutUntil,
  otpMatches, isHashedPickupOtp, hashPickupOtp, pickupOtpMatches, encryptPickupOtp,
  decryptPickupOtp, PICKUP_OTP_MAX_ATTEMPTS,
} from '@/lib/pickupOtp';
import { issuePickupOtpForOrder } from '@/lib/otpIssuer';
import type { OrderRecord } from '@/types/orders';

const OFFER_REJECT_COOLDOWN_SECONDS = 300;

// VC-5.2: a delivery is only payable when the rider is physically at the
// delivery address (self-reported GPS is corroborated by the velocity cap in
// VC-5.3) and the pickup code was verified at handover.
const DELIVERY_ARRIVAL_TOLERANCE_KM = 0.2;


export async function verifyRiderExists(riderId: string, sessionToken?: string): Promise<{ success: boolean; error?: string }> {
  try {
    const adminAuth = await verifyAdminSession();
    if (!adminAuth.success) {
      const riderAuth = sessionToken ? await verifyRiderToken(sessionToken) : await verifyRiderSession();
      if (!riderAuth.success || !riderAuth.session || riderAuth.session.id !== riderId) {
        return { success: false, error: 'Unauthorized' };
      }
    }
  } catch {
    return { success: false, error: 'Unauthorized' };
  }

  if (!isValidUUID(riderId)) return { success: false, error: 'Invalid rider ID' };
  const { data, error } = await supabaseAdmin
    .from('riders')
    .select('id')
    .eq('id', riderId)
    .eq('is_active', true)
    .single();
  if (error || !data) return { success: false, error: 'Rider not found' };
  return { success: true };
}

/**
 * Part C: true when the rider row (fetched with an `order_returns(id, status)`
 * embed) carries a pending handback. Embedding keeps the gate to the single
 * rider fetch already made by the caller — no extra round trip per poll.
 */
function riderHasPendingReturn(rider: unknown): boolean {
  const returns = (rider as { order_returns?: { status?: string | null }[] | null } | null)?.order_returns;
  return Array.isArray(returns) && returns.some((r) => r?.status === 'pending');
}

/** Part C: pending return legs assigned to the rider (for the return UI). */
export async function getRiderPendingReturns(
  sessionToken: string
): Promise<{ returnId: string; orderId: string; createdAt: string | null }[]> {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session?.id) return [];
  return fetchPendingReturns(session.session.id);
}

/** Post-auth read of pending returns (extracted so the dashboard verifies once). */
async function fetchPendingReturns(
  riderId: string
): Promise<{ returnId: string; orderId: string; createdAt: string | null }[]> {
  const { data, error } = await supabaseAdmin
    .from('order_returns')
    .select('id, order_id, created_at')
    .eq('rider_id', riderId)
    .eq('status', 'pending');
  if (error || !data) return [];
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

interface RiderLoginMembership {
  id: string;
  restaurant_id: string;
  status: string;
  token_version: number;
}

interface RiderLoginRow {
  id: string;
  name: string | null;
  phone: string | null;
  password_hash: string | null;
  is_active: boolean | null;
  token_version: number | null;
  rider_memberships?: RiderLoginMembership[] | null;
}

export async function loginRider(phone: string, password: string) {
  try {
    const cleanPhone = phone.trim();
    const cleanPassword = password.trim();

    const limitResult = rateLimit(`rider_login_${cleanPhone}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many login attempts. Please try again in 1 minute.' };
    }

    const { data: rider, error } = await supabaseAdmin
      .from('riders')
      .select('*, rider_memberships(id, restaurant_id, status, token_version)')
      .eq('phone', cleanPhone)
      .single<RiderLoginRow>();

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

    // One active membership per rider is enforced by a partial unique index;
    // the login lookup is identity-scoped because no tenant is known yet.
    const activeMemberships = (rider.rider_memberships ?? []).filter(
      (membership) => membership.status === 'active'
    );

    const pathSlug = await getTenantSlugFromHeaders();
    let membership: RiderLoginMembership | undefined;

    if (pathSlug) {
      const tenant = await resolveTenantBySlug(pathSlug);
      if (!tenant || tenant.status !== 'active') {
        return { success: false, error: 'Restaurant unavailable' };
      }
      membership = activeMemberships.find((row) => row.restaurant_id === tenant.id);
      if (!membership) {
        return { success: false, error: 'You are not a member of this restaurant' };
      }
    } else {
      membership = activeMemberships[0];
    }

    const token = await signRiderSession(
      {
        id: rider.id,
        name: rider.name || '',
        phone: rider.phone || '',
        restaurantId: membership?.restaurant_id ?? null,
      },
      rider.token_version ?? 0,
      membership?.token_version ?? null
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
    delete safeRider.rider_memberships;
    return {
      success: true,
      rider: safeRider,
      token,
      restaurantId: membership?.restaurant_id ?? null,
      requiresMembership: !membership,
    };
  } catch (err) {
    logger.error('Error logging in rider:', err);
    return { success: false, error: 'Invalid phone or password' };
  }
}

export async function logoutRider(riderId: string, sessionToken?: string) {
  // D4: logout bumps the membership epoch only — the global rider epoch would
  // evict the rider from every other tenant.
  if (!isValidUUID(riderId)) return { success: false, error: 'Invalid rider ID' };
  // BUG-035: authenticate before bumping the epoch. The httpOnly cookie is the
  // persistence source; callers may also pass the in-memory Bearer token.
  const token = sessionToken ?? (await cookies()).get('rider_session')?.value ?? '';
  const session = await verifyRiderToken(token);
  if (!session.success || !session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized' };
  }

  if (session.session.restaurantId && session.membershipTokenVersion != null) {
    const { error } = await supabaseAdmin.rpc('bump_rider_membership_version', {
      p_restaurant_id: session.session.restaurantId,
      p_rider_id: riderId,
    });
    if (error) {
      logger.error('Failed to bump membership version on logout:', error);
      return { success: false, error: error.message };
    }

    const { error: onlineError } = await supabaseAdmin
      .from('riders')
      .update({ is_online: false })
      .eq('id', riderId);
    if (onlineError) {
      logger.error('Failed to mark rider offline on logout:', onlineError);
      return { success: false, error: onlineError.message };
    }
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
  rider?: { id: string; name: string; phone: string };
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

  return {
    success: true,
    rider: tokenCheck.session,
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

  // Early race condition check: fetch order first to verify rider_id is null and not booked for Rapido
  const { data: existingOrder, error: existingError } = await supabaseAdmin
    .from('orders')
    .select('rider_id, rapido_booked_at')
    .eq('id', orderId)
    .single();

  if (existingError || !existingOrder) {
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

  const payoutConfig = await getRiderPayoutConfig();

  const { data: order, error: orderError } = await supabaseAdmin
    .from('orders')
    .select('distance_km, duration_seconds, lat, lng, prep_deadline, created_at, rider_earning')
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
    earning = calculateRiderPayout(distanceKm, payoutConfig);
  } else if (order.lat != null && order.lng != null) {
    // BUG-060: estimate, never a blocking Google call.
    const { lat: restoLat, lng: restoLng } = getRestoCoordinates();
    const est = estimateRoadRoute({ lat: restoLat, lng: restoLng }, { lat: order.lat, lng: order.lng });
    distanceKm = est.distanceKm;
    durationSeconds = est.durationSeconds;
    earning = calculateRiderPayout(distanceKm, payoutConfig);
  }

  if (earning === null) {
    // P18: no stored route, no coordinates and no prior payout means the
    // earning cannot be derived. Do not invent a flat ₹41 — refuse the accept
    // so dispatch can fix the order instead of silently mispaying the rider.
    if (order.rider_earning != null) {
      earning = order.rider_earning;
    } else {
      return { success: false, error: 'Delivery route unavailable — ask the owner to re-dispatch this order' };
    }
  }

  const { data: rider } = await supabaseAdmin
    .from('riders')
    .select('phone, is_online, order_returns(id, status)')
    .eq('id', riderId)
    .single();

  if (rider?.is_online === false) {
    return { success: false, error: 'Rider is offline' };
  }

  // Part C: block new accepts while a food-return handback is pending.
  if (riderHasPendingReturn(rider)) {
    return { success: false, error: 'Returning an order - finish the handback first' };
  }

  // Solo-only FCFS: enforce the 2-active-order cap. No batch creation here —
  // batching is owner-decided (combineAndDispatch, Phase 2). See batch_todo.md §9.3.
  const { data: activeOrders } = await supabaseAdmin
    .from('orders')
    .select('id, lat, lng, distance_km, duration_seconds, prep_deadline, order_status')
    .eq('rider_id', riderId)
    .not('order_status', 'in', '("delivered","cancelled")');

  const activeCount = activeOrders?.length || 0;

  if (activeCount >= 2) {
    return { success: false, error: 'Rider already has 2 active orders. Complete one first.' };
  }

  if (activeCount === 1) {
    const existingActive = activeOrders![0] as {
      id: string;
      lat: number | null;
      lng: number | null;
      distance_km: number | null;
      duration_seconds: number | null;
      prep_deadline: string | null;
      order_status: string | null;
    };

    if (existingActive.order_status === 'out_for_delivery') {
      return { success: false, error: 'Finish your current delivery first — new orders unlock right after' };
    }

    const { lat: restoLat, lng: restoLng } = getRestoCoordinates();
    const resto = { lat: restoLat, lng: restoLng };

    let distA: number | null = existingActive.distance_km;
    let soloSecA: number | null = existingActive.duration_seconds;
    if ((distA == null || soloSecA == null) && existingActive.lat != null && existingActive.lng != null) {
      const estA = estimateRoadRoute(resto, { lat: existingActive.lat, lng: existingActive.lng });
      if (distA == null) distA = estA.distanceKm;
      if (soloSecA == null) soloSecA = estA.durationSeconds;
    }

    let distB: number | null = (order?.distance_km as number | null) ?? distanceKm;
    if (distB == null && order?.lat != null && order?.lng != null) {
      const estB = estimateRoadRoute(resto, { lat: order.lat, lng: order.lng });
      distB = estB.distanceKm;
      distanceKm = estB.distanceKm;
      durationSeconds = estB.durationSeconds;
    }

    if (distA == null || distB == null || !Number.isFinite(distA) || !Number.isFinite(distB)) {
      return { success: false, error: 'Order too far to batch with your current order' };
    }

    if (existingActive.lat == null || existingActive.lng == null || order?.lat == null || order?.lng == null) {
      return { success: false, error: 'Order too far to batch with your current order' };
    }

    const stubA = {
      id: existingActive.id,
      order_status: existingActive.order_status,
      rider_id: riderId,
      batch_id: null as string | null,
      lat: existingActive.lat,
      lng: existingActive.lng,
      distance_km: distA,
    };
    const stubB = {
      id: orderId,
      order_status: ((order as unknown as { order_status?: string | null })?.order_status as string | null) ?? 'preparing',
      rider_id: null as string | null,
      batch_id: null as string | null,
      lat: (order as unknown as { lat: number | null }).lat as number | null,
      lng: (order as unknown as { lng: number | null }).lng as number | null,
      distance_km: distB,
    };

    const [firstId] = suggestStops(stubA, stubB, resto);
    const firstIsA = firstId === stubA.id;
    const stopLat = firstIsA ? existingActive.lat : order.lat;
    const stopLng = firstIsA ? existingActive.lng : order.lng;
    const destLat = firstIsA ? order.lat : existingActive.lat;
    const destLng = firstIsA ? order.lng : existingActive.lng;

    const est = estimateTripRoute(
      resto,
      { lat: stopLat as number, lng: stopLng as number },
      { lat: destLat as number, lng: destLng as number }
    );
    const trip = {
      distanceKm: est.distanceKm,
      durationSeconds: est.durationSeconds,
    };

    const soloSecSecond = firstIsA
      ? ((order?.duration_seconds as number | null) ?? durationSeconds)
      : soloSecA;
    let resolvedSoloSecSecond: number | null = soloSecSecond;
    if (resolvedSoloSecSecond == null || !Number.isFinite(resolvedSoloSecSecond)) {
      resolvedSoloSecSecond = estimateRoadRoute(
        resto,
        { lat: destLat as number, lng: destLng as number }
      ).durationSeconds;
    }
    const secondRowForPrep = firstIsA
      ? { prep_deadline: (order?.prep_deadline as string | null) ?? null, order_status: ((order as unknown as { order_status?: string | null })?.order_status as string | null) ?? 'preparing' }
      : { prep_deadline: existingActive.prep_deadline, order_status: existingActive.order_status };
    const prepRemMin = prepRemainingMinutes(secondRowForPrep.prep_deadline, secondRowForPrep.order_status);
    if (!isDelayBatchable(
      trip.durationSeconds / 60,
      resolvedSoloSecSecond / 60,
      prepRemMin + resolvedSoloSecSecond / 60 + PROMISE_BUFFER_MIN,
    )) {
      return { success: false, error: 'Order too far to batch with your current order' };
    }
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

  // Final FCFS update with double-gate
  const { data: updatedRows, error } = await supabaseAdmin
    .from('orders')
    .update(updateData)
    .eq('id', orderId)
    .is('rider_id', null)
    .is('rapido_booked_at', null)
    .in('order_status', ['preparing', 'ready'])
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

  // VC-5.2: out_for_delivery is only reachable through verifyPickupOtp, which
  // records pickup_otp_verified_at (deliver_order refuses orders without it).
  // Never flip the status here — a proof-less row becomes undeliverable.
  return {
    success: false,
    error: 'Pickup code not verified — tap Arrived at restaurant and enter the pickup code',
  };
}

export async function markArrivedAtRestaurant(sessionToken: string, orderId: string, riderId: string) {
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

  try {
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('rider_id, order_status, batch_id, restaurant_id')
      .eq('id', orderId)
      .single();

    if (order?.rider_id !== riderId) return { success: false, error: 'Not your order' };
    if (order?.order_status === 'awaiting_pickup_otp') {
      const { data: existingOtp } = await supabaseAdmin
        .from('order_pickup_otps')
        .select('order_id')
        .eq('order_id', orderId)
        .maybeSingle();
      if (!existingOtp) {
        if (!order.restaurant_id) {
          logger.error('[markArrivedAtRestaurant] order has no tenant');
          return { success: false, error: 'Failed to issue pickup code' };
        }
        const otpRes = await issuePickupOtpForOrder(order.restaurant_id, orderId);
        if (!otpRes.success) {
          logger.error('[markArrivedAtRestaurant] OTP self-heal failed:', otpRes.error);
          return { success: false, error: 'Failed to issue pickup code' };
        }
      }
      return { success: true };
    }
    if (order?.order_status !== 'ready') {
      return { success: false, error: 'Food is not ready yet' };
    }

    const nowIso = new Date().toISOString();
    let stopIds: string[] = [orderId];
    if (order.batch_id) {
      const { data: siblings } = await supabaseAdmin
        .from('orders')
        .select('id')
        .eq('batch_id', order.batch_id);
      stopIds = (siblings ?? [{ id: orderId }]).map((r) => r.id);
    }

    const { data: arrived, error } = await supabaseAdmin
      .from('orders')
      .update({ order_status: 'awaiting_pickup_otp', awaiting_pickup_otp_at: nowIso, manual_dispatch: true })
      .eq('rider_id', riderId)
      .in('id', stopIds)
      .eq('order_status', 'ready')
      .select('id');

    if (error) return { success: false, error: error.message };
    if (!arrived || arrived.length === 0) {
      return { success: false, error: 'Order no longer eligible to arrive (state diverged)' };
    }

    const orderTenantId = order?.restaurant_id;
    if (!orderTenantId) {
      logger.error('[markArrivedAtRestaurant] order has no tenant');
      return { success: false, error: 'Failed to issue pickup code' };
    }
    for (const id of stopIds) {
      const otpRes = await issuePickupOtpForOrder(orderTenantId, id);
      if (!otpRes.success) {
        logger.error('[markArrivedAtRestaurant] OTP upsert failed:', otpRes.error);
        return { success: false, error: 'Failed to issue pickup code' };
      }
    }

    revalidatePath('/admin/orders');
    revalidatePath(`/track/order/${orderId}`);
    return { success: true };
  } catch (err) {
    logger.error('[markArrivedAtRestaurant] failed:', err);
    return { success: false, error: 'Failed to mark arrival' };
  }
}

interface VerifyCoreOpts {
  requireOwnership: boolean;
  setRiderStartedAt: boolean;
}

async function verifyPickupCodeForOrder(
  orderId: string,
  code: string,
  riderId: string,
  opts: VerifyCoreOpts,
) {
  try {
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('rider_id, order_status, batch_id, restaurant_id')
      .eq('id', orderId)
      .single();

    const effectiveRiderId = opts.requireOwnership ? riderId : (order?.rider_id ?? '');
    if (opts.requireOwnership && order?.rider_id !== riderId) return { success: false, error: 'Not your order' };
    if (!opts.requireOwnership && order?.rider_id == null) {
      return { success: false, error: 'Order has no rider assigned' };
    }
    if (order?.order_status === 'out_for_delivery') return { success: true };
    if (order?.order_status !== 'awaiting_pickup_otp') {
      return { success: false, error: 'Order is not awaiting a pickup code' };
    }

    const { data: otp } = await supabaseAdmin
      .from('order_pickup_otps')
      .select('otp_code, attempts, expires_at, locked_until')
      .eq('order_id', orderId)
      .single();
    if (!otp) return { success: false, error: 'No pickup code issued. Tap Arrived again.' };

    const nowMs = Date.now();
    if (isLockedOut(otp.locked_until, nowMs)) {
      return { success: false, error: 'Too many wrong codes. Try again shortly.', remainingAttempts: 0 };
    }

    if (isOtpExpired(otp.expires_at, nowMs)) {
      const refreshedCode = generateOtpCode();
      await supabaseAdmin.from('order_pickup_otps').upsert({
        order_id: orderId,
        otp_code: hashPickupOtp(refreshedCode, orderId),
        otp_code_enc: encryptPickupOtp(refreshedCode),
        attempts: 0,
        expires_at: otpExpiresAt(nowMs),
        locked_until: null,
        updated_at: new Date(nowMs).toISOString(),
      }, { onConflict: 'order_id' });
      return { success: false, error: 'Code expired and was refreshed. Ask the restaurant for the new code.' };
    }

    const storedOtp = otp.otp_code as string;
    const codeOk = isHashedPickupOtp(storedOtp)
      ? pickupOtpMatches(code, storedOtp, orderId)
      : otpMatches(code, storedOtp);
    if (!codeOk) {
      const attempts = (otp.attempts ?? 0) + 1;
      const maxed = attempts >= PICKUP_OTP_MAX_ATTEMPTS;
      await supabaseAdmin.from('order_pickup_otps').update({
        attempts,
        locked_until: maxed ? lockoutUntil(nowMs) : null,
        updated_at: new Date(nowMs).toISOString(),
      }).eq('order_id', orderId);
      return {
        success: false,
        error: maxed ? 'Too many wrong codes. Handover locked for a few minutes.' : 'Incorrect code',
        remainingAttempts: Math.max(0, PICKUP_OTP_MAX_ATTEMPTS - attempts),
      };
    }

    let stopIds: string[] = [orderId];
    if (order.batch_id) {
      const { data: siblings } = await supabaseAdmin.from('orders').select('id').eq('batch_id', order.batch_id);
      stopIds = (siblings ?? [{ id: orderId }]).map((r) => r.id);
    }

    const startedPayload: Record<string, unknown> = {
      order_status: 'out_for_delivery',
      pickup_otp_verified_at: new Date(nowMs).toISOString(),
    };
    if (opts.setRiderStartedAt) startedPayload.rider_started_at = new Date(nowMs).toISOString();

    const { data: started, error } = await supabaseAdmin
      .from('orders')
      .update(startedPayload)
      .eq('rider_id', effectiveRiderId)
      .in('id', stopIds)
      .eq('order_status', 'awaiting_pickup_otp')
      .select('id');

    if (error) return { success: false, error: error.message };
    if (!started || started.length === 0) {
      return { success: false, error: 'Order no longer awaiting pickup (state diverged)' };
    }

    await supabaseAdmin.from('order_pickup_otps').delete().in('order_id', stopIds);
    const routeTenantId = order.restaurant_id;
    if (routeTenantId) {
      for (const id of stopIds) await ensureOrderRoutePolyline(routeTenantId, id);
    }

    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    revalidatePath(`/track/order/${orderId}`);
    return { success: true };
  } catch (err) {
    logger.error('[verifyPickupCodeForOrder] failed:', err);
    return { success: false, error: 'Failed to verify pickup code' };
  }
}

export async function verifyPickupOtp(sessionToken: string, orderId: string, riderId: string, code: string) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }
  if (!code || !/^[0-9]+$/.test(code.trim())) {
    return { success: false, error: 'Enter the code shown to the restaurant' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }
  const orderLimit = rateLimit(`pickup_otp_order_${orderId}`, 10);
  const riderLimit = rateLimit(`pickup_otp_rider_${riderId}`, 10);
  if (!orderLimit.allowed || !riderLimit.allowed) {
    return { success: false, error: 'Too many pickup code attempts. Try again shortly.', remainingAttempts: 0 };
  }
  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return riderCheck;
  return verifyPickupCodeForOrder(orderId, code.trim(), riderId, { requireOwnership: true, setRiderStartedAt: true });
}

export async function verifyPickupOtpByOwner(orderId: string, code: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }
  if (!code || !/^[0-9]+$/.test(code.trim())) {
    return { success: false, error: 'Enter the code the rider shows you' };
  }
  const orderLimit = rateLimit(`pickup_otp_order_${orderId}`, 10);
  if (!orderLimit.allowed) {
    return { success: false, error: 'Too many pickup code attempts. Try again shortly.', remainingAttempts: 0 };
  }
  return verifyPickupCodeForOrder(orderId, code.trim(), '', { requireOwnership: false, setRiderStartedAt: false });
}

export async function getRiderPickupOtp(sessionToken: string, orderId: string, riderId: string) {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { success: false, error: session.error };
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }
  const readLimit = rateLimit(`pickup_otp_read_${orderId}_${riderId}`, 20);
  if (!readLimit.allowed) {
    return { success: false, error: 'Too many requests — slow down.' };
  }

  const { data: order } = await supabaseAdmin
    .from('orders')
    .select('rider_id, order_status')
    .eq('id', orderId)
    .single();
  if (order?.rider_id !== riderId) return { success: false, error: 'Not your order' };
  if (order?.order_status !== 'awaiting_pickup_otp') {
    return { success: false, error: 'Order is not awaiting a pickup code' };
  }

  const { data, error: otpErr } = await supabaseAdmin
    .from('order_pickup_otps')
    .select('otp_code, otp_code_enc, expires_at')
    .eq('order_id', orderId)
    .single();
  if (otpErr && otpErr.code === 'PGRST116') {
    return { success: false, error: 'No pickup code issued. Tap Arrived again.' };
  }
  if (otpErr) return { success: false, error: otpErr.message };

  const legacyPlaintext = typeof data?.otp_code === 'string' && /^[0-9]{4,10}$/.test(data.otp_code) ? data.otp_code : null;
  const otp = decryptPickupOtp(data?.otp_code_enc) ?? legacyPlaintext;
  if (!otp) return { success: false, error: 'Pickup code unavailable — ask the restaurant to re-issue it.' };
  return { success: true, data: { otp, expiresAt: data?.expires_at ?? null } };
}

export async function markOrderAsDeliveredRider(sessionToken: string, orderId: string, riderId: string) {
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
    .select('rider_id, order_status, rider_earning, distance_km, batch_id, batch_index, lat, lng, pickup_otp_verified_at')
    .eq('id', orderId)
    .single();

  if (order?.rider_id !== riderId) {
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
    .select('current_location')
    .eq('id', riderId)
    .single();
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
      const { data: firstStop } = await supabaseAdmin
        .from('orders')
        .select('order_status')
        .eq('batch_id', order.batch_id)
        .eq('batch_index', 1)
        .single();
      if (!firstStop || firstStop.order_status !== 'delivered') {
        return { success: false, error: 'Batch: deliver stop 1 first' };
      }
    } catch (err) {
      logger.error('Batch order guard failed:', err);
      return { success: false, error: 'Batch: deliver stop 1 first' };
    }
  }

  const payoutConfig = await getRiderPayoutConfig();
  const storedEarning = Number(order?.rider_earning ?? 0);
  const deliveryEarning = storedEarning > 0
    ? storedEarning
    : (order?.distance_km != null ? calculateRiderPayout(order.distance_km, payoutConfig) : null);
  if (deliveryEarning == null) {
    return { success: false, error: 'Delivery pay unavailable — ask the owner to re-dispatch this order' };
  }

  const { error } = await supabaseAdmin.rpc('deliver_order', {
    p_order_id: orderId,
    p_rider_id: riderId,
    p_rider_earning: deliveryEarning,
  });

  if (error) {
    // deliver_order reports every guard failure (wrong rider/status/proof) as
    // one opaque message. Surface an actionable retry instead of the raw text.
    const isStateRefusal = error.message === 'Order not found or delivery proof missing';
    return {
      success: false,
      error: isStateRefusal
        ? 'Delivery not recorded — order state or delivery proof changed. Refresh and try again.'
        : error.message,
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

  let tenantId: string;
  try {
    tenantId = await resolveRiderTenantId(session.session.restaurantId);
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unauthorized' };
  }

  const writeResult = await recordRiderLocation(tenantId, riderId, lat, lng);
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
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0, todayDistanceKm: 0,
    };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return {
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0, todayDistanceKm: 0,
    };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) {
    return {
      totalDeliveries: 0, totalEarnings: 0, todayDeliveries: 0, todayEarnings: 0, todayDistanceKm: 0,
    };
  }

  return computeRiderStats(riderId);
}

/** Post-auth stats computation (extracted so getRiderDashboardData can reuse it). */
async function computeRiderStats(riderId: string) {
  const { data: rider } = await supabaseAdmin
    .from('riders')
    .select('total_deliveries, total_earnings')
    .eq('id', riderId)
    .single();

  // IST midnight boundary
  const now = new Date();
  const indiaTime = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const yyyy = indiaTime.getUTCFullYear();
  const mm = String(indiaTime.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(indiaTime.getUTCDate()).padStart(2, '0');
  const todayIso = new Date(`${yyyy}-${mm}-${dd}T00:00:00+05:30`).toISOString();

  const { count: todayDeliveries } = await supabaseAdmin
    .from('orders')
    .select('*', { count: 'exact', head: true })
    .eq('rider_id', riderId)
    .eq('order_status', 'delivered')
    .gte('delivered_at', todayIso);

  const { data: todayAgg } = await supabaseAdmin
    .from('orders')
    .select('rider_earning, distance_km, batch_id')
    .eq('rider_id', riderId)
    .eq('order_status', 'delivered')
    .gte('delivered_at', todayIso);

  let todayEarnings = 0;
  let todayDistance = 0;

  for (const o of todayAgg || []) {
    todayEarnings += o.rider_earning || 0;
    todayDistance += o.distance_km || 0;
  }

  return {
    totalDeliveries: rider?.total_deliveries || 0,
    totalEarnings: rider?.total_earnings || 0,
    todayDeliveries: todayDeliveries || 0,
    todayEarnings,
    todayDistanceKm: Math.round(todayDistance * 10) / 10,
  };
}

async function fetchActiveOrders(riderId: string): Promise<Record<string, unknown>[]> {
  const { data, error } = await supabaseAdmin
    .from('orders')
    .select('*')
    .eq('rider_id', riderId)
    .not('order_status', 'in', '("delivered","cancelled")')
    .order('rider_accepted_at', { ascending: true })
    .limit(2);

  if (error) {
    logger.error('Failed to fetch rider active orders:', error);
    return [];
  }
  return data || [];
}

export async function getRiderActiveOrders(riderId: string, sessionToken?: string): Promise<{ data: Record<string, unknown>[]; authExpired?: boolean }> {
  if (!isValidUUID(riderId) || !sessionToken) return { data: [], authExpired: false };

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return { data: [], authExpired: true };
  }

  // BUG-011: every rider-authenticated read enforces is_active (deactivated
  // riders must not read operational data).
  const active = await verifyRiderExists(riderId, sessionToken);
  if (!active.success) return { data: [], authExpired: true };

  return { data: await fetchActiveOrders(riderId) };
}

/**
 * One round trip for the dashboard 10s poll: single token verify
 * (verifyRiderToken already enforces token_version + is_active) then both
 * data reads in parallel. Replaces the 3-action poll (14 DB queries → ~5).
 */
export async function getRiderDashboardData(sessionToken: string, riderId: string): Promise<{
  success: boolean;
  stats?: Awaited<ReturnType<typeof computeRiderStats>>;
  activeOrders?: Record<string, unknown>[];
  pendingReturns?: { returnId: string; orderId: string; createdAt: string | null }[];
  authExpired?: boolean;
  error?: string;
}> {
  if (!isValidUUID(riderId) || !sessionToken) {
    return { success: false, authExpired: true };
  }
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return { success: false, authExpired: true };
  }
  const [stats, activeOrders, pendingReturns] = await Promise.all([
    computeRiderStats(riderId),
    fetchActiveOrders(riderId),
    fetchPendingReturns(riderId),
  ]);
  return { success: true, authExpired: false, stats, activeOrders, pendingReturns };
}

export async function getRiderActiveOrder(riderId: string, sessionToken?: string) {
  if (!isValidUUID(riderId) || !sessionToken) return null;

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) return null;

  // BUG-011: every rider-authenticated read enforces is_active.
  const active = await verifyRiderExists(riderId, sessionToken);
  if (!active.success) return null;

  const { data } = await supabaseAdmin
    .from('orders')
    .select('*')
    .eq('rider_id', riderId)
    .not('order_status', 'in', '("delivered","cancelled")')
    .limit(2);
  // If batch mode is removed or frontend expects a single active order, 
  // return the first one. For multiple active orders, frontend must be updated.
  return data && data.length > 0 ? data[0] : null;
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
        select: (cols: string) => { eq: (c: string, v: string) => { single: () => Promise<{ data: { is_online?: boolean | null; order_returns?: { status?: string | null }[] | null } | null; error: unknown }> } };
      };
    })
      .from('riders')
      .select('is_online, order_returns(id, status)')
      .eq('id', riderId)
      .single();

    if (riderErr) {
      logger.error('getOffersForRider rider fetch failed:', riderErr);
      return { success: false, error: 'Invalid session' };
    }

    if (riderRow && (riderRow as { is_online?: boolean | null }).is_online === false) {
      return { success: true, data: [] };
    }

    // Part C: no new offers while a food-return handback is pending.
    if (riderHasPendingReturn(riderRow)) {
      return { success: true, data: [] };
    }

    const { data: activeOrders, error: activeErr } = await supabaseAdmin
      .from('orders')
      .select('id, lat, lng, distance_km, duration_seconds, order_status, prep_deadline, created_at')
      .eq('rider_id', riderId)
      .not('order_status', 'in', '("delivered","cancelled")')
      .limit(2);

    if (activeErr) {
      logger.error('getOffersForRider active orders failed:', activeErr);
      return { success: false, error: activeErr.message };
    }

    const active = (activeOrders as unknown as { id: string; lat: number | null; lng: number | null; distance_km: number | null; duration_seconds: number | null; prep_deadline: string | null; order_status: string | null }[] | null) || [];

    if (active.length >= 2) {
      return { success: true, data: [] };
    }

    if (active.length === 1 && active[0].order_status === 'out_for_delivery') {
      return { success: true, data: [] };
    }

    const { data: candidatesRaw, error: candErr } = await supabaseAdmin
      .from('orders')
      .select('id, lat, lng, distance_km, duration_seconds, prep_deadline, order_status, created_at, rapido_booked_at')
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

    const { data: rejections } = await (supabaseAdmin as unknown as {
      from: (t: string) => {
        select: (cols: string) => { eq: (c: string, v: string) => Promise<{ data: { order_id: string; rejected_at: string }[] | null; error: unknown }> };
      };
    })
      .from('rider_offer_rejections')
      .select('order_id, rejected_at')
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

    if (active.length === 0) {
      return { success: true, data: candidates.map(c => projectOfferForRider(c as unknown as Record<string, unknown>)) as unknown as OrderRecord[] };
    }

    const orderA = active[0];
    const { lat: restoLat, lng: restoLng } = getRestoCoordinates();
    const resto = { lat: restoLat, lng: restoLng };

    if (orderA.lat == null || orderA.lng == null) {
      return { success: true, data: [] };
    }

    const pairs: GatePair[] = [];
    for (const b of candidates) {
      const row = b as {
        id: string; lat: number | null; lng: number | null;
        distance_km: number | null; duration_seconds: number | null;
        prep_deadline: string | null; order_status: string;
      };
      if (row.lat == null || row.lng == null) continue;
      pairs.push({
        key: `${orderA.id}:${row.id}`,
        orderA: {
          id: orderA.id,
          lat: orderA.lat,
          lng: orderA.lng,
          distance_km: orderA.distance_km,
          duration_seconds: orderA.duration_seconds,
          prep_deadline: orderA.prep_deadline,
          order_status: orderA.order_status,
        },
        orderB: {
          id: row.id,
          lat: row.lat,
          lng: row.lng,
          distance_km: row.distance_km,
          duration_seconds: row.duration_seconds,
          prep_deadline: row.prep_deadline,
          order_status: row.order_status,
        },
      });
    }

    const verdicts = await resolveBatchGate(
      `rider:${riderId}`,
      resto,
      pairs,
      estimateOnlyMatrixFetch,
      { includeFirstPrep: false }
    );

    const batchable = candidates.filter(
      (c) => verdicts.get(`${orderA.id}:${c.id}`)?.feasible === true
    );
    return { success: true, data: batchable.map(c => projectOfferForRider(c as unknown as Record<string, unknown>)) as unknown as OrderRecord[] };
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
    const nowIso = new Date().toISOString();
    const { error: upsertError } = await (supabaseAdmin as unknown as {
      from: (t: string) => {
        upsert: (payload: Record<string, unknown>, opts: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
      };
    })
      .from('rider_offer_rejections')
      .upsert({ rider_id: riderId, order_id: orderId, rejected_at: nowIso }, { onConflict: 'rider_id,order_id' });

    if (upsertError) {
      return { success: false, error: upsertError.message };
    }

    try {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      await (supabaseAdmin as unknown as {
        from: (t: string) => { delete: () => { lt: (col: string, val: string) => Promise<unknown> } };
      })
        .from('rider_offer_rejections')
        .delete()
        .lt('rejected_at', cutoff);
    } catch {
      // best-effort
    }

    return { success: true };
  } catch (err) {
    logger.error('rejectOffer unexpected error:', err);
    return { success: false, error: err instanceof Error ? err.message : 'Failed to reject offer' };
  }
}

export async function getRiderEarningHistory(riderId: string, sessionToken?: string) {
  if (!isValidUUID(riderId) || !sessionToken) {
    return { weekly: [], weekTotal: { deliveries: 0, earnings: 0, total: 0 } };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success || session.session?.id !== riderId) {
    return { weekly: [], weekTotal: { deliveries: 0, earnings: 0, total: 0 } };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) {
    return { weekly: [], weekTotal: { deliveries: 0, earnings: 0, total: 0 } };
  }

  // Calculate Monday 00:00 IST of current calendar week
  const now = new Date();
  const indiaTime = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const dayOfWeek = indiaTime.getUTCDay(); // 0=Sun, 1=Mon, ...
  const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const mondayIndia = new Date(indiaTime);
  mondayIndia.setUTCDate(mondayIndia.getUTCDate() - daysSinceMonday);
  const mondayYyyy = mondayIndia.getUTCFullYear();
  const mondayMm = String(mondayIndia.getUTCMonth() + 1).padStart(2, '0');
  const mondayDd = String(mondayIndia.getUTCDate()).padStart(2, '0');
  const mondayIso = new Date(`${mondayYyyy}-${mondayMm}-${mondayDd}T00:00:00+05:30`).toISOString();

  const { data: orders } = await supabaseAdmin
    .from('orders')
    .select('rider_earning, distance_km, delivered_at, batch_id')
    .eq('rider_id', riderId)
    .eq('order_status', 'delivered')
    .gte('delivered_at', mondayIso)
    .order('delivered_at', { ascending: true });

  // Group by IST date
  const dayMap = new Map<string, { deliveries: number; earnings: number }>();

  // Initialize Mon–Sun
  for (let i = 0; i < 7; i++) {
    const d = new Date(new Date(mondayIso).getTime() + i * 24 * 60 * 60 * 1000);
    const dIndia = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
    const dateKey = dIndia.toISOString().split('T')[0];
    dayMap.set(dateKey, { deliveries: 0, earnings: 0 });
  }

  for (const order of orders || []) {
    if (!order.delivered_at) continue;
    const orderIndia = new Date(new Date(order.delivered_at).getTime() + 5.5 * 60 * 60 * 1000);
    const dateKey = orderIndia.toISOString().split('T')[0];
    const day = dayMap.get(dateKey);
    if (!day) continue;
    day.deliveries += 1;
    day.earnings += order.rider_earning || 0;
  }

  let totalDeliveries = 0;
  let totalEarnings = 0;

  const weekly = Array.from(dayMap.entries()).map(([date, stats]) => {
    totalDeliveries += stats.deliveries;
    totalEarnings += stats.earnings;
    return {
      date,
      deliveries: stats.deliveries,
      total: stats.earnings,
    };
  });

  return {
    weekly,
    weekTotal: {
      deliveries: totalDeliveries,
      earnings: totalEarnings,
      total: totalEarnings,
    },
  };
}

export async function getRider24HHistory(sessionToken: string, riderId: string) {
  if (!isValidUUID(riderId)) {
    return { success: false, error: 'Invalid rider ID', data: [] };
  }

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
