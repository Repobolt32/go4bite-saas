// @vitest-environment node
/**
 * VC-1.4 (retired by S4-06): the legacy onboarding action wrote
 * `onboarding/<slug>.json` to disk. The path is retired, so the strongest
 * invariant is now that it writes nothing at all — not even sanitized
 * metadata — and therefore cannot leak credentials to the filesystem.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('node:fs/promises', () => fsMocks);

vi.mock('@supabase/supabase-js', () => ({ createClient: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { provisionRestaurant } from '@/app/actions/onboardingActions';

describe('VC-1.4: retired onboarding writes no JSON (and no credentials) to disk', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'development';
    delete process.env.VERCEL;
    process.env.SETUP_TOKEN = 'secure-setup-token-123';
    process.env.NEXT_PUBLIC_LICENSE_URL = 'https://license.supabase.co';
    process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY = 'central-service-key';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('does not create onboarding/<slug>.json for a caller-supplied secret', async () => {
    const input = {
      slug: 'test-resto',
      name: 'Test Restaurant',
      tagline: 'Tasty Food Fast',
      city: 'Bangalore',
      address: '100 Feet Rd, Indiranagar',
      email: 'owner@testresto.com',
      phone: '+15550100001',
      lat: 12.9716,
      lng: 77.5946,
      radiusKm: 5,
      trialDays: 14,
      adminPassword: 'super-secret-admin-password',
      supabaseUrl: 'https://test-proj.supabase.co',
      supabasePublishableKey: 'sb_pub_secret_candidate_1',
      supabaseSecretKey: 'sb_secret_service_role_key_2',
      mapsKey: 'server-maps-key',
      browserMapsKey: 'browser-maps-key',
    };

    const res = await provisionRestaurant(input, 'secure-setup-token-123');

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/retired/i);
    expect(fsMocks.writeFile).not.toHaveBeenCalled();
    expect(fsMocks.mkdir).not.toHaveBeenCalled();
  });
});
