import { isValidDeliveryAddress } from '@/lib/deliveryAddress';

const CUSTOMER_CACHE_KEY = 'resto_customer_v1';

export interface CustomerCache {
  name: string;
  phone: string;
  address: string;
  lat: number | null;
  lng: number | null;
  savedAt: number;
}

type CustomerCacheInput = Omit<CustomerCache, 'savedAt'>;
type DeliveryLocation = { address: string; lat: number; lng: number };

export function isValidCustomerCache(value: unknown): value is CustomerCache {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.name !== 'string') return false;
  if (typeof v.phone !== 'string') return false;
  if (typeof v.address !== 'string') return false;
  if (typeof v.savedAt !== 'number' || !Number.isFinite(v.savedAt)) return false;
  if (v.lat !== null && (typeof v.lat !== 'number' || !Number.isFinite(v.lat) || v.lat < -90 || v.lat > 90)) return false;
  if (v.lng !== null && (typeof v.lng !== 'number' || !Number.isFinite(v.lng) || v.lng < -180 || v.lng > 180)) return false;
  return (v.lat === null) === (v.lng === null);
}

export function readCustomerCache(tenantId: string | null): CustomerCache | null {
  if (!tenantId || typeof window === 'undefined') return null;
  const key = `${CUSTOMER_CACHE_KEY}:${tenantId}`;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (isValidCustomerCache(parsed)) return parsed;
  } catch {
    // Invalid JSON or storage unavailable.
  }
  try { localStorage.removeItem(key); } catch { /* storage unavailable */ }
  return null;
}

function writeCustomerCache(tenantId: string, { name, phone, address, lat, lng }: CustomerCacheInput): void {
  const payload = { name, phone, address: address.trim(), lat, lng, savedAt: Date.now() };
  if (!isValidCustomerCache(payload)) return;
  try {
    localStorage.setItem(`${CUSTOMER_CACHE_KEY}:${tenantId}`, JSON.stringify(payload));
  } catch {
    // Storage quota or private mode.
  }
}

export function saveCustomerCache(tenantId: string | null, data: CustomerCacheInput): void {
  if (!tenantId || !data.phone?.trim() || !isValidDeliveryAddress(data.address) || typeof window === 'undefined') return;
  writeCustomerCache(tenantId, data);
}

export function saveSelectedDeliveryLocation(
  tenantId: string | null,
  { address, lat, lng }: DeliveryLocation,
): void {
  if (!tenantId || !isValidDeliveryAddress(address) || typeof window === 'undefined') return;
  const existing = readCustomerCache(tenantId);
  writeCustomerCache(tenantId, {
    name: existing?.name ?? '',
    phone: existing?.phone ?? '',
    address,
    lat,
    lng,
  });
}
