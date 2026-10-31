// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('node:fs/promises', () => fsMocks);

const mockCreateClient = vi.fn();
vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => {
    mockCreateClient(...args);
    return {
      from: vi.fn(() => ({
        upsert: vi.fn().mockReturnThis(),
        insert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({ data: { id: 'cat-1' }, error: null }),
        limit: vi.fn().mockReturnValue({ data: [] }),
        maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'global' }, error: null }),
      })),
    };
  },
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { provisionRestaurant } from '@/app/actions/onboardingActions';
import { verifySetupToken } from '@/lib/setupGate';

describe('VC-2.8: Setup SSRF & Timing-safe Token', () => {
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

  it('rejects AWS/cloud metadata IP in supabaseUrl BEFORE calling createClient', async () => {
    const res = await provisionRestaurant(
      { ...baseInput, supabaseUrl: 'https://169.254.169.254/latest/meta-data' },
      'correct-secure-token-999'
    );
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabaseUrl/i);
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it('rejects localhost and non-https URLs in supabaseUrl BEFORE calling createClient', async () => {
    const res = await provisionRestaurant(
      { ...baseInput, supabaseUrl: 'http://localhost:5432' },
      'correct-secure-token-999'
    );
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabaseUrl/i);
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it('rejects arbitrary third-party domain in supabaseUrl BEFORE calling createClient', async () => {
    const res = await provisionRestaurant(
      { ...baseInput, supabaseUrl: 'https://attacker.evil.com' },
      'correct-secure-token-999'
    );
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/supabaseUrl/i);
    expect(mockCreateClient).not.toHaveBeenCalled();
  });

  it('rejects default and insecure SETUP_TOKEN values', () => {
    process.env.SETUP_TOKEN = 'change_me';
    expect(verifySetupToken('change_me')).toBe(false);

    process.env.SETUP_TOKEN = 'setup_token';
    expect(verifySetupToken('setup_token')).toBe(false);

    process.env.SETUP_TOKEN = 'default';
    expect(verifySetupToken('default')).toBe(false);

    process.env.SETUP_TOKEN = '12345678';
    expect(verifySetupToken('12345678')).toBe(false);
  });
});

