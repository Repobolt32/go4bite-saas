'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { getGoogleMapsRouteData, getGoogleMapsTripRouteData } from './distanceActions';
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
import { revalidatePath } from 'next/cache';
import { priceTrip } from '@/lib/batchPricing';
import { getRestoCoordinates, isValidUUID } from '@/lib/validation';
import { sanitizeOrderSearchQuery, buildOrderSearchOrClause } from '@/lib/orderSearch';
import { logger } from '@/lib/logger';
import { RETURN_FORCE_CLOSE_MINUTES } from '@/lib/cancellation';
import { envInt } from '@/lib/envNumber';
import { executeRefund, loadRazorpayClient } from '@/lib/refundExecution';
import { resolveStageRefundAmountPaise } from '@/lib/refundAmount';
import { notifyRidersOfOrder } from '@/lib/riderPush';
import { ensureOrderRoutePolyline } from '@/lib/orderRoute';
import { fetchTripRouteCached, tripRouteKey } from '@/lib/tripRouteCache';
import { mintPickupCode } from '@/lib/pickupCode';
import { decryptPickupOtp } from '@/lib/pickupOtp';
import { calculateRiderPayout } from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { computeSettlementBreakdown, hasSettlementActivity } from '@/lib/riderPayout';
import { requireTenant, TenantResolutionError, type Tenant } from '@/lib/tenant';
import { tenantDb, type TenantInsert } from '@/lib/tenantDb';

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

