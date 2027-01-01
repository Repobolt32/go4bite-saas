'use server';

import bcrypt from 'bcryptjs';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { rateLimit } from '@/lib/rateLimit';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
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

import { isValidUUID, isValidLatLng, getRestoCoordinates } from '@/lib/validation';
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
import { randomUUID } from 'node:crypto';
import { detectImageType, extensionForImageType } from '@/lib/imageSignature';
import { mintCustomerUnavailableEvidenceSignedUrl } from '@/lib/customerUnavailableEvidence';
import { resolveOrderTenant } from '@/lib/requestTenant';
import { pickupOtpMatches } from '@/lib/pickupOtp';
import { hashDeliveryCode, isDeliveryCodeFormat } from '@/lib/deliveryCode';
import {
  canUseLeaveAtDoor,
  isUnreachableReportKind,
  normalizeReportKind,
  validatePinProof,
} from '@/lib/unreachable';
import {
  CUSTOMER_UNAVAILABLE_ALERT_EVENT,
  CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET,
  CUSTOMER_UNAVAILABLE_EVIDENCE_EXTENSIONS,
  CUSTOMER_UNAVAILABLE_EVIDENCE_MAX_BYTES,
  CUSTOMER_UNAVAILABLE_EVIDENCE_TYPES,
  alertStateFor,
  customerUnavailableRefusalMessage,
  evidenceObjectPath,
  isEvidencePathInCase,
  type CustomerUnavailableAttemptInfo,
  type CustomerUnavailableCaseView,
  type CustomerUnavailableEvidenceInfo,
} from '@/lib/customerUnavailable';
import { resolveCustomerUnreachable } from '@/lib/unreachableService';
import { PICKUP_CODE_LENGTH, PICKUP_CODE_MAX_ATTEMPTS, PICKUP_CODE_LOCKOUT_SECONDS } from '@/lib/pickupCode';
import { ensureOrderRoutePolyline } from '@/lib/orderRoute';
import { withTimeout } from '@/lib/withTimeout';
import {
  calculateTripPayout,
  DEFAULT_PEAK_PAY_AMOUNT,
  DEFAULT_RETURN_PAY_PER_KM,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { isAutomaticBatchingEnabled } from '@/lib/batchingConfig';
import {
  evaluateAutomaticBatch,
  isRiderLocationFresh,
  resolveCachedOrEstimatedLeg,
  selectBestSecondOrderOffer,
  type SecondOrderOffer,
} from '@/lib/automaticBatch';
import {
  activeTripStartIso,
  closedPickupCodeIds,
  isActiveOrderEligibleForSecondOrder,
  isCandidateOrderEligibleForSecondOrder,
  isCandidateRejectedForCurrentTrip,
  isValidSecondOrderOfferPayload,
  secondOrderOfferDeadlinesEqual,
  secondOrderOfferQuoteMatches,
  secondOrderOfferRouteEqual,
  toOrderSnapshot,
  toRiderLocationSnapshot,
  type ClosedPickupCodeRow,
  type RiderOfferRejectionRow,
  type SecondOrderOrderRow,
} from '@/lib/secondOrderOffer';
import { readDbNowMsOrAppClock } from '@/lib/dbClock';
import {
  payoutSnapshotArgs,
  soloMetrics,
  soloMetricsForInvalidPrePickupBatch,
  survivorSnapshotArgs,
  type BatchMember,
} from '@/lib/batchDissolution';
import { readRider24HHistory } from '@/lib/riderHistoryRead';
import {
  readRiderEarningsHistory,
  type RiderEarningsResponse,
} from '@/lib/riderEarningsRead';
import {
  RIDER_ACTIVE_ORDER_COLUMNS,
  RIDER_DB_TIMEOUT_MS,
  computeRiderStats,
  fetchActiveOrders,
  fetchPendingReturns,
  readRiderDashboardData,
  riderActiveTenantId,
  sanitizeRiderActiveOrder,
  type RiderDashboardData,
} from '@/lib/riderDashboardRead';
import type { OrderRecord } from '@/types/orders';

const OFFER_REJECT_COOLDOWN_SECONDS = 40;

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
/**
 * Authoritative DB clock for location freshness and rejection/trip-start
 * consistency. Falls back to the app clock when db_now() is unavailable.
 */
async function getDbNow(): Promise<Date> {
  return new Date(await readDbNowMsOrAppClock());
}

/**
 * Tenant restaurant coordinates for batching quotes. Uses only this tenant's
 * restaurants row (never app_settings/env global fallback); throws when the
 * tenant has no valid coordinates so callers fail closed.
 */
async function getTenantRestaurantCoordinates(tenantId: string): Promise<{ lat: number; lng: number }> {
  const { data, error } = await supabaseAdmin
    .from('restaurants')
    .select('latitude, longitude')
    .eq('id', tenantId)
    .maybeSingle();
  if (error || !data) {
    throw new Error(`Restaurant location is not configured for tenant ${tenantId}`);
  }
  const lat = Number((data as { latitude?: unknown }).latitude);
  const lng = Number((data as { longitude?: unknown }).longitude);
  if (!isValidLatLng(lat, lng) || (lat === 0 && lng === 0)) {
    throw new Error(`Restaurant location is not configured for tenant ${tenantId}`);
  }
  return { lat, lng };
}

function riderHasPendingReturnAtTenant(rider: unknown, tenantId: string): boolean {
  const returns = (rider as {
    order_returns?: { status?: string | null; restaurant_id?: string | null }[] | null;
  } | null)?.order_returns;
  return (
    Array.isArray(returns) &&
    returns.some((r) => r?.status === 'pending' && r?.restaurant_id === tenantId)
  );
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
    .select('rider_id, rapido_booked_at, restaurant_id, pickup_issue_at')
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
  if ((existingOrder as { pickup_issue_at?: string | null }).pickup_issue_at != null) {
    return {
      success: false,
      error: 'Order has a pickup issue and is awaiting restaurant readiness confirmation',
    };
  }

  let distanceKm: number | null = null;
  let durationSeconds: number | null = null;
  let earning: number | null = null;

  const { data: order, error: orderError } = await supabaseAdmin
    .from('orders')
    .select('distance_km, duration_seconds, lat, lng, prep_deadline, created_at, rider_earning, rider_base_pay')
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

  // #148: prefer the placement-frozen rider_earning and never overwrite it on
  // accept. Legacy rows with null rider_earning fall back to the tenant's
  // rider_base_rate_per_km config (never delivery_fee).
  const frozenEarning =
    order.rider_earning != null && Number.isFinite(Number(order.rider_earning)) && Number(order.rider_earning) > 0
      ? Number(order.rider_earning)
      : null;

  if (frozenEarning !== null) {
    earning = frozenEarning;
  } else if (distanceKm != null && Number.isFinite(distanceKm) && distanceKm >= 0) {
    const payoutConfig = await getRiderPayoutConfig(tenantId);
    earning = calculateTripPayout(distanceKm, payoutConfig, {
      placedAt: order.created_at ?? undefined,
    }).total;
  }

  if (earning === null) {
    // P18: no frozen earning and no computable distance means pay cannot be derived.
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
    if (frozenEarning === null) {
      updateData.rider_earning = earning;
    }
  } else if (frozenEarning === null) {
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
    .is('pickup_issue_at', null)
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

export interface PickupIssueReportResult {
  success: boolean;
  data?: {
    releasedOrderId: string;
    survivorOrderId: string | null;
    batchDeleted: boolean;
    reason: string;
  };
  error?: string;
  refresh?: boolean;
}

interface ReportPickupIssueRpcRow {
  ok: boolean;
  reason: string;
  released_order_id: string | null;
  survivor_order_id: string | null;
  batch_deleted: boolean;
}

interface PickupIssueOrderRow {
  id: string;
  rider_id: string | null;
  order_status: string;
  batch_id: string | null;
  pickup_issue_at: string | null;
  pickup_otp_verified_at: string | null;
  rider_started_at: string | null;
}

interface PickupIssueBatchMember extends BatchMember {
  pickup_otp_verified_at?: string | null;
  rider_started_at?: string | null;
}

const PICKUP_ISSUE_REFUSAL_MESSAGES: Record<string, string> = {
  not_found: 'Order not found. Refresh for the latest state.',
  not_assigned: 'This order is no longer assigned to you. Refresh for the latest state.',
  already_collected: 'This order is already collected or out for delivery. Refresh for the latest state.',
  pickup_started: 'Pickup has already started for this trip. Refresh for the latest state.',
  invalid_state: 'This order is not ready to report a pickup issue. Refresh for the latest state.',
  conflict: 'The trip state changed. Refresh for the latest state.',
  stale_offer: 'Trip pricing or state changed. Refresh for the latest state.',
  invalid_payout: 'Could not restore the other stop payout. Refresh and try again.',
  invalid_request: 'Invalid pickup issue request.',
};

export async function reportPickupIssue(
  sessionToken: string,
  orderId: string,
  riderId: string,
): Promise<PickupIssueReportResult> {
  if (!isValidUUID(orderId) || !isValidUUID(riderId)) {
    return { success: false, error: 'Invalid order or rider ID' };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) {
    return { success: false, error: session.error ?? 'Unauthorized' };
  }
  if (!session.session || session.session.id !== riderId) {
    return { success: false, error: 'Unauthorized: rider session does not match' };
  }

  // Tenant comes from the rider's active membership, never from the request.
  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) {
    return { success: false, error: riderCheck.error ?? 'Unauthorized' };
  }
  const membership = riderCheck.membership;
  if (!membership) {
    return { success: false, error: RIDER_NOT_MEMBER_ERROR };
  }
  const tenantId = membership.restaurantId;

  const orderLimit = rateLimit(`pickup_issue_order_${orderId}`, 10);
  const riderLimit = rateLimit(`pickup_issue_rider_${riderId}`, 10);
  if (!orderLimit.allowed || !riderLimit.allowed) {
    return { success: false, error: 'Too many attempts. Try again shortly.' };
  }

  try {
    const { data: orderData, error: orderErr } = await tenantDb(tenantId)
      .select(
        'orders',
        'id, rider_id, order_status, batch_id, pickup_issue_at, pickup_otp_verified_at, rider_started_at',
      )
      .eq('id', orderId)
      .maybeSingle();

    const order = orderData as unknown as PickupIssueOrderRow | null;
    if (orderErr) {
      logger.error('[reportPickupIssue] order fetch failed:', orderErr);
      return {
        success: false,
        error: 'Could not report pickup issue. Refresh for the latest state.',
        refresh: true,
      };
    }
    if (!order) {
      return {
        success: false,
        error: 'Order not found. Refresh for the latest state.',
        refresh: true,
      };
    }
    if (order.rider_id !== riderId) {
      return {
        success: false,
        error: 'This order is no longer assigned to you. Refresh for the latest state.',
        refresh: true,
      };
    }

    const heldReadyUncollected =
      order.order_status === 'ready' &&
      order.pickup_otp_verified_at == null &&
      order.rider_started_at == null &&
      order.pickup_issue_at == null;

    let survivorSolo: Awaited<ReturnType<typeof soloMetrics>> | null = null;
    let survivorSnapshot = survivorSnapshotArgs(null);
    let payoutSnapshot = payoutSnapshotArgs(null);
    if (order.batch_id && heldReadyUncollected) {
      const { data: memberData, error: memberErr } = await tenantDb(tenantId)
        .select(
          'orders',
          'id, order_status, distance_km, duration_seconds, lat, lng, prep_deadline, eta_minutes, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, pickup_otp_verified_at, rider_started_at',
        )
        .eq('batch_id', order.batch_id);

      if (memberErr) {
        logger.error('[reportPickupIssue] batch member fetch failed:', memberErr);
        return {
          success: false,
          error: 'Could not verify the trip. Refresh for the latest state.',
          refresh: true,
        };
      }

      const members = (Array.isArray(memberData) ? memberData : []) as unknown as PickupIssueBatchMember[];
      const isCollectedMember = (m: PickupIssueBatchMember) =>
        m.order_status === 'out_for_delivery' && m.pickup_otp_verified_at != null;
      const activeMembers = members.filter((m) => m.order_status !== 'cancelled');
      const siblings = activeMembers.filter((m) => m.id !== orderId);
      const collectedSiblings = siblings.filter(isCollectedMember);
      const nonCollectedActive = activeMembers.filter((m) => !isCollectedMember(m));
      const hasUncertainProgress = nonCollectedActive.some(
        (m) =>
          m.order_status === 'out_for_delivery' ||
          m.order_status === 'delivered' ||
          m.pickup_otp_verified_at != null ||
          m.rider_started_at != null,
      );

      let candidateSurvivor: PickupIssueBatchMember | null = null;
      if (!hasUncertainProgress) {
        if (collectedSiblings.length === 1 && siblings.length === 1) {
          // Post-pickup separation: the collected parcel survives as solo.
          candidateSurvivor = collectedSiblings[0];
        } else if (collectedSiblings.length === 0) {
          // Pre-pickup separation: the available sibling survives as solo.
          candidateSurvivor =
            siblings.find((m) => m.order_status !== 'out_for_delivery' && m.order_status !== 'delivered') ??
            null;
        }
      }

      if (candidateSurvivor) {
        const { data: codeData, error: codeErr } = await tenantDb(tenantId)
          .select('order_pickup_codes', 'order_id, closed_at')
          .in('order_id', nonCollectedActive.map((m) => m.id));
        if (codeErr) {
          logger.error('[reportPickupIssue] pickup code fetch failed:', codeErr);
          return {
            success: false,
            error: 'Could not verify pickup state. Refresh for the latest state.',
            refresh: true,
          };
        }
        const anyClosedCode = (Array.isArray(codeData) ? codeData : []).some(
          (row) => (row as { closed_at?: string | null }).closed_at != null,
        );
        // A closed pickup code on a non-collected parcel means pickup progress
        // is uncertain/in progress; let the atomic RPC refuse without paying
        // for a fresh solo route. A collected survivor's closed code is expected.
        if (!anyClosedCode) {
          const payoutConfig = await getRiderPayoutConfig(tenantId);
          survivorSolo = await soloMetrics(candidateSurvivor, tenantId, payoutConfig);
          survivorSnapshot = survivorSnapshotArgs(candidateSurvivor);
          payoutSnapshot = payoutSnapshotArgs(payoutConfig);
        }
      }
    }

    const { data: rpcData, error: rpcError } = await tenantDb(tenantId).rpc('report_pickup_issue_v2', {
      p_order_id: orderId,
      p_rider_id: riderId,
      p_survivor_earning: survivorSolo?.earning ?? null,
      p_survivor_base_pay: survivorSolo?.basePay ?? null,
      p_survivor_return_pay: survivorSolo?.returnPay ?? null,
      p_survivor_duration_seconds: survivorSolo?.durationSeconds ?? null,
      p_survivor_eta_minutes: survivorSolo?.etaMinutes ?? null,
      ...survivorSnapshot,
      ...payoutSnapshot,
    });

    if (rpcError) {
      logger.error('[reportPickupIssue] RPC failed:', rpcError);
      return {
        success: false,
        error: 'Could not report pickup issue. Refresh for the latest state.',
        refresh: true,
      };
    }

    const rows = (
      Array.isArray(rpcData) ? rpcData : rpcData ? [rpcData] : []
    ) as unknown as ReportPickupIssueRpcRow[];
    const row = rows[0];
    if (!row) {
      return {
        success: false,
        error: 'Could not report pickup issue. Please try again.',
        refresh: true,
      };
    }
    if (!row.ok) {
      return {
        success: false,
        error:
          PICKUP_ISSUE_REFUSAL_MESSAGES[row.reason] ??
          'This order can no longer be reported. Refresh for the latest state.',
        refresh: true,
      };
    }

    revalidatePath('/rider/dashboard');
    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    revalidatePath(`/track/order/${orderId}`);
    if (row.survivor_order_id) {
      revalidatePath(`/track/order/${row.survivor_order_id}`);
    }

    return {
      success: true,
      data: {
        releasedOrderId: row.released_order_id ?? orderId,
        survivorOrderId: row.survivor_order_id,
        batchDeleted: row.batch_deleted,
        reason: row.reason,
      },
    };
  } catch (err) {
    logger.error('[reportPickupIssue] unexpected error:', err);
    return {
      success: false,
      error: 'Could not report pickup issue. Refresh for the latest state.',
      refresh: true,
    };
  }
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
    // Both reads are independent: issue them together so confirming a pickup
    // does not pay two sequential DB latencies.
    const [orderRes, codeRes] = await Promise.all([
      tenantDb(tenantId)
        .select(
          'orders',
          'id, rider_id, order_status, batch_id, pickup_otp_verified_at, route_polyline',
        )
        .eq('id', orderId)
        .maybeSingle(),
      tenantDb(tenantId)
        .select('order_pickup_codes', 'code_hash, closed_at, attempts, locked_until')
        .eq('order_id', orderId)
        .maybeSingle(),
    ]);
    const orderErr = orderRes.error;
    const codeErr = codeRes.error;
    const order = orderRes.data as unknown as {
      id: string;
      rider_id: string | null;
      order_status: string;
      batch_id: string | null;
      pickup_otp_verified_at: string | null;
      route_polyline: string | null;
    } | null;
    const codeRow = codeRes.data as unknown as {
      code_hash: string;
      closed_at: string | null;
      attempts: number | null;
      locked_until: string | null;
    } | null;

    // A cross-tenant id is indistinguishable from a missing one.
    if (orderErr || !order) {
      return { success: false, error: 'Order not found' };
    }
    if (order.rider_id !== riderId) return { success: false, error: 'Not your order' };

    if (order.order_status === 'out_for_delivery' && order.pickup_otp_verified_at) {
      // Idempotent retry: this parcel was already collected.
      // The UI only needs success; the entry order id is enough here.
      return { success: true, data: { orderIds: [orderId], alreadyDispatched: true } };
    }
    if (order.order_status !== 'ready') {
      return { success: false, error: 'Order is not ready for pickup yet' };
    }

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
      const { data: failure, error: failErr } = await tenantDb(tenantId).rpc(
        'record_pickup_code_failure',
        {
          p_order_id: orderId,
          p_max_attempts: PICKUP_CODE_MAX_ATTEMPTS,
          p_lockout_seconds: PICKUP_CODE_LOCKOUT_SECONDS,
        },
      );

      if (failErr) {
        logger.error('[verifyRiderPickupCode] failure RPC failed:', failErr);
        return { success: false, error: 'Incorrect pickup code' };
      }

      const rawAttemptRow = Array.isArray(failure) ? failure[0] : failure;
      const attemptRow = rawAttemptRow as unknown as {
        locked_until?: string | null;
        attempts?: number | null;
      } | null;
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

    const soloMetricsPayload = order.batch_id
      ? await soloMetricsForInvalidPrePickupBatch(order.batch_id, tenantId)
      : null;
    const { data: dispatched, error: dispatchErr } = soloMetricsPayload
      ? await tenantDb(tenantId).rpc('verify_order_pickup_code_v2', {
          p_order_id: orderId,
          p_rider_id: riderId,
          p_solo_metrics: soloMetricsPayload,
        })
      : await tenantDb(tenantId).rpc('verify_order_pickup_code', {
          p_order_id: orderId,
          p_rider_id: riderId,
        });

    if (dispatchErr) {
      logger.error('[verifyRiderPickupCode] per-parcel verify RPC failed:', dispatchErr);
      return { success: false, error: 'Could not confirm pickup' };
    }

    const rows = (Array.isArray(dispatched) ? dispatched : dispatched ? [dispatched] : []) as unknown as {
      order_id: string;
      dispatched: boolean;
      reason?: string;
    }[];
    if (rows.length === 0 || rows.some((row) => !row.dispatched)) {
      const reason = rows.find((row) => !row.dispatched)?.reason;
      if (reason === 'invalid_payout') {
        return {
          success: false,
          error: 'Could not confirm pickup — order details are incomplete. Please try again.',
        };
      }
      if (reason === 'stale_offer' || reason === 'conflict') {
        return { success: false, error: 'Order state changed. Please try again.' };
      }
      return { success: false, error: 'Order is not ready to dispatch' };
    }

    const orderIds = rows.filter((row) => row.dispatched).map((row) => row.order_id);
    const confirmedHasPolyline = Boolean(
      (order as { route_polyline?: string | null }).route_polyline,
    );
    for (const id of orderIds) {
      revalidatePath(`/track/order/${id}`);
      // The confirmed order's polyline was almost always fetched when it was
      // dispatched to the rider; rebuilding it adds a serial latency to the
      // confirm response. Other batch legs still rebuild.
      if (id !== orderId || !confirmedHasPolyline) {
        await ensureOrderRoutePolyline(id);
      }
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

  // #148: prefer the frozen rider_earning stored at placement; only a legacy
  // row with null/0 rider_earning falls back to its stored delivery_fee.
  // Matches deliver_order SQL RPC priority.
  const storedEarning = order.rider_earning != null ? Number(order.rider_earning) : null;
  const storedFee = order.delivery_fee != null ? Number(order.delivery_fee) : null;
  const deliveryEarning = storedEarning != null && Number.isFinite(storedEarning) && storedEarning > 0
    ? storedEarning
    : (storedFee != null && Number.isFinite(storedFee) && storedFee > 0 ? storedFee : null);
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

/**
 * #214: rider auth + active tenant for the customer-unavailable wait journey.
 *
 * Deliberately does NOT pre-validate location/status/ownership with the app
 * clock: the tenant-scoped RPCs are the single authority using the DB clock.
 */
async function authorizeCustomerUnavailableRider(
  sessionToken: string,
  orderId: string,
  riderId: string,
): Promise<{ ok: true; tenantId: string } | { ok: false; error: string }> {
  if (!isValidUUID(orderId)) return { ok: false, error: 'Invalid order ID' };
  if (!isValidUUID(riderId)) return { ok: false, error: 'Invalid rider ID' };

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) return { ok: false, error: session.error ?? 'Unauthorized' };
  if (!session.session || session.session.id !== riderId) {
    return { ok: false, error: 'Unauthorized: rider session does not match' };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) return { ok: false, error: riderCheck.error ?? 'Unauthorized' };
  if (!riderCheck.membership) return { ok: false, error: RIDER_NOT_MEMBER_ERROR };
  return { ok: true, tenantId: riderCheck.membership.restaurantId };
}

/**
 * Non-blocking urgent-alert dispatch kick. The DB outbox row is already
 * committed by start_customer_unavailable_wait; the daily cron remains the
 * fallback if `after()` is unavailable or the worker fails.
 */
function kickCustomerUnavailableAlertSafe(): void {
  try {
    if (typeof after === 'function') {
      after(async () => {
        try {
          const { runWhatsAppOutbox } = await import('@/lib/whatsappOutbox');
          await runWhatsAppOutbox(5);
        } catch (kickErr) {
          logger.warn(
            '[afterKick:customerUnavailableAlert] Worker kick error (non-fatal):',
            kickErr,
          );
        }
      });
    }
  } catch {
    // Outside a request scope — daily cron remains the fallback.
  }
}

/** #214: record arrival at the customer location (DB clock, <=60s, <=200m). */
export async function recordCustomerArrival(
  sessionToken: string,
  orderId: string,
  riderId: string,
) {
  const auth = await authorizeCustomerUnavailableRider(sessionToken, orderId, riderId);
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const { data, error } = await tenantDb(auth.tenantId).rpc('record_customer_arrival', {
      p_order_id: orderId,
      p_rider_id: riderId,
    });
    if (error) {
      logger.error('[recordCustomerArrival] RPC failed:', error);
      return { success: false, error: 'Could not record arrival. Please try again.' };
    }
    const row = firstRow<{
      result?: string;
      reason?: string | null;
      arrival_at?: string | null;
      arrival_lat?: number | null;
      arrival_lng?: number | null;
    }>(data);
    if (!row || row.result !== 'ok') {
      const reason = row?.reason ?? null;
      return {
        success: false,
        error: customerUnavailableRefusalMessage(reason),
        reason: reason ?? undefined,
      };
    }
    revalidatePath('/rider/dashboard');
    return {
      success: true,
      data: {
        arrivalAt: row.arrival_at ?? '',
        arrivalLat: row.arrival_lat ?? null,
        arrivalLng: row.arrival_lng ?? null,
      },
    };
  } catch (err) {
    logger.error('[recordCustomerArrival] failed:', err);
    return { success: false, error: 'Could not record arrival. Please try again.' };
  }
}

/** #214: append a call attempt to the per-order ledger (rate limited). */
export async function recordCustomerCallAttempt(
  sessionToken: string,
  orderId: string,
  riderId: string,
) {
  const auth = await authorizeCustomerUnavailableRider(sessionToken, orderId, riderId);
  if (!auth.ok) return { success: false, error: auth.error };

  const orderLimit = rateLimit(`customer_call_order_${orderId}`, 12);
  const riderLimit = rateLimit(`customer_call_rider_${riderId}`, 12);
  if (!orderLimit.allowed || !riderLimit.allowed) {
    return { success: false, error: 'Too many attempts. Try again shortly.' };
  }

  try {
    const { data, error } = await tenantDb(auth.tenantId).rpc('record_customer_call_attempt', {
      p_order_id: orderId,
      p_rider_id: riderId,
    });
    if (error) {
      logger.error('[recordCustomerCallAttempt] RPC failed:', error);
      return { success: false, error: 'Could not record call attempt. Please try again.' };
    }
    const row = firstRow<{
      result?: string;
      reason?: string | null;
      attempt_id?: string;
      sequence?: number;
      attempted_at?: string;
      attempt_count?: number;
    }>(data);
    if (!row || row.result !== 'recorded') {
      const reason = row?.reason ?? null;
      return {
        success: false,
        error: customerUnavailableRefusalMessage(reason),
        reason: reason ?? undefined,
      };
    }
    revalidatePath('/rider/dashboard');
    return {
      success: true,
      data: {
        attemptId: row.attempt_id ?? '',
        sequence: Number(row.sequence ?? 0),
        attemptedAt: row.attempted_at ?? '',
        attemptCount: Number(row.attempt_count ?? 0),
      },
    };
  } catch (err) {
    logger.error('[recordCustomerCallAttempt] failed:', err);
    return { success: false, error: 'Could not record call attempt. Please try again.' };
  }
}

/**
 * #214: start (or return) the one idempotent 7-minute wait. Requires arrival +
 * >=1 call attempt in SQL; a new case seeds the urgent alert outbox row and
 * kicks dispatch without blocking the response.
 */
export async function startCustomerUnavailableWait(
  sessionToken: string,
  orderId: string,
  riderId: string,
) {
  const auth = await authorizeCustomerUnavailableRider(sessionToken, orderId, riderId);
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const { data, error } = await tenantDb(auth.tenantId).rpc(
      'start_customer_unavailable_wait',
      {
        p_order_id: orderId,
        p_rider_id: riderId,
      },
    );
    if (error) {
      logger.error('[startCustomerUnavailableWait] RPC failed:', error);
      return {
        success: false,
        error: 'Could not start the customer-unavailable wait. Please try again.',
      };
    }
    const row = firstRow<{
      result?: string;
      reason?: string | null;
      case_id?: string | null;
      status?: string | null;
      outcome?: string | null;
      wait_started_at?: string | null;
      wait_expires_at?: string | null;
      declared_at?: string | null;
      resolved_at?: string | null;
      alert_status?: string | null;
    }>(data);
    if (!row || (row.result !== 'started' && row.result !== 'existing')) {
      const reason = row?.reason ?? null;
      return {
        success: false,
        error: customerUnavailableRefusalMessage(reason),
        reason: reason ?? undefined,
      };
    }
    if (row.result === 'started') kickCustomerUnavailableAlertSafe();
    revalidatePath('/rider/dashboard');
    revalidatePath(`/track/order/${orderId}`);
    return {
      success: true,
      data: {
        caseId: row.case_id ?? '',
        status: row.status ?? 'active',
        outcome: row.outcome ?? null,
        waitStartedAt: row.wait_started_at ?? '',
        waitExpiresAt: row.wait_expires_at ?? '',
        declaredAt: row.declared_at ?? null,
        resolvedAt: row.resolved_at ?? null,
        alertStatus: row.alert_status ?? null,
        alertState: alertStateFor(row.alert_status),
        existing: row.result === 'existing',
      },
    };
  } catch (err) {
    logger.error('[startCustomerUnavailableWait] failed:', err);
    return {
      success: false,
      error: 'Could not start the customer-unavailable wait. Please try again.',
    };
  }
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
export async function getRiderDashboardData(
  sessionToken: string,
  riderId: string,
): Promise<RiderDashboardData> {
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

  return readRiderDashboardData(riderId);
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

export interface RiderOffersResult {
  success: boolean;
  data?: OrderRecord[];
  secondOrderOffer?: SecondOrderOffer | null;
  error?: string;
}

export async function getOffersForRider(
  sessionToken: string
): Promise<RiderOffersResult> {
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
          current_location?: unknown;
          location_updated_at?: string | null;
        } | null; error: unknown }> } };
      };
    })
      .from('riders')
      .select('is_online, order_returns(id, status, restaurant_id), rider_memberships(id, restaurant_id, status), current_location, location_updated_at')
      .eq('id', riderId)
      .single();

    if (riderErr || !riderRow) {
      logger.error('getOffersForRider rider fetch failed:', riderErr);
      return { success: false, error: 'Invalid session' };
    }

    if (riderRow.is_online === false) {
      return { success: true, data: [], secondOrderOffer: null };
    }

    // S2-03: offers are scoped to the rider's active membership tenant. No
    // membership means no safe tenant, so the feed is empty.
    const membership = pickActiveRiderMembership(riderRow.rider_memberships);
    if (!membership) {
      return { success: true, data: [], secondOrderOffer: null };
    }
    const tenantId = membership.restaurantId;

    // S2-07: no new offers while this tenant's food-return handback is pending.
    if (riderHasPendingReturnAtTenant(riderRow, tenantId)) {
      return { success: true, data: [], secondOrderOffer: null };
    }

    // #205: read the tenant's automatic-batching switch fresh on every poll so
    // an owner's saved change applies on the next refresh. First-order offers
    // are unaffected when off.
    const batchingEnabled = await isAutomaticBatchingEnabled(tenantId);

    // Tenant-scoped active orders: another restaurant's orders never count
    // toward this tenant's offer pairing or cap.
    const { data: activeOrders, error: activeErr } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, rider_id, restaurant_id, batch_id, lat, lng, distance_km, duration_seconds, prep_deadline, accepted_at, rider_accepted_at, created_at, eta_minutes, rider_earning, rider_peak_pay, rapido_booked_at, pickup_otp_verified_at, rider_started_at, pickup_issue_at, food_ready_at')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantId)
      .not('order_status', 'in', '("delivered","cancelled")')
      .limit(2);

    if (activeErr) {
      logger.error('getOffersForRider active orders failed:', activeErr);
      return { success: false, error: activeErr.message };
    }

    const active = ((activeOrders as unknown as SecondOrderOrderRow[] | null) || []);
    if (active.length >= 2) {
      return { success: true, data: [], secondOrderOffer: null };
    }

    if (active.length === 1 && !batchingEnabled) {
      return { success: true, data: [], secondOrderOffer: null };
    }

    let offerNowMs: number | null = null;
    if (active.length === 1) {
      const activeRow = active[0];
      // Ready-only automatic batching: only a single ready, uncollected,
      // not-pickup-started active order can receive a second-order offer.
      if (
        activeRow.restaurant_id !== tenantId ||
        !isActiveOrderEligibleForSecondOrder(activeRow, new Set())
      ) {
        return { success: true, data: [], secondOrderOffer: null };
      }
      const riderLocation = toRiderLocationSnapshot(
        riderRow.current_location,
        riderRow.location_updated_at,
      );
      offerNowMs = (await getDbNow()).getTime();
      if (!isRiderLocationFresh(riderLocation, offerNowMs)) {
        return { success: true, data: [], secondOrderOffer: null };
      }
    }

    const { data: candidatesRaw, error: candErr } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, rider_id, restaurant_id, batch_id, lat, lng, distance_km, duration_seconds, prep_deadline, accepted_at, rider_accepted_at, created_at, eta_minutes, rider_earning, rider_peak_pay, rapido_booked_at, pickup_otp_verified_at, rider_started_at, pickup_issue_at, food_ready_at')
      .eq('restaurant_id', tenantId)
      .is('rider_id', null)
      .is('rapido_booked_at', null)
      .is('pickup_issue_at', null)
      .in('order_status', ['preparing', 'ready'])
      .order('created_at', { ascending: true });

    if (candErr) {
      logger.error('getOffersForRider candidate fetch failed:', candErr);
      return { success: false, error: candErr.message };
    }

    let candidates = ((candidatesRaw as unknown as OrderRecord[]) || []).filter(o => !isOrderStale(o as unknown as { prep_deadline?: string | null; created_at?: string | null }));
    candidates = candidates.filter(o => (o as unknown as { lat: number | null; lng: number | null }).lat != null && (o as unknown as { lat: number | null; lng: number | null }).lng != null);
    candidates = candidates.filter(o => (o as unknown as { rapido_booked_at?: string | null }).rapido_booked_at == null);

    // tenantDb adds the restaurant_id predicate; the rider id narrows it to
    // this rider's own rejections at the active tenant.
    const { data: rejectionsData } = await tenantDb(tenantId)
      .select('rider_offer_rejections', 'order_id, rejected_at')
      .eq('rider_id', riderId);
    const rejections = Array.isArray(rejectionsData)
      ? (rejectionsData as unknown as RiderOfferRejectionRow[])
      : [];

    if (active.length === 0) {
      let soloCandidates = candidates;
      if (rejections.length > 0) {
        const nowMs = (await getDbNow()).getTime();
        const cooldownMs = OFFER_REJECT_COOLDOWN_SECONDS * 1000;
        const rejectedSet = new Set<string>();
        for (const r of rejections) {
          const ts = new Date(r.rejected_at).getTime();
          if (!Number.isNaN(ts) && nowMs - ts < cooldownMs) {
            rejectedSet.add(r.order_id);
          }
        }
        if (rejectedSet.size > 0) {
          soloCandidates = soloCandidates.filter(c => !rejectedSet.has(c.id));
        }
      }

      const needsPayoutFallback = soloCandidates.some(
        (c) =>
          (c as unknown as { rider_earning?: number | null; distance_km?: number | null }).rider_earning == null &&
          typeof (c as unknown as { distance_km?: number | null }).distance_km === 'number',
      );
      const offerPayoutConfig = needsPayoutFallback ? await getRiderPayoutConfig(tenantId) : null;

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
        if (order.rider_earning != null && Number.isFinite(Number(order.rider_earning))) {
          proj.rider_earning = Number(order.rider_earning);
        } else if (typeof order.distance_km === 'number' && offerPayoutConfig) {
          proj.rider_earning = calculateTripPayout(order.distance_km, offerPayoutConfig, {
            placedAt: typeof order.created_at === 'string' ? order.created_at : undefined,
          }).total;
        }
        return proj;
      };

      return {
        success: true,
        data: soloCandidates.map((c) =>
          projectOfferForRider(c as unknown as Record<string, unknown>)
        ) as unknown as OrderRecord[],
        secondOrderOffer: null,
      };
    }

    // One active order: compute the best compatible ready-only second-order
    // offer within this tenant.
    const activeRow = active[0];
    const tripStartIso = activeTripStartIso(activeRow);
    let candidateRows = candidates
      .map(c => c as unknown as SecondOrderOrderRow)
      .filter(c =>
        isCandidateOrderEligibleForSecondOrder(c, activeRow.restaurant_id, new Set()),
      )
      .filter(c => !isCandidateRejectedForCurrentTrip(rejections, c.id, tripStartIso));
    if (candidateRows.length === 0) {
      return { success: true, data: [], secondOrderOffer: null };
    }

    const pickupOrderIds = [activeRow.id, ...candidateRows.map(c => c.id)];
    const { data: pickupRows, error: pickupErr } = await tenantDb(tenantId)
      .select('order_pickup_codes', 'order_id, closed_at')
      .in('order_id', pickupOrderIds);
    if (pickupErr) {
      logger.error('getOffersForRider pickup-code fetch failed:', pickupErr);
      return { success: true, data: [], secondOrderOffer: null };
    }
    const closedCodes = closedPickupCodeIds(
      pickupRows as unknown as ClosedPickupCodeRow[] | null,
    );
    if (!isActiveOrderEligibleForSecondOrder(activeRow, closedCodes)) {
      return { success: true, data: [], secondOrderOffer: null };
    }
    candidateRows = candidateRows.filter(c =>
      isCandidateOrderEligibleForSecondOrder(c, activeRow.restaurant_id, closedCodes),
    );
    if (candidateRows.length === 0) {
      return { success: true, data: [], secondOrderOffer: null };
    }

    let restaurant: { lat: number; lng: number };
    try {
      restaurant = await getTenantRestaurantCoordinates(tenantId);
    } catch (coordErr) {
      logger.warn('getOffersForRider tenant coordinates unavailable:', coordErr);
      return { success: true, data: [], secondOrderOffer: null };
    }
    const payoutConfig = await getRiderPayoutConfig(tenantId);
    const riderLocation = toRiderLocationSnapshot(
      riderRow.current_location,
      riderRow.location_updated_at,
    );
    const offer = selectBestSecondOrderOffer({
      activeOrder: toOrderSnapshot(activeRow),
      candidateOrders: candidateRows.map(toOrderSnapshot),
      riderLocation,
      restaurant,
      nowMs: offerNowMs ?? (await getDbNow()).getTime(),
      payoutConfig,
      resolveLeg: resolveCachedOrEstimatedLeg,
    });

    return { success: true, data: [], secondOrderOffer: offer };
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

    const dbNow = await getDbNow();
    const nowIso = dbNow.toISOString();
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
      const cutoff = new Date(dbNow.getTime() - 24 * 60 * 60 * 1000).toISOString();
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

