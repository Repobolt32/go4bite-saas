// @vitest-environment node
/**
 * S4-06: the legacy setup-token provisioning action is retired.
 *
 * It used to open a Supabase client with caller-supplied URL/keys and write an
 * onboarding JSON file. It must now always fail, never read the setup token,
 * and never perform I/O.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('node:fs/promises', () => fsMocks);

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock('@supabase/supabase-js', () => ({ createClient: createClientMock }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { provisionRestaurant } from '@/app/actions/onboardingActions';

const input = {
  slug: 'spice-garden',
  name: 'Spice Garden',
  tagline: 'Fresh',
  city: 'Pune',
  phone: '+919812345678',
  lat: 18.52,
  lng: 73.85,
  radiusKm: 7,
  trialDays: 7,
  address: '12 MG Road, Pune',
  email: 'owner@spicegarden.in',
  adminPassword: 'correct-horse-battery',
  supabaseUrl: 'https://abc.supabase.co',
  supabasePublishableKey: 'pub',
  supabaseSecretKey: 'sec',
  mapsKey: 'server-maps-key',
  browserMapsKey: 'browser-maps-key',
};

const KEYS = [
  'NODE_ENV',
  'VERCEL',
  'SETUP_TOKEN',
  'NEXT_PUBLIC_LICENSE_URL',
  'CENTRAL_SUPABASE_SERVICE_ROLE_KEY',
] as const;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  vi.clearAllMocks();
  saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.NODE_ENV = 'development';
  delete process.env.VERCEL;
  process.env.SETUP_TOKEN = 'test-token';
  process.env.NEXT_PUBLIC_LICENSE_URL = 'https://license.supabase.co';
  process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY = 'central-key';
});
afterEach(() => {
  for (const k of KEYS) {
    saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
  }
});

describe('provisionRestaurant retirement', () => {
  it('always fails even with a valid setup token and full dev environment', async () => {
    const result = await provisionRestaurant(input, 'test-token');

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/retired/i);
    expect(result.data).toBeUndefined();
  });

  it('performs no database or filesystem I/O', async () => {
    await provisionRestaurant(input, 'test-token');

    expect(createClientMock).not.toHaveBeenCalled();
    expect(fsMocks.mkdir).not.toHaveBeenCalled();
    expect(fsMocks.writeFile).not.toHaveBeenCalled();
  });
});
