"use server";

import { cookies, headers } from 'next/headers';
import { after } from 'next/server';
import { randomUUID } from 'node:crypto';
import { verifyAdminSession } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { rateLimit } from '@/lib/rateLimit';
import { getClientIp } from '@/lib/clientIp';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { validatePaymentVerification } from 'razorpay/dist/utils/razorpay-utils';
import { CartItem } from '@/types/menu';
import { Database } from '@/types/database.types';
import { RazorpayPaymentCallback, VerifyPaymentResult } from '@/types/payment';
import { getGoogleMapsRouteData, getGoogleMapsRouteDataForAddress } from '@/lib/distanceRoutes';
import { fetchLegRouteCached, legRouteKey } from '@/lib/tripRouteCache';
import { calculateDeliveryFee, deliveryFeeConfigFromRow } from '@/lib/deliveryFee';
import {
  calculateRiderPayout,
  calculateTripPayout,
  payoutConfigFromRow,
  stripReturnPayOnCancel,
  type TripPayoutBreakdown,
} from '@/lib/riderPayout';
import { getRiderPayoutConfig } from '@/lib/riderPayoutConfig';
import { verifyCustomerSession, signCustomerSession } from '@/lib/auth';
import { closePickupCode } from '@/lib/pickupCode';
import { customerSessionAllowsOrder } from '@/lib/customerSession';
import {
  isValidUUID,
  isValidPhone,
  isValidQuantity,
  isValidLatLng,
  isWithinOperatingHours,
} from '@/lib/validation';
import { DELIVERY_ADDRESS_ERROR, isValidDeliveryAddress } from '@/lib/deliveryAddress';
import { logger } from '@/lib/logger';
import { getRestoCoordinatesFromDb } from '@/lib/restoLocation';
import { applyOffers } from '@/lib/offers';
import { toPaise, fromPaise, computeBillMath } from '@/lib/billMath';
import { computeOrderCancellation, resolveCancelStage } from '@/lib/cancellation';
import { loadCancellationPolicy } from '@/lib/orderSettings';
import {
  resolveRazorpayCredentials,
  PaymentTenantError,
} from '@/lib/razorpayCredentials';
import { TenantResolutionError } from '@/lib/tenant';
import { resolveOrderTenant } from '@/lib/requestTenant';
import { tenantDb } from '@/lib/tenantDb';
import { initiateRefund } from './ownerActions';
import { ensureReturnOtp } from '@/lib/otpIssuer';
import { executeRefund } from '@/lib/refundExecution';
import { dissolveBatchOnPreDispatchCancel } from '@/lib/batchDissolution';
import { buildDeliveryCode } from '@/lib/deliveryCode';
import { COD_DISABLED_ERROR, PREPAID_ONLY_ERROR } from '@/lib/unreachable';

async function kickWhatsAppOutboxSafe(restaurantId?: string | null): Promise<void> {
  try {
    let baseUrl: string | null = null;
    try {
      const { getRequestBaseUrl } = await import('@/lib/trackingToken');
      baseUrl = getRequestBaseUrl(await headers());
    } catch {
      baseUrl = null;
    }

    if (typeof after === 'function') {
      after(async () => {
        try {
          const { runWhatsAppOutbox } = await import('@/lib/whatsappOutbox');
          await runWhatsAppOutbox(1, { restaurantId: restaurantId ?? null, baseUrl });
        } catch (kickErr) {
          logger.warn('[afterKick:whatsapp] Worker kick error (non-fatal):', kickErr);
        }
      });
    }
  } catch {
    // outside request scope or after not supported in this runtime, safely ignore
  }
}

const CUSTOMER_CANCELLABLE_STATUSES = [
  'created',
  'confirmed',
  'preparing',
  'ready',
  'out_for_delivery',
];

// VC-5.1: a pin within this many km of the restaurant is priced from the
// proximity override (0.01 km), which is too cheap to trust on its own.
const PROXIMITY_PIN_KM = 0.05;
// VC-5.1: when the typed address's real route is this much longer than the
// pin's route, the pin does not match the address — price from the address.
const ADDRESS_MISMATCH_KM = 0.2;

function sanitizeString(str: string): string {
  return str
    .trim()
    .replace(/</g, '＜')
    .replace(/>/g, '＞')
    .replace(/&/g, '＆');
}

const NO_TENANT_ERROR = 'Ordering is unavailable: restaurant could not be resolved.';
const PAYLOAD_TENANT_ERROR = 'Order tenant does not match the request tenant.';

type PayloadTenant =
  | { kind: 'absent' }
  | { kind: 'invalid' }
  | { kind: 'present'; value: string };

/**
 * Tenant identity comes only from the URL path (proxy header) or the
 * deployment bridge. A restaurant_id smuggled into the action payload is never
 * used; it is only checked for disagreement so a caller cannot silently write
 * into another tenant.
 */
function readPayloadTenant(input: OrderInput): PayloadTenant {
  const raw = (input as unknown as Record<string, unknown>).restaurant_id;
  if (raw === undefined || raw === null) return { kind: 'absent' };
  if (typeof raw !== 'string' || raw.trim() === '') return { kind: 'invalid' };
  return { kind: 'present', value: raw.trim() };
}



export type OrderInput = {
  customer_name: string;
  customer_phone: string;
  delivery_address: string;
  items: CartItem[];
  total_amount: number;
  payment_method: 'online' | 'cod';
  lat: number;
  lng: number;
  idempotency_key?: string;
  whatsapp_opt_in?: boolean;
};

function normalizeOrderItems(
  orderId: string,
  items: CartItem[],
  priceMap: Map<string, number>
): Database['public']['Tables']['order_items']['Insert'][] {
  return items.map((item) => {
    const price = Number(priceMap.get(item.id));
    if (isNaN(price) || price <= 0) {
      throw new Error(`Invalid price for item ${item.name}: ${price}`);
    }
    const hasValidUUID = isValidUUID(item.id);
    return {
      order_id: orderId,
      menu_item_id: hasValidUUID ? item.id : null,
      price_at_order: price,
      quantity: item.quantity,
    };
  });
}

type OrderValidationResult = { ok: false; error: string } | { ok: true };

function validateOrderInput(input: OrderInput): OrderValidationResult {
  if (!input.customer_name || input.customer_name.trim().length < 2) {
    logger.warn('[orderValidation] FAILURE: Name must be at least 2 characters.');
    return { ok: false, error: 'Name must be at least 2 characters.' };
  }
  if (!input.customer_phone || !isValidPhone(input.customer_phone)) {
    logger.warn('[orderValidation] FAILURE: Invalid phone number');
    return { ok: false, error: 'Invalid phone number. Must be a 10-digit number.' };
  }
  if (!isValidDeliveryAddress(input.delivery_address)) {
    logger.warn('[orderValidation] FAILURE: Invalid delivery address');
    return { ok: false, error: DELIVERY_ADDRESS_ERROR };
  }
  if (!input.items || input.items.length === 0) {
    logger.warn('[orderValidation] FAILURE: Invalid menu items');
    return { ok: false, error: 'Invalid menu items' };
  }
  for (const item of input.items) {
    if (!isValidQuantity(item.quantity)) {
      logger.warn(`[orderValidation] FAILURE: Invalid quantity for item ${item.id}: ${item.quantity}`);
      return { ok: false, error: 'Invalid quantity' };
    }
  }
  return { ok: true };
}

type OrderOfferFilter = { id: string; type: 'discount_percent' | 'free_delivery'; config: { percent?: number; max_amount?: number; threshold?: number } };

type ComputedOrderPricing =
  | { ok: false; error: string }
  | {
      ok: true;
      serverTotal: number;
      deliveryFee: number;
      riderTripPayout: TripPayoutBreakdown;
      distanceKm: number;
      durationSeconds: number;
      routePolyline: string | null;
      discountAmount: number;
      appliedOffers: ReturnType<typeof applyOffers>['appliedOffers'];
      priceMap: Map<string, number>;
      nameMap: Map<string, string>;
      taxAmount: number;
      taxRate: number;
      taxEnabled: boolean;
    };

