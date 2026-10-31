export const ADDRESS_BOOK_KEY = 'resto_addresses_v1';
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
    typeof e.address === 'string' && e.address.length > 0 &&
    typeof e.lat === 'number' && Number.isFinite(e.lat) && e.lat >= -90 && e.lat <= 90 &&
    typeof e.lng === 'number' && Number.isFinite(e.lng) && e.lng >= -180 && e.lng <= 180 &&
    typeof e.distanceKm === 'number' && Number.isFinite(e.distanceKm) && e.distanceKm >= 0 &&
    typeof e.savedAt === 'number' && Number.isFinite(e.savedAt)
  );
}

export function readAddressBook(): SavedAddress[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(ADDRESS_BOOK_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) { localStorage.removeItem(ADDRESS_BOOK_KEY); return []; }
    const list = (parsed as unknown[]).filter(isValidEntry);
    if (list.length !== (parsed as unknown[]).length) write(list);
    return list;
  } catch {
    try { localStorage.removeItem(ADDRESS_BOOK_KEY); } catch { /* ignore */ }
    return [];
  }
}

function write(list: SavedAddress[]): void {
  try { localStorage.setItem(ADDRESS_BOOK_KEY, JSON.stringify(list)); } catch { /* quota/private mode */ }
}

function sameCoords(a: { lat: number; lng: number }, b: { lat: number; lng: number }): boolean {
  return a.lat === b.lat && a.lng === b.lng;
}

export function upsertAddress(input: {
  label: string; address: string; lat: number; lng: number; distanceKm: number;
}): SavedAddress | null {
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  const address = typeof input.address === 'string' ? input.address.trim() : '';
  if (
    !label || label.length > 30 || !address ||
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

  const list = readAddressBook().filter(a => !sameCoords(a, input));
  const next = [...list, entry].slice(-ADDRESS_BOOK_CAP);
  write(next);
  return entry;
}

export function removeAddress(id: string): SavedAddress[] {
  const next = readAddressBook().filter(a => a.id !== id);
  write(next);
  return next;
}

export function findAddressByCoords(lat: number, lng: number): SavedAddress | null {
  return readAddressBook().find(a => sameCoords(a, { lat, lng })) ?? null;
}
