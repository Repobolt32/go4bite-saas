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

export const getCachedRestoCoordinatesFromDb = unstable_cache(
  getRestoCoordinatesFromDb,
  ['resto-coordinates', process.env.NEXT_PUBLIC_RESTO_ID ?? 'default'],
  {
    revalidate: process.env.NODE_ENV === 'production' ? 60 : 1,
    tags: ['settings', 'resto-location'],
  }
);
