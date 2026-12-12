'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { getGoogleMapsRouteData, getGoogleMapsTripRouteData } from '@/lib/distanceRoutes';
import { calculateETA } from '@/lib/distance';
import { resolveBatchGate, estimateOnlyMatrixFetch, type GatePair } from '@/lib/batchMatrix';
import {
  estimateRoadRoute,
  findLostBatchPairs,
  isDelayBatchable,
  prepRemainingMinutes,
  PROMISE_BUFFER_MIN,
  suggestStops,
  type BatchableOrder,
  type LatLng,
} from '@/lib/batch';
import { randomUUID } from 'crypto';
import { revalidatePath, revalidateTag } from 'next/cache';
import { priceTrip } from '@/lib/batchPricing';
import { getRestoCoordinates, isValidUUID } from '@/lib/validation';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import { logger } from '@/lib/logger';
import { RETURN_FORCE_CLOSE_MINUTES, RETURN_PENALTY_WINDOW_DAYS, isCancellationFeeType, type CancellationFeeType } from '@/lib/cancellation';
import {
  BELL_MESSAGES,
  UTF_MESSAGES,
  isRejectionReason,
  isUnableToFulfilReason,
  resolveBellState,
} from '@/lib/orderBell';
import { envInt } from '@/lib/envNumber';
import { executeRefund } from '@/lib/refundExecution';
import { runRefundRecovery } from '@/lib/refundRecovery';
import { notifyRidersOfOrder } from '@/lib/riderPush';
import { ensureOrderRoutePolyline } from '@/lib/orderRoute';
import { fetchTripRouteCached, tripRouteKey } from '@/lib/tripRouteCache';
import { closePickupCode, mintPickupCode } from '@/lib/pickupCode';
import { decryptPickupOtp } from '@/lib/pickupOtp';
import { pickActiveRiderMembership } from '@/lib/riderMembership';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { validateDeliveryFeeConfig } from '@/lib/deliveryFee';
import { computeSettlementBreakdown, hasSettlementActivity } from '@/lib/riderPayout';
import { requireTenant, TenantResolutionError, type Tenant } from '@/lib/tenant';
import { getRequestTenant, resolveOrderTenant } from '@/lib/requestTenant';
import { tenantDb, type TenantInsert } from '@/lib/tenantDb';
import {
  isUnreachableReportKind,
  normalizeReportKind,
  type UnreachableReportKind,
} from '@/lib/unreachable';
import { resolveCustomerUnreachable } from '@/lib/unreachableService';

/**
 * Path-tenant filter for owner reads: the slug tenant when the request is
 * slug-routed, null on apex (deployment bridge), and a failure when a slug was
 * present but could not be resolved.
 */
async function ownerReadTenant(): Promise<
  { ok: true; tenantId: string | null } | { ok: false; error: string }
> {
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { ok: false, error: 'Unknown restaurant' };
  }
  return {
    ok: true,
    tenantId: requestTenant.kind === 'path' ? requestTenant.tenant.id : null,
  };
}

async function resolveAdminTenant(): Promise<
  { ok: true; tenant: Tenant } | { ok: false; error: string }
> {
  try {
    const tenant = await requireTenant();
    return { ok: true, tenant };
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { ok: false, error: 'Unknown restaurant' };
    }
    throw err;
  }
}

async function resolveOptionalBatchTenant(): Promise<
  { ok: true; tenant: Tenant | null } | { ok: false; error: string }
> {
  try {
    const tenant = await requireTenant();
    return { ok: true, tenant };
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      if (err.message === 'No tenant in request path') {
        return { ok: true, tenant: null };
      }
      return { ok: false, error: 'Unknown restaurant' };
    }
    return { ok: true, tenant: null };
  }
}

export async function getRestaurantSettings() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: 'Unauthorized' };

  // Hours and prep time are tenant data: read them from the path tenant's
  // restaurant_settings_v2 row. An apex request keeps the deployment singleton
  // bridge; a slug that does not resolve fails closed instead of borrowing the
  // deployment tenant's settings.
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { success: false, error: 'Unknown restaurant' };
  }

  const [singletonRes, v2Res] = await Promise.all([
    supabaseAdmin
      .from('restaurant_settings')
      .select('*')
      .eq('id', 1)
      .single(),
    requestTenant.kind === 'path'
      ? tenantDb(requestTenant.tenant.id)
          .select(
            'restaurant_settings_v2',
            'auto_reject_minutes, cancellation_fee_type, cancellation_fee, min_order_amount, delivery_rate_per_km, open_time, close_time, prep_time_minutes, cod_enabled, leave_at_door_enabled',
          )
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  if (singletonRes.error || v2Res.error) {
    logger.error('Failed to fetch restaurant settings:', singletonRes.error ?? v2Res.error);
    return { success: false, error: 'Database unreachable' };
  }

  const v2 = v2Res.data as {
    auto_reject_minutes?: number | null;
    cancellation_fee_type?: string | null;
    cancellation_fee?: number | null;
    min_order_amount?: number | null;
    delivery_rate_per_km?: number | null;
    open_time?: string | null;
    close_time?: string | null;
    prep_time_minutes?: number | null;
    cod_enabled?: boolean | null;
    leave_at_door_enabled?: boolean | null;
  } | null;

  const data = v2
    ? {
        ...singletonRes.data,
        auto_reject_minutes: v2.auto_reject_minutes,
        cancellation_fee_type: v2.cancellation_fee_type,
        cancellation_fee: v2.cancellation_fee,
        min_order_amount: v2.min_order_amount,
        delivery_rate_per_km: v2.delivery_rate_per_km,
        open_time: v2.open_time,
        close_time: v2.close_time,
        prep_time_minutes: v2.prep_time_minutes,
        cod_enabled: v2.cod_enabled,
        leave_at_door_enabled: v2.leave_at_door_enabled,
      }
    : singletonRes.data;

  return { success: true, data };
}

export async function toggleOnlineStatus(online: boolean) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  // Spec D1: app_settings.delivery_enabled is the single canonical on/off switch.
  // restaurant_settings.online_status is retired from app code (column kept).
  const { data, error } = await supabaseAdmin
    .from('app_settings')
    .update({ delivery_enabled: online, updated_at: new Date().toISOString() })
    .eq('id', 'global')
    .select()
    .single();

  if (error) return { success: false, error: error.message };

  revalidatePath('/');
  revalidatePath('/checkout');
  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  return { success: true, data };
}

