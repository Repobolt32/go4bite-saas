import { unstable_cache } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { getRestoCoordinates, isValidLatLng } from '@/lib/validation';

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

/**
 * S1-02: the order tenant's own coordinates. The restaurant row is the tenant
 * source for delivery pricing; a missing/invalid/non-sentinel coordinate pair
 * returns null so the caller can fail closed (or use the deployment fallback
 * only when the order tenant IS the deployment tenant).
 */
export async function getTenantCoordinatesFromDb(
  tenantId: string
): Promise<{ lat: number; lng: number } | null> {
  if (!tenantId || tenantId.trim() === '') return null;
  try {
    const { data, error } = await supabaseAdmin
      .from('restaurants')
      .select('latitude, longitude')
      .eq('id', tenantId)
      .maybeSingle();

    if (error || !data) return null;

    const row = data as { latitude?: number | string | null; longitude?: number | string | null };
    const lat = Number(row.latitude);
    const lng = Number(row.longitude);
    if (!isValidLatLng(lat, lng) || (lat === 0 && lng === 0)) return null;

    return { lat, lng };
  } catch {
    return null;
  }
}

export const getCachedRestoCoordinatesFromDb = unstable_cache(
  getRestoCoordinatesFromDb,
  ['resto-coordinates', process.env.NEXT_PUBLIC_RESTO_ID ?? 'default'],
  {
    revalidate: process.env.NODE_ENV === 'production' ? 60 : 1,
    tags: ['settings', 'resto-location'],
  }
);