export async function getRestaurantSettings() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: 'Unauthorized' };

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const [singletonRes, v2Res] = await Promise.all([
    supabaseAdmin
      .from('restaurant_settings')
      .select('*')
      .eq('id', 1)
      .single(),
    tenantDb(tenantRes.tenant.id)
      .select('restaurant_settings_v2', 'auto_reject_minutes, cancellation_fee, min_order_amount')
      .maybeSingle(),
  ]);

  if (singletonRes.error || v2Res.error) {
    logger.error('Failed to fetch restaurant settings:', singletonRes.error ?? v2Res.error);
    return { success: false, error: 'Database unreachable' };
  }

  const v2 = v2Res.data as {
    auto_reject_minutes?: number | null;
    cancellation_fee?: number | null;
    min_order_amount?: number | null;
  } | null;

  const data = v2
    ? {
        ...singletonRes.data,
        auto_reject_minutes: v2.auto_reject_minutes,
        cancellation_fee: v2.cancellation_fee,
        min_order_amount: v2.min_order_amount,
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

  // Fetch order
  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, lat, lng, total_amount, distance_km, duration_seconds, restaurant_id')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (order.order_status !== 'confirmed') {
    return { success: false, error: 'Can only accept confirmed orders' };
  }

  // Fetch prep time setting
  const { data: settings } = await supabaseAdmin
    .from('restaurant_settings')
    .select('prep_time_minutes')
    .eq('id', 1)
    .single();

  const prepTimeMinutes = settings?.prep_time_minutes || 20;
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
    .eq('order_status', 'confirmed')
    .select()
    .single();

  if (updateError) return { success: false, error: updateError.message };
  if (!updated) return { success: false, error: 'Order state changed — refresh and try again' };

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

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, rider_id, batch_id, restaurant_id, lat, lng, duration_seconds')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (order.order_status !== 'ready') {
    return { success: false, error: 'Can only dispatch ready orders' };
  }

  let stopIds: string[] = [orderId];
  let siblingOrder: { id: string; restaurant_id: string | null } | null = null;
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

    if (!sibling || sibling.order_status !== 'ready') {
      return { success: false, error: 'Batch sibling is not ready — trip not dispatched' };
    }
    stopIds = [orderId, sibling.id];
    siblingOrder = sibling;
  }

  // Ensure code row exists for all stops (pre-deploy orders)
  for (const id of stopIds) {
    const { data: existingCode } = await supabaseAdmin
      .from('order_pickup_codes')
      .select('order_id')
      .eq('order_id', id)
      .maybeSingle();

    if (!existingCode) {
      const restId = id === orderId
        ? (order as { restaurant_id?: string | null }).restaurant_id ?? null
        : siblingOrder?.restaurant_id ?? null;
      await mintPickupCode(id, restId);
    }
  }

  const { data, error } = await supabaseAdmin.rpc('dispatch_pickup_order', {
    p_order_ids: stopIds,
    p_dispatched_by: 'owner',
  });

  if (error) {
    logger.error('[dispatchOrder] dispatch_pickup_order RPC failed:', error);
    return { success: false, error: 'Could not dispatch order' };
  }

  const missed = (data ?? []).filter((r) => !r.dispatched);
  if (missed.length > 0) {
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

  const { data: order, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, order_status, rider_id, rider_earning, distance_km, pickup_otp_verified_at, delivery_override_at, delivery_override_reason, delivery_override_by, batch_id, batch_index, lat, lng, payment_method')
    .eq('id', orderId)
    .single();

  if (fetchError || !order) return { success: false, error: 'Order not found' };
  if (order.order_status === 'delivered') {
    if (order.delivery_override_at) return { success: true };
    // Settled in an earlier attempt but the audit stamp write failed/crashed.
    const { error: stampError } = await supabaseAdmin
      .from('orders')
      .update({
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
    const { data: firstStop } = await supabaseAdmin
      .from('orders')
      .select('order_status')
      .eq('batch_id', order.batch_id)
      .eq('batch_index', 1)
      .single();
    if (!firstStop || firstStop.order_status !== 'delivered') {
      return { success: false, error: 'Batch: deliver stop 1 first' };
    }
  }

  const payoutConfig = await getRiderPayoutConfig();
  const storedEarning = Number(order.rider_earning ?? 0);
  const deliveryEarning = storedEarning > 0
    ? storedEarning
    : (order.distance_km != null ? calculateRiderPayout(order.distance_km, payoutConfig) : null);
  if (deliveryEarning == null) {
    return { success: false, error: 'Delivery pay unavailable — ask the owner to re-dispatch this order' };
  }

  // Same settlement RPC as the rider path — credits move exactly once.
  const { error: deliverError } = await supabaseAdmin.rpc('deliver_order', {
    p_order_id: orderId,
    p_rider_id: order.rider_id,
    p_rider_earning: deliveryEarning,
  });

  if (deliverError) {
    const isStateRefusal = deliverError.message === 'Order not found or delivery proof missing';
    return {
      success: false,
      error: isStateRefusal
        ? 'Delivery not recorded — order state or delivery proof changed. Refresh and try again.'
        : deliverError.message,
    };
  }

  const { error: stampErr } = await supabaseAdmin
    .from('orders')
    .update({
      delivery_override_at: new Date().toISOString(),
      delivery_override_reason: trimmedReason,
      delivery_override_by: 'owner',
    })
    .eq('id', orderId)
    .is('delivery_override_at', null)
    .select();

  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  revalidatePath(`/track/order/${orderId}`);
  if (stampErr) {
    return { success: false, error: 'Delivery succeeded, but the override audit stamp failed — retry once to record it (no double credit).' };
  }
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
}

const BATCH_ORDER_COLS =
  'id, order_status, rider_id, batch_id, lat, lng, distance_km, duration_seconds, prep_deadline, rider_accepted_at, food_ready_at';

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

    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    const { data: candidates, error: candError } = await supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS)
      .eq('order_status', 'ready')
      .is('rider_id', null)
      .is('rapido_booked_at', null)
      .is('batch_id', null)
      .is('deleted_at', null);

    if (candError) return { success: false, error: candError.message };
    if (!candidates || candidates.length === 0) return { success: true, data: [] };

    const { data: anchorRows, error: anchorError } = await supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS)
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
    if (!orderA.rider_id) return { success: false, error: 'A not held by rider' };

    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('id, name, phone, current_location, is_online, is_active')
      .eq('id', orderA.rider_id)
      .single();

    if (!rider || rider.is_online !== true || rider.is_active === false) {
      return { success: false, error: 'Rider is offline or inactive' };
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
    const distFirstLeg = firstId === orderA.id ? distA : distB;
    const distSecondLeg = firstId === orderA.id ? distB : distA;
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
    const payoutConfig = await getRiderPayoutConfig();
    const { feeA: feeFirst, feeB: feeSecond, tripDeadMiles: tripDead } = priceTrip(distFirstLeg, distSecondLeg, payoutConfig);

    // Split: fee(stop) + trip dead miles ride on the final stop (settlement
    // convention: 2nd stop carries no separate pickup pay).
    const earningFirstStop = feeFirst;
    const earningSecondStop = feeSecond + tripDead;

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

    let resto: LatLng;
    try {
      resto = getRestoCoordinates();
    } catch {
      return { success: false, error: 'Restaurant location is not configured' };
    }

    const { data: heldRows, error: heldError } = await supabaseAdmin
      .from('orders')
      .select(BATCH_ORDER_COLS)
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
    const payoutConfig = await getRiderPayoutConfig();
    for (const p of pairs) {
      const verdict = verdicts.get(p.key);
      if (!verdict || !verdict.feasible) continue;
      const riderId = riderByPairKey.get(p.key)!;
      alerts.push({
        kind: 'merge',
        riderId,
        riderName: riderLookup.get(riderId) || '',
        orderAId: p.orderA.id,
        orderBId: p.orderB.id,
        tripKm: Math.round(verdict.tripKm * 100) / 100,
        soloA: calculateRiderPayout(verdict.distA, payoutConfig),
        soloB: calculateRiderPayout(verdict.distB, payoutConfig),
        tripEarning: priceTrip(verdict.distA, verdict.distB, payoutConfig).tripEarning,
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
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { data, error } = await supabaseAdmin
      .from('orders')
      .select('id, auto_completed_at')
      .not('auto_completed_at', 'is', null)
      .gte('auto_completed_at', since)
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
    if (!orderA.rider_id || orderA.rider_id !== orderB.rider_id) {
      return { success: false, error: 'Orders are held by different riders (use normal combine)' };
    }

    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('id, name, phone, current_location, is_online, is_active')
      .eq('id', orderA.rider_id)
      .single();

    if (!rider || rider.is_active === false) {
      return { success: false, error: 'Rider is inactive' };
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
    const distFirstLeg = firstId === orderA.id ? distA : distB;
    const distSecondLeg = firstId === orderA.id ? distB : distA;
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
    const payoutConfig = await getRiderPayoutConfig();
    const { feeA: feeFirst, feeB: feeSecond, tripDeadMiles: tripDead } = priceTrip(distFirstLeg, distSecondLeg, payoutConfig);
    // Split: fee(stop) + trip dead miles ride on the final stop (settlement
    // convention: 2nd stop carries no separate pickup pay).
    const earningFirstStop = feeFirst;
    const earningSecondStop = feeSecond + tripDead;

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

  try {
    return await executeRefund(orderId, amountOverride);
  } catch (err) {
    logger.error('[initiateRefund] Unexpected error:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

/** Orders flagged requires_refund younger than this are left for the owner UI to act on. */
const REQUIRES_REFUND_GRACE_MINUTES = 30;

export async function recoverStuckRefunds(): Promise<{ success: boolean; error?: string; recovered?: number; reverted?: number; autoRefunded?: number; failed?: number }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  return runRefundRecovery();
}

function isVerifiedWrite(res: { error: { message?: string } | null; count?: number | null }): boolean {
  return !res.error && (res.count ?? 0) > 0;
}

/**
 * HUNT-015a: session-free core so a secret-guarded cron route
 * (`/api/cron/recover-refunds`) can sweep production without an admin cookie.
 */
export async function runRefundRecovery(): Promise<{ success: boolean; error?: string; recovered?: number; reverted?: number; autoRefunded?: number; held?: number; failed?: number }> {
  const { data: stuckOrders, error: fetchError } = await supabaseAdmin
    .from('orders')
    .select('id, razorpay_payment_id, total_amount, restaurant_id, order_status, delivered_at, cancellation_refund_amount, cancellation_stage, rider_id')
    .eq('payment_status', 'refund_processing');

  if (fetchError) return { success: false, error: fetchError.message };

  let recovered = 0;
  let reverted = 0;
  let held = 0;
  let failed = 0;

  if (!process.env.RAZORPAY_KEY_ID) {
    // Env not set — fall back to owner-saved dashboard credentials.
    let dashboardConfigured = false;
    try {
      const creds = await import('@/lib/razorpayCredentials');
      dashboardConfigured =
        typeof creds.isRazorpayConfigured === 'function' && (await creds.isRazorpayConfigured());
    } catch {
      dashboardConfigured = false;
    }
    if (!dashboardConfigured) {
      return { success: false, error: 'Payment provider is not configured' };
    }
  }

  for (const order of stuckOrders ?? []) {
    if (!order.razorpay_payment_id) {
      // P11: a cancelled order must never be restored to paid. With no
      // provider payment there is nothing to refund, so keep it flagged for
      // the owner instead of silently closing the money story.
      if (order.order_status === 'cancelled') {
        const heldRes = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'requires_refund' }, { count: 'exact' })
          .eq('id', order.id);
        if (isVerifiedWrite(heldRes)) held++;
        else failed++;
      } else {
        const revertedRes = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'paid' }, { count: 'exact' })
          .eq('id', order.id);
        if (isVerifiedWrite(revertedRes)) reverted++;
        else failed++;
      }
      continue;
    }
    const razorpay = await loadRazorpayClient(order.restaurant_id ?? null);
    if (!razorpay) {
      logger.error(`[recoverStuckRefunds] skipping order ${order.id}: tenant unresolvable`);
      continue;
    }

    try {
      const payment = await razorpay.payments.fetch(order.razorpay_payment_id);
      // BUG-3: entitlement-aware close-out. A partial provider refund must not
      // be marked fully refunded (P5) — compare `amount_refunded` against the
      // stored entitlement (full residual for legacy rows). A remainder keeps
      // the row retryable so the stale sweep tops it up via
      // `resolveRefundAmountPaise` subtraction.
      const amountRefundedPaise = Number(payment.amount_refunded ?? 0);
      const paymentAmountPaise = Number(payment.amount);
      const rawFee = Number((payment as { fee?: number | null }).fee ?? 0);
      const providerFeePaise = Number.isFinite(rawFee) && rawFee > 0 ? Math.round(rawFee) : 0;
      const entitlementPaise = resolveStageRefundAmountPaise({
        storedRefundRupees: order.cancellation_refund_amount,
        paymentAmountPaise: Number.isFinite(paymentAmountPaise) ? paymentAmountPaise : 0,
        alreadyRefundedPaise: 0,
        cancellationStage: (order as { cancellation_stage?: number | null }).cancellation_stage ?? null,
        providerFeePaise,
      });
      if (amountRefundedPaise > 0 && amountRefundedPaise >= entitlementPaise) {
        const recoveredRes = await supabaseAdmin
          .from('orders')
          .update(
            {
              payment_status: 'refunded',
              refund_status: 'refunded',
              refunded_amount: Number(amountRefundedPaise) / 100,
            } as unknown as Record<string, unknown>,
            { count: 'exact' },
          )
          .eq('id', order.id);
        if (isVerifiedWrite(recoveredRes)) recovered++;
        else failed++;
      } else if (order.order_status === 'cancelled') {
        // The claim was made but no money moved yet (or only part of it).
        // Re-queue for the stale sweep instead of resurrecting a cancelled
        // order as paid.
        const heldRes2 = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'requires_refund' }, { count: 'exact' })
          .eq('id', order.id);
        if (isVerifiedWrite(heldRes2)) held++;
        else failed++;
      } else {
        const revertedRes2 = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'paid' }, { count: 'exact' })
          .eq('id', order.id);
        if (isVerifiedWrite(revertedRes2)) reverted++;
        else failed++;
      }
    } catch (err) {
      // HUNT-014: provider unreachable is NOT proof of no-refund. Keep
      // refund_processing so the next sweep retries — never revert to paid,
      // which would silently drop a refund that may already exist.
      logger.error(`[recoverStuckRefunds] Provider fetch failed for order ${order.id} — keeping refund_processing:`, err);
    }
  }

  // Sweep stale requires_refund orders: money is captured but the order was
  // cancelled (or a revive was refused) and no one has refunded yet. After the
  // grace window, auto-initiate the Razorpay refund so the money doesn't sit.
  let autoRefunded = 0;
  const graceCutoff = new Date(Date.now() - REQUIRES_REFUND_GRACE_MINUTES * 60 * 1000).toISOString();

  const { data: staleFlagged, error: staleError } = await supabaseAdmin
    .from('orders')
    .select('id, razorpay_payment_id, total_amount, restaurant_id, order_status, delivered_at, cancellation_refund_amount, cancellation_stage, rider_id')
    .eq('payment_status', 'requires_refund')
    .lt('updated_at', graceCutoff);

  if (staleError) {
    logger.error('[recoverStuckRefunds] Stale requires_refund select failed:', staleError);
    return { success: false, error: staleError.message, recovered, reverted, autoRefunded, held, failed };
  }
  if (staleFlagged && staleFlagged.length > 0) {
    for (const order of staleFlagged) {
      // P4: never auto-refund a delivered (or otherwise non-cancelled) order.
      // Those require manual review; only cancelled, undelivered orders are
      // safe to refund automatically.
      if (order.order_status !== 'cancelled' || order.delivered_at) {
        logger.warn(`[recoverStuckRefunds] leaving ${order.id} flagged: order is ${order.order_status} (delivered_at=${order.delivered_at ?? 'null'})`);
        held++;
        continue;
      }
      if (
        (order as { cancellation_stage?: number | null }).cancellation_stage === 3 &&
        (order as { rider_id?: string | null }).rider_id
      ) {
        const { data: returnRow, error: returnErr } = await supabaseAdmin
          .from('order_returns')
          .select('status')
          .eq('order_id', order.id)
          .maybeSingle();
        const returnStatus = (returnRow as { status?: string | null } | null)?.status;
        if (returnErr || (returnStatus !== 'returned' && returnStatus !== 'force_closed')) {
          held++;
          continue;
        }
      }
      if (!order.razorpay_payment_id) continue;
      const razorpay = await loadRazorpayClient(order.restaurant_id ?? null);
      if (!razorpay) {
        logger.error(`[recoverStuckRefunds] skipping stale order ${order.id}: tenant unresolvable`);
        continue;
      }

      // Atomic claim: first writer flips requires_refund -> refund_processing
      // and owns the refund; losers see 0 rows and skip (no double-refund).
      const { data: claimed, error: claimError } = await supabaseAdmin
        .from('orders')
        .update({ payment_status: 'refund_processing' })
        .eq('id', order.id)
        .eq('payment_status', 'requires_refund')
        .select()
        .single();

      if (claimError || !claimed || (Array.isArray(claimed) && claimed.length === 0)) continue;

      // Hoist these so the catch block can read them for post-failure provider verify (F2).
      let alreadyRefundedPaise = 0;
      let refundAmount = 0;

      try {
        const payment = await razorpay.payments.fetch(order.razorpay_payment_id);
        const paymentAmountPaise = Number(payment.amount);
        alreadyRefundedPaise = Number(payment.amount_refunded ?? 0);
        if (
          !Number.isFinite(paymentAmountPaise) ||
          paymentAmountPaise <= 0 ||
          !Number.isFinite(alreadyRefundedPaise)
        ) {
          throw new Error('Invalid captured amount from Razorpay');
        }

        const rawFee = Number((payment as { fee?: number | null }).fee ?? 0);
        const providerFeePaise = Number.isFinite(rawFee) && rawFee > 0 ? Math.round(rawFee) : 0;

        refundAmount = resolveStageRefundAmountPaise({
          storedRefundRupees: order.cancellation_refund_amount,
          paymentAmountPaise,
          alreadyRefundedPaise,
          cancellationStage: (order as { cancellation_stage?: number | null }).cancellation_stage ?? null,
          providerFeePaise,
        });

        if (refundAmount <= 0) {
          // The entitlement is already fully refunded (or there is no residual).
          const autoRes = await supabaseAdmin
            .from('orders')
            .update(
              {
                payment_status: 'refunded',
                refund_status: 'refunded',
                refunded_amount: Number(alreadyRefundedPaise) / 100,
              } as unknown as Record<string, unknown>,
              { count: 'exact' },
            )
            .eq('id', order.id);
          if (isVerifiedWrite(autoRes)) autoRefunded++;
          else failed++;
          continue;
        }

        const refundReceipt = await razorpay.payments.refund(order.razorpay_payment_id, {
          amount: refundAmount,
          speed: 'normal',
        });

        // BUG-A: only a 'processed' receipt may close the order. A pending
        // receipt keeps refund_processing so the next sweep (or the refund
        // webhook) closes it after re-reading amount_refunded.
        if (refundReceipt.status === 'processed') {
          const autoRes2 = await supabaseAdmin
            .from('orders')
            .update(
              {
                payment_status: 'refunded',
                refund_status: 'refunded',
                refunded_amount: Number(alreadyRefundedPaise + refundAmount) / 100,
              } as unknown as Record<string, unknown>,
              { count: 'exact' },
            )
            .eq('id', order.id);
          if (isVerifiedWrite(autoRes2)) autoRefunded++;
          else failed++;
        } else {
          logger.log(
            `[recoverStuckRefunds] Refund for order ${order.id} submitted (provider status '${refundReceipt.status}') — left in refund_processing; next sweep re-reads amount_refunded.`,
          );
        }
      } catch (err) {
        // F2/BUG-2: Razorpay unreachable OR the call succeeded but the response
        // was lost. A thrown refund() is NOT proof of no-refund — verify
        // provider state before rolling back (same pattern as executeRefund
        // L146-196). Rolling back without checking risks a double-refund on
        // the next sweep when Razorpay delayed the ack but the money moved.
        logger.error(`[recoverStuckRefunds] Auto-refund call threw for order ${order.id}:`, err);
        if (refundAmount <= 0) {
          // BUG-2: the first fetch failed before an amount was resolved, so
          // `refundAmount` is an un-hoisted 0 — provider state is unknown and
          // a verify of `0 >= 0` would falsely confirm. Keep refund_processing
          // so the next sweep re-fetches and reconciles (HUNT-014).
          logger.error(`[recoverStuckRefunds] No resolved refund amount for order ${order.id} (initial fetch failed) — keeping refund_processing for the next sweep.`);
          continue;
        }
        let resolvedByProvider = false;
        let verifySucceeded = false;
        let topUpInFlight = false;
        try {
          const verifyPayment = await razorpay.payments.fetch(order.razorpay_payment_id);
          verifySucceeded = true;
          const newlyRefunded = Math.max(
            0,
            Number(verifyPayment.amount_refunded ?? 0) - alreadyRefundedPaise,
          );
          if (newlyRefunded >= refundAmount) {
            // Provider accepted the refund despite the thrown error — close it.
            const closeRes = await supabaseAdmin
              .from('orders')
              .update(
                {
                  payment_status: 'refunded',
                  refund_status: 'refunded',
                  refunded_amount: Number(verifyPayment.amount_refunded ?? 0) / 100,
                } as unknown as Record<string, unknown>,
                { count: 'exact' },
              )
              .eq('id', order.id);
            if (isVerifiedWrite(closeRes)) {
              logger.log(`[recoverStuckRefunds] Provider confirmed ${newlyRefunded} paise refunded for order ${order.id} — marking refunded.`);
              autoRefunded++;
              resolvedByProvider = true;
            } else {
              logger.error(`[recoverStuckRefunds] Provider confirmed refund but DB update failed for order ${order.id}.`);
            }
          } else {
            // A failed gross refund is NOT proof that the amount is
            // unrefundable (BUG-10 corrected): Razorpay rejected the gross
            // amount while the merchant balance was low, then accepted the last
            // paise once the balance recovered. Fees are not a refund cap, so
            // keep the row retryable. Only an external/partial refund landing
            // between fetch and failure leaves a legitimately smaller residual:
            // refund it and close once the provider has paid the entitlement.
            const amountRefundedTotal = Number(verifyPayment.amount_refunded ?? 0);
            const providerRemaining = Math.max(0, Math.round(Number(verifyPayment.amount)) - amountRefundedTotal);
            if (refundAmount > providerRemaining) {
              let closed = providerRemaining <= 0;
              if (!closed) {
                try {
                  const topUpReceipt = await razorpay.payments.refund(order.razorpay_payment_id, {
                    amount: providerRemaining,
                    speed: 'normal',
                  });
                  // BUG-A: only a 'processed' receipt closes. A pending top-up
                  // keeps refund_processing so the next sweep re-reads
                  // amount_refunded instead of releasing/duplicating the claim.
                  closed = topUpReceipt.status === 'processed';
                  topUpInFlight = !closed;
                } catch (topUpErr) {
                  // Next sweep re-reads amount_refunded, so a lost top-up
                  // response self-heals instead of double-refunding.
                  logger.error(`[recoverStuckRefunds] Residual top-up refund failed for order ${order.id}:`, topUpErr);
                }
              }
              if (closed) {
                const alreadyCoveredPaise = Math.max(0, refundAmount - providerRemaining);
                const closeRes = await supabaseAdmin
                  .from('orders')
                  .update(
                    {
                      payment_status: 'refunded',
                      refund_status: 'refunded',
                      refunded_amount: Number(verifyPayment.amount_refunded ?? 0) / 100 + providerRemaining / 100,
                    } as unknown as Record<string, unknown>,
                    { count: 'exact' },
                  )
                  .eq('id', order.id);
                if (isVerifiedWrite(closeRes)) {
                  logger.warn(
                    `[recoverStuckRefunds] order ${order.id}: refund closed — refunded the ${providerRemaining}p provider residual; ${alreadyCoveredPaise}p had already been refunded by the provider.`,
                  );
                  autoRefunded++;
                  resolvedByProvider = true;
                } else {
                  logger.error(`[recoverStuckRefunds] Residual close-out DB update failed for order ${order.id}.`);
                }
              }
            }
          }
        } catch (verifyErr) {
          // BUG-9: verify fetch failed — provider state unknown. Keep
          // refund_processing until next sweep; do not roll back.
          logger.error(`[recoverStuckRefunds] Verify fetch failed for order ${order.id} — keeping refund_processing:`, verifyErr);
        }
        // BUG-A: never release the claim while a top-up refund is in flight
        // (receipt received but not yet 'processed') — the provider is still
        // moving money, so refund_processing stands for the next sweep.
        if (!resolvedByProvider && verifySucceeded && !topUpInFlight) {
          // Verify SUCCEEDED and confirmed the refund did not land — release
          // the claim so the next sweep retries the remainder.
          const rollbackRes = await supabaseAdmin
            .from('orders')
            .update({ payment_status: 'requires_refund' }, { count: 'exact' })
            .eq('id', order.id);
          if (!isVerifiedWrite(rollbackRes)) failed++;
        }
      }

    }
  }

  return { success: true, recovered, reverted, autoRefunded, held, failed };
}

