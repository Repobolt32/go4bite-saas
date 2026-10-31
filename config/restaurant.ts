/**
 * Single source of truth for per-restaurant identity.
 * All values come from NEXT_PUBLIC_* env vars set at deploy time.
 * Empty defaults keep the app working with generic branding.
 */
export const restaurant = {
  name: process.env.NEXT_PUBLIC_RESTO_NAME || 'Restaurant',
  tagline: process.env.NEXT_PUBLIC_RESTO_TAGLINE || 'Authentic Taste. Delivered Fresh.',
  phone: process.env.NEXT_PUBLIC_RESTO_PHONE || '',
  city: process.env.NEXT_PUBLIC_RESTO_CITY || '',
  yearsTagline: process.env.NEXT_PUBLIC_RESTO_HERITAGE || '',
  heroImage: process.env.NEXT_PUBLIC_RESTO_HERO_IMAGE || '/hero-dish-isolated-pure.png',
  heroAlt: process.env.NEXT_PUBLIC_RESTO_HERO_ALT || 'Signature dish',
} as const;