export type SecondOrderOfferFailureCode =
  | 'INVALID_REQUEST'
  | 'STALE_OFFER'
  | 'CHANGED_PAYOUT'
  | 'REFUSED'
  | 'CONFLICT';

export interface AcceptSecondOrderOfferResult {
  success: boolean;
  code?: SecondOrderOfferFailureCode;
  reason?: string;
  refresh?: boolean;
  error?: string;
  data?: {
    batchId: string;
    orderIds: string[];
    stopOrder: [string, string];
    combinedPayout: number;
    currentEarning: number;
    additionalEarning: number;
    firstStopPayout: SecondOrderOffer['firstStopPayout'];
    secondStopPayout: SecondOrderOffer['secondStopPayout'];
  };
}

function staleOfferResult(
  error = 'This offer is no longer available. Refreshing the latest offer.',
): AcceptSecondOrderOfferResult {
  return { success: false, code: 'STALE_OFFER', refresh: true, error };
}

function mapRpcRefusal(reason: string | null | undefined): AcceptSecondOrderOfferResult {
  switch (reason) {
    case 'batching_disabled':
      return { ...staleOfferResult(), reason: 'batching_disabled' };
    case 'stale_active':
    case 'stale_location':
    case 'stale_offer':
    case 'active_not_found':
    case 'active_unavailable':
    case 'candidate_not_found':
    case 'candidate_unavailable':
      return staleOfferResult('This offer changed. Refreshing the latest offer.');
    case 'suppressed':
      return {
        success: false,
        code: 'REFUSED',
        reason: 'suppressed',
        refresh: true,
        error: 'This offer was declined for your current trip.',
      };
    case 'rider_not_found':
    case 'rider_ineligible':
      return {
        success: false,
        code: 'REFUSED',
        reason: reason ?? 'rider_ineligible',
        refresh: true,
        error: 'You are not eligible for this offer right now.',
      };
    case 'pickup_started':
      return {
        success: false,
        code: 'REFUSED',
        reason: 'pickup_started',
        refresh: true,
        error: 'Pickup has already started for one of these orders.',
      };
    case 'invalid_state':
    case 'already_batched':
    case 'capacity':
    case 'restaurant_mismatch':
      return {
        success: false,
        code: 'REFUSED',
        reason: reason ?? 'invalid_state',
        refresh: true,
        error: 'The order state changed. Refreshing the latest offer.',
      };
    case 'invalid_stop_order':
      return staleOfferResult('The offer sequence changed. Refreshing the latest offer.');
    case 'invalid_payout':
      return {
        success: false,
        code: 'CONFLICT',
        reason: 'invalid_payout',
        refresh: true,
        error: 'Could not accept this offer — order details need refreshing. Please try again.',
      };
    default:
      return {
        success: false,
        code: 'CONFLICT',
        reason: reason ?? 'conflict',
        refresh: true,
        error: 'Could not accept this offer. Please try again.',
      };
  }
}

