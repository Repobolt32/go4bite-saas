'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { getGoogleMapsRouteData, getGoogleMapsTripRouteData } from '@/lib/distanceRoutes';
import { calculateETA } from '@/lib/distance';
import {
  estimateRoadRoute,
  isDelayBatchable,
  prepRemainingMinutes,
  PROMISE_BUFFER_MIN,
  suggestStops,
  type LatLng,
} from '@/lib/batch';
import { randomUUID } from 'crypto';
import { revalidatePath, revalidateTag } from 'next/cache';
import { priceTrip } from '@/lib/batchPricing';
import {
  dissolveBatchForOrder,
  isInvalidPrePickupBatch,
  soloMetricsForInvalidPrePickupBatch,
} from '@/lib/batchDissolution';
import { getRestoCoordinates, isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';
import { CONFIRMED_CANCEL_NOT_RELEASED_ERROR, RETURN_FORCE_CLOSE_MINUTES, RETURN_PENALTY_WINDOW_DAYS, isCancellationFeeType, isReleasedForOwner, resolveCancelStage, type CancellationFeeType } from '@/lib/cancellation';
import { readDbNowMs } from '@/lib/dbClock';
import {
  BELL_MESSAGES,
  isRejectionReason,
  resolveBellState,
} from '@/lib/orderBell';
import { envInt } from '@/lib/envNumber';
import { executeRefund } from '@/lib/refundExecution';
import { runRefundRecovery } from '@/lib/refundRecovery';
import { scheduleRiderOrderPush } from '@/lib/riderPush';
import { ensureOrderRoutePolyline } from '@/lib/orderRoute';
import { fetchTripRouteCached, tripRouteKey } from '@/lib/tripRouteCache';
import { closePickupCode, mintPickupCode } from '@/lib/pickupCode';
import { readOrderPickupCode, readRiderInfoById } from '@/lib/ownerOrderDetailsRead';
import { pickActiveRiderMembership } from '@/lib/riderMembership';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { batchingEnabledFromRow } from '@/lib/batchingConfig';
import { validateDeliveryFeeConfig } from '@/lib/deliveryFee';
import {
  computeSettlementBreakdown,
  hasSettlementActivity,
  resolveOrderBasePay,
  validatePeakPayConfig,
  validateReturnPayConfig,
  validateRiderPayoutConfig,
} from '@/lib/riderPayout';
import { requireTenant, TenantResolutionError, type Tenant } from '@/lib/tenant';
import { getRequestTenant, resolveOrderTenant } from '@/lib/requestTenant';
import { tenantDb, type TenantInsert } from '@/lib/tenantDb';
import {
  isUnreachableReportKind,
  normalizeReportKind,
  type UnreachableReportKind,
} from '@/lib/unreachable';
import { resolveCustomerUnreachable } from '@/lib/unreachableService';
import {
  readConfirmedOrders,
  readAutoCompletedOrders,
  readAdminLayoutSnapshot,
  type AdminLayoutSnapshotData,
  type AdminLayoutSnapshotOptions,
  type AutoCompletedOrderRow,
} from '@/lib/adminLayoutRead';
import { readOwnerOrders } from '@/lib/ownerOrdersRead';
import {
  readOwnerDashboardSnapshot,
  type OwnerDashboardSnapshotData,
  type OwnerDashboardSnapshotOptions,
  type OwnerDashboardSnapshotResult,
} from '@/lib/ownerDashboardRead';
import {
  readBatchRecommendations,
  readLostBatchAlerts,
  readPendingReturnOrderIds,
  readReturnPenaltyCandidates,
  BATCH_ORDER_COLS,
  toBatchableOrder,
  type BatchRecommendationResult,
  type LostBatchAlert,
  type ReturnPenaltyCandidate,
} from '@/lib/ownerAdvisoriesRead';

export type {
  AdminLayoutSnapshotData,
  AdminLayoutSnapshotOptions,
  AutoCompletedOrderRow,
  BatchRecommendationResult,
  LostBatchAlert,
  OwnerDashboardSnapshotData,
  OwnerDashboardSnapshotOptions,
  OwnerDashboardSnapshotResult,
  ReturnPenaltyCandidate,
};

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
            'auto_reject_minutes, cancellation_fee_type, cancellation_fee, min_order_amount, delivery_rate_per_km, rider_base_rate_per_km, return_pay_enabled, return_pay_per_km, peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount, batching_enabled, open_time, close_time, prep_time_minutes, cod_enabled, leave_at_door_enabled',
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
    rider_base_rate_per_km?: number | null;
    return_pay_enabled?: boolean | null;
    return_pay_per_km?: number | null;
    peak_pay_enabled?: boolean | null;
    peak_pay_start?: string | null;
    peak_pay_end?: string | null;
    peak_pay_amount?: number | null;
    batching_enabled?: boolean | null;
    open_time?: string | null;
    close_time?: string | null;
    prep_time_minutes?: number | null;
    cod_enabled?: boolean | null;
    leave_at_door_enabled?: boolean | null;
  } | null;

  const batchingEnabled = batchingEnabledFromRow(v2);

  const data = v2
    ? {
        ...singletonRes.data,
        auto_reject_minutes: v2.auto_reject_minutes,
        cancellation_fee_type: v2.cancellation_fee_type,
        cancellation_fee: v2.cancellation_fee,
        min_order_amount: v2.min_order_amount,
        delivery_rate_per_km: v2.delivery_rate_per_km,
        rider_base_rate_per_km: v2.rider_base_rate_per_km,
        return_pay_enabled: v2.return_pay_enabled,
        return_pay_per_km: v2.return_pay_per_km,
        peak_pay_enabled: v2.peak_pay_enabled,
        peak_pay_start: v2.peak_pay_start,
        peak_pay_end: v2.peak_pay_end,
        peak_pay_amount: v2.peak_pay_amount,
        batching_enabled: batchingEnabled,
        batchingEnabled,
        open_time: v2.open_time,
        close_time: v2.close_time,
        prep_time_minutes: v2.prep_time_minutes,
        cod_enabled: v2.cod_enabled,
        leave_at_door_enabled: v2.leave_at_door_enabled,
      }
    : { ...singletonRes.data, batching_enabled: batchingEnabled, batchingEnabled };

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
  scheduleRiderOrderPush(orderId);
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