export async function acceptOrder(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  // S1-04: the owner acts only on the tenant in the request path.
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenant.id;

  // Fetch order — tenant-scoped, so another tenant's id reads as not found.
  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select(
      'id, order_status, lat, lng, total_amount, distance_km, duration_seconds, restaurant_id, payment_method, payment_status, paid_at, created_at'
    )
    .eq('id', orderId)
    .eq('restaurant_id', tenantId)
    .maybeSingle();

  if (fetchError || !order) return { success: false, error: BELL_MESSAGES.notFound };
  if (order.order_status !== 'confirmed') {
    return { success: false, error: BELL_MESSAGES.notConfirmed };
  }

  // Accept is refused inside the 30-second release window and after the bell.
  const bell = resolveBellState(order);
  if (bell.phase === 'pre_release') {
    return { success: false, error: BELL_MESSAGES.releaseWindow };
  }
  if (bell.phase === 'expired') {
    return { success: false, error: BELL_MESSAGES.afterBell };
  }
  if (bell.phase === 'invalid') {
    return { success: false, error: BELL_MESSAGES.notConfirmed };
  }

  // Fetch the path tenant's prep time. The legacy deployment singleton is
  // never consulted here: another tenant's prep time must not shape this ETA.
  const { data: settings } = await tenantDb(tenantId)
    .select('restaurant_settings_v2', 'prep_time_minutes')
    .maybeSingle();

  const prepTimeMinutes =
    (settings as { prep_time_minutes?: number | null } | null)?.prep_time_minutes || 20;
  const now = new Date();
  const prepDeadline = new Date(now.getTime() + prepTimeMinutes * 60 * 1000);

  // Calculate distance/ETA for riders — BUG-060: stored fields first, never a
  // Google call on the accept click. Missing data falls back to the pure
  // haversine road estimate (advisory); dispatch/checkout still write
  // authoritative Google values later.
  let distanceKm: number | null = order.distance_km;
  let durationSeconds: number | null = order.duration_seconds;

  if ((distanceKm === null || durationSeconds === null) && order.lat != null && order.lng != null) {
    const est = estimateRoadRoute(getRestoCoordinates(), { lat: order.lat, lng: order.lng });
    if (distanceKm === null) distanceKm = est.distanceKm;
    if (durationSeconds === null) durationSeconds = Math.round(est.durationSeconds);
  }

  // BUG-031: never accept blind — without a distance the rider payout and
  // delivery radius checks are meaningless. Owner retries once routing works.
  if ((distanceKm === null || durationSeconds === null) && order.lat != null && order.lng != null) {
    return { success: false, error: 'Could not determine delivery distance — refresh and try again' };
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from('orders')
    .update({
      order_status: 'preparing',
      accepted_at: now.toISOString(),
      prep_deadline: prepDeadline.toISOString(),
      distance_km: distanceKm,
      duration_seconds: durationSeconds,
      eta_minutes: durationSeconds ? calculateETA(durationSeconds, prepTimeMinutes) : null,
    })
    .eq('id', orderId)
    .eq('restaurant_id', tenantId)
    .eq('order_status', 'confirmed')
    .select()
    .single();

  if (updateError) return { success: false, error: updateError.message };
  if (!updated) return { success: false, error: BELL_MESSAGES.stateChanged };

  try {
    const mintRes = await mintPickupCode(
      order.id,
      (order as { restaurant_id?: string | null }).restaurant_id ?? null,
    );
    if (!mintRes.success) {
      logger.error('[acceptOrder] mint pickup code failed:', mintRes.error);
    }
  } catch (err) {
    logger.error('[acceptOrder] mint pickup code threw:', err);
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  void notifyRidersOfOrder(orderId).catch((err) => logger.error('rider push failed:', err));
  return { success: true, data: updated };
}

/**
 * S1-04: Reject at the bell. Available only on a released `confirmed` order,
 * never inside the 30-second release window and never after the five-minute
 * bell. Requires a reason from the short list, records owner attribution,
 * cancels the order, and refunds an online payment in full. COD has nothing
 * to refund.
 */
export async function ownerRejectOrder(orderId: string, reason: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmedReason || !isRejectionReason(trimmedReason)) {
    return { success: false, error: BELL_MESSAGES.reasonRequired };
  }

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenant.id;

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select(
      'id, order_status, payment_method, payment_status, paid_at, created_at, total_amount, refunded_amount, restaurant_id, razorpay_payment_id'
    )
    .eq('id', orderId)
    .eq('restaurant_id', tenantId)
    .maybeSingle();

  if (fetchError || !order) return { success: false, error: BELL_MESSAGES.notFound };
  if (order.order_status !== 'confirmed') {
    return { success: false, error: BELL_MESSAGES.notConfirmed };
  }

  const bell = resolveBellState(order);
  if (bell.phase === 'pre_release') {
    return { success: false, error: BELL_MESSAGES.releaseWindow };
  }
  if (bell.phase === 'expired') {
    return { success: false, error: BELL_MESSAGES.afterBell };
  }
  if (bell.phase === 'invalid') {
    return { success: false, error: BELL_MESSAGES.notConfirmed };
  }

  // Owner rejection is a full refund; the customer never pays a fee here.
  // Store and pass the lifetime entitlement (the order total). executeRefund
  // subtracts the provider's amount_refunded once; passing a residual here
  // would subtract a prior partial refund a second time.
  const isCod = order.payment_method === 'cod';
  const moneyCaptured =
    !isCod &&
    (order.payment_status === 'paid' ||
      order.payment_status === 'requires_refund' ||
      (order.payment_status === 'pending' && !!order.razorpay_payment_id));
  const refundAmount = moneyCaptured ? Math.max(0, Number(order.total_amount ?? 0)) : 0;

  const { data: updated, error: updateError } = await supabaseAdmin
    .from('orders')
    .update({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: trimmedReason,
      delivered_at: null,
      cancellation_stage: 0,
      cancellation_fee_amount: 0,
      cancellation_refund_amount: refundAmount,
      ...(refundAmount > 0 ? { payment_status: 'requires_refund' } : {}),
    })
    .eq('id', orderId)
    .eq('restaurant_id', tenantId)
    .eq('order_status', 'confirmed')
    .select('id, payment_status')
    .single();

  if (updateError) return { success: false, error: updateError.message };
  if (!updated) return { success: false, error: BELL_MESSAGES.stateChanged };

  if (refundAmount > 0) {
    try {
      const refund = await executeRefund(orderId, refundAmount);
      if (!refund.success) {
        // The order is cancelled and flagged `requires_refund`; the cron retries
        // with the stored amount, so this is never a failed rejection.
        logger.error(`[ownerRejectOrder] Immediate refund failed for order ${orderId}:`, refund.error);
      }
    } catch (err) {
      logger.error(`[ownerRejectOrder] Immediate refund threw for order ${orderId}:`, err);
    }
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true, data: updated };
}

/**
 * S2-08: the audited post-accept owner exit. Available on an accepted
 * `preparing` or `ready` order, with or without a rider, and refused once the
 * order is dispatched or delivered. The owner supplies a reason, the
 * declaration is recorded (`utf_at`, `utf_by`, `utf_reason`), the order is
 * cancelled, and any captured money is refunded in full with no customer fee.
 *
 * When a rider is already assigned the order is recorded at stage 2 and the
 * rider's delivery fee is written to `rider_earning` — the settlement line the
 * weekly payout reads — at the owner's expense. No return obligation is
 * created: the food never left the restaurant.
 */
export async function ownerUnableToFulfil(orderId: string, reason: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (!trimmedReason || !isUnableToFulfilReason(trimmedReason)) {
    return { success: false, error: UTF_MESSAGES.reasonRequired };
  }

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenant.id;

  // Tenant-scoped read: another tenant's id reports not found.
  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select(
      'id, order_status, rider_id, batch_id, delivery_fee, rider_earning, payment_method, payment_status, total_amount, refunded_amount, razorpay_payment_id, restaurant_id'
    )
    .eq('id', orderId)
    .eq('restaurant_id', tenantId)
    .maybeSingle();

  if (fetchError || !order) return { success: false, error: UTF_MESSAGES.notFound };

  if (order.order_status !== 'preparing' && order.order_status !== 'ready') {
    return {
      success: false,
      error:
        order.order_status === 'created' || order.order_status === 'confirmed'
          ? UTF_MESSAGES.beforeAccept
          : UTF_MESSAGES.notAvailable,
    };
  }

  // A combined batch has its own cancellation rules (dissolve the pair and
  // restore the survivor's solo pay). Failing one stop here without that
  // cleanup would strand the sibling, so batching owns this exit.
  if (order.batch_id) {
    return { success: false, error: UTF_MESSAGES.batched };
  }

  // Full captured residual: the order total is the lifetime entitlement. The
  // provider's amount_refunded is subtracted exactly once inside executeRefund,
  // so a prior partial refund is never deducted twice.
  const isCod = order.payment_method === 'cod';
  const moneyCaptured =
    !isCod &&
    (order.payment_status === 'paid' ||
      order.payment_status === 'requires_refund' ||
      (order.payment_status === 'pending' && !!order.razorpay_payment_id));
  const refundAmount = moneyCaptured ? Math.max(0, Number(order.total_amount ?? 0)) : 0;

  const hasRider = Boolean(order.rider_id);
  // Owner-caused exits are stage 1 before assignment and stage 2 once a rider
  // holds the order. Stage 3 is dispatch, which this action refuses above.
  const cancellationStage = hasRider ? 2 : 1;

  // The assigned rider is paid the order's delivery fee (ADR-0005: rider pay
  // equals the customer's delivery fee) at the owner's expense. Legacy rows
  // that predate the fee column keep the earning accept already stored.
  let riderEarning: number | null = null;
  if (hasRider) {
    const deliveryFee = order.delivery_fee != null ? Number(order.delivery_fee) : NaN;
    const priorEarning = order.rider_earning != null ? Number(order.rider_earning) : NaN;
    riderEarning =
      Number.isFinite(deliveryFee) && deliveryFee > 0
        ? deliveryFee
        : Number.isFinite(priorEarning) && priorEarning > 0
          ? priorEarning
          : 0;
  }

  // Guard on the status and rider we validated against: a concurrent rider
  // assignment, reassignment, or status change leaves the order untouched.
  let guardedUpdate = supabaseAdmin
    .from('orders')
    .update({
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: `unable_to_fulfil: ${trimmedReason}`,
      delivered_at: null,
      cancellation_stage: cancellationStage,
      cancellation_fee_amount: 0,
      cancellation_refund_amount: refundAmount,
      utf_at: new Date().toISOString(),
      utf_by: 'owner',
      utf_reason: trimmedReason,
      ...(riderEarning !== null ? { rider_earning: riderEarning } : {}),
      ...(refundAmount > 0 ? { payment_status: 'requires_refund' } : {}),
    })
    .eq('id', orderId)
    .eq('restaurant_id', tenantId)
    .eq('order_status', order.order_status);
  guardedUpdate =
    order.rider_id == null
      ? guardedUpdate.is('rider_id', null)
      : guardedUpdate.eq('rider_id', order.rider_id);

  const { data: updated, error: updateError } = await guardedUpdate
    .select('id, payment_status')
    .single();

  // A zero-row update surfaces as PGRST116 from `.single()`; both that and a
  // null row mean the validated state changed under us.
  if (updateError && updateError.code !== 'PGRST116') {
    return { success: false, error: updateError.message };
  }
  if (!updated) return { success: false, error: UTF_MESSAGES.stateChanged };

  void closePickupCode(orderId, 'cancelled', 'owner');

  if (refundAmount > 0) {
    try {
      const refund = await executeRefund(orderId, refundAmount);
      if (!refund.success) {
        // The order is cancelled and flagged `requires_refund`; the recovery
        // cron retries with the stored amount, so this is not a failed exit.
        logger.error(`[ownerUnableToFulfil] Immediate refund failed for order ${orderId}:`, refund.error);
      }
    } catch (err) {
      logger.error(`[ownerUnableToFulfil] Immediate refund threw for order ${orderId}:`, err);
    }
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true, data: updated };
}

export async function markFoodReady(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (order.order_status !== 'preparing') {
    return { success: false, error: 'Can only mark preparing orders as ready' };
  }

  const { data: updated, error: updateError } = await supabaseAdmin
    .from('orders')
    .update({
      order_status: 'ready',
      food_ready_at: new Date().toISOString(),
    })
    .eq('id', orderId)
    .eq('order_status', 'preparing')
    .select()
    .single();

  if (updateError) return { success: false, error: updateError.message };
  if (!updated) {
    return { success: false, error: 'Order is no longer in preparing status' };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  void notifyRidersOfOrder(orderId).catch((err) => logger.error('rider push failed:', err));
  return { success: true, data: updated };
}

export async function dispatchOrder(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  // S2-04: dispatch is tenant-scoped. The slug path is authoritative; the apex
  // deployment bridge is the legacy fallback, and no source means fail closed.
  let tenantRes: Awaited<ReturnType<typeof resolveOrderTenant>>;
  try {
    tenantRes = await resolveOrderTenant();
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { success: false, error: 'Unknown restaurant' };
    }
    throw err;
  }
  if (!tenantRes) return { success: false, error: 'Unknown restaurant' };
  const tenantId = tenantRes.tenantId;

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, rider_id, batch_id, restaurant_id, lat, lng, duration_seconds')
    .eq('id', orderId)
    .single();

  // A cross-tenant id is indistinguishable from a missing one.
  if (fetchError || !order || order.restaurant_id !== tenantId) {
    return { success: false, error: 'Order not found' };
  }

  // Idempotent retry: the first dispatch already moved the order and closed
  // the code. Report success without a second transition.
  if (order.order_status === 'out_for_delivery') {
    return {
      success: true,
      alreadyDispatched: true,
      dispatchedVia: (order.rider_id ? 'rider' : 'owner') as 'rider' | 'owner',
    };
  }

  if (order.order_status !== 'ready') {
    return { success: false, error: 'Can only dispatch ready orders' };
  }

  let stopIds: string[] = [orderId];
  if (order.batch_id && order.rider_id) {
    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('name, is_online, is_active')
      .eq('id', order.rider_id)
      .single();

    if (!rider || rider.is_online !== true || rider.is_active === false) {
      return {
        success: false,
        error: 'Rider is offline or inactive — trip not dispatched',
        code: 'RIDER_OFFLINE',
        riderName: rider?.name || null,
      };
    }

    const { data: sibling } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, restaurant_id')
      .eq('batch_id', order.batch_id)
      .neq('id', orderId)
      .single();

    if (!sibling || sibling.order_status !== 'ready' || sibling.restaurant_id !== tenantId) {
      return { success: false, error: 'Batch sibling is not ready — trip not dispatched' };
    }
    stopIds = [orderId, sibling.id];
  }

  // Ensure code row exists for all stops (pre-deploy orders)
  for (const id of stopIds) {
    const { data: existingCode } = await supabaseAdmin
      .from('order_pickup_codes')
      .select('order_id')
      .eq('order_id', id)
      .maybeSingle();

    if (!existingCode) {
      await mintPickupCode(id, tenantId);
    }
  }

  const { data, error } = await supabaseAdmin.rpc('dispatch_pickup_order', {
    p_restaurant_id: tenantId,
    p_order_ids: stopIds,
    p_dispatched_by: 'owner',
  });

  if (error) {
    logger.error('[dispatchOrder] dispatch_pickup_order RPC failed:', error);
    return { success: false, error: 'Could not dispatch order' };
  }

  const rows = data ?? [];
  if (rows.length !== stopIds.length || rows.some((r) => !r.dispatched)) {
    return { success: false, error: 'Order is not ready to dispatch' };
  }

  for (const id of stopIds) {
    revalidatePath(`/track/order/${id}`);
    await ensureOrderRoutePolyline(id);
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');

  return {
    success: true,
    dispatchedVia: (order.rider_id ? 'rider' : 'owner') as 'rider' | 'owner',
  };
}

export async function markDeliveredByOwner(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: 'Unauthorized' };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, rider_id, payment_method, payment_status')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  // RIDER_SETTLES: earnings settlement lives in the rider's deliver_order RPC —
  // an owner must never close out a rider-assigned delivery from here.
  if (order.order_status !== 'out_for_delivery') {
    return { success: false, error: 'Only out-for-delivery orders can be marked delivered' };
  }
  if (order.rider_id !== null) {
    return {
      success: false,
      error: 'Rider completes delivery — use the rider app',
      code: 'RIDER_SETTLES' as const,
    };
  }

  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from('orders')
    .update({
      order_status: 'delivered' as const,
      delivered_at: now,
      payment_status: order.payment_method === 'cod' ? 'paid' : order.payment_status,
    })
    .eq('id', orderId)
    .eq('order_status', 'out_for_delivery')
    .is('rider_id', null)
    .select();

  if (error) return { success: false, error: error.message };
  if (!data || (Array.isArray(data) && data.length === 0)) {
    return { success: false, error: 'Order state changed — refresh' };
  }

  revalidatePath('/admin');
  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true };
}

export async function ownerConfirmDelivery(orderId: string, reason: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (trimmedReason.length < 3 || trimmedReason.length > 500) {
    return { success: false, error: 'Give a short reason (3–500 characters) for the audit trail.' };
  }

  // S2-05: delivery is scoped to the server-resolved tenant. A slug route uses
  // the path tenant; an apex admin keeps the deployment bridge (the proxy still
  // serves it until P6). An unknown slug fails closed. A cross-tenant id is
  // indistinguishable from a missing one.
  let tenantId: string;
  try {
    const tenantRes = await resolveOrderTenant();
    if (!tenantRes) return { success: false, error: 'Unknown restaurant' };
    tenantId = tenantRes.tenantId;
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { success: false, error: 'Unknown restaurant' };
    }
    throw err;
  }

  type DeliveryOrderRow = {
    id: string;
    order_status: string;
    rider_id: string | null;
    rider_earning: number | null;
    delivery_fee: number | null;
    distance_km: number | null;
    pickup_otp_verified_at: string | null;
    delivery_override_at: string | null;
    delivery_override_reason: string | null;
    delivery_override_by: string | null;
    batch_id: string | null;
    batch_index: number | null;
    lat: number | null;
    lng: number | null;
    payment_method: string | null;
    restaurant_id: string | null;
  };
  const { data: orderData, error: fetchError } = await tenantDb(tenantId)
    .select(
      'orders',
      'id, order_status, rider_id, rider_earning, delivery_fee, distance_km, pickup_otp_verified_at, delivery_override_at, delivery_override_reason, delivery_override_by, batch_id, batch_index, lat, lng, payment_method, restaurant_id',
    )
    .eq('id', orderId)
    .single();
  const order = orderData as unknown as DeliveryOrderRow | null;

  if (
    fetchError ||
    !order ||
    (order as { restaurant_id?: string | null }).restaurant_id !== tenantId
  ) {
    return { success: false, error: 'Order not found' };
  }
  if (order.order_status === 'delivered') {
    if (order.delivery_override_at) return { success: true };
    // Settled in an earlier attempt but the audit stamp write failed/crashed.
    const { error: stampError } = await tenantDb(tenantId)
      .update('orders', {
        delivery_override_at: new Date().toISOString(),
        delivery_override_reason: trimmedReason,
        delivery_override_by: 'owner',
      })
      .eq('id', orderId)
      .is('delivery_override_at', null)
      .select();
    if (stampError) {
      return { success: false, error: 'Delivery succeeded, but the override audit stamp failed — retry once to record it.' };
    }
    revalidatePath('/admin/orders');
    return { success: true };
  }
  if (order.order_status !== 'out_for_delivery') {
    return { success: false, error: 'Only out-for-delivery orders can be overridden' };
  }
  if (order.rider_id === null) {
    return { success: false, error: 'Order has no rider — use the standard delivered button' };
  }
  if (!order.pickup_otp_verified_at) {
    return { success: false, error: 'Delivery proof missing: pickup code was not verified — override refused' };
  }

  if (order.batch_id && order.batch_index === 2) {
    const { data: firstStopData } = await tenantDb(tenantId)
      .select('orders', 'order_status')
      .eq('batch_id', order.batch_id)
      .eq('batch_index', 1)
      .single();
    const firstStop = firstStopData as unknown as { order_status: string } | null;
    if (!firstStop || firstStop.order_status !== 'delivered') {
      return { success: false, error: 'Batch: deliver stop 1 first' };
    }
  }

  // S2-05: pay is the order's stored delivery fee — exactly what the customer
  // was charged. Only a legacy null-fee row falls back to its stored earning.
  // The RPC recomputes the same rule; this early check gives a clear message.
  const storedFee = order.delivery_fee != null ? Number(order.delivery_fee) : null;
  const storedEarning = order.rider_earning != null ? Number(order.rider_earning) : null;
  const deliveryEarning = storedFee != null && Number.isFinite(storedFee) && storedFee > 0
    ? storedFee
    : (storedEarning != null && Number.isFinite(storedEarning) && storedEarning > 0 ? storedEarning : null);
  if (deliveryEarning == null) {
    return { success: false, error: 'Delivery pay unavailable — ask the owner to re-dispatch this order' };
  }

  // Same settlement RPC as the rider path — credits and audit stamp happen atomically.
  const { error: deliverError } = await tenantDb(tenantId).rpc('deliver_order', {
    p_order_id: orderId,
    p_rider_id: order.rider_id,
    p_override_reason: trimmedReason,
    p_override_by: 'owner',
  });

  if (deliverError) {
    const isStateRefusal =
      deliverError.message === 'Order not found or delivery proof missing' ||
      deliverError.message === 'Delivery code required';
    if (isStateRefusal) {
      return {
        success: false,
        error: 'Delivery not recorded — order state or delivery proof changed. Refresh and try again.',
      };
    }
    if (deliverError.message === 'Delivery pay unavailable') {
      return {
        success: false,
        error: 'Delivery pay unavailable — ask the owner to re-dispatch this order',
      };
    }
    return { success: false, error: deliverError.message };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true };
}