async function computeOrderPricing(
  input: OrderInput,
  restaurantId: string,
  allowDeploymentFallback: boolean,
  placedAt: Date = new Date()
): Promise<ComputedOrderPricing> {
  // Fetch actual menu item prices from DB to prevent client-side price tampering
  const menuItemIds = input.items.map(item => item.id);
  const tenant = tenantDb(restaurantId);

  // The legacy singleton restaurant_settings row belongs to the deployment
  // tenant only, and only an apex request may use it. A slug-routed checkout
  // always reads restaurant_settings_v2 for that tenant — the deployment
  // bridge is never consulted on the path-tenant route.
  const legacySettingsPromise = allowDeploymentFallback
    ? supabaseAdmin
        .from('restaurant_settings')
        .select('min_order_amount, open_time, close_time')
        .eq('id', 1)
        .single()
    : Promise.resolve({ data: null, error: null });

  // One round trip instead of five: these reads are independent (validation
  // order below is unchanged) so they are fetched concurrently.
  // Menu, offers, tenant settings and tax are scoped to the order tenant.
  // Delivery-fee slab VALUES stay deployment-global in S1.
  const [menuRes, offersRes, settingsRes, legacySettingsRes, appSettingsRes, profileRes] =
    await Promise.all([
      // Availability and the active flag are filtered in JS after the tenant
      // predicate: the tenant filter is the security boundary, and this keeps
      // the read to one round trip per table.
      tenant.select('menu_items', 'id, price, name, is_available').in('id', menuItemIds),
      tenant.select('offers', '*'),
      tenant
        .select(
          'restaurant_settings_v2',
          'min_order_amount, open_time, close_time, delivery_enabled, max_delivery_radius, delivery_rate_per_km, rider_base_rate_per_km, return_pay_enabled, return_pay_per_km, peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount'
        )
        .maybeSingle(),
      legacySettingsPromise,
      supabaseAdmin
        .from('app_settings')
        .select('delivery_enabled, max_delivery_radius')
        .eq('id', 'global')
        .single(),
      tenant.select('restaurant_profile', 'tax_enabled, gst_rate').maybeSingle(),
    ]);

  const { data: profileData, error: profileError } = profileRes;
  if (profileError) {
    logger.error('[computeOrderPricing] restaurant_profile read error:', profileError);
    return { ok: false, error: 'Failed to read tax configuration' };
  }
  if (settingsRes.error) {
    logger.error('[computeOrderPricing] restaurant_settings_v2 read error:', settingsRes.error);
    return { ok: false, error: 'Failed to read delivery configuration' };
  }
  const profile = profileData as { tax_enabled?: boolean | null; gst_rate?: number | string | null } | null;

  const taxEnabled = profile?.tax_enabled === true;
  const gstRate = taxEnabled ? (Number(profile?.gst_rate) > 0 ? Number(profile?.gst_rate) : 5) : 0;

  const { data: menuData, error: menuError } = menuRes;
  const menuItems = (menuData as Array<{
    id: string;
    price: number;
    name: string;
    is_available?: boolean | null;
  }> | null)?.filter((item) => item.is_available !== false) ?? null;

  if (menuError || !menuItems || menuItems.length !== menuItemIds.length) {
    const availableIds = new Set((menuItems || []).map(m => m.id));
    const unavailableNames = [
      ...new Set(
        input.items
          .filter(item => !availableIds.has(item.id))
          .map(item => item.name || item.id)
      ),
    ];
    const detail = unavailableNames.length > 0 ? `: ${unavailableNames.join(', ')}` : '';
    logger.warn(`[createOrder] FAILURE: Invalid menu items or price fetch failed${detail}`);
    return { ok: false, error: `Invalid menu items${detail}` };
  }

  // Build price and name lookup
  const priceMap = new Map<string, number>(menuItems.map(m => [m.id, m.price]));
  const nameMap = new Map<string, string>(menuItems.map(m => [m.id, m.name]));

  // Recalculate total server-side
  let serverTotal = 0;
  for (const item of input.items) {
    const dbPrice = priceMap.get(item.id);
    if (dbPrice == null) {
      return { ok: false, error: `Item ${item.id} not found in menu` };
    }
    serverTotal += Number(dbPrice) * item.quantity;
  }

  logger.log(`[createOrder] Price validation: client total=${input.total_amount}, server total=${serverTotal}`);

  // A cart made only of zero-priced lines can never be a valid order. Reject
  // here (before offers) so it fails as a business error, not an uncaught
  // normalizeOrderItems throw / zero-total confirmed order.
  if (!(serverTotal > 0)) {
    logger.warn('[createOrder] FAILURE: Order subtotal must be greater than zero');
    return { ok: false, error: 'Order total must be greater than zero' };
  }

  // Filter active offers by time window
  const activeOffers = offersRes.data as Array<{
    id: string;
    type: string;
    config: unknown;
    active?: boolean;
    start_time: string | null;
    end_time: string | null;
  }> | null;

  const now = new Date();
  const validOffers: OrderOfferFilter[] = (activeOffers || []).filter(offer => {
    if (offer.active === false) return false;
    if (offer.start_time && now < new Date(offer.start_time)) return false;
    if (offer.end_time && now > new Date(offer.end_time)) return false;
    return true;
  }).filter((offer) => offer.type !== 'free_delivery')
    .map(o => ({ id: o.id, type: o.type as 'discount_percent' | 'free_delivery', config: o.config as { percent?: number; max_amount?: number; threshold?: number } }));

  // Operating hours and minimum order come from the order tenant's settings.
  // The deployment-only legacy singleton is a fallback for deployments that
  // predate restaurant_settings_v2; another tenant never inherits it.
  const tenantSettings = (settingsRes.data ?? legacySettingsRes.data) as {
    min_order_amount?: number | string | null;
    open_time?: string | null;
    close_time?: string | null;
    delivery_enabled?: boolean | null;
    max_delivery_radius?: number | string | null;
    delivery_rate_per_km?: number | string | null;
    rider_base_rate_per_km?: number | string | null;
    return_pay_enabled?: boolean | null;
    return_pay_per_km?: number | string | null;
    peak_pay_enabled?: boolean | null;
    peak_pay_start?: string | null;
    peak_pay_end?: string | null;
    peak_pay_amount?: number | string | null;
  } | null;

  if (tenantSettings) {
    if (!isWithinOperatingHours(tenantSettings.open_time, tenantSettings.close_time)) {
      return { ok: false, error: 'Restaurant is currently closed. Please check operating hours.' };
    }

    const minOrder = Number(tenantSettings.min_order_amount ?? 0);
    if (minOrder > 0 && serverTotal < minOrder) {
      return { ok: false, error: `Minimum order amount is ₹${minOrder}` };
    }
  }

  // Delivery availability: the global app_settings switch remains a
  // deployment-wide kill switch; the tenant's own v2 setting can also pause.
  const { data: appSettings } = appSettingsRes;
  // S2-02: the rate is the order tenant's own setting, never the deployment
  // singleton. `tenantSettings` already falls back to the legacy row only for
  // the deployment bridge; another tenant never inherits it.
  const feeConfig = deliveryFeeConfigFromRow(
    tenantSettings as Record<string, unknown> | null,
  );
  const payoutConfig = payoutConfigFromRow(
    tenantSettings as Record<string, unknown> | null,
  );

  if (appSettings && appSettings.delivery_enabled === false) {
    logger.warn('[createOrder] FAILURE: Delivery is disabled in app_settings');
    return { ok: false, error: 'Delivery is currently disabled. Please check back later.' };
  }
  if (tenantSettings && tenantSettings.delivery_enabled === false) {
    logger.warn(`[createOrder] FAILURE: Delivery is disabled for tenant ${restaurantId}`);
    return { ok: false, error: 'Delivery is currently disabled. Please check back later.' };
  }

  // Compute route and delivery fee server-side
  if (!isValidLatLng(input.lat, input.lng)) {
    return { ok: false, error: 'Delivery coordinates are required and must be valid coordinates' };
  }

  let restoCoords: { lat: number; lng: number };
  try {
    restoCoords = await getRestoCoordinatesFromDb(restaurantId, allowDeploymentFallback);
  } catch {
    return { ok: false, error: 'Restaurant location not configured. Contact support.' };
  }
  const legKey = legRouteKey(restoCoords, { lat: input.lat, lng: input.lng });
  const routeData = await fetchLegRouteCached(legKey, () =>
    getGoogleMapsRouteData(restoCoords.lat, restoCoords.lng, input.lat, input.lng)
  );
  if (!routeData) {
    logger.warn('[createOrder] FAILURE: Could not calculate delivery route. Google Maps unavailable.');
    return { ok: false, error: 'Unable to calculate delivery route. Please try again.' };
  }
  let distanceKm = routeData.distanceKm;
  let durationSeconds = routeData.durationSeconds;
  let routePolyline = routeData.polyline ?? null;

  // VC-5.1: the proximity override returns 0.01 km for any pin dropped on the
  // restaurant, yielding the cheapest slab. A spoofed pin with a far typed
  // address would therefore underpay. When the pin is suspiciously cheap the
  // fee is recomputed from the address itself (Routes API geocodes it
  // server-side); if the real address route is materially longer, the order is
  // priced from the verified address, not the pin.
  if (distanceKm <= PROXIMITY_PIN_KM) {
    const verified = await getGoogleMapsRouteDataForAddress(input.delivery_address);
    if (!verified) {
      logger.warn('[createOrder] FAILURE: Could not verify delivery address for a restaurant-proximity pin');
      return { ok: false, error: 'Unable to verify the delivery address. Please re-select your location on the map.' };
    }
    if (verified.distanceKm - distanceKm > ADDRESS_MISMATCH_KM) {
      logger.warn('[createOrder] VC-5.1 pin/address mismatch: pricing from verified address', {
        pinDistanceKm: distanceKm,
        addressDistanceKm: verified.distanceKm,
      });
      distanceKm = verified.distanceKm;
      durationSeconds = verified.durationSeconds;
      routePolyline = verified.polyline ?? null;
    }
  }

  let deliveryFee = calculateDeliveryFee(distanceKm, feeConfig);
  const riderTripPayout = calculateTripPayout(distanceKm, payoutConfig, { placedAt });

  // Enforce max delivery radius: the tenant's v2 radius wins; the global row is
  // the deployment-tenant fallback for pre-v2 deployments.
  const maxRadius =
    tenantSettings?.max_delivery_radius ?? appSettings?.max_delivery_radius ?? null;
  if (maxRadius && distanceKm > Number(maxRadius)) {
    logger.warn(`[createOrder] FAILURE: Distance ${distanceKm}km exceeds max radius ${maxRadius}km`);
    return { ok: false, error: 'Delivery address is outside our service area.' };
  }

  // Apply offers using shared logic
  const offerResult = applyOffers(serverTotal, deliveryFee, validOffers);
  const discountAmount = offerResult.discountAmount;
  deliveryFee = offerResult.finalDeliveryFee;

  const bill = computeBillMath({
    itemsSubtotal: serverTotal,
    discountAmount,
    deliveryFee,
    taxEnabled,
    gstRate,
  });

  const finalTotal = fromPaise(toPaise(bill.total));

  return {
    ok: true,
    serverTotal: finalTotal,
    deliveryFee,
    riderTripPayout,
    distanceKm,
    durationSeconds,
    routePolyline,
    discountAmount,
    appliedOffers: offerResult.appliedOffers,
    priceMap,
    nameMap,
    taxAmount: bill.taxTotal,
    taxRate: taxEnabled ? gstRate : 0,
    taxEnabled,
  };
}

