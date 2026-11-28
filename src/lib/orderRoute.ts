import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import { fetchRoutePolyline } from '@/app/actions/distanceActions';
import { getTenantCoordinates } from '@/lib/restoLocation';

/**
 * Ensure the order row has a road-route polyline for live tracking.
 *
 * Called from EVERY path that moves an order into out_for_delivery — rider
 * startRiding and owner manual dispatch — because recordRiderLocation can only
 * compute live ETAs along a stored route, and the customer map falls back to a
 * straight line without one. Best-effort: returns null (never throws) when the
 * order is unreadable, has no destination coordinates, or Google/the store fails.
 */
export async function ensureOrderRoutePolyline(
  tenantId: string,
  orderId: string
): Promise<string | null> {
  try {
    const { data: order, error } = await tenantDb(tenantId).selectById(
      'orders',
      orderId,
      'lat, lng, route_polyline'
    );

    if (error || !order) {
      logger.warn('ensureOrderRoutePolyline: order read failed:', error?.message ?? 'not found');
      return null;
    }

    const row = order as { lat: number | null; lng: number | null; route_polyline: string | null };
    if (row.route_polyline) return row.route_polyline;
    if (row.lat == null || row.lng == null) return null;

    const resto = await getTenantCoordinates(tenantId);
    const encoded = await fetchRoutePolyline(resto.lat, resto.lng, row.lat, row.lng);
    if (!encoded) return null;

    const { error: updateError } = await tenantDb(tenantId)
      .update('orders', { route_polyline: encoded, route_fetched_at: new Date().toISOString() })
      .eq('id', orderId);

    if (updateError) {
      logger.warn('ensureOrderRoutePolyline: route store failed:', updateError.message);
      return null;
    }
    return encoded;
  } catch (err) {
    logger.warn(
      'ensureOrderRoutePolyline: failed (non-fatal):',
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}