interface AcceptSecondOrderRpcRow {
  accepted?: boolean | null;
  batch_id?: string | null;
  order_ids?: string[] | null;
  stop_order?: unknown;
  reason?: string | null;
}

/**
 * Explicit second-order acceptance contract. Recomputes compatibility and
 * quote against current tenant-scoped DB state, compares them with the
 * displayed offer, and calls the atomic DB RPC. Never silently accepts the
 * candidate as a solo order on rejection/staleness.
 */
export async function acceptSecondOrderOffer(
  sessionToken: string,
  riderId: string,
  offeredOffer: SecondOrderOffer,
): Promise<AcceptSecondOrderOfferResult> {
  if (!isValidUUID(riderId) || !isValidSecondOrderOfferPayload(offeredOffer, isValidUUID)) {
    return {
      success: false,
      code: 'INVALID_REQUEST',
      refresh: false,
      error: 'Invalid second-order offer request',
    };
  }

  const session = await verifyRiderToken(sessionToken);
  if (!session.success) {
    return {
      success: false,
      code: 'INVALID_REQUEST',
      refresh: false,
      error: session.error || 'Invalid session',
    };
  }
  if (!session.session || session.session.id !== riderId) {
    return {
      success: false,
      code: 'INVALID_REQUEST',
      refresh: false,
      error: 'Unauthorized: rider session does not match',
    };
  }

  const riderCheck = await verifyRiderExists(riderId, sessionToken);
  if (!riderCheck.success) {
    return {
      success: false,
      code: 'INVALID_REQUEST',
      refresh: false,
      error: riderCheck.error || 'Unauthorized',
    };
  }
  // Tenant comes from the rider's active membership / token claim, never from
  // request body or query. No active membership => no safe tenant.
  const membership = riderCheck.membership;
  if (!membership) {
    return {
      success: false,
      code: 'REFUSED',
      reason: 'rider_ineligible',
      refresh: false,
      error: RIDER_NOT_MEMBER_ERROR,
    };
  }
  const tenantId = membership.restaurantId;

  // #205: when the tenant's owner switched automatic batching off, refuse
  // before touching offer state or writing anything. The DB RPC re-checks the
  // switch under the settings row lock inside its transaction.
  if (!(await isAutomaticBatchingEnabled(tenantId))) {
    return { ...staleOfferResult(), reason: 'batching_disabled' };
  }

  try {
    const { data: riderRow, error: riderErr } = await supabaseAdmin
      .from('riders')
      .select('phone, is_online, is_active, order_returns(id, status, restaurant_id), current_location, location_updated_at')
      .eq('id', riderId)
      .single();
    if (riderErr || !riderRow) {
      logger.error('[acceptSecondOrderOffer] rider fetch failed:', riderErr);
      return staleOfferResult();
    }
    if (riderRow.is_online === false) {
      return {
        success: false,
        code: 'REFUSED',
        reason: 'rider_offline',
        refresh: false,
        error: 'Rider is offline',
      };
    }
    // Temporary saas deviation (ADR 0005): no outstanding_penalty_debt column
    // yet; a pending return at this tenant blocks acceptance.
    if (riderHasPendingReturnAtTenant(riderRow, tenantId)) {
      return {
        success: false,
        code: 'REFUSED',
        reason: 'rider_ineligible',
        refresh: false,
        error: 'You are not eligible for this offer right now.',
      };
    }

    const { data: activeRows, error: activeErr } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, rider_id, restaurant_id, batch_id, lat, lng, distance_km, duration_seconds, prep_deadline, accepted_at, rider_accepted_at, created_at, eta_minutes, rider_earning, rider_peak_pay, rapido_booked_at, pickup_otp_verified_at, rider_started_at, pickup_issue_at, food_ready_at')
      .eq('rider_id', riderId)
      .eq('restaurant_id', tenantId)
      .not('order_status', 'in', '("delivered","cancelled")')
      .limit(2);
    if (activeErr) {
      logger.error('[acceptSecondOrderOffer] active order fetch failed:', activeErr);
      return {
        success: false,
        code: 'CONFLICT',
        refresh: true,
        error: 'Could not verify your current trip. Please try again.',
      };
    }
    const activeList = (activeRows as unknown as SecondOrderOrderRow[] | null) || [];
    if (
      activeList.length !== 1 ||
      activeList[0].id !== offeredOffer.activeOrderId ||
      activeList[0].restaurant_id !== tenantId
    ) {
      return staleOfferResult();
    }
    const activeRow = activeList[0];
    if (!isActiveOrderEligibleForSecondOrder(activeRow, new Set())) {
      return staleOfferResult();
    }

    // Cross-tenant candidate ids are indistinguishable from missing ids.
    const { data: candidateData, error: candidateErr } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, rider_id, restaurant_id, batch_id, lat, lng, distance_km, duration_seconds, prep_deadline, accepted_at, rider_accepted_at, created_at, eta_minutes, rider_earning, rider_peak_pay, rapido_booked_at, pickup_otp_verified_at, rider_started_at, pickup_issue_at, food_ready_at')
      .eq('id', offeredOffer.candidateOrderId)
      .eq('restaurant_id', tenantId)
      .single();
    if (candidateErr || !candidateData) {
      return staleOfferResult();
    }
    const candidateRow = candidateData as unknown as SecondOrderOrderRow;
    if (
      isOrderStale(candidateRow as unknown as { prep_deadline?: string | null; created_at?: string | null }) ||
      !isCandidateOrderEligibleForSecondOrder(candidateRow, activeRow.restaurant_id, new Set())
    ) {
      return staleOfferResult();
    }

    const { data: rejectionsData, error: rejectionsErr } = await tenantDb(tenantId)
      .select('rider_offer_rejections', 'order_id, rejected_at')
      .eq('rider_id', riderId);
    if (rejectionsErr) {
      logger.error('[acceptSecondOrderOffer] rejection fetch failed:', rejectionsErr);
      return {
        success: false,
        code: 'CONFLICT',
        refresh: true,
        error: 'Could not verify offer state. Please try again.',
      };
    }
    const rejections = Array.isArray(rejectionsData)
      ? (rejectionsData as unknown as RiderOfferRejectionRow[])
      : [];
    if (isCandidateRejectedForCurrentTrip(rejections, candidateRow.id, activeTripStartIso(activeRow))) {
      return mapRpcRefusal('suppressed');
    }

    const { data: pickupRows, error: pickupErr } = await tenantDb(tenantId)
      .select('order_pickup_codes', 'order_id, closed_at')
      .in('order_id', [activeRow.id, candidateRow.id]);
    if (pickupErr) {
      logger.error('[acceptSecondOrderOffer] pickup-code fetch failed:', pickupErr);
      return {
        success: false,
        code: 'CONFLICT',
        refresh: true,
        error: 'Could not verify pickup state. Please try again.',
      };
    }
    const closedCodes = closedPickupCodeIds(
      pickupRows as unknown as ClosedPickupCodeRow[] | null,
    );
    if (
      !isActiveOrderEligibleForSecondOrder(activeRow, closedCodes) ||
      !isCandidateOrderEligibleForSecondOrder(candidateRow, activeRow.restaurant_id, closedCodes)
    ) {
      return staleOfferResult();
    }

    let restaurant: { lat: number; lng: number };
    try {
      restaurant = await getTenantRestaurantCoordinates(tenantId);
    } catch (coordErr) {
      logger.error('[acceptSecondOrderOffer] tenant coordinates unavailable:', coordErr);
      return {
        success: false,
        code: 'CONFLICT',
        refresh: true,
        error: 'Could not verify this offer. Please try again.',
      };
    }
    const payoutConfig = await getRiderPayoutConfig(tenantId);
    const riderLocation = toRiderLocationSnapshot(
      riderRow.current_location,
      riderRow.location_updated_at,
    );
    const activeOrderSnapshot = toOrderSnapshot(activeRow);
    const candidateOrderSnapshot = toOrderSnapshot(candidateRow);
    const evaluation = evaluateAutomaticBatch({
      activeOrder: activeOrderSnapshot,
      candidateOrder: candidateOrderSnapshot,
      riderLocation,
      restaurant,
      nowMs: (await getDbNow()).getTime(),
      payoutConfig,
      resolveLeg: resolveCachedOrEstimatedLeg,
    });
    if (!evaluation.compatible) {
      return staleOfferResult('This offer is no longer compatible. Refreshing the latest offer.');
    }
    const recomputed = evaluation.offer;

    if (
      offeredOffer.stopOrder[0] !== recomputed.stopOrder[0] ||
      offeredOffer.stopOrder[1] !== recomputed.stopOrder[1] ||
      offeredOffer.firstOrderId !== recomputed.firstOrderId ||
      offeredOffer.secondOrderId !== recomputed.secondOrderId ||
      offeredOffer.version !== recomputed.version ||
      !secondOrderOfferRouteEqual(offeredOffer.route, recomputed.route) ||
      !secondOrderOfferDeadlinesEqual(offeredOffer, recomputed)
    ) {
      return staleOfferResult();
    }
    if (!secondOrderOfferQuoteMatches(offeredOffer, recomputed)) {
      return {
        success: false,
        code: 'CHANGED_PAYOUT',
        reason: 'payout_changed',
        refresh: true,
        error: 'The payout changed. Refreshing the latest offer.',
      };
    }

    const tripDistanceKm =
      recomputed.route.legs.riderToRestaurant.distanceKm +
      recomputed.route.legs.restaurantToFirstStop.distanceKm +
      recomputed.route.legs.firstStopToSecondStop.distanceKm;

    const acceptArgs = {
      p_rider_id: riderId,
      p_active_order_id: activeRow.id,
      p_candidate_order_id: candidateRow.id,
      p_first_order_id: recomputed.firstOrderId,
      p_second_order_id: recomputed.secondOrderId,
      p_first_base_pay: recomputed.firstStopPayout.basePay,
      p_first_return_pay: recomputed.firstStopPayout.returnPay,
      p_second_base_pay: recomputed.secondStopPayout.basePay,
      p_second_return_pay: recomputed.secondStopPayout.returnPay,
      p_expected_active_status: activeOrderSnapshot.orderStatus ?? null,
      p_expected_active_distance_km: activeOrderSnapshot.distanceKm,
      p_expected_active_duration_seconds: activeOrderSnapshot.durationSeconds,
      p_expected_active_lat: activeOrderSnapshot.lat,
      p_expected_active_lng: activeOrderSnapshot.lng,
      p_expected_active_prep_deadline: activeOrderSnapshot.prepDeadline,
      p_expected_active_accepted_at: activeOrderSnapshot.acceptedAt ?? null,
      p_expected_active_rider_accepted_at: activeOrderSnapshot.riderAcceptedAt ?? null,
      p_expected_active_created_at: activeOrderSnapshot.createdAt ?? null,
      p_expected_active_eta_minutes: activeOrderSnapshot.etaMinutes ?? null,
      p_expected_active_rider_earning: activeOrderSnapshot.riderEarning ?? null,
      p_expected_active_rider_peak_pay: activeOrderSnapshot.riderPeakPay ?? null,
      p_expected_candidate_status: candidateOrderSnapshot.orderStatus ?? null,
      p_expected_candidate_distance_km: candidateOrderSnapshot.distanceKm,
      p_expected_candidate_duration_seconds: candidateOrderSnapshot.durationSeconds,
      p_expected_candidate_lat: candidateOrderSnapshot.lat,
      p_expected_candidate_lng: candidateOrderSnapshot.lng,
      p_expected_candidate_prep_deadline: candidateOrderSnapshot.prepDeadline,
      p_expected_candidate_accepted_at: candidateOrderSnapshot.acceptedAt ?? null,
      p_expected_candidate_created_at: candidateOrderSnapshot.createdAt ?? null,
      p_expected_candidate_eta_minutes: candidateOrderSnapshot.etaMinutes ?? null,
      p_expected_candidate_rider_earning: candidateOrderSnapshot.riderEarning ?? null,
      p_expected_candidate_rider_peak_pay: candidateOrderSnapshot.riderPeakPay ?? null,
      p_expected_rider_location_lat: riderLocation.lat ?? null,
      p_expected_rider_location_lng: riderLocation.lng ?? null,
      p_expected_rider_location_updated_at:
        typeof riderRow.location_updated_at === 'string' ? riderRow.location_updated_at : null,
      p_expected_base_rate_per_km: payoutConfig.perKmRate,
      p_expected_return_pay_enabled: Boolean(payoutConfig.returnPayEnabled),
      p_expected_return_pay_per_km:
        payoutConfig.returnPayPerKm ?? DEFAULT_RETURN_PAY_PER_KM,
      p_expected_peak_pay_enabled: Boolean(payoutConfig.peakPayEnabled),
      p_expected_peak_pay_start: payoutConfig.peakPayStart ?? null,
      p_expected_peak_pay_end: payoutConfig.peakPayEnd ?? null,
      p_expected_peak_pay_amount:
        payoutConfig.peakPayAmount ?? DEFAULT_PEAK_PAY_AMOUNT,
      p_trip_distance_km: Math.round(tripDistanceKm * 100) / 100,
    };

    // tenantDb injects p_restaurant_id (tenant assertion) and requires the
    // RPC to be registered in TENANT_RPCS.
    const { data: rpcData, error: rpcError } = await tenantDb(tenantId).rpc(
      'accept_second_order_batch_v2',
      acceptArgs,
    );

    if (rpcError) {
      logger.error('[acceptSecondOrderOffer] RPC failed:', rpcError);
      return {
        success: false,
        code: 'CONFLICT',
        reason: 'rpc_error',
        refresh: true,
        error: 'Could not accept this offer — the order state changed. Refreshing the latest offer.',
      };
    }

    const rpcRows = (Array.isArray(rpcData) ? rpcData : rpcData ? [rpcData] : []) as unknown as AcceptSecondOrderRpcRow[];
    const row = rpcRows[0];
    if (!row) {
      return {
        success: false,
        code: 'CONFLICT',
        reason: 'empty_rpc_response',
        refresh: true,
        error: 'Could not accept this offer. Please try again.',
      };
    }
    if (!row.accepted) {
      return mapRpcRefusal(row.reason);
    }
    if (!row.batch_id) {
      return {
        success: false,
        code: 'CONFLICT',
        reason: 'missing_batch_id',
        refresh: true,
        error: 'Could not accept this offer. Please try again.',
      };
    }

    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    revalidatePath(`/track/order/${activeRow.id}`);
    revalidatePath(`/track/order/${candidateRow.id}`);

    return {
      success: true,
      data: {
        batchId: row.batch_id,
        orderIds: Array.isArray(row.order_ids) ? row.order_ids : [...recomputed.stopOrder],
        stopOrder: recomputed.stopOrder,
        combinedPayout: recomputed.combinedPayout,
        currentEarning: recomputed.currentEarning,
        additionalEarning: recomputed.additionalEarning,
        firstStopPayout: recomputed.firstStopPayout,
        secondStopPayout: recomputed.secondStopPayout,
      },
    };
  } catch (err) {
    logger.error('[acceptSecondOrderOffer] unexpected error:', err);
    return {
      success: false,
      code: 'CONFLICT',
      reason: 'unexpected_error',
      refresh: true,
      error: 'Could not accept this offer. Please try again.',
    };
  }
}