export type QuoteResult =
  | {
      success: true;
      data: {
        total_amount: number;
        delivery_fee: number;
        distance_km: number;
        discount_amount: number;
        tax_amount?: number;
        tax_rate?: number;
      };
    }
  | { success: false; error: string };

/**
 * Price-only preview for the checkout modal: same validation + pricing
 * pipeline as createOrder, but NO idempotency read and NO DB write. It does
 * enforce a per-network budget because every quote can trigger a billable
 * Google Maps route lookup.
 */
export async function quoteOrder(input: OrderInput): Promise<QuoteResult> {
  const validation = validateOrderInput(input);
  if (!validation.ok) return { success: false, error: validation.error };

  let clientIp = 'untrusted';
  try {
    clientIp = getClientIp(await headers());
  } catch {
    // No request scope (e.g. internal call) — fall back to the shared bucket.
  }
  const ipLimit = rateLimit(`quote_order_ip_${clientIp}`, 10);
  if (!ipLimit.allowed) {
    return { success: false, error: 'Too many price checks from this network. Please try again in 1 minute.' };
  }

  let restaurantId: string | null = null;
  let allowDeploymentFallback = false;
  try {
    const tenantContext = await resolveOrderTenant();
    restaurantId = tenantContext?.tenantId ?? null;
    allowDeploymentFallback = tenantContext?.source === 'bridge';
  } catch (err) {
    if (err instanceof TenantResolutionError || err instanceof PaymentTenantError) {
      return { success: false, error: err.message };
    }
    restaurantId = null;
  }
  if (!restaurantId) {
    return { success: false, error: NO_TENANT_ERROR };
  }

  try {
    const pricing = await computeOrderPricing(input, restaurantId, allowDeploymentFallback, new Date());
    if (!pricing.ok) return { success: false, error: pricing.error };
    return {
      success: true,
      data: {
        total_amount: pricing.serverTotal,
        delivery_fee: pricing.deliveryFee,
        distance_km: pricing.distanceKm,
        discount_amount: pricing.discountAmount,
        tax_amount: pricing.taxAmount,
        tax_rate: pricing.taxRate,
      },
    };
  } catch (err) {
    logger.error('[quoteOrder] Unexpected error:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}


/**
 * Task 2.1: Create Order Intent — DB-First Lock
 * Saves the order in Supabase BEFORE any payment is initialized.
 */
export async function createOrder(input: OrderInput) {
  let restaurantId: string | null = null;
  let allowDeploymentFallback = false;
  try {
    const tenantContext = await resolveOrderTenant();
    restaurantId = tenantContext?.tenantId ?? null;
    allowDeploymentFallback = tenantContext?.source === 'bridge';
  } catch (err) {
    logger.error('[createOrder] tenant resolution failed:', err);
    return {
      success: false,
      error:
        err instanceof PaymentTenantError || err instanceof TenantResolutionError
          ? err.message
          : 'Payment tenant not configured',
    };
  }

  // S1-01: an order must never be created without a server-resolved tenant.
  if (!restaurantId) {
    logger.error('[createOrder] refusal: no tenant resolved for this request');
    return { success: false, error: NO_TENANT_ERROR };
  }

  const payloadTenant = readPayloadTenant(input);
  if (payloadTenant.kind === 'invalid') {
    logger.warn('[createOrder] refusal: malformed restaurant_id in order payload');
    return { success: false, error: 'Invalid restaurant in order payload' };
  }
  if (payloadTenant.kind === 'present' && payloadTenant.value !== restaurantId) {
    logger.warn('[createOrder] refusal: payload tenant does not match request tenant');
    return { success: false, error: PAYLOAD_TENANT_ERROR };
  }

  logger.log(`[createOrder] ENTRY: Starting order, total: ${input.total_amount}`);
  try {
    const validation = validateOrderInput(input);
    if (!validation.ok) {
      return { success: false, error: validation.error };
    }

    const generatedOrderId = randomUUID();
    let deliveryCodeBundle: { code: string; hash: string; encrypted: string };
    try {
      deliveryCodeBundle = buildDeliveryCode(generatedOrderId);
    } catch (err) {
      logger.error('[createOrder] delivery code configuration missing:', err);
      return { success: false, error: 'Server configuration error' };
    }

    // T-006: Server-side idempotency replay check, scoped to this tenant. The
    // same key at another restaurant belongs to that restaurant, not this one.
    if (input.idempotency_key && typeof input.idempotency_key === 'string' && input.idempotency_key.trim() !== '') {
      const { data: existingOrderData } = await tenantDb(restaurantId)
        .select('orders', 'id, customer_name, total_amount')
        .eq('idempotency_key', input.idempotency_key.trim())
        .maybeSingle();
      const existingOrder = existingOrderData as {
        id: string;
        customer_name: string;
        total_amount: number | string;
      } | null;

      if (existingOrder) {
        logger.log(`[createOrder] Idempotent replay detected for key: ${input.idempotency_key}, returning order ${existingOrder.id}`);
        return {
          success: true,
          data: {
            id: existingOrder.id,
            customer_name: existingOrder.customer_name,
            total_amount: Number(existingOrder.total_amount),
          },
        };
      }
    }

    // VC-5.4: phone-only limiting lets one attacker flood orders by rotating
    // burner numbers. Cap the source network too, before any DB/pricing work.
    let clientIp = 'untrusted';
    try {
      clientIp = getClientIp(await headers());
    } catch {
      // No request scope (e.g. internal call) — fall back to the shared bucket.
    }
    const ipLimit = rateLimit(`create_order_ip_${clientIp}`, 10);
    if (!ipLimit.allowed) {
      return { success: false, error: 'Too many order attempts from this network. Please try again in 1 minute.' };
    }

    const limitResult = rateLimit(`create_order_${input.customer_phone}`, 10);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many order attempts. Please try again in 1 minute.' };
    }

    // S3: COD is a per-tenant policy, not a deployment env switch. A missing
    // settings row is a fresh tenant and defaults to enabled. A read failure
    // fails closed so a disabled tenant can never be bypassed by a DB hiccup.
    if (input.payment_method === 'cod') {
      const { data: settings, error: settingsError } = await tenantDb(restaurantId)
        .select('restaurant_settings_v2', 'cod_enabled')
        .maybeSingle();
      if (settingsError) {
        logger.error('[createOrder] COD policy read failed:', settingsError);
        return { success: false, error: COD_DISABLED_ERROR };
      }
      const codEnabled =
        settings == null || (settings as { cod_enabled?: boolean | null }).cod_enabled !== false;
      if (!codEnabled) {
        return { success: false, error: COD_DISABLED_ERROR };
      }

      // Prepaid-only is per tenant and per phone. It never follows the phone
      // to another restaurant.
      const { data: customer, error: customerError } = await tenantDb(restaurantId)
        .select('customers', 'prepaid_only')
        .eq('phone', input.customer_phone)
        .maybeSingle();
      if (customerError) {
        logger.error('[createOrder] prepaid-only read failed:', customerError);
        return { success: false, error: PREPAID_ONLY_ERROR };
      }
      if ((customer as { prepaid_only?: boolean | null } | null)?.prepaid_only) {
        return { success: false, error: PREPAID_ONLY_ERROR };
      }
    }

    const pricing = await computeOrderPricing(input, restaurantId, allowDeploymentFallback, new Date());
    if (!pricing.ok) {
      return { success: false, error: pricing.error };
    }

    // Money invariant: no order may be confirmed with a non-collectable total
    // (100% discount + free delivery, or zero-priced items).
    if (!(pricing.serverTotal > 0)) {
      return { success: false, error: 'Order total must be greater than zero' };
    }

    // Sanitize user-supplied strings
    const sanitizedName = sanitizeString(input.customer_name);
    const sanitizedAddress = sanitizeString(input.delivery_address);

    // F18: normalizeOrderItems validates + prices every line against the DB
    // priceMap (same rows that feed order_items and the SQL total guard).
    // Reuse it for the display snapshot so orders.items can never carry a
    // client-tampered price. Names come from the same DB read (menu_items.name
    // was selected and all requested ids verified present above), never from
    // input.items — client-supplied names were the last spoofable field.
    const normalized = normalizeOrderItems('00000000-0000-0000-0000-000000000000', input.items, pricing.priceMap);
    const nameMap = pricing.nameMap;
    const normalizedItems = normalized.map((row, index) => ({
      id: input.items[index].id,
      name: nameMap.get(input.items[index].id) ?? '',
      price: row.price_at_order,
      quantity: row.quantity,
    }));

    // Strict boolean coercion for WhatsApp updates consent
    const whatsappOptIn = input.whatsapp_opt_in === true;

    // 1. Prepare atomic insert data
    const orderData = {
      id: generatedOrderId,
      customer_name: sanitizedName,
      customer_phone: input.customer_phone,
      delivery_address: sanitizedAddress,
      items: normalizedItems,
      total_amount: pricing.serverTotal,
      tax_amount: pricing.taxAmount,
      tax_rate: pricing.taxRate,
      payment_method: input.payment_method || 'online',
      payment_status: 'pending',
      order_status: input.payment_method === 'cod' ? 'confirmed' : 'created',
      lat: input.lat,
      lng: input.lng,
      distance_km: pricing.distanceKm,
      duration_seconds: pricing.durationSeconds,
      discount_amount: pricing.discountAmount,
      delivery_fee: pricing.deliveryFee,
      rider_earning: pricing.riderTripPayout.total,
      rider_base_pay: pricing.riderTripPayout.basePay,
      rider_return_pay: pricing.riderTripPayout.returnPay,
      rider_peak_pay: pricing.riderTripPayout.peakPay,
      applied_offers: pricing.appliedOffers.length > 0 ? pricing.appliedOffers : null,
      idempotency_key: input.idempotency_key?.trim() || null,
      delivery_code_required: true,
      delivery_code_hash: deliveryCodeBundle.hash,
      delivery_code_encrypted: deliveryCodeBundle.encrypted,
      whatsapp_opt_in: whatsappOptIn,
    };

    const orderItemsData = normalized.map(item => ({
      menu_item_id: item.menu_item_id,
      price_at_order: item.price_at_order,
      quantity: item.quantity
    }));

    logger.log('[createOrder] DB: Attempting atomic transaction insert via RPC...');
    // tenantDb injects p_restaurant_id from the resolved tenant; the order
    // payload never carries a tenant anymore.
    const { data: orderId, error: rpcError } = await tenantDb(restaurantId).rpc(
      'create_order_with_items',
      {
        p_order: orderData,
        p_items: orderItemsData,
      }
    );

    if (rpcError || !orderId) {
      logger.error('[createOrder] Supabase RPC transaction error:', rpcError);
      return { success: false, error: rpcError?.message || 'Failed to save order' };
    }

    logger.log(`[createOrder] SUCCESS: Order created atomically in DB with ID: ${orderId}`);

    // Persist the checkout-computed road route with the order so trip start
    // (ensureOrderRoutePolyline) early-returns instead of paying for a second
    // Compute Routes call. Best-effort enrichment: if this write fails the
    // dispatch-time fallback fetch still runs, so never fail the order for it.
    // route_fetched_at intentionally stays NULL — it marks trip-start fetches.
    if (pricing.routePolyline) {
      const { error: routeError } = await tenantDb(restaurantId)
        .update('orders', { route_polyline: pricing.routePolyline })
        .eq('id', orderId);
      if (routeError) {
        logger.warn('[createOrder] route_polyline store failed (non-fatal):', routeError.message);
      }
    }

    const cookieStore = await cookies();
    // VC-2.5: a customer_session is an order capability, not proof of phone
    // ownership. Only a session that was already proven for this exact phone
    // may carry the phone forward; everything else stays a guest session
    // (phone: '') scoped to the order ids this browser placed.
    const existing = await verifyCustomerSession();
    const existingSession = existing.success ? existing.session : undefined;
    const sameVerifiedCustomer =
      existingSession?.phoneVerified === true &&
      existingSession.phone === input.customer_phone;
    const existingOrderIds = existingSession &&
      (sameVerifiedCustomer || existingSession.phone === '')
      ? (existingSession.orderIds ?? [])
      : [];
    const orderIds = [...new Set([...existingOrderIds, orderId as string])].slice(-50);

    const token = await signCustomerSession(
      sameVerifiedCustomer ? input.customer_phone : '',
      orderIds,
      sameVerifiedCustomer,
      undefined,
      restaurantId
    );
    cookieStore.set('customer_session', token, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7, // 7 days
      path: '/',
    });

    await kickWhatsAppOutboxSafe(restaurantId);
    return { 
      success: true, 
      data: {
        id: orderId,
        customer_name: input.customer_name,
        total_amount: Number(pricing.serverTotal)
      } 
    };
  } catch (err) {
    logger.error('[createOrder] CRITICAL Unexpected error:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

/**
 * Task 2.2: Generate Razorpay Order
 * Context7: instance.orders.create({ amount, currency, receipt, notes })
 * Idempotency Guard: If razorpay_order_id already exists, return it — prevents double-charges on re-render.
 */
export async function generateRazorpayOrder(orderId: string) {
  logger.log(`[generateRazorpayOrder] ENTRY: Generating RP order for order ${orderId}`);
  try {
    const customerSession = await verifyCustomerSession();
    if (!customerSession.success || !customerSession.session) {
      return { success: false, error: 'Unauthorized' };
    }
    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select()
      .eq('id', orderId)
      .single();

    if (fetchError || !order) {
      logger.warn(`[generateRazorpayOrder] FAILURE: Order ${orderId} not found`);
      return { success: false, error: 'Order not found' };
    }

    if (order.payment_status === 'paid') {
      logger.warn(`[generateRazorpayOrder] FAILURE: Order ${orderId} already paid`);
      return { success: false, error: 'Order already paid' };
    }
    if (order.order_status === 'cancelled') {
      logger.warn(`[generateRazorpayOrder] FAILURE: Order ${orderId} is cancelled`);
      return { success: false, error: 'This order has been cancelled' };
    }

    const ownsOrder = customerSessionAllowsOrder(
      customerSession.session,
      orderId,
      order.customer_phone
    );
    if (!ownsOrder) {
      return { success: false, error: 'Unauthorized' };
    }

    const tenantId: string | null = order.restaurant_id ?? null;

    let keyId = '';
    let rzpClient: Awaited<ReturnType<typeof import('@/lib/razorpay')['getRazorpayClient']>>;
    try {
      ({ keyId } = await resolveRazorpayCredentials(tenantId));
      const { getRazorpayClient } = await import('@/lib/razorpay');
      rzpClient = await getRazorpayClient(tenantId);
    } catch (err) {
      if (err instanceof PaymentTenantError) {
        logger.error('[generateRazorpayOrder] tenant resolution failed:', err);
        return { success: false, error: err.message };
      }
      throw err;
    }

    if (keyId.startsWith('rzp_test_')) {
      logger.warn(
        '[generateRazorpayOrder] WARNING: Using RAZORPAY TEST KEY. Real UPI apps will not work for scanning.'
      );
    }

    // Idempotency Guard: If we already created a Razorpay order for this DB order, reuse it.
    // BUG-032: Razorpay holds the authoritative amount. If an admin edits
    // total_amount after RP creation, returning the recomputed DB amount would
    // let the customer pay a different sum than the RP order expects.
    if (order.razorpay_order_id) {
      logger.log(`[generateRazorpayOrder] IDEMPOTENCY: Reusing existing RP ID ${order.razorpay_order_id} for order ${orderId}`);
      try {
        const rzpOrder = await rzpClient.orders.fetch(order.razorpay_order_id);
        const heldAmount = Number(rzpOrder.amount);
        if (!Number.isFinite(heldAmount)) {
          logger.error(`[generateRazorpayOrder] RP FETCH GARBAGE: non-numeric amount for ${order.razorpay_order_id}`);
          return { success: false, error: 'Failed to generate payment link' };
        }
        return {
          success: true,
          razorpayOrderId: order.razorpay_order_id,
          amount: heldAmount,
          currency: 'INR',
          keyId,
        };
      } catch (rzpErr) {
        logger.error(`[generateRazorpayOrder] RP FETCH FAILURE: Could not fetch held amount for ${order.razorpay_order_id}:`, rzpErr);
        return { success: false, error: 'Failed to generate payment link' };
      }
    }

    // Amount in paise (Context7: amount is in smallest currency unit)
    const amountInPaise = toPaise(order.total_amount);
    logger.log(`[generateRazorpayOrder] RP: Creating new RP order for ${amountInPaise} paise...`);

    const rzpOrder = await rzpClient.orders.create({
      amount: amountInPaise,
      currency: 'INR',
      receipt: `receipt_${order.id.slice(0, 20)}`, // receipt max 40 chars
      notes: {
        order_id: order.id,
        customer_phone: order.customer_phone,
      },
    });

    logger.log(`[generateRazorpayOrder] RP: Received RP Order ID ${rzpOrder.id}`);

    // BUG-038: atomically claim the empty slot. Concurrent callers can both
    // reach this point; only the UPDATE matching WHERE razorpay_order_id IS NULL
    // wins. The loser re-reads and reuses the winner's order id — never
    // overwrites it (which would orphan a Razorpay order that may hold money).
    const { data: claimed, error: updateError } = await supabaseAdmin
      .from('orders')
      .update({ razorpay_order_id: rzpOrder.id })
      .eq('id', order.id)
      .is('razorpay_order_id', null)
      .select('razorpay_order_id')
      .single();

    if (updateError || !claimed) {
      const { data: fresh } = await supabaseAdmin
        .from('orders')
        .select('razorpay_order_id')
        .eq('id', order.id)
        .single();

      if (fresh?.razorpay_order_id) {
        logger.warn(`[generateRazorpayOrder] RACE: reusing concurrent RP ID ${fresh.razorpay_order_id} for order ${orderId}`);
        try {
          const rzpExisting = await rzpClient.orders.fetch(fresh.razorpay_order_id);
          const heldAmount = Number(rzpExisting.amount);
          if (Number.isFinite(heldAmount)) {
            return {
              success: true,
              razorpayOrderId: fresh.razorpay_order_id,
              amount: heldAmount,
              currency: 'INR',
              keyId,
            };
          }
        } catch (rzpErr) {
          logger.error(`[generateRazorpayOrder] RP FETCH FAILURE after race for ${fresh.razorpay_order_id}:`, rzpErr);
        }
        return { success: false, error: 'Failed to generate payment link' };
      }

      logger.error('[generateRazorpayOrder] DB FAILURE: Failed to trace RP Order ID to DB:', updateError);
      return { success: false, error: 'Failed to generate payment link' };
    }

    logger.log(`[generateRazorpayOrder] DB SUCCESS: Traced RP ID ${rzpOrder.id} to Order ${order.id}`);

    return {
      success: true,
      razorpayOrderId: rzpOrder.id,
      amount: amountInPaise,
      currency: 'INR',
      keyId,
    };
  } catch (err) {
    if (err instanceof PaymentTenantError) {
      logger.error('[generateRazorpayOrder] tenant/credentials error:', err);
      return { success: false, error: err.message };
    }
    logger.error('[generateRazorpayOrder] CRITICAL ERROR:', err);
    return { success: false, error: 'Failed to generate payment link' };
  }
}

/**
 * Task 2.3: Verify Payment Signature — Primary Hook
 * Context7: validatePaymentVerification({ order_id, payment_id }, signature, secret)
 * Uses SDK utility instead of manual HMAC for correctness.
 */
export async function verifyPaymentSignature(response: RazorpayPaymentCallback): Promise<VerifyPaymentResult> {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = response;

    // This is a customer-facing mutation, not an anonymous public oracle.
    // Require a customer session and throttle repeated probes so payment/order
    // state cannot be enumerated across other customers' orders.
    const customerSession = await verifyCustomerSession();
    if (!customerSession.success || !customerSession.session) {
      return { success: false, error: 'Unauthorized' };
    }

    const limit = rateLimit(
      `verify_payment_${customerSession.session.phone || customerSession.session.orderIds[0] || 'guest'}`,
      10
    );
    if (!limit.allowed) {
      return { success: false, error: 'Too many payment verification attempts. Please try again later.' };
    }

    logger.log(`[verifyPaymentSignature] Starting verification for payment_id: ${razorpay_payment_id}, order_id: ${razorpay_order_id}`);

    logger.log(`[verifyPaymentSignature] Looking up order in DB by razorpay_order_id: ${razorpay_order_id}`);

    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('id, payment_status, order_status, cancelled_by, total_amount, restaurant_id, customer_phone, razorpay_payment_id')
      .eq('razorpay_order_id', razorpay_order_id)
      .single();

    if (fetchError || !order) {
      logger.error(`[verifyPaymentSignature] FAILURE: Order trace failed for RP order: ${razorpay_order_id}. Error: ${fetchError?.message || 'Not found'}`);
      return { success: false, error: 'Order trace failed' };
    }

    // Session must own this order: the order id was issued to this session by
    // createOrder. A phone comparison is only meaningful when the session's
    // phone was actually proven (VC-2.5).
    const ownsOrder = customerSessionAllowsOrder(
      customerSession.session,
      order.id,
      order.customer_phone
    );
    if (!ownsOrder) {
      logger.warn(`[verifyPaymentSignature] Unauthorized attempt for order ${order.id} by ${customerSession.session.phone}`);
      return { success: false, error: 'Unauthorized' };
    }

    logger.log(`[verifyPaymentSignature] Found order: ${order.id}, current payment_status: ${order.payment_status}`);

    const { keySecret } = await resolveRazorpayCredentials(order.restaurant_id ?? null);

    // Standard Razorpay Payment Verification (Context7: validatePaymentVerification)
    const isValid = validatePaymentVerification(
      { order_id: razorpay_order_id, payment_id: razorpay_payment_id },
      razorpay_signature,
      keySecret
    );

    if (!isValid) {
      logger.warn(`[verifyPaymentSignature] FAILURE: Invalid signature for order: ${razorpay_order_id}. Signature mismatch reported by SDK.`);
      return { success: false, error: 'Signature verification failed.' };
    }
    logger.log(`[verifyPaymentSignature] SUCCESS: SDK verified signature for: ${razorpay_payment_id}`);

    if (order.payment_status === 'paid') {
      logger.log(`[verifyPaymentSignature] Order ${order.id} already paid — idempotent response.`);
      return { success: true, message: 'Already processed', data: { outcome: 'paid' } };
    }

    // HUNT-012: a valid signature proves the callback came from Razorpay, not
    // that money was captured for the right amount. Fetch the provider payment
    // and verify captured status + exact amount before marking anything paid.
    try {
      const { getRazorpayClient } = await import('@/lib/razorpay');
      const rzpClient = await getRazorpayClient(order.restaurant_id ?? null);
      const { verifyProviderCapture } = await import('@/lib/paymentVerify');
      const capture = await verifyProviderCapture(
        rzpClient,
        razorpay_payment_id,
        toPaise(order.total_amount),
      );
      if (!capture.ok) {
        logger.warn(`[verifyPaymentSignature] Provider capture check failed for order ${order.id}: ${capture.error}`);
        return { success: false, error: 'Payment capture could not be confirmed with the provider.' };
      }
    } catch (err) {
      logger.error(`[verifyPaymentSignature] Provider check unavailable for order ${order.id}:`, err);
      return { success: false, error: 'Payment capture could not be confirmed with the provider.' };
    }

    // Auto-cancel race: cron cancelled the order while the customer was still
    // paying. Revive it so the paid order reaches the owner; if revival is
    // refused (owner already refunded/processed), flag for manual refund.
    if (order.order_status === 'cancelled' && order.cancelled_by === 'auto') {
      logger.warn(`[verifyPaymentSignature] Order ${order.id} was auto-cancelled before payment landed — reviving.`);

      const { data: revived, error: reviveError } = await supabaseAdmin
        .from('orders')
        .update({
          payment_status: 'paid',
          order_status: 'confirmed',
          razorpay_payment_id,
          cancelled_by: null,
          cancel_reason: null,
        })
        .eq('id', order.id)
        .eq('cancelled_by', 'auto')
        .in('payment_status', ['failed', 'pending', 'requires_refund'])
        .select()
        .single();

      if (reviveError) {
        logger.error(`[verifyPaymentSignature] Revive failed for auto-cancelled order ${order.id}:`, reviveError);
      }

      if (revived) {
        logger.log(`[verifyPaymentSignature] Order ${order.id} revived as confirmed after auto-cancel.`);
        return { success: true, message: 'Revived after auto-cancel', data: { outcome: 'paid' } };
      }

      const { error: refundError } = await supabaseAdmin
        .from('orders')
        .update({ payment_status: 'requires_refund', razorpay_payment_id })
        .eq('id', order.id)
        .eq('order_status', 'cancelled')
        .in('payment_status', ['failed', 'pending']);

      if (refundError) {
        logger.error(`[verifyPaymentSignature] Failed to flag requires_refund for order ${order.id}:`, refundError);
      } else {
        logger.warn(`[verifyPaymentSignature] Payment captured for cancelled order ${order.id} — flagged requires_refund.`);
      }
      return {
        success: true,
        message: 'Cancelled order — flagged requires_refund',
        data: { outcome: 'refund_pending' },
      };
    }

    // The client callback can also be the first place we learn the payment id
    // for an already-flagged cancellation. Persist it so the sweep can refund.
    if (
      (order.payment_status === 'requires_refund' || order.payment_status === 'refund_processing') &&
      !order.razorpay_payment_id
    ) {
      const { error: paymentIdError, count: paymentIdCount } = await supabaseAdmin
        .from('orders')
        .update({ razorpay_payment_id }, { count: 'exact' })
        .eq('id', order.id)
        // Cover the concurrent requires_refund -> refund_processing claim too.
        .in('payment_status', ['requires_refund', 'refund_processing'])
        .is('razorpay_payment_id', null);

      if (paymentIdError) {
        logger.error(`[verifyPaymentSignature] Failed to persist payment id for order ${order.id}:`, paymentIdError);
        return { success: false, error: 'Failed to record payment reference' };
      }
      if (paymentIdCount === 0) {
        logger.warn(`[verifyPaymentSignature] Payment id already stored or order terminal for ${order.id}.`);
      }

      return {
        success: true,
        message: 'Cancelled order — payment reference stored for refund',
        data: { outcome: 'refund_pending' },
      };
    }

    logger.log(`[verifyPaymentSignature] Updating DB to mark order ${order.id} as paid...`);

    // Mark as paid — DB as Source of Truth
    const { data: updatedOrder, error: updateError } = await supabaseAdmin
      .from('orders')
      .update({
        payment_status: 'paid',
        order_status: 'confirmed',
        razorpay_payment_id,
      })
      .eq('id', order.id)
      .in('payment_status', ['pending', 'failed'])
      .neq('order_status', 'cancelled')
      .select()
      .single();

    if (!updatedOrder) {
      // 0 rows matched: either a concurrent verify already paid it, or the
      // auto-cancel cron flipped the row to cancelled in between. Re-read to
      // tell the difference — money was captured, so never drop it silently.
      const { data: fresh } = await supabaseAdmin
        .from('orders')
        .select('id, payment_status, order_status, cancelled_by, razorpay_payment_id')
        .eq('id', order.id)
        .single();

      if (
        fresh &&
        fresh.order_status === 'cancelled' &&
        (fresh.payment_status === 'pending' || fresh.payment_status === 'failed')
      ) {
        logger.warn(`[verifyPaymentSignature] Cron won the race for order ${order.id} — flagging requires_refund.`);
        const { error: raceRefundError } = await supabaseAdmin
          .from('orders')
          .update({ payment_status: 'requires_refund', razorpay_payment_id })
          .eq('id', order.id)
          .eq('order_status', 'cancelled')
          .in('payment_status', ['pending', 'failed']);

        if (raceRefundError) {
          logger.error(`[verifyPaymentSignature] Failed to flag requires_refund after lost race for order ${order.id}:`, raceRefundError);
          return { success: false, error: 'Failed to record refund flag' };
        }
        return {
          success: true,
          message: 'Cancelled order — flagged requires_refund',
          data: { outcome: 'refund_pending' },
        };
      }

      if (
        fresh &&
        (fresh.payment_status === 'requires_refund' || fresh.payment_status === 'refund_processing') &&
        !fresh.razorpay_payment_id
      ) {
        logger.warn(`[verifyPaymentSignature] Cancellation won the race for order ${order.id} — persisting payment id.`);
        const { error: paymentIdError } = await supabaseAdmin
          .from('orders')
          .update({ razorpay_payment_id })
          .eq('id', order.id)
          // The cron may claim requires_refund -> refund_processing between the
          // re-read and this write; match either actionable flag.
          .in('payment_status', ['requires_refund', 'refund_processing'])
          .is('razorpay_payment_id', null);

        if (paymentIdError) {
          logger.error(`[verifyPaymentSignature] Failed to persist payment id after lost race for order ${order.id}:`, paymentIdError);
          return { success: false, error: 'Failed to record payment reference' };
        }

        return {
          success: true,
          message: 'Cancelled order — payment reference stored for refund',
          data: { outcome: 'refund_pending' },
        };
      }

      // Another request already updated this order
      return { success: true, message: 'Already processed' };
    }

    if (updateError) {
      logger.error(`[verifyPaymentSignature] FAILURE: DB update failed for order ${order.id}:`, updateError);
      return { success: false, error: 'Failed to update order status' };
    }

    logger.log(`[verifyPaymentSignature] SUCCESS: Order ${order.id} marked as paid in DB.`);
    await kickWhatsAppOutboxSafe(order.restaurant_id ?? null);
    return { success: true, data: { outcome: 'paid' } };
  } catch (err) {
    if (err instanceof PaymentTenantError) {
      return { success: false, error: err.message };
    }
    logger.error('[verifyPaymentSignature] FAILURE: Unexpected error:', err);
    return { success: false, error: 'Payment verification failed' };
  }
}

/**
 * Customer self-cancel. `resolveCancelStage` decides the stage; stages 0-3 are
 * allowed. The stage-computed amount is stored unconditionally and refunded
 * immediately when money was captured. Late captures are retried by the cron.
 */
export async function cancelOrder(orderId: string, reason?: string) {
  logger.log(`[cancelOrder] ENTRY: Cancelling order ${orderId} with reason: "${reason || 'no reason provided'}"`);
  try {
    const auth = await verifyCustomerSession();
    if (!auth.success || !auth.session) {
      return { success: false, error: 'Not authorized to cancel this order' };
    }

    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, customer_phone, payment_status, payment_method, created_at, accepted_at, rider_id, total_amount, items, delivery_fee, rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay, discount_amount, restaurant_id, distance_km, batch_id, razorpay_payment_id, delivered_at, tax_amount, tax_rate')
      .eq('id', orderId)
      .single();

    if (fetchError || !order) {
      logger.warn(`[cancelOrder] FAILURE: Order ${orderId} not found`);
      return { success: false, error: 'Order not found' };
    }

    if (!customerSessionAllowsOrder(auth.session, orderId, order.customer_phone)) {
      return { success: false, error: 'Not authorized to cancel this order' };
    }

    if (order.order_status === 'cancelled') {
      logger.log(`[cancelOrder] Order ${orderId} is already cancelled.`);
      return { success: true, message: 'Order is already cancelled' };
    }

    if (order.order_status == null) {
      logger.warn(`[cancelOrder] FAILURE: Order ${orderId} has no status — cannot guard cancel.`);
      return { success: false, error: 'Order status unavailable — please refresh and try again.' };
    }

    if (!CUSTOMER_CANCELLABLE_STATUSES.includes(order.order_status)) {
      logger.warn(`[cancelOrder] FAILURE: Order ${orderId} is not cancellable from status ${order.order_status}`);
      return {
        success: false,
        error: 'This order can no longer be cancelled. Please contact the restaurant for help.',
      };
    }

    // F8: guard against cancel-after-delivery when `order_status` is stale.
    // `delivered_at` is set only by the rider delivery-confirmation flow and is
    // never cleared except by a cancel — making it reliable proof of delivery
    // even when the status hasn't been flipped yet.
    if (order.delivered_at) {
      logger.warn(`[cancelOrder] FAILURE: Order ${orderId} already delivered (delivered_at=${order.delivered_at}) — cancel blocked.`);
      return { success: false, error: 'This order has already been delivered and cannot be cancelled.' };
    }

    if (!reason || reason.trim() === '') {
      logger.warn(`[cancelOrder] FAILURE: Cancel reason required for order ${orderId}`);
      return { success: false, error: 'Cancellation reason is required' };
    }

    const finalReason = reason.trim();


    // Resolve the stage first so a stage-0 cancel (no fee, full refund) never
    // needs a restaurant_profile lookup. Stages 1+ read tax config: a
    // percentage policy is charged on food value excluding GST, and inclusive
    // prices carry GST inside the stored subtotal.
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
      if (stage >= 1) {
        const { data: profile } = await supabaseAdmin
          .from('restaurant_profile')
          .select('tax_enabled, gst_rate')
          .eq('restaurant_id', order.restaurant_id ?? '')
          .maybeSingle();
        taxEnabled = Boolean((profile as { tax_enabled?: boolean | null } | null)?.tax_enabled);
        gstRate = Number((profile as { gst_rate?: number | null } | null)?.gst_rate ?? 0);
      }
    }

    const cancellation = computeOrderCancellation({
      orderStatus: order.order_status,
      riderId: order.rider_id ?? null,
      acceptedAt: order.accepted_at ?? null,
      items: (order.items as Array<{ price?: number; quantity?: number }> | null) ?? [],
      discountAmount: Number(order.discount_amount ?? 0),
      deliveryFee: Number(order.delivery_fee ?? 0),
      totalAmount: Number(order.total_amount ?? 0),
      taxEnabled,
      gstRate,
      policy: cancellationPolicy,
      cancelledBy: 'customer',
      stage,
      taxMode,
    });
    // COD captures no money, so neither a fee nor a refund is collectible
    // (ADR-0012 / S1-07). Store 0 for both audit fields so they agree.
    const isCod = order.payment_method === 'cod';
    const refundAmount = isCod ? 0 : cancellation.refundAmount;
    const cancellationFeeAmount = isCod ? 0 : cancellation.cancellationFee;

    logger.log(`[cancelOrder] Updating DB: Marking order ${orderId} as cancelled by customer (stage ${stage}, refund ₹${refundAmount}).`);
    const updatePayload: Record<string, unknown> = {
      order_status: 'cancelled',
      cancelled_by: 'customer',
      cancel_reason: finalReason,
      // HUNT-001: a cancelled order must never retain a delivery timestamp.
      delivered_at: null,
      cancellation_stage: stage,
      // The applied fee is stored for audit/owner reconciliation and is the
      // exact amount the preview showed. Stage 0 and non-customer actors are 0.
      cancellation_fee_amount: cancellationFeeAmount,
      // Store the stage-computed amount even when payment has not landed yet:
      // a late capture must inherit exactly this refund, never fall back to 0.
      cancellation_refund_amount: refundAmount,
    };
    // #148 / #150: stage-3 cancel strips return & peak pay and keeps frozen
    // rider_base_pay (or legacy rider_earning when rider_base_pay is null;
    // falls back to tenant rider config if both are null). Customer stage-2
    // cancel with an assigned rider zeroes earning, return pay, and peak pay.
    if (stage === 3 && order.rider_id) {
      const stripped = stripReturnPayOnCancel({
        rider_base_pay: (order as { rider_base_pay?: number | null }).rider_base_pay,
        rider_earning: (order as { rider_earning?: number | null }).rider_earning,
      });
      Object.assign(updatePayload, stripped);
      if (stripped.rider_earning === undefined && order.distance_km != null) {
        const payoutConfig = await getRiderPayoutConfig(order.restaurant_id);
        const computed = calculateRiderPayout(Number(order.distance_km), payoutConfig);
        if (computed > 0) {
          updatePayload.rider_earning = computed;
        }
      }
    } else if (stage === 2 && order.rider_id) {
      updatePayload.rider_earning = 0;
      updatePayload.rider_return_pay = 0;
      updatePayload.rider_peak_pay = 0;
    }
    // BUG-4/BUG-5: one atomic decision for the money state, folded into the
    // primary write. `requires_refund` only when a refund is actually owed
    // (refundAmount > 0) — a ₹0-entitlement order stays in its current
    // payment state instead of idling for a cron that will compute 0.
    // A captured-but-pending payment (webhook delay) with a known payment id
    // is flagged here too — a separate flip write can fail and strand the
    // captured money (no sweep watches `pending`).
    if (
      refundAmount > 0 &&
      order.payment_method !== 'cod' &&
      (order.payment_status === 'paid' ||
        (order.payment_status === 'pending' && !!order.razorpay_payment_id))
    ) {
      updatePayload.payment_status = 'requires_refund';
    }

    // F6/BUG-1: guard on rider_id too — a rider assigned between our SELECT
    // and this UPDATE would shift the correct stage from 1→2 silently. If the
    // rider_id changed, 0 rows match and we return a concurrency error so the
    // customer retries with the correct stage-2 amount. PostgREST's `is.`
    // filter only accepts null/true/false, so a set rider_id must use `eq`.
    let guarded = supabaseAdmin
      .from('orders')
      .update(updatePayload)
      .eq('id', orderId)
      .eq('order_status', order.order_status);
    guarded =
      order.rider_id == null
        ? guarded.is('rider_id', null)
        : guarded.eq('rider_id', order.rider_id);

    const { data: updatedOrder, error: updateError } = await guarded.select().single();

    if (updateError && updateError.code !== 'PGRST116') {
      logger.error(`[cancelOrder] FAILURE: DB update failed for order ${orderId}:`, updateError);
      return { success: false, error: updateError.message };
    }
    if (updateError || !updatedOrder) {
      logger.warn(`[cancelOrder] FAILURE: Order ${orderId} status changed concurrently — cancel refused.`);
      return { success: false, error: 'Order status changed concurrently — please refresh.' };
    }

    if (order.order_status === 'preparing' || order.order_status === 'ready') {
      void closePickupCode(orderId, 'cancelled', 'customer');
    }

    // S2-10: a pre-dispatch cancellation (stage 2, rider assigned but not
    // dispatched) dissolves the pair. The survivor returns to solo pay/ETA.
    // A stage-3 cancellation changes nothing: the trip is already committed.
    let batchDissolveWarning: string | null = null;
    if (stage === 2 && order.batch_id) {
      if (!order.restaurant_id) {
        batchDissolveWarning =
          'Order cancelled, but the batch could not be dissolved because the order has no restaurant. Contact support.';
      } else {
        const dissolution = await dissolveBatchOnPreDispatchCancel({
          batchId: order.batch_id,
          cancelledOrderId: orderId,
          restaurantId: order.restaurant_id,
        });
        if (!dissolution.success) {
          logger.error(`[cancelOrder] Batch dissolution failed for order ${orderId}:`, dissolution.error);
          batchDissolveWarning =
            'Order cancelled, but the paired batch could not be restored. Contact support to fix the rider pay/ETA.';
        }
      }
    }

    // A payment can be captured between the SELECT above and the guarded UPDATE
    // (webhook race). The guarded update's returned row is authoritative; flag
    // it only when a refund is actually owed (BUG-4).
    let flagFailed = false;
    if (refundAmount > 0 && updatedOrder.payment_status === 'paid') {
      const { error: flagError } = await supabaseAdmin
        .from('orders')
        .update({ payment_status: 'requires_refund' })
        .eq('id', orderId)
        .eq('payment_status', 'paid');
      if (flagError) {
        flagFailed = true;
        logger.error(`[cancelOrder] FAILURE: could not flag requires_refund for order ${orderId}:`, flagError);
      }
    }

    // Part C: a stage-3 cancellation (food already picked up) requires the
    // rider to bring it back. Mirror the admin path.
    const deferRefund = stage === 3 && Boolean(order.rider_id);
    let returnLegFailed = false;
    let returnFailureMessage = '';
    if (deferRefund && order.rider_id) {
      const { error: returnError } = await supabaseAdmin.from('order_returns').insert({
        order_id: orderId,
        rider_id: order.rider_id,
        batch_id: order.batch_id ?? null,
        status: 'pending',
        // ADR-0003/0005: the delivery fee is paid once; a return leg is never
        // paid, so the return carries no extra earning.
        return_leg_earning: 0,
        restaurant_id: order.restaurant_id ?? null,
      });
      if (returnError && returnError.code !== '23505') {
        // F7: flag the failure so refundWarning can surface it to the caller.
        // Money never moves before food is confirmed returned; an insert failure
        // holds the refund for manual return recording or admin refund override.
        logger.error('[cancelOrder] Return record creation failed during stage-3 cancellation:', returnError);
        returnLegFailed = true;
        returnFailureMessage = returnError.message || 'Unknown database error';
      } else {
        const otpRes = await ensureReturnOtp(orderId);
        if (!otpRes.success) logger.warn('[stage3] return OTP not issued:', otpRes.error);
      }
    }

    // Stage 0-2 (and stage-3 owner delivery with no rider) refund immediately;
    // stage-3 with a rider defers payout until the food return is confirmed.
    // Failure keeps the order cancelled + requires_refund so the cron retries.
    // moneyCaptured is derived from the DB-confirmed post-update row (the
    // guarded update's return value), never from the stale in-memory snapshot.
    const moneyCaptured =
      updatedOrder.payment_status === 'paid' ||
      updatedOrder.payment_status === 'requires_refund' ||
      (updatedOrder.payment_status === 'pending' && !!updatedOrder.razorpay_payment_id);

    const warnings: string[] = [];
    if (batchDissolveWarning) warnings.push(batchDissolveWarning);
    if (returnLegFailed) {
      if (order.payment_method !== 'cod' && moneyCaptured && refundAmount > 0) {
        warnings.push(
          `Order cancelled, but the return record failed: ${returnFailureMessage}. The refund is held until the food return is recorded — record it manually or use the admin refund override.`,
        );
      } else {
        warnings.push('Rider return leg could not be created — please contact support to arrange food pickup.');
      }
    }

    if (order.payment_method !== 'cod' && moneyCaptured && refundAmount > 0 && !deferRefund) {
      try {
        const refundRes = await executeRefund(orderId, refundAmount);
        if (!refundRes.success) {
          logger.error(`[cancelOrder] Immediate refund failed for order ${orderId}:`, refundRes.error);
          warnings.push(
            flagFailed
              ? 'Order cancelled but the refund queue could not be updated — please contact support.'
              : `Order cancelled and refund flagged for retry: ${refundRes.error}`,
          );
        }
      } catch (refundErr) {
        // The order is already cancelled; never turn that into a failed request.
        // requires_refund (when it was paid) lets the cron retry with the stored amount.
        logger.error(`[cancelOrder] Immediate refund threw for order ${orderId}:`, refundErr);
        warnings.push(
          flagFailed
            ? 'Order cancelled but the refund queue could not be updated — please contact support.'
            : 'Order cancelled and refund flagged for retry.',
        );
      }
    } else {
      logger.log(
        `[cancelOrder] ${deferRefund ? 'deferred-stage3' : 'no-money'} cancel order=${orderId} stage=${stage} method=${order.payment_method} amount=${refundAmount}`,
      );
    }
    const refundWarning = warnings.length > 0 ? warnings.join(' ') : undefined;

    logger.log(`[cancelOrder] SUCCESS: Order ${orderId} successfully cancelled by customer.`);
    return {
      success: true,
      ...(refundWarning ? { warning: refundWarning } : {}),
      data: {
        id: updatedOrder.id,
        order_status: updatedOrder.order_status,
        cancelled_by: updatedOrder.cancelled_by,
        cancellation_stage: stage,
        cancellation_fee_amount: cancellationFeeAmount,
        cancellation_refund_amount: refundAmount,
      },
    };
  } catch (err) {
    logger.error('[cancelOrder] CRITICAL ERROR:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

/**
 * Feature 2: Customer sends help message on any cancelled order
 * Guard: only allowed if order exists and order_status is 'cancelled'.
 */
export async function sendHelpMessage(orderId: string, message: string) {
  logger.log(`[sendHelpMessage] ENTRY: Sending help message for order ${orderId}: "${message}"`);
  try {
    if (!message || message.trim() === '') {
      return { success: false, error: 'Help message cannot be empty' };
    }
    if (message.length > 500) {
      return { success: false, error: 'Help message too long (max 500 characters).' };
    }

    const auth = await verifyCustomerSession();
    if (!auth.success || !auth.session) {
      return { success: false, error: 'Not authorized to send help for this order' };
    }

    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, customer_phone')
      .eq('id', orderId)
      .single();

    if (fetchError || !order) {
      logger.warn(`[sendHelpMessage] FAILURE: Order ${orderId} not found`);
      return { success: false, error: 'Order not found' };
    }

    if (!customerSessionAllowsOrder(auth.session, orderId, order.customer_phone)) {
      return { success: false, error: 'Not authorized to send help for this order' };
    }

    if (order.order_status !== 'cancelled') {
      logger.warn(`[sendHelpMessage] FAILURE: Cannot send help message for order ${orderId} because status is ${order.order_status}`);
      return { success: false, error: 'Help message can only be sent for cancelled orders.' };
    }

    logger.log(`[sendHelpMessage] Updating DB: Saving customer help message for order ${orderId}.`);
    const { data: updatedOrder, error: updateError } = await supabaseAdmin
      .from('orders')
      .update({
        customer_help_message: message.trim()
      })
      .eq('id', orderId)
      .select()
      .single();

    if (updateError || !updatedOrder) {
      logger.error(`[sendHelpMessage] FAILURE: DB update failed for order ${orderId}:`, updateError);
      return { success: false, error: updateError?.message || 'Failed to save help message' };
    }

    logger.log(`[sendHelpMessage] SUCCESS: Customer help message saved for order ${orderId}.`);
    revalidatePath('/track/order/' + orderId);
    return {
      success: true,
      data: {
        id: updatedOrder.id,
        customer_help_message: updatedOrder.customer_help_message
      }
    };
  } catch (err) {
    logger.error('[sendHelpMessage] CRITICAL ERROR:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}

/**
 * Feature: Owner marks a cancelled order's refund as completed
 * Guard: order must exist and be cancelled
 * Toggle: 'pending' ↔ 'refunded'
 */
export async function updateRefundStatus(orderId: string, status: 'pending' | 'refunded') {
  logger.log(`[updateRefundStatus] ENTRY: Setting refund status for order ${orderId} to: "${status}"`);

  const auth = await verifyAdminSession();
  if (!auth.success) {
    return { success: false, error: auth.error };
  }

  try {
    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, payment_status, payment_method, razorpay_payment_id')
      .eq('id', orderId)
      .single();

    if (fetchError || !order) {
      logger.warn(`[updateRefundStatus] FAILURE: Order ${orderId} not found`);
      return { success: false, error: 'Order not found' };
    }

    if (order.order_status !== 'cancelled') {
      logger.warn(`[updateRefundStatus] FAILURE: Order ${orderId} is not cancelled (status: ${order.order_status})`);
      return { success: false, error: 'Only cancelled orders can have their refund status managed.' };
    }

    if (status === 'refunded') {
      const allowedPaidStates = ['paid', 'requires_refund', 'refund_processing'];
      const hasOnlinePayment = order.payment_method === 'online' || !!order.razorpay_payment_id;

      if (hasOnlinePayment && allowedPaidStates.includes(order.payment_status ?? '')) {
        // Must delegate to initiateRefund to ensure Razorpay provider refund is executed and verified
        const refundRes = await initiateRefund(orderId);
        if (!refundRes.success) {
          logger.error(`[updateRefundStatus] FAILURE: Provider refund failed for order ${orderId}:`, refundRes.error);
          return { success: false, error: refundRes.error || 'Failed to process refund with payment provider' };
        }

        // BUG-A: a submitted refund is not a completed one. executeRefund keeps
        // the row in refund_processing until the provider receipt is
        // 'processed'. Never overwrite that claim with 'refunded' here.
        const { data: fresh } = await supabaseAdmin
          .from('orders')
          .select('payment_status')
          .eq('id', orderId)
          .single();
        if (fresh?.payment_status !== 'refunded') {
          logger.log(
            `[updateRefundStatus] Provider refund for ${orderId} is still pending (${fresh?.payment_status ?? 'unknown'}) — not closing the order.`,
          );
          return {
            success: true,
            data: {
              id: orderId,
              refund_status: 'pending',
              payment_status: fresh?.payment_status ?? null,
            },
          };
        }
      } else if (order.payment_method !== 'cod' && allowedPaidStates.includes(order.payment_status ?? '') && !order.razorpay_payment_id) {
        return { success: false, error: 'Cannot mark refunded: missing payment provider transaction id' };
      }
    }

    let paymentStatusPatch: { payment_status?: string } = {};
    const allowedPaidStates = ['paid', 'requires_refund', 'refund_processing'];
    if (status === 'refunded' && allowedPaidStates.includes(order.payment_status ?? '')) {
      paymentStatusPatch = { payment_status: 'refunded' };
    }
    if (status === 'pending' && (order.payment_status === 'paid' || order.payment_status === 'refunded')) {
      paymentStatusPatch = { payment_status: 'requires_refund' };
    }

    logger.log(`[updateRefundStatus] Updating DB: Setting refund_status to ${status} for order ${orderId}.`);
    const { data: updatedOrder, error: updateError, count: updatedCount } = await supabaseAdmin
      .from('orders')
      .update(
        { refund_status: status, ...paymentStatusPatch },
        { count: 'exact' }
      )
      .eq('id', orderId)
      .eq('order_status', 'cancelled')
      .select()
      .single();

    if ((updateError || !updatedOrder) && (updatedCount ?? 0) === 0) {
      logger.error(`[updateRefundStatus] FAILURE: DB update failed for order ${orderId}:`, updateError);
      return { success: false, error: updateError?.message || 'Failed to update refund status' };
    }
    if (!updatedOrder) {
      logger.error(`[updateRefundStatus] FAILURE: DB update failed for order ${orderId}:`, updateError);
      return { success: false, error: updateError?.message || 'Failed to update refund status' };
    }

    logger.log(`[updateRefundStatus] SUCCESS: Refund status updated for order ${orderId} to ${status}.`);
    return {
      success: true,
      data: {
        id: updatedOrder.id,
        refund_status: updatedOrder.refund_status,
        payment_status: (updatedOrder as { payment_status?: string }).payment_status
      }
    };
  } catch (err) {
    logger.error('[updateRefundStatus] CRITICAL ERROR:', err);
    return { success: false, error: 'Internal Server Error' };
  }
}



