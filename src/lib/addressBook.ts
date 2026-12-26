import { isValidDeliveryAddress } from '@/lib/deliveryAddress';

const ADDRESS_BOOK_KEY = 'resto_addresses_v1';
export const ADDRESS_BOOK_CAP = 5;

export interface SavedAddress {
  id: string;
  label: string;
  address: string;
  lat: number;
  lng: number;
  distanceKm: number;
  savedAt: number;
}

function isValidEntry(v: unknown): v is SavedAddress {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const e = v as Record<string, unknown>;
  return (
    typeof e.id === 'string' && e.id.length > 0 &&
    typeof e.label === 'string' && e.label.length > 0 && e.label.length <= 30 &&
    isValidDeliveryAddress(e.address) &&
    typeof e.lat === 'number' && Number.isFinite(e.lat) && e.lat >= -90 && e.lat <= 90 &&
    typeof e.lng === 'number' && Number.isFinite(e.lng) && e.lng >= -180 && e.lng <= 180 &&
    typeof e.distanceKm === 'number' && Number.isFinite(e.distanceKm) && e.distanceKm >= 0 &&
    typeof e.savedAt === 'number' && Number.isFinite(e.savedAt)
  );
}

export function readAddressBook(tenantId: string | null): SavedAddress[] {
  if (!tenantId || typeof window === 'undefined') return [];
  const key = `${ADDRESS_BOOK_KEY}:${tenantId}`;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) { localStorage.removeItem(key); return []; }
    const list = parsed.filter(isValidEntry).slice(-ADDRESS_BOOK_CAP);
    if (list.length !== parsed.length) write(tenantId, list);
    return list;
  } catch {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
    return [];
  }
}

function write(tenantId: string, list: SavedAddress[]): void {
  try { localStorage.setItem(`${ADDRESS_BOOK_KEY}:${tenantId}`, JSON.stringify(list)); } catch { /* quota/private mode */ }
}

function sameCoords(a: { lat: number; lng: number }, b: { lat: number; lng: number }): boolean {
  return a.lat === b.lat && a.lng === b.lng;
}

export function upsertAddress(tenantId: string | null, input: {
  label: string; address: string; lat: number; lng: number; distanceKm: number;
}): SavedAddress | null {
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  const address = typeof input.address === 'string' ? input.address.trim() : '';
  if (
    !tenantId || !label || label.length > 30 || !isValidDeliveryAddress(address) ||
    !Number.isFinite(input.lat) || input.lat < -90 || input.lat > 90 ||
    !Number.isFinite(input.lng) || input.lng < -180 || input.lng > 180 ||
    !Number.isFinite(input.distanceKm) || input.distanceKm < 0
  ) return null;

  const entry: SavedAddress = {
    id: typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `addr-${Date.now()}-${Math.round(Math.random() * 1e9)}`,
    label, address,
    lat: input.lat, lng: input.lng, distanceKm: input.distanceKm,
    savedAt: Date.now(),
  };

  const list = readAddressBook(tenantId).filter(a => !sameCoords(a, input));
  const next = [...list, entry].slice(-ADDRESS_BOOK_CAP);
  write(tenantId, next);
  return entry;
}

export function removeAddress(tenantId: string | null, id: string): SavedAddress[] {
  if (!tenantId) return [];
  const next = readAddressBook(tenantId).filter(a => a.id !== id);
  write(tenantId, next);
  return next;
}

export function findAddressByCoords(tenantId: string | null, lat: number, lng: number): SavedAddress | null {
  return readAddressBook(tenantId).find(a => sameCoords(a, { lat, lng })) ?? null;
}
