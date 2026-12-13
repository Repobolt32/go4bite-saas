// @vitest-environment node
/**
 * VC-2.8 (retired by S4-06): the legacy setup action accepted a
 * caller-supplied `supabaseUrl` and opened a client against it (SSRF and
 * arbitrary-DB-write surface). The path is retired, so every caller-supplied
 * URL must be refused before any client is constructed, and the setup token
 * verifier never accepts a token again.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const createClientMock = vi.hoisted(() => vi.fn());
vi.mock('@supabase/supabase-js', () => ({
  createClient: createClientMock,
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { provisionRestaurant } from '@/app/actions/onboardingActions';
import { verifySetupToken } from '@/lib/setupGate';

describe('VC-2.8: retired setup ignores caller-supplied URLs and tokens', () => {
  const originalEnv = { ...process.env };

  const baseInput = {
    slug: 'ssrf-test',
    name: 'SSRF Test Resto',
    tagline: 'Test Tag',
    city: 'Mumbai',
    address: 'Marine Drive',
    email: 'test@example.com',
    phone: '+15550100001',
    lat: 18.92,
    lng: 72.83,
    radiusKm: 5,
    trialDays: 7,
    adminPassword: 'securepassword123',
    supabaseUrl: 'https://valid-proj.supabase.co',
    supabasePublishableKey: 'pub',
    supabaseSecretKey: 'sec',
    mapsKey: 'server-maps-key',
    browserMapsKey: 'browser-maps-key',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'development';
    delete process.env.VERCEL;
    process.env.SETUP_TOKEN = 'correct-secure-token-999';
    process.env.NEXT_PUBLIC_LICENSE_URL = 'https://license.supabase.co';
    process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY = 'central-service-key';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it.each([
    'https://169.254.169.254/latest/meta-data',
    'http://localhost:5432',
    'https://attacker.evil.com',
    'https://valid-proj.supabase.co',
  ])('rejects %s without constructing a client', async (supabaseUrl) => {
    const res = await provisionRestaurant(
      { ...baseInput, supabaseUrl },
      'correct-secure-token-999'
    );

    expect(res.success).toBe(false);
    expect(res.error).toMatch(/retired/i);
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it('never accepts any setup token value', () => {
    for (const token of [
      'change_me',
      'setup_token',
      'default',
      '12345678',
      'correct-secure-token-999',
    ]) {
      process.env.SETUP_TOKEN = token;
      expect(verifySetupToken(token)).toBe(false);
    }
  });
});