export async function updateAutoRejectMinutes(minutes: number) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes > 120) {
    return { success: false, error: 'Auto-reject window must be a whole number between 1 and 120 minutes.' };
  }

  const tenantRes = await resolveAdminTenant();
  if (!tenantRes.ok) return { success: false, error: tenantRes.error };

  const { error } = await tenantDb(tenantRes.tenant.id).upsert(
    'restaurant_settings_v2',
    {
      restaurant_id: tenantRes.tenant.id,
      auto_reject_minutes: minutes,
      updated_at: new Date().toISOString(),
    },
    'restaurant_id',
  );

  if (error) return { success: false, error: error.message };
  revalidatePath('/admin/settings');
  revalidatePath('/admin/orders');
  return { success: true };
}

type NonNegativeRestaurantSettingColumn = 'cancellation_fee' | 'min_order_amount';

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
    ...(column === 'cancellation_fee' ? { cancellation_fee: parsed } : { min_order_amount: parsed }),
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

export async function updateCancellationFee(fee: number) {
  return updateNumericRestaurantSetting(
    'cancellation_fee',
    fee,
    'Invalid cancellation fee',
    'Failed to save cancellation fee',
  );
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

  const { error } = await supabaseAdmin
    .from('restaurant_settings')
    .update({ open_time: open, close_time: close, updated_at: new Date().toISOString() })
    .eq('id', 1);

  if (error) return { success: false, error: error.message };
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

  const { error } = await supabaseAdmin
    .from('restaurant_settings')
    .update({ prep_time_minutes: minutes, updated_at: new Date().toISOString() })
    .eq('id', 1);

  if (error) return { success: false, error: error.message };
  revalidatePath('/admin/orders');
  revalidatePath('/admin/reports');
  return { success: true };
}

