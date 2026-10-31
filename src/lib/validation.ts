/**
 * Validates whether a string is a valid UUID v4 format.
 * 
 * @param id The string to validate
 * @returns True if valid UUID, false otherwise
 */
export function isValidUUID(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Validates whether a string is a valid menu item ID (slug or UUID).
 * 
 * @param id The string to validate
 * @returns True if valid slug or UUID, false otherwise
 */
export function isValidMenuItemId(id: string): boolean {
  if (!id || typeof id !== 'string') return false;
  return /^[a-zA-Z0-9-_]+$/.test(id);
}


/**
 * Returns the restaurant coordinates from environment variables.
 * Throws a descriptive error if variables are missing. (BUG-17)
 * 
 * @returns The restaurant latitude and longitude
 */
export function getRestoCoordinates(): { lat: number; lng: number } {
  const latStr = process.env.NEXT_PUBLIC_RESTO_LAT;
  const lngStr = process.env.NEXT_PUBLIC_RESTO_LNG;

  if (!latStr || !lngStr) {
    throw new Error(
      'CRITICAL: Restaurant coordinates (NEXT_PUBLIC_RESTO_LAT and NEXT_PUBLIC_RESTO_LNG) ' +
      'are missing from environment variables!'
    );
  }

  const lat = parseFloat(latStr);
  const lng = parseFloat(lngStr);

  if (isNaN(lat) || isNaN(lng)) {
    throw new Error('CRITICAL: Restaurant coordinates in environment variables are not valid numbers!');
  }

  return { lat, lng };
}

/**
 * Validates a 10-digit phone number (HUNT-H01).
 */
export function isValidPhone(phone: unknown): phone is string {
  if (typeof phone !== 'string') return false;
  return /^\d{10}$/.test(phone);
}

/**
 * Validates delivery address length and non-blank content (HUNT-H02).
 */
export function isValidAddress(address: unknown): address is string {
  if (typeof address !== 'string') return false;
  const trimmed = address.trim();
  return trimmed.length >= 5 && trimmed.length <= 500;
}

/**
 * Validates order item quantity: finite integer between 1 and 20 (HUNT-H03).
 */
export function isValidQuantity(qty: unknown): qty is number {
  if (typeof qty !== 'number') return false;
  return Number.isFinite(qty) && Number.isInteger(qty) && qty >= 1 && qty <= 20;
}

/**
 * Validates latitude and longitude coordinates (HUNT-H04).
 */
export function isValidLatLng(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Validates whether the current time is within operating hours (T-012).
 * Supports same-day and overnight windows. Fails open if unconfigured.
 */
export function isWithinOperatingHours(
  openTime?: string | null,
  closeTime?: string | null,
  now = new Date()
): boolean {
  if (!openTime || !closeTime) return true;

  const parseMinutes = (t: string) => {
    const parts = t.split(':').map(Number);
    return (parts[0] || 0) * 60 + (parts[1] || 0);
  };

  const openMinutes = parseMinutes(openTime);
  const closeMinutes = parseMinutes(closeTime);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();

  if (openMinutes <= closeMinutes) {
    return currentMinutes >= openMinutes && currentMinutes < closeMinutes;
  } else {
    return currentMinutes >= openMinutes || currentMinutes < closeMinutes;
  }
}