export type {
  ActivityOrder,
  EarningsBucket,
  EarningsDay,
  EarningsWeek,
  PenaltyItem,
  RiderEarningsResponse,
  RiderEarningsSettlement,
  RiderEarningsSummary,
} from '@/lib/riderEarningsRead';

async function resolveRiderReadTenant(
  riderCheck: { membership?: ActiveRiderMembership | null },
): Promise<{ success: true; tenantId: string | null } | { success: false; error: string }> {
  try {
    const ctx = await resolveOrderTenant();
    if (ctx?.source === 'path') {
      return { success: true, tenantId: ctx.tenantId };
    }
    return {
      success: true,
      tenantId: riderCheck.membership?.restaurantId ?? ctx?.tenantId ?? null,
    };
  } catch (err) {
    logger.error('rider read: tenant resolution failed', err);
    return { success: false, error: 'Unknown restaurant' };
  }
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
  const tenant = await resolveRiderReadTenant(riderCheck);
  if (!tenant.success) {
    return { success: false, error: tenant.error };
  }

  return readRiderEarningsHistory(riderId, tenant.tenantId);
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

  const tenant = await resolveRiderReadTenant(riderCheck);
  if (!tenant.success) return { success: false, error: tenant.error, data: [] };
  if (!tenant.tenantId) {
    return { success: false, error: 'No active restaurant membership', data: [] };
  }

  try {
    const rows = await readRider24HHistory(riderId, tenant.tenantId);
    return { success: true, data: rows };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch history';
    return { success: false, error: message, data: [] };
  }
}

