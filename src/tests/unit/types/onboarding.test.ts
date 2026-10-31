import { describe, it, expect } from 'vitest';
import { validateOnboardingInput, slugifyResto } from '@/types/onboarding';

const valid = {
  slug: 'spice-garden', name: 'Spice Garden', tagline: 'Fresh & Fast', city: 'Pune',
  phone: '+919812345678', lat: 18.52, lng: 73.85, radiusKm: 7, trialDays: 7,
  address: '12 MG Road, Pune', email: 'owner@spicegarden.in',
  adminPassword: 'correct-horse-battery', supabaseUrl: 'https://abc.supabase.co',
  supabasePublishableKey: 'pub', supabaseSecretKey: 'sec',
  mapsKey: 'server-maps-key', browserMapsKey: 'browser-maps-key',
};

describe('validateOnboardingInput', () => {
  it('accepts a minimal valid payload', () => expect(validateOnboardingInput(valid)).toEqual([]));
  it('rejects bad slug', () =>
    expect(validateOnboardingInput({ ...valid, slug: 'Bad Slug!' })).toContain('slug'));
  it('rejects radius out of range', () =>
    expect(validateOnboardingInput({ ...valid, radiusKm: 51 })).toContain('radiusKm'));
  it('rejects trialDays < 1 or > 90', () => {
    expect(validateOnboardingInput({ ...valid, trialDays: 0 })).toContain('trialDays');
    expect(validateOnboardingInput({ ...valid, trialDays: 91 })).toContain('trialDays');
  });
  it('rejects non-https supabase url', () =>
    expect(validateOnboardingInput({ ...valid, supabaseUrl: 'http://x.co' })).toContain('supabaseUrl'));
  it('accepts payloads without adminPassword (server generates it)', () => {
    const { adminPassword: _omitted, ...rest } = valid;
    expect(validateOnboardingInput(rest)).toEqual([]);
  });
  it('still rejects adminPassword when provided but short', () =>
    expect(validateOnboardingInput({ ...valid, adminPassword: 'short' })).toContain('adminPassword'));
  it('rejects missing address', () =>
    expect(validateOnboardingInput({ ...valid, address: '' })).toContain('address'));
  it('rejects bad email', () =>
    expect(validateOnboardingInput({ ...valid, email: 'not-an-email' })).toContain('email'));
  it('rejects missing name', () =>
    expect(validateOnboardingInput({ ...valid, name: '' })).toContain('name'));
  it('rejects missing Maps keys', () => {
    expect(validateOnboardingInput({ ...valid, mapsKey: undefined })).toContain('mapsKey');
    expect(validateOnboardingInput({ ...valid, browserMapsKey: undefined })).toContain('browserMapsKey');
  });
  it('rejects the unset 0,0 location', () =>
    expect(validateOnboardingInput({ ...valid, lat: 0, lng: 0 })).toContain('location'));
});

describe('slugifyResto', () => {
  it('lowercases and hyphenates', () => expect(slugifyResto('Spice Garden')).toBe('spice-garden'));
  it('strips invalid chars', () => expect(slugifyResto('Biryani & Co! 2024')).toBe('biryani-co-2024'));
});