export async function getOrdersForOwner(statusFilter?: string, query?: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  let queryBuilder = supabaseAdmin
    .from('orders')
    .select('*')
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(50);

  if (statusFilter) {
    queryBuilder = queryBuilder.eq('order_status', statusFilter);
  }

  // Owner-dashboard search (?q=): same filter the page applies to
  // initialOrders, so the 5s poll no longer clobbers a filtered view.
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

  // Demo: 30-second grace period filter for confirmed orders (can be changed to 15s/30s later)
  const thirtySecondsAgo = new Date(Date.now() - 30000).toISOString();
  const { data } = await supabaseAdmin
    .from('orders')
    .select('*')
    .is('deleted_at', null)
    .eq('order_status', 'confirmed')
    .lte('created_at', thirtySecondsAgo)
    .order('created_at', { ascending: true });

  return { success: true, data: data || [] };
}

export async function getWeeklyRiderPayouts() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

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

  const { data: orders, error: ordersError } = await supabaseAdmin
    .from('orders')
    .select('rider_id, rider_earning, distance_km, delivered_at, batch_id')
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
    supabaseAdmin
      .from('orders')
      .select('rider_id, rider_earning')
      .is('deleted_at', null)
      .eq('order_status', 'cancelled')
      .not('rider_id', 'is', null)
      .not('cancellation_stage', 'is', null)
      .gte('updated_at', mondayIso)
      .lte('updated_at', new Date().toISOString()),
    supabaseAdmin
      .from('order_returns')
      .select('rider_id, status, return_leg_earning, penalty_amount')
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
  const { data: settlements, error: settlementsError } = await supabaseAdmin
    .from('rider_settlements')
    .select('rider_id, total_amount, settled_at')
    .eq('week_start', weekStartDate);

  if (settlementsError) {
    logger.error('[OwnerActions] weekly payouts settlements query failed', settlementsError);
    return { success: false, error: 'Could not load rider payouts' };
  }

  // Group delivered by rider
  const riderMap = new Map<string, {
    deliveries: number;
    deliveryFees: number;
    pickupPay: number;
    earnings: number;
  }>();

  for (const order of orders || []) {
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

  const cancelledByRider = new Map<string, Array<{ rider_earning: number | null }>>();
  for (const o of cancelledRes.data ?? []) {
    if (!o.rider_id) continue;
    const list = cancelledByRider.get(o.rider_id) ?? [];
    list.push({ rider_earning: o.rider_earning });
    cancelledByRider.set(o.rider_id, list);
  }

  const returnsByRider = new Map<string, Array<{
    status: string | null;
    return_leg_earning: number | null;
    penalty_amount: number | null;
  }>>();
  for (const r of returnsRes.data ?? []) {
    if (!r.rider_id) continue;
    const list = returnsByRider.get(r.rider_id) ?? [];
    list.push({
      status: r.status,
      return_leg_earning: r.return_leg_earning,
      penalty_amount: r.penalty_amount,
    });
    returnsByRider.set(r.rider_id, list);
  }

  const settlementMap = new Map(
    (settlements ?? []).map((s) => [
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
      const riderDelivered = (orders ?? []).filter((o) => o.rider_id === riderId);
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

/**
 * Part C: order ids with a pending food-return, so the owner dashboard can
 * surface the return controls on the right cards.
 */
export async function getPendingReturnOrderIds(): Promise<{ success: boolean; data?: string[]; error?: string }> {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  try {
    const { data, error } = await supabaseAdmin
      .from('order_returns')
      .select('order_id')
      .eq('status', 'pending');
    if (error) return { success: false, error: error.message };
    return { success: true, data: (data ?? []).map((r) => r.order_id) };
  } catch (err) {
    logger.error('[getPendingReturnOrderIds] failed:', err);
    return { success: false, error: 'Failed to load returns' };
  }
}

/**
 * Part C: owner confirms the rider handed the cancelled food back. Closes the
 * pending return so the rider can take new work again.
 */
export async function confirmFoodReturn(
  orderId: string,
  opts: { withPenalty?: boolean; penaltyReason?: string; penaltyAmount?: number } = {},
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  if (opts.withPenalty && (opts.penaltyReason ?? '').trim().length < 3) {
    return { success: false, error: 'Penalty reason is required' };
  }
  try {
    const { data, error } = await supabaseAdmin
      .from('order_returns')
      .select('id, status, return_leg_earning, rider_id')
      .eq('order_id', orderId)
      .single();
    if (error || !data) return { success: false, error: 'No return found for this order' };
    if ((data as { status: string }).status !== 'pending') return { success: true };

    const nowIso = new Date().toISOString();
    const patch: Record<string, unknown> = {
      status: 'returned',
      confirmed_by: 'owner',
      confirmed_at: nowIso,
    };

    if (opts.withPenalty) {
      const { data: orderRow } = await supabaseAdmin
        .from('orders')
        .select('cancellation_refund_amount')
        .eq('id', orderId)
        .single();
      const capRaw = (orderRow as { cancellation_refund_amount?: unknown } | null)?.cancellation_refund_amount;
      const capNum = Number(capRaw);
      const cap = Number.isFinite(capNum) ? Math.max(0, capNum) : 0;
      const requested = opts.penaltyAmount ?? cap;
      const penalty = Math.max(0, Math.min(Number.isFinite(requested) ? requested : cap, cap));
      patch.penalty_amount = penalty;
      patch.penalty_reason = (opts.penaltyReason ?? '').trim();
      const riderId = (data as { rider_id: string | null }).rider_id;
      if (riderId) {
        const current = await getRiderPenaltyCount(riderId);
        const next = current + 1;
        await supabaseAdmin.from('riders').update({ penalty_count: next }).eq('id', riderId);
        await enforcePenaltySuspension(riderId);
      }
    }

    const { error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update(patch)
      .eq('order_id', orderId)
      .eq('status', 'pending');
    if (updateError) return { success: false, error: updateError.message };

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
 * Part C: owner force-closes a return the rider never completed, but only once
 * RETURN_FORCE_CLOSE_MINUTES have elapsed since the return was created.
 */
export async function forceCloseReturn(
  orderId: string,
  opts: { reason?: string; evidenceUrl?: string; deductFoodCost?: boolean } = {},
) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };
  if ((opts.reason ?? '').trim().length < 3) {
    return { success: false, error: 'Reason is required to force-close' };
  }
  try {
    const { data, error } = await supabaseAdmin
      .from('order_returns')
      .select('id, status, created_at, return_leg_earning, rider_id')
      .eq('order_id', orderId)
      .single();
    if (error || !data) return { success: false, error: 'No return found for this order' };
    if ((data as { status: string }).status !== 'pending') return { success: true };

    const ageMin = (Date.now() - new Date((data as { created_at: string }).created_at).getTime()) / 60_000;
    if (!Number.isFinite(ageMin) || ageMin < RETURN_FORCE_CLOSE_MINUTES) {
      return { success: false, error: `You can force-close after ${RETURN_FORCE_CLOSE_MINUTES} minutes` };
    }

    let penalty = 0;
    if (opts.deductFoodCost) {
      const { data: orderRow } = await supabaseAdmin
        .from('orders')
        .select('cancellation_refund_amount')
        .eq('id', orderId)
        .single();
      const raw = (orderRow as { cancellation_refund_amount?: unknown } | null)?.cancellation_refund_amount;
      const n = Number(raw);
      penalty = Number.isFinite(n) ? Math.max(0, n) : 0;
    }

    const reason = (opts.reason ?? '').trim();
    const nowIso = new Date().toISOString();
    const { error: updateError } = await supabaseAdmin
      .from('order_returns')
      .update({
        status: 'force_closed',
        confirmed_by: 'owner_force',
        confirmed_at: nowIso,
        force_closed_at: nowIso,
        force_close_reason: reason,
        evidence_url: opts.evidenceUrl?.trim() || null,
        penalty_amount: penalty,
        penalty_reason: penalty > 0 ? `Force-closed without handback: ${reason}` : null,
      })
      .eq('order_id', orderId)
      .eq('status', 'pending');
    if (updateError) return { success: false, error: updateError.message };

    const riderId = (data as { rider_id: string | null }).rider_id;
    if (riderId) {
      const current = await getRiderPenaltyCount(riderId);
      const next = current + 1;
      await supabaseAdmin.from('riders').update({ penalty_count: next }).eq('id', riderId);
      await enforcePenaltySuspension(riderId);
    }

    // The deferred stage-3 refund was released only by confirmFoodReturn.
    // Force-closing is a terminal resolution too: release it now, and let the
    // recovery sweep retry if the provider call fails.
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
    return { success: true, warning };
  } catch (err) {
    logger.error('[forceCloseReturn] failed:', err);
    return { success: false, error: 'Failed to force-close return' };
  }
}

const RETURN_PENALTY_SUSPEND_THRESHOLD = envInt('RETURN_PENALTY_SUSPEND_THRESHOLD', 3);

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