export async function cancelOrderByOwner(orderId: string, reason: string) {
  const auth = await verifyAdminSession();
  const tenantId = auth.session?.tenantId;
  if (!auth.success || !tenantId) {
    return { success: false, error: auth.error ?? 'Unauthorized' };
  }

  if (typeof orderId !== 'string' || !isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  if (trimmedReason.length < 3 || trimmedReason.length > 500) {
    return { success: false, error: 'Enter a cancellation reason between 3 and 500 characters.' };
  }

  const { data: orderData, error: fetchError } = await tenantDb(tenantId)
    .select(
      'orders',
      'order_status, accepted_at, rider_id, payment_method, payment_status, total_amount, razorpay_payment_id, created_at, paid_at',
    )
    .eq('id', orderId)
    .maybeSingle();

  const order = orderData as unknown as {
    order_status: string | null;
    accepted_at: string | null;
    rider_id: string | null;
    payment_method: string | null;
    payment_status: string | null;
    total_amount: number | null;
    razorpay_payment_id: string | null;
    created_at: string | null;
    paid_at: string | null;
  } | null;

  if (fetchError || !order) return { success: false, error: BELL_MESSAGES.notFound };
  const OWNER_CANCELLABLE_STATUSES = ['confirmed', 'preparing', 'ready'] as const;
  if (!(OWNER_CANCELLABLE_STATUSES as readonly string[]).includes(order.order_status ?? '')) {
    const error = order.order_status === 'created'
      ? 'This order has not been confirmed yet and cannot be cancelled.'
      : order.order_status === 'out_for_delivery'
        ? 'This order is out for delivery and can no longer be cancelled by the restaurant.'
        : 'This order can no longer be cancelled.';
    return { success: false, error };
  }

  // Owner cancellation opens for confirmed orders only once the shared release
  // window has elapsed (paid_at anchor for online, created_at for COD), on the
  // database clock. Inside the window the customer still owns the cancel.
  if (order.order_status === 'confirmed') {
    const dbNowMs = await readDbNowMs();
    if (dbNowMs === null) {
      return {
        success: false,
        error: 'Could not verify the release window. Please try again.',
      };
    }
    if (!isReleasedForOwner(
      {
        payment_method: order.payment_method,
        paid_at: order.paid_at,
        created_at: order.created_at,
      },
      dbNowMs,
    )) {
      return { success: false, error: CONFIRMED_CANCEL_NOT_RELEASED_ERROR };
    }
  }

  const stage = Math.max(1, resolveCancelStage({
    orderStatus: order.order_status,
    riderId: order.rider_id,
    acceptedAt: order.accepted_at,
  }));
  // Store the full entitlement even before capture, so the webhook and
  // recovery sweep can reconcile a payment that lands after this request.
  const rawTotal = Number(order.total_amount ?? 0);
  const refundAmount =
    order.payment_method === 'cod' || !Number.isFinite(rawTotal) ? 0 : Math.max(0, rawTotal);
  const queueRefund = refundAmount > 0 && (
    order.payment_status === 'paid' ||
    (order.payment_status === 'pending' && Boolean(order.razorpay_payment_id))
  );

  // Rider earnings and frozen components stay on the order for settlement.
  let guardedUpdate = tenantDb(tenantId)
    .update('orders', {
      order_status: 'cancelled',
      cancelled_by: 'owner',
      cancel_reason: trimmedReason,
      delivered_at: null,
      cancellation_stage: stage,
      cancellation_fee_amount: 0,
      cancellation_refund_amount: refundAmount,
      utf_at: new Date().toISOString(),
      utf_by: 'owner',
      utf_reason: trimmedReason,
      ...(queueRefund ? { payment_status: 'requires_refund' } : {}),
    })
    .eq('id', orderId)
    .eq('order_status', order.order_status);
  if (queueRefund && order.payment_status) {
    guardedUpdate = guardedUpdate.eq('payment_status', order.payment_status);
  }
  guardedUpdate = order.rider_id == null
    ? guardedUpdate.is('rider_id', null)
    : guardedUpdate.eq('rider_id', order.rider_id);

  const { data: updated, error: updateError } = await guardedUpdate
    .select('id, payment_status, razorpay_payment_id, batch_id')
    .single();
  if (updateError && updateError.code !== 'PGRST116') {
    return { success: false, error: updateError.message };
  }
  if (!updated) return { success: false, error: BELL_MESSAGES.stateChanged };

  const warnings: string[] = [];
  await closePickupCode(orderId, 'cancelled', 'owner', tenantId);

  if (updated.batch_id) {
    const dissolution = await dissolveBatchForOrder(orderId, updated.batch_id, tenantId);
    if (!dissolution.success) {
      logger.error(`[cancelOrderByOwner] Batch cleanup failed for order ${orderId}:`, dissolution.error);
      warnings.push('Order cancelled, but the paired batch could not be restored. Contact support.');
    }
  }

  if (refundAmount > 0) {
    const refundWarning = await reconcileOwnerCancellationRefund(orderId, tenantId, refundAmount, updated);
    if (refundWarning) warnings.push(refundWarning);
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  return { success: true, data: { ...updated, warnings } };
}

async function reconcileOwnerCancellationRefund(
  orderId: string,
  tenantId: string,
  refundAmount: number,
  updated: { payment_status: string | null; razorpay_payment_id: string | null },
): Promise<string | undefined> {
  try {
    let payment = updated;
    if (payment.payment_status === 'pending' || payment.payment_status === 'failed') {
      const { data, error } = await tenantDb(tenantId)
        .select('orders', 'payment_status, razorpay_payment_id')
        .eq('id', orderId)
        .eq('order_status', 'cancelled')
        .maybeSingle();
      if (error) {
        logger.error(`[cancelOrderByOwner] Could not recheck payment for order ${orderId}:`, error);
        return 'Order cancelled, but the payment status could not be checked.';
      }
      if (!data) return;
      payment = data as unknown as { payment_status: string | null; razorpay_payment_id: string | null };
    }

    if (payment.payment_status === 'paid' ||
        (payment.payment_status === 'pending' && payment.razorpay_payment_id)) {
      const { data: flagged, error } = await tenantDb(tenantId)
        .update('orders', { payment_status: 'requires_refund' })
        .eq('id', orderId)
        .eq('order_status', 'cancelled')
        .eq('payment_status', payment.payment_status)
        .select('payment_status, razorpay_payment_id')
        .maybeSingle();
      if (error) {
        logger.error(`[cancelOrderByOwner] Could not queue late refund for order ${orderId}:`, error);
        return 'Order cancelled, but the refund could not be queued. Contact support.';
      }
      if (!flagged) return;
      payment = flagged;
    }

    if (payment.payment_status === 'requires_refund') {
      const refund = await executeRefund(orderId, refundAmount, tenantId);
      if (!refund.success) {
        logger.error(`[cancelOrderByOwner] Immediate refund failed for order ${orderId}:`, refund.error);
        return 'Order cancelled. The refund is queued for reconciliation.';
      }
    }
  } catch (error) {
    logger.error(`[cancelOrderByOwner] Refund reconciliation threw for order ${orderId}:`, error);
    return 'Order cancelled, but the refund status could not be checked.';
  }
}

export async function markFoodReady(orderId: string) {
  const auth = await verifyAdminSession();
  const tenantId = auth.session?.tenantId;
  if (!auth.success || !tenantId) return { success: false, error: auth.error ?? 'Unauthorized' };

  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }

  const { data: orderData, error: fetchError } = await tenantDb(tenantId)
    .select('orders', 'id, order_status, food_ready_at')
    .eq('id', orderId)
    .maybeSingle();
  const order = orderData as unknown as {
    id: string;
    order_status: string;
    food_ready_at: string | null;
  } | null;

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (order.order_status !== 'preparing') {
    return { success: false, error: 'Can only mark preparing orders as ready' };
  }

  // Food Is Ready also reconfirms a parcel reported with a pickup issue:
  // clear the issue marker and preserve the original readiness timestamp.
  const foodReadyAt = order.food_ready_at ?? new Date().toISOString();
  const { data: updatedData, error: updateError } = await tenantDb(tenantId)
    .update('orders', {
      order_status: 'ready',
      pickup_issue_at: null,
      food_ready_at: foodReadyAt,
    })
    .eq('id', orderId)
    .eq('order_status', 'preparing')
    .select()
    .single();
  const updated = updatedData as unknown as {
    id: string;
    order_status: string;
    food_ready_at: string | null;
  } | null;

  if (updateError) return { success: false, error: updateError.message };
  if (!updated) {
    return { success: false, error: 'Order is no longer in preparing status' };
  }

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  scheduleRiderOrderPush(orderId);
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

  const { data: orderData, error: fetchError } = await tenantDb(tenantId)
    .select(
      'orders',
      'id, order_status, rider_id, batch_id, restaurant_id, lat, lng, duration_seconds',
    )
    .eq('id', orderId)
    .maybeSingle();
  const order = orderData as unknown as {
    id: string;
    order_status: string;
    rider_id: string | null;
    batch_id: string | null;
    restaurant_id: string | null;
    lat: number | null;
    lng: number | null;
    duration_seconds: number | null;
  } | null;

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

  // Per-parcel owner dispatch (#203): only an offline/inactive rider blocks the
  // dispatch unless the batch is a legacy invalid pre-pickup pair that
  // normalization will dissolve on dispatch.
  if (order.batch_id && order.rider_id) {
    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('name, is_online, is_active')
      .eq('id', order.rider_id)
      .single();

    if (!rider || rider.is_online !== true || rider.is_active === false) {
      const invalidPrePickupBatch = await isInvalidPrePickupBatch(order.batch_id, tenantId);
      if (!invalidPrePickupBatch) {
        return {
          success: false,
          error: 'Rider is offline or inactive — trip not dispatched',
          code: 'RIDER_OFFLINE',
          riderName: rider?.name || null,
        };
      }
    }
  }

  // Ensure the pickup code row exists for the selected parcel only (pre-deploy orders).
  const { data: existingCodeData } = await tenantDb(tenantId)
    .select('order_pickup_codes', 'order_id')
    .eq('order_id', orderId)
    .maybeSingle();

  if (!existingCodeData) {
    await mintPickupCode(orderId, tenantId);
  }

  const soloMetricsPayload = order.batch_id
    ? await soloMetricsForInvalidPrePickupBatch(order.batch_id, tenantId)
    : null;
  const { data, error } = soloMetricsPayload
    ? await tenantDb(tenantId).rpc('dispatch_order_pickup_v2', {
        p_order_id: orderId,
        p_dispatched_by: 'owner',
        p_solo_metrics: soloMetricsPayload,
      })
    : await tenantDb(tenantId).rpc('dispatch_order_pickup', {
        p_order_id: orderId,
        p_dispatched_by: 'owner',
      });

  if (error) {
    logger.error('[dispatchOrder] dispatch_order_pickup RPC failed:', error);
    return { success: false, error: 'Could not dispatch order' };
  }

  const rows = (Array.isArray(data) ? data : data ? [data] : []) as unknown as {
    order_id: string;
    dispatched: boolean;
    reason?: string;
  }[];
  const missed = rows.filter((r) => !r.dispatched);
  if (rows.length === 0 || missed.length > 0) {
    const refusalReason = missed[0]?.reason;
    if (refusalReason === 'invalid_payout') {
      return {
        success: false,
        error: 'Could not dispatch order — order details are incomplete. Please try again.',
      };
    }
    if (refusalReason === 'stale_offer' || refusalReason === 'conflict') {
      return { success: false, error: 'Order state changed. Please try again.' };
    }
    if (refusalReason === 'hold_active') {
      return { success: false, error: 'This trip is waiting for the restaurant hold to finish.' };
    }
    return { success: false, error: 'Order is not ready to dispatch' };
  }

  revalidatePath(`/track/order/${orderId}`);
  await ensureOrderRoutePolyline(orderId);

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

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenant.id;
  if (!auth.session?.tenantId || auth.session.tenantId !== tenantId) {
    return { success: false, error: 'Unauthorized' };
  }

  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const { data: orderData, error: fetchError } = await tenantDb(tenantId)
    .select('orders', 'id, order_status, rider_id, rapido_booked_at')
    .eq('id', orderId)
    .single();

  const order = orderData as unknown as {
    id: string;
    order_status: string | null;
    rider_id: string | null;
    rapido_booked_at: string | null;
  } | null;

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

  const { data, error } = await tenantDb(tenantId)
    .update('orders', { rapido_booked_at: new Date().toISOString() })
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

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };
  const tenantId = tenantRes.tenant.id;
  if (!auth.session?.tenantId || auth.session.tenantId !== tenantId) {
    return { success: false, error: 'Unauthorized' };
  }

  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const { data: orderData, error: fetchError } = await tenantDb(tenantId)
    .select('orders', 'id, order_status, rapido_booked_at')
    .eq('id', orderId)
    .single();

  const order = orderData as unknown as {
    id: string;
    order_status: string | null;
    rapido_booked_at: string | null;
  } | null;

  if (fetchError || !order) return { success: false, error: 'Order not found' };

  const lockedStatuses = ['out_for_delivery', 'delivered', 'cancelled'];
  if (lockedStatuses.includes(order.order_status ?? '')) {
    return { success: false, error: 'Cannot unbook: order is already dispatched' };
  }

  const { data, error } = await tenantDb(tenantId)
    .update('orders', { rapido_booked_at: null })
    .eq('id', orderId)
    .not('order_status', 'in', '("out_for_delivery","delivered","cancelled")')
    .select()
    .maybeSingle();

  if (error) return { success: false, error: error.message };
  if (!data) return { success: false, error: 'Order state changed — refresh and try again' };

  revalidatePath('/admin/orders');
  return { success: true, data };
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

    const scope = await ownerReadTenant();
    if (!scope.ok) return { success: false, error: scope.error };
    return await readBatchRecommendations(scope.tenantId);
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
async function resolveBatchStopEarnings(
  firstRow: {
    rider_base_pay?: number | null;
    rider_peak_pay?: number | null;
    rider_earning?: number | null;
  },
  secondRow: {
    rider_base_pay?: number | null;
    rider_peak_pay?: number | null;
    rider_earning?: number | null;
  },
  distFirst: number,
  distSecond: number,
  tenantId: string,
): Promise<{
  earningFirstStop: number;
  earningSecondStop: number;
  basePayFirstStop: number;
  returnPayFirstStop: number;
  basePaySecondStop: number;
  returnPaySecondStop: number;
  tripDead: 0;
}> {
  const payoutConfig = await getRiderPayoutConfig(tenantId);
  const firstBase = resolveOrderBasePay({
    rider_base_pay: firstRow.rider_base_pay,
    rider_earning: firstRow.rider_earning,
  });
  const secondBase = resolveOrderBasePay({
    rider_base_pay: secondRow.rider_base_pay,
    rider_earning: secondRow.rider_earning,
  });

  const priced = priceTrip(distFirst, distSecond, payoutConfig, {
    basePayA: firstBase,
    basePayB: secondBase,
    peakPayA: firstRow.rider_peak_pay ?? 0,
    peakPayB: secondRow.rider_peak_pay ?? 0,
  });
  return {
    earningFirstStop: priced.feeA,
    earningSecondStop: priced.feeB,
    basePayFirstStop: priced.basePayA,
    returnPayFirstStop: priced.returnPayA,
    basePaySecondStop: priced.basePayB,
    returnPaySecondStop: priced.returnPayB,
    tripDead: priced.tripDeadMiles,
  };
}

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
    // #148 / #150: non-last stop gets base + own frozen peak (no return pay);
    // last stop gets base + return pay + own frozen peak.
    const distFirst = firstId === orderA.id ? distA : distB;
    const distSecond = secondId === orderA.id ? distA : distB;
    const {
      earningFirstStop,
      earningSecondStop,
      basePayFirstStop,
      returnPayFirstStop,
      basePaySecondStop,
      returnPaySecondStop,
      tripDead,
    } = await resolveBatchStopEarnings(
      firstRow,
      secondRow,
      distFirst,
      distSecond,
      batchTenantId,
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
      p_base_pay_a: basePayFirstStop,
      p_return_pay_a: returnPayFirstStop,
      p_base_pay_b: basePaySecondStop,
      p_return_pay_b: returnPaySecondStop,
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

    const scope = await ownerReadTenant();
    if (!scope.ok) return { success: false, error: scope.error };
    return await readLostBatchAlerts(scope.tenantId);
  } catch (err) {
    logger.error('[getLostBatchAlerts] failed:', err);
    return { success: false, error: 'Failed to load lost-batch alerts' };
  }
}