export async function bookForRapido(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: 'Unauthorized' };

  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, rider_id, rapido_booked_at')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (order.rider_id !== null) {
    return { success: false, error: 'Cannot book for Rapido: order already has a rider assigned' };
  }
  if (order.rapido_booked_at !== null) {
    return { success: false, error: 'Order is already booked for Rapido' };
  }
  if (!['preparing', 'ready'].includes(order.order_status ?? '')) {
    return { success: false, error: 'Can only book Rapido for orders in preparing or ready state' };
  }

  const { data, error } = await supabaseAdmin
    .from('orders')
    .update({ rapido_booked_at: new Date().toISOString() })
    .eq('id', orderId)
    .is('rider_id', null)
    .is('rapido_booked_at', null)
    .in('order_status', ['preparing', 'ready'])
    .select()
    .maybeSingle();

  if (error) return { success: false, error: error.message };
  if (!data) return { success: false, error: 'Order state changed — refresh and try again' };

  revalidatePath('/admin/orders');
  return { success: true, data };
}

export async function unbookRapido(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: 'Unauthorized' };

  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, rapido_booked_at')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };

  const lockedStatuses = ['out_for_delivery', 'delivered', 'cancelled'];
  if (lockedStatuses.includes(order.order_status ?? '')) {
    return { success: false, error: 'Cannot unbook: order is already dispatched' };
  }

  const { data, error } = await supabaseAdmin
    .from('orders')
    .update({ rapido_booked_at: null })
    .eq('id', orderId)
    .not('order_status', 'in', '("out_for_delivery","delivered","cancelled")')
    .select()
    .maybeSingle();

  if (error) return { success: false, error: error.message };
  if (!data) return { success: false, error: 'Order state changed — refresh and try again' };

  revalidatePath('/admin/orders');
  return { success: true, data };
}

export interface BatchRecommendationResult {
  kind: 'combine';
  orderBId: string;
  riderId: string;
  riderName: string;
  orderAId: string;
  tripKm: number;
}

interface BatchOrderRow {
  id: string;
  order_status: string | null;
  rider_id: string | null;
  batch_id: string | null;
  lat: number | null;
  lng: number | null;
  distance_km: number | null;
  duration_seconds: number | null;
  prep_deadline: string | null;
  rider_accepted_at: string | null;
  food_ready_at: string | null;
  delivery_fee: number | null;
  eta_minutes: number | null;
  restaurant_id?: string | null;
}

const BATCH_ORDER_COLS =
  'id, order_status, rider_id, batch_id, lat, lng, distance_km, duration_seconds, prep_deadline, rider_accepted_at, food_ready_at, delivery_fee, eta_minutes, restaurant_id';

function toBatchableOrder(row: BatchOrderRow): BatchableOrder {
  return {
    id: row.id,
    order_status: row.order_status,
    rider_id: row.rider_id,
    batch_id: row.batch_id,
    lat: row.lat,
    lng: row.lng,
    distance_km: row.distance_km,
    rider_accepted_at: row.rider_accepted_at,
    food_ready_at: row.food_ready_at,
  };
}

/**
 * Phase 2 (batch delivery): suggest owner-confirmed combines.
 * For every `ready` + unassigned order (B-candidate), finds the best rider-held
 * anchor (A ∈ {preparing, ready}) via the batch engine. Advisory only —
 * combineAndDispatch re-validates everything server-side. Spec: batch_todo.md §9.1.
 */
export async function getBatchRecommendations(): Promise<{
  success: boolean;
  data?: BatchRecommendationResult[];
  error?: string;
}> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const tenantRes = await resolveOptionalBatchTenant();
    if (!tenantRes.ok) return { success: false, error: tenantRes.error };
    const activeTenantId = tenantRes.tenant?.id ?? null;

    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    let candidatesQuery = supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS);
    if (activeTenantId) {
      candidatesQuery = candidatesQuery.eq('restaurant_id', activeTenantId);
    }
    const { data: candidates, error: candError } = await candidatesQuery
      .eq('order_status', 'ready')
      .is('rider_id', null)
      .is('rapido_booked_at', null)
      .is('batch_id', null)
      .is('deleted_at', null);

    if (candError) return { success: false, error: candError.message };
    if (!candidates || candidates.length === 0) return { success: true, data: [] };

    let anchorQuery = supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS);
    if (activeTenantId) {
      anchorQuery = anchorQuery.eq('restaurant_id', activeTenantId);
    }
    const { data: anchorRows, error: anchorError } = await anchorQuery
      .in('order_status', ['preparing', 'ready'])
      .not('rider_id', 'is', null)
      .is('batch_id', null)
      .is('deleted_at', null);

    if (anchorError) return { success: false, error: anchorError.message };
    if (!anchorRows || anchorRows.length === 0) return { success: true, data: [] };

    const riderIds = Array.from(
      new Set(
        anchorRows
          .map((a) => a.rider_id)
          .filter((id): id is string => id !== null)
      )
    );

    const { data: riderRows, error: riderError } = await supabaseAdmin
      .from('riders')
      .select('id, name, current_location, is_online, is_active')
      .in('id', riderIds);

    if (riderError) return { success: false, error: riderError.message };

    // Only online + active riders can anchor a batch (E4: offline rider ⇒ no offer).
    const riderLookup = new Map(
      (riderRows || [])
        .filter((r) => r.is_online === true && r.is_active !== false)
        .map((r) => [r.id, r.name || ''] as const)
    );

    const anchors = anchorRows.map(toBatchableOrder);

    // Only riders with exactly one active solo order can anchor a batch.
    const byRider = new Map<string, BatchableOrder[]>();
    for (const anchor of anchors) {
      if (anchor.rider_id === null) continue;
      const group = byRider.get(anchor.rider_id) ?? [];
      group.push(anchor);
      byRider.set(anchor.rider_id, group);
    }
    const singleAnchors: Array<{ riderId: string; orderA: BatchableOrder; orderARow: BatchOrderRow }> = [];
    const anchorRowById = new Map(anchorRows.map((r) => [r.id, r] as const));
    for (const [riderId, orders] of byRider) {
      if (orders.length !== 1) continue;
      if (!riderLookup.has(riderId)) continue;
      singleAnchors.push({ riderId, orderA: orders[0], orderARow: anchorRowById.get(orders[0].id)! });
    }

    // BUG-061 Option A: pre-filter haversine, ONE matrix call, debounced snapshot.
    const pairs: GatePair[] = [];
    const riderByPairKey = new Map<string, string>();
    for (const candidate of candidates) {
      const orderB = toBatchableOrder(candidate);
      if (orderB.lat == null || orderB.lng == null) continue;
      for (const anchor of singleAnchors) {
        if (anchor.orderA.lat == null || anchor.orderA.lng == null) continue;
        const anchorRow = anchorRowById.get(anchor.orderA.id);
        if (!anchorRow) continue;
        if ((anchorRow.restaurant_id ?? null) !== (candidate.restaurant_id ?? null)) continue;
        if (activeTenantId && candidate.restaurant_id !== activeTenantId) continue;
        const key = `${anchor.orderA.id}:${orderB.id}`;
        pairs.push({
          key,
          orderA: {
            id: anchor.orderA.id,
            lat: anchor.orderA.lat,
            lng: anchor.orderA.lng,
            distance_km: anchor.orderA.distance_km,
            duration_seconds: anchorRow.duration_seconds,
            prep_deadline: anchorRow.prep_deadline,
            order_status: anchorRow.order_status,
          },
          orderB: {
            id: orderB.id,
            lat: orderB.lat,
            lng: orderB.lng,
            distance_km: orderB.distance_km,
            duration_seconds: candidate.duration_seconds,
            prep_deadline: candidate.prep_deadline,
            order_status: candidate.order_status,
          },
        });
        riderByPairKey.set(key, anchor.riderId);
      }
    }

    const verdicts = await resolveBatchGate(
      'owner:recommendations',
      resto,
      pairs,
      estimateOnlyMatrixFetch,
      { includeFirstPrep: true }
    );

    const results: BatchRecommendationResult[] = [];
    for (const p of pairs) {
      const verdict = verdicts.get(p.key);
      if (!verdict || !verdict.feasible) continue;
      const riderId = riderByPairKey.get(p.key)!;
      results.push({
        kind: 'combine',
        orderBId: p.orderB.id,
        riderId,
        riderName: riderLookup.get(riderId) || '',
        orderAId: p.orderA.id,
        tripKm: Math.round(verdict.tripKm * 100) / 100,
      });
    }
    return { success: true, data: results };
  } catch (err) {
    logger.error('[getBatchRecommendations] failed:', err);
    return { success: false, error: 'Failed to load batch recommendations' };
  }
}

/**
 * Phase 2 (batch delivery): owner one-tap combine.
 * Server-side re-validates every guard (never trusts the UI chip), fetches the
 * real 2-stop waypoint route (API failure BLOCKS combine — never batch on a
 * guess), prices the trip per §11, and joins atomically via join_batch.
 * Spec: batch_todo.md §9.1.
 */
