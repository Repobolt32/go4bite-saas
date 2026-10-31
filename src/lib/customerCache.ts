export const CUSTOMER_CACHE_KEY = 'resto_customer_v1';
export const LEGACY_PHONE_KEY = 'customer_phone';
export const CACHE_KEY = CUSTOMER_CACHE_KEY;
export const OLD_KEY = LEGACY_PHONE_KEY;

export interface CustomerCache {
  name: string;
  phone: string;
  address: string;
  lat: number | null;
  lng: number | null;
  savedAt: number;
}

export type CustomerCachePayload = CustomerCache;

export function isValidCache(value: unknown): value is CustomerCache {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.name !== 'string') return false;
  if (typeof v.phone !== 'string') return false;
  if (typeof v.address !== 'string') return false;
  if (typeof v.savedAt !== 'number' || !Number.isFinite(v.savedAt)) return false;
  if (v.lat !== null && (typeof v.lat !== 'number' || !Number.isFinite(v.lat) || v.lat < -90 || v.lat > 90)) return false;
  if (v.lng !== null && (typeof v.lng !== 'number' || !Number.isFinite(lngSafe(v.lng)) || v.lng < -180 || v.lng > 180)) return false;
  if ((v.lat === null && v.lng !== null) || (v.lat !== null && v.lng === null)) return false;
  return true;
}

function lngSafe(lng: unknown): number {
  return typeof lng === 'number' ? lng : NaN;
}

export const isValidCustomerCache = isValidCache;

export function readCustomerCache(): CustomerCache | null {
  if (typeof window === 'undefined') return null;
  try {
    const oldPhone = localStorage.getItem(OLD_KEY);
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw && oldPhone) {
      const migrated: CustomerCache = { name: '', phone: oldPhone, address: '', lat: null, lng: null, savedAt: Date.now() };
      localStorage.setItem(CACHE_KEY, JSON.stringify(migrated));
      localStorage.removeItem(OLD_KEY);
      return migrated;
    }
    if (!raw) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      localStorage.removeItem(CACHE_KEY);
      if (oldPhone) {
        const fallback: CustomerCache = { name: '', phone: oldPhone, address: '', lat: null, lng: null, savedAt: Date.now() };
        return fallback;
      }
      return null;
    }
    if (!isValidCache(parsed)) {
      localStorage.removeItem(CACHE_KEY);
      if (oldPhone) {
        const fallback: CustomerCache = { name: '', phone: oldPhone, address: '', lat: null, lng: null, savedAt: Date.now() };
        return fallback;
      }
      return null;
    }
    if (oldPhone) localStorage.removeItem(OLD_KEY);
    return parsed;
  } catch {
    return null;
  }
}

export function writeCustomerCache(data: {
  name: string;
  phone: string;
  address: string;
  lat: number | null;
  lng: number | null;
}): void {
  if (typeof window === 'undefined') return;
  if (!data.phone?.trim() || !data.address?.trim()) return;
  try {
    const payload: CustomerCache = {
      name: data.name,
      phone: data.phone,
      address: data.address,
      lat: data.lat ?? null,
      lng: data.lng ?? null,
      savedAt: Date.now(),
    };
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
    localStorage.removeItem(OLD_KEY);
  } catch {
    // storage quota / private mode — silent fail
  }
}

export const saveCustomerCache = writeCustomerCache;
