import { unstable_cache } from 'next/cache';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import { getRestoCoordinates, isValidLatLng } from '@/lib/validation';

async function readGlobalCoordinates(): Promise<{ lat: number; lng: number }> {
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
 * Delivery origin coordinates.
 *
 * A tenant id makes the tenant's own `restaurants.latitude` / `longitude`
 * authoritative, so one restaurant can never price delivery from another's
 * kitchen. The deployment-global app_settings/env coordinates are only a
 * fallback when the caller explicitly allows it (apex bridge) or passes no
 * tenant (legacy admin surfaces).
 */
export async function getRestoCoordinatesFromDb(
  tenantId?: string | null,
  allowGlobalFallback: boolean = !tenantId
): Promise<{ lat: number; lng: number }> {
  if (!tenantId) {
    return readGlobalCoordinates();
  }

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
    logger.warn('[restoLocation] tenant coordinate read failed', err);
  }

  if (allowGlobalFallback) {
    return readGlobalCoordinates();
  }

  throw new Error(`Restaurant location is not configured for tenant ${tenantId}`);
}

export const getCachedRestoCoordinatesFromDb = unstable_cache(
  getRestoCoordinatesFromDb,
  ['resto-coordinates', process.env.NEXT_PUBLIC_RESTO_ID ?? 'default'],
  {
    revalidate: process.env.NODE_ENV === 'production' ? 60 : 1,
    tags: ['settings', 'resto-location'],
  }
);