export async function combineAndDispatch(orderAId: string, orderBId: string) {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const tenantRes = await resolveOptionalBatchTenant();
    if (!tenantRes.ok) return { success: false, error: tenantRes.error };

    if (!isValidUUID(orderAId) || !isValidUUID(orderBId)) {
      return { success: false, error: 'Invalid order ID' };
    }
    if (orderAId === orderBId) {
      return { success: false, error: 'Cannot batch an order with itself' };
    }

    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    const { data: orderA } = await supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS)
      .eq('id', orderAId)
      .single();

    if (!orderA) return { success: false, error: 'Order A not found' };

    const { data: orderB } = await supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS)
      .eq('id', orderBId)
      .single();

    if (!orderB) return { success: false, error: 'Order B not found' };
    if ((orderA.restaurant_id ?? null) !== (orderB.restaurant_id ?? null)) {
      return { success: false, error: 'Cannot batch orders from different restaurants' };
    }
    if (tenantRes.tenant && orderA.restaurant_id !== tenantRes.tenant.id) {
      return { success: false, error: 'Orders do not belong to this restaurant' };
    }
    if (!orderA.rider_id) return { success: false, error: 'A not held by rider' };

    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('id, name, phone, current_location, is_online, is_active, rider_memberships(id, restaurant_id, status)')
      .eq('id', orderA.rider_id)
      .single();

    if (!rider || rider.is_online !== true || rider.is_active === false) {
      return { success: false, error: 'Rider is offline or inactive' };
    }

    // S2-10: the tenant is the request path tenant (never an order payload);
    // the rider must be an active member of it. The RPC re-asserts both.
    const batchTenantId = tenantRes.tenant?.id ?? orderA.restaurant_id ?? null;
    if (!batchTenantId) {
      return { success: false, error: 'Orders do not belong to a restaurant' };
    }
    const membership = pickActiveRiderMembership(
      (rider as { rider_memberships?: unknown }).rider_memberships,
    );
    if (membership?.restaurantId !== batchTenantId) {
      return { success: false, error: 'Rider is not an active member of this restaurant' };
    }

    const batchableA = toBatchableOrder(orderA);
    const batchableB = toBatchableOrder(orderB);
    if (batchableA.batch_id !== null || batchableB.batch_id !== null) {
      return { success: false, error: 'Orders cannot be batched — already batched' };
    }
    if (batchableA.order_status !== 'preparing' && batchableA.order_status !== 'ready') {
      return { success: false, error: 'Order A must be preparing or ready' };
    }
    if (batchableB.order_status !== 'ready') {
      return { success: false, error: 'Order B must be ready' };
    }
    if (batchableA.lat === null || batchableA.lng === null || batchableB.lat === null || batchableB.lng === null) {
      return { success: false, error: 'Missing stop coordinates' };
    }

    // Stop order: nearer-to-resto first. F7: the SQL fixes batch_index 1→A, 2→B,
    // so the canonical A/B MUST BE the stop order (batch_index equals the stop order by construction (F7)).
    const [firstId, secondId] = suggestStops(batchableA, batchableB, resto);
    const orderAIdFinal = firstId;
    const orderBIdFinal = secondId;
    const first = firstId === orderA.id ? batchableA : batchableB;
    if (first.lat === null || first.lng === null) {
      return { success: false, error: 'Missing stop coordinates' };
    }
    const second = secondId === orderA.id ? batchableA : batchableB;
    if (second.lat === null || second.lng === null) {
      return { success: false, error: 'Missing stop coordinates' };
    }

    // Real 2-stop route validates the combine. Failure blocks.
    const firstLat = first.lat;
    const firstLng = first.lng;
    const secondLat = second.lat;
    const secondLng = second.lng;
    const tripRoute = await fetchTripRouteCached(
      tripRouteKey(resto, { lat: firstLat, lng: firstLng }, { lat: secondLat, lng: secondLng }),
      () => getGoogleMapsTripRouteData(
        resto.lat,
        resto.lng,
        firstLat,
        firstLng,
        secondLat,
        secondLng
      )
    );
    if (!tripRoute) {
      return { success: false, error: 'Route unavailable — combine blocked. Never batch on a guess.' };
    }

    const tripKm = tripRoute.distanceKm;
    let distA: number | null = orderA.distance_km;
    if (distA === null || !Number.isFinite(distA)) {
      const ra = await getGoogleMapsRouteData(resto.lat, resto.lng, batchableA.lat!, batchableA.lng!);
      distA = ra ? ra.distanceKm : null;
    }
    let distB: number | null = orderB.distance_km;
    if (distB === null || !Number.isFinite(distB)) {
      const rb = await getGoogleMapsRouteData(resto.lat, resto.lng, batchableB.lat!, batchableB.lng!);
      distB = rb ? rb.distanceKm : null;
    }
    if (distA === null || distB === null) {
      return { success: false, error: 'Could not determine delivery distance — refresh and try again' };
    }
    const isSecondA = secondId === orderA.id;
    const secondRow = isSecondA ? orderA : orderB;
    const secondStop = isSecondA ? batchableA : batchableB;
    let soloEtaSec: number | null = secondRow.duration_seconds;
    if (soloEtaSec === null || !Number.isFinite(soloEtaSec)) {
      const r2 = await getGoogleMapsRouteData(resto.lat, resto.lng, secondStop.lat!, secondStop.lng!);
      soloEtaSec = r2 ? r2.durationSeconds : null;
    }
    if (soloEtaSec === null || !Number.isFinite(soloEtaSec)) {
      return { success: false, error: 'Could not determine delivery distance — refresh and try again' };
    }
    const batchedEtaMin = tripRoute.durationSeconds / 60;
    const firstRow = firstId === orderA.id ? orderA : orderB;
    const prepRemFirst = prepRemainingMinutes(firstRow.prep_deadline, firstRow.order_status);
    const prepRemSecond = prepRemainingMinutes(secondRow.prep_deadline, secondRow.order_status);
    const soloEtaMin = soloEtaSec / 60;
    // F8: dispatch departs only when BOTH stops are ready — while stop-1 cooks,
    // stop-2's clock spends prepRemFirst before the route even starts.
    const batchedEtaMinEffective = batchedEtaMin + prepRemFirst;
    const promiseMin = prepRemSecond + soloEtaMin + PROMISE_BUFFER_MIN;
    if (!isDelayBatchable(batchedEtaMinEffective, soloEtaMin, promiseMin)) {
      return { success: false, error: 'Combine blocked: stop-2 would miss its promise' };
    }
    // S2-10: each stop earns its own stored delivery fee (the fee checkout
    // charged the customer). No trip discount, no dead-mile term.
    const firstFee = Number(firstRow.delivery_fee);
    const secondFee = Number(secondRow.delivery_fee);
    if (
      firstRow.delivery_fee == null ||
      secondRow.delivery_fee == null ||
      !Number.isFinite(firstFee) ||
      !Number.isFinite(secondFee) ||
      firstFee < 0 ||
      secondFee < 0
    ) {
      return { success: false, error: 'Delivery fee unavailable for a stop — refresh and try again' };
    }
    const { feeA: earningFirstStop, feeB: earningSecondStop, tripDeadMiles: tripDead } = priceTrip(
      firstFee,
      secondFee,
    );

    // The combine rewrites stop-2's ETA to the batched trip. Keep the solo
    // values on the batch audit row so a pre-dispatch cancellation can restore
    // the survivor exactly (S2-10).
    const soloEtaSnapshot =
      secondRow.duration_seconds != null || secondRow.eta_minutes != null
        ? {
            [secondId]: {
              duration_seconds: secondRow.duration_seconds,
              eta_minutes: secondRow.eta_minutes,
            },
          }
        : null;

    const batchId = randomUUID();
    const { error: rpcError } = await supabaseAdmin.rpc('join_batch', {
      p_batch_id: batchId,
      p_order_a_id: orderAIdFinal,
      p_order_b_id: orderBIdFinal,
      p_rider_id: rider.id,
      p_rider_phone: rider.phone || '',
      p_stop_order: [firstId, secondId],
      p_earning_a: earningFirstStop,
      p_earning_b: earningSecondStop,
      p_trip_km: tripKm,
      p_batched_eta_min_stop2: batchedEtaMinEffective,
      p_solo_eta_min_stop2: soloEtaMin,
      p_promise_min_stop2: promiseMin,
      p_trip_dead_miles: tripDead,
      p_created_by: 'admin',
    });

    if (rpcError) return { success: false, error: rpcError.message };

    if (soloEtaSnapshot) {
      const { error: snapshotError } = await supabaseAdmin
        .from('batches')
        .update({ solo_eta_snapshot: soloEtaSnapshot })
        .eq('id', batchId)
        .eq('restaurant_id', batchTenantId);
      if (snapshotError) {
        logger.error(`[combineAndDispatch] failed to store solo ETA snapshot for batch ${batchId}:`, snapshotError);
      }
    }

    // F9: stop-2 customers must not keep the solo ETA (solo + 5) after the trip
    // was batched — align the display with the gate allowance (solo+10 basis,
    // here the full batched trip + buffer so the number is honest when F8 adds
    // prep wait).
    try {
      const { error: etaError } = await supabaseAdmin
        .from('orders')
        .update(
          { duration_seconds: Math.round(tripRoute.durationSeconds), eta_minutes: Math.ceil(batchedEtaMinEffective + PROMISE_BUFFER_MIN) },
          { count: 'exact' },
        )
        .eq('id', secondId)
        .in('order_status', ['preparing', 'ready']);
      if (etaError) {
        logger.error(`[combineAndDispatch] failed to rewrite stop-2 ETA for order ${secondId}:`, etaError);
      }
    } catch (err) {
      logger.error(`[combineAndDispatch] failed to rewrite stop-2 ETA for order ${secondId}:`, err);
    }

    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    return {
      success: true,
      data: {
        batchId,
        orderAId: orderA.id,
        orderBId: orderB.id,
        riderId: rider.id,
        riderName: rider.name || '',
        tripKm,
      },
    };
  } catch (err) {
    logger.error('[combineAndDispatch] failed:', err);
    return { success: false, error: 'Failed to combine orders' };
  }
}

export interface LostBatchAlert {
  kind: 'merge';
  riderId: string;
  riderName: string;
  orderAId: string;
  orderBId: string;
  tripKm: number;
  soloA: number;
  soloB: number;
  tripEarning: number;
}

/**
 * Post-hoc merge (B4): surface same-rider solo pairs that SHOULD be one trip.
 * Read-only advisory — polled on the existing 5 s dashboard cycle. Only
 * feasible alerts are surfaced. Rider online status is ignored per G1 (both
 * stops are already held); inactive riders are excluded.
 * Spec: BATCH-NIGHTLY-PROMPT.md Phase 2c.
 */
export async function getLostBatchAlerts(): Promise<{
  success: boolean;
  data?: LostBatchAlert[];
  error?: string;
}> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const tenantRes = await resolveOptionalBatchTenant();
    if (!tenantRes.ok) return { success: false, error: tenantRes.error };
    const activeTenantId = tenantRes.tenant?.id ?? null;

    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    let heldQuery = supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS);
    if (activeTenantId) {
      heldQuery = heldQuery.eq('restaurant_id', activeTenantId);
    }
    const { data: heldRows, error: heldError } = await heldQuery
      .in('order_status', ['preparing', 'ready'])
      .not('rider_id', 'is', null)
      .is('rapido_booked_at', null)
      .is('batch_id', null)
      .is('deleted_at', null);

    if (heldError) return { success: false, error: heldError.message };
    if (!heldRows || heldRows.length === 0) return { success: true, data: [] };

    const riderIds = Array.from(
      new Set(
        heldRows
          .map((o) => o.rider_id)
          .filter((id): id is string => id !== null)
      )
    );

    const { data: riderRows, error: riderError } = await supabaseAdmin
      .from('riders')
      .select('id, name, is_active')
      .in('id', riderIds);

    if (riderError) return { success: false, error: riderError.message };

    // Inactive riders excluded; online ignored per G1 (stops already held).
    const riderLookup = new Map(
      (riderRows || [])
        .filter((r) => r.is_active !== false)
        .map((r) => [r.id, r.name || ''])
    );

    const held = heldRows
      .map(toBatchableOrder)
      .filter((o) => o.rider_id !== null && riderLookup.has(o.rider_id));
    const heldRowById = new Map(heldRows.map((r) => [r.id, r] as const));
    const pairsFromFindLostBatchPairs = findLostBatchPairs(held);

    const pairs: GatePair[] = [];
    const riderByPairKey = new Map<string, string>();
    for (const lostPair of pairsFromFindLostBatchPairs) {
      const rowA = heldRowById.get(lostPair.orderA.id);
      const rowB = heldRowById.get(lostPair.orderB.id);
      if (!rowA || !rowB) continue;
      if ((rowA.restaurant_id ?? null) !== (rowB.restaurant_id ?? null)) continue;
      if (activeTenantId && rowA.restaurant_id !== activeTenantId) continue;
      const key = `${lostPair.orderA.id}:${lostPair.orderB.id}`;
      pairs.push({
        key,
        orderA: {
          id: lostPair.orderA.id,
          lat: lostPair.orderA.lat,
          lng: lostPair.orderA.lng,
          distance_km: lostPair.orderA.distance_km,
          duration_seconds: rowA.duration_seconds,
          prep_deadline: rowA.prep_deadline,
          order_status: rowA.order_status,
        },
        orderB: {
          id: lostPair.orderB.id,
          lat: lostPair.orderB.lat,
          lng: lostPair.orderB.lng,
          distance_km: lostPair.orderB.distance_km,
          duration_seconds: rowB.duration_seconds,
          prep_deadline: rowB.prep_deadline,
          order_status: rowB.order_status,
        },
      });
      riderByPairKey.set(key, lostPair.riderId);
    }

    const verdicts = await resolveBatchGate(
      'owner:alerts',
      resto,
      pairs,
      estimateOnlyMatrixFetch,
      { includeFirstPrep: true }
    );

    const alerts: LostBatchAlert[] = [];
    for (const p of pairs) {
      const verdict = verdicts.get(p.key);
      if (!verdict || !verdict.feasible) continue;
      const riderId = riderByPairKey.get(p.key)!;
      const rowA = heldRowById.get(p.orderA.id) as BatchOrderRow | undefined;
      const rowB = heldRowById.get(p.orderB.id) as BatchOrderRow | undefined;
      // S2-10: each stop pays its own stored delivery fee — no slab formula.
      const feeA = Number(rowA?.delivery_fee ?? 0);
      const feeB = Number(rowB?.delivery_fee ?? 0);
      alerts.push({
        kind: 'merge',
        riderId,
        riderName: riderLookup.get(riderId) || '',
        orderAId: p.orderA.id,
        orderBId: p.orderB.id,
        tripKm: Math.round(verdict.tripKm * 100) / 100,
        soloA: Number.isFinite(feeA) ? feeA : 0,
        soloB: Number.isFinite(feeB) ? feeB : 0,
        tripEarning: (Number.isFinite(feeA) ? feeA : 0) + (Number.isFinite(feeB) ? feeB : 0),
      });
    }
    return { success: true, data: alerts };
  } catch (err) {
    logger.error('[getLostBatchAlerts] failed:', err);
    return { success: false, error: 'Failed to load lost-batch alerts' };
  }
}

export interface AutoCompletedOrder {
  id: string;
  auto_completed_at: string;
}

export async function getAutoCompletedOrders(): Promise<AutoCompletedOrder[]> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return [];
    const scope = await ownerReadTenant();
    if (!scope.ok) return [];
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    let queryBuilder = supabaseAdmin
      .from('orders')
      .select('id, auto_completed_at')
      .not('auto_completed_at', 'is', null)
      .gte('auto_completed_at', since);

    if (scope.tenantId) {
      queryBuilder = queryBuilder.eq('restaurant_id', scope.tenantId);
    }

    const { data, error } = await queryBuilder
      .order('auto_completed_at', { ascending: false })
      .limit(10);

    if (error) return [];
    return (data as AutoCompletedOrder[]) ?? [];
  } catch {
    return [];
  }
}

/**
 * Post-hoc merge (B4): owner one-tap merge of a same-rider held pair.
 * Mirrors combineAndDispatch, except B is already rider-held: asserts the same
 * non-null rider_id on both orders, asserts rider is_active (online ignored
 * per G1), validates via the delay rule isDelayBatchable, and joins atomically via
 * join_batch_held_pair (whose SQL delay rule is the true second gate).
 */