export type AutoCompletedOrder = AutoCompletedOrderRow;

export async function getAutoCompletedOrders(): Promise<AutoCompletedOrder[]> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return [];
    const scope = await ownerReadTenant();
    if (!scope.ok) return [];
    const res = await readAutoCompletedOrders(scope.tenantId);
    return res.success ? (res.data ?? []) : [];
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
    // #148 / #150: non-last stop gets base + own frozen peak (no return pay);
    // last stop gets base + return pay + own frozen peak.
    const distFirst = firstId === orderA.id ? distA : distB;
    const distSecond = secondId === orderA.id ? distA : distB;
    const {
      earningFirstStop,
      earningSecondStop,
      basePayFirstStop,
      returnPayFirstStop,
      basePaySecondStop,
      returnPaySecondStop,
      tripDead,
    } = await resolveBatchStopEarnings(
      firstRow,
      secondRow,
      distFirst,
      distSecond,
      batchTenantId,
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
      p_base_pay_a: basePayFirstStop,
      p_return_pay_a: returnPayFirstStop,
      p_base_pay_b: basePaySecondStop,
      p_return_pay_b: returnPaySecondStop,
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
  const parsed = typeof ratePerKm === 'boolean' ? Number.NaN : Number(ratePerKm);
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

/**
 * #148: persist the owner's per-started-kilometre rider base payout rate for
 * the path tenant, independently of customer delivery_rate_per_km.
 */
export async function updateRiderBaseRate(
  ratePerKm: number,
): Promise<
  | { success: true; data: { ratePerKm: number } }
  | { success: false; error: string }
> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  const parsed = typeof ratePerKm === 'boolean' ? Number.NaN : Number(ratePerKm);
  const validationError = validateRiderPayoutConfig({ perKmRate: parsed });
  if (validationError) {
    return { success: false, error: validationError };
  }
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      rider_base_rate_per_km: parsed,
      updated_at: new Date().toISOString(),
    },
    'restaurant_id',
  );
  if (error) {
    logger.error('Failed to save rider base rate:', error);
    return { success: false, error: 'Failed to save rider base rate' };
  }
  revalidateTag('settings', { expire: 0 });
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/rider/dashboard');
  return { success: true, data: { ratePerKm: parsed } };
}