// ─── #216: customer-unavailable evidence ────────────────────────────────────

interface CustomerUnavailableCaseLookupRow {
  id: string;
  order_id?: string;
  rider_id: string;
  status: string;
  outcome?: string | null;
  wait_started_at?: string | null;
  wait_expires_at: string;
  declared_at: string | null;
  resolved_at?: string | null;
  evidence_object_path?: string | null;
  evidence_content_type?: string | null;
  evidence_size_bytes?: number | string | null;
  evidence_uploaded_at?: string | null;
  evidence_purged_at?: string | null;
  dispute_status?: string | null;
  dispute_opened_at?: string | null;
  dispute_closed_at?: string | null;
}

interface RiderOutboxAlertRow {
  status?: string | null;
  attempts?: number | string | null;
  sent_at?: string | null;
  provider_message_id?: string | null;
  last_error?: string | null;
}

async function authorizeCustomerUnavailableSession(
  sessionToken: string,
): Promise<{ ok: true; riderId: string; tenantId: string } | { ok: false; error: string }> {
  const session = await verifyRiderToken(sessionToken);
  if (!session.success || !session.session?.id) {
    return { ok: false, error: session.error ?? 'Unauthorized' };
  }
  const riderId = session.session.id;
  if (!isValidUUID(riderId)) return { ok: false, error: 'Invalid rider ID' };
  const gate = await requireRiderMembership(sessionToken);
  if (!gate.success) {
    return { ok: false, error: gate.error ?? RIDER_NOT_MEMBER_ERROR };
  }
  return { ok: true, riderId, tenantId: gate.membership.restaurantId };
}