export async function combineHeldPair(orderAId: string, orderBId: string) {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error };

    const tenantRes = await resolveOptionalBatchTenant();
    if (!tenantRes.ok) return { success: false, error: tenantRes.error };

    if (!isValidUUID(orderAId) || !isValidUUID(orderBId)) {
      return { success: false, error: 'Invalid order ID' };
    }
    if (orderAId === orderBId) {
      return { success: false, error: 'Cannot batch an order with itself' };
    }

    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    const { data: orderA } = await supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS)
      .eq('id', orderAId)
      .single();

    if (!orderA) return { success: false, error: 'Order A not found' };

    const { data: orderB } = await supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS)
      .eq('id', orderBId)
      .single();

    if (!orderB) return { success: false, error: 'Order B not found' };
    if ((orderA.restaurant_id ?? null) !== (orderB.restaurant_id ?? null)) {
      return { success: false, error: 'Cannot batch orders from different restaurants' };
    }
    if (tenantRes.tenant && orderA.restaurant_id !== tenantRes.tenant.id) {
      return { success: false, error: 'Orders do not belong to this restaurant' };
    }
    if (!orderA.rider_id || orderA.rider_id !== orderB.rider_id) {
      return { success: false, error: 'Orders are held by different riders (use normal combine)' };
    }

    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('id, name, phone, current_location, is_online, is_active, rider_memberships(id, restaurant_id, status)')
      .eq('id', orderA.rider_id)
      .single();

    if (!rider || rider.is_active === false) {
      return { success: false, error: 'Rider is inactive' };
    }

    // S2-10: same tenant + active-membership assertion as combineAndDispatch.
    const batchTenantId = tenantRes.tenant?.id ?? orderA.restaurant_id ?? null;
    if (!batchTenantId) {
      return { success: false, error: 'Orders do not belong to a restaurant' };
    }
    const membership = pickActiveRiderMembership(
      (rider as { rider_memberships?: unknown }).rider_memberships,
    );
    if (membership?.restaurantId !== batchTenantId) {
      return { success: false, error: 'Rider is not an active member of this restaurant' };
    }

    const batchableA = toBatchableOrder(orderA);
    const batchableB = toBatchableOrder(orderB);
    if (batchableA.batch_id !== null || batchableB.batch_id !== null) {
      return { success: false, error: 'Orders cannot be merged — already batched' };
    }
    if (batchableA.order_status !== 'preparing' && batchableA.order_status !== 'ready') {
      return { success: false, error: 'Order A must be preparing or ready' };
    }
    if (batchableB.order_status !== 'preparing' && batchableB.order_status !== 'ready') {
      return { success: false, error: 'Order B must be preparing or ready' };
    }
    if (batchableA.lat === null || batchableA.lng === null || batchableB.lat === null || batchableB.lng === null) {
      return { success: false, error: 'Missing stop coordinates' };
    }

    // Stop order: nearer-to-resto first. F7: the SQL fixes batch_index 1→A, 2→B,
    // so the canonical A/B MUST BE the stop order (batch_index equals the stop order by construction (F7)).
    const [firstId, secondId] = suggestStops(batchableA, batchableB, resto);
    const orderAIdFinal = firstId;
    const orderBIdFinal = secondId;
    const first = firstId === orderA.id ? batchableA : batchableB;
    if (first.lat === null || first.lng === null) {
      return { success: false, error: 'Missing stop coordinates' };
    }
    const second = secondId === orderA.id ? batchableA : batchableB;
    if (second.lat === null || second.lng === null) {
      return { success: false, error: 'Missing stop coordinates' };
    }

    // Real 2-stop route validates the merge. Failure blocks.
    const firstLat = first.lat;
    const firstLng = first.lng;
    const secondLat = second.lat;
    const secondLng = second.lng;
    const tripRoute = await fetchTripRouteCached(
      tripRouteKey(resto, { lat: firstLat, lng: firstLng }, { lat: secondLat, lng: secondLng }),
      () => getGoogleMapsTripRouteData(
        resto.lat,
        resto.lng,
        firstLat,
        firstLng,
        secondLat,
        secondLng
      )
    );
    if (!tripRoute) {
      return { success: false, error: 'Route unavailable — merge blocked. Never batch on a guess.' };
    }

    const tripKm = tripRoute.distanceKm;
    let distA: number | null = orderA.distance_km;
    if (distA === null || !Number.isFinite(distA)) {
      const ra = await getGoogleMapsRouteData(resto.lat, resto.lng, batchableA.lat!, batchableA.lng!);
      distA = ra ? ra.distanceKm : null;
    }
    let distB: number | null = orderB.distance_km;
    if (distB === null || !Number.isFinite(distB)) {
      const rb = await getGoogleMapsRouteData(resto.lat, resto.lng, batchableB.lat!, batchableB.lng!);
      distB = rb ? rb.distanceKm : null;
    }
    if (distA === null || distB === null) {
      return { success: false, error: 'Could not determine delivery distance — refresh and try again' };
    }
    const isSecondA = secondId === orderA.id;
    const secondRow = isSecondA ? orderA : orderB;
    const secondStop = isSecondA ? batchableA : batchableB;
    let soloEtaSec: number | null = secondRow.duration_seconds;
    if (soloEtaSec === null || !Number.isFinite(soloEtaSec)) {
      const r2 = await getGoogleMapsRouteData(resto.lat, resto.lng, secondStop.lat!, secondStop.lng!);
      soloEtaSec = r2 ? r2.durationSeconds : null;
    }
    if (soloEtaSec === null || !Number.isFinite(soloEtaSec)) {
      return { success: false, error: 'Could not determine delivery distance — refresh and try again' };
    }
    const batchedEtaMin = tripRoute.durationSeconds / 60;
    const firstRow = firstId === orderA.id ? orderA : orderB;
    const prepRemFirst = prepRemainingMinutes(firstRow.prep_deadline, firstRow.order_status);
    const prepRemSecond = prepRemainingMinutes(secondRow.prep_deadline, secondRow.order_status);
    const soloEtaMin = soloEtaSec / 60;
    // F8: dispatch departs only when BOTH stops are ready — while stop-1 cooks,
    // stop-2's clock spends prepRemFirst before the route even starts.
    const batchedEtaMinEffective = batchedEtaMin + prepRemFirst;
    const promiseMin = prepRemSecond + soloEtaMin + PROMISE_BUFFER_MIN;
    if (!isDelayBatchable(batchedEtaMinEffective, soloEtaMin, promiseMin)) {
      return { success: false, error: 'Merge blocked: stop-2 would miss its promise' };
    }
    // S2-10: each stop earns its own stored delivery fee (the fee checkout
    // charged the customer). No trip discount, no dead-mile term.
    const firstFee = Number(firstRow.delivery_fee);
    const secondFee = Number(secondRow.delivery_fee);
    if (
      firstRow.delivery_fee == null ||
      secondRow.delivery_fee == null ||
      !Number.isFinite(firstFee) ||
      !Number.isFinite(secondFee) ||
      firstFee < 0 ||
      secondFee < 0
    ) {
      return { success: false, error: 'Delivery fee unavailable for a stop — refresh and try again' };
    }
    const { feeA: earningFirstStop, feeB: earningSecondStop, tripDeadMiles: tripDead } = priceTrip(
      firstFee,
      secondFee,
    );

    const soloEtaSnapshot =
      secondRow.duration_seconds != null || secondRow.eta_minutes != null
        ? {
            [secondId]: {
              duration_seconds: secondRow.duration_seconds,
              eta_minutes: secondRow.eta_minutes,
            },
          }
        : null;

    const batchId = randomUUID();
    const { error: rpcError } = await supabaseAdmin.rpc('join_batch_held_pair', {
      p_batch_id: batchId,
      p_order_a_id: orderAIdFinal,
      p_order_b_id: orderBIdFinal,
      p_rider_id: rider.id,
      p_rider_phone: rider.phone || '',
      p_stop_order: [firstId, secondId],
      p_earning_a: earningFirstStop,
      p_earning_b: earningSecondStop,
      p_trip_km: tripKm,
      p_batched_eta_min_stop2: batchedEtaMinEffective,
      p_solo_eta_min_stop2: soloEtaMin,
      p_promise_min_stop2: promiseMin,
      p_trip_dead_miles: tripDead,
      p_created_by: 'admin',
    });

    if (rpcError) return { success: false, error: rpcError.message };

    if (soloEtaSnapshot) {
      const { error: snapshotError } = await supabaseAdmin
        .from('batches')
        .update({ solo_eta_snapshot: soloEtaSnapshot })
        .eq('id', batchId)
        .eq('restaurant_id', batchTenantId);
      if (snapshotError) {
        logger.error(`[combineHeldPair] failed to store solo ETA snapshot for batch ${batchId}:`, snapshotError);
      }
    }

    // F9: stop-2 customers must not keep the solo ETA (solo + 5) after the trip
    // was batched — align the display with the gate allowance (solo+10 basis,
    // here the full batched trip + buffer so the number is honest when F8 adds
    // prep wait).
    try {
      const { error: etaError } = await supabaseAdmin
        .from('orders')
        .update(
          { duration_seconds: Math.round(tripRoute.durationSeconds), eta_minutes: Math.ceil(batchedEtaMinEffective + PROMISE_BUFFER_MIN) },
          { count: 'exact' },
        )
        .eq('id', secondId)
        .in('order_status', ['preparing', 'ready']);
      if (etaError) {
        logger.error(`[combineHeldPair] failed to rewrite stop-2 ETA for order ${secondId}:`, etaError);
      }
    } catch (err) {
      logger.error(`[combineHeldPair] failed to rewrite stop-2 ETA for order ${secondId}:`, err);
    }

    revalidatePath('/admin/orders');
    revalidatePath('/admin/reports');
    return {
      success: true,
      data: {
        batchId,
        orderAId: orderA.id,
        orderBId: orderB.id,
        riderId: rider.id,
        riderName: rider.name || '',
        tripKm,
      },
    };
  } catch (err) {
    logger.error('[combineHeldPair] failed:', err);
    return { success: false, error: 'Failed to merge orders' };
  }
}

export async function initiateRefund(orderId: string, amountOverride?: number) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  // S1-09 review: the admin session is deployment-wide, so the request path is
  // the only tenant claim. A slug-routed request may refund only its own
  // tenant's order; invalid slug fails closed. Apex keeps the legacy bridge.
  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  try {
    return await executeRefund(orderId, amountOverride, scope.tenantId);
  } catch (err) {
    logger.error('[initiateRefund] Unexpected error:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

export async function recoverStuckRefunds(): Promise<{ success: boolean; error?: string; recovered?: number; reverted?: number; autoRefunded?: number; failed?: number }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  return runRefundRecovery();
}

type NonNegativeRestaurantSettingColumn = 'min_order_amount';

async function updateNumericRestaurantSetting(
  column: NonNegativeRestaurantSettingColumn,
  value: number,
  invalidError: string,
  saveError: string,
): Promise<{ success: boolean; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 9_999_999) {
    return { success: false, error: invalidError };
  }
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const payload = {
    restaurant_id: tenantRes.tenant.id,
    min_order_amount: parsed,
    updated_at: new Date().toISOString(),
  } as unknown as TenantInsert<'restaurant_settings_v2'>;

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    payload,
    'restaurant_id',
  );
  if (error) {
    logger.error(`${saveError}:`, error);
    return { success: false, error: saveError };
  }
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/checkout');
  return { success: true };
}

/**
 * S1-05: persist the owner's cancellation fee policy for the path tenant.
 * `flat` is a rupee amount capped at the order total at cancel time;
 * `percentage` is applied to the discounted food subtotal (excluding GST) and
 * capped at that subtotal.
 */
export async function updateCancellationPolicy(
  type: CancellationFeeType,
  value: number,
): Promise<
  | { success: true; data: { type: CancellationFeeType; value: number } }
  | { success: false; error: string }
> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  if (!isCancellationFeeType(type)) {
    return { success: false, error: 'Invalid cancellation fee type' };
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 9_999_999) {
    return { success: false, error: 'Invalid cancellation fee' };
  }
  if (type === 'percentage' && parsed > 100) {
    return { success: false, error: 'Cancellation percentage must be between 0 and 100.' };
  }
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      cancellation_fee_type: type,
      cancellation_fee: parsed,
      updated_at: new Date().toISOString(),
    },
    'restaurant_id',
  );
  if (error) {
    logger.error('Failed to save cancellation policy:', error);
    return { success: false, error: 'Failed to save cancellation policy' };
  }
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/checkout');
  return { success: true, data: { type, value: parsed } };
}

/**
 * S2-02: persist the owner's per-started-kilometre delivery rate for the path
 * tenant. The customer's fee and the rider's pay both derive from this number,
 * and the write never touches the deployment-global settings rows.
 */
export async function updateDeliveryRate(
  ratePerKm: number,
): Promise<
  | { success: true; data: { ratePerKm: number } }
  | { success: false; error: string }
> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  const parsed = Number(ratePerKm);
  const validationError = validateDeliveryFeeConfig({ perKmRate: parsed });
  if (validationError) {
    return { success: false, error: validationError };
  }
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      delivery_rate_per_km: parsed,
      updated_at: new Date().toISOString(),
    },
    'restaurant_id',
  );
  if (error) {
    logger.error('Failed to save delivery rate:', error);
    return { success: false, error: 'Failed to save delivery rate' };
  }
  // The cached tenant rate is tagged; expire it now so the checkout preview
  // agrees with the fee createOrder will store on the next order.
  revalidateTag('delivery-fee', { expire: 0 });
  revalidateTag('settings', { expire: 0 });
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/checkout');
  return { success: true, data: { ratePerKm: parsed } };
}