/**
 * #150: persist the owner's return pay toggle and per-km rate for the path
 * tenant, independently of customer delivery_rate_per_km.
 */
export async function updateReturnPaySettings(input: {
  enabled: boolean;
  perKmRate: number;
}): Promise<
  | { success: true; data: { enabled: boolean; perKmRate: number } }
  | { success: false; error: string }
> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  const enabled = input?.enabled;
  const parsedRate =
    typeof input?.perKmRate === 'boolean' ? Number.NaN : Number(input?.perKmRate);
  const validationError = validateReturnPayConfig({
    returnPayEnabled: enabled,
    returnPayPerKm: parsedRate,
  });
  if (validationError) {
    return { success: false, error: validationError };
  }
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      return_pay_enabled: enabled,
      return_pay_per_km: parsedRate,
      updated_at: new Date().toISOString(),
    },
    'restaurant_id',
  );
  if (error) {
    logger.error('Failed to save return pay settings:', error);
    return { success: false, error: 'Failed to save return pay settings' };
  }
  revalidateTag('settings', { expire: 0 });
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/rider/dashboard');
  return { success: true, data: { enabled, perKmRate: parsedRate } };
}

/**
 * #151: persist the owner's peak pay toggle, daily IST window, and fixed bonus
 * for the path tenant.
 */