async function discardUploadedEvidenceObject(path: string): Promise<void> {
  try {
    await supabaseAdmin.storage.from(CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET).remove([path]);
  } catch (removeErr) {
    logger.error('[uploadCustomerUnavailableEvidence] failed to remove refused object:', removeErr);
  }
}

/**
 * #216: validate (magic bytes, type, size, extension) and upload the cropped
 * call-history screenshot to the private bucket, then attach metadata through
 * the tenant-scoped RPC. Any refusal removes the uploaded object so no object
 * or metadata survives a rejected upload.
 */
export async function uploadCustomerUnavailableEvidence(formData: FormData) {
  const sessionToken = String(formData.get('sessionToken') ?? '');
  const orderId = String(formData.get('orderId') ?? '');
  const riderId = String(formData.get('riderId') ?? '');

  const auth = await authorizeCustomerUnavailableRider(sessionToken, orderId, riderId);
  if (!auth.ok) return { success: false, error: auth.error };

  const fileEntry = formData.get('file');
  if (!fileEntry || typeof fileEntry === 'string') {
    return { success: false, error: 'No file provided' };
  }
  const file = fileEntry as File;
  if (typeof file.arrayBuffer !== 'function') {
    return { success: false, error: 'No file provided' };
  }

  const declaredType = file.type || '';
  if (
    !CUSTOMER_UNAVAILABLE_EVIDENCE_TYPES.includes(
      declaredType as (typeof CUSTOMER_UNAVAILABLE_EVIDENCE_TYPES)[number],
    )
  ) {
    return { success: false, error: 'Invalid file type. Please upload a JPG, PNG, WebP or AVIF image.' };
  }
  if (file.size <= 0 || file.size > CUSTOMER_UNAVAILABLE_EVIDENCE_MAX_BYTES) {
    return { success: false, error: 'Image too large. Max size is 10MB.' };
  }
  const fileName = file.name || 'evidence.jpg';
  const fileExt = (fileName.split('.').pop() || '').toLowerCase();
  if (!CUSTOMER_UNAVAILABLE_EVIDENCE_EXTENSIONS.includes(fileExt)) {
    return { success: false, error: 'Invalid file extension. Please upload a JPG, PNG, WebP or AVIF image.' };
  }

  let buffer: Buffer;
  try {
    buffer = Buffer.from(await file.arrayBuffer());
  } catch {
    return { success: false, error: 'Could not read image. Please try again.' };
  }
  if (buffer.length <= 0 || buffer.length > CUSTOMER_UNAVAILABLE_EVIDENCE_MAX_BYTES) {
    return { success: false, error: 'Image too large. Max size is 10MB.' };
  }
  const detectedType = detectImageType(buffer);
  if (!detectedType) {
    return {
      success: false,
      error: 'Invalid image content. Please upload a real JPG, PNG, WebP or AVIF image.',
    };
  }
  const detectedExt = extensionForImageType(detectedType);

  try {
    const { data: caseRaw, error: caseError } = await tenantDb(auth.tenantId)
      .select('order_unreachable_reports', 'id, rider_id, status, declared_at, wait_expires_at')
      .eq('order_id', orderId)
      .not('wait_started_at', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (caseError) {
      logger.error('[uploadCustomerUnavailableEvidence] case read failed:', caseError);
      return { success: false, error: 'Could not upload evidence. Please try again.' };
    }
    if (!caseRaw) {
      const reason = 'no_case';
      return { success: false, error: customerUnavailableRefusalMessage(reason), reason };
    }
    const caseRow = caseRaw as unknown as {
      id: string;
      rider_id: string;
      status: string;
      declared_at: string | null;
      wait_expires_at: string;
    };
    if (caseRow.rider_id !== riderId) {
      const reason = 'not_assigned';
      return { success: false, error: customerUnavailableRefusalMessage(reason), reason };
    }
    if (caseRow.status !== 'open' || caseRow.declared_at) {
      const reason = 'case_not_active';
      return { success: false, error: customerUnavailableRefusalMessage(reason), reason };
    }

    const caseId = caseRow.id;
    const path = evidenceObjectPath(auth.tenantId, orderId, caseId, detectedExt, randomUUID());

    const { error: uploadError } = await supabaseAdmin.storage
      .from(CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET)
      .upload(path, buffer, {
        contentType: detectedType,
        cacheControl: '0',
        upsert: false,
      });
    if (uploadError) {
      logger.error('[uploadCustomerUnavailableEvidence] storage upload failed:', uploadError);
      return { success: false, error: 'Upload failed. Please call the restaurant.' };
    }

    const { data: attachData, error: attachError } = await tenantDb(auth.tenantId).rpc(
      'attach_customer_unavailable_evidence',
      {
        p_order_id: orderId,
        p_rider_id: riderId,
        p_object_path: path,
        p_content_type: detectedType,
        p_size: buffer.length,
      },
    );
    if (attachError) {
      logger.error('[uploadCustomerUnavailableEvidence] attach RPC failed:', attachError);
      await discardUploadedEvidenceObject(path);
      return { success: false, error: 'Upload failed. Please call the restaurant.' };
    }
    const row = firstRow<{ result?: string; reason?: string | null; case_id?: string | null }>(
      attachData,
    );
    if (!row || row.result !== 'attached') {
      const reason = row?.reason ?? null;
      // Every refusal — including not_assigned / order_not_active — removes
      // the object so a refused upload never leaves bytes in Storage.
      await discardUploadedEvidenceObject(path);
      return {
        success: false,
        error: customerUnavailableRefusalMessage(reason),
        reason: reason ?? undefined,
      };
    }
    revalidatePath('/rider/dashboard');
    return { success: true, data: { caseId: row.case_id ?? caseId } };
  } catch (err) {
    logger.error('[uploadCustomerUnavailableEvidence] failed:', err);
    return { success: false, error: 'Upload failed. Please call the restaurant.' };
  }
}

/** #216: short-lived signed evidence URL for the case's own rider only. */
export async function getRiderCustomerUnavailableEvidenceUrl(
  sessionToken: string,
  orderId: string,
) {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  const auth = await authorizeCustomerUnavailableSession(sessionToken);
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const { data: caseRaw, error } = await tenantDb(auth.tenantId)
      .select(
        'order_unreachable_reports',
        'id, order_id, rider_id, evidence_object_path, evidence_purged_at',
      )
      .eq('order_id', orderId)
      .not('wait_started_at', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !caseRaw) return { success: false, error: 'Evidence not available' };
    const c = caseRaw as unknown as {
      id: string;
      order_id: string;
      rider_id: string;
      evidence_object_path: string | null;
      evidence_purged_at: string | null;
    };
    if (c.rider_id !== auth.riderId) return { success: false, error: 'Not authorized' };
    if (!c.evidence_object_path || c.evidence_purged_at) {
      return { success: false, error: 'Evidence not available' };
    }
    if (!isEvidencePathInCase(auth.tenantId, orderId, c.id, c.evidence_object_path)) {
      return { success: false, error: 'Evidence not available' };
    }
    const signed = await mintCustomerUnavailableEvidenceSignedUrl(
      auth.tenantId,
      orderId,
      c.id,
      c.evidence_object_path,
    );
    if (!signed) return { success: false, error: 'Evidence not available' };
    return { success: true, data: { url: signed.url, expiresIn: signed.expiresIn } };
  } catch (err) {
    logger.error('[getRiderCustomerUnavailableEvidenceUrl] failed:', err);
    return { success: false, error: 'Evidence not available' };
  }
}

