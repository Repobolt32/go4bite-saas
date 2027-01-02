"use server";

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyCustomerSession } from '@/lib/auth';
import type { OrderRecord, OrderSummary, OrderRow } from '@/types/orders';
import { toOrderRecord, toOrderSummary } from '@/types/orders';
import { isValidUUID } from '@/lib/validation';
import { customerSessionAllowsOrder } from '@/lib/customerSession';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rateLimit';
import { CANCEL_FREE_WINDOW_SECONDS, computeCancellationRefund, resolveCancelStage, type CancelRefundPreview } from '@/lib/cancellation';
import { loadCancellationPolicy } from '@/lib/orderSettings';
import { headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import { decryptDeliveryCode } from '@/lib/deliveryCode';
import {
  getTenantSlugFromHeaders,
  requireTenant,
  TenantResolutionError,
  type Tenant,
} from '@/lib/tenant';
import { getRequestTenant } from '@/lib/requestTenant';
import { normalizeTenantSlug } from '@/lib/tenantSlug';
import { tenantDb } from '@/lib/tenantDb';
import {
  toTrackerSummary,
  type CustomerUnavailableCaseRow,
  type CustomerUnavailableTrackerSummary,
} from '@/lib/customerUnavailable';

// BUG-064 follow-up: rate limits are scoped per (client, order) so independent
// viewers of one shared tracking link never starve each other. The legacy
// per-order reader keeps its own distinct bucket.
const UNIFIED_READ_LIMIT = 40;
const LEGACY_READ_LIMIT = 20;

async function clientKey(): Promise<string> {
  try {
    const h = await headers();
    return getClientIp(h);
  } catch {
    // No request scope (e.g. direct invocation in tests): fall back to a
    // shared per-order bucket rather than failing.
    return 'unknown';
  }
}

/** Parse a timestamp to ISO, or null when absent/malformed (never throws). */
function safeIso(ts: unknown): string | null {
  if (typeof ts !== 'string' || ts.length === 0) return null;
  const ms = new Date(ts).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Authoritative "now" from the DB clock �?" the same clock that stamps
 * riders.location_updated_at �?" so writer and reader can never disagree.
 * Falls back to the app clock if the db_now() function is unavailable.
 */
async function dbServerNow(): Promise<string> {
  try {
    const { data, error } = await supabaseAdmin.rpc('db_now');
    if (!error && data) return safeIso(data) ?? new Date().toISOString();
    if (error) logger.warn('db_now() unavailable, falling back to app clock:', error.message);
  } catch (err) {
    logger.warn('db_now() call failed, falling back to app clock:', err);
  }
  return new Date().toISOString();
}

const CANCELLABLE_STATUSES = [
  'created',
  'confirmed',
  'preparing',
  'ready',
  'out_for_delivery',
];

/**
 * Path-tenant scope for customer reads.
 *
 * - slug-routed request: the path tenant id, and an unresolvable slug fails
 *   closed (`ok: false`);
 * - apex request: `tenantId: null` (deployment bridge; legacy single-tenant).
 */
async function readTenantScope(): Promise<
  { ok: true; tenantId: string | null } | { ok: false }
> {
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') return { ok: false };
  return {
    ok: true,
    tenantId: requestTenant.kind === 'path' ? requestTenant.tenant.id : null,
  };
}

/**
 * Server-computed, display-ready refund breakdown for the cancel confirm panel.
 * Uses the same stage + bill math as cancelOrder, so the amount the customer is
 * shown before confirming is the amount the server will actually queue.
 */
async function buildCancelPreview(
  order: OrderRecord
): Promise<CancelRefundPreview | null> {
  if (!CANCELLABLE_STATUSES.includes(order.order_status ?? '')) return null;
  if (order.payment_method !== 'online') return null;

  const stage = resolveCancelStage({
    orderStatus: order.order_status,
    riderId: order.rider_id ?? null,
    acceptedAt: order.accepted_at ?? null,
  });

  const cancellationPolicy =
    stage >= 1 ? await loadCancellationPolicy(order.restaurant_id) : undefined;

  const storedTaxAmount = Number(order.tax_amount ?? 0);
  const storedTaxRate = Number(order.tax_rate ?? 0);

  let taxMode: 'exclusive' | 'inclusive' = 'exclusive';
  let taxEnabled = false;
  let gstRate = 0;

  if (storedTaxAmount > 0) {
    taxMode = 'exclusive';
    taxEnabled = true;
    gstRate = storedTaxRate > 0 ? storedTaxRate : 5;
  } else {
    taxMode = 'inclusive';
    if (stage >= 1 && order.restaurant_id) {
      const { data: profile } = await supabaseAdmin
        .from('restaurant_profile')
        .select('tax_enabled, gst_rate')
        .eq('restaurant_id', order.restaurant_id)
        .maybeSingle();
      taxEnabled = Boolean((profile as { tax_enabled?: boolean | null } | null)?.tax_enabled);
      gstRate = Number((profile as { gst_rate?: number | null } | null)?.gst_rate ?? 0);
    }
  }

  const itemsSubtotal = (order.items ?? []).reduce(
    (sum, item) => sum + Number(item?.price ?? 0) * Number(item?.quantity ?? 0),
    0
  );

  const refund = computeCancellationRefund({
    stage,
    itemsSubtotal,
    discountAmount: Number(order.discount_amount ?? 0),
    deliveryFee: Number(order.delivery_fee ?? 0),
    totalAmount: Number(order.total_amount ?? 0),
    taxEnabled,
    gstRate,
    taxMode,
    policy: cancellationPolicy,
    cancelledBy: 'customer',
  });

  return {
    stage,
    refundAmount: refund.refundAmount,
    keptDeliveryFee: refund.keptDeliveryFee,
    foodGst: refund.foodGst,
    cancellationFee: refund.cancellationFee,
    totalAmount: Number(order.total_amount ?? 0),
    itemsSubtotal,
    discountAmount: Number(order.discount_amount ?? 0),
    deliveryFee: Number(order.delivery_fee ?? 0),
    taxEnabled,
    taxRate: taxEnabled ? (gstRate > 0 ? gstRate : 5) : 0,
  };
}

export type CancelPreviewResult =
  | { success: true; data: CancelRefundPreview | null }
  | { success: false; error: string };

/** V-3/V-5: preview fetched on demand (page load + panel open), never per poll. */
export async function getCancelPreview(orderId: string): Promise<CancelPreviewResult> {
  if (!isValidUUID(orderId)) return { success: false, error: 'Invalid order ID' };

  const auth = await verifyCustomerSession();
  if (!auth.success || !auth.session || !(auth.session.orderIds ?? []).includes(orderId)) {
    return { success: false, error: 'Order not found' };
  }

  const limitResult = rateLimit(`cancel_preview_${await clientKey()}_${orderId}`, LEGACY_READ_LIMIT);
  if (!limitResult.allowed) return { success: false, error: 'Too many requests' };

  // A slug-routed request may only preview its own tenant's order. The session
  // order-id capability alone is not enough: the same browser can hold orders
  // from two restaurants.
  const scope = await readTenantScope();
  if (!scope.ok) return { success: false, error: 'Order not found' };

  try {
    const { data: orderRow, error } = await supabaseAdmin
      .from('orders')
      .select('id, items, total_amount, payment_method, payment_status, order_status, rider_id, created_at, accepted_at, delivery_fee, discount_amount, restaurant_id, tax_amount, tax_rate')
      .eq('id', orderId)
      .single();
    if (error || !orderRow) return { success: false, error: 'Order not found' };
    if (scope.tenantId && orderRow.restaurant_id !== scope.tenantId) {
      return { success: false, error: 'Order not found' };
    }

    const preview = await buildCancelPreview(toOrderRecord(orderRow as OrderRow));
    return { success: true, data: preview };
  } catch (err) {
    logger.error('[getCancelPreview] failed:', err);
    return { success: false, error: 'Failed to load cancel preview' };
  }
}

export async function getOrdersByPhone(phone: string): Promise<OrderSummary[]> {
  const auth = await verifyCustomerSession();
  // VC-2.5: the signed orderIds are the capability. A session whose phone was
  // proven is still pinned to that phone; guest sessions (phone: '') may list
  // the orders they placed, and the DB query below also pins customer_phone.
  if (!auth.success || !auth.session) {
    return [];
  }
  if (auth.session.phoneVerified && auth.session.phone !== phone) {
    return [];
  }

  // BUG-048: an empty orderIds list must early-return rather than querying a
  // phantom zero-UUID sentinel row.
  if (auth.session.orderIds.length === 0) {
    return [];
  }

  const scope = await readTenantScope();
  if (!scope.ok) return [];

  let query = supabaseAdmin
    .from('orders')
    .select(`
      id,
      friendly_id,
      order_status,
      total_amount,
      created_at,
      items
    `)
    .eq('customer_phone', phone)
    .in('id', auth.session.orderIds);

  // Path tenant: the same phone at A and B is two customers; never list the
  // other restaurant's orders on this storefront.
  if (scope.tenantId) {
    query = query.eq('restaurant_id', scope.tenantId);
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(3);

  if (error) {
    logger.error('Error fetching orders:', error);
    return [];
  }

  // Sort: Active first (preparing, ready, out_for_delivery, created)
  const activeStatuses = ['confirmed', 'preparing', 'ready', 'out_for_delivery', 'created'];
  
  return data.map(toOrderSummary).sort((a, b) => {
    const isAActive = activeStatuses.includes(a.order_status || '');
    const isBActive = activeStatuses.includes(b.order_status || '');
    
    if (isAActive && !isBActive) return -1;
    if (!isAActive && isBActive) return 1;
    return 0; // Maintain created_at order if both are same category
  });
}

export async function getRecentOrdersForSession(): Promise<OrderSummary[]> {
  const auth = await verifyCustomerSession();
  if (!auth.success || !auth.session) return [];
  if (auth.session.orderIds.length === 0) return [];

  try {
    const scope = await readTenantScope();
    if (!scope.ok) return [];

    let query = supabaseAdmin
      .from('orders')
      .select('id, friendly_id, order_status, total_amount, created_at, items')
      .in('id', auth.session.orderIds);

    if (scope.tenantId) {
      query = query.eq('restaurant_id', scope.tenantId);
    }

    const { data, error } = await query
      .order('created_at', { ascending: false })
      .limit(10);

    if (error) {
      logger.error('Error fetching orders:', error);
      return [];
    }

    const activeStatuses = ['confirmed', 'preparing', 'ready', 'out_for_delivery', 'created'];

    return (data ?? []).map(toOrderSummary).sort((a, b) => {
      const isAActive = activeStatuses.includes(a.order_status || '');
      const isBActive = activeStatuses.includes(b.order_status || '');
      if (isAActive && !isBActive) return -1;
      if (!isAActive && isBActive) return 1;
      return 0;
    });
  } catch (err) {
    logger.error('Error fetching orders:', err);
    return [];
  }
}

export type OrderLookupResult =
  | { success: true; order: OrderRecord }
  | { success: false; reason: 'not_found' | 'server_error' };

/**
 * P2: the order UUID is not a bearer credential. A request must carry a
 * customer_session whose signed orderIds include this order (and whose proven
 * phone matches, when present). Unauthorized callers get the same not_found
 * response as a missing order, with zero PII.
 */
export async function getOrderById(id: string): Promise<OrderLookupResult> {
  if (!isValidUUID(id)) {
    return { success: false, reason: 'not_found' };
  }

  const auth = await verifyCustomerSession();
  if (!auth.success || !auth.session || !(auth.session.orderIds ?? []).includes(id)) {
    return { success: false, reason: 'not_found' };
  }

  const limitResult = rateLimit(`order_read_${await clientKey()}_${id}`, LEGACY_READ_LIMIT);
  if (!limitResult.allowed) {
    return { success: false, reason: 'server_error' };
  }

  const scope = await readTenantScope();
  if (!scope.ok) {
    return { success: false, reason: 'not_found' };
  }

  const { data, error } = await supabaseAdmin
    .from('orders')
    .select('id, friendly_id, customer_name, customer_phone, delivery_address, items, total_amount, payment_method, payment_status, order_status, lat, lng, distance_km, duration_seconds, eta_minutes, created_at, accepted_at, prep_deadline, food_ready_at, rider_id, rider_phone, rider_accepted_at, rider_started_at, delivered_at, cancelled_by, cancel_reason, customer_help_message, refund_status, tracking_url, latest_lat, latest_lng, delivery_fee, discount_amount, rapido_booked_at, route_polyline, tax_amount, tax_rate, restaurant_id')
    .eq('id', id)
    .single();

  if (error) {
    // PGRST116 = "0 rows" from .single(): a valid UUID that matches no order.
    if (error.code === 'PGRST116') {
      return { success: false, reason: 'not_found' };
    }
    logger.error('Error fetching order:', error);
    return { success: false, reason: 'server_error' };
  }

  if (!customerSessionAllowsOrder(auth.session, id, data.customer_phone)) {
    return { success: false, reason: 'not_found' };
  }
  if (scope.tenantId && data.restaurant_id !== scope.tenantId) {
    return { success: false, reason: 'not_found' };
  }

  return { success: true, order: toOrderRecord(data as OrderRow) };
}

export async function getServerNow(): Promise<string> {
  return new Date().toISOString();
}

export type RiderLocationResult =
  | {
      success: true;
      riderId: string;
      location: { lat: number; lng: number } | null;
      /** ISO write-time of the rider's newest fix; null when no timestamp. */
      locationTs: string | null;
    }
  | {
      success: false;
      error?: string;
    };

export async function getRiderLocationForOrder(
  orderId: string
): Promise<RiderLocationResult | null> {
  if (!isValidUUID(orderId)) return null;

  const auth = await verifyCustomerSession();
  if (!auth.success || !auth.session || !(auth.session.orderIds ?? []).includes(orderId)) {
    return null;
  }

  const limitResult = rateLimit(`rider_location_read_${orderId}`, LEGACY_READ_LIMIT);
  if (!limitResult.allowed) {
    return { success: false, error: 'Too many requests' };
  }

  const { data: order } = await supabaseAdmin
    .from('orders')
    .select('rider_id, customer_phone, order_status')
    .eq('id', orderId)
    .single();

  if (!order?.rider_id) return null;
  if (!customerSessionAllowsOrder(auth.session, orderId, order.customer_phone)) return null;
  const status = (order as { order_status?: string | null }).order_status;
  if (status === 'delivered' || status === 'cancelled') return null;

  const { data: rider } = await supabaseAdmin
    .from('riders')
    .select('current_location, location_updated_at')
    .eq('id', order.rider_id)
    .single();

  const rawTs = (rider as { location_updated_at?: string | null })?.location_updated_at;
  const locationTs = safeIso(rawTs);

  return {
    success: true,
    riderId: order.rider_id,
    location: (rider?.current_location as { lat: number; lng: number }) || null,
    locationTs,
  };
}

function formatRiderDisplayName(fullName?: string | null): string | null {
  if (!fullName || typeof fullName !== 'string') return null;
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[1][0].toUpperCase()}.`;
}

export type OrderTrackingDataResult =
  | {
      success: true;
      order: OrderRecord;
      serverNow: string;
      riderLocation: RiderLocationResult | null;
      /** Formatted rider display name ("Ravi K.") when assigned. */
      riderName?: string | null;
      /** Env-derived free-cancel window (seconds) so the UI countdown matches the server. */
      freeWindowSeconds: number;
      deliveryCode: string | null;
      viewer: 'session' | 'link';
      /** #214 active-wait warning + truthful alert state; null when no case. */
      customerUnavailable: CustomerUnavailableTrackerSummary | null;
    }
  | {
      success: false;
      reason: 'not_found' | 'server_error' | 'rate_limited';
    };

/**
 * Unified tracking reader (IB5).
 * Fetches order record, fresh DB-clock serverNow, and assigned rider location in
 * a single RPC chain, rate-limited to 40/min per (client, order) so independent
 * viewers of a shared link never starve each other.
 *
 * Supports authorized customer session OR valid signed tracking token bound to orderId.
 */
export async function getOrderTrackingData(
  orderId: string,
  trackingToken?: string
): Promise<OrderTrackingDataResult> {
  if (!isValidUUID(orderId)) {
    return { success: false, reason: 'not_found' };
  }

  let requestTenant: Tenant | null = null;
  let hasSlugHeader = false;
  try {
    hasSlugHeader = Boolean(await getTenantSlugFromHeaders());
  } catch {
    hasSlugHeader = false;
  }
  if (hasSlugHeader) {
    try {
      requestTenant = await requireTenant();
    } catch (err) {
      if (err instanceof TenantResolutionError) {
        return { success: false, reason: 'not_found' };
      }
      throw err;
    }
  }

  let viewer: 'session' | 'link' = 'session';
  const auth = await verifyCustomerSession();
  const sessionAllowed =
    auth.success &&
    auth.session &&
    (auth.session.orderIds ?? []).includes(orderId);

  if (!sessionAllowed) {
    if (!trackingToken) {
      return { success: false, reason: 'not_found' };
    }
    const { verifyTrackingToken } = await import('@/lib/trackingToken');
    const tokenRes = await verifyTrackingToken(trackingToken);
    if (!tokenRes.valid || tokenRes.orderId !== orderId) {
      return { success: false, reason: 'not_found' };
    }
    if (requestTenant && tokenRes.restaurantId && tokenRes.restaurantId !== requestTenant.id) {
      return { success: false, reason: 'not_found' };
    }
    viewer = 'link';
  }

  const limitResult = rateLimit(
    `order_tracking_read_${await clientKey()}_${orderId}`,
    UNIFIED_READ_LIMIT
  );
  if (!limitResult.allowed) {
    return { success: false, reason: 'rate_limited' };
  }

  const { data: orderRow, error: orderErr } = await supabaseAdmin
    .from('orders')
    .select('id, friendly_id, customer_name, customer_phone, delivery_address, items, total_amount, payment_method, payment_status, order_status, lat, lng, distance_km, duration_seconds, eta_minutes, created_at, paid_at, accepted_at, prep_deadline, food_ready_at, rider_id, rider_phone, rider_accepted_at, rider_started_at, delivered_at, cancelled_by, cancel_reason, customer_help_message, refund_status, cancellation_stage, cancellation_fee_amount, cancellation_refund_amount, tracking_url, latest_lat, latest_lng, delivery_fee, discount_amount, rapido_booked_at, route_polyline, restaurant_id, tax_amount, tax_rate, delivery_code_required, delivery_code_encrypted, delivery_code_verified_at')
    .eq('id', orderId)
    .single();

  if (orderErr) {
    if (orderErr.code === 'PGRST116') {
      return { success: false, reason: 'not_found' };
    }
    logger.error('Error fetching order for tracking:', orderErr);
    return { success: false, reason: 'server_error' };
  }

  if (requestTenant && orderRow.restaurant_id !== requestTenant.id) {
    return { success: false, reason: 'not_found' };
  }

  if (viewer === 'session') {
    if (!customerSessionAllowsOrder(auth.session!, orderId, orderRow.customer_phone)) {
      return { success: false, reason: 'not_found' };
    }
  }

  const canRevealDeliveryCode =
    Boolean(orderRow.delivery_code_required) &&
    orderRow.order_status === 'out_for_delivery' &&
    !orderRow.delivery_code_verified_at;
  const deliveryCode = canRevealDeliveryCode
    ? decryptDeliveryCode(orderRow.delivery_code_encrypted)
    : null;

  const rawRow = { ...(orderRow as unknown as Record<string, unknown>) };
  delete rawRow.delivery_code_hash;
  delete rawRow.delivery_code_encrypted;
  delete rawRow.delivery_code_attempts;
  delete rawRow.delivery_code_locked_until;
  delete rawRow.delivery_code_verified_at;

  const orderRecord = toOrderRecord(rawRow as unknown as OrderRow);
  const serverNow = await dbServerNow();

  let riderLocation: RiderLocationResult | null = null;
  let riderName: string | null = null;
  if (orderRecord.rider_id) {
    const { data: rider } = await supabaseAdmin
      .from('riders')
      .select('name, current_location, location_updated_at')
      .eq('id', orderRecord.rider_id)
      .single();

    const r = rider as {
      name?: string | null;
      current_location?: { lat: number; lng: number } | null;
      location_updated_at?: string | null;
    } | null;

    riderName = formatRiderDisplayName(r?.name);

    if (orderRecord.order_status !== 'delivered' && orderRecord.order_status !== 'cancelled') {
      const locationTs = safeIso(r?.location_updated_at);
      riderLocation = {
        success: true,
        riderId: orderRecord.rider_id,
        location: r?.current_location || null,
        locationTs,
      };
    }
  }

  let customerUnavailable: CustomerUnavailableTrackerSummary | null = null;
  if (orderRow.restaurant_id) {
    try {
      const { data: caseData } = await tenantDb(orderRow.restaurant_id).rpc(
        'get_customer_unavailable_case',
        { p_order_id: orderId },
      );
      const caseRow = (Array.isArray(caseData) ? caseData[0] : caseData) as
        | CustomerUnavailableCaseRow
        | null
        | undefined;
      customerUnavailable = toTrackerSummary(caseRow, serverNow);
    } catch (caseErr) {
      logger.warn('[track] customer-unavailable case read failed:', caseErr);
    }
  }

  return {
    success: true,
    order: orderRecord,
    serverNow,
    riderLocation,
    riderName,
    freeWindowSeconds: CANCEL_FREE_WINDOW_SECONDS,
    deliveryCode,
    viewer,
    customerUnavailable,
  };
}

/**
 * Returns a signed 30-day tracking URL for an order: https://<host>/<slug>/t/<token>.
 * Session-only: only the paying customer with the order in session can mint the link.
 * Host derives strictly from request headers; slug derives strictly from server tenant/DB.
 */
export async function getTrackingLink(
  orderId: string
): Promise<{ success: true; url: string } | { success: false; error: string }> {
  if (!isValidUUID(orderId)) {
    return { success: false, error: 'Invalid order ID' };
  }
  const auth = await verifyCustomerSession();
  if (!auth.success || !auth.session || !(auth.session.orderIds ?? []).includes(orderId)) {
    return { success: false, error: 'Unauthorized' };
  }

  let baseUrl: string | null = null;
  try {
    const { getRequestBaseUrl } = await import('@/lib/trackingToken');
    baseUrl = getRequestBaseUrl(await headers());
  } catch {
    baseUrl = null;
  }
  if (!baseUrl) {
    return { success: false, error: 'Tracking URL is not configured' };
  }

  let requestTenant: Tenant | null = null;
  try {
    if (await getTenantSlugFromHeaders()) {
      requestTenant = await requireTenant();
    }
  } catch (err) {
    if (err instanceof TenantResolutionError) {
      return { success: false, error: 'Order not found' };
    }
    throw err;
  }

  const { data: order, error: orderErr } = await supabaseAdmin
    .from('orders')
    .select('id, restaurant_id')
    .eq('id', orderId)
    .single();

  if (orderErr || !order) {
    return { success: false, error: 'Order not found' };
  }

  let slug: string | null = null;
  let tenantId: string | null = null;

  if (requestTenant) {
    if (order.restaurant_id !== requestTenant.id) {
      return { success: false, error: 'Order not found' };
    }
    slug = requestTenant.slug;
    tenantId = requestTenant.id;
  } else if (order.restaurant_id) {
    const { data: restaurant } = await supabaseAdmin
      .from('restaurants')
      .select('id, slug, status')
      .eq('id', order.restaurant_id)
      .single();

    if (!restaurant || restaurant.status !== 'active') {
      return { success: false, error: 'Order not found' };
    }
    slug = normalizeTenantSlug(restaurant.slug);
    tenantId = restaurant.id;
  }

  if (!slug || !tenantId) {
    return { success: false, error: 'Tracking URL is not configured' };
  }

  const { buildTrackingUrl } = await import('@/lib/trackingToken');
  const url = await buildTrackingUrl(orderId, { baseUrl, slug, tenantId });
  if (!url) {
    return { success: false, error: 'Tracking URL is not configured' };
  }
  return { success: true, url };
}