export async function updatePeakPaySettings(input: {
  enabled: boolean;
  startTime: string | null;
  endTime: string | null;
  amount: number;
}): Promise<
  | {
      success: true;
      data: {
        enabled: boolean;
        startTime: string | null;
        endTime: string | null;
        amount: number;
      };
    }
  | { success: false; error: string }
> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  const enabled = input?.enabled;
  const startTime =
    typeof input?.startTime === 'string'
      ? input.startTime.trim() || null
      : (input?.startTime ?? null);
  const endTime =
    typeof input?.endTime === 'string'
      ? input.endTime.trim() || null
      : (input?.endTime ?? null);
  const rawAmount = input?.amount as unknown;
  const parsedAmount =
    rawAmount === undefined ||
    rawAmount === null ||
    rawAmount === '' ||
    typeof rawAmount === 'boolean'
      ? Number.NaN
      : Number(rawAmount);

  const validationError = validatePeakPayConfig({
    peakPayEnabled: enabled,
    peakPayStart: startTime,
    peakPayEnd: endTime,
    peakPayAmount: parsedAmount,
  });
  if (validationError) {
    return { success: false, error: validationError };
  }

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      peak_pay_enabled: enabled,
      peak_pay_start: startTime,
      peak_pay_end: endTime,
      peak_pay_amount: parsedAmount,
      updated_at: new Date().toISOString(),
    },
    'restaurant_id',
  );
  if (error) {
    logger.error('Failed to save peak pay settings:', error);
    return { success: false, error: 'Failed to save peak pay settings' };
  }
  revalidateTag('settings', { expire: 0 });
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/rider/dashboard');
  return {
    success: true,
    data: { enabled, startTime, endTime, amount: parsedAmount },
  };
}

