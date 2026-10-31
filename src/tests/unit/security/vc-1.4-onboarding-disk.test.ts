// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const fsMocks = vi.hoisted(() => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('node:fs/promises', () => fsMocks);

const clientMocks = vi.hoisted(() => ({
  upsert: vi.fn().mockReturnThis(),
  insert: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(),
  eq: vi.fn().mockReturnThis(),
  single: vi.fn().mockResolvedValue({ data: { id: 'cat-1' }, error: null }),
  limit: vi.fn().mockReturnValue({ data: [] }),
  maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'global' }, error: null }),
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: vi.fn(() => ({ from: vi.fn(() => clientMocks) })),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

import { provisionRestaurant } from '@/app/actions/onboardingActions';

describe('VC-1.4: Onboarding JSON on disk must not contain credentials', () => {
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

  it('ensures onboarding/<slug>.json does NOT contain adminPassword, supabaseSecretKey, or credentials', async () => {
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
    expect(res.success).toBe(true);

    expect(fsMocks.writeFile).toHaveBeenCalled();
    const [writtenPath, writtenContent] = fsMocks.writeFile.mock.calls[0];
    expect(writtenPath).toContain('test-resto.json');

    const parsedJson = JSON.parse(writtenContent as string);

    // Business Invariant: No credentials on server disk
    expect(parsedJson.adminPassword).toBeUndefined();
    expect(parsedJson.supabaseSecretKey).toBeUndefined();
    expect(parsedJson.supabasePublishableKey).toBeUndefined();
    expect(parsedJson.supabaseUrl).toBeUndefined();

    // Non-secret metadata must remain preserved
    expect(parsedJson.slug).toBe('test-resto');
    expect(parsedJson.name).toBe('Test Restaurant');
    expect(parsedJson.city).toBe('Bangalore');
  });
});