/** #216: rider view of their own case status/evidence until purged. */
export async function getRiderCustomerUnavailableCase(
  sessionToken: string,
  orderId: string,
) {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  const auth = await authorizeCustomerUnavailableSession(sessionToken);
  if (!auth.ok) return { success: false, error: auth.error };
  try {
    const { data: caseRaw, error: caseError } = await tenantDb(auth.tenantId)
      .select(
        'order_unreachable_reports',
        'id, order_id, rider_id, status, outcome, wait_started_at, wait_expires_at, declared_at, resolved_at, evidence_object_path, evidence_content_type, evidence_size_bytes, evidence_uploaded_at, evidence_purged_at, dispute_status, dispute_opened_at, dispute_closed_at',
      )
      .eq('order_id', orderId)
      .not('wait_started_at', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (caseError) {
      logger.error('[getRiderCustomerUnavailableCase] case read failed:', caseError);
      return { success: false, error: 'Could not load case' };
    }
    if (!caseRaw) return { success: false, error: 'No customer-unavailable case for this order' };
    const c = caseRaw as unknown as CustomerUnavailableCaseLookupRow;
    if (c.rider_id !== auth.riderId) return { success: false, error: 'Not authorized' };

    const [attemptsRes, outboxRes] = await Promise.all([
      tenantDb(auth.tenantId)
        .select('order_unreachable_call_attempts', 'sequence, attempted_at')
        .eq('order_id', orderId)
        .order('sequence', { ascending: true }),
      tenantDb(auth.tenantId)
        .select('whatsapp_outbox', 'status, attempts, sent_at, provider_message_id, last_error')
        .eq('order_id', orderId)
        .eq('event_type', CUSTOMER_UNAVAILABLE_ALERT_EVENT)
        .maybeSingle(),
    ]);

    const attempts: CustomerUnavailableAttemptInfo[] = Array.isArray(attemptsRes.data)
      ? (attemptsRes.data as unknown as Array<{ sequence: number | string; attempted_at: string }>).map(
          (a) => ({ sequence: Number(a.sequence), attempted_at: a.attempted_at }),
        )
      : [];
    const outbox = (outboxRes.data ?? null) as unknown as RiderOutboxAlertRow | null;
    const alertStatus = outbox?.status ?? null;
    const purged = Boolean(c.evidence_purged_at);
    const validPath = isEvidencePathInCase(auth.tenantId, orderId, c.id, c.evidence_object_path);
    const hasEvidence = validPath && !purged;
    const signed = hasEvidence
      ? await mintCustomerUnavailableEvidenceSignedUrl(
          auth.tenantId,
          orderId,
          c.id,
          c.evidence_object_path,
        )
      : null;

    const evidence: CustomerUnavailableEvidenceInfo = {
      available: hasEvidence,
      purged,
      purged_at: c.evidence_purged_at ?? null,
      uploaded_at: c.evidence_uploaded_at ?? null,
      content_type: c.evidence_content_type ?? null,
      size: c.evidence_size_bytes != null ? Number(c.evidence_size_bytes) : null,
      signed_url: signed?.url ?? null,
      signed_url_expires_in: signed?.expiresIn ?? null,
    };

    const mappedStatus = c.declared_at
      ? 'declared'
      : c.status === 'open'
        ? 'active'
        : 'resolved';
    const outcome = c.outcome ?? (c.declared_at ? 'customer_unavailable' : null);
    const data: CustomerUnavailableCaseView = {
      orderId,
      caseId: c.id,
      status: mappedStatus,
      outcome,
      waitStartedAt: c.wait_started_at ?? '',
      waitExpiresAt: c.wait_expires_at,
      declaredAt: c.declared_at,
      resolvedAt: c.resolved_at ?? null,
      disputeStatus: c.dispute_status ?? 'none',
      disputeOpenedAt: c.dispute_opened_at ?? null,
      disputeClosedAt: c.dispute_closed_at ?? null,
      attempts,
      alert: {
        status: alertStatus,
        attempts: Number(outbox?.attempts ?? 0),
        sent_at: outbox?.sent_at ?? null,
        provider_message_id: outbox?.provider_message_id ?? null,
        last_error: outbox?.last_error ?? null,
        state: alertStateFor(alertStatus),
      },
      evidence,
    };
    return { success: true, data };
  } catch (err) {
    logger.error('[getRiderCustomerUnavailableCase] failed:', err);
    return { success: false, error: 'Could not load case' };
  }
}