/**
 * #205: persist the owner's per-tenant Automatic batching switch. The flag is
 * stored on the tenant's `restaurant_settings_v2` row via `tenantDb` and never
 * on the deployment-global `app_settings` row. When off, riders take one order
 * at a time; existing batches continue.
 */
export async function updateBatchingEnabled(
  enabled: boolean,
): Promise<
  | { success: true; data: { enabled: boolean } }
  | { success: false; error: string }
> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    return { success: false, error: 'Unauthorized' };
  }
  if (typeof enabled !== 'boolean') {
    return { success: false, error: 'Automatic batching toggle must be enabled or disabled.' };
  }
  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      batching_enabled: enabled,
      updated_at: new Date().toISOString(),
    },
    'restaurant_id',
  );
  if (error) {
    logger.error('Failed to save automatic batching setting:', error);
    return { success: false, error: 'Failed to save automatic batching setting' };
  }
  revalidateTag('settings', { expire: 0 });
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  revalidatePath('/rider/dashboard');
  return { success: true, data: { enabled } };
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

/**
 * Consolidated orders-dashboard read: one admin session check, then all
 * independent reads (orders, recommendations, lost-batch alerts, pending
 * returns, penalty candidates, plan usage) run in parallel.
 */
export async function getOwnerDashboardSnapshot(
  options: OwnerDashboardSnapshotOptions = {},
): Promise<OwnerDashboardSnapshotResult> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error ?? 'Unauthorized' };

    const scope = await ownerReadTenant();
    if (!scope.ok) return { success: false, error: scope.error };

    return await readOwnerDashboardSnapshot(scope.tenantId, options);
  } catch (err) {
    logger.error('[getOwnerDashboardSnapshot] failed:', err);
    return { success: false, error: 'Failed to load dashboard snapshot' };
  }
}