export async function updateMinOrderAmount(minAmount: number) {
  return updateNumericRestaurantSetting(
    'min_order_amount',
    minAmount,
    'Invalid minimum order value',
    'Failed to save minimum order value',
  );
}

const OPERATING_HOURS_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

type RequestTenantSettingsPatch =
  | { open_time: string | null; close_time: string | null }
  | { prep_time_minutes: number };

/**
 * Operating hours and prep time are tenant data. A slug-routed request writes
 * the path tenant's `restaurant_settings_v2` row; an apex request keeps the
 * legacy deployment singleton bridge; an unresolvable slug fails closed rather
 * than silently rewriting the deployment-wide row.
 */
async function writeRequestTenantSettings(
  patch: RequestTenantSettingsPatch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { ok: false, error: 'Unknown restaurant' };
  }

  const updatedAt = new Date().toISOString();
  if (requestTenant.kind === 'path') {
    const { error } = await tenantDb(requestTenant.tenant.id).upsert(
      'restaurant_settings_v2',
      {
        restaurant_id: requestTenant.tenant.id,
        ...patch,
        updated_at: updatedAt,
      } as unknown as TenantInsert<'restaurant_settings_v2'>,
      'restaurant_id',
    );
    return error ? { ok: false, error: error.message } : { ok: true };
  }

  const { error } = await supabaseAdmin
    .from('restaurant_settings')
    .update({ ...patch, updated_at: updatedAt })
    .eq('id', 1);
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function updateOperatingHours(
  openTime: string | null,
  closeTime: string | null,
): Promise<{ success: boolean; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const open = openTime?.trim() === '' ? null : openTime;
  const close = closeTime?.trim() === '' ? null : closeTime;

  if ((open === null) !== (close === null)) {
    return { success: false, error: 'Both opening and closing times are required together (or leave both blank).' };
  }
  if (open !== null && close !== null) {
    if (!OPERATING_HOURS_RE.test(open) || !OPERATING_HOURS_RE.test(close)) {
      return { success: false, error: 'Operating hours must use the 24-hour HH:MM format.' };
    }
    if (open === close) {
      return { success: false, error: 'Opening and closing times cannot be identical.' };
    }
  }

  const write = await writeRequestTenantSettings({ open_time: open, close_time: close });
  if (!write.ok) return { success: false, error: write.error };
  revalidatePath('/admin/settings');
  revalidatePath('/checkout');
  return { success: true };
}

export async function updatePrepTime(minutes: number) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (typeof minutes !== 'number' || isNaN(minutes) || minutes < 5 || minutes > 120) {
    return { success: false, error: 'Prep time must be between 5 and 120 minutes.' };
  }

  const write = await writeRequestTenantSettings({ prep_time_minutes: minutes });
  if (!write.ok) return { success: false, error: write.error };
  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  return { success: true };
}

export async function getOrdersForOwner(statusFilter?: string, query?: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  let queryBuilder = supabaseAdmin
    .from('orders')
    .select('*')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(50);

  // Owner lists are per tenant: B's orders never appear in A's dashboard.
  if (scope.tenantId) {
    queryBuilder = queryBuilder.eq('restaurant_id', scope.tenantId);
  }

  if (statusFilter) {
    queryBuilder = queryBuilder.eq('order_status', statusFilter);
  }

  // Owner-dashboard search (?q=): same filter the page applies to
  // initialOrders, so the 15s poll no longer clobbers a filtered view.
  const cleanQuery = sanitizeOrderSearchQuery(query);
  if (cleanQuery) {
    queryBuilder = queryBuilder.or(buildOrderSearchOrClause(cleanQuery));
  }

  // Demo: 30-second grace period filter for confirmed orders (can be changed to 15s/30s later)
  if (statusFilter === 'confirmed') {
    const thirtySecondsAgo = new Date(Date.now() - 30000).toISOString();
    queryBuilder = queryBuilder.lte('created_at', thirtySecondsAgo);
  }

  const { data, error } = await queryBuilder;
  if (error) return { success: false, error: error.message };
  return { success: true, data: data || [] };
}

export async function getConfirmedOrders() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  let queryBuilder = supabaseAdmin
    .from('orders')
    .select('*')
    .is('deleted_at', null)
    .eq('order_status', 'confirmed');

  if (scope.tenantId) {
    queryBuilder = queryBuilder.eq('restaurant_id', scope.tenantId);
  }

  const { data } = await queryBuilder.order('created_at', { ascending: true });

  // S1-04: only released orders ring, anchored on COALESCE(paid_at, created_at)
  // for online orders and created_at for COD. Expired orders are left to
  // auto-cancel and stop ringing.
  const now = Date.now();
  const ringing = (data ?? []).filter((order) => {
    const row = order as {
      payment_method?: string | null;
      payment_status?: string | null;
      paid_at?: string | null;
      created_at?: string | null;
    };
    return (
      resolveBellState(
        {
          payment_method: row.payment_method ?? null,
          payment_status: row.payment_status ?? null,
          paid_at: row.paid_at ?? null,
          created_at: row.created_at ?? null,
        },
        now
      ).phase === 'released'
    );
  });

  return { success: true, data: ringing };
}

export async function getWeeklyRiderPayouts() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  // S2-09: the preview is tenant money. The tenant is the request path (or the
  // deployment bridge at apex) and is never accepted from the client.
  let tenantRes: Awaited<ReturnType<typeof resolveOrderTenant>>;
  try {
    tenantRes = await resolveOrderTenant();
  } catch (err) {
    logger.error('[OwnerActions] weekly payouts tenant resolution failed', err);
    return { success: false, error: 'Unknown restaurant' };
  }
  if (!tenantRes) return { success: false, error: 'Unknown restaurant' };
  const db = tenantDb(tenantRes.tenantId);

  // Calculate Monday 00:00 IST of current calendar week
  const now = new Date();
  const indiaTime = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  const dayOfWeek = indiaTime.getUTCDay();
  const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const mondayIndia = new Date(indiaTime);
  mondayIndia.setUTCDate(mondayIndia.getUTCDate() - daysSinceMonday);
  const mondayYyyy = mondayIndia.getUTCFullYear();
  const mondayMm = String(mondayIndia.getUTCMonth() + 1).padStart(2, '0');
  const mondayDd = String(mondayIndia.getUTCDate()).padStart(2, '0');
  const mondayIso = new Date(`${mondayYyyy}-${mondayMm}-${mondayDd}T00:00:00+05:30`).toISOString();

  const { data: orders, error: ordersError } = await db
    .select('orders', 'rider_id, rider_earning, distance_km, delivered_at, batch_id')
    .is('deleted_at', null)
    .eq('order_status', 'delivered')
    .not('rider_id', 'is', null)
    .gte('delivered_at', mondayIso)
    .order('delivered_at', { ascending: true });

  if (ordersError) {
    logger.error('[OwnerActions] weekly payouts delivered query failed', ordersError);
    return { success: false, error: 'Could not load rider payouts' };
  }

  const [cancelledRes, returnsRes, payoutConfig] = await Promise.all([
    db
      .select('orders', 'rider_id, rider_earning, cancellation_stage, utf_at')
      .is('deleted_at', null)
      .eq('order_status', 'cancelled')
      .not('rider_id', 'is', null)
      .not('cancellation_stage', 'is', null)
      .gte('updated_at', mondayIso)
      .lte('updated_at', new Date().toISOString()),
    db
      .select('order_returns', 'rider_id, status, penalty_amount')
      .in('status', ['returned', 'force_closed'])
      .gte('confirmed_at', mondayIso),
    getRiderPayoutConfig(),
  ]);

  if (cancelledRes.error) {
    logger.error('[OwnerActions] weekly payouts cancelled query failed', cancelledRes.error);
    return { success: false, error: 'Could not load rider payouts' };
  }
  if (returnsRes.error) {
    logger.error('[OwnerActions] weekly payouts returns query failed', returnsRes.error);
    return { success: false, error: 'Could not load rider payouts' };
  }

  const weekStartDate = `${mondayYyyy}-${mondayMm}-${mondayDd}`;
  const { data: settlements, error: settlementsError } = await db
    .select('rider_settlements', 'rider_id, total_amount, settled_at')
    .eq('week_start', weekStartDate);

  if (settlementsError) {
    logger.error('[OwnerActions] weekly payouts settlements query failed', settlementsError);
    return { success: false, error: 'Could not load rider payouts' };
  }

  // Group delivered by rider
  type DeliveredRow = {
    rider_id: string | null;
    rider_earning: number | null;
    distance_km: number | null;
    delivered_at: string | null;
    batch_id: string | null;
  };
  type CancelledRow = {
    rider_id: string | null;
    rider_earning: number | null;
    cancellation_stage: number | null;
    utf_at: string | null;
  };
  type ReturnRow = {
    rider_id: string | null;
    status: string | null;
    penalty_amount: number | null;
  };
  type SettlementRow = {
    rider_id: string;
    total_amount: number | null;
    settled_at: string | null;
  };

  const deliveredRows = (orders ?? []) as unknown as DeliveredRow[];
  const cancelledRows = (cancelledRes.data ?? []) as unknown as CancelledRow[];
  const returnRows = (returnsRes.data ?? []) as unknown as ReturnRow[];
  const settlementRows = (settlements ?? []) as unknown as SettlementRow[];

  const riderMap = new Map<string, {
    deliveries: number;
    deliveryFees: number;
    pickupPay: number;
    earnings: number;
  }>();

  for (const order of deliveredRows) {
    if (!order.rider_id) continue;
    let rider = riderMap.get(order.rider_id);
    if (!rider) {
      rider = { deliveries: 0, deliveryFees: 0, pickupPay: 0, earnings: 0 };
      riderMap.set(order.rider_id, rider);
    }

    rider.deliveries += 1;
    rider.earnings += order.rider_earning || 0;
    rider.deliveryFees += order.rider_earning || 0;
    rider.pickupPay += 0;
  }

  const cancelledByRider = new Map<string, Array<{
    rider_earning: number | null;
    cancellation_stage: number | null;
    utf_at: string | null;
  }>>();
  for (const o of cancelledRows) {
    if (!o.rider_id) continue;
    const list = cancelledByRider.get(o.rider_id) ?? [];
    list.push({
      rider_earning: o.rider_earning,
      cancellation_stage: o.cancellation_stage,
      utf_at: o.utf_at,
    });
    cancelledByRider.set(o.rider_id, list);
  }

  const returnsByRider = new Map<string, Array<{
    status: string | null;
    penalty_amount: number | null;
  }>>();
  for (const r of returnRows) {
    if (!r.rider_id) continue;
    const list = returnsByRider.get(r.rider_id) ?? [];
    list.push({
      status: r.status,
      penalty_amount: r.penalty_amount,
    });
    returnsByRider.set(r.rider_id, list);
  }

  const settlementMap = new Map(
    settlementRows.map((s) => [
      s.rider_id,
      { totalAmount: Number(s.total_amount ?? 0), settledAt: s.settled_at ?? null },
    ]),
  );

  const allRiderIds = new Set([
    ...riderMap.keys(),
    ...cancelledByRider.keys(),
    ...returnsByRider.keys(),
  ]);

  if (allRiderIds.size === 0) return { success: true, data: [] };

  // Fetch rider names
  const { data: riders, error: ridersError } = await supabaseAdmin
    .from('riders')
    .select('id, name, phone, is_online')
    .in('id', Array.from(allRiderIds));

  if (ridersError) {
    logger.error('[OwnerActions] weekly payouts rider lookup failed', ridersError);
    return { success: false, error: 'Could not load rider payouts' };
  }

  const riderLookup = new Map((riders || []).map(r => [r.id, r]));

  const payouts = await Promise.all(
    Array.from(allRiderIds).map(async (riderId) => {
      const stats = riderMap.get(riderId) ?? { deliveries: 0, deliveryFees: 0, pickupPay: 0 };
      const riderInfo = riderLookup.get(riderId);
      const riderDelivered = deliveredRows.filter((o) => o.rider_id === riderId);
      const riderCancelled = cancelledByRider.get(riderId) ?? [];
      const riderReturns = returnsByRider.get(riderId) ?? [];
      const breakdown = computeSettlementBreakdown(
        riderDelivered,
        riderCancelled,
        riderReturns,
        payoutConfig,
      );
      const weekTotalDue = breakdown.netTotal;
      const penaltyTotal = breakdown.penaltyTotal;
      const payableActivity = hasSettlementActivity(riderDelivered, riderCancelled, riderReturns);
      const settlement = settlementMap.get(riderId);
      const settledAmount = settlement?.totalAmount ?? 0;
      const balance = weekTotalDue - settledAmount;
      return {
        riderId,
        riderName: riderInfo?.name || 'Unknown',
        riderPhone: riderInfo?.phone || '',
        isOnline: riderInfo?.is_online ?? null,
        weekDeliveries: stats.deliveries,
        weekDeliveryFees: breakdown.deliveredEarnings,
        weekPickupPay: stats.pickupPay,
        weekBonus: 0,
        weekTotalDue,
        penaltyTotal,
        settledAmount,
        settledAt: settlement?.settledAt ?? null,
        balance,
        isSettled: settlement != null && Math.abs(balance) <= 0.01,
        hasPayableActivity: payableActivity,
      };
    }),
  );

  payouts.sort((a, b) => b.weekTotalDue - a.weekTotalDue);
  return { success: true, data: payouts };
}

