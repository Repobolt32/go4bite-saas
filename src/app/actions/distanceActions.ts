'use server';

import { headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import { logger } from '@/lib/logger';
import { isValidLatLng } from '@/lib/validation';
import { fetchQuoteLegRouteCached, legRouteKey, quoteLegKey } from '@/lib/tripRouteCache';
import { getGoogleMapsRouteData } from '@/lib/distanceRoutes';
import { haversineKm } from '@/lib/batch';
import { getRequestTenant, resolveOrderTenantId } from '@/lib/requestTenant';
import { tenantDb } from '@/lib/tenantDb';

/** Each cache miss can bill a Compute Routes request; cap pin-drops per caller. */
const QUOTE_IP_LIMIT = 30;
/**
 * Public-entry global budget per instance. IPs rotate cheaply, so the per-IP
 * cap alone does not bound spend; the internal Routes cap (240/min) is looser
 * than this preview deserves. Serverless multiplies this per instance —
 * operators should also cap the Google Cloud quota (see docs/ACTIONS.md).
 */
const QUOTE_GLOBAL_LIMIT = 60;

/**
 * Read-only delivery-fee preview for a destination pin: real Google road
 * distance (rate-limited in getGoogleMapsRouteData, leg-cached here with the
 * same key as createOrder) mapped through the shared slab function. Reads
 * restaurant coords from app_settings with an env fallback. Used by checkout to
 * show the exact fee the moment a pin drops and to persist distanceKm on saved
 * addresses (0 further calls when the address is re-selected).
 *
 * This is the only distance action exposed to the browser. The raw Routes
 * proxies live in the internal `distanceRoutes` module so anonymous callers
 * cannot invoke them directly.
 */
export async function quoteDeliveryFee(
  lat: number,
  lng: number
): Promise<{ success: true; data: { distanceKm: number; deliveryFee: number } } | { success: false; error: string }> {
  const ip = getClientIp(await headers());
  if (!rateLimit(`quote_fee_ip_${ip}`, QUOTE_IP_LIMIT).allowed) {
    logger.warn('[quoteDeliveryFee] Rate limit exceeded');
    return { success: false, error: 'rate_limited' };
  }
  if (!rateLimit('quote_fee_global', QUOTE_GLOBAL_LIMIT).allowed) {
    logger.warn('[quoteDeliveryFee] Global rate limit exceeded');
    return { success: false, error: 'rate_limited' };
  }
  const [
    { getCachedRestoCoordinatesFromDb },
    { calculateDeliveryFee, DEFAULT_DELIVERY_FEE_CONFIG },
    { getCachedTenantDeliveryFeeConfig, getCachedMaxDeliveryRadiusKm },
  ] = await Promise.all([
    import('@/lib/restoLocation'),
    import('@/lib/deliveryFee'),
    import('@/lib/deliveryFeeConfig'),
  ]);
  if (!isValidLatLng(lat, lng)) {
    return { success: false, error: 'Invalid coordinates provided' };
  }
  // The preview must use the same tenant origin the order will be priced from.
  // A slug that cannot be resolved fails closed rather than quoting from the
  // deployment restaurant.
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { success: false, error: 'Restaurant location not configured' };
  }
  const tenantId = requestTenant.kind === 'path' ? requestTenant.tenant.id : null;

  let origin: { lat: number; lng: number };
  try {
    origin = await getCachedRestoCoordinatesFromDb(tenantId);
  } catch (err) {
    logger.error('[quoteDeliveryFee] restaurant coordinates missing:', err);
    return { success: false, error: 'Restaurant location not configured' };
  }
  // Straight-line pre-check: road distance is never shorter than the
  // great-circle distance, so an out-of-radius pin can be rejected before
  // any billed Compute Routes request. The tenant's v2 radius wins; the global
  // value is the deployment fallback (slab values stay deployment-global).
  let radiusKm = await getCachedMaxDeliveryRadiusKm();
  if (tenantId) {
    try {
      const { data } = await tenantDb(tenantId)
        .select('restaurant_settings_v2', 'max_delivery_radius')
        .maybeSingle();
      const tenantRadius = Number(
        (data as { max_delivery_radius?: number | string | null } | null)?.max_delivery_radius,
      );
      if (Number.isFinite(tenantRadius) && tenantRadius > 0) radiusKm = tenantRadius;
    } catch (err) {
      logger.warn('[quoteDeliveryFee] tenant radius read failed; using deployment radius', err);
    }
  }
  if (radiusKm !== null && haversineKm(origin, { lat, lng }) > radiusKm) {
    return { success: false, error: 'outside_delivery_area' };
  }
  // S2-02: quote with the same tenant rate checkout will store. An apex
  // request resolves the deployment bridge, exactly like createOrder.
  let orderTenantId: string | null = null;
  try {
    orderTenantId = await resolveOrderTenantId();
  } catch (err) {
    logger.warn('[quoteDeliveryFee] order tenant resolution failed; using default rate', err);
  }
  const feeConfig = orderTenantId
    ? await getCachedTenantDeliveryFeeConfig(orderTenantId)
    : DEFAULT_DELIVERY_FEE_CONFIG;
  const exactKey = legRouteKey(origin, { lat, lng });
  const route = await fetchQuoteLegRouteCached(quoteLegKey(origin, { lat, lng }), exactKey, () =>
    getGoogleMapsRouteData(origin.lat, origin.lng, lat, lng)
  );
  if (!route) {
    return { success: false, error: 'route_unavailable' };
  }
  return { success: true, data: { distanceKm: route.distanceKm, deliveryFee: calculateDeliveryFee(route.distanceKm, feeConfig) } };
}