/**
 * Consolidated admin-layout read: one admin session check, then delivery
 * setting, confirmed orders, today's cancelled orders, and auto-completed
 * orders run in parallel.
 */
export async function getAdminLayoutSnapshot(
  options: AdminLayoutSnapshotOptions = {},
): Promise<{ success: boolean; data?: AdminLayoutSnapshotData; error?: string }> {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error ?? 'Unauthorized' };

    const scope = await ownerReadTenant();
    if (!scope.ok) return { success: false, error: scope.error };

    return await readAdminLayoutSnapshot(scope.tenantId, options);
  } catch (err) {
    logger.error('[getAdminLayoutSnapshot] failed:', err);
    return { success: false, error: 'Failed to load admin layout snapshot' };
  }
}

export async function getOrdersForOwner(statusFilter?: string, query?: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  return readOwnerOrders(scope.tenantId, { statusFilter, query });
}

export async function getConfirmedOrders() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  return readConfirmedOrders(scope.tenantId);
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
    .select(
      'orders',
      'rider_id, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, distance_km, delivered_at, batch_id',
    )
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
    getRiderPayoutConfig(tenantRes.tenantId),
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
    rider_base_pay: number | null;
    rider_return_pay?: number | null;
    rider_peak_pay?: number | null;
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
        deliveredEarnings: breakdown.deliveredEarnings,
        deliveredBasePay: breakdown.deliveredBasePay,
        deliveredReturnPay: breakdown.deliveredReturnPay,
        deliveredPeakPay: breakdown.deliveredPeakPay,
        cancelledLegEarnings: breakdown.cancelledLegEarnings,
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
  return readRiderInfoById(riderId);
}

export async function getOrderPickupCode(orderId: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const scope = await ownerReadTenant();
  if (!scope.ok) return { success: false, error: scope.error };

  return readOrderPickupCode(orderId, scope.tenantId);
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

  return readPendingReturnOrderIds(scope.tenantId);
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

  return readReturnPenaltyCandidates(scope.tenantId);
}

/**
 * Part C: owner confirms the rider handed the cancelled food back. Closes the
 * pending return so the rider can take new work again and releases the held
 * stage-3 refund. With `withPenalty`, records a capped penalty (default 100%
 * of the order's refundable amount, or a custom amount) with a mandatory
 * reason, and counts it against the rider. A penalty can still be filed
 * separately, with evidence, within the seven-day window.
 */