export async function getRiderInfoById(riderId: string): Promise<{ name: string; phone: string; is_online: boolean | null } | null> {
  const auth = await verifyAdminSession();
  if (!auth.success) return null;
  if (!isValidUUID(riderId)) return null;

  const { data, error } = await supabaseAdmin
    .from('riders')
    .select('name, phone, is_online')
    .eq('id', riderId)
    .single();

  if (error || !data) return null;
  return { name: data.name || '', phone: data.phone || '', is_online: data.is_online ?? null };
}

export async function getOrderPickupCode(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  try {
    const { data: order, error: orderErr } = await supabaseAdmin
      .from('orders')
      .select('order_status, restaurant_id')
      .eq('id', orderId)
      .single();

    if (orderErr || !order) return { success: false, error: 'Order not found' };

    if (order.order_status !== 'preparing' && order.order_status !== 'ready') {
      return { success: true, data: { code: null } };
    }

    const readCode = async () => {
      const { data, error } = await supabaseAdmin
        .from('order_pickup_codes')
        .select('code_enc, closed_at')
        .eq('order_id', orderId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    };

    let codeRow = await readCode();

    // Pre-deploy orders may not have a row; mint lazily so the owner can show it.
    if (!codeRow) {
      const minted = await mintPickupCode(orderId, order.restaurant_id ?? null);
      if (!minted.success) return { success: false, error: minted.error };
      codeRow = await readCode();
    }

    if (!codeRow || codeRow.closed_at) {
      return { success: true, data: { code: null } };
    }

    const code = decryptPickupOtp(codeRow.code_enc);
    return { success: true, data: { code } };
  } catch (err) {
    logger.error('[getOrderPickupCode] failed:', err);
    return { success: false, error: 'Failed to load pickup code' };
  }
}

interface OwnerReturnOrderRow {
  id: string;
  restaurant_id: string | null;
  cancellation_refund_amount: number | null;
}

interface OwnerReturnRow {
  id: string;
  status: string;
  created_at: string;
  handed_back_at: string | null;
  rider_id: string | null;
  penalty_amount: number | string | null;
}

interface OwnerReturnContext {
  tenantId: string;
  order: OwnerReturnOrderRow;
  ret: OwnerReturnRow;
}

/**
 * S2-07: resolve a return through its parent order.
 *
 * The tenant is the parent order's `restaurant_id`, never a client value. When
 * the request is slug-routed, A's admin surface cannot resolve B's order: a
 * cross-tenant id is indistinguishable from a missing one. The return row must
 * carry that same tenant, so a stale or forged row cannot borrow the order.
 */
async function loadOwnerReturn(
  orderId: string,
): Promise<{ ok: true; ctx: OwnerReturnContext } | { ok: false; error: string }> {
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { ok: false, error: 'Unknown restaurant' };
  }

  const { data: orderData, error: orderError } = await supabaseAdmin
    .from('orders')
    .select('id, restaurant_id, cancellation_refund_amount')
    .eq('id', orderId)
    .maybeSingle();
  if (orderError || !orderData) {
    return { ok: false, error: 'Order not found' };
  }

  const order = orderData as unknown as OwnerReturnOrderRow;
  if (!order.restaurant_id) {
    return { ok: false, error: 'Order not found' };
  }
  if (requestTenant.kind === 'path' && requestTenant.tenant.id !== order.restaurant_id) {
    return { ok: false, error: 'Order not found' };
  }
  const tenantId = order.restaurant_id;

  const { data: returnData, error: returnError } = await supabaseAdmin
    .from('order_returns')
    .select('id, status, created_at, handed_back_at, rider_id, penalty_amount, restaurant_id')
    .eq('order_id', orderId)
    .eq('restaurant_id', tenantId)
    .maybeSingle();
  if (returnError || !returnData) {
    return { ok: false, error: 'No return found for this order' };
  }

  return {
    ok: true,
    ctx: { tenantId, order, ret: returnData as unknown as OwnerReturnRow },
  };
}

/**
 * Part C: order ids with a pending food-return, so the owner dashboard can
 * surface the return controls on the right cards. Scoped to the request tenant.
 */
export async function getPendingReturnOrderIds(): Promise<{ success: boolean; data?: string[]; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  try {
    let query = supabaseAdmin
      .from('order_returns')
      .select('order_id')
      .eq('status', 'pending');
    if (scope.tenantId) {
      query = query.eq('restaurant_id', scope.tenantId);
    }
    const { data, error } = await query;
    if (error) return { success: false, error: error.message };
    return { success: true, data: (data ?? []).map((r) => r.order_id) };
  } catch (err) {
    logger.error('[getPendingReturnOrderIds] failed:', err);
    return { success: false, error: 'Failed to load returns' };
  }
}

export interface ReturnPenaltyCandidate {
  orderId: string;
  status: 'returned' | 'force_closed';
  createdAt: string;
  maxPenalty: number;
}

/**
 * S2-07: recently resolved returns with no penalty yet. The owner can file a
 * capped, evidence-backed penalty for up to seven days after the return.
 */
export async function getReturnPenaltyCandidates(): Promise<{
  success: boolean;
  data?: ReturnPenaltyCandidate[];
  error?: string;
}> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  const sevenDaysAgo = new Date(
    Date.now() - RETURN_PENALTY_WINDOW_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  try {
    let query = supabaseAdmin
      .from('order_returns')
      .select('order_id, status, created_at, orders(cancellation_refund_amount)')
      .in('status', ['returned', 'force_closed'])
      .eq('penalty_amount', 0)
      .gte('created_at', sevenDaysAgo);
    if (scope.tenantId) {
      query = query.eq('restaurant_id', scope.tenantId);
    }

    const { data, error } = await query;
    if (error) return { success: false, error: error.message };

    const rows = (data ?? []) as unknown as Array<{
      order_id: string;
      status: string;
      created_at: string;
      orders:
        | { cancellation_refund_amount: number | null }
        | Array<{ cancellation_refund_amount: number | null }>
        | null;
    }>;

    const candidates = rows
      .map((row) => {
        const joined = Array.isArray(row.orders) ? row.orders[0] : row.orders;
        const cap = Number(joined?.cancellation_refund_amount);
        return {
          orderId: row.order_id,
          status: row.status as ReturnPenaltyCandidate['status'],
          createdAt: row.created_at,
          maxPenalty: Number.isFinite(cap) ? Math.max(0, cap) : 0,
        };
      })
      .filter((row) => row.maxPenalty > 0);

    return { success: true, data: candidates };
  } catch (err) {
    logger.error('[getReturnPenaltyCandidates] failed:', err);
    return { success: false, error: 'Failed to load return penalties' };
  }
}

/**
 * Part C: owner confirms the rider handed the cancelled food back. Closes the
 * pending return so the rider can take new work again and releases the held
 * stage-3 refund. A penalty is filed separately, with evidence.
 */
export async function confirmFoodReturn(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  try {
    const loaded = await loadOwnerReturn(orderId);
    if (!loaded.ok) return { success: false, error: loaded.error };
    const { tenantId, ret } = loaded.ctx;

    if (ret.status !== 'pending') return { success: true };

    const nowIso = new Date().toISOString();
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update({
        status: 'returned',
        confirmed_by: 'owner',
        confirmed_at: nowIso,
      })
      .eq('order_id', orderId)
      .eq('restaurant_id', tenantId)
      .eq('status', 'pending')
      .select('id');
    if (updateError) return { success: false, error: updateError.message };
    if ((updated ?? []).length === 0) return { success: true };

    const refundRes = await executeRefund(orderId);
    if (!refundRes.success) {
      const msg = String(refundRes.error ?? '');
      if (!/no payment to refund|no razorpay payment/i.test(msg)) {
        logger.warn('[confirmFoodReturn] deferred refund failed:', refundRes.error);
        revalidatePath('/admin/orders');
        return { success: true, warning: `Return recorded, but the refund failed: ${msg}. The recovery sweep will retry.` };
      }
    }

    revalidatePath('/admin/orders');
    return { success: true };
  } catch (err) {
    logger.error('[confirmFoodReturn] failed:', err);
    return { success: false, error: 'Failed to confirm food return' };
  }
}

/**
 * S2-07: file a capped, evidence-backed return penalty within seven days.
 *
 * The return must already be resolved. The cap is the order's stored refund
 * entitlement. A second claim — or a claim after the window — is refused. The
 * recorded row is deducted by the settlement breakdown; there is no separate
 * penalty ledger.
 */
export async function fileReturnPenalty(
  orderId: string,
  opts: { amount?: number; reason?: string; evidenceUrl?: string } = {},
): Promise<{ success: boolean; data?: { penaltyAmount: number }; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const reason = (opts.reason ?? '').trim();
  if (reason.length < 3) {
    return { success: false, error: 'Penalty reason is required' };
  }

  const evidenceUrl = (opts.evidenceUrl ?? '').trim();
  if (!evidenceUrl) {
    return { success: false, error: 'Evidence is required' };
  }
  let parsedEvidence: URL;
  try {
    parsedEvidence = new URL(evidenceUrl);
  } catch {
    return { success: false, error: 'Evidence must be a valid URL' };
  }
  if (parsedEvidence.protocol !== 'http:' && parsedEvidence.protocol !== 'https:') {
    return { success: false, error: 'Evidence must be a valid URL' };
  }

  try {
    const loaded = await loadOwnerReturn(orderId);
    if (!loaded.ok) return { success: false, error: loaded.error };
    const { tenantId, order, ret } = loaded.ctx;

    if (ret.status !== 'returned' && ret.status !== 'force_closed') {
      return { success: false, error: 'Confirm or close the return before filing a penalty' };
    }
    if (Number(ret.penalty_amount ?? 0) > 0) {
      return { success: false, error: 'A penalty has already been filed for this return' };
    }

    const createdAtMs = new Date(ret.created_at).getTime();
    if (!Number.isFinite(createdAtMs)) {
      return { success: false, error: 'Return timestamp is unavailable' };
    }
    if (Date.now() - createdAtMs > RETURN_PENALTY_WINDOW_DAYS * 24 * 60 * 60 * 1000) {
      return { success: false, error: 'The seven-day penalty window has closed' };
    }

    const capRaw = Number(order.cancellation_refund_amount);
    const cap = Number.isFinite(capRaw) ? Math.max(0, capRaw) : 0;
    if (cap <= 0) {
      return { success: false, error: 'This order has no refundable amount to cap a penalty against' };
    }

    const requested = opts.amount === undefined ? cap : Number(opts.amount);
    if (!Number.isFinite(requested) || requested <= 0) {
      return { success: false, error: 'Penalty amount must be greater than zero' };
    }
    const penalty = Math.min(requested, cap);

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update({
        penalty_amount: penalty,
        penalty_reason: reason,
        evidence_url: evidenceUrl,
      })
      .eq('order_id', orderId)
      .eq('restaurant_id', tenantId)
      .in('status', ['returned', 'force_closed'])
      .eq('penalty_amount', 0)
      .select('id');
    if (updateError) return { success: false, error: updateError.message };
    if ((updated ?? []).length === 0) {
      return { success: false, error: 'A penalty has already been filed for this return' };
    }

    if (ret.rider_id) {
      const current = await getRiderPenaltyCount(ret.rider_id);
      await supabaseAdmin
        .from('riders')
        .update({ penalty_count: current + 1 })
        .eq('id', ret.rider_id);
      await enforcePenaltySuspension(ret.rider_id);
    }

    revalidatePath('/admin/orders');
    return { success: true, data: { penaltyAmount: penalty } };
  } catch (err) {
    logger.error('[fileReturnPenalty] failed:', err);
    return { success: false, error: 'Failed to file the return penalty' };
  }
}

/**
 * Part C: owner force-closes a return the rider never completed, but only once
 * the two-hour return window has elapsed. Force-closing never applies a
 * penalty; the owner files one separately within the seven-day window.
 */
export async function forceCloseReturn(
  orderId: string,
  opts: { reason?: string; evidenceUrl?: string } = {},
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  if ((opts.reason ?? '').trim().length < 3) {
    return { success: false, error: 'Reason is required to force-close' };
  }
  try {
    const loaded = await loadOwnerReturn(orderId);
    if (!loaded.ok) return { success: false, error: loaded.error };
    const { tenantId, ret } = loaded.ctx;

    if (ret.status !== 'pending') return { success: true };

    const ageMin = (Date.now() - new Date(ret.created_at).getTime()) / 60_000;
    if (!Number.isFinite(ageMin) || ageMin < RETURN_FORCE_CLOSE_MINUTES) {
      return { success: false, error: `You can force-close after ${RETURN_FORCE_CLOSE_MINUTES} minutes` };
    }

    const reason = (opts.reason ?? '').trim();
    const nowIso = new Date().toISOString();
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update({
        status: 'force_closed',
        confirmed_by: 'owner_force',
        confirmed_at: nowIso,
        force_closed_at: nowIso,
        force_close_reason: reason,
        evidence_url: opts.evidenceUrl?.trim() || null,
        penalty_amount: 0,
        penalty_reason: null,
      })
      .eq('order_id', orderId)
      .eq('restaurant_id', tenantId)
      .eq('status', 'pending')
      .select('id');
    if (updateError) return { success: false, error: updateError.message };
    if ((updated ?? []).length === 0) return { success: true };

    // The deferred stage-3 refund was released only by the return resolution.
    // Let the recovery sweep retry if the provider call fails.
    let warning: string | undefined;
    try {
      const refundRes = await executeRefund(orderId);
      if (
        !refundRes.success &&
        refundRes.error &&
        !/no payment to refund|no razorpay payment/i.test(refundRes.error)
      ) {
        warning = `Return force-closed, but the refund could not be started: ${refundRes.error}. It will be retried automatically.`;
      }
    } catch (err) {
      logger.error('[forceCloseReturn] Refund release failed:', err);
      warning = 'Return force-closed, but the refund could not be started. It will be retried automatically.';
    }

    revalidatePath('/admin/orders');
    return { success: true, ...(warning ? { warning } : {}) };
  } catch (err) {
    logger.error('[forceCloseReturn] failed:', err);
    return { success: false, error: 'Failed to force-close return' };
  }
}

