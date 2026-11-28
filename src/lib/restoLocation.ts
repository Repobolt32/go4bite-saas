import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { getRestoCoordinates, isValidLatLng } from '@/lib/validation';

/**
 * Tenant coordinates from the restaurants row. The app_settings fallback exists
 * only for the legacy apex bridge, where no path tenant is available.
 */
export async function getTenantCoordinates(tenantId: string): Promise<{ lat: number; lng: number }> {
  try {
    const { data, error } = await supabaseAdmin
      .from('restaurants')
      .select('latitude, longitude')
      .eq('id', tenantId)
      .maybeSingle();

    if (!error && data) {
      const lat = Number(data.latitude);
      const lng = Number(data.longitude);
      if (isValidLatLng(lat, lng) && !(lat === 0 && lng === 0)) {
        return { lat, lng };
      }
    }
  } catch (err) {
    logger.warn('[restoLocation] tenant read failed; using deployment fallback', err);
  }

  return getRestoCoordinatesFromDb();
}

export async function getRestoCoordinatesFromDb(): Promise<{ lat: number; lng: number }> {
  try {
    const { data, error } = await supabaseAdmin
      .from('app_settings')
      .select('resto_lat, resto_lng')
      .eq('id', '1')
      .maybeSingle();

    if (!error && data) {
      const lat = Number(data.resto_lat);
      const lng = Number(data.resto_lng);
      if (isValidLatLng(lat, lng) && !(lat === 0 && lng === 0)) {
        return { lat, lng };
      }
    }
  } catch (err) {
    logger.warn('[restoLocation] DB read failed; using env fallback', err);
  }

  return getRestoCoordinates();
}