export async function confirmFoodReturn(
  orderId: string,
  opts: { withPenalty?: boolean; penaltyReason?: string; penaltyAmount?: number } = {},
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  const options = opts && typeof opts === 'object' ? opts : {};
  const withPenalty = options.withPenalty === true;
  const penaltyReason =
    typeof options.penaltyReason === 'string' ? options.penaltyReason.trim() : '';
  if (withPenalty && penaltyReason.length < 3) {
    return { success: false, error: 'Penalty reason is required' };
  }

  try {
    const loaded = await loadOwnerReturn(orderId);
    if (!loaded.ok) return { success: false, error: loaded.error };
    const { tenantId, order, ret } = loaded.ctx;

    if (ret.status !== 'pending') return { success: true };

    const patch: Record<string, unknown> = {
      status: 'returned',
      confirmed_by: 'owner',
      confirmed_at: new Date().toISOString(),
    };

    let penalty = 0;
    if (withPenalty) {
      const capRaw = Number(order.cancellation_refund_amount);
      const cap = Number.isFinite(capRaw) ? Math.max(0, capRaw) : 0;
      if (cap <= 0) {
        return { success: false, error: 'No penalty possible on this order' };
      }
      const requested = options.penaltyAmount === undefined ? cap : Number(options.penaltyAmount);
      if (!Number.isFinite(requested) || !Number.isInteger(requested) || requested < 1) {
        return { success: false, error: `Enter a penalty amount between ₹1 and ₹${cap}` };
      }
      penalty = Math.min(requested, cap);
      patch.penalty_amount = penalty;
      patch.penalty_reason = penaltyReason;
      // A new penalty must start unapplied so settlement applies it once
      // (see settle_rider_week / ADR 0002).
      patch.penalty_applied_at = null;
      patch.penalty_applied_settlement_id = null;
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update(patch)
      .eq('order_id', orderId)
      .eq('restaurant_id', tenantId)
      .eq('status', 'pending')
      .select('id');
    if (updateError) return { success: false, error: updateError.message };
    if ((updated ?? []).length === 0) return { success: true };

    if (penalty > 0 && ret.rider_id) {
      await recordRiderReturnPenalty(ret.rider_id);
    }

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
        // A new penalty must start unapplied so settlement applies it once.
        penalty_applied_at: null,
        penalty_applied_settlement_id: null,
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
      await recordRiderReturnPenalty(ret.rider_id);
    }

    revalidatePath('/admin/orders');
    return { success: true, data: { penaltyAmount: penalty } };
  } catch (err) {
    logger.error('[fileReturnPenalty] failed:', err);
    return { success: false, error: 'Failed to file the return penalty' };
  }
}

/**
 * Part C: owner force-closes a return the rider never completed, once the
 * RETURN_FORCE_CLOSE_MINUTES window (default 20) has elapsed. Force-closing
 * applies no penalty unless the owner opts to deduct the food cost (100% of
 * the refundable amount); a penalty can also be filed separately within the
 * seven-day window.
 */
export async function forceCloseReturn(
  orderId: string,
  opts: { reason?: string; evidenceUrl?: string; deductFoodCost?: boolean } = {},
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  const options = opts && typeof opts === 'object' ? opts : {};
  const reason = typeof options.reason === 'string' ? options.reason.trim() : '';
  if (reason.length < 3) {
    return { success: false, error: 'Reason is required to force-close' };
  }
  try {
    const loaded = await loadOwnerReturn(orderId);
    if (!loaded.ok) return { success: false, error: loaded.error };
    const { tenantId, order, ret } = loaded.ctx;

    if (ret.status !== 'pending') return { success: true };

    const ageMin = (Date.now() - new Date(ret.created_at).getTime()) / 60_000;
    if (!Number.isFinite(ageMin) || ageMin < RETURN_FORCE_CLOSE_MINUTES) {
      return { success: false, error: `You can force-close after ${RETURN_FORCE_CLOSE_MINUTES} minutes` };
    }

    const nowIso = new Date().toISOString();
    let penalty = 0;
    if (options.deductFoodCost === true) {
      const capRaw = Number(order.cancellation_refund_amount);
      penalty = Number.isFinite(capRaw) ? Math.max(0, capRaw) : 0;
    }
    const { data: updated, error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update({
        status: 'force_closed',
        confirmed_by: 'owner_force',
        confirmed_at: nowIso,
        force_closed_at: nowIso,
        force_close_reason: reason,
        evidence_url:
          typeof options.evidenceUrl === 'string' && options.evidenceUrl.trim()
            ? options.evidenceUrl.trim()
            : null,
        penalty_amount: penalty,
        penalty_reason: penalty > 0 ? `Force-closed without handback: ${reason}` : null,
        // A new penalty must start unapplied so settlement applies it once.
        penalty_applied_at: null,
        penalty_applied_settlement_id: null,
      })
      .eq('order_id', orderId)
      .eq('restaurant_id', tenantId)
      .eq('status', 'pending')
      .select('id');
    if (updateError) return { success: false, error: updateError.message };
    if ((updated ?? []).length === 0) return { success: true };

    if (penalty > 0 && ret.rider_id) {
      await recordRiderReturnPenalty(ret.rider_id);
    }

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

async function recordRiderReturnPenalty(riderId: string): Promise<void> {
  const current = await getRiderPenaltyCount(riderId);
  await supabaseAdmin
    .from('riders')
    .update({ penalty_count: current + 1 })
    .eq('id', riderId);
  await enforcePenaltySuspension(riderId);
}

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
  waitStartedAt?: string | null;
  waitExpiresAt?: string | null;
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
      'id, order_id, rider_id, report_kind, first_call_at, reported_at, retry_call_at, cancel_due_at, wait_started_at, wait_expires_at, leave_at_door_authorized_at, batch_id, batch_index',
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
        waitStartedAt: (r.wait_started_at as string | null) ?? null,
        waitExpiresAt: (r.wait_expires_at as string | null) ?? null,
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