const RETURN_PENALTY_SUSPEND_THRESHOLD = envInt('RETURN_PENALTY_SUSPEND_THRESHOLD', 3);

// ─── S3: COD policy, prepaid-only customers, unreachable resolution ─────────

async function writeTenantBooleanSetting(
  column: 'cod_enabled' | 'leave_at_door_enabled',
  value: boolean,
  saveError: string,
): Promise<{ success: boolean; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  if (typeof value !== 'boolean') return { success: false, error: 'Invalid value' };

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      [column]: value,
      updated_at: new Date().toISOString(),
    } as unknown as TenantInsert<'restaurant_settings_v2'>,
    'restaurant_id',
  );
  if (error) {
    logger.error(`${saveError}:`, error);
    return { success: false, error: saveError };
  }

  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/checkout');
  return { success: true };
}

export async function setCodEnabled(enabled: boolean) {
  return writeTenantBooleanSetting('cod_enabled', enabled, 'Failed to save COD setting');
}

export async function setLeaveAtDoorEnabled(enabled: boolean) {
  return writeTenantBooleanSetting(
    'leave_at_door_enabled',
    enabled,
    'Failed to save leave-at-door setting',
  );
}

export interface PrepaidOnlyCustomer {
  id: string;
  phone: string;
  name: string | null;
  total_orders: number | null;
  prepaid_only_at: string | null;
  prepaid_only_order_id: string | null;
  prepaid_only_reset_at: string | null;
  prepaid_only_reset_by: string | null;
}

export async function getPrepaidOnlyCustomers(): Promise<{
  success: boolean;
  data?: PrepaidOnlyCustomer[];
  error?: string;
}> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: 'Unauthorized' };
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { data, error } = await tenantDb(tenantRes.tenant.id)
    .select(
      'customers',
      'id, phone, name, total_orders, prepaid_only_at, prepaid_only_order_id, prepaid_only_reset_at, prepaid_only_reset_by',
    )
    .eq('prepaid_only', true)
    .order('prepaid_only_at', { ascending: false });

  if (error) {
    logger.error('[getPrepaidOnlyCustomers] read failed:', error);
    return { success: false, error: 'Failed to load prepaid-only customers' };
  }
  return { success: true, data: (data ?? []) as unknown as PrepaidOnlyCustomer[] };
}

/** Resets one phone's COD restriction. Cross-tenant ids are "not found". */
export async function resetPrepaidOnlyCustomer(customerId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  if (!isValidUUID(customerId)) return { success: false, error: 'Customer not found' };
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { data, error } = await tenantDb(tenantRes.tenant.id)
    .update('customers', {
      prepaid_only: false,
      prepaid_only_reset_at: new Date().toISOString(),
      prepaid_only_reset_by: 'owner',
    })
    .eq('id', customerId)
    .select('id, phone, prepaid_only');

  if (error) {
    logger.error('[resetPrepaidOnlyCustomer] update failed:', error);
    return { success: false, error: 'Failed to reset the customer' };
  }
  if ((data ?? []).length === 0) return { success: false, error: 'Customer not found' };

  revalidatePath('/admin/orders');
  return { success: true, data: { id: customerId } };
}

export interface OpenUnreachableReport {
  id: string;
  orderId: string;
  riderId: string;
  reportKind: UnreachableReportKind;
  firstCallAt: string | null;
  reportedAt: string | null;
  retryCallAt: string | null;
  cancelDueAt: string | null;
  leaveAtDoorAuthorizedAt: string | null;
  batchId: string | null;
  batchIndex: number | null;
  orderStatus: string | null;
  customerName: string | null;
  customerPhone: string | null;
  paymentMethod: string | null;
  deliveryFee: number | null;
  totalAmount: number | null;
}

/**
 * Open unreachable/refused reports for the path tenant. The alert is
 * informational — the default protocol still completes without the owner.
 */
export async function getOpenUnreachableReports(): Promise<{
  success: boolean;
  data?: OpenUnreachableReport[];
  error?: string;
}> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: 'Unauthorized' };
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenant.id;

  const { data: reportRows, error } = await tenantDb(tenantId)
    .select(
      'order_unreachable_reports',
      'id, order_id, rider_id, report_kind, first_call_at, reported_at, retry_call_at, cancel_due_at, leave_at_door_authorized_at, batch_id, batch_index',
    )
    .eq('status', 'open')
    .not('reported_at', 'is', null)
    .order('reported_at', { ascending: true });

  if (error) {
    logger.error('[getOpenUnreachableReports] read failed:', error);
    return { success: false, error: 'Failed to load unreachable reports' };
  }

  const reports = (reportRows ?? []) as unknown as Array<Record<string, unknown>>;
  if (reports.length === 0) return { success: true, data: [] };

  const orderIds = reports.map((r) => String(r.order_id));
  const { data: orderRows, error: orderError } = await tenantDb(tenantId)
    .select(
      'orders',
      'id, order_status, customer_name, customer_phone, payment_method, delivery_fee, total_amount',
    )
    .in('id', orderIds);
  if (orderError) {
    logger.error('[getOpenUnreachableReports] order read failed:', orderError);
    return { success: false, error: 'Failed to load unreachable reports' };
  }
  const orders = new Map(
    ((orderRows ?? []) as unknown as Array<Record<string, unknown>>).map((o) => [String(o.id), o]),
  );

  return {
    success: true,
    data: reports.map((r) => {
      const order = orders.get(String(r.order_id)) ?? {};
      return {
        id: String(r.id),
        orderId: String(r.order_id),
        riderId: String(r.rider_id),
        reportKind: normalizeReportKind(r.report_kind),
        firstCallAt: (r.first_call_at as string | null) ?? null,
        reportedAt: (r.reported_at as string | null) ?? null,
        retryCallAt: (r.retry_call_at as string | null) ?? null,
        cancelDueAt: (r.cancel_due_at as string | null) ?? null,
        leaveAtDoorAuthorizedAt: (r.leave_at_door_authorized_at as string | null) ?? null,
        batchId: (r.batch_id as string | null) ?? null,
        batchIndex: (r.batch_index as number | null) ?? null,
        orderStatus: (order.order_status as string | null) ?? null,
        customerName: (order.customer_name as string | null) ?? null,
        customerPhone: (order.customer_phone as string | null) ?? null,
        paymentMethod: (order.payment_method as string | null) ?? null,
        deliveryFee: (order.delivery_fee as number | null) ?? null,
        totalAmount: (order.total_amount as number | null) ?? null,
      };
    }),
  };
}

export async function ownerMarkCustomerReached(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Order not found' };
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  // COD has no owner override on the default path (ADR-0009): the deadline
  // still cancels automatically. Manual resolution is the GPS-failure escape.
  const { data: order } = await tenantDb(tenantRes.tenant.id)
    .select('orders', 'payment_method')
    .eq('id', orderId)
    .maybeSingle();
  if (!order) return { success: false, error: 'Order not found' };
  if ((order as { payment_method?: string | null }).payment_method === 'cod') {
    return {
      success: false,
      error: 'COD unreachable follows the automatic protocol — use manual resolution if GPS failed.',
    };
  }

  const { data, error } = await tenantDb(tenantRes.tenant.id).rpc('mark_customer_reached', {
    p_order_id: orderId,
    p_rider_id: null,
    p_actor: 'owner',
  });
  if (error) {
    logger.error('[ownerMarkCustomerReached] RPC failed:', error);
    return { success: false, error: 'Failed to resolve the report' };
  }
  const row = (Array.isArray(data) ? data[0] : data) as { status?: string } | null;
  if (row?.status === 'not_found') return { success: false, error: 'Order not found' };
  if (row?.status === 'no_report') return { success: false, error: 'No open report' };
  if (row?.status !== 'ok') return { success: false, error: 'Failed to resolve the report' };

  revalidatePath('/admin/orders');
  revalidatePath('/admin');
  return { success: true };
}

/**
 * Authorizes the rider to leave already-paid food at the door. This is an
 * authorization on the open report, not an owner-side delivery; the rider must
 * still be at the pin and produce the proof.
 */
export async function ownerAuthorizeLeaveAtDoor(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Order not found' };
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenant.id;

  const { data: order } = await tenantDb(tenantId)
    .select('orders', 'payment_method, order_status')
    .eq('id', orderId)
    .maybeSingle();
  const orderRow = order as { payment_method?: string | null; order_status?: string | null } | null;
  if (!orderRow) return { success: false, error: 'Order not found' };
  if (orderRow.order_status !== 'out_for_delivery') {
    return { success: false, error: 'Order must be out for delivery' };
  }
  if (orderRow.payment_method === 'cod') {
    return { success: false, error: 'Leave at door is prepaid only.' };
  }

  const { data, error } = await tenantDb(tenantId)
    .update('order_unreachable_reports', {
      leave_at_door_authorized_at: new Date().toISOString(),
      leave_at_door_authorized_by: 'owner',
    })
    .eq('order_id', orderId)
    .eq('status', 'open')
    .not('reported_at', 'is', null)
    .select('id');

  if (error) {
    logger.error('[ownerAuthorizeLeaveAtDoor] update failed:', error);
    return { success: false, error: 'Failed to authorize leave at door' };
  }
  if ((data ?? []).length === 0) return { success: false, error: 'No open report' };

  revalidatePath('/admin/orders');
  revalidatePath('/admin');
  return { success: true };
}

/**
 * The only new post-dispatch owner exit: cancel an unreachable stop while its
 * report is open. It is not a general post-dispatch cancel.
 */
export async function ownerCancelUnreachableStop(orderId: string, reason: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Order not found' };
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (trimmedReason.length < 3) {
    return { success: false, error: 'A reason of at least 3 characters is required' };
  }
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { data: report } = await tenantDb(tenantRes.tenant.id)
    .select('order_unreachable_reports', 'id, report_kind')
    .eq('order_id', orderId)
    .eq('status', 'open')
    .not('reported_at', 'is', null)
    .maybeSingle();
  if (!report) {
    return { success: false, error: 'No open unreachable report for this order' };
  }

  const result = await resolveCustomerUnreachable({
    tenantId: tenantRes.tenant.id,
    orderId,
    riderId: null,
    actor: 'owner',
    resolution: 'owner_resolved',
    reportKind: normalizeReportKind((report as { report_kind?: string | null }).report_kind),
    note: trimmedReason,
    requireReport: true,
  });
  if (!result.success) {
    return {
      success: false,
      error:
        result.outcome === 'stale'
          ? 'Order is no longer out for delivery'
          : result.outcome === 'no_report'
            ? 'No open unreachable report for this order'
            : result.error ?? 'Failed to cancel the unreachable stop',
    };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true, data: result.data };
}

/**
 * Audited manual resolution for a case the rider could not report (GPS
 * blocked), or an owner-recorded customer refusal. It applies the same money
 * and return rules as the automatic path.
 */
export async function ownerResolveUnreachableManually(
  orderId: string,
  opts: { kind?: string; reason?: string } = {},
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Order not found' };
  const reason = (opts.reason ?? '').trim();
  if (reason.length < 3) {
    return { success: false, error: 'A reason of at least 3 characters is required' };
  }
  const kind = isUnreachableReportKind(opts.kind) ? opts.kind : 'unreachable';
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const result = await resolveCustomerUnreachable({
    tenantId: tenantRes.tenant.id,
    orderId,
    riderId: null,
    actor: 'owner',
    resolution: 'owner_resolved',
    reportKind: kind,
    note: reason,
    requireReport: false,
  });
  if (!result.success) {
    return {
      success: false,
      error:
        result.outcome === 'stale'
          ? 'Order is no longer out for delivery'
          : result.error ?? 'Failed to resolve the case',
    };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true, data: result.data };
}

async function getRiderPenaltyCount(riderId: string): Promise<number> {
  try {
    const { data } = await supabaseAdmin.from('riders').select('penalty_count').eq('id', riderId).single();
    return Number((data as { penalty_count?: unknown } | null)?.penalty_count ?? 0);
  } catch {
    return 0;
  }
}

async function enforcePenaltySuspension(riderId: string): Promise<void> {
  try {
    const count = await getRiderPenaltyCount(riderId);
    if (count >= RETURN_PENALTY_SUSPEND_THRESHOLD) {
      const { error } = await supabaseAdmin
        .from('riders')
        .update({ is_active: false, is_online: false })
        .eq('id', riderId);
      if (error) logger.error('[enforcePenaltySuspension] failed:', error);
    }
  } catch (err) {
    logger.warn('[enforcePenaltySuspension] failed:', err);
  }
}
