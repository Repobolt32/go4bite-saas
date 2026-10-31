import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

describe('config/restaurant', () => {
  const ORIGINAL = { ...process.env };

  beforeEach(() => {
    delete process.env.NEXT_PUBLIC_RESTO_NAME;
    delete process.env.NEXT_PUBLIC_RESTO_TAGLINE;
    delete process.env.NEXT_PUBLIC_RESTO_PHONE;
    delete process.env.NEXT_PUBLIC_RESTO_CITY;
    delete process.env.NEXT_PUBLIC_RESTO_HERITAGE;
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...ORIGINAL };
  });

  it('falls back to generic defaults when no env vars set', async () => {
    const { restaurant } = await import('../../../../config/restaurant');
    expect(restaurant.name).toBe('Restaurant');
    expect(restaurant.tagline).toBe('Authentic Taste. Delivered Fresh.');
    expect(restaurant.phone).toBe('');
    expect(restaurant.city).toBe('');
    expect(restaurant.yearsTagline).toBe('');
    expect(restaurant.heroImage).toBe('/hero-dish-isolated-pure.png');
  });

  it('reads env vars when set', async () => {
    process.env.NEXT_PUBLIC_RESTO_NAME = 'Sharma Biryani';
    process.env.NEXT_PUBLIC_RESTO_CITY = 'Patna';
    const { restaurant } = await import('../../../../config/restaurant');
    expect(restaurant.name).toBe('Sharma Biryani');
    expect(restaurant.city).toBe('Patna');
  });
});
